'use strict'
const crypto=require('node:crypto')
const https=require('node:https')
const {fault,digest}=require('./registry.cjs')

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
function findGrant(row,ledger){
  return ledger.hosts.find(g=>g.id===row.grant||g.fingerprint===row.fingerprint)
}
class TreeBilling{
  constructor(owner,post){
    this.owner=owner
    this.post=(route,value={})=>(post||request)(owner.relay,owner.data.wallet,route,value)
    this.value=null;this.error='';this.next=0
  }
  summary(){
    const v=this.value,p=this.owner.data?.purchase
    const paid=!!p?.need&&v?.orders.some(o=>o.checkout===p.checkout)
    return {known:!!v,closed:v?.closed,available:v?.available||0,slots:v?.slots,
      error:this.error,waiting:p?{count:p.need,ids:p.ids,paid:!!paid,url:paid?'':p.url}:null,
      orders:v?.orders.slice(-12).map(o=>({trade:o.trade,at:o.at,units:o.units.length}))||[],
      hosts:this.owner.tree.hosts.map(row=>{
        const g=v&&findGrant(row,v)
        const legacy=!!row.grant&&!g
        return {id:row.id,legacy,count:g?.count||0,capacity:legacy?0:g?.capacity??3,
          expiresAt:g?.expiresAt||row.expiry,pending:!!g?.pending,next:g?.next}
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
    if(this.owner.data?.cloud&&!this.lock&&this.owner.now()>=this.next)this.refresh().catch(()=>{})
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
    if(!owner.data.cloud||!this.value.orders.length)return
    for(let i=0;i<3;i++){
      const {revision,blob}=await this.post('tree')
      if(blob&&owner.merge(blob))return
      try{await this.post('tree',{revision,blob:owner.packet()});return}
      catch(e){if(e.code!=='TREE_CONFLICT'||i===2)throw e}
    }
  }
  async settle(){
    const owner=this.owner,p=owner.data.purchase
    let v=this.value
    if(p&&!v.closed){
      const paid=p.need&&v.orders.find(o=>o.checkout===p.checkout&&o.units.length===p.need)
      if(v.received||!p.need||paid){
        if(!v.received){
          v=await this.post('allocate',{requestId:p.requestId,targets:p.targets,...(paid?{checkout:paid.trade}:{})})
          this.value=v
        }
        owner.edit(d=>{delete d.purchase})
      }
    }
    const me=owner.tree.hosts.find(h=>h.id===owner.identity())
    const grant=findGrant(me,v),local=owner.relay.config
    if(!grant||(local&&local.grantId!==grant.id)||grant.fingerprint&&grant.fingerprint!==me.fingerprint)return
    const first=(grant.pending||!local&&grant.expiresAt>owner.now())&&grant.fingerprint===me.fingerprint&&!v.closed
    const stale=local?.enabled&&grant.expiresAt>local.expiresAt&&grant.expiresAt>owner.now()
    if(!first&&!stale)return
    const {key}=await this.post('key',{id:grant.id})
    if(!/^dsrp_[a-f0-9]{16}\.[\w-]{43}$/.test(key)||key.slice(5,21)!==grant.id)throw fault('INVALID_SERVER_RESPONSE',502)
    if(owner.relay.config!==local||owner.describe().fingerprint!==me.fingerprint)throw fault('HOST_CHANGED',409)
    await owner.relay.change('enroll',key)
    owner.publish()
    await this.state()
  }
  refresh(trade){
    if(this.lock&&!trade)return this.lock
    return this.run(async()=>{
      this.owner.publish()
      await this.state(trade)
      await this.settle()
      await this.backup()
    })
  }
  buy(items,expected,device){
    const owner=this.owner
    return this.run(async()=>{
      if(device&&!owner.active(device))throw fault('OWNER_REQUIRED',403)
      if(owner.data.purchase)throw fault('PURCHASE_PENDING',409)
      if(!Array.isArray(items)||!items.length||items.length>48||new Set(items.map(i=>i.id)).size!==items.length)throw fault('INVALID_TARGET')
      const v=await this.state()
      if(v.closed)throw fault('SALES_CLOSED',409)
      let total=0,slots=0
      const targets=items.map(({id,count})=>{
        const row=owner.tree.hosts.find(h=>h.id===id)
        if(!row)throw fault('INVALID_TARGET')
        if(row.id!==owner.identity()&&row.cloud===false)throw fault('TARGET_OFFLINE_ONLY',409)
        const g=findGrant(row,v)
        if(row.grant&&!g)throw fault('OLD_PLAN',409)
        if(!Number.isInteger(count)||count<1||count>(g?.capacity??3))throw fault('TERM_LIMIT',409)
        if(!g||(!g.pending&&!g.count))slots++
        total+=count
        return g?{id:g.id,count}:{name:'主机 · '+row.id.slice(-10),count,fingerprint:row.fingerprint}
      })
      if(slots>v.slots)throw fault('PILOT_FULL',409)
      const need=Math.max(0,total-v.available)
      if(need!==expected||need>3)throw fault('QUOTE_CHANGED',409)
      if(device&&!owner.active(device))throw fault('OWNER_REQUIRED',403)
      const requestId=crypto.randomBytes(24).toString('base64url'),checkout=digest(requestId).slice(0,16)
      const url=need?'https://ifdian.net/order/create?'+new URLSearchParams({plan_id:v.planId,product_type:'0',remark:v.note+'-'+checkout,month:String(need)}):''
      owner.edit(d=>{
        d.cloud=true
        d.purchase={need,url,targets,ids:items.map(r=>r.id),requestId,checkout}
      })
      await this.settle()
      await this.backup()
    })
  }
}
module.exports={TreeBilling}
