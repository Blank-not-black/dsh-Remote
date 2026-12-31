'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const { setImmediate: next } = require('node:timers/promises')
const source = fs.readFileSync(path.join(__dirname, '../relay/sponsor/portal.js'), 'utf8')
const credential = { id: 'R1122334455667788', token: 'a'.repeat(43), reservedUntil: Date.now() + 60000 }
const newMarkup = new Set(['show-payment', 'skip-payment', 'to-proof', 'restore-entry', 'initial-count', 'initial-packs-2', 'initial-packs-3', 'service-expiry',
  'app-onboarding', 'app-saved', 'storage-warning', 'backup-now', 'backup-done', 'finish-draft', 'contact-operator', 'expiry-reminder'])
class Element {
  constructor() { this.value = ''; this.textContent = ''; this.children = []; this.events = {}; this.disabled = false; this.hidden = false }
  append(...nodes) { for (const node of nodes) node.parentElement = this; this.children.push(...nodes) }
  replaceChildren(...nodes) { this.children = nodes }
  addEventListener(name, fn) { this.events[name] = fn }
  removeAttribute(name) { delete this[name] }
  setAttribute(name, value) { this[name] = value }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (selector === '[hidden]' && node.hidden) return node; return null }
  querySelector() { return this.children[0] || new Element() }
  scrollIntoView() { this.scrolled = true }
  focus() { this.focused = true }
  reportValidity() { return true }
  click() { this.clicked = true }
  remove() { this.removed = true }
}
function harness(admin, fetch, saved, clientDate = Date, hash = '', persistent = null, legacyMarkup = false) {
  const elements = new Map(), storage = new Map(saved ? [['dsh-relay-sponsor-application-v1', JSON.stringify(saved)]] : [])
  const timers = new Map(), revoked = [], downloads = [], blobs = []
  let elapsed = 0, sequence = 0
  const defer = (fn, delay) => { const id = ++sequence; timers.set(id, { fn, delay }); return id }
  const tick = delay => {
    elapsed += delay
    for (const [id, timer] of [...timers]) {
      if (timer.delay !== delay) continue
      timers.delete(id); timer.fn()
    }
  }
  const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id) }
  get('filter').value = 'all'
  get('payment').hidden = get('inbox-panel').hidden = !admin
  for (const name of ['review', 'revoke', 'delivery']) get(name + '-message').parentElement = get(name === 'revoke' ? 'revoke-panel' : name)
  const listeners = new Map()
  const window = { innerHeight: 640, addEventListener(type, handler) { listeners.set(type, handler) } }
  const storageFor = area => ({ getItem: key => area.get(key), setItem: (key, value) => area.set(key, value), removeItem: key => area.delete(key) })
  vm.runInNewContext(source, { document: { getElementById: id => legacyMarkup && newMarkup.has(id) ? null : get(id), createElement: () => new Element(), body: { hasAttribute: () => admin, append: node => downloads.push(node) } },
    window, fetch, crypto: globalThis.crypto, navigator: { clipboard: { writeText: async () => {} } },
    Blob, URL: { createObjectURL: blob => { blobs.push(blob); return 'blob:isolated-test-image' }, revokeObjectURL: url => revoked.push(url) },
    FileReader: class { readAsDataURL(file) { this.result = file.data; this.onload() } },
    AbortController, Date: clientDate, performance: { now: () => elapsed }, setTimeout: defer, clearTimeout: id => timers.delete(id),
    sessionStorage: storageFor(storage), localStorage: storageFor(persistent || new Map()), location: { reload() {}, hash, pathname: '/sponsor/', search: persistent ? '?app=1' : '' }, history: { replaceState() {} } })
  const fire = (id, event = 'click') => get(id).events[event]({ preventDefault() {}, submitter: new Element() })
  return { get, fire, storage, tick, revoked, downloads, blobs, emit: (type, event) => listeners.get(type)?.(event) }
}
const response = (body, status = 200) => ({ ok: status < 400, json: async () => body, blob: async () => new Blob(['isolated-test-proof']) })
const settle = async () => { await next(); await next() }

async function showPayment(h, email = 'test-buyer@example.test') {
  h.get('email').value = email
  h.fire('email', 'input')
  h.fire('email-form', 'submit')
  await settle()
}
function savedDraft(id = credential.id, email = 'test-buyer@example.test') {
  return { id, email, status: 'draft', contactSaved: true }
}

test('refund draft uses the broker contact without opening mail or including credentials', async () => {
  for (const email of ['review@example.test', '', 'a@example.test?bcc=third@example.test']) {
    const h = harness(false, async (url, options) => {
      assert.equal(options.method,'GET')
      return url.endsWith('/config') ? response({ open:true, contactEmail:email }) :
        response({ id:credential.id, status:'submitted', serverTime:Date.now() })
    }, credential)
    await settle()
    const valid=email==='review@example.test'
    assert.equal(h.get('refund-card').hidden,!valid)
    const href=h.get('refund-draft').href
    if(!valid) { assert.equal(href,''); continue }
    assert.equal(h.get('refund-address').textContent,email)
    assert.ok(href.startsWith('mailto:'+email+'?subject='))
    assert.match(decodeURIComponent(href),/申请退款的期数/)
    assert.ok(!href.includes(credential.token) && !href.includes(credential.id))
  }
})

test('approved applicants can download a short-lived activation file and still claim the manual key', async () => {
  const file = { type: 'dsh-remote-relay-activation', version: 1, code: 'dsra_' + 'a'.repeat(16) + '.' + 'b'.repeat(43), expiresAt: Date.now() + 60000 }
  const h = harness(false, async (url, options) => {
    if (url.endsWith('/config')) return response({ open: true, activationFiles: true })
    if (url.endsWith('/activation')) {
      assert.equal(options.method, 'POST')
      assert.equal(options.headers.authorization, 'Bearer ' + credential.token)
      return response(file, 201)
    }
    return response({ ...credential, status: 'approved', serverTime: Date.now(), expiresAt: Date.now() + 60000 })
  }, credential)
  await settle()
  assert.equal(h.get('download-activation').hidden, false)
  assert.equal(h.get('claim').hidden, false)
  h.fire('download-activation')
  await settle()
  assert.equal(h.downloads.at(-1).download, 'dsh-remote-relay-activation.json')
  assert.equal(h.downloads.at(-1).clicked, true)
  assert.deepEqual(JSON.parse(await h.blobs.at(-1).text()), file)
  assert.equal(JSON.stringify([...h.storage]).includes(file.code), false)
})

test('a detached original host no longer offers an unusable activation key', async () => {
  const h = harness(false, async url => url.endsWith('/config') ? response({ open: true, activationFiles: true }) :
    response({ ...credential, status: 'approved', activationAvailable: false, serverTime: Date.now(), expiresAt: Date.now() + 60000 }), credential)
  await settle()
  assert.equal(h.get('download-activation').hidden, true)
  assert.equal(h.get('claim').hidden, true)
  assert.match(h.get('status').textContent, /原主机已移出中转/)
})

test('bound Android renewal uses only the in-memory host session and never changes a saved private application', async () => {
  const key = 'dsh-relay-sponsor-application-v1', original = JSON.stringify(credential), saved = new Map([[key, original]])
  const id = 'R' + 'B'.repeat(16), token = 'hr1.' + 'c'.repeat(43), orderId = 'R' + 'C'.repeat(16)
  const calls = []
  const h = harness(false, async (url, options) => {
    calls.push(url)
    if (url.endsWith('/config')) return response({ open: true, serviceOrders: true, priceCents: 500, activationFiles: true })
    assert.equal(options.headers.authorization, 'Bearer ' + token)
    if (url.endsWith('/renew')) return response({ id: orderId, token })
    if (url.endsWith(orderId)) return response({ id: orderId, status: 'submitted', renewal: true, serverTime: Date.now() })
    assert.ok(url.endsWith(id))
    return response({ id, status: 'approved', renewable: true, serverTime: Date.now(), orderOptions: { renewalPeriods: 2, addPacks: 1 } })
  }, null, Date, '#bound', saved)
  await settle()
  assert.equal(calls.length, 0)
  h.emit('message', { data: 'dsh-host-billing:' + credential.id + '.' + credential.token })
  await settle()
  assert.equal(calls.length, 0)
  h.emit('message', { data: 'dsh-host-billing:' + id + '.' + token })
  await settle()
  assert.equal(h.get('renewal').focused, true)
  assert.equal(h.get('renewal-target').textContent, '续费对象 · 原申请 ' + id)
  assert.equal(h.get('renewal-target').hidden, false)
  for (const selector of ['claim', 'download-activation-app', 'inbox', 'contact-operator', 'recovery-card', 'open-recovery', 'app-saved'])
    assert.equal(h.get(selector).hidden, true, selector)
  h.fire('renew'); await settle()
  assert.match(h.get('status').textContent, /已提交/)
  assert.equal(h.get('return-application').hidden, false)
  h.fire('return-application'); await settle()
  assert.equal(h.get('renewal').hidden, false)
  assert.equal(saved.get(key), original)
  assert.equal(saved.size, 1)
  assert.ok(!String(h.get('recovery-code').value).includes(token))
})

