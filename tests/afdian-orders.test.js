'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const crypto=require('node:crypto')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const http=require('node:http')
const {once}=require('node:events')
const {createBroker}=require('../relay/broker.cjs')
const {Registry,occupiedSlots}=require('../relay/registry.cjs')
const {AfdianOrders,settleRefund,TERM}=require('../relay/afdian-orders.cjs')
const {fromEnv}=require('../relay/afdian-portal.cjs')
const origin='https://control.relay.test',planId='f'.repeat(32),trade='202612261200000000000001'
const secret='dsw_'+'a'.repeat(43),other='dsw_'+'b'.repeat(43)
const pub=()=>crypto.generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'}).toString()
const order=(remark,month=3,over={})=>({remark,month,plan_id:planId,out_trade_no:trade,total_amount:(8.88*month).toFixed(2),
  user_id:'fake-buyer-0123456789',status:2,product_type:0,discount:'0.00',redeem_id:'',...over})
const request=(targets,key='k')=>({targets,requestId:key.repeat(20)})
test('equal payments from different tree hosts only settle their own checkout, old notes remain usable',t=>{
  const {orders,note}=fixture(t)
  const a=request([{name:'A',count:1}],'a'),b=request([{name:'B',count:1}],'b')
  const tag=p=>crypto.createHash('sha256').update(p.requestId).digest('hex').slice(0,16)
  orders.record(order(note+'-'+tag(a),1),trade)
  const another=trade+'1'
  orders.record(order(note+'-'+tag(b),1,{out_trade_no:another}),another)
  assert.throws(()=>orders.allocate(secret,{...a,checkout:another}),/QUOTE_CHANGED/)
  const v=orders.allocate(secret,{...b,checkout:another})
  assert.equal(v.available,0)
  assert.throws(()=>orders.allocate(secret,request([{name:'C',count:1}],'c')),/INSUFFICIENT_TERMS/)
  assert.equal(v.orders[0].units[0].status,'available')
  assert.equal(v.orders[1].units[0].hostId,v.hosts[0].id)
  assert.equal(orders.allocate(secret,{...a,checkout:trade}).available,0)
  assert.equal(orders.allocate(secret,{...a,checkout:trade}).hosts.length,2)
})
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relay-afdian-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file=path.join(dir,'registry.json')
  Registry.init(file,{origin,baseDomain:'users.relay.test'})
  let now=Date.now()
  const registry=new Registry(file,()=>now)
  const orders=new AfdianOrders({registry,planId,now:()=>now})
  return {file,orders,registry,note:orders.view(secret).note,advance:ms=>now+=ms}
}
test('an abandoned checkout can be reassigned after a 30 minute hold',t=>{
  const {orders,note,advance}=fixture(t)
  orders.record(order(note+'-'+'0'.repeat(16),1),trade)
  assert.equal(orders.view(secret).available,0)
  advance(30*60000)
  assert.equal(orders.view(secret).available,1)
})
test('a missing sales gate fails closed and can reopen without disconnecting hosts',t=>{
  const {file}=fixture(t)
  const config=fromEnv({DSH_AFDIAN_ENABLED:'1',DSH_AFDIAN_CLOSED:'0',DSH_AFDIAN_OPEN_FILE:file+'.open'})
  assert.equal(config.closed,true)
  fs.writeFileSync(file+'.open','')
  assert.equal(config.closed,false)
  fs.unlinkSync(file+'.open')
  assert.equal(config.closed,true)
})
test('verified fixed-price plan only, no credit for unowned, mismatched or discounted orders',t=>{
  const {orders,note}=fixture(t)
  for(const patch of [{status:1},{plan_id:''},{out_trade_no:'wrong'},{product_type:1},{month:0},{month:1.5},{discount:'0.01'},
    {month:121},{remark:''},{total_amount:'26.63'},{redeem_id:'gift'},{user_id:''},{remark:orders.view(other).note}]){
    assert.throws(()=>orders.record(order(note,3,patch),trade,secret),/ORDER_REVIEW/)
  }
  assert.equal(orders.view(secret).available,0)
  assert.equal(orders.record(order(note),trade,secret),true)
  assert.equal(orders.record(order(note),trade),false)
  assert.throws(()=>orders.record(order(note,3,{out_trade_no:trade+'1',user_id:'another-buyer'}),trade+'1'),/ORDER_REVIEW/)
  assert.equal(orders.view(other).available,0)
  assert.equal(orders.view(secret).available,3)
})
test('three periods start together at first binding, renew one slot at a time, resume after expiry',t=>{
  const {orders,note,registry,advance}=fixture(t)
  orders.record(order(note,6),trade)
  const input=request([{name:'Laptop',count:3}])
  const {id}=orders.allocate(secret,input).hosts[0]
  const code=orders.key(secret,id).key
  assert.equal(orders.allocate(secret,input).available,3)
  assert.equal(orders.view(secret,input.requestId).received,true)
  assert.equal(orders.view(other,input.requestId).received,false)
  assert.throws(()=>orders.allocate(secret,request([{id,count:1}])),/REQUEST_CONFLICT/)
  assert.throws(()=>orders.key(other,id),/UNKNOWN_TARGET/)
  assert.equal(occupiedSlots(registry.read(),advance(TERM*9)),1)
  const key=pub(),start=advance(1)
  const opts={allowAfdian:true}
  assert.throws(()=>registry.enroll(code,key),/SALES_CLOSED/)
  const result=registry.enroll(code,key,opts)
  assert.equal(result.expiresAt,start+3*TERM)
  assert.deepEqual(registry.enroll(code,key,opts),result)
  assert.throws(()=>registry.enroll(code,pub(),opts),/HOST_ALREADY_BOUND/)
  assert.throws(()=>orders.release(secret,id),/ALREADY_BOUND/)
  assert.throws(()=>orders.allocate(secret,request([{id,count:1}],'a')),/TERM_LIMIT/)
  assert.equal(orders.view(secret).hosts[0].next,start+TERM)
  advance(TERM)
  assert.equal(orders.allocate(secret,request([{id,count:1}],'a')).hosts[0].expiresAt,start+4*TERM)
  const later=advance(4*TERM)
  assert.equal(orders.allocate(secret,request([{id,count:1}],'b')).hosts[0].expiresAt,later+TERM)
  assert.equal(orders.key(secret,id).key,code)
  assert.equal(registry.enroll(code,key,opts).expiresAt,later+TERM)
  assert.ok(!JSON.stringify(registry.read()).includes(code))
  assert.ok(!JSON.stringify(registry.read()).includes(secret))
})
test('all-or-nothing allocation, capacity, reversible pending host and manual refund ledger',t=>{
  const {orders,note,registry}=fixture(t)
  registry.change(s=>{s.maxUsers=1})
  orders.record(order(note),trade)
  assert.throws(()=>orders.allocate(secret,request([{name:'A',count:1},{name:'B',count:1}])),/PILOT_FULL/)
  assert.equal(orders.view(secret).available,3)
  let {id}=orders.allocate(secret,request([{name:'A',count:2}])).hosts[0]
  const old=orders.key(secret,id).key
  assert.equal(orders.release(secret,id).available,3)
  assert.throws(()=>registry.enroll(old,pub(),{allowAfdian:true}),/INVALID_AUTHORIZATION/)
  id=orders.allocate(secret,request([{name:'A',count:2}],'y')).hosts[0].id
  const {apply}=require('../relay/afdian-refund.cjs')
  assert.equal(apply(registry.file,{trade,action:'inspect'})[0].status,'pending')
  assert.equal(apply(registry.file,{trade,units:[1,3],action:'hold'}).cents,1776)
  assert.equal(orders.view(secret).available,0)
  assert.equal(orders.view(secret).hosts[0].count,1)
  registry.enroll(orders.key(secret,id).key,pub(),{allowAfdian:true})
  assert.throws(()=>settleRefund(registry,trade,[2],'hold'),/NOT_REFUNDABLE/)
  settleRefund(registry,trade,[1],'paid')
  assert.throws(()=>settleRefund(registry,trade,[1],'paid'),/NOT_HELD/)
  settleRefund(registry,trade,[3],'cancel')
  assert.equal(orders.record(order(note),trade),false)
  assert.deepEqual(orders.view(secret).orders[0].units.map(u=>u.status),['refunded','bound','available'])
})
test('closure stops activation and renewal, keeps scheduled access and allows manual refunds',t=>{
  const {orders,note,registry}=fixture(t)
  orders.record(order(note),trade)
  const [a,b]=orders.allocate(secret,request([{name:'A',count:2},{name:'B',count:1}])).hosts
  const ca=orders.key(secret,a.id).key,cb=orders.key(secret,b.id).key,key=pub()
  const used=registry.enroll(ca,key,{allowAfdian:true})
  assert.throws(()=>registry.enroll(cb,key,{allowAfdian:true}),/HOST_ALREADY_CONFIGURED/)
  orders.closed=true
  assert.deepEqual(registry.enroll(ca,key),used)
  assert.throws(()=>registry.enroll(cb,pub()),/SALES_CLOSED/)
  assert.throws(()=>orders.key(secret,b.id),/ACTIVATION_UNAVAILABLE/)
  assert.throws(()=>orders.allocate(secret,request([{id:a.id,count:1}],'z')),/SALES_CLOSED/)
  assert.equal(settleRefund(registry,trade,[3],'hold').cents,888)
  assert.equal(registry.get(a.id).expiresAt,used.expiresAt)
  assert.equal(fromEnv({DSH_AFDIAN_ENABLED:'1'}).closed,true)
  assert.equal(fromEnv({}),null)
})
async function brokerFixture(t){
  const {file,note}=fixture(t)
  const list=new Map()
  const api={async getOrder(n){return list.get(n)||null},async listOrders(){return [...list.values()]}}
  const sponsor={adminToken:'admin-test-only-'.repeat(3),maxUsers:5,serviceOrders:true,afdian:{api,planId,closed:false,contact:'relay@example.test'}}
  assert.throws(()=>createBroker({file,sponsor}),/AFDIAN_FAIR_BANDWIDTH_REQUIRED/)
  const b=createBroker({file,sponsor,fairBandwidth:true})
  b.front.listen(0,'127.0.0.1');await once(b.front,'listening')
  t.after(()=>b.close())
  function call(pathname,body,token=secret,source=origin){
    return new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port:b.front.address().port,path:pathname.startsWith('/')?pathname:'/sponsor/afdian/'+pathname,
        method:body?'POST':'GET',headers:{host:new URL(origin).host,origin:source,'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})}},res=>{
        let raw=''
        res.on('data',chunk=>raw+=chunk)
        res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,value:res.headers['content-type']?.includes('json')?JSON.parse(raw):raw}))
      })
      req.on('error',reject);req.end(body?JSON.stringify(body):null)
    })
  }
  return {call,b,list,note}
}
test('public broker ignores spoofed body, rechecks duplicate webhook, issues two codes and actually enrolls both hosts',async t=>{
  const {call,b,list,note}=await brokerFixture(t)
  const hook=()=>call('/sponsor/api/afdian/webhook',{data:{type:'order',order:order('FAKE',99)}},null)
  assert.equal((await hook()).value.ec,200)
  assert.equal((await call('state',{})).value.available,0)
  list.set(trade,order(note))
  await Promise.all([hook(),hook(),hook()])
  assert.equal(b.afdian.stats().verified,1)
  assert.equal((await call('check',{trade},other)).code,409)
  assert.equal((await call('check',{trade})).value.available,3)
  assert.equal((await call('allocate',request([{name:'台式机',count:2},{name:'笔记本',count:1}]))).code,403)
  const proof='5'.repeat(64), pubs=[pub(),pub()]
  let value
  for(const [i,p] of pubs.entries()){
    const result=await call('allocate',{...request([{name:'资格 '+i,count:2-i,seats:[],fingerprint:crypto.createHash('sha256').update(p).digest('hex')}],String(i)),proof})
    assert.equal(result.code,200)
    value=result.value
  }
  assert.equal(value.available,0)
  assert.equal(value.hosts.length,2)
  const keys=[]
  for(const host of value.hosts){
    assert.equal((await call('key',{id:host.id})).code,403)
    assert.equal((await call('cancel',{id:host.id})).code,403)
    const code=(await call('key',{id:host.id,proof})).value.key
    keys.push(code)
    const start=Date.now()
    const res=await call('/relay/v1/enroll',{code,publicKey:pubs[keys.length-1]},null)
    assert.equal(res.code,200)
    assert.equal(res.value.displayPlan,'afdian-31')
    assert.equal(res.value.unlimited,true)
    assert.ok(res.value.expiresAt>=start+host.count*TERM)
    assert.ok(res.value.expiresAt<=Date.now()+host.count*TERM)
  }
  assert.notEqual(keys[0],keys[1])
  assert.equal((await call('state',{})).value.hosts.filter(h=>!h.pending).length,2)
  assert.equal((await call('state',{},other)).value.hosts.length,0)
})
test('official relay header and favicon reuse the original Android launcher asset byte for byte',async t=>{
  const {call}=await brokerFixture(t)
  const html=(await call('')).value
  assert.match(html,/<link rel="icon" href="icon\.png"/)
  assert.match(html,/class="brand"><img src="icon\.png"/)
  const img=await call('icon.png')
  assert.equal(img.headers['content-type'],'image/png')
  const launcher=fs.readFileSync(path.join(__dirname,'../android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'))
  assert.deepEqual(fs.readFileSync(path.join(__dirname,'../relay/afdian/icon.png')),launcher)
})
test('broker public flags, private endpoints, origin, CSP, missed event reconciliation and manual query',async t=>{
  const {call,b,list,note}=await brokerFixture(t)
  for(const file of ['','app.js','style.css']){
    const page=await call(file)
    assert.equal(page.code,200)
    assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/)
    assert.equal(page.headers['cache-control'],'no-store')
  }
  assert.equal((await call('/sponsor/api/config')).value.afdian,'open')
  assert.equal((await call('state',{},null)).code,401)
  assert.equal((await call('state',{},secret,'https://elsewhere.test')).code,403)
  assert.equal((await call('check',{trade:'12'})).code,400)
  assert.equal((await call('check',{trade})).code,409)
  list.set(trade,order(note,1))
  await b.afdian.reconcile();await b.afdian.reconcile()
  const next=trade+'2'
  list.set(next,order(note,2,{out_trade_no:next}))
  assert.equal((await call('check',{trade:next})).value.available,3)
  assert.equal(b.afdian.stats().verified,2)
})
