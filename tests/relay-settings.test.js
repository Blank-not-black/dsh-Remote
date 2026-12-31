'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { setImmediate: next, setTimeout: delay } = require('node:timers/promises')
const source = fs.readFileSync(path.join(__dirname,'../public/relay-settings.js'),'utf8')
class Element {
  constructor(tag) {this.tag=tag;this.children=[];this.dataset={};this.events={};this.classList={add(){}};this.hidden=false;this.value='';this.textContent=''}
  append(...nodes){this.children.push(...nodes)}
  prepend(...nodes){this.children.unshift(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  remove(){}
  get firstChild(){return this.children[0]}
  setAttribute(name,value){this[name]=value}
  addEventListener(name,handler){this.events[name]=handler}
  getClientRects(){return [{}]}
}
function harness(fetch, options = {}) {
  const target=options.target||new Element('div'),timers=[]
  if(options.hidden)target.getClientRects=()=>[]
  let host='a',generation=0
  const connection=()=>{const captured=generation,current=host;return {url:route=>'https://'+current+'.test'+route,headers:{authorization:'Bearer '+current+'-mock'},valid:()=>captured===generation,...options.route?.()}}
  const storage=options.storage||{setItem(){throw Error('Relay secrets must never enter browser storage')}}
  const root={fetch,crypto:globalThis.crypto,I18N:{lang:'zh'},navigator:{clipboard:{writeText:async()=>{}}},NativeBackground:options.bridge,localStorage:storage}
  const context=vm.createContext({window:root,document:{createElement:tag=>new Element(tag),querySelector:selector=>selector==='#view-home .session-home-status'?options.home:null,querySelectorAll:()=>[],hidden:false},URL,AbortController,Date:options.clock||Date,JSON,Error,Object,Number,String,TextEncoder,setInterval:fn=>{timers.push(fn);return 1},clearInterval(){},setTimeout,clearTimeout,localStorage:storage,sessionStorage:storage})
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/sponsor-entry.js'),'utf8'),context)
  vm.runInContext(source,context)
  const component=root.DshRelaySettings.mount(target,{connection,...options})
  const descendants=node=>[node,...node.children.flatMap(descendants)]
  return {root,target,component,nodes:()=>descendants(target),tick:()=>timers.forEach(fn=>fn()),switchHost:(nextHost='b')=>{host=nextHost;generation++;timers.forEach(fn=>fn())}}
}
const response = (body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body})
const initial={supported:true,configured:false,enabled:false,phase:'disabled',canManage:true}

test('hidden relay settings avoid layout reads, retain forced refresh and resume polling on open',async()=>{
  const target=new Element('div'),reads=[]
  let hidden=true,measurements=0
  target.closest=selector=>hidden&&selector.includes('.hidden')?{}:null
  target.getClientRects=()=>{measurements++;return hidden?[]:[{}]}
  const h=harness(async url=>{reads.push(url);return response(initial)},{target})
  for(let i=0;i<10;i++)h.tick()
  assert.equal(reads.length,0)
  await h.component.refresh()
  assert.equal(reads.length,1)
  h.switchHost()
  assert.equal(measurements,0)
  hidden=false
  h.tick();await next()
  assert.match(reads[1],/^https:\/\/b\.test\//)
  assert.ok(measurements>0)
  const afterOpen=measurements
  h.tick()
  assert.equal(measurements,afterOpen)
  h.component.destroy()
})

test('host switches keep the roster separate from plans, cancel safely and use the selected plan without checkout',async()=>{
  const hosts=['客厅','工作室','笔记本','主机4'].map((name,i)=>({name,id:String(i+1).repeat(32),urls:[]}))
  const group={id:'a'.repeat(16),active:true,renewable:1,expiresAt:Date.now()+86400000,
    seats:hosts.slice(0,3).map((h,i)=>({id:String(i+1).repeat(16),host:h.id}))}
  const groups=[group], calls=[], container=new Element('main')
  const nodes=n=>[n,...n.children.flatMap(nodes)]
  const switches=()=>nodes(container).filter(n=>n.role==='switch')
  let dialog
  const document={hidden:false,body:{append:d=>{dialog=d}},createElement(tag){
    const node=new Element(tag)
    if(tag==='dialog'){
      node.showModal=()=>{}
      node.close=()=>{node.onclose();dialog=null}
    }
    return node
  }}
  const fetch=async(url,opts)=>{
    const req=JSON.parse(opts.body)
    calls.push(req)
    if(req.action==='removeRelayHost')group.seats=group.seats.filter(m=>m.id!==req.seat)
    if(req.action==='addRelayHost')groups.find(g=>g.id===req.service).seats.push({host:req.id,id:'4'.repeat(16)})
    return response({configured:true,account:'demo',host:hosts[0].id,hosts,devices:[],
      billing:{manual:true,known:true,services:structuredClone(groups),hosts:[]}})
  }
  const window={}
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/account-tree.js'),'utf8'),
    {window,document,fetch,TextEncoder,TextDecoder,URL,AbortController,setTimeout,clearTimeout})
  const screen=window.DshAccountTree.mount(container,{local:true,connection:()=>({valid:()=>true,url:path=>path})})
  const choose=label=>nodes(dialog).find(n=>n.tag==='button'&&n.textContent.startsWith(label)).onclick()
  screen.tick(true);await next()
  assert.equal(nodes(container).filter(n=>n.className==='tree-host').length,4)
  const members=nodes(container).find(n=>n.className==='tree-members')
  assert.deepEqual(nodes(members).slice(1).map(n=>n.textContent),['客厅','工作室','笔记本'])
  assert.ok(!nodes(nodes(container).find(n=>n.className==='tree-service')).some(n=>n.role==='switch'))
  assert.deepEqual(switches().map(b=>b['aria-checked']),['true','true','true'])
  const help=nodes(container).find(n=>n.textContent==='查看原因')
  assert.match(help['aria-label'],/主机4/)
  help.onclick()
  assert.ok(nodes(dialog).some(n=>n.textContent.includes('可用名额已满')))
  choose('关闭')
  switches()[0].onclick();choose('取消')
  assert.deepEqual(calls,[{action:'sync'}])
  assert.equal(switches()[0]['aria-checked'],'true')
  groups.push({...group,id:'b'.repeat(16),seats:[]})
  switches()[0].onclick();choose('释放名额');await next()
  assert.deepEqual(calls[1],{action:'removeRelayHost',service:group.id,seat:'1'.repeat(16)})
  assert.equal(switches()[3]['aria-checked'],'false')
  assert.ok(!switches()[3].disabled)
  assert.ok(!nodes(container).some(n=>n.className==='tree-purchase'))
  const headings=()=>nodes(container).filter(n=>n.tag==='button'&&n.className==='tree-service-heading')
  const marked=()=>nodes(container).filter(n=>n.className==='tree-host'&&n['data-highlighted']==='true')
  assert.equal(headings().length,2)
  const revealed=[]
  for(const row of nodes(container).filter(n=>n.className==='tree-host'))row.scrollIntoView=()=>revealed.push(row)
  headings()[0].onclick()
  assert.deepEqual(revealed,[marked()[0]])
  assert.equal(headings()[0]['aria-pressed'],'true')
  assert.equal(marked().length,2)
  headings()[1].onclick()
  assert.equal(marked().length,0)
  assert.equal(revealed.length,1)
  assert.equal(switches().length,4)
  assert.equal(calls.length,2)
  switches()[3].onclick();choose('使用资格 2');await next()
  assert.equal(marked().length,1)
  assert.equal(headings()[1]['aria-pressed'],'true')
  headings()[1].onclick()
  assert.equal(marked().length,0)
  assert.deepEqual(calls[2],{action:'addRelayHost',service:groups[1].id,id:hosts[3].id})
  assert.deepEqual(switches().map(b=>b['aria-checked']),['false','true','true','true'])
  assert.equal(calls.length,3)
  screen.destroy()
})

test('local tree admin confirms the reviewed conflict version and checkout echoes service-specific terms',async()=>{
  const nodes=n=>[n,...n.children.flatMap(nodes)]
  const holder=new Element('main'),calls=[]
  const host='1'.repeat(32),other='2'.repeat(32),id='f'.repeat(32),account='a'.repeat(32)
  const d={name:'手机',id,role:'limited',roleVersion:'e'.repeat(32),roleSuspended:true,
    roleConflict:[{role:'limited',scope:host},{role:'limited',scope:other}]}
  const quote={currency:'CNY',priceCents:625,maxHosts:4,maxInitialPeriods:2}
  const tree={configured:true,account,host,hosts:[{id:host,name:'主台',urls:[]},{id:other,name:'副机',urls:[]}],devices:[d],
    billing:{manual:true,known:true,...quote,hosts:[],services:[{id:'plan',active:true,renewable:2,maxHosts:2,expiresAt:Date.now()+1e6,
      seats:[{host,id:'a'},{host:other,id:'b'}]}]}}
  let dialog
  const document={hidden:false,body:{append:d=>{dialog=d}},createElement(tag){
    const node=new Element(tag)
    if(tag==='dialog'){node.showModal=()=>{};node.close=()=>{node.onclose();dialog=null}}
    return node
  }}
  const fetch=async(url,opts)=>{
    const req=JSON.parse(opts.body)
    calls.push(req)
    if(req.action==='checkout')return response({error:'QUOTE_CHANGED'},409)
    return response(structuredClone(tree))
  }
  const window={}
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/account-tree.js'),'utf8'),
    {window,document,fetch,TextEncoder,TextDecoder,URL,AbortController,setTimeout,clearTimeout})
  const screen=window.DshAccountTree.mount(holder,{local:true,connection:()=>({valid:()=>true,url:path=>path})})
  const click=(root,title)=>nodes(root).find(n=>n.tag==='button'&&n.textContent===title).onclick()
  const text=root=>nodes(root).map(n=>n.textContent).join(' ')
  screen.tick(true);await next()
  assert.match(text(holder),/权限冲突.*暂停访问.*主台.*副机/)
  assert.match(text(holder),/¥6.25 .* 4 台主机.*2\/2 台/)
  click(holder,'普通设备')
  assert.match(text(dialog),/主台.*副机.*普通设备/)
  click(dialog,'确认权限');await next()
  assert.deepEqual(calls.at(-1),{action:'setRole',account,host,id,role:'personal',expectedRoleVersion:d.roleVersion,resolveConflict:true})
  click(holder,'＋')
  click(holder,'续费 · ¥12.50')
  assert.match(text(dialog),/一起延期.*¥12.50/)
  click(dialog,'生成申请');await next()
  assert.deepEqual(calls.at(-1),{action:'checkout',id:'',service:'plan',months:2,quote:{...quote,maxHosts:2}})
  screen.destroy()
})

