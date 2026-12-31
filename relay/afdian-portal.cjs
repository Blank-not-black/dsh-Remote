'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {fault}=require('./registry.cjs')
const {createAfdianApi}=require('./afdian-api.cjs')
const {AfdianOrders,tradeNumber,ownerFor}=require('./afdian-orders.cjs')
const {createTreeBackup}=require('./tree-backup.cjs')
const prefix='/sponsor/afdian/'
const webhook='/sponsor/api/afdian/webhook'
const safeHeaders={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  'cross-origin-resource-policy':'same-origin','x-frame-options':'DENY'}
const respond=(res,status,data,type='application/json; charset=utf-8')=>{
  res.writeHead(status,{...safeHeaders,'content-type':type})
  res.end(Buffer.isBuffer(data)?data:JSON.stringify(data))
}
async function body(req,max){
  const chunks=[]
  let bytes=0
  for await(const b of req){
    if((bytes+=b.length)>max)throw fault('TOO_LARGE',413)
    chunks.push(b)
  }
  try{
    const value=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(value&&typeof value==='object'&&!Array.isArray(value))return value
  }catch{}
  throw fault('BAD_REQUEST')
}
function fromEnv(env){
  if(env.DSH_AFDIAN_ENABLED!=='1')return null
  return {userId:env.DSH_AFDIAN_USER_ID,token:env.DSH_AFDIAN_TOKEN,planId:env.DSH_AFDIAN_PLAN_ID,
    get closed(){return env.DSH_AFDIAN_CLOSED!=='0'||!!env.DSH_AFDIAN_OPEN_FILE&&!fs.existsSync(env.DSH_AFDIAN_OPEN_FILE)},
    contact:env.DSH_RELAY_SPONSOR_CONTACT_EMAIL,
    trustProxy:env.DSH_RELAY_TRUST_PROXY==='1'||env.DSH_AFDIAN_TRUST_PROXY==='1',reconcileMs:120000}
}
function createAfdianPortal({registry,origin,settings,onRenew}){
  const api=settings.api||createAfdianApi(settings)
  const backup=createTreeBackup(registry.file)
  const orders=new AfdianOrders({registry,planId:settings.planId,onRenew})
  Object.defineProperty(orders,'closed',{get:()=>settings.closed!==false})
  const assets=new Map([['','index.html','text/html; charset=utf-8'],['app.js','app.js','text/javascript; charset=utf-8'],
    ['style.css','style.css','text/css; charset=utf-8'],['icon.png','icon.png','image/png']].map(([key,file,type])=>
    [prefix+key,[fs.readFileSync(path.join(__dirname,'afdian',file)),type]]))
  let metrics={verified:0,duplicates:0,review:0,callbacks:0,failures:0}
  const pending=new Map(),rates=new Map()
  let period=0,lookups=0,batch=false
  const throttle=(req,remote)=>{
    const now=Date.now()
    if(now-period>=60000){period=now;rates.clear();lookups=0}
    const ip=(settings.trustProxy?req.headers['x-real-ip']:null)||req.socket.remoteAddress
    const count=(rates.get(ip)||0)+1
    if(count>120 || rates.size>4096 || (remote && ++lookups>50))throw fault('RATE_LIMIT',429)
    rates.set(ip,count)
  }
  async function lookup(n){
    if(!tradeNumber(n))throw fault('INVALID_ORDER')
    if(!pending.has(n)){
      if(pending.size>=6)throw fault('RATE_LIMIT',429)
      pending.set(n,api.getOrder(n).finally(()=>pending.delete(n)))
    }
    return pending.get(n)
  }
  function record(order,n,secret){
    try{
      if(orders.record(order,n,secret))metrics.verified++
      else metrics.duplicates++
    }catch(e){
      if(e.code!=='ORDER_REVIEW')throw e
      metrics.review++
      if(secret)throw e
    }
  }
  // Overlap recent pages. Older missed notifications can also be recovered by a seller-side order query.
  async function reconcile(){
    if(batch)return
    batch=true
    try{
      const known=new Set(registry.read().afdian?.orders?.map(o=>o.trade))
      for(let page=1;page<=3;page++){
        const list=await api.listOrders(page)
        for(const order of list){
          if(order.plan_id===settings.planId&&!known.has(order.out_trade_no))record(order,order.out_trade_no)
        }
        if(list.length<20)break
      }
    }catch{metrics.failures++}finally{batch=false}
  }
  const timer=settings.reconcileMs?setInterval(reconcile,Math.max(60000,settings.reconcileMs)):null
  timer?.unref()
  const contact=/^[\w.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(settings.contact||'')?settings.contact:''
  async function handle(req,res){
    const route=req.url.split('?')[0]
    if(route===prefix.slice(0,-1)){res.writeHead(303,{...safeHeaders,location:prefix});res.end();return true}
    if(!route.startsWith(prefix)&&route!==webhook)return false
    try{
      if(req.method==='GET'&&assets.has(route)){
        respond(res,200,...assets.get(route))
        return true
      }
      if(req.method!=='POST')throw fault('NOT_FOUND',404)
      if(route===webhook){
        throttle(req,true)
        const msg=await body(req,65536)
        metrics.callbacks++
        const number=msg.data?.order?.out_trade_no
        if(msg.data?.type!=='order'||!tradeNumber(number))throw fault('BAD_NOTIFICATION')
        // Webhook is untrusted. A test or a different creator's number can never grant service.
        const verified=await lookup(number)
        if(verified)record(verified,number)
        respond(res,200,{ec:200,em:'ok'})
        return true
      }
      if(req.headers.origin&&req.headers.origin!==origin)throw fault('FORBIDDEN',403)
      if(!/^application\/json\b/i.test(req.headers['content-type']||''))throw fault('BAD_REQUEST')
      throttle(req,route===prefix+'check')
      const secret=/^Bearer (dsw_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization||'')?.[1]
      if(!secret)throw fault('INVALID_WALLET',401)
      const input=await body(req,route===prefix+'tree'?197000:16384)
      const view=()=>({...orders.view(secret,input.requestId),contact,planId:settings.planId,deviceTree:1,treeServices:1})
      switch(route.slice(prefix.length)){
        case 'tree':{
          const owner=ownerFor(secret)
          if(!registry.read().afdian?.orders?.some(o=>o.owner===owner))throw fault('NO_ORDER',403)
          respond(res,200,Object.keys(input).length?backup.write(owner,input):backup.read(owner))
          break
        }
        case 'state':respond(res,200,view());break
        case 'check':{
          const verified=await lookup(input.trade)
          if(!verified)throw fault('ORDER_REVIEW',409)
          record(verified,input.trade,secret)
          respond(res,200,view())
          break
        }
        case 'allocate':
          if(!input.proof)throw fault('TREE_PROOF_REQUIRED',403)
          orders.allocate(secret,input);respond(res,200,view());break
        case 'key':respond(res,200,orders.key(secret,input.id,input.proof));break
        case 'cancel':orders.release(secret,input.id);respond(res,200,view());break
        default:throw fault('NOT_FOUND',404)
      }
    }catch(e){
      const handled=Number.isInteger(e.status)&&e.status>=400&&e.status<=599&&/^[A-Z_]+$/.test(e.code)
      if(!handled)metrics.failures++
      if(!res.headersSent)respond(res,handled?e.status:503,{ec:500,error:handled?e.code:'CHECK_UNAVAILABLE'})
    }
    return true
  }
  return {handle,orders,reconcile,stats:()=>({...metrics}),close(){clearInterval(timer)}}
}
module.exports={fromEnv,createAfdianPortal}
