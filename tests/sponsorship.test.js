'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')
const { once } = require('node:events')
const { spawnSync } = require('node:child_process')
const { Registry, digest } = require('../relay/registry.cjs')
const { treeAccess, binding } = require('../relay/tree-access.cjs')
const { Sponsorship, createSponsorPortal, nextMonth, amountCents } = require('../relay/sponsorship.cjs')
const { MonthlyQuota, TrafficMeter } = require('../relay/quota.cjs')
const { basicPolicy } = require('../relay/basic-policy.cjs')
const ADMIN = 'isolated-sponsorship-admin-test-secret-123456'
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)])
const proof = 'data:image/png;base64,' + PNG.toString('base64')
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const at = time => Date.parse('2026-11-09T' + time + ':00+08:00')
const input = (amount = '1') => ({ amount, screenshot: proof })
function fixture(t, { start, ...options } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sponsor-')), file = path.join(root, 'registry.json')
  Registry.init(file, { origin: 'https://relay.example.test', baseDomain: 'users.example.test' })
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let now = start ?? Date.now()
  const store = new Sponsorship({ file, serviceOrders: false, packSales: true, adminToken: ADMIN, now: () => now, mailEnabled: true, ...options })
  const registry = new Registry(file)
  return { root, file, store, registry, now: () => now, advance: ms => { now += ms }, setNow: ms => { now = ms } }
}
function verifyEmail(store, draft, email = 'person@example.test') {
  const { code, expiresAt } = store.requestVerification(draft.id, draft.token, { email }, '127.0.0.1')
  store.verificationSent(draft.id, expiresAt)
  store.verify(draft.id, code)
}
function submitted(f, email, amount) {
  const draft = f.store.draft()
  verifyEmail(f.store, draft, email)
  f.store.submit(draft.id, draft.token, input(amount))
  return draft
}
const approval = receipt => ({ verified: true, receipt })

test('activation files authorize one host, allow its retry, and expire without disabling manual enrollment', t => {
  const f = fixture(t), draft = submitted(f)
  const approved = f.store.approve(draft.id, approval('wx-activation-001'))
  assert.throws(() => f.store.activationFile(draft.id, 'wrong'), /APPLICATION_UNAUTHORIZED/)
  const registry = new Registry(f.file, f.now)
  const hostKey = () => crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const host = hostKey(), other = hostKey()
  const provisional = f.store.activationFile(draft.id, draft.token)
  const file = f.store.activationFile(draft.id, draft.token)
  assert.deepEqual(Object.keys(file), ['type', 'version', 'code', 'expiresAt'])
  assert.equal(file.type, 'dsh-remote-relay-activation')
  assert.equal(file.expiresAt, f.now() + 7 * DAY)
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(file.code), false)
  assert.throws(() => registry.enroll(provisional.code, host), /INVALID_AUTHORIZATION/)
  const result = registry.enroll(file.code, host)
  assert.deepEqual(registry.enroll(file.code, host), result)
  assert.throws(() => registry.enroll(file.code, other), /HOST_ALREADY_BOUND/)
  f.advance(7 * DAY - 1)
  assert.deepEqual(registry.enroll(file.code, host), result)
  f.advance(1)
  assert.throws(() => registry.enroll(file.code, host), /ACTIVATION_FILE_EXPIRED/)
  assert.equal(registry.enroll(f.store.claim(draft.id, draft.token).code, host).publicUrl, result.publicUrl)
  f.setNow(approved.expiresAt - HOUR)
  assert.equal(f.store.activationFile(draft.id, draft.token).expiresAt, approved.expiresAt)
})

function renewal(f, previous) {
  const draft = f.store.draft(previous.id, previous.token)
  f.store.submit(draft.id, draft.token, input())
  return { ...draft, paidAt: f.now() }
}

test('inbox activation is private, idempotent, and independent from the emailed file', t => {
  const f = fixture(t)
  const draft = submitted(f)
  assert.throws(() => f.store.sendActivation(draft.id), /DELIVERY_INACTIVE/)
  const approved = f.store.approve(draft.id, approval('wx-inbox-activation-001'))
  const delivery = f.store.sendActivation(draft.id)
  assert.deepEqual(f.store.sendActivation(draft.id), delivery)
  assert.equal(delivery.expiresAt, f.now() + 7 * DAY)
  assert.equal(f.store.status(draft.id, draft.token).unreadMessages, 1)
  const view = f.store.messages(draft.id, draft.token, 'applicant')
  assert.equal(view.messages.length, 1)
  assert.deepEqual(view.messages[0].activation, delivery)
  assert.throws(() => f.store.receiveActivation(draft.id, 'wrong-token', delivery.id), /APPLICATION_UNAUTHORIZED/)
  const other = submitted(f, 'other@example.test')
  f.store.approve(other.id, approval('wx-inbox-other-001'))
  assert.throws(() => f.store.receiveActivation(other.id, other.token, delivery.id), /DELIVERY_INACTIVE/)
  const payload = f.store.receiveActivation(draft.id, draft.token, delivery.id)
  assert.deepEqual(f.store.receiveActivation(draft.id, draft.token, delivery.id), payload)
  assert.ok(!JSON.stringify(view).includes(payload.code))
  assert.ok(!fs.readFileSync(f.file, 'utf8').includes(payload.code))
  const file = f.store.activationFile(draft.id, draft.token)
  const registry = new Registry(f.file, f.now)
  const host = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString()
  assert.equal(registry.enroll(payload.code, host).grantId, approved.grantId)
  assert.equal(registry.enroll(file.code, host).grantId, approved.grantId)
  f.advance(7 * DAY)
  assert.deepEqual(f.store.messages(draft.id, draft.token, 'applicant').messages[0].activation, { expired: true })
  assert.throws(() => f.store.receiveActivation(draft.id, draft.token, delivery.id), /DELIVERY_INACTIVE/)
  assert.notEqual(f.store.sendActivation(draft.id).id, delivery.id)
})

test('renewal activation reaches the original inbox and the renewal application', t => {
  const f = fixture(t), original = submitted(f)
  const approved = f.store.approve(original.id, approval('wx-inbox-renew-root'))
  f.setNow(approved.expiresAt)
  const renewed = renewal(f, original)
  f.store.approve(renewed.id, { ...approval('wx-inbox-renew-child'), paidAt: renewed.paidAt })
  const delivery = f.store.sendActivation(renewed.id)
  for (const row of [original, renewed]) {
    assert.deepEqual(f.store.messages(row.id, row.token, 'applicant').messages[0].activation, delivery)
    assert.equal(f.store.receiveActivation(row.id, row.token, delivery.id).expiresAt, delivery.expiresAt)
  }
  assert.throws(() => f.store.sendActivation(original.id), /DELIVERY_INACTIVE/)
})

test('sponsor minimum is one yuan, any higher amount grants one clamped calendar month', t => {
  assert.equal(amountCents('1'), 100); assert.equal(amountCents('1.01'), 101)
  for (const value of ['0.99', '-1', '1e3', '1.001', 'Infinity']) assert.throws(() => amountCents(value))
  assert.equal(new Date(nextMonth(Date.parse('2026-01-31T12:34:56Z'))).toISOString(), '2026-02-28T12:34:56.000Z')
  assert.equal(new Date(nextMonth(Date.parse('2026-01-30T17:00:00Z'))).toISOString(), '2026-02-27T17:00:00.000Z')
  const f = fixture(t), draft = submitted(f, undefined, '20')
  const result = f.store.approve(draft.id, approval('wx-receipt-001'))
  assert.equal(result.expiresAt, nextMonth(f.now()))
  assert.equal(f.registry.get(result.grantId).plan, 'sponsor-basic')
  assert.match(f.store.claim(draft.id, draft.token).code, /^dsrp_/)
  assert.equal(f.store.list()[0].amountCents, 2000)
})

test('sponsor defaults to 79 slots, allows the pilot increase to 85, and expires unpaid drafts', t => {
  assert.equal(fixture(t).store.capacity().maxUsers, 79)
  assert.equal(fixture(t, { maxUsers: 85 }).store.capacity().maxUsers, 85)
  assert.throws(() => fixture(t, { maxUsers: 86 }), /INVALID_SPONSOR_CAPACITY/)
  const f = fixture(t, { maxUsers: 2 }), a = submitted(f), b = f.store.draft()
  assert.equal(f.store.capacity().remaining, 0)
  assert.throws(() => f.store.draft(), /PILOT_FULL/)
  assert.throws(() => f.registry.issue({ expiresAt: Date.now() + 60000 }), /PILOT_FULL/)
  f.advance(91 * MINUTE)
  assert.equal(f.store.status(b.id, b.token).status, 'expired')
  assert.equal(f.store.capacity().remaining, 1)
  f.advance(86400000)
  assert.equal(f.store.status(a.id, a.token).status, 'submitted')
  f.store.reject(a.id, '未查到到账，请通过邮箱联系核对或退款。')
  assert.equal(f.store.capacity().remaining, 2)
})

test('sponsor requires application secret, validates screenshots and stores proofs outside public assets', t => {
  const f = fixture(t), draft = f.store.draft()
  assert.throws(() => f.store.submit(draft.id, 'wrong', input()), /APPLICATION_UNAUTHORIZED/)
  assert.throws(() => f.store.status(draft.id, 'wrong'), /APPLICATION_UNAUTHORIZED/)
  assert.throws(() => f.store.requestVerification(draft.id, draft.token, { email: 'bad\r\n@example.test' }, '127.0.0.1'), /INVALID_EMAIL/)
  verifyEmail(f.store, draft)
  assert.throws(() => f.store.submit(draft.id, draft.token, { ...input(), screenshot: 'data:image/svg+xml;base64,PHN2Zz4=' }), /INVALID_SCREENSHOT/)
  assert.throws(() => f.store.submit(draft.id, draft.token, { ...input(), screenshot: 'data:image/png;base64,' + Buffer.from('<script>bad</script>').toString('base64') }), /INVALID_SCREENSHOT/)
  f.store.submit(draft.id, draft.token, input())
  assert.deepEqual(f.store.proof(draft.id).bytes, PNG)
  const raw = fs.readFileSync(f.file, 'utf8')
  assert.ok(!raw.includes(PNG.toString('base64')))
  assert.ok(!raw.includes(draft.token))
  assert.equal(f.store.status(draft.id, draft.token).email, 'person@example.test')
})

test('submission and approval retries are idempotent; receipt reuse cannot open a second gateway', t => {
  const f = fixture(t), a = submitted(f)
  assert.equal(f.store.submit(a.id, a.token, input()).status, 'submitted')
  assert.throws(() => f.store.approve(a.id, { verified: false, receipt: 'wx-receipt-001' }), /VERIFIED_RECEIPT_REQUIRED/)
  const first = f.store.approve(a.id, approval('wx-receipt-001'))
  f.advance(60000)
  assert.deepEqual(f.store.approve(a.id, approval('wx-receipt-001')), first)
  const b = submitted(f, 'another@example.test')
  assert.throws(() => f.store.approve(b.id, approval('wx-receipt-001')), /RECEIPT_ALREADY_USED/)
  assert.equal(f.registry.list().length, 1)
  assert.throws(() => submitted(f, 'PERSON@example.test'), /EMAIL_ALREADY_ACTIVE/)
})

