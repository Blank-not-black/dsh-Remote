'use strict'
const crypto=require('node:crypto')
const https=require('node:https')
const {fault,digest}=require('./registry.cjs')

const {postRelay}=require('./client.cjs')
// A v1 client unable to echo a quote only knows the original manual offer.
const legacyOffer={currency:'CNY',priceCents:500,maxHosts:3,maxInitialPeriods:3}
const afdianMaxTerms=3
const positive=n=>Number.isSafeInteger(n)&&n>0
function request(relay,wallet,method,input){
  const origin=new URL(relay.origin)
  if(origin.protocol!=='https:'||origin.username||origin.password||origin.origin!==relay.origin)throw fault('INVALID_SERVER')
  const payload=Buffer.from(JSON.stringify(input))
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(fault('CLOUD_UNAVAILABLE',503))
    const req=https.request(new URL('/sponsor/afdian/'+method,origin),{
      method:'POST',ca:relay.ca,signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json','content-length':payload.length,authorization:'Bearer '+wallet}
    },res=>{
      const chunks=[]
      let size=0
      res.on('data',b=>{if((size+=b.length)>1024*1024){req.destroy();fail()}else chunks.push(b)})
      res.on('error',fail)
      res.on('end',()=>{
        try{
          const data=JSON.parse(Buffer.concat(chunks))
          if(res.statusCode!==200)return reject(fault(/^[A-Z_]{2,48}$/.test(data.error)?data.error:'CLOUD_UNAVAILABLE',409))
          resolve(data)
        }catch{fail()}
      })
    })
    req.on('error',fail)
    req.end(payload)
  })
}
// Billing belongs to the service, enrollment to the exact host key. Never
// use the root activation code to refresh a different member of that service.
function memberOf(row,services){
  const matches=services?.filter(s=>s.seats.some(m=>m.fingerprint===row.fingerprint))||[]
  return matches.find(s=>s.active)||matches.find(s=>s.seats.some(m=>m.id===row.grant))||matches.at(-1)
}
function findGrant(row,ledger,group){
  if(group)return ledger.hosts.find(g=>g.shared&&g.id===group.id)
  return ledger.hosts.find(g=>!g.shared&&!g.detached&&(g.id===row.grant||g.fingerprint===row.fingerprint))
}
function checkOperator(owner,device){
  if(!device)return
  const row=owner.active(device)
  if(!row||row.role&&row.role!=='manager')throw fault('OWNER_REQUIRED',403)
}
class TreeBilling{
  constructor(owner,post){
    this.owner=owner
    this.post=(route,value={})=>(post||request)(owner.relay,owner.data.wallet,route,value)
    this.value=null;this.error='';this.next=0
    this.maxHosts=legacyOffer.maxHosts
  }
  proof(){
    return crypto.createHmac('sha256',Buffer.from(this.owner.data.seed,'base64url')).update('relay-tree-access-v1').digest('hex')
  }
  access(action,input={}){
    const {origin,ca}=this.owner.relay
    return postRelay(origin,'/relay/v1/tree',{action,proof:this.proof(),...input},ca)
  }
  async list(){
    const v=await this.access('list')
    if(!positive(v.maxHosts)||!Array.isArray(v.services)||v.services.some(s=>
       !Array.isArray(s?.seats)||!positive(s.maxHosts??v.maxHosts)||s.seats.length>(s.maxHosts??v.maxHosts))||
       new Set(v.services.map(s=>s.id)).size!==v.services.length)
      throw fault('SERVER_UPDATE_REQUIRED',409)
    const currency=v.currency??legacyOffer.currency
    const maxInitialPeriods=v.maxInitialPeriods??legacyOffer.maxInitialPeriods
    if(v.manual===true&&(!positive(v.priceCents)||currency!=='CNY'||!positive(maxInitialPeriods)||
       !Number.isSafeInteger(v.priceCents*maxInitialPeriods)||
       (v.currency===undefined&&v.priceCents!==legacyOffer.priceCents)))
      throw fault('SERVER_UPDATE_REQUIRED',409)
    this.maxHosts=v.maxHosts
    this.services=v.services
    this.manual=v.manual===true?{closed:v.closed,orders:v.orders||[],currency,priceCents:v.priceCents,maxInitialPeriods}:null
  }
  serviceSummary(){
    return (this.services||[]).map(s=>({
      id:s.id,expiresAt:s.expiresAt,active:s.active,plan:s.plan,pending:s.pending,maxHosts:s.maxHosts??this.maxHosts,
      ...(this.manual?{usedBytes:s.usedBytes,renewable:s.renewable}:{}),
      seats:s.seats.map(seat=>({id:seat.id,pending:seat.pending,
        host:this.owner.tree.hosts.find(h=>!h.removed&&h.fingerprint===seat.fingerprint)?.id||''}))
    }))
  }
  checkout({id,service,months,quote},device){
    return this.run(async()=>{
      const owner=this.owner
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      await this.list()
      if(!this.manual)throw fault('SALES_CLOSED',409)
      if(!positive(months)||typeof service!=='string')throw fault('INVALID_TARGET')
      const group=this.services.find(g=>g.id===service)
      const approved=quote===undefined?legacyOffer:quote
      if(approved?.priceCents!==this.manual.priceCents||approved.currency!==this.manual.currency||
         approved.maxHosts!==(group?.maxHosts??this.maxHosts)||approved.maxInitialPeriods!==this.manual.maxInitialPeriods)
        throw fault('QUOTE_CHANGED',409)
      if(months>this.manual.maxInitialPeriods)throw fault('INVALID_TARGET')
      const host=owner.tree.hosts.find(h=>!h.removed&&h.id===id)
      const pending=this.manual.orders.some(a=>a.months===months&&(service?a.service===service:host&&a.target===host.fingerprint))
      if(this.manual.closed&&!pending)throw fault('SALES_CLOSED',409)
      if(service){
        if(id!==''||!group||!pending&&!(group.renewable>=months))throw fault('RENEWAL_UNAVAILABLE',409)
      }else if(!host||memberOf(host,this.services)?.active||host.grant&&!host.treeRelay&&!this.services.some(g=>g.id===host.grant)){
        throw fault('HOST_ALREADY_CONFIGURED',409)
      }
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      const result=await this.access('checkout',{id:service,months,target:host?.fingerprint})
      if(!/^R[A-F0-9]{16}$/.test(result.id)||!/^[\w-]{43}$/.test(result.ticket))throw fault('INVALID_SERVER_RESPONSE',502)
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      return {host:owner.identity(),order:{id:result.id,ticket:result.ticket}}
    })
  }
  async manage(input,device){
    return this.run(async()=>{
      const owner=this.owner, {action,id,service,seat}=input
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      await this.list()
      const group=this.services.find(g=>g.id===service)
      const row=owner.tree.hosts.find(h=>h.id===id&&!h.removed)
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      if(action==='linkRelay'){
        if(!row||row.id!==owner.identity()||!row.grant||row.grant!==service)throw fault('HOST_CHANGED',409)
        const hash=digest('relay-service-v1\0'+this.proof())
        await this.access('link',{id:service,signature:owner.relay.treeSignature(service,hash)})
      }else if(action==='addRelayHost'){
        if(!group||!row)throw fault('INVALID_TARGET')
        await this.access('add',{id:group.id,target:row.fingerprint})
      }else if(action==='removeRelayHost'){
        const member=group?.seats.find(s=>s.id===seat)
        if(!member)throw fault('UNKNOWN_TARGET',409)
        await this.access('remove',{id:group.id,target:member.fingerprint,seat})
      }else throw fault('INVALID_ACTION')
      await this.list()
      await this.enrollSeat()
      owner.publish()
    })
  }
  async enrollSeat(){
    const owner=this.owner, local=owner.relay.config
    const me=owner.tree.hosts.find(h=>h.id===owner.identity()&&!h.removed)
    if(!me||!this.services)return
    const group=this.services.find(s=>s.active&&s.seats.some(m=>m.fingerprint===me.fingerprint))
    const seat=group?.seats.find(s=>s.fingerprint===me.fingerprint)
    // A grant on another provider or an unlinked legacy plan must never be
    // overwritten just because a local copy of the tree was merged.
    const last=owner.data.relaySeat
    const tracked=local&&(last===local.grantId||this.services.some(s=>s.id===local.grantId&&!s.seats.some(m=>m.id===s.id)))
    if(!seat){
      if(tracked&&!this.services.some(s=>s.seats.some(m=>m.id===local.grantId))){
        await owner.relay.detach(local.grantId)
        if(owner.data.relayDetached!==local.grantId)owner.edit(d=>{d.relayDetached=local.grantId})
        owner.publish()
      }
      return
    }
    if(local&&local.grantId!==seat.id&&!tracked&&local.expiresAt>owner.now())return
    if(local?.grantId===seat.id&&last!==seat.id){
      owner.edit(d=>{d.relaySeat=seat.id})
      owner.publish()
    }
    if(group.id===seat.id&&!group.treeIssued)return
    if(local?.grantId===seat.id&&(!local.enabled||local.expiresAt>=group.expiresAt))return
    const {key}=await this.access('key',{id:group.id,target:me.fingerprint})
    if(!/^dsrp_[a-f0-9]{16}\.[\w-]{43}$/.test(key)||key.slice(5,21)!==seat.id)throw fault('INVALID_SERVER_RESPONSE',502)
    if(owner.relay.config!==local||owner.describe().fingerprint!==me.fingerprint)throw fault('HOST_CHANGED',409)
    await owner.relay.change('enroll',key)
    owner.edit(d=>{d.relaySeat=seat.id;delete d.relayDetached})
    owner.publish()
    if(group.pending||seat.pending)await this.list()
  }
  summary(){
    const v=this.value,p=this.owner.data?.purchase
    const paid=!!p?.need&&v?.orders.some(o=>o.checkout===p.checkout)
    return {services:this.serviceSummary(),maxHosts:this.maxHosts,treeReady:!!this.services,known:!!this.manual||!!v,closed:this.manual?.closed??v?.closed,
      ...(this.manual?{manual:true,currency:this.manual.currency,priceCents:this.manual.priceCents,maxInitialPeriods:this.manual.maxInitialPeriods,
        applications:this.manual.orders.map(({id,service,months,status,target})=>({
        id,service,months,status,host:this.owner.tree.hosts.find(h=>!h.removed&&h.fingerprint===target)?.id||''
      }))}:{}),available:v?.available||0,slots:v?.slots,
      error:this.error||(v&&(!this.services||v.treeServices!==1)?'SERVER_UPDATE_REQUIRED':''),waiting:p?{count:p.need,ids:p.ids,paid:!!paid,url:paid?'':p.url}:null,
      orders:v?.orders.slice(-12).map(o=>({trade:o.trade,at:o.at,units:o.units.length}))||[],
      hosts:this.owner.tree.hosts.map(row=>{
        const member=memberOf(row,this.services)
        const g=v&&findGrant(row,v,member)
        const prior=row.grant&&!row.treeRelay&&!this.services?.some(s=>s.id===row.grant)
        const legacy=!!prior&&!g&&!member
        const linkable=!member&&prior&&row.id===this.owner.identity()&&row.grant||undefined
        return {id:row.id,legacy,service:member?.id,active:!!member?.active,linkable,count:g?.count||0,capacity:!this.services||v?.treeServices!==1||legacy||member&&!g||g&&!g.shared?0:g?.capacity??afdianMaxTerms,
          expiresAt:member?.expiresAt||g?.expiresAt||(prior?row.expiry:0),pending:!!g?.pending||!!member?.seats.find(s=>s.fingerprint===row.fingerprint)?.pending,next:g?.next}
      })}
  }
  cancel(){
    if(this.lock)throw fault('BUSY',409)
    this.owner.edit(d=>{delete d.purchase})
  }
  run(fn){
    // A reconnect can still be publishing its snapshot when the user buys.
    // Run the new action after it finishes and fetch a fresh quote under lock.
    if(this.lock){
      const retry=()=>this.run(fn)
      return this.lock.then(retry,retry)
    }
    this.error=''
    this.lock=Promise.resolve().then(fn).catch(e=>{
      this.error=/^[A-Z_]+$/.test(e.code)?e.code:'CLOUD_UNAVAILABLE'
      throw e
    }).finally(()=>{this.lock=null;this.next=this.owner.now()+(this.owner.data.purchase?15000:90000)})
    return this.lock
  }
  schedule(){
    const {data,relay}=this.owner
    if(!data||this.lock||this.owner.now()<this.next)return
    if(data.cloud||data.purchase)this.refresh().catch(()=>{})
    else if(data.relaySeat&&relay.config?.grantId===data.relaySeat&&!relay.config.detached){
      // A local-only tree still needs to receive withdrawals and seat changes.
      // Do not send a wallet, query orders or read/write a tree snapshot here.
      this.run(async()=>{await this.list();await this.enrollSeat()}).catch(()=>{})
    }
  }
  async state(trade){
    const p=this.owner.data.purchase
    const data=trade?await this.post('check',{trade}):await this.post('state',{requestId:p?.requestId})
    if(data.deviceTree!==1||!/^DSH-[a-f0-9]{32}$/.test(data.note)||!/^[a-f0-9]{32}$/.test(data.planId)||
      !Array.isArray(data.hosts)||!Array.isArray(data.orders))throw fault('SERVER_UPDATE_REQUIRED',409)
    this.value=data
    return data
  }
  async backup(){
    const owner=this.owner
    if(!owner.data.cloud)return
    const manual=this.manual&&this.services?.some(s=>s.active&&s.plan==='sponsor-basic')
    if(!manual&&!this.value?.orders.length)return
    const snapshot=data=>manual?this.access('backup',{snapshot:data}):this.post('tree',data)
    for(let i=0;i<3;i++){
      const {revision,blob}=await snapshot()
      if(blob&&owner.merge(blob))return
      try{await snapshot({revision,blob:owner.packet()});return}
      catch(e){if(e.code!=='TREE_CONFLICT'||i===2)throw e}
    }
  }
  async settle(){
    const owner=this.owner,p=owner.data.purchase
    let v=this.value
    if(p&&!v.closed){
      const paid=p.need&&v.orders.find(o=>o.checkout===p.checkout&&o.units.length===p.need)
      if(!p.shared&&!v.received&&v.treeServices===1)throw fault('LEGACY_CHECKOUT',409)
      if(v.received||!p.need||paid){
        if(!v.received){
          v=await this.post('allocate',{requestId:p.requestId,targets:p.targets,...(p.shared?{proof:this.proof()}:{}),...(paid?{checkout:paid.trade}:{})})
          this.value=v
        }
        if(p.shared)await this.list()
        owner.edit(d=>{delete d.purchase})
      }
    }
    const me=owner.tree.hosts.find(h=>h.id===owner.identity())
    const group=memberOf(me,this.services)
    const grant=findGrant(me,v,group),local=owner.relay.config
    if(!grant||grant.detached||grant.fingerprint&&grant.fingerprint!==me.fingerprint)return
    const replacing=local&&local.grantId!==grant.id
    if(replacing&&local.grantId!==owner.data.relayDetached&&local.grantId!==owner.data.relaySeat&&local.expiresAt>owner.now())return
    const first=(grant.pending||(!local||replacing)&&grant.expiresAt>owner.now())&&grant.fingerprint===me.fingerprint&&!v.closed
    const stale=local?.enabled&&grant.expiresAt>local.expiresAt&&grant.expiresAt>owner.now()
    if(!first&&!stale)return
    const {key}=await this.post('key',{id:grant.id,...(grant.shared?{proof:this.proof()}:{})})
    if(!/^dsrp_[a-f0-9]{16}\.[\w-]{43}$/.test(key)||key.slice(5,21)!==grant.id)throw fault('INVALID_SERVER_RESPONSE',502)
    if(owner.relay.config!==local||owner.describe().fingerprint!==me.fingerprint)throw fault('HOST_CHANGED',409)
    await owner.relay.change('enroll',key)
    if(grant.shared)owner.edit(d=>{d.relaySeat=grant.id;delete d.relayDetached})
    owner.publish()
    await this.state()
  }
  refresh(trade){
    if(this.lock&&!trade)return this.lock
    return this.run(async()=>{
      this.owner.publish()
      // Existing services also work on brokers which do not offer new sales.
      try{await this.list()}catch(e){this.services=null;this.manual=null;if(e.code!=='NOT_FOUND'&&e.code!=='ENROLLMENT_REJECTED')throw e}
      await this.enrollSeat()
      if(this.manual&&!trade){
        this.value=null
        await this.backup()
        return
      }
      try{await this.state(trade)}catch(e){
        if(this.services&&!trade&&!this.owner.data.purchase&&e.code==='NOT_FOUND'){this.value=null;return}
        throw e
      }
      const purchase=this.owner.data.purchase
      await this.settle()
      if(purchase&&!this.owner.data.purchase&&this.services)await this.list()
      if(this.services)await this.enrollSeat()
      await this.backup()
    })
  }
  buy(items,expected,device){
    const owner=this.owner
    return this.run(async()=>{
      checkOperator(owner,device)
      if(owner.data.purchase)throw fault('PURCHASE_PENDING',409)
      if(!Array.isArray(items)||!items.length||items.length>48||new Set(items.map(i=>i.id)).size!==items.length)throw fault('INVALID_TARGET')
      const v=await this.state()
      if(v.closed)throw fault('SALES_CLOSED',409)
      if(v.treeServices!==1)throw fault('SERVER_UPDATE_REQUIRED',409)
      await this.list()
      if(this.manual)throw fault('SALES_CLOSED',409)
      if(v.hosts.some(g=>g.shared&&!this.services.some(s=>s.id===g.id)))throw fault('TREE_MISMATCH',409)
      if(items.length>this.maxHosts)throw fault('TREE_HOST_LIMIT',409)
      if(items.some(i=>i.count!==items[0].count))throw fault('SHARED_TERM_REQUIRED',409)
      const total=items[0].count
      const targets=items.map(({id,count,service})=>{
        const row=owner.tree.hosts.find(h=>h.id===id)
        if(!row||row.removed)throw fault('INVALID_TARGET')
        const group=memberOf(row,this.services)
        const g=findGrant(row,v,group)
        if(service!==undefined&&service!==(group?.id||''))throw fault('QUOTE_CHANGED',409)
        if(group&&!g)throw fault('HOST_ALREADY_CONFIGURED',409)
        if(row.grant&&!g&&!row.treeRelay&&!this.services.some(s=>s.id===row.grant))throw fault('OLD_PLAN',409)
        if(group?.seats.some(m=>this.services.some(s=>s!==group&&s.active&&s.seats.some(x=>x.fingerprint===m.fingerprint))))throw fault('HOST_ALREADY_CONFIGURED',409)
        if(!Number.isInteger(count)||count<1||count>(g?.capacity??afdianMaxTerms))throw fault('TERM_LIMIT',409)
        if(g&&items.length>1)throw fault('SHARED_TERM_REQUIRED',409)
        if(g?.shared&&!this.services.some(s=>s.id===g.id))throw fault('TREE_MISMATCH',409)
        if(g&&!g.shared)throw fault('LINK_TREE_FIRST',409)
        return g?{id:g.id,count}:{name:'资格 · '+crypto.randomBytes(6).toString('hex'),count,fingerprint:row.fingerprint}
      })
      const target=targets[0]
      if(!target.id)target.seats=targets.slice(1).map(item=>item.fingerprint)
      const prior=target.id&&v.hosts.find(g=>g.id===target.id)
      if(!prior?.count&&v.slots<1)throw fault('PILOT_FULL',409)
      const need=Math.max(0,total-v.available)
      if(need!==expected||need>afdianMaxTerms)throw fault('QUOTE_CHANGED',409)
      checkOperator(owner,device)
      const requestId=crypto.randomBytes(24).toString('base64url'),checkout=digest(requestId).slice(0,16)
      const url=need?'https://ifdian.net/order/create?'+new URLSearchParams({plan_id:v.planId,product_type:'0',remark:v.note+'-'+checkout,month:String(need)}):''
      owner.edit(d=>{
        d.purchase={shared:true,need,url,targets:[target],ids:items.map(r=>r.id),requestId,checkout}
      })
      await this.settle()
      if(!owner.data.purchase){await this.list();await this.enrollSeat()}
      await this.backup()
    })
  }
}
module.exports={TreeBilling}