test('Android renewal shortcuts focus the selected plan and use server pricing', async () => {
  for (const [hash, target] of [['#renew', 'renewal']]) {
    const saved = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(credential)]])
    const h = harness(false, async (url, options) => {
      assert.equal(options.method, 'GET')
      if (url.endsWith('/config')) return response({ open: true, priceCents: 600, serviceOrders: true, packSales: true })
      assert.equal(url, '/sponsor/api/applications/' + credential.id)
      return response({ id: credential.id, status: 'approved', renewable: true, serverTime: Date.now(),
        orderOptions: { renewalPeriods: 2, addPacks: 2 } })
    }, null, Date, hash, saved)
    await settle()
    assert.equal(h.get(target).focused, true)
    h.get('renewal-count').value = '2'
    h.fire('renewal-count', 'change')
    assert.match(h.get('renewal-total').textContent, /¥12.*一起延期/)
  }
})

test('Android management links without a saved credential open recovery before offering renewal', async () => {
  const now = Date.now(), persistent = new Map()
  const h = harness(false, async (url, options) => {
    if (url.endsWith('/config')) return response({ open: true, remaining: 2, serviceOrders: true, packSales: true })
    assert.equal(url, '/sponsor/api/applications/' + credential.id)
    assert.equal(options.method, 'GET')
    assert.equal(options.headers.authorization, 'Bearer ' + credential.token)
    return response({ id: credential.id, status: 'approved', expiresAt: now + 86400000, serverTime: now, renewable: true,
      orderOptions: { renewalPeriods: 2, addPacks: 1 } })
  }, null, Date, '#manage', persistent)
  await settle()
  assert.equal(h.get('first-application').hidden, true)
  assert.equal(h.get('begin').disabled, true)
  assert.equal(h.get('existing-application').hidden, false)
  assert.match(h.get('existing-help').textContent, /最多预付三个服务月，含当前期和已预付的未来期/)
  assert.equal(h.get('restore-entry').hidden, true)
  assert.equal(h.get('restore-code').focused, true)
  h.get('restore-code').value = credential.id + '.' + credential.token
  h.fire('restore-form', 'submit'); await settle()
  assert.equal(h.get('restore-entry').hidden, true)
  assert.equal(h.get('restore-form').parentElement, h.get('recovery'))
  assert.equal(h.get('recovery-card').hidden, false)
  assert.equal(h.get('renewal-order').hidden, false)
  assert.equal(h.get('renewal').focused, true)
  assert.equal(h.get('first-application').hidden, true)
  assert.equal(persistent.size, 1)
})

test('inbox opens directly on recovery and retains the fallback for older HTML', async () => {
  const fetch = async () => response({ open: true, serviceOrders: true })
  const fresh = harness(false, fetch, null, Date, '#inbox', new Map())
  const h = harness(false, fetch, null, Date, '#inbox', new Map(), true)
  await settle()
  assert.equal(fresh.get('first-application').hidden, true)
  assert.equal(fresh.get('restore-entry').hidden, false)
  assert.equal(fresh.get('restore-form').parentElement, fresh.get('restore-entry'))
  assert.equal(h.get('first-application').hidden, true)
  assert.equal(h.get('existing-application').hidden, false)
  h.fire('lookup')
  assert.equal(h.get('recovery').open, true)
  assert.equal(h.get('restore-code').focused, true)
})

test('a saved completed add-on opens renewal with the original authorized service and its current expiry', async () => {
  const now = Date.now(), expiresAt = now + 30 * 86400000, calls = []
  const addon = { id: 'R9988776655443322', token: 'b'.repeat(43), parent: credential }
  const renewed = { id: 'RABCDEF0123456789', token: 'c'.repeat(43) }
  const persistent = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(addon)]])
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 2, serviceOrders: true })
    if (url.endsWith('/renew')) return response(renewed, 201)
    if (url.endsWith(credential.id)) return response({ id: credential.id, status: 'expired', expiresAt: now - 1, serviceExpiresAt: expiresAt,
      renewable: true, orderOptions: { renewalPeriods: 2 }, serverTime: now })
    if (url.endsWith(addon.id)) return response({ id: addon.id, status: 'approved', order: { kind: 'packs', amountCents: 500, periods: [] },
      expiresAt: now + 86400000, serverTime: now })
    return response({ id: renewed.id, status: 'submitted', serverTime: now })
  }, null, Date, '#manage', persistent)
  await settle()
  assert.equal(h.get('first-application').hidden, true)
  assert.equal(h.get('renewal').focused, true)
  assert.match(h.get('status').textContent, /历史订单审核通过/)
  assert.equal(h.get('renewal-target').textContent, '续费对象 · 原申请 ' + credential.id)
  const date = new Date(expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  assert.equal(h.get('service-expiry').textContent, '服务有效期至 ' + date + '（北京时间）')
  assert.ok(calls.every(call => call.options.method === 'GET'))
  h.fire('renew'); await settle()
  const posts = calls.filter(call => call.options.method === 'POST')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].url, '/sponsor/api/applications/' + credential.id + '/renew')
  assert.equal(posts[0].options.headers.authorization, 'Bearer ' + credential.token)
})

test('an Android checkout saves its numbered application and automatic setup ticket in the App portal', async () => {
  const ticket = 'a'.repeat(32), persistent = new Map()
  const h = harness(false, async (url, options) => {
    assert.ok(!url.includes(ticket))
    if (url.endsWith('/config')) return response({ open: true, remaining: 2, serviceOrders: true, packSales: true })
    if (options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body), { packs: [0] })
      return response(credential, 201)
    }
    return response({ id: credential.id, status: 'submitted' })
  }, null, Date, '#activate-' + ticket, persistent)
  await settle()
  h.fire('begin'); await settle()
  assert.deepEqual(JSON.parse(persistent.get('dsh-relay-sponsor-application-v1')), { id: credential.id, token: credential.token, automaticTicket: ticket })
  assert.equal(h.storage.size, 0)
})

test('admin finds silent draft numbers and can edit a conditional reminder before explicitly sending it', async () => {
  const now = Date.now(), requests = []
  const h = harness(true, async (url, request) => {
    requests.push({ url, request })
    if (url.endsWith('/admin/config')) return response({})
    if (url.endsWith('/messages')) return response({ messages: [], unread: 0, canNotify: false })
    return response({ applications: [
      { id: credential.id, unsubmitted: true, status: 'expired', createdAt: now - 86400000 },
      { id: 'R9988776655443322', unsubmitted: true, status: 'draft', createdAt: now, reservedUntil: now + 60000, email: 'draft@example.test' },
      { id: 'RAABBCCDD11223344', status: 'expired', approvedAt: now - 86400000, email: 'old@example.test' }
    ], capacity: { remaining: 1, maxUsers: 85 } })
  })
  h.get('admin-token').value = 'isolated-admin-test-secret'
  h.fire('admin-form', 'submit'); await settle()
  h.get('filter').value = 'unsubmitted'; h.fire('filter', 'change')
  assert.equal(h.get('applications').children.length, 2)
  h.get('search').value = 'draft@example.test'; h.fire('search', 'input')
  assert.equal(h.get('applications').children.length, 1)
  assert.match(h.get('applications').children[0].children[1].textContent, /本单联系邮箱 draft@example.test（未验证）/)
  h.get('search').value = credential.id.toLowerCase(); h.fire('search', 'input')
  assert.equal(h.get('applications').children.length, 1)
  const card = h.get('applications').children[0].children
  assert.match(card[1].textContent, /未提交.*编号已过期/)
  assert.doesNotMatch(card[1].textContent, /undefined|已付款|已到账/)
  assert.equal(card.some(node => /审核|通过通知/.test(node.textContent)), false)
  card.find(node => node.textContent === '拟写补交提醒').events.click(); await settle()
  assert.match(h.get('message-text').value, /如果你已付款.*请勿重复付款.*过期/)
  assert.ok(requests.every(item => item.request.method === 'GET'))
  assert.equal(h.get('notify-reply').hidden, true)
  h.get('message-text').value = '请保留付款记录。'
  h.fire('message-form', 'submit'); await settle()
  const posts = requests.filter(item => item.request.method === 'POST')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].url, '/sponsor/api/admin/applications/' + credential.id + '/messages')
  assert.equal(JSON.parse(posts[0].request.body).text, '请保留付款记录。')
  h.fire('logout')
  assert.equal(h.get('inbox-title').textContent, '')
})