test('single-host binding survives expiry and renewal, old code cannot bind another host', t => {
  const f = fixture(t), a = submitted(f)
  const grant = f.store.approve(a.id, approval('wx-first-month'))
  const code = f.store.claim(a.id, a.token).code
  const pair = crypto.generateKeyPairSync('ed25519'), key = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const enrolled = f.registry.enroll(code, key)
  assert.equal(enrolled.monthlyLimitBytes, undefined); assert.equal(enrolled.fileTransfer, true)
  assert.throws(() => f.registry.enroll(code, other), /HOST_ALREADY_BOUND/)
  f.advance(33 * 86400000)
  assert.equal(f.store.status(a.id, a.token).status, 'expired')
  const b = renewal(f, a)
  const renewed = f.store.approve(b.id, { ...approval('wx-second-month'), paidAt: b.paidAt })
  assert.equal(renewed.expiresAt, grant.expiresAt + 30 * DAY)
  assert.equal(renewed.grantId, grant.grantId)
  assert.equal(f.registry.get(grant.grantId).publicKey, key)
  const freshCode = f.store.claim(b.id, b.token).code
  assert.throws(() => f.registry.enroll(code, key), /INVALID_AUTHORIZATION/)
  assert.throws(() => f.registry.enroll(freshCode, other), /HOST_ALREADY_BOUND/)
  assert.equal(f.registry.enroll(freshCode, key).domain, enrolled.domain)
})

test('renewal reserves one slot and validates actual payment inclusive of the seventh day', t => {
  const f = fixture(t, { start: at('12:00'), maxUsers: 1 }), original = submitted(f)
  const issued = f.store.approve(original.id, approval('wx-original-receipt'))
  assert.throws(() => f.store.draft(original.id, original.token), /RENEWAL_UNAVAILABLE/)
  f.setNow(issued.expiresAt)
  assert.equal(f.store.status(original.id, original.token).renewable, true)
  assert.throws(() => f.store.draft(original.id, 'wrong-secret'), /APPLICATION_UNAUTHORIZED/)
  assert.throws(() => f.store.draft(), /PILOT_FULL/)
  const deadline = issued.expiresAt + 7 * DAY
  f.setNow(deadline)
  const draft = f.store.draft(original.id, original.token)
  assert.deepEqual(f.store.draft(original.id, original.token), draft)
  assert.equal(f.store.capacity().remaining, 0)
  f.advance(MINUTE)
  f.store.submit(draft.id, draft.token, { ...input(), renewalDeadline: f.now(), paidAt: f.now(), expiresAt: issued.expiresAt + 365 * DAY })
  assert.deepEqual(f.store.draft(original.id, original.token), draft)
  for (const paidAt of [undefined, deadline - 1, deadline + 1]) {
    assert.throws(() => f.store.approve(draft.id, { ...approval('wx-renewal-receipt'), paidAt }), /RENEWAL_PAYMENT_OUTSIDE_WINDOW/)
  }
  assert.throws(() => f.store.approve(draft.id, { ...approval('wx-original-receipt'), paidAt: deadline }), /RECEIPT_ALREADY_USED/)
  const review = { ...approval('wx-renewal-receipt'), paidAt: deadline }
  f.advance(2 * DAY)
  const renewed = f.store.approve(draft.id, review)
  assert.equal(renewed.expiresAt, issued.expiresAt + 30 * DAY)
  assert.deepEqual(f.store.approve(draft.id, review), renewed)
  assert.equal(f.store.status(original.id, original.token).renewable, false)
  assert.throws(() => f.store.draft(original.id, original.token), /RENEWAL_UNAVAILABLE/)
})

test('an email cannot take over an expired grant and late renewal does not allocate a new one', t => {
  const f = fixture(t), original = submitted(f)
  const issued = f.store.approve(original.id, approval('wx-previous-receipt'))
  f.setNow(issued.expiresAt + DAY)
  const unrelated = f.store.draft()
  assert.throws(() => f.store.submit(unrelated.id, unrelated.token, { ...input(), email: 'person@example.test', renewalOf: original.id }), /EMAIL_ALREADY_ACTIVE/)
  f.setNow(issued.expiresAt + 7 * DAY + 1)
  assert.throws(() => f.store.draft(original.id, original.token), /RENEWAL_UNAVAILABLE/)
  const fresh = submitted(f)
  assert.notEqual(f.store.approve(fresh.id, approval('wx-new-after-window')).grantId, issued.grantId)
})

test('approval notifications contain neither the activation key nor the private query credential', t => {
  const f = fixture(t), d = submitted(f)
  f.store.approve(d.id, approval('wx-email-copy-001'))
  const message = f.store.delivery(d.id)
  assert.match(message.text, /私密查询凭证领取密钥/)
  assert.doesNotMatch(message.text, /dsrp_/)
  assert.ok(!message.text.includes(d.token))
  assert.match(f.store.claim(d.id, d.token).code, /^dsrp_/)
  assert.throws(() => f.store.claim(d.id, 'wrong'), /APPLICATION_UNAUTHORIZED/)
})
test('delivery survives restart without plaintext codes; sending remains explicitly manual', t => {
  const f = fixture(t), a = submitted(f)
  f.store.approve(a.id, approval('wx-delivery-001'))
  const message = f.store.delivery(a.id)
  assert.ok(!fs.readFileSync(f.file, 'utf8').includes('dsrp_'))
  assert.equal(f.store.status(a.id, a.token).deliveredAt, undefined)
  const restarted = new Sponsorship({ file: f.file, adminToken: ADMIN })
  assert.deepEqual(restarted.delivery(a.id), message)
  assert.equal(restarted.list()[0].sealedCode, undefined)
  assert.equal(restarted.list()[0].tokenHash, undefined)
  restarted.delivered(a.id)
  assert.ok(restarted.status(a.id, a.token).deliveredAt)
  const wrongKey = new Sponsorship({ file: f.file, adminToken: ADMIN + 'rotated' })
  assert.throws(() => wrongKey.delivery(a.id), /DELIVERY_KEY_UNAVAILABLE/)
})

test('monthly ledger cannot reset at midnight or restart and renewal starts a new bounded period', t => {
  const f = fixture(t), a = submitted(f), issued = f.store.approve(a.id, approval('wx-month-quota'))
  const file = path.join(f.root, 'monthly-quota.json'), options = { now: f.now, limit: 100, block: 10 }
  let quota = new MonthlyQuota(file, f.registry, options)
  assert.equal(quota.consume(issued.grantId, 65), true)
  f.advance(86400000)
  assert.equal(quota.view(issued.grantId).usedBytes, 65)
  quota.checkpoint(); quota = new MonthlyQuota(file, f.registry, options)
  assert.equal(quota.view(issued.grantId).usedBytes, 65)
  assert.equal(quota.view(issued.grantId).resetsAt, issued.expiresAt)
  assert.equal(quota.consume(issued.grantId, 36), false)
  assert.equal(quota.view(issued.grantId).exhausted, true)
  f.advance(33 * 86400000)
  const b = renewal(f, a), next = f.store.approve(b.id, { ...approval('wx-month-quota-2'), paidAt: b.paidAt })
  assert.equal(next.grantId, issued.grantId)
  assert.equal(quota.view(issued.grantId).usedBytes, 0)
  assert.equal(quota.view(issued.grantId).period, 'month')
})

test('monthly corrupt storage fails closed', t => {
  const f = fixture(t), file = path.join(f.root, 'monthly-quota.json')
  fs.writeFileSync(file, JSON.stringify({ version: 1, accounts: { '1122334455667788': { day: '2026-10-30', reserved: 10 } } }))
  assert.throws(() => new MonthlyQuota(file, f.registry), /QUOTA_STORAGE_UNAVAILABLE/)
})

test('operator pause survives restart, blocks only new drafts and leaves paid applications reviewable', t => {
  const f = fixture(t), a = f.store.draft()
  assert.throws(() => f.store.configure({ accepting: 'false' }), /INVALID_SPONSOR_SETTINGS/)
  f.store.configure({ accepting: false })
  assert.throws(() => f.store.draft(), { code: 'CLOSED', reason: 'paused' })
  const restarted = new Sponsorship({ file: f.file, adminToken: ADMIN, now: f.now })
  assert.equal(restarted.settings().accepting, false)
  restarted.submit(a.id, a.token, { ...input(), email: 'paid@example.test' })
  assert.equal(restarted.approve(a.id, approval('wx-paused-paid')).status, 'approved')
  restarted.configure({ accepting: true })
  assert.ok(restarted.draft().id)
})

test('revocation invalidates delivery and enrollment, is retryable and cannot target a newer renewal', t => {
  const f = fixture(t), a = submitted(f), issued = f.store.approve(a.id, approval('wx-revoke-first'))
  f.advance(33 * 86400000)
  assert.equal(f.store.list()[0].status, 'expired')
  assert.throws(() => f.store.delivered(a.id), /DELIVERY_INACTIVE/)
  const b = renewal(f, a), renewed = f.store.approve(b.id, { ...approval('wx-revoke-second'), paidAt: b.paidAt })
  assert.equal(renewed.grantId, issued.grantId)
  assert.throws(() => f.store.revoke(a.id, 'old application'), /DELIVERY_INACTIVE/)
  const code = f.store.claim(b.id, b.token).code
  assert.throws(() => f.store.revoke(b.id, ''), /REVIEW_NOTE_REQUIRED/)
  const revoked = f.store.revoke(b.id, '已与申请人联系，停止服务并人工处理退款。')
  assert.deepEqual(f.store.revoke(b.id, '已与申请人联系，停止服务并人工处理退款。'), revoked)
  assert.equal(f.store.status(b.id, b.token).status, 'revoked')
  assert.equal(f.store.approve(b.id, approval('wx-revoke-second')).status, 'revoked')
  assert.equal(f.store.list()[0].status, 'revoked')
  assert.throws(() => f.store.delivery(b.id), /DELIVERY_INACTIVE/)
  assert.throws(() => f.store.delivered(b.id), /DELIVERY_INACTIVE/)
  const key = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString()
  assert.throws(() => f.registry.enroll(code, key), /INVALID_AUTHORIZATION/)
})

test('basic policy rejects file endpoints, encoded aliases and ranged images; allows only bounded image routes', () => {
  for (const route of ['/fs', '/fs/list', '/fs/upload', '/fs/file?path=a.txt', '/remote/api/session-file?attachmentId=aa', '/api/file-inbox', '/admin/api/file-inbox', '/api/session.export', '/fs%2fupload', '/fs%252fupload']) assert.throws(() => basicPolicy({ method: 'GET', url: route, headers: {} }), /FILE_TRANSFER_NOT_ALLOWED/)
  assert.equal(basicPolicy({ method: 'GET', url: '/fs/file?path=a.png', headers: {} }), 'image')
  assert.throws(() => basicPolicy({ method: 'GET', url: '/fs/file?path=a.png', headers: { range: 'bytes=1-2' } }))
  assert.equal(basicPolicy({ method: 'POST', url: '/api/session.attachment', headers: {} }), 'attachment')
  assert.equal(basicPolicy({ method: 'POST', url: '/api/session.prompt', headers: {} }), null)
})

async function httpFixture(t, options = {}) {
  const { start, ...portalOptions } = options
  const sent = []
  const f = fixture(t, { start, serviceOrders: false })
  const qrFile = path.join(f.root, 'qr.png')
  fs.writeFileSync(qrFile, PNG)
  const portal = createSponsorPortal({ serviceOrders: process.env.DSH_RELAY_SPONSOR_SERVICE_ORDERS === 'base', packSales: !!options.serviceOrders, file: f.file, adminToken: ADMIN, now: f.now, qrFile, publicOrigin: 'https://sponsor.example.test',
    sendMail: async mail => { sent.push(mail) }, ...portalOptions })
  const server = http.createServer((req, res) => { void portal.handle(req, res).then(handled => { if (!handled) { res.writeHead(404); res.end() } }) })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const base = 'http://127.0.0.1:' + server.address().port
  const raw = (route, token, data, headers) => fetch(base + '/sponsor/' + route, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(data === undefined ? {} : { body: JSON.stringify(data) })
  })
  const call = async (...args) => {
    const response = await raw(...args)
    return { status: response.status, headers: response.headers, body: await response.json() }
  }
  const draft = async () => {
    const response = await call('api/applications', null, {})
    assert.equal(response.status, 201)
    return { ...response.body, route: 'api/applications/' + response.body.id }
  }
  const send = (d, email = 'person@example.test', headers) => call(d.route + '/email', d.token, { email }, headers)
  const verify = (d, code) => call(d.route + '/verify', null, { code })
  return { ...f, store: portal.store, base, call, raw, draft, send, verify, sent }
}

