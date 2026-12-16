'use strict'
const { fault } = require('./registry.cjs')
const IMAGE = /^image\/(?:png|jpeg|gif|webp)$/
const IMAGE_MAX = 12 * 1024 * 1024
const BASIC_UPLOAD_BYTES = 5_000_000
const BASIC_FILE_BYTES = 10_000_000
const ROUTING_OVERRIDES = ['x-http-method', 'x-http-method-override', 'x-method-override', 'x-original-url', 'x-rewrite-url', 'x-forwarded-uri', 'x-forwarded-prefix']
function rejectOverrides(req) {
  if (ROUTING_OVERRIDES.some(name => Object.hasOwn(req.headers, name))) throw fault('RELAY_ROUTING_OVERRIDE_NOT_ALLOWED', 403)
}
const FILE_READS = new Set(['/fs/list', '/fs/file', '/fs/preview', '/fs/upload-probe', '/fs/inbox-file',
  '/api/session-file', '/remote/api/session-file', '/api/file-inbox'])
const FILE_WRITES = new Set(['/fs/upload', '/fs/mkdir', '/fs/upload-control', '/api/file-inbox'])
function relayFileRequest(req) {
  const route = req.url.split('?', 1)[0]
  if (req.method === 'OPTIONS') return FILE_READS.has(route) || FILE_WRITES.has(route)
  return (req.method === 'GET' || req.method === 'HEAD') && FILE_READS.has(route) ||
    req.method === 'POST' && FILE_WRITES.has(route)
}

function exactQuery(query, required, optional = []) {
  return required.every(name => query.getAll(name).length === 1)
    && [...query.keys()].every(name => required.includes(name) || optional.includes(name) && query.getAll(name).length === 1)
}

function fileTrafficRequest(req) {
  return req.method === 'POST' && req.url.split('?', 1)[0] === '/fs/upload' ||
    req.method !== 'OPTIONS' && basicDownloadRequest(req)
}
function basicDownloadRequest(req) {
  if (req.url.split('?', 1)[0] !== '/fs/file') return false
  const method = req.method === 'OPTIONS' ? req.headers['access-control-request-method'] : req.method
  if (!['GET', 'HEAD'].includes(method) || req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0) return false
  const query = new URL(req.url, 'http://relay.invalid').searchParams
  return exactQuery(query, ['path', 'download'], ['token']) && !!query.get('path') && query.get('download') === '1'
}
// Enforce the whole file size even when Android resumes a partial download.
function guardBasicDownload(req, response, res) {
  if (req.method === 'OPTIONS' || response.statusCode >= 400 || response.statusCode === 304) return true
  const h = response.headers
  const length = Number(h['content-length'])
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h['content-range'] || '')
  const valid = !h['content-encoding'] && !h['transfer-encoding'] && Number.isSafeInteger(length) && length >= 0 && length <= BASIC_FILE_BYTES &&
    (response.statusCode === 200 && !h['content-range'] ||
      response.statusCode === 206 && req.headers.range && range && Number(range[3]) <= BASIC_FILE_BYTES &&
      Number(range[2]) < Number(range[3]) && Number(range[2]) - Number(range[1]) + 1 === length && length > 0)
  if (valid) {
    h['content-type'] = 'application/octet-stream'
    h['x-content-type-options'] = 'nosniff'
    if (!/^attachment\b/i.test(h['content-disposition'] || '')) h['content-disposition'] = 'attachment'
    return true
  }
  if (req.headers.origin && h['access-control-allow-origin'] === req.headers.origin) res.setHeader('access-control-allow-origin', req.headers.origin)
  res.writeHead(413, { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'Origin' })
  res.end(JSON.stringify({ error: 'BASIC_DOWNLOAD_TOO_LARGE', limit: BASIC_FILE_BYTES }))
  response.destroy()
  return false
}
function basicUploadRequest(req) {
  const route = req.url.split('?', 1)[0]
  const preflight = req.method === 'OPTIONS'
  const method = preflight ? req.headers['access-control-request-method'] : req.method
  const length = req.headers['content-length']
  if (req.headers['transfer-encoding']) return false
  const empty = length === undefined || length === '0'
  if (route === '/fs/list') return method === 'GET' && empty
  if (route === '/fs/file') return basicDownloadRequest(req)
  if (!['/fs/upload', '/fs/upload-probe', '/fs/upload-control'].includes(route)) return false
  const query = new URL(req.url, 'http://relay.invalid').searchParams
  const fileTarget = ['path', 'name', 'session']
  if (route === '/fs/upload-probe') {
    return method === 'GET' && empty && exactQuery(query, fileTarget, ['size'])
  }
  if (method !== 'POST') return false
  if (route === '/fs/upload-control') {
    return empty && exactQuery(query, [...fileTarget, 'action']) && query.get('action') === 'cancel'
  }
  const chat = query.has('chatSessionId')
  if (chat) {
    if (!exactQuery(query, ['chatSessionId', 'fileName', 'uploadId', 'size', 'offset'])
        || !query.get('chatSessionId') || !query.get('fileName') || !/^[a-f0-9]{32}$/.test(query.get('uploadId'))) return false
  } else if (!exactQuery(query, [...fileTarget, 'size', 'offset'], ['finish', 'sha256', 'overwrite'])
      || fileTarget.some(key => !query.get(key))) return false
  const size = Number(query.get('size')), offset = Number(query.get('offset'))
  if (!/^\d+$/.test(query.get('size')) || !/^\d+$/.test(query.get('offset'))
      || !Number.isSafeInteger(size) || !Number.isSafeInteger(offset) || offset > size) return false
  if (size > (chat ? BASIC_UPLOAD_BYTES : BASIC_FILE_BYTES)) throw fault(chat ? 'BASIC_CHAT_UPLOAD_TOO_LARGE' : 'BASIC_UPLOAD_TOO_LARGE', 413)
  if (preflight) return empty
  const type = req.headers['content-type']
  return (type === 'application/octet-stream' || !chat && type === undefined) && /^\d+$/.test(length || '')
    && Number(length) <= size - offset && (!chat || Number(length) > 0 || size === 0)
}

