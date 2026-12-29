'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const http=require('node:http')
const {spawn}=require('node:child_process')
const {once}=require('node:events')
const {setTimeout:delay}=require('node:timers/promises')
const {Registry}=require('../relay/registry.cjs')
const {createBroker}=require('../relay/broker.cjs')
const {AccountTree}=require('../relay/account-tree.cjs')
const {TERM}=require('../relay/afdian-orders.cjs')
require('../public/account-tree.js')
const {signed,mergeRoutes}=global.DshAccountTree
const controller=()=>crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
function dir(t){
  const p=fs.mkdtempSync(path.join(os.tmpdir(),'remote-owner-test-'))
  t.after(()=>fs.rmSync(p,{recursive:true,force:true}))
  return p
}
function mock(root,id,clock=Date.now){
  return new AccountTree({root,now:clock,identity:()=>id.repeat(32),
    describe:()=>({name:'电脑 '+id,urls:['http://192.168.1.'+id+':8787','file:///bad','http://test:a@bad/'],fingerprint:id.repeat(64)}),
    relay:{},post:async()=>{throw Error('no network in local mode')}})
}
function call(t){
  return async input=>{
    if(input.action==='challenge')return t.challenge()
    const auth=t.authenticate(input)
    return auth.reply(await t.action(auth.input,auth.id))
  }
}
test('new controllers see every owned host, local encrypted copies survive restart, revocation wins over a stale offline snapshot',async t=>{
  let now=Date.now()
  const aRoot=dir(t),a=mock(aRoot,'1',()=>now),b=mock(dir(t),'2'),c=mock(dir(t),'3')
  a.create('本地主机',null,false)
  const response=a.approve(b.prepare('笔记本'))
  assert.throws(()=>c.accept(response))
  b.accept(response)
  assert.throws(()=>b.accept(response))
  assert.equal(a.tree.hosts.length,2)
  assert.equal(b.tree.account,a.tree.account)
  assert.equal(b.tree.hosts[0].urls.length,1)
  const key=await controller(),unrelated=await controller()
  let captured
  const code=a.invite()
  const view=await signed(async x=>{if(x.action==='signed')captured=x;return call(a)(x)},key,{action:'claim',code,name:'手机'})
  assert.equal(view.hosts.length,2)
  assert.ok(!JSON.stringify(view).includes(a.data.wallet))
  assert.ok(!JSON.stringify(view).includes(a.data.seed))
  assert.equal(view.hosts[0].token,undefined)
  assert.throws(()=>a.authenticate(captured),/OWNER_REQUIRED/)
  await assert.rejects(signed(call(a),unrelated,{action:'claim',code}),/WRONG_CODE/)
  await assert.rejects(signed(call(a),unrelated,{action:'sync'}),/OWNER_REQUIRED/)
  await assert.rejects(signed(call(a),key,{action:'backup'}),/OWNER_REQUIRED/)
  const old=view.blob
  const target=view.hosts[1].token
  assert.equal(b.authorize(target),null)
  b.merge(old)
  assert.equal(b.authorize(target),view.device)
  assert.equal(a.authorize(target),null)
  const mobile=await signed(call(b),key,{action:'sync'})
  assert.equal(mobile.account,view.account)
  assert.equal(mobile.devices[0].name,'手机')
  assert.ok(!fs.readFileSync(a.file,'utf8').includes('本地主机'))
  const again=mock(aRoot,'1')
  assert.equal(again.tree.account,view.account)
  assert.equal(again.tree.devices.length,1)
  again.revoke(view.device)
  b.merge(again.packet());b.merge(old)
  assert.equal(b.authorize(target),null)
  await assert.rejects(signed(call(b),key,{action:'sync'}),/OWNER_REQUIRED/)
  c.create('其他用户',null,false)
  assert.throws(()=>c.merge(old))
  assert.throws(()=>b.merge('A'+old.slice(2)))
  const expired=a.invite()
  now+=310000
  await assert.rejects(signed(call(a),unrelated,{action:'claim',code:expired}),/WRONG_CODE/)
  fs.writeFileSync(a.file,'broken')
  const broken=mock(aRoot,'1')
  assert.throws(()=>broken.view(),/TREE_DAMAGED/)
  assert.throws(()=>broken.create('new'))
})
test('existing groups and credentials survive same names, duplicates, reconnect and route updates',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2')
  a.create('甲',null,false);b.accept(a.approve(b.prepare('电脑')))
  const tree=await signed(call(a),await controller(),{action:'claim',code:a.invite()})
  const initial={id:'a',url:'http://192.168.1.10',token:'old',group:'电脑'}
  const state={servers:[{...initial}],groups:['电脑'],activeGroup:'电脑',groupActive:{电脑:'a'},autoSelect:{电脑:false}}
  let n=0
  assert.equal(mergeRoutes(state,tree,()=>String(++n)),true)
  assert.equal(mergeRoutes(state,tree,()=>String(++n)),false)
  assert.deepEqual(state.servers[0],initial)
  assert.equal(state.servers[1].pairing.id,tree.hosts[1].id)
  assert.equal(state.servers[1].group,'电脑 (2)')
  assert.equal(state.activeGroup,'电脑')
  tree.hosts[1].urls=['https://new.example.test']
  mergeRoutes(state,tree,()=>String(++n))
  assert.equal(state.servers.length,2)
  assert.equal(state.servers[1].url,'https://new.example.test')
  assert.equal(state.groupActive['电脑 (2)'],state.servers[1].id)
})
const token='owner-test-gateway-12345'
test('signed routes keep offline and manual entries, reject stale updates and retire only the named controller grant',async t=>{
  const {a,b,id}=await roleFixture(t)
  let state={servers:[],groups:[],autoSelect:{},groupActive:{}}
  const tree=a.view(id),host=tree.hosts.find(h=>h.id===b.identity())
  const primary=host.urls[0],relay='https://relay.example.test',manual='http://192.168.10.4'
  const independent={url:'http://192.168.3.3',id:'independent',token:'unrelated',pairing:{id:host.id}}
  let n=0
  const sync=(data=tree)=>mergeRoutes(state,data,()=>String(++n))
  const own=()=>state.servers.filter(s=>s.treeHost===host.id&&s.token===host.token)
  host.urls=[primary,relay]
  assert.ok(sync())
  assert.equal(own().length,2)
  const standalone={...own()[0],id:'other',url:'http://192.168.5.5',token:'dt1_'+'f'.repeat(32)+'.'+'x'.repeat(43)}
  const local={...own()[0],id:'manual',url:manual,treeManual:true}
  state.servers.push(standalone,local,independent)
  const previous=structuredClone(tree)
  assert.equal(sync({...tree,hosts:tree.hosts.filter(h=>h.id!==b.identity())}),false)
  host.seq++;host.urls=[]
  assert.ok(sync())
  assert.deepEqual(own().map(s=>s.url),[primary,relay,manual])
  host.seq++;host.encrypted=true;host.urls=[relay]
  assert.ok(sync())
  assert.deepEqual(own().map(s=>s.url),[manual])
  state=JSON.parse(JSON.stringify(state))
  assert.equal(sync(previous),false)
  assert.deepEqual(own().map(s=>s.url),[manual])
  host.seq++;host.urls=[primary]
  assert.ok(sync())
  assert.deepEqual(own().map(s=>s.url),[manual,primary])
  state.server=primary;state.token=host.token
  host.seq++;host.urls=[relay]
  assert.ok(sync())
  assert.deepEqual(own().map(s=>s.url),[manual,primary])
  state.server=undefined;state.token=undefined
  assert.ok(sync())
  assert.deepEqual(own().map(s=>s.url),[manual])
  assert.ok(sync({...tree,retiredHosts:[host.id],hosts:tree.hosts.filter(h=>h.id!==host.id)}))
  state=JSON.parse(JSON.stringify(state))
  assert.equal(sync(previous),false)
  assert.deepEqual(own(),[])
  assert.ok(state.servers.some(s=>s.id==='other'))
  assert.ok(state.servers.some(s=>s.id==='independent'))
  assert.ok(!JSON.stringify(state.treeRouteState).includes('dt1_'))
  const restored=mock(dir(t),'4'),old=mock(dir(t),'5')
  old.create('原电脑',null,false)
  restored.restoreKit(old.exportKit())
  assert.deepEqual(restored.view().retiredHosts,[old.identity()])
})

test('a stale unrestricted receipt cannot repopulate routes after a controller scope reduction',async t=>{
  const {a,b,id,change}=await roleFixture(t)
  const state={servers:[],groups:[],autoSelect:{},groupActive:{}}
  const old=a.view(id)
  let n=0
  const sync=tree=>mergeRoutes(state,tree,()=>String(++n))
  assert.ok(sync(old))
  assert.ok(state.servers.some(s=>s.treeHost===b.identity()))
  await change(a,'limited')
  assert.ok(sync(a.view(id)))
  assert.equal(state.servers.length,0)
  assert.equal(sync(old),false)
  delete old.devices.find(d=>d.id===id).roleSeq
  assert.equal(sync(old),false)
  assert.equal(state.servers.length,0)
  await change(a,'personal')
  assert.ok(sync(a.view(id)))
  assert.ok(state.servers.some(s=>s.treeHost===b.identity()))
})