for(const upgrade of [true,false])test('phone explains separate trees and legacy access before offering a switch, without assigning or buying, upgrade='+upgrade,async t=>{
  const {AccountTree}=require('../relay/account-tree.cjs')
  const os=require('node:os')
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'relay-help-'))
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  const pc=new AccountTree({root:tmp,identity:()=>'1'.repeat(32),relay:{},
    describe:()=>({name:'笔记本',urls:[],fingerprint:'1'.repeat(64)})})
  pc.create('笔记本',null,false)
  const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
  const request=result=>{
    const req={result}
    queueMicrotask(()=>req.onsuccess())
    return req
  }
  const indexedDB={open:()=>request({transaction:()=>({objectStore:()=>({get:()=>request(key)})}),close(){}})}
  const calls=[],selected=[],container=new Element('main')
  const nodes=n=>[n,...n.children.flatMap(nodes)]
  let dialog,otherView,home
  const document={hidden:false,body:{append:d=>{dialog=d}},createElement(tag){
    const node=new Element(tag)
    if(tag==='dialog'){
      node.showModal=()=>{}
      node.close=()=>{node.onclose();dialog=null}
    }
    return node
  }}
  const other={name:'台式机',id:'2'.repeat(32),recover:async()=>null,
    connect:async()=>({call:async req=>{calls.push(req.action);return otherView}})}
  const window={crypto,indexedDB,DshDeviceHub:{companions:()=>[other]}}
  const fetch=async(url,opts)=>{
    const req=JSON.parse(opts.body)
    if(req.action==='challenge')return response(pc.challenge())
    const auth=pc.authenticate(req)
    calls.push(auth.input.action)
    return response(auth.reply(pc.view(auth.id)))
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/account-tree.js'),'utf8'),
    {window,crypto,indexedDB,document,fetch,atob,btoa,TextEncoder,TextDecoder,URL,AbortController,setTimeout,clearTimeout})
  const api=window.DshAccountTree
  const legacy=await api.signed(async body=>(await fetch('',{body:JSON.stringify(body)})).json(),key,{action:'claim',code:pc.invite()})
  pc.changeRole(legacy.device,'manager')
  pc.billing.manual={closed:false,orders:[]}
  pc.billing.services=[]
  otherView={...legacy,legacyUpgrade:upgrade?1:undefined,account:'other',host:other.id,hosts:[{id:other.id,name:other.name,grant:'existing'}],
    billing:{hosts:[{id:other.id,linkable:'existing'}],services:[]}}
  const mount=()=>api.mount(container,{connection:()=>({valid:()=>true,url:p=>p}),
    onImport:v=>{home=v},selectHost:h=>selected.push(h.id)})
  let hidden=true,measurements=0
  container.closest=selector=>hidden&&selector.includes('[hidden]')?{}:null
  container.getClientRects=()=>{measurements++;return hidden?[]:[{}]}
  const screen=mount()
  screen.tick(true)
  for(let i=0;i<100&&!home;i++)await delay(10)
  assert.equal(home.device,legacy.device)
  screen.tick(true)
  assert.equal(measurements,0)
  assert.deepEqual(calls,['claim','sync'])
  hidden=false
  screen.tick(true);await next()
  const allText=n=>nodes(n).map(el=>el.textContent).join(' ')
  assert.match(allText(container),/当前设备树的权限 · 管理设备/)
  assert.match(allText(container),/无需再次购买/)
  assert.match(allText(container),/其他已连接电脑.*台式机.*中转资格.*为当前设备树单独开通/)
  assert.equal(nodes(container).find(n=>n.className==='tree-purchase')?.tag,'details')
  assert.ok(!nodes(container).some(n=>n.role==='switch'))
  nodes(container).find(n=>n.textContent==='查看原因').onclick()
  if(upgrade){
    assert.match(allText(dialog),/台式机.*另一棵设备树.*请求升级并整合.*确认一次/)
    assert.doesNotMatch(allText(dialog),/绑定本设备树|设为管理设备/)
  }else assert.match(allText(dialog),/台式机.*另一棵设备树.*管理设备.*绑定本设备树.*整合/)
  assert.ok(allText(dialog).includes(home.device.slice(-6).toUpperCase()))
  assert.deepEqual(selected,[])
  nodes(dialog).find(n=>n.textContent==='切换到「台式机」').onclick()
  assert.deepEqual(selected,[other.id])
  assert.deepEqual(calls,['claim','sync','sync'])
  assert.equal(pc.manager(legacy.device),true)
  screen.destroy()
  if(!upgrade){
    otherView={...home,canConsolidate:true,account:'other',host:other.id,hosts:[{id:other.id,name:other.name}],billing:{hosts:[],services:[]}}
    const fresh=mount()
    home=null
    fresh.tick(true)
    for(let i=0;i<100&&!home;i++)await delay(10)
    fresh.tick(true);await next()
    nodes(container).find(n=>n.textContent==='整合电脑').onclick()
    assert.match(allText(dialog),/台式机.*加入.*笔记本.*自动备份并替换.*两台电脑都能管理.*不占用中转名额/)
    assert.doesNotMatch(allText(dialog),/整合并开启中转/)
    nodes(dialog).find(n=>n.textContent==='取消').onclick()
    assert.deepEqual(calls.slice(3),['sync','sync'])
    fresh.destroy()
  }
})