test('portal serves verified applications and authenticated review, never exposing proofs or keys publicly', async t => {
  const { raw, call, draft: begin, store, now } = await httpFixture(t, {
    contactEmail: 'ops@example.test',
    readUsage: () => ({ online: true, usedBytes: 123, limitBytes: 5e9, remainingBytes: 5e9 - 123, resetsAt: Date.now() + 60000, apiKey: 'PRIVATE_USAGE_SECRET' })
  })
  const page = await raw('')
  assert.match(await page.text(), /联系邮箱[\s\S]+保存邮箱并查看付款码[\s\S]+微信付款后，申请仍未提交/); assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const draft = await begin()
  verifyEmail(store, draft)
  assert.equal((await call('api/applications/' + draft.id, null)).status, 403)
  assert.equal((await call('api/applications/' + draft.id, draft.token, input())).status, 200)
  assert.equal((await call('api/admin/applications', draft.token)).status, 401)
  assert.equal((await call('api/admin/applications/' + draft.id + '/proof')).status, 401)
  const adminActivation = 'api/admin/applications/' + draft.id + '/activation'
  assert.equal((await call(adminActivation, ADMIN, {})).status, 409)
  assert.equal((await call('api/admin/applications/' + draft.id + '/approve', ADMIN, approval('wx-http-approval'))).status, 200)
  const status = await call('api/applications/' + draft.id, draft.token)
  assert.equal(status.body.status, 'approved'); assert.equal(status.body.sealedCode, undefined); assert.equal(status.body.code, undefined)
  assert.equal(status.headers.get('access-control-allow-origin'), null)
  const delivery = await call('api/admin/applications/' + draft.id + '/delivery', ADMIN)
  assert.doesNotMatch(delivery.body.text, /dsrp_/)
  assert.equal(delivery.body.activationAvailable, true)
  assert.equal((await call(adminActivation, draft.token, {})).status, 401)
  const exported = await call(adminActivation, ADMIN, {})
  assert.equal(exported.status, 201)
  assert.match(exported.headers.get('cache-control'), /no-store/)
  assert.match(exported.body.code, /^dsra_/)
  assert.equal(exported.body.expiresAt, now() + 7 * DAY)
  const operatorInbox = 'api/admin/applications/' + draft.id + '/activation-inbox'
  assert.equal((await call(operatorInbox, draft.token, {})).status, 401)
  const delivered = await call(operatorInbox, ADMIN, {})
  assert.equal(delivered.status, 202)
  assert.doesNotMatch(JSON.stringify(delivered.body), /dsra_/)
  assert.equal((await call(draft.route + '/activation-inbox', null, { deliveryId: delivered.body.id })).status, 403)
  const received = await call(draft.route + '/activation-inbox', draft.token, { deliveryId: delivered.body.id })
  assert.equal(received.status, 200)
  assert.match(received.headers.get('cache-control'), /no-store/)
  assert.match(received.body.code, /^dsra_/)
  assert.equal((await call(draft.route + '/claim')).status, 403)
  assert.match((await call(draft.route + '/claim', draft.token)).body.code, /^dsrp_/)
  const listing = await call('api/admin/applications', ADMIN)
  assert.equal(listing.body.applications[0].usage.usedBytes, 123)
  assert.doesNotMatch(JSON.stringify(listing.body), /PRIVATE_USAGE_SECRET|apiKey/)
  assert.equal((await call('api/config')).headers.get('access-control-allow-origin'), '*')
  assert.equal((await call('api/config')).body.contactEmail, 'ops@example.test')
  assert.equal((await call('api/admin/config', draft.token)).status, 401)
  assert.equal((await call('api/admin/config', ADMIN, { accepting: 'false' })).status, 400)
  assert.equal((await call('api/admin/config', ADMIN, { accepting: false })).body.accepting, false)
  assert.equal((await call('api/config')).body.accepting, false)
  assert.equal((await call('api/applications', null, {})).status, 409)
  assert.equal((await call('api/admin/applications/' + draft.id + '/revoke', draft.token, { note: 'test' })).status, 401)
  assert.equal((await call('api/admin/applications/' + draft.id + '/revoke', ADMIN, { note: '人工退款处理' })).body.status, 'revoked')
  assert.equal((await call('api/applications/' + draft.id, draft.token)).body.status, 'revoked')
  assert.equal((await call('api/admin/applications/' + draft.id + '/delivery', ADMIN)).status, 409)
})

test('operations endpoint separates monitor and review credentials and counts each submitted order once', async t => {
  const operationsToken = 'A'.repeat(43)
  let submitted = 0
  const f = await httpFixture(t, { operationsToken, onSubmitted: () => submitted++ })
  assert.equal((await f.call('api/operations')).status, 401)
  assert.equal((await f.call('api/operations', ADMIN)).status, 401)
  assert.equal((await f.call('api/admin/applications', operationsToken)).status, 401)
  assert.equal((await f.call('api/operations', operationsToken, {})).status, 405)
  const page = await f.raw('monitor')
  assert.equal(page.status, 200)
  assert.match(await page.text(), /只读监控密钥/)
  assert.equal((await f.raw('monitor.js')).status, 200)

  const pending = await f.draft()
  const data = { ...input(), email: 'private@example.test' }
  assert.equal((await f.call(pending.route, pending.token, data)).status, 200)
  assert.equal((await f.call(pending.route, pending.token, data)).status, 200)
  assert.equal(submitted, 1)
  const monitor = await f.call('api/operations', operationsToken)
  assert.equal(monitor.status, 200)
  assert.equal(monitor.headers.get('cache-control'), 'no-store')
  assert.equal(monitor.headers.get('access-control-allow-origin'), null)
  assert.deepEqual(monitor.body.orders, { pending: 1, oldestPendingAt: f.now(), approved: 0 })
  assert.doesNotMatch(JSON.stringify(monitor.body), /private@example|screenshot|proof|secret|\bgrantId\b/)
  assert.equal((await f.call('api/admin/applications/' + pending.id + '/approve', ADMIN, approval('wx-monitor-test'))).status, 200)
  const approved = (await f.call('api/operations', operationsToken)).body
  assert.deepEqual(approved.orders, { pending: 0, oldestPendingAt: null, approved: 1 })
  assert.deepEqual(approved.hosts, { active: 1, bound: 0, online: 0, paired: 0, devices: 0, pairingUnknown: 0 })
})

const python = (process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])
  .find(name => spawnSync(name, ['--version'], { windowsHide: true }).status === 0)
