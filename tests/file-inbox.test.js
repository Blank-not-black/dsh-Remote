'use strict'
const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
const key = () => crypto.randomBytes(32).toString('hex')

async function setup(t) {
  const s = await createRealisticStack(); t.after(() => s.stop())
  const api = async (route, body, receiverKey, token = s.token) => {
    const res = await fetch(s.base + route, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token, ...(receiverKey ? { 'x-dsh-remote-inbox-key': receiverKey } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, body: await res.json() }
  }
  return { ...s, api }
}
test('actual gateway: consent, device binding, immutable snapshot, receipts and restart persistence', async t => {
  const s = await setup(t), receiver = key(), other = key()
  const register = await s.api('/api/file-inbox', { action: 'register', name: '我的手机' }, receiver)
  assert.equal(register.status, 200)
  await s.api('/api/file-inbox', { action: 'register', name: '其他设备' }, other)
  const devices = await s.api('/admin/api/file-inbox')
  assert.equal(devices.body.devices.length, 2)
  assert.doesNotMatch(JSON.stringify(devices.body), new RegExp(receiver + '|' + s.token))
  const send = { action: 'send', id: crypto.randomUUID(), path: path.join(s.tmpRoot, 'sample.txt'), workspaceRoot: s.tmpRoot, deviceId: register.body.id, sessionId: 'origin-session', title: '<img src=x onerror=alert(1)>', message: '请查收报告' }
  const receipt = await s.api('/admin/api/file-inbox', send)
  const markers = async notice => (await (await fetch(s.base + '/api/events.poll?kind=mux&wait=0', {
    headers: { authorization: 'Bearer ' + s.token, 'x-dsh-remote-inbox-notice': notice }
  })).json()).inboxPending
  assert.match(await markers(register.body.notice), /^[a-f0-9]{24}$/)
  assert.equal(await markers(key()), '')
  assert.equal((await s.api('/api/file-inbox', null, register.body.notice)).status, 403)
  assert.equal(receipt.status, 200); assert.equal(receipt.body.phase, 'pending')
  assert.equal((await(await fetch(s.base + '/health')).json()).capabilities.fileInbox, 1)
  assert.equal((await fetch(s.base + '/api/file-inbox/file?id=' + send.id, { headers: { authorization: 'Bearer ' + s.token } })).status, 404, 'bytes must only use the relay-metered /fs namespace')
  assert.equal((await s.api('/api/file-inbox', null, other)).body.transfers.length, 0)
  assert.equal((await s.api('/api/file-inbox', { action: 'accept', id: send.id }, other)).status, 404)
  assert.equal((await s.api('/api/file-inbox', { action: 'receipt', id: send.id, phase: 'complete' }, receiver)).status, 409)
  assert.equal((await fetch(s.base + '/fs/inbox-file?id=' + send.id, { headers: { authorization: 'Bearer ' + s.token } })).status, 403)
  fs.writeFileSync(send.path, 'changed after sending')
  assert.deepEqual((await s.api('/admin/api/file-inbox', send)).body, receipt.body, 'retry must return the same fixed snapshot')
  assert.equal((await s.api('/admin/api/file-inbox', { ...send, message: 'different intent' })).status, 409)
  await s.restartGateway()
  assert.equal((await s.api('/api/file-inbox', null, receiver)).body.transfers[0].phase, 'pending')
  const accept = await s.api('/api/file-inbox', { action: 'accept', id: send.id }, receiver)
  assert.ok(accept.body.ticket)
  const url = s.base + '/fs/inbox-file?id=' + send.id + '&ticket=' + accept.body.ticket
  assert.equal(await markers(register.body.notice), '')
  const download = await fetch(url, { headers: { authorization: 'Bearer ' + s.token } })
  assert.equal(download.status, 200)
  const bytes = Buffer.from(await download.arrayBuffer())
  assert.equal(bytes.toString(), '真实文件下载内容')
  const resume = (offset, tag) => fetch(url, {headers:{authorization:'Bearer '+s.token,range:'bytes='+offset+'-', 'if-range':tag}})
  const tag = download.headers.get('etag')
  assert.equal(tag, '"' + receipt.body.sha256 + '"')
  const second = await resume(7, tag)
  assert.equal(second.status,206)
  assert.equal(second.headers.get('content-range'),'bytes 7-'+(bytes.length-1)+'/'+bytes.length)
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), bytes.subarray(7))
  assert.equal((await resume(bytes.length, tag)).status,416)
  assert.equal((await resume(5, '"old"')).status,200)
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), receipt.body.sha256)
  assert.equal((await s.api('/admin/api/file-inbox', { action: 'status', id: send.id, sessionId: 'different-session' })).status, 404)
  assert.equal((await s.api('/api/file-inbox', { action: 'receipt', id: send.id, phase: 'downloaded' }, receiver)).status, 200)
  assert.equal((await fetch(url, { headers: { authorization: 'Bearer ' + s.token } })).status, 403, 'receipt must revoke the download capability')
  const status = await s.api('/admin/api/file-inbox', { action: 'status', id: send.id, sessionId: send.sessionId })
  assert.equal(status.body.phase, 'downloaded')
  assert.doesNotMatch(JSON.stringify(status.body), /ticket|requestHash|workspaceRoot/)
  assert.equal((await s.api('/api/file-inbox', { action: 'accept', id: send.id }, receiver)).status, 409)
})

