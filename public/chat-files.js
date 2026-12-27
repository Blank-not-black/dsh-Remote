/* Session attachments use Host receipts and verified references. */
(function(root,factory){const api=factory(root);if(typeof module==='object')module.exports=api;root.DshChatFiles=api})(typeof window!=='undefined'?window:globalThis,(root)=>{
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
 function relativePath(path) {
  return typeof path==='string' && !!path && path.length<=4096 && !/[\x00-\x1f]/.test(path) && !/^(?:[a-z][a-z0-9+.-]*:|[\\/]|#|\?)/i.test(path)
   && !/^[a-f0-9]{64}$/i.test(path) && !/[?#]/.test(path)
   && (/^\.{1,2}[\\/]/.test(path) || /(?:^|[\\/])[^\\/]+\.[^\\/.]+$/.test(path))
 }
 function pathOf(value,cwd='') {
  if(typeof value!=='string'||value.length>4096||/[\x00-\x1f]/.test(value))return ''
  let path=value.trim()
  if(/^file:/i.test(path)){try{const u=new URL(path);if(u.hostname&&u.hostname!=='localhost')return '';path=decodeURIComponent(u.pathname);if(/^\/[a-z]:\//i.test(path))path=path.slice(1)}catch{return ''}}
  if(/[\x00-\x1f]/.test(path))return ''
  if(/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path))return path
  if(relativePath(path)){const base=pathOf(cwd);if(base)return base.replace(/[\\/]+$/,'')+'/'+path}
  return ''
 }

 function render(block) {
  const a=block.attachment||block,raw=a.path||block.path||''
  const candidate = typeof a.attachmentId === 'string' ? a.attachmentId.replace(/^sha256:/, '') : ''
  const path=pathOf(raw)||(relativePath(raw)?raw:''),id=/^[a-f0-9]{64}$/.test(candidate)?candidate:''
  const name=a.name||block.name||'file'
  const preview=path&&/\.(?:txt|md|markdown|log|json|jsonl|js|ts|py|css|html|htm|xml|yaml|yml|toml)$/i.test(name||path)&&Number(a.bytes??block.bytes??0)<=1048576
  return `<div class="chat-file"><span class="chat-file-name">📎 ${esc(name)} <small>${esc(a.bytes??block.bytes??'')} bytes</small></span>${preview?`<button type="button" data-dsh-preview="1" data-dsh-file-path="${esc(path)}" data-dsh-file-name="${esc(name)}">预览</button>`:''}${id||path?`<button type="button" ${id?'data-dsh-attachment="'+esc(id)+'"':''} ${path?'data-dsh-file-path="'+esc(path)+'"':''} data-dsh-file-name="${esc(name)}">下载文件</button>`:''}</div>`
 }
 async function trackDownload(id,control,c) {
  // New shells expose DownloadManager state; older shells keep their enqueue-only contract.
  for (;;) {
   await new Promise(resolve=>setTimeout(resolve,1000))
   if(!c.valid() || control.isConnected===false)return
   const status=JSON.parse(root.NativeFile.getFileDownloadStatus(String(id))||'{}')
   if(status.phase==='complete'){
    control.textContent='下载完成 · 再次下载'
    c.notice('下载完成：下载/dsh-remote/'+status.name,'ok');return
   }
   if(status.phase==='error')throw Error(status.error||'下载失败，请重试')
   if(status.phase==='unknown')throw Error('系统下载任务已移除，请重试')
   control.textContent=status.phase==='paused'?'下载暂停，等待网络…':'下载中…'
  }
 }
 function bind(target,config){target.addEventListener('click',async event=>{
  const control=event.target.closest?.('[data-dsh-file-path],[data-dsh-attachment]')
  if(!control||!target.contains(control)||control.getAttribute('aria-busy')==='true')return
  event.preventDefault()
  const c=config(),id=control.dataset.dshAttachment,path=pathOf(control.dataset.dshFilePath,c.cwd)
  if(!c.valid())return
  if(!id&&!path){c.notice('无法定位文件，请核对当前会话的工作目录','err');return}
  const name=(control.dataset.dshFileName||path.split(/[\\/]/).pop()||'download').replace(/[\\/\x00-\x1f]/g,'_')
  if(control.dataset.dshPreview){if(c.preview)await c.preview(path,name);return}
  const makeUrl=attachment=>{
   const url=new URL(c.server+(attachment?'/remote/api/session-file':'/fs/file'),root.location?.href)
   if(attachment){url.searchParams.set('sessionId',c.sessionId);url.searchParams.set('attachmentId',id)}
   else url.searchParams.set('path',path)
   return url
  }
  const head=url=>fetch(url,{method:'HEAD',redirect:'error',headers:c.headers,signal:AbortSignal.timeout(15000)})
  const original=control.textContent
  control.setAttribute('aria-busy','true')
  try{
   let url=makeUrl(!!id),response=await head(url)
   if(!c.valid())return
   // Only an explicit host path can back up an unsupported attachment endpoint.
   if(id&&path&&[404,405,501,503].includes(response.status)){
    url=makeUrl(false);response=await head(url);if(!c.valid())return
   }
   if(!response.ok)throw Error(response.status===403?'主机不允许下载这个文件':response.status===404?'文件不存在或不属于当前会话':[405,501,503].includes(response.status)?'主机版本暂不支持附件下载，请更新主机插件':'文件下载失败（HTTP '+response.status+'）')
   if(c.native){
    if(!root.NativeFile?.downloadToDownloads)throw Error('当前 App 不支持系统下载，请更新 App')
    const task=root.NativeFile.downloadToDownloads(url.href,name,c.token)
    if(root.NativeFile.getFileDownloadStatus&&!task)throw Error('系统下载未能启动，请重试')
    c.notice('已交给系统下载，请在下载目录查看','ok')
    if(root.NativeFile.getFileDownloadStatus&&task){
     control.textContent='下载中…'
     await trackDownload(task,control,c)
    }
   }else{
    const href=await root.DshNetwork.downloadHref(url,c.token,c.valid)
    const link=document.createElement('a');link.href=href;link.download=name;link.referrerPolicy='no-referrer'
    document.body.append(link);link.click();link.remove()
    c.notice('已交给浏览器下载，请在下载目录查看','ok')
   }
  }catch(error){
   if(c.valid()){control.textContent=original;c.notice(error.message,'err')}
  }finally{control.removeAttribute('aria-busy')}
 })}
 const MAX_UPLOAD_BYTES = 30_000_000
 const BASIC_UPLOAD_BYTES = 5_000_000
 const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024
 const MAX_DRAFT_FILES = 20
 const tr = (zh, en) => root.I18N?.lang === 'en' ? en : zh
 const basicSizeError = () => tr('基础中转的对话附件每个最多 5 MB', 'Basic relay allows up to 5 MB per chat attachment')

 async function staticRasterType(file) {
  const header = new Uint8Array(await file.slice(0, 32).arrayBuffer())
  const ascii = (data, start, count) => String.fromCharCode(...data.subarray(start, start + count))
  if (header[0] === 255 && header[1] === 216 && header[2] === 255) return 'image/jpeg'
  if (ascii(header, 0, 4) === 'RIFF' && ascii(header, 8, 4) === 'WEBP') {
   const chunk = ascii(header, 12, 4)
   if (chunk === 'VP8 ' || chunk === 'VP8L' || (chunk === 'VP8X' && !(header[20] & 2))) return 'image/webp'
  }
  if (header[0] !== 137 || ascii(header, 1, 3) !== 'PNG') return ''
  // The animation control chunk must precede the first PNG image data.
  for (let offset = 8, count = 0; offset + 8 <= file.size && count < 128; count++) {
   const chunk = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer())
   const kind = ascii(chunk, 4, 4)
   if (kind === 'IDAT') return 'image/png'
   if (kind === 'acTL' || kind === 'IEND') return ''
   offset += new DataView(chunk.buffer).getUint32(0) + 12
  }
  return ''
 }

 async function compressImage(file, limit) {
  if (file.size <= limit) return file
  if (!root.createImageBitmap || file.size > 64 * 1024 * 1024) return null
  let image
  try {
   const type = await staticRasterType(file)
   if (!type) return null
   image = await root.createImageBitmap(file)
   if (image.width * image.height > 64_000_000) return null
   const canvas = root.document.createElement('canvas')
   const drawing = canvas.getContext('2d')
   let scale = Math.min(1, 3072 / Math.max(image.width, image.height))
   const formats = type === 'image/png' ? ['image/png', 'image/webp'] : [type]
   for (let attempt = 0; attempt < 5; attempt++, scale *= .72) {
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    drawing.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const format of formats) {
     for (const quality of format === 'image/png' ? [undefined] : [.9, .76, .6]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, format, quality))
      if (blob?.type !== format) break
      if (blob.size && blob.size <= limit) {
       const name = format === type ? file.name : file.name.replace(/\.[^./\\]+$/, '') + '.webp'
       return new root.File([blob], name, { type: format, lastModified: file.lastModified })
      }
     }
    }
   }
  } catch {} finally { image?.close() }
  return null
 }

 const compressedLabel = (before, after) => {
  const sizes = [before.size, after.size].map(bytes => (bytes / 1_000_000).toFixed(2) + ' MB')
  return tr('图片已压缩', 'Image compressed') + ' · ' + sizes.join(' → ')
 }

 const uploadLimit = scope => Number.isSafeInteger(scope.fileLimit) && scope.fileLimit >= 0
  ? Math.min(scope.fileLimit, MAX_UPLOAD_BYTES - 1) : MAX_UPLOAD_BYTES - 1
 function uploadSizeError(file, scope) {
  const limit = uploadLimit(scope)
  if (file.size <= limit) return ''
  if (limit === BASIC_UPLOAD_BYTES) return basicSizeError()
  if (limit === MAX_UPLOAD_BYTES - 1) return tr('文件须小于 30 MB', 'Each file must be smaller than 30 MB')
  const size = (limit / 1_000_000).toLocaleString(root.I18N?.lang === 'en' ? 'en' : 'zh', { maximumFractionDigits: 6 }) + ' MB'
  return tr('对话附件每个最多 ' + size, 'Each chat attachment can be up to ' + size)
 }

 function submissionEvent(event) {
  if (!Number.isSafeInteger(event?.seq)) return null
  const data = event.data || {}
  if (event.type === 'turn/start' || event.type === 'turn/end') {
   return { type: event.type, turn: data.turn, reason: data.reason?.kind }
  }
  if (event.type === 'agent/inbox/spliced' && Array.isArray(data.inserted) && Number.isSafeInteger(data.start)) {
   return {
    type: event.type, target: data.target, start: data.start, removed: data.removedCount || 0,
    inserted: data.inserted.map(message => message?.source?.rpcId), outcome: data.outcome,
   }
  }
  if (event.type === 'user/message') {
   const message = data.message ?? data
   if (message.source?.rpcId && Array.isArray(message.content)
    && message.content.some(block => block?.type === 'file' && block.attachment?.attachmentId)) {
    return { type: event.type, requestId: message.source.rpcId }
   }
  }
  return null
 }

 function submissionPhase(requestId, events) {
  if (!requestId) return 'accepted'
  let activeTurn, target, index = -1, claimedTurn, admittedTurn
  let inHistory = false
  for (const event of events) {
   if (event.type === 'turn/start') activeTurn = event.turn
   if (event.type === 'agent/inbox/spliced') {
    if (target === event.target && index >= event.start) {
     if (index < event.start + event.removed) {
      if (event.outcome === 'canceled' && !inHistory) return 'canceled'
      index = -1
      claimedTurn = activeTurn
     } else index += event.inserted.length - event.removed
    }
    const insertedAt = event.inserted.indexOf(requestId)
    if (insertedAt !== -1) {
     target = event.target
     index = event.start + insertedAt
     claimedTurn = undefined
    }
   }
   if (event.type === 'user/message' && event.requestId === requestId) {
    inHistory = true
    admittedTurn = activeTurn
   }
   if (event.type === 'turn/end') {
    if (event.turn === activeTurn) activeTurn = undefined
    const matchingTurn = inHistory ? admittedTurn : claimedTurn
    if (matchingTurn !== undefined && event.turn === matchingTurn) {
     if (['error', 'failed', 'blocked', 'rejected', 'max-tokens'].includes(event.reason)) {
      return inHistory ? 'history-failed' : 'failed'
     }
     if (inHistory) return 'history'
    }
   }
  }
  return inHistory ? 'history' : 'queued'
 }

 function submissionLabel(phase) {
  switch (phase) {
   case 'history': return tr('附件已进入会话历史', 'Attachments are in the conversation history')
   case 'history-failed': return tr('本轮失败，附件已保留在会话历史', 'The turn failed. Attachments are in the conversation history.')
   case 'failed': return tr('本轮失败，附件未进入会话历史', 'The turn failed before the attachments reached history')
   case 'canceled': return tr('含附件的消息已从队列移除', 'The message with attachments was removed from the queue')
   case 'accepted': return tr('主机已接收附件消息，请在会话历史中查看', 'The Host accepted the message. Check the conversation history.')
   default: return tr('附件消息已提交，等待写入会话历史', 'The message with attachments is queued for the conversation history.')
  }
 }

 function bindComposer({ button, input, list, capture, allowed, notice, onPick }) {
  let pickedScope, controller, rendered, preparing
  let submission
  const submissionEvents = new Map()
  let pending = []

  function refresh() {
   button.classList.toggle('hidden', !allowed())
   button.disabled = !!(controller || preparing)
   list.classList.toggle('hidden', pending.length === 0 && !submission)
   const phase = submission?.phase
   const html = pending.map(({ file }, index) => `
    <span class="composer-file" title="${esc(file.name)}">
      <span>${esc(file.name)}</span>
      <button type="button" data-remove-chat-file="${index}" aria-label="${esc(tr('移除文件', 'Remove file') + ' ' + file.name)}"${controller ? ' disabled' : ''}>×</button>
    </span>`).join('') + (controller && pending.length ? `<span>${tr('正在上传文件…', 'Uploading files…')}</span>` : '')
    + (phase ? `<span class="composer-file-status" role="status" data-phase="${phase}">${esc(submissionLabel(phase))}</span>` : '')
   if (rendered !== html) list.innerHTML = rendered = html
  }

  function reconcileSubmission() {
   if (!submission) return
   const events = [...submissionEvents.keys()].sort((a, b) => a - b)
   const phase = submissionPhase(submission.requestId, events.map(seq => submissionEvents.get(seq)))
   if (phase === 'queued' && submission.phase !== 'queued') return
   if (phase !== submission.phase) { submission.phase = phase; refresh() }
  }

  button.addEventListener('click', () => {
   if (!allowed() || controller || preparing) return
   pickedScope = capture()
   onPick?.()
   input.click()
  })
  input.addEventListener('change', async () => {
   const chosen = Array.from(input.files || [])
   input.value = ''
   const scope = pickedScope
   pickedScope = null
   if (!scope?.valid() || !allowed()) return
   const batch = preparing = {}
   refresh()
   try {
    for (const original of chosen) {
     if (pending.length >= MAX_DRAFT_FILES) {
      notice(tr('每条消息最多添加 20 个文件', 'Add up to 20 files per message'), 'err')
      break
     }
     const limit = uploadLimit(scope)
     const file = original.size > limit ? await compressImage(original, limit) : original
     if (preparing !== batch || !scope.valid() || !allowed()) return
     if (!file) {
      notice(uploadSizeError(original, scope) + ' · ' + original.name, 'err')
      continue
     }
     if (file !== original) notice(compressedLabel(original, file), 'ok')
     pending.push({ file })
    }
   } finally {
    if (preparing === batch) { preparing = null; refresh() }
   }
  })
  list.addEventListener('click', event => {
   const remove = event.target.closest?.('[data-remove-chat-file]')
   if (!remove || controller) return
   pending.splice(Number(remove.dataset.removeChatFile), 1)
   refresh()
  })

  async function uploadFile(scope, file, signal) {
   const url = new URL(scope.server + '/fs/upload', root.location.href)
   const uploadId = Array.from(root.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
   url.searchParams.set('chatSessionId', scope.sessionId)
   url.searchParams.set('fileName', file.name)
   url.searchParams.set('uploadId', uploadId)
   url.searchParams.set('size', String(file.size))
   for (let offset = 0; ; ) {
    signal.throwIfAborted()
    if (!scope.valid() || !allowed()) throw new Error(tr('当前会话无法上传文件', 'This conversation cannot upload files'))
    const end = Math.min(offset + UPLOAD_CHUNK_BYTES, file.size)
    url.searchParams.set('offset', String(offset))
    const res = await root.fetch(url.href, {
     method: 'POST', redirect: 'error', headers: { ...scope.headers, 'content-type': 'application/octet-stream' },
     body: file.slice(offset, end), signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    })
    const result = await res.json().catch(() => null)
    signal.throwIfAborted()
    if (!scope.valid()) throw new Error(tr('会话已切换', 'The conversation changed'))
    if (res.status === 413 && result?.error === 'BASIC_CHAT_UPLOAD_TOO_LARGE') throw new Error(basicSizeError())
    if (res.status === 429 && result?.error === 'FILE_QUOTA_EXCEEDED') {
     throw new Error(tr('本期可用于上传的流量已用完', 'The file upload allowance for this service month has been used'))
    }
    if (res.status === 401 || res.status === 403) throw new Error(tr('当前连接没有文件传输权限', 'This connection has no file transfer access'))
    if ([404, 405, 501].includes(res.status)) throw new Error(tr('当前 DSH 主机暂不支持对话文件上传', 'This DSH Host does not support conversation uploads'))
    if (res.ok && result?.ok === true) {
     if (end < file.size && result.offset === end) {
      offset = end
      continue
     }
     const value = result.value
     if (end === file.size && /^[A-Za-z0-9_-]{1,128}$/.test(value?.receiptId || '') && value.file?.bytes === file.size) return value.receiptId
    }
    throw new Error(tr('主机未接收文件', 'The Host did not accept the file') + ' · ' + file.name)
   }
  }

  async function stage(items) {
   if (!items.length) return []
   const scope = capture()
   const upload = new AbortController()
   controller = upload
   refresh()
   const parts = []
   try {
    for (const item of items) {
     upload.signal.throwIfAborted()
     if (!scope.valid() || !allowed()) throw new Error(tr('当前会话无法上传文件', 'This conversation cannot upload files'))
     const sizeError = uploadSizeError(item.file, scope)
     if (sizeError && !item.receiptId) throw new Error(sizeError + ' · ' + item.file.name)
     item.receiptId ||= await uploadFile(scope, item.file, upload.signal)
     parts.push({ type: 'file', receiptId: item.receiptId })
    }
    return parts
   } finally {
    if (controller === upload) {
     controller = null
     refresh()
    }
   }
  }

  refresh()
  return {
   refresh, stage, items: () => pending.slice(), has: items => items.every(item => pending.includes(item)),
   submitted(requestId) {
    submission = { requestId, phase: 'queued' }
    reconcileSubmission()
    refresh()
   },
   observe(events) {
    let changed = false
    for (const event of events) {
     const record = submissionEvent(event?.event ?? event)
     const seq = event?.event?.seq ?? event?.seq
     if (!record || submissionEvents.has(seq)) continue
     submissionEvents.set(seq, record)
     changed = true
    }
    if (submissionEvents.size > 256) {
     for (const seq of [...submissionEvents.keys()].sort((a, b) => a - b).slice(0, -256)) submissionEvents.delete(seq)
    }
    if (changed) reconcileSubmission()
   },
   isPreparing: () => !!preparing,
   restore(files) {
    // Restore File references only. Upload IDs and transport state never follow a session.
    if (controller || preparing || pending.length) return
    pending = files.slice(0,MAX_DRAFT_FILES).map(file => ({file}))
    refresh()
   },
   discard(items) { pending = pending.filter(item => !items.includes(item)); refresh() },
   clear() {
    controller?.abort()
    controller = null
    preparing = null
    pickedScope = null
    submission = null
    submissionEvents.clear()
    pending = []
    refresh()
   },
  }
 }
 return {pathOf,relativePath,render,bind,bindComposer,compressImage,compressedLabel}
})