function reminderFixture(snapshot, options = {}) {
  const home = new Element('div'), saved = options.saved || new Map(), opened = []
  const storage = {getItem:key=>saved.get(key), setItem:(key,value)=>saved.set(key,value)}
  const bridge = {
    cloudRelayRegistration:()=>snapshot?.status||'none', refreshCloudRelayRegistration(){},
    cloudRelayUnreadMessages:()=>snapshot?.unread??-1, cloudRelayReminder:()=>JSON.stringify(snapshot),
    openCloudRelayInbox:()=>opened.push('inbox'), openCloudRelayOrderInbox:()=>opened.push('order-inbox'),
    openCloudRelayManagement:()=>opened.push('manage')
  }
  const h = harness(options.fetch || (()=>assert.fail('No host needed')), {
    service:true,home,storage,bridge,clock:options.clock,hidden:true,
    route:()=>({connected:!!options.fetch})
  })
  const [panel] = home.children
  return {...h, saved, opened, panel, change(value){snapshot=value; h.tick()},
    titles:()=>panel.children.map(row=>row.firstChild.firstChild.textContent),
    dismiss:i=>panel.children[i].children[1].events.click(),
    open:i=>panel.children[i].firstChild.events.click()}
}

test('App home keeps draft and both inbox actions usable without a host, dismisses per order and latest operator message',()=>{
  const draft={status:'draft',orderScope:'a'.repeat(32),inboxScope:'b'.repeat(32),orderUnread:2,unread:1,orderLatest:5,inboxLatest:2}
  const h=reminderFixture(draft)
  assert.match(h.titles()[0],/当前申请有 2 条/)
  assert.match(h.titles()[1],/云中转有 1 条/)
  assert.match(h.titles()[2],/还未提交.*若已付款.*勿重复付款/)
  h.open(0);h.open(1);h.open(2)
  assert.deepEqual(h.opened,['order-inbox','inbox','manage'])
  h.nodes().find(node=>node.textContent==='当前申请 · 2 条未读').events.click()
  assert.equal(h.opened.at(-1),'order-inbox')
  h.dismiss(0);h.dismiss(0);h.dismiss(0)
  h.tick();assert.equal(h.panel.hidden,true)
  h.component.destroy()
  const reopened=reminderFixture(draft,{saved:h.saved})
  assert.equal(reopened.panel.hidden,true)
  reopened.change({...draft,orderLatest:10})
  assert.equal(reopened.titles().length,1)
  reopened.change({...draft,orderScope:'c'.repeat(32),orderUnread:0})
  assert.match(reopened.titles()[0],/未提交/)
  reopened.change({...draft,status:'submitted'})
  assert.equal(reopened.panel.hidden,true)
  reopened.change(null)
  assert.equal(reopened.panel.hidden,true)
  reopened.component.destroy()
})

