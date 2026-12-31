'use strict'
// One owner per gateway profile. Only physical, locally managed hosts hold the
// account seed. No relay private key, Web session, LAN token or password is synced.
const fs=require('node:fs')
const crypto=require('node:crypto')
const path=require('node:path')
const {digest,fault}=require('./registry.cjs')
const {TreeBilling}=require('./tree-billing.cjs')
const random=n=>crypto.randomBytes(n).toString('base64url')
const un64=s=>Buffer.from(s,'base64url')
const idOK=s=>typeof s==='string' && /^[0-9a-f]{32}$/.test(s)
const roles=['manager','personal','limited']
const label=s=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,26):''
function check(ok,code='INVALID_TREE'){
  if(!ok)throw fault(code,code==='OWNER_REQUIRED'?403:409)
}
function equal(a,b){
  return typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)))
}
function mac(seed,domain,...args){
  return crypto.createHmac('sha256',un64(seed)).update(JSON.stringify(['remote-tree-v1',domain,...args])).digest()
}
function seal(key,value,domain){
  const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(Buffer.from(domain))
  const body=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()])
  return Buffer.concat([nonce,cipher.getAuthTag(),body]).toString('base64url')
}
function open(key,raw,domain){
  try{
    if(typeof raw!=='string'||raw.length>262144||!/^[\w-]+$/.test(raw))throw Error()
    const bytes=un64(raw),cipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
    cipher.setAAD(Buffer.from(domain))
    cipher.setAuthTag(bytes.subarray(12,28))
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8'))
  }catch{throw fault('INVALID_TREE',409)}
}
function freshPair(){
  const pair=crypto.createECDH('prime256v1')
  pair.generateKeys()
  return pair
}
function sessionKey(pair,other,nonce,usage){
  try{
    const shared=pair.computeSecret(un64(other))
    return Buffer.from(crypto.hkdfSync('sha256',shared,Buffer.from(nonce),Buffer.from(usage),32))
  }catch{throw fault('OWNER_REQUIRED',403)}
}
function atomic(file,value){
  const tmp=file+'.'+random(10)+'.tmp'
  try{
    const fd=fs.openSync(tmp,'wx',0o600)
    try{fs.writeFileSync(fd,value);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    fs.renameSync(tmp,file)
  }finally{try{fs.unlinkSync(tmp)}catch{}}
}
function normalizedRoutes(values){
  const urls=new Set()
  for(const text of values){
    try{
      const u=new URL(text)
      if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.hash||u.search||
        u.origin.length>250||['127.0.0.1','localhost','[::1]','0.0.0.0'].includes(u.hostname))continue
      urls.add(u.origin)
    }catch{}
  }
  return [...urls].slice(0,12)
}
function assertTree(t){
  check(t?.version===1&&idOK(t.account))
  // Controllers do not consume host slots. Bound snapshots by serialized bytes
  // (including tombstones), independently of the number of phones in a plan.
  check(Buffer.byteLength(JSON.stringify(t))<138000,'TREE_FULL')
  if(t.name!==undefined||t.nameSeq!==undefined)
    check(!!t.name&&label(t.name)===t.name&&Number.isSafeInteger(t.nameSeq)&&t.nameSeq>=1)
  for(const key of ['hosts','devices']){
    check(Array.isArray(t[key])&&(key!=='hosts'||t.hosts.length<=48)&&new Set(t[key].map(x=>x.id)).size===t[key].length)
    for(const r of t[key]){
      check(idOK(r.id)&&label(r.name)===r.name&&!!r.name&&Number.isSafeInteger(r.seq)&&r.seq>=1)
      check(r.nameSeq===undefined||Number.isSafeInteger(r.nameSeq)&&r.nameSeq>=1)
      if(key==='hosts')check((r.autoName===undefined||typeof r.autoName==='boolean')&&
        Array.isArray(r.urls)&&JSON.stringify(normalizedRoutes(r.urls))===JSON.stringify(r.urls)&&
        /^[0-9a-f]{64}$/.test(r.fingerprint))
      else {
        check(typeof r.pub==='string'&&digest(r.pub).slice(0,32)===r.id&&
          (r.defaultManager===undefined||typeof r.defaultManager==='boolean')&&
          (r.role===undefined||roles.includes(r.role))&&(r.role!=='limited'||idOK(r.scope)))
        if(r.roleHistory&&!r.removed)normalizeRole(r)
      }
    }
  }
}
// One counter per writing computer. Only the current, concurrent choices need
// to travel with the encrypted snapshot. A write replaces all choices it saw,
// but keeps their counters so a late packet cannot bring them back.
const canonical=x=>JSON.stringify(x)
const stamp=x=>digest(canonical(x)).slice(0,32)
function choice(by,role,scope,automatic){
  return {by,role,...(role==='limited'?{scope}:{}),...(automatic?{automatic:true}:{})}
}
function firstPhoneFlags(a,b){
  return {...(a.proposed||b.proposed?{proposed:true}:{}),...(a.dismissed||b.dismissed?{dismissed:true}:{})}
}
function historyOf(row){
  if(row.roleHistory)return row.roleHistory
  // A v1 row has no author. Distinct restrictions must remain distinguishable
  // even when disconnected older computers assigned the same sequence.
  const role=row.role||'legacy'
  const by=stamp(['v1',role,row.scope,!!row.defaultManager])
  return {clock:{[by]:row.seq},heads:[choice(by,role,row.scope,row.defaultManager)],
    ...(row.defaultManager?{proposed:true}:{})}
}
function joinHistory(a,b){
  const writers=[...new Set([...Object.keys(a.clock),...Object.keys(b.clock)])].sort()
  const clock=Object.fromEntries(writers.map(by=>[by,Math.max(a.clock[by]||0,b.clock[by]||0)]))
  const live=new Map()
  for(const [left,right] of [[a,b],[b,a]]){
    const concurrent=new Set(right.heads.map(h=>h.by))
    for(const h of left.heads){
      const seq=left.clock[h.by],seen=right.clock[h.by]||0
      if(seq>seen||seq===seen&&concurrent.has(h.by))live.set(canonical(h),h)
    }
  }
  check(live.size>0)
  return {clock,heads:[...live.keys()].sort().map(k=>live.get(k)),...firstPhoneFlags(a,b)}
}
function roleChoices(history){
  const written=history.heads.filter(h=>h.role!=='legacy')
  const manual=written.filter(h=>!h.automatic)
  if(!manual.length&&history.dismissed)return [{role:'personal'}]
  const distinct=new Map()
  for(const {role,scope} of manual.length?manual:written){
    const item=role==='limited'?{role,scope}:{role}
    distinct.set(canonical(item),item)
  }
  return [...distinct.keys()].sort().map(k=>distinct.get(k))
}
function applyHistory(row,history){
  const choices=roleChoices(history)
  check(choices.length>0)
  const scopes=choices.filter(h=>h.role==='limited').map(h=>h.scope)
  delete row.defaultManager
  delete row.scope
  delete row.roleSuspended
  // Project the intersection onto fields even old gateways understand.
  // For disjoint scopes there is no eligible host. Also deny explicitly on
  // upgraded gateways, regardless of the unavailable scope placeholder.
  row.role=scopes.length?'limited':choices.some(h=>h.role==='personal')?'personal':'manager'
  if(scopes.length>1){
    row.roleSuspended=true
    row.scope=stamp(['suspended',row.id])
  }else if(scopes.length)row.scope=scopes[0]
  if(row.role==='manager'&&!history.heads.some(h=>!h.automatic&&h.role==='manager'))row.defaultManager=true
  row.roleHistory=history
  row.seq=Object.values(history.clock).reduce((a,b)=>a+b,history.dismissed?1:0)
  check(Number.isSafeInteger(row.seq))
}
function normalizeRole(row){
  const {clock,heads}=row.roleHistory
  check(clock&&typeof clock==='object'&&!Array.isArray(clock)&&Array.isArray(heads)&&heads.length)
  check(row.roleHistory.proposed===undefined||row.roleHistory.proposed===true)
  check(row.roleHistory.dismissed===undefined||row.roleHistory.dismissed===true&&row.roleHistory.proposed)
  for(const [id,n] of Object.entries(clock))check(idOK(id)&&Number.isSafeInteger(n)&&n>0)
  for(const h of heads)check(idOK(h?.by)&&clock[h.by]&&
    (roles.includes(h.role)||h.role==='legacy')&&(h.role!=='limited'||idOK(h.scope))&&
    (h.automatic===undefined||h.automatic===true))
  const projected={id:row.id}
  applyHistory(projected,row.roleHistory)
  // Older gateways keep unknown properties on an edit but change the v1
  // projection. They cannot attest to having reviewed a concurrent conflict.
  if(projected.seq!==row.seq||projected.role!==row.role||projected.scope!==row.scope||
     !!projected.defaultManager!==!!row.defaultManager){
    applyHistory(row,joinHistory(row.roleHistory,historyOf({...row,roleHistory:undefined})))
  }else if(projected.roleSuspended)row.roleSuspended=true
}
function roleView(row,manage){
  const history=historyOf(row),choices=roleChoices(history)
  return {roleVersion:stamp([row.id,history]),roleSeq:row.seq,
    ...(manage&&choices.length>1?{roleConflict:choices}:{}),
    ...(row.roleSuspended?{roleSuspended:true}:{})}
}
function writeRole(row,by,role,scope,automatic=false){
  const before=historyOf(row)
  const clock={...before.clock,[by]:(before.clock[by]||0)+1}
  applyHistory(row,{clock:Object.fromEntries(Object.keys(clock).sort().map(k=>[k,clock[k]])),
    heads:[choice(by,role,scope,automatic)],...firstPhoneFlags(before,{proposed:automatic})})
}
// A relay enrollment belongs to one host, even after its pairing ID was reset.
// Leave existing stores readable. Reject a conflicting addition before committing it.
function checkHostIdentity(hosts,row){
  check(!hosts.some(h=>h.id!==row.id&&h.fingerprint===row.fingerprint),'ALREADY_LINKED')
}
// Name edits must not overwrite a concurrent route refresh or permission
// reduction. Older snapshots have no independent display-name revision.
function newerName(a,b){
  const n=(a.nameSeq||0)-(b.nameSeq||0)
  return n>0||(!n&&a.name>b.name)?a:b
}
function newerRow(old,row,isDevice){
  if(!!row.removed!==!!old.removed)return row.removed?row:old
  if(row.seq!==old.seq)return row.seq>old.seq?row:old
  // Automatic conflict resolution is not a manual permission edit.
  // An explicit choice at another host always beats the proposal.
  if(isDevice&&!!row.defaultManager!==!!old.defaultManager)return row.defaultManager?old:row
  return JSON.stringify(row)>JSON.stringify(old)?row:old
}
function mergeTree(before,after){
  assertTree(after)
  check(after.account===before.account,'ACCOUNT_MISMATCH')
  const result={version:1,account:before.account}
  const title=newerName(before,after)
  if(title.nameSeq){result.name=title.name;result.nameSeq=title.nameSeq}
  for(const name of ['hosts','devices']){
    const rows=new Map()
    for(const r of [...before[name],...after[name]]){
      const old=rows.get(r.id)
      // Revocations are terminal. Offline copies can never re-add a revoked controller.
      if(!old){rows.set(r.id,r);continue}
      let winner=newerRow(old,r,name==='devices')
      if(name==='devices'&&!winner.removed&&
          (old.roleHistory||r.roleHistory||old.role!==r.role||old.scope!==r.scope||!!old.defaultManager!==!!r.defaultManager)){
        const a=historyOf(old),b=historyOf(r)
        if(canonical(a)!==canonical(b)){
          winner={...winner}
          applyHistory(winner,joinHistory(a,b))
        }
      }
      const display=newerName(old,r)
      rows.set(r.id,winner.removed||!display.nameSeq||display===winner?winner:{
        ...winner,name:display.name,nameSeq:display.nameSeq,...(name==='hosts'?{autoName:false}:{})})
    }
    result[name]=[...rows.values()].sort((a,b)=>a.id.localeCompare(b.id))
    if(name==='hosts')for(const row of result.hosts){
      if(!before.hosts.some(h=>h.id===row.id&&h.fingerprint===row.fingerprint))
        checkHostIdentity(result.hosts,row)
    }
  }
  // Two hosts may each have approved their first phone while disconnected.
  // Choose from the historical proposals, not today's visible managers.
  // Otherwise an explicit edit arriving first could let a different default
  // survive on that replica. Dismissing a proposal never overrides a manual edit.
  let hasDefault=false
  result.devices=result.devices.map(row=>{
    if(!row.defaultManager&&!row.roleHistory?.proposed)return row
    if(!hasDefault){hasDefault=true;return row}
    if(row.removed||row.roleHistory?.dismissed)return row
    const next={...row}
    applyHistory(next,{...historyOf(row),dismissed:true})
    return next
  })
  assertTree(result)
  return result
}
class AccountTree {
  constructor({root,identity,describe,relay,now=Date.now,post,onRevoke=()=>{}}){
    Object.assign(this,{root,identity,describe,relay,now,onRevoke})
    this.file=path.join(root,'owner-tree.v1')
    this.keyFile=this.file+'.key'
    this.sessions=new Map()
    this.billing=new TreeBilling(this,post)
    this.data=null
    if(fs.existsSync(this.file)){
      try{
        this.data=open(this.localKey(),fs.readFileSync(this.file,'utf8'),'local:'+identity())
        assertTree(this.tree)
        check(this.tree.account===digest(this.data.seed).slice(0,32))
      }catch{this.data=null;this.damaged=true}
    }
  }
  get tree(){return this.data?.tree}
  localKey(){
    if(!fs.existsSync(this.file)&&!fs.existsSync(this.keyFile)){
      fs.mkdirSync(this.root,{recursive:true,mode:0o700})
      fs.writeFileSync(this.keyFile,crypto.randomBytes(32),{flag:'wx',mode:0o600})
    }
    const key=fs.readFileSync(this.keyFile)
    check(key.length===32)
    return key
  }
  save(next){
    check(!this.damaged,'TREE_DAMAGED')
    assertTree(next.tree)
    const sealed=seal(this.localKey(),next,'local:'+this.identity())
    check(sealed.length<=262144,'TREE_FULL')
    atomic(this.file,sealed)
    this.data=next
  }
  edit(change){
    const next=structuredClone(this.data)
    change(next);this.save(next)
  }
  record(name){
    const id=this.identity()
    check(idOK(id),'HOST_ID_UNAVAILABLE')
    const source=this.describe(),prior=this.tree?.hosts.find(h=>h.id===id)
    if(source.grant&&source.grant===this.data?.relayDetached){
      source.grant='';source.expiry=0;source.plan=''
      source.urls=source.urls.filter(u=>u!==this.relay.config?.publicUrl)
    }
    // Preserve the actual name for pairing and identification. Controllers
    // can use a compact label only when the owner hasn't chosen a name.
    const custom=label(name),system=label(source.name)||'主机 '+id.slice(-6)
    const row={id,name:custom||prior?.name||system,
      autoName:!custom&&(!prior||(prior.autoName??(prior.name===system))),
      fingerprint:source.fingerprint,urls:normalizedRoutes(source.urls),grant:source.grant||'',
      plan:source.plan||'',expiry:source.expiry||0,cloud:this.data?.cloud!==false,encrypted:!!source.encrypted,auto:prior?.auto!==false,seq:prior?.seq||1}
    if(row.grant&&row.grant===this.data?.relaySeat)row.treeRelay=true
    if(prior?.recovery)row.recovery=prior.recovery
    if(prior?.nameSeq)row.nameSeq=prior.nameSeq
    if(prior&&custom&&(custom!==prior.name||prior.autoName!==false))row.nameSeq=(prior.nameSeq||0)+1
    if(prior&&JSON.stringify(row)!==JSON.stringify(prior))row.seq++
    return row
  }
  publish(name){
    if(!this.data)return
    const row=this.record(name),old=this.tree.hosts.find(h=>h.id===row.id)
    if(old?.removed||JSON.stringify(row)===JSON.stringify(old))return
    checkHostIdentity(this.tree.hosts,row)
    this.edit(d=>{d.tree.hosts=d.tree.hosts.filter(h=>h.id!==row.id).concat(row).sort((a,b)=>a.id.localeCompare(b.id))})
  }
  rename({target='host',id,name,account}){
    check(this.data,'TREE_NOT_READY')
    if(account!==undefined)check(account===this.tree.account,'ACCOUNT_MISMATCH')
    const display=label(name)
    check(display&&display===name.trim()&&!/[\ud800-\udfff]/u.test(display),'INVALID_NAME')
    const kind=target==='host'?'hosts':target==='device'?'devices':null
    if(target==='host'&&id===undefined&&account===undefined)id=this.identity()
    check(target==='tree'?id===this.tree.account:kind&&idOK(id),'INVALID_TARGET')
    this.edit(d=>{
      const row=kind?d.tree[kind].find(x=>x.id===id&&!x.removed):d.tree
      check(row,'UNKNOWN_DEVICE')
      if(row.name===display&&(target!=='host'||row.autoName===false))return
      row.name=display
      row.nameSeq=(row.nameSeq||0)+1
      if(target==='host')row.autoName=false
    })
  }
  create(name,wallet,cloud=true){
    check(!this.data&&!this.damaged,'ALREADY_LINKED')
    const seed=random(32)
    if(wallet)check(typeof wallet==='string'&&/^dsw_[\w-]{43}$/.test(wallet),'INVALID_WALLET')
    const enabled=cloud===true||!!wallet
    this.save({seed,wallet:wallet||'dsw_'+random(32),cloud:enabled,
      tree:{version:1,account:digest(seed).slice(0,32),hosts:[{...this.record(name),cloud:enabled}],devices:[]}})
  }
  // A recovery kit is deliberately separate from the billing receipt. Only
  // the last standalone PC needs one; other PCs can rejoin an existing owner.
  standalone(){
    check(this.data&&this.roster().soleComputer&&!this.damaged,'USE_PRIMARY')
    check(!this.data.purchase,'PURCHASE_PENDING')
    check(!this.billing.lock,'BUSY')
  }
  exportKit(){
    this.standalone()
    const {seed,wallet,tree}=this.data
    const key=random(32)
    const archive='dtb1.'+seal(un64(key),{seed,wallet,tree,host:this.identity()},'owner-kit-v1')
    check(archive.length<262144,'TREE_FULL')
    this.exported=digest(JSON.stringify(this.data))
    return {archive,key:'dtk1.'+key}
  }
  restoreKit({archive,key}){
    check(!this.data&&!this.damaged,'ALREADY_LINKED')
    check(typeof key==='string'&&/^dtk1\.[\w-]{43}$/.test(key)&&
      typeof archive==='string'&&archive.startsWith('dtb1.'),'INVALID_TREE')
    let kit
    try{kit=open(un64(key.slice(5)),archive.slice(5),'owner-kit-v1')}catch{throw fault('INVALID_KIT',409)}
    const {seed,wallet,host,tree}=kit
    assertTree(tree)
    check(/^[\w-]{43}$/.test(seed)&&/^dsw_[\w-]{43}$/.test(wallet)&&tree.account===digest(seed).slice(0,32))
    const current=tree.hosts.filter(h=>!h.removed)
    check(current.length===1&&current[0].id===host)
    const row={...this.record(current[0].name),cloud:false,recovery:random(16),seq:current[0].seq+1}
    if(current[0].autoName===true)row.autoName=true
    // Never restore access from a potentially stale backup. Keep revocations,
    // retire the old host and require fresh, local approval after a reinstall.
    tree.hosts=tree.hosts.filter(h=>h.id!==row.id&&h.fingerprint!==row.fingerprint)
      .map(h=>h.removed?h:{...h,removed:true,seq:h.seq+1}).concat(row)
    tree.devices=tree.devices.filter(d=>d.removed)
    this.save({seed,wallet,cloud:false,tree,recovery:row.recovery})
    this.resetSessions()
  }
  resetSessions(){
    this.sessions.clear()
    this.upgrade=null
    this.code=this.pending=this.pairing=this.exported=null
    this.billing.manual=null;this.billing.value=null;this.billing.services=null;this.billing.error='';this.billing.next=0
    this.onRevoke(true)
  }
  // Only the requesting host can open the short-lived reply.
  prepare(name,moving=false){
    if(moving){
      this.standalone()
      check(this.exported===digest(JSON.stringify(this.data)),'BACKUP_REQUIRED')
    }else check(!this.data&&!this.damaged,'ALREADY_LINKED')
    return this.prepareRequest(name,moving?this.exported:null)
  }
  prepareRequest(name,source,unify){
    const moving=!!source
    const pair=freshPair(),nonce=random(24),until=this.now()+(unify?120000:600000),host=this.record(name)
    if(moving)host.seq=1
    this.pending={pair,nonce,until,host,source,unify}
    return 'dtr1.'+Buffer.from(JSON.stringify({nonce,until,host,...(moving?{moving:true}:{}),pub:pair.getPublicKey('base64url')})).toString('base64url')
  }
  readRequest(text){
    check(this.data&&typeof text==='string'&&/^dtr1\.[\w-]{60,8192}$/.test(text))
    const {nonce,until,host,pub,moving}=JSON.parse(un64(text.slice(5)))
    check(typeof nonce==='string'&&/^[\w-]{32}$/.test(nonce)&&Number.isSafeInteger(until)&&until>this.now()&&until<=this.now()+660000,'EXPIRED')
    check(host?.id!==this.identity()&&host.seq===1&&!host.removed&&!this.tree.hosts.some(h=>h.id===host.id),'ALREADY_LINKED')
    return {nonce,until,host,pub,moving}
  }
  approve(text,defer=false){
    const {nonce,host,pub,moving}=this.readRequest(text)
    const pair=freshPair(),key=sessionKey(pair,pub,nonce,'tree-invite-v1')
    const {seed,wallet,cloud,tree}=this.data
    const next=mergeTree(tree,{...tree,hosts:[host],devices:[]})
    const response=seal(key,{seed,wallet,cloud,tree:next},nonce)
    if(!defer&&moving!==true)this.edit(d=>{d.tree=next})
    return 'dta1.'+pair.getPublicKey('base64url')+'.'+response
  }
  accept(text,managerId,moving=false,preview=false){
    const p=this.pending
    check(p&&p.until>this.now()&&!!p.source===moving,'EXPIRED')
    if(p.unify)check(managerId===p.unify.device&&this.manager(managerId),'OWNER_REQUIRED')
    if(moving){
      this.standalone()
      check(p.source===digest(JSON.stringify(this.data)),'BACKUP_REQUIRED')
    }else check(!this.data,'EXPIRED')
    check(typeof text==='string'&&/^dta1\.[\w-]+\.[\w-]+$/.test(text))
    const [,pub,raw]=text.split('.')
    const value=open(sessionKey(p.pair,pub,p.nonce,'tree-invite-v1'),raw,p.nonce)
    check(value.tree.account===digest(value.seed).slice(0,32)&&value.tree.hosts.some(h=>JSON.stringify(h)===JSON.stringify(p.host)))
    assertTree(value.tree)
    if(managerId)check(value.tree.devices.some(d=>d.id===managerId&&!d.removed&&d.role==='manager'),'OWNER_REQUIRED')
    if(p.unify)check(value.tree.account===p.unify.account&&
      value.tree.hosts.some(h=>!h.removed&&h.id===p.unify.primary),'ACCOUNT_MISMATCH')
    if(moving){
      check(this.tree.account!==value.tree.account,'ALREADY_LINKED')
      check(value.tree.hosts.some(h=>!h.removed&&h.id!==this.identity()))
      if(preview){
        p.reviewed=digest(text)
        return {target:value.tree.account,hosts:value.tree.hosts.filter(h=>!h.removed&&h.id!==this.identity()).map(h=>h.name)}
      }
      check(p.reviewed===digest(text),'REVIEW_REQUIRED')
      value.cloud=false
    }
    this.save(value);this.pending=null
    if(moving)this.resetSessions()
  }
  // Automatic consolidation is deliberately narrower than desktop migration.
  // Only a stand-alone, local phone pairing can move. Leave any shared,
  // recovered or paid tree to the existing backup and review workflow.
  canConsolidate(device){
    const d=this.data
    return !!(this.manager(device)&&d.cloud===false&&!d.purchase&&!d.recovery&&!d.relaySeat&&!d.relayDetached&&
      this.tree.hosts.length===1&&this.tree.hosts[0].id===this.identity()&&!this.tree.hosts[0].grant&&
      this.tree.devices.length===1&&!this.relay.config&&!this.relay.busy&&!this.relay.error&&
      !this.billing.value?.orders?.length&&!this.billing.services?.length&&!this.billing.manual?.orders.length)
  }
  // A legacy signature can propose a move, never approve its own elevation.
  // Keep the exact encrypted handoff in memory only, scoped to one request.
  requestUpgrade(input,device){
    const {account,primary,source,request,service}=input
    const row=this.active(device)
    check(row&&!row.role,'OWNER_REQUIRED')
    check(account===this.tree.account&&primary===this.identity()&&idOK(source)&&account!==source,'ACCOUNT_MISMATCH')
    const {host,moving,until,nonce,pub}=this.readRequest(request)
    check(moving===true&&host.id===input.host&&host.cloud===false&&!host.grant&&host.fingerprint===input.fingerprint,'REVIEW_REQUIRED')
    sessionKey(freshPair(),pub,nonce,'tree-invite-v1')
    mergeTree(this.tree,{...this.tree,hosts:[host],devices:[]})
    const grant=this.relay.config
    check(grant&&!grant.detached&&grant.grantId===service&&grant.expiresAt>this.now()&&!this.data.purchase,'REVIEW_REQUIRED')
    const prev=this.upgrade
    if(prev?.until>this.now()&&['waiting','processing'].includes(prev.status)){
      check(prev.device===device&&prev.request===request&&prev.source===source&&prev.service===service,'BUSY')
      return this.upgradeResult(prev.id,device)
    }
    const id=random(16)
    this.upgrade={id,device,account,primary,source,service,request,host,seq:row.seq,
      status:'waiting',until:Math.min(until,this.now()+120000),roster:digest(JSON.stringify(this.tree.devices))}
    return this.upgradeResult(id,device)
  }
  upgradeResult(id,device){
    const p=this.upgrade
    check(p&&p.id===id&&p.until>this.now()&&p.account===this.tree?.account,'EXPIRED')
    check(p.device===device&&this.active(device),'OWNER_REQUIRED')
    if(p.status==='approved')check(this.manager(device)&&this.active(device).seq===p.seq+1,'OWNER_REQUIRED')
    return {id,host:p.primary,account:p.account,device,target:p.host.id,service:p.service,until:p.until,status:p.status,
      ...(p.status==='approved'?{response:p.response}:{})}
  }
  async decideUpgrade({id,decision}){
    const p=this.upgrade
    check(p&&p.id===id&&p.status==='waiting'&&p.until>this.now(),'EXPIRED')
    if(decision==='deny'){p.status='denied';return}
    check(decision==='approve','REVIEW_REQUIRED')
    const valid=()=>{
      const row=this.active(p.device),grant=this.relay.config
      check(p===this.upgrade&&this.now()<p.until&&p.account===this.tree.account&&p.primary===this.identity()&&
        row&&!row.role&&row.seq===p.seq&&p.roster===digest(JSON.stringify(this.tree.devices))&&
        !this.data.purchase&&grant?.grantId===p.service&&!grant.detached&&grant.expiresAt>this.now(),'REVIEW_REQUIRED')
      this.readRequest(p.request)
      mergeTree(this.tree,{...this.tree,hosts:[p.host],devices:[]})
    }
    p.status='processing'
    try{
      await this.billing.run(async()=>{
        valid()
        await this.billing.list()
        valid()
        const billing=this.billing
        check(billing.manual&&!billing.manual.orders.length,'REVIEW_REQUIRED')
        if(!billing.services.some(s=>s.id===p.service)){
          const hash=digest('relay-service-v1\0'+billing.proof())
          const signature=this.relay.treeSignature(p.service,hash)
          await billing.access('link',{id:p.service,signature})
          await billing.list()
          valid()
        }
        const service=billing.services.find(s=>s.id===p.service)
        check(service?.active&&service.seats.some(s=>s.fingerprint===this.describe().fingerprint)&&
          !(billing.manual?.closed&&service.plan==='afdian-31'),'REVIEW_REQUIRED')
        check(service.seats.length<(service.maxHosts??billing.maxHosts),'TREE_HOST_LIMIT')
        check(!billing.services.some(g=>g.seats.some(s=>s.fingerprint===p.host.fingerprint)),'HOST_ALREADY_CONFIGURED')
        await billing.enrollSeat()
        valid()
        this.changeRole(p.device,'manager',false,p.host)
        p.response=this.approve(p.request,true)
        p.status='approved'
      })
    }catch(e){p.status='failed';throw e}
  }
  async consolidate(input,device){
    const {account,primary,source,host,action}=input
    const valid=()=>this.canConsolidate(device)&&host===this.identity()&&source===this.tree.account&&
      idOK(account)&&account!==source&&idOK(primary)&&primary!==host
    check(valid(),'REVIEW_REQUIRED')
    this.standalone()
    const before=this.data
    // A pending order or a seat which has not yet been claimed is not visible
    // in the local connection file. Query only the service ledger, never enable cloud sync.
    await this.billing.run(()=>this.billing.list())
    check(before===this.data&&valid()&&this.billing.manual,'REVIEW_REQUIRED')
    const pending=this.pending
    if(action==='prepareConsolidation'){
      check(!pending||pending.until<=this.now()||pending.unify?.device===device,'BUSY')
      const request=this.prepareRequest('',digest(JSON.stringify(this.data)),{account,primary,device})
      return {host,device,request}
    }
    check(pending?.unify?.device===device&&pending.unify.account===account&&pending.unify.primary===primary,'EXPIRED')
    this.accept(input.response,device,true,true)
    // Store the original encrypted state using the same private host key.
    // Refuse to replace a changed file or proceed after a backup failure.
    const raw=fs.readFileSync(this.file,'utf8')
    check(digest(JSON.stringify(open(this.localKey(),raw,'local:'+host)))===pending.source,'BACKUP_REQUIRED')
    atomic(this.file+'.before-'+source,raw)
    this.accept(input.response,device,true)
    return {host,device,account,blob:this.packet()}
  }
  packet(){
    return seal(mac(this.data.seed,'snapshot'),this.tree,'tree-v1')
  }
  merge(raw){
    check(this.data)
    const other=open(mac(this.data.seed,'snapshot'),raw,'tree-v1')
    // Validation can reconcile an edit made by a v1 writer. Compare the
    // result with the actual incoming bytes so backup republishes a repair.
    const incoming=JSON.stringify(other)
    // A pre-reinstall cloud snapshot must not reinstate old credentials.
    const stale=this.data.recovery&&!other.hosts?.some(h=>h.id===this.identity()&&h.recovery===this.data.recovery)
    if(stale){
      assertTree(other)
      delete other.name;delete other.nameSeq
      other.hosts=[]
      other.devices=other.devices.filter(d=>d.removed)
    }
    const next=mergeTree(this.tree,other)
    if(JSON.stringify(next)!==JSON.stringify(this.tree)){
      this.edit(d=>{d.tree=next})
      this.onRevoke()
    }
    return !stale&&JSON.stringify(next)===incoming
  }
  token(hostId,deviceId){
    return 'dt1_'+deviceId+'.'+mac(this.data.seed,'access',hostId,deviceId).toString('base64url')
  }
  active(id){
    return this.tree?.devices.find(d=>!d.removed&&!d.roleSuspended&&d.id===id&&(d.role!=='limited'||d.scope===this.identity()))
  }
  // A legacy grant keeps its original service access. It never becomes a manager.
  manager(id){return this.active(id)?.role==='manager'}
  changeRole(id,role,automatic=false,upgradeHost,request){
    const current=this.tree?.devices.find(d=>!d.removed&&d.id===id)
    check(roles.includes(role)&&current,'INVALID_ROLE')
    const {roleVersion,roleConflict}=roleView(current,true)
    if(request){
      if(request.account!==undefined)check(request.account===this.tree.account,'ACCOUNT_MISMATCH')
      if(request.host!==undefined)check(request.host===this.identity(),'HOST_CHANGED')
      if(request.expectedRoleVersion!==undefined)check(request.expectedRoleVersion===roleVersion,'ROLE_CHANGED')
      if(request.resolveConflict===true)check(roleConflict&&request.expectedRoleVersion===roleVersion,'ROLE_CHANGED')
      // Keep the first legacy edit and unversioned reductions compatible.
      // A blind edit must not undo a versioned restriction or change scopes.
      if((current.roleHistory||current.role==='limited')&&!request.expectedRoleVersion&&!roleConflict)
        check(current.role==='manager'||current.role==='personal'&&role!=='manager'||
          current.role==='limited'&&role==='limited'&&current.scope===this.identity(),'ROLE_CHANGED')
    }
    if(roleConflict)check(request?.resolveConflict===true&&request.expectedRoleVersion===roleVersion,'ROLE_CONFLICT')
    this.edit(d=>{
      const row=d.tree.devices.find(x=>x.id===id)
      writeRole(row,this.identity(),role,this.identity(),automatic&&role==='manager')
      if(upgradeHost)d.upgradeReceipt={device:id,host:upgradeHost.id,fingerprint:upgradeHost.fingerprint}
      else if(d.upgradeReceipt?.device===id)delete d.upgradeReceipt
    })
    this.onRevoke()
  }
  // Only a local administrator can display a QR. Neither a scan nor the
  // management panel's polling identifier is an access credential.
  beginPair(){
    check(!this.damaged,'TREE_DAMAGED')
    const pair=freshPair(),id=random(16),ticket=random(32),host=this.identity()
    check(idOK(host),'HOST_ID_UNAVAILABLE')
    this.pairing={id,pair,ticket,until:this.now()+120000,status:'ready'}
    return {id,ticket,host,pin:pair.getPublicKey('base64url')}
  }
  getPair(id){
    const p=this.pairing
    check(p&&p.until>this.now()&&p.id===id,'EXPIRED')
    return p
  }
  // Count the entire local roster, including offline entries. Never infer
  // ownership from a route, a display name or a limited controller's view.
  roster(candidate){
    const hosts=new Set([this.identity(),...(this.tree?.hosts||[]).filter(h=>!h.removed).map(h=>h.id)])
    const rows=this.tree?.devices||[]
    const devices=new Set(rows.filter(d=>!d.removed).map(d=>d.id))
    if(candidate)devices.add(candidate)
    return {computers:hosts.size,controllers:devices.size,
      soleComputer:hosts.size===1,soleController:devices.size===1,
      firstController:devices.size===1&&!rows.some(d=>d.removed)}
  }
  pairStatus(id){
    const p=this.getPair(id)
    const known=this.active(p.device)
    const roster=this.roster(p.device)
    // A sole legacy controller with no recorded role needs a new approval.
    // Explicit restrictions and revoked identities never become defaults.
    const upgrade=!!known&&!known.role&&roster.firstController
    return {host:this.identity(),id,status:p.status,device:p.device,name:p.name,
      join:!!p.join,role:known?.role||(roster.firstController?'manager':'personal'),
      known:!!known,upgrade,roster}
  }
  decidePair({id,device,role,defaultRole}){
    const p=this.getPair(id)
    check(p.status==='waiting'&&p.device===device,'EXPIRED')
    if(role==='deny'){p.status='denied';return this.pairStatus(id)}
    const proposal=this.pairStatus(id)
    const automatic=role===undefined||defaultRole!==undefined
    if(defaultRole!==undefined)check(defaultRole===proposal.role&&role===defaultRole,'PAIR_ROLE_CHANGED')
    if(role===undefined)role=proposal.role
    check(roles.includes(role),'INVALID_ROLE')
    if(p.join){
      // Someone may have configured this PC while the QR was awaiting approval.
      check(!this.data,'ACCOUNT_MISMATCH')
      check(role==='manager','INVALID_ROLE')
      p.request=this.prepare()
      p.status='joining'
      return this.pairStatus(id)
    }
    if(!this.data)this.create('',null,false)
    const existing=this.tree.devices.find(d=>d.id===device)
    check(!existing||this.active(device),'DEVICE_REVOKED')
    if(!existing)this.edit(d=>d.tree.devices.push({id:device,name:p.name,pub:p.pub,seq:1,role,
      ...(automatic&&role==='manager'?{defaultManager:true}:{}),
      ...(role==='limited'?{scope:this.identity()}:{})}))
    else if(proposal.upgrade)this.changeRole(device,role,automatic)
    this.publish()
    p.status='approved'
    return this.pairStatus(id)
  }
  joiningPair(){
    const p=this.pairing
    return p?.status==='joining'&&p.until>this.now()?p.id:null
  }
  pairRequest(input,large=false){
    const p=this.getPair(input.pairId)
    if(large&&(p.status!=='joining'||input.action!=='signed'||input.pub!==p.pub))
      throw fault('PAIR_BODY_TOO_LARGE',413)
    if(input.action==='challenge')return this.challenge(p)
    check(input.action==='signed','OWNER_REQUIRED')
    const proof=this.authenticate(input,p)
    const {id,reply,input:request}=proof
    check(request.action==='pair'&&equal(p.ticket,request.ticket),'OWNER_REQUIRED')
    if(large&&!request.response)throw fault('PAIR_BODY_TOO_LARGE',413)
    if(p.status==='ready'){
      check(!this.tree?.devices.some(d=>d.id===id&&!this.active(id)),'DEVICE_REVOKED')
      if(request.join&&request.account&&this.data)
        check(request.account===this.tree.account,'ACCOUNT_MISMATCH')
      p.join=!this.data&&request.join===true
      p.device=id;p.pub=input.pub;p.name=label(request.name)||'手机';p.status='waiting'
    }
    check(id===p.device&&input.pub===p.pub,'OWNER_REQUIRED')
    if(p.status==='joining'&&request.response){
      check(this.pending?.nonce===JSON.parse(un64(p.request.slice(5))).nonce,'EXPIRED')
      this.accept(request.response,id)
      p.status='approved'
    }
    // A pending scanner must not receive the local inventory.
    const {roster,...value}=this.pairStatus(p.id)
    // Only the verified ticket holder may compare the scanned computer's
    // display name. Do not expose other hosts, controllers or credentials.
    if(p.status==='waiting'){
      value.computer=this.tree?.hosts.find(h=>h.id===value.host)?.name||label(this.describe().name)
      value.firstManager=roster.firstController&&value.role==='manager'&&!value.known
    }
    if(p.status==='joining')value.request=p.request
    if(p.status==='approved'||p.status==='received'){
      check(this.active(id),'DEVICE_REVOKED')
      value.token=this.token(this.identity(),id)
      const computer=this.tree.hosts.find(h=>h.id===this.identity())
      value.computer=computer?.name
      value.computerAuto=computer?.autoName
      p.status='received'
    }
    return reply(value)
  }
  authorize(value){
    if(typeof value!=='string'||!/^dt1_[a-f0-9]{32}\.[\w-]{43}$/.test(value))return null
    const id=value.slice(4,36)
    return this.active(id)&&equal(this.token(this.identity(),id),value)?id:null
  }
  addressKeys(){
    return this.tree?.devices.filter(d=>this.active(d.id)).map(d=>this.token(this.identity(),d.id))||[]
  }
  invite(){
    check(this.data)
    const code=crypto.randomInt(1e11,1e12).toString()
    this.code={code,until:this.now()+300000,left:5}
    return code
  }
  revoke(id){
    check(this.tree?.devices.some(d=>d.id===id&&!d.removed),'UNKNOWN_DEVICE')
    this.edit(d=>{const row=d.tree.devices.find(x=>x.id===id);row.removed=true;row.seq++})
    this.onRevoke()
  }
  challenge(pairing){
    const now=this.now()
    for(const [k,v] of this.sessions)if(v.until<=now)this.sessions.delete(k)
    check(this.sessions.size<96,'BUSY')
    const nonce=random(24),pair=pairing?.pair||freshPair()
    this.sessions.set(nonce,{pair,until:now+60000,pairId:pairing?.id})
    return {nonce,host:this.identity(),pub:pair.getPublicKey('base64url')}
  }
  authenticate({nonce,pub,session,body,signature},pairing){
    const challenge=this.sessions.get(nonce)
    this.sessions.delete(nonce)
    check(challenge&&challenge.pairId===pairing?.id&&challenge.until>this.now()&&typeof pub==='string'&&pub.length<200,'OWNER_REQUIRED')
    const key=sessionKey(challenge.pair,session,nonce,'tree-session-v1')
    const msg=Buffer.from(JSON.stringify(['tree-v1',this.identity(),nonce,session,body]))
    let verified=false
    try{
      const pk=crypto.createPublicKey({key:un64(pub),type:'spki',format:'der'})
      verified=pk.asymmetricKeyType==='ec'&&pk.asymmetricKeyDetails.namedCurve==='prime256v1'&&
        crypto.verify('sha256',msg,{key:pk,dsaEncoding:'ieee-p1363'},un64(signature))
    }catch{}
    check(verified,'OWNER_REQUIRED')
    const input=open(key,body,'request:'+nonce),id=digest(pub).slice(0,32)
    const proof={id,input,reply:value=>({body:seal(key,value,'reply:'+nonce)})}
    if(pairing)return proof
    if(input.action==='claim'){
      const invitation=this.code
      check(invitation&&invitation.until>this.now()&&invitation.left-->0&&equal(invitation.code,input.code),'WRONG_CODE')
      this.code=null
      check(!this.tree.devices.some(d=>d.id===id&&d.removed),'DEVICE_REVOKED')
      if(!this.active(id))this.edit(d=>d.tree.devices.push({id,pub,name:label(input.name)||'控制设备',seq:1}))
    }
    check(this.active(id)?.pub===pub,'OWNER_REQUIRED')
    return proof
  }
  view(device){
    if(this.damaged)throw fault('TREE_DAMAGED',503)
    if(!this.data)return {configured:false,host:this.identity(),roster:this.roster()}
    if(device)check(this.active(device),'OWNER_REQUIRED')
    const {account,hosts,devices}=this.tree
    const limited=this.active(device)?.role==='limited'
    const p=this.pairing
    const pending=this.manager(device)&&p?.until>this.now()&&p.status==='waiting'?this.pairStatus(p.id):undefined
    const u=this.upgrade
    const receipt=this.data.upgradeReceipt
    const upgraded=receipt&&device===receipt.device&&this.manager(device)&&
      hosts.some(h=>!h.removed&&h.id===receipt.host&&h.fingerprint===receipt.fingerprint)
    const upgrade=!device&&u?.until>this.now()&&u.account===account&&u.status==='waiting'&&this.active(u.device)&&!this.active(u.device).role?
      {id:u.id,device:u.device,phone:this.active(u.device).name,computer:u.host.name,target:u.host.id,until:u.until}:undefined
    return {configured:true,account,host:this.identity(),device,cloud:this.data.cloud,pending,
      ...(upgrade?{upgrade}:{}),...(device&&!this.active(device).role?{legacyUpgrade:1}:{}),
      ...(upgraded?{upgradedHost:receipt.host}:{}),
      ...(device?{consolidation:1,canConsolidate:this.canConsolidate(device)}:{}),
      name:limited?undefined:this.tree.name,canRename:!device||this.manager(device),
      ...(!device||this.manager(device)?{roster:this.roster()}:{}),
      canManageServices:!device||!this.active(device).role||this.manager(device),
      ...(!limited?{retiredHosts:hosts.filter(h=>h.removed).map(h=>h.id)}:{}),
      hosts:hosts.filter(h=>!h.removed&&(!limited||h.id===this.identity())).map(h=>({...h,...(device&&h.id!==this.identity()?{token:this.token(h.id,device)}:{})})),
      devices:devices.filter(d=>!d.removed&&(!limited||d.id===device)).map(d=>({
        name:d.name,id:d.id,role:d.role||'personal',scope:d.scope,...roleView(d,!device||this.manager(device))})),
      blob:limited?undefined:this.packet(),billing:limited?{hosts:[],orders:[]}:this.billing.summary()}
  }
  async action(input,device){
    const {action}=input
    if(action==='requestRelayUpgrade')return this.requestUpgrade(input,device||input.device)
    if(action==='relayUpgradeResult')return this.upgradeResult(input.id,device||input.device)
    if(action==='prepareConsolidation'||action==='completeConsolidation'){
      check(device&&this.manager(device),'OWNER_REQUIRED')
      return this.consolidate(input,device)
    }
    if(device){
      const row=this.active(device)
      // Only a previously approved signing key may resume its own connection.
      // A shared bearer, a legacy claim or a host ID cannot grant a role.
      if(action==='resumeController'){
        check(row?.role&&input.host===this.identity(),'OWNER_REQUIRED')
        const host=this.tree.hosts.find(h=>!h.removed&&h.id===input.host)
        check(host,'HOST_CHANGED')
        return {host:host.id,device,token:this.token(host.id,device),role:row.role,
          computer:host.name,computerAuto:host.autoName}
      }
      const permitted=['sync','claim']
      if(!row?.role||row.role==='manager')permitted.push('refresh','buy','cancel','check')
      if(this.manager(device))permitted.push('checkout','linkRelay','addRelayHost','removeRelayHost','decidePair','revoke','setRole','approveHost','rename')
      check(row&&permitted.includes(action),'OWNER_REQUIRED')
      if(['revoke','setRole'].includes(action))check(input.id!==device,'OWNER_REQUIRED')
    }
    if(action==='approveHost'){
      check(device&&this.manager(device),'OWNER_REQUIRED')
      if(input.account!==undefined)check(input.account===this.tree.account&&input.primary===this.identity(),'ACCOUNT_MISMATCH')
      // Do not register a ghost host on interrupted scans. The new host's
      // authenticated snapshot is merged only after it accepts this packet.
      return {host:this.identity(),response:this.approve(input.request,true)}
    }
    if(action==='decidePair')return this.decidePair(input)
    if(action==='revoke')this.revoke(input.id)
    if(action==='setRole')this.changeRole(input.id,input.role,false,undefined,input)
    if(action==='rename')this.rename(input)
    if(!device){
      if(action==='decideRelayUpgrade')await this.decideUpgrade(input)
      if(action==='beginPair')return this.beginPair()
      if(action==='pairStatus')return this.pairStatus(input.id)
      if(action==='create')this.create(input.name,input.wallet,input.cloud)
      if(action==='exportKit')return this.exportKit()
      if(action==='restoreKit')this.restoreKit(input)
      if(action==='prepareMove')return {request:this.prepare('',true)}
      if(action==='reviewMove')return this.accept(input.response,null,true,true)
      if(action==='finishMove')this.accept(input.response,null,true)
      if(action==='prepare')return {request:this.prepare(input.name)}
      if(action==='approve'){
        const response=this.approve(input.request)
        this.billing.next=0
        return {response}
      }
      if(action==='accept')this.accept(input.response)
      if(action==='invite')return {code:this.invite()}
      if(action==='backup'){check(this.data);return {wallet:this.data.wallet}}
      if(action==='cloud')this.edit(d=>{d.cloud=input.enabled===true})
    }
    if(this.data){
      if(action==='sync'&&Array.isArray(input.blobs))for(const blob of input.blobs.slice(0,12))this.merge(blob)
      if(device)check(this.active(device),'OWNER_REQUIRED')
      this.publish()
      if(['linkRelay','addRelayHost','removeRelayHost'].includes(action))await this.billing.manage(input,device)
      if(action==='checkout')return this.billing.checkout(input,device)
      if(action==='buy')await this.billing.buy(input.targets,input.need,device)
      if(action==='cancel')this.billing.cancel()
      if(action==='check')await this.billing.refresh(input.trade)
      if(action==='refresh')await this.billing.refresh()
      if(['cloud','revoke','rename','setRole'].includes(action))this.billing.next=0
      if(['sync','claim','create','accept','cloud','revoke','rename','setRole'].includes(action))this.billing.schedule()
    }
    return this.view(device)
  }
}
module.exports={AccountTree,mergeTree,normalizedRoutes}
