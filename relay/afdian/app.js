'use strict'
;(() => {
  const $ = id => document.getElementById(id)
  const dialog = document.querySelector('dialog')
  const esc = x => String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
  const date = t => new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,dateStyle:'medium',timeStyle:'short'})
  const valid = key => typeof key==='string' && /^dsw_[A-Za-z0-9_-]{43}$/.test(key)
  const storage = 'dsh.relay.afdian.v1'
  function storedSecret(){
    try{return JSON.parse(localStorage.getItem(storage))?.secret}catch{return null}
  }
  // Old tabs can still have unfinished checkouts. Never erase them on a read.
  let previous=storedSecret(), secret=valid(previous)?previous:'', data, busy=false
  function save(key){
    if(key===secret)return
    secret=key
    try{
      if(storedSecret()!==previous)throw Error('changed')
      localStorage.setItem(storage,JSON.stringify({secret}))
      previous=secret
      $('storage').textContent='凭证已保存在此浏览器。请另存一份。'
    }catch{
      $('storage').textContent='此浏览器无法保存，或其他标签页已切换账户。当前记录仅在本页可见，请备份凭证。'
    }
  }
  const errors={
    ORDER_REVIEW:'请核对凭证、爱发电账号、订单号和专属留言。若仍未到账，请稍后补查或联系运营，勿重复付款。',
    INVALID_ORDER:'请输入完整的爱发电订单号。', INVALID_WALLET:'请核对原办理凭证。',
    INVALID_TREE:'请在原主机的「我的设备」中管理中转资格。',
    TREE_MISMATCH:'资格已绑定设备树，请在对应的「我的设备」中管理。',
    ALREADY_BOUND:'资格已激活，不能撤回。请刷新记录。',
    SALES_CLOSED:'已停止办理与新激活。', RATE_LIMIT:'操作过于频繁，请一分钟后再试。',
    ACTIVATION_UNAVAILABLE:'激活码暂不可用，请刷新资格记录。',
    UNKNOWN_TARGET:'资格记录已变更，请刷新核对。',
    NO_RECORD:'此凭证下还没查到订单。如已付款，可同时输入爱发电订单号补查。'
  }
  async function post(path,body={},token=secret){
    if(!valid(token))throw Error('INVALID_WALLET')
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),15000)
    try{
      const r=await fetch(path,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:abort.signal,
        headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)})
      const result=await r.json()
      if(!r.ok)throw Error(result.error)
      return result
    }finally{clearTimeout(timer)}
  }
  function buttons(){
    $('ok').disabled=$('recover').disabled=busy
    $('refresh').disabled=$('lookup').disabled=$('reveal').disabled=busy||!secret
  }
  async function run(job){
    if(busy)return
    busy=true
    buttons()
    $('problem').hidden=$('error').hidden=true
    try{await job()}catch(e){
      const node=$(dialog.open?'problem':'error')
      node.textContent=errors[e.message]||'暂时无法确认结果，请刷新记录或稍后重试。请勿重复付款。'
      node.hidden=false
      node.scrollIntoView({block:'nearest'})
    }finally{busy=false;buttons()}
  }
  function show(tab){
    document.querySelectorAll('[data-tab]').forEach(b=>{
      const active=b.dataset.tab===tab
      $(b.dataset.tab).hidden=!active
      if(active)b.setAttribute('aria-current','page')
      else b.removeAttribute('aria-current')
    })
  }
  for(const b of document.querySelectorAll('[data-tab],[data-go]'))b.onclick=()=>show(b.dataset.tab||b.dataset.go)
  function modal(title,html,ok,action){
    $('title').textContent=title
    $('content').innerHTML=html
    $('problem').hidden=true
    $('ok').textContent=ok||''
    $('ok').hidden=!ok
    $('ok').onclick=action?()=>run(action):null
    dialog.showModal()
    dialog.scrollTop=0
  }
  $('dismiss').onclick=()=>dialog.close()
  dialog.onclose=()=>{$('content').replaceChildren();$('ok').onclick=null}
  function copyBox(key){
    $('code').textContent=key
    $('copy').onclick=async()=>{
      try{await navigator.clipboard.writeText(key);$('copy').textContent='已复制'}
      catch{$('copy').textContent='请长按或选中文本复制'}
    }
  }
  const box='<code class="key mono" id="code"></code><button id="copy">复制</button>'
  $('reveal').onclick=()=>{
    if(!secret||busy)return
    modal('备份办理凭证','<p>凭证可查看本账户的订单和旧激活码，请勿转发。</p>'+box)
    copyBox(secret)
  }
  function lookup(number,key){
    if(!/^\d{12,64}$/.test(number))throw Error('INVALID_ORDER')
    return post('check',{trade:number},key)
  }
  $('restore').onsubmit=e=>{
    e.preventDefault()
    const {secret:input,trade}=e.target.elements, key=input.value.trim(), number=trade.value.trim()
    return run(async()=>{
      const result=await (number?lookup(number,key):post('state',{},key))
      if(!result.orders.length&&!result.hosts.length)throw Error('NO_RECORD')
      const warning=secret&&key!==secret?'将替换此浏览器保存的原账户，请先备份原凭证。':'只在信任的设备上保存凭证。'
      modal('核对账户 · '+result.note.slice(-8),'<p>已查到 '+result.orders.length+' 笔订单、'+result.hosts.length+' 份资格。'+warning+'</p>','保存凭证并查看',()=>{
        save(key)
        input.value=trade.value=''
        $('check').elements.trade.value=''
        dialog.close()
        show('orders')
        update(result,'办理记录已恢复。')
      })
    })
  }
  const labels={available:'未分配',pending:'待激活',bound:'已激活',held:'退款审核中',refunded:'已退款'}
  function legacy(h){
    // Legacy servers did not return a shared flag. A tree-aware response must opt out explicitly.
    return h && !h.detached && (h.shared===false || h.shared===undefined && data.treeServices!==1)
  }
  function name(h){
    return legacy(h)?esc(h.name):'设备树共享资格'
  }
  function order(o){
    const paid=o.units.reduce((n,u)=>n+u.paid,0)
    const amount=Number.isSafeInteger(paid)?' · ¥'+(paid/100).toFixed(2):''
    return '<article class="card"><h3>爱发电 · '+o.units.length+' 期'+amount+'</h3><p class="mono">'+esc(o.trade)+'</p><span class="small">入账于 '+date(o.at)+'</span>'+
      o.units.map((u,i)=>{
        const grant=data.hosts.find(h=>h.id===u.hostId)
        return '<div class="row entry"><span>第 '+(i+1)+' 期'+(grant?' · '+name(grant):'')+'</span><b>'+esc(labels[u.status]||'待核对')+'</b></div>'
      }).join('')+'</article>'
  }
  function grant(h,i){
    const details=h.pending?h.count+' 期待激活 · 尚未计时':date(h.expiresAt)+(h.count?' 到期':' 已到期')
    const title='<div class="row"><h3>'+name(h)+'</h3><span class="badge">'+(h.pending?'待激活':h.count?'服务中':'已到期')+'</span></div>'
    let help='在「我的设备 → 主机与云中转」查看和调整共享主机。', actions=''
    if(legacy(h)){
      help=h.pending&&data.closed?'已停止新激活。可撤回旧分配，或在「订单与退款」查看退款说明。':
        h.pending?'在原目标电脑使用旧激活码，成功后到「我的设备」选择「绑定本设备树」。':
          '在原电脑的「我的设备」选择「绑定本设备树」，保留原到期日。'
      if(h.pending&&!data.closed)actions+='<button class="soft" data-do="key">查看旧激活码</button>'
      if(!h.pending&&h.count)actions+='<button class="soft" data-do="key">原主机重新同步</button>'
      if(h.pending)actions+='<button data-do="cancel">撤回旧分配</button>'
    }
    return '<article class="card" data-i="'+i+'">'+title+'<p>'+details+'</p><p class="help">'+help+'</p>'+
      (actions?'<div class="row controls">'+actions+'</div>':'')+'</article>'
  }
  function update(value,notice=''){
    data=value
    $('identity').textContent='账户 · '+data.note.slice(-8)
    $('stats').hidden=false
    $('total').textContent=data.orders.length
    $('credits').textContent=data.available
    $('grants').textContent=data.hosts.length
    if(data.closed)notice+=' 已停止新办理和激活。原服务可用至到期，未激活部分可申请退款。'
    $('notice').textContent=notice.trim()
    $('notice').hidden=!notice
    $('history').innerHTML=data.orders.slice().reverse().map(order).join('')||'<p class="help">本账户尚无已核实订单。</p>'
    $('list').innerHTML=data.hosts.map(grant).join('')||'<p class="help">尚无中转资格。已有余额可在「我的设备」中分配。</p>'
    const refund=$('refund')
    refund.hidden=!/^[\w.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(data.contact)
    if(!refund.hidden){
      refund.textContent=data.contact
      refund.href='mailto:'+data.contact+'?subject='+encodeURIComponent('DSH Remote 云中转退款申请')+'&body='+encodeURIComponent('爱发电订单号\n付款时间\n实付金额\n申请退还第几期\n')
    }
  }
  $('list').onclick=e=>{
    const action=e.target.dataset.do
    if(!data||busy||!action)return
    const h=data.hosts[Number(e.target.closest('article')?.dataset.i)]
    if(!legacy(h))return
    if(action==='key'&&(h.pending?!data.closed:h.count))return run(async()=>{
      const {key}=await post('key',{id:h.id})
      modal(h.name+' · '+(h.pending?'旧激活码':'原主机同步密钥'),
        '<p>在原目标电脑的「云中转 → 手动配置中转密钥」中粘贴。请勿转发。</p>'+box+
        '<p>'+(h.pending?'首次成功绑定即开始计时。':'仅限保留原主机密钥的电脑同步到期日。')+'随后到「我的设备」选择「绑定本设备树」。</p>')
      copyBox(key)
    })
    if(action==='cancel'&&h.pending)modal('撤回旧分配','<p>'+name(h)+' 的旧激活码将失效，未激活期数将退回此账户。这不会自动退款。</p>','撤回并作废',async()=>{
      const value=await post('cancel',{id:h.id})
      dialog.close()
      update(value,'旧分配已撤回。请到「我的设备」管理余额。')
    })
  }
  $('check').onsubmit=e=>{
    e.preventDefault()
    return run(async()=>{
      update(await lookup(e.target.elements.trade.value.trim(),secret),'订单已核实。请在「我的设备」查看分配结果。')
      show('orders')
    })
  }
  function refresh(){
    if(secret&&!dialog.open&&!document.hidden)return run(async()=>update(await post('state')))
  }
  $('refresh').onclick=refresh
  document.addEventListener('visibilitychange',refresh)
  window.addEventListener('pageshow',e=>{if(e.persisted)refresh()})
  show(secret?'orders':'backup')
  buttons()
  refresh()
})()
