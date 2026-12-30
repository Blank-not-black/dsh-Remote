'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const {PollLoop}=require('../public/network.js')

test('browser polling calls native timers without binding them to the loop',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');let scheduled=0,cleared=0
 const c=vm.createContext({module:{exports:{}},AbortController,
  setTimeout:function(){assert.equal(this,undefined);scheduled++;return scheduled},
  clearTimeout:function(){assert.equal(this,undefined);cleared++}})
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/network.js'),'utf8'),c)
 const loop=new c.module.exports.PollLoop({active:()=>true,capture:()=>({valid:()=>true}),read:async()=>4000})
 await loop.tick();assert.equal(scheduled,2);loop.stop();assert.ok(cleared>=2)
})
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
const tick=()=>new Promise(setImmediate)

test('read deadlines cover a hung response body without AbortSignal.timeout and abort the transport',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/network.js'),'utf8'),timers=new Map();let seq=0,transport
 const c=vm.createContext({module:{exports:{}},globalThis:{},AbortController,setTimeout:(fn)=>{timers.set(++seq,fn);return seq},clearTimeout:id=>timers.delete(id)})
 vm.runInContext(source,c)
 const pending=c.module.exports.readWithDeadline(async signal=>{transport=signal;return await new Promise(()=>{})},45000)
 const failure=assert.rejects(pending,error=>error.name==='TimeoutError')
 timers.values().next().value();await failure
 assert.equal(transport.aborted,true);assert.equal(timers.size,0)
})

test('cancelling a read releases it even if the transport ignores abort, and cleans its deadline',async()=>{
 const {readWithDeadline}=require('../public/network.js'),controller=new AbortController();let signal
 const pending=readWithDeadline(s=>{signal=s;return new Promise(()=>{})},45000,controller.signal)
 const failure=assert.rejects(pending,error=>error.name==='AbortError');controller.abort();await failure
 assert.equal(signal.aborted,true)
 const cancelled=new AbortController();cancelled.abort()
 await assert.rejects(readWithDeadline(()=>assert.fail('Do not start an already-cancelled read'),45000,cancelled.signal),error=>error.name==='AbortError')
})
test('concurrent workspace reads share one load and a failed load can be retried',async()=>{
 const {shareRead}=require('../public/network.js'),job=deferred();let count=0
 const a=shareRead('host-A/workspaces',()=>{count++;return job.promise}),b=shareRead('host-A/workspaces',()=>{count++;return job.promise})
 await tick();assert.equal(count,1);job.resolve({items:['one']});assert.equal((await a).items[0],'one');assert.equal((await b).items[0],'one')
 await assert.rejects(shareRead('host-B/workspaces',()=>Promise.reject(Error('offline'))),/offline/)
 assert.equal(await shareRead('host-B/workspaces',()=>Promise.resolve('recovered')),'recovered')
})

test('gateway reachability does not qualify an unauthorized route for automatic selection', async () => {
 const calls = [], healthy = []
 const context = vm.createContext({
  module: { exports: {} }, AbortController, setTimeout, clearTimeout, performance,
  fetch: async (url, options) => {
   calls.push({ url, options })
   if (url.includes('/health?')) return Response.json({ service: 'dsh-remote', ok: true })
   if (options.headers.authorization === 'Bearer current') return Response.json({ ok:true, kind:'host', check:true })
   return Response.json({}, { status: 401 })
  },
 })
 vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/network.js'), 'utf8'), context)
 const { probeGateway } = context.module.exports
 const probe = token => probeGateway('http://gateway.test', { headers: { authorization: 'Bearer ' + token }, onHealth: value => healthy.push(value) })
 assert.equal(await probe('expired'), Infinity)
 assert.ok(Number.isFinite(await probe('current')))
 assert.equal(healthy.length, 2)
 assert.equal(calls.length, 4, 'a 401 must never fall back to another endpoint')
 assert.deepEqual(calls.map(({ options }) => options.headers?.authorization), [undefined, 'Bearer expired', undefined, 'Bearer current'])
 assert.deepEqual(calls.filter(({ options }) => options.headers).map(({ options }) => options.redirect), ['error', 'error'])
})

test('older gateways can prove access through a read-only event poll', async () => {
 const paths = []
 const context = vm.createContext({
  module: { exports: {} }, AbortController, setTimeout, clearTimeout, performance,
  fetch: async (url, options) => {
   const { pathname } = new URL(url)
   paths.push(pathname)
   if (pathname === '/health') return Response.json({ ok: true, version: '0.8.1', upstreamOk: true })
   assert.equal(options.headers.authorization, 'Bearer legacy')
   return Response.json({ ok: true, kind: 'host', events: [] })
  },
 })
 vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/network.js'), 'utf8'), context)
 const latency = await context.module.exports.probeGateway('http://gateway.test', { headers: { authorization: 'Bearer legacy' } })
 assert.ok(Number.isFinite(latency))
 assert.deepEqual(paths, ['/health', '/api/events.poll'])
})

