'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm'), fs=require('node:fs'), path=require('node:path')
const source=name=>fs.readFileSync(path.join(__dirname,'../public',name+'.js'),'utf8')
const app=source('app')
const scope=(id,token)=>id+'@'+token
const route=(id,token,url)=>({id,url,token,group:id,pairing:{id}})
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}}
const events=[
  {seq:1,event:{type:'user/message',data:{content:[{type:'text',text:'question'}]}}},
  {seq:2,event:{type:'user/message',data:{source:{kind:'system'},content:[{type:'text',text:'private'}]}}},
  {seq:3,event:{type:'assistant/message',data:{message:{content:[
    {type:'text',text:'answer <img src="private">'},
    {type:'tool-call',name:'private'},{type:'image',data:'private'}
  ]}}}},
  {seq:4,event:{type:'approval/asked',data:{id:'private'}}},
]
test('catalog only reads the selected scopes, rejects stale computer stamps, and chooses the newest duplicate',async()=>{
  const data=new Map(),reads=[]
  const localStorage={
    getItem:k=>{reads.push(k);return data.get(k)??null},
    setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)
  }
  const c={module:{exports:{}},localStorage,setTimeout,clearTimeout}
  vm.runInNewContext(source('history'),c)
  const cache=c.module.exports
  const save=(route,id,title,hostKey)=>cache.cacheSave(route,id,{title,hostKey,events})
  await save('lan','s','old title','b@2')
  await save('relay','s','new title','b@2')
  await save('lan','prior','other computer','a@1')
  await save('lan','legacy','pre-upgrade')
  await save('private','s','different credential','b@1')
  const key='relay:session:s'
  data.set(key,JSON.stringify({...JSON.parse(data.get(key)),updatedAt:Date.now()+500}))
  data.set('relay:cache-index',JSON.stringify(['private:session:s',key]))
  const before=[...data]
  reads.length=0
  const list=await cache.cacheCatalog(['lan','relay'],'b@2')
  assert.deepEqual(Array.from(list,x=>x.title),['new title','pre-upgrade'])
  assert.ok(list.every(row=>!row.events))
  assert.ok(!reads.some(k=>k.startsWith('private:')))
  assert.deepEqual([...data],before)
  await cache.cacheRemove('relay','s')
  assert.equal((await cache.cacheCatalog(['relay'],'b@2')).length,0)
})

test('offline lookup excludes credentials and routes reassigned to another computer',()=>{
  const direct=route('b','2','lan'),other=route('b','1','old'),relay=route('b','2','relay')
  const c={state:{servers:[direct,other,relay]},serverToken:s=>s.token,personalHostScope:scope,
    verifiedCachePeer:url=>url==='relay'?'p':'',historyCacheScope:url=>url==='relay'?'p':url,
    cacheKeyFor:(_,fields)=>fields[0]}
  vm.runInNewContext(app.slice(app.indexOf('function offlineHistoryScopes('),app.indexOf('function mountDeviceHub(')),c)
  const keys=()=>Array.from(c.offlineHistoryScopes({id:'b',key:'b@2',entries:[direct,other,relay]}))
  assert.deepEqual(keys(),['lan','p','relay'])
  direct.pairing.id='a'
  assert.deepEqual(keys(),['p','relay'])
  c.state.servers=[]
  assert.deepEqual(keys(),[])
})

