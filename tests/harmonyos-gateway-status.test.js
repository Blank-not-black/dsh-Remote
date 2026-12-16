'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')
const service = read('services/GatewayStatus.ets').replace(/\bexport /g, '')
const component = read('components/ConnectionStatusPage.ets')
const methods = component.slice(component.indexOf('  aboutToAppear()'), component.indexOf('  private async copy('))
// 连接状态页的探测现在按弱网档位取超时；纯策略模块同步展开进探针作用域。
const networkPolicy = read('services/NetworkPolicy.ets').replace(/\bexport /g, '')
const { verifiedGateway, readGatewayStatus, connectionSummary, Probe } = Function('return ' + stripTypeScriptTypes(`(function () {
  ${service}
  ${networkPolicy}
  class GatewayError extends Error {}
  function Gateway(connection) { return connection.reader }
  class Probe { ${methods} }
  return { verifiedGateway, readGatewayStatus, connectionSummary, Probe };
})()`))()

test('HarmonyOS gateway status separates cold, failed and degraded upstreams from device connectivity', () => {
  const gateway = { ok: true, service: 'dsh-remote', version: '1.2.3-rc.5' }
  assert.equal(verifiedGateway({ ok: true, version: '0.1.0', pid: 17, upstream: 'http://localhost:1' }), true)
  assert.equal(verifiedGateway({ ...gateway, service: 'different-service' }), false)
  assert.equal(readGatewayStatus({ ...gateway, upstreamCheckedAt: 0, upstreamChecking: true,
    upstreamOk: false, upstreamReachable: false }).upstream, 'probing')
  assert.equal(readGatewayStatus({ ...gateway, upstreamCheckedAt: 0 }).upstream, 'unknown')
  assert.deepEqual(readGatewayStatus({ ...gateway, upstreamCheckedAt: 50, upstreamStatus: 503,
    upstreamReachable: true, upstreamOk: false, events: { mux: { connected: true } } }), {
    gateway: 'online', upstream: 'degraded', mux: 'online', host: 'unknown', version: '1.2.3-rc.5', upstreamHttp: 503,
  })
  assert.equal(readGatewayStatus({ ...gateway, upstreamReachable: false, upstreamOk: false }).upstream, 'unreachable')
  assert.equal(readGatewayStatus({ ...gateway, upstreamOk: false }).upstream, 'unknown')
})

test('HarmonyOS copies an allowlisted connection summary with neither origin, credentials, nor raw error text', () => {
  const status = readGatewayStatus({
    ok: true, service: 'dsh-remote', version: '0.9.1', pid: 11171,
    upstream: 'https://private.example.invalid', upstreamError: 'very-private credential',
    upstreamProbe: '/private/path', upstreamStatus: 403, upstreamReachable: true,
    events: { mux: { connected: false, lastError: 'diagnostic contains a secret' } },
  })
  const summary = connectionSummary(status, 'accepted', 'poll', 'socket', true)
  assert.match(summary, /加密中转/)
  assert.match(summary, /HTTP 403/)
  assert.match(summary, /应用 mux 长轮询 · host WebSocket/)
  assert.doesNotMatch(summary, /example|private|11171|credential|secret/)
})

test('HarmonyOS diagnostics verify the public gateway response before using credentials, and closing cancels a late probe', async () => {
  let authCalls = 0, closed = 0, finish
  const probe = new Probe()
  Object.assign(probe, { open: true, connection: { token: 'test-token', reader: {
    connectionStatus: () => new Promise(resolve => { finish = resolve }),
    connectionCredential: async () => { authCalls++; return 'accepted' },
    close() { closed++ },
  } } })
  const wrong = probe.probe()
  finish({ gateway: 'unexpected' })
  await wrong
  assert.equal(authCalls, 0)
  const cancelled = probe.probe()
  probe.aboutToDisappear()
  finish({ gateway: 'online' })
  await cancelled
  assert.equal(authCalls, 0)
  assert.ok(closed >= 2)
  probe.open = true
  probe.probing = false
  probe.connection.token = ''
  const tokenless = probe.probe()
  finish({ gateway: 'online' })
  await tokenless
  assert.equal(authCalls, 0)
})

test('HarmonyOS parses a fresh probe from the actual gateway and local credential checks stay separate', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  const response = await fetch(stack.base + '/health?probe=fresh')
  assert.equal(response.status, 200)
  const status = readGatewayStatus(await response.json())
  assert.equal(status.gateway, 'online')
  assert.equal(status.upstream, 'ready')
  assert.equal(status.mux, 'online')
  assert.equal((await fetch(stack.base + '/api/host-state-access')).status, 401)
  const access = await fetch(stack.base + '/api/host-state-access', { headers: { authorization: 'Bearer ' + stack.token } })
  assert.deepEqual(await access.json(), { writable: true })
})