const certFile=path.join(__dirname,'fixtures/relay-test-cert.pem')
async function port(){
  const s=http.createServer()
  s.listen(0,'127.0.0.1');await once(s,'listening')
  const n=s.address().port
  await new Promise(r=>s.close(r))
  return n
}
async function until(fn){
  for(let i=0;i<150;i++){if(await fn())return;await delay(60)}
  throw Error('condition timed out')
}
async function gateway(root,origin){
  const p=await port(),base='http://127.0.0.1:'+p
  const env={...process.env}
  for(const k in env)if(/^(DSH_|TOKEN|UPDATE_)|proxy|api[_-]?key|secret/i.test(k))delete env[k]
  Object.assign(env,{HOME:root,USERPROFILE:root,DSH_HOME:path.join(root,'dsh'),DSH_REMOTE_FS_ROOT:root,TOKEN:token,
    HOST:'127.0.0.1',PORT:String(p),DSH_REMOTE_RELAY_ORIGIN:origin,DSH_REMOTE_RELAY_CA_FILE:certFile,NO_PROXY:'*',
    DSH_REMOTE_REDISCOVERY:'0',DSH_REMOTE_DSH_CONTROL_MODE:'disabled',DSH_UPSTREAM:'http://127.0.0.1:1',
    DSH_REMOTE_ANNOUNCEMENTS_URL:'',UPDATE_CHECK_URL:'http://127.0.0.1:1'})
  const child=spawn(process.execPath,[path.resolve(__dirname,'../gateway.js')],{env,stdio:'ignore',windowsHide:true})
  async function stop(){if(child.exitCode==null&&child.signalCode==null){const exit=once(child,'exit');child.kill();await exit}}
  try{await until(()=>fetch(base+'/health').then(r=>r.ok,()=>false))}catch(e){await stop();throw e}
  async function api(input,auth=token,admin=true,route='/admin/api/tree'){
    const r=await fetch(base+route,{method:input?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+auth,
      'x-dsh-remote-client':admin?'admin':'app'},body:input?JSON.stringify(input):undefined})
    const v=await r.json()
    if(!r.ok)throw Error(v.error||String(r.status))
    return v
  }
  return {base,api,stop}
}
test('manual WeChat checkout, one-use handoff, shared renewal, extra subscription and encrypted tree on the real HTTPS broker',{timeout:60000},async t=>{
  const root=dir(t),aDir=path.join(root,'first'),bDir=path.join(root,'second')
  fs.mkdirSync(aDir);fs.mkdirSync(bDir)
  const file=path.join(root,'registry.json'),n=await port(),origin='https://localhost:'+n
  const registry=Registry.init(file,{origin,baseDomain:'users.test',tunnelHost:'127.0.0.1'})
  const broker=createBroker({file,frontTls:true,cert:fs.readFileSync(certFile),key:fs.readFileSync(path.join(__dirname,'fixtures/relay-test-key.pem')),
    fairBandwidth:true,sponsor:{adminToken:'owner-tree-local-test-'.repeat(2),maxUsers:8,serviceOrders:true}})
  let a,b
  try{
    broker.front.listen(n,'127.0.0.1');await once(broker.front,'listening')
    broker.tunnel.listen(0,'127.0.0.1');await once(broker.tunnel,'listening')
    registry.change(s=>{s.tunnelPort=broker.tunnel.address().port})
    a=await gateway(aDir,origin);b=await gateway(bDir,origin)
    const claim=async (host,key,code)=>signed(input=>host.api(input,token,false),key,{action:'claim',code,name:'手机'})
    await assert.rejects(a.api({action:'create'},token,false),/LOCAL_MANAGEMENT_REQUIRED/)
    await a.api({action:'create',name:'家里电脑'})
    const second=await b.api({action:'prepare',name:'笔记本'})
    const pack=await a.api({action:'approve',request:second.request})
    const joined=await b.api({action:'accept',response:pack.response})
    assert.equal(joined.hosts.length,2)
    const key=await controller()
    const mobile=await claim(a,key,(await a.api({action:'invite'})).code)
    const device=(host,action,auth=token)=>signed(input=>host.api(input,auth,false),key,action)
    const remote=mobile.hosts.find(h=>h.id!==mobile.host)
    await assert.rejects(device(a,{action:'checkout',id:mobile.host,service:'',months:1}),/OWNER_REQUIRED/)
    await a.api({action:'setRole',id:mobile.device,role:'manager'})
    const {postRelay}=require('../relay/client.cjs')
    const exchange=ticket=>postRelay(origin,'/sponsor/api/tree-order',{ticket},fs.readFileSync(certFile))
    const app=broker.portal.store
    const email='private-test@example.test'
    const screenshot='data:image/png;base64,'+Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(20)]).toString('base64')
    async function approve(id,service,months){
      const input={action:'checkout',id,service,months}
      const {order}=await device(a,input)
      const again=await device(a,input)
      assert.equal(again.order.id,order.id)
      const {token}=await exchange(order.ticket)
      await assert.rejects(exchange(order.ticket))
      const draft=app.status(order.id,token)
      assert.equal(draft.treeOrder,true)
      assert.equal(draft.order.amountCents,months*500)
      app.saveContact(order.id,token,{email})
      const paidAt=Date.now()
      app.submit(order.id,token,{amount:String(5*months),email,screenshot})
      const view=await device(a,{action:'refresh'})
      assert.equal(view.billing.applications[0].status,'submitted')
      assert.ok(!JSON.stringify(view).includes(token)&&!JSON.stringify(view).includes(email))
      const review={verified:true,receipt:'test-'+order.id,paidAt,verifiedAmountCents:months*500}
      const approved=app.approve(order.id,review)
      const notice=app.delivery(order.id)
      assert.equal(notice.activationAvailable,false)
      assert.match(notice.text,/刷新权益|移出中转/)
      return approved
    }
    const empty=await device(a,{action:'refresh'})
    assert.equal(empty.billing.manual,true)
    await assert.rejects(device(a,{action:'checkout',service:'f'.repeat(16),id:'',months:1}))
    await assert.rejects(device(a,{action:'checkout',service:'',id:mobile.host,months:0}))
    const first=await approve(mobile.host,'',1)
    const firstView=await device(a,{action:'refresh'})
    assert.equal(firstView.billing.services[0].seats[0].pending,false)
    assert.ok(fs.existsSync(file+'.trees'))
    const allocated=await device(a,{action:'addRelayHost',id:remote.id,service:first.grantId})
    // The second host joined before this phone was approved. Deliver the
    // current sealed roster via the same public exchange used by the client.
    const seen=await fetch(b.base+'/device-tree/exchange',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({blob:allocated.blob})})
    assert.equal(seen.status,200)
    const automatic=await global.DshAccountTree.activatePeer(allocated,remote.id,first.grantId,
      input=>device(a,input),{call:input=>device(b,input,remote.token)})
    assert.equal(automatic.billing.services[0].seats.find(s=>s.host===remote.id).pending,false)
    const paired=await b.api({action:'sync'})
    assert.ok(paired.billing.services[0].seats.every(s=>!s.pending))
    const member=paired.billing.services[0].seats.find(s=>s.host===remote.id)
    broker.monthlyQuota.consume(first.grantId,60_000_000_000)
    const renewal=await approve('',first.grantId,1)
    assert.equal(renewal.grantId,first.grantId)
    assert.ok(renewal.expiresAt>first.expiresAt)
    const renewed=await b.api({action:'refresh'})
    assert.equal(renewed.billing.services[0].expiresAt,renewal.expiresAt)
    assert.ok(renewed.billing.services[0].usedBytes>=60_000_000_000)
    await device(a,{action:'removeRelayHost',service:first.grantId,seat:member.id})
    const extra=await approve(remote.id,'',1)
    assert.notEqual(extra.grantId,first.grantId)
    const extended=await b.api({action:'refresh'})
    assert.equal(extended.billing.services.length,2)
    assert.ok(extended.billing.services.every(s=>s.seats.length===1&&!s.seats[0].pending))
    await device(a,{action:'removeRelayHost',service:first.grantId,seat:first.grantId})
    const emptyRenewed=await approve('',first.grantId,1)
    assert.equal(emptyRenewed.grantId,first.grantId)
    const final=await a.api({action:'refresh'})
    assert.equal(final.billing.services[0].seats.length,0)
    assert.equal(final.billing.services[1].expiresAt,extra.expiresAt)
    assert.equal(final.billing.services[0].renewable,0)
  }finally{await a?.stop();await b?.stop();await broker.close()}
})