test('an open operator conversation follows visible replies and ignores old reads during a switch or logout', async () => {
  const first = credential.id, second = 'R9988776655443322'
  let visible = true, release, pending = false, reads = 0
  const replies = []
  const h = harness(true, async (url, request) => {
    if (url.endsWith('/admin/config')) return response({})
    if (!url.endsWith('/messages')) return response({ applications: [first, second].map(id => ({ id, status: 'draft',
      unsubmitted: true, reservedUntil: Date.now() + 60000 })), capacity: { remaining: 2, maxUsers: 10 } })
    if (request.method === 'POST') { replies.push(JSON.parse(request.body)); return response({}) }
    reads++
    const label = url.includes(first) ? 'A' : 'B'
    if (pending) await new Promise(resolve => { release = resolve })
    const messages = Array.from({ length: reads }, (_, index) =>
      ({ number: index + 1, sender: 'applicant', text: label + index, at: Date.now() }))
    return response({ messages, unread: 1 })
  })
  h.get('inbox-panel').getBoundingClientRect = () => ({ top: -20, bottom: visible ? 80 : -1 })
  h.get('admin-token').value = 'test-operator'
  h.fire('admin-form', 'submit'); await settle()
  const open = index => h.get('applications').children[index].children.find(node => node.textContent === '发送站内消息').events.click()
  open(0); await settle()
  h.get('message-text').value = 'draft reply'
  visible = false
  h.tick(5000); await settle()
  assert.equal(reads, 1)
  visible = true
  h.tick(5000); await settle()
  assert.equal(h.get('messages').children.length, 2)
  assert.equal(h.get('message-text').value, 'draft reply')
  assert.deepEqual(replies, [{ seenThrough: 1 }, { seenThrough: 2 }])
  pending = true
  h.tick(5000); await settle()
  pending = false
  open(1); await settle()
  release(); await settle()
  assert.equal(h.get('messages').children[0].children[1].textContent, 'B0')
  pending = true
  h.tick(5000); await settle()
  assert.equal(reads, 5)
  h.fire('logout'); release(); await settle()
  h.tick(5000); await settle()
  assert.equal(reads, 5)
  assert.equal(h.get('messages').children.length, 0)
  assert.equal(replies.length, 3)
})

test('logging out during an admin read discards late private data and errors; failed login remains visible', async () => {
  const pending = []
  const h = harness(true, () => new Promise((resolve, reject) => pending.push({ resolve, reject })))
  h.get('admin-token').value = 'isolated-admin-test-secret'
  h.fire('admin-form', 'submit')
  assert.equal(h.get('admin-token').value, '')
  h.fire('logout')
  pending[0].resolve(response({ applications: [{ id: credential.id, email: 'private@example.test', amountCents: 100, status: 'approved' }], capacity: { remaining: 1, maxUsers: 79 } }))
  pending[1].reject(Error('late private failure'))
  await settle()
  assert.equal(h.get('applications').children.length, 0)
  assert.equal(h.get('message').textContent, '')
  assert.equal(h.get('admin-controls').hidden, true)
  h.get('admin-token').value = 'invalid'
  h.fire('admin-form', 'submit')
  pending[2].resolve(response({ error: 'UNAUTHORIZED' }, 401)); pending[3].resolve(response({ error: 'UNAUTHORIZED' }, 401))
  await settle()
  assert.equal(h.get('message').textContent, '审核密钥无效。')
})

test('admin shows observed failure source and clears diagnostics on logout', async () => {
  const h = harness(true, async url => response(url.endsWith('/admin/config') ? {} : {
    applications: [{ id: credential.id, status: 'submitted' }], capacity: { remaining: 1, maxUsers: 85 },
    alerts: [{ at: 1, count: 12, event: 'SPONSOR_RELAY_FAILURE_SURGE', source: 'host', code: 'UPSTREAM_HTTP_503' }],
    diagnostics: { since: 1, failures: [{ code: 'HOST_WORK_TIMEOUT', total: 3, source: 'unknown', lastAt: 2 }] }
  }))
  h.get('admin-token').value = 'isolated-admin-test-secret'
  h.fire('admin-form', 'submit'); await settle()
  const alert = h.get('alerts-list').children[0].textContent
  assert.match(alert, /主机端.*503/)
  assert.ok(!alert.includes(credential.id))
  assert.match(h.get('diagnostics-list').children[0].textContent, /未定位.*等待主机通道超时.*3 次/)
  h.fire('logout')
  assert.equal(h.get('diagnostics-summary').textContent, '')
  assert.equal(h.get('diagnostics-list').children.length, 0)
})

test('query recovery never puts credentials in URLs and a wrong credential preserves the current application', async () => {
  const calls = []
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ accepting: false, remaining: 0 })
    if (options.headers.authorization !== 'Bearer ' + credential.token) return response({ error: 'APPLICATION_UNAUTHORIZED' }, 403)
    return response({ ...credential, status: 'submitted' })
  }, credential)
  await settle()
  assert.equal(h.get('begin').disabled, true)
  h.get('restore-code').value = credential.id + '.' + 'b'.repeat(43)
  h.fire('restore-form', 'submit'); await settle()
  assert.equal(h.get('restore-code').value, '')
  assert.equal(JSON.parse(h.storage.get('dsh-relay-sponsor-application-v1')).token, credential.token)
  assert.match(h.get('message').textContent, /查询凭证无效/)
  h.get('restore-code').value = credential.id + '.' + credential.token
  h.fire('restore-form', 'submit'); await settle()
  assert.match(h.get('status').textContent, /已提交/)
  assert.equal(h.get('recovery-code').value, credential.id + '.' + credential.token)
  assert.ok(calls.every(call => !call.url.includes(credential.token) && !call.url.includes('b'.repeat(43))))
  const count = calls.length
  h.get('restore-code').value = 'malformed'
  h.fire('restore-form', 'submit'); await settle()
  assert.equal(calls.length, count)
})

async function reviewFixture(t, options = {}) {
  const calls = [], row = { id: credential.id, email: 'review@example.test', amountCents: 32500, status: 'submitted', ...options.row }
  const h = harness(true, async (url, request) => {
    calls.push({ url, request })
    if (url.endsWith('/admin/config')) return response({ accepting: true, mailerOnline: true })
    if (url.endsWith('/admin/applications')) {
      if (row.status === 'approved' && options.refreshError) throw Error('isolated list failure')
      return response({ applications: [{ ...row }], capacity: { remaining: 72, maxUsers: 79 } })
    }
    if (url.endsWith('/proof')) return response({})
    if (url.endsWith('/approve')) {
      const result = options.approve ? await options.approve() : response({ status: 'approved' })
      if (result.ok) row.status = 'approved'
      return result
    }
    if (url.endsWith('/delivery')) {
      if (options.deliveryError) throw Error('isolated delivery failure')
      return response({ email: row.email, subject: 'isolated subject', text: 'isolated activation text', activationAvailable: !!(options.activation || options.inboxDelivery) })
    }
    if (url.endsWith('/activation') && options.activation) {
      return response(options.activation, 201)
    }
    if (url.endsWith('/activation-inbox') && options.inboxDelivery) return response(options.inboxDelivery, 202)
    throw Error('Unexpected isolated route')
  })
  t.after(() => h.fire('logout'))
  h.get('admin-token').value = 'isolated-admin-test-secret'
  h.fire('admin-form', 'submit'); await settle()
  h.get('applications').children[0].children.find(node => node.textContent === '查看付款并审核').events.click(); await settle()
  h.get('receipt').value = 'isolated-receipt-001'; h.get('verified').checked = true
  return { ...h, calls, row }
}

test('invalid receipt and missing payment confirmation show feedback beside review without posting approval', async t => {
  const h = await reviewFixture(t)
  h.get('receipt').value = '325'
  h.fire('review-form', 'submit'); await settle()
  assert.match(h.get('review-message').textContent, /8–120/)
  assert.equal(h.get('review-message').scrolled, true)
  h.get('receipt').value = 'isolated-receipt-001'; h.get('verified').checked = false
  h.fire('review-form', 'submit'); await settle()
  assert.match(h.get('review-message').textContent, /勾选核验/)
  assert.equal(h.calls.some(call => call.url.endsWith('/approve')), false)
  assert.equal(h.get('review').hidden, false)
  h.fire('receipt', 'invalid')
  assert.match(h.get('review-message').textContent, /交易编号/)
})

