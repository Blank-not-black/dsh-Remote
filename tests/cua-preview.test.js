'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const vm = require('node:vm')
const fs = require('node:fs')
const net = require('node:net')
const {latest, localCandidate} = require('../public/cua.js')
const row = (seq, type, data) => ({seq, event: {type, data, time: seq}})
const shot = {attachmentId:'a'.repeat(64), mediaType:'image/png'}
const call = row(2,'tool/call',{name:'cua_run_code',callId:'one',arguments:{description:'Read editor',code:'private'}})
const result = id => row(3,'tool/result',{message:{source:{callId:id},content:[{type:'image', attachment:shot}]}})

test('CUA snapshots must match the current turn and call, never a nearby image', () => {
  const start = row(1,'turn/start',{})
  assert.equal(latest([start, result('one')]), undefined)
  const rows = [start,call,result('other')]
  assert.deepEqual(latest(rows), {seq:1, description:'Read editor', ended:false})
  rows.push(result('one'),row(4,'turn/end',{}))
  assert.deepEqual(latest(rows), {seq:1,description:'Read editor',image:shot,time:3,ended:true})
  assert.equal(latest([...rows,row(5,'turn/start',{}),result('one')]), undefined)
})
test('Direct preview requires a matching private socket and local gateway, including when relay uses loopback', () => {
  const source = fs.readFileSync(require.resolve('../gateway.js'),'utf8')
  const check = vm.runInNewContext(source.slice(source.indexOf('function directCuaPreview('),source.indexOf('function appendPairingLog(')) + ';directCuaPreview',
    { net, URL, relayHost:{isRelayRequest: req => req.broker} })
  const headers = {host:'192.168.0.2:8787'}
  const socket = {remoteAddress:'192.168.0.5',localAddress:'192.168.0.2',localPort:8787}
  assert.equal(check({headers,socket}),true)
  assert.equal(check({headers,socket,broker:true}),false)
  for (const remoteAddress of ['203.0.113.1','::ffff:203.0.113.1','127.0.0.1','::1','100.72.0.2']) {
    assert.equal(check({headers,socket:{...socket,remoteAddress}}), false)
  }
  for (const key of ['forwarded','via','x-forwarded-for','x-forwarded-proto','x-real-ip','x-forwarded-host']) {
    assert.equal(check({socket,headers:{...headers,[key]:'test'}}),false)
  }
  assert.equal(check({headers:{host:'192.168.0.7:8787'},socket}),false)
  assert.equal(check({headers:{host:'127.0.0.1:8787'},socket:{...socket,localAddress:'127.0.0.1',remoteAddress:'127.0.0.1'},broker:true}), false)
  for(const url of ['http://127.0.0.1:8787','http://192.168.0.2:8787','https://[fd11::1]']) assert.ok(localCandidate(url))
  for(const url of ['http://192.168.1.1.example.org','https://example.org','https://8.8.8.8','http://172.32.0.1','https://[2001:db8::1]']) assert.equal(localCandidate(url),false)
})
async function fixture(platform) {
  const {createCuaPreview} = await import('../packages/plugin/cua-preview.mjs')
  let time = 100
  const bus = new EventEmitter()
  bus.effect = action => bus.dispose = action()
  const preview = createCuaPreview(bus, () => time, platform)
  const submit = (sessionId, windowId='abc') => bus.emit('cua/operation-submit',{sessionId,method:'click',target:{appName:'Fixture',windowId}})
  return {bus, preview, submit, advance:ms=>time+=ms}
}
test('Desktop producer wakes on explicit demand only, rejects stale and cross-session frames', async () => {
  const {preview,submit,advance,bus} = await fixture()
  submit('A'); submit('B')
  assert.equal(preview.read('A',true,true).available,false)
  const waiting = preview.source({},new EventEmitter())
  assert.equal(preview.read('A',false,true).active,false)
  assert.equal(preview.read('A',true,false).frame,undefined)
  assert.equal(preview.read('A',true,true).active,true)
  const job = await waiting
  assert.equal(job.sessionId,'A')
  const frame = 'data:image/jpeg;base64,/9j/AA=='
  for (const sent of [{...job,key:'old',frame},{...job,app:'Other',frame},{...job,frame:'data:image/svg+xml,foo'}]) {
    await preview.source(sent)
    assert.equal(preview.read('A',true,true).frame,undefined)
  }
  await preview.source({...job,frame})
  assert.equal(preview.read('B',true,true).busy,true)
  assert.equal(preview.read('A',false,true).frame,undefined)
  assert.equal(preview.read('A',true,false).frame,undefined)
  assert.equal(preview.read('A',true,true).frame,frame)
  assert.equal(preview.read('A',true,true).frame,undefined)
  await preview.source({...job,frame})
  advance(1800)
  assert.deepEqual(await preview.source({...job,frame}),{})
  assert.equal(preview.read('A',true,true).frame,undefined)
  bus.emit('session/event',{id:'A'},{type:'turn/end'})
  assert.equal(preview.read('A',true,true).active,false)
  assert.deepEqual(await preview.source({...job,frame}),{})
  bus.dispose()
})
for (const direct of [false,true]) test('Live card defaults off, drops late frames and resets on '+(direct?'LAN':'relay'), async () => {
  const nodes = new Map(), handlers = {}, pending = []
  function node(key) {
    if (!nodes.has(key)) nodes.set(key, {
      classList:{toggle(){}}, append(){}, querySelector:node,
      setAttribute(k,v){this[k]=v}, removeAttribute(k){delete this[k]},
      showModal(){this.open=true}, close(){this.open=false;this.onclose()},
    })
    return nodes.get(key)
  }
  const on = (event, fn) => { handlers[event] = fn }
  const document = {getElementById:node,createElement:node,body:node('body'),addEventListener:on}
  const window = {addEventListener:on}
  let next, generation = 0, session = 'A', running = true, connection = direct
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/cua.js'),'utf8'), {
    window, document, AbortController, setTimeout:fn => { next=fn }, clearTimeout:()=>{next=null},
  })
  window.DshCua.mount({
    session:()=>session, running:()=>running, visible:()=>true, direct:()=>connection,
    connection:()=>{const id=generation;return {valid:()=>generation===id}},
    entries:()=>[row(1,'turn/start',{}),call],
    preview:(id,live,signal)=>new Promise(resolve=>pending.push({id,live,signal,resolve})),
  })
  const live = node('[data-live]'), image = node('img'), card = node('dialog')
  const frame = 'data:image/jpeg;base64,/9j/AA=='
  async function reply(expected, data = {}) {
    const req = pending.shift()
    assert.equal(req.live,expected)
    req.resolve({available:true,active:true,app:'Editor',...data})
    await new Promise(resolve=>setImmediate(resolve))
  }
  assert.equal(pending.length,0)
  for (const stop of ['button','background','session','connection','turn','route','close']) {
    node('button').onclick()
    assert.equal(live['aria-pressed'],'false')
    assert.equal(live.hidden,true)
    await reply(false,{frame})
    assert.equal(image.src,undefined)
    assert.equal(live.hidden,false)
    live.onclick()
    assert.equal(live['aria-pressed'],'true')
    await reply(true,{frame})
    assert.equal(image.src,frame)
    assert.match(node('header small').textContent,direct?/局域网实时预览/:/中转实时预览/)
    next()
    if (stop==='button') live.onclick()
    if (stop==='background') { document.hidden=true; handlers.visibilitychange() }
    if (stop==='session') { session='B'; window.DshCua.sync() }
    if (stop==='connection') { generation++; window.DshCua.sync() }
    if (stop==='turn') { running=false; window.DshCua.sync() }
    if (stop==='route') { connection=!direct; live.onclick() }
    if (stop==='close') node('[data-close]').onclick()
    assert.equal(pending[0].signal.aborted,true)
    await reply(true,{frame})
    assert.equal(image.src,undefined)
    assert.equal(live['aria-pressed'],'false')
    if (stop==='button') await reply(false)
    if (card.open) card.close()
    assert.equal(pending.length,0)
    assert.equal(next,null)
    document.hidden=false; running=true; connection=direct
    window.DshCua.sync()
  }
  node('button').onclick()
  await reply(false,{available:false})
  assert.equal(live.hidden,true)
  assert.equal(next,null)
})