test('two isolated gateway processes with the real HTTPS broker: owner pairing, one shared two-period service, renewal, revoked connections and encrypted backup',{timeout:60000},async t=>{
  const root=dir(t),aDir=path.join(root,'first'),bDir=path.join(root,'second')
  fs.mkdirSync(aDir);fs.mkdirSync(bDir)
  const file=path.join(root,'registry.json'),n=await port(),origin='https://localhost:'+n,planId='f'.repeat(32)
  const registry=Registry.init(file,{origin,baseDomain:'users.test',tunnelHost:'127.0.0.1'})
  const list=[]
  const api={async getOrder(id){return list.find(o=>o.out_trade_no===id)},async listOrders(){return list}}
  const broker=createBroker({file,frontTls:true,cert:fs.readFileSync(certFile),key:fs.readFileSync(path.join(__dirname,'fixtures/relay-test-key.pem')),
    fairBandwidth:true,sponsor:{adminToken:'owner-tree-local-test-'.repeat(2),maxUsers:8,serviceOrders:true,afdian:{api,planId,closed:false}}})
  let a,b
  try{
    broker.front.listen(n,'127.0.0.1');await once(broker.front,'listening')
    broker.tunnel.listen(0,'127.0.0.1');await once(broker.tunnel,'listening')
    registry.change(s=>{s.tunnelPort=broker.tunnel.address().port})
    a=await gateway(aDir,origin);b=await gateway(bDir,origin)
    const claim=async (host,key,code)=>signed(input=>host.api(input,token,false),key,{action:'claim',code,name:'手机'})
    await assert.rejects(a.api({action:'create'},token,false),/LOCAL_MANAGEMENT_REQUIRED/)
    await a.api({action:'create',name:'家里电脑'})
    const second=await b.api({action:'prepare',name:'笔记本'})
    const pack=await a.api({action:'approve',request:second.request})
    const joined=await b.api({action:'accept',response:pack.response})
    assert.equal(joined.hosts.length,2)
    const key=await controller()
    const mobile=await claim(a,key,(await a.api({action:'invite'})).code)
    const device=(host,action,auth=token)=>signed(input=>host.api(input,auth,false),key,action)
    const remote=mobile.hosts.find(h=>h.id!==mobile.host)
    const push=await fetch(b.base+'/device-tree/exchange',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({blob:mobile.blob})})
    assert.equal(push.status,200)
    const peerOrigin=mobile.hosts.find(h=>h.id===mobile.host).urls[0]
    if(peerOrigin){
      const route=b.base+'/admin/api/tree'
      const cors=async(method,origin,bearer)=>fetch(route,{method,headers:{origin,'content-type':'application/json',
        ...(bearer?{authorization:'Bearer '+bearer}:{'access-control-request-method':'POST','access-control-request-headers':'authorization,content-type'})},
        body:method==='POST'?JSON.stringify({action:'challenge'}):undefined})
      for(const method of ['OPTIONS','POST']){
        const r=await cors(method,peerOrigin,method==='POST'?remote.token:null)
        assert.equal(r.headers.get('access-control-allow-origin'),peerOrigin)
        assert.equal(r.ok,true)
      }
      assert.equal((await cors('POST',peerOrigin,token)).headers.get('access-control-allow-origin'),null)
      assert.equal((await cors('POST','https://unrelated.invalid',remote.token)).status,403)
      const bad=await cors('POST',peerOrigin,'dt1_'+'x'.repeat(37))
      assert.equal(bad.headers.get('access-control-allow-origin'),peerOrigin)
      assert.equal(bad.status,403)
    }
    const bView=await device(b,{action:'sync'},remote.token)
    assert.equal(bView.hosts.length,2)
    await b.stop()
    await a.api({action:'cloud',enabled:false})
    const order=await device(a,{action:'buy',targets:[{id:mobile.host,count:2},{id:remote.id,count:2}],need:2})
    const url=new URL(order.billing.waiting.url)
    assert.equal(url.searchParams.get('month'),'2')
    const note=url.searchParams.get('remark')
    assert.match(note,/^DSH-[0-9a-f]{32}-[0-9a-f]{16}$/)
    assert.equal(registry.read().grants.length,0)
    const paid=(month,num)=>({month,remark:note,plan_id:planId,total_amount:(8.88*month).toFixed(2),status:2,
      user_id:'test-buyer-local-00',out_trade_no:'20261226001234567890'+num,product_type:0})
    list.push(paid(2,1))
    await broker.afdian.reconcile();await broker.afdian.reconcile()
    const activated=await device(a,{action:'refresh'})
    assert.equal(activated.billing.waiting,null)
    assert.equal(activated.cloud,false,'paying does not switch on tree uploads')
    assert.equal(fs.existsSync(file+'.trees')?fs.readdirSync(file+'.trees').length:0,0)
    const first=registry.read().grants.find(g=>g.publicKey)
    assert.ok(first&&first.expiresAt>Date.now()+2*TERM-10000)
    assert.equal(registry.read().grants.length,1)
    assert.equal(first.seats.length,1)
    assert.equal(first.seats[0].publicKey,null)
    assert.equal(registry.get(first.seats[0].id).expiresAt,first.expiresAt)
    const secret=(await a.api({action:'backup'})).wallet
    assert.throws(()=>broker.afdian.orders.key(secret,first.seats[0].id),/UNKNOWN_TARGET/)
    await a.api({action:'cloud',enabled:true})
    await a.api({action:'refresh'})
    b=await gateway(bDir,origin)
    // It must enroll without opening the settings page or manually refreshing.
    await until(()=>broker.stats().filter(r=>r.online).length===2)
    assert.ok(registry.get(first.seats[0].id).publicKey)
    assert.notEqual(first.publicKey,registry.get(first.seats[0].id).publicKey)
    const off=await b.api({action:'removeRelayHost',service:first.id,seat:first.id})
    assert.equal(off.billing.services[0].seats.length,1)
    await a.api({action:'refresh'})
    await until(()=>broker.stats().filter(r=>r.online).length===1)
    assert.equal(off.billing.hosts.find(h=>h.id===remote.id).capacity,1)
    await assert.rejects(device(b,{action:'buy',targets:[{id:remote.id,count:1,service:''}],need:1},remote.token),/QUOTE_CHANGED/)
    const renew=await device(b,{action:'buy',targets:[{id:remote.id,count:1,service:first.id}],need:1},remote.token)
    assert.equal(renew.billing.waiting.count,1)
    list.push({...paid(1,2),remark:new URL(renew.billing.waiting.url).searchParams.get('remark')})
    await device(b,{action:'check',trade:list[1].out_trade_no},remote.token)
    await a.api({action:'refresh'})
    assert.equal(registry.get(first.id).expiresAt,first.expiresAt+TERM)
    assert.equal(registry.get(first.seats[0].id).expiresAt,first.expiresAt+TERM)
    await assert.rejects(device(a,{action:'buy',targets:[{id:remote.id,count:1}],need:1}),/TERM_LIMIT/)
    const on=await a.api({action:'addRelayHost',id:mobile.host,service:first.id})
    assert.equal(on.billing.services[0].seats.length,2)
    assert.ok(on.billing.services[0].seats.every(s=>s.id!==first.id))
    await until(()=>broker.stats().filter(r=>r.online).length===2)
    assert.equal(registry.read().afdian.orders.length,2)
    const backup=file+'.trees'
    const blob=fs.readFileSync(path.join(backup,fs.readdirSync(backup)[0]),'utf8')
    for(const privateValue of [secret,'笔记本',remote.token,note])assert.ok(!blob.includes(privateValue))
    await a.api({action:'revoke',id:mobile.device})
    await a.api({action:'refresh'})
    await b.api({action:'refresh'})
    await assert.rejects(device(b,{action:'sync'},remote.token),/OWNER_REQUIRED/)
    await assert.rejects(a.api({action:'backup'},token,false),/LOCAL_MANAGEMENT_REQUIRED/)
  }finally{await a?.stop();await b?.stop();await broker.close()}
})