test('reviewers can download a file for the selected approved applicant without sending mail', async t => {
  const file = { type: 'dsh-remote-relay-activation', version: 1, code: 'dsra_' + 'a'.repeat(16) + '.' + 'b'.repeat(43), expiresAt: Date.now() + 7 * 86400000 }
  const h = await reviewFixture(t, { activation: file })
  h.fire('review-form', 'submit'); await settle()
  assert.equal(h.get('download-activation').hidden, false)
  h.fire('download-activation'); await settle()
  const request = h.calls.at(-1)
  assert.match(request.url, new RegExp('/admin/applications/' + credential.id + '/activation$'))
  assert.equal(request.request.method, 'POST')
  assert.equal(h.downloads[0].download, 'dsh-remote-relay-activation-' + credential.id + '.json')
  assert.deepEqual(JSON.parse(await h.blobs.at(-1).text()), file)
  assert.match(h.get('delivery-message').textContent, /有效至.*北京时间/)
  assert.equal(h.calls.some(call => call.url.endsWith('/notify') || call.url.endsWith('/delivered')), false)
})

test('operator delivery uses the selected application and does not send mail', async t => {
  const h = await reviewFixture(t, { inboxDelivery: { id: 'a'.repeat(32), expiresAt: Date.now() + 60000 } })
  h.fire('review-form', 'submit'); await settle()
  assert.equal(h.get('deliver-activation').hidden, false)
  h.fire('deliver-activation'); await settle()
  const request = h.calls.at(-1)
  assert.equal(request.url, '/sponsor/api/admin/applications/' + credential.id + '/activation-inbox')
  assert.equal(request.request.method, 'POST')
  assert.match(h.get('delivery-message').textContent, /已投递到 App 收件箱/)
  assert.equal(h.calls.some(call => call.url.endsWith('/notify') || call.url.endsWith('/delivered')), false)
})

test('App activation stays on the saved application and uses the native port only after a click', async () => {
  const sent = [], requests = []
  const saved = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(credential)]])
  const h = harness(false, async (url, options) => {
    if (url.endsWith('/config')) return response({ open: true, activationFiles: true })
    if (url.endsWith('/activation')) {
      requests.push(options)
      return response({ type: 'dsh-remote-relay-activation' })
    }
    return response({ id: credential.id, status: 'approved', serverTime: Date.now() })
  }, null, Date, '#manage', saved)
  await settle()
  assert.equal(h.get('download-activation').hidden, true)
  assert.equal(h.get('download-activation-app').hidden, false)
  h.emit('message', { data: 'dsh-relay-activation-port', ports: [{ postMessage: value => sent.push(JSON.parse(value)) }] })
  assert.equal(requests.length, 0)
  h.fire('download-activation-app'); await settle()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers.authorization, 'Bearer ' + credential.token)
  assert.deepEqual(sent, [{ type: 'dsh-remote-relay-activation' }])
})

test('a pending renewal is recovered with no valid selection for a replacement order', async () => {
  const posts = []
  const h = harness(false, async (url, options) => {
    if (url.endsWith('/config')) return response({ open: false, serviceOrders: true })
    if (url.endsWith('/renew')) {
      posts.push(JSON.parse(options.body))
      return response({ id: 'R9988776655443322', token: 'b'.repeat(43) })
    }
    if (url.endsWith(credential.id)) return response({ id: credential.id, status: 'approved', renewable: true,
      orderOptions: { renewalPending: true, renewalPeriods: 0 }, serverTime: Date.now() })
    return response({ id: 'R9988776655443322', status: 'submitted', renewal: true, serverTime: Date.now() })
  }, credential)
  await settle()
  assert.equal(h.get('renew').textContent, '查看续费订单')
  h.fire('renew'); await settle()
  assert.deepEqual(posts, [{ packs: [] }])
  assert.match(h.get('status').textContent, /已提交/)
})

test('Android inbox claims an activation only on click and hands it to the native channel', async () => {
  const deliveryId = 'd'.repeat(32), now = Date.now(), requests = [], transfer = []
  const activation = { type: 'dsh-remote-relay-activation', version: 1, code: 'dsra_' + 'a'.repeat(16) + '.' + 'b'.repeat(43), expiresAt: now + 60000 }
  const data = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(credential)]])
  const h = harness(false, async (url, options) => {
    if (url.endsWith('/config')) return response({ open: true })
    if (url.endsWith('/messages')) return response({ messages: [{ number: 1, sender: 'operator', text: '配置主机', at: now, activation: { id: deliveryId } }], unread: 0 })
    if (url.endsWith('/activation-inbox')) {
      requests.push(options)
      return response(activation)
    }
    return response({ ...credential, status: 'approved', serverTime: now, expiresAt: now + 60000 })
  }, null, Date, '#inbox', data)
  await settle()
  const button = h.get('messages').children[0].children.find(node => node.textContent === '领取并配置主机')
  assert.ok(button)
  assert.equal(requests.length, 0)
  button.events.click(); await settle()
  assert.match(h.get('message').textContent, /请更新 Android App/)
  assert.equal(requests.length, 0)
  h.emit('message', { data: 'dsh-relay-activation-port', ports: [{ postMessage: value => transfer.push(value), close() {} }] })
  button.events.click(); await settle()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers.authorization, 'Bearer ' + credential.token)
  assert.deepEqual(JSON.parse(requests[0].body), { deliveryId })
  assert.deepEqual(transfer.map(JSON.parse), [activation])
  assert.ok(!JSON.stringify([...data]).includes(activation.code))
})

test('server refusal stays visible in review and retains the entered receipt for correction', async t => {
  const h = await reviewFixture(t, { approve: async () => response({ error: 'VERIFIED_RECEIPT_REQUIRED' }, 400) })
  h.fire('review-form', 'submit'); await settle()
  assert.match(h.get('review-message').textContent, /核实到账/)
  assert.equal(h.get('review-message').scrolled, true)
  assert.equal(h.get('receipt').value, 'isolated-receipt-001')
  assert.equal(h.get('approve').disabled, false)
  assert.equal(h.get('review').hidden, false)
  assert.equal(h.calls.some(call => call.url.endsWith('/delivery')), false)
})

test('approval prevents repeat requests while busy and shows the generated delivery with success feedback', async t => {
  let finish
  const h = await reviewFixture(t, { approve: () => new Promise(resolve => { finish = resolve }) })
  h.fire('review-form', 'submit'); await settle()
  assert.equal(h.get('approve').disabled, true)
  assert.equal(h.get('approve')['aria-busy'], 'true')
  h.fire('review-form', 'submit'); await settle()
  assert.equal(h.calls.filter(call => call.url.endsWith('/approve')).length, 1)
  finish(response({ status: 'approved' })); await settle()
  assert.equal(h.get('review').hidden, true)
  assert.equal(h.get('delivery').hidden, false)
  assert.equal(h.get('delivery-text').value, 'isolated activation text')
  assert.match(h.get('delivery-message').textContent, /审核通过/)
  assert.equal(h.get('delivery-message').scrolled, true)
  assert.equal(h.get('approve').disabled, false)
  assert.equal(h.get('approve')['aria-busy'], undefined)
  assert.match(h.get('admin-capacity').textContent, /邮件服务/)
})

for (const failure of ['refreshError', 'deliveryError']) {
  test('completed approval with ' + failure + ' directs the operator to recover delivery without approving twice', async t => {
    const h = await reviewFixture(t, { [failure]: true })
    h.fire('review-form', 'submit'); await settle()
    assert.equal(h.row.status, 'approved')
    assert.equal(h.get('review').hidden, true)
    assert.match(h.get('message').textContent, /审核已通过.*无需再次审批/)
    assert.equal(h.get('message').scrolled, true)
    assert.equal(h.calls.filter(call => call.url.endsWith('/approve')).length, 1)
  })
}

test('an available application shows payment and opens its private inbox without email sending', async () => {
  const calls = []
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 5, mailEnabled: false })
    if (url.endsWith('/messages')) return response({ messages: [{ number: 1, sender: 'operator', at: Date.now(), text: '<b>站内回复</b>' }], unread: options.method === 'GET' ? 1 : 0 })
    return response({ ...credential, ...savedDraft(), emailVerified: false, serverTime: Date.now(), unreadMessages: 1 })
  }, credential)
  await settle()
  assert.equal(h.get('send-code').disabled, true)
  assert.equal(h.get('submission').hidden, false)
  assert.equal(h.get('payment').hidden, true)
  assert.equal(h.get('email').value, 'test-buyer@example.test')
  assert.ok(!calls.some(call => call.url.endsWith('/qr')))
  await showPayment(h)
  assert.equal(h.get('payment').hidden, false)
  assert.equal(h.get('qr').src, 'blob:isolated-test-image')
  assert.match(h.get('open-inbox').textContent, /1 条新消息/)
  h.fire('open-inbox'); await settle()
  assert.equal(h.get('messages').children[0].children[1].textContent, '<b>站内回复</b>')
  assert.equal(calls.find(call => call.url.endsWith('/messages')).options.headers.authorization, 'Bearer ' + credential.token)
  assert.ok(calls.some(call => call.url.endsWith('/messages') && call.options.method === 'POST' && call.options.body.includes('seenThrough')))
})

