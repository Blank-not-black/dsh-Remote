'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
const { QuickTunnel } = require('../relay/cloudflare.cjs')

test('Quick Tunnel only accepts local owner commands, separates pairing and expires HTTP + WS credentials', async t => {
  // Simulate only the cloudflared child. Use the actual gateway listeners, QR path and upstream.
  const stack = await createRealisticStack({
    gatewayNodeArgs: ['--require', path.join(__dirname, 'fixtures/quick-tunnel.cjs')],
    gatewayEnvironment: dir => ({ DSH_REMOTE_CLOUDFLARED: path.join(dir, 'cloudflared-test') })
  })
  t.after(() => stack.stop())
  const { base, token, tmpRoot } = stack
  const headers = { authorization: 'Bearer ' + token, 'x-dsh-remote-client': 'admin', 'content-type': 'application/json' }
  const call = (action, extra = {}, confirm = true) => fetch(base + '/admin/api/cloudflare',
    { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify({ action, confirm }) })
  const status = async () => (await (await fetch(base + '/admin/api/state', { headers })).json()).cloudflare
  assert.equal((await status()).phase, 'off')
  for (const extra of [{ origin: 'https://other.invalid' }, { 'x-forwarded-for': '127.0.0.1' }, { authorization: 'Bearer wrong' }])
    assert.equal((await call('start', extra)).status, 403)
  assert.equal((await call('start', {}, false)).status, 400)
  assert.equal((await call('pair')).status, 409)
  async function start() {
    assert.equal((await call('start')).status, 200)
    for (let i = 0; i < 50 && (await status()).phase !== 'registered'; i++) await delay(20)
    const result = await status()
    assert.equal(result.phase, 'registered')
    assert.equal(result.url, 'https://test-only.trycloudflare.com')
    assert.equal(result.reached, false)
    assert.equal(result.token, undefined)
    return fs.readFileSync(path.join(tmpRoot, 'fake-origin'), 'utf8')
  }
  const origin = await start()
  const pair = await (await call('pair')).json()
  assert.equal(pair.url, 'https://test-only.trycloudflare.com')
  assert.notEqual(pair.token, token)
  assert.equal((await call('start')).status, 200)
  assert.deepEqual(await (await call('pair')).json(), pair)
  const auth = { authorization: 'Bearer ' + pair.token }, route = '/api/events.poll?kind=host&check=1&wait=0'
  const health = await (await fetch(origin + '/health')).json()
  assert.equal(health.service, 'dsh-remote')
  assert.equal(health.upstream, undefined)
  for (const url of ['/admin/api/state', '/admin', '/api/lan-pair', '/relay/pair', '/remote/api/cua-preview'])
    assert.equal((await fetch(origin + url, { headers: auth })).status, 404)
  assert.equal((await fetch(origin + route, { headers })).status, 401)
  assert.equal((await fetch(base + route, { headers: auth })).status, 401)
  const mobile = { ...auth, origin: 'https://localhost' }
  const preflight = await fetch(origin + route, { method: 'OPTIONS', headers: { origin: mobile.origin } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), mobile.origin)
  const poll = await fetch(origin + route, { headers: mobile })
  assert.equal(poll.headers.get('access-control-allow-origin'), mobile.origin)
  assert.equal((await poll.json()).check, true)
  assert.equal((await status()).reached, true)
  const ticket = await (await fetch(origin + '/api/ws-ticket', { headers: auth })).json()
  assert.ok(ticket.ticket)
  if (typeof WebSocket === 'function') {
    const url = origin.replace('http:', 'ws:') + '/api/events.host?ticket=' + ticket.ticket
    const ws = new WebSocket(url)
    await once(ws, 'open', { signal: AbortSignal.timeout(3000) })
    const closed = once(ws, 'close', { signal: AbortSignal.timeout(3000) })
    assert.equal((await call('stop')).status, 200)
    await closed
  } else await call('stop')
  assert.equal((await status()).phase, 'off')
  assert.equal((await call('pair')).status, 409)
  await assert.rejects(fetch(origin + '/health'))
  const next = await start()
  assert.equal((await fetch(next + route, { headers: auth })).status, 401)
  await call('stop')
  assert.ok(!stack.logs().includes(pair.token))
})

test('stopping a pending Quick Tunnel prevents delayed launch', async () => {
  let finish, launches = 0
  const pending = new Promise(resolve => { finish = resolve })
  const tunnel = new QuickTunnel({ prepare: () => pending, launch: () => { launches++ }, revoke() {} })
  tunnel.start()
  tunnel.stop()
  finish('ignored')
  await delay(30)
  assert.equal(launches, 0)
  assert.equal(tunnel.status().phase, 'off')
})

test('encrypted quick tunnel uses no public HTTP API or plain QR and rotates identity', async t => {
  const stack = await createRealisticStack({
    gatewayNodeArgs:['--require',path.join(__dirname,'fixtures/quick-tunnel.cjs')],
    gatewayEnvironment:dir=>({DSH_REMOTE_CLOUDFLARED:path.join(dir,'cloudflared-test')})
  })
  t.after(() => stack.stop())
  const call = async action => fetch(stack.base + '/admin/api/cloudflare', { method:'POST',
    headers: { authorization:'Bearer '+stack.token, 'x-dsh-remote-client':'admin' },
    body:JSON.stringify({ action, confirm:true }) })
  let fingerprint
  for (let n=0;n<2;n++) {
    assert.equal((await call('start-secure')).status,200)
    for (let i=0;i<80;i++) {
      const response=await call('pair')
      if (response.status === 200) {
        const result=await response.json()
        assert.equal(result.token,undefined)
        assert.notEqual(result.pairing.fingerprint,fingerprint)
        fingerprint=result.pairing.fingerprint
        break
      }
      assert.ok(i<79)
      await delay(25)
    }
    const origin=fs.readFileSync(path.join(stack.tmpRoot,'fake-origin'),'utf8')
    assert.equal((await fetch(origin+'/api/events.poll')).status,404)
    assert.equal((await call('start')).status,409)
    await call('stop')
  }
})