test('personal QR is single-controller, local by default and never grants on scan alone',async t=>{
  let now=Date.now()
  const pc=mock(dir(t),'1',()=>now),key=await controller(),other=await controller()
  const qr=pc.beginPair()
  const post=input=>pc.pairRequest({...input,pairId:qr.id})
  const scan=(device=key,ticket=qr.ticket)=>signed(post,device,{action:'pair',ticket,name:'Phone'},qr)
  await assert.rejects(scan(key,'x'.repeat(43)),/OWNER_REQUIRED/)
  await assert.rejects(signed(post,key,{action:'pair'},{...qr,pin:'wrong'}),/HOST_CHANGED/)
  const first=await scan()
  assert.equal(first.role,'manager')
  assert.equal(first.firstManager,true)
  assert.equal(first.computer,'电脑 1')
  for(const key of ['roster','devices','hosts','blob','billing'])assert.equal(first[key],undefined)
  assert.equal(first.status,'waiting')
  assert.equal(first.token,undefined)
  assert.equal(pc.data,null)
  await assert.rejects(scan(other),/OWNER_REQUIRED/)
  await assert.rejects(pc.action({action:'decidePair',...first,device:'0'.repeat(32)}),/EXPIRED/)
  await pc.action({action:'decidePair',...first})
  const received=await scan()
  assert.equal(received.computer,'电脑 1')
  assert.equal(received.computerAuto,true)
  assert.equal(pc.data.cloud,false)
  assert.equal(pc.authorize(received.token),first.device)
  assert.equal(pc.manager(first.device),true)
  await assert.rejects(signed(call(pc),key,{action:'backup'}),/OWNER_REQUIRED/)
  await assert.rejects(signed(call(pc),key,{action:'revoke',id:first.device}),/OWNER_REQUIRED/)
  const second=pc.beginPair()
  await assert.rejects(scan(),/EXPIRED/)
  const next=()=>signed(i=>pc.pairRequest({...i,pairId:second.id}),other,{action:'pair',ticket:second.ticket,name:'Second'},second)
  const pending=await next()
  assert.equal(pending.role,'personal')
  assert.equal(pending.firstManager,false)
  assert.equal(pending.computer,'电脑 1')
  const view=await signed(call(pc),key,{action:'sync'})
  assert.equal(view.pending.device,pending.device)
  await signed(call(pc),key,{action:'decidePair',...pending})
  const value=await next()
  assert.equal(pc.authorize(value.token),pending.device)
  for(const action of ['beginPair','setRole','revoke','decidePair','approveHost','buy']){
    await assert.rejects(signed(call(pc),other,{action,id:first.device,role:'manager'}),/OWNER_REQUIRED/)
  }
  const b=mock(dir(t),'2')
  b.accept(pc.approve(b.prepare()))
  const otherToken=pc.token(b.identity(),pending.device)
  assert.equal(b.authorize(otherToken),pending.device)
  const limited=await signed(call(pc),key,{action:'setRole',id:pending.device,role:'limited'})
  b.merge(limited.blob)
  assert.equal(b.authorize(otherToken),null)
  assert.equal(b.addressKeys().includes(otherToken),false)
  const restricted=await signed(call(pc),other,{action:'sync'})
  assert.equal(restricted.hosts.length,1)
  assert.equal(restricted.blob,undefined)
  assert.equal(restricted.devices.length,1)
  await signed(call(pc),key,{action:'revoke',id:pending.device})
  assert.equal(pc.authorize(value.token),null)
  pc.revoke(first.device)
  const third=pc.beginPair()
  const result=await signed(i=>pc.pairRequest({...i,pairId:third.id}),await controller(),{action:'pair',ticket:third.ticket},third)
  assert.equal(result.role,'personal')
  pc.decidePair({...result,role:'deny'})
  assert.equal(pc.pairStatus(third.id).status,'denied')
  now+=120001
  assert.throws(()=>pc.pairStatus(third.id),/EXPIRED/)
})
test('upgrade counts authenticated identities, reuses one legacy phone and requires a fresh local approval',async t=>{
  const pc=mock(dir(t),'1'),key=await controller()
  assert.equal(pc.view().roster.soleComputer,true)
  pc.create('Desk',null,false)
  const legacy=await signed(call(pc),key,{action:'claim',code:pc.invite(),name:'Phone'})
  assert.equal(pc.manager(legacy.device),false)
  const resume=(k=key,host=pc.identity())=>signed(call(pc),k,{action:'resumeController',host})
  await assert.rejects(resume(),/OWNER_REQUIRED/)
  const scan=async key=>{
    const qr=pc.beginPair()
    return signed(i=>pc.pairRequest({...i,pairId:qr.id}),key,{action:'pair',ticket:qr.ticket,name:'Phone'},qr)
  }
  const first=await scan(key)
  assert.equal(first.role,'manager')
  assert.equal(first.roster,undefined)
  assert.equal(pc.manager(first.device),false)
  assert.equal(pc.pairStatus(first.id).upgrade,true)
  await assert.rejects(resume(),/OWNER_REQUIRED/)
  pc.decidePair({id:first.id,device:first.device})
  assert.equal(pc.manager(first.device),true)
  assert.equal(pc.tree.devices.length,1)
  const before=structuredClone(pc.tree)
  assert.equal(pc.authorize((await resume()).token),first.device)
  assert.equal((await resume()).role,'manager')
  await assert.rejects(resume(await controller()),/OWNER_REQUIRED/)
  await assert.rejects(resume(key,'2'.repeat(32)),/OWNER_REQUIRED/)
  assert.deepEqual(pc.tree,before)
  pc.changeRole(first.device,'limited')
  assert.equal((await resume()).role,'limited')
  const again=await scan(key)
  assert.equal(again.role,'limited')
  pc.decidePair({...again,role:'manager'})
  assert.equal(pc.manager(first.device),false)
  assert.equal(pc.view(first.device).roster,undefined)
  const second=await scan(await controller())
  assert.equal(second.role,'personal')
  assert.equal(pc.pairStatus(second.id).roster.controllers,2)
  pc.decidePair(second)
  assert.equal(pc.tree.devices.length,2)
  pc.revoke(second.device)
  assert.equal(pc.view().roster.soleController,true)
  assert.equal(pc.manager(first.device),false)
  await assert.rejects(signed(call(pc),key,{action:'setRole',role:'manager',id:first.device}),/OWNER_REQUIRED/)
  pc.revoke(first.device)
  await assert.rejects(resume(),/OWNER_REQUIRED/)
})
test('stable enrollment prevents a second host ID, offline members count and different trees cannot silently join',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2'),c=mock(dir(t),'3')
  a.create('Desk',null,false)
  b.describe=()=>({name:'Desk',urls:['http://192.168.1.20:8787'],fingerprint:'1'.repeat(64)})
  assert.throws(()=>a.approve(b.prepare()),/ALREADY_LINKED/)
  assert.equal(a.tree.hosts.length,1)
  b.describe=()=>({name:'Desk',urls:[],fingerprint:'2'.repeat(64)})
  b.accept(a.approve(b.prepare('Desk')))
  assert.equal(a.view().roster.computers,2)
  assert.equal(a.view().roster.soleComputer,false)
  a.merge(b.packet())
  a.merge(b.packet())
  assert.equal(a.view().hosts.length,2)
  c.create('Desk',null,false)
  const qr=c.beginPair(),key=await controller()
  await assert.rejects(signed(i=>c.pairRequest({...i,pairId:qr.id}),key,
    {action:'pair',ticket:qr.ticket,join:true,account:a.tree.account},qr),/ACCOUNT_MISMATCH/)
  assert.equal(c.pairStatus(qr.id).status,'ready')
  assert.equal(c.tree.devices.length,0)
  const d=mock(dir(t),'4'),pending=d.beginPair()
  const request=await signed(i=>d.pairRequest({...i,pairId:pending.id}),key,
    {action:'pair',ticket:pending.ticket,join:true,account:a.tree.account},pending)
  d.create('Another',null,false)
  assert.throws(()=>d.decidePair(request),/ACCOUNT_MISMATCH/)
  assert.equal(d.tree.devices.length,0)
})
test('default computer names stay identifiable across sync and restart, an explicit name wins even if identical',t=>{
  const root=dir(t),a=mock(root,'1'),b=mock(dir(t),'2')
  a.create('',null,false)
  b.accept(a.approve(b.prepare('自定义笔记本')))
  assert.deepEqual(b.view().hosts.map(h=>[h.name,h.autoName]),[['电脑 1',true],['自定义笔记本',false]])
  const again=mock(root,'1')
  again.publish('电脑 1')
  again.publish()
  b.merge(again.packet())
  assert.equal(b.view().hosts[0].autoName,false)
  b.edit(d=>{delete d.tree.hosts.find(h=>h.id===b.identity()).autoName})
  b.publish()
  assert.equal(b.view().hosts[1].autoName,false)
})
test('manager names survive concurrent route and role changes, revocation, and restart',async t=>{
  const root=dir(t),a=mock(root,'1'),b=mock(dir(t),'2')
  a.create('',null,false)
  b.accept(a.approve(b.prepare()))
  const pair=async key=>{
    const qr=a.beginPair()
    const request=await signed(i=>a.pairRequest({...i,pairId:qr.id}),key,{action:'pair',ticket:qr.ticket},qr)
    a.decidePair({id:qr.id,device:request.device})
    return request.device
  }
  const admin=await controller(),other=await controller()
  const self=await pair(admin),user=await pair(other)
  b.merge(a.packet())
  const account=a.tree.account,token=a.token(a.identity(),self),before=a.packet()
  const rename=(target,id,name,key=admin)=>signed(call(a),key,{action:'rename',target,id,name,account})
  const first=await rename('tree',account,'家里的设备')
  assert.equal(first.name,'家里的设备')
  assert.equal(first.canRename,true)
  assert.equal((await signed(call(a),other,{action:'sync'})).canRename,false)
  for(const kind of ['tree','host','device'])await assert.rejects(rename(kind,user,'已修改',other),/OWNER_REQUIRED/)
  await assert.rejects(rename('host',b.identity(),'   '),/INVALID_NAME/)
  await assert.rejects(rename('host',b.identity(),'A\u202eB'),/INVALID_NAME/)
  await assert.rejects(rename('host',b.identity(),'0'.repeat(27)),/INVALID_NAME/)
  await assert.rejects(rename('device',b.identity(),'错误设备'),/UNKNOWN_DEVICE/)
  await assert.rejects(a.action({action:'rename',name:'wrong',id:a.identity(),target:'host',account:'a'.repeat(32)}),/ACCOUNT_MISMATCH/)
  await rename('host',b.identity(),'开发笔记本电脑')
  await rename('device',self,'主力手机')
  await rename('device',user,'备用平板')
  b.changeRole(user,'limited')
  const describe=b.describe
  b.describe=()=>({...describe(),urls:['http://192.168.1.200:8787']})
  b.publish()
  const left=a.packet(),right=b.packet()
  a.merge(right);b.merge(left)
  assert.deepEqual(a.tree,b.tree)
  assert.equal(a.tree.hosts[1].name,'开发笔记本电脑')
  assert.equal(a.tree.hosts[1].autoName,false)
  assert.equal(a.tree.hosts[1].urls[0],'http://192.168.1.200:8787')
  assert.equal(b.active(user).role,'limited')
  assert.equal(b.active(user).name,'备用平板')
  assert.equal(a.active(self).name,'主力手机')
  assert.equal(a.authorize(token),self)
  b.revoke(user)
  await rename('device',user,'旧名称')
  a.merge(b.packet())
  await assert.rejects(rename('device',user,'重启'),/UNKNOWN_DEVICE/)
  a.merge(before)
  assert.equal(a.tree.devices.find(d=>d.id===user).removed,true)
  const again=mock(root,'1')
  assert.equal(again.view().name,'家里的设备')
  assert.equal(again.view().hosts[1].name,'开发笔记本电脑')
  await again.action({action:'rename',name:'主台'})
  assert.equal(again.view().hosts[0].name,'主台')
  assert.equal(again.manager(self),true)
})

