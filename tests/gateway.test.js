'use strict'

/**
 * DSH Remote 网关黑盒集成测试
 *
 * 启动方式：child_process.spawn 启动 node gateway.js，环境变量全部指向临时目录：
 *   - TOKEN=test-token：不会读/写真实 ~/.dsh-remote/token
 *   - HOME/USERPROFILE=临时目录：StatsStore、notes 等默认路径都落在临时目录
 *   - DSH_REMOTE_FS_ROOT=临时目录：/fs 测试只操作临时目录
 *   - UPDATE_CHECK_URL 指向本机不可达端口：不触发外网请求
 *
 * 只覆盖网关本地处理的路由（/fs/*、鉴权、静态文件、update.json），
 * 不触发真实 DSH 上游代理。
 */

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { once } = require('node:events')

const ROOT = path.join(__dirname, '..')
const GATEWAY = path.join(ROOT, 'gateway.js')
const TOKEN = 'test-token'
const DSH_COOKIE = 'dsh-browser-test=authenticated'

let base = ''
let child = null
let tmpRoot = ''
let secondaryRoot = ''
let port = 0
let fakeUpstream = null
let fakeUpstreamPort = 0
const fakeSockets = new Set()
let fakeUpgradeCount = 0
let fakeAnnouncementsStatus = 200
let fakeFeedbackPayload = null
let fakeModernCreatePayload = null
let fakeInterruptMode = ''
const fakeInterruptCalls = []
let fakeWorkspaceRoots = []
const fakeDshHttpCookies = []
const fakeDshWsCookies = []
const fakeChatUploads = []
let fakeAnnouncements = {
  items: [{
    id: 'central-initial',
    title: '中央公告',
    content: 'initial',
    poll: {
      id: 'central-poll',
      question: '选择？',
      options: [
        { id: 'one', label: '选项一' },
        { id: 'two', label: '选项二' },
      ],
    },
  }],
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

const MUX_EVENTS = [
  { rpcId: 'm1', payload: { type: 'approval/requested', approvalId: 'a1', toolName: 'bash', reason: 'test' } },
  { rpcId: 'm2', payload: { type: 'session/event', sessionId: 's1', event: { type: 'agent/status', seq: 1, data: { running: true } } } },
  { rpcId: 'm3', payload: { type: 'session/projection', sessionId: 's1', key: 'title', value: 'poll test', seq: 2 } },
  // Still-pending question that must keep showing up in the narrow pending replay.
  { rpcId: 'q-open', payload: { type: 'question/requested', questionRpcId: 'q-open', sessionId: 's1', questions: [{ id: 'q1', question: '继续？' }] } },
  // A resolved request pair: neither frame may appear in the pending replay.
  { rpcId: 'q-done', payload: { type: 'question/requested', questionRpcId: 'q-done', sessionId: 's1', questions: [] } },
  { rpcId: 'q-done-resolved', payload: { type: 'question/resolved', questionRpcId: 'q-done', sessionId: 's1' } },
  { rpcId: 'a2', payload: { type: 'approval/requested', approvalId: 'a2', toolName: 'write', reason: 'test' } },
  { rpcId: 'a2-resolved', payload: { type: 'approval/resolved', approvalId: 'a2' } }
]
const HOST_EVENT = { rpcId: 'h1', payload: { type: 'host/session-status', sessionId: 's1', running: true } }

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port: p } = srv.address()
      srv.close(() => resolve(p))
    })
  })
}

function wsAccept(key) {
  return crypto.createHash('sha1').update(String(key || '') + WS_GUID).digest('base64')
}

function encodeWsText(str) {
  const payload = Buffer.from(str)
  let header
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length])
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(payload.length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(payload.length), 2)
  }
  return Buffer.concat([header, payload])
}

function encodeWsControl(opcode, payload, masked) {
  const body = Buffer.from(payload || '')
  assert.ok(body.length <= 125)
  if (!masked) return Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body])
  const mask = crypto.randomBytes(4)
  const out = Buffer.alloc(body.length)
  for (let i = 0; i < body.length; i++) out[i] = body[i] ^ mask[i % 4]
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, out])
}

function attachWsAutoPong(socket, outgoingMasked) {
  let pending = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 2) {
      const first = pending[0]
      const second = pending[1]
      let offset = 2
      let length = second & 0x7f
      if (length === 126) {
        if (pending.length < 4) return
        length = pending.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (pending.length < 10) return
        const big = pending.readBigUInt64BE(2)
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) return
        length = Number(big)
        offset = 10
      }
      const masked = (second & 0x80) !== 0
      if (masked) offset += 4
      const frameLength = offset + length
      if (pending.length < frameLength) return
      let payload = pending.subarray(offset, frameLength)
      if (masked) {
        const mask = pending.subarray(offset - 4, offset)
        const decoded = Buffer.alloc(length)
        for (let i = 0; i < length; i++) decoded[i] = payload[i] ^ mask[i % 4]
        payload = decoded
      }
      pending = pending.subarray(frameLength)
      if ((first & 0x0f) === 0x9 && !socket.destroyed) {
        socket.write(encodeWsControl(0xA, payload, outgoingMasked))
      } else if ((first & 0x0f) === 0x8) {
        try { socket.end() } catch {}
      }
    }
  })
}

function startFakeUpstream(listenPort = 0) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/api/session/uploadFileBinary?') && req.method === 'POST') {
        const query = new URL(req.url, 'http://fixture').searchParams
        const digest = crypto.createHash('sha256')
        let bytes = 0
        req.on('data', chunk => { bytes += chunk.length; digest.update(chunk) })
        req.on('end', () => {
          const attachmentId = digest.digest('hex')
          const name = query.get('name')
          fakeChatUploads.push({ sessionId: query.get('sessionId'), name, bytes, attachmentId, cookie: req.headers.cookie, auth: req.headers.authorization })
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, value: { receiptId: 'host-receipt', file: { attachmentId, name, bytes } } }))
        })
        return
      }
      if (req.url.startsWith('/remote/api/cua-preview?') || req.url.startsWith('/remote/api/cua-snapshot?')) {
        res.writeHead(200, {'content-type':'application/json'})
        res.end(JSON.stringify({client:req.headers['x-dsh-remote-client']}))
        return
      }
      if (req.url === '/remote/api/probe-headers') {
        res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked', connection: 'x-private-hop', 'x-private-hop': 'hidden', trailer: 'x-test-trailer', te: 'trailers' })
        res.end(JSON.stringify(req.headers))
        return
      }
      if(req.url==='/remote/api/doctor/target' && req.method==='GET'){
        fakeDshHttpCookies.push(req.headers.cookie || '')
        res.writeHead(req.headers.cookie===DSH_COOKIE?200:401,{'content-type':'application/json'})
        res.end(JSON.stringify({ok:true,schema:1,plugin:{path:'/fixture/plugin',kind:'loaded-plugin'},workspaces:[]}));return
      }
      if (req.url.startsWith('/announcements.json')) {
        const body = JSON.stringify(fakeAnnouncements)
        res.writeHead(fakeAnnouncementsStatus, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          etag: `"central-${Buffer.byteLength(body)}"`,
        })
        res.end(body)
        return
      }
      if (req.url === '/submit' && req.method === 'POST') {
        let raw = ''
        req.on('data', chunk => { raw += chunk })
        req.on('end', () => {
          fakeFeedbackPayload = JSON.parse(raw || '{}')
          const body = JSON.stringify({ ok: true })
          res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
          res.end(body)
        })
        return
      }
      if (req.url === '/api/workspace.list' && req.method === 'POST') {
        fakeDshHttpCookies.push(req.headers.cookie || '')
        if (req.headers.cookie !== DSH_COOKIE) {
          res.writeHead(401)
          res.end()
          return
        }
        req.resume()
        const items = fakeWorkspaceRoots.map((workspacePath, index) => ({
          workspaceId: `dynamic-workspace-${index + 1}`,
          path: workspacePath,
          title: path.basename(workspacePath),
          sessionIds: [],
        }))
        const body = JSON.stringify({ result: { ok: true, value: { items, archivedSessionIds: [] } } })
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
        res.end(body)
        return
      }
      // Simulate an in-between DSH release: dotted calls have disappeared but
      // generated slash RPCs are available. This is the exact shape that used
      // to leave the mobile UI stuck on a 404.
      if (req.url === '/api/session.create' && req.method === 'POST') {
        req.resume()
        res.writeHead(404)
        res.end()
        return
      }
      if (req.url === '/api/agentPresets/list' && req.method === 'POST') {
        req.resume()
        res.writeHead(200, { 'content-type':'application/json' })
        res.end(JSON.stringify({result:{ok:true,value:{presets:[{id:'test-agent',name:'Test agent',isDefault:true}]}}}))
        return
      }
      if (req.url === '/api/session/create' && req.method === 'POST') {
        let raw = ''
        req.on('data', chunk => { raw += chunk })
        req.on('end', () => {
          fakeModernCreatePayload = JSON.parse(raw || '{}')
          const { sessionId, workspaceId } = fakeModernCreatePayload.payload.args.request
          const result = workspaceId === 'rejected'
            ? { ok: false, error: { code: 'session/create-failed' } }
            : { ok: true, value: { sessionId: sessionId || 'slash-created' } }
          const body = JSON.stringify({ result })
          res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
          res.end(body)
        })
        return
      }
      if (req.method === 'POST' && /^\/api\/subagents\/interruptBy(?:User|Parent)$/.test(req.url)) {
        let raw = ''
        req.on('data', chunk => { raw += chunk })
        req.on('end', () => {
          const call = JSON.parse(raw)
          fakeInterruptCalls.push([call.method, call.payload.args])
          const modern = call.method === 'subagents/interruptByUser'
          if (modern && fakeInterruptMode === 'old') { res.writeHead(404); res.end(); return }
          const result = modern && fakeInterruptMode === 'rejected'
            ? { ok: false, error: { code: 'session/not-found' } }
            : { ok: true, value: { accepted: true } }
          res.writeHead(result.ok ? 200 : 404, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ result }))
        })
        return
      }
      if ((req.url === '/' || req.url === '/health') && req.method === 'GET') {
        fakeDshHttpCookies.push(req.headers.cookie || '')
        res.writeHead(req.headers.cookie === DSH_COOKIE ? 200 : 401)
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })
    server.on('upgrade', (req, socket) => {
      fakeUpgradeCount++
      fakeDshWsCookies.push(req.headers.cookie || '')
      fakeSockets.add(socket)
      socket.on('close', () => fakeSockets.delete(socket))
      socket.on('error', () => {})
      if (req.url.includes('reject')) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
      if (req.headers.cookie !== DSH_COOKIE) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
      const accept = wsAccept(req.headers['sec-websocket-key'])
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      )
      // fake 上游作为 WebSocket 服务端，回应网关发来的 masked Ping。
      attachWsAutoPong(socket, false)
      const kind = req.url.includes('events.mux') ? 'mux' : req.url.includes('events.host') ? 'host' : null
      if (kind === 'mux') {
        for (const ev of MUX_EVENTS) socket.write(encodeWsText(JSON.stringify(ev)))
      } else if (kind === 'host') {
        socket.write(encodeWsText(JSON.stringify(HOST_EVENT)))
      }
    })
    server.listen(listenPort, '127.0.0.1', () => {
      fakeUpstreamPort = server.address().port
      fakeUpstream = server
      resolve(server)
    })
    server.on('error', reject)
  })
}

async function stopFakeUpstream() {
  for (const s of fakeSockets) { try { s.destroy() } catch {} }
  fakeSockets.clear()
  if (fakeUpstream) {
    await new Promise((resolve) => fakeUpstream.close(() => resolve()))
    fakeUpstream = null
  }
}