const legacyConfig = { enabled: true, open: true, remaining: 2, serviceOrders: true, mailEnabled: false }
test('the packaged portal on an older broker saves the draft locally, then reopens and submits without paying again', async () => {
  const saved = new Map(), calls = [], email = 'legacy-buyer@example.test'
  const draft = { id: credential.id, status: 'draft', email: '', serverTime: Date.now(), reservedUntil: Date.now() + 60000 }
  const fetch = async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response(legacyConfig)
    if (url.endsWith('/applications')) return response(credential, 201)
    if (options.method === 'POST') draft.status = 'submitted'
    return response({ ...draft })
  }
  const first = harness(false, fetch, null, Date, '', saved)
  await settle()
  first.fire('begin'); await settle()
  assert.match(first.get('verify-help').textContent, /本机 App.*提交截图时才发送/)
  await showPayment(first, 'invalid')
  assert.ok(!calls.some(item => item.url.endsWith('/qr')))
  await showPayment(first, email)
  assert.equal(first.get('payment').hidden, false)
  first.tick(5000); await settle()
  assert.equal(first.get('payment').hidden, false)
  first.emit('pagehide')
  assert.match(JSON.stringify([...saved]), /legacy-buyer@example.test/)
  assert.ok(!JSON.stringify(calls).includes(email))
  const reopened = harness(false, fetch, null, Date, '', saved)
  await settle()
  assert.equal(reopened.get('payment').hidden, true)
  assert.equal(reopened.get('email').value, email)
  reopened.fire('finish-draft')
  reopened.get('proof').files = [{ size: 100, data: 'data:image/png;base64,dGVzdA==' }]
  reopened.get('amount').value = '5'
  reopened.fire('application-form', 'submit'); await settle()
  assert.match(reopened.get('status').textContent, /已提交，等待人工审核/)
  assert.equal(JSON.parse(calls.at(-1).options.body).email, email)
  assert.ok(!JSON.stringify([...saved]).includes(email))
  assert.equal(calls.filter(item => item.url.endsWith('/qr')).length, 1)
  assert.ok(!calls.some(item => item.url.endsWith('/contact') || item.url.endsWith('/email')))
})

test('legacy browser checkout isolates cached email by application and cannot downgrade on a config outage', async () => {
  let offline = false
  const calls = [], other = 'R9988776655443322'
  const h = harness(false, async url => {
    calls.push(url)
    if (url.endsWith('/config')) {
      if (offline) throw Error('offline')
      return response(legacyConfig)
    }
    return response({ ...credential, id: url.endsWith(other) ? other : credential.id, status: 'draft', serverTime: Date.now() })
  }, credential)
  await settle()
  assert.match(h.get('verify-help').textContent, /浏览器标签页/)
  await showPayment(h)
  assert.equal(h.get('payment').hidden, false)
  assert.match(JSON.stringify([...h.storage]), /test-buyer@example.test/)
  h.get('restore-code').value = other + '.' + 'b'.repeat(43)
  h.fire('restore-form', 'submit'); await settle()
  assert.equal(h.get('email').value, '')
  offline = true
  h.tick(5000); await settle()
  await showPayment(h, 'other@example.test')
  assert.equal(h.get('payment').hidden, true)
  assert.match(h.get('message').textContent, /暂时无法确认付款方式/)
  assert.equal(calls.filter(url => url.endsWith('/qr')).length, 1)
  assert.ok(!JSON.stringify([...h.storage]).includes('other@example.test'))
})

test('legacy contact storage failure blocks the QR without blocking direct submission', async () => {
  const calls = [], saved = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(credential)]])
  saved.set = () => { throw Error('quota') }
  const h = harness(false, async url => {
    calls.push(url)
    return response(url.endsWith('/config') ? legacyConfig : { ...credential, status: 'draft', serverTime: Date.now() })
  }, null, Date, '', saved)
  await settle()
  await showPayment(h)
  assert.match(h.get('message').textContent, /本机无法保存联系邮箱/)
  assert.ok(!calls.some(url => url.endsWith('/qr')))
  h.fire('skip-payment')
  assert.equal(h.get('submission').focused, true)
})

test('a failed contact save on a capable broker never falls through to payment and a paid draft can still submit', async () => {
  for (const code of ['NOT_FOUND', 'EMAIL_ALREADY_ACTIVE', 'SPONSOR_STORAGE_UNAVAILABLE', 'offline']) {
    const calls = [], draft = { ...credential, status: 'draft', contactSaved: false, serverTime: Date.now() }
    const h = harness(false, async (url, options) => {
      calls.push(url)
      if (url.endsWith('/config')) return response({ ...legacyConfig, contactBeforePayment: true })
      if (url.endsWith('/contact')) {
        if (code === 'offline') throw Error('offline')
        return response({ error: code }, code === 'NOT_FOUND' ? 404 : 409)
      }
      if (options.method === 'POST') draft.status = 'submitted'
      return response({ ...draft })
    }, credential)
    await settle()
    await showPayment(h)
    assert.equal(h.get('payment').hidden, true)
    assert.ok(h.get('message').textContent)
    h.fire('skip-payment')
    assert.equal(h.get('submission').focused, true)
    h.get('amount').value = '5'
    h.get('proof').files = [{ size: 100, data: 'data:image/png;base64,dGVzdA==' }]
    h.fire('application-form', 'submit'); await settle()
    assert.match(h.get('status').textContent, /已提交，等待人工审核/)
    assert.equal(calls.filter(url => url.endsWith('/contact')).length, 1)
    assert.ok(!calls.some(url => url.endsWith('/qr') || url.endsWith('/email')))
  }
})

test('editing contact while fetching the QR discards the old image and App re-entry never reopens payment', async () => {
  const saved = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(credential)]])
  const calls = []
  let release
  const fetch = async (url, options) => {
    calls.push(url)
    if (url.endsWith('/config')) return response({ open: true, contactBeforePayment: true })
    if (url.endsWith('/contact')) return response({ id: credential.id, status: 'draft', contactSaved: true })
    if (url.endsWith('/qr')) return new Promise(resolve => { release = () => resolve(response({})) })
    return response({ ...credential, ...savedDraft(), serverTime: Date.now() })
  }
  const h = harness(false, fetch, null, Date, '', saved)
  await settle()
  await showPayment(h)
  h.get('email').value = 'other@example.test'
  h.fire('email', 'input')
  release(); await settle()
  assert.equal(h.get('payment').hidden, true)
  assert.equal(h.blobs.length, 0)
  h.emit('pagehide')
  const reopened = harness(false, fetch, null, Date, '', saved)
  await settle()
  assert.equal(reopened.get('email').value, 'test-buyer@example.test')
  assert.match(reopened.get('status').textContent, /尚未提交.*请勿重复付款/)
  reopened.fire('finish-draft')
  assert.equal(reopened.get('submission').focused, true)
  assert.equal(calls.filter(url => url.endsWith('/qr')).length, 1)
  assert.doesNotMatch(JSON.stringify([...saved]), /@/)
})

for (const legacy of [true, false]) test('bound checkout keeps contact private on ' + (legacy ? 'legacy' : 'current') + ' broker', async () => {
  const storage = new Map(), calls = [], id = 'R' + 'C'.repeat(16), token = 'hr1.' + 'b'.repeat(43)
  const now = Date.now(), draft = { id, status: 'draft', serverTime: now, reservedUntil: now + 60000, contactSaved: false,
    order: { kind: 'renew', amountCents: 500, periods: [{ startsAt: now, expiresAt: now + 86400000, packs: 0 }] } }
  if (legacy) delete draft.contactSaved
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response(legacy ? legacyConfig : { ...legacyConfig, contactBeforePayment: true, mailEnabled: true })
    if (url.endsWith('/renew')) return response({ id, token }, 201)
    if (url.endsWith(credential.id)) return response({ id: credential.id, status: 'approved', renewable: true, orderOptions: { renewalPeriods: 1 } })
    if (url.endsWith('/contact')) draft.contactSaved = true
    return response({ ...draft })
  }, null, Date, '#bound', storage)
  h.emit('message', { data: 'dsh-host-billing:' + credential.id + '.' + token })
  await settle()
  h.fire('renew'); await settle()
  assert.equal(h.get('email').value, '')
  assert.equal(h.get('send-code').hidden, true)
  await showPayment(h)
  assert.equal(h.get('payment').hidden, false)
  const saved = calls.find(item => item.url.endsWith('/contact'))
  if (legacy) {
    assert.equal(saved, undefined)
    assert.match(h.get('verify-help').textContent, /当前页面.*提交截图时才发送/)
    assert.ok(!JSON.stringify(calls).includes('test-buyer@example.test'))
  } else {
    assert.equal(saved.url, '/sponsor/api/applications/' + id + '/contact')
    assert.equal(saved.options.headers.authorization, 'Bearer ' + token)
  }
  assert.equal(h.get('email').value, 'test-buyer@example.test')
  assert.equal(storage.size, 0)
  assert.ok(!calls.some(item => item.url.endsWith('/email')))
})