async function roleFixture(t){
  const roots=[dir(t),dir(t),dir(t)]
  const reopen=i=>mock(roots[i-1],String(i))
  const a=reopen(1),b=reopen(2),c=reopen(3)
  a.create('家庭',null,false)
  b.accept(a.approve(b.prepare()))
  c.accept(a.approve(c.prepare()))
  const key=await controller()
  const {device}=await signed(call(a),key,{action:'claim',code:a.invite()})
  a.changeRole(device,'manager')
  const userKey=await controller()
  const {device:id}=await signed(call(a),userKey,{action:'claim',code:a.invite()})
  a.changeRole(id,'personal')
  b.merge(a.packet());c.merge(a.packet())
  const row=pc=>pc.view().devices.find(d=>d.id===id)
  const change=(pc,role,extra={})=>signed(call(pc),key,{action:'setRole',id,role,host:pc.identity(),
    account:pc.tree.account,expectedRoleVersion:row(pc).roleVersion,...extra})
  return {a,b,c,id,row,reopen,change,admin:device,key,userKey}
}
test('role changes keep concurrent restrictions across repeated sync, reload, explicit resolution and stale clients',async t=>{
  const {a,b,c,id,row,reopen,change,userKey}=await roleFixture(t)
  const before=a.packet(),version=row(a).roleVersion
  const tokenA=a.token(a.identity(),id),tokenB=b.token(b.identity(),id)
  await change(a,'limited')
  await assert.rejects(change(a,'manager',{expectedRoleVersion:version}),/ROLE_CHANGED/)
  await assert.rejects(change(a,'manager',{expectedRoleVersion:undefined}),/ROLE_CHANGED/)
  await change(b,'manager')
  const left=a.packet(),right=b.packet()
  a.merge(right);b.merge(left);c.merge(right);c.merge(left)
  const conflict=a.packet()
  const restarted=reopen(2)
  for(const pc of [a,b,c,restarted]){
    for(const blob of [before,left,right,conflict,right])pc.merge(blob)
    assert.deepEqual(pc.tree,a.tree)
    assert.equal(row(pc).role,'limited')
    assert.equal(row(pc).scope,a.identity())
    assert.deepEqual(row(pc).roleConflict,[{role:'limited',scope:a.identity()},{role:'manager'}])
    assert.equal(pc.manager(id),false)
  }
  assert.equal(a.authorize(tokenA),id)
  assert.equal(b.authorize(tokenB),null)
  assert.equal(a.view(id).devices[0].roleConflict,undefined)
  await assert.rejects(signed(call(a),userKey,{action:'setRole',id,role:'manager'}),/OWNER_REQUIRED/)
  await assert.rejects(change(a,'manager'),/ROLE_CONFLICT/)
  await assert.rejects(change(a,'manager',{expectedRoleVersion:undefined}),/ROLE_CONFLICT/)
  await assert.rejects(change(a,'manager',{resolveConflict:true,expectedRoleVersion:undefined}),/ROLE_CHANGED/)
  const v=row(a).roleVersion
  await change(a,'personal',{resolveConflict:true})
  const resolved=a.packet()
  await assert.rejects(change(a,'manager',{resolveConflict:true,expectedRoleVersion:v}),/ROLE_CHANGED/)
  for(const pc of [a,restarted,c]){
    for(const blob of [resolved,left,conflict,before,right,conflict])pc.merge(blob)
    assert.deepEqual(pc.tree,a.tree)
    assert.equal(row(pc).roleConflict,undefined)
    assert.equal(row(pc).role,'personal')
  }
  await change(c,'manager')
  a.merge(c.packet());a.merge(resolved)
  assert.equal(a.manager(id),true)
  assert.equal(row(a).roleConflict,undefined)
})

test('disjoint scopes suspend access, independent resolutions conflict again and local recovery needs the exact version',async t=>{
  const {a,b,c,id,row,reopen,change,admin,key}=await roleFixture(t)
  await change(a,'limited');await change(b,'limited')
  const left=a.packet(),right=b.packet()
  a.merge(right);b.merge(left)
  for(const pc of [a,b,reopen(1)]){
    assert.equal(row(pc).roleSuspended,true)
    assert.equal(pc.authorize(pc.token(pc.identity(),id)),null)
    assert.ok(!pc.addressKeys().includes(pc.token(pc.identity(),id)))
  }
  await change(a,'manager',{resolveConflict:true})
  await change(b,'personal',{resolveConflict:true})
  const round2=[a.packet(),b.packet()]
  for(const blob of [round2[0],left,round2[1],right])c.merge(blob)
  a.merge(round2[1]);b.merge(round2[0])
  assert.deepEqual(c.tree,a.tree)
  assert.deepEqual(b.tree,a.tree)
  assert.equal(row(c).role,'personal')
  assert.equal(row(c).roleConflict.length,2)
  assert.ok(!row(c).roleSuspended)
  await assert.rejects(signed(call(c),key,{action:'setRole',id:admin,role:'personal'}),/OWNER_REQUIRED/)
  c.revoke(admin)
  await assert.rejects(change(c,'manager',{resolveConflict:true}),/OWNER_REQUIRED/)
  await c.action({action:'setRole',id,role:'manager',expectedRoleVersion:row(c).roleVersion,resolveConflict:true})
  assert.equal(c.manager(id),true)
  b.revoke(id)
  const approved=c.packet(),revoked=b.packet()
  for(const pc of [a,b,c]){
    for(const blob of [approved,revoked,approved,left,right])pc.merge(blob)
    assert.equal(pc.active(id),undefined)
    assert.equal(pc.active(admin),undefined)
  }
})

test('different-length branches keep all unseen choices and collapse repeated agreeing writes without false conflicts',async t=>{
  const {a,b,c,row,change}=await roleFixture(t)
  await change(a,'manager');await change(a,'personal');await change(a,'manager')
  await change(b,'limited')
  await change(c,'manager')
  const heads=[a.packet(),b.packet(),c.packet()]
  for(const i of [2,0,1])a.merge(heads[i])
  for(const i of [0,1,2])b.merge(heads[i])
  for(const i of [1,2,0])c.merge(heads[i])
  assert.deepEqual(b.tree,a.tree)
  assert.deepEqual(c.tree,a.tree)
  assert.equal(row(a).roleConflict.length,2)
  assert.equal(row(a).scope,b.identity())
  await change(a,'personal',{resolveConflict:true})
  b.merge(a.packet());c.merge(a.packet())
  await change(b,'manager');await change(c,'manager')
  a.merge(b.packet());a.merge(c.packet())
  assert.equal(row(a).role,'manager')
  assert.equal(row(a).roleConflict,undefined)
  const length=JSON.stringify(a.tree).length
  for(let n=0;n<24;n++)await change(a,n%2?'manager':'personal')
  assert.ok(JSON.stringify(a.tree).length<length+10)
})

test('legacy snapshots and old edits preserving unknown fields cannot silently override a versioned restriction',async t=>{
  const {a,b,c,id,row,change}=await roleFixture(t)
  const oldEdit=(pc,keep)=>{
    pc.edit(d=>{
      const r=d.tree.devices.find(x=>x.id===id)
      if(!keep)delete r.roleHistory
      r.role='manager';delete r.scope;r.seq++
    })
  }
  await change(a,'limited')
  // Emulate a v1 writer by changing its in-memory row without invoking the
  // new save-time normalization. Its original encrypted blob needs repair.
  c.merge(a.packet())
  const legacy=c.tree.devices.find(d=>d.id===id)
  legacy.role='manager';delete legacy.scope;legacy.seq++
  const snapshot=c.packet()
  assert.equal(a.merge(snapshot),false)
  assert.equal(a.merge(snapshot),false)
  assert.equal(a.merge(a.packet()),true)
  assert.equal(row(a).role,'limited')
  oldEdit(b,false)
  a.merge(b.packet())
  assert.equal(row(a).role,'limited')
  assert.equal(row(a).roleConflict.length,2)
  c.merge(a.packet())
  oldEdit(c,true)
  assert.equal(row(c).role,'limited')
  assert.ok(!c.manager(id))
  a.merge(c.packet())
  await change(a,'personal',{resolveConflict:true})
  a.merge(c.packet());a.merge(b.packet())
  assert.equal(row(a).role,'personal')
  assert.ok(!row(a).roleConflict)
})

test('explicit edits, competing first-phone defaults and v1 restrictions converge in any order',async t=>{
  const {a}=await roleFixture(t)
  const {mergeTree}=require('../relay/account-tree.cjs')
  const base=structuredClone(a.tree)
  const [one,two]=base.devices.sort((x,y)=>x.id.localeCompare(y.id))
    .map(({name,id,pub})=>({name,id,pub,seq:1,role:'manager',defaultManager:true}))
  const first={...base,devices:[one]},second={...base,devices:[two]}
  const explicit={...base,devices:[{...one,defaultManager:false,role:'limited',scope:a.identity()}]}
  const choices=[first,second,explicit]
  const expected=choices.reduce(mergeTree)
  assert.equal(expected.devices[0].role,'limited')
  assert.equal(expected.devices[1].role,'personal')
  for(const [x,y,z] of [[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]){
    const merged=[x,y,z,x,z,y].map(n=>choices[n]).reduce(mergeTree)
    assert.deepEqual(merged,expected)
  }
  const other={...base,devices:[{...one,defaultManager:false}]}
  const both=mergeTree(explicit,other)
  assert.equal(both.devices[0].role,'limited')
  assert.equal(both.devices[0].roleHistory.heads.length,2)
  assert.deepEqual(both,mergeTree(other,explicit))
})

test('only one first-phone default survives disconnected approvals; explicit grants stay intact',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2')
  a.create('',null,false)
  b.accept(a.approve(b.prepare()))
  async function scan(pc){
    const qr=pc.beginPair()
    const proposal=await signed(i=>pc.pairRequest({...i,pairId:qr.id}),await controller(),{action:'pair',ticket:qr.ticket},qr)
    return {...proposal,defaultRole:proposal.role}
  }
  const p=await scan(a),q=await scan(b)
  a.decidePair(p);b.decidePair(q)
  assert.ok(a.manager(p.device)&&b.manager(q.device))
  const one=a.packet(),two=b.packet()
  a.merge(two);b.merge(one)
  assert.deepEqual(a.tree,b.tree)
  assert.equal(a.view().devices.filter(d=>d.role==='manager').length,1)
  a.merge(one);a.merge(two)
  assert.deepEqual(a.tree,b.tree)
  const manual=a.view().devices.find(d=>d.role==='personal')
  a.changeRole(manual.id,'manager')
  b.merge(a.packet())
  assert.equal(b.view().devices.filter(d=>d.role==='manager').length,2)
  for(const d of b.view().devices)b.revoke(d.id)
  assert.equal((await scan(b)).role,'personal')
  assert.equal(b.view().canRename,true)
})