test('HarmonyOS receiver can retry a saved-file receipt after restart without downloading twice', async t => {
  const s = await setup(t), receiver = key(), inbox = '/api/file-inbox'
  const register = () => s.api(inbox, { action: 'register-device', name: 'DSH Remote 鸿蒙' }, receiver)
  const device = await register()
  assert.equal(device.status, 200)
  const id = crypto.randomUUID(), sessionId = 'delivery'
  const send = await s.api('/admin/api/file-inbox', { action: 'send', id, sessionId, deviceId: device.body.id,
    workspaceRoot: s.tmpRoot, path: path.join(s.tmpRoot, 'sample.txt') })
  assert.equal(send.status, 200)
  const accepted = await s.api(inbox, { action: 'accept', id }, receiver)
  const receipt = { action: 'receipt', id, phase: 'complete' }
  assert.equal((await s.api(inbox, receipt, receiver)).status, 409)
  const url = '/fs/inbox-file?id=' + id + '&ticket=' + accepted.body.ticket
  const download = () => fetch(s.base + url, { headers: { authorization: 'Bearer ' + s.token } })
  const response = await download()
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), send.body.sha256)
  fs.writeFileSync(path.join(s.tmpRoot, 'saved.txt'), bytes)
  await s.restartGateway()
  assert.equal((await register()).body.id, device.body.id)
  assert.equal((await s.api(inbox, null, receiver)).body.transfers[0].phase, 'downloading')
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await s.api(inbox, receipt, receiver)
    assert.equal(reply.status, 200)
    assert.equal(reply.body.phase, 'complete')
  }
  assert.equal((await download()).status, 403)
  const status = await s.api('/admin/api/file-inbox', { action: 'status', id, sessionId })
  assert.equal(status.body.phase, 'complete')
})

test('actual gateway: revocation after saving blocks registration, listing and a late complete receipt', async t => {
  const s = await setup(t), inbox = '/api/file-inbox', receiver = key(), id = crypto.randomUUID()
  const mode = await s.api('/admin/api/device-keys/mode', { enabled: true, note: 'phone' })
  const device = mode.body.deviceKeys.entries[0]
  const request = body => s.api(inbox, body, receiver, device.token)
  const register = { action: 'register-device', name: 'DSH Remote 鸿蒙' }
  const phone = await request(register)
  const send = await s.api('/admin/api/file-inbox', { action: 'send', id, sessionId: 'delivery', deviceId: phone.body.id,
    workspaceRoot: s.tmpRoot, path: path.join(s.tmpRoot, 'sample.txt') })
  assert.equal(send.status, 200)
  const accepted = await request({ action: 'accept', id })
  const response = await fetch(s.base + '/fs/inbox-file?id=' + id + '&ticket=' + accepted.body.ticket,
    { headers: { authorization: 'Bearer ' + device.token } })
  assert.equal(response.status, 200)
  const saved = path.join(s.tmpRoot, 'saved-before-revocation.txt')
  fs.writeFileSync(saved, Buffer.from(await response.arrayBuffer()))
  assert.equal((await request(null)).body.transfers[0].phase, 'downloading')
  assert.equal((await s.api('/admin/api/device-keys/revoke', { id: device.id })).status, 200)
  for (const action of [register, null, { action: 'receipt', id, phase: 'complete' }]) {
    assert.equal((await request(action)).status, 401)
  }
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(saved)).digest('hex'), send.body.sha256)
})

