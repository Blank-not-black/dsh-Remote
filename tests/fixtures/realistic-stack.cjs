'use strict'

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..', '..')
const GATEWAY = path.join(ROOT, 'gateway.js')
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const DEFAULT_TOKEN = 'realistic-user-flow-test-token'
const TEST_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII='
const HEALTH_TIMEOUT_MS = 7000
const HEALTH_PROBE_TIMEOUT_MS = 500
const PORT_ATTEMPTS = 3
const CHILD_STOP_TIMEOUT_MS = 2000
const SERVER_CLOSE_TIMEOUT_MS = 2000

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function childExited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null
}

function waitForChildExit(child, timeoutMs) {
  if (childExited(child)) return Promise.resolve(true)
  return new Promise(resolve => {
    let settled = false
    const done = value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('exit', onExit)
      resolve(value)
    }
    const onExit = () => done(true)
    const timer = setTimeout(() => done(childExited(child)), timeoutMs)
    child.once('exit', onExit)
  })
}

function waitForChildStreams(child, timeoutMs) {
  const streams = [child?.stdout, child?.stderr].filter(stream => stream && !stream.destroyed && !stream.closed)
  if (!streams.length) return Promise.resolve()
  return new Promise(resolve => {
    let remaining = streams.length
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    for (const stream of streams) stream.once('close', () => { if (--remaining === 0) done() })
  })
}

// Always reap the child and drop its pipes so a failed startup cannot keep the
// test runner alive. Windows maps both signals to TerminateProcess.
async function terminateChild(child) {
  if (!child) return
  if (!childExited(child)) {
    try { child.kill('SIGTERM') } catch {}
    if (!(await waitForChildExit(child, CHILD_STOP_TIMEOUT_MS))) {
      try { child.kill('SIGKILL') } catch {}
      await waitForChildExit(child, CHILD_STOP_TIMEOUT_MS)
    }
  }
  // Let the final buffered stderr lines drain into logs() before dropping pipes.
  await waitForChildStreams(child, 200)
  try { child.stdout?.destroy() } catch {}
  try { child.stderr?.destroy() } catch {}
}

// Bounded close: destroy tracked sockets first, then wait for close() without
// letting a stuck keep-alive connection hang the whole test process.
function closeServer(server, sockets = []) {
  return new Promise(resolve => {
    if (!server) return resolve()
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, SERVER_CLOSE_TIMEOUT_MS)
    for (const socket of sockets) {
      try { socket.destroy() } catch {}
    }
    try { server.closeAllConnections?.() } catch {}
    try { server.close(done) } catch { done() }
  })
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function wsAccept(key) {
  return crypto.createHash('sha1').update(String(key || '') + WS_GUID).digest('base64')
}

function encodeWsFrame(opcode, payload) {
  const body = Buffer.from(payload || '')
  let header
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length])
  } else if (body.length <= 0xffff) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(body.length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(body.length), 2)
  }
  return Buffer.concat([header, body])
}

function encodeWsJson(value) {
  return encodeWsFrame(0x1, JSON.stringify(value))
}

function attachAutoPong(socket, onMessage) {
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
        length = Number(pending.readBigUInt64BE(2))
        offset = 10
      }
      const masked = (second & 0x80) !== 0
      const maskOffset = offset
      if (masked) offset += 4
      if (pending.length < offset + length) return
      let payload = pending.subarray(offset, offset + length)
      if (masked) {
        const mask = pending.subarray(maskOffset, maskOffset + 4)
        const decoded = Buffer.alloc(length)
        for (let i = 0; i < length; i++) decoded[i] = payload[i] ^ mask[i % 4]
        payload = decoded
      }
      pending = pending.subarray(offset + length)
      const opcode = first & 0x0f
      if (opcode === 0x1 && onMessage) onMessage(JSON.parse(payload.toString('utf8')))
      if (opcode === 0x9 && !socket.destroyed) socket.write(encodeWsFrame(0xA, payload))
      if (opcode === 0x8) socket.end()
    }
  })
}