test('No CUA preview on a non-window operation, old host or expired Desktop capability', async () => {
  const {preview,advance,bus,submit} = await fixture()
  await preview.source({key:'probe'})
  bus.emit('cua/operation-submit',{sessionId:'A',target:{appName:'Fixture'}})
  assert.equal(preview.read('A',true,true).active,false)
  submit('A')
  assert.equal(preview.read('A',true,false).available,true)
  advance(20000)
  assert.equal(preview.read('A',true,false).available,false)
  bus.dispose()
})

test('Real Desktop uses JSON arguments and nested CUA dispatch; retain description and only the selected app', () => {
  const start=row(1,'turn/start',{})
  const root=row(2,'tool/call',{name:'cua_run_code',callId:'one',arguments:JSON.stringify({description:'Read editor', code:'secret'})})
  const nested=(method,name,rootCallId='one')=>row(3,'tool/ptc-dispatch',{name:'cua',rootCallId,subCallId:'sub',arguments:{method},content:[{type:'text',text:JSON.stringify({appHandle:'h',name})}]})
  for (const noise of [nested('listApps','Other'),nested('getApp','Other','foreign'),nested('getApp','C:/secret')])
    assert.deepEqual(latest([start,root,noise]),{seq:1,description:'Read editor',ended:false})
  const rows=[start,root,nested('getApp','Editor'),nested('getState','Other'),result('one'),row(6,'turn/end',{})]
  assert.equal(latest(rows).app,'Editor')
  assert.equal(latest(rows).description,'Read editor')
  assert.equal(latest(rows).image,shot)
  assert.equal(latest([...rows,row(7,'turn/start',{}),root]).app,undefined)
})
test('One-shot LAN frame is fresh, single-use and cancelled on close, window switch or turn end',async()=>{
  const {preview,submit,bus}=await fixture()
  const frame='data:image/jpeg;base64,/9j/AA=='
  await preview.source({key:'probe'})
  submit('A')
  for (const reason of ['close','window','end','stop','ok']) {
    bus.emit('session/event',{id:'A'},{type:'turn/start'})
    submit('A')
    const response=new EventEmitter()
    const result=preview.snapshot('A',response)
    const job=await preview.source({key:'probe'})
    assert.ok(job.key)
    assert.ok(preview.read('A',true,true).busy)
    assert.ok((await preview.snapshot('A',new EventEmitter())).busy)
    await preview.source({...job,key:'old',frame})
    if(reason==='close')response.emit('close')
    if(reason==='window')submit('A','other')
    if(reason==='end')bus.emit('session/event',{id:'A'},{type:'turn/end'})
    if(reason==='stop')await preview.source({...job,stopped:true})
    await preview.source({...job,frame})
    assert.equal((await result).frame,reason==='ok'?frame:undefined)
    assert.equal(response.listenerCount('close'),0)
    assert.deepEqual(await preview.source({...job,frame}),{})
    if(reason==='stop'){
      submit('A')
      assert.equal(preview.read('A',true,true).active,false)
      bus.emit('session/event',{id:'A'},{type:'turn/end'})
    }
  }
  bus.dispose()
})