test('first-phone proposals are rechecked at approval and explicit choices override defaults',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2')
  a.create('',null,false)
  b.accept(a.approve(b.prepare()))
  async function scan(pc){
    const qr=pc.beginPair()
    return signed(i=>pc.pairRequest({...i,pairId:qr.id}),await controller(),{action:'pair',ticket:qr.ticket},qr)
  }
  const pending=await scan(a),first=await scan(b)
  b.decidePair({...first,role:'limited'})
  assert.equal(b.manager(first.device),false)
  a.merge(b.packet())
  assert.throws(()=>a.decidePair({...pending,defaultRole:pending.role}),/PAIR_ROLE_CHANGED/)
  assert.equal(a.pairStatus(pending.id).role,'personal')
  a.decidePair({id:pending.id,device:pending.device})
  assert.equal(a.active(pending.device).role,'personal')
  a.changeRole(pending.device,'manager')
  assert.equal(a.manager(pending.device),true)
})

test('controller storage is bounded by snapshot bytes, with no 128-device subscription ceiling',async t=>{
  const pc=mock(dir(t),'1')
  pc.create('',null,false)
  const crypto=require('node:crypto')
  const rows=Array.from({length:129},(_,i)=>{
    const pub=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'der',type:'spki'}).toString('base64url')
    const id=crypto.createHash('sha256').update(pub).digest('hex').slice(0,32)
    return {id,pub,name:'控制设备 '+i,role:'personal',seq:1}
  })
  pc.edit(d=>{d.tree.devices=rows})
  assert.equal(pc.roster().controllers,129)
  assert.throws(()=>pc.edit(d=>{d.tree.devices[0].overflow='x'.repeat(138000)}),/TREE_FULL/)
  assert.equal(pc.roster().controllers,129)
})

test('new computer requires desktop consent and a signed manager handoff, no copied account secret',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2'),key=await controller()
  const first=a.beginPair()
  const scan=(pc,qr,extra={})=>signed(i=>pc.pairRequest({...i,pairId:qr.id}),key,{action:'pair',ticket:qr.ticket,...extra},qr)
  a.decidePair(await scan(a,first))
  const second=b.beginPair()
  const pending=await scan(b,second,{join:true})
  assert.equal(pending.request,undefined)
  b.decidePair(pending)
  const {request}=await scan(b,second)
  const {response}=await signed(call(a),key,{action:'approveHost',request})
  assert.equal(a.tree.hosts.length,1)
  assert.ok(!response.includes(a.data.seed))
  const result=await scan(b,second,{response})
  assert.equal(b.authorize(result.token),result.device)
  assert.equal(a.tree.account,b.tree.account)
  a.merge(b.packet())
  assert.equal(a.tree.hosts.length,2)
})
test('live gateway: a large tree receipt fits only the approved join, not ordinary QR requests',async t=>{
  const home=mock(dir(t),'1'),key=await controller(),first=home.beginPair()
  const manager=await signed(i=>home.pairRequest({...i,pairId:first.id}),key,{action:'pair',ticket:first.ticket},first)
  home.decidePair(manager)
  // Fill 47 slots with valid, multi-address hosts. The 48th host still fits
  // the tree byte budget but its signed, double-encoded receipt exceeds 8 KiB.
  home.edit(d=>{
    for(let i=2;i<=47;i++)d.tree.hosts.push({
      id:i.toString(16).padStart(32,'0'),seq:1,name:'电脑 '+i,fingerprint:'a'.repeat(64),
      urls:Array.from({length:12},(_,j)=>'https://pc-'+i+'-'+j+'.'+('r'.repeat(46)+'.').repeat(4)+'test')
    })
  })
  const pc=await gateway(dir(t),'https://127.0.0.1:1')
  t.after(()=>pc.stop())
  const qr=await pc.api({action:'beginPair'})
  const send=async input=>{
    const body=JSON.stringify({pairId:qr.id,...input})
    const r=await fetch(pc.base+'/device-tree/pair',{method:'POST',headers:{'content-type':'application/json'},body})
    return {status:r.status,bytes:Buffer.byteLength(body),value:await r.json()}
  }
  let largest=0
  const scan=response=>signed(async input=>{
    const {status,bytes,value}=await send(input)
    largest=Math.max(largest,bytes)
    assert.equal(status,200,bytes+' bytes: '+(value.error||''))
    return value
  },key,{action:'pair',ticket:qr.ticket,join:true,response},qr)
  const oversized={action:'challenge',extra:'x'.repeat(8192)}
  const before=await send(oversized)
  const waiting=await scan()
  await pc.api({...waiting,action:'decidePair'})
  const {request}=await scan()
  const {response}=await signed(call(home),key,{action:'approveHost',request})
  const during=await send(oversized)
  const overLimit=await send({action:'signed',pub:home.tree.devices[0].pub,body:'x'.repeat(270000)})
  const granted=await scan(response)
  assert.ok(largest>200000)
  const view=await signed(i=>pc.api(i,granted.token,false),key,{action:'sync'})
  assert.equal(view.account,home.tree.account)
  assert.equal(view.hosts.length,48)
  for(const result of [before,during,overLimit,await send(oversized)]){
    assert.equal(result.status,413)
    assert.equal(result.value.error,'PAIR_BODY_TOO_LARGE')
  }
})
test('live gateway: LAN QR rejects credentials and forwarded requests, only admin can confirm',async t=>{
  const pc=await gateway(dir(t),'https://127.0.0.1:1')
  t.after(()=>pc.stop())
  const qr=await pc.api({action:'beginPair'})
  const post=async (input,extra={})=>{
    const r=await fetch(pc.base+'/device-tree/pair',{method:'POST',headers:{'content-type':'application/json',...extra},
      body:JSON.stringify({pairId:qr.id,...input})})
    const v=await r.json()
    if(!r.ok)throw Error(v.error)
    return v
  }
  const challenge={action:'challenge'}
  await assert.rejects(post(challenge,{authorization:'Bearer '+token}),/OWNER_REQUIRED/)
  await assert.rejects(post(challenge,{'x-forwarded-for':'127.0.0.1'}),/LOCAL_PAIRING_REQUIRED/)
  const key=await controller()
  const scan=()=>signed(post,key,{action:'pair',ticket:qr.ticket,name:'Mobile'},qr)
  const pair=await scan()
  const decision={action:'decidePair',...pair}
  await assert.rejects(pc.api(decision,token,false),/LOCAL_MANAGEMENT_REQUIRED/)
  await pc.api(decision)
  const granted=await scan()
  const tree=await signed(i=>pc.api(i,granted.token,false),key,{action:'sync'})
  assert.equal(tree.devices[0].role,'manager')
  const proof=await pc.api(null,granted.token,false,'/api/operations?scope=1')
  assert.deepEqual(proof.access,{extensions:false,harmonyPush:false,unavailableReason:'independent-device-grant-required'})
  assert.equal((await pc.api(null,granted.token,false,'/api/harmony-push')).unavailableReason,proof.access.unavailableReason)
  await assert.rejects(pc.api(null,granted.token,false,'/remote/api/extensions/list'),/independent-device-grant-required/)
  assert.equal(tree.cloud,false)
  const rename={action:'rename',target:'host',id:tree.host,account:tree.account,name:'书房'}
  await assert.rejects(pc.api(rename,granted.token,false),/LOCAL_MANAGEMENT_REQUIRED/)
  const renamed=await signed(i=>pc.api(i,granted.token,false),key,rename)
  assert.equal(renamed.hosts[0].name,'书房')
  assert.equal(renamed.hosts[0].autoName,false)
  assert.equal(renamed.canRename,true)
  const byHost=await pc.api({...rename,target:'device',id:granted.device,name:'管家'})
  assert.equal(byHost.devices[0].name,'管家')

  // The inbox independently checks live receiver identities, including after revocation.
  const inbox = async (auth, body) => fetch(pc.base+'/api/file-inbox', {
    method:body?'POST':'GET',
    headers:{authorization:'Bearer '+auth,'content-type':'application/json','x-dsh-remote-inbox-key':'1'.repeat(64)},
    body:body ? JSON.stringify(body) : undefined
  })
  const registration=await inbox(granted.token,{action:'register-device',name:'Personal phone'})
  assert.equal(registration.status,200)
  const receiver=await registration.json()
  const devices=async()=> (await pc.api(null,token,true,'/admin/api/file-inbox')).devices
  assert.deepEqual((await devices()).map(row=>row.id),[receiver.id])
  assert.equal((await inbox(granted.token)).status,200)
  assert.equal((await inbox(token)).status,403,'same inbox key under a different identity cannot read the receiver')
  await pc.api({action:'revoke',id:granted.device})
  assert.equal((await inbox(granted.token)).status,401)
  assert.deepEqual(await devices(),[])
})

test('single PC recovery requires both halves, retires the old host and rejects stale grants after restart', async t=>{
  const a=mock(dir(t),'1'),root=dir(t),b=mock(root,'2')
  a.create('studio',null,false)
  const device=await signed(call(a),await controller(),{action:'claim',code:a.invite(),name:'mobile'})
  a.changeRole(device.device,'manager')
  for(const action of ['exportKit','restoreKit','prepareMove','reviewMove','finishMove'])
    await assert.rejects(a.action({action},device.device),{code:'OWNER_REQUIRED'})
  const kit=await a.action({action:'exportKit'})
  assert.ok(!JSON.stringify(kit).includes(a.data.wallet))
  assert.ok(!kit.archive.includes(a.data.seed))
  await assert.rejects(b.action({action:'restoreKit',...kit,key:'dtk1.'+'x'.repeat(43)}),{code:'INVALID_KIT'})
  assert.equal(b.data,null)
  const restored=await b.action({action:'restoreKit',...kit})
  assert.equal(restored.account,a.tree.account)
  assert.equal(b.data.wallet,a.data.wallet)
  assert.equal(restored.cloud,false)
  assert.deepEqual(restored.hosts.map(h=>h.id),[b.identity()])
  assert.equal(restored.devices.length,0)
  const again=mock(root,'2')
  assert.equal(again.merge(a.packet()),false)
  assert.equal(again.active(device.device),undefined)
  assert.equal(again.view().roster.computers,1)
  await assert.rejects(again.action({action:'restoreKit',...kit}),{code:'ALREADY_LINKED'})
  a.revoke(device.device)
  again.merge(a.packet())
  assert.ok(again.tree.devices[0].removed)
})