async function waitForHealth(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  let lastErr
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(500) })
      if (res.ok) return
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('gateway did not become healthy: ' + (lastErr?.message || lastErr))
}

async function stopChild() {
  if (!child) return
  if (child.exitCode === null) {
    child.kill('SIGTERM')
    await Promise.race([
      once(child, 'exit').then(() => {}),
      new Promise((r) => setTimeout(r, 2000))
    ])
  }
  child = null
}

function startChild() {
  child = spawn(process.execPath, [GATEWAY], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: tmpRoot,
      USERPROFILE: tmpRoot,
      PORT: String(port),
      HOST: '127.0.0.1',
      DSH_UPSTREAM: `http://127.0.0.1:${fakeUpstreamPort}`,
      TOKEN,
      TOKEN_FILE: path.join(tmpRoot, 'token'),
      DSH_REMOTE_FS_ROOT: [tmpRoot, secondaryRoot].join(path.delimiter),
      DSH_REMOTE_ADVERTISE_HOSTS: '100.105.242.110,dsh-host.tailnet.test',
      DSH_REMOTE_NOTES: path.join(tmpRoot, 'notes.json'),
      DSH_REMOTE_HANDOFF: path.join(tmpRoot, 'handoff.json'),
      DSH_REMOTE_DSH_SERVICE: 'invalid service',
      DSH_REMOTE_DSH_CONTROL_MODE: 'disabled',
      DSH_REMOTE_ANNOUNCEMENTS_URL: `http://127.0.0.1:${fakeUpstreamPort}/announcements.json`,
      DSH_REMOTE_ANNOUNCEMENTS_CACHE_MS: '100',
      DSH_REMOTE_FEEDBACK_URL: `http://127.0.0.1:${fakeUpstreamPort}/submit`,
      GATEWAY_WS_UPGRADE_TIMEOUT_MS: '1000',
      UPDATE_CHECK_URL: 'http://127.0.0.1:1/update',
      UPDATE_INTERVAL_MS: '3600000',
      // 清空代理，保证更新检查即使被触发也只连本机不可达端口
      UPDATE_PROXY: '',
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      NO_PROXY: '*'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
}

async function waitForCollectors(predicate, timeoutMs = 10000, gatewayBase = base) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${gatewayBase}/health`, { signal: AbortSignal.timeout(500) })
      if (res.ok) {
        last = await res.json()
        if (predicate(last.events)) return last
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('collector state did not converge: ' + JSON.stringify(last))
}

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-gateway-test-'))
  secondaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-gateway-test-second-'))
  fs.mkdirSync(path.join(tmpRoot, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(tmpRoot, 'hello.txt'), '0123456789ABCDEF')
  fs.writeFileSync(path.join(tmpRoot, 'preview.md'), '# Preview\n\n**safe**')
  fs.writeFileSync(path.join(tmpRoot, 'binary.bin'), Buffer.from([0, 1, 2, 3]))
  fs.writeFileSync(path.join(tmpRoot, 'too-large.log'), Buffer.alloc(1024 * 1024 + 1, 0x61))
  fs.writeFileSync(path.join(secondaryRoot, 'second-root.txt'), 'second root')
  fs.mkdirSync(path.join(tmpRoot, '.dsh-remote'), { recursive: true })
  fs.writeFileSync(path.join(tmpRoot, '.dsh-remote', 'dsh-upstream.cookie'), DSH_COOKIE + '\n', { mode: 0o600 })

  await startFakeUpstream()
  port = await getFreePort()
  base = `http://127.0.0.1:${port}`

  startChild()

  await waitForHealth(base)
})

after(async () => {
  await stopChild()
  await stopFakeUpstream()
  if (tmpRoot) {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    tmpRoot = ''
  }
  if (secondaryRoot) {
    fs.rmSync(secondaryRoot, { recursive: true, force: true })
    secondaryRoot = ''
  }
})

function authHeaders(extra = {}) {
  return { authorization: `Bearer ${TOKEN}`, ...extra }
}

test('新版 DSH 认证：HTTP 与事件 WebSocket 使用内部 Cookie 且不转发客户端 Cookie', async () => {
  const ready = await waitForCollectors((events) => events.mux.connected && events.host.connected)
  assert.equal(ready.upstreamOk, true)
  assert.ok(fakeDshWsCookies.length >= 2)
  assert.ok(fakeDshWsCookies.every(cookie => cookie === DSH_COOKIE))

  const response = await fetch(`${base}/api/workspace.list`, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json', cookie: 'untrusted-client=cookie' }),
    body: JSON.stringify({ type: 'client-request', rpcId: 'cookie-test', method: 'workspace.list', payload: {} }),
  })
  assert.equal(response.status, 200)
  assert.equal(fakeDshHttpCookies.at(-1), DSH_COOKIE)
})

test('点号 RPC 404 时自动尝试 slash RPC，并提供可上传的脱敏兼容诊断', async () => {
  fakeModernCreatePayload = null
  let response = await fetch(`${base}/api/session.create`, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ type: 'client-request', rpcId: 'compat-create', method: 'session.create', payload: { cwd: '/private/project', agentPreset:'test-agent' } }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).result.value, { sessionId: 'slash-created' })
  assert.equal(fakeModernCreatePayload.method, 'session/create')
  assert.equal(fakeModernCreatePayload.payload.args.request.agentPreset, 'test-agent')
  const creations = base + '/admin/api/session-creations'
  const orderHeaders = authHeaders({ 'x-dsh-remote-client': 'admin' })
  assert.equal((await fetch(creations)).status, 401)
  assert.equal((await fetch(creations, { method: 'POST', headers: orderHeaders })).status, 405)
  assert.equal((await fetch(creations, { headers: authHeaders() })).status, 403)
  for (const extra of [{ origin: 'https://untrusted.invalid' }, { 'x-forwarded-for': '192.0.2.10' }]) {
    assert.equal((await fetch(creations, { headers: { ...orderHeaders, ...extra } })).status, 403)
  }
  for (const payload of [{ sessionId: 'specified-id', cwd: '/temp' }, { workspaceId: 'rejected' }]) {
    const other = await fetch(base + '/api/session.create', {
      method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ type: 'client-request', rpcId: 'excluded-' + (payload.sessionId || payload.workspaceId), method: 'session.create', payload }),
    })
    assert.equal((await other.json()).result.ok, !!payload.sessionId)
  }
  const recent = await fetch(creations, { headers: orderHeaders })
  assert.equal(recent.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await recent.json(), { ok: true, sessions: [{ sessionId: 'slash-created', workspaceId: '' }] })
  const catalog = await fetch(`${base}/api/agentPresets.list`, {method:'POST',headers:authHeaders({'content-type':'application/json'}),body:JSON.stringify({type:'client-request',rpcId:'preset-list',method:'agentPresets.list',payload:{}})})
  assert.equal(catalog.status,200)
  assert.equal((await catalog.json()).result.value.presets[0].id,'test-agent')

  response = await fetch(`${base}/diagnostics`, { headers: authHeaders() })
  assert.equal(response.status, 200)
  const diagnostics = await response.json()
  assert.equal(diagnostics.schema, 1)
  assert.equal(diagnostics.upstream.apiFlavor, 'modern')
  assert.ok(diagnostics.recent.some(entry => entry.kind === 'legacy-404-fallback' && entry.method === 'session.create'))
  assert.doesNotMatch(JSON.stringify(diagnostics), /test-token|private\/project/)

})

test('子代理中断使用新版目标会话，仅在接口不可用时回退', async () => {
  const payload = { parentSessionId: 'parent', childSessionId: 'child', mode: 'continuable' }
  async function interrupt(mode) {
    fakeInterruptMode = mode
    fakeInterruptCalls.length = 0
    const response = await fetch(`${base}/api/subagent.interrupt`, {
      method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ type: 'client-request', rpcId: 'interrupt-test', method: 'subagent.interrupt', payload }),
    })
    return (await response.json()).result
  }
  const modern = ['subagents/interruptByUser', { childSessionId: 'child' }]
  assert.equal((await interrupt('new')).value.accepted, true)
  assert.deepEqual(fakeInterruptCalls, [modern])
  assert.equal((await interrupt('old')).value.accepted, true)
  assert.deepEqual(fakeInterruptCalls, [modern, ['subagents/interruptByParent', payload]])
  assert.equal((await interrupt('rejected')).error.code, 'session/not-found')
  assert.deepEqual(fakeInterruptCalls, [modern])
})

test('doctor target is an authenticated read-only exact route and uses the host cookie',async()=>{
  const route=base+'/remote/api/doctor/target'
  assert.equal((await fetch(route)).status,401)
  const result=await fetch(route,{headers:authHeaders({cookie:'untrusted=caller'})})
  assert.equal(result.status,200);assert.equal((await result.json()).plugin.path,'/fixture/plugin')
  assert.equal(fakeDshHttpCookies.at(-1),DSH_COOKIE)
  assert.equal((await fetch(route,{method:'POST',headers:authHeaders()})).status,404)
})

function fsUrl(sub, params = {}) {
  const qs = new URLSearchParams(params).toString()
  return `${base}${sub}${qs ? '?' + qs : ''}`
}

async function waitForPollEvents(kind, minCount = 1, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    const res = await fetch(fsUrl('/api/events.poll', { kind, since: 0 }), { headers: authHeaders() })
    if (res.ok) {
      const data = await res.json()
      last = data
      if (data.events.length >= minCount) return data
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`timed out waiting for poll events (${kind}); last=${JSON.stringify(last)}`)
}

test('鉴权：无 token / 错误 token 拒绝，正确 token 通过', async () => {
  const noToken = await fetch(`${base}/fs/list`)
  assert.equal(noToken.status, 401)

  const wrongToken = await fetch(`${base}/fs/list`, {
    headers: { authorization: 'Bearer wrong-token' }
  })
  assert.equal(wrongToken.status, 401)

  const ok = await fetch(`${base}/fs/list`, { headers: authHeaders() })
  assert.equal(ok.status, 200)
  const body = await ok.json()
  assert.ok(Array.isArray(body.entries))
  const hello = body.entries.find((e) => e.name === 'hello.txt')
  assert.equal(hello.path, path.join(tmpRoot, 'hello.txt'))
  assert.deepEqual(body.roots, [tmpRoot, secondaryRoot])
  assert.equal(body.platform, process.platform)
  assert.equal(body.separator, path.sep)
})

test('collector WebSocket 正常关闭回执及时完成，mux/host 不遗留客户端', async () => {
  for (const kind of ['mux', 'host']) {
    const before = (await (await fetch(base + '/health')).json()).events[kind].clients
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/events.' + kind + '?token=' + TOKEN)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('open timeout')), 2000)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); reject(Error('open failed')) }, { once: true })
    })
    const closed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('close handshake timed out')), 1500)
      ws.addEventListener('close', event => { clearTimeout(timer); resolve(event) }, { once: true })
    })
    ws.close(1000, '切换连接')
    const event = await closed
    assert.equal(event.code, 1000)
    assert.equal(event.reason, '切换连接')
    assert.equal(event.wasClean, true)
    const after = (await (await fetch(base + '/health')).json()).events[kind].clients
    assert.equal(after, before)
  }
})