test('expired draft still offers contact for the original order after dismissal of the unsubmitted reminder',()=>{
  const draft={status:'draft',orderScope:'a'.repeat(32),inboxScope:'a'.repeat(32)}
  const h=reminderFixture(draft)
  h.dismiss(0)
  const expired={...draft,status:'expired',expiredDraft:true}
  h.change(expired)
  assert.match(h.titles()[0],/申请编号已过期.*若已付款.*保留付款记录.*勿重复付款/)
  h.open(0)
  assert.deepEqual(h.opened,['inbox'])
  assert.ok(h.nodes().some(node=>node.textContent==='查看原申请'))
  h.dismiss(0);h.tick()
  assert.equal(h.panel.hidden,true)
  h.change({...expired,orderScope:'c'.repeat(32)})
  h.open(0)
  assert.deepEqual(h.opened,['inbox','order-inbox'])
  h.component.destroy()
})

test('expiry reminders follow server time, service changes, renewal submission and the 7/3/1 day thresholds',()=>{
  const day=86400000,expiresAt=Date.now()+10*day
  let now=expiresAt-9*day
  class Clock extends Date {static now(){return now}}
  const record={status:'renewable',orderScope:'a'.repeat(32),inboxScope:'a'.repeat(32),clockOffset:day,expiresAt}
  const h=reminderFixture(record,{clock:Clock})
  assert.equal(h.panel.hidden,true)
  for(const [left,expected] of [[7,/7 天内/],[3,/3 天内/],[1,/24 小时内/],[0,/已到期/]]){
    now=expiresAt-(left+1)*day
    h.tick()
    assert.match(h.titles()[0],expected)
    h.open(0);assert.equal(h.opened.at(-1),'manage')
    h.dismiss(0);h.tick();assert.equal(h.panel.hidden,true)
  }
  h.change({...record,expiresAt:expiresAt+day,status:'submitted',renewalPending:true})
  assert.equal(h.panel.hidden,true)
  h.change({...record,expiresAt:expiresAt+day})
  assert.match(h.titles()[0],/24 小时内/)
  h.change({...record,expiresAt:expiresAt+30*day})
  assert.equal(h.panel.hidden,true)
  h.change({...record,inboxScope:'b'.repeat(32)})
  assert.match(h.titles()[0],/已到期/)
  h.change(null)
  assert.equal(h.panel.hidden,true)
  h.component.destroy()
})

test('an official host expiry is checked sparingly outside settings without a local registration, never retained for another host',async()=>{
  let now=Date.now(),reads=0
  class Clock extends Date {static now(){return now}}
  const host={...initial,configured:true,server:'https://relay-pilot.blankalwaysgoeson.site',expiresAt:now+86400000,fingerprint:'a'.repeat(64)}
  const h=reminderFixture(null,{clock:Clock,fetch:async(url,options)=>{
    assert.equal(options.redirect,'error')
    reads++
    return response(url.includes('a.test')?host:{...host,server:'https://other.test'})
  }})
  await next()
  assert.match(h.titles()[0],/此主机的云中转/)
  h.open(0);assert.deepEqual(h.opened,['manage'])
  now+=14*60000;h.tick();await next();assert.equal(reads,1)
  now+=60000;h.tick();await next();assert.equal(reads,2)
  h.switchHost()
  assert.equal(h.panel.hidden,true)
  await next();assert.equal(h.panel.hidden,true)
  assert.doesNotMatch(JSON.stringify([...h.saved]),/Bearer|a-mock|https:/)
  h.component.destroy()
})

test('automatic activation follows a verified LAN host after an address change but rejects missing verification and changed authorization',async()=>{
  const file=JSON.stringify({type:'dsh-remote-relay-activation',version:1,code:'dsra_'+'a'.repeat(16)+'.'+'b'.repeat(43),expiresAt:Date.now()+600000})
  let now=Date.now(),state='none',ticket,pairingHostId='c'.repeat(32),authorization='Bearer same'
  const saved=new Map(),posts=[]
  class Clock extends Date {static now(){return now}}
  const bridge={cloudRelayRegistration:()=>state,refreshCloudRelayRegistration(){},openCloudRelayAutomaticCheckout:value=>{ticket=value},
    cloudRelayAutomaticActivation:value=>value===ticket?file:null,refreshCloudRelayAutomaticActivation(){}}
  const h=harness(async(url,options)=>{
    if(options.method==='POST')posts.push(url)
    return response({...initial,activationImport:true,canPairLocally:true})
  },{service:true,clock:Clock,bridge,route:()=>({headers:{authorization},pairingHostId}),
    storage:{getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)}})
  await next()
  h.nodes().find(node=>node.textContent==='开通并自动配置此主机').events.click({preventDefault(){}})
  for(let i=0;i<80&&!ticket;i++)await delay(3)
  assert.ok(ticket)
  assert.doesNotMatch(JSON.stringify([...saved]),/Bearer|same|a\.test|c{32}/)
  state='approved'
  for(const [id,auth] of [['','same'],['d'.repeat(32),'same'],['c'.repeat(32),'different']]){
    pairingHostId=id;authorization='Bearer '+auth;now+=13000;h.switchHost();await next()
    h.tick();await delay(20)
    assert.equal(posts.length,0)
  }
  authorization='Bearer same';now+=13000;h.switchHost('c')
  for(let i=0;i<80&&!posts.length;i++){await delay(3);h.tick()}
  assert.deepEqual(posts,['https://c.test/relay'])
  h.component.destroy()
})

