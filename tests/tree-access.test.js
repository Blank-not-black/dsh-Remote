'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { Registry, occupiedSlots, digest, live } = require('../relay/registry.cjs')
const { treeAccess, binding } = require('../relay/tree-access.cjs')
const { AfdianOrders, TERM, settleRefund } = require('../relay/afdian-orders.cjs')
const { TrafficMeter } = require('../relay/quota.cjs')

const proof = 'b'.repeat(64), other = 'a'.repeat(64)
const host = () => {
  const pair = crypto.generateKeyPairSync('ed25519')
  const pem = pair.publicKey.export({format:'pem',type:'spki'}).toString()
  return {pem,fp:digest(pem), sign:(id, key=proof)=>crypto.sign(null,
    Buffer.from(JSON.stringify(['dsh-relay-tree-v1',id,binding(key)])),pair.privateKey).toString('base64url')}
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'dsr-service-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file = path.join(dir,'registry.json')
  Registry.init(file,{origin:'https://relay.test',baseDomain:'users.test'})
  let now = Date.now()
  const registry = new Registry(file,()=>now)
  registry.change(s=>{s.maxUsers=1})
  const closed=[]
  const call = (action,id,params={}) => treeAccess(registry,{proof,action,id,...params},i=>closed.push(i))
  return {file,registry,call,closed,tick:ms=>now+=ms}
}
test('tree entitlement binds once, three independent identities share one slot and release revokes precisely one', t=>{
  const {registry,call,closed,file,tick}=fixture(t)
  const [a,b,c,d]=[host(),host(),host(),host()]
  const expiry=tick(0)+TERM
  const {grant:{id},code}=registry.issue({expiresAt:expiry})
  registry.enroll(code,a.pem)
  assert.throws(()=>call('link',id,{signature:b.sign(id)}),/HOST_PROOF_INVALID/)
  call('link',id,{signature:a.sign(id)})
  call('link',id,{signature:a.sign(id)})
  assert.throws(()=>call('link',id,{proof:other,signature:a.sign(id,other)}),/TREE_MISMATCH/)
  assert.throws(()=>call('add',id,{target:b.fp,proof:other}),/TREE_MISMATCH/)
  assert.deepEqual(call('list',null,{proof:other}).services,[])
  for(const fp of [a.fp,b.fp,b.fp,c.fp])call('add',id,{target:fp})
  assert.equal(occupiedSlots(registry.read(),tick(0)),1)
  const list=()=>call('list').services[0].seats
  assert.equal(list().length,3)
  const terms=treeAccess(registry,{proof,action:'list'},()=>{},false,{serviceOrders:true})
  assert.equal(terms.maxHosts,3)
  assert.equal(terms.services[0].maxHosts,terms.maxHosts)
  assert.equal(terms.currency,'CNY')
  assert.equal(terms.maxInitialPeriods,require('../relay/sponsor-orders.cjs').MAX_PERIODS)
  assert.throws(()=>call('add',id,{target:d.fp}),/TREE_HOST_LIMIT/)
  const keyB=call('key',id,{target:b.fp}).key
  assert.throws(()=>registry.enroll(keyB,d.pem),/HOST_ALREADY_BOUND/)
  const bAuth=registry.enroll(keyB,b.pem)
  const cAuth=registry.enroll(call('key',id,{target:c.fp}).key,c.pem)
  assert.notEqual(cAuth.domain,bAuth.domain)
  assert.equal(bAuth.expiresAt,expiry)
  assert.equal(registry.byDomain(cAuth.domain).serviceId,id)
  assert.equal(new Registry(file).get(bAuth.grantId).publicKey,b.pem)
  assert.throws(()=>call('remove',id,{seat:bAuth.grantId,target:c.fp}),/UNKNOWN_TARGET/)
  call('remove',id,{seat:bAuth.grantId,target:b.fp})
  assert.deepEqual(closed,[bAuth.grantId])
  assert.equal(registry.byDomain(bAuth.domain),undefined)
  assert.throws(()=>registry.enroll(keyB,b.pem),/INVALID_AUTHORIZATION/)
  call('add',id,{target:d.fp})
  assert.equal(list().length,3)
  call('remove',id,{seat:id,target:a.fp})
  assert.ok(!live(registry.get(id),tick(0)))
  assert.throws(()=>registry.enroll(code,a.pem),/INVALID_AUTHORIZATION/)
  assert.ok(live(registry.get(cAuth.grantId),tick(0)))
  call('add',id,{target:b.fp})
  assert.notEqual(call('key',id,{target:b.fp}).key,keyB)
  assert.ok(!fs.readFileSync(file,'utf8').includes(proof))
  assert.ok(!fs.readFileSync(file,'utf8').includes(keyB))
  tick(TERM)
  assert.ok(!live(registry.get(cAuth.grantId),tick(0)))
  assert.throws(()=>call('add',id,{target:a.fp}),/ACTIVATION_UNAVAILABLE/)
  assert.equal(occupiedSlots(registry.read(),tick(0)),0)
})
test('one purchase covers three hosts, no independent clocks, exact checkout replay, renewals and revocation propagate',t=>{
  const {registry,call,tick}=fixture(t)
  const [a,b,c,d]=[host(),host(),host(),host()]
  const planId='e'.repeat(32), wallet='dsw_'+'z'.repeat(43)
  const trade='20261228120000123456789'
  const ledger=new AfdianOrders({registry,planId,now:()=>tick(0)})
  ledger.record({remark:ledger.view(wallet).note,month:2,plan_id:planId,out_trade_no:trade,total_amount:'17.76',
    user_id:'fake-buyer-0123456789',status:2,product_type:0},trade)
  const target={name:'Service 1',count:1,fingerprint:a.fp,seats:[b.fp,c.fp]}
  const purchase={proof,requestId:'p'.repeat(20),targets:[target]}
  for(const seats of [[a.fp],[b.fp,c.fp,d.fp]])assert.throws(()=>ledger.allocate(wallet,{...purchase,targets:[{...target,seats}]}),/TREE_HOST_LIMIT/)
  assert.equal(ledger.view(wallet).available,2)
  const {id}=ledger.allocate(wallet,purchase).hosts[0]
  assert.equal(ledger.allocate(wallet,purchase).available,1)
  assert.equal(call('list').services[0].seats.length,3)
  const activated=tick(4000)
  const key=call('key',id,{target:b.fp}).key
  const B=registry.enroll(key,b.pem,{allowAfdian:true})
  assert.equal(B.expiresAt,activated+TERM)
  assert.throws(()=>settleRefund(registry,trade,[1],'hold'),/NOT_REFUNDABLE/)
  assert.throws(()=>ledger.release(wallet,id),/ALREADY_BOUND/)
  tick(35555)
  const A=registry.enroll(ledger.key(wallet,id,proof).key,a.pem,{allowAfdian:true})
  assert.equal(A.expiresAt,B.expiresAt)
  const renew={proof,requestId:'q'.repeat(20),targets:[{id,count:1}]}
  assert.throws(()=>ledger.allocate(wallet,{...renew,proof:other}),/TREE_MISMATCH/)
  assert.equal(ledger.allocate(wallet,renew).available,0)
  assert.equal(registry.get(B.grantId).expiresAt,activated+2*TERM)
  assert.equal(registry.get(A.grantId).expiresAt,activated+2*TERM)
  registry.revoke(id)
  assert.ok(!live(registry.get(B.grantId),tick(0)))
  assert.throws(()=>registry.enroll(key,b.pem,{allowAfdian:true}),/INVALID_AUTHORIZATION/)
})
test('legacy sponsor service keeps original period, packs and one shared traffic counter across independent host keys',t=>{
  const {registry,call,tick,file}=fixture(t)
  const a=host(),b=host()
  const {grant:{id},code}=registry.issue({expiresAt:tick(0)+TERM})
  registry.change(s=>Object.assign(s.grants[0],{plan:'sponsor-basic',periodStartsAt:tick(0),packIds:['pack']}))
  registry.enroll(code,a.pem)
  call('link',id,{signature:a.sign(id)})
  call('add',id,{target:b.fp})
  const second=registry.enroll(call('key',id,{target:b.fp}).key,b.pem)
  const g=registry.get(second.grantId)
  assert.equal(g.plan,'sponsor-basic')
  assert.equal(second.fileTransfer,true)
  assert.deepEqual(g.packIds,['pack'])
  const quota=new TrafficMeter(file+'.quota',registry)
  assert.ok(quota.consume(id,123,false,registry.get(id)))
  assert.ok(quota.consume(g.serviceId,321,false,g))
  assert.equal(quota.view(id).usedBytes,444)
})

