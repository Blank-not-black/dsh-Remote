'use strict'
// DSH desktop restarts on a new random loopback port. The plugin asks a live gateway
// to repoint its upstream instead of restarting it, so the relay control channel and
// the public path stay connected. This test proves the in-place switch and its guards.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs'), http = require('node:http'), net = require('node:net'), os = require('node:os'), path = require('node:path')

const ROOT = path.join(__dirname, '..'), GATEWAY = path.join(ROOT, 'gateway.js'), TOKEN = 'upstream-hot-swap-token'

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)) })
  })
}
function fakeUpstream(name, { sessionList, health } = {}) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.url === '/' && health?.(res)) return
      if (req.url === '/api/session/list' && sessionList) {
        const reply = sessionList(req, res)
        if (!reply) return
        res.writeHead(reply.status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(reply.body))
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ name, url: req.url }))
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}
async function until(check, message, timeout = 12000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value } catch (error) { last = error }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw Error(message + (last ? ': ' + last.message : ''))
}

test('hot swap advances from health to authentication and realtime without waiting for fallback', { timeout: 45000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-upstream-swap-'))
  let holdOldHealth = false, staleHealthResponse
  let holdList = false, stalledListCount = 0, cancelledListCount = 0
  const stages = []
  const first = await fakeUpstream('A', { health(res) {
    if (!holdOldHealth) return false
    staleHealthResponse = res
    return true
  } })
  const second = await fakeUpstream('B', {
    health() { stages.push('health'); return false },
    sessionList(req, res) {
      if (req.headers.cookie !== 'dsh=test-session') {
        stages.push('cookie-rejected')
        return { status: 401, body: { error: 'unauthorized' } }
      }
      if (holdList) {
        stalledListCount++
        res.once('close', () => { if (!res.writableEnded) cancelledListCount++ })
        return
      }
      stages.push('modern')
      return { status: 200, body: { result: { ok: true, value: { items: [] } } } }
    },
  })
  const sockets = new Set()
  second.server.on('upgrade', (req, socket) => {
    stages.push(req.url)
    if (req.url !== '/api/remote.mux' || req.headers.cookie !== 'dsh=test-session') return socket.destroy()
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.on('error', () => socket.destroy())
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    socket.resume()
  })
  const port = await freePort()
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/proxy|^DSH_|^TOKEN(?:_FILE)?$|^HOST$|^PORT$/i.test(key)) delete env[key]
  Object.assign(env, {
    HOME: home, USERPROFILE: home, DSH_HOME: home, TOKEN, PORT: String(port), HOST: '127.0.0.1',
    DSH_REMOTE_FS_ROOT: home, DSH_REMOTE_DSH_COOKIE_FILE: path.join(home, 'dsh-upstream.cookie'),
    DSH_REMOTE_DSH_LAUNCH_FILE: path.join(home,'launch.json'),
    DSH_REMOTE_UPSTREAM_API_RECHECK_MS: '60000', GATEWAY_UPSTREAM_TIMEOUT_MS: '3000',
    DSH_UPSTREAM: 'http://127.0.0.1:' + first.port, DSH_REMOTE_AUTOSTART: '0',
    UPDATE_CHECK_URL: 'http://127.0.0.1:1/update', NO_PROXY: '*',
  })
  const child = spawn(process.execPath, [GATEWAY], { env, stdio: ['ignore', 'ignore', 'ignore'] })
  t.after(() => {
    try { child.kill() } catch {}
    for (const socket of sockets) socket.destroy()
    first.server.closeAllConnections(); second.server.closeAllConnections()
    first.server.close(); second.server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${port}`
  const headers = { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }
  const health = await until(async () => {
    const res = await fetch(base + '/health')
    const body = await res.json().catch(() => ({}))
    return body.ok && body.version ? body : null
  }, 'gateway did not start')
  assert.equal(health.upstream, 'http://127.0.0.1:' + first.port)

  const unauthorized = await fetch(base + '/admin/api/upstream', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'http://127.0.0.1:' + second.port }),
  })
  assert.equal(unauthorized.status, 401)
  for (const url of ['http://example.com/remote', 'file:///tmp/x', 'not a url']) {
    const rejected = await fetch(base + '/admin/api/upstream', { method: 'POST', headers, body: JSON.stringify({ url }) })
    assert.equal(rejected.status, 400, url)
  }

  const chat = offset => fetch(base+'/fs/upload?chatSessionId=dup&fileName=one.txt&uploadId='+'4'.repeat(32)+'&size=2&offset='+offset,
    {method:'POST',headers:{...headers,'content-type':'application/octet-stream'},body:'x'})
  assert.equal((await chat(0)).status,200)
  const scope = await (await fetch(base+'/api/operations?scope=1',{headers})).json()
  const profileScope = async (port,profile) => {
    fs.writeFileSync(env.DSH_REMOTE_DSH_LAUNCH_FILE, JSON.stringify({
      version:1, profile, executable:process.execPath, args:[GATEWAY], cwd:home, env:{DSH_HOME:home},
      upstream:'http://127.0.0.1:'+port
    }))
    return (await fetch(base+'/api/operations?scope=1',{headers})).json()
  }
  const owned = await profileScope(first.port,'web')
  assert.notEqual(owned.receiptScope,scope.receiptScope)
  fs.unlinkSync(env.DSH_REMOTE_DSH_LAUNCH_FILE)
  holdOldHealth = true
  const oldProbe = fetch(base + '/health?probe=fresh').then(res => res.json())
  oldProbe.catch(() => {})
  await until(() => staleHealthResponse, 'the old health probe did not start')

  const swapped = await (await fetch(base + '/admin/api/upstream', {
    method: 'POST', headers, body: JSON.stringify({ url: 'http://127.0.0.1:' + second.port }),
  })).json()
  assert.deepEqual(swapped, { ok: true, upstream: 'http://127.0.0.1:' + second.port })
  assert.equal((await chat(1)).status,409)
  const oldReceipt = await fetch(base+'/api/operations?id=fixture-id-012345&expectedReceiptScope='+scope.receiptScope,{headers})
  assert.equal(oldReceipt.status,409)
  const lateAnswer = await fetch(base+'/api/respond?expectedEpoch='+scope.epoch,{method:'POST',headers,body:'{}'})
  assert.equal(lateAnswer.status,409)
  const same = await profileScope(second.port,'web')
  assert.equal(same.receiptScope,owned.receiptScope)
  assert.notEqual(same.epoch,owned.epoch)
  assert.notEqual((await profileScope(second.port,'other')).receiptScope,owned.receiptScope)
  fs.unlinkSync(env.DSH_REMOTE_DSH_LAUNCH_FILE)

  // The plugin can write the new DSH cookie after the gateway attempts its first probe.
  await until(() => stages.includes('cookie-rejected'), 'the new upstream did not reject the pre-cookie probe')
  assert.deepEqual(stages.slice(0, 2), ['health', 'cookie-rejected'])
  const beforeCookie = await (await fetch(base + '/health?probe=live')).json()
  assert.equal(beforeCookie.upstreamStatus, 200, 'the new health check must finish while the old origin is stalled')
  staleHealthResponse.writeHead(503).end()
  const stale = await oldProbe
  assert.equal(stale.upstreamStatus, 200, 'a late old-origin failure must not replace new health')

  const cookieFile = env.DSH_REMOTE_DSH_COOKIE_FILE
  fs.writeFileSync(cookieFile + '.tmp', 'dsh=test-session')
  fs.renameSync(cookieFile + '.tmp', cookieFile)
  await until(async () => {
    const res = await fetch(base + '/diagnostics', { headers })
    const state = await res.json()
    return state.upstream?.apiFlavor === 'modern' && state.events?.mux.connected && state.events?.host.connected
  }, 'the cookie update did not bring up the modern realtime stream', 7000)
  assert.deepEqual(stages.filter(stage => stage.startsWith('/api/')), ['/api/remote.mux'])

  const proxied = await until(async () => {
    const res = await fetch(base + '/api/dsh-context/detail', { method: 'POST', headers, body: '{}' })
    const body = await res.json().catch(() => null)
    return body?.name === 'B' ? body : null
  }, 'proxy did not reach the new upstream')
  assert.equal(proxied.url, '/api/dsh-context/detail')
  const after = await (await fetch(base + '/health')).json()
  assert.equal(after.pid, health.pid)
  assert.equal(after.upstream, 'http://127.0.0.1:' + second.port)

  holdList = true
  const rpc = { method: 'POST', headers, body: JSON.stringify({ type: 'client-request', rpcId: 'read-test', method: 'session.list', payload: {} }) }
  const timedOut = await fetch(base + '/api/session.list', rpc)
  assert.equal(timedOut.status, 504)
  assert.equal((await timedOut.json()).error, 'upstream-timeout')
  await until(() => cancelledListCount === 1, 'the timed out read remained active upstream')

  const controller = new AbortController()
  const abandoned = fetch(base + '/api/session.list', { ...rpc, signal: controller.signal }).catch(error => error)
  await until(() => stalledListCount === 2, 'the cancellable read did not reach DSH')
  controller.abort()
  assert.equal((await abandoned).name, 'AbortError')
  await until(() => cancelledListCount === 2, 'an abandoned read kept running upstream', 1800)
})
