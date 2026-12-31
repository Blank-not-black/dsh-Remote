'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const ets = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => readFileSync(join(ets, name), 'utf8')
const contractSource = read('services/UploadContract.ets')
const load = async () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(contractSource)))

const MB = 1024 * 1024
const BASIC = 5_000_000
const CHAT_MAX = 29_999_999
const PAGE_MAX = 2 * 1024 * 1024 * 1024

function queryOf(route) {
  assert.ok(route.startsWith('?'), 'upload query keeps the route external: ' + route)
  return new URL(route, 'http://fixture.invalid').searchParams
}

test('HarmonyOS health upload limits accept only positive integers and keep mainline fallbacks', async () => {
  const { chatUploadMaxBytes, filePageUploadMaxBytes } = await load()
  assert.equal(chatUploadMaxBytes(BASIC), BASIC)
  assert.equal(chatUploadMaxBytes(CHAT_MAX), CHAT_MAX)
  assert.equal(chatUploadMaxBytes(30_000_000), CHAT_MAX, 'chat uploads stay below the 30 MB host limit')
  for (const value of [undefined, 0, -1, 1.5, 0.5, '5000000', true, false, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
    assert.equal(chatUploadMaxBytes(value), CHAT_MAX, 'stale/invalid field keeps the direct-connection cap: ' + String(value))
    assert.equal(filePageUploadMaxBytes(value), PAGE_MAX, 'stale/invalid field keeps the 2 GiB fallback: ' + String(value))
  }
  assert.equal(filePageUploadMaxBytes(BASIC), BASIC)
  assert.equal(filePageUploadMaxBytes(10_000_000), 10_000_000)
  assert.equal(filePageUploadMaxBytes(PAGE_MAX), PAGE_MAX)
})

test('HarmonyOS chat and file-page preflight enforce the basic 5 MB boundary and the direct caps', async () => {
  const { chatFileRejection, filePageRejection } = await load()
  for (const size of [0, 1, BASIC]) {
    assert.equal(chatFileRejection(size, BASIC), '', 'basic relay accepts ' + size)
    assert.equal(filePageRejection(size, BASIC), '')
  }
  const chatBasic = chatFileRejection(BASIC + 1, BASIC)
  assert.match(chatBasic, /基础中转/)
  assert.match(chatBasic, /5 MB/)
  const pageBasic = filePageRejection(BASIC + 1, BASIC)
  assert.match(pageBasic, /基础中转/)
  assert.match(pageBasic, /5 MB/)
  assert.equal(filePageRejection(10_000_000, 10_000_000), '')
  assert.match(filePageRejection(10_000_001, 10_000_000), /10 MB/)
  assert.equal(chatFileRejection(CHAT_MAX, CHAT_MAX), '')
  assert.match(chatFileRejection(30_000_000, CHAT_MAX), /30 MB/)
  assert.equal(chatFileRejection(30_000_000, BASIC), chatBasic)
  assert.equal(filePageRejection(BASIC + 1, PAGE_MAX), '', 'direct/full connections accept more than 5 MB')
  assert.match(filePageRejection(PAGE_MAX + 1, PAGE_MAX), /2 GB/)
  assert.match(chatFileRejection(-1, CHAT_MAX), /无法读取/)
  assert.match(filePageRejection(1.5, PAGE_MAX), /无法读取/)
})

test('HarmonyOS chunk planning matches 4 MiB file-page frames and 1 MiB chat frames', async () => {
  const { planUploadChunks, planChatChunks } = await load()
  assert.deepEqual(planUploadChunks(0, 4 * MB), [], 'empty file-page uploads only need the finish request')
  assert.deepEqual(planUploadChunks(1, 4 * MB), [{ offset: 0, length: 1, last: true }])
  assert.deepEqual(planUploadChunks(4 * MB, 4 * MB), [{ offset: 0, length: 4 * MB, last: true }])
  assert.deepEqual(planUploadChunks(4 * MB + 1, 4 * MB), [
    { offset: 0, length: 4 * MB, last: false },
    { offset: 4 * MB, length: 1, last: true }
  ])
  const chat = planChatChunks(5 * MB, 1 * MB)
  assert.equal(chat.length, 5)
  assert.deepEqual(chat.map(chunk => chunk.offset), [0, 1 * MB, 2 * MB, 3 * MB, 4 * MB])
  assert.ok(chat.slice(0, -1).every(chunk => chunk.length === 1 * MB && chunk.last === false))
  assert.deepEqual(chat.at(-1), { offset: 4 * MB, length: 1 * MB, last: true })
  assert.equal(chat.every(chunk => chunk.length > 0), true, 'no trailing empty data frame for non-empty files')
  assert.deepEqual(planChatChunks(0, 1 * MB), [{ offset: 0, length: 0, last: true }], 'empty chat file keeps one zero-byte frame')
  assert.deepEqual(planUploadChunks(0, 4 * MB, 0), [])
})

test('HarmonyOS resumes at the probed offset and sends only a zero-byte finish when the host already has all bytes', async () => {
  const { planUploadChunks, uploadChunkHeaders } = await load()
  assert.deepEqual(planUploadChunks(10, 4, 6), [{ offset: 6, length: 4, last: true }])
  assert.deepEqual(planUploadChunks(10, 4, 10), [], 'partialSize === size: no data frame is re-sent')
  assert.deepEqual(planUploadChunks(0, 4, 0), [])
  assert.deepEqual(uploadChunkHeaders(0), { 'Content-Type': 'application/octet-stream', 'Content-Length': '0' })
  assert.deepEqual(uploadChunkHeaders(4 * MB), {
    'Content-Type': 'application/octet-stream', 'Content-Length': String(4 * MB)
  })
  assert.deepEqual(uploadChunkHeaders(-1), { 'Content-Type': 'application/octet-stream', 'Content-Length': '0' })
})

test('HarmonyOS chat upload query keeps exactly the five mainline keys and a 32-hex upload id', async () => {
  const { chatUploadQuery, validChatUploadId } = await load()
  const uploadId = '0123456789abcdef0123456789abcdef'
  assert.equal(validChatUploadId(uploadId), true)
  for (const value of ['0123456789ABCDEF0123456789ABCDEF', '0123456789abcdef', 'x'.repeat(32), uploadId + '0']) {
    assert.equal(validChatUploadId(value), false)
  }
  const params = queryOf(chatUploadQuery('session a', '空 白.txt', uploadId, 0, 0))
  assert.deepEqual([...params.keys()].sort(), ['chatSessionId', 'fileName', 'offset', 'size', 'uploadId'])
  assert.equal(params.get('chatSessionId'), 'session a')
  assert.equal(params.get('fileName'), '空 白.txt')
  assert.equal(params.get('uploadId'), uploadId)
  assert.equal(params.get('size'), '0')
  assert.equal(params.get('offset'), '0')
  assert.equal(params.getAll('uploadId').length, 1)
})

test('HarmonyOS file-page query carries the target, offset and a single finish/sha256 pair', async () => {
  const { uploadTargetQuery, uploadChunkQuery, uploadProbeQuery, uploadCancelQuery } = await load()
  const sha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  const probe = queryOf(uploadProbeQuery('/data', 'fixture.bin', 'session-1', 4 * MB))
  assert.deepEqual([...probe.keys()].sort(), ['name', 'path', 'session', 'size'])
  assert.equal(probe.get('path'), '/data')
  assert.equal(probe.get('size'), String(4 * MB))
  const chunk = queryOf(uploadChunkQuery('/data', 'fixture.bin', 'session-1', 8, 4, sha256))
  assert.deepEqual([...chunk.keys()].sort(), ['finish', 'name', 'offset', 'path', 'session', 'sha256', 'size'])
  assert.equal(chunk.getAll('finish').length, 1)
  assert.equal(chunk.get('sha256'), sha256)
  assert.equal(chunk.get('offset'), '4')
  const cancel = queryOf(uploadCancelQuery('/data', 'fixture.bin', 'session-1', 8))
  assert.deepEqual([...cancel.keys()].sort(), ['action', 'name', 'path', 'session', 'size'])
  assert.equal(cancel.get('action'), 'cancel')
  assert.equal(queryOf(uploadTargetQuery('/data', 'fixture.bin', 'session-1', 8)).get('size'), '8')
})

test('HarmonyOS maps relay and host upload failures to actionable text and keeps unknown statuses', async () => {
  const { uploadErrorText } = await load()
  assert.match(uploadErrorText(403, 'FILE_TRANSFER_NOT_ALLOWED'), /中转套餐|文件传输/)
  assert.match(uploadErrorText(403, 'FILE_QUOTA_ROUTE_REQUIRED'), /文件通道/)
  assert.match(uploadErrorText(403, 'TOKEN_REVOKED'), /权限/)
  assert.match(uploadErrorText(401, ''), /权限/)
  assert.match(uploadErrorText(413, 'BASIC_UPLOAD_TOO_LARGE'), /基础中转.*5 MB/)
  assert.match(uploadErrorText(413, 'BASIC_CHAT_UPLOAD_TOO_LARGE'), /对话附件.*5 MB/)
  assert.match(uploadErrorText(413, 'chat-file-too-large'), /30 MB/)
  assert.match(uploadErrorText(413, 'invalid-chat-file-chunk'), /分片/)
  assert.match(uploadErrorText(413, 'body-too-large'), /请求体/)
  assert.match(uploadErrorText(413, ''), /上传内容超过/)
  assert.match(uploadErrorText(429, 'FILE_QUOTA_EXCEEDED'), /流量/)
  assert.match(uploadErrorText(429, 'FILE_TRANSFER_BUSY'), /文件传输过多/)
  assert.match(uploadErrorText(429, 'HOST_BUSY'), /繁忙/)
  assert.match(uploadErrorText(429, ''), /频繁/)
  assert.match(uploadErrorText(503, 'HOST_BUSY'), /繁忙/)
  assert.equal(uploadErrorText(503, ''), '网关返回 HTTP 503。')
  assert.match(uploadErrorText(409, 'conflict'), /同名文件/)
  assert.match(uploadErrorText(409, 'offset-mismatch'), /分片/)
  assert.equal(uploadErrorText(418, 'UNKNOWN'), '网关返回 HTTP 418。')
  assert.match(uploadErrorText(413, '', 'BASIC_CHAT_UPLOAD_TOO_LARGE'), /对话附件/)
  assert.match(uploadErrorText(426, ''), /加密中转/)
})

test('HarmonyOS gateway and upload services wire the tested contract into the real paths', () => {
  const gateway = read('services/Gateway.ets')
  const fileUpload = read('services/FileUpload.ets')
  const chatUpload = read('services/ChatFileUpload.ets')
  const relayHttp = read('services/RelayHttp.ets')
  const index = read('pages/Index.ets')
  assert.equal(/^\s*import\s/m.test(contractSource), false, 'UploadContract must stay loadable in Node tests')
  assert.equal(contractSource.includes("from '@kit"), false, 'UploadContract must not import @kit modules')
  assert.match(gateway, /chatFileUploadMaxBytes\?: number \| boolean;/)
  assert.match(gateway, /filePageUploadMaxBytes\?: number \| boolean;/)
  assert.match(gateway, /this\.chatMaxBytes = chatUploadMaxBytes\(health\.capabilities\?\.chatFileUploadMaxBytes\)/)
  assert.match(gateway, /this\.fileMaxBytes = filePageUploadMaxBytes\(health\.capabilities\?\.filePageUploadMaxBytes\)/)
  assert.match(gateway, /private applyHealth\(health: Health\): void/)
  assert.match(gateway, /async uploadCapacity\(\): Promise<UploadCapacity>/)
  assert.match(gateway, /get chatFileUploadMaxBytes\(\): number/)
  assert.match(gateway, /get filePageUploadMaxBytes\(\): number/)
  // Empty frames must keep the binary body and headers instead of falling back to JSON.
  const chunk = gateway.slice(gateway.indexOf('  async uploadChunk('), gateway.indexOf('  async cancelUpload('))
  assert.match(chunk, /extraData: bytes,/)
  assert.match(chunk, /header: uploadChunkHeaders\(bytes\.byteLength\)/)
  const chatChunk = gateway.slice(gateway.indexOf('  async uploadChatFileChunk('), gateway.indexOf('  private async uploadExchange('))
  assert.match(chatChunk, /extraData: bytes,/)
  assert.match(chatChunk, /header: uploadChunkHeaders\(bytes\.byteLength\)/)
  assert.match(chatChunk, /chatUploadQuery\(/)
  assert.match(gateway, /private async uploadExchange\(/)
  assert.match(gateway, /uploadErrorText\(status, code, message\)/)
  // The encrypted relay keeps the binary media type and always writes the body length, including 0.
  assert.match(relayHttp, /OUTBOUND_HEADERS = \[[^\]]*'Content-Type'/)
  assert.match(relayHttp, /if \(input\.method === 'POST' \|\| input\.method === 'PUT'\) fields \+= 'Content-Length: ' \+ \(body\?\.byteLength \?\? 0\)/)
  assert.match(fileUpload, /gateway\.uploadCapacity\(\)/)
  assert.match(fileUpload, /filePageRejection\(source\.size, this\.maxBytes\)/)
  assert.match(fileUpload, /planUploadChunks\(target\.size, FILE_UPLOAD_CHUNK_BYTES, offset\)/)
  assert.match(fileUpload, /cleaner\.cancelUpload\(this\.target\)/)
  assert.match(chatUpload, /chatFileRejection\(stat\.size, limit\)/)
  assert.match(chatUpload, /planChatChunks\(draft\.size, CHAT_UPLOAD_CHUNK_BYTES\)/)
  assert.match(index, /readDraftFile\(uri,\s*this\.gateway\?\.chatFileUploadMaxBytes \?\? CHAT_FILE_UPLOAD_MAX_BYTES\)/)
  assert.match(index, /uploadDraftFile\(uploader, sessionId, file, current,\s*gateway\.chatFileUploadMaxBytes\)/)
})
