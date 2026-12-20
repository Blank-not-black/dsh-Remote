/* Shared chat image lightbox. No dependencies, mobile and desktop. */
'use strict';
;(function(root){
  const english=()=>root.I18N?.lang==='en'
  let lightbox=null,stage=null,image=null,closeButton=null,hint=null,opener=null
  let resolver=null,attachmentResolver=null,capture=null,observer=null,mutation=null,generation=0,saver=null
  let currentRef=null,saveMenu=null,saveMenuRef=null,pressTimer=null,pressOrigin=null,pressPointer=null,suppressClickUntil=0
  const objectUrls=new Map()
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
  function attachmentRef(attachment){
    if(!attachment||typeof attachment!=='object')return null
    const attachmentId=String(attachment.attachmentId||'')
    if(!/^(?:sha256:)?[a-f0-9]{64}$/.test(attachmentId))return null
    // DSH modern RPC validates the whole reference, not only the storage id.
    return { attachmentId, mediaType:String(attachment.mediaType||''), bytes:Number(attachment.bytes)||0,
      width:Number(attachment.width)||0, height:Number(attachment.height)||0, ...(attachment.name?{name:String(attachment.name)}:{}) }
  }
  function attachmentHtml(attachment,label,sessionId){
    const ref=attachmentRef(attachment)
    if(!ref)return '<span class="chat-image-status">'+escape(label)+'</span>'
    const alt=escape(attachment.name||label)
    return '<button type="button" class="chat-image is-loading" data-chat-image data-chat-image-attachment="'+ref.attachmentId+'" data-chat-image-ref="'+escape(JSON.stringify(ref))+'" data-chat-image-session="'+escape(sessionId)+'" data-chat-image-alt="'+alt+'" aria-label="'+alt+'"><span class="chat-image-status">'+escape(label)+'</span></button>'
  }
  // A slow or flaky image must not look dead: show how far the body got, and let
  // the reader retry the same placeholder once it failed. Transient failures are
  // retried automatically twice; a hard failure (or a decode error) stays tappable.
  const RETRY_DELAYS=[800,2000], RETRYABLE={408:1,425:1,429:1}
  const cacheKeys=new WeakMap()
  function statusNode(button){return button?.querySelector?.('.chat-image-status')||null}
  function baseLabel(button){
    if(button?.dataset?.chatImageLabel)return button.dataset.chatImageLabel
    const value=String(statusNode(button)?.textContent||'').trim()||(english()?'Image':'图片')
    if(button?.dataset)button.dataset.chatImageLabel=value
    return value
  }
  function setProgress(button,ratio){
    if(!button?.dataset)return
    if(ratio===null||ratio===undefined||!Number.isFinite(Number(ratio))){
      button.dataset.chatImageIndeterminate='1'
      button.removeAttribute?.('data-chat-image-progress')
      return
    }
    delete button.dataset.chatImageIndeterminate
    const percent=Math.max(0,Math.min(100,Math.round(Number(ratio)*100)))
    button.dataset.chatImageProgress=String(percent)
    button.style?.setProperty?.('--chat-image-progress',percent+'%')
    const node=statusNode(button)
    if(node)node.textContent=baseLabel(button)+' '+percent+'%'
  }
  function clearProgress(button){
    if(!button?.dataset)return
    delete button.dataset.chatImageProgress
    delete button.dataset.chatImageIndeterminate
    button.removeAttribute?.('data-chat-image-progress')
    button.style?.removeProperty?.('--chat-image-progress')
  }
  async function readImageBlob(response,report){
    const reader=response?.body?.getReader?.()
    if(!reader||typeof root.Blob!=='function'){
      const blob=await response.blob()
      report(1)
      return blob
    }
    const total=Number(response.headers?.get?.('content-length'))||0
    const chunks=[];let received=0
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(!value?.length)continue
      chunks.push(value);received+=value.length
      report(total?Math.min(1,received/total):null)
    }
    report(1)
    const type=String(response.headers?.get?.('content-type')||'').split(';')[0]||'image/png'
    return new root.Blob(chunks,{type})
  }
  // A blob may be undecodable (interrupted download persisted by an older build).
  // Drop that cached entry so the next attempt fetches it again instead of failing
  // forever on the same bytes.
  function forgetCachedImage(button){
    const entry=cacheKeys.get(button)
    if(!entry)return
    cacheKeys.delete(button)
    try{root.DshImageCache?.drop?.(entry.scope,entry.id)}catch{}
  }
  // Transform the fitted bitmap rather than the page. Keep the image point
  // under the midpoint fixed even if both fingers move in the same direction.
  function bindZoom(view, picture, changed = () => {}) {
    const points = new Map()
    let scale = 1, x = 0, y = 0, base, dragged = false, blockUntil = 0
    function measure() {
      const rect = picture.getBoundingClientRect?.()
      const w = rect?.width / scale || picture.naturalWidth
      const h = rect?.height / scale || picture.naturalHeight
      const cx = rect ? rect.left + rect.width/2 - x : view.clientWidth/2
      const cy = rect ? rect.top + rect.height/2 - y : view.clientHeight/2
      const style = root.getComputedStyle?.(view)
      const pad = side => parseFloat(style?.[side]) || 0
      return { w,h,cx,cy, vw:view.clientWidth-pad('paddingLeft')-pad('paddingRight'),
        vh:view.clientHeight-pad('paddingTop')-pad('paddingBottom') }
    }
    function paint(size, next, dx, dy) {
      const limit = (value, bound) => Math.max(-bound, Math.min(bound, value))
      scale = next
      x = next === 1 ? 0 : limit(dx, Math.max(0, (size.w*scale-size.vw)/2))
      y = next === 1 ? 0 : limit(dy, Math.max(0, (size.h*scale-size.vh)/2))
      picture.style.transform = scale === 1 ? '' : 'translate3d('+x+'px,'+y+'px,0) scale('+scale+')'
      changed(scale)
    }
    function reset() {
      points.clear()
      base = null
      paint({},1,0,0)
    }
    function zoomFrom(origin, focus, next) {
      const ratio = next/origin.scale
      paint(origin, next, focus.x-origin.cx-(origin.focus.x-origin.cx-origin.x)*ratio,
        focus.y-origin.cy-(origin.focus.y-origin.cy-origin.y)*ratio)
    }
    function toggle(event) {
      if (event && (Date.now() < blockUntil || Date.now() < suppressClickUntil)) return
      if (scale > 1) return reset()
      const size = measure()
      const focus = {x:event?.clientX ?? size.cx, y:event?.clientY ?? size.cy}
      zoomFrom({...size,focus,x,y,scale},focus,2)
    }
    function focus() {
      const [a,b] = points.values()
      return b ? {x:(a.x+b.x)/2, y:(a.y+b.y)/2, distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))} : a
    }
    function rebase() {
      base = points.size ? {...measure(), focus:focus(), x,y,scale} : null
    }
    view.addEventListener('pointerdown', e => {
      if ((e.button != null && e.button !== 0) || !picture.naturalWidth || points.size >= 2) return
      if (!points.size) dragged = false
      points.set(e.pointerId,{x:e.clientX,y:e.clientY})
      if (points.size === 2) { cancelPress(); dragged = true }
      try { e.target.setPointerCapture?.(e.pointerId) } catch {}
      rebase()
    })
    view.addEventListener('pointermove', e => {
      if (!points.has(e.pointerId)) return
      points.set(e.pointerId,{x:e.clientX,y:e.clientY})
      const center = focus()
      if (!dragged && Math.hypot(center.x-base.focus.x,center.y-base.focus.y) < 6) return
      dragged = true
      cancelPress()
      const ratio = points.size === 2 ? center.distance/base.focus.distance : 1
      zoomFrom(base,center,Math.max(1,Math.min(8,base.scale*ratio)))
    })
    function end(e) {
      if (!points.delete(e.pointerId)) return
      if (dragged) blockUntil = Date.now()+360
      rebase()
    }
    for (const type of ['pointerup','pointercancel','lostpointercapture']) view.addEventListener(type,end)
    view.addEventListener('click', e => {
      if (Date.now() < blockUntil) { e.preventDefault(); e.stopImmediatePropagation() }
    },true)
    picture.addEventListener('dblclick', e => { e.preventDefault(); toggle(e) })
    view.addEventListener('wheel', e => {
      if (scale <= 1) return
      e.preventDefault()
      paint(measure(),scale,x-e.deltaX,y-e.deltaY)
    },{passive:false})
    root.addEventListener?.('resize',reset)
    return {reset,toggle}
  }
  let zoom
  function labels(scale=1){
    if(!lightbox)return
    lightbox.classList.toggle('is-zoomed',scale>1)
    lightbox.setAttribute('aria-label',english()?'Image preview':'图片预览')
    if(closeButton)closeButton.setAttribute('aria-label',english()?'Close':'关闭')
    if(hint)hint.textContent=scale>1 ? Math.round(scale*100)+'% · '+(english()?'Drag to pan · double-tap to fit':'拖动查看 · 双击还原') :
      (english()?'Pinch or double-tap to zoom · tap outside to close':'双指缩放或双击放大 · 点空白处关闭')
  }
  function toggleZoom(){zoom?.toggle()}
  function isOpen(){return !!lightbox&&!lightbox.classList.contains('hidden')}
  function open(src,alt='',ref=null){
    if(!src||!elements())return
    opener=root.document.activeElement||null
    currentRef=ref||null
    image.src=src
    image.alt=alt||(english()?'Image':'图片')
    lightbox.classList.remove('hidden')
    root.document.body?.classList.add('image-preview-open')
    zoom.reset()
    root.requestAnimationFrame?.(()=>lightbox.focus?.({preventScroll:true}))
  }
  function close(){
    if(!lightbox||lightbox.classList.contains('hidden'))return
    closeSaveMenu()
    zoom.reset()
    lightbox.classList.add('hidden')
    root.document.body?.classList.remove('image-preview-open')
    image.removeAttribute?.('src')
    const target=opener;opener=null
    target?.focus?.({preventScroll:true})
  }
  function descriptorFor(trigger){
    if(!trigger)return null
    const attachmentId=trigger.dataset?.chatImageAttachment
    if(attachmentId){
      let ref=null
      try{ref=JSON.parse(trigger.dataset.chatImageRef||'null')}catch{}
      return {kind:'attachment',attachmentId,sessionId:trigger.dataset.chatImageSession||'',name:(ref&&ref.name)||trigger.dataset.chatImageAlt||'',mediaType:ref?.mediaType||''}
    }
    const path=trigger.dataset?.chatImagePath
    return path?{kind:'path',path,name:trigger.dataset.chatImageAlt||''}:null
  }
  function cancelPress(){
    if(pressTimer){clearTimeout(pressTimer);pressTimer=null}
    pressOrigin=null;pressPointer=null
  }
  function closeSaveMenu(){
    if(!saveMenu||saveMenu.classList.contains('hidden'))return false
    saveMenu.classList.add('hidden');saveMenuRef=null;return true
  }
  function openSaveMenu(ref){
    if(!saveMenu||!ref)return
    saveMenuRef=ref
    saveMenu.classList.remove('hidden')
  }
  async function saveRef(ref){
    if(!ref)return
    try{
      if(saver)return await saver(ref)
      // Browser shells without a host-specific saver can still keep the rendered image.
      const src=image?.src
      if(!src)return
      const link=root.document.createElement('a')
      link.href=src;link.download=(ref.name||'image').replace(/[\\/\x00-\x1f]/g,'_').slice(0,200)||'image'
      root.document.body.append(link);link.click();link.remove()
    }catch{}
  }
  // Markdown images may point at a local file. The host shell supplies an authenticated
  // request for that path; load lazily and swap the placeholder for a real previewable image.
  function configure(options={}){
    if(typeof options.resolvePath==='function')resolver=options.resolvePath
    if(typeof options.resolveAttachment==='function')attachmentResolver=options.resolveAttachment
    if(typeof options.capture==='function')capture=options.capture
    if(typeof options.save==='function')saver=options.save
    if(!mutation&&typeof root.MutationObserver==='function'&&root.document?.body){
      // History renders (paging, streaming, cache restore) replace nodes without a full render call.
      mutation=new root.MutationObserver(records=>{
        for(const record of records){
          for(const node of record.addedNodes)if(node?.nodeType===1)hydrate(node)
          if(record.removedNodes?.length)Promise.resolve().then(()=>{
            for(const [button,url] of objectUrls)if(button.isConnected===false){root.URL?.revokeObjectURL?.(url);objectUrls.delete(button)}
          })
        }
      })
      mutation.observe(root.document.body,{childList:true,subtree:true})
    }
    hydrate(root.document)
  }
  function watcher(){
    if(observer)return observer
    if(typeof root.IntersectionObserver!=='function')return null
    observer=new root.IntersectionObserver(entries=>{
      for(const entry of entries){
        if(!entry.isIntersecting)continue
        observer.unobserve(entry.target)
        void loadPathImage(entry.target)
      }
    },{rootMargin:'320px'})
    return observer
  }
  function hydrate(scope){
    if((!resolver&&!attachmentResolver)||!scope?.querySelectorAll)return
    const candidates=[...(scope.matches?.('[data-chat-image][data-chat-image-path]')||scope.matches?.('[data-chat-image][data-chat-image-attachment]')?[scope]:[]),...scope.querySelectorAll('[data-chat-image][data-chat-image-path]'),...scope.querySelectorAll('[data-chat-image][data-chat-image-attachment]')]
    for(const button of candidates){
      if(button.dataset.chatImageAttachment?!attachmentResolver:!resolver)continue
      if(button.dataset.chatImageLoading||button.dataset.chatImageLoaded)continue
      button.dataset.chatImageLoading='1'
      const watch=watcher()
      if(watch)watch.observe(button)
      else void loadPathImage(button)
    }
  }
  async function loadPathImage(button){
    const path=button.dataset.chatImagePath
    const attachmentId=button.dataset.chatImageAttachment
    let attachment=null
    if(attachmentId){
      try{const parsed=JSON.parse(button.dataset.chatImageRef||'null');if(parsed&&parsed.attachmentId===attachmentId)attachment=parsed}catch{}
      if(!attachment)attachment={attachmentId}
    }
    if(attachmentId?!attachmentResolver:(!path||!resolver))return
    const identity=capture?.(),version=generation
    const valid=()=>version===generation&&button.isConnected!==false&&(!identity||identity.valid())
    if(button.classList.contains('is-error')){button.classList.remove('is-error');button.removeAttribute?.('title');delete button.dataset.chatImageAttempts}
    button.dataset.chatImageLoading='1'
    button.classList.add('is-loading');button.classList.remove('is-loaded','is-error')
    baseLabel(button)
    setProgress(button,attachmentId?null:0)
    try{
      let url
      if(root.DshImageCache&&identity?.scope){
        // Scope includes the connection credential hash; attachments are also session-scoped.
        const request=attachmentId?null:await resolver(path)
        if(!valid())return
        const target=typeof request==='string'?{url:request}:request||{}
        const id=attachmentId?JSON.stringify(['attachment',button.dataset.chatImageSession,attachmentId]):JSON.stringify(['path',target.url])
        cacheKeys.set(button,{scope:identity.scope,id})
        const value=await root.DshImageCache.load(identity.scope,id,async cached=>{
          if(!valid())throw Error('stale image')
          if(attachmentId){
            const result=await attachmentResolver(attachment,button.dataset.chatImageSession)
            if(result?.attachment?.attachmentId!==attachment.attachmentId||!/^image\/(?:png|jpeg|webp|gif)$/.test(result.attachment.mediaType)||typeof result.data!=='string'||!result.data||result.data.length>16*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(result.data))throw Object.assign(Error('invalid image attachment'),{status:422})
            const binary=root.atob(result.data),bytes=new Uint8Array(binary.length)
            for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i)
            return {blob:new root.Blob([bytes],{type:result.attachment.mediaType})}
          }
          const headers={...target.headers}
          if(cached?.etag)headers['If-None-Match']=cached.etag
          else if(cached?.lastModified)headers['If-Modified-Since']=cached.lastModified
          const read=async signal=>{
            const response=await (root.fetch||fetch)(target.url,{headers,signal,cache:'no-cache'})
            if(response.status===304&&cached)return cached
            if(!response.ok)throw Object.assign(Error('HTTP '+response.status),{status:response.status})
            const blob=await readImageBlob(response,ratio=>{if(valid())setProgress(button,ratio)})
            return {blob,etag:response.headers?.get?.('etag'),lastModified:response.headers?.get?.('last-modified')}
          }
          return root.DshNetwork?.readWithDeadline?root.DshNetwork.readWithDeadline(read,45000):read(root.AbortSignal?.timeout?.(45000))
        },{revalidate:!attachmentId,valid})
        if(!valid())return
        url=root.URL.createObjectURL(value.blob)
        objectUrls.set(button,url)
      }else if(attachmentId){
        const result=await attachmentResolver(attachment,button.dataset.chatImageSession)
        if(result?.attachment?.attachmentId!==attachment.attachmentId||!/^image\/(?:png|jpeg|webp|gif)$/.test(result.attachment.mediaType)||typeof result.data!=='string'||!result.data||result.data.length>16*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(result.data))throw Object.assign(Error('invalid image attachment'),{status:422})
        url='data:'+result.attachment.mediaType+';base64,'+result.data
      }else{
        const source=await resolver(path)
        const request=typeof source==='string'?{url:source}:source||{}
        const response=await (root.fetch||fetch)(request.url,{headers:request.headers||{}})
        if(!response.ok)throw Object.assign(Error('HTTP '+response.status),{status:response.status})
        const blob=await readImageBlob(response,ratio=>{if(valid())setProgress(button,ratio)})
        if(!blob||!blob.size)throw new Error('empty image')
        url=root.URL?.createObjectURL?root.URL.createObjectURL(blob):''
        if(!url)throw new Error('no blob url')
        objectUrls.set(button,url)
      }
      if(!valid()){release(button);return}
      clearProgress(button)
      const node=root.document.createElement('img')
      node.src=url;node.alt=button.dataset.chatImageAlt||'';node.draggable=false;node.loading='lazy'
      node.addEventListener('error',()=>{forgetCachedImage(button);pathImageFailed(button,Error('image decode failed'))})
      node.addEventListener('load',()=>{button.classList.remove('is-loading');button.classList.add('is-loaded')})
      button.replaceChildren(node)
      button.dataset.chatImageLoaded='1'
      delete button.dataset.chatImageLoading
    }catch(error){
      if(!valid())return
      release(button)
      clearProgress(button)
      const status=Number(error?.status)||0
      const transient=!status||RETRYABLE[status]===1||status>=500
      const attempts=Number(button.dataset.chatImageAttempts||0)
      if(transient&&attempts<RETRY_DELAYS.length){
        button.dataset.chatImageAttempts=String(attempts+1)
        const wait=RETRY_DELAYS[attempts]
        await new Promise(done=>{const timer=root.setTimeout||(typeof setTimeout==='function'?setTimeout:null);if(!timer){done();return}timer(done,wait)})
        if(!valid())return
        return loadPathImage(button)
      }
      pathImageFailed(button,error)
    }
  }
  function release(button){const url=objectUrls.get(button);if(url)root.URL?.revokeObjectURL?.(url);objectUrls.delete(button)}
  function reset(){generation++;close();closeSaveMenu();for(const button of objectUrls.keys())release(button)}
  async function retryImage(button){
    if(!button||button.dataset.chatImageLoaded||button.dataset.chatImageLoading)return
    delete button.dataset.chatImageAttempts
    button.classList.remove('is-error')
    button.removeAttribute?.('title')
    await loadPathImage(button)
  }
  function pathImageFailed(button,error){
    release(button)
    clearProgress(button)
    button.classList.remove('is-loading')
    button.classList.add('is-error')
    delete button.dataset.chatImageLoading
    delete button.dataset.chatImageLoaded
    const detail=String(error?.message||'').trim()
    if(detail&&button.setAttribute)button.setAttribute('title',detail.slice(0,200))
    const status=button.querySelector?.('.chat-image-status')
    if(status)status.textContent=english()?'Image failed · tap to retry':'图片加载失败 · 点击重试'
  }
  function elements(){
    if(lightbox)return lightbox
    lightbox=root.document?.getElementById('image-lightbox')
    if(!lightbox)return null
    stage=lightbox.querySelector('[data-image-lightbox-stage]')
    image=lightbox.querySelector('[data-image-lightbox-img]')
    closeButton=lightbox.querySelector('[data-image-lightbox-close]')
    hint=lightbox.querySelector('[data-image-lightbox-hint]')
    closeButton?.addEventListener('click',close)
    lightbox.addEventListener('click',event=>{const target=event.target;if(target===lightbox||target===stage)close()})
    stage?.addEventListener('click',event=>{if(event.target===stage)close()})
    zoom=bindZoom(stage,image,labels)
    root.document.addEventListener('keydown',event=>{if(event.key==='Escape'&&isOpen()){event.preventDefault?.();if(closeSaveMenu())return;close()}})
    // A long press opens a two-action sheet; the preview click below is suppressed after it.
    saveMenu=root.document.getElementById('image-save-menu')
    if(!saveMenu){
      saveMenu=root.document.createElement('div')
      saveMenu.id='image-save-menu'
      saveMenu.className='image-save-menu hidden'
      saveMenu.setAttribute('role','menu')
      saveMenu.innerHTML='<button type="button" role="menuitem" data-image-save-action="save"></button><button type="button" role="menuitem" data-image-save-action="cancel"></button>'
      const mount = root.document.body
      if (mount && typeof mount.appendChild === 'function') mount.appendChild(saveMenu)
      else if (mount && typeof mount.append === 'function') mount.append(saveMenu)
      saveMenu.addEventListener('click',event=>{
        const action=event.target?.closest?.('[data-image-save-action]')?.dataset.imageSaveAction
        if(!action)return
        event.preventDefault?.();event.stopPropagation?.()
        const ref=saveMenuRef
        closeSaveMenu()
        if(action==='save')void saveRef(ref)
      })
    }
    const saveLabel=saveMenu.querySelector('[data-image-save-action="save"]'),cancelLabel=saveMenu.querySelector('[data-image-save-action="cancel"]')
    if(saveLabel)saveLabel.textContent=english()?'Save image':'保存图片'
    if(cancelLabel)cancelLabel.textContent=english()?'Cancel':'取消'
    root.document.addEventListener('pointerdown',event=>{
      if(event.button!==undefined&&event.button!==0)return
      if(saveMenu&&!saveMenu.classList.contains('hidden'))return
      const trigger=event.target?.closest?.('[data-chat-image]')
      const inPreview=event.target===image
      if(!trigger&&!inPreview)return
      if(pressTimer){cancelPress();return}
      const ref=inPreview?currentRef:descriptorFor(trigger)
      if(!ref)return
      pressPointer=event.pointerId
      pressOrigin={x:event.clientX,y:event.clientY}
      pressTimer=setTimeout(()=>{pressTimer=null;suppressClickUntil=Date.now()+900;openSaveMenu(ref)},520)
    },true)
    root.document.addEventListener('pointermove',event=>{
      if(!pressTimer||!pressOrigin)return
      if(Math.hypot(event.clientX-pressOrigin.x,event.clientY-pressOrigin.y)>10)cancelPress()
    },true)
    root.document.addEventListener('pointerup',cancelPress,true)
    root.document.addEventListener('pointercancel',cancelPress,true)
    root.document.addEventListener('contextmenu',event=>{
      if(event.target?.closest?.('[data-chat-image]')||event.target===image)event.preventDefault?.()
    })
    // Chat images live inside rendered history: delegate instead of rebinding per message.
    root.document.addEventListener('click',event=>{
      if(Date.now()<suppressClickUntil)return
      const trigger=event.target?.closest?.('[data-chat-image]')
      if(!trigger)return
      // A failed placeholder is a retry button, not a preview.
      if(trigger.classList.contains('is-error')){event.preventDefault?.();event.stopPropagation?.();void retryImage(trigger);return}
      const img=trigger.querySelector?.('img')
      if(img?.src)open(img.src,img.alt||'',descriptorFor(trigger))
    })
    return lightbox
  }
  root.DshImagePreview={open,close,isOpen,zoom:toggleZoom,bindZoom,mount:elements,configure,hydrate,attachmentHtml,reset,closeSaveMenu,retry:retryImage}
  root.document?.addEventListener('DOMContentLoaded',()=>{elements();hydrate(root.document)})
})(typeof window==='undefined'?globalThis:window)