test('moving a standalone host needs a current kit and reviewed receipt, never transfers its old grants',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2')
  a.create('primary',null,false);b.create('other',null,false)
  const previous=b.data
  await assert.rejects(b.action({action:'prepareMove'}),{code:'BACKUP_REQUIRED'})
  b.exportKit()
  const {request}=await b.action({action:'prepareMove'})
  const {response}=await a.action({action:'approve',request})
  assert.equal(a.tree.hosts.length,1)
  await assert.rejects(b.action({action:'finishMove',response}),{code:'REVIEW_REQUIRED'})
  assert.deepEqual(await b.action({action:'reviewMove',response}),{target:a.tree.account,hosts:['primary']})
  assert.equal(b.data,previous)
  await assert.rejects(b.action({action:'accept',response}),{code:'EXPIRED'})
  b.publish('changed')
  await assert.rejects(b.action({action:'finishMove',response}),{code:'BACKUP_REQUIRED'})
  b.exportKit()
  const reply=a.approve(b.prepare('',true))
  await b.action({action:'reviewMove',response:reply})
  await b.action({action:'finishMove',response:reply})
  assert.equal(b.data.wallet,a.data.wallet)
  assert.equal(b.tree.account,a.tree.account)
  assert.equal(b.data.cloud,false)
  a.merge(b.packet())
  assert.equal(a.view().roster.computers,2)
  assert.throws(()=>b.exportKit(),{code:'USE_PRIMARY'})
  await assert.rejects(b.action({action:'finishMove',response:reply}))
})

