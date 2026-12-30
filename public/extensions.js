/* Optional plugin views. Entry points belong to installed plugins and session actions. */
'use strict';
window.DshExtensions = (() => {
  let current, cache
  let shortcuts
  const catalog = [
    { id: 'skills', name: '@linxin666/dsh-client-ui-skill-explorer', label: '打开技能中心', summary: '浏览、搜索和阅读主机上的技能', verified: '0.4.13' },
    { id: 'teams', name: '@nanmicoder/dsh-agent-teams', label: '查看智能体团队', summary: '查看智能体团队、任务与成员状态', verified: '0.1.28' },
    { id: 'cost', name: 'dsh-cost-meter', label: '查看费用与额度', summary: '查看费用、套餐额度与峰谷提醒', verified: '1.9.46' },
    { id: 'context', name: 'dsh-context', label: '查看当前会话上下文', session: true, summary: '查看会话上下文用量与构成', verified: '0.78.2' },
    { id: 'tasks', name: '@linxin666/dsh-client-ui-task-board', label: '查看任务看板', summary: '只读查看任务、执行结果与计划时间', verified: '0.4.13' },
  ]
  const empty = () => ({ known: false, skills: false, cost: false, context: false, teams: false, tasks: false })
  const helpUrl = 'https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/wiki/plugins.md'
  const reasons = {
    'not-installed': ['未安装', 'Not installed'], disabled: ['配置未启用', 'Disabled in configuration'],
    'runtime-unknown': ['运行状态未知', 'Runtime status unknown'], waiting: ['等待启动或依赖', 'Waiting for startup or dependencies'],
    'runtime-failed': ['插件启动失败', 'Plugin startup failed'], 'restart-required': ['配置已更新，待重启 DSH', 'Configuration updated; restart DSH'],
    unverified: ['运行中，接口待读取验证', 'Running; interface not verified yet'], available: ['接口读取成功', 'Interface read succeeded'],
    unsupported: ['接口不兼容', 'Unsupported interface'], 'endpoint-missing': ['主机未提供适配接口', 'Adapter endpoint unavailable on host'], 'read-failed': ['接口读取失败，可重试', 'Interface read failed; retry available'],
    timeout: ['接口读取超时，可重试', 'Interface read timed out; retry available'], 'host-denied': ['主机拒绝读取，请检查认证', 'Host denied access; check authentication'],
  }
  function diagnosticsFor(snapshot, item, config) {
    return catalog.filter(feature => feature.name === item.name).map(feature => {
      const installed = snapshot?.items?.find(row => row?.name === feature.name)
      const runtime = [...(Array.isArray(installed?.runtime) ? installed.runtime : []), ...(snapshot?.runtime || []).filter(row => row?.name === feature.name)]
      const changed = snapshot?.pendingRestart && snapshot.operations?.some(job => job.name === feature.name && job.restartRequired && ['complete','failed','interrupted'].includes(job.phase))
      const observed = config && same(config) ? cache.observations?.[feature.id] : null
      const fresh = observed && observed.version === installed?.version && Date.now() - observed.at < 300000
      const code = !installed ? 'not-installed' : changed ? 'restart-required' : installed.enabled !== true ? 'disabled'
        : snapshot.runtimeAvailable !== true ? 'runtime-unknown' : runtime.some(row => row?.phase === 'failed') ? 'runtime-failed'
        : !runtime.length || runtime.some(row => row?.enabled === false || row?.phase !== 'active') ? 'waiting'
        : snapshot.adaptations?.[feature.id]?.supported === false ? 'unsupported' : fresh ? observed.code : 'unverified'
      return { id: feature.id, code, label: reasons[code][window.I18N?.lang === 'en' ? 1 : 0], helpUrl, checkedAt: fresh ? observed.at : null }
    })
  }
  function reportAvailability(config, id, result) {
    if (!config || !catalog.some(row => row.id === id) || !same(config)) return
    const native = identity(config)
    if (!native.valid() || config.valid && !config.valid()) return
    const code = result?.ok === true && result.available !== false ? 'available'
      : result?.code === 'unsupported' ? 'unsupported' : ['not-installed','endpoint-missing'].includes(result?.code) ? 'endpoint-missing'
      : result?.code === 'host-denied' ? 'host-denied' : result?.code === 'timeout' ? 'timeout' : 'read-failed'
    cache.observations ||= {}
    cache.observations[id] = { code, at: Date.now(), version: cache.snapshot?.items?.find(row => row.name === catalog.find(feature => feature.id === id).name)?.version }
  }
  function capabilitiesOf(snapshot) {
    if (snapshot?.ok !== true || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.runtime)) return empty()
    const result = { ...empty(), known: true }
    for (const feature of catalog) {
      const item = snapshot.items.find(row => row?.name === feature.name)
      if (item?.enabled !== true || snapshot.runtimeAvailable !== true) continue
      if (snapshot.adaptations?.[feature.id]?.supported === false) continue
      if (item.runtime != null && !Array.isArray(item.runtime)) continue
      const runtime = [...(item.runtime || []), ...snapshot.runtime.filter(row => row?.name === feature.name)]
      result[feature.id] = runtime.length > 0 && runtime.every(row => row && row.enabled !== false && row.phase === 'active')
    }
    return result
  }
  function featuresFor(snapshot, item, session = false) {
    const available = capabilitiesOf(snapshot)
    return catalog.filter(feature => feature.name === item.name && available[feature.id] && (!feature.session || session))
  }
  function identity(config) { return config.connection || config }
  function same(config) {
    const next = identity(config)
    return cache && cache.connection.valid() && next.valid() && (typeof next.server === 'string'
      ? cache.connection.server === next.server && cache.connection.token === next.token : cache.connection === next)
  }
  function remember(config, snapshot) {
    if (!config.valid()) return
    if (!same(config)) { cache?.controller?.abort(); cache = { connection: identity(config) } }
    cache.value = capabilitiesOf(snapshot); cache.at = Date.now()
    cache.snapshot = snapshot
    cache.serial = (cache.serial || 0) + 1
  }
  function invalidateCapabilities() { cache?.controller?.abort(); cache = null }
  async function getCapabilities(config) {
    if (!config.valid()) return empty()
    if (!same(config)) { invalidateCapabilities(); cache = { connection: identity(config) } }
    const record = cache
    if (record.value && Date.now() - record.at < 15000) return record.value
    if (record.task) return record.task
    record.controller = new AbortController()
    const serial = record.serial || 0
    record.task = (async () => {
      try {
        const response = await fetch(config.url('/remote/api/plugins/state'), { headers: config.headers,
          signal: AbortSignal.any([record.controller.signal, AbortSignal.timeout(15000)]) })
        const body = await response.text()
        if (body.length > 2 * 1024 * 1024) return empty()
        const snapshot = JSON.parse(body)
        if (!response.ok || !config.valid() || cache !== record || snapshot?.ok !== true) return empty()
        if ((record.serial || 0) !== serial) return record.value || empty()
        record.snapshot = snapshot; record.value = capabilitiesOf(snapshot); record.at = Date.now(); return record.value
      } catch {
        if (cache === record && config.valid() && (record.serial || 0) !== serial) return record.value || empty()
        if (cache === record) { record.value = empty(); record.at = Date.now() }
        return empty()
      }
      finally { record.task = null }
    })()
    return record.task
  }
  const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el}
  const shortcutNames = { skills: ['技能中心', 'Skills'], teams: ['智能体团队', 'Agent teams'], cost: ['费用与额度', 'Costs & quotas'], context: ['上下文分析', 'Context analysis'], tasks: ['任务看板', 'Task board'] }
  const shortcutText = (zh, en) => window.I18N?.lang === 'en' ? en : zh
  function closeShortcuts(restoreFocus = false) {
    if (!shortcuts) return
    const s = shortcuts
    shortcuts = null
    s.menu.classList.add('hidden'); s.trigger.setAttribute('aria-expanded', 'false')
    if (restoreFocus) s.trigger.focus()
    return true
  }
  const pinLimit = 8
  function readPins(config) {
    try {
      const rows = JSON.parse(config.getPins?.() || '[]')
      return rows.filter(row => typeof row?.id === 'string' && row.id.length <= 256 &&
        typeof row.label === 'string' && row.label.length <= 120).slice(0, pinLimit)
    } catch { return [] }
  }
  function quickActions(config) {
    return [
      {id:'files', label:shortcutText('打开文件','Open files')},
      {id:'schedule', label:shortcutText('打开计划任务','Open schedules')},
      ...(config.presets?.() || []).map(p=>({id:'preset:'+p.id, label:shortcutText('插入预设 · ','Insert preset · ')+p.name}))
    ]
  }
  function bindShortcuts({ trigger, menu, config, connected, hasSession, open, beforeOpen, canInsert }) {
    if (!trigger || !menu) return
    const items = () => Array.from(menu.querySelectorAll('button[role="menuitem"]:not(:disabled)'))
    async function show() {
      closeShortcuts(); beforeOpen?.()
      const connectionConfig = config(), s = { trigger, menu, config: connectionConfig }
      shortcuts = s
      const valid = () => shortcuts === s && connectionConfig.valid()
      const title = node('p', shortcutText('插件快捷打开', 'Plugin shortcuts'), 'ext-shortcut-title')
      const list = node('div', null, 'ext-shortcut-list')
      const message = text => { const p = node('p', text, 'ext-shortcut-empty'); p.setAttribute('role', 'status'); list.replaceChildren(p) }
      const manage = node('button', shortcutText('插件管理', 'Manage plugins'), 'ext-shortcut-manage')
      manage.type = 'button'; manage.setAttribute('role', 'menuitem')
      manage.addEventListener('click', () => { if (valid()) { closeShortcuts(); open('manage') } })
      const pages = node('button', shortcutText('自定义页面', 'Custom pages'), 'ext-shortcut-item')
      pages.type = 'button'; pages.setAttribute('role', 'menuitem')
      pages.addEventListener('click', () => { if (valid()) { closeShortcuts(); open('pages') } })
      const pinned = node('div', null, 'ext-pinned')
      menu.replaceChildren(title, pinned, list, pages, manage)
      menu.classList.remove('hidden'); trigger.setAttribute('aria-expanded', 'true')
      message(connected() ? shortcutText('正在读取插件…', 'Loading plugins…') : shortcutText('请先连接 DSH 主机', 'Connect to a DSH host first'))
      manage.focus()
      if (!connected()) return
      const saved = readPins(connectionConfig)
      const actions = quickActions(connectionConfig)
      for (const row of saved) {
        const page = row.id.startsWith('page:') ? row.id.slice(5) : ''
        const preset = row.id.startsWith('preset:') ? row.id.slice(7) : ''
        if (!page && !actions.some(a=>a.id===row.id)) continue
        const button=node('button',null,'ext-shortcut-item')
        button.type='button'; button.setAttribute('role','menuitem')
        button.append(node('span',row.label),node('small',page ? shortcutText('已固定页面','Pinned page') :
          preset && !canInsert?.() ? shortcutText('请先打开会话','Open a session first') : actions.find(a=>a.id===row.id).label))
        button.disabled=!!preset && !canInsert?.()
        button.addEventListener('click',()=>{
          if(!valid() || button.disabled || !readPins(connectionConfig).some(pin=>pin.id===row.id))return
          closeShortcuts()
          open(page ? {page,version:row.version} : preset ? {preset} : row.id)
        })
        pinned.append(button)
      }
      const available = await getCapabilities(connectionConfig)
      if (!valid()) return
      const features = catalog.filter(feature => available[feature.id])
      if (!features.length) {
        message(available.known ? shortcutText('暂无可快捷打开的插件', 'No plugin views available') : shortcutText('暂时无法读取插件，请稍后重试', 'Could not read plugins; try again'))
        return
      }
      const focusInside = menu.contains(document.activeElement)
      list.replaceChildren()
      for (const feature of features) {
        const button = node('button', null, 'ext-shortcut-item')
        button.type = 'button'; button.setAttribute('role', 'menuitem'); button.dataset.pluginShortcut = feature.id
        const label = shortcutNames[feature.id]
        button.append(node('span', shortcutText(...label)), node('span', '›', 'ext-shortcut-arrow'))
        if (feature.session && !hasSession()) {
          button.disabled = true
          button.append(node('small', shortcutText('请先打开一个会话', 'Open a session first')))
        }
        button.addEventListener('click', () => {
          if (!valid() || (feature.session && !hasSession())) return
          closeShortcuts(); open(feature.id)
        })
        list.append(button)
      }
      if (focusInside) items()[0]?.focus()
    }
    trigger.addEventListener('click', () => { if (shortcuts?.trigger === trigger) closeShortcuts(); else void show() })
    trigger.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); if (shortcuts?.trigger !== trigger) void show(); else items()[0]?.focus() }
    })
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeShortcuts(true); return }
      const buttons = items(), index = buttons.indexOf(document.activeElement)
      const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1
      if (next >= 0) { event.preventDefault(); buttons[next]?.focus() }
    })
    document.addEventListener('click', event => { if (shortcuts?.trigger === trigger && !trigger.contains(event.target) && !menu.contains(event.target)) closeShortcuts() })
    document.addEventListener('focusin', event => { if (shortcuts?.trigger === trigger && !trigger.contains(event.target) && !menu.contains(event.target)) closeShortcuts() })
    document.addEventListener('keydown', event => { if (shortcuts?.trigger === trigger && event.key === 'Escape') { event.preventDefault(); closeShortcuts(true) } })
  }
  const stopViews=()=>{window.DshSkillsCenter?.close();window.DshInsights?.close();window.DshTeams?.close();window.DshTasks?.close()}
  function close(){closeShortcuts();if(current){const old=current;current=null;try{old.remote?.close?.()}catch{}old.remote=null;stopViews();window.DshPluginCenter?.close();old.target.replaceChildren()}}
  function mount(config,target,initial='manage') {
    close()
    let requested=typeof initial?.page==='string'?initial:null
    if(requested)initial='pages'
    const home=initial==='pages'?'pages':'manage'
    const s={config,target,route:home,navigation:0,catalogSerial:0,inventory:0};current=s
    const valid=()=>current===s&&config.valid()
    const root=node('section',null,'ext-page'),header=node('header',null,'ext-header'),back=node('button','← 返回插件列表'),hint=node('p',null,'ext-host'),content=node('div',null,'ext-content'),manager=node('div',null,'ext-manager'),view=node('div',null,'ext-view')
    const pages=node('div',null,'ext-pages'),custom=node('div',null,'re-catalog-slot')
    const adapted=node('section',null,'ext-adapted'),heading=node('div',null,'ext-pages-heading')
    const reload=node('button',shortcutText('刷新列表','Reload'),'ext-button')
    reload.type='button'
    heading.append(node('h2',shortcutText('自定义页面','Custom pages')),reload)
    const editor=node('details',null,'ext-quick-editor')
    const summary=node('summary',shortcutText('编辑快捷操作','Edit shortcuts'))
    const chooser=node('select'),alias=node('input'),save=node('button',shortcutText('添加','Add'),'ext-button')
    const pinned=node('div',null,'ext-quick-list'),status=node('p',null,'ext-quick-status')
    status.setAttribute('role','status')
    chooser.setAttribute('aria-label',shortcutText('选择快捷操作','Choose action'))
    alias.placeholder=shortcutText('快捷名称（可选）','Shortcut name (optional)')
    alias.maxLength=30;alias.setAttribute('aria-label',alias.placeholder)
    save.type='button'
    editor.append(summary,pinned,chooser,alias,save)
    function renderPins(){
      const rows=readPins(config)
      pinned.replaceChildren()
      for(const row of rows){
        const item=node('div'),remove=node('button',shortcutText('移除','Remove'),'ext-button')
        remove.type='button';remove.setAttribute('aria-label',remove.textContent+' '+row.label)
        remove.addEventListener('click',()=>changePin(row,true))
        item.append(node('span',row.label),remove);pinned.append(item)
      }
    }
    function changePin(row,remove=false){
      if(!valid())return
      const rows=readPins(config).filter(p=>p.id!==row.id)
      if(!remove && rows.length>=pinLimit){
        editor.open=true
        status.textContent=shortcutText('最多固定 8 项，请先移除一项。','Remove one of the eight shortcuts first.')
        return
      }
      if(!remove)rows.unshift(row)
      if(!config.setPins?.(JSON.stringify(rows))){
        status.textContent=shortcutText('未能保存快捷操作','Could not save shortcut')
        return
      }
      status.textContent=remove ? shortcutText('已从快捷菜单移除','Removed from shortcuts') : shortcutText('已添加到顶部插件快捷菜单','Added to the plugin shortcuts menu')
      renderPins()
      renderCatalogIfReady()
    }
    function renderCatalogIfReady(){if(s.catalog?.status==='ready')renderCatalog()}
    if(home==='pages' && config.setPins){
      const actions=quickActions(config)
      for(const action of actions){const option=node('option',action.label);option.value=action.id;chooser.append(option)}
      save.addEventListener('click',()=>{
        const action=actions.find(a=>a.id===chooser.value)
        if(!action)return
        changePin({id:action.id,label:alias.value.trim().slice(0,30)||action.label})
        alias.value=''
      })
      renderPins()
      pages.append(heading,editor,status,adapted,custom)
    }else pages.append(heading,adapted,custom)
    pages.hidden=true
    back.type='button';header.append(back,hint);content.append(home==='pages'?pages:manager,view);root.append(header,content);target.replaceChildren(root)
    try{hint.textContent='当前主机 · '+new URL(config.connection.server).host}catch{hint.textContent='当前连接的主机'}
    const translate=(zh,en)=>window.I18N?.lang==='en'?en:zh
    if(home==='pages' && window.DSHTheme?.authoringTools) pages.append(window.DSHTheme.authoringTools(translate,'page'))
    const remoteApi=()=>window.DshRemoteExtensions
    function shortList(items,max=4){const shown=items.slice(0,max).join('、');return items.length>max?shown+' +'+(items.length-max):shown}
    function renderAdapted(available) {
      adapted.replaceChildren()
      const items=catalog.filter(feature=>available[feature.id])
      if(!items.length)return
      const grid=node('div',null,'ext-adapted-grid')
      for(const feature of items){
        const link=node('button',null,'ext-adapted-link')
        link.type='button'
        const session=config.getSession?.()
        link.disabled=!!feature.session && !(session?.sessionId || session?.id)
        link.append(node('strong',translate(...shortcutNames[feature.id])),node('span',link.disabled?translate('请先打开会话','Open a session first'):'›'))
        link.addEventListener('click',()=>{if(valid()&&!link.disabled)void navigate(feature.id)})
        grid.append(link)
      }
      adapted.append(node('h3',translate('已适配插件','Adapted plugins')),grid)
    }
    function refreshPages(force=false){
      if(!valid()||s.route!=='pages')return
      if(force)invalidateCapabilities()
      const serial=++s.inventory
      void getCapabilities(config).then(available=>{
        if(valid()&&serial===s.inventory)renderAdapted(available)
      })
      void loadCatalog(force)
    }
    reload.addEventListener('click',()=>refreshPages(true))
    function renderCatalog(){
      custom.hidden=false;custom.replaceChildren()
      if(!valid()||!s.catalog)return
      reload.disabled=s.catalog.status==='loading'
      if(reload.disabled){custom.append(node('p',translate('正在读取页面…','Loading pages…'),'ext-empty'));return}
      if(s.catalog.status==='hidden'){custom.append(node('p',translate('暂时无法读取扩展，请刷新重试。','Could not load extensions. Please retry.'),'re-catalog-note'));return}
      if(s.catalog.status==='device-grant-required'){custom.append(node('p',translate('自定义扩展需要这台电脑的独立设备授权。','Custom extensions require an independent device grant on this computer.'),'re-catalog-note'));return}
      if(s.catalog.status==='relay-limited'){custom.append(node('p',translate('当前中转不支持自定义扩展，请更新中转或使用直连。','This relay does not support custom extensions. Update the relay or connect directly.'),'re-catalog-note'));return}
      if(s.catalog.status==='unsupported'){custom.append(node('p',translate('当前主机或网关不支持自定义扩展','Custom extensions are not supported by this host or gateway'),'re-catalog-note'));return}
      const section=node('section',null,'re-catalog');section.setAttribute('aria-label',translate('自定义扩展','Custom extensions'))
      const head=node('div',null,'re-catalog-head')
      head.append(node('h3',translate('主机扩展','Host extensions'),'re-catalog-title'))
      if(!s.catalog.items.length&&!s.catalog.unavailable)head.append(node('p',translate('还没有可用页面。在当前电脑导入页面包或启用插件，给此设备授权后刷新。','No pages yet. Import a package or enable a plugin on this host, grant this device access, then reload.'),'re-catalog-sub'))
      const list=node('div',null,'re-catalog-list'),api=remoteApi()
      for(const ext of s.catalog.items){
        let check={ok:true,reason:''}
        try{if(typeof api?.checkExtension==='function')check=api.checkExtension(ext)}catch{}
        const card=node('article',null,'re-catalog-card'+(check.ok?'':' is-disabled'));card.setAttribute('data-extension-id',ext.extensionId)
        const icon=node('span',Array.from(ext.name||'◆')[0]||'◆','re-catalog-icon');icon.setAttribute('aria-hidden','true')
        const main=node('div',null,'re-catalog-main')
        const nameRow=node('div',null,'re-catalog-name-row')
        nameRow.append(node('h4',ext.name,'re-catalog-name'),node('span',check.ok?translate('可用','Available'):translate('不可用','Unavailable'),'re-chip'+(check.ok?'':' re-chip-warn')))
        main.append(nameRow)
        const meta=node('div',null,'re-catalog-meta')
        if(ext.version)meta.append(node('span','v'+ext.version))
        const origin=ext.extensionId.startsWith('dshui:')?translate('页面包','Page package'):ext.source||translate('未知来源','unknown source')
        meta.append(node('span',translate('来源：','Source: ')+origin))
        if(ext.protocols?.length)meta.append(node('span','Remote UI v'+ext.protocols.join('/')))
        const details=node('details',null,'ext-page-details')
        details.append(node('summary',translate('版本与权限','Version & permissions')),meta)
        if(ext.description)main.append(node('p',ext.description,'re-catalog-desc'))
        const badges=node('div',null,'re-catalog-badges')
        badges.append(node('span',ext.permissions?.length?translate('权限：','Permissions: ')+shortList(ext.permissions):translate('权限：无需额外权限','Permissions: none extra'),'re-chip re-chip-perm'))
        if(ext.required?.length)badges.append(node('span',translate('必需能力：','Requires: ')+shortList(ext.required),'re-chip'))
        details.append(badges);main.append(details)
        if(!check.ok){const reason=node('p',translate('不可用：','Unavailable: ')+(check.reason||ext.unavailableReason||translate('客户端不支持该扩展','Unsupported by this client')),'re-catalog-reason');reason.setAttribute('role','status');main.append(reason)}
        const actions=node('div',null,'re-catalog-actions'),open=node('button',check.ok?translate('打开','Open'):translate('不可用','Unavailable'),'ext-button ext-button-primary re-catalog-open')
        open.type='button';open.disabled=!check.ok;open.setAttribute('aria-label',(check.ok?translate('打开 ','Open '):translate('不可用 ','Unavailable '))+ext.name)
        if(check.ok)open.addEventListener('click',()=>{if(valid())void navigate('custom',ext)})
        actions.append(open)
        if(check.ok && config.setPins){
          const id='page:'+ext.extensionId
          const saved=readPins(config).some(row=>row.id===id && row.version===ext.version)
          const pin=node('button',saved?translate('取消固定','Unpin'):translate('固定到快捷菜单','Pin to shortcuts'),'ext-button')
          pin.type='button';pin.setAttribute('aria-pressed',String(saved))
          pin.addEventListener('click',()=>changePin({id,label:(ext.name||ext.extensionId).slice(0,120),version:ext.version},saved))
          actions.append(pin)
        }
        main.append(actions);card.append(icon,main);list.append(card)
      }
      section.append(head,list)
      if(s.catalog.unavailable>0)section.append(node('p',translate('另有 '+s.catalog.unavailable+' 个自定义扩展当前在主机上不可用。',''+s.catalog.unavailable+' more custom extension(s) are currently unavailable on the host.'),'re-catalog-note'))
      custom.append(section)
    }
    function loadCatalog(force=false){
      const api=remoteApi()
      if(!valid())return
      if(!api||typeof api.listExtensions!=='function'){s.catalog={status:'unsupported'};renderCatalog();return}
      if(s.catalogTask)return s.catalogTask
      if(!force&&s.catalog&&s.catalog.status!=='idle')return
      const serial=++s.catalogSerial
      s.catalog={status:'loading',items:[],unavailable:0}
      renderCatalog()
      s.catalogTask=(async()=>{
        let result
        try{result=await api.listExtensions(config)}catch{result={state:'unavailable',extensions:[],unavailableCount:0}}
        if(!valid()||current!==s||s.catalogSerial!==serial)return
        s.catalogTask=null
        if(result&&result.state==='ok'){
          const items=[];let hiddenUnavailable=0
          for(const ext of Array.isArray(result.extensions)?result.extensions:[]){
            if(!ext||!Array.isArray(ext.entries)||!ext.entries.includes('plugins'))continue
            if(ext.available===false){hiddenUnavailable++;continue}
            items.push(ext)
          }
          s.catalog={status:'ready',items,unavailable:Number.isFinite(result.unavailableCount)?result.unavailableCount:hiddenUnavailable}
        }else if(result&&['unsupported','relay-limited','device-grant-required'].includes(result.state))s.catalog={status:result.state,items:[],unavailable:0}
        else s.catalog={status:'hidden',items:[],unavailable:0}
        renderCatalog()
        if(requested && s.route==='pages'){
          const target=requested;requested=null
          const ext=s.catalog.items?.find(e=>e.extensionId===target.page && e.version===target.version)
          if(ext && (!api.checkExtension || api.checkExtension(ext).ok))void navigate('custom',ext)
          else status.textContent=translate('固定页面不可用或版本已改变，请核对授权后重新固定。','Page unavailable or updated. Check access and pin it again.')
        }
      })()
      return s.catalogTask
    }
    function openCustomView(ext){
      const api=remoteApi();let handle=null
      if(!api||typeof api.mount!=='function'){view.replaceChildren(node('p',translate('当前主机或网关不支持自定义扩展。','Custom extensions are not supported by this host or gateway.'),'ext-empty'));return}
      const context={}
      try{
        const sess=config.getSession?.(),sessionId=sess&&(sess.sessionId||sess.id)
        if(typeof sessionId==='string'&&sessionId)context.sessionId=sessionId
        const workspaceId=config.getWorkspaceId?.()
        if(typeof workspaceId==='string'&&workspaceId)context.workspaceId=workspaceId
      }catch{}
      try{
        handle=api.mount({config,target:view,extension:ext,extensionId:ext.extensionId,entry:'plugins',context,onRevoked:()=>{if(s.remote===handle)s.catalog=null},onClose:()=>{if(s.remote===handle)s.remote=null}})
        s.remote=handle
      }catch{s.remote=null;view.replaceChildren(node('p',translate('无法打开该扩展，请返回插件列表后重试。','Could not open this extension; go back and try again.'),'ext-empty'))}
    }
    async function navigate(route,arg) {
      if(!valid())return
      const navigation=++s.navigation
      if(route==='home')route='manage'
      if(route==='context'){config.openContext?.();return}
      if(route!==home&&route!=='custom'){
        const available=await getCapabilities(config)
        if(!valid()||navigation!==s.navigation)return
        if(!available[route]){navigate(home);return}
      }
      if(route==='custom'&&(!arg||typeof arg.extensionId!=='string'))route=home
      if(s.route===home&&route!==home){
        s.scroller=scrollParent(root);s.scroll=s.scroller?.scrollTop||0
        if(s.mounted)window.DshPluginCenter?.pause()
      }
      if(s.route==='custom'){try{s.remote?.close?.()}catch{}s.remote=null}
      stopViews();s.route=route;view.replaceChildren()
      header.hidden=route===home&&!config.back
      manager.hidden=route!=='manage';pages.hidden=route!=='pages';view.hidden=route===home
      root.className='ext-page'+(route==='manage'?' is-manage':'')
      back.textContent=route===home?translate('← 返回更多','← Back to More'):home==='pages'?translate('← 返回自定义页面','← Back to custom pages'):translate('← 返回插件列表','← Back to plugins')
      if(route===home&&s.scroller)s.scroller.scrollTop=s.scroll
      if(route==='manage'){
        if(!s.mounted){s.mounted=true;await window.DshPluginCenter.mount({...config,onFeature:navigate},manager)}
        else void window.DshPluginCenter.resume()
      }else if(route==='pages'){
        refreshPages()
      }else if(route==='custom'){if(valid()&&navigation===s.navigation)openCustomView(arg)}
      else if(route==='skills')await window.DshSkillsCenter.mount(config,view,{dedicated:true})
      else if(route==='teams')await window.DshTeams.mount(config,view)
      else if(route==='tasks')await window.DshTasks.mount(config,view)
      else window.DshInsights.mount({tab:'cost',hostOverview:true,allowedTabs:['cost'],connection:config.connection,url:config.url},view)
      if(valid()&&route!==home)config.scrollTop?.()
    }
    s.back=()=>{if(!valid()||s.route===home)return false;void navigate(home);return true}
    back.addEventListener('click',()=>{if(valid()&&!s.back())config.back?.()})
    void navigate(initial === 'home' ? 'manage' : initial)
  }
  function scrollParent(el) {
    for(let parent=el.parentElement;parent;parent=parent.parentElement)if(parent.scrollHeight>parent.clientHeight&&/auto|scroll/.test(getComputedStyle(parent).overflowY))return parent
    return document.scrollingElement
  }
  return {mount,close,back:()=>current?.back?.()||false,bindShortcuts,closeShortcuts,capabilitiesOf,featuresFor,diagnosticsFor,reportAvailability,getCapabilities,remember,invalidateCapabilities,catalog:catalog.map(row=>Object.freeze({...row}))}
})()
