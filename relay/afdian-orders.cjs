'use strict'
// Entitlements are part of the broker registry. Every mutation uses its single writer and atomic rename.
const crypto = require('node:crypto')
const { digest, fault, live, occupiedSlots, issueInState } = require('./registry.cjs')
const TERM = 31 * 86400000, PRICE = 888, PLAN = 'afdian-31'
const tradeNumber = s => typeof s === 'string' && /^\d{12,64}$/.test(s)
const validName = s => typeof s === 'string' && s.trim() && s.length <= 36 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)
function ownerFor(secret) {
  if (typeof secret !== 'string' || !/^dsw_[A-Za-z0-9_-]{43}$/.test(secret)) throw fault('INVALID_WALLET',401)
  return digest('dsh-afdian-wallet-v1\0' + secret).slice(0,32)
}
// A note only routes a payment. It cannot authenticate a read or retrieve an activation key.
function activation(secret, id) {
  const raw = crypto.createHmac('sha256',secret).update('dsh-afdian-host-v1\0'+id).digest('base64url')
  return 'dsrp_'+id+'.'+raw
}
function parseOrder(raw, expected, planId) {
  if (!tradeNumber(expected) || raw?.out_trade_no !== expected || raw.status !== 2 ||
      !/^[a-f0-9]{32}$/i.test(planId) || raw.plan_id !== planId ||
      typeof raw.user_id !== 'string' || !/^[a-zA-Z0-9_-]{12,80}$/.test(raw.user_id) ||
      raw.product_type !== 0 || raw.redeem_id || (raw.discount && !/^0(?:\.0{1,2})?$/.test(raw.discount)) ||
      !Number.isSafeInteger(raw.month) || raw.month < 1 || raw.month > 120 ||
      typeof raw.total_amount !== 'string' || raw.total_amount !== (raw.month*PRICE/100).toFixed(2)) throw fault('ORDER_REVIEW',409)
  const match = /^DSH-([0-9a-f]{32})(?:-([0-9a-f]{16}))?$/.exec(typeof raw.remark === 'string' ? raw.remark.trim() : '')
  if (!match) throw fault('ORDER_REVIEW',409)
  return { trade:expected, owner:match[1], ...(match[2]?{checkout:match[2]}:{}), payer:digest('afdian-payer\0'+raw.user_id), count:raw.month, planId }
}
function getBook(state) {
  const book=state.afdian || {version:1,orders:[],receipts:[]}
  if(book.version!==1 || !Array.isArray(book.orders) || !Array.isArray(book.receipts))throw fault('INVALID_AFDIAN_STATE',503)
  return book
}
function units(book,owner) { return book.orders.filter(o=>o.owner===owner).flatMap(o=>o.units) }
function grantFor(state,owner,id) {
  const grant=state.grants.find(g=>g.plan===PLAN && g.afdianOwner===owner && g.id===id && !g.revokedAt)
  if(!grant)throw fault('UNKNOWN_TARGET',409)
  return grant
}
function snapshot(state,secret,now,closed,requestId) {
  const owner=ownerFor(secret),book=getBook(state),mine=book.orders.filter(o=>o.owner===owner)
  const all=units(book,owner)
  const hosts=state.grants.filter(g=>g.plan===PLAN && g.afdianOwner===owner && !g.revokedAt).map(g=>{
    const pending=!g.publicKey
    const count=pending?g.afdianPending.length:g.afdianEnds.filter(t=>t>now).length
    return {id:g.id,name:g.label,pending,count,expiresAt:pending?null:g.expiresAt,capacity:closed?0:3-count,
      ...(g.treeFingerprint?{fingerprint:g.treeFingerprint}:{}),
      next:count===3&&!pending?g.afdianEnds.find(t=>t>now):null}
  })
  return {note:'DSH-'+owner,now,closed,hosts,available:all.filter(u=>u.status==='available').length,
    received:!!requestId&&book.receipts.some(r=>r.owner===owner&&r.requestId===requestId),
    slots:Math.max(0,state.maxUsers-occupiedSlots(state,now)),
    orders:mine.map(o=>({trade:o.trade,at:o.at,...(o.checkout?{checkout:o.checkout}:{}),units:o.units.map(u=>({id:u.id,status:u.status,hostId:u.hostId,paid:PRICE}))}))}
}
class AfdianOrders {
  constructor({registry,planId,closed=false,now=Date.now,onRenew=()=>{}}) {
    if(typeof planId!=='string'||!/^[a-f0-9]{32}$/i.test(planId))throw fault('INVALID_PLAN_ID')
    Object.assign(this,{registry,planId,closed,now,onRenew})
  }
  // Called exclusively with a record returned by query-order, never the notification body.
  record(verified,expected,secret) {
    const row=parseOrder(verified,expected,this.planId)
    if(secret!==undefined && row.owner!==ownerFor(secret))throw fault('ORDER_REVIEW',409)
    const now=this.now()
    return this.registry.change(state=>{
      const book=state.afdian=getBook(state)
      const found=book.orders.find(o=>o.trade===row.trade)
      if(found){
        if(Object.keys(row).some(k=>found[k]!==row[k]))throw fault('ORDER_REVIEW',409)
        return false
      }
      if(book.orders.some(o=>o.owner===row.owner && o.payer!==row.payer))throw fault('ORDER_REVIEW',409)
      const slots=Array.from({length:row.count},(_,i)=>({id:row.trade+'-'+(i+1),status:'available'}))
      book.orders.push({...row,at:now,units:slots})
      return true
    })
  }
  view(secret,requestId){return snapshot(this.registry.read(),secret,this.now(),this.closed,requestId)}
  key(secret,id){
    const g=grantFor(this.registry.read(),ownerFor(secret),id)
    if(g.publicKey ? !live(g,this.now()) : (this.closed || !g.afdianPending?.length))throw fault('ACTIVATION_UNAVAILABLE',409)
    const key=activation(secret,id)
    if(digest(key)!==g.codeHash)throw fault('KEY_CHANGED',409)
    return {key}
  }
  allocate(secret,{requestId,targets,checkout}) {
    const owner=ownerFor(secret)
    if(!Array.isArray(targets)||!targets.length||targets.length>120||typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{16,64}$/.test(requestId))throw fault('INVALID_ALLOCATION')
    const signature=digest(JSON.stringify(checkout===undefined?targets:[targets,checkout]))
    const result=this.registry.change(state=>{
      const now=this.now(),book=getBook(state)
      const prior=book.receipts.find(r=>r.owner===owner&&r.requestId===requestId)
      if(prior){
        if(prior.signature!==signature)throw fault('REQUEST_CONFLICT',409)
        return []
      }
      if(this.closed)throw fault('SALES_CLOSED',409)
      let available=units(book,owner).filter(u=>u.status==='available')
      // A new purchase can only use the payment carrying its own checkout tag
      // and the previously quoted balance, even if another host pays at once.
      if(checkout!==undefined){
        const tag=digest(requestId).slice(0,16)
        const paid=book.orders.find(o=>o.owner===owner&&o.checkout===tag&&o.trade===checkout)
        if(!paid||paid.units.some(u=>u.status!=='available'))throw fault('QUOTE_CHANGED',409)
        available=[...paid.units,...available.filter(u=>!paid.units.includes(u))]
      }
      const changed=[],seen=new Set()
      for(const item of targets){
        if(!item || !Number.isInteger(item.count)||item.count<1||item.count>3)throw fault('TERM_LIMIT',409)
        if(available.length<item.count)throw fault('INSUFFICIENT_TERMS',409)
        let g
        if(item.id==null){
          if(!validName(item.name))throw fault('INVALID_HOST_NAME')
          if(item.fingerprint!==undefined){
            if(typeof item.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(item.fingerprint))throw fault('INVALID_TARGET')
            if(state.grants.some(h=>!h.revokedAt && (h.treeFingerprint===item.fingerprint&&h.afdianOwner===owner ||
              h.publicKey&&digest(h.publicKey)===item.fingerprint&&live(h,now))))throw fault('HOST_ALREADY_CONFIGURED',409)
          }
          if(state.grants.some(h=>h.afdianOwner===owner&&!h.revokedAt&&h.label===item.name.trim()))throw fault('DUPLICATE_NAME',409)
          if(occupiedSlots(state,now)>=state.maxUsers)throw fault('PILOT_FULL',409)
          g=issueInState(state,{label:item.name.trim(),plan:PLAN,expiresAt:0,now}).grant
          Object.assign(g,{afdianOwner:owner,afdianPending:[],afdianEnds:[],codeHash:digest(activation(secret,g.id))})
          if(item.fingerprint)g.treeFingerprint=item.fingerprint
        }else{
          g=grantFor(state,owner,item.id)
          if(g.publicKey && state.grants.some(other=>other.id!==g.id&&other.publicKey===g.publicKey&&live(other,now)))throw fault('HOST_ALREADY_CONFIGURED',409)
          if(g.publicKey && !live(g,now) && occupiedSlots(state,now)>=state.maxUsers)throw fault('PILOT_FULL',409)
        }
        if(seen.has(g.id))throw fault('DUPLICATE_TARGET',409)
        seen.add(g.id)
        const open=g.publicKey?g.afdianEnds.filter(t=>t>now).length:g.afdianPending.length
        if(open+item.count>3)throw fault('TERM_LIMIT',409)
        for(const u of available.splice(0,item.count)){
          u.hostId=g.id
          if(!g.publicKey){u.status='pending';g.afdianPending.push(u.id)}
          else{
            u.status='bound'; u.start=Math.max(g.expiresAt,now);u.end=u.start+TERM
            g.expiresAt=u.end;g.afdianEnds.push(u.end)
          }
        }
        if(g.publicKey)changed.push(g.id)
      }
      book.receipts.push({owner,requestId,signature,at:now})
      return changed
    })
    for(const id of result)this.onRenew(id)
    return this.view(secret)
  }
  release(secret,id){
    const owner=ownerFor(secret)
    this.registry.change(state=>{
      const g=grantFor(state,owner,id)
      if(g.publicKey)throw fault('ALREADY_BOUND',409)
      for(const unit of units(getBook(state),owner).filter(u=>u.hostId===id&&u.status==='pending')){
        unit.status='available';delete unit.hostId
      }
      g.revokedAt=this.now();g.afdianPending=[];g.codeHash=''
    })
    return this.view(secret)
  }
}
// Operator-only ledger, never exposed as a public HTTP endpoint. External refunds are manual.
function settleRefund(registry,trade,numbers,action,now=Date.now()){
  if(!tradeNumber(trade)||!Array.isArray(numbers)||!numbers.length||new Set(numbers).size!==numbers.length||
      numbers.some(i=>!Number.isInteger(i)||i<1)||!['hold','cancel','paid'].includes(action))throw fault('INVALID_REFUND')
  return registry.change(state=>{
    const order=getBook(state).orders.find(r=>r.trade===trade)
    for(const i of numbers){
      const u=order?.units[i-1]
      if(!u)throw fault('INVALID_UNIT',409)
      if(action==='hold'){
        if(u.status==='pending'){
          const g=grantFor(state,order.owner,u.hostId)
          if(g.publicKey)throw fault('ALREADY_BOUND',409)
          g.afdianPending=g.afdianPending.filter(id=>id!==u.id)
          if(!g.afdianPending.length){g.revokedAt=now;g.codeHash=''}
          delete u.hostId
        }else if(u.status!=='available')throw fault('NOT_REFUNDABLE',409)
        u.status='held'
      }else{
        if(u.status!=='held')throw fault('NOT_HELD',409)
        u.status=action==='paid'?'refunded':'available'
      }
      u.updatedAt=now
    }
    return {action,count:numbers.length,cents:PRICE*numbers.length}
  })
}
module.exports={ AfdianOrders, settleRefund, parseOrder, tradeNumber, ownerFor, TERM, PRICE, PLAN }