test('automatic checkout only submits the approved activation to the originally selected host', async () => {
  const activation={type:'dsh-remote-relay-activation',version:1,code:'dsra_'+'a'.repeat(16)+'.'+'b'.repeat(43),expiresAt:Date.now()+60000}
  const storage=new Map(), posts=[], probes=[]
  let state='none', ticket, file=null, now=Date.now()
  class Clock extends Date {static now(){return now}}
  const bridge={cloudRelayRegistration:()=>state,refreshCloudRelayRegistration(){},openCloudRelayAutomaticCheckout(value){ticket=value},
    cloudRelayAutomaticActivation(value){return value===ticket?file:null},refreshCloudRelayAutomaticActivation(value){probes.push(value)}}
  const h=harness(async(url,options)=>{
    if(options.method==='POST')posts.push([url,JSON.parse(options.body)])
    return response({...initial,activationImport:true,canPairLocally:true,...(options.method==='POST'?{configured:true,enabled:true,activationId:'c'.repeat(32)}:{})})
  },{service:true,bridge,clock:Clock,storage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)}})
  async function waitFor(predicate) {
    for(let tries=0;tries<60&&!predicate();tries++){await delay(3);h.tick()}
    assert.ok(predicate())
  }
  await next();await next()
  h.nodes().find(node=>node.textContent==='开通并自动配置此主机').events.click({preventDefault(){}})
  await waitFor(()=>ticket)
  assert.match(ticket,/^[a-f0-9]{32}$/)
  assert.doesNotMatch(JSON.stringify([...storage]),/Bearer|a-mock|dsra_/)
  state='submitted';h.tick();await waitFor(()=>probes.length===1)
  assert.deepEqual(probes,[ticket]);assert.equal(posts.length,0)
  state='approved';file=JSON.stringify(activation)
  now+=13000;h.switchHost();await delay(25)
  assert.equal(posts.length,0)
  now+=13000;h.switchHost('a');await waitFor(()=>posts.length===1)
  assert.deepEqual(posts,[['https://a.test/relay',{action:'activate-file',activation}]])
  assert.equal(storage.size,0)
  now+=13000;h.tick();await next();assert.equal(posts.length,1)
  h.component.destroy()
})

test('relay activation imports on either surface and retains manual setup after an invalid or rejected file', async () => {
  const activation = { type: 'dsh-remote-relay-activation', version: 1, code: 'dsra_' + 'a'.repeat(16) + '.' + 'b'.repeat(43), expiresAt: Date.now() + 60000 }
  for (const service of [false, true]) {
    let reject = true
    const posts = [], h = harness(async (_url, options) => {
      if (options.method !== 'POST') return response({ ...initial, activationImport: true, canPairLocally: true })
      posts.push(JSON.parse(options.body))
      return reject ? response({ error: 'ACTIVATION_FILE_EXPIRED' }, 409) :
        response({ ...initial, activationImport: true, canPairLocally: true, enabled: true, activationId: 'a'.repeat(32) })
    }, { service })
    await next(); await next()
    const picker = h.nodes().find(node => node.name === 'relay-activation')
    const select = async value => {
      const contents = JSON.stringify(value)
      picker.files = [{ size: contents.length, text: async () => contents }]
      await picker.events.change()
    }
    await select({ ...activation, server: 'https://other.test' })
    assert.equal(posts.length, 0)
    await select(activation)
    assert.deepEqual(posts, [{ action: 'activate-file', activation }])
    assert.equal(h.nodes().find(node => node.tag === 'details').open, true)
    assert.ok(h.nodes().some(node => node.textContent.includes('激活文件已过期')))
    assert.equal(h.nodes().find(node => node.name === 'relay-key').disabled, false)
    reject = false
    await select(activation)
    assert.ok(h.nodes().some(node => node.textContent.includes('主机已绑定')))
    assert.equal(posts.length, 2)
    h.component.destroy()
  }
})

test('phone can await host approval, then offer manual setup when public verification fails', async () => {
  const requestId = 'a'.repeat(32)
  const activation = { type: 'dsh-remote-relay-activation', version: 1, code: 'dsra_' + 'a'.repeat(16) + '.' + 'b'.repeat(43), expiresAt: Date.now() + 60000 }
  let status = { ...initial, activationImport: true, canManage: false, canPairLocally: true }
  let syncCalls = 0
  const h = harness(async (_url, options) => {
    if (options.method === 'POST') status = { ...status, activationRequest: { id: requestId, phase: 'pending' } }
    return response(status)
  }, { service: true, syncActivation: async () => { syncCalls++; return { ok: false } } })
  await next(); await next()
  const picker = h.nodes().find(node => node.name === 'relay-activation')
  picker.files = [{ size: 200, text: async () => JSON.stringify(activation) }]
  await picker.events.change()
  assert.ok(h.nodes().some(node => node.textContent.includes('管理页确认')))
  assert.equal(syncCalls, 0)
  status = { ...status, activationId: requestId, enabled: true, activationRequest: { id: requestId, phase: 'bound' } }
  await h.component.refresh()
  await next()
  assert.equal(syncCalls, 1)
  assert.ok(h.nodes().some(node => node.textContent.includes('手机配置未完成')))
  assert.equal(h.nodes().find(node => node.tag === 'details').open, true)
  h.component.destroy()
})