test('collector Close 控制帧处理空载荷、非法状态码、坏 UTF-8、分片和超长载荷', async t => {
  const code = value => { const body = Buffer.alloc(2); body.writeUInt16BE(value); return body }
  for (const [name, payload, fin, expected] of [
    ['empty', Buffer.alloc(0), true, null],
    ['one-byte', Buffer.from([3]), true, 1002],
    ['reserved-code', code(1005), true, 1002],
    ['invalid-utf8', Buffer.concat([code(1000), Buffer.from([0xc3])]), true, 1007],
    ['fragmented', code(1000), false, 1002],
    ['oversize', Buffer.alloc(126), true, 1002],
  ]) await t.test(name, async () => {
    const socket = net.connect(port, '127.0.0.1')
    try {
      const reply = await new Promise((resolve, reject) => {
        let rx = Buffer.alloc(0), upgraded = false
        const timer = setTimeout(() => reject(Error('close reply timeout')), 2000)
        socket.on('error', error => { clearTimeout(timer); reject(error) })
        socket.on('data', chunk => {
          rx = Buffer.concat([rx, chunk])
          if (!upgraded) {
            const end = rx.indexOf('\r\n\r\n')
            if (end < 0) return
            assert.match(rx.subarray(0, end).toString(), /101 Switching Protocols/)
            rx = rx.subarray(end + 4); upgraded = true
            const mask = Buffer.from([1, 2, 3, 4]), offset = payload.length < 126 ? 2 : 4
            const frame = Buffer.alloc(offset + 4 + payload.length)
            frame[0] = (fin ? 0x80 : 0) | 8; frame[1] = 0x80 | (payload.length < 126 ? payload.length : 126)
            if (offset === 4) frame.writeUInt16BE(payload.length, 2)
            mask.copy(frame, offset)
            for (let i = 0; i < payload.length; i++) frame[offset + 4 + i] = payload[i] ^ mask[i & 3]
            socket.write(frame)
          }
          while (rx.length >= 2) {
            let length = rx[1] & 0x7f, offset = 2
            if (length === 126) { if (rx.length < 4) return; length = rx.readUInt16BE(2); offset = 4 }
            else if (length === 127) { if (rx.length < 10) return; length = Number(rx.readBigUInt64BE(2)); offset = 10 }
            if (rx.length < offset + length) return
            const opcode = rx[0] & 15, masked = (rx[1] & 0x80) !== 0, body = rx.subarray(offset, offset + length)
            rx = rx.subarray(offset + length)
            if (opcode !== 8) continue
            clearTimeout(timer)
            resolve({ masked, code: body.length ? body.readUInt16BE(0) : null })
          }
        })
        socket.write(`GET /api/events.mux?token=${TOKEN} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`)
      })
      assert.equal(reply.masked, false)
      assert.equal(reply.code, expected)
    } finally { socket.destroy() }
  })
})

