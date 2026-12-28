/* The only long-lived controller credential is a non-exportable signing key.
 * Host private keys, purchase credentials and pairing codes don't enter the address book. */
;(function(root){
  'use strict'
  const enc=new TextEncoder(),dec=new TextDecoder()
  function b64(data){
    let raw=''
    const bytes=new Uint8Array(data)
    for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
    return btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
  }
  const bytes=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))
  const join=(...parts)=>{
    const result=new Uint8Array(parts.reduce((s,v)=>s+v.length,0))
    let at=0
    for(const v of parts){result.set(v,at);at+=v.length}
    return result
  }
  async function identity(create){
    if(!root.crypto?.subtle||!root.indexedDB)throw Error('SECURE_CONTEXT')
    const wait=request=>new Promise((resolve,reject)=>{
      request.onsuccess=()=>resolve(request.result)
      request.onerror=()=>reject(Error('KEY_STORAGE'))
    })
    const request=indexedDB.open('dsh-owner-v1',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('signing')
    const db=await wait(request)
    try{
      const read=()=>wait(db.transaction('signing').objectStore('signing').get('controller'))
      let key=await read()
      if(!key&&create){
        key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
        try{await wait(db.transaction('signing','readwrite').objectStore('signing').add(key,'controller'))}
        catch{key=await read()}
      }
      return key
    }finally{db.close()}
  }
  async function signed(post,key,input,expected){
    const sc=crypto.subtle
    const c=await post({action:'challenge'})
    if(expected&&(c.host!==expected.host||expected.pin&&c.pub!==expected.pin))throw Error('HOST_CHANGED')
    const p=await sc.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits'])
    const pub=b64(await sc.exportKey('spki',key.publicKey))
    const session=b64(await sc.exportKey('raw',p.publicKey))
    const peer=await sc.importKey('raw',bytes(c.pub),{name:'ECDH',namedCurve:'P-256'},false,[])
    const shared=await sc.deriveBits({name:'ECDH',public:peer},p.privateKey,256)
    const k=await sc.importKey('raw',shared,'HKDF',false,['deriveKey'])
    const aes=await sc.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode(c.nonce),info:enc.encode('tree-session-v1')},
      k,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const cipher=new Uint8Array(await sc.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('request:'+c.nonce)},
      aes,enc.encode(JSON.stringify(input))))
    const body=b64(join(iv,cipher.slice(-16),cipher.slice(0,-16)))
    const msg=enc.encode(JSON.stringify(['tree-v1',c.host,c.nonce,session,body]))
    const signature=b64(await sc.sign({name:'ECDSA',hash:'SHA-256'},key.privateKey,msg))
    const reply=await post({action:'signed',pub,session,nonce:c.nonce,body,signature})
    const raw=bytes(reply.body)
    const value=await sc.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:enc.encode('reply:'+c.nonce)},
      aes,join(raw.slice(28),raw.slice(12,28)))
    const result=JSON.parse(dec.decode(value))
    if(result.host!==c.host)throw Error('HOST_CHANGED')
    return result
  }
  async function api(url,input,headers={},credentials='omit',timeout=30000){
    const cancel=new AbortController(),timer=setTimeout(()=>cancel.abort(),timeout)
    try{
      const response=await fetch(url,{method:'POST',cache:'no-store',redirect:'error',credentials,
        signal:cancel.signal,headers:{...headers,'content-type':'application/json'},body:JSON.stringify(input)})
      if(response.status===404||response.status===405)throw Error('OLD_HOST')
      const result=await response.json()
      if(!response.ok)throw Error(result.error||'UNAVAILABLE')
      return result
    }finally{clearTimeout(timer)}
  }
  // Only try LAN addresses encoded by the desktop. A QR challenge is
  // pinned before sending the encrypted ticket or the controller identity.
  function personalCode(raw){
    const u=new URL(raw),q=u.searchParams
    const host=q.get('hostId'),pin=q.get('pin'),pairId=q.get('device'),ticket=q.get('ticket')
    if(u.protocol!=='dshremote:'||u.host!=='pair'||u.username||u.password||u.hash||u.href.length>4096||
      !/^[a-f0-9]{32}$/.test(host)||!/^[\w-]{87}$/.test(pin)||!/^[\w-]{22}$/.test(pairId)||
      !/^[\w-]{43}$/.test(ticket)||q.has('token')||q.has('secure'))throw Error('INVALID_QR')
    const bases=[...new Set(q.getAll('server'))]
    if(!bases.length||bases.length>64||bases.some(base=>{
      const url=new URL(base)
      return base!==url.origin||url.protocol!=='http:'||!/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname)||
        !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
    }))throw Error('INVALID_QR')
    return {host,pin,pairId,ticket,bases,q}
  }
  async function control(ctx,input,expected){
    const key=await identity(false)
    if(!key)throw Error('OWNER_REQUIRED')
    const post=body=>{
      if(!ctx.valid())throw Error('HOST_CHANGED')
      return api(ctx.endpoint,body,ctx.headers,'omit',8000)
    }
    const result=await signed(post,key,input,expected)
    if(!ctx.valid())throw Error('HOST_CHANGED')
    return result
  }
  async function enroll(code,{valid,name,update,join,account,approve}){
    const {bases,pairId,ticket,host,q}=code
    const key=await identity(true)
    let base,response
    const post=async input=>{
      if(!valid())throw Error('CANCELLED')
      const send=origin=>api(origin+'/device-tree/pair',{pairId,...input},{},'omit',4200)
      if(base)return send(base)
      // Bound concurrent probes even on desktops with dozens of adapters.
      let error
      for(let i=0;i<bases.length&&valid();i+=4){
        try{
          const found=await Promise.any(bases.slice(i,i+4).map(async origin=>{
            const c=await send(origin)
            if(c.host!==host||c.pub!==code.pin)throw Error('HOST_CHANGED')
            return {origin,c}
          }))
          base=found.origin
          return found.c
        }catch(e){error=e.errors?.[0]}
      }
      throw error||Error('UNAVAILABLE')
    }
    const end=Date.now()+120000
    while(valid()&&Date.now()<end){
      const result=await signed(post,key,{action:'pair',ticket,name,join,account,response},code)
      if(!valid())throw Error('CANCELLED')
      if(result.status==='denied')throw Error('DENIED')
      if(result.token){
        if(!/^dt1_[a-f0-9]{32}\.[\w-]{43}$/.test(result.token)||result.token.slice(4,36)!==result.device)throw Error('INVALID_TREE')
        const out=new URLSearchParams({hostId:host,token:result.token,server:base})
        for(const k of ['localName','exclude','relay','relaySetup','pairSession'])
          for(const v of q.getAll(k))out.append(k,v)
        return {url:'dshremote://pair?'+out,name:result.computer,computerAuto:result.computerAuto,role:result.role}
      }
      if(result.status==='joining'){
        if(!join||response||!result.request?.startsWith('dtr1.'))throw Error('INVALID_TREE')
        const request=JSON.parse(dec.decode(bytes(result.request.slice(5))))
        if(request.host?.id!==host)throw Error('HOST_CHANGED')
        response=await approve(result.request,request.host.name)
        continue
      }
      update(result.device.slice(-6).toUpperCase())
      await new Promise(resolve=>setTimeout(resolve,1350))
    }
    throw Error('EXPIRED')
  }
  // Only ferry ciphertext between hosts. Never attach the current host's authorization.
  async function exchange(tree,valid,commit){
    const peers=tree.hosts.filter(h=>h.id!==tree.host)
    let cursor=0
    const packets=[]
    async function worker(){
      while(valid()&&cursor<peers.length){
        const host=peers[cursor++]
        for(const base of host.urls){
          if(!valid())return
          try{
            const u=new URL(base)
            if(!['https:','http:'].includes(u.protocol)||u.origin!==base)continue
            if(host.encrypted&&u.protocol==='https:')continue
            const data=await api(base+'/device-tree/exchange',{blob:tree.blob},{},'omit',3500)
            if(typeof data.blob==='string'&&data.blob.length<=196608){
              packets.push(data.blob)
              break
            }
          }catch{}
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(4,peers.length)},worker))
    for(const blob of packets)if(valid())try{await commit(blob)}catch{}
  }
  function mergeRoutes(state,tree,newId){
    if(!tree.device)return false
    let changed=false
    const mine=tree.devices?.find(d=>d.id===tree.device)
    if(mine?.role==='limited'){
      // Never retain automatically imported previews after a scope reduction.
      const previous=state.servers.length
      state.servers=state.servers.filter(s=>s.treeOwner!==tree.account||s.treeHost===tree.host||
        !s.token?.startsWith('dt1_'+tree.device+'.'))
      return previous!==state.servers.length
    }
    for(const host of tree.hosts){
      if(host.id===tree.host||!/^dt1_[0-9a-f]{32}\.[\w-]{43}$/.test(host.token||''))continue
      const urls=host.urls.filter(url=>{
        try{return new URL(url).origin===url&&/^https?:\/\//.test(url)&&!(host.encrypted&&url.startsWith('https:'))}catch{return false}
      })
      const owns=s=>s.treeOwner===tree.account&&s.treeHost===host.id
      const group=state.servers.find(owns)?.group
      const paired=state.servers.find(s=>!owns(s)&&s.pairing?.id===host.id)
      if(paired&&!group)continue
      let name=group||host.name
      if(!group){
        let n=1
        while(state.groups.includes(name)||Object.hasOwn(Object.prototype,name))name=host.name+' ('+(++n)+')'
      }
      if(!urls.length)continue
      for(const url of urls){
        if(state.servers.some(s=>s.url===url&&!owns(s)))continue
        const old=state.servers.find(s=>owns(s)&&s.url===url)
        if(old&&old.token===host.token)continue
        if(!state.groups.includes(name)){
          state.groups.push(name)
          state.autoSelect[name]=host.auto!==false
        }
        const entry=old||{id:newId(),url,note:'',group:name,treeOwner:tree.account,treeHost:host.id}
        entry.token=host.token
        entry.pairing={id:host.id,source:url.startsWith('https:')?'relay':'manual',excluded:[],localName:''}
        if(!old)state.servers.push(entry)
        if(!state.groupActive[name])state.groupActive[name]=entry.id
        changed=true
      }
      state.servers=state.servers.filter(s=>{
        if(!owns(s)||urls.includes(s.url)||s.url===state.server)return true
        if(state.groupActive[name]===s.id)state.groupActive[name]=state.servers.find(other=>owns(other)&&urls.includes(other.url))?.id
        changed=true
        return false
      })
    }
    return changed
  }
  const errors={
    OWNER_REQUIRED:'此设备尚未获本人授权，普通连接只访问当前电脑。',WRONG_CODE:'验证码错误、已过期或已使用，请在电脑上重新生成。',
    TREE_NOT_READY:'请在电脑的 DSH「设置 → 手机连接 → 我的设备」创建或加入设备树。',SECURE_CONTEXT:'请通过 App、HTTPS 或 localhost 打开设备树。',
    DEVICE_REVOKED:'此控制设备已被撤销。',LOCAL_MANAGEMENT_REQUIRED:'请在电脑本机的管理页办理。',
    OLD_PLAN:'当前主机已有原套餐，请从原申请续费。',QUOTE_CHANGED:'可用期数有变，刷新后请重新确认。',SALES_CLOSED:'已停止新办理与激活。',
    TARGET_OFFLINE_ONLY:'目标电脑已关闭云同步，请先在该机启用云同步。',PURCHASE_PENDING:'上次办理还未结束，请先核单。',PILOT_FULL:'名额已满，请勿购买。',TERM_LIMIT:'单机最多同时保留 3 期。',
    TREE_FULL:'设备树已满，请联系维护者。',INSUFFICIENT_TERMS:'可用期数不足，请取消自动分配，刷新后重新选择。',HOST_ALREADY_CONFIGURED:'目标主机已有服务，请取消自动分配后刷新。',CLOUD_UNAVAILABLE:'暂时无法核单，请稍后重试，不要重复付款。',SERVER_UPDATE_REQUIRED:'中转服务尚未支持自动绑定，请使用原办理入口。',
    USE_PRIMARY:'已有管理电脑，请从主电脑重新加入。',BACKUP_REQUIRED:'本机有变动，请重新备份再迁移。',REVIEW_REQUIRED:'请先重新核对主账户。',INVALID_KIT:'加密备份和恢复密钥不匹配。',
    TREE_DAMAGED:'本机设备树无法读取，已停止写入，请保留原文件。',INVALID_TREE:'请核对设备树请求及有效期。',
    INVALID_WALLET:'原凭证格式不正确。',ACCOUNT_MISMATCH:'设备树不属于此账户，已停止合并。',EXPIRED:'加入请求已过期，请在新电脑重新发起。',
    ORDER_REVIEW:'暂时无法核实此订单，请确认付款账号和备注。',ALREADY_LINKED:'主机已关联，请勿重复添加。',BUSY:'正在同步，请稍后重试。'
  }
  function mount(container,{connection,credentials,local,onImport,selectHost}){
    const panel=document.createElement('section')
    panel.className='account-tree'
    panel.hidden=true
    container.prepend(panel)
    function el(parent,tag,text,cls){
      const node=document.createElement(tag)
      if(text!=null)node.textContent=text
      if(cls)node.className=cls
      parent.append(node)
      return node
    }
    function button(parent,title,click,primary=false){
      const b=el(parent,'button',title,'mini-btn'+(primary?' relay-primary':''))
      b.type='button';b.onclick=click
      return b
    }
    const muted=(p,text)=>el(p,'p',text,'relay-muted')
    let value,previous,context,inFlight=false,ready=false,dead=false,last=0,lastCloud=0,lastSync=0
    let generation=0,dialog,notice='',busySync=false,quantities=new Map()
    function reset(){
      generation++;dialog?.remove();dialog=null;panel.replaceChildren();panel.hidden=true
      ready=false;context=null;value=null;inFlight=false;busySync=false;notice=''
      last=lastCloud=lastSync=0;quantities.clear()
    }
    function modal(title,copy,submit,options={}){
      dialog?.remove()
      const d=dialog=document.createElement('dialog')
      d.className='tree-dialog'
      el(d,'h3',title)
      muted(d,copy)
      const fields=[]
      for(const spec of options.fields||[]){
        const label=el(d,'label',spec[0])
        const input=el(label,'input')
        input.placeholder=spec[1]||''
        input.type=spec[2]||'text';input.autocomplete='off';input.spellcheck=false
        fields.push(input)
      }
      if(options.result){
        const out=el(d,'textarea');out.value=options.result;out.readOnly=true
        out.onclick=()=>out.select()
        button(d,'复制',async()=>{try{await navigator.clipboard.writeText(out.value);out.select()}catch{out.select()}})
      }
      const actions=el(d,'div',null,'relay-actions')
      button(actions,'关闭',()=>d.close())
      if(submit)button(actions,options.ok||'确认',()=>{
        const values=fields.map(f=>f.value.trim())
        d.close();submit(...values)
      },true)
      d.onclose=()=>{d.remove();if(dialog===d)dialog=null}
      document.body.append(d);d.showModal()
      fields[0]?.focus()
    }
    function draw(){
      if(!ready||dead)return
      panel.hidden=false
      panel.replaceChildren()
      const header=el(panel,'div',null,'tree-line')
      el(header,'strong','我的设备')
      if(value?.configured)el(header,'span','账户 · '+value.account.slice(-8),'relay-muted')
      if(notice)el(panel,'p',notice,'tree-message').setAttribute('role','status')
      if(!value?.configured){
        if(local){
          muted(panel,'当前电脑尚未加入设备树。原有连接和套餐会保留。')
          const actions=el(panel,'div',null,'relay-actions')
          button(actions,'创建我的设备树',()=>modal('创建个人设备树','仅在首台创建。用过爱发电办理页请导入原凭证。将自动核单并在有订单时备份加密设备树，可在本机关闭。主机保留加密副本。',(name,wallet)=>perform({action:'create',name,wallet}),{fields:[['电脑名称','留空使用本机名称'],['原办理凭证（可选）','dsw_…','password']]}),true)
          button(actions,'恢复设备树',()=>modal('从备份恢复','仅适用于旧管理电脑已停用的情况。恢复个人身份和办理凭证，云同步关闭，需重新授权手机。',(archive,key)=>perform({action:'restoreKit',archive,key}),{fields:[['加密备份','dtb1.…'],['恢复密钥','dtk1.…','password']],ok:'恢复并重新配对'}))
          button(actions,'仅在本地创建',()=>perform({action:'create',cloud:false}))
          button(actions,'加入已有设备树',()=>modal('添加这台电脑','生成本机请求，在已有主机的「添加电脑」中粘贴。只在自己的电脑间操作。',name=>perform({action:'prepare',name}),{fields:[['电脑名称','留空使用本机名称']],ok:'生成请求'}))
          button(actions,'粘贴加入回执',()=>modal('完成加入','回执与本机请求一一对应，10 分钟内有效。',response=>perform({action:'accept',response}),{fields:[['加密回执','dta1.…']]}))
        }else{
          muted(panel,'用手机扫描电脑「设置 → 手机连接」里的配对码，经确认后加入我的设备。')
        }
        return
      }
      const mine=value.devices.find(d=>d.id===value.device)
      if(value.canManageServices===false&&mine?.role){
        muted(panel,mine.role==='limited'?'这台设备只能访问当前电脑。':'可在设备页切换电脑。管理权限和服务请使用管理设备。')
        return
      }
      const billing=value.billing
      const actions=el(panel,'div',null,'relay-actions')
      button(actions,'同步设备',()=>{lastSync=0;perform({action:'sync'})})
      if(local){
        button(actions,'添加电脑',()=>modal('添加自己的电脑','仅粘贴你在新电脑本机生成的请求。加入后该电脑可以管理整个账户及购买的服务期。',request=>perform({action:'approve',request}),{fields:[['新电脑请求','dtr1.…']],ok:'同意加入'}))
        button(actions,value.cloud?'关闭本机云同步':'启用本机云同步',()=>perform({action:'cloud',enabled:!value.cloud}))
        button(actions,'重命名本机',()=>modal('修改电脑名称','新名称将同步到已授权设备。',name=>perform({action:'rename',name}),{fields:[['电脑名称']]}))
        if(value.roster?.soleComputer){
          button(actions,'备份与迁移',()=>modal('备份独立电脑','备份和恢复密钥可恢复个人身份及办理凭证，请分开保存。迁移前请先完成同步和待处理订单。',()=>perform({action:'exportKit'}),{ok:'生成备份'}))
          button(actions,'核对迁移回执',()=>modal('迁入已有设备树','请粘贴主电脑生成的回执。下一步会显示主账户和电脑。',response=>perform({action:'reviewMove',response}),{fields:[['迁移回执','dta1.…']],ok:'核对'}))
        }
        button(actions,'备份办理凭证',()=>modal('备份原办理页凭证','仅在安全的电脑上查看。凭证可用于管理已购服务期。',()=>perform({action:'backup'}),{ok:'显示凭证'}))
      }
      el(panel,'h4','主机与云中转')
      muted(panel,'每期 8.88 元，31 天。每台最多 3 期，含在用及排队期数。请勿超量购买。')
      const controls=[]
      let recalc
      for(const h of value.hosts){
        const row=el(panel,'div',null,'tree-host')
        const info=el(row,'div')
        const b=billing.hosts.find(x=>x.id===h.id)
        el(info,'strong',h.name+(h.id===value.host?' · 当前主机':''))
        const status=b?.legacy?'原资格 · 请从原入口续费':b?.pending?'待目标电脑上线激活':b?.expiresAt?new Date(b.expiresAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})+' 到期':billing.known?'未开通':'尚未核单'
        muted(info,h.urls.length+' 个地址 · '+status)
        if(billing.known&&!b?.legacy&&b?.count)muted(info,'在用及排队 '+b.count+' 期 · '+(b.capacity?'还可加 '+b.capacity+' 期':'已达上限'))
        const details=el(info,'details')
        el(details,'summary','连接地址')
        for(const url of h.urls)el(details,'div',url)
        if(!local&&selectHost&&h.id!==value.host)button(info,'切换主机',()=>selectHost(h))
        if(h.id!==value.host&&h.cloud===false){
          muted(info,'仅本地同步。自动激活前请在该电脑开启云同步。')
          continue
        }
        if(!billing.known||billing.waiting||billing.closed||!b?.capacity)continue
        const steps=el(row,'div',null,'tree-steps')
        const minus=button(steps,'−',()=>adjust(-1))
        const n=el(steps,'span')
        const plus=button(steps,'＋',()=>adjust(1))
        function adjust(delta){
          quantities.set(h.id,Math.max(0,Math.min(b.capacity,(quantities.get(h.id)||0)+delta)))
          recalc()
        }
        controls.push({h,n,minus,plus,cap:b.capacity})
      }
      if(!billing.known){
        button(panel,'查看可用期数与办理',()=>perform({action:'refresh'}),true)
      }else{
        const total=el(panel,'p')
        const confirm=button(panel,'确认分配',()=>{},true)
        const cost=n=>'¥'+(8.88*n).toFixed(2)
        recalc=()=>{
          const items=[]
          for(const row of controls){
            const count=Math.min(row.cap,quantities.get(row.h.id)||0)
            row.n.textContent=count+' 期'
            row.minus.disabled=!count;row.plus.disabled=count===row.cap
            if(count)items.push({id:row.h.id,count})
          }
          const sum=items.reduce((s,r)=>s+r.count,0),need=Math.max(0,sum-billing.available)
          total.textContent='可分配 '+billing.available+' 期 · 已选 '+sum+' 期'+(need?' · 补买 '+need+' 期':'')
          confirm.disabled=!sum||need>3
          confirm.hidden=!!billing.waiting||billing.closed
          confirm.textContent=need>3?'请分次购买，每次最多 3 期':need?'购买并自动分配 · '+cost(need):'确认分配'
          confirm.onclick=()=>modal('核对目标主机',items.map(i=>value.hosts.find(h=>h.id===i.id).name+' 加 '+i.count*31+' 天').join('，')+
            (need?'。需补买 '+need+' 期，共 '+cost(need)+'。请保留爱发电专属留言，切勿多买。':'。将使用已购期数。')+
            ' 核单后自动绑定或续期，已绑定不能移机。会在官方中转保存加密的设备树副本。',()=>perform({action:'buy',targets:items,need}),{ok:need?'确认并生成支付链接':'确认自动激活'})
        }
        recalc()
        if(billing.closed)muted(panel,'已停办新购买和激活，原有排期继续到期。')
        if(billing.waiting){
          const p=billing.waiting
          muted(panel,(p.paid?'已收到订单，正在分配 · ':'待核单 · ')+p.ids.map(id=>value.hosts.find(h=>h.id===id)?.name).join('、')+'。支付后请勿重复付款，系统每两分钟查单，离线电脑上线后激活。')
          if(p.url&&new URL(p.url).origin==='https://ifdian.net'){
            const link=el(panel,'a','前往爱发电 · '+cost(p.count),'mini-btn relay-primary')
            link.href=p.url;link.target='_blank';link.rel='noopener noreferrer'
          }
          button(panel,'取消自动分配',()=>modal('停止自动分配','该操作不取消平台订单，也不会退款。已到账的期数可重新选择。',()=>perform({action:'cancel'})))
        }
        const orders=el(panel,'details')
        el(orders,'summary','订单与退款')
        for(const o of billing.orders)muted(orders,o.trade+' · '+o.units+' 期')
        muted(orders,'未激活部分可由本人邮件申请按实付全退，人工核对。请勿发送密钥或验证码。')
        el(orders,'a','2687104205@qq.com').href='mailto:2687104205@qq.com'
        button(panel,'刷新权益',()=>perform({action:'refresh'}))
        button(panel,'查单补发',()=>modal('核对订单','请使用从本账户跳转购买的订单。',trade=>perform({action:'check',trade}),{fields:[['爱发电订单号']]}))
      }
      if(billing.error)muted(panel,errors[billing.error]||'云中转同步暂未完成，请稍后重试。')
      el(panel,'h4','我的控制设备')
      if(!value.devices.length)muted(panel,'还没有授权手机或浏览器。')
      for(const d of value.devices){
        const line=el(panel,'div',null,'tree-line')
        el(line,'span',d.name+' · '+d.id.slice(-6)+(value.device===d.id?' · 本机':''))
        if(local)button(line,'撤销',()=>modal('撤销 '+d.name,'本机立即拒绝访问，其他主机收到同步后生效。',()=>perform({action:'revoke',id:d.id})))
      }
    }
    async function perform(input,quiet=false){
      if(!ready||inFlight||dead||!context?.valid())return
      const ctx=context,gen=generation,valid=()=>!dead&&gen===generation&&ctx.valid()
      const post=body=>{if(!valid())throw Error('HOST_CHANGED');return api(ctx.endpoint,body,ctx.headers,credentials||'same-origin')}
      inFlight=true;last=Date.now()
      try{
        const key=local?null:await identity(false)
        if(!local&&!key){if(valid()&&!quiet)draw();return}
        const result=local?await post(input):await signed(post,key,input)
        if(!valid())return
        if(input.action==='exportKit'&&result.archive&&result.key){
          modal('保存加密备份','请先将这份加密备份保存至安全位置。下一步将单独显示恢复密钥。',()=>
            modal('单独保存恢复密钥','备份到此完成。若还需迁入其他设备树，请继续生成请求，到主电脑「添加电脑」取得回执。',()=>perform({action:'prepareMove'}),{result:result.key,ok:'继续迁移'}),{result:result.archive,ok:'查看恢复密钥'})
          return
        }
        if(input.action==='reviewMove'&&result.target){
          modal('迁入账户 · '+result.target.slice(-8),'将加入 '+result.hosts.join('、')+'。旧手机授权失效，订单和独立密钥不会转移。请保留原备份，完成后用主账户管理手机扫码并同步。',()=>perform({action:'finishMove',response:input.response}),{ok:'替换本机设备树'})
          return
        }
        if(result.request||result.response||result.wallet){
          if(result.response)last=0
          modal(result.request?'新电脑请求':result.response?'加入回执':'办理凭证',
            input.action==='prepareMove'?'在主电脑的「添加电脑」粘贴，再回来点「核对迁移回执」。10 分钟有效。':result.request?'粘贴到已有主机的「添加电脑」，再回来粘贴回执。':result.response?'请到新电脑粘贴回执。':'请保存在密码管理器，切勿发给他人。',null,
            {result:result.request||result.response||result.wallet})
          return
        }
        if(input.action==='buy'||input.action==='cancel'||result.account!==value?.account)quantities.clear()
        const changed=JSON.stringify({...result,blob:null})!==JSON.stringify({...value,blob:null})
        value=result
        if(value.configured&&quiet&&!result.billing.waiting&&notice==='分配已登记，请核对办理状态。')notice='已完成分配，请核对各台主机状态。'
        if(!quiet)notice=input.action==='buy'?'分配已登记，请核对办理状态。':''
        if(result.configured){
          if(changed)onImport?.(result)
          if(!busySync&&Date.now()-lastSync>45000){
            busySync=true;lastSync=Date.now()
            void exchange(result,valid,blob=>perform({action:'sync',blobs:[blob]},true)).finally(()=>{if(valid())busySync=false})
          }
        }
        if(changed||!quiet)draw()
      }catch(e){
        if(!valid())return
        if(['OWNER_REQUIRED','DEVICE_REVOKED','TREE_NOT_READY'].includes(e.message))value=null
        if(e.message==='LOCAL_MANAGEMENT_REQUIRED'||e.message==='OLD_HOST'){panel.hidden=true;return}
        if(!quiet||!value){notice=errors[e.message]||'同步未完成，原有连接不受影响。请稍后重试。';draw()}
      }finally{
        if(valid()){inFlight=false;if(!dialog&&value?.configured&&!quiet)draw()}
      }
    }
    function tick(supported){
      const next=connection(),endpoint=next.url(local?'/relay':'/admin/api/relay').replace(/\/relay$/,'/tree')
      if(previous!==endpoint||context&&!context.valid()){reset();previous=endpoint}
      if(dead||next.connected===false||supported===false){if(ready)reset();return}
      if(supported===true&&!ready){ready=true;context={...next,endpoint};draw()}
      if(!ready||inFlight||dialog||document.hidden)return
      const now=Date.now()
      if(value?.billing?.waiting&&now-lastCloud>15000){
        lastCloud=now;void perform({action:'refresh'},true)
      }else if(now-last>30000)void perform({action:'sync'},true)
    }
    return {tick,destroy(){reset();dead=true}}
  }
  root.DshAccountTree={mount,mergeRoutes,signed,personalCode,enroll,control,exchange}
})(typeof window==='undefined'?globalThis:window)
