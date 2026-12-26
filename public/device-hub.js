// One host can have several routes. A cached preview never changes the
// active credential, and never opens a conversation before a fresh list.
;(function(root){
  'use strict'
  const text=(zh,en)=>root.I18N?.lang==='en'?en:zh
  const $=id=>document.getElementById(id)
  const roles=()=>({manager:text('管理设备','Manager'),personal:text('普通设备','Personal'),limited:text('受限设备','Limited')})
  // A saved address group is a routing preference, never proof of a computer.
  // Keep all routes for display, but never pool credentials for selection or previews.
  function hosts(state,scope){
    const index=new Map()
    const matches=s=>s.url===state.server&&s.token===state.token
    const current=state.servers.find(s=>s.group===state.activeGroup&&matches(s))||state.servers.find(matches)
    for(const s of state.servers){
      const id=s.pairing?.id||s.treeHost||s.connectedTreeHost
      if(!id||!s.url||!s.token)continue
      if(!index.has(id))index.set(id,[])
      index.get(id).push(s)
    }
    const used=new Set(),all=[]
    for(const [id,routes] of index){
      const active=routes.includes(current)
      const chosen=active?current:routes.find(s=>s.token.startsWith('dt1_'))||routes[0]
      const entries=routes.filter(s=>s.token===chosen.token)
      const computer=entries.find(s=>s.computer?.trim())?.computer?.trim()
      const local=entries.find(s=>s.pairing?.localName)?.pairing.localName
      const group=entries.find(s=>s.group&&s.group!=='默认'&&!/^PC [a-f0-9]{6}(-\d+)?$/.test(s.group))?.group
      const title=computer||group||local?.replace(/\.local$/i,'')||text('未命名电脑','Unnamed computer')
      let name=title
      for(let i=2;used.has(name);i++)name=title+' ('+i+')'
      used.add(name)
      all.push({key:scope(id,chosen.token),id,name,routes,entries,active})
    }
    return all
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
        if(group)sections[group].push({host,id,title:row.title,time:opened.get(id)||0})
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
    pc:'M3 4h18v13H3z M8 21h8m-4-4v4',
    phone:'M7 2h10v20H7z M11 18h2',
    network:'M2 8q10-9 20 0M5 12q7-6 14 0M8 16q4-3 8 0M12 20h.01',
    cloud:'M7 18a5 5 0 1 1 0-10 6 6 0 0 1 11 2 4 4 0 0 1 0 8z',
    chat:'M4 4h16v13h-9l-6 4v-4H4zM8 9h8m-8 4h5'
  }
  function row(icon,title,description,fn,end){
    const node=fn?button('',fn,'hub-row'):el('div','hub-row')
    const mark=el('span','hub-mark')
    mark.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+icons[icon]+'"/></svg>'
    const copy=el('span','hub-copy')
    copy.append(el('b','',title))
    if(description)copy.append(el('small','',description))
    node.append(mark,copy)
    if(end)node.append(el('span','hub-tag',end))
    if(fn)node.append(el('span','hub-arrow','›'))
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
  const visible=id=>!$(id).classList.contains('hidden')
  function remember(){
    const h=active()
    if(h&&!overview&&visible('view-home'))positions.set(h.key,{top:window.scrollY,filter:app.state.workspaceFilter})
  }
  function clear(){
    snapshots.clear()
    positions.clear()
  }
  function forget(entry){
    if(!app)return
    const host=list().find(h=>h.entries.includes(entry))
    if(!host||host.entries.length>1)return
    snapshots.delete(host.key)
    positions.delete(host.key)
    app.forget(host.key)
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
      pending:[...state.approvals,...state.questions].map(x=>x.sessionId)})
    refresh()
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
  async function select(host,id){
    const turn=++scene
    host=list().find(h=>h.key===host.key)
    if(!host)return
    const current=active()
    if(current?.key!==host.key)remember()
    if(current?.key!==host.key&&!await app.select(host,()=>scene===turn)){
      if(scene===turn)app.warn(text('电脑暂时不可用，已保留原连接。','Computer unavailable. Your connection is unchanged.'))
      return
    }
    if(scene!==turn||active()?.key!==host.key)return
    overview=false
    app.show('view-home')
    if(current?.key!==host.key||positions.has(host.key))restore(host)
    if(!id){
      if(current?.key!==host.key)void app.refresh()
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
  function drawSwitch(all){
    const strip=$('host-switch'),current=all.find(h=>h.active)
    const multi=all.length>1&&!!current
    if(!multi)overview=false
    strip.hidden=!multi
    const home=$('view-home'),panel=$('host-overview')
    home.classList.toggle('hub-overview',overview)
    panel.hidden=!overview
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
      return {h,title:h.name+(n?' · '+n:'')}
    })
    const compact=all.length>3||choices.some(c=>c.title.length>10)||
      (strip.clientWidth||innerWidth)<(choices.length+1)*86
    const signature=JSON.stringify([compact,overview,label,choices.map(c=>[c.h.key,c.h.active,c.title])])
    if(strip.dataset.render!==signature){
      strip.dataset.render=signature
      const tab=(label,on,fn)=>{
        const b=button(label,fn,'hub-tab')
        b.setAttribute('aria-pressed',String(on))
        return b
      }
      strip.replaceChildren(tab(label,overview,chooseOverview))
      if(compact){
        const menu=el('select','hub-menu')
        menu.setAttribute('aria-label',text('切换电脑','Switch computer'))
        menu.add(new Option(text('选择电脑','Choose computer'),''))
        choices.forEach(({h,title},i)=>menu.add(new Option(title,String(i),false,!overview&&h.active)))
        menu.onchange=()=>{if(menu.value)void select(choices[Number(menu.value)].h);strip.dataset.render=''}
        strip.append(menu)
      }else for(const {h,title} of choices)strip.append(tab(title,!overview&&h.active,()=>select(h)))
    }
    if(!overview)return
    const sections=summary(all,snapshots)
    const names={pending:text('待处理','Needs attention'),running:text('进行中','Running'),pinned:text('置顶','Pinned'),recent:text('最近打开','Recently opened')}
    const fragment=document.createDocumentFragment()
    fragment.append(el('p','hub-note',text('其他电脑显示上次同步的内容，打开时会重新核对。','Other computers show their last snapshot. Opening rechecks the conversation.')))
    for(const [key,entries] of Object.entries(sections)){
      if(!entries.length)continue
      const card=section(fragment,names[key]+' · '+entries.length)
      for(const {host,id,title} of entries)card.append(row('chat',title,host.name,()=>select(host,id)))
    }
    if(!fragment.querySelector('section'))fragment.append(el('p','hub-empty',text('还没有待处理或最近打开的会话。','No pending or recently opened conversations.')))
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
      }catch{
        if(ctx.valid()&&syncing===task){
          notice=text('设备同步未完成，请稍后重试。','Device sync failed. Try again.')
          refresh()
        }
      }finally{if(syncing===task)syncing=null}
    })()
    return task.promise
  }
  function drawDevices(all){
    const parent=$('device-content'),fragment=document.createDocumentFragment()
    const current=all.find(h=>h.active)
    const data=treeKey&&treeKey===current?.key?tree:null
    const me=data?.devices.find(d=>d.id===data.device)
    const names=roles()
    const pcs=section(fragment,text('我的电脑','My computers'))
    for(const h of all){
      const path=routeType(h.entries.find(s=>s.url===app.state.server))
      const info=h.active?app.status()+' · '+path:text('查看会话','View conversations')
      pcs.append(row('pc',h.name,info,()=>select(h),h.active?text('当前','Current'):''))
    }
    if(!all.length)pcs.append(row('pc',text('添加第一台电脑','Add your first computer'),
      app.state.token?text('扫码确认电脑身份，已有连接仍可使用','Scan to identify the computer. Existing connections still work.'):
        text('扫描电脑上的配对码','Scan a pairing code on your computer'),app.add))
    const devices=section(fragment,text('手机与浏览器','Phones and browsers'))
    if(data?.pending){
      const p=data.pending
      devices.append(row('phone',p.name,text('请求加入 · 核对标识 ','Request · Check ID ')+p.device.slice(-6).toUpperCase(),()=>{
        if(confirm(text('同意加入并设为','Allow as ')+names[p.role]+'?'))sync({action:'decidePair',id:p.id,device:p.device,role:p.role})
      },text('审批','Review')))
    }
    for(const d of data?.devices||[]){
      const self=d.id===data.device
      const device=row('phone',d.name,names[d.role]||names.personal,null,self?text('本机','This device'):'')
      if(self||me?.role!=='manager'){devices.append(device);continue}
      const details=el('details','hub-access'),head=el('summary')
      head.append(device);details.append(head)
      const actions=el('div','hub-actions')
      for(const [role,name] of Object.entries(names)){
        if(role===d.role)continue
        actions.append(button(name,()=>{
          const warning=role==='limited'?text('仅可访问当前电脑。','Only this computer.'):role==='manager'?text('可管理设备和服务。','Can manage devices and services.'):''
          if(confirm(d.name+' → '+name+' · '+current.name+'\n'+warning))void sync({action:'setRole',id:d.id,role})
        }))
      }
      actions.append(button(text('撤销','Revoke'),()=>{
        if(confirm(text('撤销此设备？其他电脑同步后生效。','Revoke access? Other computers apply it after sync.')))void sync({action:'revoke',id:d.id})
      },'hub-link hub-danger'))
      details.append(actions);devices.append(details)
    }
    if(!data)devices.append(row('phone',text('这台设备','This device'),notice||(app.state.token.startsWith('dt1_')?
      text('正在读取权限…','Checking access…'):text('用电脑的个人配对码加入','Scan your computer’s personal QR code')),app.add))
    if(data&&notice)fragment.append(el('p','hub-note',notice))
    const services=section(fragment,text('服务与管理','Services and settings'))
    const routes=el('details','hub-access hub-routes'),head=el('summary')
    head.append(row('network',text('连接方式','Connections'),text('查看各台电脑的连接方式','View connections by computer')))
    routes.append(head)
    for(const host of all)routes.append(row('pc',host.name,routeSummary(host,app.state)))
    const unknown=app.state.servers.length-all.reduce((n,h)=>n+h.routes.length,0)
    routes.append(row('network',text('高级连接设置','Advanced connections'),unknown?
      text(unknown+' 条地址尚未确认所属电脑',unknown+' unassigned addresses'):
      text('管理地址与自动选路','Manage addresses and automatic selection'),app.advanced))
    routes.open=!!parent.querySelector('.hub-routes')?.open
    services.append(routes)
    services.append(row('cloud',text('云中转','Cloud relay'),text('外网访问与服务分配','Remote access and service allocation'),()=>app.settings('cloud-relay')))
    if(data){
      const foot=el('div','hub-actions')
      foot.append(el('small','',data.cloud?text('云同步已开启','Cloud sync on'):text('仅本地同步','Local sync only')),button(text('同步设备','Sync devices'),()=>sync()))
      fragment.append(foot)
    }
    // Keep the expanded device stable while a periodic refresh completes.
    const key=JSON.stringify([fragment.textContent,current?.key,data?.device,data?.pending?.id,data?.devices.map(d=>d.id),all.map(h=>h.key)])
    if(parent.dataset.render!==key){parent.dataset.render=key;parent.replaceChildren(fragment)}
  }
  function refresh(){
    if(!app)return
    const all=list()
    const keys=new Set(all.map(h=>h.key))
    for(const key of snapshots.keys())if(!keys.has(key)){snapshots.delete(key);positions.delete(key)}
    if(treeKey&&!keys.has(treeKey)){tree=treeKey=null}
    if(visible('view-home'))drawSwitch(all)
    if(visible('view-devices'))drawDevices(all)
  }
  function view(id){
    if(!app)return
    if(id!=='view-home')++scene
    refresh()
    if(id==='view-devices')void sync()
  }
  function pairState(title,subtitle,retry){
    const status=$('pair-progress')
    status.hidden=!pairing
    status.replaceChildren()
    if(pairing){
      status.append(el('h1','',title),el('p','',subtitle))
      if(retry)status.append(button(text('重试','Retry'),retry,'hub-primary'))
      status.append(button(text('返回','Back'),()=>{pairing=null;pairState();refresh()}))
    }
    $('first-pair').classList.toggle('hub-pairing',!!pairing)
    app.first()
  }
  function sessions(ok){
    if(!app)return
    if(pairing?.connection?.valid()||(pairing?.target&&pairing.target===active()?.key)){
      if(ok){
        pairing=null;pairState()
        app.success()
        treeKey=null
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
  async function scan(raw,external=false){
    let u
    try{u=new URL(raw)}catch{return false}
    if(u.protocol!=='dshremote:'||u.host!=='pair')return false
    if(!u.searchParams.has('device'))return false
    let code
    try{code=root.DshAccountTree.personalCode(raw)}catch{app.warn(text('配对码无效','Invalid pairing code'));return true}
    if(external&&!confirm(text('连接你刚刚扫码的个人电脑？','Connect the personal computer you just scanned?')+'\n'+code.bases[0]))return true
    const previous=active()
    const ctx=app.context()
    const task={};pairing=task;overview=false
    app.show('view-home')
    pairState(text('正在连接电脑','Connecting'),text('正在核对配对码…','Verifying pairing code…'))
    const valid=()=>pairing===task&&ctx.valid()
    try{
      if(previous&&previous.id!==code.host&&app.state.token.startsWith('dt1_')&&treeKey!==previous.key){
        await sync()
        if(!valid())throw Error('CANCELLED')
        if(treeKey!==previous.key&&!confirm(text('当前电脑无法同步。继续将单独配对，可能会创建新的个人身份。','Current computer unavailable. Pair separately and possibly create a separate identity?')))throw Error('DENIED')
      }
      const join=!!previous&&treeKey===previous.key&&tree?.devices.some(d=>d.id===tree.device&&d.role==='manager')&&
        !tree.hosts.some(h=>h.id===code.host)
      const result=await root.DshAccountTree.enroll(code,{
        name:app.name(),valid,join,
        update:id=>pairState(text('请在电脑上确认','Confirm on your computer'),text('核对设备标识 · ','Check device ID · ')+id),
        approve:async(request,name)=>{
          if(!valid()||!confirm(text('将这台电脑加入我的设备？它将能管理所有设备和已购服务。','Add this computer? It will be able to manage all devices and services.')+'\n'+name))throw Error('DENIED')
          pairState(text('正在添加电脑','Adding computer'),name)
          return (await root.DshAccountTree.control(ctx,{action:'approveHost',request},{host:previous.id})).response
        }
      })
      if(!valid())return true
      if(!app.apply(result.url,{computer:result.name,personal:true}))throw Error('INVALID_TREE')
      task.target=active()?.key
      retrySessions()
    }catch(error){
      if(pairing===task){
        const message=error.message==='DENIED'?text('未获授权','Not authorized'):error.message==='EXPIRED'?text('配对码已过期','Pairing code expired'):
          error.message==='DEVICE_REVOKED'?text('这台设备已被撤销','Device revoked'):text('未能连接电脑','Could not connect')
        pairState(message,text('请确认连接同一网络，并在电脑上重新显示配对码。','Check the local network and display a fresh QR code on the computer.'))
      }
    }
    return true
  }
  function mount(options){
    app=options
    $('hub-add').onclick=app.add
    root.addEventListener('resize',refresh)
    setInterval(()=>{if(!document.hidden&&visible('view-devices')&&!pairing)void sync()},6000)
    refresh()
  }
  function workspacesReady(){
    const target=restoreFilter
    restoreFilter=null
    if(target&&target.key===active()?.key)app.state.workspaceFilter=target.filter
  }
  root.DshDeviceHub={hosts,summary,routeSummary,select,clear,forget,mount,view,opened,capture,refresh,sessions,scan,installTree,paired,workspacesReady,
    filterChanged:()=>{restoreFilter=null},pairing:()=>!!pairing}
})(typeof window==='undefined'?globalThis:window)