test('private monitor projects valid ballots and paged feedback only after read-only authentication', { skip: !python }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-feedback-view-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const feedbackFile = path.join(dir, 'snapshot.json'), operationsToken = 'O'.repeat(43)
  const f = await httpFixture(t, { feedbackFile, operationsToken })
  const endpoint = 'api/operations/feedback'
  const read = query => f.call(endpoint + query, operationsToken)
  const origin = 'https://other.example.test'
  const denied = await f.call(endpoint, null, undefined, { origin })
  assert.equal(denied.status, 401)
  assert.equal(denied.headers.get('access-control-allow-origin'), null)
  const preflight = await fetch(f.base + '/sponsor/' + endpoint, {
    method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' }
  })
  assert.equal(preflight.status, 405)
  assert.equal(preflight.headers.get('access-control-allow-origin'), null)
  assert.equal((await preflight.json()).error, 'METHOD_NOT_ALLOWED')
  assert.equal((await f.call(endpoint, ADMIN)).status, 401)
  assert.equal((await f.call(endpoint, operationsToken, {})).status, 405)
  assert.equal((await read('')).status, 503)
  assert.equal((await f.call('api/operations', operationsToken)).body.feedbackEnabled, true)
  const options = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]
  const old = { id: 'old', title: 'Old', expiresAt: '2020-01-01', poll: { id: 'classic', options } }
  const poll = { id: 'survey', questions: [{ id: 'q', type: 'multiple', options },
    { id: 'why', type: 'text', question: 'Why?', required: false }] }
  const current = { id: 'current', publishedAt: '2021-01-01', title: 'New', poll }
  fs.writeFileSync(path.join(dir, 'announcements.json'), JSON.stringify({ items: [old, current, { ...current, id: 'hidden', disabled: true }] }))
  const ballot = (optionIds, text, announcementId = 'current') => ({ type: 'poll', message: 'POLL ' + JSON.stringify({
    pollId: poll.id, announcementId, answers: [{ questionId: 'q', optionIds }, { questionId: 'why', text }]
  }) })
  const records = [
    { type: 'poll', announcementId: 'old', pollId: 'classic', optionId: 'a' },
    ballot(['a', 'b'], '<b>hello</b>'), ballot(['b'], '   '), ballot(['x'], 'PRIVATE_BAD'), ballot(['b'], 'PRIVATE_HIDDEN', 'hidden'),
    ...Array.from({ length: 11 }, (_, i) => ({ type: 'suggestion', message: 'note-' + i }))
  ].map(row => JSON.stringify({ ...row, ts: '2026-01-01T00:00:00Z', ip: 'PRIVATE_IP', contact: 'PRIVATE_CONTACT',
    diagnostics: { text: 'PRIVATE_LOG' }, serverInfo: 'PRIVATE_SERVER' }))
  fs.writeFileSync(path.join(dir, 'feedback.jsonl'), 'broken\n' + records.join('\n'))
  const result = spawnSync(python, ['-B', path.resolve(__dirname, '../ops/feedback-collector/monitor_feedback.py'), dir, feedbackFile],
    { windowsHide: true, encoding: 'utf8', env: { ...process.env, HOME: dir, USERPROFILE: dir, DSH_HOME: dir,
      DSH_REMOTE_FS_ROOT: dir, HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', http_proxy: '', https_proxy: '', all_proxy: '' } })
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(fs.readFileSync(feedbackFile, 'utf8'), /PRIVATE|diagnostics|contact|serverInfo|POLL /)
  const summary = await f.call(endpoint, operationsToken, undefined, { origin })
  assert.equal(summary.status, 200)
  assert.equal(summary.headers.get('cache-control'), 'no-store')
  assert.equal(summary.headers.get('access-control-allow-origin'), null)
  assert.deepEqual(summary.body.polls.map(p => [p.pollId, p.submissions, p.commentCount]), [['survey', 2, 1], ['classic', 1, 0]])
  assert.deepEqual(summary.body.polls[0].questions[0].options.map(o => o.count), [1, 2])
  assert.equal(summary.body.polls[1].status, 'closed')
  assert.doesNotMatch(JSON.stringify(summary.body), /hello|note-|comments/)
  const comments = await read('?view=comments&announcement=current&poll=survey')
  assert.deepEqual(comments.body.entries, [{ at: Date.parse('2026-01-01'), question: 'Why?', text: '<b>hello</b>' }])
  assert.equal((await read('?view=comments&announcement=old&poll=classic')).body.entries.length, 0)
  assert.equal((await read('?view=comments&poll=unknown')).status, 404)
  assert.equal((await read('?view=feedback')).body.entries[0].text, 'note-10')
  assert.deepEqual((await read('?view=feedback&page=2')).body.entries.map(e => e.text), ['note-0'])
  assert.equal((await read('?view=feedback&page=-1')).status, 400)
  f.advance(180000)
  assert.equal((await read('')).status, 503)
  assert.equal((await f.call('api/operations', operationsToken)).status, 200)
})

test('renewal HTTP endpoint requires the previous query credential and hides the QR after the deadline', async t => {
  const f = await httpFixture(t), original = await f.draft()
  verifyEmail(f.store, original)
  await f.call(original.route, original.token, input())
  const issued = f.store.approve(original.id, approval('wx-http-original'))
  f.setNow(issued.expiresAt + 7 * DAY)
  assert.equal((await f.call(original.route + '/renew', null, {})).status, 403)
  const { status, body: draft } = await f.call(original.route + '/renew', original.token, {})
  assert.equal(status, 201)
  const route = 'api/applications/' + draft.id
  assert.equal((await f.call(route + '/qr', draft.token)).body.error, 'CONTACT_REQUIRED')
  assert.equal((await f.call(route + '/contact', draft.token, { email: 'person@example.test' })).status, 200)
  assert.equal((await f.raw(route + '/qr', draft.token)).status, 200)
  f.advance(1)
  assert.equal((await f.raw(route + '/qr', draft.token)).status, 409)
  assert.equal((await f.call(route, draft.token, input())).status, 200)
  assert.equal((await f.call('api/admin/applications/' + draft.id + '/approve', draft.token, { ...approval('wx-http-renewed'), paidAt: f.now() - 1 })).status, 401)
  assert.equal((await f.call('api/admin/applications/' + draft.id + '/approve', ADMIN, { ...approval('wx-http-renewed'), paidAt: f.now() - 1 })).body.expiresAt, issued.expiresAt + 30 * DAY)
})

test('environment emergency pause cannot be overridden from the admin page', async t => {
  const { call } = await httpFixture(t, { start: at('23:05'), accepting: false })
  assert.equal((await call('api/admin/config', ADMIN, { accepting: false })).body.emergencyPaused, true)
  assert.equal((await call('api/config')).body.reason, 'emergency')
  assert.equal((await call('api/admin/config', ADMIN, { accepting: true })).body.emergencyPaused, true)
  assert.equal((await call('api/config')).body.open, false)
  const closed = await call('api/applications', null, {})
  assert.equal(closed.status, 409)
  assert.deepEqual(closed.body, { error: 'CLOSED', reason: 'emergency' })
})

test('applications and the payment flow work at night with sending disabled', async t => {
  const f = await httpFixture(t, { start: at('23:05'), sendMail: undefined })
  const d = await f.draft()
  assert.equal((await f.call('api/config')).body.mailEnabled, false)
  assert.equal((await f.call('api/config')).body.contactBeforePayment, true)
  assert.equal((await f.call(d.route + '/contact', d.token, { email: 'night@example.test' })).status, 200)
  assert.equal((await f.raw(d.route + '/qr', d.token)).status, 200)
  assert.equal((await f.send(d)).status, 503)
  assert.equal((await f.call(d.route, d.token, { ...input(), email: 'night@example.test' })).status, 200)
  assert.equal((await f.call(d.route, d.token)).body.emailVerified, false)
  assert.equal((await f.call(d.route + '/claim', d.token)).status, 409)
})
test('saving contact requires an editable private draft, survives restart and does not verify, submit or send', async t => {
  const f = await httpFixture(t, { serviceOrders: true }), a = await f.draft(), other = await f.draft()
  const contact = a.route + '/contact', qr = a.route + '/qr', email = 'first@example.test'
  assert.equal((await f.call(contact, other.token, { email })).status, 403)
  for (const invalid of ['', 'nope', 'a@x', 'a@b.x\r\n', ['first@example.test']]) {
    assert.equal((await f.call(contact, a.token, { email: invalid })).body.error, 'INVALID_EMAIL')
  }
  assert.equal((await f.call(qr, a.token)).body.error, 'CONTACT_REQUIRED')
  const saved = await f.call(contact, a.token, { email: 'First@example.test', emailVerified: true, status: 'submitted' })
  assert.deepEqual(saved.body, { id: a.id, status: 'draft', contactSaved: true })
  assert.equal(saved.headers.get('access-control-allow-origin'), null)
  assert.equal((await f.raw(qr, other.token)).status, 403)
  assert.equal((await f.raw(qr, a.token)).status, 200)
  const reopened = new Sponsorship({ file: f.file, adminToken: ADMIN, serviceOrders: true, now: f.now })
  const draft = reopened.status(a.id, a.token)
  assert.equal(draft.status, 'draft')
  assert.equal(draft.email, email)
  assert.equal(draft.emailVerified, false)
  assert.equal(draft.contactSaved, true)
  assert.equal(draft.reservedUntil, a.reservedUntil)
  const row = (await f.call('api/admin/applications', ADMIN)).body.applications.find(item => item.id === a.id)
  assert.equal(row.email, email)
  assert.equal(row.unsubmitted, true)
  assert.equal(f.sent.length, 0)
  assert.equal((await f.call(a.route, a.token, input('5'))).body.status, 'submitted')
  assert.equal((await f.call(contact, a.token, { email: 'other@example.test' })).status, 409)
  assert.equal((await f.call(other.route + '/contact', other.token, { email })).body.error, 'EMAIL_ALREADY_ACTIVE')
  f.advance(2 * DAY)
  assert.equal((await f.call(other.route + '/contact', other.token, { email: 'other@example.test' })).status, 409)
})
test('changing a saved address invalidates old verification links and test mail cannot replace payment consent', async t => {
  const f = await httpFixture(t), d = await f.draft()
  const save = email => f.call(d.route + '/contact', d.token, { email })
  await save('old@example.test')
  await f.send(d, 'old@example.test')
  const code = new URL(f.sent[0].text.match(/https:\/\/\S+/)[0]).hash.split('.')[1]
  assert.equal((await save('new@example.test')).status, 200)
  assert.equal((await f.verify(d, code)).status, 410)
  f.advance(MINUTE)
  verifyEmail(f.store, d, 'new@example.test')
  await save('new@example.test')
  assert.equal((await f.call(d.route, d.token)).body.emailVerified, true)
  await save('changed@example.test')
  assert.equal((await f.call(d.route, d.token)).body.emailVerified, false)
  f.advance(MINUTE)
  assert.equal((await f.send(d, 'test@example.test')).status, 202)
  assert.equal((await f.call(d.route + '/qr', d.token)).body.error, 'CONTACT_REQUIRED')
})
test('optional test email is request-limited and only a deliberate POST confirms receipt', async t => {
  const f = await httpFixture(t, { start: at('23:05') }), d = await f.draft()
  assert.equal((await f.send(d)).status, 202)
  assert.equal((await f.send(d)).status, 429)
  const link = f.sent[0].text.match(/https:\/\/\S+/)[0]
  const { hash } = new URL(link)
  const code = hash.split('.')[1]
  assert.match(code, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(!JSON.stringify(f.registry.read()).includes(code))
  assert.equal((await f.call(d.route + '/verify')).status, 405)
  assert.equal((await f.call(d.route, d.token)).body.emailVerified, false)
  assert.equal((await f.verify(d, 'a'.repeat(43))).status, 403)
  assert.equal((await f.verify(d, code)).body.verified, true)
  assert.equal((await f.verify(d, code)).status, 410)
  assert.equal((await f.call(d.route, d.token)).body.emailVerified, true)
})
test('reviewers can reach an unsubmitted order without an email or previous message; only its holder can reply', async t => {
  const f = await httpFixture(t, { serviceOrders: true }), first = await f.draft(), second = await f.draft()
  const admin = 'api/admin/applications', thread = admin + '/' + first.id + '/messages'
  assert.equal((await f.call(admin, first.token)).status, 401)
  const rows = (await f.call(admin, ADMIN)).body.applications
  const item = rows.find(row => row.id === first.id)
  assert.deepEqual(item, { id: first.id, status: 'draft', unsubmitted: true, createdAt: f.now(),
    reservedUntil: first.reservedUntil, unreadMessages: 0 })
  const reminder = { text: '如果已付款请勿重复付款。', requestId: 'operator_draft_001' }
  assert.equal((await f.call(thread, first.token, reminder)).status, 401)
  assert.equal((await f.call(thread, ADMIN, reminder)).body.canNotify, false)
  assert.equal((await f.call(thread, ADMIN, reminder)).body.messages.length, 1)
  assert.equal((await f.call(first.route + '/messages', second.token)).status, 403)
  assert.equal((await f.call(first.route + '/messages', second.token, reminder)).status, 403)
  const status = (await f.call(first.route, first.token)).body
  assert.equal(status.unreadMessages, 1)
  assert.equal(status.lastOperatorMessageAt, f.now())
  assert.equal((await f.call(second.route, second.token)).body.lastOperatorMessageAt, 0)
  assert.ok(!JSON.stringify(status).includes(reminder.text))
  assert.equal((await f.call(first.route + '/messages', first.token, { text: '如何补交？', requestId: 'applicant_draft_01' })).body.messages.length, 2)
  assert.equal((await f.call(thread, ADMIN)).body.unread, 1)
  assert.equal((await f.call(first.route, first.token, input('5'))).body.error, 'INVALID_EMAIL')
  assert.equal((await f.call(first.route, first.token, { ...input('5'), email: 'payer@example.test' })).body.status, 'submitted')
  assert.equal((await f.call(first.route + '/messages', first.token)).body.messages[0].text, reminder.text)
  assert.equal(f.sent.length, 0)
})

test('expired drafts keep a private contact stub without extending payment, contact data or reservations', async t => {
  const f = await httpFixture(t, { serviceOrders: true, maxUsers: 3 })
  const a = await f.draft(), silent = await f.draft(), pending = await f.draft()
  verifyEmail(f.store, a, 'unsubmitted@example.test')
  assert.equal((await f.call(a.route + '/contact', a.token, { email: 'unsubmitted@example.test' })).status, 200)
  f.store.submit(pending.id, pending.token, { ...input('5'), email: 'pending@example.test' })
  f.advance(2 * DAY)
  assert.equal(f.store.capacity().remaining, 2)
  await f.draft()
  const contact = f.registry.read().sponsorship.applications.find(row => row.id === a.id)
  assert.deepEqual(Object.keys(contact).sort(), ['createdAt', 'id', 'reservedUntil', 'status', 'tokenHash'])
  const list = (await f.call('api/admin/applications', ADMIN)).body.applications
  assert.equal(list.find(row => row.id === a.id).status, 'expired')
  assert.equal(list.find(row => row.id === a.id).unsubmitted, true)
  assert.equal((await f.raw(a.route + '/qr', a.token)).status, 409)
  assert.equal((await f.call(a.route, a.token, { ...input('5'), email: 'new@example.test' })).status, 409)
  assert.equal((await f.call('api/admin/applications/' + a.id + '/approve', ADMIN, approval('receipt-not-allowed'))).status, 409)
  const thread = 'api/admin/applications/' + a.id + '/messages'
  assert.equal((await f.call(thread, ADMIN, { text: '请保留付款记录。', requestId: 'operator_expired_01' })).body.canNotify, false)
  assert.equal((await f.call(a.route + '/messages', silent.token)).status, 403)
  assert.equal((await f.call(a.route + '/messages', a.token, { text: '收到', requestId: 'applicant_expired_01' })).body.messages.length, 2)
  f.advance(6 * DAY)
  await f.draft()
  assert.equal((await f.call(silent.route, silent.token)).status, 404)
  assert.equal((await f.call(a.route + '/messages', a.token)).body.messages.length, 2)
  assert.equal((await f.call(pending.route, pending.token)).body.status, 'submitted')
  assert.deepEqual(f.store.proof(pending.id).bytes, PNG)
  assert.equal(f.sent.length, 0)
})

test('silent contact stubs are bounded and cannot prevent a new reservation', t => {
  const f = fixture(t, { maxUsers: 1 }), old = f.store.draft()
  f.advance(2 * DAY)
  f.registry.change(state => {
    const rows = state.sponsorship.applications
    for (let i = 0; i < 2000; i++) rows.push({ ...rows[0], createdAt: rows[0].createdAt + i + 1, id: 'R' + String(i).padStart(16, '0') })
  })
  const next = f.store.draft()
  assert.equal(f.store.status(next.id, next.token).status, 'draft')
  assert.throws(() => f.store.status(old.id, old.token), /NOT_FOUND/)
  assert.equal(f.store.list().filter(row => row.status === 'expired').length, 2000)
})

test('private thread separates roles and applications and records unread and idempotent replies', async t => {
  const f = await httpFixture(t), a = await f.draft(), b = await f.draft()
  const operator = 'api/admin/applications/' + a.id + '/messages'
  const route = a.route + '/messages', post = { text: '<img> 我已付款', requestId: 'first_message_001' }
  assert.equal((await f.call(route, b.token, post)).status, 403)
  assert.equal((await f.call(operator, a.token)).status, 401)
  assert.equal((await f.call(route, a.token, post)).body.messages.length, 1)
  assert.equal((await f.call(route, a.token, post)).body.messages.length, 1)
  assert.equal((await f.call(route, a.token, { ...post, text: 'changed' })).status, 400)
  assert.equal((await f.call('api/admin/applications', ADMIN)).body.applications[0].unreadMessages, 1)
  assert.equal((await f.call(operator, ADMIN, { seenThrough: 1 })).body.unread, 0)
  assert.equal((await f.call(operator, ADMIN, { text: '已看到，请保留付款记录。', requestId: 'operator_reply_01' })).status, 200)
  assert.equal((await f.call(a.route, a.token)).body.unreadMessages, 1)
  assert.equal((await f.call(b.route, b.token)).body.unreadMessages, 0)
  const result = await f.call(route, a.token)
  assert.equal(result.body.messages[1].sender, 'operator')
  assert.equal(result.body.messages[0].text, post.text)
  assert.ok(!JSON.stringify(result.body).includes(post.requestId))
  assert.equal((await f.call(route, a.token, { seenThrough: 2 })).body.unread, 0)
  f.advance(2 * DAY)
  assert.equal((await f.call(route, a.token)).body.messages.length, 2)
})
test('opt-in reply reminder carries no private content and is sent once', async t => {
  const f = await httpFixture(t), d = await f.draft()
  verifyEmail(f.store, d)
  f.store.submit(d.id, d.token, { ...input(), notifyEmail: true })
  const path = 'api/admin/applications/' + d.id
  await f.call(path + '/messages', ADMIN, { text: 'PRIVATE_REPLY', requestId: 'operator_reply_01' })
  assert.equal((await f.call(path + '/notify', ADMIN, {})).status, 202)
  assert.equal((await f.call(path + '/notify', ADMIN, {})).status, 409)
  assert.equal(f.sent.length, 1)
  assert.doesNotMatch(JSON.stringify(f.sent), /PRIVATE_REPLY|dsrp_/)
  assert.ok(!JSON.stringify(f.sent).includes(d.token))
})

test('contract 13: legacy submitted and approved rows remain readable', async t => {
  const f = await httpFixture(t), pending = submitted(f), approved = submitted(f, 'approved@example.test')
  f.store.approve(approved.id, approval('wx-legacy-approved'))
  f.registry.change(state => {
    for (const row of state.sponsorship.applications) {
      delete row.emailVerifiedAt
      for (const field of Object.keys(row).filter(name => name.startsWith('verify'))) delete row[field]
    }
  })
  const before = (await f.call('api/applications/' + pending.id, pending.token)).body
  const after = (await f.call('api/applications/' + approved.id, approved.token)).body
  assert.equal(before.status, 'submitted'); assert.equal(after.status, 'approved')
  assert.equal(before.emailVerified, false); assert.equal(after.emailVerified, false)
  assert.equal((await f.call('api/applications/' + pending.id, pending.token, input())).status, 200)
  assert.match(f.store.claim(approved.id, approved.token).code, /^dsrp_/)
  t.diagnostic('legacy status=' + before.status + ',' + after.status + '; legacy submit retry=200')
})

const serviceReview = (f, receipt, verifiedAmountCents) => ({ ...approval(receipt), verifiedAmountCents, paidAt: f.now() })
const beijing = time => Date.parse(time + '+08:00')

test('reopened checkout accepts the earlier draft payment without changing either creation time', async t => {
  const start = beijing('2026-12-29T18:08:52.208'), paidAt = beijing('2026-12-29T18:09:33')
  const f = await httpFixture(t, { serviceOrders: true, start })
  const a = await f.draft()
  const email = 'buyer@example.test'
  assert.equal((await f.call(a.route + '/contact', a.token, { email: 'Buyer@example.test' })).status, 200)
  assert.equal((await f.raw(a.route + '/qr', a.token)).status, 200)
  const createdAt = beijing('2026-12-29T18:10:29.143')
  f.setNow(createdAt)
  const b = await f.draft()
  assert.notEqual(a.id, b.id)
  assert.equal((await f.call(a.route, b.token)).status, 403)
  const submittedAt = beijing('2026-12-29T18:10:54.889')
  f.setNow(submittedAt)
  assert.equal((await f.call(b.route, b.token, { ...input('5'), email })).body.status, 'submitted')
  const review = { ...serviceReview(f, 'wx-reopened-order', 500), paidAt }
  const approve = data => f.call('api/admin/applications/' + b.id + '/approve', ADMIN, { ...review, ...data })
  for (const invalid of [undefined, paidAt - 7 * DAY, Math.floor(start / 1000) * 1000 - 1, submittedAt + 1]) {
    const result = await approve({ paidAt: invalid })
    assert.equal(result.status, 409)
    assert.equal(result.body.error, 'ORDER_PAYMENT_OUTSIDE_WINDOW')
  }
  assert.equal((await approve({ verifiedAmountCents: 1000 })).body.error, 'ORDER_AMOUNT_MISMATCH')
  const accepted = await approve({})
  assert.equal(accepted.status, 200, accepted.body.error)
  assert.equal(accepted.body.status, 'approved')
  assert.deepEqual((await approve({})).body, accepted.body)
  const rows = (await f.call('api/admin/applications', ADMIN)).body.applications
  assert.equal(rows.find(row => row.id === a.id).createdAt, start)
  const row = rows.find(item => item.id === b.id)
  assert.equal(row.createdAt, createdAt)
  assert.equal(row.submittedAt, submittedAt)
  assert.equal(row.paidAt, paidAt)
  assert.deepEqual(row.paymentDraft, { id: a.id, from: start })
  assert.ok(!JSON.stringify((await f.call(b.route, b.token)).body).includes(a.id))
})

test('reopened checkout cannot borrow unrelated, unconfirmed, expired or already submitted drafts', t => {
  const f = fixture(t, { serviceOrders: true, start: at('10:00') })
  const { store } = f, email = 'buyer@example.test'
  const contact = (draft, value = email) => store.saveContact(draft.id, draft.token, { email: value })
  const expired = store.draft()
  contact(expired)
  f.advance(90 * MINUTE)
  const other = store.draft(), late = store.draft(), rejected = store.draft()
  contact(other, 'other@example.test')
  verifyEmail(store, store.draft(), email)
  contact(rejected)
  store.submit(rejected.id, rejected.token, input('5'))
  store.reject(rejected.id, 'isolated test')
  contact(store.draft(undefined, undefined, { packs: [1] }))
  contact(store.treeDraft({ proof: 'e'.repeat(64), id: '', target: 'a'.repeat(64), months: 1 }))
  const paidAt = f.now()
  f.advance(MINUTE)
  const b = store.draft()
  f.advance(MINUTE)
  contact(late)
  contact(b, 'other@example.test')
  store.submit(b.id, b.token, { ...input('5'), email, paymentDraft: { id: other.id, from: paidAt } })
  const review = serviceReview(f, 'wx-unrelated-order', 500)
  assert.throws(() => store.approve(b.id, { ...review, paidAt }), /ORDER_PAYMENT_OUTSIDE_WINDOW/)
  assert.equal(store.approve(b.id, review).status, 'approved')
})

test('reopened checkout never backdates a changed contact and keeps an overlapping legacy draft eligible', t => {
  const f = fixture(t, { serviceOrders: true, start: at('10:00') })
  const { store } = f, email = 'buyer@example.test'
  const a = store.draft(), changed = store.draft()
  store.saveContact(a.id, a.token, { email })
  store.saveContact(changed.id, changed.token, { email: 'other@example.test' })
  f.registry.change(state => { delete state.sponsorship.applications[0].contactSavedAt })
  const paidAt = f.now()
  f.advance(89 * MINUTE)
  store.saveContact(changed.id, changed.token, { email: 'replacement@example.test' })
  const b = store.draft(), c = store.draft()
  f.advance(2 * MINUTE) // A expired between B's creation and proof upload.
  store.submit(b.id, b.token, { ...input('5'), email })
  store.submit(c.id, c.token, { ...input('5'), email: 'replacement@example.test' })
  const review = { ...serviceReview(f, 'wx-overlapping-draft', 500), paidAt }
  assert.throws(() => store.approve(c.id, review), /ORDER_PAYMENT_OUTSIDE_WINDOW/)
  assert.equal(store.approve(b.id, review).status, 'approved')
  assert.throws(() => store.approve(c.id, { ...review, paidAt: f.now() }), /RECEIPT_ALREADY_USED/)
})

test('reopened checkout freezes the earliest matching quote at submission across cleanup and delayed review', t => {
  const start = at('10:00') + 208, f = fixture(t, { serviceOrders: true, start })
  const { store } = f, email = 'buyer@example.test'
  const draft = packs => {
    const d = store.draft(undefined, undefined, { packs })
    store.saveContact(d.id, d.token, { email })
    return d
  }
  draft([1]) // Same price as two months, different service.
  f.advance(MINUTE)
  const a = draft([0, 0])
  const paidAt = Math.floor(f.now() / 1000) * 1000
  f.advance(MINUTE)
  store.saveContact(a.id, a.token, { email })
  draft([0, 0])
  f.advance(MINUTE)
  const b = draft([0, 0])
  store.submit(b.id, b.token, input('10'))
  f.advance(8 * DAY)
  store.draft()
  const restarted = new Sponsorship({ file: f.file, adminToken: ADMIN, now: f.now })
  assert.ok(!restarted.list().some(row => row.id === a.id))
  const review = serviceReview(f, 'wx-delayed-review', 1000)
  assert.throws(() => restarted.approve(b.id, { ...review, paidAt: paidAt - 1 }), /ORDER_PAYMENT_OUTSIDE_WINDOW/)
  assert.equal(restarted.approve(b.id, { ...review, paidAt }).status, 'approved')
})

function sharedSponsor(f) {
  const { store } = f
  const app = store.draft()
  store.submit(app.id, app.token, { ...input('5'), email: 'tree@example.test' })
  const { grantId: id, expiresAt } = store.approve(app.id, serviceReview(f, 'test-tree-open', 500))
  const proof = 'e'.repeat(64)
  const action = (action, data) => treeAccess(store.registry, { action, proof, id, ...data }, () => {})
  const enroll = (code, pair = crypto.generateKeyPairSync('ed25519')) => {
    const pem = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString()
    const fingerprint = digest(pem)
    if (!code) {
      action('add', { target: fingerprint })
      code = action('key', { target: fingerprint }).key
    }
    const host = store.registry.enroll(code, pem)
    return { ...host, pair, pem, remove: () => action('remove', { seat: host.grantId, target: fingerprint }) }
  }
  const first = enroll(store.claim(app.id, app.token).code)
  const bytes = Buffer.from(JSON.stringify(['dsh-relay-tree-v1', id, binding(proof)]))
  action('link', { signature: crypto.sign(null, bytes, first.pair.privateKey).toString('base64url') })
  return { app, first, second: enroll(), enroll, expiresAt }
}

test('upgrading an enrolled pilot order preserves its identity and usage across renewal, swap and extra service', t => {
  const f = fixture(t)
  const old = submitted(f)
  const { grantId: id, expiresAt } = f.store.approve(old.id, approval('pilot-tree-existing'))
  const pair = crypto.generateKeyPairSync('ed25519')
  const key = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const first = f.store.registry.enroll(f.store.claim(old.id, old.token).code, key)
  const oldQuota = new MonthlyQuota(path.join(f.root, 'monthly-quota.json'), f.store.registry)
  oldQuota.consume(id, 3245)
  oldQuota.checkpoint()
  const store = new Sponsorship({ file: f.file, adminToken: ADMIN, now: f.now })
  const proof = 'e'.repeat(64)
  const action = (action, data) => treeAccess(store.registry, { action, proof, id, ...data }, () => {})
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(['dsh-relay-tree-v1', id, binding(proof)])), pair.privateKey).toString('base64url')
  action('link', { signature })
  action('link', { signature })
  assert.equal(store.status(old.id, old.token).status, 'approved')
  assert.equal(store.registry.get(id).expiresAt, expiresAt)
  const add = target => action('add', { target })
  const [a, b, c] = ['a','b','c'].map(ch => ch.repeat(64))
  add(a)
  add(b)
  assert.throws(() => add(c), /TREE_HOST_LIMIT/)
  const pay = (id, target, receipt) => {
    const draft = store.treeDraft({ proof, id, target, months: 1 })
    store.submit(draft.id, draft.token, { ...input('5'), email: 'tree@example.test' })
    return store.approve(draft.id, serviceReview(f, receipt, 500))
  }
  const renewed = pay(id, null, 'pilot-tree-renew')
  assert.equal(renewed.grantId, id)
  assert.ok(renewed.expiresAt > expiresAt)
  assert.equal(store.registry.byDomain(first.domain).publicKey, key)
  const seats = () => action('list').services.find(s => s.id === id).seats
  assert.equal(seats().length, 3)
  action('remove', { seat: seats().find(s => s.fingerprint === b).id, target: b })
  add(c)
  assert.deepEqual(new Set(seats().map(s => s.fingerprint)), new Set([digest(key), a, c]))
  const extra = pay('', b, 'pilot-tree-add')
  assert.notEqual(extra.grantId, id)
  assert.equal(action('list').services.length, 2)
  assert.equal(store.registry.get(id).serviceExpiresAt, renewed.expiresAt)
  const meter = new TrafficMeter(path.join(f.root, 'monthly-usage.json'), store.registry)
  assert.equal(meter.view(id).usedBytes, 3245)
  assert.equal(meter.consume(id, 80_000_000_000), true)
  assert.equal(meter.view(id).usedBytes, 80_000_003_245)
  assert.equal(meter.view(id).exhausted, false)
})

