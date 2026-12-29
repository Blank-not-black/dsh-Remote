'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const {HostLinks}=require('../public/network.js')
const settle=()=>new Promise(resolve=>setImmediate(resolve))

function setup() {
  const record=(id,source='manual')=>({url:'https://'+id+'-'+source+'.test',token:'fixture-'+id,pairing:{id,source}})
  const a=record('a'),b=record('b'),relay=record('b','relay')
  const hosts=[{key:'a1',id:'a',entries:[a],active:true},{key:'b1',id:'b',entries:[b,relay],active:false}]
  const calls=[],shown=[]
  let page,selected=a,enabled=true
  const app={
    hosts:()=>hosts,enabled:()=>enabled,selected:(url,token)=>url===selected.url&&token===selected.token,
    focused:s=>page===s,choices:h=>h.entries.filter(e=>!e.disabled),
    probe:async e=>{calls.push(e);return {ms:5}},changed(){},
    create:link=>({
      ownerLink:link, channels:{mux:{link:{state:'ws'}},host:{link:{state:'ws'}}},
      reset(){this.closed=true},suspend(){this.paused=true},resume(){this.paused=false},repair(){this.running=true}
    }),show:link=>shown.push(link)
  }
  const pool=new HostLinks(app)
  function switchTo(entry) {
    selected=entry
    for(const h of hosts)h.active=h.entries.includes(entry)
    page=pool.focus()
    pool.sync()
    return page
  }
  return {a,b,relay,hosts,calls,shown,app,pool,switchTo,enable:v=>{enabled=v}}
}

test('portrait A-B-A borrows the same live channels and independent approval/cursor state',async()=>{
  const h=setup(),a=h.switchTo(h.a)
  await settle()
  const b=h.pool.links.get('b1')
  assert.deepEqual(h.calls,[h.b])
  assert.equal(h.pool.route(h.hosts[1]),h.b)
  a.ownerLink.approvals.set('same',{title:'A'})
  a.ownerLink.cursors.mux=23
  assert.equal(h.switchTo(h.b),b.streams)
  await settle()
  assert.equal(b.cursors.mux,0)
  assert.equal(b.approvals.size,0)
  b.approvals.set('same',{title:'B'})
  assert.equal(h.switchTo(h.a),a)
  await settle()
  assert.equal(a.ownerLink.cursors.mux,23)
  assert.equal(a.ownerLink.approvals.get('same').title,'A')
  assert.equal(b.approvals.get('same').title,'B')
  assert.deepEqual(h.shown.map(x=>x.id),['a','b','a'])
  assert.equal(a.closed,undefined)
  assert.equal(b.streams.closed,undefined)
  h.pool.suspend()
  assert.equal(b.streams.paused,true)
  h.pool.resume(a)
  assert.equal(b.streams.paused,false)
  h.pool.reset()
  assert.equal(a.closed,true)
  assert.equal(b.abort.signal.aborted,true)
})

test('dropping the foreground host preserves the other live channels and cursors through an empty selection',async()=>{
  const h=setup(),a=h.switchTo(h.a)
  await settle()
  const b=h.pool.links.get('b1')
  b.cursors.mux=91
  h.hosts.shift()
  const src=fs.readFileSync(require.resolve('../public/app.js'),'utf8')
  const c={state:{token:''},hostLinks:h.pool,queueMicrotask,realtimeStreams:null,
    navigator:{onLine:true},document:{hidden:false},realtimeWasHidden:false}
  vm.runInNewContext(src.slice(src.indexOf('function queueHostSync()'),src.indexOf('function refreshOtherSessions(')),c)
  assert.equal(c.hostEnabled(),true)
  c.queueHostSync()
  await settle()
  assert.equal(a.closed,true)
  assert.equal(b.valid(),true)
  assert.equal(b.abort.signal.aborted,false)
  assert.equal(h.switchTo(h.b),b.streams)
  assert.equal(b.cursors.mux,91)
  h.pool.reset()
})

test('a changed or removed standby route cannot be attached by an old probe or reused on a new network',async()=>{
  for(const mutation of ['token','url','pin','remove','disable','network','suspend']){
    const h=setup()
    let resolve
    h.app.probe=e=>new Promise(r=>{h.calls.push(e);resolve=r})
    h.switchTo(h.a)
    if(mutation==='token')h.b.token='changed'
    if(mutation==='url')h.b.url='https://edited.test'
    if(mutation==='pin')h.b.cacheRelayPin='a'.repeat(64)
    if(mutation==='remove')h.hosts.pop()
    if(mutation==='disable')h.b.disabled=true
    if(mutation==='network')h.pool.reset()
    if(mutation==='suspend')h.pool.suspend()
    h.relay.disabled=true
    resolve({ms:7})
    await settle()
    assert.equal(h.pool.links.has('b1'),false,mutation)
    assert.deepEqual(h.calls,[h.b],mutation)
  }
})