test('管理状态合并显式宿主地址并声明不可用的 DSH 生命周期能力', async () => {
  const res = await fetch(`${base}/admin/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } })
  assert.equal(res.status, 200)
  const state = await res.json()
  assert.deepEqual(state.lanIPs.slice(0, 2), ['100.105.242.110', 'dsh-host.tailnet.test'])
  assert.deepEqual(state.dshControl, {
    supported: false,
    code: 'EXTERNAL_LIFECYCLE',
    message: '当前 DSH 由 Docker、面板或其他外部平台管理',
  })
  assert.equal(state.capabilities.dshLifecycle, 0)
})

test('authenticated device labels follow a client ID, with distinct notes behind a shared IP', async () => {
  const send = (id, model, extra = {}) => fetch(base + '/api/host.describe', {
    method: 'POST', headers: authHeaders({ 'content-type': 'application/json', 'x-dsh-remote-client-id': id, 'x-dsh-remote-client': 'app', ...extra }),
    body: JSON.stringify({ type: 'client-request', method: 'host.describe', rpcId: id, payload: {}, deviceModel: model }),
  })
  const devices = async () => (await (await fetch(base + '/admin/api/state', { headers: authHeaders() })).json()).devices
  await send('test-phone-one', '  Xiaomi   23127PN0CC  ')
  await send('test-phone-two', 'Samsung <Galaxy>')
  const first = (await devices()).find(d => d.clientId === 'test-phone-one')
  assert.equal(first.model, 'Xiaomi 23127PN0CC')
  assert.equal((await send('test-phone-one', 'fake', { authorization: 'Bearer invalid', 'x-dsh-remote-client': 'web' })).status, 401)
  const note = await fetch(base + '/admin/api/note', { method: 'POST', headers: authHeaders(),
    body: JSON.stringify({ id: first.id, ip: first.ip, name: 'test note' }) })
  assert.equal(note.status, 200)
  const list = await devices()
  const one = list.find(d => d.clientId === 'test-phone-one')
  const two = list.find(d => d.clientId === 'test-phone-two')
  assert.equal(one.kind, 'app')
  assert.equal(one.model, first.model)
  assert.equal(one.note, 'test note')
  assert.equal(two.model, 'Samsung Galaxy')
  assert.equal(two.note, '')
})
test('version status and feedback use admin authorization, no credentials in the status response', async () => {
  for (const path of ['/updates', '/feedback']) {
    assert.equal((await fetch(base + '/admin/api' + path, { method: 'POST', body: '{}' })).status, 401)
  }
  const result = await fetch(base + '/admin/api/updates', { headers: authHeaders() })
  assert.equal(result.status, 200)
  const body = await result.json()
  assert.ok(body.version && body.latest)
  assert.equal(body.token, undefined)
  assert.equal((await fetch(base + '/admin/api/feedback', { method: 'POST', headers: authHeaders(), body: '{}' })).status, 400)
})
test('多文件根使用当前平台路径分隔符', async () => {
  const res = await fetch(fsUrl('/fs/list', { path: secondaryRoot }), { headers: authHeaders() })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.ok(body.entries.some((e) => e.name === 'second-root.txt'))
})

function fragmentedRequest(url, method, headers, chunks) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, res => {
      const body = []
      res.on('data', chunk => body.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(body).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    void (async () => {
      for (const chunk of chunks) { req.write(chunk); await new Promise(resolve => setTimeout(resolve, 5)) }
      req.end()
    })().catch(error => req.destroy(error))
  })
}

test('JSON 跨分片的中文与 emoji 字节完整，超限请求返回 413 后服务仍可用', async () => {
  const title = '中文😀跨片测试'
  const bytes = Buffer.from(JSON.stringify({ sessionId: 'utf8-test', title }))
  const cut = bytes.indexOf(Buffer.from('中')) + 1
  const response = await fragmentedRequest(`${base}/handoff`, 'PUT', authHeaders({ 'content-type': 'application/json' }), [bytes.subarray(0, cut), bytes.subarray(cut, cut + 4), bytes.subarray(cut + 4)])
  assert.equal(response.status, 200)
  assert.equal((await (await fetch(`${base}/handoff`, { headers: authHeaders() })).json()).handoff.title, title)
  await fetch(`${base}/handoff`, { method: 'DELETE', headers: authHeaders() })
  for (const [route, method, limit] of [['/handoff', 'PUT', 4096], ['/admin/api/note', 'POST', 4096], ['/admin/api/kick', 'POST', 1024], ['/admin/api/device-keys/create', 'POST', 8192], ['/workbench/bind', 'POST', 4096], ['/stats/ingest', 'POST', 256 * 1024], ['/feedback', 'POST', 256 * 1024]]) {
    const res = await fetch(base + route, { method, headers: authHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ padding: '中'.repeat(Math.ceil(limit / 3)) }) })
    assert.equal(res.status, 413, route)
    assert.equal((await res.json()).error, 'body-too-large', route)
  }
  assert.equal((await fetch(`${base}/health`)).status, 200)
})

test('CUA gateway rejects proxy and missing credentials before forwarding, strips spoofed source', async () => {
  const url = base + '/remote/api/cua-preview?sessionId=fixture&live=1'
  assert.equal((await fetch(url)).status, 401)
  const headers = authHeaders({'x-dsh-remote-client':'cua-source'})
  const response = await fetch(url,{headers})
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {client:'cua-direct'})
  for (const header of ['x-forwarded-for', 'via', 'x-forwarded-proto']) {
    const denied = await fetch(url,{headers:{...headers,[header]:'127.0.0.1',origin:'https://localhost'}})
    assert.equal(denied.status,403)
    assert.equal((await denied.json()).error,'preview-not-allowed')
  }
})

test('网关拒绝对象备注和静态 NUL 路径，代理过滤逐跳请求与响应头', async () => {
  const note = await fetch(`${base}/admin/api/note`, { method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ ip: '127.0.0.1', name: { wrong: true } }) })
  assert.equal(note.status, 400)
  const nul = await fetch(`${base}/bad%00name`, {headers:authHeaders()})
  assert.equal(nul.status, 400)
  assert.doesNotMatch(await nul.text(), /gateway\.js|dsh-remote|[A-Z]:\\/)
  const proxy = await fragmentedRequest(`${base}/remote/api/probe-headers`, 'POST', authHeaders({ te: 'trailers', trailer: 'x-trailer', 'transfer-encoding': 'chunked', connection: 'x-private-hop', 'x-private-hop': 'secret' }), ['probe'])
  assert.equal(proxy.status, 200, proxy.body)
  const forwarded = JSON.parse(proxy.body)
  assert.equal(forwarded.te, undefined)
  assert.equal(forwarded.trailer, undefined)
  assert.equal(forwarded['x-private-hop'], undefined)
  assert.equal(proxy.headers['x-private-hop'], undefined)
  assert.equal(proxy.headers.te, undefined)
  assert.equal(proxy.headers.trailer, undefined)
})

test('multipart 边界必须匹配并闭合，正文中的边界前缀不能截断文件', async () => {
  const boundary = 'dsh-boundary-regression'
  const header = name => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`)
  for (const [name, declared, bytes] of [
    ['mismatch.bin', 'other-boundary', Buffer.concat([header('mismatch.bin'), Buffer.from(`abc\r\n--${boundary}--\r\n`)])],
    ['unclosed.bin', boundary, Buffer.concat([header('unclosed.bin'), Buffer.from('abc')])],
  ]) {
    const res = await fetch(fsUrl('/fs/upload', { path: tmpRoot }), { method: 'POST', headers: authHeaders({ 'content-type': `multipart/form-data; boundary=${declared}` }), body: bytes })
    assert.equal(res.status, 400, name)
    await res.text()
    assert.equal(fs.existsSync(path.join(tmpRoot, name)), false)
  }
  const name = 'boundary-content.bin'
  const content = Buffer.concat([Buffer.from([0, 1, 255]), Buffer.from(`\r\n--${boundary}suffix\r\n--${boundary}--not-final\r\n中文😀`)])
  const bytes = Buffer.concat([header(name), content, Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="ignored"\r\n\r\nvalue\r\n--${boundary}--\r\n`)])
  const chunks = []
  for (let i = 0; i < bytes.length; i += 7) chunks.push(bytes.subarray(i, i + 7))
  const res = await fragmentedRequest(fsUrl('/fs/upload', { path: tmpRoot }), 'POST', authHeaders({ 'content-type': `multipart/form-data; boundary=${boundary}` }), chunks)
  assert.equal(res.status, 201, res.body)
  assert.deepEqual(fs.readFileSync(path.join(tmpRoot, name)), content)
  assert.ok(!fs.readdirSync(tmpRoot).some(name => /(?:unclosed|mismatch)\.bin\.dsh-remote-part/.test(name)))
})

test('上传长文件名受控拒绝，合法长文件名不因临时文件后缀失败', async () => {
  for (const [length, expected] of [[300, 400], [240, 201]]) {
    const name = 'x'.repeat(length) + '.bin'
    const res = await fetch(fsUrl('/fs/upload', { path: tmpRoot, name }), { method: 'POST', headers: authHeaders({ 'content-type': 'application/octet-stream' }), body: 'long-name' })
    assert.equal(res.status, expected)
    await res.text()
    if (expected === 201) assert.equal(fs.readFileSync(path.join(tmpRoot, name), 'utf8'), 'long-name')
  }
})

test('真实目录链接逃逸拒绝列表、下载、上传和敏感目录别名', async t => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-junction-outside-'))
  const link = path.join(tmpRoot, 'outside-junction')
  const protectedDir = path.join(tmpRoot, '.dsh-remote'), protectedLink = path.join(tmpRoot, 'protected-junction')
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret')
  try { fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir') }
  catch (error) { fs.rmSync(outside, { recursive: true, force: true }); if (error.code === 'EPERM') { t.skip('Directory links unavailable'); return } throw error }
  try {
    for (const route of ['/fs/list', '/fs/file', '/fs/preview']) {
      const res = await fetch(fsUrl(route, { path: route === '/fs/list' ? link : path.join(link, 'secret.txt') }), { headers: authHeaders() })
      assert.equal(res.status, 403, route)
      await res.text()
    }
    const upload = await fetch(fsUrl('/fs/upload', { path: link, name: 'written.txt' }), { method: 'POST', headers: authHeaders({ 'content-type': 'application/octet-stream' }), body: 'must-not-write' })
    assert.equal(upload.status, 403)
    await upload.text()
    assert.equal(fs.existsSync(path.join(outside, 'written.txt')), false)
    const listing = await (await fetch(fsUrl('/fs/list', { path: tmpRoot }), { headers: authHeaders() })).json()
    assert.ok(!listing.entries.some(entry => entry.name === 'outside-junction'))
    fs.mkdirSync(protectedDir, { recursive: true })
    fs.writeFileSync(path.join(protectedDir, 'fake-secret.txt'), 'test-only-secret')
    fs.symlinkSync(protectedDir, protectedLink, process.platform === 'win32' ? 'junction' : 'dir')
    const secret = await fetch(fsUrl('/fs/file', { path: path.join(protectedLink, 'fake-secret.txt') }), { headers: authHeaders() })
    assert.equal(secret.status, 403); await secret.text()
    const overwrite = await fetch(fsUrl('/fs/upload', { path: protectedLink, name: 'fake-secret.txt', overwrite: 1 }), { method: 'POST', headers: authHeaders({ 'content-type': 'application/octet-stream' }), body: 'must-not-write' })
    assert.equal(overwrite.status, 403); await overwrite.text()
    assert.equal(fs.readFileSync(path.join(protectedDir, 'fake-secret.txt'), 'utf8'), 'test-only-secret')
  } finally {
    for (const target of [link, protectedLink]) if (fs.existsSync(target)) { if (process.platform === 'win32') fs.rmdirSync(target); else fs.unlinkSync(target) }
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('DSH 已登记工作区在显式文件根之外也可安全访问', async () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-dynamic-workspace-'))
  fakeWorkspaceRoots = [workspaceRoot]
  fs.writeFileSync(path.join(workspaceRoot, 'workspace.txt'), 'workspace-visible')
  try {
    const listRes = await fetch(fsUrl('/fs/list', { path: workspaceRoot }), { headers: authHeaders() })
    assert.equal(listRes.status, 200)
    const list = await listRes.json()
    assert.ok(list.entries.some(entry => entry.name === 'workspace.txt'))

    const previewRes = await fetch(fsUrl('/fs/preview', { path: path.join(workspaceRoot, 'workspace.txt') }), { headers: authHeaders() })
    assert.equal(previewRes.status, 200)
    assert.equal((await previewRes.json()).content, 'workspace-visible')
  } finally {
    fakeWorkspaceRoots = []
    fs.rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('路径穿越 / 绝对路径逃逸拒绝', async () => {
  // 用临时目录外、可能不存在的绝对路径即可：fsResolve 先做词法根检查，必然 403
  const outsideAbs = path.join(path.dirname(tmpRoot), 'dsh-remote-outside-does-not-exist.txt')
  const cases = [
    '/fs/list?path=' + encodeURIComponent('../'),
    '/fs/list?path=' + encodeURIComponent('../../outside'),
    '/fs/list?path=' + encodeURIComponent(outsideAbs),
    '/fs/file?path=' + encodeURIComponent(outsideAbs),
    '/fs/preview?path=' + encodeURIComponent(outsideAbs),
    '/fs/file?path=' + encodeURIComponent('../outside.txt')
  ]

  for (const suffix of cases) {
    const res = await fetch(base + suffix, { headers: authHeaders() })
    assert.equal(res.status, 403, suffix)
    const body = await res.json()
    assert.equal(body.error, 'forbidden', suffix)
  }
})

test('符号链接逃逸：列表隐藏、直读拒绝', async (t) => {
  const outsideFile = path.join(
    path.dirname(tmpRoot),
    `dsh-remote-outside-${process.pid}-${Date.now()}.txt`
  )
  const link = path.join(tmpRoot, 'escape.txt')
  fs.writeFileSync(outsideFile, 'secret')
  try {
    fs.symlinkSync(outsideFile, link)
  } catch (err) {
    fs.rmSync(outsideFile, { force: true })
    t.skip('symlink not supported on this platform: ' + err.message)
    return
  }

  try {
    const listRes = await fetch(fsUrl('/fs/list', { path: tmpRoot }), { headers: authHeaders() })
    assert.equal(listRes.status, 200)
    const list = await listRes.json()
    assert.ok(!list.entries.some((e) => e.name === 'escape.txt'), '外逃 symlink 不应出现在列表')

    const fileRes = await fetch(fsUrl('/fs/file', { path: link }), { headers: authHeaders() })
    assert.equal(fileRes.status, 403)
    const body = await fileRes.json()
    assert.equal(body.error, 'forbidden')
  } finally {
    fs.rmSync(outsideFile, { force: true })
    fs.rmSync(link, { force: true })
  }
})

test('Range：合法 bytes=0-9 返回 206，越界范围返回 416', async () => {
  const url = fsUrl('/fs/file', { path: path.join(tmpRoot, 'hello.txt') })

  const ok = await fetch(url, {
    headers: authHeaders({ range: 'bytes=0-9' })
  })
  assert.equal(ok.status, 206)
  assert.equal(await ok.text(), '0123456789')
  assert.equal(ok.headers.get('content-range'), 'bytes 0-9/16')

  const bad = await fetch(url, {
    headers: authHeaders({ range: 'bytes=99-100' })
  })
  assert.equal(bad.status, 416)
  const body = await bad.json()
  assert.equal(body.error, 'range-not-satisfiable')
})

test('文本预览：鉴权、扩展名白名单、大小限制与 Markdown 内容', async () => {
  const markdown = fsUrl('/fs/preview', { path: path.join(tmpRoot, 'preview.md') })
  assert.equal((await fetch(markdown)).status, 401)

  let res = await fetch(markdown, { headers: authHeaders() })
  assert.equal(res.status, 200)
  let body = await res.json()
  assert.equal(body.name, 'preview.md')
  assert.equal(body.extension, '.md')
  assert.equal(body.content, '# Preview\n\n**safe**')

  res = await fetch(fsUrl('/fs/preview', { path: path.join(tmpRoot, 'binary.bin') }), { headers: authHeaders() })
  assert.equal(res.status, 415)
  body = await res.json()
  assert.equal(body.error, 'preview-unsupported')

  res = await fetch(fsUrl('/fs/preview', { path: path.join(tmpRoot, 'too-large.log') }), { headers: authHeaders() })
  assert.equal(res.status, 413)
  body = await res.json()
  assert.equal(body.error, 'preview-too-large')
  assert.equal(body.limit, 1024 * 1024)
})

test('普通上传并发同名：后提交返回 409，已提交文件不被覆盖', async () => {
  const name = 'parallel-raw.bin'
  let pending
  const reply = new Promise((resolve, reject) => {
    pending = http.request(fsUrl('/fs/upload', { path: tmpRoot, name }), {
      method: 'POST', headers: authHeaders({ 'content-type': 'application/octet-stream' }),
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    pending.on('error', reject)
    pending.write('loser')
  })
  try {
    for (let i = 0; i < 100 && !fs.readdirSync(tmpRoot).some(n => n.startsWith(`.${name}.dsh-remote-part-`)); i++) await new Promise(r => setTimeout(r, 10))
    assert.ok(fs.readdirSync(tmpRoot).some(n => n.startsWith(`.${name}.dsh-remote-part-`)))
    const winner = await fetch(fsUrl('/fs/upload', { path: tmpRoot, name }), {
      method: 'POST', headers: authHeaders({ 'content-type': 'application/octet-stream' }), body: 'winner',
    })
    assert.equal(winner.status, 201)
    pending.end()
    assert.equal(await reply, 409)
    assert.equal(fs.readFileSync(path.join(tmpRoot, name), 'utf8'), 'winner')
  } finally { pending.destroy() }
})

test('相同续传分片并发写入返回 409，不能截断正在写入的分片', async () => {
  const name = 'parallel-resume.bin', session = 'parallel-session'
  let pending
  const reply = new Promise((resolve, reject) => {
    pending = http.request(fsUrl('/fs/upload', { path: tmpRoot, name, session, offset: 0 }), {
      method: 'POST', headers: authHeaders({ 'content-type': 'application/octet-stream' }),
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    pending.on('error', reject); pending.write('first')
  })
  const prefix = `.${name}.dsh-remote-part-${session}.v2-`
  try {
    for (let i = 0; i < 100 && !fs.readdirSync(tmpRoot).some(n=>n.startsWith(prefix)); i++) await new Promise(r => setTimeout(r, 10))
    const owned = fs.readdirSync(tmpRoot).filter(n=>n.startsWith(prefix))
    assert.equal(owned.length,1)
    const part = path.join(tmpRoot,owned[0])
    const other = await fetch(fsUrl('/fs/upload', { path: tmpRoot, name, session: session + '!', offset: 0 }), {
      method: 'POST', headers: authHeaders({ 'content-type': 'application/octet-stream' }), body: 'second',
    })
    assert.equal(other.status, 409)
    assert.equal((await other.json()).error, 'upload-busy')
    pending.end(); assert.equal(await reply, 200)
    assert.equal(fs.readFileSync(part, 'utf8'), 'first')
  } finally { pending.destroy() }
})

test('Capacitor 跨域上传允许旧客户端的续传请求头，其他来源仍需授权', async () => {
  const name = 'cors-upload.bin'
  const session = 'cors-upload'
  const url = fsUrl('/fs/upload', { path: tmpRoot, name, session })
  const origin = 'https://localhost'
  const requested = ['authorization', 'upload-offset', 'upload-length', 'x-dsh-remote-client', 'x-dsh-remote-client-id']
  const preflight = origin => fetch(url, { method: 'OPTIONS', headers: {
    origin, 'access-control-request-method': 'POST', 'access-control-request-headers': requested.join(','),
  } })
  const allowed = await preflight(origin)
  assert.equal(allowed.status, 204)
  assert.equal(allowed.headers.get('access-control-allow-origin'), origin)
  const allowedHeaders = allowed.headers.get('access-control-allow-headers').split(/,\s*/)
  for (const name of requested) assert.ok(allowedHeaders.includes(name), name)
  assert.equal((await preflight('https://untrusted.invalid')).headers.get('access-control-allow-origin'), null)

  const bytes = Buffer.from('跨域上传')
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
  const result = await fetch(url + `&finish=1&sha256=${sha256}`, {
    method: 'POST', headers: authHeaders({ origin, 'upload-offset': '0', 'upload-length': String(bytes.length) }), body: bytes,
  })
  assert.equal(result.status, 201)
  assert.equal(result.headers.get('access-control-allow-origin'), origin)
  assert.equal((await result.json()).sha256, sha256)
  assert.deepEqual(fs.readFileSync(path.join(tmpRoot, name)), bytes)
})

test('对话附件以原始字节流交给 DSH，以会话绑定回执发送，恰好 30 MB 时拒绝', async () => {
  const bytes = Buffer.alloc(29_999_999, 0x41)
  const params = { chatSessionId: 'conversation-file', fileName: '对话 报告.pdf', uploadId: '7'.repeat(32), size: bytes.length }
  const urlAt = (offset, extra) => fsUrl('/fs/upload', { ...params, offset, ...extra })
  const url = urlAt(0)
  const origin = 'https://localhost'
  const headers = authHeaders({ origin, 'content-type': 'application/octet-stream', cookie: 'browser=ignored' })
  assert.equal((await fetch(url, { method: 'POST', body: 'denied' })).status, 401)
  assert.equal((await fetch(url + '&path=ignored', { method: 'POST', body: bytes.subarray(0, 1), headers })).status, 400)
  assert.equal((await fetch(urlAt(0, { size: 30_000_000 }), { method: 'POST', body: bytes.subarray(0, 1), headers })).status, 413)
  assert.equal((await fragmentedRequest(url, 'POST', { ...headers, 'transfer-encoding': 'chunked' }, ['abc'])).status, 411)
  const unbounded = fsUrl('/api/session/uploadFileBinary', { sessionId: 'conversation-file', name: '报告.pdf' })
  assert.equal((await fetch(unbounded, { method: 'POST', body: bytes.subarray(0, 1), headers })).status, 404)
  const before = fakeChatUploads.length
  for (let offset = 0; offset < bytes.length;) {
    const end = Math.min(offset + 4 * 1024 * 1024, bytes.length)
    const accepted = await fetch(urlAt(offset), { method: 'POST', body: bytes.subarray(offset, end), headers })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.headers.get('access-control-allow-origin'), origin)
    const reply = await accepted.json()
    if (end < bytes.length) {
      assert.equal(reply.offset, end)
      assert.equal(fakeChatUploads.length, before)
    } else assert.equal(reply.value.receiptId, 'host-receipt')
    offset = end
  }
  assert.equal(fakeChatUploads.length, before + 1)
  const attachmentId = crypto.createHash('sha256').update(bytes).digest('hex')
  assert.deepEqual(fakeChatUploads.at(-1), { sessionId: 'conversation-file', name: '对话 报告.pdf', bytes: bytes.length, attachmentId, cookie: DSH_COOKIE, auth: undefined })
  assert.deepEqual(fs.readdirSync(path.join(tmpRoot, '.dsh-remote', 'chat-uploads', String(port))), [])
})

test('分块续传 + SHA-256：正常提交成功，错误校验失败', async () => {
  const name = 'upload.bin'
  const session = `it-session-${Date.now()}`
  const part1 = Buffer.from('Hello ')
  const part2 = Buffer.from('World!')
  const content = Buffer.concat([part1, part2])

  // 第一块：offset=0
  let res = await fetch(fsUrl('/fs/upload', { path: tmpRoot, name, session, offset: 0 }), {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/octet-stream' }),
    body: part1
  })
  assert.equal(res.status, 200)
  let body = await res.json()
  assert.equal(body.partial, true)
  assert.equal(body.offset, part1.length)

  // 第二块：offset=6
  res = await fetch(fsUrl('/fs/upload', {
    path: tmpRoot, name, session, offset: part1.length
  }), {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/octet-stream' }),
    body: part2
  })
  assert.equal(res.status, 200)
  body = await res.json()
  assert.equal(body.offset, content.length)

  const foreign = ['.old.dsh-remote-part-legacy', '.old.dsh-remote-part-foreign.v2-'+'a'.repeat(24)]
  for (const file of foreign) {
    fs.writeFileSync(path.join(tmpRoot, file), 'foreign')
    fs.utimesSync(path.join(tmpRoot, file), new Date(0), new Date(0))
  }
  // probe 应看到已传大小
  const probe = await fetch(fsUrl('/fs/upload-probe', { path: tmpRoot, name, session }), {
    headers: authHeaders()
  })
  assert.equal(probe.status, 200)
  const probeBody = await probe.json()
  assert.equal(probeBody.partialSize, content.length)
  for (const file of foreign) assert.equal(fs.readFileSync(path.join(tmpRoot, file), 'utf8'), 'foreign')

  // 正确 sha256 -> 201，文件落位
  const goodSha = crypto.createHash('sha256').update(content).digest('hex')
  res = await fetch(fsUrl('/fs/upload', {
    path: tmpRoot, name, session, offset: content.length, finish: 1, sha256: goodSha
  }), {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/octet-stream' }),
    body: Buffer.alloc(0)
  })
  assert.equal(res.status, 201)
  body = await res.json()
  assert.equal(body.ok, true)
  assert.equal(fs.readFileSync(path.join(tmpRoot, name)).toString(), content.toString())

  // 错误 sha256 -> 422，目标文件不得落位
  const badName = 'bad.bin'
  const badSession = `bad-session-${Date.now()}`
  const badSha = '0'.repeat(64)
  res = await fetch(fsUrl('/fs/upload', {
    path: tmpRoot, name: badName, session: badSession, offset: 0, finish: 1, sha256: badSha
  }), {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/octet-stream' }),
    body: Buffer.from('nope')
  })
  assert.equal(res.status, 422)
  body = await res.json()
  assert.equal(body.error, 'checksum-mismatch')
  assert.equal(fs.existsSync(path.join(tmpRoot, badName)), false)
})

test('静态文件与 update.json：根页面、version.json、update.json 可访问', async () => {
  const idx = await fetch(`${base}/`)
  assert.equal(idx.status, 200)
  assert.match(await idx.text(), /DSH Remote/)

  const verRes = await fetch(`${base}/version.json`)
  assert.equal(verRes.status, 200)
  const ver = await verRes.json()
  assert.equal(typeof ver.version, 'string')

  const rawUpdate = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'update.json'), 'utf8'))
  const noLocal = await fetch(`${base}/update.json`)
  assert.equal(noLocal.status, 200)
  const noLocalBody = await noLocal.json()
  assert.equal(noLocalBody.version, String(rawUpdate.version).replace(/-.*$/, ''))
  assert.equal(noLocalBody.notes, rawUpdate.notes)

  const withLocal = await fetch(`${base}/update.json?local=1`)
  assert.equal(withLocal.status, 200)
  const withLocalBody = await withLocal.json()
  assert.equal(withLocalBody.version, rawUpdate.version)
})

test('KaTeX 静态资源：JS/CSS/字体按实际文件返回且 MIME 正确', async () => {
  const fixtures = [
    ['vendor/katex/katex.min.js', 'text/javascript; charset=utf-8'],
    ['vendor/katex/katex.min.css', 'text/css; charset=utf-8'],
    ['vendor/katex/fonts/KaTeX_Main-Regular.woff2', 'font/woff2'],
    ['vendor/katex/fonts/KaTeX_Main-Regular.woff', 'font/woff'],
    ['vendor/katex/fonts/KaTeX_Main-Regular.ttf', 'font/ttf'],
  ]
  for (const [relative, type] of fixtures) {
    const response = await fetch(`${base}/${relative}`, { headers: authHeaders({ 'accept-encoding': 'identity' }) })
    assert.equal(response.status, 200, relative)
    assert.equal(response.headers.get('content-type'), type, relative)
    const served = Buffer.from(await response.arrayBuffer())
    assert.deepEqual(served, fs.readFileSync(path.join(ROOT, 'public', relative)), relative)
  }
})

test('中央公告：定时刷新、失败时使用上次成功缓存、投票按中央选项校验', async () => {
  let res = await fetch(`${base}/announcements.json`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-dsh-announcements-source'), 'central')
  assert.equal((await res.json()).items[0].id, 'central-initial')

  fakeAnnouncements = {
    items: [{
      id: 'central-updated',
      title: '中央公告已更新',
      content: 'updated',
      poll: {
        id: 'central-poll-updated',
        question: '下一步？',
        options: [
          { id: 'stability', label: '稳定性' },
          { id: 'files', label: '文件能力' },
        ],
      },
    }],
  }
  await new Promise(resolve => setTimeout(resolve, 130))
  res = await fetch(`${base}/announcements.json`)
  assert.equal(res.status, 200)
  assert.equal((await res.json()).items[0].id, 'central-updated')

  fakeFeedbackPayload = null
  res = await fetch(`${base}/feedback`, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({
      type: 'poll',
      message: 'ignored',
      announcementId: 'central-updated',
      pollId: 'central-poll-updated',
      optionId: 'files',
    }),
  })
  assert.equal(res.status, 200)
  assert.equal(fakeFeedbackPayload.announcementId, 'central-updated')
  assert.equal(fakeFeedbackPayload.optionLabel, '文件能力')

  fakeAnnouncementsStatus = 503
  await new Promise(resolve => setTimeout(resolve, 130))
  res = await fetch(`${base}/announcements.json`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-dsh-announcements-source'), 'central')
  assert.match(res.headers.get('warning') || '', /stale/i)
  assert.equal((await res.json()).items[0].id, 'central-updated')
  fakeAnnouncementsStatus = 200
})

test('Capacitor 图片缓存可跨域读取校验头并发送条件请求，未授权来源仍被拒绝', async () => {
  const origin='http://localhost',url=fsUrl('/fs/file',{path:path.join(tmpRoot,'hello.txt')})
  const preflight=await fetch(url,{method:'OPTIONS',headers:{origin,'access-control-request-method':'GET','access-control-request-headers':'authorization,if-none-match,if-modified-since'}})
  assert.equal(preflight.status,204)
  assert.equal(preflight.headers.get('access-control-allow-origin'),origin)
  assert.match(preflight.headers.get('access-control-allow-headers'),/if-none-match/)
  assert.match(preflight.headers.get('access-control-allow-headers'),/if-modified-since/)
  const first=await fetch(url,{headers:authHeaders({origin})})
  assert.equal(first.status,200)
  assert.match(first.headers.get('access-control-expose-headers'),/etag/)
  assert.match(first.headers.get('access-control-expose-headers'),/last-modified/)
  await first.arrayBuffer()
  const second=await fetch(url,{headers:authHeaders({origin,'if-none-match':first.headers.get('etag')})})
  assert.equal(second.status,304);assert.equal(second.headers.get('access-control-allow-origin'),origin)
  const denied=await fetch(url,{headers:authHeaders({origin:'https://untrusted.invalid'})})
  assert.equal(denied.headers.get('access-control-allow-origin'),null);await denied.arrayBuffer()
})

test('界面资源：只凭 Last-Modified 不得返回 304，必须核对内容 ETag', async () => {
  const first = await fetch(`${base}/app.js`, {headers:authHeaders()})
  assert.equal(first.status, 200)
  const lastModified = first.headers.get('last-modified')
  assert.ok(lastModified)
  const second = await fetch(`${base}/app.js`, { headers: authHeaders({ 'if-modified-since': lastModified }) })
  assert.equal(second.status, 200)
  assert.match(await second.text(), /DSH|state|function/)
  const exact = await fetch(`${base}/app.js`, {headers:authHeaders({'if-none-match':first.headers.get('etag')})})
  assert.equal(exact.status,304)
  assert.equal((await fetch(`${base}/build.json`,{headers:authHeaders()})).headers.get('cache-control'),'no-store')
})

test('工作台：鉴权、绑定根目录校验、持久化与解绑', async () => {
  const noToken = await fetch(`${base}/workbench`)
  assert.equal(noToken.status, 401)

  const initial = await fetch(`${base}/workbench`, { headers: authHeaders() })
  assert.equal(initial.status, 200)
  assert.deepEqual(await initial.json(), { bound: false, path: null, title: null })

  let res = await fetch(`${base}/workbench/bind`, {
    method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ path: 'relative/path' })
  })
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error, 'bad-path')

  res = await fetch(`${base}/workbench/bind`, {
    method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ path: path.dirname(tmpRoot) })
  })
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error, 'outside-roots')

  const boundPath = path.join(tmpRoot, 'sub')
  res = await fetch(`${base}/workbench/bind`, {
    method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ path: boundPath })
  })
  assert.equal(res.status, 200)
  const bound = await res.json()
  assert.equal(bound.bound, true)
  assert.equal(bound.path, fs.realpathSync(boundPath))
  assert.equal(bound.title, 'sub')

  const persisted = await fetch(`${base}/workbench`, { headers: authHeaders() })
  assert.equal(persisted.status, 200)
  assert.deepEqual(await persisted.json(), bound)

  res = await fetch(`${base}/workbench/unbind`, {
    method: 'POST', headers: authHeaders()
  })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { bound: false })
})

test('工作区目录：创建成功、重复创建冲突、非法名称拒绝', async () => {
  const name = 'workspace-' + Date.now()
  let res = await fetch(fsUrl('/fs/mkdir', { path: tmpRoot, name }), {
    method: 'POST', headers: authHeaders()
  })
  assert.equal(res.status, 201)
  const created = await res.json()
  assert.equal(created.ok, true)
  assert.equal(created.name, name)

  res = await fetch(fsUrl('/fs/list', { path: tmpRoot }), { headers: authHeaders() })
  assert.equal(res.status, 200)
  const list = await res.json()
  assert.ok(list.entries.some(e => e.type === 'dir' && e.name === name))

  res = await fetch(fsUrl('/fs/mkdir', { path: tmpRoot, name }), {
    method: 'POST', headers: authHeaders()
  })
  assert.equal(res.status, 409)
  assert.equal((await res.json()).error, 'exists')

  res = await fetch(fsUrl('/fs/mkdir', { path: tmpRoot, name: '../escape' }), {
    method: 'POST', headers: authHeaders()
  })
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error, 'bad-name')
})

test('远程 DSH 控制接口：鉴权与动作校验', async () => {
  const preflight = await fetch(`${base}/admin/api/dsh`, {
    method: 'OPTIONS',
    headers: {
      origin: 'capacitor://localhost',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type'
    }
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'capacitor://localhost')

  const deniedOrigin = await fetch(`${base}/fs/list`, {
    headers: authHeaders({ origin: 'https://evil.example' })
  })
  assert.equal(deniedOrigin.status, 200)
  assert.equal(deniedOrigin.headers.get('access-control-allow-origin'), null)

  const noToken = await fetch(`${base}/admin/api/dsh`)
  assert.equal(noToken.status, 401)

  const bad = await fetch(`${base}/admin/api/dsh`, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ action: 'shell' })
  })
  assert.equal(bad.status, 400)
  const body = await bad.json()
  assert.match(body.error, /start|restart/)

  const valid = await fetch(`${base}/admin/api/dsh`, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ action: 'start' })
  })
  assert.equal(valid.status, 202)
  const accepted = await valid.json()
  assert.equal(accepted.accepted, true)
  let validBody = accepted
  for (let i = 0; i < 20 && !validBody.done; i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
    const progress = await fetch(`${base}/admin/api/dsh?operation=${encodeURIComponent(accepted.operationId)}`, { headers: authHeaders() })
    assert.equal(progress.status, 200)
    validBody = await progress.json()
  }
  assert.equal(validBody.done, true)
  assert.equal(validBody.code, 'INVALID_SERVICE')
  assert.equal(validBody.stage, 'failed')
})

test('跨端接续指针：鉴权、写入回读、覆盖与清除', async () => {
  const noToken = await fetch(`${base}/handoff`)
  assert.equal(noToken.status, 401)

  const badJson = await fetch(`${base}/handoff`, {
    method: 'PUT',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: '{oops'
  })
  assert.equal(badJson.status, 400)

  // JSON.parse 合法但不是普通对象：null / 数组 / 标量都必须 400，
  // 不能在 end 回调里抛 TypeError 导致请求悬挂无响应
  for (const [label, bodyText] of [
    ['null', 'null'],
    ['array', '["sess-x"]'],
    ['scalar', '42'],
    ['string', '"sess-x"']
  ]) {
    const res = await fetch(`${base}/handoff`, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: bodyText
    })
    assert.equal(res.status, 400, `PUT /handoff body=${label} 应返回 400`)
    const err = await res.json()
    assert.equal(err.error, 'object body required')
  }

  const missingId = await fetch(`${base}/handoff`, {
    method: 'PUT',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ title: 'no session' })
  })
  assert.equal(missingId.status, 400)

  const empty1 = await fetch(`${base}/handoff`, { headers: authHeaders() })
  assert.equal(empty1.status, 200)
  assert.equal((await empty1.json()).handoff, null)

  const put = await fetch(`${base}/handoff`, {
    method: 'PUT',
    headers: authHeaders({ 'content-type': 'application/json', 'x-dsh-remote-client-id': 'phone-a' }),
    body: JSON.stringify({ sessionId: 'sess-1', title: '修网关', device: 'Mate 60', clientId: 'phone-a' })
  })
  assert.equal(put.status, 200)
  assert.equal((await put.json()).ok, true)

  const got = await fetch(`${base}/handoff`, { headers: authHeaders() })
  const gotBody = await got.json()
  assert.equal(gotBody.handoff.sessionId, 'sess-1')
  assert.equal(gotBody.handoff.title, '修网关')
  assert.equal(gotBody.handoff.device, 'Mate 60')
  assert.equal(gotBody.handoff.clientId, 'phone-a')
  assert.ok(typeof gotBody.handoff.at === 'number' && gotBody.handoff.at > 0)

  // 覆盖写：只保留最新一条
  await fetch(`${base}/handoff`, {
    method: 'PUT',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ sessionId: 'sess-2', device: '平板', clientId: 'pad-b' })
  })
  const got2 = await (await fetch(`${base}/handoff`, { headers: authHeaders() })).json()
  assert.equal(got2.handoff.sessionId, 'sess-2')

  // 超长字段截断而不是 500
  const long = await fetch(`${base}/handoff`, {
    method: 'PUT',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ sessionId: 'x'.repeat(500), title: 't'.repeat(500) })
  })
  assert.equal(long.status, 200)
  const longBody = await (await fetch(`${base}/handoff`, { headers: authHeaders() })).json()
  assert.ok(longBody.handoff.sessionId.length <= 128)
  assert.ok(longBody.handoff.title.length <= 200)

  // 持久化：文件确实写在临时 HOME 内
  assert.ok(fs.existsSync(path.join(tmpRoot, 'handoff.json')))

  // 非字符串类型字段容错：数字/对象/嵌套 null 都不 500，按空串/白名单处理
  const weird = await fetch(`${base}/handoff`, {
    method: 'PUT',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ sessionId: 'sess-w', title: { nested: true }, device: 42, clientId: null, extra: [1, 2] })
  })
  assert.equal(weird.status, 200)
  const weirdBody = await (await fetch(`${base}/handoff`, { headers: authHeaders() })).json()
  assert.equal(weirdBody.handoff.sessionId, 'sess-w')
  assert.equal(weirdBody.handoff.title, '', '对象类型 title 按空串处理不 500')
  assert.equal(weirdBody.handoff.device, '', '数字类型 device 按空串处理（只收字符串）')
  assert.equal(weirdBody.handoff.clientId, '', 'null clientId 按空串处理')
  assert.equal(weirdBody.handoff.extra, undefined, '白名单外字段不落盘')

  const del = await fetch(`${base}/handoff`, { method: 'DELETE', headers: authHeaders() })
  assert.equal(del.status, 200)
  const afterDel = await (await fetch(`${base}/handoff`, { headers: authHeaders() })).json()
  assert.equal(afterDel.handoff, null)
})

test('事件轮询：跨域预检与鉴权 401', async () => {
  const pollUrl = fsUrl('/api/events.poll', { kind: 'mux', since: 0 })
  const preflight = await fetch(pollUrl, {
    method: 'OPTIONS',
    headers: {
      origin: 'http://localhost',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization, x-dsh-remote-client',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost')
  assert.match(preflight.headers.get('access-control-allow-headers'), /\bauthorization\b/)

  const noToken = await fetch(pollUrl)
  assert.equal(noToken.status, 401)

  const wrongToken = await fetch(pollUrl, {
    headers: { authorization: 'Bearer wrong-token' }
  })
  assert.equal(wrongToken.status, 401)
})

test('事件轮询：增量语义 + seq 单调 + mux/host 都有缓冲', async () => {
  const all = await waitForPollEvents('mux', 1)
  assert.ok(all.events.length >= 1)
  const seqs = all.events.map((e) => e.seq)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
  assert.ok(seqs.every((s) => Number.isSafeInteger(s) && s > 0))
  assert.equal(all.latestSeq, seqs[seqs.length - 1])

  // since=最新 -> 空
  const emptyRes = await fetch(fsUrl('/api/events.poll', { kind: 'mux', since: all.latestSeq }), {
    headers: authHeaders()
  })
  assert.equal(emptyRes.status, 200)
  const empty = await emptyRes.json()
  assert.deepEqual(empty.events, [])

  // since=第一个 seq -> 只返回后面的增量
  const incRes = await fetch(fsUrl('/api/events.poll', { kind: 'mux', since: seqs[0] }), {
    headers: authHeaders()
  })
  assert.equal(incRes.status, 200)
  const inc = await incRes.json()
  assert.ok(inc.events.length >= 1)
  assert.ok(inc.events.every((e) => e.seq > seqs[0]))

  // host 流也有独立缓冲
  const host = await waitForPollEvents('host', 1)
  assert.ok(host.events.length >= 1)
  assert.ok(host.events.every((e) => e.seq > 0))
  assert.equal(host.events[0].event.remoteEventId, `${host.epoch}:host:${host.events[0].seq}`)
})

test('事件轮询：坏参数 400', async () => {
  const badKind = await fetch(fsUrl('/api/events.poll', { kind: 'xxx', since: 0 }), {
    headers: authHeaders()
  })
  assert.equal(badKind.status, 400)

  const badSince = await fetch(fsUrl('/api/events.poll', { kind: 'mux', since: 'abc' }), {
    headers: authHeaders()
  })
  assert.equal(badSince.status, 400)
})

test('事件轮询：pending=1 窄查询返回仍待处理的审批/提问且不改变增量契约', async () => {
  const all = await waitForPollEvents('mux', 1)
  const since = all.latestSeq

  // 增量（since=最新）普通响应：空事件、没有 pending 字段。
  const plainRes = await fetch(fsUrl('/api/events.poll', { kind: 'mux', since }), { headers: authHeaders() })
  assert.equal(plainRes.status, 200)
  const plain = await plainRes.json()
  assert.deepEqual(plain.events, [])
  assert.equal(Object.hasOwn(plain, 'pending'), false, '未请求 pending 时响应形状不变')

  // 同一增量位置加 pending=1：只多出 pending 快照，其他字段逐项一致。
  const pendingRes = await fetch(fsUrl('/api/events.poll', { kind: 'mux', since, pending: '1' }), { headers: authHeaders() })
  assert.equal(pendingRes.status, 200)
  const withPending = await pendingRes.json()
  assert.ok(Array.isArray(withPending.pending))
  for (const field of ['ok', 'kind', 'epoch', 'since', 'latestSeq', 'truncated', 'reset', 'waitSupported']) {
    assert.deepEqual(withPending[field], plain[field], `pending=1 不应改变 ${field}`)
  }
  assert.deepEqual(withPending.events, plain.events)
  const ids = withPending.pending.map(frame => frame.payload?.approvalId || frame.rpcId)
  assert.ok(ids.includes('a1'), '仍待处理的审批应出现在增量 pending 中')
  assert.ok(ids.includes('q-open'), '仍待处理的提问应出现在增量 pending 中')
  assert.ok(!ids.includes('a2'), '已 resolved 的审批不应复活')
  assert.ok(!ids.includes('q-done'), '已 resolved 的提问不应复活')
  assert.ok(withPending.pending.every(frame => ['approval/requested', 'question/requested'].includes(frame.payload?.type)))
  assert.ok(withPending.pending.every(frame => !String(frame.payload?.type).endsWith('/resolved')))

  // 有增量事件时 pending 也并入同一响应，且不修改事件内容。
  const incPlain = await (await fetch(fsUrl('/api/events.poll', { kind: 'mux', since: 1 }), { headers: authHeaders() })).json()
  const incPending = await (await fetch(fsUrl('/api/events.poll', { kind: 'mux', since: 1, pending: '1' }), { headers: authHeaders() })).json()
  assert.deepEqual(incPending.events, incPlain.events)
  assert.deepEqual(incPending.pending, withPending.pending)

  // 首次同步（since=0）仍返回完整 baseline；pending 是独立快照，两者可重复，
  // 客户端按请求身份去重（现有 seen tombstone）。
  const first = await (await fetch(fsUrl('/api/events.poll', { kind: 'mux', since: 0, pending: '1' }), { headers: authHeaders() })).json()
  assert.ok(first.baseline.some(frame => frame.payload?.type === 'approval/requested'))
  assert.ok(first.pending.some(frame => frame.payload?.approvalId === 'a1'))

  // host 通道没有审批/提问重放记录。
  const hostPending = await (await fetch(fsUrl('/api/events.poll', { kind: 'host', since: 0, pending: '1' }), { headers: authHeaders() })).json()
  assert.deepEqual(hostPending.pending, [])

  // 长轮询等待路径也要带上 pending；pending 本身不能立即唤醒（否则客户端忙轮询）。
  const startedAt = Date.now()
  const waited = await (await fetch(fsUrl('/api/events.poll', { kind: 'mux', since, pending: '1', wait: 150 }), { headers: authHeaders() })).json()
  const elapsed = Date.now() - startedAt
  assert.ok(Array.isArray(waited.pending) && waited.pending.some(frame => frame.payload?.approvalId === 'a1'))
  if (waited.events.length === 0) assert.ok(elapsed >= 80, `pending 不应让空长轮询立即返回（${elapsed}ms）`)

  // 非法取值 400；pending=0 等同省略。
  for (const value of ['2', 'true', '']) {
    const bad = await fetch(fsUrl('/api/events.poll', { kind: 'mux', since, pending: value }), { headers: authHeaders() })
    assert.equal(bad.status, 400, `pending=${value} 应被拒绝`)
    assert.equal((await bad.json()).error, 'bad-pending')
  }
  const zero = await (await fetch(fsUrl('/api/events.poll', { kind: 'mux', since, pending: '0' }), { headers: authHeaders() })).json()
  assert.equal(Object.hasOwn(zero, 'pending'), false)
})

test('WebSocket 透传：idle 超时销毁死连接', async () => {
  const idlePort = await getFreePort()
  const idleChild = spawn(process.execPath, [GATEWAY], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: tmpRoot,
      USERPROFILE: tmpRoot,
      PORT: String(idlePort),
      HOST: '127.0.0.1',
      DSH_UPSTREAM: `http://127.0.0.1:${fakeUpstreamPort}`,
      TOKEN,
      TOKEN_FILE: path.join(tmpRoot, 'token'),
      DSH_REMOTE_FS_ROOT: tmpRoot,
      DSH_REMOTE_NOTES: path.join(tmpRoot, 'notes.json'),
      DSH_REMOTE_ANNOUNCEMENTS_URL: '',
      UPDATE_CHECK_URL: 'http://127.0.0.1:1/update',
      UPDATE_INTERVAL_MS: '3600000',
      UPDATE_PROXY: '',
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      NO_PROXY: '*',
      GATEWAY_WS_PING_MS: '0',
      GATEWAY_WS_IDLE_MS: '300'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  idleChild.stdout.on('data', () => {})
  idleChild.stderr.on('data', () => {})
  try {
    await waitForHealth(`http://127.0.0.1:${idlePort}`, 10000)
    const closed = await new Promise((resolve) => {
      const sock = net.connect(idlePort, '127.0.0.1')
      let buf = ''
      let upgraded = false
      let done = false
      const finish = (ok) => {
        if (done) return
        done = true
        sock.destroy()
        resolve(ok)
      }
      sock.setTimeout(5000)
      sock.on('timeout', () => finish(false))
      sock.on('error', () => finish(false))
      sock.on('close', () => finish(upgraded))
      sock.on('data', (d) => {
        buf += d.toString('binary')
        if (!upgraded && buf.includes('101 Switching Protocols')) upgraded = true
      })
      sock.write(
        `GET /api/events.mux?token=${TOKEN} HTTP/1.1\r\n` +
        'Host: 127.0.0.1\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      )
    })
    assert.equal(closed, true, 'idle WS 应被网关自动销毁')
  } finally {
    if (idleChild.exitCode === null) idleChild.kill('SIGTERM')
    await Promise.race([
      once(idleChild, 'exit').then(() => {}),
      new Promise((r) => setTimeout(r, 2000))
    ])
  }
})

test('WebSocket 透传：VPN 友好的 Ping/Pong 使静默连接保持在线', async (t) => {
  if (typeof WebSocket !== 'function') {
    t.skip('当前 Node 没有内置 WebSocket')
    return
  }
  const heartbeatPort = await getFreePort()
  const heartbeatChild = spawn(process.execPath, [GATEWAY], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: tmpRoot,
      USERPROFILE: tmpRoot,
      PORT: String(heartbeatPort),
      HOST: '127.0.0.1',
      DSH_UPSTREAM: `http://127.0.0.1:${fakeUpstreamPort}`,
      TOKEN,
      TOKEN_FILE: path.join(tmpRoot, 'token'),
      DSH_REMOTE_FS_ROOT: tmpRoot,
      DSH_REMOTE_NOTES: path.join(tmpRoot, 'notes.json'),
      DSH_REMOTE_ANNOUNCEMENTS_URL: '',
      UPDATE_CHECK_URL: 'http://127.0.0.1:1/update',
      UPDATE_INTERVAL_MS: '3600000',
      UPDATE_PROXY: '',
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      NO_PROXY: '*',
      GATEWAY_WS_PING_MS: '100',
      GATEWAY_WS_PONG_TIMEOUT_MS: '500',
      GATEWAY_WS_IDLE_MS: '600'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  heartbeatChild.stdout.on('data', () => {})
  heartbeatChild.stderr.on('data', () => {})
  let ws = null
  const messages = []
  try {
    await waitForHealth(`http://127.0.0.1:${heartbeatPort}`, 10000)
    await waitForCollectors(
      (events) => events.mux.connected && events.host.connected,
      10000,
      `http://127.0.0.1:${heartbeatPort}`,
    )
    const upstreamBefore = fakeUpgradeCount
    const ticketRes = await fetch(`http://127.0.0.1:${heartbeatPort}/api/ws-ticket`, {
      method: 'POST',
      headers: authHeaders({ 'x-dsh-remote-client': 'web' })
    })
    assert.equal(ticketRes.status, 200)
    const ticket = (await ticketRes.json()).ticket
    assert.ok(ticket)
    ws = new WebSocket(`ws://127.0.0.1:${heartbeatPort}/api/events.mux?ticket=${encodeURIComponent(ticket)}&replayReady=1`)
    ws.addEventListener('message', (event) => messages.push(String(event.data)))
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal(ws.readyState, WebSocket.OPEN, '静默但有 Pong 的连接不应被 idle 清理')
    assert.equal(fakeUpgradeCount, upstreamBefore, '客户端 WebSocket 不应再为每个设备创建独立上游连接')
    const frames = messages.map(JSON.parse)
    const replayIndex = frames.findIndex(frame => frame.payload?.type === 'approval/requested')
    const readyIndex = frames.findIndex(frame => frame.type === 'remote/events-ready' && frame.kind === 'mux')
    assert.ok(replayIndex >= 0 && readyIndex > replayIndex, '协商就绪标记必须排在待处理请求重放之后')
  } finally {
    try { ws?.close() } catch {}
    if (heartbeatChild.exitCode === null) heartbeatChild.kill('SIGTERM')
    await Promise.race([
      once(heartbeatChild, 'exit').then(() => {}),
      new Promise((r) => setTimeout(r, 2000))
    ])
  }
})

test('客户端 Ping：跨 TCP chunk 组帧后按完整帧回 Pong', async () => {
  // 直连网关 collector WS（不经过 WebSocket 客户端，手工控制 chunk 边界）
  const sock = net.connect(port, '127.0.0.1')
  let rx = Buffer.alloc(0)
  const pongs = []
  let upgraded = false
  const extractPongs = () => {
    // 从 rx 中提取所有完整 Pong（FIN|0x8A，服务端帧不掩码）
    while (true) {
      const idx = rx.indexOf(Buffer.from([0x8a]))
      if (idx === -1 || idx + 2 > rx.length) break
      const len = rx[idx + 1] & 0x7f
      if (idx + 2 + len > rx.length) break
      pongs.push([...rx.subarray(idx, idx + 2 + len)])
      rx = Buffer.concat([rx.subarray(0, idx), rx.subarray(idx + 2 + len)])
    }
  }
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('collector upgrade timed out')), 5000)
      sock.on('data', (chunk) => {
        if (upgraded) return
        rx = Buffer.concat([rx, chunk])
        if (rx.includes('101 Switching Protocols')) {
          upgraded = true
          rx = Buffer.alloc(0)
          clearTimeout(timer)
          resolve()
        }
      })
      sock.on('error', reject)
      sock.write(
        `GET /api/events.mux?token=${TOKEN} HTTP/1.1\r\n` +
        'Host: 127.0.0.1\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      )
    })
    assert.equal(upgraded, true, 'collector WS 应升级成功')

    sock.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk])
      extractPongs()
    })
    const sendRaw = (b) => new Promise((resolve) => sock.write(b, resolve))
    const waitPongs = async (n, delayMs = 150) => {
      const base = pongs.length
      for (let i = 0; i < 40 && pongs.length - base < n; i++) {
        await new Promise((r) => setTimeout(r, delayMs / 4))
      }
      assert.ok(pongs.length - base >= n, `期望收到 ${n} 个 Pong，实际 ${pongs.length - base}`)
      return pongs.slice(base, base + n)
    }
    const settle = () => new Promise((r) => setTimeout(r, 150))

    // 掩码 Ping（载荷 abc）的完整字节
    const pingPayload = Buffer.from('abc')
    const mask = Buffer.from([0x01, 0x02, 0x03, 0x04])
    const maskedBody = Buffer.from(pingPayload.map((b, i) => b ^ mask[i % 4]))
    const fullPing = Buffer.concat([Buffer.from([0x89, 0x80 | pingPayload.length]), mask, maskedBody])
    const emptyPing = Buffer.from([0x89, 0x80, 0x00, 0x00, 0x00, 0x00])
    const ABC_PONG = [0x8a, 0x03, 0x61, 0x62, 0x63]
    const EMPTY_PONG = [0x8a, 0x00]

    // 1) 整帧到达 → Pong 载荷 abc（8a03 616263）
    await sendRaw(fullPing)
    assert.deepEqual((await waitPongs(1))[0], ABC_PONG, '整帧掩码 Ping 应回未掩码 Pong(abc)')

    // 2) 帧头/掩码/载荷拆成 3 个 TCP chunk 陆续到达 → 只回一个正确 Pong，
    //    拆包途中不产生错误 Pong（如 8a03 010203）
    await sendRaw(fullPing.subarray(0, 1))
    await settle()
    await sendRaw(fullPing.subarray(1, 6))
    await settle()
    assert.deepEqual(pongs, [ABC_PONG], '半帧不应触发任何 Pong')
    await sendRaw(fullPing.subarray(6))
    assert.deepEqual(await waitPongs(1), [ABC_PONG], '拆包 Ping 组帧后回正确 Pong')

    // 3) 帧 1 停在掩码中间（缺载荷）→ 不回任何 Pong（旧逐字节扫描会在此
    //    回错误 Pong）；帧 1 尾巴与帧 2（空 Ping）一起到达 → 按序回两个 Pong
    await sendRaw(fullPing.subarray(0, 4))
    await settle()
    assert.equal(pongs.length, 2, '掩码不完整的残帧不应触发 Pong')
    await sendRaw(Buffer.concat([fullPing.subarray(4), emptyPing]))
    assert.deepEqual(await waitPongs(2), [ABC_PONG, EMPTY_PONG], '组帧后两帧按序正确应答')

    // 4) 数据帧（文本 0x81）载荷为 89 81 ff 89 81 ff（酷似 Ping 帧头）
    //    → 不误响应，且消费整帧后后续 Ping 仍正常解析
    const textMask = Buffer.from([0x11, 0x11, 0x11, 0x11])
    const textPayload = Buffer.from([0x89, 0x81, 0xff, 0x89, 0x81, 0xff])
    const textFrame = Buffer.concat([
      Buffer.from([0x81, 0x80 | textPayload.length]),
      textMask,
      Buffer.from(textPayload.map((b, i) => b ^ textMask[i % 4]))
    ])
    await sendRaw(textFrame)
    await settle()
    assert.equal(pongs.length, 4, '相似字节不触发 Pong（此前共 4 个）')
    await sendRaw(emptyPing)
    assert.deepEqual(await waitPongs(1), [EMPTY_PONG], '相似字节消费后后续 Ping 仍正常解析')

    // 5) 载荷超 125 的 Ping（协议违规）→ 不回畸形 Pong，连接保持可用
    const bigPayload = Buffer.alloc(126, 0x41)
    const bigMask = Buffer.from([0x21, 0x21, 0x21, 0x21])
    const bigPing = Buffer.concat([
      Buffer.from([0x89, 0x80 | 126, 0x00, 126]),
      bigMask,
      Buffer.from(bigPayload.map((b, i) => b ^ bigMask[i % 4]))
    ])
    await sendRaw(bigPing)
    await settle()
    assert.equal(pongs.length, 5, '超长 Ping 不应回 Pong')
    await sendRaw(emptyPing)
    assert.deepEqual(await waitPongs(1), [EMPTY_PONG], '违规帧消费后连接仍可正常应答')

    // ===== 扩展矩阵：边界长度 / 分片乱序 / 帧型混合 / 大流量 =====

    // helper：构造掩码控制帧
    const maskedFrame = (opcode, payload) => {
      const m = Buffer.from([0x33, 0x33, 0x33, 0x33])
      const head = Buffer.alloc(2 + (payload.length > 125 ? (payload.length > 65535 ? 8 : 2) : 0))
      head[0] = 0x80 | opcode
      if (payload.length < 126) head[1] = 0x80 | payload.length
      else if (payload.length < 65536) {
        head[1] = 0x80 | 126
        head.writeUInt16BE(payload.length, 2)
      } else {
        head[1] = 0x80 | 127
        head.writeBigUInt64BE(BigInt(payload.length), 2)
      }
      return Buffer.concat([head, m, Buffer.from(payload.map((b, i) => b ^ m[i % 4]))])
    }

    // 6) 逐字节投喂整帧（最恶劣拆包：1 字节 1 chunk）→ 最终恰好一个正确 Pong
    for (const byte of fullPing) await sendRaw(Buffer.from([byte]))
    assert.deepEqual(await waitPongs(1), [ABC_PONG], '逐字节拆包组帧后回正确 Pong')

    // 7) 125 字节载荷 Ping（控制帧合法上限）→ 回 125 字节 Pong 且内容逐字节一致
    const p125 = Buffer.alloc(125)
    for (let i = 0; i < 125; i++) p125[i] = i & 0x7f
    await sendRaw(maskedFrame(0x9, p125))
    const p125Pong = (await waitPongs(1))[0]
    assert.equal(p125Pong[0], 0x8a)
    assert.equal(p125Pong[1], 125, '125 载荷 Pong 长度位为 125')
    assert.deepEqual(Buffer.from(p125Pong.slice(2)), p125, 'Pong 载荷与 Ping 载荷逐字节一致（已解掩码）')

    // 8) 双 Ping 打包在同一个 chunk → 两个 Pong；尾随残帧头 '89 80' 期间零 Pong
    await sendRaw(Buffer.concat([emptyPing, fullPing, Buffer.from([0x89, 0x80])]))
    assert.deepEqual(await waitPongs(2), [EMPTY_PONG, ABC_PONG], '同 chunk 多 Ping 按序应答')
    await settle()
    assert.equal(pongs.length, 10, '残帧头（缺掩码）期间不产生 Pong')
    // 补 4 字节掩码 → '89 80 00000000' 恰好组成一个合法空 Ping，应答空 Pong
    await sendRaw(Buffer.from([0x00, 0x00, 0x00, 0x00]))
    assert.deepEqual(await waitPongs(1), [EMPTY_PONG], '残帧补齐掩码后组成合法帧并正确应答')

    // 9) Pong 帧（0xA）正常消费 → 不再应答 Pong，连接存活。
    // Close 的终止握手由独立测试覆盖，不能要求 Close 后继续收发业务。
    await sendRaw(maskedFrame(0xA, Buffer.alloc(0)))
    await settle()
    assert.ok(!sock.destroyed, '正常 Pong 不应关闭 collector 连接')
    await sendRaw(emptyPing)
    assert.deepEqual(await waitPongs(1), [EMPTY_PONG], 'Pong 帧消费后仍正常应答 Ping')

    // 10) 二进制帧（0x2）载荷酷似 Ping 帧 → 不误答
    await sendRaw(maskedFrame(0x2, Buffer.from([0x89, 0x81, 0xff, 0x89, 0x81, 0xff])))
    await settle()
    assert.equal(pongs.length, 12, '二进制帧相似字节不触发 Pong')

    // 11) 65535 字节二进制帧（16 位长度边界）整帧消费 → 后续 Ping 正常
    await sendRaw(maskedFrame(0x2, Buffer.alloc(65535, 0x89)))
    await settle()
    await sendRaw(emptyPing)
    assert.deepEqual(await waitPongs(1), [EMPTY_PONG], '64KB 帧消费后解析状态未破坏')

    // 12) 数据帧完整消费后紧跟 Ping → 帧边界恢复正确（字节流按声明长度消费，
    //     Ping 不会被前一帧残留状态影响）
    const half = maskedFrame(0x2, Buffer.alloc(100, 0x77))
    await sendRaw(Buffer.concat([half, emptyPing]))
    assert.deepEqual(await waitPongs(1), [EMPTY_PONG], '数据帧后的 Ping 正确应答')
    // 拆包变体：数据帧分两半投喂，全部到齐后再来 Ping
    await sendRaw(half.subarray(0, 50))
    await settle()
    await sendRaw(Buffer.concat([half.subarray(50), emptyPing]))
    assert.deepEqual(await waitPongs(1), [EMPTY_PONG], '拆包数据帧消费完毕后 Ping 正确应答')

    // 13) 200 轮 Ping/Pong 连发 → 每轮恰好一个 Pong，无多余无丢失
    const before13 = pongs.length
    for (let i = 0; i < 200; i++) await sendRaw(emptyPing)
    await waitPongs(200)
    assert.equal(pongs.length - before13, 200, '连发 200 Ping 恰好 200 Pong')
  } finally {
    sock.destroy()
  }
})