test('shared sponsor sessions follow the enrolled host, including after the original host leaves', async t => {
  const f = await httpFixture(t, { serviceOrders: true })
  const { app, first, second, enroll } = sharedSponsor(f)
  const route = 'api/applications/' + app.id
  async function sign({ grantId, pair }, key = pair.privateKey) {
    const { nonce } = (await f.call('api/host/challenge', null, { grantId })).body
    const bytes = Buffer.from(JSON.stringify(['dsh-host-billing-v1', grantId, nonce]))
    return { grantId, nonce, signature: crypto.sign(null, bytes, key).toString('base64url') }
  }
  const access = proof => f.call('api/host/access', null, proof)
  assert.equal((await access(await sign(second, first.pair.privateKey))).status, 403)
  const a = (await access(await sign(first))).body
  const b = (await access(await sign(second))).body
  assert.equal(b.id, app.id)
  assert.doesNotMatch(JSON.stringify((await f.call(route, b.token)).body), /tree@example|sealedCode|token/)
  const draft = (await f.call(route + '/renew', a.token, { packs: [0] })).body
  const stale = await sign(first)
  const activation = f.store.sendActivation(app.id)
  first.remove()
  assert.equal((await access(stale)).body.error, 'HOST_PROOF_INVALID')
  assert.equal((await access(await sign(first))).status, 403)
  assert.equal((await f.call(route, a.token)).body.error, 'HOST_SESSION_EXPIRED')
  assert.equal((await f.call('api/applications/' + draft.id, a.token)).status, 403)
  assert.equal((await f.call(route + '/renew', b.token, { packs: [0] })).body.id, draft.id)
  assert.equal((await f.call(route, app.token)).body.activationAvailable, false)
  assert.throws(() => f.store.claim(app.id, app.token), /DELIVERY_INACTIVE/)
  assert.throws(() => f.store.receiveActivation(app.id, app.token, activation.id), /DELIVERY_INACTIVE/)
  assert.throws(() => f.store.activationFile(app.id, app.token), /DELIVERY_INACTIVE/)
  assert.equal(f.store.delivery(app.id).activationAvailable, false)
  assert.equal(f.store.delivered(app.id).id, app.id)
  const row = f.store.list().find(r => r.id === app.id)
  assert.equal(row.boundHosts, 1)
  assert.equal(row.publicUrl, second.publicUrl)
  second.remove()
  const none = f.store.list().find(r => r.id === app.id)
  assert.equal(none.bound, false)
  assert.equal(none.publicUrl, '')
  const rejoined = enroll(null, second.pair)
  assert.notEqual(rejoined.grantId, second.grantId)
  assert.equal((await f.call(route, b.token)).body.error, 'HOST_SESSION_EXPIRED')
  assert.equal((await access(await sign(second))).status, 403)
  const fresh = (await access(await sign(rejoined))).body
  assert.equal(fresh.id, app.id)
  assert.equal((await f.call(route + '/add-packs', fresh.token, { packs: [1] })).status, 201)
  f.registry.revoke(first.grantId)
  assert.equal((await f.call(route, fresh.token)).status, 403)
  assert.equal((await access(await sign(rejoined))).status, 403)
})