test('Independent polling receives a second approval without waiting for an idle host channel',async()=>{
 const jobs={mux:[],host:[]},timers=[],loop=new PollLoop({active:()=>true,capture:()=>({valid:()=>true}),read:(kind,signal)=>{const j=deferred();jobs[kind].push({...j,signal});return j.promise},setTimer:(fn,delay)=>{timers.push({fn,delay});return timers.length},clearTimer(){}})
 const first=loop.tick();assert.equal(jobs.host.length,1);assert.equal(jobs.mux.length,1)
 jobs.mux[0].resolve(100);await tick();assert.equal(timers[0].delay,100);timers[0].fn();assert.equal(jobs.mux.length,2);assert.equal(jobs.host.length,1)
 jobs.mux[1].resolve(100);jobs.host[0].resolve(100);await first;loop.stop();assert.ok(jobs.mux[1].signal.aborted)
})
test('Failed reads back off; stopping polling cancels both requests and pending timers',async()=>{
 const timers=[],cleared=[],loop=new PollLoop({active:()=>true,capture:()=>({valid:()=>true}),read:async()=>undefined,setTimer:(fn,delay)=>{timers.push({fn,delay});return timers.length},clearTimer:id=>cleared.push(id)})
 await loop.tick();assert.equal(timers[0].delay,4000);timers[0].fn();await tick();assert.equal(timers[2].delay,8000)
 loop.stop();assert.equal(Object.keys(loop.jobs).length,0);assert.ok(cleared.includes(2))
})
test('Weak-network settings alter read budgets and paging without changing send retry semantics',()=>{
 const values=new Map(),root={navigator:{connection:{effectiveType:'4g',downlink:10,rtt:20}},localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}}
 const c=vm.createContext({globalThis:root,module:{exports:{}},AbortController,setTimeout,clearTimeout});vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/network.js'),'utf8'),c)
 const api=c.module.exports;assert.equal(api.profile().historyPageSize,60);api.setMode('weak');assert.equal(api.profile().historyPageSize,20);assert.equal(api.profile().readTimeout,90000)
 api.setMode('auto')
 const now=Date.now()
 root.navigator.connection={effectiveType:'2g',downlink:0.5,rtt:750,saveData:true}
 api.observeLatency(3000,now-30000)
 api.observeLatency(3000,now-29000)
 assert.equal(api.profile().weak,false,'browser estimates and repeated measurements in one burst do not qualify')
 api.observeLatency(1350,now-15000);assert.equal(api.profile().weak,false)
 api.observeLatency(1400,now);assert.equal(api.profile().weak,true)
 api.setMode('normal');assert.equal(api.profile().weak,false)
 api.setMode('auto')
 api.observeLatency(100,now+15000);assert.equal(api.profile().weak,true)
 api.observeLatency(100,now+30000);assert.equal(api.profile().weak,false)
 api.resetLatency();assert.equal(api.profile().weak,false)
})
test('Network preferences mount after the secondary page without losing their group or change handler',()=>{
 class Element {
  constructor(tag){this.tag=tag;this.dataset={};this.children=[];this.events={};this.classList={contains:name=>name==='ds-settings'}}
  append(...nodes){this.children.push(...nodes)}
  get options(){return this.children}
  setAttribute(name,value){this[name]=value}
  addEventListener(name,fn){this.events[name]=fn}
  all(){return this.children.flatMap(node=>[node,...node.all()])}
  querySelector(selector){return this.all().find(node=>selector==='select'?node.tag==='select':selector==='input'?node.tag==='input':selector==='[data-network-title]'?Object.hasOwn(node.dataset,'networkTitle'):selector==='[data-network-detail]'?Object.hasOwn(node.dataset,'networkDetail'):selector==='[data-stream-title]'?Object.hasOwn(node.dataset,'streamTitle'):selector==='[data-stream-detail]'?Object.hasOwn(node.dataset,'streamDetail'):selector==='[data-workflow-settings-slot="input"]'?node===slot:false)}
  closest(){return section}
 }
 const panel=new Element('div'),slot=new Element('div'),section={hidden:true},values=new Map()
 panel.append(slot)
 const root={I18N:{lang:'en'},localStorage:{getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)},document:{getElementById:id=>id==='settings-page-general'?panel:panel.all().find(node=>node.id===id),createElement:tag=>new Element(tag)}}
 const c=vm.createContext({globalThis:root,module:{exports:{}},setTimeout,clearTimeout})
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/network.js'),'utf8'),c)
 const api=c.module.exports;api.preferences()
 assert.equal(section.hidden,false);assert.equal(slot.children[0].id,'network-preferences');assert.equal(panel.children.length,1)
 assert.equal(slot.children.length,2);assert.equal(slot.children[1].id,'network-stream-preferences')
 const streamRow=slot.children[1],streamInput=streamRow.querySelector('input')
 assert.equal(streamInput.checked,true,'stream trimming defaults on')
 assert.equal(streamRow.querySelector('[data-stream-title]').textContent,'No streaming on weak networks')
 const select=slot.querySelector('select');select.value='weak';select.events.change();assert.equal(api.profile().historyPageSize,20)
 assert.equal(api.streamTrimmed(),true)
 streamInput.checked=false;streamInput.events.change();assert.equal(api.streamTrimmed(),false)
 select.events.change();assert.equal(api.streamTrimmed(),false,'manual weak mode respects the switch')
 streamInput.checked=true;streamInput.events.change();assert.equal(api.streamTrimmed(),true)
 root.I18N.lang='zh';api.preferences();assert.equal(slot.children.length,2);assert.equal(slot.querySelector('[data-network-title]').textContent,'网络模式');assert.equal(slot.querySelector('[data-stream-title]').textContent,'弱网时关闭流式输出')
})
test('Desktop first setup exposes token input without calling an unsupported prompt',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/desktop/desktop.js'),'utf8'),html=fs.readFileSync(path.join(__dirname,'../public/desktop/desktop.html'),'utf8')
 assert.doesNotMatch(source.slice(source.indexOf('async function start()')),/prompt\(/)
 assert.match(html,/id="desktop-token-input" type="password" autocomplete="off"/)
 assert.match(source,/if \(!state\.token\) \{\s+showView\('view-settings'\)/)
})

test('upstream phase separates a booting DSH from a dead one and keeps older gateways unchanged',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/network.js'),'utf8')
 const context=vm.createContext({module:{exports:{}},AbortController,Date,setTimeout,clearTimeout,fetch:async()=>{throw new Error('offline')}})
 vm.runInContext(source,context)
 const {ConnectionMonitor}=context.module.exports
 const monitorFor=()=>new ConnectionMonitor({
  capture:()=>({valid:()=>true,token:'t',base:'http://gw.test'}),
  online:()=>true,changed(){},onHealth(){},headers:()=>({}),
  healthUrl:()=>'http://gw.test/health',pollUrl:()=>'http://gw.test/api/events.poll'
 })
 const snapshotFor=health=>{
  const monitor=monitorFor(),sample=monitor.current()
  assert.ok(monitor.acceptHealth(sample,Object.assign({pid:1,upstream:'http://127.0.0.1:65161',upstreamCheckedAt:Date.now(),upstreamReachable:false,upstreamOk:false,events:{}},health))===undefined)
  return monitor.snapshot({configured:true,online:true,recovering:false,channels:{mux:{state:'ws'},host:{state:'ws'}},syncing:null})
 }
 const starting=snapshotFor({upstreamPhase:'starting'})
 assert.equal(starting.primary,'dshStarting')
 assert.equal(starting.links.dsh.phase,'starting')
 assert.equal(snapshotFor({upstreamPhase:'stopped'}).primary,'dshStopped')
 assert.equal(snapshotFor({upstreamPhase:'timeout'}).primary,'dshTimeout')
 assert.equal(snapshotFor({upstreamPhase:'unreachable'}).primary,'dshOffline')
 // Older gateways send no phase field: the generic label must remain.
 assert.equal(snapshotFor({}).primary,'dshOffline')
 const labels=context.module.exports.connectionLabel
 assert.equal(labels('dshStarting',false),'DSH 启动中')
 assert.equal(labels('dshStarting',true),'DSH starting')
 assert.equal(labels('dshStopped',false),'DSH 未启动')
 assert.equal(labels('dshTimeout',false),'DSH 响应超时')
})

