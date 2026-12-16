import {today} from '../src/model.js';
import {weekRange,shiftDay} from '../src/weekly-calendar.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {postgres} from './postgres-helper.mjs';
import {mutate} from '../server/workspace.js';
import {start} from '../src/app.js';

import {sample} from './fixtures.mjs';

test('shared UI uses authenticated API, preserves editing and never stores business data locally',async t=>{
 const nodes=new Map(['#app','#editor','#toast','#form-error','#sync-label','#login-error'].map(id=>[id,{innerHTML:'',textContent:'',open:false,classList:{add(){},remove(){}},showModal(){this.open=true;},close(){this.open=false;}}]));
 const listeners={},windowListeners={},timers=new Map();let timerId=0;const pg=await postgres();
 const store={read:()=>pg.rpc('authenticated','sj','workwith_snapshot'),version:()=>pg.rpc('authenticated','sj','workwith_revision'),change:(action,revision,baseVersion)=>mutate(pg.repository,{action,revision,baseVersion},'sj')};
 globalThis.localStorage={getItem(){throw Error('local business storage prohibited');},setItem(){throw Error('local business storage prohibited');}};
 globalThis.document={hidden:false,querySelector:s=>nodes.get(s),addEventListener:(name,fn)=>{const previous=listeners[name];listeners[name]=previous?e=>Promise.all([previous(e),fn(e)]):fn;}};
 globalThis.window={addEventListener:(name,fn)=>windowListeners[name]=fn};globalThis.location={protocol:'http:'};
 globalThis.setTimeout=(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id;};globalThis.clearTimeout=id=>timers.delete(id);

 globalThis.confirm=()=>true;
 globalThis.FormData=class{constructor(form){this.entries=Object.entries(form.values||{});}get(k){return this.entries.find(([key])=>key===k)?.[1]??null;}getAll(k){return this.entries.filter(([key])=>key===k).flatMap(([,v])=>Array.isArray(v)?v:[v]);}has(k){return this.entries.some(([key])=>key===k);}[Symbol.iterator](){return this.entries[Symbol.iterator]();}};
 const click=(attr,value,id='')=>listeners.click({target:{closest:selector=>selector===`[${attr}]`?{dataset:{[{'data-nav':'nav','data-action':'action','data-filter':'filter'}[attr]]:value,id}}:null}});
 const submit=(kind,values,id)=>listeners.submit({preventDefault(){},target:{id:'edit-form',dataset:{kind,id},values}});
 const read=async()=>{const result=await pg.repository.load();return Object.entries(result.state).filter(([,v])=>Array.isArray(v)).flatMap(([entity,values])=>values.map(x=>({entity,payload:JSON.stringify(x)})));};
 const item=async(entity,id)=>{const result=await pg.repository.load();return result.state[entity].find(x=>x.id===id);};
 await start(store);
 await t.test('empty dashboard shows real login user and shared status',()=>{assert.match(nodes.get('#app').innerHTML,/공유 DB 연결/);assert.match(nodes.get('#app').innerHTML,/aria-current="page" class="active"><span>.*?<\/span><span class="nav-text">팀 캘린더/);assert.ok(!nodes.get('#app').innerHTML.includes('시연 사용자'));assert.ok(!nodes.get('#app').innerHTML.includes('data-nav="mine"'));assert.match(nodes.get('#app').innerHTML,/id="today-task-count"[^>]*>0<\/small>/);assert.ok([...timers.values()].some(x=>x.delay===30000));});
 await t.test('project and private task save to SQL, not localStorage',async()=>{
  await click('data-action','project');await submit('project',{title:'test project',owner:'sj',start:'',due:'',goal:'goal'},'p');assert.equal((await item('projects','p')).title,'test project');
  await click('data-action','task-private');await submit('task',{title:'private UI',visibility:'private',assignee:'sy',projectId:'p',status:'예정',priority:'높음',start:'',due:'',hours:'1',kpiId:'',url:'',note:'private'},'t');assert.equal((await item('tasks','t')).assignee,'sj');assert.equal((await item('tasks','t')).projectId,'');
 });
 await t.test('dragging between board stages saves through SQL and records completion date',async()=>{
  await click('data-nav','mine');assert.match(nodes.get('#app').innerHTML,/data-drag-task="t"/);
  const classes={add(){},remove(){}},card={dataset:{dragTask:'t'},classList:classes};
  const target={closest:selector=>selector==='[data-drag-task]'?card:null};
  const transfer={setData(){}};
  listeners.dragstart({target,dataTransfer:transfer,preventDefault(){assert.fail('drag should be accepted');}});
  const column={dataset:{dropStatus:'완료'},classList:classes};
  await listeners.drop({target:{closest:()=>column},preventDefault(){}});
  const saved=await item('tasks','t');assert.equal(saved.status,'완료');assert.ok(saved.completedAt);
  listeners.dragstart({target,dataTransfer:transfer,preventDefault(){}});
  column.dataset.dropStatus='진행 중';await listeners.drop({target:{closest:()=>column},preventDefault(){}});
  assert.equal((await item('tasks','t')).completedAt,'');
  listeners.dragstart({target,dataTransfer:transfer,preventDefault(){}});
  const concurrent=await pg.repository.load();
  await mutate(pg.repository,{action:{type:'task.save',value:{...concurrent.state.tasks.find(t=>t.id==='t'),title:'동시 수정 보존'}},revision:concurrent.state.revision,baseVersion:concurrent.versions['tasks:t']},'sj');
  column.dataset.dropStatus='완료';await listeners.drop({target:{closest:()=>column},preventDefault(){}});
  assert.equal((await item('tasks','t')).status,'진행 중');assert.equal((await item('tasks','t')).title,'동시 수정 보존');assert.match(nodes.get('#toast').textContent,/다른 사람이 먼저 수정/);
 });
 await t.test('all views render; KPI and artifacts are saved via authenticated API',async()=>{
  for(const name of ['collab','mine','calendar','projects','minutes','archive','settings','dashboard']){await click('data-nav',name);assert.match(nodes.get('#app').innerHTML,/<main>/);}
  await click('data-action','kpi','p');await submit('kpi',{title:'KPI',projectId:'p',target:'10',current:'4',unit:'건',method:'increase'},'k');
  await click('data-action','artifact','p');await submit('artifact',{title:'result',projectId:'p',url:'https://example.com'},'a');
  await click('data-action','project-open','p');assert.match(nodes.get('#app').innerHTML,/value="40"/);assert.match(nodes.get('#app').innerHTML,/result/);
 });
 await t.test('shared task collaborator persists and is included in my board, calendar and member filter',async()=>{
  await click('data-action','task');await submit('task',{title:'협업 검증',visibility:'shared',assignee:'sy',collaborator:'sj',projectId:'p',status:'예정',priority:'보통',start:'',due:'',hours:'1',kpiId:'',url:'',note:''},'t-collab');assert.deepEqual((await item('tasks','t-collab')).collaborators,['sj']);
  await click('data-nav','mine');assert.match(nodes.get('#app').innerHTML,/협업 검증/);assert.match(nodes.get('#app').innerHTML,/project-chip/);assert.match(nodes.get('#app').innerHTML,/person-chip/);
  await click('data-nav','calendar');assert.match(nodes.get('#app').innerHTML,/협업 검증/);await click('data-nav','collab');await listeners.change({target:{id:'assignee-filter',value:'sj',dataset:{}}});assert.match(nodes.get('#app').innerHTML,/협업 검증/);
  await click('data-action','task','t-collab');assert.match(nodes.get('#editor').innerHTML,/name="collaborator" value="sj" checked/);
  await click('data-action','close');
 });
 await t.test('parallel people picker saves equal participants and paused stage',async()=>{
  await click('data-action','task');const editor=nodes.get('#editor').innerHTML;assert.ok(!editor.includes('주 담당자'));assert.match(editor,/여러 명을 선택할 수 있어요/);
  const values={title:'동등 공동 업무',visibility:'shared',projectId:'p',status:'보류 중',priority:'보통',start:'',due:'',hours:'1',kpiId:'',url:'',note:'',collaborator:['jh','sy']};
  await submit('task',values,'parallel-task');const saved=await item('tasks','parallel-task');assert.equal(saved.assignee,'');assert.deepEqual(saved.collaborators,['jh','sy']);assert.equal(saved.status,'검토 요청');
  await click('data-nav','collab');assert.match(nodes.get('#app').innerHTML,/보류 중/);assert.ok(!/>검토 요청</.test(nodes.get('#app').innerHTML));assert.match(nodes.get('#app').innerHTML,/task-status-indicator status-dot-2/);assert.match(nodes.get('#app').innerHTML,/aria-label="업무 상태: 보류 중"/);
  await listeners.change({target:{id:'assignee-filter',value:'unassigned',dataset:{}}});assert.ok(!nodes.get('#app').innerHTML.includes('동등 공동 업무'));
 });
 await t.test('status-only change keeps private card visible in completed filter and preserves every other field',async()=>{
  const before=await item('tasks','t');await listeners.change({target:{id:'',dataset:{status:'t'},value:'완료'}});
  await click('data-nav','mine');await click('data-filter','done');assert.match(nodes.get('#app').innerHTML,/data-drag-task="t"/);
  assert.match(nodes.get('#app').innerHTML,/task-status-indicator status-dot-3/);assert.match(nodes.get('#app').innerHTML,/aria-label="업무 상태: 완료"/);const completed=await item('tasks','t');await listeners.change({target:{id:'',dataset:{status:'t'},value:'진행 중'}});
  const updated=await item('tasks','t');assert.equal(updated.visibility,'private');assert.deepEqual({...updated,status:completed.status,completedAt:completed.completedAt},completed);assert.match(nodes.get('#app').innerHTML,/data-drag-task="t"/);assert.equal(nodes.get('#toast').textContent,'상태를 변경했습니다.');assert.match(nodes.get('#app').innerHTML,/task-status-indicator status-dot-1/);
  await click('data-filter','done');assert.ok(!nodes.get('#app').innerHTML.includes('data-drag-task="t"'));
  await click('data-nav','dashboard');assert.match(nodes.get('#app').innerHTML,/진행 중 업무/);assert.ok(!nodes.get('#app').innerHTML.includes('이번 주에 집중할 업무'));assert.ok(!nodes.get('#app').innerHTML.includes('이번 주 업무'));assert.match(nodes.get('#app').innerHTML,/data-nav="collab"/);assert.ok(!nodes.get('#app').innerHTML.includes('data-nav="dashboard"'));assert.ok(!nodes.get('#app').innerHTML.includes('협업 스케줄'));assert.match(nodes.get('#app').innerHTML,new RegExp(before.title));
 });
 await t.test('poll refresh keeps open editor and stale save is rejected without overwriting input',async()=>{
  await click('data-action','task','t');const html=nodes.get('#editor').innerHTML;
  const current=await item('tasks','t');current.title='other update';const snapshot=await pg.repository.load();
  await mutate(pg.repository,{action:{type:'task.save',value:current},revision:snapshot.state.revision,baseVersion:snapshot.versions['tasks:t']},'sj');
  const polling=[...timers.values()].find(x=>x.delay===30000);await polling.fn();assert.equal(nodes.get('#editor').open,true);assert.equal(nodes.get('#editor').innerHTML,html);
  await submit('task',{...current,title:'unsaved input',hours:'1'},'t');assert.match(nodes.get('#form-error').textContent,/다른 사람이 먼저 수정/);assert.equal((await item('tasks','t')).title,'other update');assert.equal(nodes.get('#editor').open,true);
 });
 await t.test('hidden tabs cancel polling and visibility refresh does not close editor',async()=>{document.hidden=true;listeners.visibilitychange();assert.ok(![...timers.values()].some(x=>x.delay===30000));document.hidden=false;listeners.visibilitychange();assert.ok([...timers.values()].some(x=>x.delay===30000));assert.equal(nodes.get('#editor').open,true);await click('data-action','close');});
 await t.test('archive-only submission preserves original without tasks',async()=>{
  await click('data-nav','minutes');const body='후속 업무\n양승연: 검증 자료 정리하기';nodes.set('#minutes-form',{values:{title:'원문 보관 검증',body,projectId:''}});listeners.input({target:{id:'',closest:selector=>selector==='#minutes-form'}});assert.ok(![...timers.values()].some(t=>t.delay===350));assert.ok(!nodes.get('#app').innerHTML.includes('id="draft-form"'));
  const before=await pg.repository.load();await listeners.submit({preventDefault(){},target:{id:'minutes-form',values:{title:'원문 보관 검증',body,projectId:''}}});const after=await pg.repository.load();assert.equal(after.state.tasks.length,before.state.tasks.length);assert.equal(after.state.projects.length,before.state.projects.length);const m=after.state.minutes.find(m=>m.title==='원문 보관 검증');assert.equal(m.body,body);assert.equal(m.projectId,'');assert.ok(!nodes.get('#app').innerHTML.includes('id="draft-form"'));assert.match(nodes.get('#app').innerHTML,/회의록 아카이브/);for(const text of ['업무 초안 만들기','프로젝트 · 업무 검토','추천 프로젝트별 생성','프로젝트/업무 등록'])assert.ok(!nodes.get('#app').innerHTML.includes(text));
  await click('data-nav','dashboard');await click('data-nav','minutes');assert.match(nodes.get('#app').innerHTML,/원문 보관 검증/);
 });
 await t.test('kanban and my board use only the top new task button',async()=>{
  for(const view of ['collab','mine']){await click('data-nav',view);const html=nodes.get('#app').innerHTML;assert.match(html,/새 업무/);assert.ok(!html.includes('add-card'));assert.ok(!html.includes('+ 업무 추가'));}
 });
 await t.test('meeting dates persist, filter archives and link existing projects without generating tasks',async()=>{
  await click('data-nav','minutes');assert.match(nodes.get('#app').innerHTML,/회의록 등록/);assert.ok(!nodes.get('#app').innerHTML.includes('회의록 입력'));
  const before=await pg.repository.load();
  const create=values=>listeners.submit({preventDefault(){},target:{id:'minutes-form',values}});
  await create({title:'날짜 A 회의',meetingDate:'2026-10-12',projectId:'',body:'원문 A'});
  await create({title:'날짜 B 회의',meetingDate:'2026-10-13',projectId:'p',body:'원문 B'});
  let snapshot=await pg.repository.load();assert.equal(snapshot.state.projects.length,before.state.projects.length);assert.equal(snapshot.state.tasks.length,before.state.tasks.length);
  const a=snapshot.state.minutes.find(m=>m.title==='날짜 A 회의'),b=snapshot.state.minutes.find(m=>m.title==='날짜 B 회의');assert.equal(a.meetingDate,'2026-10-12');assert.equal(b.projectId,'p');
  await listeners.change({target:{id:'minutes-date-filter',value:'2026-10-12'}});let html=nodes.get('#app').innerHTML;assert.match(html,/날짜 A 회의/);assert.ok(!html.includes('날짜 B 회의'));
  await click('data-action','minutes-edit',a.id);await submit('minutes',{title:a.title,body:a.body,meetingDate:a.meetingDate,projectId:'p'},a.id);
  const linked=await item('minutes',a.id);assert.equal(linked.projectId,'p');assert.equal(linked.author,a.author);assert.equal(linked.at,a.at);
  await click('data-action','project-open','p');assert.match(nodes.get('#app').innerHTML,/날짜 A 회의/);assert.match(nodes.get('#app').innerHTML,/날짜 B 회의/);
  await click('data-nav','minutes');await click('data-action','minutes-filter-reset');assert.match(nodes.get('#app').innerHTML,/날짜 B 회의/);
  snapshot=await pg.repository.load();await create({title:'잘못된 날짜',meetingDate:'2026-02-30',projectId:'p',body:'검증'});assert.equal((await pg.repository.load()).state.minutes.length,snapshot.state.minutes.length);assert.match(nodes.get('#login-error').textContent,/회의 날짜/);
 });
 await t.test('legacy meeting archive dates use Korea registration date and keep original data',async()=>{
  const snapshot=await pg.repository.load();const legacy={id:'legacy-meeting-date',title:'기존 날짜 회의록',body:'기존 원문',projectId:'',author:'sj',at:'2026-10-14T16:00:00Z'};
  await mutate(pg.repository,{action:{type:'minutes.save',value:legacy},revision:snapshot.state.revision,baseVersion:null},'sj');
  await [...timers.values()].find(t=>t.delay===30000).fn();await click('data-nav','minutes');await listeners.change({target:{id:'minutes-date-filter',value:'2026-10-15'}});assert.match(nodes.get('#app').innerHTML,/기존 날짜 회의록/);assert.match(nodes.get('#app').innerHTML,/등록일 기준/);assert.deepEqual(await item('minutes',legacy.id),legacy);
 });
 await t.test('card body opens editor; state select clicks stay on the board; project chip follows title',async()=>{
  await click('data-nav','collab');const html=nodes.get('#app').innerHTML;assert.ok(html.indexOf('class="task-title"')<html.indexOf('class="project-chip'));
  const card={dataset:{action:'task',id:'t-collab'}};
  await listeners.click({target:{closest:s=>s==='[data-task-card]'||s==='[data-action]'?card:null}});assert.equal(nodes.get('#editor').open,true);await click('data-action','close');
  await listeners.click({target:{closest:s=>s==='[data-task-card]'?card:s==='select,input,textarea,label,a'?{}:null}});assert.equal(nodes.get('#editor').open,false);
 });
 await t.test('file-only artifacts save, keep attachment on title edit, and clean failed new upload',async()=>{
  const path='00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.pdf';const file=new File(['%PDF-1.7'],'test.pdf',{type:'application/pdf'}),attachment={bucket:'workwith-artifacts',path,name:file.name,type:file.type,size:file.size};let removed=[];
  store.uploadAttachment=async()=>attachment;store.removeAttachment=async a=>removed.push(a.path);
  await click('data-action','artifact','p');await submit('artifact',{title:'PDF 결과',projectId:'p',url:'',file},'file-result');assert.deepEqual((await item('artifacts','file-result')).attachment,attachment);
  await click('data-action','artifact-edit','file-result');await submit('artifact',{title:'PDF 결과 수정',projectId:'p',url:''},'file-result');assert.equal((await item('artifacts','file-result')).attachment.path,path);assert.equal(removed.length,0);
  await click('data-nav','archive');assert.match(nodes.get('#app').innerHTML,/test.pdf/);assert.match(nodes.get('#app').innerHTML,/artifact-preview/);
  const failedPath=path.replace('000000000002.pdf','000000000003.pdf');store.uploadAttachment=async()=>({...attachment,path:failedPath});
  await click('data-action','artifact','p');await submit('artifact',{title:'잘못된 프로젝트',projectId:'missing',url:'',file},'failed-result');assert.ok(!await item('artifacts','failed-result'));assert.deepEqual(removed,[failedPath]);assert.equal((await item('artifacts','file-result')).attachment.path,path);assert.equal(nodes.get('#editor').open,true);await click('data-action','close');
 });
 await t.test('settings labels reflect Supabase and no demo data controls',async()=>{await click('data-nav','settings');const html=nodes.get('#app').innerHTML;assert.match(html,/내 계정/);assert.match(html,/비밀번호 변경/);assert.ok(!html.includes('워크스페이스 설정'));assert.ok(!html.includes('최근 변경 이력'));assert.ok(!html.includes('Supabase PostgreSQL 공유'));for(const label of ['전체 시연 데이터 백업','시연 데이터 준비','JSON 내보내기','예시 데이터 불러오기'])assert.ok(!html.includes(label));});
 await t.test('settings password form validates confirmation and clears credentials after successful change',async()=>{
  let called=0;store.changePassword=async(current,next)=>{called++;assert.equal(current,'temporary-test');assert.equal(next,'replacement-test');};
  await click('data-nav','settings');assert.match(nodes.get('#app').innerHTML,/비밀번호 변경/);await click('data-action','password-change');assert.match(nodes.get('#editor').innerHTML,/autocomplete="current-password"/);assert.match(nodes.get('#editor').innerHTML,/autocomplete="new-password"/);
  await submit('password-change',{currentPassword:'temporary-test',password:'replacement-test',confirmPassword:'mismatch'},'');assert.equal(called,0);assert.equal(nodes.get('#editor').open,true);assert.match(nodes.get('#form-error').textContent,/일치하지/);
  await submit('password-change',{currentPassword:'temporary-test',password:'replacement-test',confirmPassword:'replacement-test'},'');assert.equal(called,1);assert.equal(nodes.get('#editor').open,false);assert.equal(nodes.get('#editor').innerHTML,'');assert.match(nodes.get('#toast').textContent,/비밀번호를 변경/);
 });
 await t.test('project completion persists without changing tasks; sidebar toggle preserves page',async()=>{
  await click('data-action','project-open','p');const before=await pg.repository.load();await click('data-action','project-toggle','p');assert.equal((await item('projects','p')).status,'완료');assert.deepEqual((await pg.repository.load()).state.tasks,before.state.tasks);assert.match(nodes.get('#app').innerHTML,/다시 진행/);
  await click('data-action','sidebar-toggle');assert.match(nodes.get('#app').innerHTML,/sidebar is-collapsed/);assert.match(nodes.get('#app').innerHTML,/사이드바 펼치기/);assert.match(nodes.get('#app').innerHTML,/test project/);
  await click('data-nav','archive');assert.match(nodes.get('#app').innerHTML,/sidebar is-collapsed/);await click('data-action','sidebar-toggle');await click('data-action','project-toggle','p');assert.equal((await item('projects','p')).status,'진행 중');
 });
 await t.test('blue attachment icon opens picker; file drop stages upload until save; cancel does not upload',async()=>{
  const file=new File(['%PDF-1.7'],'dropped.pdf',{type:'application/pdf'});let picked=0,uploads=0;nodes.set('#artifact-file',{click(){picked++;}});nodes.set('#attachment-selection',{textContent:''});const zone={classList:{add(){},remove(){}}};
  store.uploadAttachment=async value=>{uploads++;assert.equal(value,file);return {bucket:'workwith-artifacts',path:'00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000004.pdf',name:file.name,type:file.type,size:file.size};};
  await click('data-action','artifact','p');assert.match(nodes.get('#editor').innerHTML,/data-file-drop/);await click('data-action','attachment-choose');assert.equal(picked,1);
  await listeners.drop({target:{closest:s=>s==='[data-file-drop]'?zone:null},dataTransfer:{files:[file]},preventDefault(){}});assert.equal(uploads,0);assert.match(nodes.get('#attachment-selection').textContent,/dropped.pdf/);
  await submit('artifact',{title:'드롭 결과',projectId:'p',url:''},'drop-result');assert.equal(uploads,1);assert.equal((await item('artifacts','drop-result')).attachment.name,'dropped.pdf');
  await click('data-action','artifact','p');await listeners.drop({target:{closest:s=>s==='[data-file-drop]'?zone:null},dataTransfer:{files:[file]},preventDefault(){}});await click('data-action','close');assert.equal(uploads,1);
 });
 await t.test('dashboard shows four projects and six tasks, sorts by priority, and opens all ongoing tasks',async()=>{
  for(let i=0;i<6;i++){await click('data-action','project');await submit('project',{title:'순위 프로젝트 '+i,goal:'',owner:'sj',start:'',due:'',priority:i===5?'높음':'낮음'},'rank-p'+i);await click('data-action','task');await submit('task',{title:'순위 업무 '+i,visibility:'shared',assignee:'sj',projectId:'rank-p'+i,status:'진행 중',priority:i===5?'높음':'낮음',start:'',due:'',hours:'0',url:'',note:'',kpiId:''},'rank-t'+i);}
  await click('data-nav','dashboard');const html=nodes.get('#app').innerHTML;assert.equal((html.match(/class="project-card"/g)||[]).length,4);assert.equal((html.match(/class="task-line"/g)||[]).length,6);assert.ok(html.indexOf('순위 프로젝트 5')<html.indexOf('test project'));assert.ok(html.indexOf('순위 업무 5')<html.indexOf('순위 업무 0'));
  await click('data-action','dashboard-all-tasks');assert.match(nodes.get('#app').innerHTML,/순위 업무 4/);assert.match(nodes.get('#app').innerHTML,/순위 업무 5/);
 });
 await t.test('task editing uploads private files, preserves on ordinary edit, cleans conflicts and removes attachments',async()=>{
  const file=new File(['%PDF-1.7'],'task.pdf',{type:'application/pdf'}),attachment={bucket:'workwith-task-files',path:'00000000-0000-4000-8000-000000000001/t/00000000-0000-4000-8000-000000000005.pdf',name:file.name,type:file.type,size:file.size};const removed=[];
  store.uploadAttachment=async(f,options)=>{assert.equal(f,file);assert.equal(options.taskId,'t');return attachment;};store.removeAttachment=async a=>removed.push(a.path);
  const old=await item('tasks','t');await click('data-action','calendar-edit');await click('data-action','task','t');assert.match(nodes.get('#editor').innerHTML,/name="note"/);assert.match(nodes.get('#editor').innerHTML,/<details/);assert.match(nodes.get('#editor').innerHTML,/type="radio" name="status"/);
  await submit('task',{...old,note:'제목 아래에서 작성한 설명',file},'t');assert.equal((await item('tasks','t')).note,'제목 아래에서 작성한 설명');assert.deepEqual((await item('tasks','t')).attachment,attachment);assert.equal((await item('tasks','t')).visibility,'private');
  await click('data-nav','archive');assert.match(nodes.get('#app').innerHTML,/task-preview/);
  const attached=await item('tasks','t');await click('data-action','task','t');await submit('task',{...attached,title:'파일 유지'},'t');assert.deepEqual((await item('tasks','t')).attachment,attachment);assert.equal(removed.length,0);
  const conflictAttachment={...attachment,path:attachment.path.replace('000000000005.pdf','000000000006.pdf')};store.uploadAttachment=async()=>conflictAttachment;
  await click('data-action','task','t');const fresh=await pg.repository.load();await mutate(pg.repository,{action:{type:'task.save',value:{...attached,title:'다른 수정'}},revision:fresh.state.revision,baseVersion:fresh.versions['tasks:t']},'sj');await submit('task',{...attached,file},'t');assert.deepEqual(removed,[conflictAttachment.path]);assert.deepEqual((await item('tasks','t')).attachment,attachment);assert.equal((await item('tasks','t')).title,'다른 수정');assert.equal(nodes.get('#editor').open,true);await click('data-action','close');
  await click('data-action','task','t');await submit('task',{...await item('tasks','t'),removeAttachment:'on'},'t');assert.equal((await item('tasks','t')).attachment,null);
 });
 await t.test('minutes registration connects only selected project tasks; task edit has no meeting picker',async()=>{
  const shared=await item('tasks','rank-t0');
  await click('data-action','task');await submit('task',{...shared,title:'같은 프로젝트 추가 업무'},'meeting-task2');
  await click('data-nav','minutes');const group={innerHTML:''};
  await listeners.change({target:{name:'projectId',value:'rank-p0',closest:()=>({id:'minutes-form',values:{projectId:'rank-p0',body:''},querySelector:s=>s==='[data-meeting-tasks]'?group:null})}});
  assert.match(group.innerHTML,/순위 업무 0/);assert.match(group.innerHTML,/같은 프로젝트 추가 업무/);assert.ok(!group.innerHTML.includes('순위 업무 1'));
  const body='회의 원문 <script>alert(1)</script>';
  await listeners.submit({preventDefault(){},target:{id:'minutes-form',values:{title:'프로젝트 업무 회의',body,meetingDate:'2026-10-15',projectId:'rank-p0',task:['rank-t0','meeting-task2','rank-t1','t']}}});
  const snapshot=await pg.repository.load(),m=snapshot.state.minutes.find(m=>m.title==='프로젝트 업무 회의');
  assert.deepEqual(m.taskIds,['rank-t0','meeting-task2']);assert.equal(m.body,body);
  await click('data-action','task','rank-t0');assert.ok(!nodes.get('#editor').innerHTML.includes('name="minute"'));assert.match(nodes.get('#editor').innerHTML,/id="task-section-minutes"/);assert.match(nodes.get('#editor').innerHTML,/role="tab" id="task-tab-minutes"/);
  await submit('task',{...await item('tasks','rank-t0'),note:'업무 수정 후에도 회의 연결 유지'},'rank-t0');
  await click('data-action','task-minutes','rank-t0');const viewer=nodes.get('#editor').innerHTML;assert.match(viewer,/프로젝트 업무 회의/);assert.ok(viewer.includes('&lt;script&gt;'));assert.ok(!viewer.includes('type="checkbox"'));await click('data-action','close');
  await click('data-action','task-minutes','rank-t1');assert.ok(!nodes.get('#editor').innerHTML.includes('프로젝트 업무 회의'));await click('data-action','close');
  await listeners.change({target:{id:'',dataset:{status:'rank-t0'},value:'진행 중'}});assert.deepEqual((await item('minutes',m.id)).taskIds,['rank-t0','meeting-task2']);
  await click('data-action','minutes-edit',m.id);assert.ok(nodes.get('#editor').innerHTML.includes('value="rank-t0" checked'));
  await submit('minutes',{...m,task:['meeting-task2']},m.id);assert.deepEqual((await item('minutes',m.id)).taskIds,['meeting-task2']);assert.equal((await item('minutes',m.id)).body,body);
  const other=await pg.rpc('authenticated','sy','workwith_snapshot');assert.deepEqual(other.state.minutes.find(x=>x.id===m.id).taskIds,['meeting-task2']);
  await click('data-action','minutes-edit',m.id);await submit('minutes',{...await item('minutes',m.id),projectId:'rank-p1',task:['rank-t0','rank-t1']},m.id);assert.deepEqual((await item('minutes',m.id)).taskIds,['rank-t1']);
  await click('data-action','task-minutes','meeting-task2');assert.ok(!nodes.get('#editor').innerHTML.includes('프로젝트 업무 회의'));await click('data-action','close');
 });
 await t.test('pasted meeting creates issue cards in the existing collaboration project and never creates a project',async()=>{
  const values={title:'고우리협업 검토',body:'후속 업무\n- 정승재: 초안 작성하기\n- 양승연: 시안 검토하기',meetingDate:'2026-10-16',projectId:'',generateTasks:'on'};
  const before=await pg.repository.load();await listeners.submit({preventDefault(){},target:{id:'minutes-form',values}});
  assert.deepEqual(await pg.repository.load(),before);assert.match(nodes.get('#login-error').textContent,/기존 프로젝트/);
  await click('data-action','project');await submit('project',{title:'고우리 협업 건',goal:'',owner:'sj',start:'',due:''},'gowoori');
  await listeners.submit({preventDefault(){},target:{id:'minutes-form',values}});
  let snapshot=await pg.repository.load();const project=snapshot.state.projects.find(p=>p.id==='gowoori'),m=snapshot.state.minutes.find(m=>m.title==='고우리협업 검토');
  assert.equal(snapshot.state.projects.length,before.state.projects.length+1);assert.equal(snapshot.state.tasks.filter(t=>t.projectId===project.id).length,2);assert.equal(m.projectId,project.id);assert.equal(m.taskIds.length,2);
  await listeners.submit({preventDefault(){},target:{id:'minutes-form',values:{title:'추가 논의',body:'후속 업무\n- 정승재: 초안 작성하기\n- 최재희: 문구 작성하기',meetingDate:'2026-10-16',projectId:project.id,generateTasks:'on'}}});
  snapshot=await pg.repository.load();assert.equal(snapshot.state.tasks.filter(t=>t.projectId===project.id).length,3);assert.equal(snapshot.state.minutes.find(m=>m.title==='추가 논의').taskIds.length,1);assert.equal(snapshot.state.projects.length,before.state.projects.length+1);
 });
 await t.test('shared issue registration requires an existing project and saves concise headings',async()=>{
  const values={title:'MYMAM 상세페이지를 기획한다.',visibility:'shared',assignee:'sj',projectId:'',status:'예정',priority:'보통',start:'',due:'',hours:'0',kpiId:'',url:'',note:'기획 방향을 함께 검토한다.'};
  const before=await pg.repository.load();await click('data-action','task');await submit('task',values,'heading-task');
  assert.deepEqual(await pg.repository.load(),before);assert.match(nodes.get('#form-error').textContent,/프로젝트/);assert.equal(nodes.get('#editor').open,true);
  await submit('task',{...values,projectId:'gowoori'},'heading-task');const saved=await item('tasks','heading-task');
  assert.equal(saved.title,'MYMAM 상세페이지 기획');assert.equal(saved.projectId,'gowoori');assert.equal(saved.note,values.note);
 });
 await t.test('save blocks invalid dates before writing, and saves a schedule change without a reason',async()=>{
  const old=await item('tasks','t-collab');await click('data-action','task','t-collab');
  await submit('task',{...old,start:'2026-10-20',due:'2026-10-19',hours:'1'},old.id);
  assert.match(nodes.get('#form-error').textContent,/마감일은 시작일/);assert.equal(nodes.get('#editor').open,true);assert.equal((await item('tasks',old.id)).start,old.start);
  await submit('task',{...old,start:'2026-10-20',due:'2026-10-21',hours:'1'},old.id);
  assert.equal((await item('tasks',old.id)).due,'2026-10-21');
 });
 await t.test('work-first calendar shows three week queues with descriptions, month in its own tab, default viewer never saves',async()=>{
  const range=weekRange(today()),next=shiftDay(range.start,7),previous=shiftDay(range.start,-7);
  const values={visibility:'shared',assignee:'sj',projectId:'gowoori',status:'예정',priority:'보통',hours:'0',kpiId:'',url:'',note:'화면과 문구를 확인하고 고객이 이해하기 쉬운 설명으로 정리합니다.'};
  for(const [id,title,start] of [['weekly-prev','지난주 결과 확인',previous],['weekly-this','이번 주 일정 확인',range.start],['weekly-next','다음 주 일정 확인',next]]){await click('data-action','task');await submit('task',{...values,title,start,due:shiftDay(start,6)},id);}
  await click('data-nav','calendar');let html=nodes.get('#app').innerHTML;assert.match(html,/is-viewing/);assert.match(html,/data-nav="collab"/);assert.ok(!html.includes('data-nav="dashboard"'));assert.match(html,/id="work-week-previous"/);assert.match(html,/id="work-week-current"/);assert.match(html,/id="work-week-next"/);assert.match(html,/화면과 문구/);assert.match(html,/role="tablist" aria-label="캘린더 보기"/);assert.ok(!html.includes('work-month'));assert.match(html,/data-incomplete-toggle\s*>/);assert.match(html,/펼치기/);assert.match(html,/class="calendar-period"[\s\S]*aria-label="이전 주"/);assert.ok(html.indexOf('unscheduled-tray')<html.indexOf('calendar-period'));await click('data-action','calendar-tab','month');html=nodes.get('#app').innerHTML;assert.match(html,/compact-month-days/);assert.match(html,/class="calendar-period"[\s\S]*aria-label="이전 달"/);assert.ok(html.indexOf('unscheduled-tray')<html.indexOf('calendar-period'));assert.ok(!html.includes('work-week-grid'));assert.ok(!html.includes('id="week-anchor"'));assert.match(html,/id="calendar-tab-month"[^>]*aria-selected="true"/);await click('data-action','calendar-tab','week');html=nodes.get('#app').innerHTML;assert.match(html,/work-week-grid/);
  const toggle=open=>listeners.toggle({target:{matches:sel=>sel==='[data-incomplete-toggle]',open,querySelector:()=>null}});await toggle(true);await click('data-nav','calendar');assert.match(nodes.get('#app').innerHTML,/data-incomplete-toggle open/);assert.match(nodes.get('#app').innerHTML,/접기/);await toggle(false);await click('data-nav','calendar');html=nodes.get('#app').innerHTML;assert.match(html,/data-incomplete-toggle\s*>/);
  const before=await pg.repository.load();await click('data-action','task','weekly-this');assert.match(nodes.get('#editor').innerHTML,/업무 상세 · 보기 모드/);assert.ok(!nodes.get('#editor').innerHTML.includes('<form'));assert.ok(!nodes.get('#editor').innerHTML.includes('type="submit"'));assert.deepEqual((await pg.repository.load()).state,before.state);await click('data-action','close');
  await click('data-action','mobile-week','previous');assert.match(nodes.get('#app').innerHTML,/work-week-column is-mobile-selected/);await click('data-action','mobile-week','current');
  await listeners.change({target:{id:'week-anchor',value:next,dataset:{}}});assert.match(nodes.get('#app').innerHTML,new RegExp('value="'+next+'"'));assert.deepEqual((await pg.repository.load()).state,before.state);await click('data-action','week-today');
  await click('data-action','task','weekly-this');await click('data-action','calendar-edit-task','weekly-this');assert.match(nodes.get('#app').innerHTML,/is-editing/);assert.match(nodes.get('#editor').innerHTML,/name="start"/);
  await submit('task',{...values,title:'이번 주 일정 확인',start:next,due:shiftDay(next,6),reason:'다음 주로 조정'},'weekly-this');assert.equal((await item('tasks','weekly-this')).start,next);
  await click('data-nav','dashboard');await click('data-nav','calendar');assert.match(nodes.get('#app').innerHTML,/is-viewing/);
 });
 await t.test('unscheduled cards assign a chosen calendar date while retaining project, status and participants',async()=>{
  await click('data-action','task');await submit('task',{title:'일정 배정 검증',visibility:'shared',assignee:'sj',collaborator:'sy',projectId:'gowoori',status:'검토 요청',priority:'보통',hours:'1',kpiId:'',url:'',note:'',start:'',due:''},'planning-only');
  await click('data-nav','calendar');const html=nodes.get('#app').innerHTML;assert.match(html,/class="planning-card"/);assert.match(html,/task-status-indicator/);assert.match(html,/data-plan-task="planning-only"/);assert.match(html,/보기 모드/);assert.ok(!html.includes('id="schedule-instructions"'));
  await click('data-action','calendar-tab','month');assert.match(nodes.get('#app').innerHTML,/class="bar-project"/);
  await click('data-action','calendar-edit');assert.match(nodes.get('#app').innerHTML,/data-plan-task="planning-only"/);assert.match(nodes.get('#app').innerHTML,/원하는 날짜로 끌어 놓기/);await click('data-action','task','planning-only');assert.equal(nodes.get('#editor').open,true);await click('data-action','close');
  const source={dataset:{planTask:'planning-only'},classList:{add(){},remove(){}}},board={dataset:{weekTimeline:weekRange(today()).start},getBoundingClientRect:()=>({left:0,right:700,width:700}),querySelector:()=>null};
  document.elementFromPoint=()=>({closest:()=>board});
  await listeners.pointerdown({target:{closest:s=>s==='[data-plan-task]'?source:null},button:0,pointerId:1,clientX:100,clientY:100});
  await listeners.pointermove({pointerId:1,clientX:250,clientY:100,cancelable:true,preventDefault(){}});
  await listeners.pointerup({pointerId:1,clientX:250,clientY:100});delete document.elementFromPoint;
  const saved=await item('tasks','planning-only');assert.equal(saved.start,shiftDay(weekRange(today()).start,2));assert.equal(saved.due,saved.start);assert.equal(saved.projectId,'gowoori');assert.equal(saved.status,'검토 요청');assert.deepEqual(saved.collaborators,['sy']);assert.ok(!nodes.get('#app').innerHTML.includes('data-plan-task="planning-only"'));assert.match(nodes.get('#app').innerHTML,/data-schedule-bar="planning-only"/);
 });
 await t.test('monthly date dragging persists only schedule fields through SQL and leaves inline metadata compact',async()=>{
  await click('data-action','calendar-edit');
  const before=await item('tasks','planning-only'),from=weekRange(before.start).start,to=shiftDay(from,7),classes={add(){},remove(){}};
  const board={dataset:{weekTimeline:from,monthWeek:'true'},getBoundingClientRect:()=>({left:0,right:700,width:700}),querySelector:()=>null};
  const destination={...board,dataset:{weekTimeline:to,monthWeek:'true'}};
  const bar={dataset:{scheduleBar:before.id},classList:classes,closest:selector=>selector==='[data-month-week]'?board:null};
  const target={closest:selector=>selector==='[data-schedule-bar]'?bar:null};
  document.elementFromPoint=()=>({closest:selector=>selector==='[data-month-week]'?destination:null});
  await listeners.pointerdown({target,button:0,pointerId:2,clientX:250,clientY:50});
  await listeners.pointermove({pointerId:2,clientX:250,clientY:200,cancelable:true,preventDefault(){}});
  await listeners.pointerup({pointerId:2,clientX:250,clientY:200});delete document.elementFromPoint;
  const after=await item('tasks',before.id);assert.equal(after.start,shiftDay(before.start,7));assert.equal(after.due,shiftDay(before.due,7));
  for(const key of ['status','projectId','visibility','assignee','collaborators','note','url','dependencies'])assert.deepEqual(after[key],before[key]);
  assert.match(nodes.get('#app').innerHTML,/class="bar-meta"/);assert.match(nodes.get('#app').innerHTML,/class="planning-meta"/);assert.equal((await pg.repository.load()).state.history.length,0);
  await click('data-action','calendar-view');
 });
 await t.test('team calendar shows shared work of other members and supports a member filter without a schedule button',async()=>{
  await click('data-action','task');await submit('task',{title:'승연 단독 일정',visibility:'shared',assignee:'sy',projectId:'gowoori',status:'예정',priority:'보통',hours:'1',kpiId:'',url:'',note:'함께 확인할 내용',start:today(),due:today()},'team-only');
  await click('data-nav','calendar');assert.match(nodes.get('#app').innerHTML,/팀 캘린더/);assert.match(nodes.get('#app').innerHTML,/승연 단독 일정/);assert.ok(!nodes.get('#app').innerHTML.includes('일정 잡기'));
  await listeners.change({target:{id:'calendar-member',value:'sj',dataset:{}}});assert.ok(!nodes.get('#app').innerHTML.includes('승연 단독 일정'));
  await listeners.change({target:{id:'calendar-member',value:'sy',dataset:{}}});assert.match(nodes.get('#app').innerHTML,/승연 단독 일정/);
  await click('data-action','task','team-only');assert.match(nodes.get('#editor').innerHTML,/함께 확인할 내용/);await click('data-action','close');
  await listeners.change({target:{id:'calendar-member',value:'',dataset:{}}});
 });
 await t.test('completed tasks retain title priority chips in both calendars without rendering writes',async()=>{
  await listeners.change({target:{id:'',dataset:{status:'team-only'},value:'완료'}});
  const before=await pg.repository.load();await click('data-nav','calendar');
  await click('data-action','calendar-tab','month');let html=nodes.get('#app').innerHTML;assert.match(html,/data-schedule-bar="team-only"/);assert.match(html,/schedule-completed/);assert.match(html,/업무 상태: 완료/);assert.match(html,/task-priority-chip priority-normal/);await click('data-action','calendar-tab','week');assert.match(nodes.get('#app').innerHTML,/완료 [0-9]+개/);await click('data-action','calendar-tab','month');
  await click('data-action','calendar-edit');html=nodes.get('#app').innerHTML;assert.match(html,/data-schedule-bar="team-only"/);assert.match(html,/업무 상태: 완료/);assert.match(html,/bar-title-line/);
  assert.deepEqual((await pg.repository.load()).state,before.state);
 });
 await t.test('pasted date and multiple project links reach the SQL archive and each task without new projects',async()=>{
  for(const [id,title] of [['multi-alpha','ALPHA 서비스소개서'],['multi-beta','BETA 제품']]){await click('data-action','project');await submit('project',{title,goal:'',owner:'sj',start:'',due:''},id);}
  await click('data-nav','minutes');const sections=new Map(['[data-intake]','[data-meeting-projects]','[data-meeting-tasks]','[data-meeting-date-status]'].map(k=>[k,{innerHTML:'',textContent:''}]));
  const values={title:'여러 프로젝트 검증',meetingDate:today(),body:'회의일자: 2026년 10월 8일 (목)\n후속 업무\n- 양승연: ALPHA 서비스소개서 신뢰감있는 방향으로 개선하기\n- 최재희: BETA 제품 자료 정리하기',meetingProjectSelection:'1',meetingProject:['multi-alpha','multi-beta'],generateTasks:'on'};
  const date={get value(){return values.meetingDate;},set value(v){values.meetingDate=v;}},title={get value(){return values.title;},set value(v){values.title=v;}};
  const form={id:'minutes-form',values,querySelector:s=>s==='[name=meetingDate]'?date:s==='[name=title]'?title:sections.get(s)};nodes.set('#minutes-form',form);
  await listeners.input({target:{name:'body',value:values.body,closest:s=>s==='#minutes-form'||s==='form'?form:null}});
  assert.equal(values.meetingDate,'2026-10-08');assert.match(sections.get('[data-meeting-projects]').innerHTML,/value="multi-alpha" checked/);assert.match(sections.get('[data-meeting-projects]').innerHTML,/value="multi-beta" checked/);
  assert.match(sections.get('[data-intake]').innerHTML,/ALPHA 서비스 소개서 개선/);
  values.draft=[...sections.get('[data-intake]').innerHTML.matchAll(/name="draft" value="([^"]+)"/g)].map(m=>m[1]);assert.equal(values.draft.length,2);
  const count=(await pg.repository.load()).state.projects.length;
  await listeners.submit({preventDefault(){},target:form});const result=await pg.repository.load(),record=result.state.minutes.find(m=>m.title===values.title);assert.ok(record);assert.equal(record.meetingDate,'2026-10-08');assert.deepEqual(new Set(record.projectIds),new Set(['multi-alpha','multi-beta']));assert.equal(result.state.projects.length,count);
  const linked=result.state.tasks.filter(t=>record.taskIds.includes(t.id));assert.deepEqual(new Set(linked.map(t=>t.projectId)),new Set(['multi-alpha','multi-beta']));assert.equal(linked.find(t=>t.projectId==='multi-alpha').title,'ALPHA 서비스 소개서 개선');assert.match(linked.find(t=>t.projectId==='multi-alpha').note,/신뢰감있는 방향/);
  await click('data-action','minutes-edit',record.id);assert.match(nodes.get('#editor').innerHTML,/value="multi-alpha" checked/);assert.match(nodes.get('#editor').innerHTML,/value="multi-beta" checked/);
  await submit('minutes',{...record,meetingProjectSelection:'1',meetingProject:['multi-beta'],task:record.taskIds},record.id);const edited=await item('minutes',record.id);assert.deepEqual(edited.projectIds,['multi-beta']);assert.deepEqual(edited.taskIds,[linked.find(t=>t.projectId==='multi-beta').id]);nodes.delete('#minutes-form');
 });
 await t.test('meeting links separate completed project selection, save explicit selections and preserve historical links',async()=>{
  for(const [id,title] of [['link-open','진행 연결 프로젝트'],['link-closed','완료 연결 프로젝트']]){await click('data-action','project');await submit('project',{title,goal:'',owner:'sj',start:'',due:''},id);}
  for(const [id,title,status,projectId] of [['link-active-task','남은 연결 업무','진행 중','link-open'],['link-done-task','완료 연결 업무','완료','link-open'],['link-old-task','기존 완료 프로젝트 업무','완료','link-closed']]){await click('data-action','task');await submit('task',{title,visibility:'shared',assignee:'sj',projectId,status,priority:'보통',start:'',due:'',hours:'0',kpiId:'',url:'',note:''},id);}
  const create=values=>listeners.submit({preventDefault(){},target:{id:'minutes-form',values}});
  await create({title:'완료 전 기록',meetingDate:today(),projectId:'link-closed',task:['link-old-task'],body:'기존 연결을 보존합니다.'});
  const old=(await pg.repository.load()).state.minutes.find(m=>m.title==='완료 전 기록');
  await click('data-action','project-toggle','link-closed');await click('data-nav','minutes');
  let html=nodes.get('#app').innerHTML;const choices=html.split('data-meeting-projects>')[1].split('</fieldset>')[0];assert.ok(!choices.includes('value="link-closed"'));assert.match(choices,/value="link-open"/);
  await create({title:'상태별 연결 기록',meetingDate:today(),projectId:'link-open',task:['link-active-task','link-done-task','link-old-task'],body:'업무 연결을 확인합니다.'});
  const record=(await pg.repository.load()).state.minutes.find(m=>m.title==='상태별 연결 기록');assert.deepEqual(new Set(record.taskIds),new Set(['link-active-task','link-done-task']));
  await click('data-action','minutes-edit',record.id);html=nodes.get('#editor').innerHTML;
  const work=html.split('data-completed-projects')[0],closed=html.split('data-completed-projects')[1];
  assert.match(work,/name="task" value="link-active-task" checked/);assert.match(work,/name="task" value="link-done-task" checked/);assert.ok(!html.includes('value="link-old-task"'));
  assert.match(closed,/완료된 프로젝트에 연결/);assert.match(closed,/type="checkbox" name="meetingProject" value="link-closed"/);assert.ok(!html.includes('완료된 업무에 연결'));
  await submit('minutes',{...record,meetingProjectSelection:'1',meetingProject:['link-open'],task:['link-active-task','link-done-task']},record.id);assert.deepEqual(new Set((await item('minutes',record.id)).taskIds),new Set(['link-active-task','link-done-task']));
  await click('data-action','minutes-edit',old.id);html=nodes.get('#editor').innerHTML;assert.match(html,/type="checkbox" name="meetingProject" value="link-closed" checked/);
  await submit('minutes',{...old,meetingProjectSelection:'1',meetingProject:['link-closed'],task:['link-old-task']},old.id);assert.deepEqual((await item('minutes',old.id)).taskIds,['link-old-task']);await click('data-action','close');
  const sections=new Map(['[data-intake]','[data-meeting-projects]','[data-meeting-tasks]','[data-meeting-date-status]'].map(k=>[k,{innerHTML:'',textContent:''}]));
  const form={id:'minutes-form',values:{title:'완료 사업 후속',meetingDate:today(),body:'프로젝트: 완료 연결 프로젝트\n후속 업무\n- 정승재: 완료 연결 프로젝트 결과 정리하기',meetingProjectSelection:'1'},querySelector:s=>sections.get(s)};nodes.set('#minutes-form',form);
  await listeners.input({target:{name:'body',value:form.values.body,closest:s=>s==='#minutes-form'||s==='form'?form:null}});
  assert.ok(!sections.get('[data-meeting-projects]').innerHTML.includes('value="link-closed"'));assert.ok(!sections.get('[data-intake]').innerHTML.includes('value="link-closed"'));nodes.delete('#minutes-form');
  await create({title:'완료 프로젝트 신규 연결',meetingDate:today(),meetingProjectSelection:'1',meetingProject:['link-closed'],body:'완료 프로젝트의 사후 회의 기록'});const saved=(await pg.repository.load()).state.minutes.find(m=>m.title==='완료 프로젝트 신규 연결');assert.deepEqual(saved.projectIds,['link-closed']);
 });
 await t.test('new and edited issues persist a separate reviewer role and show it on cards and calendar',async()=>{
  await click('data-action','task');assert.match(nodes.get('#editor').innerHTML,/검토자 \(선택\)/);assert.match(nodes.get('#editor').innerHTML,/name="reviewer"/);assert.deepEqual([...nodes.get('#editor').innerHTML.matchAll(/name="reviewer" value="([a-z]+)"/g)].map(m=>m[1]),['ceo','sj','heo','jang']);await submit('task',{title:'이전 검토자 유지',visibility:'shared',projectId:'p',status:'예정',priority:'보통',start:'',due:'',hours:'0',kpiId:'',url:'',note:'',collaborator:['sy'],reviewer:['jh']},'legacy-reviewer');await click('data-action','task','legacy-reviewer');assert.match(nodes.get('#editor').innerHTML,/name="reviewer" value="jh" checked/);assert.ok(!nodes.get('#editor').innerHTML.includes('name="reviewer" value="sy"'));await submit('task',{title:'이전 검토자 유지',visibility:'shared',projectId:'p',status:'예정',priority:'보통',start:'',due:'',hours:'0',kpiId:'',url:'',note:'',collaborator:['sy'],reviewer:[]},'legacy-reviewer');assert.deepEqual((await item('tasks','legacy-reviewer')).reviewers,[]);await click('data-action','task');
  const values={title:'검토 역할 저장 확인',visibility:'shared',projectId:'p',status:'진행 중',priority:'보통',start:today(),due:today(),hours:'1',kpiId:'',url:'',note:'',collaborator:['jh','sy'],reviewer:['sj']};
  await submit('task',values,'reviewer-ui-task');assert.deepEqual((await item('tasks','reviewer-ui-task')).reviewers,['sj']);
  await click('data-nav','collab');await listeners.change({target:{id:'assignee-filter',value:'',dataset:{}}});assert.match(nodes.get('#app').innerHTML,/검토자: 정승재/);
  await click('data-nav','calendar');await listeners.change({target:{id:'calendar-member',value:'',dataset:{}}});assert.match(nodes.get('#app').innerHTML,/reviewer-chip/);
  await click('data-action','calendar-edit');await click('data-action','task','reviewer-ui-task');assert.match(nodes.get('#editor').innerHTML,/name="reviewer" value="sj" checked/);
  await submit('task',{...values,reviewer:['ceo']},'reviewer-ui-task');assert.deepEqual((await item('tasks','reviewer-ui-task')).reviewers,['ceo']);
  await click('data-action','task','reviewer-ui-task');assert.match(nodes.get('#editor').innerHTML,/name="reviewer" value="heo"[^>]*><span>허이사님/);assert.match(nodes.get('#editor').innerHTML,/name="reviewer" value="jang"[^>]*><span>장팀장님/);assert.doesNotMatch(nodes.get('#editor').innerHTML,/name="collaborator" value="heo"/);assert.doesNotMatch(nodes.get('#editor').innerHTML,/name="reason"/);
  await submit('task',{...values,reviewer:['heo','jang']},'reviewer-ui-task');assert.deepEqual((await item('tasks','reviewer-ui-task')).reviewers,['heo','jang']);
  await click('data-nav','collab');await listeners.change({target:{id:'assignee-filter',value:'',dataset:{}}});assert.match(nodes.get('#app').innerHTML,/검토자: 허이사님 · 장팀장님/);
  await click('data-action','task','reviewer-ui-task');await submit('task',{...values,reviewer:[]},'reviewer-ui-task');assert.deepEqual((await item('tasks','reviewer-ui-task')).reviewers,[]);
 });
 await t.test('delivery paste creates one project-linked issue and preserves original archive, then links subsequent delivery without duplicates',async()=>{
  await click('data-action','project');await submit('project',{title:'MYMAM',goal:'',owner:'sj',start:'',due:''},'delivery-project');
  const body='마이맘 랜딩페이지 작업본 전달드립니다.\n\n확인용 미리보기: https://example.test/preview\n연결이 필요한 부분\n1. 접수 API 연결\n2. 주소검색 연결\n3. 이미지 경로 수정';
  const create=values=>listeners.submit({preventDefault(){},target:{id:'minutes-form',values}});
  await click('data-nav','minutes');const before=await pg.repository.load();
  await create({title:'',body,meetingDate:today(),projectId:'',generateTasks:'on'});
  const after=await pg.repository.load(),record=after.state.minutes.find(m=>m.body===body),task=after.state.tasks.find(t=>t.title==='MY MAM 랜딩페이지 제작');
  assert.ok(record);assert.ok(task);assert.equal(after.state.tasks.length,before.state.tasks.length+1);assert.equal(after.state.projects.length,before.state.projects.length);
  assert.equal(task.projectId,'delivery-project');assert.equal(task.assignee,'');assert.equal(task.due,'');assert.deepEqual(record.taskIds,[task.id]);assert.equal(record.body,body);
  await create({title:'후속 전달 기록',body,meetingDate:today(),projectId:'',generateTasks:'on'});
  const repeated=await pg.repository.load(),followup=repeated.state.minutes.find(m=>m.title==='후속 전달 기록');assert.equal(repeated.state.tasks.length,after.state.tasks.length);assert.deepEqual(followup.taskIds,[task.id]);assert.equal(followup.body,body);
  await click('data-action','task',task.id);assert.match(nodes.get('#editor').innerHTML,/minute-summary/);assert.match(nodes.get('#editor').innerHTML,/minute-date/);assert.match(nodes.get('#editor').innerHTML,/후속 전달 기록/);await click('data-action','close');
 });
 await t.test('view-mode keyboard movement and any touch or pen scrolling never write a schedule',async()=>{
  await click('data-action','close');await click('data-nav','calendar');await click('data-action','calendar-view');
  const before=await pg.repository.load(),from=weekRange(today()).start,to=shiftDay(from,7),classes={add(){},remove(){}};
  const board={dataset:{weekTimeline:from,monthWeek:'true'},getBoundingClientRect:()=>({left:0,right:700,width:700}),querySelector:()=>null},destination={...board,dataset:{weekTimeline:to,monthWeek:'true'}};
  const bar={dataset:{scheduleBar:'weekly-this'},classList:classes,closest:s=>s==='[data-month-week]'?board:null},target={closest:s=>s==='[data-schedule-bar]'?bar:null};
  document.elementFromPoint=()=>({closest:s=>s==='[data-month-week]'?destination:null});
  for(const [mode,pointerType]of [['calendar-view','touch'],['calendar-view','pen'],['calendar-edit','touch'],['calendar-edit','pen']]){
   await click('data-action',mode);await listeners.pointerdown({target,button:0,pointerType,pointerId:40,clientX:250,clientY:50});await listeners.pointermove({pointerId:40,pointerType,clientX:350,clientY:200,cancelable:true,preventDefault(){}});await listeners.pointerup({pointerId:40,pointerType,clientX:350,clientY:200});
  }
  await click('data-action','calendar-view');await listeners.keydown({key:'ArrowRight',target,preventDefault(){}});delete document.elementFromPoint;
  await click('data-action','mobile-week','next');await click('data-action','calendar-tab','month');await click('data-action','month-day','2026-11-01');assert.match(nodes.get('#app').innerHTML,/2026년 11월/);assert.match(nodes.get('#app').innerHTML,/11-01 업무/);assert.deepEqual((await pg.repository.load()).state,before.state);
 });
 await t.test('a mouse picks up a task and moves it to another day without entering edit mode',async()=>{
  await click('data-nav','calendar');await click('data-action','calendar-view');await click('data-action','calendar-tab','month');
  const before=await item('tasks','weekly-this'),from=weekRange(before.start).start,classes={add(){},remove(){}};
  const board={dataset:{weekTimeline:from,monthWeek:'true'},getBoundingClientRect:()=>({left:0,right:700,width:700}),querySelector:()=>null};
  const bar={dataset:{scheduleBar:before.id},classList:classes,closest:s=>s==='[data-month-week]'?board:null},target={closest:s=>s==='[data-schedule-bar]'?bar:null};
  document.elementFromPoint=()=>({closest:s=>s==='[data-month-week]'?board:null});
  const drag=async(a,b)=>{await listeners.pointerdown({target,button:0,pointerType:'mouse',pointerId:41,clientX:a,clientY:50});await listeners.pointermove({pointerId:41,pointerType:'mouse',clientX:b,clientY:50,cancelable:true,preventDefault(){}});await listeners.pointerup({pointerId:41,pointerType:'mouse',clientX:b,clientY:50});};
  await drag(250,450);const after=await item('tasks',before.id);assert.equal(after.start,shiftDay(before.start,2));assert.equal(after.due,shiftDay(before.due,2));
  assert.deepEqual({...after,start:before.start,due:before.due},before);assert.match(nodes.get('#app').innerHTML,/is-viewing/);
  await drag(450,250);assert.deepEqual(await item('tasks',before.id),before);delete document.elementFromPoint;
 });
 await t.test('unscheduled weekly queue drop uses today and persists the same task with its original roles and content',async()=>{
  await click('data-action','close');await click('data-nav','calendar');await click('data-action','calendar-view');await click('data-action','calendar-tab','week');
  const values={title:'주간 영역 배정 확인',visibility:'shared',projectId:'gowoori',status:'검토 요청',priority:'높음',collaborator:['sj','sy'],reviewer:['jh'],start:'',due:'',hours:'2',kpiId:'',url:'',note:'원래 업무 설명 보존'};
  await click('data-action','task');await submit('task',values,'weekly-assign');assert.ok(!nodes.get('#app').innerHTML.includes('data-week-drop='));
  await click('data-action','calendar-edit');let html=nodes.get('#app').innerHTML;assert.match(html,/data-week-drop=/);assert.ok(html.indexOf('unscheduled-tray')<html.indexOf('work-week-grid'));assert.ok(!html.includes('week-drop-hint'));assert.ok(!html.includes('놓으면'));
  const before=await pg.repository.load(),taskBefore=await item('tasks','weekly-assign'),source={dataset:{planTask:'weekly-assign'},classList:{add(){},remove(){}}},week={dataset:{weekDrop:weekRange(today()).start},classList:{add(){},remove(){}}};
  document.elementFromPoint=()=>({closest:s=>s==='[data-week-drop]'?week:null});
  const target={closest:s=>s==='[data-plan-task]'?source:null};
  await listeners.pointerdown({target,button:0,pointerType:'touch',pointerId:61,clientX:100,clientY:100});await listeners.pointermove({pointerId:61,clientX:250,clientY:250,cancelable:true,preventDefault(){}});await listeners.pointerup({pointerId:61,clientX:250,clientY:250});assert.deepEqual((await pg.repository.load()).state,before.state);
  await listeners.pointerdown({target,button:0,pointerType:'mouse',pointerId:62,clientX:100,clientY:100});await listeners.pointermove({pointerId:62,clientX:250,clientY:250,cancelable:true,preventDefault(){}});await listeners.pointerup({pointerId:62,clientX:250,clientY:250});delete document.elementFromPoint;
  const after=await pg.repository.load(),saved=await item('tasks','weekly-assign');assert.equal(after.state.tasks.length,before.state.tasks.length);assert.equal(saved.start,today());assert.equal(saved.due,today());for(const key of ['title','note','projectId','assignee','collaborators','reviewers','status','priority','hours','visibility'])assert.deepEqual(saved[key],taskBefore[key]);assert.ok(!nodes.get('#app').innerHTML.includes('data-plan-task="weekly-assign"'));assert.match(nodes.get('#app').innerHTML,/data-week-task="weekly-assign"/);
  await click('data-action','calendar-view');assert.ok(!nodes.get('#app').innerHTML.includes('data-week-drop='));
 });
 await t.test('compact cards omit absent descriptions and collect only incomplete visible work below the month',async()=>{
  await click('data-action','close');await click('data-nav','calendar');await click('data-action','calendar-view');
  const values={title:'간단 업무 확인',visibility:'shared',projectId:'gowoori',status:'진행 중',priority:'높음',collaborator:['sj','sy'],reviewer:['jh'],start:today(),due:today(),hours:'2',kpiId:'',url:'',note:''};
  await click('data-action','task');await submit('task',values,'compact-empty');
  await click('data-action','task');await submit('task',{...values,title:'지난 마감 확인',start:shiftDay(today(),-3),due:shiftDay(today(),-1)},'compact-late');
  let html=nodes.get('#app').innerHTML,card=html.match(/<article[^>]*data-week-task="compact-empty"[^>]*>[\s\S]*?<\/article>/)[0];
  assert.ok(!card.includes('week-card-description'));assert.ok(!html.includes('아직 작성된 업무 설명이 없습니다.'));assert.match(html,/판옵티콘 PM weekly 업무관리/);assert.match(card,/avatar-sj[^>]*>승</);
  assert.ok(html.indexOf('class="incomplete-work"')>html.indexOf('class="work-month"'));let collection=html.slice(html.indexOf('data-incomplete-list'));
  assert.match(collection,/data-week-task="compact-empty"/);assert.match(collection,/is-overdue[^>]*data-week-task="compact-late"/);assert.ok(!collection.includes('is-completed'));assert.match(collection,/마감일 경과/);
  await listeners.change({target:{id:'calendar-member',value:'jh',dataset:{}}});collection=nodes.get('#app').innerHTML.split('data-incomplete-list')[1];assert.ok(!collection.includes('data-week-task="compact-empty"'));
  await listeners.change({target:{id:'calendar-member',value:'',dataset:{}}});
 });
 await t.test('quick complete updates only status and completion date, stays on calendar and never opens an editor',async()=>{
  await click('data-action','calendar-tab','month');await click('data-action','month-today');await click('data-action','calendar-tab','week');const before=await item('tasks','compact-empty');await click('data-action','task-complete','compact-empty');const saved=await item('tasks','compact-empty');
  assert.equal(saved.status,'완료');assert.equal(saved.completedAt,today());assert.deepEqual({...saved,status:before.status,completedAt:before.completedAt},before);assert.equal(nodes.get('#editor').open,false);
  const html=nodes.get('#app').innerHTML,card=html.match(/<article[^>]*data-week-task="compact-empty"[^>]*>[\s\S]*?<\/article>/)[0];assert.match(card,/is-completed/);assert.ok(!card.includes('data-action="task-complete"'));assert.ok(!html.split('data-incomplete-list')[1].includes('data-week-task="compact-empty"'));await click('data-action','calendar-tab','month');assert.match(nodes.get('#app').innerHTML,/schedule-completed[^>]*data-schedule-bar="compact-empty"/);await click('data-action','calendar-tab','week');
  const snapshot=await pg.repository.load();await click('data-action','task-complete','compact-empty');assert.deepEqual((await pg.repository.load()).state,snapshot.state);
  await click('data-nav','calendar');assert.match(nodes.get('#app').innerHTML,/is-completed[^>]*data-week-task="compact-empty"/);
 });
 await t.test('quick complete rejects a stale version without overwriting another edit',async()=>{
  const snapshot=await pg.repository.load(),task=snapshot.state.tasks.find(x=>x.id==='compact-late');
  await mutate(pg.repository,{action:{type:'task.save',value:{...task,note:'다른 작성자의 내용'}},revision:snapshot.state.revision,baseVersion:snapshot.versions['tasks:compact-late']},'sj');
  await click('data-action','task-complete','compact-late');assert.match(nodes.get('#toast').textContent,/다른 사람이 먼저 수정/);const saved=await item('tasks','compact-late');assert.equal(saved.note,'다른 작성자의 내용');assert.equal(saved.status,'진행 중');
 });
 await pg.close();
});