// Both relay transports validate the read itself separately after preflight.
function imagePreflight(req) {
  if (req.method !== 'OPTIONS' || req.headers.range || req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] || 0) !== 0) return false
  const route = req.url.split('?', 1)[0]
  const method = String(req.headers['access-control-request-method'] || '').toUpperCase()
  if (/(^|,)\s*range\s*(,|$)/i.test(String(req.headers['access-control-request-headers'] || ''))) return false
  if (route === '/api/session.attachment') return method === 'POST'
  if (route !== '/fs/file' || !['GET', 'HEAD'].includes(method)) return false
  const query = new URL(req.url, 'http://relay.invalid').searchParams
  return !query.has('download') && query.getAll('path').length === 1 && /\.(?:png|jpe?g|gif|webp)$/i.test(query.get('path'))
}

function basicPolicy(req) {
  const url = new URL(req.url, 'http://relay.invalid')
  let route
  try { route = decodeURIComponent(url.pathname).replace(/\/+$/, '') } catch { throw fault('INVALID_PATH') }
  if (/[\\%]/.test(route)) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
  if (route === '/fs/file' && !url.searchParams.has('download') && ['GET', 'HEAD'].includes(req.method)
      && url.searchParams.getAll('path').length === 1 && /\.(?:png|jpe?g|gif|webp)$/i.test(url.searchParams.get('path')) && !req.headers.range) return 'image'
  if (route === '/fs' || route.startsWith('/fs/') || /^\/(?:remote\/)?(?:admin\/)?api\/(?:session-file|file-inbox)(?:\/|$)/.test(route)
      || /^\/api\/(?:session[./](?:export|uploadFile(?:Binary)?)|fileUploads[./]upload|attachments?(?:[./]|$)|files?(?:[./]|$))/i.test(route)) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
  if (route === '/api/session.attachment') return 'attachment'
  return null
}
async function imageResponse(response, res, mode) {
  // Filtering the body rebuilds the headers. Keep the gateway's CORS decision
  // for success, 304 and local validation errors without forwarding cookies.
  const origin = res.req.headers.origin
  res.setHeader('vary', 'Origin')
  if (origin && response.headers['access-control-allow-origin'] === origin) {
    res.setHeader('access-control-allow-origin', origin)
    const expose = response.headers['access-control-expose-headers']
    if (expose) res.setHeader('access-control-expose-headers', expose)
  }
  const deny = () => {
    response.destroy()
    if (res.headersSent) return res.destroy()
    res.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ error: 'FILE_TRANSFER_NOT_ALLOWED', message: '此接口仅支持预览对话图片。' }))
  }
  // Buffer only bounded image responses. No arbitrary file bytes reach the browser first.
  try {
    const parts = []; let size = 0
    const max = mode === 'attachment' ? Math.ceil(IMAGE_MAX / 3) * 4 + 16384 : IMAGE_MAX
    if (Number(response.headers['content-length']) > max || response.headers['content-encoding']) return deny()
    if (response.statusCode === 304) { res.writeHead(304, { 'cache-control': 'no-cache' }); res.end(); return }
    if (mode === 'image' && !IMAGE.test(String(response.headers['content-type'] || '').split(';')[0])) return deny()
    for await (const chunk of response) { size += chunk.length; if (size > max) return deny(); parts.push(chunk) }
    const data = Buffer.concat(parts)
    if (mode === 'attachment') {
      const envelope = JSON.parse(data.toString('utf8')), value = envelope?.result?.value
      if (envelope?.result?.ok !== true || !IMAGE.test(value?.attachment?.mediaType || '') || typeof value?.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) return deny()
      if (!imageMagic(Buffer.from(value.data, 'base64'), value.attachment.mediaType)) return deny()
    } else if (!imageMagic(data, String(response.headers['content-type']).split(';')[0]) && data.length) return deny()
    res.writeHead(response.statusCode, { 'content-type': mode === 'attachment' ? 'application/json' : response.headers['content-type'], 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff', ...(response.headers.etag ? { etag: response.headers.etag } : {}) })
    res.end(data)
  } catch { deny() }
}
function imageMagic(bytes, type) {
  if (type === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  if (type === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (type === 'image/gif') return /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
  return type === 'image/webp' && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
}
async function basicBody(req) {
  const url = new URL(req.url, 'http://relay.invalid')
  if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) return null
  const parts = []; let size = 0
  for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024 * 1024) throw fault('BODY_TOO_LARGE', 413); parts.push(chunk) }
  const raw = Buffer.concat(parts)
  if (raw.length === 0 && url.pathname === '/api/ws-ticket') return raw
  let value
  try { value = JSON.parse(raw.toString('utf8')) } catch { throw fault('INVALID_JSON') }
  if (value?.type === 'client-request' && value.method !== decodeURIComponent(url.pathname.slice(5))) throw fault('RPC_ROUTE_MISMATCH', 403)
  // The operations endpoint must not be used to tunnel a file/attachment request.
  if (url.pathname === '/api/operations' && /^(?:session[./](?:attachment|export)|files?[./])/.test(String(value?.method))) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
  return raw
}
module.exports = { BASIC_UPLOAD_BYTES, BASIC_FILE_BYTES, basicPolicy, imagePreflight, imageResponse, basicBody, basicUploadRequest, fileTrafficRequest, basicDownloadRequest, guardBasicDownload, relayFileRequest, rejectOverrides }
