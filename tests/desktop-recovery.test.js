'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8')
function cut(source,start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a,start);return source.slice(a,b)}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
for(const file of ['public/app.js','public/desktop/desktop.js']){
 const source=read(file)
 test(file+': a stalled ticket response body times out and cannot pin every reconnect attempt',async()=>{
  const timers=[],netContext=vm.createContext({module:{exports:{}},AbortController,setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length},clearTimeout(){}})
  vm.runInContext(read('public/network.js'),netContext)
  const stalled=deferred(),state={token:'test',server:'http://fixture',wsTicket:{value:''}};let calls=0
  const c=vm.createContext({state,Date,CAP:null,apiUrl:x=>x,clientIdHeaders:()=>({}),captureConnection:()=>({valid:()=>true}),activeGatewayCapability:()=>true,AbortSignal,DshNetwork:netContext.module.exports,
   fetch:async()=>({ok:true,json:()=>++calls===1?stalled.promise:Promise.resolve({ticket:'after-restart',expiresAt:Date.now()+90000})})})
  vm.runInContext(cut(source,'let wsTicketPromise = null','async function rpc('),c)
  const first=c.getWsTicket();await settle()
  assert.equal(timers.length,1,'the whole handshake read needs a deadline, including JSON')
  assert.equal(timers[0].ms,8000);timers[0].fn();await assert.rejects(first,/timed out/)
  assert.equal(await c.getWsTicket(),'after-restart')
  stalled.resolve({ticket:'stale',expiresAt:Date.now()+90000});await settle()
  assert.equal(state.wsTicket.value,'after-restart')
 })
 test(file+': completed ticket requests are never reused for a new connection attempt',async()=>{
  const state={token:'test',server:'http://fixture',wsTicket:{token:'test',server:'http://fixture',value:'exhausted',expiresAt:Date.now()+90000}};let calls=0
  const c=vm.createContext({state,Date,CAP:null,apiUrl:x=>x,clientIdHeaders:()=>({}),captureConnection:()=>({valid:()=>true}),activeGatewayCapability:()=>true,AbortSignal,
   fetch:async()=>({ok:true,json:async()=>({ticket:'fresh-'+(++calls),expiresAt:Date.now()+90000})})})
  vm.runInContext(cut(source,'let wsTicketPromise = null','async function rpc('),c)
  assert.equal(await c.getWsTicket(),'fresh-1');assert.equal(await c.getWsTicket(),'fresh-2')
 })
 test(file+': a stalled long-poll body is released so the next gateway epoch can recover',async()=>{
  const timers=[],netContext=vm.createContext({module:{exports:{}},AbortController,setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length},clearTimeout(){}})
  vm.runInContext(read('public/network.js'),netContext)
  const results=[],stalled=deferred(),state={token:'test',server:'http://fixture',pollSeq:{mux:0,host:0}};let reads=0
  const c=vm.createContext({state,window:{DshNetwork:netContext.module.exports},DshNetwork:netContext.module.exports,URLSearchParams,captureConnection:()=>({valid:()=>true}),
   connectionHeaders:()=>({}),eventPollUrl:()=>'/api/events.poll',getRealtimeStreams:()=>({isPolling:()=>true,pollResult:(_kind,ready)=>results.push(ready)}),getConnectionMonitor:()=>({observeAuth(){}}),
   fetch:async()=>({ok:true,status:200,json:()=>++reads===1?stalled.promise:Promise.resolve({epoch:'new-gateway',events:[],waitSupported:true})})})
  const pollStart=source.indexOf('async function pollKind(')
  vm.runInContext(source.slice(pollStart,source.indexOf('\n}',pollStart)+2),c)
  const first=c.pollKind('mux',new AbortController().signal);await settle()
  assert.equal(timers.length,1,'polling must bound JSON decoding as well as response headers')
  timers[0].fn();assert.equal(await first,undefined)
  assert.deepEqual(results,[false])
  assert.equal(await c.pollKind('mux',new AbortController().signal),100)
  assert.deepEqual(results,[false,true])
  stalled.resolve({epoch:'old-gateway',events:[]});await settle()
  assert.equal(state.pollSeq.muxEpoch,'new-gateway')
 })
 test(file+': an empty new epoch replaces stale approvals and questions',async()=>{
  const state={streamMode:'poll',token:'test',pollSeq:{mux:12,muxEpoch:'old'},
    approvals:[{approvalId:'old-approval'}],questions:[{rpcId:'old-question'}]}
  const network=require('../public/network.js')
  const c=vm.createContext({state,window:{DshNetwork:network},URLSearchParams,
    captureConnection:()=>({valid:()=>true}),connectionHeaders:()=>({}),eventPollUrl:()=>'/api/events.poll',
    getRealtimeStreams:()=>({isPolling:()=>true,pollResult(){}}),getConnectionMonitor:()=>({observeAuth(){}}),
    renderPending(){},renderNotifStack(){},scheduleRefresh(){},refreshSessions(){},approveApproval(){},
    fetch:async()=>({ok:true,status:200,json:async()=>({epoch:'new',reset:true,latestSeq:0,events:[],baseline:[]})})})
  const pollStart=source.indexOf('async function pollKind(')
  vm.runInContext(source.slice(source.indexOf('function resetMuxBaseline('),source.indexOf('function getRealtimeStreams(')),c)
  vm.runInContext(source.slice(pollStart,source.indexOf('\n}',pollStart)+2),c)
  await c.pollKind('mux')
  assert.equal(state.approvals.length,0)
  assert.equal(state.questions.length,0)
  assert.equal(state.pollSeq.muxEpoch,'new')
 })
 test(file+': local host metadata never overrides failed upstream health',async()=>{
  const health={upstreamReachable:false,upstreamOk:false},state={token:'test',hostInfo:null},desktop=file.includes('desktop/')
  const c=vm.createContext({state,captureConnection:()=>({valid:()=>true}),rpc:async()=>({home:'fixture'}),activeGatewayHealth:()=>health,$:()=>null,t:()=>'',renderOverview:()=>{},renderOverviewDesktop:()=>{},setTimeout:()=>1,clearTimeout:()=>{}})
  vm.runInContext(cut(source,'let hostDescribePromise',desktop?'function uuid':'function authFailure'),c)
  await c[desktop?'refreshHostDescriptionDesktop':'refreshHostDescription']();assert.equal(health.upstreamReachable,false)
 })

}
function controlFixture(){
 const source=read('public/app.js'),state={token:'A',server:'http://A'},rendered=[],jobs=[],nodes=new Map();let generation=1
 const c=vm.createContext({state,Date,URL,AbortSignal,queueMicrotask,crypto:require('node:crypto').webcrypto,window:{},setTimeout:fn=>{queueMicrotask(fn);return 1},
  $:id=>{if(!nodes.has(id))nodes.set(id,{textContent:'',classList:{add(){},remove(){}}});return nodes.get(id)},t:x=>x,
  captureConnection:()=>{const token=state.token,server=state.server,g=generation;return {token,server,valid:()=>g===generation&&token===state.token&&server===state.server}},
  adminApiUrl:p=>state.server+p,activeGatewayCapability:()=>true,fetch:(url,options)=>{const job=deferred();jobs.push({url,options,...job});return job.promise},
  renderDshControlStatus:x=>rendered.push(x),renderDshControlOperation:x=>rendered.push(x),dshControlButtonsBusy(){},toast(){},authFailure(){},dshControlStageText:()=>'',dshControlFailureText:()=>'',uuid:()=>require('node:crypto').randomUUID()})
 vm.runInContext('let dshControlPollPromise=null;'+cut(source,'async function readDshControlResponse','function renderDshControlStatus(')+cut(source,'async function loadDshControl()','function renderLangBtn('),c)
 state.controlTarget=c.dshControlContext()
 return {c,state,jobs,rendered,switch(){generation++;state.token='B';state.server='http://B'}}
}
const response=(body,status=200)=>({status,ok:status>=200&&status<300,text:async()=>JSON.stringify(body)})
const settle=()=>new Promise(setImmediate)
test('Lifecycle status ignores the old server response after a switch',async()=>{
 const h=controlFixture(),p=h.c.loadDshControl();h.switch();h.jobs[0].resolve(response({ok:true,running:true,mainPid:111}));await p;assert.equal(h.rendered.length,0)
})
test('Lifecycle actions must use the host of the visible status, including during a switch',async()=>{
 const h=controlFixture()
 const first=h.c.loadDshControl()
 h.jobs[0].resolve(response({running:true}));await first
 assert.match(h.c.$('dsh-control-desc').textContent,/^a · /)
 h.switch()
 await h.c.controlDsh('restart')
 assert.equal(h.jobs.length,1)
 h.c.resetDshControlTarget()
 await h.c.controlDsh('restart')
 assert.equal(h.jobs.length,2)
 assert.equal(h.jobs[1].url,'http://B/admin/api/dsh')
 assert.equal(h.jobs[1].options.method,undefined)
 h.jobs[1].resolve(response({running:true}));await settle()
 const action=h.c.controlDsh('restart')
 assert.equal(h.jobs[2].url,h.jobs[1].url)
 assert.equal(h.jobs[2].options.method,'POST')
 assert.equal(h.jobs[2].options.headers.authorization,'Bearer B')
 h.switch();h.jobs[2].resolve(response({done:true}));await action
})
test('Lifecycle accepted POST cannot start a poll against the newly selected server',async()=>{
 const h=controlFixture(),p=h.c.controlDsh('restart');h.switch();h.jobs[0].resolve(response({accepted:true,operationId:'A-operation',done:false},202));await p;assert.equal(h.jobs.length,1)
})
test('Lifecycle polling retries only GET after gateway replacement and network failures',async()=>{
 const h=controlFixture(),p=h.c.pollDshControlOperation('known',{done:false,deadlineAt:Date.now()+30000});await settle();h.jobs[0].resolve(response({code:'OPERATION_NOT_FOUND'},404));await settle()
 h.jobs[1].resolve(Promise.reject(Error('temporary')));await settle();h.jobs[2].resolve(response({done:true,ok:true,operationId:'known'}));assert.equal((await p).ok,true)
 assert.equal(h.jobs.length,3);assert.ok(h.jobs.every(j=>!j.options.method||j.options.method==='GET'))
})
test('Lifecycle polling stops after switching away without contacting the new server',async()=>{
 const h=controlFixture(),p=h.c.pollDshControlOperation('known',{done:false,deadlineAt:Date.now()+30000});h.switch();await p;assert.equal(h.jobs.length,0)
})
test('Lost POST response looks up the same request ID and does not repeat the command',async()=>{
 const h=controlFixture(),p=h.c.controlDsh('restart');const requestId=JSON.parse(h.jobs[0].options.body).requestId
 h.jobs[0].resolve(Promise.reject(Error('lost response')));await settle()
 assert.equal(h.jobs[1].url,'http://A/admin/api/dsh?operation='+requestId)
 h.jobs[1].resolve(response({operationId:requestId,done:true,ok:true}));await p
 assert.equal(h.jobs.filter(j=>j.options.method==='POST').length,1)
})
test('Repeated control clicks before the first POST responds share the busy guard',async()=>{
 const h=controlFixture(),p=h.c.controlDsh('restart');await h.c.controlDsh('restart');assert.equal(h.jobs.length,1)
 h.switch();h.jobs[0].resolve(response({accepted:true,operationId:'old'},202));await p
})
test('A completed durable receipt stays successful even after its execution deadline',async()=>{
 const h=controlFixture(),result=await h.c.pollDshControlOperation('known',{operationId:'known',done:true,ok:true,deadlineAt:Date.now()-10000})
 assert.equal(result.ok,true);assert.equal(h.jobs.length,0)
})
