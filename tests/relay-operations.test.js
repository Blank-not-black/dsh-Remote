'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHmac } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { createOperationsNotifier, hermesAlertDelivery } = require('../relay/operations.cjs')
const { createTrafficMonitor } = require('../relay/traffic-alert.cjs')

test('operations batches new orders and traffic signals, retrying the same alert without sensitive metadata', async t => {
  const sent = []
  let resolveDelivered
  const delivered = new Promise(resolve => { resolveDelivered = resolve })
  const notifier = createOperationsNotifier({
    url: 'https://relay.example.test/sponsor/monitor', batchMs: 1, retryMs: 1,
    async deliver(message) {
      sent.push(message)
      if (sent.length === 1) throw Error('simulated delivery failure')
      resolveDelivered()
    }
  })
  t.after(() => notifier.close())
  notifier.notify({ event: 'SPONSOR_RELAY_ORDER_SUBMITTED', email: 'buyer@example.test' })
  notifier.notify({ event: 'SPONSOR_RELAY_ORDER_SUBMITTED' })
  notifier.notify({ event: 'SPONSOR_RELAY_SUSTAINED_TRAFFIC', grantId: 'private-grant' })
  notifier.notify({ event: 'SPONSOR_RELAY_HOST_OFFLINE', grantId: 'private-grant', count: 42, durationSeconds: 300 })
  notifier.notify({ event: 'unsupported-type', text: 'private-text' })
  const abort = new AbortController()
  try {
    await Promise.race([delivered, delay(1000, null, { signal: abort.signal }).then(() => { throw Error('Alert retry timed out') })])
  } finally { abort.abort() }
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[0], sent[1])
  assert.match(sent[1].text, /新订单待审核 · 2 条\n持续高流量 · 1 条\n主机控制连接持续离线 · 1 条/)
  assert.doesNotMatch(JSON.stringify(sent[1]), /buyer@|private-grant|private-text/)
})

test('Hermes delivery signs the raw payload with a fresh timestamp and requires an acknowledged delivery', async () => {
  const secret = 'H'.repeat(43), url = 'https://hermes.example.test/webhooks/dsh-relay'
  let now = 180_000, result = 'delivered'
  const signature = []
  const send = hermesAlertDelivery({
    url, secret, now: () => now,
    fetcher: async (target, request) => {
      assert.equal(target.href, url)
      assert.equal(request.method, 'POST')
      assert.equal(request.redirect, 'error')
      const timestamp = String(now / 1000)
      assert.equal(request.headers['x-request-id'], 'same-delivery-id')
      assert.equal(request.headers['x-webhook-timestamp'], timestamp)
      const expected = createHmac('sha256', secret).update(timestamp + '.' + request.body).digest('hex')
      assert.equal(request.headers['x-webhook-signature-v2'], expected)
      signature.push(expected)
      assert.deepEqual(JSON.parse(request.body), { event_type: 'dsh_remote.relay_alert', subject: '提醒', message: '待审核 1 条' })
      return Response.json({ status: result })
    }
  })
  const alert = { subject: '提醒', text: '待审核 1 条', idempotencyKey: 'same-delivery-id' }
  await send(alert)
  now += 1000
  result = 'duplicate'
  await send(alert)
  assert.notEqual(signature[0], signature[1])
  result = 'ignored'
  await assert.rejects(send(alert), /did not confirm/)
  assert.equal(hermesAlertDelivery({ url: url.replace('https:', 'http:'), secret }), null)
  assert.equal(hermesAlertDelivery({ url, secret: 'short' }), null)
})

test('policy counters stay per grant while real work timeouts still alert across grants', () => {
  const monitor = createTrafficMonitor({ now: () => 0 })
  const a = { id: 'a' }, b = { id: 'b' }
  for (const grant of [a, b]) for (let i = 0; i < 6; i++) monitor.reject(grant, 'FILE_TRANSFER_NOT_ALLOWED')
  assert.equal(monitor.diagnostics().failures[0].total, 12)
  assert.deepEqual(monitor.list(), [])
  for (let i = 0; i < 6; i++) monitor.reject(a, 'RELAY_ROUTE_NOT_ALLOWED')
  for (let i = 0; i < 12; i++) monitor.reject(i % 2 ? a : b, 'HOST_BUSY', 'HOST_WORK_TIMEOUT')
  assert.deepEqual(monitor.list().map(e => [e.event, e.grantId, e.code]), [
    ['SPONSOR_RELAY_FAILURE_SURGE', undefined, 'HOST_WORK_TIMEOUT'],
    ['SPONSOR_RELAY_POLICY_REJECTIONS', 'a', 'RELAY_ROUTE_NOT_ALLOWED'],
  ])
})

