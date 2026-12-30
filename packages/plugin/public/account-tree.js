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
      update(result.device.slice(-6).toUpperCase(),{
        computer:typeof result.computer==='string'?result.computer.slice(0,64):'',
        firstManager:result.firstManager===true,role:result.role
      })
      await new Promise(resolve=>setTimeout(resolve,1350))
    }
    throw Error('EXPIRED')
  }
  // Only ferry ciphertext between hosts. Never attach the current host's authorization.
  async function exchangeAt(base,blob){
    const data=await api(base+'/device-tree/exchange',{blob},{},'omit',3500)
    if(typeof data.blob!=='string'||data.blob.length>196608)throw Error('INVALID_TREE')
    return data.blob
  }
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
            packets.push(await exchangeAt(base,tree.blob))
            break
          }catch{}
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(4,peers.length)},worker))
    for(const blob of packets)if(valid())try{await commit(blob)}catch{}
  }
  function replacePeerRoutes(state,tree,id,previous){
    return syncTreeRoutes(state,tree,null,{id,previous})
  }
  // These defaults only describe signed views from gateways predating terms.
  const legacyOffer={currency:'CNY',priceCents:500,maxHosts:3,maxInitialPeriods:3}
  const hostLimit=(billing,service)=>service?.maxHosts??billing.maxHosts??legacyOffer.maxHosts
  function serviceQuote(billing,service){
    return {maxHosts:hostLimit(billing,service),currency:billing.currency??legacyOffer.currency,
      priceCents:billing.priceCents??legacyOffer.priceCents,maxInitialPeriods:billing.maxInitialPeriods??legacyOffer.maxInitialPeriods}
  }
  function amount(quote,months=1){
    const cents=quote.priceCents*months
    return '¥'+(cents/100).toFixed(cents%100?2:0)
  }
  function upgradeService(home){
    if(home.legacyUpgrade!==1)return
    const grant=home.billing?.hosts?.find(h=>h.id===home.host)
    if(grant?.linkable)return grant.linkable
    return home.billing?.services?.find(s=>s.active&&s.seats.length<hostLimit(home.billing,s)&&s.id===home.hosts.find(h=>h.id===home.host)?.grant)?.id
  }
  function consolidationState(home,peer){
    const owner=t=>t.devices.find(d=>d.id===t.device)?.role
    if(!home.device||home.device!==peer.device||!peer.account||peer.host===home.host)return 'unverified'
    if(owner(home)==='limited'||owner(peer)==='limited')return 'restricted'
    if(home.account===peer.account)return peer.blob?'sync':'restricted'
    if(peer.hosts.length!==1||peer.hosts[0].id!==peer.host||peer.hosts[0].grant||
       peer.billing?.services?.length||peer.billing?.applications?.length)return 'keep'
    if(!peer.consolidation||!home.consolidation)return 'update'
    if(upgradeService(home)&&owner(peer)==='manager'&&peer.canConsolidate)return 'upgrade'
    if(owner(home)!=='manager')return 'primary'
    if(owner(peer)!=='manager')return 'secondary'
    return peer.canConsolidate?'ready':'review'
  }
  async function consolidatePeer(home,id,source,primary,peer,upgrade){
    // Re-read both signed views after confirmation. Never fall back to an
    // independent pairing when the host, role, or account has changed.
    const a=await primary({action:'sync'}),b=await peer.call({action:'sync'})
    if(a.account!==home.account||a.device!==home.device||b.account!==source||b.host!==id||
       a.host!==home.host||a.hosts.some(h=>h.id===id)||consolidationState(a,b)!==(upgrade?'upgrade':'ready')||
       upgrade&&upgradeService(a)!==upgrade.service)throw Error('REVIEW_REQUIRED')
    const fields={host:id,source,account:a.account,primary:a.host}
    const draft=await peer.call({action:'prepareConsolidation',...fields})
    if(draft.device!==a.device||draft.host!==id||!draft.request?.startsWith('dtr1.'))throw Error('INVALID_TREE')
    const request=JSON.parse(dec.decode(bytes(draft.request.slice(5))))
    if(!request.moving||request.host?.id!==id||request.host.fingerprint!==b.hosts[0].fingerprint)throw Error('HOST_CHANGED')
    let response
    if(upgrade){
      const service=upgrade.service
      let result=await primary({action:'requestRelayUpgrade',...fields,service,request:draft.request,fingerprint:request.host.fingerprint})
      const ticket=result.id
      for(let n=0;n<=50;n++){
        if(!ticket||result.id!==ticket||result.host!==a.host||result.account!==a.account||result.device!==a.device||
           result.target!==id||result.service!==service)throw Error('HOST_CHANGED')
        if(result.status==='approved'&&result.response){response=result.response;break}
        if(result.status==='denied')throw Error('UPGRADE_DENIED')
        if(!['waiting','processing'].includes(result.status))throw Error('UPGRADE_FAILED')
        await upgrade.wait()
        result=await primary({action:'relayUpgradeResult',id:ticket})
      }
      if(!response)throw Error('EXPIRED')
    }else response=(await primary({action:'approveHost',account:a.account,primary:a.host,request:draft.request})).response
    peer.mark?.()
    let blob
    try{
      const result=await peer.call({action:'completeConsolidation',...fields,response})
      if(result.account!==a.account||result.host!==id||result.device!==a.device||!result.blob)throw Error('INVALID_TREE')
      blob=result.blob
    }catch(e){
      // A lost response may follow a successful rotation. Recover using the
      // encrypted snapshot, never retry the replacement or send the old token.
      if(!peer.exchange||!a.blob||!['TypeError','AbortError'].includes(e.name))throw e
      blob=await peer.exchange(a.blob)
    }
    const joined=await primary({action:'sync',blobs:[blob]})
    if(joined.account!==a.account||joined.device!==a.device||!joined.hosts.some(h=>h.id===id&&h.token))throw Error('INVALID_TREE')
    peer.restore(joined)
    return joined
  }
  async function recoverPeer(other,valid,importSnapshot){
    const recovery=await other.recover(valid).catch(()=>null)
    if(!recovery||!valid())return false
    const tree=await importSnapshot(recovery.blob)
    if(!valid()||!tree?.hosts.some(h=>h.id===other.id&&h.token))return false
    recovery.restore(tree)
    return true
  }
  async function activatePeer(tree,id,service,primary,peer){
    const assigned=t=>t.billing?.services?.find(g=>g.id===service&&g.active)?.seats.find(s=>s.host===id)
    if(!assigned(tree)?.pending||tree.host===id)return tree
    const remote=await peer.call({action:'sync'})
    if(remote.host!==id||remote.account!==tree.account||remote.device!==tree.device||
       !remote.devices.some(d=>d.id===tree.device&&d.role==='manager'))throw Error('HOST_CHANGED')
    const active=await peer.call({action:'refresh'})
    if(active.account!==tree.account||active.device!==tree.device||active.host!==id||!active.blob||
       !assigned(active)||assigned(active).pending)throw Error('REVIEW_REQUIRED')
    await primary({action:'sync',blobs:[active.blob]})
    return primary({action:'refresh'})
  }
  // A local deletion must survive the next signed sync. Store only public
  // identifiers and the origin, never another copy of the access token.
  function treeAddressKey(account,device,host,url){
    return JSON.stringify([account,device,host,url])
  }
  const routeDevice=token=>/^dt1_([a-f0-9]{32})\.[\w-]{43}$/.exec(token)?.[1]
  function setAddressExcluded(state,route,excluded){
    const {treeOwner,treeHost,url}=route
    const device=routeDevice(route.token)
    if(!device||!treeOwner||!treeHost||route.pairing?.id!==treeHost)return
    try { if(new URL(url).origin!==url)return } catch { return }
    const key=treeAddressKey(treeOwner,device,treeHost,url)
    const keys=new Set(state.excludedTreeRoutes)
    if(excluded)keys.add(key)
    else keys.delete(key)
    state.excludedTreeRoutes=[...keys]
  }
  const safeGroup=name=>typeof name==='string'&&!!name&&!Object.hasOwn(Object.prototype,name)
  const originOnly=url=>{
    try{return typeof url==='string'&&/^https?:\/\//.test(url)&&new URL(url).origin===url}catch{return false}
  }
  const savedOrigin=url=>{try{return new URL(url).origin}catch{return url}}
  const identifies=(s,id)=>!!id&&s.pairing?.id===id&&(!s.treeHost||s.treeHost===id)&&(!s.connectedTreeHost||s.connectedTreeHost===id)
  const fixedRoute=s=>s.treeManual||s.note||s.cacheRelayPin||s.cacheRelayOrigin||s.relayOwner||s.allowPlainRelay
  const learned=s=>s.treeOwner&&s.treeHost&&identifies(s,s.treeHost)&&!fixedRoute(s)&&
    ['manual','relay','auto'].includes(s.pairing.source)

  // Host rows retain the original [account, controller, host, seq] prefix.
  // Keep the effective group name and initial policy for tree-created
  // groups, or infer ownership conservatively from pre-marker records.
  // An empty marker explicitly disables the one-time legacy inference.
  function claimGroup(state,name){
    if(!safeGroup(name))return false
    const versions=Array.isArray(state.treeRouteState)?state.treeRouteState:[]
    let changed=false
    for(const row of versions){
      if(!Array.isArray(row)||!row[2])continue
      if(row[4]?.autoGroup===name){
        row[4]={autoGroup:''}
        changed=true
      }
    }
    // The first local edit can precede the first sync after upgrading.
    for(const s of state.servers){
      const device=routeDevice(s.token)
      if(s.group!==name||!device||!s.treeOwner||!identifies(s,s.treeHost))continue
      const row=versions.find(r=>r?.[0]===s.treeOwner&&r[1]===device&&r[2]===s.treeHost)
      if(row?.[4])continue
      if(row)row[4]={autoGroup:''}
      else versions.push([s.treeOwner,device,s.treeHost,null,{autoGroup:''}])
      changed=true
    }
    if(changed)state.treeRouteState=versions
    return changed
  }
  const hostSequence=host=>Number.isSafeInteger(host.seq)&&host.seq>0?host.seq:null
  function routeSnapshot(state,tree){
    const mine=tree.devices?.find(d=>d.id===tree.device)
    const versions=Array.isArray(state.treeRouteState)?state.treeRouteState:[]
    const index=new Map(versions.filter(r=>Array.isArray(r)&&r[0]===tree.account&&r[1]===tree.device&&
      typeof r[2]==='string'&&(r[3]===null||Number.isSafeInteger(r[3])&&r[3]>=0)).map(r=>[r[2],r]))
    const prior=index.get(''),roleSeq=mine?.roleSeq
    const limited=mine?.role==='limited'||mine?.roleSuspended
    const scope=limited?mine.scope||tree.host:''
    const retired=new Set(Array.isArray(tree.retiredHosts)?tree.retiredHosts:[])
    const stale=!mine||!['manager','personal','limited',undefined].includes(mine.role)||
      prior&&(!Number.isSafeInteger(roleSeq)||roleSeq<prior[3]||roleSeq===prior[3]&&prior[4]&&scope!==prior[4])
    const allowed=limited&&!mine.roleSuspended&&scope===tree.host?scope:null
    function current(host){
      if(stale||!host?.id||retired.has(host.id)||limited&&host.id!==allowed)return false
      const known=index.get(host.id)
      return !known||known[3]===null||known[3]>0&&known[3]<=hostSequence(host)
    }
    return {mine,versions,index,roleSeq,limited,scope,retired,stale,allowed,current}
  }
  // A no-op import may mean either "already current" or "stale"; do not
  // use its changed flag to decide whether to apply names or other metadata.
  function canApplyHost(state,tree,host){
    return !!(tree?.device&&tree.account&&tree.hosts?.includes(host)&&routeSnapshot(state,tree).current(host))
  }
  function mergeRoutes(state,tree,newId){
    return syncTreeRoutes(state,tree,newId)
  }
  function syncTreeRoutes(state,tree,newId,move){
    if(!tree.device||!tree.account||!Array.isArray(tree.hosts))return false
    const {mine,versions,index,roleSeq,limited,scope,retired,stale,allowed,current}=routeSnapshot(state,tree)
    const imported=s=>s.treeOwner===tree.account&&routeDevice(s.token)===tree.device&&identifies(s,s.treeHost)
    const active=s=>s.url===state.server&&s.token===state.token
    const excluded=new Set(state.excludedTreeRoutes)
    // Reserve every saved origin for this entire pass, even if retired.
    const occupied=new Set(state.servers.map(s=>savedOrigin(s.url)))
    if(state.server)occupied.add(savedOrigin(state.server))
    let changed=false
    function remember(id,seq,meta){
      const known=index.get(id)
      if(known&&known[3]===seq&&known[4]===meta)return
      const item=[tree.account,tree.device,id,seq]
      if(meta!==undefined)item.push(meta)
      if(known)versions[versions.indexOf(known)]=item
      else versions.push(item)
      index.set(id,item)
      state.treeRouteState=versions
      changed=true
    }
    function removeWhere(matches){
      const removed=state.servers.filter(matches)
      if(!removed.length)return
      const drop=new Set(removed)
      state.servers=state.servers.filter(s=>!drop.has(s))
      for(const s of removed)if(s.id&&state.groupActive?.[s.group]===s.id){
        const alternate=state.servers.find(o=>o.group===s.group&&o.token===s.token&&identifies(o,s.treeHost))
        state.groupActive[s.group]=alternate?.id||''
      }
      changed=true
    }
    function dropEmpty(name,target){
      if(!safeGroup(name)||name==='默认'||!state.groups?.includes(name)||state.servers.some(s=>s.group===name))return
      state.groups=state.groups.filter(g=>g!==name)
      delete state.autoSelect[name]
      delete state.groupActive[name]
      if(state.activeGroup===name)state.activeGroup=target&&state.groups.includes(target)?target:
        state.groups.includes('默认')?'默认':state.groups[0]||'默认'
      changed=true
    }
    if(!move){
      for(const id of retired)if(/^[a-f0-9]{32}$/.test(id)&&id!==tree.host)remember(id,0,index.get(id)?.[4])
      removeWhere(s=>imported(s)&&index.get(s.treeHost)?.[3]===0)
      for(const [id,row] of index)if(id&&row[3]===0&&row[4]?.autoGroup){
        dropEmpty(row[4].autoGroup)
        remember(id,0)
      }
    }
    // A delayed pre-upgrade view cannot widen a newer scope or restore an
    // old credential. Tombstones above remain effective regardless of order.
    if(stale)return changed
    const rememberRole=()=>{if(Number.isSafeInteger(roleSeq)&&roleSeq>0)remember('',roleSeq,scope)}
    if(!move){
      rememberRole()
      // Local host names are public to this controller even in a limited
      // view and without an address-book token. Retain their high-water mark.
      const local=tree.hosts.find(h=>h?.id===tree.host&&current(h))
      if(local&&hostSequence(local))remember(local.id,hostSequence(local),index.get(local.id)?.[4])
    }
    if(limited){
      if(move)return false
      removeWhere(s=>imported(s)&&s.treeHost!==allowed)
      for(const [id,row] of index)if(id&&id!==allowed&&row[4]?.autoGroup){
        dropEmpty(row[4].autoGroup)
        remember(id,row[3],{autoGroup:''})
      }
      return changed
    }

    // Two peers reporting one origin have no safe ordering.
    const owners=new Map()
    for(const host of tree.hosts){
      if(!host?.id||retired.has(host.id)||!Array.isArray(host.urls))continue
      for(const url of host.urls)owners.set(url,owners.has(url)&&owners.get(url)!==host.id?null:host.id)
    }
    for(const host of tree.hosts){
      const id=host?.id
      if(state.removedLocalHosts?.includes(id))continue
      if(!current(host)||!Array.isArray(host.urls)||move&&move.id!==id)continue
      const known=index.get(id)
      const seq=hostSequence(host)
      // The responding computer omits its token. Its existing verified
      // addresses may be reconciled, never used to authorize an addition.
      const local=id===tree.host
      const token=local?state.token:host.token
      if(routeDevice(token)!==tree.device||local&&(move||!state.servers.some(s=>active(s)&&identifies(s,id))))continue
      const exact=s=>identifies(s,id)&&s.token===token&&(!s.treeOwner||s.treeOwner===tree.account)
      const managed=s=>exact(s)&&learned(s)
      const approved=mine.role==='manager'&&!local&&(move||tree.upgradedHost===id&&
        new Set(state.servers.filter(s=>identifies(s,id)&&routeDevice(s.token)===tree.device).map(s=>s.token)).size===1)
      const blocked=url=>excluded.has(treeAddressKey(tree.account,tree.device,id,url))
      const advertised=new Set(host.urls.filter(originOnly))
      // Only an explicitly approved move can replace a previous direct
      // controller token. Ordinary discovery never writes to a saved route.
      if(approved){
        for(const s of state.servers){
          if(!identifies(s,id)||fixedRoute(s)||active(s)||s.pairing.source==='relay'||s.token===token||
            s.pairing.source==='saved'||s.pairing.source==='manual'&&!learned(s)||
            routeDevice(s.token)!==tree.device||move&&s.token!==move.previous||!advertised.has(s.url)||
            !s.url.startsWith('http:')||blocked(s.url)||owners.get(s.url)!==id)continue
          s.token=token
          if(s.treeHost)s.treeOwner=tree.account
          changed=true
        }
      }
      if(move){
        if(!changed)return false
        rememberRole()
      }

      const routes=state.servers.filter(exact)
      let meta=known?.[4]
      const generated=new Set()
      const pure=name=>{
        const rows=state.servers.filter(s=>s.group===name)
        return safeGroup(name)&&name!=='默认'&&rows.length&&rows.every(managed)
      }
      if(!meta){
        // RC.16 did not mark auto groups. Only infer a group from its
        // exact generated name, policy and exclusively imported contents.
        for(const {group} of routes)if(!generated.has(group)&&pure(group)&&state.autoSelect?.[group]!==false&&
          (group===host.name||group.replace(/ \(([2-9]|[1-9]\d+)\)$/,'')===host.name))generated.add(group)
        if(generated.size)meta={autoGroup:generated.values().next().value}
      }
      let automatic=meta?.autoGroup
      if(automatic&&(!state.groups?.includes(automatic)||(state.autoSelect?.[automatic]!==false)!==(meta.auto!==false)||!pure(automatic))){
        if(!state.servers.some(s=>s.group===automatic))dropEmpty(automatic)
        meta={autoGroup:''}
        automatic=''
      }
      if(automatic)generated.add(automatic)
      const candidates=routes.filter(s=>safeGroup(s.group)&&state.groups?.includes(s.group))
      // A saved QR/manual route owns its group even if a stale auto group
      // occurs earlier in the address book. Reuse only the exact grant.
      const preferred=candidates.filter(s=>!generated.has(s.group))
      const anchor=preferred.find(s=>!managed(s)&&s.group===state.activeGroup)||
        preferred.find(s=>!managed(s))||preferred.find(s=>s.group===state.activeGroup)||preferred[0]||candidates[0]
      let name=anchor?.group
      for(const group of generated)if(name&&name!==group){
        const picked=state.activeGroup===group&&routes.find(s=>s.group===group&&active(s))
        if(!picked||state.autoSelect[name]!==false){
          for(const s of routes)if(s.group===group)s.group=name
          if(picked){
            state.activeGroup=name
            state.groupActive[name]=picked.id
          }
          dropEmpty(group,name)
          if(group===automatic){
            meta={autoGroup:''}
            automatic=''
          }
          changed=true
        }
      }
      if(move){
        remember(id,seq,meta)
        return true
      }
      const deniedIPs=new Set(routes.flatMap(s=>Array.isArray(s.pairing.excluded)?s.pairing.excluded:[]))
      const encrypted=!!host.encrypted||routes.some(s=>s.cacheRelayPin)
      const urls=new Set([...advertised].filter(url=>!blocked(url)&&
        (url.startsWith('https:')?!encrypted:!deniedIPs.has(new URL(url).hostname))))
      const duplicates=new Set(), keepers=new Map()
      const endpoint=url=>{try{return new URL(url).href.replace(/\/+$/,'')}catch{return url}}
      const rank=s=>!managed(s)?0:active(s)?1:state.groupActive[s.group]===s.id?2:3
      for(const s of routes){
        const key=endpoint(s.url), previous=keepers.get(key)
        if(!previous||rank(s)<rank(previous))keepers.set(key,s)
      }
      for(const s of routes){
        if(!managed(s))continue
        const keep=keepers.get(endpoint(s.url))
        if(keep!==s&&!(s.group===state.activeGroup&&keep.group!==s.group&&active(s)))duplicates.add(s)
      }
      removeWhere(s=>managed(s)&&(duplicates.has(s)||encrypted&&s.url.startsWith('https:')||
        !active(s)&&!urls.has(endpoint(s.url))&&(host.urls.length>0||blocked(s.url))))
      for(const s of state.servers){
        // Keep manually edited rows, but never silently downgrade them
        // to plaintext or copy a PIN from a sibling.
        const unsafe=encrypted&&s.treeOwner&&exact(s)&&!s.cacheRelayPin&&s.url.startsWith('https:')
        if((managed(s)||unsafe)&&!!s.treeEncrypted!==encrypted){
          s.treeEncrypted=encrypted
          changed=true
        }
      }
      if(!local)for(const url of urls){
        if(occupied.has(url)||owners.get(url)!==id)continue
        if(!name){
          const base=safeGroup(host.name)?host.name:'PC '+id.slice(0,6)
          name=base
          let n=1
          while(state.groups.includes(name))name=base+' ('+(++n)+')'
          state.groups.push(name)
          state.autoSelect[name]=host.auto!==false
          meta={autoGroup:name,auto:state.autoSelect[name]}
          automatic=name
        }
        const entry={id:newId(),url,note:'',group:name,treeOwner:tree.account,treeHost:id,token,
          treeEncrypted:encrypted,pairing:{id,source:url.startsWith('https:')?'relay':'manual',excluded:[],localName:''}}
        state.servers.push(entry)
        occupied.add(url)
        if(name===automatic&&!state.groupActive[name])state.groupActive[name]=entry.id
        changed=true
      }
      if(automatic&&!state.servers.some(s=>s.group===automatic)){
        dropEmpty(automatic)
        meta={autoGroup:''}
      }
      if(seq||meta)remember(id,seq,meta)
    }
    return changed
  }
  function roleCommand(tree,device,role){
    return {action:'setRole',account:tree.account,host:tree.host,id:device.id,role,
      ...(device.roleVersion?{expectedRoleVersion:device.roleVersion}:{}),
      ...(device.roleConflict?.length?{resolveConflict:true}:{})}
  }
  function roleLabel(tree,item,names){
    if(item.role!=='limited'||!item.scope)return names[item.role]||names.personal
    const h=tree.hosts.find(h=>h.id===item.scope)
    return names.limited+' · '+(h?h.name+' ':'')+item.scope.slice(-6)
  }
  const errors={
    ROLE_CHANGED:'权限已变更，请重新同步设备并核对权限。',ROLE_CONFLICT:'多台电脑修改了权限，请同步后确认最终权限。',
    UPGRADE_DENIED:'原电脑已拒绝本次升级，未迁移电脑。',UPGRADE_FAILED:'请在原电脑核对授权与原资格，未迁移电脑。请勿重复购买。',
    LOCAL_PAIRING_REQUIRED:'请通过局域网连接两台电脑，再发起升级。',
    SPONSOR_ORDER_PENDING:'已有办理中的申请，请刷新权益后继续。',PRIVATE_ORDER_PENDING:'请回到原申请继续办理，已付款请勿重复支付。',
    RENEWAL_UNAVAILABLE:'这份资格暂时无法续费，请刷新权益。',CLOSED:'当前暂停办理，请稍后重试。',
    INVALID_NAME:'请使用 1 至 26 个有效字符。',UNKNOWN_DEVICE:'设备已移除，请同步后重试。',
    OWNER_REQUIRED:'此设备尚未获本人授权，普通连接只访问当前电脑。',WRONG_CODE:'验证码错误、已过期或已使用，请在电脑上重新生成。',
    TREE_NOT_READY:'请在电脑的 DSH「设置 → 手机连接 → 我的设备」创建或加入设备树。',SECURE_CONTEXT:'请通过 App、HTTPS 或 localhost 打开设备树。',
    DEVICE_REVOKED:'此控制设备已被撤销。',LOCAL_MANAGEMENT_REQUIRED:'请在电脑本机的管理页办理。',
    LEGACY_CHECKOUT:'这是旧版未完成订单。请取消自动分配，再用原凭证核单并重新分配，不要重复付款。',
    TREE_HOST_LIMIT:'主机名额已满，请在「主机分配」释放名额或增购资格。',TREE_MISMATCH:'该资格已绑定另一棵设备树。',LINK_TREE_FIRST:'请先在原电脑将资格绑定到本设备树。',SHARED_TERM_REQUIRED:'同一资格的主机共用服务期，请单独续费已有资格。',
    OLD_PLAN:'当前主机已有原套餐，请从原申请续费。',QUOTE_CHANGED:'价格、名额或可用期数有变，请刷新后重新确认。',SALES_CLOSED:'已停止新办理与激活。',
    TARGET_OFFLINE_ONLY:'目标电脑已关闭云同步，请先在该机启用云同步。',PURCHASE_PENDING:'上次办理还未结束，请先核单。',PILOT_FULL:'名额已满，请勿购买。',TERM_LIMIT:'每份资格最多同时保留 3 期。',
    PAIR_BODY_TOO_LARGE:'配对请求过大或加入窗口已关闭，请确认新电脑的网关版本并重新扫码。',
    TREE_FULL:'设备树已满，请联系维护者。',INSUFFICIENT_TERMS:'可用期数不足，请取消自动分配，刷新后重新选择。',HOST_ALREADY_CONFIGURED:'这台主机已分配名额，请刷新权益。',CLOUD_UNAVAILABLE:'暂时无法核单，请稍后重试，不要重复付款。',SERVER_UPDATE_REQUIRED:'请先更新中转服务，再办理设备树资格。',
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
    let generation=0,dialog,notice='',busySync=false,quantities=new Map(),handoff=null,manageOpen=false,expandPurchase=false,firstHost='',highlighted=''
    const matches=new Map()
    let checking=false,checkedAt=0
    const companions=()=>!local&&value?.configured?root.DshDeviceHub?.companions?.(value)||[]:[]
    function reset(){
      generation++;dialog?.remove();dialog=null;panel.replaceChildren();panel.hidden=true
      ready=false;context=null;value=null;inFlight=false;busySync=false;notice=''
      matches.clear();checking=false;checkedAt=0
      last=lastCloud=lastSync=0;quantities.clear();handoff=null;manageOpen=false;expandPurchase=false;firstHost='';highlighted=''
    }
    function modal(title,copy,submit,options={}){
      dialog?.remove()
      const d=dialog=document.createElement('dialog')
      d.className='tree-dialog'
      el(d,'h3',title)
      if(options.merge){
        d.classList.add('tree-confirm-merge')
        const details=el(d,'ul')
        for(const line of copy)el(details,'li',line)
      }else muted(d,copy)
      const fields=[]
      for(const spec of options.fields||[]){
        const label=el(d,'label',spec[0])
        const input=el(label,'input')
        input.placeholder=spec[1]||''
        input.type=spec[2]||'text';input.autocomplete='off';input.spellcheck=false
        if(options.rename){input.maxLength=26;input.value=options.rename.name||'';input.required=true}
        fields.push(input)
      }
      if(options.result){
        const out=el(d,'textarea');out.value=options.result;out.readOnly=true
        out.onclick=()=>out.select()
        button(d,'复制',async()=>{try{await navigator.clipboard.writeText(out.value);out.select()}catch{out.select()}})
      }
      const actions=el(d,'div',null,'relay-actions')
      button(actions,options.cancel||'关闭',()=>d.close())
      for(const choice of options.choices||[])button(actions,choice.label,()=>{d.close();choice.apply()},choice.primary||options.choices.length===1)
      if(submit)button(actions,options.ok||'确认',()=>{
        const values=fields.map(f=>f.value.trim())
        if(options.rename&&!values[0]){fields[0].focus();return}
        d.close();submit(...values)
      },true)
      d.onclose=()=>{d.remove();if(dialog===d)dialog=null}
      document.body.append(d);d.showModal()
      fields[0]?.focus()
    }
    function managerHint(name){
      return '在「'+name+'」的「手机连接 → 我的设备 → 手机与浏览器」核对设备尾号 '+value.device.slice(-6).toUpperCase()+'，将本机设为管理设备。'
    }
    function existingRelay(other,item){
      const name=other.name
      if(item.canRequest)return '原资格在「'+name+'」的另一棵设备树。切换到「'+name+'」，在「云中转 → 其他已连接电脑」点「请求升级并整合」。在原电脑核对手机尾号 '+value.device.slice(-6).toUpperCase()+'，确认一次即可恢复管理权限、整合电脑并使用已有空位。'
      return '「'+name+'」在另一棵设备树。'+(item.needsManager?managerHint(name):'')+
        (item.link?'在原电脑的「我的设备」中点「绑定本设备树」。':'')+
        '切换到「'+name+'」后，从「云中转 → 其他已连接电脑」核对能否整合。'
    }
    function showCompanions(parent){
      const saved=companions()
      if(!saved.length)return
      parent=el(parent,'section',null,'tree-combine')
      const head=el(parent,'div',null,'tree-line')
      el(head,'h4','其他已连接电脑')
      button(head,checking?'正在核对…':'重新核对',()=>{checkedAt=0;void perform({action:'sync'})}).disabled=checking
      const list=el(parent,'div',null,'tree-hosts')
      for(const other of saved){
        const item=matches.get(other.id)
        const primary=value.hosts.find(h=>h.id===value.host)?.name||'当前电脑'
        const row=el(list,'div',null,'tree-host'),info=el(row,'div')
        const status=item?.state
        el(info,'strong',other.name)
        if(status==='ready'||status==='upgrade'){
          el(info,'span','加入「'+primary+'」所在的设备树','tree-destination')
        }
        muted(info,({
          update:'请将两台电脑的插件都更新到支持自动整合的版本。',
          unverified:'请用同一部手机完成两台电脑的个人配对。',
          offline:'请将手机和两台电脑连接到同一局域网。',
          restricted:'请使用有管理权限的手机。',
          upgrade:'原资格可共用。发起请求后，在「'+primary+'」的「手机连接 → 我的设备」确认一次，即可恢复管理权限、整合并开启中转。无需再次付费。',
          primary:managerHint(primary),
          secondary:'请在「'+other.name+'」的「我的设备」中确认本手机的管理权限。',
          keep:item?.relay?'原资格在这台电脑。切换过去，保留它的设备树，再整合当前电脑。无需再次购买。':'这台电脑已有服务或多台主机。切换到它，再从云中转整合其他电脑。',
          review:'这台电脑有独立配置，请在电脑「我的设备 → 备份与迁移」核对。',
          ready:'免费整合，中转可选。'
        })[status]||'正在核对设备树…')
        if(status==='upgrade'){
          const home=value
          button(row,'请求升级并整合',()=>combine(home,other,item,upgradeService(home)),true).disabled=checking
        }else if(status==='ready'){
          const home=value
          const groups=home.billing.services||[]
          const free=groups.filter(g=>g.active&&g.seats.length<hostLimit(home.billing,g)&&!(home.billing.closed&&g.plan==='afdian-31'))
          const choices=[{label:free.length?'仅整合':'确认整合',apply:()=>combine(home,other,item)}]
          for(const group of free)choices.push({
            label:free.length===1?'整合并开启中转':'整合并使用资格 '+(groups.indexOf(group)+1),
            primary:free.length===1,apply:()=>combine(home,other,item,group.id)
          })
          button(row,'整合电脑',()=>modal('把「'+other.name+'」加入「'+primary+'」的设备树？',[
            '保留「'+primary+'」的设备树，自动备份并替换「'+other.name+'」的设备树。',
            '两台电脑都能管理整棵树。成员权限不变，新加入的电脑保持云同步关闭。',
            free.length?'仅整合不占名额。一起开启中转会使用 1 个已有空位，共用到期日，无需付费。':'整合免费，不占用中转名额。'
          ],null,{choices,merge:true,cancel:'取消'}),true)
        }else if(status==='keep'&&selectHost)button(row,'切换到「'+other.name+'」',()=>selectHost(other),item.relay)
      }
    }
    async function combine(home,other,item,service){
      if(dead||!context?.valid())return
      if(inFlight||checking)return modal('正在核对设备树','还没有提交整合，请稍后再试。')
      if(value?.account!==home.account||matches.get(other.id)!==item)return modal('设备树已变化','请重新核对这两台电脑，再确认整合。')
      const gen=generation,ctx=context,valid=()=>!dead&&generation===gen&&ctx.valid()
      const upgrade=item.state==='upgrade'?{service,wait:async()=>{
        const primary=home.hosts.find(h=>h.id===home.host)?.name||'原电脑'
        notice='请保持本页打开，在「'+primary+'」的「手机连接 → 我的设备」确认。手机尾号 '+home.device.slice(-6).toUpperCase()+'，电脑尾号 '+other.id.slice(-6).toUpperCase()+'。请求 2 分钟内有效。'
        if(valid()&&panel.querySelector?.('.tree-message')?.textContent!==notice){
          draw();panel.querySelector?.('.tree-message')?.scrollIntoView?.({block:'nearest'})
        }
        await new Promise(resolve=>setTimeout(resolve,2400))
        if(!valid())throw Error('HOST_CHANGED')
      }}:null
      inFlight=true;notice=upgrade?'正在核对旧版授权和原资格…':'正在备份并整合电脑…';draw()
      try{
        const peer=await other.connect(valid)
        const joined=await consolidatePeer(home,other.id,item.account,input=>control({...ctx,valid},input,{host:home.host}),peer,upgrade)
        if(!valid())return
        value=joined;matches.delete(other.id);onImport?.(value)
        notice='已整合「'+other.name+'」。'+(service?'正在使用已有中转名额…':'请在主机分配中查看。')
        last=lastSync=0
        if(service){
          draw()
          inFlight=false
          await perform({action:'addRelayHost',id:other.id,service})
        }
      }catch(e){
        if(valid()){notice=errors[e.message]||'整合未确认。请保持两台电脑在线，重新核对。';checkedAt=0}
      }finally{if(valid()){inFlight=false;draw();panel.querySelector?.('.tree-message')?.scrollIntoView?.({block:'nearest'})}}
    }
    async function discover(saved){
      const gen=generation,ctx=context,home=value
      const valid=()=>!dead&&gen===generation&&ctx.valid()&&value?.account===home.account
      checkedAt=Date.now();checking=true
      try{
        for(const other of saved){
          if(!valid()||document.hidden||dialog||inFlight)break
          try{
            if(await recoverPeer(other,valid,async blob=>{
              if(dialog||inFlight)return
              await perform({action:'sync',blobs:[blob]},true)
              return value
            }))continue
            if(!valid()||dialog||inFlight)break
            const peer=await other.connect(valid)
            const view=await peer.call({action:'sync'})
            if(!valid())return
            const state=consolidationState(home,view)
            if(state==='sync'){
              if(!inFlight&&!dialog)await perform({action:'sync',blobs:[view.blob]},true)
            }else{
              // Only offer a shortcut for a verified peer of this controller.
              // Its seats never count as available on the current tree.
              const grant=view.billing?.hosts?.find(h=>h.id===other.id)
              const relay=state==='keep'&&view.host===other.id&&view.account!==home.account&&
                !!(grant?.linkable||view.billing?.services?.some(g=>g.active)||view.hosts.find(h=>h.id===other.id)?.grant)
              matches.set(other.id,{account:view.account,state,relay,link:!!grant?.linkable,
                canRequest:relay&&consolidationState(view,home)==='upgrade',
                needsManager:view.devices.find(d=>d.id===view.device)?.role!=='manager'})
            }
          }catch(e){
            if(valid())matches.set(other.id,{state:e.message==='PAIR_REQUIRED'?'unverified':e.message==='OLD_HOST'?'update':'offline'})
          }
        }
      }finally{if(gen===generation){checking=false;if(valid()&&!dialog)draw()}}
    }
    function draw(){
      if(!ready||dead)return
      panel.hidden=false
      panel.replaceChildren()
      const header=el(panel,'div',null,'tree-line')
      el(header,'strong',value?.name||'我的设备')
      if(value?.configured)el(header,'span',value.hosts.length+' 台主机 · '+value.devices.length+' 台控制设备','relay-muted')
      if(notice)el(panel,'p',notice,'tree-message').setAttribute('role','status')
      if(!value?.configured){
        if(local){
          muted(panel,'当前电脑尚未加入设备树。原有连接和套餐会保留。')
          const actions=el(panel,'div',null,'relay-actions')
          button(actions,'创建我的设备树',()=>modal('创建个人设备树','仅在首台创建。有旧办理凭证可一并导入。开通后可备份加密设备树，可在本机关闭。主机保留加密副本。',(name,wallet)=>perform({action:'create',name,wallet}),{fields:[['电脑名称','留空使用本机名称'],['原办理凭证（可选）','dsw_…','password']]}),true)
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
      if(!local&&mine?.role){
        const legacy=mine.role==='personal'&&value.canManageServices===true
        const role=mine.role==='manager'?'管理设备':mine.role==='limited'?'受限设备':legacy?'旧版授权 · 无管理权限':'普通设备'
        muted(panel,'本机在当前设备树的权限 · '+role)
        if(legacy&&!upgradeService(value))muted(panel,managerHint(value.hosts.find(h=>h.id===value.host)?.name||'当前电脑'))
      }
      if(value.canManageServices===false&&mine?.role){
        muted(panel,mine.role==='limited'?'这台设备只能访问当前电脑。':'可在设备页切换电脑。管理权限和服务请使用管理设备。')
        if(mine.role!=='limited')showCompanions(panel)
        return
      }
      const billing=value.billing
      showCompanions(panel)
      const manage=document.createElement('details')
      manage.className='tree-management'
      manage.open=manageOpen
      manage.ontoggle=()=>{if(manage.isConnected)manageOpen=manage.open}
      el(manage,'summary','设备树管理')
      muted(manage,'账户 · '+value.account.slice(-8)+(value.cloud?' · 云同步已开启':' · 仅本地同步'))
      const actions=el(manage,'div',null,'relay-actions')
      button(actions,'同步设备',()=>{lastSync=0;perform({action:'sync'})})
      if(local){
        button(actions,'添加电脑',()=>modal('添加自己的电脑','仅粘贴你在新电脑本机生成的请求。加入后该电脑可以管理整个账户及购买的服务期。',request=>perform({action:'approve',request}),{fields:[['新电脑请求','dtr1.…']],ok:'同意加入'}))
        button(actions,value.cloud?'关闭本机云同步':'启用本机云同步',()=>perform({action:'cloud',enabled:!value.cloud}))
        if(!value.canRename)button(actions,'重命名本机',()=>modal('修改电脑名称','建议不超过 4 个字，方便在首页切换。',name=>perform({action:'rename',name}),{fields:[['电脑名称']]}))
        if(value.roster?.soleComputer){
          button(actions,'备份与迁移',()=>modal('备份独立电脑','备份和恢复密钥可恢复个人身份及办理凭证，请分开保存。迁移前请先完成同步和待处理订单。',()=>perform({action:'exportKit'}),{ok:'生成备份'}))
          button(actions,'核对迁移回执',()=>modal('迁入已有设备树','请粘贴主电脑生成的回执。下一步会显示主账户和电脑。',response=>perform({action:'reviewMove',response}),{fields:[['迁移回执','dta1.…']],ok:'核对'}))
        }
        button(actions,'备份办理凭证',()=>modal('备份原办理页凭证','仅在安全的电脑上查看。凭证可用于管理已购服务期。',()=>perform({action:'backup'}),{ok:'显示凭证'}))
      }
      if(value.canRename){
        const editor=el(manage,'details')
        el(editor,'summary','修改设备树与设备名称')
        const account=value.account
        function entry(target,item,label){
          const line=el(editor,'div',null,'tree-line')
          el(line,'span',label+' · '+(item.name||'未命名')+' · '+item.id.slice(-6))
          button(line,'改名',()=>modal('修改'+label+'名称',target==='host'?
            '建议不超过 4 个字。仅修改设备树中的显示名称。':'新名称将在同步后显示。',name=>
              perform({action:'rename',account,target,id:item.id,name}),{fields:[[label+'名称']],rename:item,ok:'保存'}))
        }
        entry('tree',{id:account,name:value.name},'设备树')
        for(const h of value.hosts)entry('host',h,'电脑')
        for(const d of value.devices)entry('device',d,'控制设备')
      }
      const layout=el(panel,'div',null,'tree-layout')
      const offers=el(layout,'section',null,'tree-plans')
      const serviceHeader=el(offers,'div',null,'tree-line tree-service-title')
      el(serviceHeader,'h4','中转资格')
      button(serviceHeader,'刷新权益',()=>perform({action:'refresh'}))
      const groups=billing.services||[]
      if(!groups.length)muted(offers,'云中转让你在外网连接电脑。只用局域网，无需开通。')
      const offer=serviceQuote(billing)
      const supported=offer.currency==='CNY'&&[offer.priceCents,offer.maxInitialPeriods,offer.maxHosts].every(n=>Number.isSafeInteger(n)&&n>0)&&
        Number.isSafeInteger(offer.priceCents*offer.maxInitialPeriods)
      const spare=offer.maxHosts>1?'，另留 '+(offer.maxHosts-1)+' 个空位。':'。'
      if(billing.manual&&!supported)muted(offers,'报价格式暂不支持，请更新网关并刷新权益。')
      else el(offers,'p',(billing.manual?amount(offer)+' / 服务月 · ':'')+'每份资格任选 '+offer.maxHosts+' 台主机','tree-offer')
      muted(offers,'同一设备树共享，客户端和流量不限。')
      // Highlighting is only a visual aid. Never filter the roster or change
      // the service used for an order or an assignment without confirmation.
      const related=[]
      if(groups.length<2||!groups.some(g=>g.id===highlighted))highlighted=''
      function highlight(id){
        highlighted=id
        for(const {node,service,heading} of related){
          const match=!!id&&id===service
          node.setAttribute('data-highlighted',String(match))
          if(heading)heading.setAttribute('aria-pressed',String(match))
        }
      }
      const canManage=local||mine?.role==='manager'
      const plans=groups.map((group,index)=>({group,label:'资格 '+(index+1)}))
      const free=plans.filter(({group:g})=>g.active&&g.seats.length<hostLimit(billing,g)&&!(billing.closed&&g.plan==='afdian-31'))
      const available=free.length>0
      const owners=groups.length?[]:companions().map(other=>({other,item:matches.get(other.id)})).filter(entry=>entry.item?.relay)
      const bindings=plans.flatMap(plan=>plan.group.seats.map(seat=>({...plan,seat})))
      const hosts=value.hosts.map(host=>{
        const grant=billing.hosts.find(b=>b.id===host.id)
        const matches=bindings.filter(m=>m.seat.host===host.id)
        const member=matches.find(m=>m.group.active)||matches.find(m=>m.group.renewable)
        const pending=billing.applications?.find(a=>!a.service&&a.host===host.id)
        return {host,grant,member,pending,eligible:!member&&!grant?.active&&!grant?.linkable&&!grant?.legacy&&!pending}
      })
      const candidates=hosts.filter(row=>row.eligible)
      if(handoff&&handoff.account===value.account&&canManage&&Date.now()<handoff.until){
        const box=el(offers,'div',null,'tree-service')
        el(box,'strong','申请 '+handoff.id)
        muted(box,'链接限用一次，2 分钟内有效。微信付款后提交截图，审核通过后刷新权益。')
        const link=el(box,'a','打开微信赞赏办理页 →','tree-handoff')
        link.href='https://relay-pilot.blankalwaysgoeson.site/sponsor/#tree-order='+handoff.ticket
        link.rel='noopener noreferrer';link.target='_blank'
        link.onclick=()=>{link.hidden=true;handoff=null;lastCloud=Date.now();last=0;void perform({action:'refresh'},true)}
      }
      function addresses(info,h){
        if(!h.urls.length){
          if(!local&&selectHost&&h.id!==value.host)button(info,'切换主机',()=>selectHost(h)).className='tree-host-link'
          return
        }
        const details=el(info,'details')
        el(details,'summary','连接地址 · '+h.urls.length)
        for(const url of h.urls)el(details,'div',url)
        if(!local&&selectHost&&h.id!==value.host)button(details,'切换主机',()=>selectHost(h))
      }
      function checkout(box,host,group,index){
        if(!canManage||!billing.manual||!supported)return
        const service=group?.id||'',id=host?.id||'',key=service||id
        const pending=billing.applications?.find(a=>service?a.service===service:a.host===id&&!a.service)
        const quote=serviceQuote(billing,group)
        const cap=service?Math.min(group.renewable,quote.maxInitialPeriods):quote.maxInitialPeriods
        if(!pending&&(billing.closed||!cap||!service&&available))return
        const title=pending?(pending.status==='submitted'?'查看审核进度':'继续办理'):service?'续费':groups.length?'增购 '+quote.maxHosts+' 个名额':'开通中转'
        if(pending)muted(box,pending.id+(pending.status==='submitted'?' · 已提交，请勿重复支付':' · 待提交'))
        const row=el(box,'div',null,'tree-steps')
        let months=pending?.months||Math.min(quantities.get(key)||1,cap)
        const adjust=n=>{quantities.set(key,n);draw()}
        if(!pending&&cap>1)button(row,'−',()=>adjust(months-1)).disabled=months===1
        el(row,'span',months+' 个月')
        if(!pending&&cap>1)button(row,'＋',()=>adjust(months+1)).disabled=months===cap
        const target=service?'资格 '+(index+1)+' 的所有主机一起延期。':'先给「'+host.name+'」开启中转'+spare
        const open=()=>perform({action:'checkout',id,service,months,quote})
        const total=amount(quote,months)
        button(row,pending?title:title+' · '+total,pending?open:()=>modal(title,target+months+' 个服务月，共 '+total+'。微信赞赏时备注申请编号，上传截图后等待人工审核。',open,{ok:'生成申请'}),!service)
      }
      for(const [i,service] of groups.entries()){
        const box=el(offers,'div',null,'tree-service')
        const interactive=groups.length>1
        const heading=el(box,interactive?'button':'div',null,'tree-service-heading')
        const label='资格 '+(i+1)
        el(heading,'strong',label)
        if(interactive){
          heading.type='button'
          heading.setAttribute('aria-label',label+'，已分配 '+service.seats.length+' 台，高亮使用这份资格的主机')
          el(heading,'span',service.seats.length?'查看主机':'暂无主机','tree-match-label')
          heading.onclick=()=>{
            highlight(highlighted===service.id?'':service.id)
            if(!highlighted)return
            const host=related.find(item=>!item.heading&&item.service===highlighted)
            host?.node.scrollIntoView?.({block:'nearest',inline:'nearest'})
          }
          related.push({node:box,service:service.id,heading})
        }
        const seats=hostLimit(billing,service)
        el(heading,'span',service.seats.length+'/'+seats+' 台','tree-seats')
        muted(box,service.pending?'待首次激活':new Date(service.expiresAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})+(service.active?' 到期':' 已到期'))
        if(service.active){
          const allocation=el(box,'div',null,'tree-members')
          for(const seat of service.seats){
            const host=value.hosts.find(h=>h.id===seat.host)
            el(allocation,'span',(host?.name||'已离开设备树')+(seat.pending?' · 待激活':''))
          }
          if(service.seats.length<seats)el(allocation,'span','剩余 '+(seats-service.seats.length)+' 个名额','tree-free')
          const usage=el(box,'div',null,'tree-usage'),n=service.usedBytes
          el(usage,'span','本期流量 · 上传与下载合计','relay-muted')
          el(usage,'strong',n==null?'—':n>=1e9?(n/1e9).toFixed(2)+' GB':n>=1e6?(n/1e6).toFixed(1)+' MB':n>=1e3?(n/1e3).toFixed(1)+' KB':n+' B')
        }
        checkout(box,null,service,i)
      }
      // Buying adds capacity to the tree. Pick its first host only inside checkout.
      if(canManage&&billing.manual&&supported){
        for(const {host,pending} of hosts)if(pending){
          const order=el(offers,'div',null,'tree-service')
          el(order,'strong','申请中 · '+host.name)
          checkout(order,host)
        }
        if(!available&&!billing.closed&&candidates.length&&!hosts.some(row=>row.grant?.linkable)){
          const optional=groups.length||owners.length
          const buy=el(offers,optional?'details':'div',null,'tree-purchase')
          if(optional){
            el(buy,'summary',groups.length?'增购资格 · 增加 '+offer.maxHosts+' 个名额':'为当前设备树单独开通')
            buy.open=expandPurchase
            buy.ontoggle=()=>{if(buy.isConnected)expandPurchase=buy.open}
          }
          const chosen=candidates.length===1?candidates[0]:candidates.find(c=>c.host.id===firstHost)
          if(candidates.length>1){
            muted(buy,'选择第一台开启中转的主机')
            const picks=el(buy,'div',null,'tree-line')
            for(const {host} of candidates){
              const pick=button(picks,host.name,()=>{firstHost=host.id;expandPurchase=true;draw()},chosen?.host===host)
              pick.setAttribute('aria-pressed',String(host===chosen?.host))
            }
          }else muted(buy,'首先为「'+chosen.host.name+'」开启'+spare)
          if(chosen)checkout(buy,chosen.host)
        }
      }
      const section=el(layout,'section',null,'tree-allocation')
      el(section,'h4','主机分配')
      const full=!available&&groups.some(g=>g.active)&&candidates.length
      muted(section,full?'名额已满。换机先关闭一台，保留资格和到期日。':'开启占用名额，关闭释放名额，有效期不变。')
      const list=el(section,'div',null,'tree-hosts')
      function release(name,{group,seat,label}){
        const current=!local&&seat.host===value.host
        const effect=current?'如果正通过云中转访问这台主机，当前连接会断开。':'这台主机将断开云中转。'
        modal('释放「'+name+'」的名额？',effect+label+' 将空出 1 个名额。其他主机、局域网配对和到期日不变。重新开启后公网地址会变。',
          ()=>perform({action:'removeRelayHost',service:group.id,seat:seat.id}),{ok:'释放名额',cancel:'取消'})
      }
      function assign(host){
        const localOnly=host.id!==value.host&&host.cloud===false
        const choices=free.map(({group,label})=>({
          label:'使用'+label+(group.pending?' · 待首次激活':' · '+new Date(group.expiresAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})+' 到期'),
          apply:()=>perform({action:'addRelayHost',id:host.id,service:group.id})
        }))
        modal('为「'+host.name+'」开启中转？','使用现有名额，共用到期日，无需付费。'+(localOnly?
          local?'请在该电脑刷新权益完成激活。':'会尝试通过局域网激活。若电脑离线，请稍后在该电脑刷新权益。':''),null,{choices,cancel:'取消'})
      }
      function explain(host,grant,pending){
        const refresh={label:'刷新权益',apply:()=>perform({action:'refresh'})}
        const choices=[refresh]
        let reason
        if(pending)reason=pending.status==='submitted'?'申请正在审核，请勿重复付款。':'已有待提交的申请，请在「中转资格」里继续办理。'
        else if(grant?.active)reason='这台主机已绑定资格，刷新权益后查看分配状态。'
        else if(full)reason='可用名额已满。可以先关闭另一台主机的中转，或在「中转资格」中增购名额。'
        else if(billing.error)reason=errors[billing.error]||'暂时无法核对资格，请刷新权益后再试。'
        else if(hosts.some(row=>row.grant?.linkable))reason='本机有尚未绑定的资格。请先点「绑定本设备树」，再分配已有名额。'
        else if(groups.some(g=>g.active))reason='当前资格暂时无法添加主机，请刷新权益后核对。'
        else{
          reason=!billing.known?'这棵设备树还没有核对中转资格。':groups.length?'当前资格已到期，请在「中转资格」中核对续费。':'这棵设备树还没有可用的中转资格。'
          if(owners.length){
            reason+='共用已有名额无需重复购买。'
            for(const {other,item} of owners){
              if(owners.length===1)reason+=existingRelay(other,item)
              if(selectHost)choices.push({label:'切换到「'+other.name+'」',apply:()=>selectHost(other)})
            }
          }else if(!groups.length){
            reason+=local?'其他电脑已有中转时，可用同一部管理手机核对两台电脑的设备树。':'如果另一台电脑已有中转，请切换到那台电脑，在「云中转」里核对能否整合，无需重复购买。'
            if(billing.manual&&!billing.closed)reason+='首次使用可在「中转资格」中办理。'
          }
        }
        modal('「'+host.name+'」暂时无法开启中转',reason,null,{choices})
      }
      for(const {host,grant,member,pending,eligible} of hosts){
        const row=el(list,'div',null,'tree-host'),info=el(row,'div',null,'tree-host-info')
        row.dataset.hostId=host.id
        el(info,'strong',host.name+(host.id===value.host?local?' · 本机':' · 当前连接':''))
        if(member&&groups.length>1)related.push({node:row,service:member.group.id})
        const on=!!member?.group.active
        const state=member?member.label+' · '+(!on?'已到期，保留绑定':member.seat.pending?host.cloud===false?'待本机刷新':'待上线':'已分配')
          :pending?pending.status==='submitted'?'待审核':'办理中':grant?.legacy?'已有独立资格':grant?.active?'已绑定，待同步'
          :!billing.known?'待刷新权益':available?'未开启 · 可使用空位':full?'未开启 · 暂无空位':'未开启 · 暂无可用资格'
        muted(info,state)
        addresses(info,host)
        if(!canManage)continue
        if(billing.treeReady&&grant?.linkable){
          button(row,'绑定本设备树',()=>modal('绑定已有中转资格','保留原到期日，绑定后可在这棵设备树内分配名额。',()=>perform({action:'linkRelay',service:grant.linkable,id:host.id})))
        }else if(member&&!on){
          button(row,'释放名额',()=>release(host.name,member))
        }else if(!on&&!grant?.legacy&&(!eligible||!available)){
          const help=button(row,'查看原因',()=>explain(host,grant,pending))
          help.setAttribute('aria-label','查看「'+host.name+'」无法开启中转的原因')
          help.setAttribute('aria-haspopup','dialog')
        }else if(!grant?.legacy){
          const toggle=el(row,'button',null,'tree-switch')
          toggle.type='button'
          toggle.setAttribute('role','switch')
          toggle.setAttribute('aria-label',host.name+'的中转名额')
          toggle.setAttribute('aria-checked',String(on))
          toggle.onclick=()=>on?release(host.name,member):assign(host)
        }
      }
      highlight(highlighted)
      // A removed host may still hold a slot. Keep recovery outside the roster.
      for(const item of bindings)if(!hosts.some(row=>row.host.id===item.seat.host)){
        const line=el(section,'div',null,'tree-line')
        muted(line,item.label+' · 已离开设备树的主机')
        if(canManage)button(line,'释放名额',()=>release('已离开设备树的主机',item))
      }
      if(billing.closed)muted(panel,'当前暂停办理，已开通的服务继续有效。')
      if(!billing.known)muted(panel,'刷新权益后可查看已有资格和办理选项。')
      if(billing.error)muted(panel,errors[billing.error]||'云中转同步暂未完成，请稍后重试。')
      panel.append(manage)
      el(manage,'h4','我的控制设备')
      if(!value.devices.length)muted(manage,'还没有授权手机或浏览器。')
      for(const d of value.devices){
        const line=el(manage,'div',null,'tree-line')
        el(line,'span',d.name+' · '+d.id.slice(-6)+(value.device===d.id?' · 本机':''))
        if(local)button(line,'撤销',()=>modal('撤销 '+d.name,'本机立即拒绝访问，其他主机收到同步后生效。',()=>perform({action:'revoke',id:d.id})))
        if(!d.roleConflict?.length||!d.roleVersion||!canManage||value.device===d.id)continue
        // The local administrator remains able to resolve a conflict even
        // when no controller is currently a manager.
        manage.open=true
        const snapshot=value,names={manager:'管理设备',personal:'普通设备',limited:'仅限电脑'}
        const current=snapshot.hosts.find(h=>h.id===snapshot.host)
        const proposed=d.roleConflict.map(item=>roleLabel(snapshot,item,names)).join('、')
        const access=d.roleSuspended?'已暂停访问':'当前权限为'+roleLabel(snapshot,d,names)
        muted(manage,'权限冲突，'+access+'。不同电脑的选择为'+proposed+'。请确认最终权限。')
        const actions=el(manage,'div',null,'relay-actions')
        for(const role of ['limited','personal','manager']){
          const name=roleLabel(snapshot,{role,scope:current?.id},names)
          const hint=role==='manager'?'此设备将能管理设备和中转服务。':role==='personal'?'此设备可访问设备树中的所有电脑。':'此设备只能访问当前电脑。'
          button(actions,name,()=>modal('确认 '+d.name+' 的权限',proposed+' → '+name+'。'+hint,
            ()=>perform(roleCommand(snapshot,d,role)),{ok:'确认权限',cancel:'取消'}))
        }
      }
    }
    async function perform(input,quiet=false){
      if(!ready||dead||!context?.valid())return
      if(inFlight){
        if(!quiet)modal('正在同步设备树','本次操作尚未提交，请在同步完成后重试。')
        return
      }
      const ctx=context,gen=generation,valid=()=>!dead&&gen===generation&&ctx.valid()
      const post=body=>{if(!valid())throw Error('HOST_CHANGED');return api(ctx.endpoint,body,ctx.headers,credentials||'same-origin')}
      inFlight=true;last=Date.now()
      try{
        const key=local?null:await identity(false)
        if(!local&&!key){if(valid()&&!quiet)draw();return}
        let result=local?await post(input):await signed(post,key,input)
        if(!valid())return
        let activation=''
        if(!local&&input.action==='addRelayHost'&&input.id!==result.host){
          const target=root.DshDeviceHub?.companions?.(result,input.id)?.[0]
          if(target){
            try{
              const peer=await target.connect(valid)
              result=await activatePeer(result,input.id,input.service,body=>signed(post,key,body,{host:result.host}),peer)
            }catch{activation='名额已分配。若主机仍显示待上线，请在该电脑点「刷新权益」，无需再次办理。'}
            if(!valid())return
          }
        }
        if(input.action==='checkout'){
          if(!/^[\w-]{43}$/.test(result.order?.ticket)||!/^R[A-F0-9]{16}$/.test(result.order?.id))throw Error('INVALID_SERVER_RESPONSE')
          handoff={...result.order,until:Date.now()+120000,account:value.account}
          notice=''
          draw()
          panel.querySelector('.tree-handoff')?.scrollIntoView({block:'center'})
          return
        }
        if(input.action==='refresh')handoff=null
        if(result.account!==value?.account){highlighted='';matches.clear();checkedAt=0}
        if(result.account!==value?.account||['addRelayHost','removeRelayHost'].includes(input.action)){expandPurchase=false;firstHost=''}
        if(input.action==='rename')lastSync=0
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
            input.action==='prepareMove'?'在主电脑的「添加电脑」粘贴，再回来点「核对迁移回执」。10 分钟有效。':result.request?'粘贴到已有主机的「添加电脑」，再回来粘贴回执。':result.response?'请到新电脑粘贴回执。':'仅用于核对订单。恢复设备树请保管加密备份和恢复密钥。切勿发给他人。',null,
            {result:result.request||result.response||result.wallet})
          return
        }
        if(!['sync','refresh'].includes(input.action)||result.account!==value?.account||JSON.stringify(result.billing?.services)!==JSON.stringify(value?.billing?.services))quantities.clear()
        const changed=JSON.stringify({...result,blob:null})!==JSON.stringify({...value,blob:null})
        value=result
        if(value.configured&&quiet&&!result.billing.waiting&&notice==='分配已登记，请核对办理状态。')notice='已完成分配，请核对各台主机状态。'
        if(!quiet)notice=input.action==='buy'?'分配已登记，请核对办理状态。':activation||
          (input.action==='addRelayHost'?'已分配现有名额，资格到期日不变。':'')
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
        if(!quiet||!value){
          notice=errors[e.message]||'同步未完成，原有连接不受影响。请稍后重试。'
          if(input.action==='addRelayHost')notice='未确认中转是否开启，请刷新权益核对。'+notice
          draw()
        }
      }finally{
        if(valid()){inFlight=false;if(!dialog&&value?.configured&&!quiet)draw()}
      }
    }
    function tick(supported){
      const next=connection(),endpoint=next.url(local?'/relay':'/admin/api/relay').replace(/\/relay$/,'/tree')
      if(previous!==endpoint||context&&!context.valid()){reset();previous=endpoint}
      if(dead||next.connected===false||supported===false){if(ready)reset();return}
      if(supported===true&&!ready){ready=true;context={...next,endpoint};draw()}
      if(!ready||inFlight||dialog||checking||document.hidden)return
      const now=Date.now()
      if(handoff&&Date.now()>=handoff.until){handoff=null;draw()}
      if((value?.billing?.waiting||value?.billing?.applications?.length)&&!handoff&&now-lastCloud>15000){
        lastCloud=now;void perform({action:'refresh'},true)
      }else if(now-last>30000)void perform({action:'sync'},true)
      else if(now-checkedAt>30000&&!container.closest?.('[hidden],.hidden')){
        const saved=companions()
        if(saved.length&&container.getClientRects().length)void discover(saved)
      }
    }
    return {tick,managed:()=>value?.billing?.manual===true,
      assigned:()=>value?.billing?.manual&&value.billing.services?.some(s=>s.active&&s.seats.some(m=>m.host===value.host)),
      destroy(){reset();dead=true}}
  }
  root.DshAccountTree={mount,mergeRoutes,canApplyHost,claimGroup,setAddressExcluded,replacePeerRoutes,consolidationState,consolidatePeer,recoverPeer,activatePeer,signed,personalCode,enroll,control,exchange,exchangeAt,roleCommand,roleLabel}
})(typeof window==='undefined'?globalThis:window)