test('WebSocket 升级失败：上游非 101 时及时返回错误而不是挂起', async () => {
  const sock = net.connect(port, '127.0.0.1')
  let buf = ''
  try {
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('upgrade rejection timed out')), 3000)
      sock.on('data', (chunk) => {
        buf += chunk.toString()
        if (buf.includes('\r\n\r\n')) {
          clearTimeout(timer)
          resolve(buf)
        }
      })
      sock.on('error', reject)
      sock.write(
        `GET /api/reject?token=${TOKEN} HTTP/1.1\r\n` +
        'Host: 127.0.0.1\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      )
    })
    assert.match(String(response), /^HTTP\/1\.1 401 Unauthorized/)
  } finally {
    sock.destroy()
  }
})

test('事件轮询：upstream 不可达时接口仍可用（纯内存读）', async () => {
  await stopFakeUpstream()
  const res = await fetch(fsUrl('/api/events.poll', { kind: 'mux', since: 0 }), {
    headers: authHeaders()
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.ok(Array.isArray(body.events))
})

test('事件采集：启动时 upstream 不可达，恢复后自动重连', async () => {
  const unavailablePort = fakeUpstreamPort
  await stopChild()
  await stopFakeUpstream()
  startChild()
  await waitForHealth(base)

  const failed = await (await fetch(base + '/health?probe=fresh')).json()
  assert.equal(failed.upstreamReachable, false)
  assert.equal(failed.events.mux.connected, false)
  assert.equal(failed.events.host.connected, false)
  assert.equal(failed.events.mux.reconnects + failed.events.host.reconnects, 0, 'wait for HTTP before attempting events')

  await startFakeUpstream(unavailablePort)
  const recovered = await waitForCollectors((events) =>
    events.mux.connected && events.host.connected
  )
  assert.equal(recovered.upstreamOk, true)
})

test('中央公告首次不可达时回退内置公告', async () => {
  fakeAnnouncementsStatus = 503
  await stopChild()
  startChild()
  await waitForHealth(base)
  const res = await fetch(`${base}/announcements.json`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-dsh-announcements-source'), 'local')
  const body = await res.json()
  assert.ok(body.items.some(item => item.id === '2026-08-23-feedback-polls'))
  fakeAnnouncementsStatus = 200
})

// 说明：版本比较函数 cmpVersion/parseVersion 位于 public/app.js（浏览器端），
// 不在 gateway.js 进程内；按任务约束不为它引入 vm/DOM 模拟，因此这里只覆盖
// 网关侧的 /update.json 版本兼容输出（rc 后缀剥离逻辑）。

test('CUA manual capture permits authorized public POST only; the gateway controls mode and window selection',async()=>{
  const url=base+'/remote/api/cua-snapshot?sessionId=fixture'
  const headers=authHeaders({'x-dsh-remote-client':'cua-direct','x-forwarded-for':'203.0.113.1'})
  const post={headers,method:'POST'}
  assert.equal((await fetch(url,{method:'POST'})).status,401)
  assert.equal((await fetch(url,{headers})).status,403)
  for(const q of ['&live=1','&sessionId=other','&windowId=5','&shot=1']) assert.equal((await fetch(url+q,post)).status,403)
  assert.deepEqual(await (await fetch(url,post)).json(),{client:'cua-shot-public'})
  assert.deepEqual(await (await fetch(url,{method:'POST',headers:authHeaders()})).json(),{client:'cua-shot-local'})
})
