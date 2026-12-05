'use strict'

const assert = require('node:assert/strict')
const { generateKeyPairSync } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')

const FIXTURE_ROUTE = '/api/remote-harmony-push-fixture'
const PUSH_ROUTE = '/api/harmony-push'
const APPROVAL_REASON = 'private approval fixture text'
const QUESTION_BODY = 'private question fixture text'
const PUSH_TOKEN = 'installed_dsh_mock_push_token'

function prepareInstalledHarmonyPush(home) {
  const pluginPath = path.join(home, 'harmony-push-fixture.mjs')
  const mockProvider = path.join(home, 'harmony-push-provider.cjs')
  const configPath = path.join(home, 'harmony-push-config.json')
  const journal = path.join(home, 'harmony-push-journal.jsonl')
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  fs.writeFileSync(configPath, JSON.stringify({
    projectId: '1234567890', key_id: 'fixture-key', sub_account: 'fixture-issuer',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    category: 'WORK', testMessage: true,
  }), { mode: 0o600 })
  fs.writeFileSync(mockProvider, `
const fs = require('node:fs')
const journal = ${JSON.stringify(journal)}
const fallback = globalThis.fetch
globalThis.fetch = (url, options) => {
  if (!String(url).startsWith('https://push-api.cloud.huawei.com/')) return fallback(url, options)
  fs.appendFileSync(journal, options.body + '\\n')
  return Promise.resolve(Response.json({ code: '80000000' }))
}
`)
  fs.writeFileSync(pluginPath, `
export const name = 'harmony-push-fixture'
export const inject = ['connection', 'agents', 'approval', 'userQuestions']
export function apply(ctx) {
  ctx.connection.fetch.register({
    path: ${JSON.stringify(FIXTURE_ROUTE)}, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const { sessionId, kind } = await request.json()
      const agent = ctx.agents.get(sessionId)
      if (!agent) return new Response('Fixture agent unavailable', { status: 404 })
      const signal = AbortSignal.timeout(8000)
      if (kind === 'question') {
        return Response.json(await ctx.userQuestions.ask({
          agent, signal, questions: [{ id: 'fixture-choice', question: ${JSON.stringify(QUESTION_BODY)},
            options: [{ label: 'continue' }, { label: 'stop' }] }],
        }))
      }
      if (kind !== 'approval') return new Response('Unknown fixture kind', { status: 400 })
      agent.session.append('turn/start', { turn: 0 })
      try {
        return Response.json({ outcome: await ctx.approval.request({
          agent, signal, toolName: 'fixture.unexecutable', reason: ${JSON.stringify(APPROVAL_REASON)},
        }) })
      } finally {
        agent.session.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
      }
    },
  })
}
`)
  return {
    plugin: { id: 'harmony-push-fixture', name: pluginPath.replace(/\\/g, '/') },
    args: ['--require', mockProvider],
    env: { DSH_REMOTE_HARMONY_PUSH_CONFIG: configPath, DSH_REMOTE_DEVICE_KEYS: path.join(home, 'harmony-device-keys.json') },
    delivered: () => fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [],
  }
}

async function verifyInstalledHarmonyPush({ fixture, base, url, cookie, adminToken, sessionId }) {
  function api(route, key, method = 'GET', body) {
    return fetch(base + route, { method, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(4000) })
  }
  const admin = (action, body) => api('/admin/api/device-keys/' + action, adminToken, 'POST', body)
  const registerDevice = async note => {
    const result = await admin('create', { note })
    assert.equal(result.status, 201)
    const { entry } = await result.json()
    assert.ok(entry?.id && entry?.token)
    return entry
  }
  assert.equal((await admin('mode', { enabled: true })).status, 200)
  const device = await registerDevice('installed push recipient')
  const registration = await api(PUSH_ROUTE, device.token, 'PUT', { token: PUSH_TOKEN })
  assert.equal(registration.status, 200)
  assert.ok((await registration.json()).expiresAt > Date.now())

  let since = 0
  async function respond(kind, token, value, expectedResult) {
    const pending = fetch(new URL(FIXTURE_ROUTE, url), { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, kind }), signal: AbortSignal.timeout(10000) })
    const [actual] = await Promise.all([pending.then(async response => {
      const text = await response.text()
      assert.equal(response.status, 200, text)
      return JSON.parse(text)
    }), (async () => {
      const deadline = Date.now() + 6000
      while (Date.now() < deadline) {
        const response = await api('/api/events.poll?kind=mux&since=' + since, token)
        assert.equal(response.status, 200)
        const poll = await response.json()
        since = poll.latestSeq
        const row = poll.events.find(({ event }) => event.payload?.type === kind + '/requested' && event.payload.sessionId === sessionId)
        if (row) {
          const { payload } = row.event
          if (kind === 'approval') assert.equal(payload.reason, APPROVAL_REASON)
          else assert.equal(payload.questions[0]?.question, QUESTION_BODY)
          const receipt = await api('/api/respond', token, 'POST', {
            type: 'client-response', rpcId: row.event.rpcId, result: { ok: true, value },
          })
          assert.equal(receipt.status, 200)
          assert.deepEqual(await receipt.json(), { accepted: true })
          return
        }
        await pause(40)
      }
      assert.fail('Real DSH did not forward the ' + kind)
    })()])
    assert.deepEqual(actual, expectedResult)
  }

  const outcome = { outcome: 'rejected' }
  await respond('approval', device.token, outcome, outcome)
  const answer = { answers: [{ id: 'fixture-choice', selected: ['stop'] }] }
  await respond('question', device.token, { answer }, answer)
  const deliveries = fixture.delivered()
  assert.deepEqual(deliveries.map(row => [row.target.token, row.payload.notification.title, row.payload.notification.body]), [
    [[PUSH_TOKEN], 'DSH Remote 有待审批请求', '打开 DSH Remote 查看待处理请求。'],
    [[PUSH_TOKEN], 'DSH Remote 有待回答请求', '打开 DSH Remote 查看待处理请求。'],
  ])
  const serialized = JSON.stringify(deliveries)
  for (const hidden of [sessionId, APPROVAL_REASON, QUESTION_BODY]) assert.ok(!serialized.includes(hidden))
  assert.equal((await admin('revoke', { id: device.id })).status, 200)
  assert.equal((await api(PUSH_ROUTE, device.token)).status, 401)
  const observer = await registerDevice('installed push observer')
  await respond('question', observer.token, { answer }, answer)
  assert.deepEqual(fixture.delivered(), deliveries, 'a question after credential revocation must not be pushed')
}

module.exports = { prepareInstalledHarmonyPush, verifyInstalledHarmonyPush }