test('actual gateway: upgrade merges both old address inboxes without losing pending deliveries or authorizing another receiver', async t => {
  const s = await setup(t), lanKey = key(), relayKey = key(), deviceKey = key(), otherKey = key()
  const register = (receiverKey, name, legacyKey) => s.api('/api/file-inbox', { action: legacyKey ? 'register-device' : 'register', name, legacyKey }, receiverKey)
  const { body: lan } = await register(lanKey, 'LAN phone')
  const { body: relay } = await register(relayKey, 'Relay phone')
  const { body: other } = await register(otherKey, 'Other phone')
  const send = deviceId => s.api('/admin/api/file-inbox', { action: 'send', id: crypto.randomUUID(), path: path.join(s.tmpRoot, 'sample.txt'), workspaceRoot: s.tmpRoot, deviceId, sessionId: 'origin-session' })
  const { body: first } = await send(lan.id), { body: second } = await send(relay.id), { body: third } = await send(other.id)
  const accepted = await s.api('/api/file-inbox', { action: 'accept', id: second.id }, relayKey)
  assert.equal(accepted.status, 200)
  const migrated = await register(deviceKey, 'Same phone', lanKey)
  assert.equal(migrated.body.id, lan.id, 'the first upgrade preserves the original device ID')
  assert.equal((await register(deviceKey, 'Same phone', relayKey)).body.id, lan.id)
  assert.equal((await register(deviceKey, 'Same phone', relayKey)).body.id, lan.id, 'migration is retry-safe')
  await s.restartGateway()
  const inbox = '/api/file-inbox'
  const rows = (await s.api(inbox, null, deviceKey)).body.transfers
  assert.deepEqual(rows.map(row => [row.id, row.deviceId, row.phase]), [[second.id, lan.id, 'accepted'], [first.id, lan.id, 'pending']])
  assert.equal((await s.api(inbox, null, relayKey)).status, 403)
  assert.equal((await s.api(inbox, null, lanKey)).status, 403)
  assert.deepEqual((await s.api(inbox, null, otherKey)).body.transfers.map(row => row.id), [third.id])
  assert.equal((await s.api(inbox, { action: 'reject', id: third.id }, deviceKey)).status, 404)
  assert.equal((await s.api(inbox, { action: 'receipt', id: second.id, phase: 'failed' }, deviceKey)).status, 200)
  const senders = (await s.api('/admin/api/file-inbox')).body.devices
  assert.deepEqual(senders.map(row => [row.id, row.name]), [[lan.id, 'Same phone'], [other.id, 'Other phone']])
})

