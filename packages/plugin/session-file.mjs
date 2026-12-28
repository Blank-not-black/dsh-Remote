import { once } from 'node:events'

const services = new WeakMap()

export function watchSessionFiles(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['sessionController', 'attachments'], child => {
    services.set(ctx, { controller: child.get('sessionController'), store: child.get('attachments') })
    child.effect(() => () => services.delete(ctx), 'dsh-remote: session file services')
  })
}

function attachmentBlock(event, id) {
  if (!['user/message', 'assistant/message', 'tool/result'].includes(event?.type)) return null
  const matches = block => (block?.type === 'file' || block?.type === 'image')
    && typeof block.attachment?.attachmentId === 'string' && block.attachment.attachmentId.replace(/^sha256:/, '') === id
  const content = event.data?.message?.content ?? event.data?.content
  const inline = Array.isArray(content) && content.find(matches)
  if (inline) return inline
  const stream = event.data?.stream
  if (event.type === 'assistant/message' && Array.isArray(stream)) {
    return stream.find(entry => entry?.type === 'chunk' && entry.chunk?.type === 'block-end' && matches(entry.chunk.block))?.chunk.block
  }
  return null
}

async function findAttachmentBlock(controller, sessionId, id, signal) {
  const modern = typeof controller.events === 'function'
  const readPage = modern ? controller.events : controller.page
  if (typeof readPage !== 'function') {
    const inspection = await controller.inspect(sessionId, signal)
    for (const event of inspection?.events || []) {
      const block = attachmentBlock(event, id)
      if (block) return block
    }
    return null
  }
  const request = { address: { kind: 'session', sessionId }, maxMessages: 100 }
  // Older page() requires an exact upper bound even on the first read.
  // Pin it once for this request. Cached watermarks are not event cursors.
  if (!modern && typeof controller.projections === 'function') {
    const baseline = await controller.projections({ sessionId }, signal)
    if (baseline?.kind !== 'sequenced' || !Number.isSafeInteger(baseline.asOfSeq) ||
        baseline.asOfSeq < 0 || Object.is(baseline.asOfSeq, -0)) return null
    request.throughSeq = baseline.asOfSeq
  }
  for (let page = 0; page < 100; page++) {
    const result = await readPage.call(controller, request, signal)
    const records = result?.records
    if (!Array.isArray(records)) return null
    for (const record of records) {
      const block = attachmentBlock(record?.event, id)
      if (block) return block
    }
    const before = records[0]?.event?.seq
    if (!result.hasMore || !Number.isSafeInteger(before) || before <= 0 || before >= (request.beforeSeq ?? Infinity)) return null
    if (Number.isSafeInteger(result.cursor)) request.throughSeq ??= result.cursor
    request.beforeSeq = before
  }
  return null
}

export async function serveSessionFile(ctx, req, res, url) {
  const send = (status, code) => { res.writeHead(status, { 'content-type':'application/json', 'cache-control':'no-store' }); res.end(JSON.stringify({ok:false,code})) }
  if (!['GET','HEAD'].includes(req.method)) return send(405,'read-only')
  const sessionId=url.searchParams.get('sessionId'),id=url.searchParams.get('attachmentId')
  if (!sessionId || sessionId.length>200 || !/^[a-f0-9]{64}$/.test(id||'') || [...url.searchParams.keys()].some(k=>!['sessionId','attachmentId','token'].includes(k)) || url.searchParams.getAll('attachmentId').length!==1 || url.searchParams.getAll('sessionId').length!==1) return send(400,'invalid-reference')
  let controller,store
  try {
    ({ controller, store } = services.get(ctx) || { controller: ctx.get?.('sessionController'), store: ctx.get?.('attachments') })
  } catch { return send(503,'files-unsupported') }
  const abort=new AbortController()
  if (!(controller?.events || controller?.page || controller?.inspect) || !store) return send(503,'files-unsupported')
  const cancel=()=>abort.abort();res.once('close',cancel)
  try {
    const block = await findAttachmentBlock(controller, sessionId, id, abort.signal)
    const ref = block?.attachment
    if (!ref) return send(404,'file-not-in-session')
    const readImage = block.type === 'image' && typeof store.readImage === 'function'
    if (!readImage && !store.readFileStream) return send(503,'files-unsupported')
    if (!Number.isSafeInteger(ref.bytes)||ref.bytes<0) return send(502,'invalid-host-reference')
    // Inline images are attachment blocks without a name; derive a stable filename
    // from the media type so the system download keeps a usable extension.
    const ext={ 'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif' }[String(ref.mediaType||'').toLowerCase()]
    const fallbackName='image-'+id.slice(0,8)+(ext?'.'+ext:'')
    const rawName=typeof ref.name==='string'&&ref.name.trim()?ref.name:fallbackName
    const name=rawName.replace(/[\\/\r\n"\x00-\x1f]/g,'_').slice(0,200)||'download'
    const headers={'content-type':'application/octet-stream','content-length':String(ref.bytes),'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name),'cache-control':'private, no-store','x-content-type-options':'nosniff'}
    if(req.method==='HEAD'){res.writeHead(200,headers);return res.end()}
    if (readImage) {
      const image = await store.readImage(ref, abort.signal)
      if (!(image?.data instanceof Uint8Array) || image.data.byteLength !== ref.bytes) return send(502,'invalid-host-reference')
      abort.signal.throwIfAborted()
      res.writeHead(200, headers)
      return res.end(image.data)
    }
    const stream=store.readFileStream(ref,abort.signal)[Symbol.asyncIterator](),first=await stream.next()
    res.writeHead(200,headers)
    let bytes=0,next=first
    try { while(!next.done){abort.signal.throwIfAborted();const chunk=Buffer.from(next.value);bytes+=chunk.length;if(bytes>ref.bytes)throw Error('size');if(!res.write(chunk))await once(res,'drain',{signal:abort.signal});next=await stream.next()}if(bytes!==ref.bytes)throw Error('size');res.end() }
    finally{await stream.return?.()}
  } catch (error) {
    if (res.headersSent) res.destroy()
    else if (!res.destroyed) {
      if (error?.code === 'session/not-found') send(404, 'file-not-in-session')
      else send(502, 'file-unavailable')
    }
  }
  finally {res.off('close',cancel)}
}