async function readJson(req) {
  let body = ''
  for await (const chunk of req) body += chunk
  return body ? JSON.parse(body) : {}
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

function rpcValue(method, payload, state) {
  const session = state.sessions[0]
  switch (method) {
    case 'session.list': return { items: state.sessions }
    case 'session.history': return { events: state.history.map(event => ({ event })), hasMore: false }
    case 'session.create': {
      const workspace = state.workspaces.find(item => item.workspaceId === payload.workspaceId)
      const created = { ...session, sessionId: `session-created-${state.createdSessions + 1}`, cwd: workspace?.path || payload.cwd || '/tmp/workbench/new-project' }
      state.createdSessions++
      state.sessions.unshift(created)
      if (workspace) workspace.sessionIds.unshift(created.sessionId)
      return { sessionId: created.sessionId }
    }
    case 'session.fork': {
      const parent = state.sessions.find(item => item.sessionId === payload.sessionId)
      const child = { ...parent, sessionId: `session-fork-${++state.createdSessions}`, origin: 'fork', parentSessionId: payload.sessionId, running: false }
      state.sessions.unshift(child)
      return { sessionId: child.sessionId }
    }
    case 'session.prompt': return { accepted: true }
    case 'session.cancel': return { accepted: true }
    case 'session.selectModel': return { accepted: true, model: payload.model }
    case 'host.describe': return {
      version: 'test-dsh-1.0.0',
      models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', reasoningEfforts: ['low', 'high'] }],
    }
    case 'workspace.list': return {
      items: state.workspaces,
      archivedSessionIds: state.archivedSessionIds,
    }
    case 'workspace.create': {
      const existing = state.workspaces.find(item => item.path === payload.path)
      if (existing) return { workspace: existing }
      const workspace = { workspaceId: `workspace-created-${state.workspaces.length + 1}`, path: payload.path, title: path.basename(payload.path), sessionIds: [] }
      state.workspaces.push(workspace)
      return { workspace }
    }
    case 'workspace.archiveSession':
      if (!state.archivedSessionIds.includes(payload.sessionId)) state.archivedSessionIds.push(payload.sessionId)
      return { archived: true }
    case 'goal.edit': return { accepted: true }
    case 'goal.pause': return { accepted: true }
    case 'goal.resume': return { accepted: true }
    case 'goal.complete': return { accepted: true }
    case 'goal.clear': return { accepted: true }
    case 'subagent.list': return state.subagents?.[payload.parentSessionId] || { entries: payload.parentSessionId === 'session-1' ? [{ id: 'child-1', label: '测试子任务', mode: 'continuable', activity: 'running', hasChildren: true }] : payload.parentSessionId === 'child-1' ? [{ id: 'grandchild-1', label: '资料核对', mode: 'one-shot', activity: 'inactive', hasChildren: false }, { kind: 'diagnostic', id: 'unavailable-1', reason: 'unavailable' }] : [] }
    case 'subagent.interrupt': return { accepted: true }
    default: return { accepted: true, echo: payload }
  }
}

async function createDshServer(port, tmpRoot, records, options = {}) {
  let seq = 10
  const sockets = { mux: new Set(), host: new Set(), modern: new Set() }
  const modernEventStreams = new Map()
  const state = {
    tmpRoot,
    createdSessions: 0,
    eventClientCount: 0,
    archivedSessionIds: [],
    workspaces: [
      { workspaceId: 'workspace-1', path: path.join(tmpRoot, 'project-one'), title: 'project-one', sessionIds: ['session-1', 'session-child-1'] },
      { workspaceId: 'workspace-2', path: path.join(tmpRoot, 'nested', 'a-very-long-workspace-path', 'project-two'), title: 'project-two', sessionIds: [] },
    ],
    sessions: [
      {
        sessionId: 'session-1', cwd: path.join(tmpRoot, 'project-one'), running: false, updatedAt: Date.now(),
        projections: { asOfSeq: 1, values: {
          title: '真实功能测试会话',
          goal: { id: 'goal-1', revision: 1, phase: 'active', objective: '验证全部用户功能' },
          todos: { items: [{ content: '发送与接收消息', status: 'in_progress' }] },
        } },
      },
      {
        sessionId: 'session-child-1', parentSessionId: 'session-1', origin: 'subagent',
        cwd: path.join(tmpRoot, 'project-one'), running: true, updatedAt: Date.now() - 1000,
        projections: { asOfSeq: 1, values: { title: '内部子代理碎片' } },
      },
    ],
    history: [
      { seq: 1, type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '历史用户文本' }] } },
      { seq: 2, type: 'assistant/message', data: { role: 'assistant', content: [
        { type: 'text', text: '历史回复文本' },
        { type: 'image', mediaType: 'image/png', data: TEST_PNG_BASE64 },
      ] } },
    ],
  }

  function broadcast(kind, payload, rpcId = `server-${Date.now()}`) {
    const frame = encodeWsJson({ rpcId, payload })
    for (const socket of sockets[kind]) if (!socket.destroyed) socket.write(frame)
  }

  function broadcastSessionEvent(event) {
    state.history.push(event)
    broadcast('mux', { type: 'session/event', sessionId: 'session-1', event })
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === '/') return json(res, 200, { ok: true, service: 'realistic-fake-dsh' })
      if (options.sessionFile && req.url.startsWith('/remote/api/session-file?')) return await options.sessionFile(req, res)
      if (options.modernEvents && req.url === '/api/session/list' && req.method === 'POST') {
        await readJson(req)
        return json(res, 200, { result: { ok: true, value: { items: state.sessions } } })
      }
      if (req.url === '/api/respond') {
        const body = await readJson(req)
        records.responses.push(body)
        return json(res, 200, { accepted: true })
      }
      if (!req.url.startsWith('/api/')) return json(res, 404, { error: 'not-found' })
      const body = await readJson(req)
      records.requests.push({ path: req.url, body, headers: req.headers })
      const override = await options.rpcResponse?.(body)
      if (override) return json(res, override.status, override.body)
      const method = body.method || req.url.slice('/api/'.length)
      const payload = body.payload || {}
      if (method === 'session.prompt') {
        records.prompts.push(payload)
        const userEvent = { seq: ++seq, type: 'user/message', data: { role: 'user', content: payload.content || [] } }
        const assistantEvent = { seq: ++seq, type: 'assistant/message', data: { role: 'assistant', content: [{ type: 'text', text: `已收到第 ${records.prompts.length} 条消息` }] } }
        broadcastSessionEvent(userEvent)
        setTimeout(() => broadcastSessionEvent(assistantEvent), 20)
      }
      return json(res, 200, { result: { ok: true, value: rpcValue(method, payload, state) } })
    } catch (err) {
      json(res, 400, { error: String(err?.message || err) })
    }
  })

  server.on('upgrade', (req, socket) => {
    const modern = options.modernEvents && req.url === '/api/remote.mux'
    if (options.modernEvents && !modern) return socket.destroy()
    const kind = modern ? 'modern' : req.url.includes('events.host') ? 'host' : 'mux'
    sockets[kind].add(socket)
    socket.on('close', () => {
      sockets[kind].delete(socket)
      modernEventStreams.delete(socket)
    })
    socket.on('error', () => {})
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n\r\n`
    )
    if (modern) {
      attachAutoPong(socket, frame => {
        if (frame.type !== 'open' || frame.endpoint !== '$events') return
        const clientId = 'fixture-client-' + ++state.eventClientCount
        modernEventStreams.set(socket, frame.streamId)
        socket.write(encodeWsJson({ type: 'item', streamId: frame.streamId, value: { type: 'ready', clientId, host: {} } }))
      })
      return
    }
    attachAutoPong(socket)
    const payload = kind === 'host'
      ? { type: 'host/session-status', sessionId: 'session-1', running: false }
      : { type: 'session/subscribed', sessionId: 'session-1' }
    socket.write(encodeWsJson({ rpcId: `${kind}-baseline`, payload }))
  })

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
  } catch (err) {
    for (const group of Object.values(sockets)) for (const socket of group) socket.destroy()
    await closeServer(server)
    throw err
  }
  const boundPort = server.address().port
  return {
    port: boundPort,
    state,
    broadcast,
    broadcastModernFrame(frame) {
      for (const [socket, streamId] of modernEventStreams) {
        if (socket.destroyed) continue
        socket.write(encodeWsJson({ ...frame, streamId }))
        if (frame.type === 'end' || frame.type === 'error') modernEventStreams.delete(socket)
      }
    },
    broadcastSessionEvent,
    requestApproval() {
      broadcast('mux', { type: 'approval/requested', sessionId: 'session-1', approvalId: 'approval-1', toolName: 'shell', reason: '执行测试命令' }, 'approval-rpc-1')
    },
    requestQuestion() {
      broadcast('mux', { type: 'question/requested', sessionId: 'session-1', questions: [{ id: 'choice', header: '测试问题', question: '是否继续？', options: [{ label: '继续', description: '继续测试' }], multiSelect: false }] }, 'question-rpc-1')
    },
    pushAssistant(text) {
      broadcastSessionEvent({ seq: ++seq, type: 'assistant/message', data: { role: 'assistant', content: [{ type: 'text', text }] } })
    },
    emitAgentError(sessionId, message) {
      broadcast('host', { type: 'host/agent-error', sessionId, message })
    },
    async restart() {
      await this.close()
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(boundPort,'127.0.0.1',resolve)})
    },
    async close() {
      const all = []
      for (const group of Object.values(sockets)) {
        for (const socket of group) all.push(socket)
        group.clear()
      }
      for (const socket of all) {
        try { socket.destroy() } catch {}
      }
      await closeServer(server)
    },
  }
}

async function createFeedbackCollector(port, records) {
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/submit') return json(res, 404, { error: 'not-found' })
    try {
      const body = await readJson(req)
      records.feedback.push(body)
      json(res, 200, { ok: true })
    } catch (err) {
      json(res, 400, { error: String(err?.message || err) })
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  }).catch(async err => {
    await closeServer(server)
    throw err
  })
  return { port: server.address().port, close: () => closeServer(server) }
}

async function createMobileUiProxy(port, gatewayPort, dsh, records) {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'))
  const proxySockets = new Set()
  const track = socket => {
    proxySockets.add(socket)
    socket.once('close', () => proxySockets.delete(socket))
    return socket
  }
  const server = http.createServer((req, res) => {
    if (req.url === '/__test__/records' && req.method === 'GET') return json(res, 200, records)
    if (req.url === '/__test__/approval' && req.method === 'POST') {
      dsh.requestApproval()
      return json(res, 200, { ok: true })
    }
    if (req.url === '/__test__/question' && req.method === 'POST') {
      dsh.requestQuestion()
      return json(res, 200, { ok: true })
    }
    if (req.url === '/mobile' || req.url.startsWith('/mobile?')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': indexHtml.length })
      res.end(indexHtml)
      return
    }
    const upstream = http.request({
      hostname: '127.0.0.1', port: gatewayPort, method: req.method, path: req.url, headers: req.headers,
    }, upstreamRes => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers)
      upstreamRes.pipe(res)
    })
    upstream.on('error', err => json(res, 502, { error: err.message }))
    upstream.once('socket', track)
    req.pipe(upstream)
  })
  server.on('connection', track)
  server.on('upgrade', (req, socket, head) => {
    const upstream = track(net.connect(gatewayPort, '127.0.0.1', () => {
      let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`
      for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`
      upstream.write(raw + '\r\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    }))
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
  } catch (err) {
    await closeServer(server, proxySockets)
    throw err
  }
  return { port: server.address().port, close: () => closeServer(server, proxySockets) }
}

async function createRealisticStack(options = {}) {
  const token = options.token || DEFAULT_TOKEN
  const records = { requests: [], prompts: [], responses: [], feedback: [] }
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-realistic-'))
  let dsh = null
  let feedback = null
  let mobileProxy = null
  let gateway = null
  let gatewayPort = 0
  let logs = ''
  let lastHealth = 'none'
  let spawnError = null
  let startGateway = null
  let stopped = false
  let stopping = null

  // Diagnostics must stay bounded and must never echo the fixture token or the
  // complete child log (the log is intentionally captured for stack.logs()).
  const redact = value => {
    let text = String(value ?? '')
    if (token) text = text.split(token).join('[token]')
    text = text.replace(/(Bearer\s+)[^\s,;]+/gi, '$1[token]')
    text = text.replace(/([?&]token=)[^&\s]+/gi, '$1[token]')
    text = text.replace(/(["']?(?:token|TOKEN|authorization)["']?\s*[:=]\s*["']?)[^\s,"'}]+/g, '$1[token]')
    return text
  }
  const bounded = (value, max = 400) => {
    const text = redact(value).replace(/\s+/g, ' ').trim()
    return text.length > max ? '…' + text.slice(-max) : text
  }
  // A cleanup failure must be visible without replacing the original setup error.
  const attachCleanupFailure = (error, cleanupError) => {
    try {
      error.cleanupError = cleanupError
      error.message = `${error.message}\ncleanup failed: ${bounded(cleanupError?.message || cleanupError, 300)}`
    } catch {}
    return error
  }

  const stop = () => {
    if (stopping) return stopping
    stopped = true
    stopping = (async () => {
      await terminateChild(gateway)
      gateway = null
      const closers = []
      if (dsh) closers.push(Promise.resolve().then(() => dsh.close()).catch(() => {}))
      if (feedback) closers.push(Promise.resolve().then(() => feedback.close()).catch(() => {}))
      if (mobileProxy) closers.push(Promise.resolve().then(() => mobileProxy.close()).catch(() => {}))
      await Promise.all(closers)
      // Windows can briefly hold files (AV/indexer); retry and surface real failures.
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    })()
    return stopping
  }

  try {
    fs.mkdirSync(path.join(tmpRoot, 'project-one'), { recursive: true })
    fs.mkdirSync(path.join(tmpRoot, 'nested', 'a-very-long-workspace-path', 'project-two'), { recursive: true })
    fs.writeFileSync(path.join(tmpRoot, 'sample.txt'), '真实文件下载内容')
    fs.writeFileSync(path.join(tmpRoot, 'sample.md'), '# 真实预览\n\n**Markdown** 内容')
    const announcementsFile = path.join(tmpRoot, 'announcements.json')
    fs.writeFileSync(announcementsFile, JSON.stringify({ items: [{
      id: 'test-next-update', title: '下一步更新投票', content: '请选择优先方向。',
      poll: { id: 'test-roadmap-poll', question: '你更希望优先改进什么？', options: [
        { id: 'stability', label: '连接稳定性' }, { id: 'files', label: '文件能力' },
      ] },
    }] }))
    dsh = await createDshServer(0, tmpRoot, records, options)
    feedback = options.publicFeedback || options.feedbackUrl ? null : await createFeedbackCollector(0, records)
    gatewayPort = await getFreePort()
    const env = {
      ...process.env,
      HOME: tmpRoot,
      USERPROFILE: tmpRoot,
      DSH_HOME: tmpRoot,
      HOST: '127.0.0.1',
      TOKEN: token,
      TOKEN_FILE: path.join(tmpRoot, 'token'),
      DSH_REMOTE_DEVICE_KEYS: path.join(tmpRoot, 'device-keys.json'),
      DSH_REMOTE_HARMONY_PUSH_CONFIG: '',
      DSH_UPSTREAM: `http://127.0.0.1:${dsh.port}`,
      DSH_REMOTE_FS_ROOT: tmpRoot,
      DSH_REMOTE_NOTES: path.join(tmpRoot, 'notes.json'),
      DSH_REMOTE_WORKBENCH: path.join(tmpRoot, 'workbench.json'),
      DSH_REMOTE_HANDOFF: path.join(tmpRoot, 'handoff.json'),
      DSH_REMOTE_ANNOUNCEMENTS_FILE: announcementsFile,
      DSH_REMOTE_ANNOUNCEMENTS_URL: '',
      DSH_REMOTE_DSH_SERVICE: 'invalid realistic test service',
      GATEWAY_WS_UPGRADE_TIMEOUT_MS: '1000',
      GATEWAY_UPSTREAM_TIMEOUT_MS: '1000',
      GATEWAY_WS_PING_MS: '1000',
      GATEWAY_WS_PONG_TIMEOUT_MS: '3000',
      UPDATE_CHECK_URL: 'http://127.0.0.1:1/update',
      UPDATE_INTERVAL_MS: '3600000',
      UPDATE_PROXY: '',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*',
      ...options.gatewayEnvironment?.(tmpRoot),
    }
    delete env.NODE_USE_ENV_PROXY
    if (options.feedbackUrl) env.DSH_REMOTE_FEEDBACK_URL = options.feedbackUrl
    else if (feedback) env.DSH_REMOTE_FEEDBACK_URL = `http://127.0.0.1:${feedback.port}/submit`
    else delete env.DSH_REMOTE_FEEDBACK_URL
    delete env.http_proxy
    delete env.https_proxy
    delete env.all_proxy
    const capture = chunk => { logs = (logs + chunk.toString()).slice(-12000) }
    const launchGateway = () => {
      lastHealth = 'none'
      spawnError = null
      const child = spawn(process.execPath, [...(options.gatewayNodeArgs ?? []), GATEWAY], {
        cwd: ROOT, env: { ...env, PORT: String(gatewayPort) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stdout.on('data', capture)
      child.stderr.on('data', capture)
      child.once('error', error => { spawnError = error })
      return child
    }
    // Only the gateway's documented EADDRINUSE exit code (78) triggers a retry.
    const isPortConflict = child => child?.exitCode === 78
    const gatewayFailure = (child, reason) => {
      const exitCode = child && Number.isInteger(child.exitCode) ? child.exitCode : null
      const signal = child?.signalCode || null
      const lines = ['gateway failed to become healthy', `port=${gatewayPort}`]
      if (child?.pid) lines.push(`pid=${child.pid}`)
      lines.push(`exitCode=${exitCode === null ? 'running' : exitCode}`)
      if (signal) lines.push(`signal=${signal}`)
      if (reason) lines.push(`reason=${reason}`)
      lines.push(`lastHealth=${bounded(lastHealth, 300) || 'none'}`)
      if (spawnError) lines.push(`spawnError=${bounded(spawnError.code || spawnError.message, 160)}`)
      const error = new Error(lines.join('\n'))
      error.exitCode = exitCode
      error.port = gatewayPort
      return error
    }
    const waitForGatewayAttempt = async child => {
      const startedAt = Date.now()
      while (Date.now() - startedAt < HEALTH_TIMEOUT_MS) {
        if (spawnError) return { reason: 'spawn-error' }
        if (childExited(child)) {
          await waitForChildStreams(child, 100)
          return { reason: isPortConflict(child) ? 'port-conflict' : 'exited' }
        }
        const remaining = HEALTH_TIMEOUT_MS - (Date.now() - startedAt)
        try {
          const res = await fetch(`http://127.0.0.1:${gatewayPort}/health`, {
            headers: { connection: 'close' },
            signal: AbortSignal.timeout(Math.max(50, Math.min(HEALTH_PROBE_TIMEOUT_MS, remaining))),
          })
          if (!res.ok) lastHealth = `http-${res.status}`
          else {
            const health = await res.json().catch(() => null)
            if (!health) lastHealth = 'invalid-json'
            else {
              lastHealth = `ok=${!!health.ok} pid=${health.pid} upstreamOk=${!!health.upstreamOk} mux=${!!health.events?.mux?.connected} host=${!!health.events?.host?.connected}`
              if (health.pid === child.pid && health.upstreamOk
                && (options.waitForEvents === false || (health.events?.mux?.connected && health.events?.host?.connected))) {
                return { ok: true }
              }
            }
          }
        } catch (err) {
          lastHealth = `probe-error ${err?.name || 'Error'}: ${String(err?.message || err).slice(0, 160)}`
        }
        if (childExited(child)) continue
        await delay(Math.min(50, Math.max(1, HEALTH_TIMEOUT_MS - (Date.now() - startedAt))))
      }
      if (childExited(child)) {
        await waitForChildStreams(child, 100)
        return { reason: isPortConflict(child) ? 'port-conflict' : 'exited' }
      }
      return { reason: 'timeout' }
    }
    startGateway = async ({ allowPortRetry }) => {
      const attempts = allowPortRetry ? PORT_ATTEMPTS : 1
      for (let attempt = 1; attempt <= attempts; attempt++) {
        gateway = launchGateway()
        const result = await waitForGatewayAttempt(gateway)
        if (result.ok) return gateway
        if (result.reason === 'port-conflict' && attempt < attempts) {
          // A stale free-port probe is the one failure worth retrying: clean up
          // the failed child, pick a fresh port, and keep the same services.
          await terminateChild(gateway)
          gateway = null
          gatewayPort = await getFreePort()
          continue
        }
        throw gatewayFailure(gateway, result.reason)
      }
      throw gatewayFailure(gateway, 'timeout')
    }

    await startGateway({ allowPortRetry: true })
    mobileProxy = await createMobileUiProxy(0, gatewayPort, dsh, records)
  } catch (error) {
    try { await stop() } catch (cleanupError) { attachCleanupFailure(error, cleanupError) }
    throw error
  }

  return {
    base: `http://127.0.0.1:${gatewayPort}`,
    mobileBase: `http://127.0.0.1:${mobileProxy.port}`,
    token,
    tmpRoot,
    records,
    dsh,
    logs: () => logs,
    async restartGateway() {
      if (stopped) throw new Error('Test stack is stopped')
      await terminateChild(gateway)
      gateway = null
      try {
        // A replacement owns the same origin; never drift to a new port.
        await startGateway({ allowPortRetry: false })
        return gateway.pid
      } catch (error) {
        try { await stop() } catch (cleanupError) { attachCleanupFailure(error, cleanupError) }
        throw error
      }
    },
    async stop() {
      await stop()
    },
  }
}

module.exports = { createRealisticStack, DEFAULT_TOKEN, TEST_PNG_BASE64, getFreePort }

if (require.main === module) {
  createRealisticStack().then((stack) => {
    process.stdout.write(JSON.stringify({ base: stack.base, mobileBase: stack.mobileBase, token: stack.token, tmpRoot: stack.tmpRoot }) + '\n')
    let closing = false
    const close = async () => {
      if (closing) return
      closing = true
      await stack.stop()
      process.exitCode = 0
    }
    process.on('SIGINT', close)
    process.on('SIGTERM', close)
  }).catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
}
