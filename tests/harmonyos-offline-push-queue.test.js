'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { generateKeyPairSync } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

async function createPushQueue(t, options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-push-revoke-test-'))
  const journal = path.join(temp, 'sends.jsonl')
  const release = path.join(temp, 'release')
  const preload = path.join(temp, 'provider.cjs')
  const first = 'fixture_offline_queue_key_first'
  const second = 'fixture_offline_queue_key_second'
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  fs.writeFileSync(preload, [
    "const fs = require('node:fs')",
    "const pause = require('node:timers/promises').setTimeout",
    "const fallback = globalThis.fetch",
    "globalThis.fetch = async (url, options) => {",
    "  if (typeof url !== 'string' || !url.startsWith('https://push-api.cloud.huawei.com/')) return fallback(url, options)",
    "  const payload = JSON.parse(options.body)",
    "  fs.appendFileSync(" + JSON.stringify(journal) + ", JSON.stringify(payload) + '\\n')",
    "  while (!fs.existsSync(" + JSON.stringify(release) + ")) await pause(20, undefined, { signal: options.signal })",
    "  return Response.json({ code: '80000000' })",
    "}"
  ].join('\n'))
  let stack
  t.after(async () => {
    try { await stack?.stop() } finally { fs.rmSync(temp, { recursive: true, force: true }) }
  })
  stack = await createRealisticStack({ ...options, gatewayNodeArgs: ['--require', preload], gatewayEnvironment(root) {
    const keys = path.join(root, 'push-keys.json')
    const config = path.join(root, 'push-config.json')
    fs.writeFileSync(keys, JSON.stringify({ enabled: true, keys: [{ id: 'first', token: first }, { id: 'second', token: second }] }))
    fs.writeFileSync(config, JSON.stringify({ projectId: '1234567890', key_id: 'mock', sub_account: 'mock-service',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n'), category: 'WORK', testMessage: true }), { mode: 0o600 })
    return { DSH_REMOTE_DEVICE_KEYS: keys, DSH_REMOTE_HARMONY_PUSH_CONFIG: config }
  } })
  function api(route, key, method = 'GET', body) {
    return fetch(stack.base + route, { method, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(3000) })
  }
  function contents() {
    return fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trim().split('\n').map(JSON.parse) : []
  }
  async function until(check) {
    for (let n = 0; n < 100; n++) {
      if (await check()) return
      await pause(25)
    }
    assert.fail('Timed out waiting for mock delivery or collector')
  }
  return { stack, first, second, api, contents, until, unblock: () => fs.writeFileSync(release, '') }
}

test('revocation discards queued pushes while a same-token renewal keeps them', { timeout: 12000 }, async t => {
  const { stack, first, second, api, contents, until, unblock } = await createPushQueue(t)
  const route = '/api/harmony-push'
  const announce = id => stack.dsh.broadcast('mux', { type: 'approval/requested', approvalId: id,
    sessionId: 'secret-session', reason: 'secret reason', arguments: 'secret command' }, id)
  assert.equal((await api(route, first, 'PUT', { token: 'first_push_token' })).status, 200)
  for (let i = 0; i < 4; i++) announce('in-flight-' + i)
  await until(() => contents().length === 4)
  const secondRegistration = await api(route, second, 'PUT', { token: 'second_push_token' })
  assert.equal(secondRegistration.status, 200)
  const { expiresAt } = await secondRegistration.json()
  announce('queued-approval')
  await until(async () => {
    const result = await api('/api/events.poll?kind=mux&since=0', first)
    return (await result.json()).events.some(row => row.event.rpcId === 'queued-approval')
  })
  assert.equal(contents().length, 4)
  const renewal = await api(route, second, 'PUT', { token: 'second_push_token', renewFrom: expiresAt })
  assert.equal(renewal.status, 200)
  assert.ok((await renewal.json()).expiresAt >= expiresAt)
  assert.equal((await api('/admin/api/device-keys/revoke', stack.token, 'POST', { id: 'first' })).status, 200)
  assert.equal((await api(route, first, 'PUT', { token: 'removed_device' })).status, 401)
  stack.dsh.broadcast('mux', { type: 'question/requested', sessionId: 'secret-session',
    questions: [{ id: 'secret-id', question: 'secret question' }] }, 'canary')
  unblock()
  await until(() => contents().some(row => row.payload.notification.title === 'DSH Remote 有待回答请求'))
  const rows = contents()
  assert.equal(rows.length, 6)
  for (let i = 0; i < rows.length; i++) {
    const question = i === 5
    const { appMessageId } = rows[i].payload.notification
    assert.match(appMessageId, /^[a-f0-9]{64}$/)
    assert.deepEqual(rows[i], {
      payload: { notification: {
        title: question ? 'DSH Remote 有待回答请求' : 'DSH Remote 有待审批请求',
        body: '打开 DSH Remote 查看待处理请求。', category: 'WORK',
        foregroundShow: false, clickAction: { actionType: 0 }, appMessageId
      } },
      target: { token: [i < 4 ? 'first_push_token' : 'second_push_token'] },
      pushOptions: { ttl: 120, testMessage: true }
    })
  }
})

test('replacing a push token cancels in-flight and queued sends so a fresh alert is not blocked', { timeout: 12000 }, async t => {
  const { stack, first, api, contents, until, unblock } = await createPushQueue(t)
  const route = '/api/harmony-push'
  const announce = id => stack.dsh.broadcast('mux', { type: 'approval/requested', approvalId: id,
    sessionId: 'secret-session', reason: 'secret reason', arguments: 'secret command' }, id)
  assert.equal((await api(route, first, 'PUT', { token: 'stale_push_token' })).status, 200)
  for (let i = 0; i < 4; i++) announce('stale-in-flight-' + i)
  await until(() => contents().length === 4)
  announce('stale-queued')
  await until(async () => {
    const body = await (await api('/api/events.poll?kind=mux&since=0', first)).json()
    return body.events.some(row => row.event.rpcId === 'stale-queued')
  })
  assert.equal((await api(route, first, 'PUT', { token: 'fresh_push_token' })).status, 200)
  announce('fresh-approval')
  await until(() => contents().some(row => row.target.token[0] === 'fresh_push_token'))
  const rows = contents()
  assert.equal(rows.length, 5, 'the superseded queued send must be dropped, not delivered')
  for (const row of rows.slice(0, 4)) assert.deepEqual(row.target.token, ['stale_push_token'])
  assert.deepEqual(rows[4].target.token, ['fresh_push_token'])
  unblock()
  await pause(150)
  assert.equal(contents().length, 5, 'cancelled sends must not reach the provider later')
})

test('modern DSH cancellation and logical stream end discard queued pushes; the replacement can deliver', { timeout: 12000 }, async t => {
  const { stack, first, api, contents, until, unblock } = await createPushQueue(t, { modernEvents: true })
  await until(() => stack.dsh.state.eventClientCount === 1)
  assert.equal((await api('/api/harmony-push', first, 'PUT', { token: 'modern_push_token' })).status, 200)
  const item = value => stack.dsh.broadcastModernFrame({ type: 'item', value })
  const approve = eventId => item({ type: 'waterfall', eventId, agentId: 'secret-session',
    event: 'approval/request', request: { toolName: 'fixture', reason: 'secret approval' } })
  const poll = async () => (await api('/api/events.poll?kind=mux&since=0', first)).json()
  const waitForEvent = predicate => until(async () => (await poll()).events.some(row => predicate(row.event)))

  for (let i = 0; i < 4; i++) approve('modern-in-flight-' + i)
  await until(() => contents().length === 4)
  approve('withdrawn')
  approve('ended-with-stream')
  await waitForEvent(frame => frame.rpcId === 'ended-with-stream')
  item({ type: 'cancel', eventId: 'withdrawn' })
  await waitForEvent(frame => frame.payload.approvalId === 'withdrawn' && frame.payload.outcome === 'cancelled')
  stack.dsh.broadcastModernFrame({ type: 'end' })
  await until(() => stack.dsh.state.eventClientCount === 2)
  await waitForEvent(frame => frame.payload.approvalId === 'ended-with-stream' && frame.payload.outcome === 'cancelled')
  assert.equal((await poll()).baseline.some(frame => frame.payload.type === 'approval/requested'), false)
  assert.equal(contents().length, 4)

  item({ type: 'waterfall', eventId: 'fresh-question', agentId: 'secret-session', event: 'user-questions/request',
    request: { questions: [{ id: 'choice', question: 'secret question' }] } })
  unblock()
  await until(() => contents().some(row => row.payload.notification.title === 'DSH Remote 有待回答请求'))
  const rows = contents()
  assert.equal(rows.length, 5, 'both queued approvals must be discarded')
  assert.deepEqual(rows[4].target.token, ['modern_push_token'])
  assert.equal(rows[4].payload.notification.body, '打开 DSH Remote 查看待处理请求。')
  assert.doesNotMatch(JSON.stringify(rows), /secret-session|secret approval|secret question/)
})