test('a received inbox activation never changes the host until confirmed and remains retryable on failure', async () => {
  const activation = { type: 'dsh-remote-relay-activation', version: 1, code: 'dsra_' + 'a'.repeat(16) + '.' + 'b'.repeat(43), expiresAt: Date.now() + 60000 }
  const posts = []
  let accepts = false
  const connected = { ...initial, activationImport: true, canPairLocally: true }
  const h = harness(async (url, options) => {
    if (options.method !== 'POST') return response(connected)
    posts.push({ url, payload: JSON.parse(options.body) })
    return accepts ? response({ ...connected, enabled: true }) : response({ error: 'ENROLLMENT_CONNECTION_FAILED' }, 503)
  }, { service: true })
  await next(); await next()
  h.component.receiveActivation(JSON.stringify(activation))
  await next(); await next()
  assert.equal(posts.length, 0)
  assert.ok(h.nodes().some(node => node.textContent.includes('当前主机：a.test')))
  h.switchHost(); await next(); await next()
  assert.ok(h.nodes().some(node => node.textContent.includes('当前主机：b.test')))
  const apply = h.nodes().find(node => node.textContent === '应用到此主机')
  await apply.events.click()
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0], { url: 'https://b.test/relay', payload: { action: 'activate-file', activation } })
  assert.equal(h.nodes().find(node => node.tag === 'details').open, true)
  accepts = true
  await apply.events.click()
  assert.equal(posts.length, 2)
  assert.equal(h.nodes().find(node => node.className === 'relay-inbox-offer').hidden, true)
  h.component.destroy()
})

test('connection category uses the active route before the host relay plan', () => {
  const h = harness(async () => response(initial))
  const { connectionCategory } = h.root.DshRelaySettings
  const base = 'https://public.test'
  const status = {
    supported: true, publicUrl: base + '/', server: new URL(h.root.DshSponsor.applicationUrl).origin,
  }

  assert.equal(connectionCategory({ ...status, canPairLocally: true, quotaPeriod: 'month' }, 'http://127.0.0.1:8787'), 'direct')
  assert.equal(connectionCategory({ ...status, quotaPeriod: 'month' }, 'https://elsewhere.test'), 'unknown')
  assert.equal(connectionCategory({ ...status, quotaPeriod: 'month', displayPlan: 'early-test' }, base), 'basic')
  assert.equal(connectionCategory({ ...status, daily: { period: 'month' } }, base), 'basic')
  assert.equal(connectionCategory({ ...status, displayPlan: 'early-test' }, base), 'early-test')
  assert.equal(connectionCategory({ ...status, server: 'https://custom-control.test' }, base), 'self-hosted')
  assert.equal(connectionCategory(status, base), 'relay')
  assert.equal(connectionCategory({ supported: true, publicUrl: 'invalid' }, base), 'unknown')
  assert.equal(connectionCategory(null, base), 'unknown')
  h.component.destroy()
})

test('App requests only a billing session for a bound gateway, never on mount, and drops a reply after switching hosts',async()=>{
 const launched=[],posts=[]
 const bridge={openCloudRelayHostBilling:session=>launched.push(session),cloudRelayRegistration:()=> 'none',refreshCloudRelayRegistration(){}}
 const id='R'+'A'.repeat(16),token='hr1.'+'a'.repeat(43)
 let release
 const h=harness(async(url,options)=>{
   if(options.method==='POST'){
     posts.push(JSON.parse(options.body))
     if(posts.length===2)await new Promise(resolve=>{release=resolve})
     return response({id,token})
   }
   return response({...initial,configured:true,enabled:true,phase:'online'})
 },{service:true,bridge})
 await next();await next()
 const button=()=>h.nodes().find(n=>!n.hidden&&n.textContent==='通过主机续费')
 assert.equal(posts.length,0)
 button().events.click();await next()
 assert.deepEqual(posts,[{action:'host-billing'}])
 assert.deepEqual(launched,[id+'.'+token])
 assert.ok(!h.nodes().some(n=>n.textContent.includes(token)))
 button().events.click();await next()
 h.switchHost();release();await next()
 assert.equal(launched.length,1)
 h.component.destroy()
})

test('relay names the active connection group independently of the saved application and navigates without a POST',async()=>{
 let summary={group:'开发机 <A>',addresses:2,automatic:true}, opened=0
 const h=harness(async(url,options)=>{
   assert.notEqual(options.method,'POST')
   return response(initial)
 },{service:true,hostSummary:()=>summary,manageHosts:()=>opened++})
 await next()
 const display=()=>h.nodes().map(n=>n.textContent).join('|')
 assert.match(display(),/开发机 <A>\|2 个地址 · 自动择优/)
 assert.match(display(),/本机保存的申请/)
 h.nodes().find(n=>n.textContent==='切换主机').events.click()
 assert.equal(opened,1)
 summary={...summary,changing:true};h.tick()
 assert.match(display(),/当前连接与选中的组不同/)
 summary={group:'笔记本',addresses:1,automatic:false};h.switchHost()
 assert.match(display(),/笔记本\|1 个地址 · 手动选择/)
 assert.doesNotMatch(display(),/开发机|Bearer|mock/)
 h.root.I18N.lang='en';h.tick()
 assert.match(display(),/1 address · Manual/)
 summary=null;h.tick()
 assert.match(display(),/Temporary connection/)
 assert.doesNotMatch(display(),/笔记本/)
 h.component.destroy()
})

