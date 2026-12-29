'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm')
const md=require('../public/md.js')
function section(source,start){const a=source.indexOf(start),b=source.indexOf('\n}',a);assert.ok(a>=0&&b>a,start);return source.slice(a,b+2)}
for(const file of ['public/app.js','public/desktop/desktop.js']){
 test(file+': a long question has a short card, a whole-card answer entry, and full safe Markdown in its modal',()=>{
  const source=fs.readFileSync(file,'utf8').replaceAll('\r\n','\n'),desktop=file.includes('/desktop/')
  const question={rpcId:'rpc-long',sessionId:'S',questions:[{id:'choice',header:'选择能力',question:'**完整的问题** [差异表](团队/差异表.md)\n'+('长说明 '.repeat(300))+'<img src=x onerror=bad>',multiSelect:true,options:[{label:'能力一',description:'详细说明'},{label:'能力二'}]}]}
  const button={dataset:{sessionQuestion:'rpc-long'},addEventListener:(event,fn)=>button[event]=fn},els=new Map()
  const $=id=>{if(!els.has(id))els.set(id,{innerHTML:'',scrollTop:12,classList:{toggle(){},remove(){},add(){}},querySelectorAll:selector=>selector==='[data-session-question]'?[button]:[]});return els.get(id)}
  const ctx=vm.createContext({state:{current:'S',approvals:[],questions:[question]},$,window:{mdToHtml:md},esc:s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),t:key=>key,fitQuestionViewport(){}})
  for(const fn of ['function cuaQuestion(','function questionSummary(','function questionMarkup(','function openQuestionModal(',desktop?'function renderSessionPendingDesktop(':'function renderSessionPending('])vm.runInContext(section(source,fn),ctx)
  ctx[desktop?'renderSessionPendingDesktop':'renderSessionPending']()
  const card=$('session-pending').innerHTML
  assert.match(card,/<button type="button"[^>]+data-session-question/);assert.ok(card.length<1000);assert.doesNotMatch(card,/onerror/)
  button.click();const body=$('question-body').innerHTML
  assert.match(body,/<strong>完整的问题<\/strong>/);assert.match(body,/data-dsh-file-path="团队\/差异表.md"/)
  assert.match(body,/type="checkbox"/);assert.match(body,/能力二/);assert.doesNotMatch(body,/<img/);assert.ok(body.length>question.questions[0].question.length)
  assert.equal($('question-body').scrollTop,0)
 })
}
test('question Markdown keeps embedded HTML/UI fences as source',()=>{
 for(const code of ['```html\n<button onclick="bad()">bad</button>\n```','```dsh-ui\n{"type":"text","content":"test"}\n```']){
  const html=md(code,{richContent:false});assert.match(html,/<pre><code>/);assert.doesNotMatch(html,/<iframe|class="genui/)
 }
})
test('a question resolved on another device closes only that question dialog',()=>{
 const source=fs.readFileSync('public/app.js','utf8').replaceAll('\r\n','\n'),hidden=[]
 const ctx=vm.createContext({state:{questions:[{rpcId:'old'},{rpcId:'new'}],questionModal:{rpcId:'new'}},$:id=>({classList:{add:()=>hidden.push(id)}}),clearPendingNotification(){},renderPending(){}})
 vm.runInContext(section(source,'function onMuxFrame('),ctx)
 ctx.onMuxFrame({payload:{type:'question/resolved',questionRpcId:'old'}});assert.equal(hidden.length,0);assert.equal(ctx.state.questions.length,1)
 ctx.onMuxFrame({payload:{type:'question/resolved',questionRpcId:'new'}});assert.deepEqual(hidden,['modal-question']);assert.equal(ctx.state.questionModal,null)
})
test('an exact notification request opens only its own question and stale requests never fall back',async()=>{
 const source=fs.readFileSync('public/app.js','utf8').replaceAll('\r\n','\n'),calls=[]
 const qA={rpcId:'Q-A',sessionId:'S',questions:[{id:'a',question:'A'}]}
 const qB={rpcId:'Q-B',sessionId:'S',questions:[{id:'b',question:'B'}]}
 const a1={approvalId:'A-1',sessionId:'S'}
 let pendingRaw='',valid=true
 const state={server:'host-A',token:'token-A',servers:[],groupActive:{},byId:new Map([['S',{}]]),current:'',questions:[qA,qB],approvals:[a1]}
 const bridge={getPendingNavigation:()=>pendingRaw,matchesPendingNavigation:()=>true,acknowledgePendingNavigation:()=>{pendingRaw=''}}
 const ctx=vm.createContext({state,window:{NativeBackground:bridge},pendingNavigationBusy:false,pendingNavigationReady:true,JSON,bgBase:()=>state.server,serverToken:s=>s.token,captureConnection:()=>({valid:()=>valid}),LS:{set(){}},saveServers(){},syncBgConfig(){},renderServers(){},openStreams(){},refreshSessions:async()=>{},openSession:async id=>{calls.push('open:'+id);state.current=id},openQuestionModal:q=>calls.push('question:'+q.rpcId),toast:msg=>calls.push('toast:'+msg),t:key=>key,showView(){}})
 vm.runInContext(section(source,'async function openPendingNavigation('),ctx)
 const click=async extra=>{calls.length=0;state.current='';pendingRaw=JSON.stringify({identity:'identity-A',sessionId:'S',...(extra||{})});await ctx.openPendingNavigation();return calls.slice()}
 assert.deepEqual(await click({request:'question:Q-B'}),['open:S','question:Q-B'])
 assert.deepEqual(await click({request:'question:Q-DONE'}),['open:S','toast:notify.requestNotFound'])
 ctx.window.DshSessionDeck={focusApproval:id=>calls.push('approval:'+id)}
 assert.deepEqual(await click({request:'approval:A-1'}),['open:S','approval:A-1'])
 assert.deepEqual(await click({request:'approval:gone'}),['open:S','toast:notify.requestNotFound'])
 assert.deepEqual(await click({request:'unknown:Q-B'}),['open:S'],'unknown request kinds stay on the session')
 assert.deepEqual(await click({task:true}),['open:S'],'task notifications never open a question')
 assert.deepEqual(await click({requestOverflow:true}),['open:S'],'an overlong request id degrades to the session only')
 assert.deepEqual(await click(),['open:S','question:Q-A'],'legacy notification without a request id keeps opening the session question')
})
test('a host or session switch while openSession is pending suppresses request routing and stale feedback',async()=>{
 const source=fs.readFileSync('public/app.js','utf8').replaceAll('\r\n','\n'),calls=[]
 const qB={rpcId:'Q-B',sessionId:'S',questions:[{id:'b',question:'B'}]}
 let release,valid=true,pendingRaw=''
 const state={server:'host-A',token:'token-A',servers:[],groupActive:{},byId:new Map([['S',{}],['OTHER',{}]]),current:'',questions:[qB],approvals:[]}
 const bridge={getPendingNavigation:()=>pendingRaw,matchesPendingNavigation:()=>true,acknowledgePendingNavigation:()=>{pendingRaw=''}}
 const ctx=vm.createContext({state,window:{NativeBackground:bridge},pendingNavigationBusy:false,pendingNavigationReady:true,JSON,bgBase:()=>state.server,serverToken:s=>s.token,captureConnection:()=>({valid:()=>valid}),LS:{set(){}},saveServers(){},syncBgConfig(){},renderServers(){},openStreams(){},refreshSessions:async()=>{},openSession:async id=>{calls.push('open:'+id);await new Promise(r=>release=r)},openQuestionModal:q=>calls.push('question:'+q.rpcId),toast:msg=>calls.push('toast:'+msg),t:key=>key,showView(){}})
 vm.runInContext(section(source,'async function openPendingNavigation('),ctx)
 const start=async extra=>{calls.length=0;state.current='';release=null;pendingRaw=JSON.stringify({identity:'identity-A',sessionId:'S',...(extra||{})});const pending=ctx.openPendingNavigation();for(let i=0;i<20&&!release;i++)await Promise.resolve();assert.ok(release,'openSession should be pending');return {pending}}
 const finish=async pending=>{const resume=release;release=null;resume();await pending}
 const hostSwitch=await start({request:'question:Q-B'});valid=false;state.current='S';await finish(hostSwitch.pending)
 assert.deepEqual(calls,['open:S'],'a host switch with the same session id must not open a question')
 valid=true;const sessionSwitch=await start({request:'question:Q-DONE'});state.current='OTHER';await finish(sessionSwitch.pending)
 assert.deepEqual(calls,['open:S'],'a different session must not receive stale feedback')
})
test('unknown notification feedback is localized in both languages',()=>{
 const html=fs.readFileSync('public/index.html','utf8')
 assert.equal((html.match(/'notify\.requestNotFound'/g)||[]).length,2)
})
test('notification clicks select their own host and session, while stale async navigation cannot switch the user back',async()=>{
 const source=fs.readFileSync('public/app.js','utf8').replaceAll('\r\n','\n'),raw=JSON.stringify({identity:'identity-B',sessionId:'B'}),calls=[]
 let release,valid=true,pendingRaw=raw
 const state={server:'host-A',token:'token-A',servers:[{url:'host-B',token:'token-B',group:'g',id:'B'}],groupActive:{},byId:new Map([['B',{}]])}
 const bridge={getPendingNavigation:()=>pendingRaw,matchesPendingNavigation:(base,token,id)=>base==='host-B'&&token==='token-B'&&id==='identity-B',acknowledgePendingNavigation:()=>{calls.push('ack');pendingRaw=''}}
 const ctx=vm.createContext({state,window:{NativeBackground:bridge},pendingNavigationBusy:false,pendingNavigationReady:true,JSON,bgBase:()=>state.server,serverToken:s=>s.token,captureConnection:()=>({valid:()=>valid}),LS:{set(){}},saveServers(){},syncBgConfig(){},renderServers(){},openStreams:()=>calls.push('streams'),refreshSessions:()=>new Promise(r=>release=r),openSession:id=>calls.push(id),toast(){},t:key=>key,showView(){}})
 vm.runInContext(section(source,'async function openPendingNavigation('),ctx)
 const pending=ctx.openPendingNavigation();assert.equal(state.server,'host-B');assert.equal(state.token,'token-B');valid=false;release();await pending;assert.deepEqual(calls,['streams','ack'])
 valid=true;await ctx.openPendingNavigation();assert.deepEqual(calls,['streams','ack'])
 pendingRaw=raw;const next=ctx.openPendingNavigation();release();await next;assert.deepEqual(calls,['streams','ack','ack','B'])
})

for (const file of ['public/app.js', 'public/desktop/desktop.js']) {
 test(file + ': CUA scopes, safe details, exact single answers and ordinary lookalikes', async () => {
  const source = fs.readFileSync(file, 'utf8').replaceAll('\r\n','\n')
  let selected = [], response
  const body = { classList:{remove(){},add(){}}, querySelectorAll:()=>selected.map(value=>({value})), querySelector:()=>({value:'custom'}) }
  const ctx = vm.createContext({
    state:{questions:[]}, renderPending(){}, window:{DshCua:require('../public/cua.js'),I18N:{lang:'zh'},mdToHtml:md}, $:()=>body, fitQuestionViewport(){},
    esc:s=>String(s).replaceAll('<','&lt;'), t:key=>key, toast(){}, captureConnection:()=>({valid:()=>true}),
    respond:async (_, payload)=>{ response = payload; return false }
  })
  for (const fn of ['function cuaQuestion(', 'function questionMarkup(', 'function openQuestionModal(', 'async function submitQuestion('])
    vm.runInContext(section(source,fn),ctx)
  const show = item => {
    ctx.state.questions=[{questions:[item]}]
    ctx.openQuestionModal(ctx.state.questions[0])
    return body.innerHTML
  }
  const intent = {kind:'approval', subject:{name:'<img>'}, approve:'Allow', reject:'Deny', remember:{approve:'Always',reject:'Never'}}
  const item = {id:'cua-app-access', multiSelect:true, detail:'<script>\n'+'x'.repeat(4000)+'end', intent,
    options:['Never','Deny','Allow','Always'].map(label=>({label}))}
  const html = show(item)
  assert.match(html,/访问此应用.*&lt;img>/)
  assert.match(html,/&lt;script>\nx{4000}end/)
  assert.match(html,/本会话允许/)
  assert.match(html,/始终拒绝.*Never/)
  assert.match(html,/始终允许.*Always/)
  assert.equal(html.match(/type="radio"/g).length,4)
  assert.doesNotMatch(html,/textarea|checkbox|<script|<img/)
  for (selected of [[],['Always','Never'],['fake']]) {
    await ctx.submitQuestion()
    assert.equal(response,undefined)
  }
  selected = ['Never']
  await ctx.submitQuestion()
  assert.equal(JSON.stringify(response.answer.answers),JSON.stringify([{id:item.id,selected}]))
  ctx.window.I18N.lang = 'en'
  const system = show({...item,id:'cua-system-input',intent:{...intent,remember:null,subject:null},options:item.options.slice(1,3)})
  assert.match(system,/system-wide mouse and keyboard/)
  assert.match(system,/Allow for this session/)
  assert.doesNotMatch(system,/textarea|remember/)
  const first = {id:'cua-first-use',detail:'Read this',options:[{label:'OK'}]}
  assert.match(show(first),/Read this[\s\S]*I understand/)
  assert.doesNotMatch(show(first),/textarea/)
  for (const fake of [{...first,detail:''},{...first,options:item.options},{...item,intent:null},
      {...item,intent:{...intent,kind:'other'}},{...item,intent:{...intent,reject:'unknown'}}]) {
    assert.match(show(fake),/textarea/)
    assert.doesNotMatch(body.innerHTML,/cua-question/)
  }
 })
}

test('native task navigation opens only matching records in the selected session', () => {
  const source = fs.readFileSync('public/app.js', 'utf8').replaceAll('\r\n','\n')
  const entries = [
    [1, 'turn/start', 1], [2, 'tool/result', 1], [3, 'turn/end', 1], [4, 'deliverables/presented', 1],
    [5, 'turn/start', 2], [6, 'tool/result', 2], [7, 'turn/end', 2], [8, 'agent/error', 3],
  ].map(([seq,type,turn]) => ({seq, event:{type,data:{turn}}}))
  const calls = [], older = {open: false}
  const item = {closest: selector => selector === '.review-previous' ? older : {}, scrollIntoView: () => calls.push('record')}
  const button = {getAttribute: () => 'false', click: () => calls.push('open'), scrollIntoView: () => calls.push('scroll')}
  const review = {querySelector(selector) {
    if (selector === '[data-check-seq="2"]') return item
    if (selector.includes('data-review-tab')) { calls.push(selector); return button }
  }}
  const view = {entries, reveal(seq) {
    calls.push(seq)
    return {querySelector(selector) { return selector === '.turn-review[data-review-seq="' + seq + '"]' ? review : null }}
  }}
  const state = {current:'s', history:{visible:entries}}
  const ctx = vm.createContext({state, getConversationView: () => view})
  vm.runInContext(section(source, 'function focusTaskEvent('), ctx)
  const focus = (focus, eventSeq, sessionId = 's') => {
    calls.length = 0
    ctx.focusTaskEvent({sessionId,focus,eventSeq})
    return calls.slice()
  }
  assert.deepEqual(focus('failure', 2), [3,'[data-review-tab="checks"]','open','record'])
  assert.equal(older.open,true)
  assert.deepEqual(focus('delivery', 4), [3,'[data-review-tab="delivery"]','open','scroll'])
  assert.deepEqual(focus('checks', 7), [7,'[data-review-tab="checks"]','open','scroll'])
  for(const args of [['delivery',2],['checks',8],['failure',8],['failure','2'],['delivery',4,'other'],['checks',99],['constructor',4]]) {
    assert.deepEqual(focus(...args),[])
  }
})

test('the native task bridge preserves a mux receipt and replay flag without forwarding unrelated fields', () => {
  const source = fs.readFileSync('public/app.js', 'utf8').replaceAll('\r\n','\n')
  const calls = []
  const state = {token:'fixture'}
  const ctx = vm.createContext({
    state, bgBase: () => 'loopback',
    window: {NativeBackground:{handleTaskEvent: (base, token, json, replay) => calls.push([JSON.parse(json),replay])}},
    onSessionEvent: (...args) => ctx.forwardTaskEvent(...args),
  })
  vm.runInContext(section(source,'function onMuxFrame(')+section(source,'function forwardTaskEvent('),ctx)
  const payload = {type:'session/event',sessionId:'s',event:{seq:5,type:'tool/result',data:{turn:1}}}
  ctx.onMuxFrame({remoteEventId:'receipt',extra:true,payload:{...payload,replay:true}})
  assert.deepEqual(calls, [[{remoteEventId:'receipt',payload},true]])
  ctx.window.NativeBackground.handleTaskEvent = () => { throw new Error('unavailable') }
  assert.doesNotThrow(() => ctx.onMuxFrame({payload}))
})

test('notification focus waits for Android recovery after a cancelled first history read and runs once', () => {
  const source=fs.readFileSync('public/app.js','utf8').replaceAll('\r\n','\n')
  let valid=true
  const calls=[], state={current:'S'}
  const ctx=vm.createContext({state,focusTaskEvent: t=>calls.push([t.focus,t.eventSeq])})
  vm.runInContext(section(source,'function resumeNotificationFocus('),ctx)
  const begin=()=>state.history={loaded:false,visible:[],notificationFocus:{
    sessionId:'S',focus:'failure',eventSeq:9,valid:()=>valid,until:Date.now()+30000,
  }}
  const first=begin()
  ctx.resumeNotificationFocus(first)
  assert.deepEqual(calls,[])
  first.loaded=true
  first.visible=[{seq:9}]
  ctx.resumeNotificationFocus(first)
  ctx.resumeNotificationFocus(first)
  assert.deepEqual(calls,[['failure',9]])
  const old=begin()
  old.loaded=true
  const stale=begin()
  ctx.resumeNotificationFocus(old)
  stale.loaded=true
  valid=false
  ctx.resumeNotificationFocus(stale)
  valid=true
  const expired=begin()
  expired.loaded=true
  expired.notificationFocus.until=0
  ctx.resumeNotificationFocus(expired)
  assert.equal(calls.length,1)
})
