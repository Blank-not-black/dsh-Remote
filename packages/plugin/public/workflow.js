/* 0.8 task navigation. Existing controllers retain all protocol ownership. */
;(function(root) {
  'use strict'
  let config, sheet, connectionButton, attention, operationList
  let receiptIdentity=''
  let approvalRecordHome
  let cacheSummary,cacheReading=false,cacheVisible=false,cacheReadAt=0,cacheLanguage=''
  const $ = id => document.getElementById(id)
  const label = (zh,en) => root.I18N?.lang === 'en' ? en : zh
  function element(tag,cls,text) { const el=document.createElement(tag);if(cls)el.className=cls;if(text)el.textContent=text;return el }
  function icon(name) {
    const paths={pages:'M3 4h18v16H3zM3 9h18M10 9v11',host:'M3 4h18v12H3zM8 21h8m-4-5v5',plugins:'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z',schedule:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
      relay:'M6 18a4 4 0 1 1 .4-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9H6Z',
      folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
      sort:'M3 6h12M3 11h9M3 16h5M18 10v10m-4-4 4 4 4-4',
      upload:'M12 15V3M7 8l5-5 5 5M4 14v6h16v-6', back:'m15 5-7 7 7 7',
      more:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M8 12h.4m3.4 0h.4m3.4 0h.4',
      receipts:'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6m-6 4h6',general:'M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M6 18l2-2M16 8l2-2M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
      model:'m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',notify:'M6 9a6 6 0 0 1 12 0c0 7 3 7 3 8H3c0-1 3-1 3-8m4 12h4',about:'M12 11v6m0-10v.1M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0'}
    if (!config.desktop) {
      paths.receipts='M12 2 3.8 5v6q0 7 8.2 11 8.2-4 8.2-11V5ZM8.8 11.6l2.2 2.3 4.6-4.6'
      paths.plugins='M7 3v5M17 3v5M5 8h14v3a7 7 0 0 1-14 0Zm7 10v4'
      paths.copy='M8 6V4q0-1 1-1h10q1 0 1 1v12M4 8q0-1 1-1h10q1 0 1 1v12q0 1-1 1H5q-1 0-1-1Z'
      paths.list='M8 6h12M8 12h12M8 18h12M4 6h.3M4 12h.3M4 18h.3'
      paths.pause='M8 5v14M16 5v14'
      paths.resume='M7 4l12 8-12 8z'
      paths.create='M5 12h14M12 5v14'
      paths.edit='M13 4H6q-3 0-3 3v11q0 3 3 3h11q3 0 3-3v-7M18.2 3.2q1.5-1.5 3 0t0 3l-9.8 9.6-4.1 1 1-4.1Z'
      paths.chart='M4 20V9m8 11V4m8 16v-7'
      paths.archive='M3 4h18v5H3ZM5 9v11h14V9m-9 4h4'
      paths.general='M17.4 12a5.4 5.4 0 1 1-10.8 0 5.4 5.4 0 1 1 10.8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5'
      paths.model='M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5'
      paths.notify='M6 9a6 6 0 0 1 12 0c0 4 1 5 2.5 7q1 1.5-1 1.5h-15q-2 0-1-1.5C5 14 6 13 6 9M9.5 20q2.5 3 5 0'
      paths.about='M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 16.5V11m0-4v.3'
      paths.pages='M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M3 9h18M10 9v11'
      paths.host='M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 17v4m-4 0h8'
      paths.relay='M6 19a5 5 0 0 1-.9-9.9 7.1 7.1 0 0 1 13.8 1.2A4.4 4.4 0 0 1 18 19Z'
      paths.schedule='M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M12 6v6l4 2'
      paths.folder='M2 7V6q0-2 2-2h5l2 2h9q2 0 2 2v10q0 2-2 2H4q-2 0-2-2Zm0 2h20'
      paths.sort='M4 6h11M4 11h8M4 16h5M17 10v10m-3-3 3 3 3-3'
      paths.upload='M12 15V2m-5 5 5-5 5 5M4 10v9q0 2 2 2h12q2 0 2-2v-9'
      paths.back='M15 5l-7 7 7 7'
      paths.plus='M5 12h14M12 5v14'
      paths.pickerCheck='m4 12.5 5 5L20 6'
      paths.uploadDoc='M6 2.5h8l5.5 5.6V20q0 1.5-1.5 1.5H6Q4.5 21.5 4.5 20V4Q4.5 2.5 6 2.5ZM14 3v5.5h5M8 12h8m-8 3h8m-8 3h5'
      paths.uploadZip='M6 2.5h8l5.5 5.6V20q0 1.5-1.5 1.5H6Q4.5 21.5 4.5 20V4Q4.5 2.5 6 2.5ZM14 3v5.5h5M9 3v1m2 1v1M9 7v1m2 1v1M9 11v1m0 2h2v3H9z'
      paths.pickerSwitch='m7 9 5-5 5 5M7 15l5 5 5-5'
      paths.clientPhone='M7 2.5h10q1 0 1 1v17q0 1-1 1H7q-1 0-1-1v-17q0-1 1-1ZM11 18.5h2'
      paths.inbox='M2 13l3-8h14l3 8v6q0 1-1 1H3q-1 0-1-1ZM2 13h6l1.6 3h4.8l1.6-3h6'
      paths.sidebar='M5 3.5h14q2 0 2 2v13q0 2-2 2H5q-2 0-2-2v-13q0-2 2-2ZM9 4v16M5.5 8h1.1m-1.1 4h1.1m-1.1 4h1.1'
      paths.chat='M22 11.1c0 4.9-4.4 8.6-10 8.6a12 12 0 0 1-3.7-.55 9 9 0 0 1-5.3 1.8 9 9 0 0 0 1.65-4.03A7.6 7.6 0 0 1 2 11.1c0-4.8 4.4-8.6 10-8.6s10 3.8 10 8.6Z'
      paths.devices='M11.5 16H4q-2 0-2-2V5q0-2 2-2h13q2 0 2 2v1M9 16v3m-3 0h6M16 9h5q1 0 1 1v10q0 1-1 1h-5q-1 0-1-1V10q0-1 1-1M18 18.4h1'
      paths.grid='M3 4q0-1 1-1h5q1 0 1 1v5q0 1-1 1H4q-1 0-1-1ZM14 4q0-1 1-1h5q1 0 1 1v5q0 1-1 1h-5q-1 0-1-1ZM3 15q0-1 1-1h5q1 0 1 1v5q0 1-1 1H4q-1 0-1-1ZM14 15q0-1 1-1h5q1 0 1 1v5q0 1-1 1h-5q-1 0-1-1Z'
      paths.search='M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5'
      paths.refresh='M20 10A8 8 0 1 0 19 17M20 4v6h-6'
      paths.photo='M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 5-6 4 4M9.5 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0'
      paths.history='M2 5v6h6M2.3 11a9.4 9.4 0 1 1 1.8 7M12 7v5l4 2'
      paths.tune='M3 6h4m5 0h9M3 18h9m5 0h4M12 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0'
      paths.terminal='M4 6l6 6-6 6m8 0h8'
      paths.download='M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3'
      paths.branch='M6 3v12m12-6a6 6 0 0 1-6 6h-2M8.5 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M20.5 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0'
      paths.compact='M4 9h16M4 15h16M12 2v4m-3-3 3 3 3-3m-3 19v-4m-3 3 3-3 3 3'
    }
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(key,value)
    if (!config.desktop && (name === 'more' || name === 'dots')) {
      const ring = name === 'more'
      for (const i of ring ? [null,-1,0,1] : [-1,0,1]) {
        const circle = document.createElementNS(svg.namespaceURI,'circle')
        circle.setAttribute('cx',12 + i * (ring ? 4 : 6.8))
        circle.setAttribute('cy',12)
        circle.setAttribute('r',i === null ? 9.65 : ring ? 1.14 : 1.65)
        if (i !== null) { circle.setAttribute('stroke','none'); circle.setAttribute('fill','currentColor') }
        svg.append(circle)
      }
      return svg
    }
    const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[name]||paths.host);svg.append(path);return svg
  }
  function button(zh,en,action,cls='workflow-button') {
    const el=element('button',cls),caption=element('span','',label(zh,en));el.type='button';caption.dataset.flowZh=zh;caption.dataset.flowEn=en;el.append(caption)
    el.addEventListener('click',action);return el
  }
  // Names here are owned by the workflow, never read from a skin package.
  function settingIcon(name) {
    const mark = element('span','workflow-setting-icon')
    const original = icon(name)
    mark.dataset.skinIcon = name
    mark.style.setProperty('--dsr-symbol', 'var(--dsr-skin-' + name + ', none)')
    mark.style.setProperty('--dsr-original', 'var(--dsr-original-' + name + ', visible)')
    mark.append(original)
    return mark
  }
  function rename(target,zh,en) {
    if(!target)return
    target.removeAttribute('data-i18n');target.dataset.flowZh=zh;target.dataset.flowEn=en
  }
  function restoreAttention() {
    const list=$(config?.desktop?'ds-overview-attention-list':'overview-attention-list')
    if(list&&attention&&!attention.contains(list))attention.append(list)
    const records=$(config?.desktop?'ds-approval-records-list':'approval-records-list')
    if(records&&approvalRecordHome&&records.parentElement!==approvalRecordHome)approvalRecordHome.append(records)
  }
  function openSheet(title,content) {
    restoreAttention()
    operationList=null
    sheet.querySelector('h2').textContent=title
    const body=sheet.querySelector('.workflow-sheet-body')
    for(const child of [...body.children])if(child.id==='workflow-model-content'){child.hidden=true;document.body.append(child)}
    if(content.id==='workflow-model-content')content.hidden=false
    body.replaceChildren(content)
    if(!sheet.open)sheet.showModal()
  }
  function close() { restoreAttention();operationList=null;sheet?.close() }
  function openModels() {
    const content=$('workflow-model-content')
    if(content)openSheet(label('模型与思考深度','Model and reasoning'),content)
    config.models?.()
  }
  // Move live controls into the top layer. Keep the original parent for
  // delegated events and restore the same nodes (including edits) on back.
  function detail(title,content,done) {
    if(!document.body.classList.contains('phone-portrait')&&!document.body.classList.contains('pad'))return null
    const dialog=element('dialog','phone-detail'),header=element('header','phone-detail-head')
    if(!dialog.showModal)return null
    const back=element('button','icon-btn')
    back.type='button'
    back.setAttribute('aria-label',label('返回','Back'))
    back.append(icon('back'))
    back.addEventListener('click',()=>dialog.close())
    dialog.setAttribute('aria-label',title)
    header.append(back,element('h2','',title))
    const anchor=document.createComment('detail')
    if(content.isConnected)content.before(anchor,dialog)
    else document.body.append(dialog)
    const body=element('div','phone-detail-body')
    body.append(content)
    dialog.append(header,body)
    dialog.addEventListener('close',()=>{
      if(anchor.parentNode)anchor.replaceWith(content)
      dialog.remove()
      done?.()
    },{once:true})
    dialog.showModal()
    return dialog
  }
  async function showOperations() {
    const content=element('div'),pending=element('section'),receipts=element('section'),records=element('section')
    pending.append(element('h3','',label('待审批与待回答','Approvals and questions')))
    receipts.append(element('h3','',label('操作回执','Operation receipts')),
      element('p','workflow-muted',label('回执用于查询网络中断后尚未确认的操作结果；切换连接后未确认的回执会继续显示，切回原连接后可查询。','Receipts track operation results after a connection interruption. Unconfirmed receipts stay listed after switching connections; switch back to query them.')))
    records.append(element('h3','',label('审批记录','Approval records')))
    const rows=element('div');receipts.append(rows);content.append(pending,records,receipts)
    if(!config.desktop&&(document.body.classList.contains('phone-portrait')||document.body.classList.contains('pad'))){
      content.className='phone-operations'
      const segments=element('div','phone-segments')
      const choices=[pending,records,receipts]
      function choose(selected){
        choices.forEach((section,index)=>{
          section.hidden=index!==selected
          segments.children[index].setAttribute('aria-pressed',String(index===selected))
        })
      }
      for(const [i,caption] of [label('待处理','Pending'),label('审批记录','History'),label('操作回执','Receipts')].entries()){
        const tab=element('button','',caption)
        tab.type='button'
        tab.addEventListener('click',()=>choose(i))
        segments.append(tab)
      }
      content.prepend(segments)
      choose(root.DshOperations?.pending()?.length?2:0)
    }
    openSheet(label('审批与操作回执','Approvals and receipts'),content);operationList=rows
    const list=$(config.desktop?'ds-overview-attention-list':'overview-attention-list')
    if(list)pending.append(list)
    const recordList=$(config.desktop?'ds-approval-records-list':'approval-records-list')
    if(recordList){approvalRecordHome=recordList.parentElement;records.append(recordList);config.approvalRecords?.()}
    // Question dialogs use the existing modal controller, above the page.
    pending.addEventListener('click',event=>{if(event.target.closest('[data-overview-question],[data-ds-overview-question]'))close()},true)
    void refreshOperations()
    try { if(config.operations)await root.DshOperations?.restore(config.operations()) }
    catch { if(operationList===rows)rows.append(element('p','workflow-muted',label('暂时无法读取回执，可稍后重新打开。','Unable to read receipts. Try again shortly.')));return }
    if(operationList===rows)void refreshOperations()
  }
  async function refreshOperations() {
    if(!operationList||!sheet.open)return
    const target=operationList;target.replaceChildren()
    const rows=root.DshOperations?.pending()||[]
    if(!rows.length)target.append(element('p','workflow-muted',label('没有待确认操作。','No unconfirmed operations.')))
    for(const row of rows){
      const item=element('div','workflow-receipt')
      const remote=row.current===false
      item.append(element('strong','',row.method),element('code','',row.id),
        element('span','workflow-muted',remote
          ? label('结果待确认（来自其他连接，切回后可查询）','Unconfirmed (from another connection; switch back to check)')
          : row.receiptMissing
            ? label('网关找不到回执。请核对会话后结束跟踪。','The gateway has no receipt. Check the conversation before ending tracking.')
            : label('结果待确认，不会自动重复提交','Unconfirmed; never automatically submitted again')))
      if(remote&&row.origin)item.append(element('p','workflow-muted',row.origin))
      if(!remote){
        const check=button('查询结果','Check result',async()=>{
          check.disabled=true
          try {
            const value=await root.DshOperations.check(row.id)
            if(!sheet.open||target!==operationList)return
            const status = value?.receiptMissing
              ? label('网关找不到回执，请核对会话。','The gateway has no receipt. Check the conversation.')
              : value ? label('当前状态：','Status: ')+value.phase : label('暂时无法确认，请核对会话。','Unable to confirm. Check the conversation.')
            item.append(element('p','',status))
            if(value?.phase==='complete'){config.refresh();config.recover?.(row,value);check.remove()}
          }catch{item.append(element('p','',label('网络不可达，可稍后查询。','Network unavailable. Check later.')))}
          finally{check.disabled=false}
        });item.append(check)
      }
      if(row.phase==='unknown')item.append(button('核对后结束跟踪','Finish tracking after checking',()=>{
        if(!root.confirm(label('请先核对主机会话记录。结束跟踪后，相同操作将作为新请求提交；如果原操作已执行，再次提交会重复。确定结束跟踪？','Check the conversation on the host first. After tracking ends, the same action will create a new request and may duplicate a completed action. Finish tracking?')))return
        if(root.DshOperations.dismiss(row.id))void refreshOperations()
      }))
      target.append(item)
    }
    translate()
  }
  async function preview(connection,path,name) {
    if(!connection.valid())return
    const content=element('div'),status=element('p','workflow-muted',label('正在读取…','Loading…'));content.append(status)
    openSheet(name,content)
    try{
      const url=new URL(connection.server+'/fs/preview',location.href);url.searchParams.set('path',path)
      const response=await root.fetch(url,{headers:connection.headers,signal:AbortSignal.timeout(root.DshNetwork?.profile().readTimeout||45000)})
      const value=await response.json()
      if(!connection.valid()||!sheet.open||!sheet.contains(content))return
      if(!response.ok)throw Error(value.error||('HTTP '+response.status))
      content.replaceChildren(element('code','workflow-muted',value.path||path))
      const source=element('pre','workflow-file-source',value.content||'');content.append(source)
      if(/\.md$|\.markdown$/i.test(name)&&root.mdToHtml){
        const rendered=element('div','workflow-file-markdown');rendered.innerHTML=root.mdToHtml(value.content||'', { filePreview: true });content.append(rendered);source.hidden=true
        const toggle=button('源码 / 预览','Source / preview',()=>{source.hidden=!source.hidden;rendered.hidden=!rendered.hidden})
        content.prepend(toggle);translate()
      }
    }catch(error){if(connection.valid()&&sheet.open&&sheet.contains(content))status.textContent=label('无法预览：','Unable to preview: ')+error.message}
  }
  function connectionDetails(technical) {
    const content=element('div','workflow-connection-content'),snapshot=config.snapshot()
    if(!config.desktop&&technical!==true&&!snapshot.connectionIssue&&document.body.classList.contains('phone-portrait')){
      const summary=root.DshDeviceHub?.connectionSummary?.(snapshot,{
        inspect:()=>connectionDetails(true),
        settings:()=>{close();config.settings('servers')},
        doctor:config.doctor&&(()=>{close();config.doctor()})
      })
      if(summary){openSheet(label('连接详情','Connection details'),summary);translate();return}
    }
    content.append(element('p','',snapshot.host||label('当前页面主机','Current host')))
    const issue=snapshot.connectionIssue
    if(snapshot.address&&snapshot.address!==snapshot.host)content.append(element('p','workflow-muted workflow-connection-address',snapshot.address))
    if(issue){
      const guide=element('section','workflow-connection-guide'),steps=element('ol')
      guide.append(element('h3','',issue===426
        ?label('公网需要加密配对（426）','Public access requires encrypted pairing (426)')
        :label('当前地址访问被拒绝（401）','Access denied at this address (401)')))
      for(const step of [
        label('在「主机与连接」核对当前域名或地址，确认它和电脑显示的公网入口一致。','In Hosts and connections, match the selected address to the public address shown on the host.'),
        issue===426
          ?label('切到可用的局域网地址，在「云中转 → 手机公网配对」完成验证，再切回公网。','Switch to a working LAN address. Verify pairing under Cloud relay → Pair this phone, then switch back to public access.')
          :label('如果仅公网报错，先切回可用的局域网地址，再到「云中转」验证公网配对。如果局域网也报错，在电脑上核对当前地址对应的 Remote 访问令牌。','If only public access fails, switch to the working LAN address and verify pairing in Cloud relay. If LAN also fails, verify the Remote access token for that address on the host.'),
        label('如果这个地址无法提交反馈，可以先复制或导出本地操作日志。','If feedback cannot be sent on this connection, copy or export the local operation log.')
      ])steps.append(element('li','',step))
      guide.append(steps);content.append(guide)
    }else{
      content.append(element('p','workflow-muted',label('连接主机后，工作区与会话始终归属这台主机。','Workspaces and conversations belong to the selected host.')))
    }
    const links=$(config.desktop?'view-overview':'view-activity')
    if(links){
      const details=element('details','workflow-technical'),summary=element('summary','',label('连接与运行详情','Connection details'))
      const grouped=!config.desktop&&(document.body?.classList.contains('phone-portrait')||document.body?.classList.contains('pad'))
      details.open=!!grouped&&!issue
      details.append(summary);const clone=element('div','workflow-link-status')
      const diagnostics = snapshot.connection?.links
      if (diagnostics) {
        const english = root.I18N?.lang === 'en'
        for (const [key, name] of [
          ['gateway', label('网关', 'Gateway')], ['auth', label('认证', 'Authentication')], ['dsh', 'DSH'],
          ['mux', 'mux'], ['host', 'host'], ['sync', label('会话同步', 'Session sync')]
        ]) {
          const link = diagnostics[key]
          if (!link) continue
          const facts = [name, root.DshNetwork.linkLabel(link.state, english)]
          if (link.transport) facts.push(root.DshNetwork.linkLabel(link.transport, english))
          if (link.code) facts.push(link.code)
          if (link.httpStatus) facts.push('HTTP ' + link.httpStatus)
          if (link.closeCode) facts.push('WS ' + link.closeCode)
          if (Number.isFinite(link.elapsedMs)) facts.push(link.elapsedMs + ' ms')
          if (link.at) facts.push(new Date(link.at).toLocaleTimeString())
          if(grouped){
            const row=element('p','phone-link-row')
            row.append(element('span','',name),element('b','',facts[1]))
            if(facts.length>2)row.append(element('small','',facts.slice(2).join(' · ')))
            clone.append(row)
          }else clone.append(element('p', '', facts.join(' · ')))
        }
      } else {
        for (const [key, name] of [['gateway', '网关 / Gateway'], ['dsh', 'DSH'], ['mux', 'mux'], ['hostEvents', 'host']]) {
          clone.append(element('p', '', name + ' · ' + (snapshot[key] ? label('在线', 'Online') : label('未就绪', 'Not ready'))))
        }
      }
      details.append(clone);content.append(details)
    }
    const actions=issue?element('div','workflow-connection-actions'):content
    actions.append(button('重新检查','Check connection',()=>{config.retry();close()}),button('主机与连接','Hosts and connections',()=>{close();config.settings('servers')}))
    if(issue){
      actions.append(button('本地操作日志','Local operation log',()=>{close();root.DshDiagnostics?.show()}),
        button('写反馈','Write feedback',()=>{close();config.feedback?.({preserveDraft:true})}))
      content.append(actions)
    }else{
      if (!config.desktop && config.doctor) content.append(button('AI 排查问题', 'AI diagnosis', () => { close(); config.doctor() }))
      if(snapshot.gateway)content.append(button('打开管理控制台','Open management console',()=>config.admin()))
    }
    openSheet(issue?label('连接排查','Connection troubleshooting'):label('当前主机','Current host'),content);translate()
  }
  function refreshVisibleCache(){
    if(cacheVisible&&(!cacheReadAt||Date.now()-cacheReadAt>30000||cacheLanguage!==root.I18N?.lang))void refreshCacheSummary()
  }
  function observeCacheSummary(){
    // Cache statistics walk IndexedDB. Do not compete with the startup list
    // while the local-data section is hidden. Manual refresh stays immediate.
    if(typeof root.IntersectionObserver!=='function'){
      cacheVisible=true
      refreshVisibleCache()
      return
    }
    new root.IntersectionObserver(entries=>{
      cacheVisible=entries[entries.length-1].isIntersecting
      refreshVisibleCache()
    }).observe(cacheSummary)
  }
  async function refreshCacheSummary(){
    if(!cacheSummary||cacheReading)return
    cacheReading=true;cacheReadAt=Date.now();cacheLanguage=root.I18N?.lang
    try{
      const [images,history]=await Promise.all([root.DshImageCache.stats(),root.DshHistory.cacheStats()])
      const size=bytes=>bytes<1024*1024?(bytes/1024).toFixed(1)+' KB':(bytes/1024/1024).toFixed(1)+' MB'
      cacheSummary.textContent=label('本机所有连接 · 图片：','All connections on this device · Images: ')+(images.available?images.count+label(' 张，',' images, ')+size(images.bytes)+' / 200 MB':label('持久缓存不可用','persistent cache unavailable'))+' · '+label('历史：','History: ')+(history.available?history.count+label(' 项，',' items, ')+size(history.bytes):label('无法完整读取','unable to read all storage'))
    }catch{cacheSummary.textContent=label('暂时无法读取缓存占用，可点击刷新重试。','Unable to read cache usage. Refresh to retry.')}
    finally{cacheReading=false}
  }
  function cacheButton(zh,en,kind){
    const control=button(zh,en,async()=>{
      control.disabled=true
      try{await config.clear(kind)}finally{await refreshCacheSummary();control.disabled=false}
    })
    return control
  }
  function setupMore() {
    const home=$('settings-home');if(!home)return
    const intro=element('header',config.desktop?'workflow-page-head':'mobile-page-head');const heading=element('h1');rename(heading,'更多','More');intro.append(heading);home.prepend(intro)
    const pages=button('自定义页面','Custom pages',()=>config.plugins('pages'),'workflow-setting-link')
    const plugins=button('插件管理','Manage plugins',()=>config.plugins('manage'),'workflow-setting-link')
    const receipts=button('审批与操作回执','Approvals and receipts',showOperations,'workflow-setting-link')
    const main=home.querySelector('.settings-group,.ds-settings');main?.prepend(plugins);main?.append(receipts)
    const names={servers:['主机与连接','Hosts and connections'],'cloud-relay':['云中转','Cloud relay'],general:['外观与输入','Appearance and input'],model:['模型与提供方','Models and providers'],notify:['通知与后台','Notifications and background'],about:['关于与维护','About and maintenance']}
    const descriptions={servers:config.desktop?['连接地址、访问令牌与公网中转','Addresses, access tokens and cloud relay']:['扫码、地址与令牌','Pairing, addresses and access tokens'],'cloud-relay':['公网接入、登记与续费','Remote access, registration and renewal'],general:['主题、语言、输入与常用提示词','Theme, language, input and reusable prompts'],model:['提供方、访问凭据与模型目录','Providers, credentials and model catalog'],notify:['消息提醒与后台接收','Event notifications and background delivery'],about:['版本、公告、反馈与本地数据','Version, announcements, feedback and local data']}
    for(const [key,nameset] of Object.entries(names)){
      const row=home.querySelector(`[data-settings-group="${key}"]`)
      rename(row?.querySelector('.setting-name,.ds-setting-name'),...nameset)
      rename(row?.querySelector('.setting-desc,.ds-setting-desc'),...descriptions[key])
      const page=$('settings-page-'+key)
      rename(page?.querySelector('[data-settings-back] .setting-name,[data-settings-back] .ds-setting-name'),...nameset)
      if(row)row.prepend(settingIcon(key==='servers'?'host':key==='cloud-relay'?'relay':key))
    }
    const workLinks = [[pages, 'pages'], [plugins, 'plugins'], [receipts, 'receipts']]
    const schedule = $('btn-host-schedule')
    if (schedule) workLinks.push([schedule, 'schedule'])
    for(const [target,name] of workLinks)target.prepend(settingIcon(name))
    const work=element('section','workflow-more-group'),preferences=element('section','workflow-more-group')
    const workTitle=element('h2'),preferenceTitle=element('h2')
    if(config.desktop)rename(workTitle,'连接与工作','Connections and work')
    else rename(workTitle,'连接','Connections')
    rename(preferenceTitle,'偏好与维护','Preferences and maintenance')
    const workList=element('div','workflow-settings-list'),preferenceList=element('div','workflow-settings-list')
    preferenceList.id='workflow-more-preferences'
    for (const name of ['servers', 'cloud-relay']) {
      const row = home.querySelector(`[data-settings-group="${name}"]`)
      if (row) workList.append(row)
    }
    work.append(workTitle,workList)
    home.append(work)
    let toolList=workList
    if(!config.desktop){
      const tools=element('section','workflow-more-group')
      const title=element('h2')
      rename(title,'工作工具','Tools')
      toolList=element('div','workflow-settings-list workflow-tool-list')
      tools.append(title,toolList)
      home.append(tools)
    }
    toolList.append(...workLinks.map(([target]) => target))
    if (!config.desktop) {
      for (const [target,id] of [[receipts,'more-pending'],[home.querySelector('[data-settings-group="general"]'),'more-theme'],[home.querySelector('[data-settings-group="servers"]'),'more-computer']]) {
        if (!target) continue
        const value = element('span','portrait-only more-value')
        value.id = id
        target.append(value)
      }
    }
    for(const name of ['general','model','notify','about']){const row=home.querySelector(`[data-settings-group="${name}"]`);if(row)preferenceList.append(row)}
    preferences.append(preferenceTitle,preferenceList);home.append(preferences)
    home.querySelector('[data-settings-group="tests"]')?.remove()
    home.querySelector('[data-settings-group="theme"]')?.remove()
    const general=$('settings-page-general'),theme=$('settings-page-theme')
    if(general&&theme){
      const groups=config.desktop?[...theme.querySelectorAll(':scope > .ds-setting-row')].slice(1):[...theme.querySelectorAll('.settings-group')].slice(1)
      for(const group of groups)general.append(group)
    }
    const defaultMode=$('busy-send-mode')?.closest('.setting-row');if(defaultMode)defaultMode.hidden=true
    const gesture=$('opt-steer-send')?.closest('.setting-row')
    rename(gesture?.querySelector('.setting-name'),'长按快捷插队','Hold to steer')
    rename(gesture?.querySelector('.setting-desc'),'运行时长按发送可插队，轻点则排队。','Hold to steer while running; clicking still queues.')
    for(const id of ['btn-change-token','token-desc','desktop-token-input']){
      const row=$(id)?.closest('.setting-row,.ds-setting-row,.desktop-connect-form')
      if(row&&home.contains(row))$('settings-page-servers')?.append(row)
    }
    const language=$('btn-lang')?.closest('.setting-row,.ds-setting-row')
    if(language&&home.contains(language))general?.append(language)
    const about=$('settings-page-about'),servers=$('settings-page-servers')
    if(about&&config.feedback){const feedback=button('提交反馈','Send feedback',config.feedback);feedback.id='btn-feedback-open';about.append(feedback)}
    if(about&&config.doctor){const doctor=button('AI 医生','AI Doctor',config.doctor);doctor.id='btn-doctor-open';about.append(doctor)}
    if(about&&root.DshDiagnostics)about.append(button('本地操作日志','Local operation logs',()=>root.DshDiagnostics.show()))
    for(const id of ['btn-dsh-start','btn-host-describe']){const row=$(id)?.closest('.setting-row,.ds-setting-row');if(row&&about?.contains(row))servers?.append(row)}
    const support=home.querySelector('.feedback-card');if(support)about?.append(support)
    home.querySelector('p.about')?.remove()
    const data=element('section','workflow-data-settings');data.append(element('h3','',label('本地数据','Local data')))
    cacheSummary=element('p','workflow-muted',label('正在读取缓存占用…','Reading cache usage…'));cacheSummary.setAttribute('aria-live','polite')
    const policy=element('p','workflow-muted');rename(policy,'图片缓存上限 200 MB，最多 500 张；30 天未使用自动淘汰。清理缓存保留主机原始记录。','Images: up to 200 MB / 500 items; unused images expire after 30 days. Clearing caches keeps original host records.')
    data.append(cacheSummary,policy,
      button('刷新缓存占用','Refresh cache usage',refreshCacheSummary),cacheButton('清除图片缓存','Clear image cache','images'),cacheButton('清除历史缓存','Clear history cache','history'),cacheButton('清除全部缓存','Clear all caches','caches'),button('移除当前连接','Remove current connection',()=>config.clear('connection')),button('清除全部本地配置','Clear all local settings',()=>config.clear('all'),'workflow-button workflow-danger'))
    about?.append(data)
    if(about)observeCacheSummary()
    const reset=$('btn-reset')?.closest('.setting-row,.ds-setting-row');if(reset)reset.hidden=true
    for(const group of home.querySelectorAll('.settings-group,.ds-settings')){
      if(!group.children.length)group.remove()
      else if([...group.children].every(child=>child.hidden||child.classList.contains('hidden')))group.hidden=true
    }
    const wb=$(config.desktop?'workbench-box':'workbench-bar')
    if (wb && servers) {
      const folders = element(config.desktop ? 'details' : 'div', 'workflow-technical')
      const heading = element(config.desktop ? 'summary' : 'h3')
      rename(heading, '高级目录组织', 'Advanced folder organization')
      folders.append(heading, wb, button('发现并登记子目录','Discover subfolders',()=>config.discover()))
      servers.append(folders)
    }
    if(servers)servers.append(button('打开管理控制台','Open management console',()=>config.admin()))
    const workspace=$('modal-workspace')?.querySelector('.modal-body,.ds-modal-body')
    if(workspace&&config.register)workspace.append(button('使用当前目录，不新建文件夹','Use current folder',()=>config.register()))
    const noWorkspaces=$('new-session-empty')
    if(noWorkspaces)noWorkspaces.after(button('浏览主机目录','Browse host folders',()=>{config.browse?.()}))
    const notify=$('settings-page-notify')
    if(notify && !config.desktop && !root.NativeBackground?.getBackgroundConfig){
      for(const id of ['opt-bg-poll','bg-interval','opt-task-done','opt-peak-remind','btn-test-notify']){
        $(id)?.closest('.setting-row')?.classList.add('hidden')
      }
      $('notify-check-refresh').hidden=true
      $('notify-check').open=true
      notify.querySelectorAll('.notify-note').forEach(note=>{note.hidden=true})
    }
  }
  function setupComposer() {
    if(!config.desktop){
      const content=element('div');content.id='workflow-model-content'
      for(const id of ['menu-models','menu-effort-group']){const row=$(id);if(row)content.append(id==='menu-models'?row.closest('.menu-group'):row)}
      content.hidden=true;document.body.append(content)
      const controls=element('div','workflow-composer-config')
      const models=button('模型','Model',()=>{content.hidden=false;openModels()});models.id='workflow-models';models.prepend(icon('model'));controls.append(models)
      // The context ring belongs beside the model selector, not between the input and image button.
      const contextRing=$('context-ring');if(contextRing)controls.append(contextRing)
      $('composer-wrap')?.querySelector('.composer')?.append(controls)
      rename($('btn-plus'),'指令','Commands')
    }
    const send=$('btn-send');if(!send)return
    const alternate=button('插队发送','Steer',()=>config.send('steer'),'workflow-button workflow-steer')
    alternate.id='workflow-steer';send.after(alternate)
    const actions=$('session-actions')
    if(actions){
      for(const [name,zh,en,run] of [
        ['folder','查看工作区文件','Workspace files',()=>config.files()],
        ['upload','导出会话','Export conversation',()=>config.command('/export')],
        ['compact','压缩上下文','Compact context',()=>config.command('/compact')]
      ]){
        const row=button(zh,en,()=>{actions.close();void run()})
        row.dataset.chatAction=name
        const mark=icon(name)
        mark.classList.add('portrait-only')
        row.prepend(mark)
        actions.append(row)
      }
    }
  }
  function setupSecondaryPages() {
    const serverGroups = config.desktop
      ? [['local','连接地址','Host addresses'],['access','访问令牌','Access token'],['relay','云服务器中转','Cloud relay'],['host','主机管理','Host management'],['advanced','高级选项','Advanced options']]
      : [['current','当前连接','Current connection'],['pair','添加连接','Add a connection'],['local','已保存的地址与分组','Saved addresses and groups',true],['host','主机管理','Host management',true]]
    const definitions={
      general:{title:['外观与输入','Appearance and input'],intro:['按你的习惯调整显示、输入与常用提示词。','Adjust display, input and reusable prompts to suit your workflow.'],icon:'general',groups:[['input','对话与输入','Conversation and input'],['appearance','外观与语言','Appearance and language'],['presets','预设提示词','Reusable prompts']]},
      servers:{title:['主机与连接','Hosts and connections'],intro:config.desktop?['管理连接地址、访问令牌与公网中转。','Manage host addresses, access tokens and relay connections.']:null,icon:'host',groups:serverGroups},
      'cloud-relay':{title:['云中转','Cloud relay'],icon:'relay',groups:[['main']]},
      model:{title:['模型与提供方','Models and providers'],intro:['配置当前主机的模型提供方与访问凭据。','Configure model providers and credentials on the current host.'],icon:'model',groups:[['main','提供方配置','Provider configuration']]},
      notify:{title:['通知与后台','Notifications and background'],intro:['选择需要提醒的事项，并管理后台接收方式。','Choose which events to hear about and how to receive them in the background.'],icon:'notify',groups:config.desktop
        ? [['main','消息与提醒','Messages and reminders'],['advanced','后台与排障','Background and diagnostics']]
        : [['check','通知自检','Notification check'],['types','提醒类型','Alerts'],['background','后台接收','Background'],['history']]},
      about:{title:['关于与维护','About and maintenance'],intro:['查看版本与公告，获取帮助或管理本地数据。','Find version information, announcements, help and local data controls.'],icon:'about',groups:[['main','版本与项目','Version and project'],['announcements','公告','Announcements'],['support','反馈与支持','Feedback and support'],['data','本地数据','Local data']]},
      theme:{title:['外观','Appearance'],intro:['选择你喜欢的配色。','Choose your preferred color palette.'],icon:'general',groups:[['main','配色','Color palette']]},
      tests:{title:['功能测试','Diagnostics'],intro:['检查当前设备与主机的可用能力。','Check the capabilities of this device and host.'],icon:'host',groups:[['main','功能检查','Capability checks']]},
    }
    const includes=(node,selector)=>node.matches(selector)||!!node.querySelector(selector)
    for(const [key,definition] of Object.entries(definitions)){
      const page=$('settings-page-'+key);if(!page||page.classList.contains('workflow-subpage'))continue
      if(key==='general'&&!config.desktop)definition.groups.push(['network','网络与流式输出','Network and streaming'])
      const oldBack=page.querySelector('[data-settings-back]'),oldGroup=oldBack?.parentElement
      oldBack?.remove()
      if(oldGroup!==page&&oldGroup?.classList.contains('settings-group')&&!oldGroup.children.length)oldGroup.remove()
      const parts=[]
      for(const node of [...page.children]){
        if(node.matches('.settings-group:not(.model-settings-shell):not(.feedback-card)')){parts.push(...node.children);node.remove()}
        else parts.push(node)
      }
      const header=element('header','workflow-subpage-head'),back=element('button','workflow-back'),backLabel=element('span')
      back.type='button';rename(backLabel,'返回更多','Back to More');back.dataset.settingsBack=''
      const arrow = element('span', 'workflow-back-arrow', '‹')
      if (!config.desktop) arrow.replaceChildren(icon('back'))
      arrow.setAttribute('aria-hidden', 'true')
      if (!config.desktop) backLabel.classList.add('ext-sr-only')
      back.append(arrow, backLabel)
      const title=element('h1');rename(title,...definition.title);title.id='workflow-title-'+key
      const identity=element('div','workflow-subpage-identity'),copy=element('div');copy.append(title)
      if (config.desktop) {
        identity.append(settingIcon(definition.icon))
      }
      if (config.desktop && definition.intro) {
        const intro = element('p', 'workflow-subpage-intro')
        rename(intro, ...definition.intro)
        copy.append(intro)
      }
      identity.append(copy)
      header.append(back,identity)
      const body=element('div','workflow-subpage-body'),cards=new Map()
      if (!config.desktop && key==='model') {
        const add=element('button','phone-prefs-add')
        add.type='button'
        add.id='phone-add-provider'
        add.append(icon('plus'))
        header.append(add)
      }
      if(!config.desktop&&['cloud-relay','about'].includes(key)){
        const mark=element('div','portrait-only phone-emblem')
        const heading=element('strong'), subtitle=element('small')
        if (key==='about') {
          heading.textContent='DSH Remote'
          subtitle.id='phone-version'
        } else {
          rename(heading,'外网访问','Remote access')
          rename(subtitle,'在局域网之外连接自己的电脑','Connect to your computer outside the local network')
        }
        mark.append(icon(key==='about'?'terminal':definition.icon),heading,subtitle)
        body.append(mark)
      }
      for (const [id, zh, en, collapsible] of definition.groups) {
        const section = element(collapsible ? 'details' : 'section', 'workflow-settings-section')
        if (collapsible) {
          section.classList.add('workflow-settings-disclosure')
          section.id = `workflow-settings-${key}-${id}`
        }
        if (zh) {
          const heading = element(collapsible ? 'summary' : 'h2')
          rename(heading, zh, en)
          heading.id = 'workflow-group-' + key + '-' + id
          section.setAttribute('aria-labelledby', heading.id)
          section.append(heading)
        }
        const card = element('div', 'workflow-settings-card')
        card.dataset.workflowSettingsSlot = id
        section.append(card)
        cards.set(id, { section, card })
        body.append(section)
      }
      for(const node of parts){
        let group=definition.groups[0][0]
        if(key==='general'){
          if(includes(node,'#btn-theme,#btn-lang'))group='appearance'
          else if(!config.desktop&&node.matches('#network-preferences,#network-stream-preferences'))group='network'
          else if(includes(node,'#btn-preset-add,#btn-manage-presets,#preset-list'))group='presets'
        }else if(key==='servers'){
          if (config.desktop) {
            if (node.id === 'relay-settings') group = 'relay'
            else if (includes(node, '#token-desc,#desktop-token-input')) group = 'access'
            else if (node.matches('.workflow-technical')) group = 'advanced'
            else if (includes(node, '#btn-host-describe,#btn-dsh-start') || node.matches('.workflow-button')) group = 'host'
          } else {
            if (includes(node, '#server-desc,#token-desc,#host-names')) group = 'current'
            else if (includes(node, '#btn-scan-camera,#server-input')) group = 'pair'
            else if (includes(node, '#btn-host-describe,#btn-dsh-start') || node.matches('.workflow-technical,.workflow-button')) group = 'host'
            else group = 'local'
          }
        }else if(key==='notify' && !config.desktop && cards.has(node.dataset.notifyGroup)){
          group=node.dataset.notifyGroup
          if(node.classList.contains('notify-note')){
            const section=cards.get(group).section
            if (group==='types' && !node.hidden) {
              const hint=element('p','notify-note phone-notify-note')
              rename(hint,'轻点审批或任务通知，回到对应的会话。','Tap a request or task notification to return to the session.')
              section.append(hint)
            }
            section.append(node)
            continue
          }
        }else if(key==='notify'&&node.matches('.workflow-technical'))group='advanced'
        else if(key==='about'){
          if(node.matches('.workflow-data-settings'))group='data'
          else if(node.id==='overview-announcement-board')group='announcements'
          else if(node.matches('.feedback-card,.workflow-button')||includes(node,'[data-donate-open],#btn-donate-about'))group='support'
        }
        cards.get(group).card.append(node)
      }
      // Move existing controls rather than rebuilding them: listeners, form state
      // and asynchronously updated regions keep their original DOM identities.
      for(const {section,card} of cards.values())if(!card.children.length||[...card.children].every(node=>node.hidden||node.classList.contains('hidden')))section.hidden=true
      page.classList.add('workflow-subpage');page.setAttribute('aria-labelledby',title.id)
      page.replaceChildren(header,body)
    }
  }
  // Keep the same controls on rotation, including their listeners, values and
  // file chooser state. Tablet layout still owns the original landscape slots.
  function drawerWorkspace(name,path) {
    const row = $('drawer-workspace-choice')
    if (!row) return
    row.hidden = !name
    row.querySelector('b').textContent = name || ''
    row.querySelector('small').textContent = path || ''
  }
  function drawerPresets(rows) {
    const list = $('drawer-types'), select = $('new-session-agent-preset')
    if (!list) return
    list.replaceChildren()
    const known = rows?.find(r => r.isDefault && !r.broken)
    const choices = [{id:'', name:known?.name || label('跟随主机默认','Use host default'),
      description:rows ? label('使用工作区配置','Use workspace settings') : label('正在读取…','Loading…')},
      ...(rows || []).filter(r => r !== known)]
    for (const entry of choices) {
      const row = element('button','drawer-type-row')
      row.type = 'button'
      row.disabled = !!entry.broken
      row.setAttribute('aria-pressed', String(select.value === entry.id))
      const copy = element('span')
      copy.append(element('b','',entry.name || entry.id),element('small','',entry.broken ?
        label('暂不可用','Unavailable') : entry.description || label('仅用于这次对话','Only for this conversation')))
      row.append(copy,icon('pickerCheck'))
      row.addEventListener('click',()=>{
        if (list.contains(row) && [...select.options].some(o => o.value===entry.id && !o.disabled)) {
          select.value = entry.id
          select.dispatchEvent(new Event('change',{bubbles:true}))
          for (const item of list.children) item.setAttribute('aria-pressed',String(item === row))
        }
      })
      list.append(row)
    }
  }
  function setupWorkspacePicker() {
    const trigger = $('phone-workspace-picker')
    const select = $('session-workspace-filter')
    const panel = element('dialog','phone-workspace phone-picker')
    if (!panel.showModal || !trigger || !config.workspaceMenu) return
    const head = element('header','session-dialog-head')
    const title = element('strong')
    title.id = 'phone-picker-title'
    panel.setAttribute('aria-labelledby',title.id)
    head.append(title,button('关闭','Close',()=>panel.close(),'icon-btn'))
    const body = element('div','phone-picker-body')
    panel.append(head,body)
    document.body.append(panel)
    enableSheetDrag(head,root.matchMedia('(orientation: portrait)'))
    panel.addEventListener('click',event=>{if(event.target===panel)panel.close()})
    panel.addEventListener('close',()=>{if(!panel.open) body.replaceChildren()})
    function show(field) {
      const home = field === select
      const menu = config.workspaceMenu()
      const host = config.snapshot().host
      title.textContent = label('切换工作区','Switch workspace')
      const choices = element('div','phone-picker-choices')
      const add = (id,name,path,count) => {
        const row = element('button','phone-picker-row')
        row.type = 'button'
        const active = id === field.value
        row.setAttribute('aria-pressed',String(active))
        const copy = element('span')
        copy.append(element('b','',name))
        if (path) copy.append(element('small','',path))
        row.append(icon('folder'),copy)
        if (active) row.append(icon('pickerCheck'))
        else if (count != null) row.append(element('span','',count+label(' 条',' chats')))
        row.addEventListener('click',()=>{
          panel.close()
          if (!menu.valid() || ![...field.options].some(o=>o.value===id && !o.disabled)) return
          if (field.value===id) return
          field.value=id
          field.dispatchEvent(new Event('input',{bubbles:true}))
          field.dispatchEvent(new Event('change',{bubbles:true}))
        })
        choices.append(row)
      }
      if (home) add('',label('全部工作区','All workspaces'),host+' · '+menu.items.length+label(' 个工作区',' workspaces'))
      for(const item of menu.items) add(item.id,item.name,item.path,item.count)
      if (home && (menu.other || field.value===menu.ungrouped)) add(menu.ungrouped,label('未分组会话','Ungrouped'),'',menu.other)
      body.replaceChildren(element('h3','',host),choices)
      if (home) {
        const actions = element('div','phone-picker-actions')
        for (const [id,mark] of [['btn-new-workspace','plus'],['btn-manage-workspaces','tune']]) {
          const original = $(id)
          if (!original || original.disabled || original.hidden) continue
          const row = element('button')
          row.type = 'button'
          row.append(icon(mark), element('span','',original.textContent.trim()))
          row.addEventListener('click',()=>{panel.close();if(menu.valid())original.click()})
          actions.append(row)
        }
        if (actions.childElementCount) body.append(actions)
      }
      panel.showModal()
      panel.scrollTop = 0
    }
    trigger.hidden=false
    trigger.textContent=select.selectedOptions[0]?.textContent || label('全部工作区','All workspaces')
    trigger.addEventListener('click',()=>show(select))
    const drawer=element('section','drawer-choices')
    const choose=element('button')
    choose.id='drawer-workspace-choice'
    choose.type='button'
    choose.setAttribute('aria-haspopup','dialog')
    const copy=element('span')
    copy.append(element('b'),element('small'))
    choose.append(icon('folder'),copy,icon('pickerSwitch'))
    choose.addEventListener('click',()=>show($('new-session-workspace')))
    const work=element('h4','drawer-section'), type=element('h4','drawer-section')
    rename(work,'工作区','Workspace')
    rename(type,'对话类型','Conversation type')
    const presets=element('div')
    presets.id='drawer-types'
    drawer.append(work,choose,type,presets)
    $('new-session-card').querySelector('.modal-body').before(drawer)
    document.querySelectorAll('.group-drawer-version > div').forEach((row,i) => row.prepend(icon(i?'host':'clientPhone')))
    return panel
  }
  function setupWorkspaceSheet() {
    const source = $('session-workspace-actions')
    const trigger = source.querySelector('summary')
    const menu = source.querySelector('.session-workspace-menu')
    const marks = new Map([['session-workspace-files','folder'],['btn-new-workspace','plus'],['btn-manage-workspaces','grid'],
      ['btn-archived-list','archive'],['workspace-connection','about']])
    const panel = element('dialog','phone-workspace')
    if (!panel.showModal) return
    const header = element('header','session-dialog-head')
    const title = element('strong')
    title.id = 'phone-workspace-title'
    rename(title,'工作区操作','Workspace actions')
    const dismiss = button('关闭','Close',() => panel.close(),'icon-btn')
    header.append(title,dismiss)
    panel.setAttribute('aria-labelledby',title.id)
    panel.append(header)
    document.body.append(panel)
    trigger.addEventListener('click',event => {
      if (!document.body.classList.contains('phone-portrait')) return
      event.preventDefault()
      for (const [id,name] of marks) {
        const item = $(id)
        if (item && !item.querySelector('svg')) item.prepend(icon(name))
      }
      panel.append(menu)
      panel.showModal()
    })
    // Restore the actual buttons before a handler opens another top-layer dialog.
    const restore = () => {
      for (const item of menu.querySelectorAll('button > svg')) item.remove()
      if (menu.parentElement === panel) source.append(menu)
    }
    panel.addEventListener('click',event => {
      if (event.target === panel || menu.contains(event.target) && event.target.closest('button')) {
        panel.close()
        restore()
      }
    },true)
    panel.addEventListener('close',restore)
    enableSheetDrag(header,root.matchMedia('(orientation: portrait)'))
    return panel
  }
  function uploadMark(name) {
    return icon(/\.(?:zip|tar|gz|7z|bz2|rar)$/i.test(name)?'uploadZip':'uploadDoc')
  }
  function refreshUploads() {
    const list = $('phone-upload-rows')
    if (!list || !config.uploads) return
    const state = config.uploads()
    const current = $('phone-upload-current')
    current.hidden = !state.active
    current.firstElementChild.replaceWith(uploadMark(state.name || $('fs-progress-name').textContent))
    $('phone-upload-title').textContent = state.active || state.waiting.length ? label('正在上传','Uploading') : label('上传结果','Upload results')
    list.replaceChildren()
    for (const [index,file] of [...state.waiting,...state.receipts].entries()) {
      const pending = index < state.waiting.length
      const row = element('div','upload-item')
      const copy = element('span')
      const status = pending ? label('等待上传','Queued') : file.failed ? label('上传失败','Failed') : label('已上传','Uploaded')
      copy.append(element('b','',file.name),element('small','',status+' · '+state.format(file.size)))
      row.append(uploadMark(file.name),copy)
      if (pending) {
        const cancel=button('取消','Cancel',()=>{state.remove(file);refreshUploads()},'upload-remove')
        cancel.setAttribute('aria-label',label('取消上传 ','Cancel upload ')+file.name)
        row.append(cancel)
      } else if (file.failed) row.append(element('b','upload-failed','!'))
      else row.append(icon('pickerCheck'))
      list.append(row)
    }
  }
  function openUploads(trigger) {
    const source = $('fs-progress')
    if (source.querySelector('dialog') || !document.body.classList.contains('phone-portrait')) return
    const panel = element('dialog','phone-live-sheet phone-transfer')
    if (!panel.showModal) return
    const dest = config.uploads()
    const host = config.snapshot().host
    const heading = label('上传到','Upload to ') + host
    panel.setAttribute('aria-label',heading)
    const header = element('header','phone-menu-head')
    const dismiss = button('关闭','Close',() => panel.close(),'icon-btn')
    dismiss.setAttribute('aria-label',label('关闭','Close'))
    header.append(dismiss,element('strong','',heading))
    const folder = dest.path || $('fs-path').textContent
    const path = element('div','phone-upload-path')
    const copy = element('span')
    copy.append(element('b','',folder.split(/[\\/]/).filter(Boolean).pop() || folder),element('small','',folder))
    path.append(icon('folder'),copy)
    const controls = [...source.childNodes]
    const current = element('div','upload-item')
    current.id = 'phone-upload-current'
    const size = element('small','',$('fs-progress-text').textContent.replace(/^\d+% · /,'').replace(/\.0 /g,' '))
    size.id = 'phone-upload-size'
    const info = element('span')
    const actions = source.querySelector('.fs-progress-actions')
    info.append($('fs-progress-name'),size,source.querySelector('.fs-progress-track'),$('fs-progress-text'))
    current.append(icon('uploadDoc'),info,actions)
    const list = element('div')
    list.id = 'phone-upload-rows'
    const card = element('div','phone-transfer-card')
    card.append(current,list)
    const title = element('h3')
    title.id = 'phone-upload-title'
    panel.append(header,element('h3','',label('目标目录','Destination')),path,title,card,
      button('返回文件列表','Back to files',() => panel.close(),'phone-upload-back'))
    source.append(panel)
    const observer = new MutationObserver(() => {
      if (source.closest('.hidden,[hidden],[inert]') || !document.body.classList.contains('phone-portrait')) panel.close()
    })
    observer.observe(source,{attributes:true,attributeFilter:['class','hidden','inert']})
    observer.observe(document.body,{attributes:true,attributeFilter:['class']})
    panel.addEventListener('close',()=>{
      observer.disconnect()
      panel.replaceWith(...controls)
      if (trigger.isConnected) trigger.focus({preventScroll:true})
    },{once:true})
    refreshUploads()
    enableSheetDrag(header,root.matchMedia('(orientation: portrait)'))
    panel.showModal()
  }
  // Keep each menu's own handlers and Android back behavior in the top layer.
  function menuSheet(id,trigger,zh,en,onOpen,onDismiss) {
    const menu = $(id)
    if (!menu?.showPopover) return () => {}
    const header = element('header','phone-menu-head')
    const title = element('strong')
    rename(title,zh,en)
    const dismiss = button('关闭','Close',() => $(trigger).click(),'icon-btn')
    header.append(dismiss,title)
    header.hidden = true
    const sync = () => {
      const phone = document.body.classList.contains('phone-portrait')
      header.hidden = !phone
      if (!phone) {
        menu.removeAttribute('popover')
        return
      }
      if (!menu.hasAttribute('popover')) menu.setAttribute('popover','auto')
      const show = !menu.classList.contains('hidden')
      if (show && !menu.matches(':popover-open')) {
        title.textContent = label(zh,en)
        dismiss.setAttribute('aria-label',label('关闭','Close'))
        // Opening the plugin menu replaces its contents, including the header.
        if (header.parentNode !== menu) menu.prepend(header)
        onOpen?.(menu)
        menu.showPopover()
        if (onDismiss) menu.querySelector('[role=menuitem]:not(:disabled)')?.focus()
      }
      if (!show && menu.matches(':popover-open')) menu.hidePopover()
    }
    new MutationObserver(sync).observe(menu,{attributes:true,attributeFilter:['class']})
    menu.addEventListener('toggle',event => {
      if (event.newState === 'closed' && menu.hasAttribute('popover') && !menu.matches(':popover-open')) {
        onDismiss?.()
        menu.classList.add('hidden')
        $(trigger).classList.remove('active')
      }
    })
    return sync
  }
  function setupPermissionRow() {
    const options = $('permission-submenu')
    const value = element('bdi')
    const control = button('当前权限','Current permission', () => {
      const expanded = control.getAttribute('aria-expanded') === 'true'
      control.setAttribute('aria-expanded', String(!expanded))
      if (!expanded) control.scrollIntoView({block:'nearest'})
    },'portrait-only phone-permission')
    control.setAttribute('aria-controls',options.id)
    control.append(value)
    options.before(control)
    const update = () => {
      const current = options.querySelector('.perm-opt.current')
      if (current || !options.querySelector('.perm-confirm-title')) {
        value.textContent = current?.firstChild?.textContent || label('选择权限','Select')
        value.title = current?.title || ''
      }
    }
    new MutationObserver(update).observe(options,{childList:true})
    return () => {
      control.setAttribute('aria-expanded','false')
      update()
    }
  }
  function setupPromptSheet() {
    const group = $('preset-menu-group'), menu = $('preset-menu-list')
    if (!group || !menu || !$('composer-menu')?.showPopover || !config.presets) return
    const open = button('预设提示词','Reusable prompts',() => {
      $('btn-plus').click()
      const content = element('div','phone-prompts')
      const list = element('div','phone-prompt-list')
      const presets = new Map(config.presets().map(p => [p.id,p]))
      for (const chip of menu.querySelectorAll('[data-preset]')) {
        const preset = presets.get(chip.dataset.preset)
        if (!preset) continue
        const row = element('button')
        row.type = 'button'
        row.append(icon('pages'),element('span','',preset.name),element('small','',preset.text))
        row.addEventListener('click',() => {
          close()
          if (menu.contains(chip)) chip.click()
        })
        list.append(row)
      }
      const manage = button('管理预设提示词','Manage reusable prompts',() => {
        close()
        config.settings('general')
        $('settings-page-general').querySelector('.phone-presets')?.click()
      })
      manage.prepend(icon('edit'))
      content.append(element('h3','',label('常用提示词','Saved prompts')),list,manage)
      openSheet(label('预设提示词','Reusable prompts'),content)
    },'portrait-only phone-open-prompts')
    open.prepend(icon('list'))
    const count = element('span')
    open.append(count)
    const refresh = () => {
      const n = String(menu.childElementCount)
      rename(count,n + ' 条', n)
      count.textContent = label(n + ' 条', n)
    }
    new MutationObserver(refresh).observe(menu,{childList:true})
    refresh()
    group.append(open)
  }
  // Move the actual decision controls, including their original listeners and
  // full request, into one sheet. Nothing decides an expired or replaced request.
  function reviewRequest(source, trigger) {
    if (!source || !document.body.classList.contains('phone-portrait')) return false
    const key = source.hasAttribute('data-session-approval') ? 'sessionApproval' : 'overviewApproval'
    const id = source.dataset[key], request = config.reviewApproval?.(id)
    const footer = source.querySelector('.deck-review-footer')
    const panel = element('dialog','phone-live-sheet phone-approval')
    if (!footer || !request || !panel.showModal) return false
    panel.dataset[key] = id
    const heading = label('工具审批','Tool approval')
    panel.setAttribute('aria-label',heading)
    const header = element('header','phone-menu-head')
    const dismiss = button('关闭','Close',() => panel.close(),'icon-btn')
    dismiss.setAttribute('aria-label',label('关闭','Close'))
    header.append(dismiss,element('strong','',heading))
    const content = element('div','phone-request')
    content.innerHTML = request.content
    content.querySelector('.request-heading').prepend(icon('terminal'))
    const command = content.querySelector('[data-inline-command]')
    const details = command && footer.querySelector('.deck-more')
    const summary = details?.querySelector('summary')
    const fullLabel = summary?.textContent
    if (summary) {
      command.replaceWith(details)
      summary.title = fullLabel
      summary.setAttribute('aria-label', fullLabel + ': ' + command.textContent)
      summary.replaceChildren(command)
    }
    const marker = document.createComment('approval')
    footer.before(marker)
    panel.append(header,content,footer)
    document.body.append(panel)
    const valid = () => request.valid() && document.body.classList.contains('phone-portrait')
    const observer = new MutationObserver(() => {
      if (!valid()) panel.close()
    })
    observer.observe($(key === 'sessionApproval' ? 'session-pending' : 'overview-attention-list'),{childList:true})
    observer.observe(document.body,{attributes:true,attributeFilter:['class']})
    // A new event may invalidate the request within the same event loop.
    panel.addEventListener('click', event => {
      if (!event.target.closest('.deck-decision')) return
      if (!valid()) {
        event.stopImmediatePropagation()
        panel.close()
        return
      }
      queueMicrotask(() => panel.close())
    },true)
    panel.addEventListener('close',() => {
      observer.disconnect()
      if (summary) {
        summary.textContent = fullLabel
        summary.removeAttribute('title')
        summary.removeAttribute('aria-label')
        footer.append(details)
      }
      if (marker.isConnected) marker.replaceWith(footer)
      panel.remove()
      if (trigger.isConnected) trigger.focus({preventScroll:true})
    },{once:true})
    enableSheetDrag(header,root.matchMedia('(orientation: portrait)'))
    panel.showModal()
    return true
  }
  function setupMobileLayout() {
    $('fs-upload-details')?.addEventListener('click',event => openUploads(event.currentTarget))
    for (const id of ['session-pending','overview-attention-list']) {
      $(id)?.addEventListener('click',event => {
        const trigger = event.target.closest('.phone-review-request,.overview-review-request')
        if (trigger) reviewRequest(trigger.closest('[data-session-approval],[data-overview-approval]'),trigger)
      })
    }
    const workspaceSheet = setupWorkspaceSheet()
    const picker = setupWorkspacePicker()
    setupPromptSheet()
    const commands = menuSheet('composer-menu','btn-plus','指令','Commands',setupPermissionRow())
    for (const [id,name] of [['session-path-open','folder'], ['session-path-copy','copy'], ['session-id-copy','copy']]) {
      $(id).prepend(icon(name))
    }
    const shortcuts = menuSheet('plugin-shortcuts-menu','btn-plugin-shortcuts','插件快捷入口','Plugin shortcuts',
      null,() => root.DshExtensions?.closeShortcuts())
    const attachments = menuSheet('composer-image-menu','btn-image','添加附件','Add attachment', menu => {
      const path = [...$('session-sub').querySelectorAll('bdi')].map(node => node.textContent).join(' · ')
      let location = menu.querySelector('.attachment-path')
      if (!location) {
        location = element('div','portrait-only attachment-path')
        const files = button('查看工作区文件','Workspace files',() => {
          $('btn-image').click()
          config.files()
        },'portrait-only attachment-files')
        files.type = 'button'
        files.setAttribute('role','menuitem')
        files.prepend(icon('folder'))
        menu.append(location,files)
      }
      location.textContent = path
    })
    const commandList = $('composer-command-list')
    const separateCommands = () => {
      for (const chip of commandList.querySelectorAll('[data-cmd]')) {
        if (chip.childElementCount) continue
        const parts = chip.textContent.match(/^(\/\S+)\s+(.+)$/)
        if (!parts) continue
        const short = {'/goal':['任务目标','Task goal'], '/plan':['进入或退出计划模式','Enter or leave plan mode'], '/export':['导出会话日志','Export conversation log']}[parts[1]]
        const caption = element('span','command-label',parts[2])
        chip.replaceChildren(element('span','command-key',parts[1] + ' '),caption)
        if (short) {
          chip.append(element('span','portrait-only command-short',label(...short)))
          caption.classList.add('command-long')
        }
      }
    }
    separateCommands()
    new MutationObserver(separateCommands).observe(commandList,{childList:true,subtree:true})
    for (const [id,name] of Object.entries({'file-preview-download':'download','session-open-drawer':'sidebar','btn-rename-session':'edit',
      'btn-stats':'chart','btn-insights':'model','btn-session-info':'about','btn-archive-session':'archive'})) {
      const control=$(id)
      if(!control?.dataset.i18n)continue
      const caption=element('span','',control.textContent)
      caption.dataset.i18n=control.dataset.i18n
      delete control.dataset.i18n
      const mark=icon(name)
      mark.classList.add('portrait-only')
      control.replaceChildren(mark,caption)
    }
    // Preserve button identities and translated captions when the layout changes.
    for (const [selector, name] of Object.entries({
      '#group-drawer-trigger .brand-sidebar-icon':'sidebar', '#btn-quick-operations svg':'receipts',
      '#btn-plugin-shortcuts svg':'grid', '#btn-search-sessions svg':'search',
      '#session-drawer-trigger svg':'sidebar', '#btn-back svg':'back', '#btn-session-more svg':'dots',
      '.session-toolbar-icon svg':'dots', '#fs-refresh svg':'refresh',
      '#mobile-nav [data-view=view-home] svg':'chat', '#mobile-nav [data-view=view-files] svg':'folder',
      '#mobile-nav [data-view=view-devices] svg':'devices'
    })) {
      const existing = document.querySelector(selector)
      if (existing) existing.replaceChildren(...icon(name).childNodes)
    }
    for (const [selector, name] of Object.entries({
      '#btn-new-session':'plus','#hub-add':'plus','#fs-new-workspace':'plus','[data-file-inbox-open]':'inbox'
    })) {
      const control = document.querySelector('#main ' + selector)
      if (!control) continue
      const caption = element('span',name === 'inbox' ? 'inbox-caption' : '',control.textContent)
      for (const key of ['i18n','flowZh','flowEn']) {
        if (!control.dataset[key]) continue
        caption.dataset[key] = control.dataset[key]
        delete control.dataset[key]
      }
      const mark = icon(name)
      mark.classList.add('portrait-only')
      control.replaceChildren(mark,caption)
    }
    const media = root.matchMedia('(orientation: portrait)')
    const collapse = $('group-drawer-collapse')
    collapse.querySelector('svg').classList.add('wide-only')
    const collapseMark = icon('sidebar')
    collapseMark.classList.add('portrait-only')
    collapse.append(collapseMark)
    const fileMark=icon('folder')
    fileMark.classList.add('portrait-only')
    const fileButton=$('btn-chat-file')
    if(fileButton?.dataset.i18n){
      const caption=element('span','',fileButton.textContent)
      caption.dataset.i18n=fileButton.dataset.i18n
      delete fileButton.dataset.i18n
      fileButton.replaceChildren(fileMark,caption)
    }
    for (const head of document.querySelectorAll('.session-dialog-head,.workflow-sheet-head')) {
      if (head.closest('.phone-workspace')) continue
      if (!root.DshTablet?.embedded) enableSheetDrag(head, media)
    }
    const drawerIcons = {new:'edit',search:'search',recent:'history',files:'folder',operations:'receipts',
      plugins:'plugins',groups:'devices',settings:'tune',version:'about',edit:'tune'}
    for (const id of ['drawer-workspace-files','drawer-archive']) $(id)?.prepend(icon(id==='drawer-archive'?'archive':'folder'))
    const captions = {
      new:['新建','New'], search:['搜索','Search'], recent:['最近','Recent'], files:['文件','Files'],
      operations:['审批','Review'], plugins:['插件','Plugins'], groups:['电脑','Hosts'],
      settings:['设置','Settings'], version:['版本','Version'], edit:['编辑','Edit']
    }
    for (const entry of document.querySelectorAll('#group-drawer [data-drawer-open-panel]')) {
      const words = captions[entry.dataset.drawerOpenPanel]
      if (!words) continue
      entry.querySelector('svg')?.replaceChildren(...icon(drawerIcons[entry.dataset.drawerOpenPanel]).childNodes)
      const caption = element('span', 'portrait-only rail-caption')
      caption.setAttribute('aria-hidden','true')
      rename(caption, ...words)
      entry.append(caption)
    }
    const files = $('view-files'), upload = $('fs-upload-btn'), create = $('fs-new-workspace')
    const uploadMark = icon('upload')
    uploadMark.classList.add('portrait-only')
    upload.prepend(uploadMark)
    const fileActions = files.querySelector('.fs-actions')
    const sort = $('session-sort'), sortHome = sort.parentElement
    const more = $('settings-home'), connections = more.querySelector('.workflow-more-group')
    const tools = more.querySelector('.workflow-tool-list')?.parentElement
    const appearance = $('workflow-group-general-appearance')?.parentElement
    const input = $('workflow-group-general-input')?.parentElement
    const presets = $('workflow-group-general-presets')?.parentElement
    const presetCard = presets?.querySelector('.workflow-settings-card')
    if (input && presetCard && typeof HTMLDialogElement !== 'undefined' && HTMLDialogElement.prototype.showModal) {
      const open = button('预设提示词','Reusable prompts',() => {
        detail(label('预设提示词','Reusable prompts'),presetCard)
      },'portrait-only setting-row phone-presets')
      const count = element('span')
      count.id = 'phone-preset-count'
      open.append(count)
      input.querySelector('.workflow-settings-card').append(open)
      presets.classList.add('phone-preset-source')
    }
    const moreIcon = document.querySelector('#mobile-nav [data-view="view-settings"] .nav-ico')
    const gear = moreIcon.firstElementChild, dots = icon('more')
    const workspace = $('workspace-nav'), fileWorkspace = files.querySelector('.fs-workspace-nav')
    for (const bar of [workspace, fileWorkspace]) {
      const mark = icon('folder')
      mark.classList.add('portrait-only','workspace-mark')
      bar.prepend(mark)
    }
    const order = icon('sort')
    order.classList.add('portrait-only','sort-mark')
    // A narrow second pane still belongs to the tablet. Keep one live set of
    // controls, including native file inputs, across splits and rotation.
    let previous
    const agents = $('btn-subagents')
    const branch = icon('branch')
    branch.classList.add('portrait-only')
    $('composer-status-text')?.after(branch)
    const runBar = $('composer-status')
    const placeAgents = () => {
      if (!agents || !runBar) return
      const running = document.body.classList.contains('phone-portrait') && !runBar.classList.contains('hidden')
      const anchor = $(running ? 'btn-cancel' : 'btn-session-more')
      if (anchor && agents.nextElementSibling !== anchor) anchor.before(agents)
    }
    if (runBar) new MutationObserver(placeAgents).observe(runBar,{attributes:true,attributeFilter:['class']})
    const updateLayout = () => {
      const tablet = document.body.classList.contains('pad')
      const portrait = media.matches && !tablet && !root.DshTablet?.embedded
      const grouped = portrait || tablet
      document.body.classList.toggle('phone-portrait', portrait)
      if (portrait) config.phonePreferences?.()
      commands()
      attachments()
      shortcuts()
      if (!portrait && workspaceSheet?.open) workspaceSheet.close()
      if (!portrait && picker?.open) picker.close()
      placeAgents()
      if(!portrait && $('group-drawer')?.dataset.fullSearch) delete $('group-drawer').dataset.fullSearch
      if (grouped === previous) return
      previous = grouped
      if (grouped) {
        $('session-workspace-actions').before(order, sort)
        files.querySelector('.mobile-page-head').append(upload)
        fileWorkspace.append(create)
        if (tools && connections) more.append(connections)
        if (input && appearance) input.before(appearance)
        moreIcon.replaceChildren(dots)
      } else {
        order.remove()
        sortHome.append(sort)
        fileActions.append(create,upload)
        if (tools && connections) tools.before(connections)
        if (input && appearance) input.after(appearance)
        moreIcon.replaceChildren(gear)
      }
    }
    root.DshWorkflow.updateLayout = updateLayout
    updateLayout()
    media.addEventListener('change',updateLayout)
  }
  // Only non-destructive information and menu sheets have a drag handle.
  // Scrolling the contents, pressing Close and native Back keep their own paths.
  function enableSheetDrag(head, media) {
    const dialog = head.closest('dialog')
    if (!dialog) return
    let drag
    const reset = () => {
      drag = null
      dialog.style.removeProperty('--sheet-drag')
      dialog.classList.remove('sheet-dragging')
    }
    head.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || !media.matches || event.target.closest('button')) return
      head.setPointerCapture(event.pointerId)
      drag = { id:event.pointerId, start:event.clientY }
    })
    head.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.id || !media.matches) return
      const distance = Math.max(0,event.clientY - drag.start)
      if (distance < 4 && !dialog.classList.contains('sheet-dragging')) return
      dialog.classList.add('sheet-dragging')
      dialog.style.setProperty('--sheet-drag', distance + 'px')
    })
    head.addEventListener('pointerup', event => {
      if (event.pointerId !== drag?.id) return
      const dismiss = media.matches && event.clientY - drag.start >= Math.min(104,dialog.clientHeight * .25)
      reset()
      if (dismiss && dialog.open) dialog.close()
    })
    head.addEventListener('lostpointercapture', event => { if (event.pointerId === drag?.id) reset() })
    dialog.addEventListener('close', reset)
    media.addEventListener('change',reset)
  }
  function setupStart() {
    const desktop=config.desktop,home=$(desktop?'view-sessions':'view-home');if(!home)return
    const head = element(desktop ? 'section' : 'div', desktop ? 'workflow-start' : 'session-home-status')
    connectionButton=button('检查连接…','Checking connection…',connectionDetails,'workflow-connection');connectionButton.id='workflow-connection'
    connectionButton.removeAttribute('data-flow-zh');connectionButton.removeAttribute('data-flow-en')
    if (desktop) {
      const title = element('div', 'workflow-page-head'), heading = element('h1')
      rename(heading, '会话', 'Conversations')
      title.append(heading, connectionButton)
      head.append(title)
    } else {
      head.append(connectionButton)
      const doctor = $('home-doctor')
      if (doctor) head.append(doctor)
    }
    attention=element('section','workflow-attention');attention.id='workflow-attention'
    const attentionTitle=element('h2');rename(attentionTitle,'待处理','Needs attention');attention.append(attentionTitle)
    const pending=$(desktop?'ds-overview-attention-list':'overview-attention-list');if(pending)attention.append(pending)
    head.append(attention)
    const notice=element('div','workflow-notice');notice.id='workflow-unconfirmed';notice.hidden=true
    notice.append(element('span','',label('有操作结果待确认','Some operation results are unconfirmed')),button('查看回执','Check receipts',showOperations));head.append(notice)
    if (desktop) home.prepend(head)
    else $('workspace-nav').after(head)
    const announcements=$('overview-announcement-board')
    if(announcements)$('settings-page-about')?.append(announcements)
    const stat=$('stat-strip');if(stat)stat.hidden=true
  }
  function translate() {
    const english=root.I18N?.lang==='en'
    for(const el of document.querySelectorAll('[data-flow-zh]'))el.textContent=english?el.dataset.flowEn:el.dataset.flowZh
    if(!config.desktop&&$('btn-plus')){
      $('btn-plus').setAttribute('aria-label',label('指令与权限','Commands and permissions'))
      $('btn-plus').title=label('指令与权限','Commands and permissions')
    }
    $('workflow-models')?.setAttribute('aria-label',label('模型与思考深度','Model and reasoning'))
  }
  function update() {
    refreshVisibleCache()
    if(!config)return
    const snapshot=config.snapshot(),english=root.I18N?.lang==='en'
    if(snapshot.token&&config.operations&&root.DshOperations){
      const context=config.operations(),identity=JSON.stringify([context.url('/api/operations'),context.headers.authorization,context.scopeEnabled])
      if(identity!==receiptIdentity){receiptIdentity=identity;void root.DshOperations.restore(context).then(()=>{if(identity===receiptIdentity)update()}).catch(()=>{})}
    }
    if(connectionButton){
      const primary = snapshot.connection?.primary
      const online = primary ? ['online', 'partial', 'poll'].includes(primary) :
        !snapshot.connectionIssue && !snapshot.offline && !!snapshot.gateway && !!snapshot.dsh
      const status = primary ? root.DshNetwork.connectionLabel(primary, english)
        : snapshot.connectionIssue===426 ? label('需配对', 'Pair device') : snapshot.connectionIssue ? label('鉴权失败', 'Access denied')
        : !snapshot.token ? label('连接主机', 'Connect host') : snapshot.offline ? label('设备离线', 'Device offline')
        : online ? label('已连接', 'Connected') : label('正在恢复连接', 'Reconnecting')
      connectionButton.textContent = config.desktop ? status + ' · ' + (snapshot.host || label('当前主机', 'Current host')) : status
      connectionButton.classList.toggle('is-online', online)
      if (!config.desktop) {
        connectionButton.hidden = online && snapshot.token
        const doctor = $('home-doctor')
        if (doctor) doctor.hidden = online || !snapshot.token || snapshot.offline
      }
    }
    if(attention)attention.hidden=!snapshot.pending
    const alternate=$('workflow-steer');if(alternate){alternate.hidden=!snapshot.busy;alternate.disabled=!!snapshot.sending}
    const send=$('btn-send');if(send&&!snapshot.sending){send.textContent=snapshot.busy?label('排队发送','Queue'):label('发送','Send');send.setAttribute('aria-label',send.textContent)}
    const unconfirmed=$('workflow-unconfirmed');if(unconfirmed)unconfirmed.hidden=!(root.DshOperations?.pending().some(row=>row.phase==='unknown'))
    document.documentElement.dataset.workflowLang=english?'en':'zh'
    translate()
    root.DshDeviceHub?.refresh()
  }
  function mount(options) {
    if(config)return;config=options;document.body.classList.add('workflow-v8')
    sheet=element('dialog','workflow-sheet');sheet.id='workflow-sheet'
    const header=element('header','workflow-sheet-head');header.append(element('h2'),button('关闭','Close',close));sheet.append(header,element('div','workflow-sheet-body'));document.body.append(sheet)
    sheet.addEventListener('click',event=>{if(event.target===sheet)close()})
    sheet.addEventListener('close',()=>{if(!sheet.open){restoreAttention();operationList=null}})
    setupMore();setupStart();setupComposer();config.start?.()
    const relaySettings=$('relay-settings')
    if(relaySettings){
      const cloudPage=$('settings-page-cloud-relay')
      if(cloudPage)root.DshSponsor?.setInAppEntry(()=>config.settings('cloud-relay'))
      const relay = root.DshRelaySettings?.mount(relaySettings,{connection:config.relay||config.operations,service:!!cloudPage,
        hostSummary:config.relayHost,syncActivation:config.syncRelayActivation,onImport:config.importTree,selectHost:config.selectTreeHost,
        manageHosts:()=>{
          config.settings('servers')
          root.DshDeviceHub?.advancedPage?.('servers')
          const group=$('workflow-settings-servers-local')
          if(group) {
            group.open=true
            group.querySelector('summary')?.focus({preventScroll:true})
            group.scrollIntoView({block:'start'})
          }
        }})
      if (cloudPage && relay && typeof root.NativeBackground?.takeCloudRelayActivation === 'function') {
        const receiveActivation = () => {
          if (config.cloudRelayReady?.() === false) return
          const raw = root.NativeBackground.takeCloudRelayActivation()
          if (!raw) return
          config.settings('cloud-relay')
          root.DshDeviceHub?.advancedPage?.('cloud-relay')
          relay.receiveActivation(raw)
        }
        root.addEventListener('dsh-relay-activation', receiveActivation)
        receiveActivation()
      }
      root.DshE2eeTransport?.mount(relaySettings,{connection:config.relay||config.operations,onConnect:config.e2eeConnect,onModeChange:config.e2eeModeChange,onAutoPaired:config.e2eeAutoPaired,onScan:config.e2eeScan})
    }
    setupSecondaryPages()
    if (!config.desktop) setupMobileLayout()
    const overview=$('view-activity');if(overview)overview.dataset.workflowLegacy='overview'
    if(!config.desktop){
      const badge=$('nav-pending')
      if(badge)badge.remove()
      for(const el of document.querySelectorAll('.bottom-nav [data-view="view-activity"],.bottom-nav [data-view="view-plugins"],nav [data-view="view-activity"],nav [data-view="view-plugins"]'))el.remove()
      rename(document.querySelector('nav [data-view="view-settings"] [data-i18n]'),'更多','More')
      if(badge)document.querySelector('nav [data-view="view-home"]')?.append(badge)
    }else{
      const sessions=document.querySelector('.ds-nav-item[data-view="view-overview"]')
      if(sessions){sessions.dataset.view='view-sessions';rename(sessions.querySelector('[data-i18n]'),'会话','Conversations')}
      for(const el of document.querySelectorAll('.ds-nav-item[data-view="view-plugins"]'))el.hidden=true
      rename(document.querySelector('[data-view="view-settings"] [data-i18n]'),'更多','More')
    }
    new MutationObserver(update).observe(document.documentElement,{attributes:true,attributeFilter:['lang']})
    root.addEventListener('dsh-operation-change',update)
    update()
  }
  async function clearStorage() {
    // Unavailable IndexedDB must not prevent removal of credentials.
    let cleared = true
    try { if (root.DSHTheme?.clearSkins) await root.DSHTheme.clearSkins() } catch { cleared = false }
    config?.clearApprovalRecords?.()
    root.DshDiagnostics?.clear()
    const keys=new Set(['activeServer','busySendMode','dsShowArchivedV1','dshAdminDoctorCollapsed','dshAdminToken',
      'dshLang','dshNetworkModeV1','dshWeakStreamOff','dshTheme','dshSkinFirst','fsWorkspaceIdV1','lastNewSessionWorkspaceV1','mobileEnterAction',
      'notify','peakRemind','server','servers','servers-v1','servers-v2','sessionSort','showArchivedV1','showTools',
      'steerSendingEnabled','token','workspaceFilterV1','dshRemoteClientIdV2','dshPromptPresets','seenNotesVersion',
      'dshCollapsedGoalsV1','workbenchOrderV1','seenAnnouncementsV1','announcementHistoryV1','announcementVotesV1',
      'dshAdminEnabledHostIPsV1','dshAdminManualHostIPsV1','dshRemoteOperationReceiptsV1','dshRemoteDiagnosticsV1','dshRemoteDiagnosticsV1Salt','dshRemoteOnboardingV1'])
    keys.add('dshTabletWorkspaceV1')
    keys.add('dsh-relay-automatic-checkout-v1')
    for(const key of Object.keys(localStorage))if(keys.has(key)||/^(?:(?:sessions|history)Cache|dshApprovalRecordsV[12]:|dshRemoteFileInboxV[12]:|dshHostPrefsV1:)/.test(key))localStorage.removeItem(key)
    sessionStorage.removeItem('dsh-relay-automatic-checkout-v1')
    sessionStorage.removeItem('dshRemoteOperationReceiptsV1')
    sessionStorage.removeItem('dshRemoteLayout')
    return cleared
  }
  root.DshWorkflow={mount,update,close,detail,icon,reviewRequest,connectionDetails,showOperations,clearStorage,preview,drawerWorkspace,drawerPresets,refreshUploads,isMounted:()=>!!config}
})(window)