test('a failed direct path falls back to relay and a late disposal cannot close the replacement',async()=>{
  const h=setup()
  h.switchTo(h.a)
  await settle()
  const old=h.pool.links.get('b1')
  old.started=old.verified=0
  h.app.probe=async e=>({ms:e===h.relay?12:Infinity})
  h.pool.sync()
  await settle()
  const link=h.pool.links.get('b1')
  assert.notEqual(old,link)
  assert.equal(old.streams.closed,true)
  h.pool.dispose(old)
  assert.equal(h.pool.route(h.hosts[1]),h.relay)
  assert.equal(link.valid(),true)
  h.hosts[1].entries=[]
  h.pool.sync()
  assert.equal(link.valid(),false)
  assert.equal(link.streams.closed,true)
})

test('denied standby is isolated, retried with backoff and immediately rechecked after resume',async()=>{
  const h=setup()
  h.app.probe=async e=>{h.calls.push(e);return {ms:Infinity,denied:true}}
  const a=h.switchTo(h.a)
  await settle()
  assert.equal(h.pool.status(h.hosts[1]),'denied')
  h.pool.sync()
  assert.equal(h.calls.length,2)
  h.app.probe=async()=>({ms:7})
  h.pool.resume(a)
  await settle()
  assert.equal(h.pool.status(h.hosts[1]),'online')
  assert.equal(a.ownerLink.valid(),true)
})

test('background frames go to the originating host only, including identical session and approval IDs',()=>{
  const src=fs.readFileSync(require.resolve('../public/app.js'),'utf8')
  const notices=[],events=[],ui=[]
  const c={window:{NativeBackground:{handlePendingEvent:(...x)=>notices.push(x),handleTaskEvent:(...x)=>notices.push(x)}},
    LS:{get:()=> '1'},DshDeviceHub:{background:(...x)=>events.push(x)},refreshOtherSessions(){},onMuxFrame:f=>ui.push(f)}
  vm.runInNewContext(src.slice(src.indexOf('function syncLinkPending('),src.indexOf('function createHostStreams(')),c)
  const h=setup(),a=h.switchTo(h.a).ownerLink
  const b=h.pool.attach(h.hosts[1],h.b)
  const frame={rpcId:'same',payload:{type:'approval/requested',sessionId:'s',approvalId:'one'}}
  c.hostLinkFrame(a,'mux',frame)
  c.hostLinkFrame(b,'mux',frame)
  c.hostLinkFrame(b,'host',{payload:{type:'host/session-status',sessionId:'s',running:true}})
  c.hostLinkFrame(b,'mux',{payload:{type:'approval/resolved',approvalId:'one'}})
  assert.equal(a.approvals.size,1)
  assert.equal(b.approvals.size,0)
  assert.equal(ui.length,1)
  assert.equal(notices.length,3)
  assert.equal(notices.every(([base,token])=>base===b.server&&token===b.token),true)
  assert.equal(events.every(([key])=>key===b.key),true)
  h.pool.reset()
  c.hostLinkFrame(b,'mux',frame)
  assert.equal(notices.length,3)
})

test('a refusal clears only that host, ignores late success and a fresh focus gets clean channels',async()=>{
  const h=setup(),a=h.switchTo(h.a).ownerLink
  await settle()
  const b=h.pool.links.get('b1'), rejected=[]
  const src=fs.readFileSync(require.resolve('../public/app.js'),'utf8')
  const c={state:{approvals:[1],questions:[2]},renderPending(){},showStreamState(){},authFailure:code=>rejected.push(code)}
  vm.runInNewContext(src.slice(src.indexOf('function markLinkAuth('),src.indexOf('function showStreamState(')),c)
  a.approvals.set('same',{})
  b.approvals.set('same',{})
  c.markLinkAuth(a,403)
  c.markLinkAuth(a,200)
  assert.deepEqual(rejected,[403])
  assert.equal(a.approvals.size,0)
  assert.equal(c.state.approvals.length,0)
  assert.equal(a.streams.closed,true)
  assert.equal(b.streams.closed,undefined)
  assert.equal(b.approvals.size,1)
  const fresh=h.switchTo(h.a).ownerLink
  assert.notEqual(fresh,a)
  assert.equal(a.valid(),false)
  assert.equal(fresh.valid(),true)
  assert.equal(h.pool.links.get('b1'),b)
})