test('App hub distinguishes verified host binding from this device’s application status',async()=>{
 let registration='idle',reads=0,host=initial,expiry=0,addPacks=false
 const opened=[]
 const bridge={cloudRelayRegistration:()=>registration,refreshCloudRelayRegistration(){reads++;registration='loading'},
  cloudRelayRegistrationExpiresAt:()=>expiry,cloudRelayRegistrationCanAddPacks:()=>addPacks,
  openCloudRelay(){opened.push('plans')},openCloudRelayManagement(){opened.push('management')}}
 const h=harness(async()=>response(host),{service:true,bridge})
 const find=value=>h.nodes().find(node=>!node.hidden&&node.textContent===value)
 const has=value=>!!find(value)
 assert.equal(reads,1)
 await next();await next()
 assert.ok(has('此主机未绑定'))
 assert.ok(has('查询已有申请'))
 assert.ok(!has('查看套餐并开通'))
 registration='submitted';h.tick()
 assert.ok(has('已提交 · 等待审核'))
 assert.ok(!has('查看套餐并开通'))
 assert.ok(has('查看审核进度'))
 registration='none';h.tick()
 assert.ok(has('查看套餐并开通'))
 assert.equal(find('查询与续费').href,'https://relay-pilot.blankalwaysgoeson.site/sponsor/#manage')
 for(const label of ['查看套餐并开通','查询与续费'])find(label).events.click({preventDefault(){}})
 assert.deepEqual(opened,['plans','management'])
 host={...initial,configured:true,enabled:true,displayPlan:'early-test',phase:'online'};await h.component.refresh()
 assert.ok(has('主机中转在线'))
 assert.ok(has('特殊先行测试用户'))
 assert.ok(!has('查看套餐并开通'))
 assert.ok(has('查询已有申请'))
 expiry=Date.parse('2028-12-31T20:00:00Z')
 registration='renewable';h.tick()
 assert.ok(h.nodes().some(node=>/服务有效期至 2029\/1\/1.*北京时间/.test(node.textContent)))
 find('续费').events.click({preventDefault(){}})
 assert.deepEqual(opened,['plans','management','management'])
 bridge.openCloudRelayRenewal=()=>opened.push('renew')
 bridge.openCloudRelayAddPacks=()=>opened.push('packs')
 addPacks=true;h.tick()
 for(const label of ['续费'])find(label).events.click({preventDefault(){}})
 assert.deepEqual(opened.slice(-1),['renew'])
 bridge.cloudRelayReminder=()=>JSON.stringify({renewalPending:true,addonPending:true})
 h.tick()
 assert.ok(has('查看续费订单')&&!has('查看加购订单'))
 delete bridge.cloudRelayReminder
 addPacks=false
 registration='approved';h.tick()
 assert.ok(has('查看云中转资格'))
 addPacks=true;h.tick()
 assert.ok(!has('购买流量包'))
 registration='unavailable';h.tick()
 assert.ok(has('查询已有申请'))
 assert.ok(!h.nodes().some(node=>node.textContent.includes('服务有效期至')))
 host={...initial,legacyAvailable:true};await h.component.refresh()
 assert.ok(has('已有登记的试用连接'))
 h.component.destroy()
})

test('App hub does not label a refused status lookup or a quota cap as unbound',async()=>{
 const bridge={cloudRelayRegistration:()=> 'none',refreshCloudRelayRegistration(){}}
 for(const [status,body,label] of [[401,{error:'unauthorized'},'状态读取失败'],[429,{daily:{period:'month',unavailable:true}},'旧版中转暂不可用']]){
  const h=harness(async()=>response(body,status),{service:true,bridge})
  await next();await next()
  const labels=h.nodes().map(node=>node.textContent)
  assert.ok(labels.includes(label))
  assert.ok(!labels.includes('查看套餐并开通'))
  assert.ok(!labels.includes('此主机未绑定'))
  h.component.destroy()
 }
})
test('App hub shows the inbox count independently of host availability and opens the private inbox',async()=>{
 let unread=2,opened=0
 const bridge={cloudRelayRegistration:()=> 'unavailable',refreshCloudRelayRegistration(){},cloudRelayUnreadMessages:()=>unread,openCloudRelayInbox(){opened++}}
 const h=harness(async()=>response({error:'unauthorized'},401),{service:true,bridge})
 await next();await next()
 const inbox=h.nodes().find(node=>node.textContent==='站内消息 · 2 条未读')
 assert.equal(inbox.hidden,false)
 inbox.events.click()
 assert.equal(opened,1)
 unread=0;h.tick()
 assert.equal(inbox.textContent,'站内消息')
 h.component.destroy()
})
test('relay settings clears secrets, never retries a POST, and ignores stale activation results after switching hosts',async()=>{
  const calls=[];let resolvePost
  const h=harness(async(url,options)=>{
    calls.push({url,options})
    if(options.method==='POST')return new Promise(resolve=>{resolvePost=resolve})
    return response(initial)
  })
  await next();await next()
  const key=h.nodes().find(node=>node.name==='relay-key'),form=h.nodes().find(node=>node.tag==='form')
  key.value='dsrp_1122334455667788.'+'a'.repeat(43)
  form.events.submit({preventDefault(){}})
  assert.equal(key.value,'')
  assert.equal(calls.filter(call=>call.options.method==='POST').length,1)
  assert.ok(calls.at(-1).url.startsWith('https://a.test'))
  key.value='leftover secret';h.switchHost()
  assert.equal(key.value,'')
  resolvePost(response({...initial,configured:true,enabled:true,publicUrl:'https://old.test',phase:'online'}))
  await next();await next()
  assert.ok(!h.nodes().some(node=>node.href==='https://old.test'))
  assert.equal(calls.filter(call=>call.options.method==='POST').length,1)
  h.component.destroy()
})
test('relay settings shows recorded usage without a quota bar and requires an explicit admin token only for management',async()=>{
  const calls=[]
  const h=harness(async(url,options)=>{calls.push({url,options});return response({...initial,canManage:false,configured:true,enabled:true,phase:'quota-exceeded',publicUrl:'https://alpha.test',fingerprint:'abcdef0123456789',daily:{limitBytes:5e9,usedBytes:5e9,remainingBytes:0,exhausted:true}})})
  await next();await next()
  assert.ok(h.nodes().some(node=>String(node.textContent).includes('5.00 GB')))
  assert.ok(h.nodes().some(node=>node.textContent==='旧版中转暂不可用'))
  assert.ok(!h.nodes().some(node=>node.tag==='progress'||String(node.textContent).includes('/ 5.00 GB')))
  const admin=h.nodes().find(node=>node.name==='relay-admin'),toggle=h.nodes().find(node=>node.tag==='button'&&node.textContent==='暂停本机中转')
  admin.value='one-operation-mock-admin';toggle.events.click()
  assert.equal(admin.value,'')
  await next()
  assert.equal(calls.at(-1).options.headers.authorization,'Bearer one-operation-mock-admin')
  h.component.destroy()
})