test('extra seats require a second payment, never a term extension or a duplicate key',t=>{
  const {registry,call,tick}=fixture(t)
  registry.change(s=>{s.maxUsers=5})
  const planId='f'.repeat(32),wallet='dsw_'+'s'.repeat(43)
  const ledger=new AfdianOrders({registry,planId,now:()=>tick(0)})
  function pay(n){
    const trade='2026122812300012345678'+n
    ledger.record({remark:ledger.view(wallet).note,month:1,plan_id:planId,out_trade_no:trade,total_amount:'8.88',
      user_id:'fake-buyer-0123456789',status:2,product_type:0},trade)
  }
  const [a,b,c,d,e,f]=Array.from({length:6},host)
  const allocate=(i,primary,...extra)=>ledger.allocate(wallet,{proof,requestId:i.repeat(20),
    targets:[{name:'Plan '+i,count:1,fingerprint:primary.fp,seats:extra.map(x=>x.fp)}]})
  pay(1)
  const {id}=allocate('a',a,b,c).hosts[0]
  const legacy=registry.issue({expiresAt:tick(0)+TERM})
  assert.throws(()=>registry.enroll(legacy.code,b.pem),/HOST_ALREADY_CONFIGURED/)
  assert.throws(()=>ledger.key(wallet,id),/TREE_PROOF_REQUIRED/)
  assert.throws(()=>ledger.release(wallet,id),/TREE_PROOF_REQUIRED/)
  const first=registry.enroll(ledger.key(wallet,id,proof).key,a.pem,{allowAfdian:true})
  assert.throws(()=>call('add',id,{target:d.fp}),/TREE_HOST_LIMIT/)
  assert.throws(()=>allocate('d',d),/INSUFFICIENT_TERMS/)
  assert.equal(call('list').services.length,1)
  pay(2)
  assert.throws(()=>allocate('d',d,b),/HOST_ALREADY_CONFIGURED/)
  assert.equal(ledger.view(wallet).available,1)
  tick(5000)
  const extra=allocate('d',d,e,f).hosts[1]
  const second=registry.enroll(ledger.key(wallet,extra.id,proof).key,d.pem,{allowAfdian:true})
  assert.equal(second.expiresAt-first.expiresAt,5000)
  assert.deepEqual(call('list').services.map(s=>s.seats.length),[3,3])
  call('remove',id,{seat:id,target:a.fp})
  pay(3)
  assert.equal(allocate('y',a).hosts.length,3)
  assert.equal(ledger.view(wallet).available,0)
  tick(TERM-2500)
  assert.equal(call('list').services[0].active,false)
  call('add',ledger.view(wallet).hosts[2].id,{target:b.fp})
  pay(4)
  assert.throws(()=>ledger.allocate(wallet,{proof,requestId:'r'.repeat(20),targets:[{id,count:1}]}),/HOST_ALREADY_CONFIGURED/)
  assert.equal(ledger.view(wallet).available,1)
})

