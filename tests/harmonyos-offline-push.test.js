'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

const firstKey = 'isolated_device_first_credential'
const secondKey = 'isolated_device_second_credential'
const projectId = '1234567890'

function call(stack, key, route, method = 'GET', body, headers = {}) {
  return fetch(stack.base + route, { method,
    headers: { ...headers, 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) })
}

async function delivered(log, count) {
  for (let i = 0; i < 80; i++) {
    const rows = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : []
    if (rows.length >= count) return rows
    await wait(35)
  }
  assert.fail('Expected ' + count + ' push requests')
}

test('HarmonyOS offline push keeps shared-token and disabled gateway behavior opt-in', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  const route = '/api/harmony-push'
  assert.equal((await call(stack, null, route + '?token=' + stack.token)).status, 401)
  assert.deepEqual(await (await call(stack, stack.token, route)).json(), { configured: false, expiresAt: 0 })
  assert.equal((await call(stack, stack.token, route, 'PUT', { token: 'never-register-with-a-shared-key' })).status, 409)
  assert.equal((await call(stack, stack.token, route, 'PUT', { token: 'valid' }, { origin: 'https://untrusted.invalid' })).status, 403)
})

test('device registration persists, delivers only generic signed events and stops on removal or credential revocation', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-push-fixture-'))
  const log = path.join(temp, 'delivery.jsonl')
  const preload = path.join(temp, 'mock-provider.cjs')
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  fs.writeFileSync(preload, `
    const fs = require('node:fs')
    const fetch = globalThis.fetch
    globalThis.fetch = async (input, options) => {
      if (typeof input !== 'string' || !input.startsWith('https://push-api.cloud.huawei.com/')) return fetch(input, options)
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ input, method: options.method, headers: options.headers,
        payload: JSON.parse(options.body) }) + '\\n')
      return new Response(JSON.stringify({ code: '80000000' }), { status: 200 })
    }
  `)
  let configFile
  let registryFile
  let stack
  t.after(async () => {
    try { await stack?.stop() } finally { fs.rmSync(temp, { recursive: true, force: true }) }
  })
  stack = await createRealisticStack({ gatewayNodeArgs: ['--require', preload], gatewayEnvironment(root) {
    const deviceKeys = path.join(root, 'push-device-keys.json')
    configFile = path.join(root, 'push-config.json')
    registryFile = path.join(deviceKeys + '.harmony-push', 'devices.json')
    fs.writeFileSync(deviceKeys, JSON.stringify({ enabled: true, keys: [
      { id: 'first', token: firstKey }, { id: 'second', token: secondKey },
    ] }), { mode: 0o600 })
    fs.writeFileSync(configFile, JSON.stringify({ projectId, key_id: 'test-key', sub_account: 'test-issuer',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), category: 'MARKETING', testMessage: true }),
    { mode: 0o600 })
    return { DSH_REMOTE_DEVICE_KEYS: deviceKeys, DSH_REMOTE_HARMONY_PUSH_CONFIG: configFile }
  } })
  const route = '/api/harmony-push'
  assert.equal((await call(stack, stack.token, route)).status, 401)
  assert.equal((await call(stack, firstKey, route, 'PUT', { token: 'invalid\ninput' })).status, 400)
  const put = (key, token) => call(stack, key, route, 'PUT', { token })
  const first = await (await put(firstKey, 'device_push_token_1')).json()
  assert.equal(first.configured, true)
  assert.ok(first.expiresAt > Date.now())
  assert.deepEqual(Object.keys(first).sort(), ['configured', 'expiresAt'])
  assert.deepEqual(await (await call(stack, secondKey, route)).json(), { configured: true, expiresAt: 0 })
  for (const file of [configFile, registryFile]) {
    assert.equal((await call(stack, firstKey, '/fs/file?path=' + encodeURIComponent(file))).status, 403)
  }
  await stack.restartGateway()
  assert.deepEqual(await (await call(stack, firstKey, route)).json(), first)
  const renewal = await call(stack, firstKey, route, 'PUT', {
    token: 'device_push_token_1', renewFrom: first.expiresAt,
  })
  assert.equal(renewal.status, 200)
  const renewed = await renewal.json()
  assert.ok(renewed.expiresAt > first.expiresAt)

  const announce = (id, options = {}) => stack.dsh.broadcast('mux', { type: 'approval/requested', approvalId: id,
    sessionId: 'private-session', reason: 'not for Huawei', arguments: 'private command', ...options }, 'event-' + id)
  announce('replayed', { replay: true })
  announce('approval1')
  let rows = await delivered(log, 1)
  const { input, method, headers, payload } = rows[0]
  assert.equal(input, 'https://push-api.cloud.huawei.com/v3/' + projectId + '/messages:send')
  assert.equal(method, 'POST')
  assert.equal(headers['push-type'], '0')
  const [header, claims, signature] = headers.authorization.slice(7).split('.')
  const decode = text => JSON.parse(Buffer.from(text, 'base64url'))
  assert.deepEqual(decode(header), { alg: 'PS256', kid: 'test-key', typ: 'JWT' })
  const jwt = decode(claims)
  assert.equal(jwt.aud, 'https://oauth-login.cloud.huawei.com/oauth2/v3/token')
  assert.equal(jwt.iss, 'test-issuer')
  assert.equal(jwt.exp - jwt.iat, 3600)
  assert.ok(crypto.verify('sha256', Buffer.from(header + '.' + claims), {
    key: publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32,
  }, Buffer.from(signature, 'base64url')))
  assert.deepEqual(payload.target, { token: ['device_push_token_1'] })
  assert.deepEqual(payload.pushOptions, { ttl: 120, testMessage: true })
  assert.deepEqual(payload.payload.notification.clickAction, { actionType: 0 })
  assert.equal(payload.payload.notification.foregroundShow, false)
  assert.equal(payload.payload.notification.title, 'DSH Remote 有待审批请求')
  assert.match(payload.payload.notification.appMessageId, /^[a-f0-9]{64}$/)
  assert.equal(payload.payload.notification.appMessageId, crypto.createHash('sha256').update(JSON.stringify([
    firstKey, JSON.stringify(['private-session', 'approval:approval1', 'event-approval1']),
  ])).digest('hex'))
  assert.doesNotMatch(JSON.stringify(payload), /private-session|private command|not for Huawei|isolated_device|event-approval1/)

  announce('approval1')
  stack.dsh.broadcast('mux', { type: 'question/requested', sessionId: 'secret-session',
    questions: [{ id: 'q1', question: 'secret prompt' }] }, 'question-event')
  rows = await delivered(log, 2)
  assert.equal(rows[1].payload.payload.notification.title, 'DSH Remote 有待回答请求')

  assert.equal((await call(stack, firstKey, route, 'DELETE')).status, 200)
  const lateRenewal = await call(stack, firstKey, route, 'PUT', {
    token: 'device_push_token_1', renewFrom: renewed.expiresAt,
  })
  assert.equal(lateRenewal.status, 200)
  assert.deepEqual(await lateRenewal.json(), { configured: true, expiresAt: 0 })
  assert.equal((await put(secondKey, 'device_push_token_2')).status, 200)
  announce('after-direct-removal')
  rows = await delivered(log, 3)
  assert.deepEqual(rows[2].payload.target.token, ['device_push_token_2'])

  assert.equal((await call(stack, stack.token, '/admin/api/device-keys/revoke', 'POST', { id: 'second' })).status, 200)
  assert.equal((await call(stack, secondKey, route)).status, 401)
  assert.equal((await put(firstKey, 'device_push_token_3')).status, 200)
  announce('after-key-revocation')
  rows = await delivered(log, 4)
  assert.deepEqual(rows[3].payload.target.token, ['device_push_token_3'])
  assert.equal(rows.length, 4)
  assert.doesNotMatch(stack.logs(), /device_push_token|test-issuer|not for Huawei|private-session|BEGIN PRIVATE KEY/)
})