test('relay status distinguishes expired credentials, missing routes and invalid responses, then recovers on refresh',async()=>{
  for(const [status,body,message] of [[401,{error:'unauthorized'},'访问令牌无效'],[404,{},'升级到'],[200,{},'尚不支持云中转']]){
    let healthy=false
    const h=harness(async()=>response(healthy?initial:body,healthy?200:status))
    await next();await next()
    assert.ok(h.nodes().some(node=>node.textContent.includes(message)),String(status))
    assert.ok(h.nodes().some(node=>node.textContent==='状态读取失败'))
    assert.ok(!h.nodes().some(node=>node.textContent==='尚未开通'))
    healthy=true;await h.component.refresh()
    assert.ok(h.nodes().some(node=>node.textContent==='已停用'))
    assert.ok(!h.nodes().some(node=>node.textContent.includes(message)))
    h.component.destroy()
  }
})

test('failed relay reads back off; successful state is preserved during a later outage',async()=>{
  let available=true,calls=0
  const h=harness(async()=>{calls++;if(!available)throw Error('offline');return response({...initial,phase:'online',configured:true})})
  await next();await next();assert.equal(calls,1)
  available=false;await h.component.refresh();assert.equal(calls,2)
  assert.ok(h.nodes().some(node=>node.textContent==='主机中转在线'))
  assert.ok(h.nodes().some(node=>node.textContent.includes('暂时无法连接主机')))
  for(let i=0;i<10;i++)h.tick()
  assert.equal(calls,2)
  available=true;await h.component.refresh();assert.equal(calls,3)
  h.component.destroy()
})

test('relay settings distinguishes service-month quota from the legacy daily allowance',async()=>{
  const h=harness(async()=>response({...initial,configured:true,phase:'quota-exceeded',daily:{period:'month',usedBytes:5e9,limitBytes:5e9,remainingBytes:0,exhausted:true}}))
  await next();await next()
  assert.ok(h.nodes().some(node=>node.textContent==='旧版中转暂不可用'))
  assert.ok(h.nodes().some(node=>node.textContent.includes('本期流量  5.00 GB')))
  assert.ok(!h.nodes().some(node=>node.textContent.includes('零点')||node.textContent.includes('每天 00:00')))
  h.component.destroy()
})

test('no obsolete quota is shown before the first cloud usage update',async()=>{
  const h=harness(async()=>response({...initial,configured:true,phase:'connecting',quotaPeriod:'month',monthlyLimitBytes:5e9,fileTransfer:false,quotaPending:true}))
  await next();await next()
  assert.ok(!h.nodes().some(node=>/基础流量|5 GB|流量包/.test(node.textContent)))
  assert.ok(h.nodes().some(node=>node.textContent.includes('等待流量统计更新')))
  h.component.destroy()
})

test('a host with encryption disabled shows its policy notice without an upsell',async()=>{
  const h=harness(async()=>response({...initial,configured:true,enabled:true,phase:'online',quotaPeriod:'month',monthlyLimitBytes:5e9,fileTransfer:false,e2ee:{allowed:false}}),{service:true})
  await next();await next()
  assert.ok(h.nodes().some(node=>!node.hidden&&node.textContent==='当前主机未开放端到端加密'))
  const textNode=h.nodes().find(node=>node.textContent.includes('主机版本和本机加密策略'))
  assert.ok(textNode,'E2EE notice text is rendered')
  const section=h.nodes().find(node=>node.children.includes(textNode))
  assert.equal(section.hidden,false)
  h.component.destroy()
})

test('a basic monthly plan supporting encryption hides the unavailable notice without a pack',async()=>{
  const h=harness(async()=>response({...initial,configured:true,enabled:true,phase:'online',quotaPeriod:'month',monthlyLimitBytes:5e9,fileTransfer:false,e2ee:{allowed:true,configured:true}}),{service:true})
  await next();await next()
  const textNode=h.nodes().find(node=>node.textContent.includes('主机版本和本机加密策略'))
  const section=h.nodes().find(node=>node.children.includes(textNode))
  assert.equal(section.hidden,true)
  h.component.destroy()
})

test('early tester shows a replacement plan and authorized expiry',async()=>{
  const h=harness(async()=>response({...initial,configured:true,quotaPeriod:'day',displayPlan:'early-test',
    fingerprint:'abcdef0123456789',expiresAt:Date.parse('2028-12-31T23:59:00+08:00')}))
  await next();await next()
  assert.ok(h.nodes().some(node=>!node.hidden&&node.textContent==='特殊先行测试用户'))
  assert.ok(h.nodes().some(node=>node.textContent.includes('有效期至')&&node.textContent.includes('2028')))
  assert.ok(!h.nodes().some(node=>!node.hidden&&node.textContent.includes('基础中转 ·')))
  h.component.destroy()
})

test('host guide follows only the displayed connection code and clears it on a host change',async()=>{
  let setupId,activity=[]
  const h=harness(async()=>response({...initial,configured:true,enabled:true,phase:'online',
    canManageDevices:true,e2ee:{configured:true},pairingActivity:activity}),{
    phonePairingCode:async id=>{setupId=id;return '<svg></svg>'},deviceManagement:false,
  })
  await next()
  const add=h.nodes().find(node=>node.textContent==='添加手机并显示连接码')
  await add.events.click()
  await next()
  assert.match(setupId,/^[a-f0-9]{32}$/)
  const progress=h.nodes().find(node=>node.textContent==='等待手机扫码并确认…')
  const createdAt=Date.now()
  activity=[{setupId:'f'.repeat(32),createdAt,firstPublicAccessAt:createdAt}]
  await h.component.refresh()
  assert.match(progress.textContent,/等待手机扫码/)
  activity.push({setupId,createdAt,firstPublicAccessAt:null})
  await h.component.refresh()
  assert.match(progress.textContent,/电脑已收到配对/)
  activity.at(-1).firstPublicAccessAt=createdAt
  await h.component.refresh()
  assert.match(progress.textContent,/手机已从公网访问/)
  h.switchHost()
  assert.equal(progress.textContent,'')
  assert.equal(add.disabled,false)
  h.component.destroy()
})