test('a manager demoted during a quote cannot charge, and an unrelated wallet cannot start a checkout',async()=>{
  const {TreeBilling}=require('../relay/tree-billing.cjs')
  let role='manager'
  const owner={data:{},identity:()=> 'a',now:Date.now,active:()=>({role}),tree:{hosts:[{id:'a',fingerprint:'1'.repeat(64)}]},
    edit:()=>assert.fail('must not queue an order')}
  const billing=new TreeBilling(owner)
  billing.state=async()=>({treeServices:1,available:0,slots:5,hosts:[]})
  billing.list=async()=>{billing.services=[];role='personal'}
  const buy=()=>billing.buy([{id:'a',count:1}],1,'phone')
  await assert.rejects(buy(),/OWNER_REQUIRED/)
  role='manager'
  billing.state=async()=>({treeServices:1,available:0,slots:5,hosts:[{id:'old',shared:true}]})
  billing.list=async()=>{billing.services=[]}
  await assert.rejects(buy(),/TREE_MISMATCH/)
})

test('tree billing keeps prices, terms and host limits independent and rejects a changed quote before checkout',async()=>{
  const {TreeBilling}=require('../relay/tree-billing.cjs')
  const fp='7'.repeat(64)
  const owner={data:{},identity:()=> 'a',now:Date.now,tree:{hosts:[{id:'a',fingerprint:fp}]}}
  const billing=new TreeBilling(owner),orders=[]
  let offer={currency:'CNY',priceCents:650,maxHosts:4,maxInitialPeriods:2}
  const service={id:'service',active:true,renewable:2,maxHosts:2,expiresAt:1234,
    seats:[{id:'one',fingerprint:fp},{id:'two',fingerprint:'8'.repeat(64)}]}
  billing.access=async(action,request)=>{
    if(action==='list')return {manual:true,...offer,services:[service]}
    assert.equal(action,'checkout')
    orders.push(request)
    return {id:'R'+'B'.repeat(16),ticket:'a'.repeat(43)}
  }
  await billing.list()
  const view=billing.summary()
  assert.equal(view.services.length,1)
  assert.equal(view.services[0].maxHosts,2)
  assert.equal(view.services[0].expiresAt,1234)
  assert.equal(view.services[0].seats.length,2)
  for(const [key,value] of Object.entries(offer))assert.equal(view[key],value)
  const renewal={id:'',service:'service',months:2},quote={...offer,maxHosts:2}
  await assert.rejects(billing.checkout(renewal),/QUOTE_CHANGED/)
  await assert.rejects(billing.checkout({...renewal,quote:offer}),/QUOTE_CHANGED/)
  await assert.rejects(billing.checkout({...renewal,quote,months:3}),/INVALID_TARGET/)
  assert.equal(orders.length,0)
  await billing.checkout({...renewal,quote})
  assert.equal(orders.length,1)
  assert.equal(orders[0].months,2)
  offer={...offer,priceCents:670}
  await assert.rejects(billing.checkout({...renewal,quote}),/QUOTE_CHANGED/)
  offer={...offer,currency:'USD'}
  await assert.rejects(billing.checkout({...renewal,quote}),/SERVER_UPDATE_REQUIRED/)
  offer={priceCents:500,maxHosts:3}
  delete service.maxHosts
  await billing.checkout(renewal)
  assert.equal(orders.length,2)
  service.maxHosts=1
  await assert.rejects(billing.list(),/SERVER_UPDATE_REQUIRED/)
})
