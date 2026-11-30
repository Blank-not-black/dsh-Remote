'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const source = fs.readFileSync(require('node:path').join(__dirname, '../public/chat-files.js'), 'utf8')
function fixture(upload, fileLimit) {
  function node() {
    const listeners = {}
    return { classList: { toggle() {} }, addEventListener(name, fn) { listeners[name] = fn },
      click() { listeners.click?.({}) }, change() { return listeners.change() } }
  }
  const button = node(), input = node(), list = node()
  const notices = [], requests = []
  let session = 'session-a'
  const window = { location: { href: 'https://localhost/' }, crypto: require('node:crypto').webcrypto, async fetch(url, init) {
    requests.push({ url: new URL(url), ...init })
    return upload ? upload(url, init) : {
      status: 200, ok: true,
      async json() { return { ok: true, value: { receiptId: 'host-1', file: { bytes: init.body.size } } } },
    }
  } }
  vm.runInNewContext(source, { window, URL, AbortController, AbortSignal })
  const draft = window.DshChatFiles.bindComposer({
    button, input, list, capture() {
      const sessionId = session
      return { server: 'https://gateway.example', sessionId, fileLimit, valid: () => sessionId === session,
        headers: { authorization: 'Bearer test-token' } }
    },
    allowed: () => !!session, notice: (...args) => notices.push(args),
  })
  return { draft, notices, requests, list, input, button, changeSession(id) { session = id; draft.clear() },
    choose(...files) { button.click(); input.files = files; return input.change() } }
}

test('valid attachments remain local until send, then use a binary upload and the Host receipt', async () => {
  const h = fixture()
  const file = new File(['file bytes'], '报告 <draft>.pdf')
  await h.choose(file, { size: 30_000_000, name: 'large.bin' })
  assert.equal(h.draft.items().length, 1)
  assert.equal(h.requests.length, 0)
  assert.match(h.notices[0][0], /小于 30 MB/)
  assert.doesNotMatch(h.list.innerHTML, /<draft>/)
  assert.deepEqual(JSON.parse(JSON.stringify(await h.draft.stage(h.draft.items()))), [{ type: 'file', receiptId: 'host-1' }])
  assert.equal(h.requests[0].url.pathname, '/fs/upload')
  assert.equal(h.requests[0].url.searchParams.get('chatSessionId'), 'session-a')
  assert.equal(h.requests[0].url.searchParams.get('fileName'), file.name)
  assert.equal(h.requests[0].headers.authorization, 'Bearer test-token')
  assert.equal(h.requests[0].headers['content-type'], 'application/octet-stream')
  assert.equal(await h.requests[0].body.text(), await file.text())
  await h.draft.stage(h.draft.items())
  assert.equal(h.requests.length, 1, 'reuse the staged receipt for the same draft')
  h.draft.discard(h.draft.items())
  assert.equal(h.draft.items().length, 0)
})

test('the basic relay draft accepts exactly 5 MB and rejects the next byte before uploading', async () => {
  const h = fixture(undefined, 5_000_000)
  await h.choose({ size: 5_000_000, name: 'limit.bin' }, { size: 5_000_001, name: 'too-large.bin' })
  assert.equal(h.draft.items().length, 1)
  assert.match(h.list.innerHTML, /limit\.bin/)
  assert.equal(h.requests.length, 0)
  assert.match(h.notices[0][0], /最多 5 MB/)
})

test('a gateway-advertised custom byte cap applies to the draft', async () => {
  const h = fixture(undefined, 2_000_000)
  await h.choose({ size: 2_000_000, name: 'fits.bin' }, { size: 2_000_001, name: 'above.bin' })
  assert.equal(h.draft.items().length, 1)
  assert.match(h.notices[0][0], /2 MB/)
  assert.equal(h.requests.length, 0)
})

test('a large attachment is chunked before any Host receipt is used', async () => {
  const h = fixture(async (url, init) => {
    const query = new URL(url).searchParams
    const end = Number(query.get('offset')) + init.body.size
    const size = Number(query.get('size'))
    return { ok: true, status: 200, json: async () => end < size
      ? { ok: true, offset: end } : { ok: true, value: { receiptId: 'combined', file: { bytes: size } } } }
  })
  const bytes = 4 * 1024 * 1024
  h.choose(new File([new Uint8Array(bytes + 1)], 'large.bin'))
  const parts = await h.draft.stage(h.draft.items())
  assert.equal(parts[0].receiptId, 'combined')
  assert.deepEqual(h.requests.map(r => [r.url.searchParams.get('offset'), r.body.size]), [['0', bytes], [String(bytes), 1]])
  assert.equal(h.requests[0].url.searchParams.get('uploadId'), h.requests[1].url.searchParams.get('uploadId'))
})

test('a forbidden or stale upload yields no prompt block and leaves no cross-session draft', async () => {
  const denied = fixture(async () => ({ status: 403, ok: false, json: async () => ({}) }))
  denied.choose(new File(['bytes'], 'report.txt'))
  await assert.rejects(denied.draft.stage(denied.draft.items()), /没有文件传输权限/)
  assert.equal(denied.draft.items().length, 1)

  let finish
  const h = fixture(() => new Promise(resolve => { finish = resolve }))
  h.choose(new File(['old'], 'old.txt'))
  const stage = h.draft.stage(h.draft.items())
  h.changeSession('session-b')
  h.changeSession('session-a')
  assert.equal(h.requests[0].signal.aborted, true)
  finish({ status: 200, ok: true, json: async () => ({ ok: true, value: { receiptId: 'late', file: { bytes: 3 } } }) })
  await assert.rejects(stage, { name: 'AbortError' })
  assert.equal(h.draft.items().length, 0)
})
