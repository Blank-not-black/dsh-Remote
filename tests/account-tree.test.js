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