test('an expired qualification can recover a distinct renewal credential when no new slots remain', async () => {
  const calls = [], now = Date.now(), next = { id: 'R9988776655443322', token: 'b'.repeat(43), reservedUntil: now + 60000 }
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 0 })
    if (url.endsWith('/renew')) return response(next, 201)
    if (url.endsWith('/' + credential.id)) return response({ id: credential.id, status: 'expired', approvedAt: now - 86400000, renewable: true, renewalDeadline: now + 60000, serverTime: now })
    return response({ ...savedDraft(next.id, 'renewal@example.test'), renewal: true, renewalDeadline: now + 60000, reservedUntil: now + 60000, serverTime: now })
  }, credential)
  await settle()
  assert.equal(h.get('renew').hidden, false)
  assert.equal(h.get('restart').hidden, true)
  assert.match(h.get('renewal-detail').textContent, /原到期日加 30 天/)
  h.fire('renew'); await settle()
  assert.equal(calls.find(call => call.url.endsWith('/renew')).options.headers.authorization, 'Bearer ' + credential.token)
  assert.ok(!calls.some(call => call.url.endsWith('/qr')))
  await showPayment(h, 'renewal@example.test')
  assert.equal(calls.find(call => call.url.endsWith('/' + next.id + '/qr')).options.headers.authorization, 'Bearer ' + next.token)
  assert.deepEqual(JSON.parse(h.storage.get('dsh-relay-sponsor-application-v1')),
    { id: next.id, token: next.token, parent: { id: credential.id, token: credential.token } })
  assert.match(h.get('submission-title').textContent, /提交续费申请/)
})

test('app mode restores existing credentials and reopens the current service after closing the screen', async () => {
  const calls = [], persistent = new Map(), now = Date.now()
  const fetch = async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 0 })
    return response({ id: credential.id, status: 'approved', expiresAt: now + 86400000, serverTime: now })
  }
  const first = harness(false, fetch, null, Date, '', persistent)
  await settle()
  assert.equal(first.get('begin').disabled, true)
  assert.equal(first.get('restore-entry').hidden, true)
  first.fire('lookup')
  assert.equal(first.get('recovery').open, true)
  assert.equal(first.get('restore-code').focused, true)
  first.get('restore-code').value = credential.id + '.' + credential.token
  first.fire('restore-form', 'submit'); await settle()
  assert.equal(first.get('existing-application').hidden, true)
  assert.equal(first.get('recovery').open, false)
  assert.equal(first.get('progress').focused, true)
  assert.equal(first.storage.size, 0)
  assert.equal(persistent.size, 1)
  const reopened = harness(false, fetch, null, Date, '', persistent)
  await settle()
  assert.equal(reopened.get('progress').hidden, false)
  assert.match(reopened.get('status').textContent, /审核通过/)
  assert.match(reopened.get('service-expiry').textContent, /服务有效期至/)
  assert.equal(reopened.get('renew').hidden, true)
  assert.equal(reopened.get('first-application').hidden, true)
  assert.ok(calls.every(call => call.options.method === 'GET' && !call.url.includes(credential.token)))
})

test('Android inbox keeps the original recipient after renewal and acknowledges only that visible thread', async () => {
  const calls = [], now = Date.now(), newOrder = { id: 'R9988776655443322', token: 'b'.repeat(43) }
  const persistent = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify({ id: credential.id, token: credential.token })]])
  const fetch = async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 0 })
    if (url.endsWith('/renew')) return response(newOrder, 201)
    if (url.endsWith('/messages')) return response({ messages: [{ number: 1, sender: 'operator', at: now, text: '指定申请的运营消息' }], unread: options.method === 'GET' ? 1 : 0 })
    if (url.endsWith(credential.id)) return response({ id: credential.id, status: 'expired', serverTime: now, renewable: true, renewalDeadline: now + 60000 })
    return response({ id: newOrder.id, status: 'submitted', serverTime: now })
  }
  const first = harness(false, fetch, null, Date, '', persistent)
  await settle()
  first.fire('renew'); await settle()
  const saved = JSON.parse(persistent.get('dsh-relay-sponsor-application-v1'))
  assert.equal(saved.id, newOrder.id)
  assert.deepEqual(saved.inbox, { id: credential.id, token: credential.token })
  assert.match(first.get('inbox-binding').textContent, new RegExp(credential.id))
  assert.ok(!calls.some(call => call.url.endsWith('/messages')))

  const reopened = harness(false, fetch, null, Date, '#inbox', persistent)
  await settle()
  assert.match(reopened.get('status').textContent, new RegExp(newOrder.id))
  assert.match(reopened.get('inbox-thread').textContent, new RegExp(credential.id))
  assert.equal(reopened.get('messages').children[0].children[1].textContent, '指定申请的运营消息')
  const inboxCalls = calls.filter(call => call.url.endsWith('/messages'))
  assert.deepEqual(inboxCalls.map(call => call.options.method), ['GET', 'POST'])
  assert.ok(inboxCalls.every(call => call.url.includes(credential.id) && call.options.headers.authorization === 'Bearer ' + credential.token))
  assert.deepEqual(JSON.parse(inboxCalls[1].options.body), { seenThrough: 1 })
})

test('Android opens only the current draft conversation on an order notification and can continue submission', async () => {
  const calls = [], now = Date.now(), order = { id: 'R9988776655443322', token: 'b'.repeat(43) }
  const saved = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify({ ...order, parent: credential, inbox: credential })]])
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 1 })
    if (url.endsWith('/messages')) return response({ messages: [{ number: 1, sender: 'operator', at: now, text: '请勿重复付款。' }], unread: 1 })
    if (url.endsWith(credential.id)) return response({ id: credential.id, status: 'approved', expiresAt: now + 2 * 86400000, serverTime: now })
    return response({ id: order.id, status: 'draft', renewal: true, reservedUntil: now + 60000, serverTime: now, unreadMessages: 1 })
  }, null, Date, '#order-inbox', saved)
  await settle()
  assert.match(h.get('inbox-thread').textContent, new RegExp(order.id))
  assert.match(h.get('status').textContent, /尚未提交.*请勿重复付款/)
  assert.match(h.get('expiry-reminder').textContent, /2 天内.*已有续费申请/)
  assert.equal(h.get('app-saved').hidden, false)
  assert.doesNotMatch(h.get('draft-reservation').textContent, /保存.*凭证/)
  const messages = calls.filter(call => call.url.endsWith('/messages'))
  assert.deepEqual(messages.map(item => item.options.method), ['GET', 'POST'])
  assert.ok(messages.every(item => item.url.includes(order.id) && item.options.headers.authorization === 'Bearer ' + order.token))
  assert.ok(calls.every(item => !item.url.includes(order.token) && !item.url.includes(credential.token)))
  h.fire('finish-draft')
  assert.equal(h.get('email').focused, true)
  h.get('email').value = 'payer@example.test'; h.fire('finish-draft')
  assert.equal(h.get('submission').focused, true)
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1)
})

