// One host can have several routes. A cached preview never changes the
// active credential, and never opens a live conversation before a fresh list.
;(function(root){
  'use strict'
  const text=(zh,en)=>root.I18N?.lang==='en'?en:zh
  const $=id=>document.getElementById(id)
  const roles=()=>({manager:text('管理设备','Manager'),personal:text('普通设备','Personal'),limited:text('受限设备','Limited')})
  const hostId=s=>s.pairing?.id||s.treeHost||s.connectedTreeHost
  // A scan prepends routes and a refresh can replace them. Keep the local
  // display numbers keyed by computer, independently of route or credential.
  function hostNumbers(servers,saved){
    const ids=new Set(servers.filter(s=>s.url&&s.token).map(hostId).filter(Boolean))
    const assigned=new Map(),used=new Set()
    for(const id of ids){
      const n=saved?.[id]
      if(Number.isSafeInteger(n)&&n>0&&!used.has(n)){assigned.set(id,n);used.add(n)}
    }
    let next=1
    for(const id of ids)if(!assigned.has(id)){
      while(used.has(next))next++
      assigned.set(id,next++)
    }
    return Object.fromEntries(assigned)
  }
  // Display preferences only. Never use a label, ordinal, URL or shared
  // credential to infer that two routes lead to the same computer.
  function validAlias(name){
    return typeof name==='string'&&!!name.replace(/[\s\p{Cf}]/gu,'')&&[...name.trim()].length<=26&&
      !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name)
  }
  function hostAliases(servers,saved){
    if(!saved||typeof saved!=='object'||Array.isArray(saved))return {}
    const ids=new Set(servers.filter(s=>s.url&&s.token).map(hostId).filter(Boolean))
    return Object.fromEntries(Object.entries(saved).filter(([id,name])=>ids.has(id)&&validAlias(name))
      .map(([id,name])=>[id,name.trim()]))
  }
  function setHostAlias(state,id,name,save){
    if(name!==''&&!validAlias(name)||!state.servers.some(s=>s.url&&s.token&&hostId(s)===id&&id))return false
    const before=state.hostAliases
    state.hostAliases=hostAliases(state.servers,{...before,[id]:name})
    let saved=false
    try{saved=save()!==false;return saved}
    finally{if(!saved)state.hostAliases=before}
  }
  // A preferred computer is a local preference. It never changes the
  // current session, route selection, tree permissions or display order.
  function primaryId(numbers,saved){
    if(typeof saved==='string'&&Object.hasOwn(numbers,saved))return saved
    return Object.keys(numbers).sort((a,b)=>numbers[a]-numbers[b])[0]||''
  }
  function setPrimary(state,id,save){
    const numbers=hostNumbers(state.servers,state.hostNumbers)
    if(!id||primaryId(numbers,id)!==id)return false
    const before=state.primaryHostId
    state.primaryHostId=id
    let saved=false
    try{saved=save()!==false;return saved}
    finally{if(!saved)state.primaryHostId=before}
  }
  function hostLabel(entries){
    const named=entries.find(s=>s.computer?.trim())
    const computer=named?.computer.trim()
    const local=entries.find(s=>s.pairing?.localName)?.pairing.localName.replace(/\.local$/i,'')
    const group=entries.find(s=>s.group&&s.group!=='默认'&&!/^PC [a-f0-9]{6}(-\d+)?$/.test(s.group))?.group
    // Earlier gateways didn't distinguish a deliberate rename from the OS
    // name. Keep ambiguous names, including long personal labels.
    if(!computer)return {preferred:group,original:local}
    const automatic=named.computerAuto??(computer.split('.')[0].toLowerCase()===local?.toLowerCase()||
      /^(?:(?:DESKTOP|LAPTOP)-[a-z0-9]{7}|WIN-[a-z0-9]{11})$/i.test(computer))
    return automatic?{original:computer}:{preferred:computer}
  }
  // A saved address group is a routing preference, never proof of a computer.
  // Keep all routes for display, but never pool credentials for selection or previews.
  function hosts(state,scope){
    const index=new Map()
    const matches=s=>s.url===state.server&&s.token===state.token
    const current=state.servers.find(s=>s.group===state.activeGroup&&matches(s))||state.servers.find(matches)
    for(const s of state.servers){
      const id=hostId(s)
      if(!id||!s.url||!s.token)continue
      if(!index.has(id))index.set(id,[])
      index.get(id).push(s)
    }
    const numbers=hostNumbers(state.servers,state.hostNumbers),all=[]
    const primary=primaryId(numbers,state.primaryHostId)
    const aliases=hostAliases(state.servers,state.hostAliases)
    for(const [id,routes] of index){
      const active=routes.includes(current)
      const chosen=active?current:routes.find(s=>state.pausedRouteId&&s.id===state.pausedRouteId)||
        routes.find(s=>s.token.startsWith('dt1_'))||routes[0]
      const entries=routes.filter(s=>s.token===chosen.token)
      const {preferred,original}=hostLabel(entries)
      const alias=Object.hasOwn(aliases,id)?aliases[id]:undefined
      const paused=!active&&!!state.pausedHostIds?.includes(id)
      all.push({key:scope(id,chosen.token),id,primary:id===primary,alias,name:alias||preferred,original:original||(alias&&preferred),routes,entries,active,paused})
    }
    all.sort((a,b)=>numbers[a.id]-numbers[b.id])
    const used=new Set()
    // Reserve local choices before shared names and numbered fallbacks,
    // without reordering the tabs when someone renames a computer.
    for(const h of [...all].sort((a,b)=>Number(!!b.alias)-Number(!!a.alias)))if(h.name){
      const base=h.name
      for(let i=2;used.has(h.name);i++)h.name=base+' ('+i+')'
      used.add(h.name)
    }
    const numbered=n=>text('主机'+n,'Host '+n)
    const reserved=new Set(all.filter(h=>!h.name).map(h=>numbered(numbers[h.id])))
    let spare=1
    for(const h of all)if(!h.name){
      h.name=numbered(numbers[h.id])
      if(used.has(h.name)){
        while(used.has(numbered(spare))||reserved.has(numbered(spare)))spare++
        h.name=numbered(spare++)
      }
      used.add(h.name)
    }
    return all
  }
  // All consumers start with the same host, grant and manual route. Native
  // receivers and standby streams may impose stricter transport requirements.
  function routeChoices(state,host){
    const token=host.entries[0]?.token
    const entries=host.entries.filter(s=>token&&s.token===token&&hostId(s)===host.id&&state.servers.includes(s))
    const manual=entries.find(s=>state.autoSelect?.[s.group]===false&&state.groupActive?.[s.group]===s.id)
    return manual?[manual]:entries.filter(s=>state.autoSelect?.[s.group]!==false)
  }
  function resumeTarget(state,all,automatic=false){
    if(state.token)return
    if(state.pausedRouteId){
      if(!automatic)return all.find(h=>h.routes.some(s=>s.id===state.pausedRouteId))
      return
    }
    const host=all.find(h=>h.id===state.resumeHostId)||(all.length===1?all[0]:undefined)
    if(!automatic)return host
    if(!host||host.id!==state.resumeHostId||host.paused||host.entries.length!==host.routes.length)return
    const choices=routeChoices(state,host)
    if(choices.length&&choices.every(s=>s.pairing?.id===host.id&&(!s.treeHost||s.treeHost===host.id)))return host
  }
  // Compute a new book without mutating the one used by pending requests.
  // Removing a host is local. Pausing one retains its routes and credentials.
  function connectionChange(state,entry,remove){
    if(!remove){
      const id=hostId(entry)
      return {server:'',token:'',pausedRouteId:entry.id,resumeHostId:'',
        pausedHostIds:[...new Set([...(state.pausedHostIds||[]),id].filter(Boolean))]}
    }
    const ids=new Set(remove.routes.map(s=>s.id))
    const servers=state.servers.filter(s=>hostId(s)!==remove.id)
    const groupActive={...state.groupActive},autoSelect={...state.autoSelect}
    for(const group of state.groups)if(ids.has(groupActive[group])){
      groupActive[group]=''
      // A manual pin to the forgotten machine cannot lock its neighbours.
      delete autoSelect[group]
    }
    const change={servers,groupActive,autoSelect,
      removedLocalHosts:[...new Set([...(state.removedLocalHosts||[]),remove.id])],
      pausedHostIds:(state.pausedHostIds||[]).filter(id=>id!==remove.id)}
    if(ids.has(state.pausedRouteId))change.pausedRouteId=''
    if(state.resumeHostId===remove.id)change.resumeHostId=''
    if(remove.active){
      const remaining=new Set(servers.filter(s=>s.url&&s.token).map(hostId))
      const [id]=remaining
      Object.assign(change,{server:'',token:'',pausedRouteId:'',
        resumeHostId:remaining.size===1&&id&&!change.pausedHostIds.includes(id)?id:''})
    }
    return change
  }
  function routeType(s){
    if(s?.pairing?.source==='relay')return text('中转','Relay')
    return s?.url.startsWith('https:')?'HTTPS':text('直连','Direct')
  }
  function routeSummary(host,state){
    const types=new Map()
    for(const route of host.routes){
      const name=routeType(route)
      const current=host.active&&route.url===state.server&&route.token===state.token
      types.set(name,current||types.get(name))
    }
    return Array.from(types,([name,on])=>on?name+text('（当前）',' (current)'):name).join(' · ')
  }
  function summary(list,snapshots){
    const sections={pending:[],running:[],pinned:[],recent:[]}
    for(const host of list){
      const s=snapshots.get(host.key)
      if(!s)continue
      const pending=new Set(s.pending),pinned=new Set(s.pinned)
      const opened=new Map(s.opened)
      for(const row of s.rows){
        const id=row.id
        const group=pending.has(id)?'pending':row.running?'running':pinned.has(id)?'pinned':opened.has(id)?'recent':null
        if(group)sections[group].push({host,id,title:row.title,time:opened.get(id)||0,
          workspace:row.workspace,updatedAt:row.updatedAt,approval:group==='pending'&&s.approvals?.has(id)})
      }
    }
    sections.recent.sort((a,b)=>b.time-a.time)
    sections.recent=sections.recent.slice(0,10)
    return sections
  }
  function el(tag,cls,label){
    const node=document.createElement(tag)
    if(cls)node.className=cls
    if(label!=null)node.textContent=label
    return node
  }
  function button(label,fn,cls='hub-link'){
    const node=el('button',cls,label)
    node.type='button'
    node.addEventListener('click',fn)
    return node
  }
  const icons={
    shield:'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8 12l3 3 5-6',
    search:'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-2 6 6 6',
    settings:'M3 7h4m5 0h9M3 17h10m5 0h3M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm6 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
    pc:'M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM8 21h8m-4-4v4M2 13.5h20',
    phone:'M9 2h6q2.5 0 2.5 2.5v15Q17.5 22 15 22H9q-2.5 0-2.5-2.5v-15Q6.5 2 9 2ZM10 5h4m-3 14h2',
    scan:'M3 8V5q0-2 2-2h3m8 0h3q2 0 2 2v3M3 16v3q0 2 2 2h3m8 0h3q2 0 2-2v-3M2 12h20',
    photo:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 3 3 5-6 5 6M9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
    overview:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    pending:'M9 4H6q-2 0-2 2v13q0 2 2 2h12q2 0 2-2V6q0-2-2-2h-3M9 2h6v5H9zM8 13l3 3 5-5',
    running:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM10 8l6 4-6 4z',
    pinned:'M14 3l7 7-3 1-4 5-1 5L3 11l5-1 5-4zM8 16l-5 5',
    recent:'M3 4v5h5M3.5 9a9 9 0 1 1 .6 8M12 7v5l3 2',
    next:'M9 5l7 7-7 7',
    check:'M5 12l5 5L20 7',
    sync:'M3 11a9 9 0 0 1 15-5l2 2m0-5v5h-5M21 13a9 9 0 0 1-15 5l-2-2m0 5v-5h5',
    network:'M2 8q10-9 20 0M5 12q7-6 14 0M8 16q4-3 8 0M12 20h.01',
    tree:'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4',
    edit:'m16 4 4 4M4 20l4-1L21 6a2.8 2.8 0 0 0-4-4L4 15z',
    cloud:'M7 18a5 5 0 1 1 0-10 6 6 0 0 1 11 2 4 4 0 0 1 0 8z',
  }
  const devicePaths={
    monitor:'M5.4 4.9h21.2q2.5 0 2.5 2.5V20q0 2.4-2.5 2.4H5.4q-2.5 0-2.5-2.4V7.4q0-2.5 2.5-2.5ZM16 22.4v4.8m-5.8 0h11.6',
    mobile:'M10.9 2.5h10.2q3.1 0 3.1 3.2v20.6q0 3.2-3.1 3.2H10.9q-3.1 0-3.1-3.2V5.7q0-3.2 3.1-3.2ZM14 25.9h4',
    laptop:'M5.4 21V8.1q0-2.6 2.5-2.6h16.2q2.5 0 2.5 2.6V21ZM3 21h26l-1.35 3q-.7 1.55-2.65 1.55H7q-1.95 0-2.65-1.55Z'
  }
  function glyph(icon,cls='hub-symbol'){
    const mark=el('span',cls)
    mark.setAttribute('aria-hidden','true')
    mark.setAttribute('data-glyph',icon)
    let portrait=''
    if(devicePaths[icon]||cls==='hub-mark'&&(icon==='pc'||icon==='phone')){
      const path=devicePaths[icon]||(icon==='pc'?devicePaths.monitor:devicePaths.mobile)
      portrait='<svg class="'+(devicePaths[icon]?'':'portrait-only')+'" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>'
    }
    mark.innerHTML=devicePaths[icon]?portrait:portrait+'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[icon]+'"/></svg>'
    return mark
  }
  function row(icon,title,description,fn,end){
    const node=fn?button('',fn,'hub-row'):el('div','hub-row')
    const mark=glyph(icon,'hub-mark')
    const copy=el('span','hub-copy')
    copy.append(el('b','',title))
    if(description)copy.append(el('small','',description))
    node.append(mark,copy)
    if(end)node.append(el('span','hub-tag',end))
    if(fn)node.append(glyph('next','hub-arrow'))
    return node
  }
  function section(parent,label){
    const group=el('section','hub-section'),card=el('div','hub-card')
    group.append(el('h2','',label),card)
    parent.append(group)
    return card
  }
  let app,overview=false,scene=0,restoreFilter,pairing=null,syncing=null,tree,treeKey,notice='',scrollRestore
  const snapshots=new Map(),positions=new Map()
  const list=()=>hosts(app.state,app.scope)
  const active=()=>list().find(h=>h.active)
  function reconnect(automatic=false){
    if(!app||app.state.token)return false
    const all=list(),target=resumeTarget(app.state,all,automatic)
    if(target){
      void select(target,null,false,automatic)
      return true
    }
    if(automatic)return false
    if(app.resumeConnection?.())return true
    if(!all.length)return false
    app.show('view-devices')
    return true
  }
  function otherComputers(data,all){
    if(!data?.device||data.devices.find(d=>d.id===data.device)?.role==='limited')return []
    const included=new Set(data.hosts.map(h=>h.id))
    return all.filter(h=>!included.has(h.id)&&!h.active)
  }
  // A saved computer is a candidate, never an entitlement. Use only its own
  // previously paired local routes and verify each endpoint before sending a bearer.
  function companions(data,assigned){
    if(!app?.verifyLocal||active()?.id!==data.host)return []
    const all=list()
    const eligible=assigned?all.filter(h=>!h.active&&h.id===assigned&&data.hosts.some(m=>m.id===assigned)):otherComputers(data,all)
    return eligible.map(h=>{
      const routes=h.routes.filter(s=>{
        if(s.pairing?.id!==h.id||s.pairing.source==='relay'||!s.token?.startsWith('dt1_'+data.device+'.'))return false
        try{
          const u=new URL(s.url)
          return s.url===u.origin&&u.protocol==='http:'&&/^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(u.hostname)&&
            !s.pairing.excluded?.includes(u.hostname)
        }catch{return false}
      })
      const pending=routes.find(s=>app.pendingMove?.(data,h.id,s.token))
      const restore=(tree,token)=>{
        app.restorePeer(tree,h.id,token)
        app.pendingMove?.(data,h.id,token,false)
      }
      return {id:h.id,name:h.name,async recover(valid){
        if(!pending||!data.blob||!valid())return
        // A completed move invalidates the former bearer. Only an encrypted
        // snapshot may travel to the old address until the new key is known.
        const {url,token}=pending
        const blob=await root.DshAccountTree.exchangeAt(url,data.blob)
        if(valid()&&app.state.servers.includes(pending)&&token===pending.token&&pending.url===url)
          return {blob,restore:tree=>restore(tree,token)}
      },async connect(valid){
        for(const entry of routes){
          const {url,token}=entry
          const current=()=>valid()&&app.state.servers.includes(entry)&&entry.url===url&&entry.token===token&&entry.pairing?.id===h.id
          if(!current())break
          if(!await app.verifyLocal(url,token,h.id)||!current())continue
          const ctx={valid:current,endpoint:url+'/admin/api/tree',headers:{authorization:'Bearer '+token}}
          return {call:input=>root.DshAccountTree.control(ctx,input,{host:h.id}),
            mark:()=>{if(current())app.pendingMove?.(data,h.id,token,true)},
            restore:tree=>{if(current())restore(tree,token)},
            exchange:blob=>{if(!current())throw Error('HOST_CHANGED');return root.DshAccountTree.exchangeAt(url,blob)}}
        }
        throw Error(routes.length?'OFFLINE':'PAIR_REQUIRED')
      }}
    })
  }
  const visible=id=>!$(id).classList.contains('hidden')
  function remember(){
    const h=active()
    if(h&&!overview&&visible('view-home'))positions.set(h.key,{top:window.scrollY,filter:app.state.workspaceFilter})
  }
  function clear(){
    reader?.close()
    snapshots.clear()
    positions.clear()
  }
  function forgetScope(key){
    if(!app)return
    if(reader?.key===key)reader.close()
    snapshots.delete(key)
    positions.delete(key)
    app.forget(key)
  }
  function forget(entry){
    if(!app)return
    const host=list().find(h=>h.entries.includes(entry))
    if(host?.entries.length===1)forgetScope(host.key)
    else if(host&&reader?.key===host.key)reader.close()
  }
  function opened(id){
    if(!app)return
    const h=active()
    if(!h)return
    const history=app.history(h.key).filter(([sid])=>sid!==id)
    history.unshift([id,Date.now()])
    app.saveHistory(h.key,history.slice(0,20))
    if(snapshots.has(h.key))snapshots.get(h.key).opened=history
  }
  function capture(){
    if(!app)return
    const h=active()
    if(!h)return
    const state=app.state
    snapshots.set(h.key,{rows:app.rows(),pinned:state.wbPinned||[],opened:app.history(h.key),
      pending:[...state.approvals,...state.questions].map(x=>x.sessionId),
      approvals:new Set(state.approvals.map(x=>x.sessionId))})
    refresh()
  }
  function background(key,change){
    if(!app)return
    const host=list().find(h=>h.key===key&&!h.active)
    if(!host)return
    let data=snapshots.get(key)
    if(!data){
      data={rows:app.cached(host),pinned:[],pending:[],opened:app.history(key)}
      snapshots.set(key,data)
    }
    for(const field of ['rows','pending','pinned'])if(change[field])data[field]=change[field]
    if(change.pending)data.approvals=null
    if(change.sessionId){
      const row=data.rows.find(r=>r.id===change.sessionId)
      if(row)row.running=change.running
    }
    refresh()
  }
  function linkLabel(status){
    if(!status)return ''
    return ({online:text('已连接','Connected'),recovering:text('重连中','Reconnecting'),
      checking:text('检查中','Checking'),offline:text('离线','Offline'),denied:text('需验证','Verify access')})[status]||''
  }
  function restore(h){
    const position=positions.get(h.key)
    if(!position)return
    restoreFilter=position.filter?{key:h.key,filter:position.filter}:null
    app.restore(position.filter||'')
    if(scrollRestore)cancelAnimationFrame(scrollRestore)
    scrollRestore=requestAnimationFrame(()=>{
      if(!overview&&visible('view-home')&&active()?.key===h.key)window.scrollTo(0,position?.top||0)
    })
  }
  // Deliberately keep cache reading outside state.current, the live history
  // renderer and the composer. Even a cached Markdown image, tool or pending
  // approval must not fetch or dispatch an action on the connected computer.
  function cachedMessages(events){
    const messages=[]
    for(const entry of events){
      const event=entry?.event,user=event?.type==='user/message'
      if(user ? !app.human(event) : event?.type!=='assistant/message')continue
      const data=event.data||{},blocks=data.message?.content??data.content??data.text
      const lines=[]
      for(const block of Array.isArray(blocks)?blocks:[blocks]){
        if(typeof block==='string')lines.push(block)
        else if(block?.type==='text'&&typeof block.text==='string')lines.push(block.text)
        else if(block?.type==='image'||block?.type==='file')lines.push(text('［附件，联网后查看］','[Attachment available online]'))
      }
      const body=lines.join('\n').trim()
      if(body)messages.push({user,body})
    }
    return messages
  }
  let reader
  function cacheReader(host,turn,stayInPlace=false){
    const dialog=el('dialog','hub-reader')
    const original=active()
    const head=el('header','hub-reader-head'), title=el('strong','',host.name)
    const panel=el('div','hub-reader-body'), label=el('small','',text('正在连接…','Connecting…'))
    const back=button('',()=>backOffline())
    back.setAttribute('aria-label',text('返回','Back'))
    back.append(glyph('next'))
    const retry=button(text('重新连接','Reconnect'),()=>select(host,selected,true,stayInPlace&&!selected))
    retry.hidden=true
    label.setAttribute('role','status')
    label.setAttribute('aria-live','polite')
    const names=el('div','hub-reader-title')
    names.append(title,label)
    head.append(back,names,retry)
    panel.tabIndex=0
    dialog.setAttribute('aria-label',host.name+' · '+text('本机缓存','Local cache'))
    dialog.append(head,panel)
    let rows=[],selected,request=0,scroll=0,reason=''
    function valid(){
      return dialog.open&&scene===turn&&list().some(h=>h.key===host.key)
    }
    function close(){
      if(reader?.dialog===dialog)reader=null
      dialog.close()
      dialog.remove()
    }
    function hint(message){panel.replaceChildren(el('p','hub-empty',message))}
    function inspectConnection(){
      const inspect=button(text('检查连接方式','Check connections'),()=>{
        if(!valid())return
        close()
        app.advanced(host)
      })
      return inspect
    }
    function unavailable(denied=false,detail=reason){
      dialog.classList.remove('hub-connecting')
      dialog.classList.add('hub-unavailable')
      const different=original&&original.key!==host.key
      const status=denied?text('需要重新验证','Verification required'):text('暂时连不上','Unable to connect')
      title.textContent=host.name
      label.textContent=status
      const message=detail||(denied?
        text('请检查配对或访问权限。验证通过前不会显示本机缓存。','Check pairing and access. Saved messages stay hidden until verified.'):
        text('这台电脑暂无对话缓存。请确认电脑已联网，且 DSH 正在运行。','No cached conversations. Check that the computer is online and DSH is running.'))
      const summary=el('div','hub-failure-info')
      const copy=el('div','hub-copy')
      copy.append(el('b','',denied?text('请重新验证「'+host.name+'」','Verify '+host.name):text('暂时连不上「'+host.name+'」','Cannot connect to '+host.name)),el('small','',message))
      summary.append(glyph('pc','hub-mark'),copy)
      dialog.setAttribute('aria-label',copy.textContent)
      const actions=el('div','hub-failure-actions')
      retry.hidden=false
      actions.append(inspectConnection(),retry)
      const stay=button(different?text('留在「'+original.name+'」','Stay on '+original.name):text('返回','Back'),close,'hub-link hub-stay')
      panel.replaceChildren(summary)
      // Only show an address when it is unambiguous. Never echo credentials,
      // paths or query parameters from the connection URL.
      if(!denied&&host.entries.length===1&&host.entries[0].pairing?.source!=='relay'){
        const route=host.entries[0]
        let endpoint
        try{endpoint=new URL(route.url)}catch{}
        if(endpoint&&/^https?:$/.test(endpoint.protocol)){
          const group=el('section','portrait-only phone-endpoint')
          const address=el('div'),port=el('div')
          address.append(el('span','',text('电脑地址','Address')),el('bdi','',endpoint.hostname))
          port.append(el('span','',text('端口','Port')),el('bdi','',endpoint.port||(endpoint.protocol==='https:'?'443':'80')))
          group.append(el('h3','',routeType(route)),address,port)
          panel.append(group)
        }
      }
      panel.append(actions,stay)
      stay.focus?.({preventScroll:true})
    }
    function renderList(){
      selected=null
      ++request
      title.textContent=host.name
      label.textContent=text('离线只读','Offline · Read only')
      if(!rows.length){
        return unavailable()
      }
      dialog.classList.add('hub-catalog')
      const card=el('div','hub-card')
      for(const item of rows){
        const time=new Date(item.updatedAt).toLocaleString()
        card.append(row('recent',item.title||text('未命名会话','Untitled'),time,()=>read(item.id)))
      }
      const notice=text('以下 '+rows.length+' 条会话来自本机缓存，内容可能不完整。','Showing '+rows.length+' cached conversations. History may be incomplete.')
      panel.replaceChildren(el('p','hub-note',[reason,notice].filter(Boolean).join(' ')),inspectConnection(),card)
      panel.scrollTop=scroll
    }
    async function read(id){
      dialog.classList.remove('hub-catalog')
      scroll=panel.scrollTop
      selected=id
      const gen=++request,item=rows.find(r=>r.id===id)
      title.textContent=item?.title||text('对话记录','Conversation')
      label.textContent=host.name+' · '+text('离线只读','Offline · Read only')
      hint(text('正在读取…','Loading…'))
      let cached
      try{if(item)cached=await root.DshHistory.cacheLoad(item.scope,id)}catch{}
      if(!valid()||request!==gen)return
      const current=list().find(h=>h.key===host.key)
      const messages=item&&cached?.scope===item.scope&&cached.id===id&&
        (cached.hostKey==null||cached.hostKey===host.key)&&app.historyScopes(current).has(item.scope)&&
        Array.isArray(cached.events)?cachedMessages(cached.events):[]
      if(!messages.length){
        dialog.classList.add('hub-catalog')
        hint(text('此会话没有可阅读的缓存。返回列表查看其他会话，或重新连接。','No cached messages for this conversation. Go back to the list or reconnect.'))
        panel.append(inspectConnection())
        return
      }
      const fragment=document.createDocumentFragment()
      fragment.append(el('p','hub-note',text('本机缓存 · ','Saved on this device · ')+new Date(cached.updatedAt).toLocaleString()),inspectConnection())
      for(const {user,body} of messages){
        const article=el('article',user?'hub-reader-user':'hub-reader-answer')
        article.append(el('small','',user?text('我','You'):'DSH'),el('div','',body))
        fragment.append(article)
      }
      panel.replaceChildren(fragment)
      panel.scrollTop=panel.scrollHeight
    }
    async function offline(id,detail){
      reason=detail||''
      label.textContent=text('正在读取本机缓存…','Reading local cache…')
      try{rows=await root.DshHistory.cacheCatalog(app.historyScopes(host),host.key)}catch{}
      if(!valid())return
      if(!rows.length&&!id)return unavailable()
      dialog.classList.remove('hub-connecting')
      retry.hidden=false
      label.textContent=text('离线只读','Offline · Read only')
      if(id)await read(id)
      else renderList()
    }
    dialog.oncancel=e=>{e.preventDefault();backOffline()}
    dialog.onclose=()=>{if(reader?.dialog===dialog)close()}
    hint(text('正在检查这台电脑的连接…','Checking connection to this computer…'))
    dialog.classList.add('hub-connecting')
    document.body.append(dialog)
    dialog.showModal()
    reader={dialog,key:host.key,valid,close,offline,unavailable,back:()=>selected?renderList():close()}
    return reader
  }
  function backOffline(){
    if(!reader?.dialog.open)return false
    reader.back()
    return true
  }
  function openCachedRow(id){
    if(!app||!app.disconnected())return false
    const host=active()
    if(!host)return false
    reader?.close()
    void cacheReader(host,++scene).offline(id)
    return true
  }
  async function select(host,id,retry=false,stay=false){
    reader?.close()
    const turn=++scene
    host=list().find(h=>h.key===host.key)
    if(!host)return
    const current=active()
    if(current?.key!==host.key)remember()
    if(current?.key!==host.key||retry||app.disconnected()){
      const instant=!retry&&current?.key!==host.key&&app.instant?.(host)
      const preview=instant ? {valid:()=>scene===turn&&list().some(h=>h.key===host.key),close(){}} : cacheReader(host,turn,stay)
      let offline=false,denied=false,reason
      let ok
      try{ok=await app.select(host,preview.valid,detail=>{offline=true;reason=detail},detail=>{denied=true;reason=detail},instant)}
      catch{ok=false}
      if(!preview.valid()){preview.close();return}
      if(!ok&&denied)return preview.unavailable(true,reason)
      if(!ok&&offline)return preview.offline(id,reason)
      preview.close()
      if(!ok){
        const message=text('电脑暂时不可用，已保留原连接。','Computer unavailable. Your connection is unchanged.')
        if(!hostDetail(host,message))app.warn(message)
        return
      }
    }
    if(scene!==turn||active()?.key!==host.key)return
    overview=false
    if(stay){void app.refresh();return true}
    app.show('view-home')
    if(current?.key!==host.key||positions.has(host.key))restore(host)
    if(!id){
      if(current?.key!==host.key||retry)void app.refresh()
      return
    }
    const ok=await app.reload()
    if(scene!==turn||!visible('view-home')||active()?.key!==host.key||overview)return
    if(ok&&app.state.byId.has(id))app.open(id)
    else app.warn(text('未能在这台电脑上确认会话，请刷新列表。','Could not verify this conversation. Refresh the list.'))
  }
  function chooseOverview(){
    remember()
    ++scene
    overview=true
    refresh()
    window.scrollTo(0,0)
  }
  function compactSwitch(all,width){
    // Two computers always fit as tabs. Badges must not change the control
    // type while the user is about to switch.
    // A width read can flush all pending WebView layout work. Only a
    // three-computer strip with short labels actually depends on its width.
    if(all.length!==3)return all.length>3
    return all.some(h=>h.name.length>10)||(typeof width==='function'?width():width)<4*86
  }
  function drawSwitch(all){
    const strip=$('host-switch'),current=all.find(h=>h.active)
    const multi=all.length>1
    if(!multi)overview=false
    if(strip.hidden===multi)strip.hidden=!multi
    const home=$('view-home'),panel=$('host-overview')
    home.classList.toggle('hub-overview',overview)
    if(panel.hidden===overview)panel.hidden=!overview
    if(!multi){
      strip.replaceChildren()
      strip.dataset.render=''
      panel.replaceChildren()
      return
    }
    for(const host of all)if(!snapshots.has(host.key)){
      snapshots.set(host.key,{rows:app.cached(host),pinned:[],pending:[],opened:app.history(host.key)})
    }
    const label=text('概览','Overview')
    const choices=all.map(h=>{
      const n=snapshots.get(h.key)?.pending.length
      const status=app.liveStatus?.(h)
      return {h,n,status,title:[h.name,n,linkLabel(status)].filter(Boolean).join(' · ')}
    })
    const compact=compactSwitch(all,()=>strip.clientWidth||innerWidth)
    const signature=JSON.stringify([compact,overview,label,choices.map(c=>[c.h.key,c.h.active,c.title])])
    if(strip.dataset.render!==signature){
      strip.dataset.render=signature
      const tab=(label,on,fn,n)=>{
        const b=button('',fn,'hub-tab')
        // Keep the distinguishing number visible when two long names collapse
        // to the same prefix on a narrow phone.
        const copy=el('span','hub-tab-label',label)
        const suffix=label.match(/ \(\d{1,5}\)$/)?.[0]
        if(suffix){
          copy.classList.add('hub-tab-numbered')
          copy.replaceChildren(el('span','hub-tab-base',label.slice(0,-suffix.length)),el('span','hub-tab-suffix',suffix))
        }
        b.append(copy)
        if(n){
          b.append(el('span','hub-count',String(n)))
          b.setAttribute('aria-label',label+' · '+text(n+' 项待处理',n+' pending'))
        }
        b.setAttribute('aria-pressed',String(on))
        return b
      }
      const overviewTab=tab(label,overview,chooseOverview)
      overviewTab.prepend(glyph('overview'))
      strip.replaceChildren(overviewTab)
      if(compact){
        const menu=el('select','hub-menu')
        menu.setAttribute('aria-label',text('切换电脑','Switch computer'))
        const placeholder=new Option(text('选择电脑','Choose computer'),'',overview||!current,overview||!current)
        placeholder.hidden=placeholder.disabled=true
        menu.add(placeholder)
        choices.forEach(({h,title},i)=>menu.add(new Option(title,String(i),false,!overview&&h.active)))
        menu.onchange=()=>{
          const target=menu.value&&choices[Number(menu.value)]?.h
          // Selecting a cached computer must not relabel the live home behind it.
          menu.value=overview||!current?'':String(choices.findIndex(item=>item.h.active))
          if(target)void select(target)
        }
        strip.append(menu)
      }else for(const {h,n,status} of choices){
        const item=tab(h.name,!overview&&h.active,()=>select(h),n)
        item.title=[h.name,linkLabel(status)].filter(Boolean).join(' · ')
        if(status){
          item.dataset.connection=status
          item.setAttribute('aria-label',(item.getAttribute('aria-label')||h.name)+' · '+linkLabel(status))
        }
        strip.append(item)
      }
    }
    if(!overview)return
    const sections=summary(all,snapshots)
    const names={pending:text('待处理','Needs attention'),running:text('进行中','Running'),pinned:text('置顶','Pinned'),recent:text('最近打开','Recently opened')}
    const fragment=document.createDocumentFragment()
    for(const [key,entries] of Object.entries(sections)){
      if(!entries.length)continue
      const card=section(fragment,names[key])
      card.dataset.group=key
      card.previousElementSibling.append(el('span','hub-total',String(entries.length)))
      for(const {host,id,title,time,workspace,updatedAt,approval} of entries){
        const status=app.liveStatus?.(host)
        const detail=status&&status!=='online'?[host.name,linkLabel(status),text('上次同步','Last synced')].join(' · '):host.name
        const item=row(key,title,detail,()=>{
          if(approval&&host.active&&active()?.key===host.key&&document.body.classList.contains('phone-portrait')&&app.reviewPending?.(id,item))return
          select(host,id)
        })
        const meta=item.querySelector('small')
        meta.prepend(glyph('pc'))
        if(workspace)meta.append(el('span','portrait-only hub-workspace',' · '+workspace))
        if(approval)meta.append(el('span','portrait-only hub-approval',text(' · 待审批',' · Approval')))
        const stamp=app.phoneDate?.(updatedAt||time)
        if(stamp)item.querySelector('.hub-arrow').before(el('time','portrait-only hub-time',stamp))
        card.append(item)
      }
    }
    if(!fragment.querySelector('section'))fragment.append(el('p','hub-empty',text('还没有待处理或最近打开的会话。选择上方的电脑查看全部会话。','Nothing here yet. Choose a computer above to see all conversations.')))
    else fragment.append(el('p','hub-note',text('已连接的电脑会实时更新待办，打开会话时会再次核对。','Connected computers update pending items live. Conversations are verified on open.')))
    panel.replaceChildren(fragment)
  }
  function installTree(value,merge=true){
    if(!app||!value?.device)return
    const current=active()
    if(!current||current.id!==value.host)return
    treeKey=current.key
    tree=value
    if(merge)app.importTree(value)
    refresh()
  }
  async function sync(input={action:'sync'}){
    const h=active()
    if(!h||!app.state.token.startsWith('dt1_'))return
    const ctx=app.context()
    const api=root.DshAccountTree
    const call=body=>api.control(ctx,body,{host:h.id})
    if(syncing&&input.action==='sync'&&syncing.key===h.key)return syncing.promise
    const task={key:h.key}
    syncing=task
    task.promise=(async()=>{
      try{
        const response=await call(input)
        if(!ctx.valid()||syncing!==task)return
        const value=response.configured?response:await call({action:'sync'})
        if(!ctx.valid()||syncing!==task)return
        notice=''
        installTree(value)
        if(value.blob&&value.hosts.length>1&&!input.blobs){
          await api.exchange(value,()=>ctx.valid()&&syncing===task,async blob=>{
            const next=await call({action:'sync',blobs:[blob]})
            if(ctx.valid()&&syncing===task)installTree(next)
          })
        }
      }catch(error){
        if(ctx.valid()&&syncing===task){
          notice=['ROLE_CONFLICT','ROLE_CHANGED'].includes(error.message)?
            text('权限已变更，请同步设备并核对最新选择。','Access changed. Sync devices and review the latest choices.'):
            input.action==='rename'?
            (error.message==='INVALID_NAME'?text('请检查名称，最多 26 个字符。','Check the name. Use up to 26 characters.'):
              text('未能确认改名，请同步后重试。','Could not confirm the rename. Sync and try again.')):
            text('设备同步未完成，请稍后重试。','Device sync failed. Try again.')
          refresh()
        }
      }finally{if(syncing===task)syncing=null}
    })()
    return task.promise
  }
  const personalRoute=s=>s.token?.startsWith('dt1_')||!!s.treeOwner
  function pairMode(state,current,target){
    if(current?.hosts.some(h=>h.id===target))return 'pair'
    if(current?.devices.some(d=>d.id===current.device&&d.role==='manager'))return 'join'
    // A legacy address can still be selected after another PC was upgraded.
    // Avoid quietly creating an independent tree in that case.
    const saved=state.servers.filter(personalRoute)
    if(!saved.length||saved.some(s=>(s.pairing?.id||s.treeHost||s.connectedTreeHost)===target))return 'pair'
    return 'separate'
  }
  function upgradePlan(state,all){
    const saved=state.servers.filter(s=>s.url&&s.token)
    if(!saved.length||saved.some(personalRoute))return null
    const assigned=new Set(all.flatMap(h=>h.routes))
    return {computers:all.map(h=>({id:h.id,name:h.name,routes:h.routes.length})),
      unknown:saved.filter(s=>!assigned.has(s)).length}
  }
  // Refresh may turn a manual LAN address into a verified computer while the
  // guide is open. Never let that replace an explicit choice or a scan in flight.
  function upgradeSelection(plan,verified,chosen){
    if(chosen!==undefined&&(chosen===''?plan.unknown:plan.computers.some(h=>h.id===chosen)))return chosen
    if(plan.computers.some(h=>h.id===verified))return verified
    return plan.computers.length===1&&!plan.unknown?plan.computers[0].id:plan.computers.length?null:''
  }
  function resumeRoute(result,host,entry){
    if(!entry||entry.pairing?.id!==host||entry.pairing.source==='relay'||result?.host!==host||
        !/^[a-f0-9]{32}$/.test(host)||!['manager','personal','limited'].includes(result.role)||
        !/^dt1_[a-f0-9]{32}[.][\w-]{43}$/.test(result.token)||result.token.slice(4,36)!==result.device)return
    let url
    try{url=new URL(entry.url)}catch{return}
    if(entry.url!==url.origin||url.protocol!=='http:'||!/^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(url.hostname))return
    const args=new URLSearchParams({hostId:host,server:url.origin,token:result.token})
    if(entry.pairing.localName)args.set('localName',entry.pairing.localName)
    for(const ip of entry.pairing.excluded||[])args.append('exclude',ip)
    return 'dshremote://pair?'+args
  }
  let planning=null
  async function verified(id){
    const plan=planning
    if(!plan||!id||plan.scanning||pairing||app.upgrade.verified()!==id)return
    const found=upgradePlan(app.state,list())
    if(!found||!found.computers.some(h=>h.id===id))return
    Object.assign(plan,found,{verified:id,selected:upgradeSelection(found,id,plan.chosen)})
    if(plan.tried===id||plan.chosen!==undefined||found.unknown||found.computers.length!==1){drawPlan();return}
    const entry=active()?.entries.find(s=>s.url===app.state.server&&s.token===app.state.token)
    if(!entry||entry.pairing?.source==='relay'){drawPlan();return}
    const ctx=app.context()
    plan.tried=id
    plan.checking=true
    drawPlan()
    try{
      const result=await root.DshAccountTree.control(ctx,{action:'resumeController',host:id},{host:id})
      const fresh=upgradePlan(app.state,list())
      if(!ctx.valid()||planning!==plan||pairing||plan.scanning||plan.chosen!==undefined||
         app.upgrade.verified()!==id||fresh?.computers.length!==1||fresh.unknown||
         fresh.computers[0].id!==id||!app.state.servers.includes(entry))return
      const route=resumeRoute(result,id,entry)
      if(!route||!app.apply(route,{personal:true,computer:result.computer,computerAuto:result.computerAuto}))return
      leavePlan()
      app.show('view-devices')
      app.connect()
    }catch(error){
      if(error.message==='OLD_HOST')plan.old=true
    }finally{
      plan.checking=false
      if(planning===plan)drawPlan()
    }
  }
  function startPlan(automatic=false){
    const plan=upgradePlan(app.state,list())
    if(!plan||planning||pairing||!app.upgrade)return
    const id=app.upgrade.verified()
    planning={...plan,automatic,selected:upgradeSelection(plan,id)}
    app.show('view-devices')
    drawPlan()
    if(id)void verified(id)
  }
  function leavePlan(){
    if(!planning)return
    planning=null
    $('tree-upgrade').hidden=true
    $('tree-upgrade').replaceChildren()
    $('view-devices').classList.remove('hub-planning')
    app.upgrade.resume()
  }
  function drawPlan(){
    const plan=planning, page=$('tree-upgrade')
    const {computers,unknown,selected}=plan
    const choices=computers.length>1||!!(unknown&&computers.length)
    $('view-devices').classList.add('hub-planning')
    page.hidden=false
    page.replaceChildren()
    const heading=el('h1','',text('整理我的设备','Organize my devices'))
    heading.id='tree-upgrade-title'
    const intro=el('div','hub-plan-intro')
    const top=el('div','hub-plan-top')
    top.append(heading,button(text('稍后整理','Later'),()=>app.show(plan.automatic?'view-home':'view-devices')))
    const message=plan.checking?text('已找到电脑，正在核对本机授权…','Checking your existing authorization…'):
      plan.old?text('请先更新电脑上的 DSH Remote 插件，原连接仍可使用。','Update DSH Remote on the computer first. Saved connections still work.'):
      plan.verified===selected?text('已识别当前电脑。原连接和记录已保留，扫码确认本机权限即可。','Current computer recognized. Your connections and history are saved. Scan to confirm access.'):
      text('已保留原连接和记录，直连和中转按电脑归类。','Connections and history are saved. Routes are grouped by computer.')
    intro.append(top,el('p','',message))
    intro.lastElementChild.setAttribute('role','status')
    page.append(intro)
    const card=choices?section(page,text('先选一台常用电脑','Choose a computer')):el('div','hub-card hub-map')
    if(!choices)page.append(card)
    const choose=(id,name,detail)=>{
      const chosen=id===selected
      const role=id&&id===plan.verified?text('当前电脑','Connected'):''
      const item=row('pc',name,choices&&role?role+' · '+detail:detail,
        choices?()=>{plan.chosen=plan.selected=id;drawPlan();page.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true})}:null,
        choices?'':role)
      if(choices){
        item.setAttribute('aria-pressed',String(chosen))
        item.lastElementChild.replaceWith(glyph('check','hub-choice'))
      }
      card.append(item)
    }
    for(const h of computers)choose(h.id,h.name,text(h.routes+' 条连接方式',h.routes===1?'1 saved route':h.routes+' saved routes'))
    if(unknown||!computers.length)choose('',text('未确认的电脑','Unverified computer'),
      text(unknown+' 条旧地址还需确认归属',unknown===1?'1 unverified address':unknown+' unverified addresses'))
    if(!choices)card.append(glyph('scan','hub-bridge'))
    card.append(row('phone',app.name(),choices?
      text('首台手机默认可管理设备','The first phone can manage devices'):
      text('首台手机可管理设备','First phone can manage devices'),null,choices?'':text('本机','This phone')))
    const steps=el('ol','hub-plan-steps')
    const start=el('li'),path=el('span','',text('在电脑上打开 DSH 配对码','Show the pairing code in DSH on your computer'))
    path.append(el('strong','',text('设置 → 手机连接 → 连接手机','Settings → Phone connection → Connect phone')))
    start.append(path)
    steps.append(start,el('li','',text('扫码核对六位标识，在电脑上确认。','Scan, compare the six characters and confirm on the computer.')))
    page.append(steps)
    const actions=el('div','hub-plan-actions')
    const launch=async source=>{
      if(planning!==plan||plan.scanning)return
      plan.scanning=true
      try{await app.upgrade.scan(source,plan)}finally{plan.scanning=false}
    }
    const scan=button(text('扫码确认电脑','Scan pairing code'),()=>launch('CAMERA'),'hub-primary')
    const photos=button(text('从相册选择','From photos'),()=>launch('PHOTOS'))
    scan.prepend(glyph('scan'))
    photos.prepend(glyph('photo'))
    scan.disabled=photos.disabled=selected===null||!!plan.checking
    actions.append(scan,photos)
    page.append(actions,el('p','hub-plan-tip',text('已有设备树时，先扫其中一台电脑。新设备树默认只保存在本地，已有权限不变。','If you already have a device tree, scan one of its computers first. New trees stay local. Existing roles are preserved.')))
    if(computers.length>1)page.append(el('p','hub-plan-tip',text('其余电脑可从「设备 → 添加电脑」加入。','Add the others under Devices → Add computer.')))
  }
  function renameEntry(data,target,entry){
    const current=active()?.key
    const valid=()=>current&&current===active()?.key&&current===treeKey&&
      tree?.canRename&&tree.account===data.account&&tree.device===data.device
    if(!valid())return
    const title=target==='host'?text('修改共享主机名','Rename shared computer'):
      target==='device'?text('修改控制设备名称','Rename controller'):text('修改设备树名称','Rename device tree')
    const hint=target==='host'&&list().find(h=>h.id===entry.id)?.alias?
      text('其他设备同步后会看到新名称。本机仍显示你设置的别名。','Other devices will see the new name after syncing. Your local alias stays in use.'):
      text('已授权的设备将在同步后看到新名称。','Authorized devices will see the new name after syncing.')
    editName({title,hint,entry,valid,apply:name=>{
      void sync({action:'rename',target,id:entry.id,name,account:data.account})
    }})
  }
  function editAlias(host){
    const entry=list().find(h=>h.id===host.id)
    if(!entry||!app.rename)return
    editName({title:text('主机改名','Rename computer'),
      hint:text('仅在本机显示，切换网络后仍保留。最多 26 个字符。','Only on this device, across all connections. Up to 26 characters.'),
      entry:{name:entry.alias||entry.name},local:true,reset:!!entry.alias,
      valid:()=>list().some(h=>h.id===entry.id&&h.alias===entry.alias),
      apply:name=>app.rename(entry.id,name)})
  }
  function editName({title,hint:message,entry,local,reset,valid,apply}){
    const dialog=el('dialog','tree-dialog hub-rename'),form=el('form')
    dialog.setAttribute('aria-label',title)
    const label=el('label','',title),input=el('input')
    input.type='text';input.autocomplete='off';input.spellcheck=false
    input.value=entry.name||''
    input.setAttribute('aria-describedby','hub-rename-hint')
    label.append(input)
    const hint=el('small','',message)
    hint.id='hub-rename-hint'
    const status=el('p','hub-name-error')
    status.setAttribute('role','status')
    const actions=el('div','relay-actions')
    const save=el('button','mini-btn relay-primary',text('保存','Save'))
    save.type='submit'
    const commit=name=>{
      if(!valid()){
        status.textContent=text('设备或权限已更改，请返回后重试。','Access changed. Go back and try again.')
        return
      }
      if(apply(name)===false){
        status.textContent=text('名称未保存。请检查存储空间或刷新地址簿后重试。','Name not saved. Check storage or reload the address book and try again.')
        return
      }
      dialog.close()
    }
    if(reset)actions.append(button(text('恢复默认','Reset'),()=>commit(''),'hub-link hub-reset-name'))
    actions.append(button(text('取消','Cancel'),()=>dialog.close()),save)
    const update=()=>{
      const name=input.value.trim()
      const invalid=!!input.value&&(!validAlias(input.value)||(!local&&name.length>26))
      status.textContent=invalid?text('请使用 1 至 26 个有效字符。','Use 1 to 26 valid characters.'):''
      save.disabled=!name||invalid||(name===entry.name&&!entry.autoName)
    }
    input.addEventListener('input',update)
    form.addEventListener('submit',event=>{
      event.preventDefault()
      update()
      if(save.disabled)return
      commit(input.value.trim())
    })
    dialog.addEventListener('close',()=>dialog.remove(),{once:true})
    form.append(label,hint,status,actions);dialog.append(form)
    document.body.append(dialog)
    update();dialog.showModal();input.focus();input.select()
  }
  function aliasButton(host){
    const edit=button(text('改名','Rename'),()=>editAlias(host),'hub-edit-name')
    edit.setAttribute('aria-label',text('主机改名','Rename computer')+' · '+host.name)
    return edit
  }
  const primaryLabel=()=>text('主设备','Primary')
  const makePrimaryLabel=()=>text('设为主设备','Set as primary')
  function choosePrimary(host){
    if(app.makePrimary(host.id))app.toast?.(text('优先从「'+host.name+'」检查更新和公告','Updates and announcements will use '+host.name+' first'))
  }
  function drawNames(all){
    const parent=$('host-names')
    if(!parent||!app?.rename)return
    all=all||list()
    const key=JSON.stringify([text('中文','en'),all.map(h=>[h.id,h.name,h.original,h.active,h.primary])])
    if(parent.dataset.render===key)return
    parent.dataset.render=key
    parent.hidden=!all.length
    parent.replaceChildren()
    for(const h of all){
      const item=el('div','hub-host-name'),copy=el('div','hub-copy')
      copy.append(el('bdi','',h.name))
      const detail=[h.active&&text('当前连接','Connected'),h.original!==h.name&&h.original].filter(Boolean)
      if(detail.length)copy.append(el('small','',detail.join(' · ')))
      item.append(copy)
      if(app.makePrimary){
        if(h.primary)item.append(el('span','hub-primary-mark',primaryLabel()))
        else{
          const pick=button(makePrimaryLabel(),()=>choosePrimary(h),'hub-make-primary')
          pick.setAttribute('aria-label',makePrimaryLabel()+' · '+h.name)
          item.append(pick)
        }
      }
      item.append(aliasButton(h))
      parent.append(item)
    }
  }
  // Portrait summaries read the live address book. Operations always resolve
  // the saved identity again, never by displayed host name or group label.
  function phoneRow(title,{icon,sub,action,value,status,kind='',arrow=true}={}){
    const row=action?button('',action,'phone-route-row'):el('div','phone-route-row')
    if(kind)row.classList.add(kind)
    if(icon)row.append(glyph(icon,'phone-route-icon'))
    const copy=el('span','phone-route-copy')
    copy.append(el('span','',title))
    if(sub)copy.append(el('small','',sub))
    row.append(copy)
    if(value){
      const tag=el('span','phone-route-value',value)
      if(status)tag.dataset.status=status
      row.append(tag)
    }
    if(action&&arrow)row.append(glyph(arrow==='check'?'check':'next','phone-route-next'))
    return row
  }
  function phoneGroup(parent,title,rows,explanation){
    const group=el('section','phone-route-section')
    if(title)group.append(el('h3','',title))
    const card=el('div','phone-route-card')
    card.append(...rows)
    group.append(card)
    if(explanation)group.append(el('p','phone-route-note',explanation))
    parent.append(group)
    return card
  }
  function routeAddress(url){
    try{
      const u=new URL(url)
      if(!/^https?:$/.test(u.protocol))return null
      const port=u.port||(u.protocol==='https:'?'443':'80')
      const address=u.hostname
      const path=u.pathname==='/'?'':u.pathname
      return {address,port,detail:address+path+' · '+port}
    }catch{return null}
  }
  function routeName(entry){
    return entry?.pairing?.source==='relay'?text('云中转','Cloud relay'):
      entry?.url?.startsWith('https:')?text('HTTPS 直连','HTTPS direct'):text('局域网直连','Direct connection')
  }
  function currentTree(){
    return treeKey&&treeKey===active()?.key?tree:null
  }
  function accessFor(data,id){
    if(!data?.hosts?.some(h=>h.id===id))return null
    const me=data.devices?.find(d=>d.id===data.device)
    if(!me||me.roleSuspended||me.role==='limited'&&me.scope!==id)return null
    // A restricted response only lists this controller. Never present it
    // as a complete count of the computer's other authorized devices.
    const devices=me.role==='limited'?null:data.devices.filter(d=>!d.roleSuspended&&(d.role!=='limited'||d.scope===id))
    return {me,devices}
  }
  function phoneHostDetail(host,error,content,dialog,go){
    const data=currentTree(),access=accessFor(data,host.id)
    const valid=()=>list().some(h=>h.key===host.key)
    const checked=action=>()=>{
      if(!valid())return app.warn(text('连接已变化，请重新打开。','Connection changed. Reopen details.'))
      return action()
    }
    const head=el('div','phone-host-head phone-route-hero')
    head.append(glyph('monitor'),el('strong','',host.name))
    head.append(el('small','',host.original||data?.hosts?.find(h=>h.id===host.id&&h.name!==host.name)?.name||routeSummary(host,app.state)))
    if(app.rename)dialog.querySelector('.phone-detail-head').append(button(text('编辑','Edit'),checked(go(()=>editAlias(host))),'phone-edit-host'))
    content.append(head)
    if(error)content.append(el('p','hub-error',error))
    if(error||!host.active||app.disconnected()){
      const label=error||host.active||host.paused?text('重新连接','Reconnect'):text('连接这台电脑','Connect to this computer')
      content.append(button(label,checked(go(()=>select(host,null,!!error||host.active))),'hub-primary'))
    }
    const routes=[],seen=new Set()
    const current=s=>host.active&&s.url===app.state.server&&s.token===app.state.token
    const weight=s=>current(s)?2:Number(host.entries.includes(s))
    for(const s of [...host.routes].sort((a,b)=>weight(b)-weight(a))){
      const address=routeAddress(s.url),relay=s.pairing?.source==='relay'
      if(!address||seen.has(s.url))continue
      seen.add(s.url)
      const on=current(s)
      const same=host.entries.includes(s)
      routes.push(phoneRow(routeName(s),{
        sub:relay?text('外网访问','Remote access'):address.detail,icon:relay?'cloud':'network',
        value:on?text('当前','Current'):same?text('备用','Backup'):text('其他凭据','Other key'),
        arrow:on?'check':true,kind:on?'is-route-current':'',
        action:checked(go(()=>app.advanced(host,s)))
      }))
    }
    const encrypted=data?.hosts?.some(h=>h.id===host.id&&h.encrypted)||host.entries.some(s=>s.treeEncrypted)
    const requiresPair=encrypted&&!host.entries.some(s=>s.pairing?.source==='relay'&&s.cacheRelayPin)
    const note=requiresPair?text('这台电脑的加密中转需要在本机配对。请连接局域网后重新扫码。','Scan the code on the local network to pair the encrypted relay.'):
      routes.length>1&&host.entries.length===host.routes.length?text((routes.length===2?'两种方式':'这些方式')+'都连接到'+host.name+'，共用同一份会话。','These routes share the same conversations on '+host.name+'.'):''
    phoneGroup(content,text('连接方式','Connection methods'),routes,note)
    function manage(devicesFirst){
      const latest=currentTree(),access=accessFor(latest,host.id)
      const menu=el('div','phone-route-settings')
      const modal=root.DshWorkflow.detail(devicesFirst?text('可访问的设备','Authorized devices'):text('主机权限','Host access'),menu)
      if(!modal)return
      const run=fn=>checked(()=>{modal.close();dialog.close();fn()})
      const deviceGroup=()=>{
        const rows=(access?.devices||[]).map(d=>phoneRow(d.name,{icon:'mobile',value:roles()[d.role]||text('旧版授权','Legacy')}))
        rows.push(phoneRow(text('管理设备权限','Manage access'),{action:run(()=>app.show('view-devices'))}))
        phoneGroup(menu,host.name,rows,!access?.devices?text('当前连接未提供完整的设备权限列表。','This connection does not expose the full device list.'):'')
      }
      if(devicesFirst)deviceGroup()
      const actions=[phoneRow(text('查看会话','View conversations'),{action:run(()=>select(host))}),
        phoneRow(text('管理地址与自动选路','Manage addresses and automatic selection'),{action:run(()=>app.advanced(host))})]
      if(host.active)actions.push(phoneRow(text('云中转','Cloud relay'),{action:run(()=>app.settings('cloud-relay'))}))
      if(app.makePrimary&&!host.primary)actions.push(phoneRow(makePrimaryLabel(),{action:run(()=>choosePrimary(host))}))
      const entry=latest?.canRename&&latest.hosts.find(h=>h.id===host.id)
      if(entry)actions.push(phoneRow(text('修改共享主机名','Rename shared computer'),{action:run(()=>renameEntry(latest,'host',entry))}))
      phoneGroup(menu,text('主机管理','Host management'),actions,host.primary?text('主设备 · 优先检查更新和公告','Primary for updates and announcements'):'')
      if(!devicesFirst)deviceGroup()
    }
    phoneGroup(content,text('设备管理','Device management'),[
      phoneRow(text('主机权限','Host access'),{value:roles()[access?.me.role]||text('查看','View'),action:checked(()=>manage(false))}),
      phoneRow(text('可访问的设备','Authorized devices'),{value:access?.devices?access.devices.length+text(' 台',''):text('查看','View'),action:checked(()=>manage(true))})
    ])
    if(app.removeLocal)phoneGroup(content,'',[phoneRow(text('移除这台电脑','Remove this computer'),{
      kind:'is-route-danger',arrow:false,action:checked(()=>{if(app.removeLocal(host))dialog.close()})
    })])
    return true
  }
  function hostDetail(host,error){
    if(!root.DshWorkflow?.detail||!(document.body.classList.contains('phone-portrait')||document.body.classList.contains('pad')))return false
    const content=el('div','phone-host-detail')
    const portrait=document.body.classList.contains('phone-portrait')
    const dialog=root.DshWorkflow.detail(portrait?text('主机详情','Computer details'):host.name,content)
    if(!dialog)return false
    const go=action=>()=>{dialog.close();action()}
    if(portrait)return phoneHostDetail(host,error,content,dialog,go)
    const head=el('div','phone-host-head')
    head.append(glyph('pc'),el('strong','',host.original||host.name))
    if(host.primary)head.append(el('small','',text('主设备 · 优先检查更新和公告','Primary for updates and announcements')))
    if(error)head.append(el('b','hub-error',error),
      el('p','',text('请检查电脑上的 DSH 是否运行。直连时，请确认两端在同一网络，且电脑防火墙允许连接端口。','Check DSH on the computer. For direct access, check the local network and firewall port.')))
    else head.append(el('small','',host.active?app.status():routeSummary(host,app.state)))
    content.append(head)
    const routes=section(content,text('连接方式','Connection methods'))
    const seen=new Set()
    const priority=s=>s.url===app.state.server&&s.token===app.state.token?2:Number(host.entries.includes(s))
    for(const s of [...host.routes].sort((a,b)=>priority(b)-priority(a))){
      let address=''
      try{address=new URL(s.url).host}catch{continue}
      const type=routeType(s)
      if(seen.has(type+address))continue
      seen.add(type+address)
      routes.append(row(s.pairing?.source==='relay'?'cloud':'network',type,address,go(()=>app.advanced(host,s)),
        host.active&&s.url===app.state.server&&s.token===app.state.token?text('当前','Current'):''))
    }
    const manage=section(content,text('管理','Manage'))
    const data=treeKey===active()?.key?tree:null
    const encrypted=data?.hosts?.some(h=>h.id===host.id&&h.encrypted)||host.entries.some(s=>s.treeEncrypted)
    if(encrypted&&!host.entries.some(s=>s.pairing?.source==='relay'&&s.cacheRelayPin)){
      routes.append(el('p','hub-note',text('这台电脑的加密中转需要在本机配对。请连接局域网后重新扫码。','Pair this computer’s encrypted relay on this device. Scan its code on the local network.')))
    }
    const entry=data?.canRename&&data.hosts.find(x=>x.id===host.id)
    if(app.makePrimary&&!host.primary)manage.append(row('pc',makePrimaryLabel(),
      text('优先从这台电脑检查更新和公告','Use this computer first for updates and announcements'),go(()=>choosePrimary(host))))
    if(app.rename)manage.append(row('edit',text('主机改名','Rename computer'),
      text('仅在本机显示','Only on this device'),go(()=>editAlias(host))))
    if(entry)manage.append(row('tree',text('修改共享主机名','Rename shared computer'),
      text('同步到设备树中的其他设备','Sync to other devices in the tree'),go(()=>renameEntry(data,'host',entry))))
    manage.append(row('sync',text('管理地址与自动选路','Manage addresses and automatic selection'),'',go(()=>app.advanced(host))))
    if(host.active)manage.append(row('cloud',text('云中转','Cloud relay'),'',go(()=>app.settings('cloud-relay'))))
    content.append(button(error?text('重新连接','Try again'):text('查看会话','View conversations'),go(()=>select(host)),'hub-primary'))
    return true
  }
  // Keep the original settings controls mounted. They own permission checks,
  // request state and import/renewal flows, even while the summary is visible.
  function advancedPage(name,focus){
    const page=$('settings-page-'+name)
    if(!page||!document.body.classList.contains('phone-portrait'))return
    page.classList.add('phone-route-expanded')
    window.scrollTo(0,0)
    const node=typeof focus==='function'?focus(page):focus&&page.querySelector(focus)
    if(node){
      for(let parent=node.parentElement;parent&&parent!==page;parent=parent.parentElement)
        if(parent.tagName==='DETAILS')parent.open=true
      node.tabIndex=-1
      node.focus({preventScroll:true})
      node.scrollIntoView({block:'center'})
    }
  }
  function leaveAdvanced(){
    if(!document.body.classList.contains('phone-portrait'))return false
    const page=document.querySelector('#view-settings:not(.hidden) .phone-route-expanded:not(.hidden)')
    if(!page)return false
    page.classList.remove('phone-route-expanded')
    window.scrollTo(0,0)
    page.querySelector('.workflow-back')?.focus({preventScroll:true})
    return true
  }
  function showOverview(name){
    if(!app||name!=='servers'&&name!=='cloud-relay')return
    $('settings-page-'+name)?.classList.remove('phone-route-expanded')
    refresh()
    void sync()
  }
  function connectionSections(all){
    if(!document.body.classList.contains('phone-portrait')||!visible('view-settings'))return
    const cloud=visible('settings-page-cloud-relay')
    if(!cloud&&!visible('settings-page-servers'))return
    const entry=app.currentRoute?.(),host=all.find(h=>h.active),data=currentTree()
    const name=cloud?'cloud-relay':'servers',page=$('settings-page-'+name)
    const body=page.querySelector('.workflow-subpage-body')
    if(!body)return
    const context=app.context()
    const wrap=el('div','phone-route-settings phone-route-summary')
    const open=focus=>advancedPage(name,focus)
    const scan=()=>{
      if(!app.scanCamera?.())open('#server-input')
    }
    const header=page.querySelector('.workflow-subpage-head')
    if(!cloud&&header&&!header.querySelector('.phone-route-scan')){
      const code=button('',scan,'phone-route-scan')
      code.append(glyph('scan'))
      code.setAttribute('aria-label',text('扫码连接','Scan code'))
      header.append(code)
    }
    const hostSub=h=>h.original||data?.hosts.find(item=>item.id===h.id&&item.name!==h.name)?.name||routeSummary(h,app.state)
    if(!cloud){
      const current=app.state.token,connected=app.connected?.()
      const route=routeAddress(entry?.url||app.state.server)
      const active=entry?.pairing?.source==='relay'
      const selected=current?host:resumeTarget(app.state,all)
      const resume=()=>{
        if(context.valid()&&!reconnect())open('#server-input')
      }
      phoneGroup(wrap,text('当前电脑','Current computer'),[
        phoneRow(selected?.name||entry?.note||entry?.group||text('选择电脑','Select computer'),{
          sub:selected?hostSub(selected):route?.address,icon:'monitor',kind:'is-route-device',
          value:current?app.status():text('未连接','Disconnected'),status:connected?'good':'other',
          action:selected?()=>hostDetail(selected):current?()=>open('#server-input'):resume
        })
      ])
      if(!current&&all.length>1)phoneGroup(wrap,text('已保存的电脑','Saved computers'),all.map(h=>
        phoneRow(h.name,{icon:'monitor',sub:hostSub(h),value:h.paused?text('已断开','Disconnected'):text('连接','Connect'),
          action:()=>{if(context.valid())void select(h)}})))
      if(current&&route){
        const edit=()=>entry?app.advanced(host,host?entry:undefined):open('#server-input')
        phoneGroup(wrap,routeName(entry),[
          phoneRow(text('连接地址','Address'),{value:route.address,action:edit,arrow:false}),
          phoneRow(text('端口','Port'),{value:route.port,action:edit,arrow:false}),
          phoneRow(text('访问令牌','Access token'),{value:'••••••••',action:()=>{if(context.valid())$('btn-change-token')?.click()}})
        ],text('手动修改前，请核对电脑端「手机连接」页面上的地址。','Before making changes, verify the address on your computer.'))
      }
      phoneGroup(wrap,text('其他方式','Other methods'),[
        phoneRow(text('扫码连接','Scan code'),{icon:'scan',action:scan}),
        phoneRow(text('云中转','Cloud relay'),{icon:'cloud',action:()=>app.settings('cloud-relay'),
          value:active?text('当前','Current'):host?.entries.some(s=>s.pairing?.source==='relay')?text('备用','Backup'):''})
      ])
      const actions=[phoneRow(text('高级连接设置','Advanced settings'),{action:()=>open()})]
      if(current&&entry&&app.pauseConnection)actions.push(phoneRow(text('断开连接','Disconnect'),{
        action:()=>{if(context.valid())app.pauseConnection()},kind:'is-route-danger',arrow:false}))
      else if(!current)actions.push(phoneRow(text('重新连接','Reconnect'),{action:resume}))
      phoneGroup(wrap,'',actions)
    }else{
      const seats=(data?.billing?.services||[]).filter(item=>item.active).flatMap(item=>item.seats||[])
      const rows=all.map(h=>{
        const member=data?.hosts?.some(item=>item.id===h.id)
        const assigned=member&&seats.find(s=>s.host===h.id)
        const value=assigned?(assigned.pending?text('待激活','Pending'):text('已分配','Assigned')):
          member&&data.billing?.known?text('未分配','Unassigned'):text('待核对','Unverified')
        return phoneRow(h.name,{sub:hostSub(h),icon:/laptop|notebook|笔记本/i.test(h.original||h.name)?'laptop':'monitor',
          kind:'is-route-device',value,action:()=>{
            if(!context.valid())return
            if(!member&&!h.active)return hostDetail(h)
            open(panel=>[...panel.querySelectorAll('.tree-allocation .tree-host')].find(r=>r.dataset.hostId===h.id)||
              panel.querySelector('.tree-allocation,.relay-host-panel'))
          }})
      })
      if(!rows.length)rows.push(phoneRow(text('连接电脑','Connect computer'),{icon:'monitor',action:()=>app.settings('servers')}))
      phoneGroup(wrap,text('服务分配','Service assignment'),rows)
      const restore=()=>{
        if(!root.DshSponsor?.applicationUrl)return open('.relay-registration')
        if(root.NativeBackground?.openCloudRelayManagement&&root.DshSponsor.openPortal?.(true))return
        root.open(root.DshSponsor.applicationUrl+'#manage','_blank','noopener,noreferrer')
      }
      phoneGroup(wrap,text('办理与管理','Service management'),[
        phoneRow(text('查看服务与续费','View service and renew'),{action:()=>open()}),
        phoneRow(text('恢复已有订单','Restore an order'),{action:restore})
      ],text('办理凭证用于恢复订单。设备配对与管理权限需要单独恢复。','Order credentials recover purchases. Restore device pairing and permissions separately.'))
      phoneGroup(wrap,'',[phoneRow(text('公网配对','Remote pairing'),{icon:'scan',action:()=>open('#relay-phone-pairing')})])
    }
    // Preserve focus when a background tick has no visible changes.
    const old=body.querySelector('.phone-route-summary')
    const version=JSON.stringify([root.I18N?.lang,host?.key,entry?.id,all.map(h=>[h.key,h.routes.map(r=>r.id)]),wrap.textContent])
    if(old?.renderKey===version&&old.validContext())return
    wrap.renderKey=version
    wrap.validContext=context.valid
    if(old)old.replaceWith(wrap)
    else body.append(wrap)
  }
  function connectionSummary(snapshot,{inspect,settings,doctor}){
    if(!app||!snapshot.connection?.links)return null
    const entry=app.currentRoute?.(),host=active(),address=routeAddress(entry?.url||snapshot.address)
    const context=app.context(),primary=snapshot.connection.primary
    const content=el('div','phone-route-diagnostics')
    phoneGroup(content,snapshot.host,[
      phoneRow(entry?routeName(entry):text('当前连接','Current connection'),{
        icon:entry?.pairing?.source==='relay'?'cloud':'network',sub:address?.detail||snapshot.address,
        value:root.DshNetwork.connectionLabel(primary,root.I18N?.lang==='en'),status:primary==='online'?'good':'other',
        action:()=>{
          if(!context.valid()||!host)return settings()
          root.DshWorkflow.close()
          hostDetail(host)
        }
      })
    ])
    const details=el('details','workflow-technical')
    details.open=true
    details.append(el('summary','',text('连接诊断','Connection diagnostics')))
    const rows=el('div','phone-route-card')
    for(const [key,label] of [
      ['gateway',text('网关','Gateway')],['auth',text('认证','Authentication')],['dsh','DSH'],
      ['mux',text('实时通道 · mux','Realtime · mux')],['host',text('实时通道 · host','Realtime · host')],['sync',text('会话同步','Session sync')]
    ]){
      const link=snapshot.connection.links[key]
      if(!link)continue
      const ok=link.state==='ok'||link.state==='ws'
      const standard=ok&&(key==='auth'?text('已通过','Verified'):key==='dsh'?text('运行中','Running'):
        key==='mux'||key==='host'?text('已连接','Connected'):'')
      const value=standard||root.DshNetwork.linkLabel(link.state,root.I18N?.lang==='en')
      const item=phoneRow(label,{value,action:inspect,arrow:false,status:ok?'good':'other',kind:'phone-link-row'})
      item.title=text('查看详细状态和重新检查','View details and recheck')
      rows.append(item)
    }
    details.append(rows)
    content.append(details)
    const actions=[phoneRow(text('主机与连接','Hosts and connections'),{icon:'settings',action:settings})]
    if(doctor)actions.push(phoneRow(text('AI 排查问题','AI diagnosis'),{icon:'search',action:doctor,sub:text('使用你的 DSH 和模型，只读排查','Read-only checks using your DSH and model')}))
    phoneGroup(content,'',actions)
    return content
  }
  function relaySummary(data){
    const billing=data?.billing
    if(!data||!billing?.known)return text('在外网访问自己的电脑','Access your computers away from home')
    const live=(billing.services||[]).filter(g=>g.active)
    if(!live.length){
      if(billing.hosts?.some(h=>h.linkable))return text('已有资格，可绑定到这棵设备树','Link your existing plan to this tree')
      return text('按需开启外网访问，局域网直连免费','Optional remote access. LAN access is free.')
    }
    const used=live.reduce((n,g)=>n+g.seats.length,0)
    const total=live.reduce((n,g)=>n+(g.maxHosts??billing.maxHosts??3),0)
    return text('已分配 '+used+' / '+total+' 台 · 剩余 '+(total-used)+' 个名额',used+' / '+total+' allocated · '+(total-used)+' free')
  }
  function drawDevices(all){
    const parent=$('device-content'),fragment=document.createDocumentFragment()
    const current=all.find(h=>h.active)
    const data=treeKey&&treeKey===current?.key?tree:null
    const me=data?.devices.find(d=>d.id===data.device)
    const names=roles()
    const outside=new Set(otherComputers(data,all))
    const relay=()=>app.settings('cloud-relay')
    const limited=me?.role==='limited'
    const pcs=section(fragment,text('我的电脑','My computers'))
    if(data&&!limited){
      const summary=el('div','hub-tree-overview'),copy=el('div','hub-copy')
      copy.append(el('b','',data.name||text('我的设备树','My device tree')),
        el('small','',text(data.hosts.length+' 台电脑 · '+data.devices.length+' 台控制设备',data.hosts.length+' computers · '+data.devices.length+' controllers')))
      summary.append(glyph('tree','hub-mark'),copy,
        row('cloud',text('云中转','Cloud relay'),relaySummary(data),relay))
      pcs.parentElement.prepend(summary)
    }
    const more=outside.size?el('div','hub-other'):null
    if(more){
      const heading=el('div','hub-other-title')
      heading.append(el('h2','',text('未加入当前设备树','Outside this tree')),
        button(text('整合电脑','Combine computers'),relay))
      more.append(heading,el('small','',text('这些电脑已保存连接。整合后才能共用中转名额。','Saved separately. Combine them to share relay slots.')))
    }
    const saved=more&&el('div','hub-card')
    for(const h of all){
      const path=routeType(h.entries.find(s=>s.url===app.state.server))
      const status=h.active?app.status()+' · '+path:h.paused?text('已断开','Disconnected'):[linkLabel(app.liveStatus?.(h)),routeSummary(h,app.state)].filter(Boolean).join(' · ')
      const original=h.original!==h.name?h.original:''
      const subtitle=[h.primary&&primaryLabel(),original||status].filter(Boolean).join(' · ')
      const pc=row('pc',h.name,subtitle,()=>hostDetail(h)||select(h),h.active?text('当前','Current'):'')
      pc.dataset.hostDetail=''
      const identity=el('small','portrait-only hub-identity',original||(h.active?path:status))
      pc.querySelector('.hub-copy').append(identity)
      if(h.active)pc.querySelector('.hub-tag').dataset.status=app.status()
      if(original)pc.querySelector('.hub-copy').append(el('small','',status))
      const seat=data?.billing?.services?.filter(g=>g.active).flatMap(g=>g.seats).find(s=>s.host===h.id)
      if(seat&&!outside.has(h))pc.querySelector('.hub-copy').append(el('small','hub-seat',
        seat.pending?text('中转待激活','Relay pending'):text('已分配中转名额','Relay assigned')))
      if(h.active){
        pc.classList.add('hub-current')
        pc.setAttribute('aria-current','true')
      }
      pc.setAttribute('aria-label',[h.name,h.primary&&primaryLabel(),original,h.active&&text('当前电脑','Current computer'),status,
        text('查看会话','View conversations')].filter(Boolean).join(' · '))
      const group=outside.has(h)?saved:pcs
      if(app.rename){
        const wrap=el('div','hub-computer')
        wrap.append(pc,aliasButton(h))
        group.append(wrap)
      }else group.append(pc)
    }
    if(more){more.append(saved);pcs.parentElement.append(more)}
    if(data&&!limited)for(const h of data.hosts){
      if(!app.state.removedLocalHosts?.includes(h.id)&&!all.some(item=>item.id===h.id))pcs.append(row('pc',h.name,
        text('已在设备树中 · 本机暂无可用连接','In this tree · No saved route'),relay))
    }
    if(!all.length)pcs.append(row('pc',text('添加第一台电脑','Add your first computer'),
      app.state.token?text('扫码确认电脑身份，已有连接仍可使用','Scan to identify the computer. Existing connections still work.'):
        text('扫描电脑上的配对码','Scan a pairing code on your computer'),app.add))
    const devices=section(fragment,text('手机与浏览器','Phones and browsers'))
    if(data?.pending){
      const p=data.pending
      devices.append(row('phone',p.name,text('请求加入 · 核对标识 ','Request · Check ID ')+p.device.slice(-6).toUpperCase(),()=>{
        if(confirm(text('同意加入并设为','Allow as ')+names[p.role]+'?'))sync({action:'decidePair',id:p.id,device:p.device,role:p.role,defaultRole:p.role})
      },text('审批','Review')))
    }
    const expanded=new Set(Array.from(parent.querySelectorAll('details[open][data-control]'),item=>item.dataset.control))
    for(const d of data?.devices||[]){
      const self=d.id===data.device
      const conflict=!!d.roleConflict?.length
      const label=item=>root.DshAccountTree.roleLabel(data,item,names)
      const access=d.roleSuspended?text('访问已暂停','Access paused'):label(d)
      const device=row('phone',d.name,(conflict?text('权限冲突 · ','Conflict · '):'')+access,null,self?text('本机','This device'):'')
      if(self||me?.role!=='manager'){devices.append(device);continue}
      const details=el('details','hub-access'),head=el('summary')
      details.dataset.control=d.id
      details.open=conflict||expanded.has(d.id)
      head.append(device);details.append(head)
      const proposed=conflict?d.roleConflict.map(label).join(' / '):''
      if(conflict)details.append(el('p','hub-note',text('不同电脑的选择为 ','Computers requested ')+proposed+
        text('。请核对后选择最终权限。','. Review and select the final access level.')))
      const actions=el('div','hub-actions')
      for(const [role,name] of Object.entries(names)){
        const warning=role==='limited'?text('仅可访问当前电脑。','Only this computer.'):role==='manager'?text('可管理设备和服务。','Can manage devices and services.'):text('可访问所有电脑。','Can access all computers.')
        const description=el('small','portrait-only phone-role-note',warning)
        if(!conflict&&role===d.role&&(role!=='limited'||d.scope===current.id)){
          const selected=el('span','portrait-only phone-current-role',name)
          selected.append(description)
          actions.append(selected)
          continue
        }
        const changeRole=button(name,()=>{
          if(active()?.key!==current.key||tree?.account!==data.account||
              !tree.devices.some(item=>item.id===d.id&&item.roleVersion===d.roleVersion)){refresh();return}
          if(confirm(d.name+' → '+name+' · '+current.name+'\n'+(conflict?proposed+'\n':'')+warning))
            void sync(root.DshAccountTree.roleCommand(data,d,role))
        })
        changeRole.append(description)
        actions.append(changeRole)
      }
      actions.append(button(text('撤销','Revoke'),()=>{
        if(confirm(text('撤销此设备？其他电脑同步后生效。','Revoke access? Other computers apply it after sync.')))void sync({action:'revoke',id:d.id})
      },'hub-link hub-danger'))
      details.append(actions);devices.append(details)
      if(!conflict)head.addEventListener('click',event=>{
        if(!document.body.classList.contains('phone-portrait')||!root.DshWorkflow?.detail)return
        const page=el('div','phone-host-detail phone-access')
        const dialog=root.DshWorkflow.detail(text('手机权限','Device access'),page)
        if(!dialog)return
        event.preventDefault()
        const hero=el('div','phone-host-head')
        hero.append(glyph('phone'),el('strong','',d.name),el('small','',access))
        page.append(hero,el('h3','',text('访问权限','Access level')),actions)
        const allowed=d.roleSuspended?[]:data.hosts.filter(h=>d.role!=='limited'||d.scope===h.id)
        if(allowed.length){
          const hosts=section(page,text('当前可访问','Current access'))
          for(const h of allowed)hosts.append(row('pc',h.name||text('未命名电脑','Unnamed computer')))
        }
        // Preserve the existing confirmation and role checks. A refreshed tree
        // supersedes these controls, even when it arrives from a different host.
        const observer=new MutationObserver(()=>{if(!details.isConnected)dialog.close()})
        observer.observe(parent,{childList:true})
        dialog.addEventListener('close',()=>{
          observer.disconnect()
          if(details.isConnected)details.append(actions)
        },{once:true})
      })
    }
    if(!data)devices.append(row('phone',text('这台设备','This device'),notice||(app.state.token.startsWith('dt1_')?
      text('正在读取权限…','Checking access…'):text('用电脑的个人配对码加入','Scan your computer’s personal QR code')),app.add))
    if(data&&notice)fragment.append(el('p','hub-note',notice))
    const services=section(fragment,text('连接与服务','Connections and services'))
    if(data?.canRename){
      const edit=el('details','hub-access hub-naming'),summary=el('summary')
      summary.append(row('edit',data.name||text('我的设备树','My device tree'),
        text('修改设备树、电脑和控制设备名称','Rename the tree, computers and controllers')))
      edit.append(summary)
      const add=(target,entry,icon,title,subtitle)=>{
        const item=row(icon,title,subtitle,()=>renameEntry(data,target,entry))
        item.dataset.rename=target
        edit.append(item)
      }
      add('tree',{id:data.account,name:data.name},'edit',text('设备树名称','Device tree name'),data.name||text('未命名','Not named'))
      for(const host of data.hosts)add('host',host,'pc',host.name,
        text('共享主机名','Shared computer name')+' · '+host.id.slice(-6))
      for(const d of data.devices)add('device',d,'phone',d.name,
        (d.id===data.device?text('本机','This device'):names[d.role]||names.personal)+' · '+d.id.slice(-6))
      edit.open=!!parent.querySelector('.hub-naming')?.open
      services.append(edit)
    }else if(data?.name)services.append(row('network',data.name,text('设备树','Device tree')))
    const routes=el('details','hub-access hub-routes'),head=el('summary')
    head.append(row('network',text('主机与连接','Hosts and connections'),current?current.name+' · '+routeSummary(current,app.state):text('管理地址与自动选路','Manage addresses and automatic selection')))
    if(current)head.firstElementChild.dataset.transport=routeType(current.routes.find(s=>s.url===app.state.server&&s.token===app.state.token))
    routes.append(head)
    for(const host of all)routes.append(row('pc',host.name,routeSummary(host,app.state),()=>hostDetail(host)||app.advanced(host)))
    const unknown=app.state.servers.length-all.reduce((n,h)=>n+h.routes.length,0)
    routes.append(row('network',text('高级连接设置','Advanced connections'),unknown?
      text(unknown+' 条地址尚未确认所属电脑',unknown+' unassigned addresses'):
      text('管理地址与自动选路','Manage addresses and automatic selection'),()=>app.advanced()))
    routes.open=!!parent.querySelector('.hub-routes')?.open
    services.append(routes)
    if(!data||limited)services.append(row('cloud',text('云中转','Cloud relay'),relaySummary(data),relay))
    if(data){
      const foot=el('div','hub-actions')
      const update=button(text('同步设备','Sync devices'),()=>sync())
      update.prepend(glyph('sync'))
      foot.append(el('small','',data.cloud?text('云同步已开启','Cloud sync on'):text('仅本地同步','Local sync only')),update)
      fragment.append(foot)
    }
    if(app.upgrade&&upgradePlan(app.state,all)){
      const entry=el('div','hub-card hub-upgrade')
      entry.append(row('network',text('整理旧版连接','Organize saved connections'),text('加入我的设备，保留原有地址','Set up your devices and keep existing addresses'),()=>startPlan()))
      fragment.append(entry)
    }
    // Keep the expanded device stable while a periodic refresh completes.
    const key=JSON.stringify([fragment.textContent,current?.key,data?.device,data?.pending?.id,data?.devices.map(d=>[d.id,d.roleVersion]),
      data?.account,data?.hosts.map(h=>[h.id,h.name,h.autoName]),all.map(h=>h.key)])
    if(parent.dataset.render!==key){parent.dataset.render=key;parent.replaceChildren(fragment)}
  }
  function refresh(){
    if(!app)return
    const all=list()
    drawNames(all)
    const keys=new Set(all.map(h=>h.key))
    if(reader&&!keys.has(reader.key))reader.close()
    for(const key of snapshots.keys())if(!keys.has(key)){snapshots.delete(key);positions.delete(key)}
    if(treeKey&&!keys.has(treeKey)){tree=treeKey=null}
    if(visible('view-home')||root.DshTablet?.listVisible?.())drawSwitch(all)
    if(visible('view-devices')&&!planning)drawDevices(all)
    connectionSections(all)
  }
  function view(id){
    if(!app)return
    reader?.close()
    if(planning&&(id!=='view-devices'||!$('tree-upgrade').hidden))leavePlan()
    if(id!=='view-home')++scene
    refresh()
    if(id==='view-devices')void sync()
  }
  function pairState(title,subtitle,retry,code,proposal){
    const status=$('pair-progress')
    status.hidden=!pairing
    status.replaceChildren()
    if(pairing){
      const first=!app.state.token&&!app.state.servers.length&&!pairing.join
      const portrait=document.body.classList.contains('phone-portrait')
      const cancel=()=>{pairing=null;pairState();refresh()}
      const art=el('div','portrait-only phone-pair-art')
      art.append(glyph('mobile'),glyph('network'),glyph('monitor'))
      const heading=el('div','portrait-only phone-pair-title',pairing.join?text('添加电脑','Add computer'):
        app.state.token?text('配对电脑','Pair computer'):text('首次配对','First pairing'))
      status.append(heading,art)
      if(first&&portrait){
        const back=button('',cancel,'phone-pair-back')
        back.setAttribute('aria-label',text('返回','Back'))
        back.append(glyph('next'))
        status.prepend(back)
        if(code)subtitle=text('核对两端的六位标识。完全一致时，\n在电脑上允许这部手机加入。','Compare the six characters on both devices. Only approve this phone if they match.')
      }
      status.append(el('h1','',title),el('p','',subtitle))
      if(code){
        const info=el('div','phone-pair-info')
        if(portrait)code=code.replace(/^([A-Z0-9]{3})([A-Z0-9]{3})$/,'$1 $2')
        const identity=el('div','phone-pair-code')
        identity.append(el('span','portrait-only',text('核对标识','Verify ID')),el('code','hub-pair-id',code))
        const phone=el('div','portrait-only phone-pair-device')
        phone.append(el('span','',pairing.join?text('管理手机','Managing phone'):text('这部手机','This phone')),el('span','',app.name()))
        info.append(identity)
        if(first){
          const computer=el('div','portrait-only phone-pair-device')
          computer.append(el('span','',text('电脑','Computer')),el('span','',proposal?.computer||text('请在电脑上核对','Check on computer')))
          info.append(computer)
        }
        info.append(phone)
        status.append(info)
        if(first&&(proposal?.firstManager||!proposal?.role)){
          const note=phoneRow(text('管理设备','Manager'),{
            icon:'shield',sub:text('首部控制手机可以添加和移除设备。','The first controller can add and remove devices.')
          })
          note.classList.add('portrait-only','phone-pair-role')
          status.append(note)
        }
        if(pairing.join&&pairing.current){
          const members=section(status,text('加入后','After pairing'))
          members.parentElement.classList.add('portrait-only')
          members.append(row('pc',pairing.current,'',null,text('已添加','Added')),
            row('pc',text('新电脑','New computer'),'',null,text('待确认','Pending')))
        }
      }
      if(retry)status.append(button(text('重试','Retry'),retry,'hub-primary'))
      status.append(button(first&&portrait?text('取消','Cancel'):text('返回','Back'),cancel))
      if(first&&!retry&&(code||pairing.failed))status.append(button(text('重新扫码','Scan again'),()=>{cancel();app.add()},'portrait-only phone-pair-again'))
    }
    $('first-pair').classList.toggle('hub-pairing',!!pairing)
    app.first()
  }
  function sessions(ok){
    if(!app)return
    if(pairing?.connection?.valid()||(pairing?.target&&pairing.target===active()?.key)){
      if(ok){
        const upgraded=pairing.upgrade
        pairing=null;pairState()
        app.success()
        treeKey=null
        if(upgraded)app.show('view-devices')
      }else pairState(text('已授权，暂时读不到会话','Authorized, but sessions are unavailable'),
        text('连接已保存。请检查电脑上的 DSH，然后直接重试。','Your connection is saved. Check DSH on the computer and retry.'),retrySessions)
    }
    if(ok){
      capture()
      if(app.state.token.startsWith('dt1_')&&treeKey!==active()?.key)void sync()
    }
  }
  function paired(){
    if(!app||!app.state.token)return false
    // An older QR can learn its host ID while the first session list is loading.
    pairing={connection:app.context(),target:active()?.key}
    overview=false
    app.show('view-home')
    retrySessions()
    return true
  }
  function retrySessions(){
    pairState(text('正在读取会话','Loading conversations'),text('正在检查电脑上的 DSH…','Checking DSH on the computer…'))
    app.connect()
  }
  async function scan(raw,external=false,upgrade){
    if(upgrade){
      if(upgrade!==planning)return true
      let parsed
      try{parsed=root.DshAccountTree.personalCode(raw)}catch{}
      if(!parsed||!upgradePlan(app.state,list())){
        app.warn(text('请更新电脑插件，扫描「连接手机」中的个人配对码。','Update the computer plugin and scan its personal pairing code.'))
        return true
      }
      if(upgrade.selected&&parsed.host!==upgrade.selected){
        app.warn(text('二维码来自另一台电脑，请核对选择。','This code belongs to another computer. Check your selection.'))
        return true
      }
    }
    let u
    try{u=new URL(raw)}catch{return false}
    if(u.protocol!=='dshremote:'||u.host!=='pair')return false
    if(!u.searchParams.has('device'))return false
    let code
    try{code=root.DshAccountTree.personalCode(raw)}catch{app.warn(text('配对码无效','Invalid pairing code'));return true}
    if(external&&!confirm(text('连接你刚刚扫码的个人电脑？','Connect the personal computer you just scanned?')+'\n'+code.bases[0]))return true
    const previous=active()
    const ctx=app.context()
    const task={upgrade:!!upgrade};pairing=task;overview=false
    // A rapid second scan can otherwise show the previous connection's success over a conflict.
    if($('toast')?.classList.contains('ok'))$('toast').classList.add('hidden')
    app.show('view-home')
    pairState(text('正在连接电脑','Connecting'),text('正在核对配对码…','Verifying pairing code…'))
    const valid=()=>pairing===task&&ctx.valid()
    try{
      if(previous&&previous.id!==code.host&&app.state.token.startsWith('dt1_')&&treeKey!==previous.key){
        await sync()
        if(!valid())throw Error('CANCELLED')
      }
      const mode=pairMode(app.state,previous&&treeKey===previous.key?tree:null,code.host)
      if(mode==='separate'&&!confirm(text('要加入已有设备树，请先用管理手机连上原电脑。继续单独配对可能创建另一份设备树，确定继续？','To add to your device tree, connect to the original computer as a manager. Pair separately and possibly create another tree?'))){
        pairing=null;pairState();app.show('view-devices')
        return true
      }
      const join=mode==='join'
      task.join=join
      task.current=previous?.name
      const result=await root.DshAccountTree.enroll(code,{
        name:app.name(),valid,join,account:join?tree.account:undefined,
        update:(id,proposal)=>{
          if(!valid())return
          const key=JSON.stringify([id,proposal])
          if(task.waiting===key)return
          task.waiting=key
          pairState(text('请在电脑上确认','Confirm on your computer'),text('核对两端的设备标识，一致后允许连接。','Allow the connection if both devices show the same ID.'),null,id,proposal)
        },
        approve:async(request,name)=>{
          if(!valid()||!confirm(text('将这台电脑加入我的设备？它将能管理所有设备和已购服务。','Add this computer? It will be able to manage all devices and services.')+'\n'+name))throw Error('DENIED')
          pairState(text('正在添加电脑','Adding computer'),name)
          return (await root.DshAccountTree.control(ctx,{action:'approveHost',request},{host:previous.id})).response
        }
      })
      if(!valid())return true
      if(!app.apply(result.url,{computer:result.name,computerAuto:result.computerAuto,personal:true}))throw Error('INVALID_TREE')
      task.target=active()?.key
      retrySessions()
    }catch(error){
      if(pairing===task){
        task.failed=true
        const message=error.message==='DENIED'?text('未获授权','Not authorized'):error.message==='EXPIRED'?text('配对码已过期','Pairing code expired'):
          error.message==='DEVICE_REVOKED'?text('这台设备已被撤销','Device revoked'):text('未能连接电脑','Could not connect')
        if(error.message==='ACCOUNT_MISMATCH'){
          pairState(text('这台电脑已有另一份设备树','This computer belongs to another device tree'),
            text('两边均已保留。请在要迁入的单台电脑打开「我的设备 → 备份与迁移」，完成后重新扫码。','Both trees are unchanged. Open My devices → Backup and transfer on the standalone PC, then scan again.'))
        }else if(error.message==='ALREADY_LINKED'){
          pairState(text('这台电脑已加入设备树','Computer already linked'),
            text('请在「设备」中切换到原电脑并同步，无需重复添加。','Switch to the original computer in Devices and sync instead of adding it again.'))
        }else pairState(message,text('请确认连接同一网络，并在电脑上重新显示配对码。','Check the local network and display a fresh QR code on the computer.'))
      }
    }
    return true
  }
  function mount(options){
    app=options
    $('hub-add').onclick=app.add
    if(app.upgrade&&!app.upgrade.seen()){
      app.upgrade.mark()
      if(visible('view-home'))startPlan(true)
    }
    root.addEventListener('resize',refresh)
    setInterval(()=>{if(!document.hidden&&visible('view-devices')&&!pairing)void sync()},6000)
    refresh()
  }
  function workspacesReady(){
    const target=restoreFilter
    restoreFilter=null
    if(target&&target.key===active()?.key)app.state.workspaceFilter=target.filter
  }
  root.DshDeviceHub={hosts,hostNumbers,hostAliases,setHostAlias,primaryId,setPrimary,compactSwitch,summary,routeType,routeSummary,relaySummary,upgradePlan,upgradeSelection,resumeRoute,verified,pairMode,planning:()=>!!planning,
    select,selectInPlace:host=>select(host,null,false,true),openCachedRow,backOffline,clear,forget,mount,view,opened,capture,background,refresh,drawNames,sessions,scan,installTree,paired,workspacesReady,companions,otherComputers,
    routeAddress,accessFor,showOverview,advancedPage,leaveAdvanced,connectionSummary,forgetScope,
    routeChoices,resumeTarget,connectionChange,reconnect,
    filterChanged:()=>{restoreFilter=null},pairing:()=>!!pairing}
})(typeof window==='undefined'?globalThis:window)