test('final webhook failures expose only a bounded category and HTTP status', async t => {
  for (const [reason, fail] of [
    ['timeout', () => { throw Object.assign(Error('sensitive'), { name: 'TimeoutError' }) }],
    ['dns', () => { throw Error('sensitive', { cause: { code: 'EAI_AGAIN' } }) }],
    ['http', () => new Response('sensitive', { status: 503 })],
    ['invalid-json', () => new Response('sensitive')],
    ['unconfirmed', () => Response.json({ status: 'sensitive' })],
  ]) {
    const ids = new Set()
    const deliver = hermesAlertDelivery({ url: 'https://example.test/sensitive', secret: 'x'.repeat(40),
      fetcher: async (_, options) => { ids.add(options.headers['x-request-id']); return fail() } })
    let reportFailure
    const result = new Promise(resolve => { reportFailure = resolve })
    const notifier = createOperationsNotifier({ deliver, reportFailure, batchMs: 1, retryMs: 1 })
    t.after(() => notifier.close())
    notifier.notify({ event: 'SPONSOR_RELAY_FAILURE_SURGE' })
    const abort = new AbortController()
    try {
      assert.deepEqual(await Promise.race([result, delay(2000, null, { signal: abort.signal })]), {
        event: 'SPONSOR_RELAY_OPERATOR_ALERT_FAILED', attempts: 3, reason, ...(reason === 'http' ? { status: 503 } : {}),
      })
      assert.equal(ids.size, 1)
    } finally { abort.abort() }
  }
})

test('traffic view fills idle minutes and keeps only the latest sixty windows', () => {
  let at = 60_000
  const monitor = createTrafficMonitor({ wallNow: () => at, now: () => at })
  monitor.bytes({}, 40)
  at += 2 * 60_000
  monitor.bytes({}, 60)
  monitor.bytes({}, 3)
  assert.deepEqual(monitor.traffic().samples.map(sample => sample.bytes), [40, 0, 63])
  at += 60 * 60_000
  assert.equal(monitor.traffic().samples.length, 60)
  assert.ok(monitor.traffic().samples.every(sample => sample.bytes === 0))
})

test('host offline alerts require sustained failures for one host and reset on reconnect', () => {
  let at = 0
  const monitor = createTrafficMonitor({ now: () => at, wallNow: () => at })
  const alpha = { id: 'alpha' }, beta = { id: 'beta' }
  const minute = 60_000
  const code = 'HOST_CONTROL_DISCONNECTED'
  const fail = host => monitor.reject(host, 'HOST_OFFLINE', code)
  for (let i = 0; i < 12; i++) { fail(alpha); fail(beta) }
  assert.deepEqual(monitor.list(), [])
  assert.deepEqual(monitor.diagnostics().failures, [{ code, source: 'unknown', total: 24, lastAt: at }])

  // Alpha reconnects after the burst. Beta's next failure comes after an idle gap.
  at = minute
  monitor.hostConnected(alpha)
  for (at = 2 * minute; at <= 7 * minute; at += minute) {
    fail(alpha)
    if (at === 5 * minute) fail(beta)
    if (at < 7 * minute) assert.deepEqual(monitor.list(), [])
  }
  assert.deepEqual(monitor.list().map(({ event, grantId, durationSeconds, count }) => [event, grantId, durationSeconds, count]),
    [['SPONSOR_RELAY_HOST_OFFLINE', 'alpha', 300, 6]])

  at = 25 * minute
  for (let i = 0; i < 15; i++, at += minute) fail(alpha)
  assert.equal(monitor.list().length, 1)
  monitor.hostConnected(alpha)
  for (let i = 0; i <= 5; i++, at += minute) fail(alpha)
  assert.equal(monitor.list().length, 2)
})

test('daily traffic shares the chart window without triggering sponsor traffic alerts', () => {
  let at = 0
  const monitor = createTrafficMonitor({ wallNow: () => at, now: () => at, highBytes: 10 })
  const daily = {}, basic = {}
  assert.equal(monitor.traffic().lastByteAt, null)
  for (let i = 0; i < 3; i++) {
    at = i * 60_000
    monitor.bytes(daily, 20, false)
    monitor.bytes(basic, 5, true)
  }
  monitor.bytes(daily, 7, false)
  assert.deepEqual(monitor.list(), [])
  assert.deepEqual(monitor.traffic().samples.at(-1), { at, bytes: 5, dailyBytes: 27 })
  const lastByteAt = at
  at += 60 * 60_000
  assert.equal(monitor.traffic().lastByteAt, lastByteAt)
  assert.ok(monitor.traffic().samples.every(s => s.bytes === 0 && s.dailyBytes === 0))
})