test('Local Desktop gets only the matching receiver and releases its Host subscription after one shot',async()=>{
  const {preview,submit,bus}=await fixture()
  let stopped=false
  const cast={async *events(id,signal){
    assert.equal(id,'A')
    yield [{status:'streaming',window:{appName:'Other'},media:{rx:'secret'}},
      {status:'streaming',window:{appName:'Fixture',title:'secret'},media:{rx:'rxA'}}]
    await new Promise(resolve=>signal.addEventListener('abort',()=>{stopped=true;resolve()}))
  }}
  bus.get=id=>id==='appCast'?cast:undefined
  await preview.source({key:'probe'})
  submit('A')
  assert.equal(stopped,false)
  const result=preview.snapshot('A',new EventEmitter())
  await new Promise(resolve=>setImmediate(resolve))
  const job=await preview.source({key:'probe'})
  assert.deepEqual(job.states,[{status:'streaming',window:{appName:'Fixture'},media:{rx:'rxA'}}])
  assert.doesNotMatch(JSON.stringify(preview.read('A',true,true)),/rxA|secret/)
  await preview.source({...job,frame:'data:image/jpeg;base64,/9j/AA=='})
  assert.ok((await result).frame)
  assert.equal(stopped,true)
  bus.dispose()
})

async function nativeFixture(platform) {
  const base=await fixture(platform)
  const {bus,preview}=base
  const calls=[]
  const grant={identity:{id:'editor'},lifetime:new AbortController()}
  const image={windowId:'42',mimeType:'image/png',data:'iVBORw0KGgoAAA=='}
  const client={async request(...args){calls.push(args);return image}}
  const policy={
    clients:new Map([[client,{agent:{id:'A'},handles:new Map([['handle',grant]])}]]),
    run(c,h,signal,dispatch){assert.equal(c,client);assert.equal(h,'handle');return dispatch(signal)}
  }
  bus.get=key=>key==='cuaAccess'?{policy}:undefined
  const submitWindow=(windowId='42')=>bus.emit('cua/operation-submit',{sessionId:'A',method:'getState',target:{appName:'Editor',appId:'editor',windowId}})
  submitWindow()
  bus.emit('session/event',{id:'A'},{type:'turn/end'})
  const capture=(id='A',res=new EventEmitter())=>preview.capture(id,res,false)
  return {...base,calls,grant,client,image,policy,submitWindow,capture}
}
test('Idle capture uses only the active consent and original native window, without appCast or another model turn', async()=>{
  const {bus,calls,preview,capture,advance}=await nativeFixture()
  assert.equal(preview.read('A',true,true).active,false)
  assert.equal((await capture('B')).code,'unavailable')
  advance(90000)
  const result=await capture()
  assert.equal(result.frame,'data:image/png;base64,iVBORw0KGgoAAA==')
  assert.deepEqual(calls[0].slice(0,2),['screenshot',{appHandle:'handle',windowId:'42'}])
  assert.equal((await capture()).code,'busy')
  advance(5000)
  assert.ok((await capture()).frame)
  advance(510000)
  assert.equal((await capture()).code,'unavailable')
  assert.equal(calls.length,2)
  bus.dispose()
})
test('Idle capture discards late, foreign or unauthorized frames and does not queue a second request',async()=>{
  for(const change of ['close','switch','new-turn','dispose','revoke','mismatch','replaced','block','denied']){
    const {capture,bus,policy,client,submitWindow,grant,image}=await nativeFixture()
    let finish
    client.request=()=>new Promise(resolve=>{finish=resolve})
    const response=new EventEmitter()
    if(change==='denied')policy.run=async()=>{throw Error('revoked')}
    const pending=capture('A',response)
    if(change!=='denied'){
      assert.equal((await capture()).code,'busy')
      if(change==='close')response.emit('close')
      if(change==='switch')submitWindow('other')
      if(change==='new-turn')bus.emit('session/event',{id:'A'},{type:'turn/start'})
      if(change==='dispose')bus.emit('agent/disposed',{agent:{id:'A'}})
      if(change==='revoke')grant.lifetime.abort()
      if(change==='mismatch')image.windowId='43'
      if(change==='replaced')policy.clients.get(client).handles.set('handle',{...grant})
      if(change==='block')bus.get=key=>key==='cuaAccess'?{policy}:{blocked:{get:()=>true}}
      finish(image)
    }
    assert.equal((await pending).code,'unavailable',change)
    assert.equal(response.listenerCount('close'),0)
    bus.dispose()
  }
})