test('switch never offers offline history on a rejected credential or after cancellation',async()=>{
  const target=route('b','2','lan')
  const host={id:'b',key:'b@2',entries:[target]}
  let offers=0,denied=true
  require('../public/device-hub.js')
  const c={DshDeviceHub:global.DshDeviceHub,state:{servers:[target],autoSelect:{},groupActive:{}},serverToken:s=>s.token,
    personalComputers:()=>[host],captureConnection:()=>({valid:()=>true}),
    pingServer:async(_,token,pairing,probe)=>{probe.denied=denied;return Infinity}}
  vm.runInNewContext(app.slice(app.indexOf('async function selectPersonalHost('),app.indexOf('function mountDeviceHub(')),c)
  const attempt=valid=>c.selectPersonalHost(host,()=>valid,()=>offers++)
  assert.equal(await attempt(true),false)
  denied=false
  assert.equal(await attempt(false),false)
  assert.equal(offers,0)
  assert.equal(await attempt(true),false)
  assert.equal(offers,1)
  assert.equal(c.state.server,undefined)
})
test('gateway probe distinguishes HTTP authorization errors from offline failures',async()=>{
  let code=401,count=0
  const c={module:{exports:{}},performance,AbortController,clearTimeout,setTimeout,
    fetch:async url=>url.includes('/health')?Response.json({service:'dsh-remote',ok:true}):Response.json({},{status:code})}
  vm.runInNewContext(source('network'),c)
  const check=()=>c.module.exports.probeGateway('http://localhost',{headers:{authorization:'Bearer test'},onDenied:()=>count++})
  for(code of [401,403,426,503])assert.equal(await check(),Infinity)
  assert.equal(count,3)
})
test('an explicit switch verifies the DSH host after authentication, without changing automatic probes',async()=>{
  let reachable=false,denied=0,code=200
  const paths=[]
  const c={module:{exports:{}},performance,AbortController,clearTimeout,setTimeout,fetch:async(url,opts)=>{
    paths.push(url)
    if(url.includes('probe=live')){
      assert.equal(opts.headers,undefined)
      return Response.json({service:'dsh-remote',ok:true})
    }
    assert.equal(opts.redirect,'error')
    assert.equal(opts.headers.authorization,'Bearer test')
    if(url.includes('events.poll'))return Response.json({kind:'host',ok:true,check:true})
    assert.ok(url.endsWith('/health?probe=fresh'))
    return Response.json({service:'dsh-remote',ok:true,upstreamReachable:reachable},{status:code})
  }}
  vm.runInNewContext(source('network'),c)
  const probe=verifyHost=>c.module.exports.probeGateway('http://localhost',{verifyHost,headers:{authorization:'Bearer test'},onDenied:()=>denied++})
  assert.ok(Number.isFinite(await probe(false)))
  assert.equal(paths.length,2)
  assert.equal(await probe(true),Infinity)
  assert.equal(denied,0)
  reachable=true
  assert.ok(Number.isFinite(await probe(true)))
  code=403
  assert.equal(await probe(true),Infinity)
  assert.equal(denied,1)
})
test('a shared paired-address probe propagates a denial to the host selector as well',async()=>{
  const entry={pairing:{id:'a'.repeat(32),excluded:[],source:'saved'}}
  const c={module:{exports:{}},AbortController,clearTimeout,setTimeout,URL,TextEncoder,Headers,
    location:{href:'http://localhost/'},crypto:require('node:crypto').webcrypto,
    fetch:async()=>Response.json({},{status:401})}
  vm.runInNewContext(source('network'),c)
  const guard=c.module.exports.guardPairedRequests(()=>entry)
  let denied=false
  const initial=guard.check('http://localhost','test')
  const selection=guard.check('http://localhost','test',()=>{denied=true})
  await Promise.all([assert.rejects(initial,/UNVERIFIED/),assert.rejects(selection,/UNVERIFIED/)])
  assert.equal(denied,true)
})