for (const serviceOrders of [false, true]) test('sponsor renewal cannot restore a host that moved to another plan, serviceOrders=' + serviceOrders, async t => {
  const f = await httpFixture(t, { serviceOrders })
  const { app, first, second, expiresAt } = sharedSponsor(f)
  f.setNow(expiresAt)
  function moveHost(receipt) {
    const other = f.store.draft()
    f.store.submit(other.id, other.token, { ...input('5'), email: 'other@example.test' })
    const next = f.store.approve(other.id, serviceReview(f, receipt, 500))
    f.store.registry.enroll(f.store.claim(other.id, other.token).code, second.pem)
    return next.grantId
  }
  const temporary = moveHost('test-temporary-host')
  assert.throws(() => f.store.draft(app.id, app.token), /HOST_ALREADY_CONFIGURED/)
  f.registry.revoke(temporary)
  const next = f.store.draft(app.id, app.token)
  f.store.saveContact(next.id, next.token, { email: 'tree@example.test' })
  const otherId = moveHost('test-reassigned-host')
  const qr = await f.call('api/applications/' + next.id + '/qr', next.token)
  assert.equal(qr.body.error, 'HOST_ALREADY_CONFIGURED')
  // Keep accepting proof of an already completed payment. Approval must
  // stay atomic and retryable after the conflicting member is removed.
  f.store.submit(next.id, next.token, input('5'))
  const review = serviceReview(f, 'test-tree-renew', 500)
  const before = f.registry.read()
  assert.throws(() => f.store.approve(next.id, review), /HOST_ALREADY_CONFIGURED/)
  assert.deepEqual(f.registry.read(), before)
  second.remove()
  assert.equal(f.store.approve(next.id, review).grantId, first.grantId)
  assert.equal(f.store.registry.get(second.grantId), undefined)
  assert.equal(f.store.registry.get(otherId).publicKey, second.pem)
})

test('operations counts enrolled computers separately and a shared sponsor quota only once', async t => {
  const operationsToken = 'T'.repeat(43)
  let online, quotaReads = 0
  const f = await httpFixture(t, { serviceOrders: true, operationsToken,
    readHost: host => host.id === online ? { online: true, pairedDevices: 4 } : { online: false },
    readQuota() { quotaReads++; return { usedBytes: 45, limitBytes: 100, remainingBytes: 55 } }
  })
  const { first, second, enroll, expiresAt } = sharedSponsor(f)
  online = second.grantId
  const third = enroll()
  const read = async () => (await f.call('api/operations', operationsToken)).body
  const full = await read()
  assert.deepEqual(full.hosts, { active: 1, bound: 3, online: 1, paired: 1, devices: 4, pairingUnknown: 2 })
  assert.equal(full.quota.usedBytes, 45)
  assert.equal(quotaReads, 1)
  assert.ok(!JSON.stringify(full).includes(online))
  first.remove()
  third.remove()
  assert.deepEqual((await read()).hosts, { active: 1, bound: 1, online: 1, paired: 1, devices: 4, pairingUnknown: 0 })
  f.setNow(expiresAt)
  assert.equal((await read()).hosts.active, 0)
  assert.equal(quotaReads, 2)
})

test('an initial three-term order uses one slot and starts each term and quota in sequence', async t => {
  const f = await httpFixture(t, { serviceOrders: true, maxUsers: 1, start: beijing('2028-01-31T15:00:00') })
  assert.equal((await f.call('api/config')).body.maxInitialPeriods, 3)
  assert.equal((await f.call('api/applications', null, { packs: [0, 0, 0, 0] })).body.error, 'INVALID_PACK_SELECTION')
  const draft = await f.call('api/applications', null, { packs: [0, 2, 1] })
  assert.equal(draft.status, 201)
  assert.equal(draft.body.order.amountCents, 3000)
  assert.equal(f.store.capacity().remaining, 0)
  const { id, token } = draft.body
  const route = 'api/applications/' + id
  assert.equal((await f.call(route, token, { ...input('30'), email: 'initial-prepay@example.test' })).status, 200)
  const review = serviceReview(f, 'sandbox-initial-prepay', 3000)
  f.advance(MINUTE)
  const approved = await f.call('api/admin/applications/' + id + '/approve', ADMIN, review)
  assert.equal(approved.status, 200)
  const { grantId, expiresAt } = approved.body
  const starts = [f.now(), beijing('2028-02-29T15:01:00'), beijing('2028-03-31T15:01:00')]
  assert.equal(expiresAt, beijing('2028-04-30T15:01:00'))
  const status = (await f.call(route, token)).body
  assert.deepEqual(status.order.periods.map(p => [p.startsAt, p.expiresAt, p.packs]), [
    [starts[0], starts[1], 0], [starts[1], starts[2], 2], [starts[2], expiresAt, 1]
  ])
  assert.equal(f.store.registry.list().length, 1)
  assert.equal(status.orderOptions.renewalPeriods, 0)
  assert.equal((await f.call(route + '/renew', token, { packs: [0] })).body.error, 'PREPAID_TERM_LIMIT')
  const quota = new MonthlyQuota(path.join(f.root, 'initial-months.json'), f.store.registry, { now: f.now })
  for (const [index, limitBytes] of [5e9, 15e9, 10e9].entries()) {
    f.setNow(starts[index])
    assert.equal(quota.view(grantId).limitBytes, limitBytes)
    assert.equal(quota.view(grantId).usedBytes, 0)
    quota.consume(grantId, 10)
  }
  assert.equal((await f.call(route, token)).body.orderOptions.renewalPeriods, 2)
})

