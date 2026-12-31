'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const read = file => fs.readFileSync(path.join(__dirname,'../relay/afdian',file),'utf8')
const html = read('index.html'), script = read('app.js')
const secret = 'dsw_'+'a'.repeat(43), other = 'dsw_'+'b'.repeat(43)
const trade = '000123456789012345'
const storage = 'dsh.relay.afdian.v1'
const grant = {id:'grant-a',name:'书房',count:1,pending:false,shared:true,expiresAt:1900000000000}
const state = {
  treeServices:1,closed:false,note:'DSH-'+'c'.repeat(32),available:1,hosts:[grant],
  orders:[{trade,at:1780000000000,units:[{status:'bound',paid:888,hostId:grant.id},{status:'available',paid:888}]}],
  contact:'support@example.test'
}

async function portal(saved,reply=()=>state){
  const calls=[],local=new Map()
  if(saved)local.set(storage,JSON.stringify(saved))
  const element=()=>({hidden:false,dataset:{},setAttribute(){},removeAttribute(){},scrollIntoView(){},replaceChildren(){this.innerHTML=''}})
  const els=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],element()]))
  const tabs=[...html.matchAll(/data-tab="([^"]+)"/g)].map(m=>({ ...element(),dataset:{tab:m[1]} }))
  els.restore.elements={secret:{value:''},trade:{value:''}}
  els.check.elements={trade:{value:''}}
  els.code=element();els.copy=element()
  const dialog={showModal(){this.open=true},close(){this.open=false;this.onclose()}}
  vm.runInNewContext(script,{
    AbortController,setTimeout,clearTimeout,
    window:{addEventListener(){}},
    localStorage:{getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v)},
    document:{getElementById:id=>els[id],querySelector:()=>dialog,querySelectorAll:()=>tabs,addEventListener(){}},
    fetch:async(route,options)=>{
      const body=JSON.parse(options.body)
      calls.push({route,body,authorization:options.headers.authorization})
      const result=reply(route,body)
      return {ok:!result.error,json:async()=>result}
    }
  })
  await new Promise(resolve=>setImmediate(resolve))
  return {els,calls,dialog,local,
    submit:form=>form.onsubmit({preventDefault(){},target:form}),
    action:(i,op)=>els.list.onclick({target:{dataset:{do:op},closest:()=>({dataset:{i:String(i)}})}})
  }
}

test('网页仅查单和处理存量资格，未保存凭证时不生成新账户或支付链接',async()=>{
  const {els,calls,local}=await portal()
  assert.equal(els.backup.hidden,false)
  assert.equal(els.reveal.disabled,true)
  assert.equal(els.lookup.disabled,true)
  assert.equal(local.size,0)
  assert.equal(calls.length,0)
  assert.doesNotMatch(script+html,/ifdian\.net|plan_id|去爱发电购买|post\('allocate'|确认分配|每期仅供一台/)
  assert.match(html,/我的设备 → 主机与云中转/)
  assert.match(html,/3 台主机开启中转，客户端数量不限/)
  assert.match(html,/每增购一份资格可再开 3 台/)
})

test('设备树资格只读，主机被移出、首台待激活或状态不完整时也不展示旧激活码',async()=>{
  const hosts=[grant,{...grant,pending:true},{...grant,detached:true,shared:false},{...grant,shared:undefined}]
  const saved={secret,drafts:[{name:'旧草稿'}],retry:{requestId:'legacy'}}
  const {els,calls,local,action}=await portal(saved,()=>({...state,hosts}))
  assert.equal(els.orders.hidden,false)
  assert.equal(els.grants.textContent,4)
  assert.equal(els.credits.textContent,1)
  assert.match(els.history.innerHTML,/设备树共享资格/)
  assert.match(els.history.innerHTML,/¥17\.76/)
  assert.doesNotMatch(els.list.innerHTML,/书房|data-do|激活码|同步密钥/)
  for(const i of hosts.keys())for(const op of ['key','cancel'])await action(i,op)
  assert.deepEqual(calls.map(c=>c.route),['state'])
  assert.deepEqual(JSON.parse(local.get(storage)),saved)
})

test('旧单可查看原码并确认撤回，已激活仅支持原机同步，停办禁用新激活',async()=>{
  const old={...grant,shared:undefined,pending:true,name:'<书房>'}
  let closed=false
  const {els,calls,action,dialog}=await portal({secret},route=>{
    if(route==='key')return {key:'fixture-activation-key'}
    return {...state,treeServices:undefined,closed,hosts:route==='cancel'?[]:[old,{...grant,shared:false}]}
  })
  assert.match(els.list.innerHTML,/&lt;书房&gt;/)
  assert.match(els.list.innerHTML,/原主机重新同步/)
  assert.match(els.list.innerHTML,/绑定本设备树/)
  await action(0,'key')
  assert.equal(els.code.textContent,'fixture-activation-key')
  dialog.close()
  await action(1,'cancel')
  assert.equal(dialog.open,false)
  closed=true
  await els.refresh.onclick()
  assert.doesNotMatch(els.list.innerHTML,/查看旧激活码/)
  await action(0,'key')
  await action(0,'cancel')
  assert.equal(dialog.open,true)
  assert.equal(calls.length,3)
  await els.ok.onclick()
  assert.deepEqual(calls.map(c=>c.route),['state','key','state','cancel'])
  assert.deepEqual(calls.at(-1).body,{id:'grant-a'})
  assert.doesNotMatch(els.list.innerHTML,/data-do/)
})

test('补查可与凭证恢复一并办理，确认切换前不改原账户，复查保留订单号前导零',async()=>{
  const {els,calls,local,submit}=await portal({secret},route=>route==='state'?{...state,orders:[],hosts:[]}:state)
  els.restore.elements.secret.value=other
  await submit(els.restore)
  assert.equal(els.error.hidden,false)
  els.restore.elements.trade.value=trade
  await submit(els.restore)
  assert.deepEqual(calls.at(-1),{route:'check',authorization:'Bearer '+other,body:{trade}})
  assert.equal(JSON.parse(local.get(storage)).secret,secret)
  await els.ok.onclick()
  assert.equal(JSON.parse(local.get(storage)).secret,other)
  assert.equal(els.restore.elements.secret.value,'')
  assert.match(els.history.innerHTML,new RegExp(trade))
  assert.equal(els.identity.textContent,'账户 · cccccccc')
  els.check.elements.trade.value=trade
  await submit(els.check)
  assert.deepEqual(calls.at(-1),{route:'check',authorization:'Bearer '+other,body:{trade}})
  assert.equal(els.refund.href.startsWith('mailto:support@example.test?'),true)
})