test('Windows frame mismatch takes a single verified PNG, never a live feed or a different HWND',async()=>{
  for(const reason of ['ok','other-platform','denied','not-visible','other-app','parent','title','resize','replaced','revoke','changed','stop','cancel','ended']){
    const {bus,capture,client,grant,preview,submitWindow}=await nativeFixture(reason==='other-platform'?'linux':'win32')
    const get=bus.get
    let runs=0,lists=0,closed=false,display
    const output={
      async closeIfIdle(){closed=true},
      async resolveWindow(id){return reason==='parent'?'99':id},
      async run(key,id,signal,callbacks){
        runs++
        assert.equal(id,'42')
        display=callbacks
        callbacks.ready({rx:'only-42'},{title:reason==='title'?'other':'Clock'})
        if(!signal.aborted)await new Promise(resolve=>signal.addEventListener('abort',resolve))
      }
    }
    bus.get=k=>k==='appCast'?{output}:get(k)
    client.request=async(method,args)=>{
      assert.equal(args.appHandle,'handle')
      if(method==='screenshot')throw Object.assign(Error('failure'),{code:reason==='denied'?'APP_ACCESS_REVOKED':'WINDOW_CHANGED'})
      assert.equal(method,'listWindows')
      lists++
      return [{windowId:'42',appName:reason==='other-app'?'Other':'Editor',title:'Clock',
        isOnScreen:reason!=='not-visible',bounds:{x:0,y:0,width:reason==='changed'&&lists===2?740:760,height:400}}]
    }
    await preview.source({key:'probe'})
    const res=new EventEmitter()
    const pending=capture('A',res)
    await new Promise(resolve=>setImmediate(resolve))
    const job=await preview.source({key:'probe'})
    if(job.key){
      assert.equal(job.png,true)
      assert.equal(job.states[0].media.rx,'only-42')
      assert.equal((await capture()).code,'busy')
      const frame='data:image/png;base64,iVBORw0KGgoAAA=='
      await preview.source({...job,frame:'data:image/jpeg;base64,/9j/AA=='})
      assert.equal((await preview.source({key:'probe'})).key,job.key)
      display.resize(760,400)
      if(reason==='resize')display.resize(820,400)
      if(reason==='ended')display.ended()
      if(reason==='replaced')submitWindow('99')
      if(reason==='revoke')grant.lifetime.abort()
      if(reason==='cancel')res.emit('close')
      if(reason==='stop')await preview.source({...job,stopped:true})
      await preview.source({...job,frame})
    }
    const result=await pending
    assert.equal(result.frame,reason==='ok'?'data:image/png;base64,iVBORw0KGgoAAA==':undefined,reason)
    assert.equal(runs,['other-platform','denied','not-visible','other-app','parent'].includes(reason)?0:1,reason)
    if(runs)assert.equal(closed,true)
    assert.deepEqual(await preview.source({key:'probe'}),{})
    bus.dispose()
  }
})