test('automatic consolidation refuses changed authority, pending orders, a different destination and a second controller',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2'),c=mock(dir(t),'3')
  const key=await controller(),invoke=(host,body)=>signed(call(host),key,body)
  for(const host of [a,b,c]){
    host.create('',null,false)
    const m=await invoke(host,{action:'claim',code:host.invite()})
    host.changeRole(m.device,'manager')
  }
  const device=b.tree.devices[0].id,source=b.tree.account
  const input={action:'prepareConsolidation',host:b.identity(),source,account:a.tree.account,primary:a.identity()}
  b.billing.access=async action=>{
    assert.equal(action,'list')
    return {maxHosts:3,services:[],orders:[],manual:true,priceCents:500}
  }
  const home=()=>a.view(device),remote=()=>b.view(device)
  const state=global.DshAccountTree.consolidationState
  assert.equal(state(home(),remote()),'ready')
  assert.equal(state(home(),{...remote(),account:a.tree.account}),'sync')
  assert.equal(state(home(),{...remote(),consolidation:undefined}),'update')
  assert.equal(state(home(),{...remote(),device:'another'}),'unverified')
  assert.equal(state(home(),{...remote(),billing:{services:[{}]}}),'keep')
  await assert.rejects(b.action(input),/OWNER_REQUIRED/)
  b.changeRole(device,'personal')
  await assert.rejects(invoke(b,input),/OWNER_REQUIRED/)
  b.changeRole(device,'manager')
  b.relay.config={grantId:'retained'}
  await assert.rejects(invoke(b,input),/REVIEW_REQUIRED/)
  b.relay.config=null
  b.edit(d=>{d.purchase={need:1}})
  await assert.rejects(invoke(b,input),/REVIEW_REQUIRED/)
  b.edit(d=>{delete d.purchase})
  const {request}=await invoke(b,input)
  const response=a.approve(request,true)
  const finish={...input,action:'completeConsolidation',response}
  await assert.rejects(invoke(b,{...finish,response:c.approve(request,true)}),/ACCOUNT_MISMATCH/)
  b.changeRole(device,'limited')
  await assert.rejects(invoke(b,finish),/OWNER_REQUIRED/)
  b.changeRole(device,'manager')
  await assert.rejects(invoke(b,finish),/BACKUP_REQUIRED/)
  await signed(call(b),await controller(),{action:'claim',code:b.invite()})
  await assert.rejects(invoke(b,input),/REVIEW_REQUIRED/)
  assert.equal(b.tree.account,source)
  assert.equal(a.tree.hosts.length,1)
})
test('legacy upgrade is scoped, revocable and local-only, without promoting an explicit role',async t=>{
  let now=Date.now()
  const a=mock(dir(t),'1',()=>now),b=mock(dir(t),'2',()=>now),key=await controller()
  for(const owner of [a,b])owner.create('',null,false)
  const device=(await signed(call(a),key,{action:'claim',code:a.invite()})).device
  const service='a'.repeat(16)
  a.relay.config={grantId:service,expiresAt:now+500000}
  function request(){
    b.exportKit()
    return {action:'requestRelayUpgrade',request:b.prepare('',true),service,host:b.identity(),source:b.tree.account,
      fingerprint:b.describe().fingerprint,account:a.tree.account,primary:a.identity()}
  }
  const propose=()=>signed(call(a),key,request())
  const decide=(id,decision='approve')=>a.action({action:'decideRelayUpgrade',id,decision})
  const p=await propose()
  assert.equal(a.view().upgrade.device,device)
  assert.equal(a.view(device).upgrade,undefined)
  assert.equal(p.response,undefined)
  await assert.rejects(signed(call(a),key,{action:'decideRelayUpgrade',id:p.id,decision:'approve'}),/OWNER_REQUIRED/)
  await assert.rejects(a.action({action:'relayUpgradeResult',id:p.id},'other'),/OWNER_REQUIRED/)
  await decide(p.id,'deny')
  assert.equal((await a.action({action:'relayUpgradeResult',id:p.id},device)).status,'denied')
  await assert.rejects(decide(p.id),/EXPIRED/)
  const expired=await propose()
  now+=121000
  await assert.rejects(decide(expired.id),/EXPIRED/)
  const replaced=await propose()
  a.changeRole(device,'personal')
  await assert.rejects(decide(replaced.id),/REVIEW_REQUIRED/)
  await assert.rejects(propose(),/OWNER_REQUIRED/)
  a.changeRole(device,'limited')
  await assert.rejects(propose(),/OWNER_REQUIRED/)
  assert.equal(a.manager(device),false)
})
test('one desktop approval upgrades one legacy controller, moves the peer and activates a second seat without checkout',{timeout:45000},async t=>{
  const root=dir(t),ar=dir(t),br=dir(t),file=path.join(root,'registry.json'),n=await port()
  const origin='https://localhost:'+n
  const registry=Registry.init(file,{origin,baseDomain:'users.test',tunnelHost:'127.0.0.1'})
  const broker=createBroker({file,frontTls:true,cert:fs.readFileSync(certFile),key:fs.readFileSync(path.join(__dirname,'fixtures/relay-test-key.pem')),
    sponsor:{adminToken:'local-upgrade-test-'.repeat(2),maxUsers:8,serviceOrders:true}})
  let a,b
  try{
    broker.front.listen(n,'127.0.0.1');await once(broker.front,'listening')
    broker.tunnel.listen(0,'127.0.0.1');await once(broker.tunnel,'listening')
    registry.change(s=>{s.tunnelPort=broker.tunnel.address().port})
    a=await gateway(ar,origin);b=await gateway(br,origin)
    const expiresAt=Date.now()+86400000
    const {code,grant}=registry.issue({domain:'first.users.test',expiresAt})
    await a.api({action:'enroll',key:code},token,true,'/relay')
    await a.api({action:'create',name:'Desktop',cloud:false})
    const key=await controller(),primary=input=>signed(i=>a.api(i,token,false),key,input)
    const legacy=await primary({action:'claim',code:(await a.api({action:'invite'})).code})
    const extra=await signed(i=>a.api(i,token,false),await controller(),{action:'claim',code:(await a.api({action:'invite'})).code})
    await a.api({action:'setRole',id:extra.device,role:'personal'})
    const qr=await b.api({action:'beginPair'})
    const scan=()=>signed(async input=>{
      const r=await fetch(b.base+'/device-tree/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pairId:qr.id,...input})})
      return r.json()
    },key,{action:'pair',ticket:qr.ticket,name:'test phone'},qr)
    await b.api({...await scan(),action:'decidePair'})
    let bearer=(await scan()).token
    const old=bearer
    const peer={call:input=>signed(i=>b.api(i,bearer,false),key,input),restore:view=>{bearer=view.hosts.find(h=>h.id!==view.host).token}}
    const target=await peer.call({action:'sync'}),home=await primary({action:'sync'})
    const {consolidationState,consolidatePeer,activatePeer}=global.DshAccountTree
    assert.equal(consolidationState(home,target),'upgrade')
    const original=path.join(br,'.dsh-remote/relay-pilot/integrated/owner-tree.v1'),before=fs.readFileSync(original)
    let confirmations=0
    const joined=await consolidatePeer(home,target.host,target.account,primary,peer,{service:grant.id,wait:async()=>{
      const {upgrade}=await a.api({action:'sync'})
      assert.equal(upgrade.device,legacy.device)
      assert.equal(upgrade.target,target.host)
      assert.equal(++confirmations,1)
      const decision={action:'decideRelayUpgrade',decision:'approve',id:upgrade.id}
      await assert.rejects(primary(decision),/OWNER_REQUIRED/)
      await a.api(decision)
      await assert.rejects(a.api(decision),/EXPIRED/)
    }})
    assert.equal(confirmations,1)
    assert.deepEqual(fs.readFileSync(original+'.before-'+target.account),before)
    assert.equal(joined.devices.find(d=>d.id===legacy.device).role,'manager')
    assert.equal(joined.devices.find(d=>d.id===extra.device).role,'personal')
    assert.equal(joined.hosts.length,2)
    assert.notEqual(bearer,old)
    const allocated=await primary({action:'addRelayHost',id:target.host,service:grant.id})
    const done=await activatePeer(allocated,target.host,grant.id,primary,peer)
    assert.equal(done.billing.services.length,1)
    assert.equal(done.billing.services[0].seats.length,2)
    assert.equal(done.billing.services[0].expiresAt,expiresAt)
    assert.ok(done.billing.services[0].seats.every(s=>!s.pending))
    assert.equal(done.upgradedHost,target.host)
    const lan='http://192.168.1.6:8788',cloud='https://second.users.test'
    done.hosts.find(h=>h.id===target.host).urls=[lan,cloud]
    const route={url:lan,token:old,group:'笔记本',pairing:{id:target.host}}
    const state={servers:[route,{...route,url:'http://192.168.1.7:8788'},{...route,token:'unrelated'}],groups:['笔记本'],autoSelect:{},groupActive:{}}
    mergeRoutes(state,done,()=>1)
    assert.equal(route.token,bearer)
    assert.equal(state.servers[1].token,old)
    assert.equal(state.servers[2].token,'unrelated')
    assert.equal(state.servers.find(s=>s.url===cloud).group,'笔记本')
    assert.equal(mergeRoutes(state,done,()=>2),false)
    assert.equal(registry.read().grants.length,1)
    assert.equal((await b.api({action:'sync'})).account,home.account)
  }finally{await a?.stop();await b?.stop();await broker.close()}
})
test('lost consolidation receipt recovers by sealed exchange without repeating the move or allocating a seat',async t=>{
  const a=mock(dir(t),'1'),b=mock(dir(t),'2'),key=await controller()
  const invoke=(pc,input)=>signed(call(pc),key,input)
  for(const pc of [a,b]){
    pc.create('',null,false)
    const identity=await invoke(pc,{action:'claim',code:pc.invite()})
    pc.changeRole(identity.device,'manager')
  }
  b.billing.access=async action=>{
    assert.equal(action,'list')
    return {maxHosts:3,services:[],orders:[],priceCents:500,manual:true}
  }
  const home=await invoke(a,{action:'sync'})
  const actions=[]
  const result=await global.DshAccountTree.consolidatePeer(home,b.identity(),b.tree.account,
    op=>invoke(a,op),{
      call:async op=>{
        actions.push(op.action)
        const reply=await invoke(b,op)
        if(op.action==='completeConsolidation')throw new TypeError('lost response')
        return reply
      },
      exchange:async blob=>{b.merge(blob);actions.push('exchange');return b.packet()},
      restore:tree=>assert.equal(b.authorize(tree.hosts.find(h=>h.id===b.identity()).token),home.device)
    })
  assert.deepEqual(actions,['sync','prepareConsolidation','completeConsolidation','exchange'])
  assert.equal(result.hosts.length,2)
  assert.equal(result.account,b.tree.account)
  assert.equal(result.billing.services.length,0)
})
test('reopening relay after an interrupted move imports only a matching snapshot in the current connection',async()=>{
  const tree={hosts:[{id:'second',token:'replacement'}]}
  let current=true,restored=0
  const valid=()=>current
  const other={id:'second',async recover(check){
    if(!check())return
    return {blob:'sealed',restore:value=>{assert.equal(value,tree);restored++}}
  }}
  const recover=fn=>global.DshAccountTree.recoverPeer(other,valid,fn)
  assert.equal(await recover(async blob=>{assert.equal(blob,'sealed');return tree}),true)
  assert.equal(await recover(async()=>({hosts:[{id:'first',token:'unrelated'}]})),false)
  assert.equal(await recover(async()=>({hosts:[{id:'second'}]})),false)
  assert.equal(await recover(async()=>{current=false;return tree}),false)
  assert.equal(await recover(async()=>assert.fail('stale connection')),false)
  assert.equal(restored,1)
})
test('two live gateways: one existing controller, legacy local approval, automatic backup, token rotation and one roster', {timeout:45000},async t=>{
  const root=dir(t),ar=dir(t),br=dir(t),file=path.join(root,'registry.json'),portNumber=await port()
  const origin='https://localhost:'+portNumber
  const registry=Registry.init(file,{origin,baseDomain:'users.test',tunnelHost:'127.0.0.1'})
  const broker=createBroker({file,frontTls:true,cert:fs.readFileSync(certFile),key:fs.readFileSync(path.join(__dirname,'fixtures/relay-test-key.pem')),
    sponsor:{adminToken:'test-controller-only-'.repeat(2),maxUsers:8,serviceOrders:true}})
  let a,b
  try{
    broker.front.listen(portNumber,'127.0.0.1');await once(broker.front,'listening')
    a=await gateway(ar,origin);b=await gateway(br,origin)
    const key=await controller()
    await a.api({action:'create',name:'台式机',cloud:false})
    const primary=input=>signed(i=>a.api(i,token,false),key,input)
    const legacy=await primary({action:'claim',code:(await a.api({action:'invite'})).code})
    const qr=await b.api({action:'beginPair'})
    const scan=()=>signed(async input=>{
      const r=await fetch(b.base+'/device-tree/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pairId:qr.id,...input})})
      return r.json()
    },key,{action:'pair',ticket:qr.ticket,name:'shared phone'},qr)
    const proposal=await scan()
    await b.api({...proposal,action:'decidePair'})
    const old=(await scan()).token
    const remote=input=>signed(i=>b.api(i,old,false),key,input)
    const initial=await remote({action:'sync'})
    const {consolidatePeer,consolidationState,replacePeerRoutes}=global.DshAccountTree
    assert.equal(consolidationState(legacy,initial),'primary')
    const peer={call:remote,restore:()=>assert.fail('premature credential change')}
    await assert.rejects(consolidatePeer(legacy,initial.host,initial.account,primary,peer),/REVIEW_REQUIRED/)
    await a.api({action:'setRole',id:legacy.device,role:'manager'})
    const home=await primary({action:'sync'})
    const original=path.join(br,'.dsh-remote/relay-pilot/integrated/owner-tree.v1')
    const previous=fs.readFileSync(original)
    const lan='http://192.168.1.22:8787',relay='https://relay.test'
    const state={servers:[{url:lan,pairing:{id:initial.host},token:old},{pairing:{id:home.host},token:old},{pairing:{id:initial.host},token:'other'},
      {url:relay,pairing:{id:initial.host,source:'relay'},token:old},{url:'http://192.168.1.99',pairing:{id:initial.host},token:old}]}
    peer.restore=tree=>{
      const snapshot=structuredClone(tree)
      snapshot.hosts.find(h=>h.id===initial.host).urls=[lan,relay]
      assert.equal(replacePeerRoutes(state,snapshot,initial.host,old),true)
      assert.equal(state.servers[3].token,old)
      assert.equal(state.servers[4].token,old)
    }
    const tree=await consolidatePeer(home,initial.host,initial.account,primary,peer)
    assert.equal(tree.hosts.length,2)
    assert.equal(tree.devices.length,1)
    assert.equal(tree.account,home.account)
    assert.equal(registry.read().grants.length,0)
    assert.deepEqual(fs.readFileSync(original+'.before-'+initial.account),previous)
    assert.equal(state.servers[1].token,old);assert.equal(state.servers[2].token,'other')
    const replacement=state.servers[0].token
    assert.notEqual(replacement,old)
    await assert.rejects(remote({action:'sync'}),/OWNER_REQUIRED/)
    const read=()=>signed(i=>b.api(i,replacement,false),key,{action:'sync'})
    assert.equal((await read()).cloud,false)
    await b.stop();b=await gateway(br,origin)
    assert.equal((await read()).account,home.account)
    assert.equal((await read()).hosts.length,2)
  }finally{await a?.stop();await b?.stop();await broker.close()}
})
test('desktop owner flow keeps both kit halves private and rechecks the exact reviewed destination', async t=>{
  const {createPhoneSettings}=await import('../packages/plugin/phone-settings.mjs')
  function owner(tree){
    const service=createPhoneSettings({proxyGateway:async(path,method,body)=>{
      assert.equal(path,'/admin/api/tree')
      return {status:200,json:await tree.action(JSON.parse(body))}
    }})
    return (operation,fields={})=>service({action:'ownerTree',operation,confirm:true,...fields},{local:true})
  }
  const a=mock(dir(t),'1'), b=mock(dir(t),'2'), c=mock(dir(t),'3')
  a.create('main',null,false);b.create('standalone',null,false);c.create('other',null,false)
  const local=owner(b)
  const kit=await local('exportKit')
  for(const v of Object.values(kit))assert.ok(!JSON.stringify(await local('sync')).includes(v))
  const {result:request}=await local('prepareMove')
  const {result:response}=await owner(a)('approve',{request})
  const alternate=c.approve(request)
  const review=await local('reviewMove',{response})
  assert.deepEqual(review,{hosts:['main'],target:a.tree.account})
  await assert.rejects(local('finishMove',{response:alternate}),{code:'REVIEW_REQUIRED'})
  const moved=await local('finishMove',{response})
  assert.equal(moved.tree.account,a.tree.account)
  const d=mock(dir(t),'4')
  const recovered=await owner(d)('restoreKit',kit)
  assert.equal(recovered.tree.hosts[0].name,'standalone')
  assert.notEqual(recovered.tree.account,a.tree.account)
  assert.equal(recovered.tree.devices.length,0)
})