test('mux generation changes invalidate old pending state before a lower queue sequence is replayed',()=>{
  const src=fs.readFileSync(require.resolve('../public/app.js'),'utf8')
  const state={approvals:[{}],questions:[{}]},link={visible:()=>true,approvals:new Map([['p',{}]]),questions:new Map(),
    jobs:{s:[{}]},queues:{s:[{}]},queueSeq:{s:90},cursors:{muxEpoch:'first',mux:90}}
  const c={state,approveApproval(){},renderPending(){}}
  vm.runInNewContext(src.slice(src.indexOf('function adoptStreamEpoch('),src.indexOf('function getRealtimeStreams(')),c)
  c.adoptStreamEpoch(link.cursors,'mux','first',link)
  assert.equal(link.queueSeq.s,90)
  c.adoptStreamEpoch(link.cursors,'mux','second',link)
  assert.equal(link.cursors.mux,0)
  assert.equal(state.queues.s,undefined)
  assert.equal(state.jobs.s,undefined)
  assert.equal(link.queueSeq.s,undefined)
  assert.equal(link.approvals.size,0)
  assert.equal(state.questions.length,0)
})

test('approval details, returning receipts and denied questions stay with the original link',async()=>{
  const src=fs.readFileSync(require.resolve('../public/app.js'),'utf8').replaceAll('\r\n','\n')
  function section(name){
    const i=src.indexOf(name)
    assert.ok(i>=0)
    return src.slice(i,src.indexOf('\n}',i)+2)
  }
  const h=setup(),a=h.switchTo(h.a).ownerLink
  const state={approvals:[],questions:[],token:h.a.token},replies=[]
  let generation=1
  const c={state,realtimeStreams:a.streams,window:{DshApprovalRecords:{hydrate(item){item.arguments={command:'fixture'}}}},
    CAP:null,clientIdHeaders:()=>({}),t:key=>key,apiUrl:path=>path,toast(){},rpc(){},renderPending(){},
    showStreamState(){},authFailure(){},notifyPendingRequest(){},collectApprovalFrame(){},clearPendingNotification(){},
    $:()=>({classList:{add(){}}}),captureConnection(){const g=generation;return {valid:()=>generation===g}},
    fetch:()=>new Promise(resolve=>replies.push(resolve))}
  vm.runInNewContext(['function markLinkAuth(','function showHostLink(','function hostLinkFrame(',
    'function onMuxFrame(','async function approveApproval(','async function respond(','async function submitQuestion('].map(section).join('\n'),c)
  const frame={rpcId:'r',payload:{type:'approval/requested',approvalId:'p',sessionId:'same',callId:'c'}}
  c.hostLinkFrame(a,'mux',frame)
  assert.equal(state.approvals[0],a.approvals.get('p'))
  const first=c.approveApproval('p',true)
  h.switchTo(h.b);generation++
  c.hostLinkFrame(a,'mux',{payload:{type:'session/jobs',sessionId:'same',jobs:[{id:'job-A'}]}})
  c.hostLinkFrame(a,'mux',{payload:{type:'session/queue',sessionId:'same',seq:5,items:[{id:'queue-A'}]}})
  c.hostLinkFrame(a,'mux',{payload:{type:'session/queue',sessionId:'same',seq:4,items:[]}})
  h.switchTo(h.a);generation++
  c.showHostLink(a)
  assert.equal(state.queues.same[0].id,'queue-A')
  assert.equal(state.jobs.same[0].id,'job-A')
  assert.equal(state.approvals[0].arguments.command,'fixture')
  replies.shift()({status:200,ok:true,json:async()=>({accepted:true})})
  await first
  assert.equal(state.approvals.length,0)
  assert.equal(a.approvals.size,0)
  c.hostLinkFrame(a,'mux',frame)
  const again=c.approveApproval('p',true)
  c.hostLinkFrame(a,'mux',{rpcId:'q',payload:{type:'question/requested',sessionId:'same',questions:[]}})
  state.questionModal=state.questions[0]
  c.markLinkAuth(a,403)
  assert.equal(state.jobs.same,undefined)
  assert.equal(state.queues.same,undefined)
  replies.shift()({status:401})
  await again
  assert.equal(state.approvals.length,0)
  assert.equal(state.questionModal,null)
  await c.submitQuestion()
  assert.equal(replies.length,0)
  h.pool.reset()
})

