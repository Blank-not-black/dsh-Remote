'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => fs.readFileSync(path.join(root, name), 'utf8')
function section(source, start, end) {
  const offset = source.indexOf(start)
  const stop = source.indexOf(end, offset)
  assert.ok(offset !== -1 && stop > offset, start)
  return source.slice(offset, stop)
}

const gatewaySource = read('services/Gateway.ets')
const pageSource = read('pages/Index.ets')
const queueSource = read('services/SessionQueue.ets').replace(/\bexport /g, '')
const uploadContract = read('services/UploadContract.ets').replace(/\bexport /g, '')
const errorClass = section(gatewaySource, 'export class GatewayError', 'export class Gateway {').replace('export ', '')
const gatewayMethods = section(gatewaySource, '  async send(', '  async attachment(') +
  section(gatewaySource, '  async uploadChatFileChunk(', '  async downloadSessionZip(')
const pageMethods = section(pageSource, '  private shortcutAvailable(', '  private listedSessions(') +
  section(pageSource, '  private async send(', '  private activeSlash(')
const { GatewayError, Gateway, Page } = Function('return ' + stripTypeScriptTypes(`(function () {
  ${queueSource}
  ${uploadContract}
  ${errorClass}
  const slashName = text => text.startsWith('/') ? text.slice(1) : ''
  const operationIntent = () => 'fixtureoperation'
  const Edge = { Bottom: 'bottom' }
  const TouchType = { Down: 'down', Move: 'move', Up: 'up', Cancel: 'cancel' }
  const http = { RequestMethod: { POST: 'POST' }, HttpDataType: { STRING: 'STRING' } }
  class Gateway { ${gatewayMethods} }
  class Page { ${pageMethods} }
  return { GatewayError, Gateway, Page };
})()`))()

function setup() {
  const gateway = new Gateway(), page = new Page(), requests = []
  gateway.write = async (method, prompt, onReceipt) => {
    onReceipt('fixture-operation')
    requests.push({ method, ...prompt })
    return { accepted: true }
  }
  Object.assign(page, {
    gateway, active: { sessionId: 'a' }, visible: true,
    draft: 'fixture draft', draftImages: [], draftFiles: [], queueFeed: { sessions: [] }, sendPreference: 'off',
    activeRunning: () => false, isActiveReadOnly: () => false, activeSlash: () => undefined,
    activeContinuation: () => undefined, sendHoldConsumed: false,
    // 操作回执的落盘由 tests/harmonyos-operation-receipts.test.js 单独覆盖；这里只验证发送路径。
    recordOperationStart: async () => {}, settleOperationReceipt: () => {},
    closeReferences() {},
    openTaskNotice() {}, refreshHistory() {}, scroller: { scrollEdge() {} },
  })
  return { page, gateway, requests }
}

test('HarmonyOS derives the alternate send from running or queued state of the active conversation', async () => {
  const { page, requests } = setup()
  page.activeRunning = () => true
  assert.equal(page.preferredSendMode(), 'queue')
  page.armSendShortcut()
  assert.equal(page.heldSendMode, undefined)
  page.sendPreference = 'queue'
  page.armSendShortcut()
  assert.equal(page.heldSendMode, 'steer')
  assert.equal(requests.length, 0)
  const origin = { id: 1, windowX: 10, windowY: 10 }
  page.trackSendTouch({ type: 'down', touches: [origin] })
  page.trackSendTouch({ type: 'move', touches: [origin], changedTouches: [{ ...origin, windowY: 40 }] })
  page.releaseSendShortcut()
  assert.equal(requests.length, 0)
  page.trackSendTouch({ type: 'down', touches: [origin] })
  page.armSendShortcut()
  assert.equal(page.heldSendMode, 'steer')
  page.activeRunning = () => false
  page.releaseSendShortcut()
  assert.equal(requests.length, 0)
  assert.match(page.errorText, /状态已变化/)
  page.queueFeed.sessions = [{ sessionId: 'other', queue: { items: [{ placement: 'queued' }] } }]
  assert.equal(page.shortcutAvailable(), false)
  page.queueFeed.sessions.push({ sessionId: 'a', queue: { items: [{ placement: 'steering' }] } })
  assert.equal(page.shortcutAvailable(), false)
  page.queueFeed.sessions[1].queue.items[0].placement = 'queued'
  assert.equal(page.shortcutAvailable(), true)
  page.sendPreference = 'steer'
  assert.equal(page.preferredSendMode(), 'steer')
  page.armSendShortcut()
  page.releaseSendShortcut()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests.map(({ mode }) => mode), ['queue'])
  assert.equal(page.draft, '')
})