class Element{
  constructor(tag){
    this.tag=tag;this.children=[];this.scrollTop=0
    this.classList={add(){},remove(){},contains:()=>true}
  }
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  setAttribute(){}
  addEventListener(name,fn){this[name]=fn}
  showModal(){this.open=true}
  close(){this.open=false}
  remove(){this.removed=true}
  querySelector(tag){return this.all().find(el=>el.tag===tag)}
  all(){return [this,...this.children.flatMap(n=>n.all())]}
  text(){return this.all().map(n=>n.textContent).join(' ')}
}
function fixture(){
  const body=new Element('body'),home=new Element('main')
  const document={body,createElement:t=>new Element(t),createDocumentFragment:()=>new Element('fragment'),
    getElementById:id=>id==='view-home'?home:new Element('div')}
  const c={document,addEventListener(){},setInterval(){},window:{scrollY:0}}
  Object.assign(c.window,{document,addEventListener(){}})
  vm.runInNewContext(source('device-hub'),c)
  const hub=c.window.DshDeviceHub
  const a=route('a','1','lan-a'),b=route('b','2','lan-b')
  const state={server:a.url,token:a.token,servers:[a,b],byId:new Map(),current:null}
  const hosts=()=>hub.hosts(state,scope)
  const load={id:'same',scope:'b',hostKey:'b@2',events,title:'B',updatedAt:1234}
  const calls=[]
  const cache=c.window.DshHistory={cacheCatalog:async()=>[load],cacheLoad:async()=>load}
  const controller={state,scope,disconnected:()=>false,human:e=>!e.data?.source,forget(){},
    historyScopes:h=>new Set([h.id]),select:async(h,valid,offline)=>{offline();return false},
    show:()=>{home.classList.contains=()=>false},open:id=>calls.push(id),
    reload:async()=>true,warn:()=>calls.push('warn')}
  hub.mount(controller)
  const dialog=()=>body.children.at(-1)
  const select=id=>hub.select(hosts()[1],id)
  return {hub,state,cache,controller,dialog,select,load,calls,b}
}
test('offline reading uses only local text, keeps the active computer untouched, and backs out in two steps', async()=>{
  const f=fixture(),start=structuredClone(f.state)
  await f.select('same')
  const dialog=f.dialog()
  assert.match(dialog.text(),/离线只读/)
  assert.match(dialog.text(),/question.*answer/)
  assert.match(dialog.text(),/附件，联网后查看/)
  assert.doesNotMatch(dialog.text(),/ private /)
  assert.equal(dialog.all().some(x=>['a','img','input','textarea','form'].includes(x.tag)),false)
  assert.deepEqual(f.state,start)
  assert.deepEqual(f.calls,[])
  assert.equal(f.hub.backOffline(),true)
  assert.ok(dialog.open)
  assert.equal(dialog.all().some(n=>n.className==='hub-card'),true)
  assert.equal(f.hub.backOffline(),true)
  assert.equal(dialog.open,false)
  assert.equal(f.hub.backOffline(),false)
})
test('empty cache and missing conversation remain read only, and forgetting a computer dismisses the reader',async()=>{
  const f=fixture()
  f.cache.cacheCatalog=async()=>[]
  await f.select('missing')
  assert.match(f.dialog().text(),/没有可阅读/)
  f.hub.backOffline()
  assert.match(f.dialog().text(),/暂无对话缓存/)
  f.hub.forget(f.b)
  assert.equal(f.dialog().open,false)
  assert.deepEqual(f.calls,[])
})
test('offline switches retain the original host and relay page even after retry; denial never reads history',async()=>{
  for(const denied of [true,false]){
    const f=fixture()
    let reads=0
    f.cache.cacheCatalog=async()=>{reads++;return []}
    f.controller.select=async(h,valid,offline,rejected)=>{(denied?rejected:offline)();return false}
    const host=f.hub.hosts(f.state,scope)[1]
    await f.hub.selectInPlace(host)
    assert.equal(reads,denied?0:1)
    assert.match(f.dialog().text(),denied?/重新验证/:/暂时连不上/)
    assert.match(f.dialog().text(),/留在「a」/)
    assert.equal(f.state.server,'lan-a')
    f.controller.show=()=>assert.fail('must keep the relay page')
    f.controller.refresh=()=>f.calls.push('refresh')
    f.controller.select=async(h,valid)=>{
      assert.ok(valid())
      f.state.server='lan-b';f.state.token='2'
      return true
    }
    await f.dialog().all().find(n=>n.textContent==='重新连接').click()
    assert.deepEqual(f.calls,['refresh'])
  }
})
test('address management from denial, unavailable, cached list and message always targets the requested computer',async()=>{
  for(const mode of ['denied','unavailable','list','message']){
    const f=fixture()
    const before=structuredClone(f.state)
    f.controller.advanced=h=>f.calls.push([h.id,h.key])
    if(mode==='unavailable')f.cache.cacheCatalog=async()=>[]
    f.controller.select=async(h,valid,offline,denied)=>{
      if(mode==='denied')denied('Pair again')
      else offline('Check the relay')
      return false
    }
    await f.select(mode==='message'?'same':undefined)
    const dialog=f.dialog()
    if(mode!=='message')assert.match(dialog.text(),mode==='denied'?/Pair again/:/Check the relay/)
    if(mode==='list')assert.match(dialog.text(),/本机缓存/)
    const inspect=dialog.all().find(n=>n.textContent==='检查连接方式')
    assert.ok(inspect,mode)
    inspect.click()
    assert.equal(dialog.open,false)
    assert.deepEqual(f.calls,[['b','b@2']])
    assert.deepEqual(f.state,before)
  }
})
test('opening a row on the already disconnected host never enters the live composer',async()=>{
  const f=fixture()
  assert.equal(f.hub.openCachedRow('same'),false)
  f.controller.disconnected=()=>true
  f.controller.select=()=>assert.fail('opening an already disconnected row should not probe routes')
  f.load.hostKey='a@1'
  f.load.scope='a'
  assert.equal(f.hub.openCachedRow('same'),true)
  await tick()
  assert.match(f.dialog().text(),/question.*answer/)
  assert.equal(f.state.current,null)
  assert.deepEqual(f.calls,[])
})
test('closing or revoking access during a pending cache read cannot expose a late reply',async()=>{
  for(const action of ['close','revoke','clear']){
    const f=fixture(),wait=deferred()
    f.cache.cacheLoad=()=>wait.promise
    const opening=f.select('same')
    await tick()
    if(action==='revoke'){f.b.token='3';f.hub.refresh()}
    if(action==='close')f.hub.backOffline()
    if(action==='clear')f.hub.clear()
    wait.resolve(f.load)
    await opening
    assert.doesNotMatch(f.dialog().text(),/answer/)
  }
})
test('reconnect requires a verified target and a fresh list before opening its conversation',async()=>{
  for(const listed of [true,false]){
    const f=fixture()
    await f.select('same')
    f.controller.select=async(h,valid)=>{
      assert.equal(h.key,'b@2')
      assert.ok(valid())
      f.state.server='lan-b'
      f.state.token='2'
      return true
    }
    f.controller.reload=async()=>{
      assert.deepEqual(f.calls,[])
      if(listed)f.state.byId.set('same',{})
      return true
    }
    const retry=f.dialog().all().find(n=>n.textContent==='重新连接')
    await retry.click()
    assert.deepEqual(f.calls,[listed?'same':'warn'])
    assert.equal(f.dialog().open,false)
  }
})