test('service orders preserve the month-end anchor, binding and current quota when prepaying', t => {
  const f = fixture(t, { serviceOrders: true, start: beijing('2028-01-31T15:00:00'), maxUsers: 1 })
  const first = f.store.draft(undefined, undefined, { packs: [1] })
  assert.equal(first.order.amountCents, 1000)
  assert.throws(() => f.store.submit(first.id, first.token, { ...input('5'), email: 'family@example.test' }), /ORDER_AMOUNT_MISMATCH/)
  f.store.submit(first.id, first.token, { ...input('10'), email: 'family@example.test' })
  const initial = f.store.approve(first.id, serviceReview(f, 'sandbox-open-order', 1000))
  assert.equal(initial.expiresAt, beijing('2028-02-29T15:00:00'))
  const code = f.store.claim(first.id, first.token).code
  const key = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const enrolled = f.store.registry.enroll(code, key)
  const quota = new MonthlyQuota(path.join(f.root, 'months.json'), f.store.registry, { now: f.now })
  quota.consume(initial.grantId, 10)
  const next = f.store.draft(first.id, first.token, { packs: [0, 2] })
  assert.deepEqual(next.order.periods.map(p => [p.startsAt, p.expiresAt]), [
    [initial.expiresAt, beijing('2028-03-31T15:00:00')], [beijing('2028-03-31T15:00:00'), beijing('2028-04-30T15:00:00')]
  ])
  f.store.submit(next.id, next.token, input('20'))
  assert.equal(f.store.capacity().remaining, 0)
  const rest = f.store.approve(next.id, serviceReview(f, 'sandbox-prepaid-order', 2000))
  assert.throws(() => f.store.status(first.id, next.token), /APPLICATION_UNAUTHORIZED/)
  const original = f.store.status(first.id, first.token)
  assert.equal(original.expiresAt, initial.expiresAt)
  assert.equal(original.serviceExpiresAt, rest.expiresAt)
  assert.equal(original.renewable, false)
  assert.equal(f.store.claim(next.id, next.token).code, code)
  assert.equal(rest.grantId, initial.grantId)
  assert.equal(quota.view(initial.grantId).usedBytes, 10)
  assert.equal(quota.view(initial.grantId).resetsAt, initial.expiresAt)
  assert.throws(() => f.store.draft(first.id, first.token), /PREPAID_TERM_LIMIT/)
  f.setNow(initial.expiresAt)
  const historical = f.store.status(first.id, first.token)
  assert.equal(historical.status, 'expired')
  assert.equal(historical.serviceExpiresAt, rest.expiresAt)
  assert.equal(historical.renewable, true)
  assert.equal(quota.view(initial.grantId).usedBytes, 0)
  assert.equal(quota.view(initial.grantId).resetsAt, beijing('2028-03-31T15:00:00'))
  assert.equal(f.store.registry.byDomain(enrolled.domain).publicKey, key)
  assert.equal(f.store.registry.get(initial.grantId).sponsorPeriods.at(-1).packIds.length, 2)
})

test('a legacy renewal keeps its seven-day window and the next period uses the 72-hour window', t => {
  const f = fixture(t, { start: beijing('2026-11-09T15:00:00'), maxUsers: 1 })
  const first = submitted(f)
  const initial = f.store.approve(first.id, approval('sandbox-legacy-order'))
  const code = f.store.claim(first.id, first.token).code
  const key = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const enrolled = f.store.registry.enroll(code, key)
  const store = new Sponsorship({ file: f.file, adminToken: ADMIN, serviceOrders: true, maxUsers: 1, now: f.now })
  f.setNow(initial.expiresAt + 7 * DAY - MINUTE)
  const next = store.draft(first.id, first.token, { packs: [0] })
  assert.equal(next.reservedUntil, initial.expiresAt + 7 * DAY)
  store.submit(next.id, next.token, input('5'))
  const review = serviceReview(f, 'sandbox-late-review', 500)
  f.advance(DAY)
  assert.equal(store.capacity().remaining, 0)
  assert.equal(store.registry.byDomain(enrolled.domain).expiresAt, initial.expiresAt)
  const restarted = new Sponsorship({ file: f.file, adminToken: ADMIN, serviceOrders: true, maxUsers: 1, now: f.now })
  assert.deepEqual(restarted.draft(first.id, first.token), next)
  const renewed = restarted.approve(next.id, review)
  assert.equal(renewed.grantId, initial.grantId)
  assert.equal(restarted.registry.get(initial.grantId).periodStartsAt, f.now())
  assert.equal(restarted.registry.byDomain(enrolled.domain).publicKey, key)
  assert.deepEqual(restarted.approve(next.id, review), renewed)
  f.setNow(renewed.expiresAt + 3 * DAY)
  assert.equal(restarted.capacity().remaining, 1)
  assert.throws(() => restarted.draft(next.id, next.token), /RENEWAL_UNAVAILABLE/)
})

test('production base checkout opens 100 slots and rejects paid packs over the public API', async t => {
  const name = 'DSH_RELAY_SPONSOR_SERVICE_ORDERS'
  const previous = process.env[name]
  process.env[name] = 'base'
  let f
  try { f = await httpFixture(t, { maxUsers: 100 }) } finally {
    if (previous === undefined) delete process.env[name]
    else process.env[name] = previous
  }
  const { body: config } = await f.call('api/config')
  assert.equal(config.maxUsers, 100)
  assert.equal(config.remaining, 100)
  assert.equal(config.serviceOrders, true)
  assert.equal(config.packSales, false)
  assert.equal(config.minimumYuan, 5)
  assert.equal((await f.call('api/applications', null, { packs: [1] })).body.error, 'PACK_SALES_CLOSED')
  const prepaid = await f.call('api/applications', null, { packs: [0, 0, 0] })
  assert.equal(prepaid.status, 201)
  assert.equal(prepaid.body.order.amountCents, 1500)
  const draft = await f.draft()
  assert.equal(draft.order.amountCents, 500)
  assert.equal((await f.call(draft.route, draft.token, { ...input('1'), email: 'base@example.test' })).body.error, 'ORDER_AMOUNT_MISMATCH')
  assert.equal((await f.call(draft.route, draft.token, { ...input('5'), email: 'base@example.test' })).status, 200)
  assert.equal((await f.call('api/admin/applications/' + draft.id + '/approve', ADMIN, serviceReview(f, 'base-paid-order', 500))).status, 200)
  assert.equal((await f.call(draft.route + '/add-packs', draft.token, { packs: [1] })).body.error, 'PACK_SALES_CLOSED')
  assert.equal((await f.call(draft.route + '/renew', draft.token, { packs: [0, 1] })).body.error, 'PACK_SALES_CLOSED')
  const renewal = await f.call(draft.route + '/renew', draft.token, { packs: [0, 0] })
  assert.equal(renewal.body.order.amountCents, 1000)
  for (let index = 0; index < 98; index++) f.store.draft()
  assert.equal((await f.call('api/config')).body.remaining, 0)
  assert.equal((await f.call('api/applications', null, {})).body.error, 'PILOT_FULL')
})

test('service orders reserve twenty packs across parallel checkouts and release rejected or expired reservations', async t => {
  const f = await httpFixture(t, { serviceOrders: true, start: beijing('2026-11-29T23:10:00') })
  const configuration = (await f.call('api/config')).body
  assert.equal(configuration.maxUsers, 100)
  assert.equal(configuration.minimumYuan, 5)
  const results = await Promise.all(Array.from({ length: 11 }, () => f.call('api/applications', null, { packs: [2] })))
  const confirmed = results.filter(result => result.status === 201)
  assert.equal(confirmed.length, 10)
  assert.equal(results.find(result => result.status === 409).body.error, 'PACK_STOCK_EXHAUSTED')
  assert.equal((await f.call('api/applications', null, { packs: [0] })).status, 201)
  const { id, token } = confirmed[0].body
  const app = 'api/applications/' + id, review = 'api/admin/applications/' + id
  assert.equal((await f.call(app, token, { ...input('15'), email: 'stock@example.test' })).status, 200)
  assert.equal((await f.call(review + '/approve', token, serviceReview(f, 'sandbox-stock-review', 1500))).status, 401)
  assert.equal((await f.call(review + '/approve', ADMIN, serviceReview(f, 'sandbox-stock-review', 500))).body.error, 'ORDER_AMOUNT_MISMATCH')
  assert.equal((await f.call(review + '/reject', ADMIN, { note: 'Sandbox rejection' })).status, 200)
  assert.equal((await f.call('api/applications', null, { packs: [2] })).status, 201)
  f.advance(91 * MINUTE)
  assert.equal((await f.call('api/applications', null, { packs: [2] })).status, 201)
})

test('a cross-month approval rechecks actual stock and never issues an unfunded entitlement', t => {
  const f = fixture(t, { serviceOrders: true, start: beijing('2026-11-30T23:50:00') })
  const pending = f.store.draft(undefined, undefined, { packs: [1] })
  f.store.submit(pending.id, pending.token, { ...input('10'), email: 'pending@example.test' })
  const review = serviceReview(f, 'sandbox-month-crossing', 1000)
  f.advance(15 * MINUTE)
  const holds = Array.from({ length: 10 }, () => f.store.draft(undefined, undefined, { packs: [2] }))
  assert.throws(() => f.store.approve(pending.id, review), /PACK_STOCK_EXHAUSTED/)
  assert.equal(f.store.status(pending.id, pending.token).status, 'submitted')
  assert.equal(f.store.registry.list().length, 0)
  f.setNow(holds[0].reservedUntil)
  const opened = f.store.approve(pending.id, review)
  assert.equal(f.store.registry.get(opened.grantId).periodStartsAt, f.now())
  assert.equal(f.store.status(pending.id, pending.token).order.periods[0].startsAt, f.now())
})

test('only an active service can add packs and a paid add-on can be reviewed after the window', async t => {
  const f = await httpFixture(t, { serviceOrders: true, start: beijing('2026-11-09T15:00:00') })
  const first = await f.draft()
  assert.equal((await f.call(first.route + '/add-packs', first.token, { packs: [1] })).status, 409)
  f.store.submit(first.id, first.token, { ...input('5'), email: 'addon@example.test' })
  const initial = f.store.approve(first.id, serviceReview(f, 'sandbox-add-base', 500))
  const firstPeriod = f.now()
  const added = await f.call(first.route + '/add-packs', first.token, { packs: [2] })
  assert.equal(added.status, 201)
  assert.equal((await f.call('api/applications/' + added.body.id, added.body.token, input('10'))).status, 200)
  const review = serviceReview(f, 'sandbox-add-packs', 1000)
  f.advance(3 * DAY)
  const granted = f.store.approve(added.body.id, review)
  assert.equal(granted.grantId, initial.grantId)
  assert.equal(f.store.registry.get(initial.grantId).periodStartsAt, firstPeriod)
  assert.equal(f.store.registry.get(initial.grantId).sponsorPeriods[0].packIds.length, 2)
  assert.equal((await f.call(first.route + '/add-packs', first.token, { packs: [1] })).body.error, 'PACK_WINDOW_CLOSED')
  assert.equal((await f.call('api/applications/' + added.body.id + '/claim', added.body.token)).status, 409)
})

