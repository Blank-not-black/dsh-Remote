'use strict'
;(() => {
  const $ = id => document.getElementById(id)
  const dialog = document.querySelector('dialog')
  const esc = x => String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
  const date = t => new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,dateStyle:'medium',timeStyle:'short'})
  const random = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').slice(0,43)
  const valid = key => /^dsw_[A-Za-z0-9_-]{43}$/.test(key)
  const money = n => '¥'+(8.88*n).toFixed(2)
  const storage = 'dsh.relay.afdian.v1'
  function load(){
    try {return JSON.parse(localStorage.getItem(storage)) || {}} catch {return {}}
  }
  const saved = load()
  let secret = valid(saved.secret) ? saved.secret : 'dsw_'+random()
  let data, busy=false, drafts=[], counts={}, awaiting=null, retry=null
  let previous=saved.secret, message=''
  if(previous===secret){
    drafts=Array.isArray(saved.drafts)?saved.drafts:[]
    counts=saved.counts||{}
    awaiting=saved.awaiting
    retry=saved.retry
  }
  function save(){
    try {
      if(load().secret!==previous)throw Error('changed')
      localStorage.setItem(storage,JSON.stringify({secret,drafts,counts,awaiting,retry}))
      previous=secret
      $('storage').textContent='已保存在此浏览器。请另存一份，清除浏览器数据会清除本机凭证。'
    }catch{
      $('storage').textContent='本页无法保存记录或其他标签页已切换账户。请先备份凭证。'
    }
  }
  save()
  const errors = {
    ORDER_REVIEW:'订单尚未核实。请核对办理账户、付款账号、期数与留言，稍后重试或发邮件人工核对。请勿重复付款。',
    INVALID_ORDER:'请输入完整的爱发电订单号。', INVALID_WALLET:'请核对办理凭证。',
    TERM_LIMIT:'每台主机最多同时保留 3 期，包含正在使用的这一期。',
    HOST_ALREADY_CONFIGURED:'该主机已使用其他资格，不能重复续费。', ALREADY_BOUND:'主机已绑定，无法撤回。',
    DUPLICATE_NAME:'主机名重复，请换一个便于区分的名字。', INVALID_HOST_NAME:'请核对主机名，最多 36 个字符。',
    INSUFFICIENT_TERMS:'可用期数已变化，请刷新核对。', PILOT_FULL:'主机名额已满，请稍后刷新，暂勿购买。',
    SALES_CLOSED:'已停止付款与激活。', RATE_LIMIT:'操作过于频繁，请一分钟后再试。',
    ACTIVATION_UNAVAILABLE:'请刷新并核对主机状态。', UNKNOWN_TARGET:'主机记录已变更，请刷新核对。',
    NO_RECORD:'该凭证没有已核实的订单。如果刚付款，请稍后再试或邮件联系运营。'
  }
  async function post(path,body={},token=secret){
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),15000)
    try{
      const r=await fetch(path,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:abort.signal,
        headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)})
      const result=await r.json()
      if(!r.ok)throw Error(result.error)
      return result
    }finally{clearTimeout(timer)}
  }
  async function run(job){
    if(busy)return
    busy=true
    $('refresh').disabled=$('ok').disabled=$('proceed').disabled=true
    $('problem').hidden=$('error').hidden=true
    try{await job()}catch(e){
      const node=$(dialog.open?'problem':'error')
      node.textContent=errors[e.message]||'暂时无法确认结果，请刷新核对或稍后重试。请勿重复付款。'
      node.hidden=false
      node.scrollIntoView({block:'nearest'})
    }finally{
      busy=false
      $('refresh').disabled=$('ok').disabled=false
      if(data)summary()
    }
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
    $('ok').textContent=ok
    $('ok').hidden=!ok
    $('ok').onclick=()=>run(action)
    if(!dialog.open)dialog.showModal()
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
    modal('备份办理凭证','<p>请保存到密码管理器。凭证可操作此账户全部服务期，请勿转发。</p>'+box)
    copyBox(secret)
  }
  $('restore').onsubmit=e=>{
    e.preventDefault()
    const input=e.target.elements.secret, key=input.value.trim()
    run(async()=>{
      if(!valid(key))throw Error('INVALID_WALLET')
      const result=await post('state',{},key)
      if(!result.orders.length)throw Error('NO_RECORD')
      input.value=''
      modal('切换到 '+result.note.slice(-8),'<p>已查到 '+result.orders.length+' 笔订单、'+result.hosts.length+' 台主机。切换将覆盖本浏览器保存的账户与草稿，请先备份当前凭证。</p>','已备份，切换账户',()=>{
        secret=key;drafts=[];counts={};awaiting=retry=null
        dialog.close();show('devices');update(result,'办理记录已恢复。')
      })
    })
  }
  function hosts(){return data.hosts.concat(drafts)}
  function draft(name){return {id:'new-'+random(),name,local:true,count:0,capacity:3}}
  function selected(){return hosts().filter(h=>counts[h.id]>0)}
  function targets(){return selected().map(h=>({...h.local?{name:h.name}:{id:h.id},count:counts[h.id]}))}
  const warning='每台主机最多 3 期，含在用和排队的期数。请按需购买，切勿囤积。'
  function update(value,notice=''){
    data=value
    if(awaiting && data.orders.length>awaiting.before){
      awaiting=null
      notice='核单成功，请确认分配到哪台主机。'
    }
    if(retry && data.received){
      retry=null;drafts=[];counts={};notice='分配成功。请在目标主机上使用对应激活码。'
    }
    drafts=drafts.filter(d=>!data.hosts.some(h=>h.name===d.name))
    if(!drafts.length&&!data.hosts.length&&!data.closed&&data.slots){
      const d=draft('我的电脑')
      drafts.push(d);counts[d.id]=1
    }
    for(const h of hosts())counts[h.id]=data.closed?0:Math.max(0,Math.min(h.capacity,Number(counts[h.id])||0))
    $('identity').textContent='账户 · '+data.note.slice(-8)
    $('credits').textContent=data.available
    $('bound').textContent=data.hosts.filter(h=>!h.pending).length
    $('closed').hidden=!data.closed
    $('summary').hidden=data.closed
    $('add').disabled=data.closed||drafts.length>=data.slots
    message=notice
    if(data.closed)message='已停止新付款与激活。已绑定服务继续到期，未激活部分可申请退款。'
    else if(!data.slots)message+=' 新主机名额已满，请勿为新主机购买。'
    $('notice').textContent=message+' '+warning
    const labels={available:'可分配',pending:'待绑定',bound:'已激活',held:'退款审核中',refunded:'已退款'}
    $('history').innerHTML=data.orders.slice().reverse().map(o=>'<article class="card"><h3>爱发电 · '+o.units.length+' 期 · '+money(o.units.length)+'</h3><p class="mono">'+esc(o.trade)+'</p><span class="small">入账于 '+date(o.at)+'</span>'+
      o.units.map((u,i)=>'<div class="row entry"><span>第 '+(i+1)+' 期 '+esc(data.hosts.find(h=>h.id===u.hostId)?.name||'')+'</span><b>'+labels[u.status]+'</b></div>').join('')+'</article>').join('')||'<p class="help">本账户尚无已核实订单。</p>'
    $('refundText').textContent='运营期间未分配的期数可以保留。若计划停运，将提前公告并停止新付款和新激活，已绑定的各期照常服务至最后一期到期。'
    $('refund').textContent=data.contact
    $('refund').href='mailto:'+data.contact+'?subject='+encodeURIComponent('DSH Remote 云中转退款申请')+'&body='+encodeURIComponent('爱发电订单号\n付款时间\n实付金额\n申请退还第几期\n')
    draw();save()
  }
  function draw(){
    $('list').innerHTML=hosts().map((h,i)=>{
      const n=counts[h.id]||0, can=!data.closed&&h.capacity>0
      const status=h.local?'新主机':h.pending?'待绑定':h.count?'使用中':'已到期'
      const details=h.local?'绑定后开始计时':h.pending?h.count+' 期待绑定 · 尚未计时':date(h.expiresAt)+(h.count?' 到期':' 已到期')
      const slots=Array.from({length:3},(_,j)=>'<i class="slot '+(j<h.count?'used':j<h.count+n?'fresh':'')+'"></i>').join('')
      return '<article class="card'+(n?' selected':'')+'" data-i="'+i+'"><div class="row"><h3>'+esc(h.name)+'</h3><span class="badge">'+status+'</span></div><p>'+details+'</p>'+
        (h.local?'<div class="row"><button data-do="edit">修改名称</button><button data-do="remove">移除</button></div>':
          ((!data.closed&&h.pending)||(!h.pending&&h.count)?'<div class="row"><button class="soft" data-do="key">'+(h.pending?'领取激活码':'原主机重新同步')+'</button>'+(h.pending?'<button data-do="cancel">撤回分配</button>':'')+'</div>':''))+
        '<div class="row controls"><div><div aria-hidden="true">'+slots+'</div><span class="small">'+h.count+' / 3 期'+(n?' · 加 '+n+' 期':'')+'</span></div>'+
        (can?'<div class="steps"><button data-do="minus" aria-label="减一期" '+(n?'':'disabled')+'>−</button><output>'+n+' 期</output><button data-do="plus" aria-label="加一期" '+(n<h.capacity?'':'disabled')+'>＋</button></div>':'<b>'+(data.closed?'已停办':'已达上限')+'</b>')+'</div>'+
        (h.next?'<p class="help">'+date(h.next)+' 后可续费</p>':'')+'</article>'
    }).join('')||'<p class="help">暂无已分配的主机。</p>'
    summary()
  }
  function summary(){
    const list=selected(),n=list.reduce((sum,h)=>sum+counts[h.id],0),need=Math.max(0,n-data.available)
    const full=list.filter(h=>h.local||(!h.pending&&!h.count)).length>data.slots
    $('items').innerHTML=list.map(h=>'<div class="row entry"><span>'+esc(h.name)+'</span><b>+'+counts[h.id]*31+' 天</b></div>').join('')
    $('qty').textContent=n?'共 '+n+' 期 · 需购买 '+need+' 期':'请选择期数'
    $('cost').textContent=money(need)
    $('proceed').disabled=busy||data.closed||full||!n||need>3||!!awaiting
    $('proceed').textContent=awaiting?'等待核单':!n?'请选择主机':need?'去爱发电购买 '+need+' 期':'确认分配 '+n+' 期'
    $('hint').textContent=awaiting?'请返回本页刷新，核单后再分配。请勿重复付款。':full?'新主机名额不足，暂勿购买。':need>3?'每笔最多引导购买 3 期，请减少本次选择。':need?'先备份办理凭证。付款后返回本页确认分配。':'优先使用已购期数。未绑定时可撤回分配。'
    $('unwait').hidden=!awaiting
    return need
  }
  function edit(host){
    modal(host?'修改名称':'添加主机','<label>主机名称<input id="name" maxlength="36" autocomplete="off" placeholder="例如 家里电脑"></label><p>名称仅用于区分主机。请将激活码粘贴到对应的电脑。</p>','保存',()=>{
      const name=$('name').value.trim()
      if(!name)throw Error('INVALID_HOST_NAME')
      if(hosts().some(h=>h!==host&&h.name===name))throw Error('DUPLICATE_NAME')
      if(host)host.name=name
      else{const d=draft(name);drafts.push(d);counts[d.id]=1}
      dialog.close();update(data)
    })
    $('name').value=host?.name||''
    $('name').select()
  }
  $('add').onclick=()=>{if(!busy)edit()}
  $('clear').onclick=()=>{if(!busy){counts={};draw();save()}}
  $('list').onclick=e=>{
    const action=e.target.dataset.do
    if(busy||!action)return
    const h=hosts()[Number(e.target.closest('article').dataset.i)]
    if(action==='edit')return edit(h)
    if(action==='key')return run(async()=>{
      const {key}=await post('key',{id:h.id})
      modal(escTitle(h),'<p>在 DSH Remote 中切换到目标主机，打开「云中转 → 手动配置中转密钥」，粘贴以下激活码。绑定后请回来刷新。</p>'+box+
        '<p>'+(h.pending?'首次成功绑定将立即激活分配的全部期数，不能再换主机。':'仅限原主机重新同步到期日，须保留原主机密钥。')+'请勿转发。</p>')
      copyBox(key)
    })
    if(action==='cancel')return modal('撤回分配','<p>'+esc(h.name)+' 的激活码将失效，尚未激活的期数将退回本账户。</p>','撤回并作废',async()=>{
      const value=await post('cancel',{id:h.id});dialog.close();update(value,'已撤回。')
    })
    if(action==='remove'){drafts=drafts.filter(d=>d!==h);delete counts[h.id];update(data);return}
    counts[h.id]=Math.min(h.capacity,Math.max(0,(counts[h.id]||0)+(action==='plus'?1:-1)))
    draw();save()
    const replacement=$('list').querySelector('[data-i="'+hosts().indexOf(h)+'"] [data-do="'+action+'"]')
    replacement?.focus({preventScroll:true})
  }
  function escTitle(h){return h.name+' · '+(h.pending?'激活码':'同步密钥')}
  function purchase(need){
    const url=new URL('https://ifdian.net/order/create')
    url.search=new URLSearchParams({plan_id:data.planId,product_type:'0',remark:data.note,month:String(need)})
    modal('仅购买 '+need+' 期 · '+money(need),
      '<div class="notice">'+warning+' 请勿开通自动续费。</div><p>第一步 · 备份办理凭证，换设备或清除数据后需要用它找回订单。请勿分享。</p>'+box+
      '<p>第二步 · 使用同一爱发电账号，核对 '+need+' 个月、'+money(need)+'，保留「捎给 TA 的话」中的专属备注。若不一致请退出，勿付款。</p><span class="mono">'+esc(data.note)+'</span>'+
      '<p>付款后请返回本页分配。爱发电页面提示暂不支持退款，未激活部分可向运营邮件申请全额退款，需人工审核。</p>'+
      '<label class="agree"><input type="checkbox" id="agree">已另行保存凭证，确认只买所需期数</label><a class="primary" target="_blank" rel="noopener noreferrer" id="pay" hidden>前往爱发电 · '+money(need)+'</a>')
    copyBox(secret)
    $('agree').onchange=()=>{$('pay').hidden=!$('agree').checked}
    $('pay').href=url.href
    $('pay').onclick=e=>{
      if(!$('agree').checked||awaiting||data.closed){e.preventDefault();return}
      awaiting={before:data.orders.length}
      save();summary();dialog.close()
    }
  }
  $('unwait').onclick=()=>modal('确认未付款','<p>请先检查爱发电订单。若已扣款，请到「订单与退款」补查，切勿重复付款。</p>','确认未支付',()=>{
    awaiting=null;dialog.close();save();summary()
  })
  $('proceed').onclick=()=>{
    if(busy||awaiting||data.closed)return
    const need=summary()
    if($('proceed').disabled)return
    if(need)return purchase(need)
    const assignments=targets()
    modal('确认分配',$('items').innerHTML+'<p>新主机将生成独立激活码。已有主机将立即续期，尚未到期的从原到期日接续，已到期的从现在起算。绑定后不可换机，请核对主机。</p>','确认分配',async()=>{
      if(!retry||JSON.stringify(assignments)!==JSON.stringify(retry.targets))retry={requestId:random(),targets:assignments}
      save()
      const value=await post('allocate',retry)
      retry=null;counts={};drafts=[];dialog.close()
      update(value,'已分配。新主机请领取激活码，已绑定主机请核对到期日。')
      $('list').scrollIntoView({block:'start'})
    })
  }
  $('check').onsubmit=e=>{
    e.preventDefault()
    run(async()=>{const value=await post('check',{trade:e.target.elements.trade.value.trim()});update(value,'订单已核实，请确认分配。');show('devices')})
  }
  function refresh(){
    if(!dialog.open&&!document.hidden)run(async()=>update(await post('state',{requestId:retry?.requestId})))
  }
  $('refresh').onclick=refresh
  document.addEventListener('visibilitychange',refresh)
  window.addEventListener('pageshow',e=>{if(e.persisted)refresh()})
  setInterval(()=>{if(awaiting)refresh()},12000)
  refresh()
})()