test('HarmonyOS sends images and text through one steer receipt and preserves edits made during the request', async () => {
  const { page, gateway, requests } = setup()
  page.activeRunning = () => true
  page.sendPreference = 'queue'
  const originalWrite = gateway.write
  let finish
  const delayed = new Promise(resolve => { finish = resolve })
  gateway.write = async (...args) => { await originalWrite(...args); return delayed }
  page.draftImages = [{ id: 'pic', data: 'sample', mediaType: 'image/png', name: 'fixture.png' }]
  const submission = page.send('steer')
  await page.send('steer')
  assert.deepEqual(requests, [{
    method: 'session.prompt', sessionId: 'a', mode: 'steer',
    content: [{ type: 'image', data: 'sample', mediaType: 'image/png', name: 'fixture.png' },
      { type: 'text', text: 'fixture draft' }],
  }])
  page.draft = 'new draft'
  finish({ accepted: true })
  await submission
  assert.equal(page.draft, 'new draft')
  assert.deepEqual(page.draftImages, [])
  assert.match(page.sessionNotice, /已接受插队/)
})

test('HarmonyOS keeps ordinary attachments after upload failure and sends file receipts in one prompt', async () => {
  const { page, requests } = setup()
  const files = [{ uri: 'file://test/selected.bin', name: 'selected.bin', size: 17 }]
  page.draft = ''
  page.draftFiles = files
  page.stageChatFiles = async () => { throw new GatewayError('主机暂不可达。') }
  await page.send()
  assert.equal(page.sendUncertain, false)
  assert.equal(page.draftFiles, files)
  assert.equal(requests.length, 0)
  page.stageChatFiles = async () => ['staged-file']
  await page.send()
  assert.deepEqual(requests[0].content, [{ type: 'file', receiptId: 'staged-file' }])
  assert.deepEqual(page.draftFiles, [])
})

test('HarmonyOS submits an empty attachment with binary content type, a zero-length body and Content-Length', async () => {
  const gateway = new Gateway()
  const hash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  gateway.exchange = async (route, options) => {
    assert.match(route, /\/fs\/upload\?chatSessionId=s&fileName=empty.txt&uploadId=\w+&size=0&offset=0/)
    assert.equal(options.header['Content-Type'], 'application/octet-stream')
    assert.equal(options.header['Content-Length'], '0')
    assert.ok(options.extraData instanceof ArrayBuffer)
    assert.equal(options.extraData.byteLength, 0)
    return { responseCode: 200, header: {},
      result: JSON.stringify({ ok: true, value: { receiptId: 'empty-receipt', file: { attachmentId: 'sha256:' + hash, bytes: 0 } } }) }
  }
  gateway.decode = response => JSON.parse(response.result)
  assert.equal(await gateway.uploadChatFileChunk('s', { name: 'empty.txt', size: 0 }, 'test', 0, new ArrayBuffer(0), hash),
    'empty-receipt')
})

test('HarmonyOS keeps failed steer drafts and never submits a slash command as steer', async () => {
  const { page, gateway, requests } = setup()
  page.activeRunning = () => true
  page.sendPreference = 'steer'
  page.draft = '/plan'
  await page.send('steer')
  assert.equal(requests.length, 0)
  assert.equal(page.preferredSendMode(), 'queue')
  page.draft = 'do not duplicate'
  const originalWrite = gateway.write
  gateway.write = async (...args) => {
    await originalWrite(...args)
    throw new GatewayError('rejected', true, 0, 'session/steer-unavailable')
  }
  await page.send('steer')
  assert.equal(page.sendUncertain, false)
  assert.match(page.errorText, /草稿已保留/)
  gateway.write = async (...args) => {
    await originalWrite(...args)
    return { accepted: false }
  }
  await page.send('steer')
  await page.send('queue')
  assert.equal(page.sendUncertain, true)
  assert.equal(page.receiptId, 'fixture-operation')
  assert.equal(page.draft, 'do not duplicate')
  assert.deepEqual(requests.map(({ mode }) => mode), ['steer', 'steer'])
})

test('HarmonyOS counts queued entries as busy and refuses a stale steer instead of queueing it', async () => {
  const { page, requests } = setup()
  page.sendPreference = 'queue'
  page.queueFeed = { sessions: [{ sessionId: 'a', queue: { items: [{ id: 'queued', placement: 'queued' }], running: false } }] }
  assert.equal(page.shortcutAvailable(), true)
  assert.equal(page.preferredSendMode(), 'queue')
  page.armSendShortcut()
  assert.equal(page.heldSendMode, 'steer')
  page.activeRunning = () => false
  page.queueFeed = { sessions: [] }
  page.releaseSendShortcut()
  assert.equal(requests.length, 0)
  assert.match(page.errorText, /未提交插队/)
  await page.send('steer')
  assert.equal(requests.length, 0)
  assert.match(page.errorText, /未提交插队/)
  await page.send('queue')
  assert.deepEqual(requests.map(({ mode }) => mode), ['queue'])
  assert.equal(page.draft, '')
})

test('HarmonyOS submits one request for a held send and ignores the trailing tap', async () => {
  const { page, requests } = setup()
  page.activeRunning = () => true
  page.sendPreference = 'queue'
  page.armSendShortcut()
  assert.equal(page.heldSendMode, 'steer')
  page.releaseSendShortcut()
  page.tapSend()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests.map(({ mode }) => mode), ['steer'])
  page.draft = 'second draft'
  page.tapSend()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests.map(({ mode }) => mode), ['steer', 'queue'])
})
