'use strict'
// Remote UI v1 网关接线的隔离集成测试: 真实网关子进程 + 本进程回环假上游。
// 不触碰真实 ~/.dsh-remote、用户凭据或任何外部服务。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), http = require('node:http'), vm = require('node:vm')
const { once } = require('node:events'), { spawn } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const EXTENSION_ROUTES = [
  { path: '/remote/api/extensions/list', method: 'GET' },
  { path: '/remote/api/extensions/manifest', method: 'GET' },
  { path: '/remote/api/extensions/render', method: 'POST' },
  { path: '/remote/api/extensions/action', method: 'POST' },
  { path: '/remote/api/extensions/close', method: 'POST' },
  { path: '/remote/api/extensions/events', method: 'GET' },
  { path: '/remote/api/extensions/status', method: 'GET' },
  { path: '/remote/api/extensions/resource', method: 'GET' },
]
const EXTENSION_PATHS = EXTENSION_ROUTES.map(route => route.path)

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function startFakeUpstream() {
  const requests = []
  let handler = null
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const url = req.url || '/'
      const record = { method: req.method, url, headers: { ...req.headers }, body: Buffer.concat(chunks).toString('utf8') }
      // Gateway background probes/collectors hit /, /api/session*. only /remote/*
      // (plus the /api/echo control request) are test data-plane calls.
      const tracked = url.startsWith('/remote/') || url === '/api/echo'
      if (tracked) requests.push(record)
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)) }
      try {
        if (tracked && handler) return handler(req, res, record)
        if (tracked) {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ ok: true, method: req.method, url }))
          return
        }
        // Gateway internal upstream probes and event collectors: keep them
        // quiet and distinct from the extension data plane under test.
        if (url === '/' || url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return }
        // Keep protocol detection undecided (legacy forwarding) and refuse live
        // collectors; neither belongs to the extension data plane under test.
        json(404, { error: 'not-found' })
      } catch (error) {
        try { res.writeHead(500); res.end(String(error?.message || error)) } catch {}
      }
    })
  })
  server.on('clientError', (_error, socket) => { try { socket.destroy() } catch {} })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    requests,
    setHandler(fn) { handler = fn },
    async close() {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

function rawRequest(baseUrl, { method = 'GET', path: target = '/', headers = {}, body } = {}) {
  const targetUrl = new URL(baseUrl)
  const outgoing = { ...headers }
  if (body !== undefined) {
    if (!Object.keys(outgoing).some(key => key.toLowerCase() === 'content-length')) outgoing['content-length'] = String(Buffer.byteLength(body))
    if (!Object.keys(outgoing).some(key => key.toLowerCase() === 'content-type')) outgoing['content-type'] = 'application/json'
  }
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const req = http.request({ hostname: targetUrl.hostname, port: targetUrl.port, method, path: target, headers: outgoing, agent: false }, res => {
      const chunks = []
      let firstDataMs = null
      res.on('data', chunk => {
        if (firstDataMs === null) firstDataMs = Date.now() - started
        chunks.push(chunk)
      })
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
        firstDataMs,
        totalMs: Date.now() - started,
      }))
    })
    req.setTimeout(15000, () => req.destroy(new Error('test client timeout')))
    req.on('error', reject)
    req.end(body)
  })
}