test('App storage failure keeps the credential recoverable, warns before payment and never blocks contact', async () => {
  for (const fail of [() => { throw Error('quota') }, () => {}]) {
    const now = Date.now(), calls = [], saved = new Map()
    saved.set = fail
    const h = harness(false, async (url, options) => {
      calls.push({ url, options })
      if (url.endsWith('/config')) return response({ open: true, remaining: 1 })
      if (url.endsWith('/applications')) return response(credential, 201)
      if (url.endsWith('/messages')) return response({ messages: [], unread: 0 })
      return response({ ...savedDraft(), serverTime: now, reservedUntil: now + 60000 })
    }, null, Date, '', saved)
    await settle()
    h.fire('begin'); await settle()
    assert.equal(h.get('storage-warning').hidden, false)
    assert.equal(h.get('app-saved').hidden, true)
    assert.equal(h.get('submission').hidden, false)
    assert.ok(!calls.some(item => item.url.endsWith('/qr')))
    h.fire('contact-operator'); await settle()
    assert.match(h.get('inbox-thread').textContent, new RegExp(credential.id))
    h.fire('backup-now')
    assert.equal(h.get('recovery-code').value, credential.id + '.' + credential.token)
    await showPayment(h)
    assert.ok(!calls.some(item => item.url.endsWith('/contact') || item.url.endsWith('/qr')))
    h.fire('backup-done'); await settle()
    assert.equal(h.get('payment').hidden, true)
    await showPayment(h)
    assert.equal(h.get('payment').hidden, false)
    assert.equal(h.get('storage-warning').hidden, false)
    assert.equal(h.get('backup-done').hidden, true)
    assert.equal(saved.size, 0)
  }
})

test('when an old child draft was cleared the App still offers its authorized parent for renewal', async () => {
  const now = Date.now(), child = { id: 'R9988776655443322', token: 'b'.repeat(43), parent: credential }
  const saved = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(child)]])
  const h = harness(false, async url => {
    if (url.endsWith('/config')) return response({ open: true, remaining: 2 })
    if (url.endsWith(child.id)) return response({ error: 'NOT_FOUND' }, 404)
    return response({ id: credential.id, status: 'approved', expiresAt: now + 86400000, serverTime: now, renewable: true })
  }, null, Date, '#manage', saved)
  await settle()
  assert.equal(h.get('restart').hidden, true)
  assert.match(h.get('status').textContent, /切勿重复付款/)
  assert.equal(h.get('return-application').hidden, false)
  h.fire('return-application'); await settle()
  assert.equal(h.get('renew').hidden, false)
  assert.equal(h.get('expiry-reminder').hidden, false)
  assert.match(h.get('expiry-reminder').textContent, /24 小时内到期/)
  assert.equal(JSON.parse(saved.get('dsh-relay-sponsor-application-v1')).id, credential.id)
})

test('an unavailable child never clears the original inbox or its pending reply during polling', async () => {
  const child = { id: 'R9988776655443322', token: 'b'.repeat(43), parent: credential }
  const saved = new Map([['dsh-relay-sponsor-application-v1', JSON.stringify(child)]])
  const h = harness(false, async url => {
    if (url.endsWith('/config')) return response({ open: true })
    if (url.endsWith(child.id)) return response({ error: 'NOT_FOUND' }, 404)
    if (url.endsWith(credential.id + '/messages')) return response({ messages: [{ number: 1, sender: 'operator', at: Date.now(), text: '原申请' }] })
    return response({ id: credential.id, status: 'approved' })
  }, null, Date, '#inbox', saved)
  await settle()
  h.get('message-text').value = '未发出的回复'
  h.tick(5000); await settle()
  assert.equal(h.get('inbox-panel').hidden, false)
  assert.equal(h.get('open-inbox').hidden, true)
  assert.equal(h.get('messages').children[0].children[1].textContent, '原申请')
  assert.equal(h.get('message-text').value, '未发出的回复')
})

test('first application uses the existing draft flow and foregrounds the next step', async () => {
  const now = Date.now(), methods = []
  const h = harness(false, async (url, options) => {
    methods.push(options.method)
    if (url.endsWith('/config')) return response({ open: true, remaining: 1 })
    if (options.method === 'POST') return response(credential, 201)
    return response({ id: credential.id, status: 'draft', serverTime: now, reservedUntil: now + 60000 })
  }, null, Date, '', new Map())
  await settle()
  assert.equal(h.get('begin').disabled, false)
  h.fire('begin'); await settle()
  assert.equal(h.get('first-application').hidden, true)
  assert.match(h.get('submission-title').textContent, /提交开通申请/)
  assert.equal(h.get('verification').focused, true)
  assert.deepEqual(methods, ['GET', 'POST', 'GET'])
})

test('new checkout locks the server quote, submits a proof and delivers the activation key after approval', async () => {
  const now = Date.now(), calls = []
  const order = { kind: 'open', amountCents: 500, periods: [{ startsAt: now, expiresAt: now + 30 * 86400000, packs: 0 }] }
  const current = { id: credential.id, status: 'draft', order, serverTime: now, reservedUntil: now + 60000 }
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 100, maxUsers: 100, serviceOrders: true, priceCents: 500 })
    if (url.endsWith('/applications')) return response(credential, 201)
    if (url.endsWith('/claim')) return response({ code: 'isolated-activation-key' })
    if (url.endsWith('/contact')) {
      Object.assign(current, savedDraft())
      return response({ id: credential.id, status: 'draft', contactSaved: true })
    }
    if (options.method === 'POST') current.status = 'submitted'
    return response(current)
  })
  await settle()
  assert.equal(h.get('order-package').hidden, false)
  assert.equal(h.get('initial-term-selection').hidden, true)
  assert.equal(h.get('initial-total').textContent, '¥5')
  assert.match(h.get('initial-entitlements').textContent, /3 台主机共享/)
  h.fire('begin'); await settle()
  assert.deepEqual(JSON.parse(calls.find(call => call.options.method === 'POST').options.body), { packs: [0] })
  assert.equal(h.get('quote-total').textContent, '¥5')
  assert.match(h.get('quote-periods').children[0].children[1].textContent, /¥5/)
  assert.equal(h.get('amount').readOnly, true)
  assert.equal(h.get('order-quote').focused, true)
  assert.equal(h.get('step-pay')['aria-current'], 'step')
  assert.match(h.get('verify-help').textContent, /付款时保存的邮箱.*补交截图.*切勿重复付款/)
  assert.equal(h.get('payment').hidden, true)
  await showPayment(h, 'invalid')
  assert.match(h.get('message').textContent, /有效的接收邮箱/)
  assert.ok(!calls.some(call => call.url.endsWith('/contact') || call.url.endsWith('/qr')))
  await showPayment(h)
  const saved = calls.find(call => call.url.endsWith('/contact'))
  assert.deepEqual(JSON.parse(saved.options.body), { email: 'test-buyer@example.test' })
  assert.equal(saved.options.headers.authorization, 'Bearer ' + credential.token)
  assert.equal(h.get('payment').hidden, false)
  assert.match(h.get('status').textContent, /尚未提交.*本单联系邮箱已保存/)
  h.fire('to-proof')
  assert.equal(h.get('payment').hidden, true)
  assert.equal(h.get('submission').focused, true)
  h.tick(5000); await settle()
  assert.equal(calls.filter(call => call.url.endsWith('/qr')).length, 1)

  h.get('amount').value = '25'
  h.get('proof').files = [{ size: 100, data: 'data:image/png;base64,dGVzdA==' }]
  h.fire('application-form', 'submit'); await settle()
  const submitted = calls.find(call => call.url.endsWith(credential.id) && call.options.method === 'POST')
  assert.equal(JSON.parse(submitted.options.body).amount, '5.00')
  assert.equal(h.get('payment').hidden, true)
  assert.equal(h.get('step-review')['aria-current'], 'step')
  assert.match(h.get('status').textContent, /等待人工审核/)
  assert.equal(h.get('claim').hidden, true)

  Object.assign(current, { status: 'approved', expiresAt: order.periods[0].expiresAt })
  h.fire('refresh'); await settle()
  h.fire('claim'); await settle()
  assert.equal(h.get('claim-panel').hidden, false)
  assert.equal(h.get('claim-code').value, 'isolated-activation-key')
  assert.ok(calls.every(call => !call.url.includes(credential.token)))
})

test('initial checkout quotes three terms at the fixed price and excludes deselected terms', async () => {
  const now = Date.now(), month = 30 * 86400000, requests = []
  const order = { kind: 'open', amountCents: 1500, periods: [0, 0, 0].map((packs, i) => ({ startsAt: now + i * month, expiresAt: now + (i + 1) * month, packs })) }
  const h = harness(false, async (url, options) => {
    if (url.endsWith('/config')) return response({ open: true, remaining: 1, serviceOrders: true, maxInitialPeriods: 3 })
    if (url.endsWith('/applications')) {
      requests.push(JSON.parse(options.body))
      return response(credential, 201)
    }
    return response({ id: credential.id, status: 'draft', serverTime: now, reservedUntil: now + 60000, order })
  })
  await settle()
  assert.equal(h.get('initial-term-selection').hidden, false)
  assert.equal(h.get('initial-count').value, '1')
  h.get('initial-count').value = '3'
  h.fire('initial-count', 'change')
  assert.equal(h.get('initial-total').textContent, '¥15')
  assert.match(h.get('initial-entitlements').textContent, /3 个服务月.*3 台主机共享/)
  h.get('initial-count').value = '2'
  h.fire('initial-count', 'change')
  assert.equal(h.get('initial-total').textContent, '¥10')
  h.get('initial-count').value = '3'
  h.fire('initial-count', 'change')
  h.fire('begin'); await settle()
  assert.deepEqual(requests, [{ packs: [0, 0, 0] }])
  assert.equal(h.get('quote-total').textContent, '¥15')
  assert.deepEqual(h.get('quote-periods').children.map(row => row.children[1].textContent), ['¥5', '¥5', '¥5'])
})

