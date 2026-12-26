// In-memory preview. Never reads real host identities, orders or activation codes.
;(() => {
  'use strict'
  const { plan, allocate, refundInfo, term, price } = window.RelayPeriods
  const $ = id => document.getElementById(id)
  const dialog = document.querySelector('dialog')
  const now = Date.now(), day=86400000
  const date = ms => new Date(ms).toLocaleDateString('zh-CN', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'})
  const money = cents=>'¥'+(cents/100).toFixed(2)
  const escape = value => String(value).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
  const line = (label, value)=>'<div class="entry"><span>'+escape(label)+'</span><b>'+escape(value)+'</b></div>'
  const icon = path=>'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>'
  const icons = [
    'M4 4H20Q22 4 22 6V15Q22 17 20 17H4Q2 17 2 15V6Q2 4 4 4M12 17V21M8 21H16',
    'M4 16V6Q4 4 6 4H18Q20 4 20 6V16M4 16H20L23 19Q23 20 21 20H3Q1 20 1 19Z',
    'M3 4H21V10H3ZM3 14H21V20H3ZM6 7H7M6 17H7M11 7H12M11 17H12'
  ]
  let account, choices, serial, history, onAccept
  const issue = () => ({id:'demo-'+(++serial),paid:price})
  function reset() {
    serial=0
    const periods=(n, left)=>Array.from({length:n},(_,i)=>{
      const end=now+left*day+i*term
      return {...issue(),start:end-term,end}
    })
    account={hosts:[
      {name:'工作台式机',id:'DS-0182',periods:periods(1,14)},
      {name:'随身笔记本',id:'DS-4261',periods:[]},
      {name:'家用服务器',id:'DS-7350',periods:periods(3,8)}
    ],codes:[issue(),issue(),issue()]}
    choices=new Map([['DS-0182',2],['DS-4261',1]])
    history=[]
    render()
  }
  function modal(title, body, action, accept) {
    $('modal-title').textContent=title
    $('content').innerHTML=body
    $('ok').textContent=action
    $('cancel').hidden=!accept
    onAccept=accept
    dialog.showModal()
  }
  $('cancel').onclick=()=>dialog.close()
  $('form').onsubmit=e=>{
    e.preventDefault()
    if (onAccept && onAccept()===false) return
    dialog.close()
    render()
  }
  function edit(host) {
    const adding=!host
    modal(adding?'添加示例主机':'修改显示名称',
      '<label>主机名称<input id="name" required maxlength="24" autocomplete="off" value="'+escape(host?.name||'')+'"></label>'+
      '<p>'+(adding?'只添加一台虚拟主机。实际办理需先核对已配对的主机身份。':'主机编号 '+host.id+' 保持不变，已绑定的服务期不会转移。')+'</p>',
      adding?'添加':'保存',()=>{
        const input=$('name'), name=input.value.trim()
        if(!name||account.hosts.some(h=>h!==host&&h.name===name)){
          input.setCustomValidity('请输入尚未使用的主机名称')
          input.reportValidity()
          return false
        }
        if(adding)account.hosts.push({name,id:'DEMO-'+(++serial),periods:[]})
        else host.name=name
      })
    $('name').oninput=e=>e.target.setCustomValidity('')
    $('name').focus()
    $('name').select()
  }
  function render(focus) {
    const p=plan(account,choices,now)
    const closed=!!account.closed
    const last=refundInfo(account).lastEnd
    $('notice').hidden=!closed
    $('notice').textContent=closed?'停运预告（模拟）　现已关闭付款、续费和新激活。已绑定的各期仍按原计划生效，示例账户最后一期至 '+date(last)+'。未激活的部分请本人发邮件申请全额退款。':''
    $('closure').hidden=$('warning').hidden=$('add').hidden=$('clear').hidden=closed
    document.querySelector('.caption').hidden=closed
    $('total').textContent='我的主机 · '+p.rows.length
    $('hosts').innerHTML=p.rows.map(({host,existing,capacity,count,end,start},i)=>{
      const name=escape(host.name)
      const marks=Array.from({length:3},(_,j)=>'<i class="'+(j<existing.length?'used':j<existing.length+count?'new':'')+'"></i>').join('')
      const status=closed&&!existing.length?'未开通':!capacity?'已满 3 期':existing.length?'服务中':'待开通'
      const current=existing.length?'原到期日 '+date(start):'首次绑定'
      const dates=closed?(existing.length?'按原计划服务至 '+date(start):'已停止新开通'):!capacity?'到期日 '+date(start)+'　·　'+date(existing[0].end)+' 起可再续 1 期':
        count?current+'　→　<b>'+date(end)+' 到期</b>　(+'+(count*31)+' 天)':existing.length?'到期日 '+date(start):'成功绑定后开始计时'
      const label=action=> ' type="button" data-op="'+action+'" data-index="'+i+'"'
      return '<article class="host'+(count?' selected':'')+'"><div class="line">'+icon(icons[i%3])+
        '<div><div class="name"><h3>'+name+'</h3><button class="rename"'+label('edit')+' aria-label="修改'+name+'的名称"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 16L16 4L20 8L8 20H4ZM13 7L17 11"/></svg></button></div><div class="id">'+host.id+'</div></div>'+
        '<span class="status'+(existing.length?' on':'')+'">'+status+'</span></div>'+
        '<div class="controls"><div class="periods">'+marks+'<span>已有 '+existing.length+' 期'+(closed?'':' · 可加 '+capacity+' 期')+'</span></div>'+
        (!closed&&capacity?'<div class="step"><button class="link"'+label('fill')+' aria-label="'+name+'一次选满"'+(count===capacity?' disabled':'')+'>选满</button>'+
        '<button'+label('minus')+' aria-label="减少'+name+'期数"'+(!count?' disabled':'')+'>−</button><output>'+count+' 期</output>'+
        '<button'+label('plus')+' aria-label="增加'+name+'期数"'+(count>=capacity?' disabled':'')+'>＋</button></div>':'')+
        '</div><div class="dates">'+dates+'</div></article>'
    }).join('')
    $('codes').textContent=account.codes.length
    $('unit-state').textContent=closed?'期未激活':'期待分配'
    $('rows').innerHTML=p.rows.filter(r=>r.count).map(r=>line(r.host.name,'+'+r.count+' 期')).join('')+
      line('本次分配',p.total+' 期')+line('使用已有激活码',Math.min(account.codes.length,p.total)+' 期')
    $('summary').textContent=p.needed?'还缺 '+p.needed+' 期':'无需再买'
    $('price').textContent=money(p.cents)
    $('hint').textContent=p.needed?'只需补足 '+p.needed+' 期，请勿重复购买。模拟到账后，请重新确认分配。':
      p.total?'分配后剩余 '+p.unused+' 期。已排定的服务期会自动接续。':'请选择需要开通或续费的主机。'
    $('confirm').disabled=!p.total
    $('confirm').textContent=p.needed?'核对模拟购入 '+p.needed+' 期':'确认分配'+(p.total?' '+p.total+' 期':'')
    $('confirm').hidden=closed
    if(closed){
      $('rows').innerHTML=line('未激活',account.codes.length+' 期')
      $('summary').textContent='可申请全额退款'
      $('price').textContent=money(refundInfo(account).cents)
      $('hint').textContent='请本人通过邮件申请，运营会人工核对交易记录。'
    }
    $('clear').disabled=!p.total
    $('history').parentElement.hidden=!history.length
    $('history').innerHTML=history.join('')
    if(focus){
      const next=document.querySelector(focus)
      if(next && !next.disabled) next.focus({preventScroll:true})
      else if(next) next.closest('article').querySelector('.step button:not(:disabled)')?.focus({preventScroll:true})
    }
  }
  $('hosts').onclick=e=>{
    const button=e.target.closest('[data-op]')
    if(!button)return
    const {op,index}=button.dataset
    const row=plan(account,choices,now).rows[index]
    if(op==='edit')return edit(row.host)
    choices.set(row.host.id,op==='fill'?row.capacity:row.count+(op==='plus'?1:-1))
    render('[data-index="'+index+'"][data-op="'+op+'"]')
  }
  $('confirm').onclick=()=>{
    const p=plan(account,choices,now)
    if(account.closed||!p.total)return
    if(p.needed){
      modal('核对购买数量',line('已持有',account.codes.length+' 期')+line('只需补买',p.needed+' 期')+line('模拟金额',money(p.cents))+
        '<div class="warning">请勿超量购买或重复付款。此处仅模拟指定档位订单到账，不会跳转爱发电或实际付款。</div>',
        '模拟到账',()=>{
          for(let i=0;i<p.needed;i++)account.codes.push(issue())
        })
      return
    }
    const rows=p.rows.filter(r=>r.count)
    const receipt=rows.map(r=>line(r.host.name+' · '+r.host.id,'+'+r.count+' 期 · 至 '+date(r.end))).join('')
    modal('确认分配 '+p.total+' 期',receipt+
      '<p>请核对主机编号。首开从绑定成功时起算，续费接原到期日。所有日期为预估值。</p>',
      '模拟绑定成功',()=>{
        account=allocate(account,choices,now)
        choices.clear()
        history.unshift(receipt)
      })
  }
  $('closure').onclick=()=>{
    account.closed=true
    choices.clear()
    render()
    $('notice').scrollIntoView({block:'center'})
  }
  $('refund').onclick=()=>{
    const info=refundInfo(account)
    const mail='2687104205@qq.com'
    const template=['爱发电订单号','支付时间','实付金额','申请退款的未激活期数','情况说明'].join('　\r\n')
    const url='mailto:'+mail+'?subject='+encodeURIComponent('DSH Remote 云中转退款申请')+'&body='+encodeURIComponent(template)
    modal('邮件申请退款',line('示例账户未激活',info.count+' 期')+line('未激活部分实付金额',money(info.cents))+
      '<p>未激活部分按对应实付金额全额退还。请本人发送邮件，运营将人工核对订单和使用记录。已排定的服务期照常接续，出现异常可来信说明。</p>'+
      '<p>收件人 <strong>'+mail+'</strong></p><p>请写明爱发电订单号、支付时间、实付金额和申请退款期数。请勿发送激活码、密钥、查询凭证或验证码。</p>'+
      '<a id="mail" href="'+url+'">打开邮件应用填写申请 →</a><p>仅打开空白模板，不会自动发送。请勿提交示例数据。</p>',
      '关闭')
  }
  $('reset').onclick=reset
  $('add').onclick=()=>edit(null)
  $('clear').onclick=()=>{choices.clear();render()}
  reset()
})()