test('Desktop settings use the real loopback applicant routes for checkout, inbox, activation and renewal', async t => {
  const { createDesktopSponsor } = await import('../packages/plugin/desktop-sponsor.mjs')
  const f = await httpFixture(t, { serviceOrders: true, start: beijing('2026-11-09T15:00:00') })
  let activated = false
  const open = () => createDesktopSponsor({
    directory: path.join(f.root, 'desktop'),
    request: (url, options) => f.raw(new URL(url).pathname.slice('/sponsor/'.length),
      options.headers.authorization?.slice('Bearer '.length), options.body ? JSON.parse(options.body) : undefined),
    proxyGateway: async (route, method, body) => {
      assert.equal(route, '/admin/api/relay')
      assert.equal(method, 'POST')
      const { action, activation } = JSON.parse(body)
      assert.equal(action, 'activate-file')
      assert.equal(activation.type, 'dsh-remote-relay-activation')
      assert.match(activation.code, /^dsra_/)
      activated = true
      return { status: 200 }
    },
  })
  let api = open()
  const { application } = await api('begin', {})
  assert.equal(application.status, 'draft')
  assert.equal(application.amountCents, 500)
  const id = application.id
  api = open()
  assert.equal(api.summary().id, id)
  await assert.rejects(api('payment', { id }), { code: 'INVALID_EMAIL' })
  const pay = await api('payment', { id, email: 'desktop@example.test' })
  assert.equal(pay.image, proof)
  assert.equal(pay.contactSaved, true)
  const saved = (await open()('status', {})).application
  assert.equal(saved.email, 'desktop@example.test')
  assert.equal(saved.contactSaved, true)
  assert.equal(saved.status, 'draft')
  await api('send', { id, text: '申请进度在哪里查看？', requestId: 'desktop-fixture-message' })
  f.store.messages(id, ADMIN, 'operator', { text: '请在手机连接里查看。', requestId: 'operator-fixture-message' })
  assert.equal((await api('status', {})).application.unread, 1)
  const received = await api('messages', { id })
  assert.equal(received.messages[1].sender, 'operator')
  await api('read', { id, seenThrough: received.messages[1].number })
  assert.equal((await api('status', {})).application.unread, 0)
  const submit = await api('submit', { id, email: 'desktop@example.test', screenshot: proof })
  assert.equal(submit.application.status, 'submitted')
  f.store.approve(id, serviceReview(f, 'desktop-fixture-review', 500))
  assert.equal((await api('status', {})).application.renewable, true)
  assert.deepEqual(await api('activate', { id }), {})
  assert.equal(activated, true)
  const renewal = await api('renew', { id })
  assert.equal(renewal.application.status, 'draft')
  assert.equal(renewal.application.inbox, id)
  assert.equal((await open()('messages', { id: renewal.application.id, original: true })).messages.length, 2)
  assert.equal(f.sent.length, 0)
})

test('host billing requires a fresh signature, isolates applications and never delegates identity or delivery', async t => {
  const f = await httpFixture(t, { serviceOrders: true, start: beijing('2026-11-09T15:00:00') })
  const create = async (label, email) => {
    const app = (await f.call('api/applications', null, { packs: [0] })).body
    const route = 'api/applications/' + app.id
    assert.equal((await f.call(route, app.token, { ...input('5'), email })).status, 200)
    assert.equal((await f.call('api/admin/applications/' + app.id + '/approve', ADMIN, serviceReview(f, label, 500))).status, 200)
    const { code } = (await f.call(route + '/claim', app.token)).body
    const keys = crypto.generateKeyPairSync('ed25519')
    const { grantId } = f.store.registry.enroll(code, keys.publicKey.export({ type: 'spki', format: 'pem' }))
    return { ...app, grantId, route, keys }
  }
  const a = await create('billing-a-receipt', 'a@example.test')
  const b = await create('billing-b-receipt', 'b@example.test')
  const proof = async (source, key = source.keys.privateKey) => {
    const { grantId } = source
    const { nonce } = (await f.call('api/host/challenge', null, { grantId })).body
    const bytes = Buffer.from(JSON.stringify(['dsh-host-billing-v1', grantId, nonce]))
    return { grantId, nonce, signature: crypto.sign(null, bytes, key).toString('base64url') }
  }
  const access = data => f.call('api/host/access', null, data)
  assert.equal((await access(await proof(a, b.keys.privateKey))).status, 403)
  const stale = await proof(a)
  f.advance(MINUTE)
  assert.equal((await access(stale)).status, 403)
  const signed = await proof(a), result = await access(signed)
  assert.equal(result.body.id, a.id)
  assert.match(result.body.token, /^hr1\.[A-Za-z0-9_-]{43}$/)
  assert.equal((await access(signed)).status, 403)
  const token = result.body.token
  assert.equal((await f.call(b.route, token)).status, 403)
  const summary = (await f.call(a.route, token)).body
  assert.equal(summary.renewable, true)
  assert.doesNotMatch(JSON.stringify(summary), /email|messages|note|token|@|activation|sealedCode/i)
  for (const suffix of ['claim', 'activation', 'messages', 'activation-inbox', 'email', 'verify', 'contact']) {
    assert.equal((await f.call(a.route + '/' + suffix, token, {})).status, 403)
    assert.equal((await f.call(a.route + '/' + suffix, token)).status, 403)
  }
  const order = (await f.call(a.route + '/renew', token, { packs: [1, 0] })).body
  assert.equal(order.token, token)
  const route = 'api/applications/' + order.id
  assert.equal((await f.call(route, token)).body.order.amountCents, 1500)
  const other = (await access(await proof(a))).body.token
  assert.equal((await f.call(a.route + '/renew', other, { packs: [] })).body.id, order.id)
  const recovered = (await f.call(a.route + '/renew', a.token, { packs: [] })).body
  assert.equal(recovered.id, order.id)
  assert.notEqual(recovered.token, token)
  assert.equal((await f.call(route, recovered.token)).status, 200)
  const payment = { ...input('15'), email: 'renew@example.test' }
  assert.equal((await f.call(route + '/qr', token)).body.error, 'CONTACT_REQUIRED')
  const saved = await f.call(route + '/contact', token, { email: payment.email })
  assert.deepEqual(saved.body, { id: order.id, status: 'draft', contactSaved: true })
  assert.doesNotMatch(JSON.stringify((await f.call(route, other)).body), /@|email|token/i)
  assert.equal((await f.raw(route + '/qr', other)).status, 200)
  assert.equal((await f.call(route, other, payment)).status, 200)
  assert.doesNotMatch(JSON.stringify((await f.call(route, token, payment)).body), /@|email|note|token/)
  assert.equal((await f.call('api/admin/applications/' + order.id + '/approve', ADMIN, serviceReview(f, 'billing-approval', 1500))).status, 200)
  assert.equal((await f.call(route + '/claim', token)).status, 403)
  assert.equal((await f.call(a.route, a.token)).body.email, 'a@example.test')
  f.advance(30 * MINUTE)
  assert.equal((await f.call(a.route, token)).body.error, 'HOST_SESSION_EXPIRED')
  const fresh = (await access(await proof(a))).body
  assert.equal(fresh.id, order.id)
  f.registry.revoke(a.grantId)
  assert.equal((await f.call(route, fresh.token)).status, 403)
  assert.equal((await access(await proof(a))).status, 403)
})

test('DSH settings renew an approved service and recover the same add-on through the local applicant API', async t => {
  const { createDesktopSponsor } = await import('../packages/plugin/desktop-sponsor.mjs')
  const f = await httpFixture(t, { serviceOrders: true, start: beijing('2026-11-09T15:00:00') })
  const open = () => createDesktopSponsor({ directory: path.join(f.root, 'desktop'),
    request: (target, init) => f.raw(new URL(target).pathname.slice('/sponsor/'.length),
      init.headers.authorization?.slice('Bearer '.length), init.body && JSON.parse(init.body)) })
  const api = open()
  async function submitAndApprove(app) {
    const { id, amountCents } = app
    const receipt = { id, email: 'desktop@example.test', screenshot: proof }
    assert.equal((await api('submit', receipt)).application.status, 'submitted')
    const review = await f.call('api/admin/applications/' + id + '/approve', ADMIN, serviceReview(f, 'local-' + id, amountCents))
    assert.equal(review.status, 200)
    return (await open()('status', {})).application
  }
  const initial = await submitAndApprove((await api('begin', { packs: [0] })).application)
  assert.equal(initial.renewalPeriods, 2)
  assert.equal(initial.addPacks, 2)
  const { id } = initial
  const renewal = (await api('renew', { id, packs: [2, 1] })).application
  assert.equal(renewal.amountCents, 2500)
  assert.ok((await api('payment', { id: renewal.id, amountCents: 2500, email: 'desktop@example.test' })).remaining > 0)
  assert.equal((await api('parent', { id: renewal.id })).application.renewalPending, true)
  assert.equal((await api('renew', { id, recover: true })).application.id, renewal.id)
  const renewed = await submitAndApprove(renewal)
  assert.equal(renewed.renewalPeriods, 0)
  assert.ok(renewed.expiresAt > initial.expiresAt)
  assert.equal(renewed.inbox, id)
  const addon = (await api('addon', { id: renewed.id, packs: [1] })).application
  assert.equal(addon.kind, 'packs')
  assert.equal(addon.amountCents, 500)
  assert.equal((await api('parent', { id: addon.id })).application.addonPending, true)
  assert.equal((await f.call('api/admin/config', ADMIN, { accepting: false })).status, 200)
  assert.equal((await open()('addon', { id: renewed.id, recover: true })).application.id, addon.id)
  assert.equal(f.sent.length, 0)
})

test('the new checkout can submit proof and recover its review and activation over HTTP', async t => {
  const f = await httpFixture(t, { serviceOrders: true, start: beijing('2026-11-09T15:00:00') })
  assert.match(await (await f.raw('')).text(), /流量不限，支持文件传输/)
  const { body: draft, status } = await f.call('api/applications', null, { packs: [1] })
  assert.equal(status, 201)
  assert.equal(draft.order.amountCents, 1000)
  const route = 'api/applications/' + draft.id, admin = 'api/admin/applications/' + draft.id
  assert.equal((await f.call(route + '/qr', draft.token)).body.error, 'CONTACT_REQUIRED')
  assert.equal((await f.call(route + '/contact', draft.token, { email: 'checkout@example.test' })).status, 200)
  assert.equal((await f.raw(route + '/qr', draft.token)).status, 200)
  assert.equal((await f.call(route, draft.token, { ...input('10'), email: 'checkout@example.test' })).status, 200)
  assert.equal((await f.call(route, draft.token)).body.status, 'submitted')
  assert.equal((await f.raw(route + '/qr', draft.token)).status, 409)
  assert.equal((await f.call(route + '/claim', draft.token)).status, 409)
  assert.equal((await f.raw(admin + '/proof', ADMIN)).status, 200)
  assert.equal((await f.call(admin + '/approve', ADMIN, serviceReview(f, 'sandbox-checkout-approval', 1000))).status, 200)
  const approved = (await f.call(route, draft.token)).body
  assert.equal(approved.status, 'approved')
  assert.deepEqual(approved.orderOptions, { renewalPeriods: 2, addPacks: 1, renewalPending: false, addonPending: false })
  assert.match((await f.call(route + '/claim', draft.token)).body.code, /^dsrp_/)

  const added = await f.call(route + '/add-packs', draft.token, { packs: [1] })
  assert.equal(added.status, 201)
  const addonRoute = 'api/applications/' + added.body.id, addonAdmin = 'api/admin/applications/' + added.body.id
  assert.equal((await f.call(addonRoute + '/qr', added.body.token)).body.error, 'CONTACT_REQUIRED')
  assert.equal((await f.call(addonRoute + '/contact', added.body.token, { email: 'checkout@example.test' })).status, 200)
  assert.equal((await f.raw(addonRoute + '/qr', added.body.token)).status, 200)
  assert.equal((await f.call(addonRoute, added.body.token, input('5'))).status, 200)
  assert.equal((await f.call('api/admin/config', ADMIN, { accepting: false })).status, 200)
  assert.equal((await f.call(route, draft.token)).body.orderOptions.addonPending, true)
  assert.equal((await f.call(route + '/add-packs', draft.token, { packs: [1] })).body.id, added.body.id)
  assert.equal((await f.call(addonAdmin + '/approve', ADMIN, serviceReview(f, 'sandbox-checkout-addon', 500))).status, 200)
  const notice = await f.call(addonAdmin + '/delivery', ADMIN)
  assert.equal(notice.status, 200)
  assert.match(notice.body.text, /流量包订单/)
  assert.doesNotMatch(notice.body.text, /dsrp_/)
})