test('older checkout markup still posts one initial term when the server permits three', async () => {
  const now = Date.now(), requests = []
  const h = harness(false, async (url, options) => {
    if (url.endsWith('/config')) return response({ open: true, remaining: 1, serviceOrders: true, maxInitialPeriods: 3 })
    if (url.endsWith('/applications')) {
      requests.push(JSON.parse(options.body))
      return response(credential, 201)
    }
    return response({ id: credential.id, status: 'draft', serverTime: now, reservedUntil: now + 60000 })
  }, null, Date, '', null, true)
  await settle()
  h.get('initial-packs').value = '1'
  h.fire('begin'); await settle()
  assert.deepEqual(requests, [{ packs: [0] }])
})

test('a locked checkout hides the payment code when its local deadline elapses', async () => {
  const now = Date.now()
  const order = { kind: 'open', amountCents: 500, periods: [{ startsAt: now, expiresAt: now + 86400000, packs: 0 }] }
  const h = harness(false, async url => response(url.endsWith('/config') ? { open: true, serviceOrders: true } :
    { ...savedDraft(), serverTime: now, reservedUntil: now + 300, order }), credential)
  await settle()
  await showPayment(h)
  assert.equal(h.get('payment').hidden, false)
  h.tick(300)
  assert.equal(h.get('payment').hidden, true)
  assert.equal(h.get('qr').src, undefined)
  assert.match(h.get('quote-deadline').textContent, /付款窗口已结束/)
})

test('new renewal quotes one shared term and keeps the original application recoverable', async () => {
  const calls = [], now = Date.now(), renewed = { id: 'R9988776655443322', token: 'b'.repeat(43) }
  const order = { kind: 'renew', amountCents: 1000, periods: [{ startsAt: now, expiresAt: now + 86400000, packs: 0 },
    { startsAt: now + 86400000, expiresAt: now + 172800000, packs: 0 }] }
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/config')) return response({ open: true, remaining: 0, serviceOrders: true })
    if (url.endsWith('/renew')) return response({ ...renewed, order }, 201)
    if (url.endsWith(credential.id)) return response({ id: credential.id, status: 'approved', renewable: true, expiresAt: now + 86400000,
      orderOptions: { renewalPeriods: 2, addPacks: 1 }, serverTime: now })
    return response({ id: renewed.id, status: 'draft', order, renewal: true, reservedUntil: now + 60000, serverTime: now })
  }, credential)
  await settle()
  assert.match(h.get('renewal-detail').textContent, /最多预付三个服务月.*本次最多可续 2 个服务月/)
  h.get('renewal-count').value = '2'
  h.fire('renewal-count', 'change')
  assert.match(h.get('renewal-total').textContent, /¥10/)
  h.fire('renew'); await settle()
  assert.deepEqual(JSON.parse(calls.find(call => call.url.endsWith('/renew')).options.body), { packs: [0, 0] })
  assert.match(h.get('quote-deadline').textContent, /最多预付三个服务月，含当前期和已预付的未来期/)
  assert.equal(h.get('return-application').hidden, false)
  assert.equal(JSON.parse(h.storage.get('dsh-relay-sponsor-application-v1')).parent.id, credential.id)
  h.fire('return-application'); await settle()
  assert.equal(h.get('return-application').hidden, true)
  assert.match(h.get('status').textContent, new RegExp(credential.id))
})

test('reopened checkout shows the earlier number to the operator without prefilling a payment', async t => {
  const from = Date.parse('2026-12-29T18:08:52.208+08:00')
  const h = await reviewFixture(t, { row: {
    order: { kind: 'open', amountCents: 500, periods: [{ startsAt: from, expiresAt: from + 86400000, packs: 0 }] },
    paymentDraft: { id: 'R9988776655443322', from }
  } })
  assert.match(h.get('review-info').textContent, /R9988776655443322.*18:08:52.*备注/)
  assert.equal(h.get('paid-at').value, '')
  assert.ok(!h.calls.some(call => call.url.endsWith('/approve')))
})

test('the operator must enter the exact actual payment for an order before approving', async t => {
  const startsAt = Date.parse('2026-11-18T12:00:00+08:00')
  const h = await reviewFixture(t, { row: { order: { kind: 'open', amountCents: 1000, periods: [{ startsAt, expiresAt: startsAt + 86400000, packs: 1 }] } } })
  assert.equal(h.get('verified-amount').required, true)
  assert.equal(h.get('paid-at').required, true)
  assert.match(h.get('review-periods').children[0].children[1].textContent, /¥10/)
  h.get('paid-at').value = '2026-11-18T12:00:00'
  h.get('verified-amount').value = '5'
  h.fire('review-form', 'submit'); await settle()
  assert.match(h.get('review-message').textContent, /到账金额与订单金额不符/)
  assert.ok(!h.calls.some(call => call.url.endsWith('/approve')))
  h.get('verified-amount').value = '10'
  h.fire('review-form', 'submit'); await settle()
  const review = JSON.parse(h.calls.find(call => call.url.endsWith('/approve')).request.body)
  assert.equal(review.verifiedAmountCents, 1000)
  assert.equal(review.paidAt, startsAt)
})

test('operator enters verified renewal payment time in Beijing time', async t => {
  const h = await reviewFixture(t, { row: { renewalOf: 'R9988776655443322', renewalDeadline: Date.parse('2026-11-18T12:00:00+08:00') } })
  assert.equal(h.get('paid-at-label').hidden, false)
  assert.equal(h.get('paid-at').required, true)
  h.fire('review-form', 'submit'); await settle()
  assert.ok(!h.calls.some(call => call.url.endsWith('/approve')))
  h.get('paid-at').value = '2026-11-18T11:59:45'
  h.fire('review-form', 'submit'); await settle()
  assert.equal(JSON.parse(h.calls.find(call => call.url.endsWith('/approve')).request.body).paidAt, Date.parse('2026-11-18T03:59:45Z'))
})

test('opening a confirmation link only displays a prompt; the explicit button sends the token', async () => {
  const calls = [], token = 'd'.repeat(43)
  const h = harness(false, async (url, options) => {
    calls.push({ url, options })
    return response(url.endsWith('/config') ? { open: true, remaining: 5, mailEnabled: true } : { verified: true })
  }, null, Date, '#confirm=' + credential.id + '.' + token)
  await settle()
  assert.equal(h.get('confirm-email').hidden, false)
  assert.ok(!calls.some(call => call.options.method === 'POST'))
  h.fire('confirm-email-button'); await settle()
  assert.equal(JSON.parse(calls.find(call => call.options.method === 'POST').options.body).code, token)
  assert.ok(calls.every(call => !call.url.includes(token)))
  assert.match(h.get('confirm-email-status').textContent, /已确认收信/)
})

test('one-time device tree handoff opens only the scoped application, without replacing a personal record', async () => {
  const ticket = 'j'.repeat(43)
  const order = { id: 'R1234567890ABCDEF', token: 'p'.repeat(43) }
  const calls = []
  const h = harness(false, async (url, options) => {
    calls.push(url)
    if (url.endsWith('/tree-order')) {
      assert.deepEqual(JSON.parse(options.body), { ticket })
      return response(order)
    }
    if (url.endsWith('/config')) return response({ open: true, serviceOrders: true, priceCents: 500 })
    assert.equal(url, '/sponsor/api/applications/' + order.id)
    assert.equal(options.headers.authorization, 'Bearer ' + order.token)
    return response({ id: order.id, status: 'approved', treeOrder: true, expiresAt: Date.now() + 60000 })
  }, credential, Date, '#tree-order=' + ticket)
  await settle()
  assert.ok(calls.every(url => !url.includes(ticket)))
  assert.equal(h.get('claim').hidden, true)
  assert.match(h.get('status').textContent, /刷新权益/)
  assert.equal(JSON.parse(h.storage.get('dsh-relay-sponsor-application-v1')).id, credential.id)
  assert.equal(JSON.parse(h.storage.get('dsh-relay-sponsor-application-v1-tree')).id, order.id)
})
