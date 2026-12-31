// A pane owns its session runtime. Only layout and host-scoped text drafts are
// shared. A swap changes visual order, never the owner of an action.
;(function(root) {
  'use strict'
  function layout(width=0, height=0, keyboard) {
    const wide = width >= 900 && width > height && (height >= 500 || keyboard)
    return { wide:!!wide, portrait:height>=width, alongside:width >= 1120, list:300, task:width >= 1280 ? 300 : 260 }
  }
  function viewportLayout(view, initial, keyboard) {
    // Workflow has already checked orientation in this same mount. Portrait
    // never needs the tablet rails. Recheck live dimensions on every resize.
    if (initial && view.document.body.classList.contains('phone-portrait')) return layout()
    return layout(view.innerWidth,view.innerHeight,keyboard)
  }
  function splitSize(width,first,second,ratio) {
    const free=Math.max(0,width-first-second)
    const min=Math.min(348,free/2)
    return second+Math.round(Math.max(min,Math.min(free-min,free*(ratio||.5))))
  }
  // Only in-process File references, never serialized. URLs are owned by the
  // pane displaying them, so a removed iframe cannot invalidate a saved file.
  function fileDrafts() {
    const slots=new Map()
    return {
      save(key,id,images,files) {
        if (!key || !id) return
        if (!slots.has(key)) slots.set(key,new Map())
        const list=slots.get(key)
        if (images.length || files.length) list.set(id,{images,files})
        else list.delete(id)
        if (!list.size) slots.delete(key)
      },
      take(key,id) {
        const list=slots.get(key), value=list?.get(id)
        list?.delete(id)
        if (!list?.size) slots.delete(key)
        return value
      },
      prune(keys) { for (const k of slots.keys()) if (!keys.has(k)) slots.delete(k) }
    }
  }
  function workspace() {
    let dual = false, swapped = false, focus = 0, tool = '', owner = 0, pinned = true
    function select(index) { focus = dual ? index : 0 }
    function dismiss() { tool = '' }
    function split(value) {
      dual = value
      focus = value ? 1 : 0
      if (!value) swapped = false
      dismiss()
    }
    function toggle(index, name) {
      select(index)
      if (!dual && name === 'list') {
        pinned = !pinned || tool === 'task'
        dismiss()
        return
      }
      tool = tool === name && owner === index ? '' : name
      owner = index
    }
    function pane(index, size) {
      const side = owner === index ? tool : ''
      const list = side === 'list' || (!dual && pinned && (!tool || size.alongside))
      const task = side === 'task'
      const overlay = dual && !size.alongside
      return { dual, swapped, left:(index === 0) !== swapped, active:index === focus, list, task, overlay,
        extra:overlay ? 0 : task ? size.task : list ? size.list : 0 }
    }
    return { split, select, toggle, dismiss, pane, swap(){ if (dual) swapped = !swapped },
      get dual(){return dual}, get focus(){return focus}, get tool(){return tool}, get owner(){return owner} }
  }
  if (typeof module !== 'undefined') module.exports = { layout, viewportLayout, workspace, splitSize, fileDrafts }
  if (!root) return

  const bridge = root.frameElement?.tabletPane
  const api = root.DshTablet = { embedded:!!bridge, platform:bridge?.platform, connection:bridge?.connection, mount }
  const $ = id => document.getElementById(id)
  const icons = {
    shortcuts:'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z M10 4v16 M6 9h1 M6 12h1',
    list:'M3 4h18v16H3z M10 4v16', split:'M3 4h7v16H3z M14 4h7v16h-7z',
    swap:'M3 8h17l-4-4M21 16H4l4 4', close:'M6 6l12 12M6 18L18 6',
    task:'M5 4h14v16H5zM9 9h6M9 13h6M9 17h3', back:'M20 12H4m6-6-6 6 6 6',
    preferences:'M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M10 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0M18 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0M12 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0'
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag)
    node.className = cls
    if (text) node.textContent = text
    return node
  }
  function button(icon, label, click) {
    const b = el('button','pad-action pad-'+icon)
    b.type = 'button'
    b.title = label
    b.setAttribute('aria-label',label)
    b.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[icon]+'"/></svg>'
    b.addEventListener('click',click)
    return b
  }
  function mount(app) {
    const {state} = app, body = document.body, main = $('main'), home = $('view-home'), chat = $('view-session')
    const text = (zh,en) => app.english() ? en : zh
    const host = () => app.hosts().find(h=>h.active)
    const index = bridge ? 1 : 0
    const manager = bridge || createManager(app, text)
    const side = el('aside','pad-inspector'), sideHeader = el('header','pad-side-head')
    const caption = el('strong',''), summary = el('div','pad-summary')
    const deck = $('session-deck'), title = $('session-title')
    const bar = el('div','pad-tools'), context = el('span','pad-owner')
    const list = button('list',text('切换会话','Switch conversation'),()=>manager.toggle(index,'list'))
    const task = button('task',text('任务详情','Task details'),()=>manager.toggle(index,'task'))
    const split = button('split',text('双会话','Open two conversations'),manager.open)
    const swap = button('swap',text('交换左右栏','Swap panes'),manager.swap)
    const close = button('close',text('关闭此栏，保留另一栏','Close this pane and keep the other'),()=>manager.keep(1-index))
    const status=el('button','pad-health')
    status.type='button'
    status.hidden=true
    status.addEventListener('click',()=>app.retry())
    api.status=()=>{
      const key=app.status()
      status.hidden=!['gatewayOffline','deviceOffline','recovering','partial','auth','pairing','dshOffline','dshTimeout','dshStopped','dshDegraded'].includes(key)
      if (!status.hidden) status.textContent=app.statusLabel(key)+text(' · 重试',' · Retry')
    }
    const label = el('div','pad-list-title')
    const listHeader = el('header','pad-list-head')
    const back = button('close',text('收起列表','Hide list'),()=>manager.toggle(index,'list'))
    const blank = el('div','pad-empty')
    const start = el('button','pad-start',text('新建会话','New conversation'))
    start.addEventListener('click',()=>$('btn-new-session').click())
    blank.append(el('h2','',text('选择会话','Choose a conversation')),el('p','',text('从左侧打开一条会话，或开始新的对话。','Choose from the list or start a new conversation.')),start)
    const leave = button('close',text('退出双会话','Exit split view'),manager.close)
    listHeader.append(label,back,leave)
    home.prepend(listHeader)
    bar.append(list, context, task, swap, split, close)
    const head = $('session-head'), sub = $('session-sub')
    head.prepend(bar)
    head.after(status)
    const agents = $('btn-subagents')
    const agentIcon = el('span','pad-agents')
    agentIcon.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="8" y="3" width="8" height="6" rx="2"/><path d="M12 9v4M6 16v-3h12v3"/><circle cx="6" cy="19" r="3"/><circle cx="18" cy="19" r="3"/></svg>'
    agents.prepend(agentIcon)
    const meta = el('div','')
    meta.append(caption,summary)
    sideHeader.append(meta,button('close',text('收起任务详情','Close task details'),()=>manager.toggle(index,'task')))
    const empty = el('p','pad-no-task',text('当前会话暂无任务或待处理请求。','No tasks or pending requests in this conversation.'))
    const changesView = el('section','pad-changes')
    side.append(sideHeader,empty,changesView)
    if (app.diff) {
      root.DshTurnDiff.bind(changesView,app.diff)
      app.bindChatFiles(changesView)
    }
    let lastDiff = ''
    function renderChanges(view) {
      if (!body.classList.contains('pad-task-open')) return
      const turns = view?.enabled && view.sessionId === state.current
        ? view.turns.filter(turn=>turn.changes || turn.deliveries.length).reverse() : []
      const html = turns.length ? root.DshTurnDiff.viewHtml({...view,turns}) : ''
      if (html !== lastDiff) {
        changesView.innerHTML = html
        lastDiff = html
      }
    }
    api.changes = renderChanges
    main.append(side,blank)
    let current = body.classList.contains('in-session') ? 'view-session' : 'view-home'
    let visible = false, wide = false
    const settings = bridge ? null : settingsNavigation(app, text)
    function paint(size, pane, enabled) {
      const wasWide = wide
      wide = enabled
      const session = !!state.current && current === 'view-session'
      const work = current === 'view-home' || current === 'view-session'
      const surface = wide && work && !!state.token && !home.classList.contains('first-connection')
      const detail = surface && session && pane.task
      visible = surface && (!session || pane.list)
      const dual = surface && pane.dual
      const column = pane.left ? text('左栏','Left') : text('右栏','Right')
      if (body.classList.contains('pad') !== wide) {
        body.classList.toggle('pad',wide)
        root.DshWorkflow?.updateLayout?.()
      }
      body.classList.toggle('pad-child',!!bridge)
      body.classList.toggle('pad-work',surface)
      body.classList.toggle('pad-dual',dual)
      body.classList.toggle('pad-swapped',dual && pane.swapped)
      body.classList.toggle('pad-active',pane.active)
      body.classList.toggle('pad-list-open',visible && session)
      body.classList.toggle('pad-overlay',pane.overlay && session)
      body.classList.toggle('pad-task-open',detail)
      main.style.setProperty('--pad-side',size.task+'px')
      main.style.setProperty('--pad-list',size.list+'px')
      // A split pane can itself be taller than it is wide. Only the outer
      // phone layout shares one Session info target for title and subtitle.
      const phone = !bridge && !wide && size.portrait
      const inline = surface || phone
      if (inline && !head.contains(sub)) title.after(sub)
      if (!inline && head.contains(sub)) head.after(sub)
      if (phone && sub.tabIndex !== -1) {
        title.setAttribute('aria-describedby', sub.id)
        sub.tabIndex = -1
      } else if (!phone && sub.tabIndex === -1) {
        title.removeAttribute('aria-describedby')
        sub.removeAttribute('tabindex')
      }
      sub.dataset.column = dual ? column : ''
      if (deck.hasAttribute('data-inspector') !== detail) {
        deck.toggleAttribute('data-inspector',detail)
        if (detail) {
          sideHeader.after(deck)
          side.scrollTop = 0
          renderChanges(app.diff?.view())
        } else {
          ;(inline ? head : sub).after(deck)
          changesView.replaceChildren()
          lastDiff = ''
        }
        root.DshSessionDeck?.refresh()
      }
      // Keep the phone header active, but skip the hidden tablet controls
      // and session-list scan until a rotation actually enables them.
      if (!wide && !wasWide) return
      if (wide && !wasWide) {
        for (const id of ['session-list','session-pending']) changes.observe($(id),{childList:true,subtree:true})
      } else if (!wide) changes.disconnect()
      const name = host()?.name || state.activeGroup || text('当前电脑','Current computer')
      const who = (dual ? column+' · ' : '') + name
      context.textContent = who
      context.title = who
      summary.textContent = who+' · '+title.textContent
      caption.textContent = text('任务详情','Task details')
      label.textContent = column+' · '+text('选择会话','Choose conversation')
      split.hidden = dual || !manager.canSplit()
      swap.hidden = !dual || !!bridge
      close.hidden = !dual || (!bridge && !manager.secondaryReady())
      leave.hidden = session
      back.hidden = !session
      task.setAttribute('aria-expanded',String(detail))
      list.setAttribute('aria-expanded',String(visible))
      if (visible) root.DshDeviceHub?.refresh()
      if (settings) settings.paint(wide,current)
      mark()
    }
    function mark() {
      for (const row of home.querySelectorAll('[data-session-swipe]')) {
        if (wide && row.dataset.id === state.current) row.setAttribute('aria-current','true')
        else row.removeAttribute('aria-current')
      }
      task.classList.toggle('waiting',!!$('session-pending')?.querySelector('[data-session-approval],.pending-card'))
    }
    const changes = new MutationObserver(mark)
    new MutationObserver(()=>{ if (body.classList.contains('pad-task-open')) manager.paint() }).observe(title,{childList:true})
    // Cached lists can be shown early, but only a fresh response for the
    // same connection can authorize restoring an old workspace.
    let lastList
    api.listed=valid=>{ lastList={valid,at:Date.now(),items:state.byId} }
    const fresh=()=>lastList && lastList.valid() && lastList.items===state.byId && Date.now()-lastList.at<10000
    const controller = { app, paint, host, fresh, session:()=>state.current, view:()=>current,
      back:()=>api.onBack?.(), settings, focus:()=>$('composer-input').focus({preventScroll:true}) }
    context.tabIndex = -1
    api.view = id => {
      const previous = current
      current = id
      if (wide) settings?.enter(id,previous)
      if (id === 'view-session' && previous !== 'view-settings') manager.opened(index)
      manager.paint()
    }
    api.settings = name => settings?.group(name)
    api.settingsHome = () => settings?.group('')
    api.listVisible = () => visible
    // Resolve against the runtime that received the touch, even after a swap.
    api.swipeList = open => {
      if(!wide || !state.current || current!=='view-session')return false
      if(visible!==open)manager.toggle(index,'list')
      return true
    }
    api.routesChanged = () => { if (!bridge) manager.validate() }
    api.leavingHost = () => {
      app.stash()
      app.clearImages()
      $('composer-input').value = ''
    }
    const key=()=>host()?.key || app.key()
    api.drafts = () => manager.drafts(key(),app.drafts)
    api.storeFiles = (id,images,files)=>manager.files.save(key(),id,images,files)
    api.takeFiles = id=>manager.files.take(key(),id)
    api.ready = ()=>manager.ready(index)
    api.focusExisting = id => {
      if (wide && visible && current === 'view-session' && state.current === id) {
        manager.opened(index)
        manager.paint()
        return true
      }
      return manager.existing(index,host()?.key,id)
    }
    api.back = () => wide && manager.back(index)
    for (const type of ['focusin','pointerdown']) chat.addEventListener(type,()=>manager.select(index),true)
    document.addEventListener('keydown',event=>{
      if (wide && event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing && !event.defaultPrevented &&
          !document.querySelector('dialog[open],.modal:not(.hidden)') && current==='view-session') {
        if (['Digit1','Digit2'].includes(event.code)) manager.focusColumn(event.code==='Digit1')
        else if (event.code==='KeyL') manager.toggle(index,'list')
        else if (event.code==='KeyT') manager.toggle(index,'task')
        else return
        event.preventDefault()
        return
      }
      if (event.key !== 'Escape' || event.defaultPrevented || !wide ||
          document.querySelector('dialog[open],.modal:not(.hidden),[role=listbox]:not([hidden])')) return
      if (api.back()) event.preventDefault()
    })
    manager.attach(index,controller)
  }

  function createManager(app,text) {
    const space = workspace(), panes = [], texts = new Map(), main = $('main')
    let frame, timer, size, desktop = false, restoring, transferring=false
    const files=fileDrafts()
    const storageKey='dshTabletWorkspaceV1'
    const read=k=>{try{return JSON.parse(root.localStorage.getItem(k))}catch{return null}}
    const write=(k,v)=>{try{if(v)root.localStorage.setItem(k,JSON.stringify(v));else root.localStorage.removeItem(k)}catch{}}
    const ratioKey='dshTabletRatioV1'
    let ratio=Number(read(ratioKey))||.5
    const divider=el('div','pad-divider')
    divider.setAttribute('role','separator')
    divider.setAttribute('aria-orientation','vertical')
    divider.setAttribute('aria-label',text('调整左右栏宽度','Resize conversations'))
    divider.tabIndex=0
    divider.hidden=true
    main.append(divider)
    const adjust=value=>{
      ratio=Math.max(.25,Math.min(.75,value))
      paint()
    }
    divider.onpointerdown=e=>{
      if(e.button!==0)return
      divider.setPointerCapture(e.pointerId)
      e.preventDefault()
    }
    divider.onpointermove=e=>{
      if(!divider.hasPointerCapture(e.pointerId))return
      const bounds=main.getBoundingClientRect(),a=space.pane(0,size),b=space.pane(1,size)
      const x=e.clientX-bounds.left
      adjust(((b.left?x:bounds.width-x)-b.extra)/Math.max(1,bounds.width-a.extra-b.extra))
    }
    divider.onlostpointercapture=()=>write(ratioKey,ratio)
    divider.ondblclick=()=>{adjust(.5);write(ratioKey,ratio)}
    divider.onkeydown=e=>{
      if(e.key==='Home')adjust(.5)
      else if(['ArrowLeft','ArrowRight'].includes(e.key))
        adjust(ratio+((e.key==='ArrowRight')===space.pane(1,size).left ? .04 : -.04))
      else return
      write(ratioKey,ratio)
      e.preventDefault()
    }
    const active = () => ['view-home','view-session'].includes(panes[0]?.view())
    const canSplit = () => app.native && !root.DshWebSession && !!app.state.token && !!panes[0]?.host()
    const platform = {isNativePlatform:()=>true,getPlatform:()=>root.Capacitor?.getPlatform?.()}
    function connection() {
      // Snapshot only at user request. No identifiers or credentials in URLs,
      // storage, window.name or messages. Each runtime keeps its own epoch.
      const {servers,groups,activeGroup,groupActive,autoSelect,server,token,hostNumbers,hostAliases,primaryHostId} = app.state
      return structuredClone({servers,groups,activeGroup,groupActive,autoSelect,server,token,hostNumbers,hostAliases,primaryHostId})
    }
    function drafts(key, fallback) {
      if (!key) return fallback
      if (!texts.has(key)) texts.set(key, new Map())
      return texts.get(key)
    }
    function paint() {
      if (!panes[0]) return
      size = viewportLayout(root,!size,desktop && !!document.activeElement?.closest('input,textarea,iframe'))
      desktop = size.wide
      const visible = desktop && active() && space.dual
      // Apply the rail and inspector classes first. Measuring the portrait
      // width here shifts controls between pointerdown and click on rotation.
      panes.forEach((p,i)=>p.paint(size,space.pane(i,size),desktop))
      divider.hidden=!visible
      if (frame) {
        frame.hidden = !visible
        const a = space.pane(0,size), b = space.pane(1,size)
        const w=main.clientWidth, secondary=splitSize(w,a.extra,b.extra,ratio)
        main.style.setProperty('--pad-secondary',secondary+'px')
        divider.style.left=(b.left?secondary:w-secondary)+'px'
        divider.setAttribute('aria-valuenow',String(Math.round(100*(b.left?secondary:w-secondary)/Math.max(1,w))))
        if (visible && panes[1] && !restoring && !transferring) remember()
        frame.title = b.left ? text('左栏会话','Left conversation') : text('右栏会话','Right conversation')
      }
    }
    function attach(i,controller) {
      if (i) clearTimeout(timer)
      panes[i] = controller
      paint()
    }
    function select(i) {
      if (space.focus === i || !space.dual) return
      space.select(i)
      paint()
    }
    function toggle(i,name) { space.toggle(i,name); paint() }
    function focusColumn(left) {
      const i=space.dual && space.pane(1,size).left===left?1:0
      if(!panes[i]?.session())return
      select(i);panes[i].focus()
    }
    let remembered=''
    function remember() {
      const targets=panes.map(p=>{
        const key=p.host()?.key,id=p.session()
        return key&&id ? {key,stamp:app.stamp(key,id)} : null
      })
      if (targets.length===2 && targets.every(Boolean)) {
        const value={targets,swap:space.pane(1,size).left,focus:space.focus}
        const next=JSON.stringify(value)
        if(remembered!==next){write(storageKey,value);remembered=next}
      }
    }
    async function resolve(p,target,valid) {
      const h=p.app.hosts().find(h=>h.key===target.key)
      if(!h || !valid())return
      if(!h.active && !await p.app.select(h,valid))return
      // An overview refresh or stream event can supersede the boot request.
      // Reuse the winning response, never race multiple list reloads.
      if(!p.fresh() && valid()){
        await p.app.refresh()
        for(let n=0; n<18 && !p.fresh() && valid(); n++)
          await new Promise(done=>setTimeout(done,100))
      }
      if(!valid() || !p.fresh() || p.host()?.key!==target.key)return
      return [...p.app.state.byId.keys()].find(id=>app.stamp(target.key,id)===target.stamp)
    }
    async function ready(i) {
      if(!desktop || !canSplit())return
      if(i===0){
        const last=read(storageKey)
        if(!Array.isArray(last?.targets)||last.targets.length!==2||frame||!last.targets.every(t=>typeof t?.stamp==='string'&&typeof t.key==='string')||
           panes[0].host()?.key!==last.targets[0].key || !app.hosts().some(h=>h.key===last.targets[1].key))return
        const valid=()=>!frame && desktop && !app.state.current && ['view-activity','view-home'].includes(panes[0].view())
        const id=await resolve(panes[0],last.targets[0],valid)
        if(!id || !valid())return
        restoring=last
        void app.open(id)
        open()
        if(!frame)restoring=null
      }else if(restoring){
        const last=restoring,p=panes[1]
        const valid=()=>restoring===last && panes[1]===p && !p.session() && active() && desktop
        try{
          const id=await resolve(p,last.targets[1],valid)
          if(!valid())return
          if(!id){app.warn(text('上次的另一栏不可用，请重新选择。','Choose the second conversation again.'));return}
          if(last.swap)space.swap()
          void p.app.open(id)
          space.select(last.focus===1?1:0)
        }finally{if(restoring===last){restoring=null;paint()}}
      }
    }
    async function keep(i){
      if(transferring)return
      if(i===0 || !panes[1]?.session())return close()
      const p=panes[1],key=p.host()?.key,id=p.session()
      const valid=()=>panes[1]===p && p.host()?.key===key && p.session()===id && active()
      transferring=true
      try{
        // Verify the destination while both panes are alive. A failed route
        // must leave the other pane, its pending work and its draft intact.
        if(!key || !await resolve(p,{key,stamp:app.stamp(key,id)},valid) || !valid())throw Error()
        const target=app.hosts().find(h=>h.key===key)
        if(!target || (!target.active && !await app.select(target,valid)) || !valid() || panes[0].host()?.key!==key)throw Error()
        close()
        void app.open(id)
        void app.refresh()
      }catch{app.warn(text('无法核对另一栏的连接，请重试。','Check the other connection and retry.'))}
      finally{transferring=false}
    }
    function close() {
      restoring=null
      remembered=''
      write(storageKey,null)
      clearTimeout(timer)
      panes[1]?.app.stash()
      panes[1]?.app.background()
      panes.length = 1
      frame?.remove()
      frame = null
      space.split(false)
      paint()
    }
    function open() {
      if (!desktop || frame || !canSplit()) return
      space.split(true)
      // Only the packaged app embeds its own bundled UI. The authenticated
      // gateway's frame restrictions stay unchanged.
      frame = el('iframe','pad-secondary')
      frame.tabletPane = manager
      frame.src = new URL('index.html?layout=mobile',document.baseURI).href
      main.append(frame)
      timer = setTimeout(()=>{
        if (!panes[1]) {
          close()
          app.warn(text('第二栏未能加载，请重试。','Could not load the other pane. Please retry.'))
        }
      },12000)
      paint()
    }
    function validate() {
      const hosts = app.hosts()
      if (frame) {
        const saved = panes[1]?.app.state.servers || []
        // Before attachment the child has no copy yet. connection() obtains
        // the latest validated inventory synchronously during its own boot.
        // Drop stale routes, including a removed credential on an inactive PC.
        if (saved.some(s=>!app.state.servers.some(t=>s.id === t.id && s.url === t.url &&
            s.token === t.token && s.pairing?.id === t.pairing?.id))) close()
        else if(panes[1]){
          panes[1].app.state.hostAliases=structuredClone(app.state.hostAliases)
          panes[1].app.state.primaryHostId=app.state.primaryHostId
        }
      }
      const available=new Set(hosts.map(h=>h.key))
      if(app.key())available.add(app.key())
      files.prune(available)
      for (const key of texts.keys()) if (!available.has(key)) texts.delete(key)
      paint()
    }
    function existing(i,key,id) {
      if (!space.dual || !key) return false
      const other = panes[1-i]
      if (!other || other.host()?.key !== key || other.session() !== id) return false
      if (!desktop) { close(); return false }
      space.dismiss()
      space.select(1-i)
      if (!active()) app.show(app.state.current ? 'view-session' : 'view-home')
      paint()
      other.focus()
      return true
    }
    function opened(i) {
      if (space.tool === 'list' && space.owner === i) space.dismiss()
      space.select(i)
    }
    function back(i) {
      if (!active()) return panes[0].settings.back()
      if (!i && panes[1] && (space.tool ? space.owner : space.focus) === 1) {
        panes[1].back()
        return true
      }
      if (space.tool) { space.dismiss(); paint(); return true }
      if (space.dual) { close(); return true }
      return false
    }
    const manager = { connection, drafts, files, keep, ready, focusColumn, secondaryReady:()=>!!panes[1]?.session(),
      platform, attach, paint, canSplit, open, close, existing, opened,
      select, toggle, validate, back, swap:()=>{space.swap();paint()} }
    root.addEventListener('resize',paint)
    if(root.ResizeObserver)new root.ResizeObserver(()=>{if(frame && desktop)paint()}).observe(main)
    // Propagate live skin changes without rewriting the user's preferences.
    new MutationObserver(()=>{
      const doc = frame?.contentDocument?.documentElement
      if (doc) doc.dataset.theme = document.documentElement.dataset.theme
    }).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
    return manager
  }

  function settingsNavigation(app,text) {
    const home = $('settings-home'), nav = $('mobile-nav'), view = $('view-settings')
    const shortcuts = button('shortcuts',text('快捷侧栏','Shortcuts'),()=>app.drawer(shortcuts))
    shortcuts.id='pad-shortcuts'
    shortcuts.setAttribute('aria-controls','group-drawer')
    shortcuts.setAttribute('aria-expanded','false')
    nav.prepend(shortcuts)
    const heading = el('header','pad-settings-head')
    const title = el('h1','',text('设置','Settings'))
    const go = button('back',text('返回','Back'),back)
    const destination = el('span','')
    go.append(destination)
    heading.append(title,go)
    home.prepend(heading)
    const preferences = button('preferences',text('设置','Settings'),()=>{
      if (current === 'view-settings' && category) return
      const previous = current
      app.show('view-settings')
      origin = previous
      app.settings('general')
    })
    preferences.append(el('span','',text('设置','Settings')))
    nav.append(preferences)
    let origin = 'view-home', current = 'view-home', category = '', wide = false
    const names = {'view-session':text('会话','Chat'),'view-home':text('会话','Chats'),
      'view-settings':text('更多','More'),'view-files':text('文件','Files'),'view-devices':text('设备','Devices')}
    function enter(id,previous) {
      if (id !== 'view-settings') return
      category = ''
      origin = names[previous] ? previous : 'view-home'
    }
    function group(name) {
      if (wide && name && category !== name) $('settings-page-'+name).scrollTop = 0
      category = name
      paint(wide,current)
    }
    function back() {
      if (!wide || current !== 'view-settings' || !category) return false
      const target = origin === 'view-session' && !app.state.current ? 'view-home' : origin
      app.show(target)
      return true
    }
    function paint(enabled,id) {
      current = id
      wide = enabled
      const detail = wide && id === 'view-settings' && !!category
      document.body.classList.toggle('pad-settings',detail)
      preferences.classList.toggle('active',detail)
      if (wide) {
        nav.querySelector('[data-view="view-home"]')?.classList.toggle('active',id === 'view-session' || id === 'view-home')
        nav.querySelector('[data-view="view-settings"]')?.classList.toggle('active',id === 'view-settings' && !detail || id === 'view-schedule')
      }
      for (const tab of nav.querySelectorAll('.nav-btn,.pad-preferences')) {
        if (wide && tab.classList.contains('active')) tab.setAttribute('aria-current','page')
        else tab.removeAttribute('aria-current')
      }
      destination.textContent = text('返回','Back to ')+(names[origin] || names['view-home'])
      go.setAttribute('aria-label',destination.textContent)
      go.title = destination.textContent
      for (const row of home.querySelectorAll('[data-settings-group]')) {
        if (detail && category === row.dataset.settingsGroup) row.setAttribute('aria-current','page')
        else row.removeAttribute('aria-current')
      }
    }
    view.addEventListener('click',e=>{
      if (!wide) return
      if (e.target.closest('[data-settings-back]') && back()) e.stopImmediatePropagation()
      if (!category && e.target.closest('[data-settings-group]')) origin = 'view-settings'
    },true)
    nav.addEventListener('click',e=>{
      if (wide && app.state.current && e.target.closest('[data-view="view-home"]')) {
        e.stopImmediatePropagation()
        app.show('view-session')
      }
    },true)
    return {paint,enter,back,group}
  }
})(typeof window === 'undefined' ? null : window)