test('actual gateway: independent device keys cannot enumerate senders or use another receiver capability; revocation stops receipt access', async t => {
  const s = await setup(t), mode = await s.api('/admin/api/device-keys/mode', { enabled: true, note: 'phone' })
  assert.equal(mode.status, 200)
  const token = mode.body.deviceKeys.entries[0].token
  const second = await s.api('/admin/api/device-keys/create', { note: 'tablet' })
  assert.equal(second.status, 201)
  const otherToken = second.body.entry.token, receiver = key()
  const device = await s.api('/api/file-inbox', { action: 'register', name: 'phone' }, receiver, token)
  assert.equal(device.status, 200)
  assert.equal((await s.api('/admin/api/file-inbox', null, null, token)).status, 401)
  const send = { action: 'send', id: crypto.randomUUID(), path: path.join(s.tmpRoot, 'sample.txt'), workspaceRoot: s.tmpRoot, deviceId: device.body.id, sessionId: 'session' }
  assert.equal((await s.api('/admin/api/file-inbox', send)).status, 200)
  assert.equal((await s.api('/api/file-inbox', null, receiver, otherToken)).status, 403)
  const unrelated = key()
  const migration = await s.api('/api/file-inbox', { action: 'register-device', name: 'unrelated', legacyKey: receiver }, unrelated, otherToken)
  assert.equal(migration.status, 200)
  assert.notEqual(migration.body.id, device.body.id)
  assert.deepEqual((await s.api('/api/file-inbox', null, unrelated, otherToken)).body.transfers, [])
  assert.equal((await s.api('/api/file-inbox', null, receiver, token)).body.transfers[0].id, send.id)
  const accepted = await s.api('/api/file-inbox', { action: 'accept', id: send.id }, receiver, token)
  const download = '/fs/inbox-file?id=' + send.id + '&ticket=' + accepted.body.ticket
  assert.equal((await fetch(s.base + download, { headers: { authorization: 'Bearer ' + otherToken } })).status, 403)
  assert.equal((await fetch(s.base + download, { headers: { authorization: 'Bearer ' + s.token } })).status, 401)
  assert.equal((await s.api('/admin/api/device-keys/revoke', { id: mode.body.deviceKeys.entries[0].id })).status, 200)
  assert.equal((await fetch(s.base + download, { headers: { authorization: 'Bearer ' + token } })).status, 401)
})

test('actual gateway: rejects protected state, workspace escape and directories; rejection never exposes bytes', async t => {
  const s = await setup(t), receiver = key(), d = await s.api('/api/file-inbox', { action: 'register' }, receiver)
  const base = { action: 'send', workspaceRoot: s.tmpRoot, deviceId: d.body.id, sessionId: 'session' }
  for (const p of [path.join(s.tmpRoot, '.dsh-remote', 'file-inbox', 'index.json'), s.tmpRoot]) {
    const out = await s.api('/admin/api/file-inbox', { ...base, id: crypto.randomUUID(), path: p })
    assert.ok(out.status >= 400, p)
  }
  assert.equal((await s.api('/admin/api/file-inbox', { ...base, id: crypto.randomUUID(), path: path.join(s.tmpRoot, 'sample.txt'), workspaceRoot: path.join(s.tmpRoot, 'project-one') })).status, 403)
  const id = crypto.randomUUID()
  assert.equal((await s.api('/admin/api/file-inbox', { ...base, id, path: path.join(s.tmpRoot, 'sample.txt') })).status, 200)
  assert.equal((await s.api('/api/file-inbox', { action: 'reject', id }, receiver)).body.phase, 'rejected')
  assert.equal((await s.api('/api/file-inbox', { action: 'reject', id }, receiver)).status, 200)
  assert.equal((await s.api('/api/file-inbox', { action: 'accept', id }, receiver)).status, 409)
  assert.ok(!fs.existsSync(path.join(s.tmpRoot, '.dsh-remote', 'file-inbox', id + '.bin')))
  assert.equal((await fetch(s.base + '/api/file-inbox', { method: 'OPTIONS', headers: { origin: 'https://localhost', 'access-control-request-headers': 'x-dsh-remote-inbox-key' } })).headers.get('access-control-allow-headers').includes('x-dsh-remote-inbox-key'), true)
})

