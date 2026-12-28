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
test('two isolated gateway processes with the real HTTPS broker: owner pairing, auto-activation 2+1, renewal, revoked connections and encrypted backup',{timeout:60000},async t=>{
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
    const order=await device(a,{action:'buy',targets:[{id:mobile.host,count:2},{id:remote.id,count:1}],need:3})
    const url=new URL(order.billing.waiting.url)
    assert.equal(url.searchParams.get('month'),'3')
    const note=url.searchParams.get('remark')
    assert.match(note,/^DSH-[0-9a-f]{32}-[0-9a-f]{16}$/)
    assert.equal(registry.read().grants.length,0)
    const paid=(month,num)=>({month,remark:note,plan_id:planId,total_amount:(8.88*month).toFixed(2),status:2,
      user_id:'test-buyer-local-00',out_trade_no:'20261226001234567890'+num,product_type:0})
    list.push(paid(3,1))
    await broker.afdian.reconcile();await broker.afdian.reconcile()
    const activated=await device(a,{action:'refresh'})
    assert.equal(activated.billing.waiting,null)
    const first=registry.read().grants.find(g=>g.publicKey)
    assert.ok(first&&first.expiresAt>Date.now()+2*TERM-10000)
    assert.equal(registry.read().grants.find(g=>!g.publicKey).expiresAt,0)
    const secret=(await a.api({action:'backup'})).wallet
    const pending=registry.read().grants.find(g=>!g.publicKey)
    const code=broker.afdian.orders.key(secret,pending.id).key
    assert.throws(()=>registry.enroll(code,first.publicKey,{allowAfdian:true}),/HOST_ALREADY_BOUND/)
    b=await gateway(bDir,origin)
    // It must enroll without opening the settings page or manually refreshing.
    await until(()=>broker.stats().filter(r=>r.online).length===2)
    assert.ok(registry.read().grants.every(g=>!!g.publicKey))
    const renew=await device(b,{action:'buy',targets:[{id:mobile.host,count:1}],need:1},remote.token)
    assert.equal(renew.billing.waiting.count,1)
    list.push({...paid(1,2),remark:new URL(renew.billing.waiting.url).searchParams.get('remark')})
    await device(b,{action:'check',trade:list[1].out_trade_no},remote.token)
    await a.api({action:'refresh'})
    assert.equal(registry.get(first.id).expiresAt,first.expiresAt+TERM)
    await assert.rejects(device(a,{action:'buy',targets:[{id:mobile.host,count:1}],need:1}),/TERM_LIMIT/)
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
  const scan=async key=>{
    const qr=pc.beginPair()
    return signed(i=>pc.pairRequest({...i,pairId:qr.id}),key,{action:'pair',ticket:qr.ticket,name:'Phone'},qr)
  }
  const first=await scan(key)
  assert.equal(first.role,'manager')
  assert.equal(first.roster,undefined)
  assert.equal(pc.manager(first.device),false)
  assert.equal(pc.pairStatus(first.id).upgrade,true)
  pc.decidePair({id:first.id,device:first.device})
  assert.equal(pc.manager(first.device),true)
  assert.equal(pc.tree.devices.length,1)
  pc.changeRole(first.device,'limited')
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
  assert.equal(tree.cloud,false)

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