async function startStack(t, extraEnv = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-ext-gateway-'))
  const children = []
  const upstream = await startFakeUpstream()
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const master = 'extensions-master-test-token'
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/proxy|api[_-]?key|secret/i.test(key) || /^(TOKEN|TOKEN_FILE|DSH_|GATEWAY_|UPDATE_|TEST_)/.test(key)) delete env[key]
  Object.assign(env, {
    HOME: home, USERPROFILE: home, DSH_HOME: path.join(home, '.dsh'), DSH_REMOTE_FS_ROOT: home,
    DSH_REMOTE_DSH_COOKIE_FILE: path.join(home, 'cookie'), DSH_REMOTE_TOKEN: master, TOKEN: master,
    HOST: '127.0.0.1', PORT: String(port), DSH_UPSTREAM: 'http://127.0.0.1:' + upstream.port,
    DSH_REMOTE_GATEWAY: base, DSH_REMOTE_AUTOSTART: '0', DSH_REMOTE_DSH_CONTROL_MODE: 'disabled',
    DSH_REMOTE_ANNOUNCEMENTS_URL: '', UPDATE_CHECK_URL: 'http://127.0.0.1:1/update',
  }, extraEnv)
  fs.writeFileSync(env.DSH_REMOTE_DSH_COOKIE_FILE, 'bridge-test=session')
  const child = spawn(process.execPath, [path.join(ROOT, 'gateway.js')], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' })
  children.push(child)
  t.after(async () => {
    for (const item of children.reverse()) {
      if (item.exitCode === null && item.signalCode === null) {
        const exited = once(item, 'exit')
        item.kill()
        await exited
      }
    }
    await upstream.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  let ready = false
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) break
    try {
      if ((await fetch(base + '/health', { signal: AbortSignal.timeout(400) })).ok) { ready = true; break }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(ready, 'isolated gateway did not become ready')
  const call = (route, { token, method = 'GET', headers = {}, body } = {}) => rawRequest(base, {
    method, path: route, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body,
  })
  return { home, base, master, upstream, child, env, call }
}

async function createDevice(call, master, payload) {
  const response = await call('/admin/api/device-keys/create', { token: master, method: 'POST', body: JSON.stringify(payload) })
  assert.equal(response.status, 201, response.body)
  return JSON.parse(response.body).entry
}

async function enableDeviceKeys(call, master) {
  const response = await call('/admin/api/device-keys/mode', { token: master, method: 'POST', body: JSON.stringify({ enabled: true }) })
  assert.equal(response.status, 200, response.body)
}

const FORGED_EXT_HEADERS = {
  'X-DSH-Remote-Ext-Device': 'admin:admin',
  'X-Dsh-Remote-Ext-Readonly': '1',
  'X-Dsh-Remote-Ext-Client': 'admin',
  'X-Dsh-Remote-Ext-Scope': 'device:forged',
  'x-dsh-remote-ext-extra': 'forged',
}

function extensionHeaders(record) {
  return Object.keys(record.headers).filter(key => key.startsWith('x-dsh-remote-ext-')).sort()
}

test('gateway extension endpoints reject unauthenticated callers with CORS error responses and answer preflight without auth', { timeout: 30000 }, async t => {
  const stack = await startStack(t)
  const origin = 'https://localhost'
  for (const route of EXTENSION_ROUTES) {
    for (const token of [undefined, 'not-a-valid-token']) {
      const body = route.method === 'POST' ? JSON.stringify({ probe: 'unauthorized' }) : undefined
      const response = await stack.call(route.path + '?extensionId=probe', {
        token, method: route.method, headers: { origin, 'x-dsh-remote-ext-device': 'admin:admin' }, body,
      })
      assert.equal(response.status, 401, route.path + ' token=' + token)
      assert.match(response.headers['content-type'], /application\/json/)
      assert.deepEqual(JSON.parse(response.body), { error: 'unauthorized' }, route.path)
      assert.equal(response.headers['access-control-allow-origin'], origin, route.path)
      assert.match(response.headers['vary'] || '', /Origin/i)
    }
    const preflight = await rawRequest(stack.base, {
      method: 'OPTIONS', path: route.path,
      headers: { origin, 'access-control-request-method': route.method, 'access-control-request-headers': 'authorization, content-type' },
    })
    assert.equal(preflight.status, 204, route.path + ' preflight')
    assert.equal(preflight.body, '')
    assert.equal(preflight.headers['access-control-allow-origin'], origin)
    assert.match(preflight.headers['access-control-allow-methods'], /GET/)
    assert.match(preflight.headers['access-control-allow-methods'], /POST/)
    assert.match(preflight.headers['access-control-allow-methods'], /OPTIONS/)
    assert.match(preflight.headers['access-control-allow-headers'], /authorization/)
    assert.match(preflight.headers['access-control-allow-headers'], /content-type/)
  }
  assert.deepEqual(stack.upstream.requests, [], 'unauthorized/preflight requests must never reach upstream')
})

test('device keys reach only the exact extension routes; forged trust headers are stripped and gateway metadata injected', { timeout: 30000 }, async t => {
  const stack = await startStack(t)
  const { call, master, upstream } = stack
  const device = await createDevice(call, master, { note: 'ext-standard-device' })
  const readOnly = await createDevice(call, master, { note: 'ext-readonly-device', hostStateReadOnly: true })
  await enableDeviceKeys(call, master)

  // Every listed client route is reachable with a paired device key and keeps
  // its method, path, query and body while receiving gateway-verified metadata.
  const cases = [
    { path: '/remote/api/extensions/list?client=web', method: 'GET' },
    { path: '/remote/api/extensions/manifest?extensionId=example.monitor%3Apanel', method: 'GET' },
    { path: '/remote/api/extensions/status?extensionId=example.monitor%3Apanel&pageId=page-1&requestId=req-1', method: 'GET' },
    { path: '/remote/api/extensions/resource?extensionId=example.monitor%3Apanel&pageId=page-1&resourceId=res-1', method: 'GET' },
    { path: '/remote/api/extensions/events?extensionId=example.monitor%3Apanel&pageId=page-1&sinceRevision=4&wait=3', method: 'GET' },
    { path: '/remote/api/extensions/render?trace=1', method: 'POST', body: JSON.stringify({ extensionId: 'example.monitor:panel', entry: 'plugins', protocol: 1, capabilities: ['layout.basic'], context: { sessionId: null } }) },
    { path: '/remote/api/extensions/action', method: 'POST', body: JSON.stringify({ extensionId: 'example.monitor:panel', pageId: 'page-1', requestId: 'req-1', expectedRevision: 3, method: 'refresh', params: { sample: 'cpu' } }) },
  ]
  for (const item of cases) {
    const before = upstream.requests.length
    const response = await call(item.path, { token: device.token, method: item.method, headers: FORGED_EXT_HEADERS, body: item.body })
    assert.equal(response.status, 200, item.path + ' ' + response.body)
    assert.equal(response.headers['access-control-allow-origin'], '*')
    assert.equal(upstream.requests.length, before + 1, item.path)
    const record = upstream.requests.at(-1)
    assert.equal(record.method, item.method, item.path)
    assert.equal(record.url, item.path, 'method/path/query must be preserved')
    assert.equal(record.body, item.body || '', 'request body must be preserved')
    assert.equal(record.headers.authorization, 'Bearer ' + master, 'upstream trusts only the gateway master token')
    assert.deepEqual(extensionHeaders(record), ['x-dsh-remote-ext-device', 'x-dsh-remote-ext-readonly'], 'client-supplied extension headers must be removed')
    assert.equal(record.headers['x-dsh-remote-ext-device'], 'device:' + device.id)
    assert.equal(record.headers['x-dsh-remote-ext-readonly'], '0')
    assert.equal(JSON.parse(response.body).ok, true)
  }

  // Method mismatch is forwarded for an authenticated device; the plugin
  // runtime (fake upstream here) owns the 405 response.
  upstream.setHandler((req, res) => {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET' })
    res.end(JSON.stringify({ ok: false, code: 'method-not-allowed' }))
  })
  const wrongMethod = await call('/remote/api/extensions/list', { token: device.token, method: 'DELETE', headers: FORGED_EXT_HEADERS })
  assert.equal(wrongMethod.status, 405)
  assert.deepEqual(JSON.parse(wrongMethod.body), { ok: false, code: 'method-not-allowed' })
  assert.equal(upstream.requests.at(-1).headers['x-dsh-remote-ext-device'], 'device:' + device.id)
  assert.equal(upstream.requests.at(-1).headers.authorization, 'Bearer ' + master)
  upstream.setHandler(null)

  // Read-only device keys are forwarded with readonly=1; write permission is
  // enforced by the extension runtime, not by the gateway forwarding layer.
  for (const item of [
    { path: '/remote/api/extensions/manifest?extensionId=example.monitor%3Apanel', method: 'GET' },
    { path: '/remote/api/extensions/render', method: 'POST', body: JSON.stringify({ extensionId: 'example.monitor:panel', entry: 'plugins' }) },
    { path: '/remote/api/extensions/action', method: 'POST', body: JSON.stringify({ extensionId: 'example.monitor:panel', pageId: 'page-1', requestId: 'req-ro', expectedRevision: 1, method: 'refresh', params: {} }) },
  ]) {
    const response = await call(item.path, { token: readOnly.token, method: item.method, headers: FORGED_EXT_HEADERS, body: item.body })
    assert.equal(response.status, 200, item.path + ' ' + response.body)
    const record = upstream.requests.at(-1)
    assert.equal(record.headers['x-dsh-remote-ext-device'], 'device:' + readOnly.id)
    assert.equal(record.headers['x-dsh-remote-ext-readonly'], '1')
    assert.deepEqual(extensionHeaders(record), ['x-dsh-remote-ext-device', 'x-dsh-remote-ext-readonly'])
    assert.equal(record.headers.authorization, 'Bearer ' + master)
  }

  // The master token passes controlAuthorized via adminAuthorized, so the
  // upstream scope is admin:admin and it is never read-only.
  const admin = await call('/remote/api/extensions/list', { token: master, headers: FORGED_EXT_HEADERS })
  assert.equal(admin.status, 200)
  const adminRecord = upstream.requests.at(-1)
  assert.equal(adminRecord.headers['x-dsh-remote-ext-device'], 'admin:admin')
  assert.equal(adminRecord.headers['x-dsh-remote-ext-readonly'], '0')
  assert.equal(adminRecord.headers.authorization, 'Bearer ' + master)

  // Forged headers are discarded on every upstream request, and non-extension
  // routes never receive gateway-issued extension metadata.
  const skillsCount = upstream.requests.length
  const skills = await call('/remote/api/skills/list', { token: device.token, headers: FORGED_EXT_HEADERS })
  assert.equal(skills.status, 200)
  assert.equal(upstream.requests.length, skillsCount + 1)
  assert.equal(upstream.requests.at(-1).headers.authorization, 'Bearer ' + master)
  assert.deepEqual(extensionHeaders(upstream.requests.at(-1)), [])
  const echo = await call('/api/echo', { token: device.token, method: 'POST', headers: FORGED_EXT_HEADERS, body: JSON.stringify({ hello: 'world' }) })
  assert.equal(echo.status, 200)
  assert.equal(upstream.requests.at(-1).url, '/api/echo')
  assert.equal(upstream.requests.at(-1).body, JSON.stringify({ hello: 'world' }))
  assert.deepEqual(extensionHeaders(upstream.requests.at(-1)), [])
  assert.equal(upstream.requests.at(-1).headers.authorization, undefined)

  // Even the master token gets no extension trust headers on unlisted paths.
  const adminUnknown = await call('/remote/api/extensions/admin', { token: master, headers: FORGED_EXT_HEADERS })
  assert.equal(adminUnknown.status, 200)
  assert.equal(upstream.requests.at(-1).url, '/remote/api/extensions/admin')
  assert.equal(upstream.requests.at(-1).headers.authorization, 'Bearer ' + master)
  assert.deepEqual(extensionHeaders(upstream.requests.at(-1)), [])
})

test('unlisted, trailing-slash and encoded extension paths stay admin-only for device keys', { timeout: 30000 }, async t => {
  const stack = await startStack(t)
  const { call, master, upstream } = stack
  const device = await createDevice(call, master, { note: 'ext-path-scope-device' })
  await enableDeviceKeys(call, master)
  const unlisted = [
    '/remote/api/extensions/admin',
    '/remote/api/extensions/execute',
    '/remote/api/extensions/list/',
    '/remote/api/extensions/manifest/extra',
    '/remote/api/extensions/%6cist',
    '/remote/api/extensions/list%2f',
    '/remote/api/extensions/list/../admin',
    '/remote/api/extensions',
  ]
  for (const route of unlisted) {
    const response = await call(route, { token: device.token, method: 'GET', headers: FORGED_EXT_HEADERS })
    assert.equal(response.status, 401, route + ' body=' + response.body)
    assert.deepEqual(JSON.parse(response.body), { error: 'unauthorized' }, route)
  }
  assert.deepEqual(upstream.requests, [], 'device keys must not reach unlisted extension-like paths')

  // A normal listed route still works for the same device and carries metadata.
  const listed = await call('/remote/api/extensions/list', { token: device.token })
  assert.equal(listed.status, 200)
  assert.equal(upstream.requests.length, 1)
  assert.equal(upstream.requests[0].url, '/remote/api/extensions/list')
  assert.equal(upstream.requests[0].headers['x-dsh-remote-ext-device'], 'device:' + device.id)
})

test('extension trust metadata maps only known auth kinds and safe device ids', () => {
  const source = fs.readFileSync(path.join(ROOT, 'gateway.js'), 'utf8')
  const from = source.indexOf('function remoteExtensionScope(req)')
  const to = source.indexOf('async function proxyLegacyApi(', from)
  assert.ok(from > 0 && to > from, 'remoteExtensionScope helper must exist in gateway.js')
  const context = vm.createContext({})
  vm.runInContext(source.slice(from, to), context)
  const scope = auth => context.remoteExtensionScope({ dshRemoteAuth: auth })
  assert.equal(scope({ type: 'device', id: '2f1c9d7e-6b8a-4c0d-9e1f-0123456789ab', hostStateReadOnly: false }), 'device:2f1c9d7e-6b8a-4c0d-9e1f-0123456789ab')
  assert.equal(scope({ type: 'shared', id: 'shared' }), 'shared:shared')
  assert.equal(scope({ type: 'admin', id: 'admin' }), 'admin:admin')
  assert.equal(scope({ type: 'device', id: 'admin:admin' }), null)
  assert.equal(scope({ type: 'device', id: 'line\r\nbreak' }), null)
  assert.equal(scope({ type: 'device', id: '-leading-dash' }), null)
  assert.equal(scope({ type: 'device', id: 'a'.repeat(129) }), null)
  assert.equal(scope({ type: 'device', id: '' }), null)
  assert.equal(scope({ type: 'unknown', id: 'x' }), null)
  assert.equal(scope(undefined), null)
  assert.equal(context.remoteExtensionScope({}), null)
})

test('events long-poll gets an extended upstream window while action responses stream without extra buffering', { timeout: 30000 }, async t => {
  const stack = await startStack(t, { GATEWAY_UPSTREAM_TIMEOUT_MS: '1000' })
  const { call, master, upstream } = stack
  const device = await createDevice(call, master, { note: 'ext-timeout-device' })
  await enableDeviceKeys(call, master)
  const slow = (res, status, body, delay) => {
    const timer = setTimeout(() => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(body)
    }, delay)
    res.on('close', () => clearTimeout(timer))
  }
  upstream.setHandler((req, res, record) => {
    if (record.url.startsWith('/remote/api/extensions/events')) {
      // 1400ms exceeds the configured 1000ms default window but stays below the
      // 20000ms long-poll wait cap and the gateway's extended events window.
      slow(res, 200, JSON.stringify({ ok: true, waited: 1400, events: [] }), 1400)
      return
    }
    if (record.url.startsWith('/remote/api/extensions/action')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.write('{"ok":true,')
      const timer = setTimeout(() => { if (!res.destroyed && !res.writableEnded) res.end('"stage":"complete"}') }, 600)
      res.on('close', () => clearTimeout(timer))
      return
    }
    if (record.url.startsWith('/remote/api/extensions/list')) {
      slow(res, 200, JSON.stringify({ ok: true, slow: true }), 1400)
      return
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end('{"ok":true}')
  })

  const events = await call('/remote/api/extensions/events?extensionId=example.monitor%3Apanel&pageId=page-1&sinceRevision=2&wait=20', { token: device.token })
  assert.equal(events.status, 200, events.body)
  assert.deepEqual(JSON.parse(events.body), { ok: true, waited: 1400, events: [] })
  assert.ok(events.totalMs >= 1300, 'events response should wait for the slow upstream, elapsed=' + events.totalMs)
  assert.equal(extensionHeaders(upstream.requests.at(-1)).join(','), 'x-dsh-remote-ext-device,x-dsh-remote-ext-readonly')

  const action = await call('/remote/api/extensions/action', { token: device.token, method: 'POST', body: JSON.stringify({ extensionId: 'example.monitor:panel', pageId: 'page-1', requestId: 'req-stream', expectedRevision: 1, method: 'refresh', params: {} }) })
  assert.equal(action.status, 200, action.body)
  assert.deepEqual(JSON.parse(action.body), { ok: true, stage: 'complete' })
  assert.ok(action.totalMs >= 550, 'upstream delayed the final chunk, elapsed=' + action.totalMs)
  assert.ok(action.firstDataMs !== null && action.firstDataMs < action.totalMs - 200, 'first chunk should arrive before the upstream finishes: first=' + action.firstDataMs + ' total=' + action.totalMs)

  // Control: the same slow response on a non-events extension route is cut off
  // by the configured 1000ms upstream timeout, proving the extension is scoped
  // to the events long-poll route.
  const list = await call('/remote/api/extensions/list', { token: device.token })
  assert.equal(list.status, 502, 'ordinary extension route must keep the configured timeout; body=' + list.body)
  assert.equal(JSON.parse(list.body).error, 'upstream-unreachable')
  assert.ok(list.totalMs < 1300, 'gateway should time out the ordinary route before the slow upstream replies, elapsed=' + list.totalMs)
})

test('real plugin runtime through the gateway: list, manifest, render, scoped action/events and direct-host rejection', { timeout: 45000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-ext-plugin-'))
  const children = []
  const upstreamPort = await freePort(), gatewayPort = await freePort()
  const base = 'http://127.0.0.1:' + gatewayPort
  const upstreamBase = 'http://127.0.0.1:' + upstreamPort
  const master = 'extensions-plugin-master-token'
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/proxy|api[_-]?key|secret/i.test(key) || /^(TOKEN|TOKEN_FILE|DSH_|GATEWAY_|UPDATE_|TEST_)/.test(key)) delete env[key]
  Object.assign(env, {
    HOME: home, USERPROFILE: home, DSH_HOME: path.join(home, '.dsh'), DSH_REMOTE_FS_ROOT: home,
    DSH_REMOTE_DSH_COOKIE_FILE: path.join(home, 'upstream.cookie'), DSH_REMOTE_TOKEN: master, TOKEN: master,
    HOST: '127.0.0.1', PORT: String(gatewayPort), TEST_UPSTREAM_PORT: String(upstreamPort),
    DSH_UPSTREAM: upstreamBase, DSH_REMOTE_GATEWAY: base,
    DSH_REMOTE_AUTOSTART: '0', DSH_REMOTE_DSH_CONTROL_MODE: 'disabled', DSH_REMOTE_ANNOUNCEMENTS_URL: '',
    UPDATE_CHECK_URL: 'http://127.0.0.1:1/update',
    // The real runtime long-polls up to 20s; 1.3s here exceeds the configured
    // ordinary 1000ms upstream window and must still succeed on events.
    GATEWAY_UPSTREAM_TIMEOUT_MS: '1000',
  })
  fs.writeFileSync(env.DSH_REMOTE_DSH_COOKIE_FILE, 'bridge-test=session')
  t.after(async () => {
    for (const item of children.reverse()) {
      if (item.exitCode === null && item.signalCode === null) {
        const exited = once(item, 'exit')
        item.kill()
        await exited
      }
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const profile = path.join(env.DSH_HOME, 'profiles', 'test')
  env.TEST_REMOTE_UI_PROFILE = profile
  // gatewayProfile and the plugin must resolve the same existing data root.
  fs.mkdirSync(profile, {recursive:true})
  const {gatewayProfile} = await import('../packages/plugin/gateway-profile.mjs')
  const layout = gatewayProfile({name:'test',home:env.DSH_HOME},{home})
  env.DSH_REMOTE_INSTANCE = layout.instance
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({ dsh:{profile:{bundles:[]}} }))
  // Reuse the existing fixture that mounts the real plugin apply(ctx) behind a
  // loopback HTTP server; no production code is modified for tests.
  for (const file of ['tests/fixtures/plugin-bridge-upstream.mjs', 'gateway.js']) {
    children.push(spawn(process.execPath, [path.join(ROOT, file)], { cwd: ROOT, env, windowsHide: true, stdio: 'ignore' }))
  }
  let upstreamReady = false
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(upstreamBase + '/', { signal: AbortSignal.timeout(400) })).ok) { upstreamReady = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(upstreamReady, 'plugin fixture upstream did not become ready')
  let gatewayReady = false
  for (let i = 0; i < 150; i++) {
    if (children[1].exitCode !== null) break
    try { if ((await fetch(base + '/health', { signal: AbortSignal.timeout(400) })).ok) { gatewayReady = true; break } } catch {}
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(gatewayReady, 'gateway did not become ready for plugin integration')
  const call = (route, { token, method = 'GET', headers = {}, body } = {}) => rawRequest(base, {
    method, path: route, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body,
  })

  const deviceA = await createDevice(call, master, { note: 'ext-plugin-device-a' })
  const deviceB = await createDevice(call, master, { note: 'ext-plugin-device-b' })
  const readOnly = await createDevice(call, master, { note: 'ext-plugin-readonly', hostStateReadOnly: true })
  await enableDeviceKeys(call, master)

  // 1) Discovery and manifest through the gateway + real plugin route.
  const list = await call('/remote/api/extensions/list', { token: deviceA.token, headers: FORGED_EXT_HEADERS })
  assert.equal(list.status, 200, list.body)
  assert.match(list.headers['content-type'], /application\/json/)
  assert.equal(list.headers['cache-control'], 'no-store')
  assert.equal(list.headers['x-content-type-options'], 'nosniff')
  assert.equal(list.headers['access-control-allow-origin'], '*')
  const listBody = JSON.parse(list.body)
  assert.equal(listBody.ok, true)
  assert.equal(listBody.schema, 'remote-ui')
  assert.equal(listBody.protocol, 'dsh-remote-extensions')
  assert.deepEqual(listBody.versions, [1])
  const listed = listBody.extensions.find(item => item.extensionId === 'example.monitor:panel')
  assert.ok(listed, 'builtin reference extension must be registered exactly once')
  assert.equal(listed.source, 'builtin')
  assert.deepEqual(listed.entries, ['plugins'])
  assert.equal(listBody.extensions.filter(item => item.extensionId === 'example.monitor:panel').length, 1)

  // A real SDK registration stays hidden until its profile authorizes this version and device.
  const extensionId = 'example.host-monitor:panel'
  const file = path.join(profile,'remote-extension-grants.json')
  const renderExample = token => call('/remote/api/extensions/render', {token,method:'POST',
    body:JSON.stringify({extensionId,context:{sessionId:'unrelated'}})})
  assert.equal(listBody.extensions.some(item => item.extensionId === extensionId), false)
  assert.equal((await renderExample(deviceA.token)).status,403)
  fs.writeFileSync(file,JSON.stringify([{scope:'device:'+deviceA.id,extensionId,version:'0.1.0',context:{},methods:{sample:'read'}}]))
  assert.equal((await renderExample(deviceB.token)).status,403)
  const example = await renderExample(deviceA.token)
  assert.equal(example.status,200,example.body)
  const instance = JSON.parse(example.body).page
  const invokeExample = () => call('/remote/api/extensions/action', { token:deviceA.token,method:'POST',
    body:JSON.stringify({extensionId,pageId:instance.pageId,requestId:'sample-test',expectedRevision:1,method:'sample'}) })
  assert.equal(JSON.parse((await invokeExample()).body).status,'completed')
  fs.writeFileSync(file,'{')
  assert.equal((await invokeExample()).status,403)
  fs.unlinkSync(file)
  assert.equal((await renderExample(deviceA.token)).status,403)

  const management = '/remote/admin/api/extension-grants'
  const manage = (payload, token=master, headers={}) => call(management,{token,method:'POST',headers:{
    'x-dsh-remote-client':'admin',...headers},body:JSON.stringify({deviceId:deviceA.id,...payload})})
  assert.equal((await manage({action:'list'}, deviceA.token)).status,401)
  assert.equal((await manage({action:'list'}, master, {'x-forwarded-for':'127.0.0.1'})).status,403)
  assert.equal((await manage({action:'list'}, master, {origin:'https://not-local.invalid'})).status,403)
  assert.equal((await manage({action:'packages.list'},deviceA.token)).status,401)
  assert.equal((await manage({action:'packages.install'},master,{origin:'https://not-local.invalid'})).status,403)
  const packageList = JSON.parse((await manage({action:'packages.list'})).body)
  assert.deepEqual(packageList.packages,[])
  assert.equal((await manage({action:'packages.install',archive:'AA==',revision:packageList.revision})).status,400)
  const response = await manage({action:'list'})
  assert.equal(response.status,200,response.body)
  assert.ok(!response.body.includes(master) && !response.body.includes(deviceA.token))
  const initial = JSON.parse(response.body)
  assert.deepEqual(initial.extensions.map(e=>e.extensionId),[extensionId])
  const save = {action:'save',revision:initial.revision,extensionId,version:'0.1.0',methods:['sample'],resources:[],context:{}}
  assert.equal((await manage({...save,methods:['unknown']})).status,400)
  assert.equal((await manage({...save,version:'old'})).status,409)
  const saved = await manage(save)
  assert.equal(saved.status,200,saved.body)
  assert.equal((await manage(save)).status,409)
  assert.equal((await renderExample(deviceB.token)).status,403)
  const live = JSON.parse((await renderExample(deviceA.token)).body).page
  const state = JSON.parse(saved.body)
  assert.equal(state.grants[0].methods.sample,'read')
  assert.equal((await manage({action:'revoke',revision:state.revision,rule:state.grants[0].rule})).status,200)
  assert.equal((await renderExample(deviceA.token)).status,403)
  const closed = await call('/remote/api/extensions/events?extensionId='+extensionId+'&pageId='+live.pageId+'&sinceRevision=1',{token:deviceA.token})
  assert.equal(closed.status,404)
  fs.writeFileSync(file,'{')
  assert.equal((await manage(save)).status,409)
  assert.equal(fs.readFileSync(file,'utf8'),'{')
  fs.unlinkSync(file)

  // A read-only device can still discover and render read-only extensions.
  const roList = await call('/remote/api/extensions/list', { token: readOnly.token })
  assert.equal(roList.status, 200, roList.body)
  assert.equal(JSON.parse(roList.body).extensions.some(item => item.extensionId === 'example.monitor:panel'), true)

  const manifest = await call('/remote/api/extensions/manifest?extensionId=example.monitor%3Apanel', { token: deviceA.token, headers: FORGED_EXT_HEADERS })
  assert.equal(manifest.status, 200, manifest.body)
  const manifestBody = JSON.parse(manifest.body)
  assert.equal(manifestBody.ok, true)
  assert.equal(manifestBody.manifest.extensionId, 'example.monitor:panel')
  assert.deepEqual(manifestBody.manifest.methods.map(method => [method.id, method.effect]), [['sample', 'read']])
  // Actual cross-origin success and error responses from the real runtime keep
  // the gateway's CORS headers and JSON body.
  const crossOrigin = await call('/remote/api/extensions/list', { token: deviceA.token, headers: { origin: 'https://localhost' } })
  assert.equal(crossOrigin.status, 200, crossOrigin.body)
  assert.equal(crossOrigin.headers['access-control-allow-origin'], 'https://localhost')
  assert.match(crossOrigin.headers['vary'] || '', /Origin/i)
  assert.equal(JSON.parse(crossOrigin.body).ok, true)
  const crossOriginMethod = await call('/remote/api/extensions/list', { token: deviceA.token, method: 'POST', headers: { origin: 'https://localhost', 'content-type': 'application/json' }, body: '{}' })
  assert.equal(crossOriginMethod.status, 405, crossOriginMethod.body)
  assert.equal(crossOriginMethod.headers['access-control-allow-origin'], 'https://localhost')
  assert.equal(crossOriginMethod.headers.allow, 'GET')
  assert.match(crossOriginMethod.headers['content-type'], /application\/json/)
  assert.equal(crossOriginMethod.headers['cache-control'], 'no-store')
  assert.equal(JSON.parse(crossOriginMethod.body).ok, false)
  assert.equal(JSON.parse(crossOriginMethod.body).code, 'method-not-allowed')

  // 2) Render creates a page bound to device A's trusted scope.
  const renderBody = JSON.stringify({
    extensionId: 'example.monitor:panel', entry: 'plugins', protocolVersion: 1,
    capabilities: ['layout.basic', 'display.stat', 'action.call'],
  })
  const rendered = await call('/remote/api/extensions/render', { token: deviceA.token, method: 'POST', headers: FORGED_EXT_HEADERS, body: renderBody })
  assert.equal(rendered.status, 200, rendered.body)
  const page = JSON.parse(rendered.body).page
  assert.ok(page && typeof page.pageId === 'string' && page.pageId.length > 0, 'render must return a page instance')
  assert.equal(page.extensionId, 'example.monitor:panel')
  assert.equal(page.revision, 1)
  assert.equal(typeof page.state.remote.cpu, 'number')
  assert.equal(typeof page.state.remote.memory, 'number')

  // 3) Device B cannot act on device A's page even when it forges A's trusted
  // scope header; the gateway strips the forgery and injects B's real scope.
  const forgedScope = {
    ...FORGED_EXT_HEADERS,
    'X-DSH-Remote-Ext-Device': 'device:' + deviceA.id,
  }
  const actionBody = (requestId, expectedRevision) => JSON.stringify({
    extensionId: 'example.monitor:panel', pageId: page.pageId, requestId, expectedRevision, method: 'sample', params: {},
  })
  const stolen = await call('/remote/api/extensions/action', { token: deviceB.token, method: 'POST', headers: forgedScope, body: actionBody('req-stolen', 1) })
  assert.equal(stolen.status, 404, 'forged device scope must not reach runtime: ' + stolen.body)
  assert.equal(JSON.parse(stolen.body).code, 'page-not-found')
  const stolenEvents = await call('/remote/api/extensions/events?extensionId=example.monitor%3Apanel&pageId=' + encodeURIComponent(page.pageId) + '&sinceRevision=1&wait=0', { token: deviceB.token, headers: forgedScope })
  assert.equal(stolenEvents.status, 404, stolenEvents.body)
  assert.equal(JSON.parse(stolenEvents.body).code, 'page-not-found')

  // 4) The owner device performs the declared read method and observes a patch.
  const acted = await call('/remote/api/extensions/action', { token: deviceA.token, method: 'POST', headers: FORGED_EXT_HEADERS, body: actionBody('req-owner-1', 1) })
  assert.equal(acted.status, 200, acted.body)
  const receipt = JSON.parse(acted.body)
  assert.equal(receipt.ok, true)
  assert.equal(receipt.requestId, 'req-owner-1')
  assert.equal(receipt.status, 'completed')
  assert.equal(receipt.revision, 2)
  assert.equal(typeof receipt.result.sampledAt, 'string')
  // Same requestId + same params is idempotent through the gateway.
  const replay = await call('/remote/api/extensions/action', { token: deviceA.token, method: 'POST', headers: FORGED_EXT_HEADERS, body: actionBody('req-owner-1', 1) })
  assert.equal(replay.status, 200, replay.body)
  assert.deepEqual(JSON.parse(replay.body), receipt)

  const polled = await call('/remote/api/extensions/events?extensionId=example.monitor%3Apanel&pageId=' + encodeURIComponent(page.pageId) + '&sinceRevision=1&wait=0', { token: deviceA.token, headers: FORGED_EXT_HEADERS })
  assert.equal(polled.status, 200, polled.body)
  const polledBody = JSON.parse(polled.body)
  assert.equal(polledBody.ok, true)
  assert.equal(polledBody.revision, 2)
  assert.equal(polledBody.events.length, 1)
  assert.equal(polledBody.events[0].type, 'state.patch')
  assert.equal(polledBody.events[0].baseRevision, 1)
  assert.equal(polledBody.events[0].revision, 2)
  assert.equal(typeof polledBody.events[0].changes.cpu, 'number')

  const status = await call('/remote/api/extensions/status?extensionId=example.monitor%3Apanel&pageId=' + encodeURIComponent(page.pageId) + '&requestId=req-owner-1', { token: deviceA.token })
  assert.equal(status.status, 200, status.body)
  assert.equal(JSON.parse(status.body).found, true)

  // 5) A real long-poll beyond the ordinary 1000ms upstream window is held open
  // and returns a normal JSON timeout envelope, not a gateway timeout.
  const longPoll = await call('/remote/api/extensions/events?extensionId=example.monitor%3Apanel&pageId=' + encodeURIComponent(page.pageId) + '&sinceRevision=2&wait=1300', { token: deviceA.token })
  assert.equal(longPoll.status, 200, longPoll.body)
  const longBody = JSON.parse(longPoll.body)
  assert.equal(longBody.ok, true)
  assert.equal(longBody.timeout, true)
  assert.deepEqual(longBody.events, [])
  assert.ok(longPoll.totalMs >= 1200, 'events long-poll must actually wait upstream, elapsed=' + longPoll.totalMs)

  const release = token => call('/remote/api/extensions/close', { token, method:'POST',
    body:JSON.stringify({ extensionId:page.extensionId, pageId:page.pageId }) })
  assert.equal((await release(deviceB.token)).status,404)
  assert.equal((await release(deviceA.token)).status,200)
  assert.equal((await release(deviceA.token)).status,404)

  // 6) Exact endpoint filtering at the plugin entry: unknown or trailing-slash
  // extension paths never enter the runtime, even with the gateway master token.
  for (const route of ['/remote/api/extensions/admin', '/remote/api/extensions/execute', '/remote/api/extensions/list/']) {
    const response = await call(route, { token: master, headers: FORGED_EXT_HEADERS })
    assert.equal(response.status, 404, route + ' ' + response.body)
    assert.equal(JSON.parse(response.body).ok, false)
    assert.equal(JSON.parse(response.body).code, 'not-found')
    assert.equal(response.headers['cache-control'], 'no-store')
  }

  // 7) Direct access to the DSH host endpoint without the gateway master token
  // is rejected with JSON before the runtime can run, even from loopback.
  for (const headers of [{ cookie: 'bridge-test=session' }, { cookie: 'bridge-test=session', authorization: 'Bearer not-the-gateway-token' }]) {
    const direct = await rawRequest(upstreamBase, { path: '/remote/api/extensions/list', headers })
    assert.equal(direct.status, 401, 'direct host access must require the gateway master token')
    assert.match(direct.headers['content-type'], /application\/json/)
    assert.equal(direct.headers['cache-control'], 'no-store')
    assert.deepEqual(JSON.parse(direct.body), { ok: false, code: 'unauthorized' })
  }
})