test('store: expiry, file limit, corruption, restart and changed snapshot fail closed', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-store-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const source = fs.readFileSync(path.join(__dirname, '../gateway.js'), 'utf8'), c = vm.createContext({ fs, path, crypto, Buffer, process })
  vm.runInContext(source.slice(source.indexOf('function createFileInbox('), source.indexOf('// END FILE INBOX STORE')), c)
  let time = 1000, valid = true
  const options = { root: path.join(tmp, 'store'), now: () => time, validAuth: () => valid, maxFile: 4, ttl: 100, resolveSource: async p => p }
  const store = c.createFileInbox(options), receiver = key(), d = await store.register('auth', receiver, 'phone'), local = path.join(tmp, 'file.txt')
  fs.writeFileSync(local, 'tiny')
  const row = { id: crypto.randomUUID(), deviceId: d.id, path: local, workspaceRoot: tmp, sessionId: 'session' }
  await store.send(row)
  const accepted = await store.decide('auth', receiver, row.id, 'accept')
  fs.writeFileSync(path.join(options.root, row.id + '.bin'), 'oops')
  await assert.rejects(store.download('auth', row.id, accepted.ticket), /integrity/)
  fs.writeFileSync(local, 'too large')
  await assert.rejects(store.send({ ...row, id: crypto.randomUUID() }), /too-large/)
  fs.writeFileSync(local, 'tiny'); const pending = await store.send({ ...row, id: crypto.randomUUID() })
  const reopened = c.createFileInbox(options)
  time += 101
  assert.equal((await reopened.status(pending.id, 'session')).phase, 'expired')
  await assert.rejects(reopened.decide('auth', receiver, pending.id, 'accept'), /expired/)
  assert.ok(!fs.existsSync(path.join(options.root, pending.id + '.bin')))
  valid = false
  await assert.rejects(reopened.list('auth', receiver), /not-registered/)
  fs.writeFileSync(path.join(options.root, 'index.json'), '{broken')
  await assert.rejects(c.createFileInbox(options).devices(), /storage-invalid/)
})

test('inbox long polls wake on durable changes only for the receiver, including a missed transition during reconnect', async t => {
  const s = await setup(t), keyA = key(), keyB = key()
  const register = async receiver => (await s.api('/api/file-inbox', { action: 'register-device', name: 'QA' }, receiver)).body
  const a = await register(keyA), b = await register(keyB)
  const auth = { authorization: 'Bearer ' + s.token }
  const cursor = await (await fetch(s.base + '/api/events.poll?kind=mux', { headers: auth })).json()
  const poll = async (device, since, wait = 6000) => {
    const headers = { ...auth, 'x-dsh-remote-inbox-notice': device.notice }
    if (since) headers['x-dsh-remote-inbox-since'] = since
    const r = await fetch(s.base + '/api/events.poll?kind=mux&pending=1&since=' + cursor.latestSeq +
      '&epoch=' + cursor.epoch + '&wait=' + wait, { headers, signal: AbortSignal.timeout(3500) })
    assert.equal(r.status, 200)
    return r.json()
  }
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const send = { action: 'send', id: crypto.randomUUID(), path: path.join(s.tmpRoot, 'sample.txt'),
    workspaceRoot: s.tmpRoot, deviceId: a.id, sessionId: 'qa' }
  let otherReturned = false
  const other = poll(b, '-', 1200).then(r => { otherReturned = true; return r })
  const first = poll(a, '-'), legacy = poll(a)
  await pause(120)
  assert.equal((await s.api('/admin/api/file-inbox', send)).status, 200)
  const value = await first
  assert.match(value.inboxPending, /^[0-9a-f]{24}$/)
  assert.equal((await legacy).inboxPending, value.inboxPending)
  assert.equal(value.latestSeq, cursor.latestSeq)
  assert.deepEqual(value.events, [])
  assert.equal(otherReturned, false)
  // Simulate an offline receiver that missed the wake-up.
  assert.equal((await poll(a, '-')).inboxPending, value.inboxPending)
  let returned = false
  const removal = poll(a, value.inboxPending).then(r => { returned = true; return r })
  await pause(100)
  await s.api('/admin/api/file-inbox', send)
  await pause(100)
  assert.equal(returned, false, 'repeated send or unchanged cursor must not wake the waiter')
  assert.equal((await s.api('/api/file-inbox', { action: 'reject', id: send.id }, keyA)).status, 200)
  assert.equal((await removal).inboxPending, '')
  assert.equal((await poll(a, value.inboxPending)).inboxPending, '')
  assert.equal((await other).inboxPending, '')
})