test('fallback accepts split SSE batches, rejects sequence gaps and releases the reader before polling',async()=>{
 const {RealtimeStreams,replayPollPage}=require('../public/network.js')
 const old=global.fetch, pages=[], cursors={mux:6,muxEpoch:'g'}
 const api=new RealtimeStreams({pollUrl:()=> 'https://fixture.invalid/api/events.poll',headers:()=>({})})
 api.channels.mux.eventsStream=true
 let closed=false
 global.fetch=async url=>{
   assert.match(url,/events.stream.*since=6.*epoch=g/)
   const frame=n=>'event: batch\ndata: '+JSON.stringify({ok:true,kind:'mux',epoch:'g',since:n-1,latestSeq:n,events:[{seq:n,event:'消息'+n}]})+'\n\n'
   const data=Buffer.from(':connected\n\n'+frame(7)+frame(8)+frame(10))
   return new Response(new ReadableStream({start(c){for(let i=0;i<data.length;i+=7)c.enqueue(data.subarray(i,i+7))},cancel(){closed=true}}),
     {headers:{'content-type':'text/event-stream'}})
 }
 try{
   const result=await api.recoverStream('mux',{},cursors,new AbortController().signal,()=>true,page=>replayPollPage(cursors,'mux',page,{apply:p=>pages.push(p)}))
   assert.equal(result,false);assert.equal(cursors.mux,8);assert.deepEqual(pages,['消息7','消息8']);assert.ok(closed)
 }finally{global.fetch=old}
})