test('an unpaired legacy group cannot silently switch to a different token or a device-tree member',()=>{
  const src=fs.readFileSync(require.resolve('../public/app.js'),'utf8')
  const old={id:'old',url:'http://legacy.test',group:'mixed',token:'old'}
  const another={...old,id:'new',url:'http://new.test',token:'new'}
  const tree={...old,id:'tree',url:'http://tree.test',treeHost:'host'}
  const state={activeGroup:'mixed',groupActive:{mixed:'new'},autoSelect:{},server:old.url,token:old.token,servers:[old,another,tree]}
  const c={state,CAP:{isNativePlatform:()=>true},activeServers:()=>state.servers,serverToken:s=>s.token}
  vm.runInNewContext(src.slice(src.indexOf('function serverCandidates('),src.indexOf('async function pingServer(')),c)
  assert.deepEqual(Array.from(c.serverCandidates(true),s=>s.id),['old'])
})

test('only a current verified list on both healthy channels permits instant switching', async()=>{
  const h=setup()
  let epoch=1
  h.app.epoch=()=>epoch
  h.switchTo(h.a)
  await settle()
  const host=h.hosts[1],link=h.pool.links.get(host.key)
  const warm=()=>h.pool.instant(host)
  assert.equal(warm(),undefined)
  h.pool.listed(link,[],epoch)
  assert.equal(warm().entry,h.b)
  assert.equal(warm().link,link)
  const now=link.listedAt
  for(const [target,key,value] of [
    [link,'unhealthy',true],[link,'denied',true],[link,'listFailed',true],[link,'listedAt',now-95000],
    [link.streams.channels.host.link,'state','recovering'],[h.b,'disabled',true],[h.b,'token','new'],
    [h.b,'cacheRelayPin','different'],[h.b,'url','https://new.test'],[h.b.pairing,'excluded',['changed']]
  ]){
    const before=target[key]
    target[key]=value
    assert.equal(warm(),undefined,key)
    target[key]=before
  }
  epoch++
  assert.equal(warm(),undefined)
  h.pool.listed(link,[{sessionId:'old'}],1)
  assert.equal(warm(),undefined)
  h.pool.listed(link,[{sessionId:'new'}],epoch)
  assert.equal(warm().link.items[0].sessionId,'new')
  h.pool.suspend()
  assert.equal(warm(),undefined)
  h.pool.reset()
})

test('switching to a live verified standby renders its own list without waiting for another probe',async()=>{
  const h=setup()
  h.switchTo(h.a)
  await settle()
  const host=h.hosts[1]
  const link=h.pool.links.get(host.key)
  h.pool.listed(link,[{sessionId:'same',title:'from B',running:true}])
  const state={server:h.a.url,token:h.a.token,activeGroup:'A',groupActive:{},autoSelect:{},
    servers:[h.a,h.b,h.relay],sessions:[{sessionId:'same',title:'from A'}]}
  h.b.group='B'
  const noop=()=>{}
  require('../public/device-hub.js')
  const api={state,DshDeviceHub:global.DshDeviceHub,hostLinks:h.pool,personalComputers:h.app.hosts,captureConnection:()=>({valid:()=>true}),
    liveHostRoute:host=>h.pool.route(host),serverToken:s=>s.token,pingServer:()=>assert.fail('unexpected probe'),
    LS:{set:noop},selectFastestServer:noop,resetFsForServer:noop,saveServers:change=>Object.assign(state,change),renderServers:noop,syncBgConfig:noop,
    schedulePairedRefresh:noop,openStreams:()=>h.switchTo(h.b),refreshHostDescription:noop,renderSessions:noop}
  const src=fs.readFileSync(require.resolve('../public/app.js'),'utf8')
  vm.runInNewContext(src.slice(src.indexOf('async function selectPersonalHost('),src.indexOf('function mountDeviceHub()')),api)
  const instant=h.pool.instant(host)
  const selected=api.selectPersonalHost(host,()=>true,noop,noop,instant)
  assert.equal(state.sessions[0].title,'from B')
  assert.equal(state.byId.get('same').running,true)
  assert.equal(await selected,true)
  assert.deepEqual(h.calls,[h.b])
  h.pool.reset()
})

test('standby revalidation uses the verified alternate while the previous socket address stalls', async () => {
  const h=setup()
  h.switchTo(h.a)
  await settle()
  const old=h.pool.links.get('b1')
  const second={...h.b,url:'https://backup.test'}
  h.hosts[1].entries.push(second)
  const called=[]
  h.app.probe=async e=>{
    called.push(e)
    if(e===h.b)return new Promise(()=>{})
    return {ms:10}
  }
  await h.pool.connect(h.hosts[1],old)
  assert.deepEqual(called,[h.b,second])
  assert.equal(h.pool.route(h.hosts[1]),second)
  h.pool.reset()
})
