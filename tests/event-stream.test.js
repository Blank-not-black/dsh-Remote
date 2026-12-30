'use strict'

/**
 * 事件流（SSE）
 *
 * 手机后台只需要一条不反复重握手的通道。这里覆盖网关侧的最小契约：
 *   - 未认证 401、kind 非法 400、并发上限 503
 *   - 连接先收到注释帧 :connected，随后一帧 event: batch（复用 poll 的 payload 形状）
 *   - 心跳 :hb 在配置周期内到达
 *
 * 上游事件的真流式转发由 tests/gateway.test.js 的假 DSH 覆盖；本文件不依赖上游。
 */

const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { once } = require('node:events')

const ROOT = path.join(__dirname, '..')
const GATEWAY = path.join(ROOT, 'gateway.js')
const TOKEN = 'test-token'
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-sse-'))
const children = new Set()
const streams = new Set()

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

function startGateway(env) {
  const child = spawn(process.execPath, [GATEWAY], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: tmpRoot,
      USERPROFILE: tmpRoot,
      TOKEN,
      TOKEN_FILE: path.join(tmpRoot, 'token'),
      DSH_REMOTE_FS_ROOT: tmpRoot,
      DSH_REMOTE_DSH_CONTROL_MODE: 'disabled',
      DSH_REMOTE_ANNOUNCEMENTS_URL: 'http://127.0.0.1:1/announcements.json',
      DSH_REMOTE_FEEDBACK_URL: 'http://127.0.0.1:1/submit',
      UPDATE_CHECK_URL: 'http://127.0.0.1:1/update',
      UPDATE_INTERVAL_MS: '3600000',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  children.add(child)
  return child
}

async function stopGateway(child) {
  if (!child || child.exitCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([once(child, 'exit').then(() => {}), new Promise(resolve => setTimeout(resolve, 2000))])
  children.delete(child)
}

async function waitHealth(base) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + '/health', { signal: AbortSignal.timeout(500) })
      if (response.ok) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error('gateway did not become healthy')
}

async function openStream(url, headers = { authorization: 'Bearer ' + TOKEN }) {
  const controller = new AbortController()
  const response = await fetch(url, { headers, signal: controller.signal, cache: 'no-store' })
  streams.add(controller)
  return { controller, response }
}

/** Accumulate text until `predicate` matches or the budget runs out. */
async function readText(response, predicate, timeoutMs = 8000) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now()
      const chunk = await Promise.race([
        reader.read(),
        new Promise(resolve => setTimeout(() => resolve(null), Math.max(1, remaining))),
      ])
      if (!chunk || chunk.done) break
      text += decoder.decode(chunk.value, { stream: true })
      if (predicate(text)) return text
    }
  } finally {
    try { await reader.cancel() } catch {}
  }
  return text
}

after(async () => {
  for (const controller of streams) { try { controller.abort() } catch {} }
  for (const child of children) await stopGateway(child)
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

test('the event stream requires authentication and a valid kind', async () => {
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({ PORT: String(port), HOST: '127.0.0.1', DSH_UPSTREAM: `http://127.0.0.1:${await freePort()}` })
  try {
    await waitHealth(base)
    const unauthorized = await fetch(base + '/api/events.stream?kind=mux', { signal: AbortSignal.timeout(3000) })
    assert.equal(unauthorized.status, 401)
    await unauthorized.body.cancel()
    const badKind = await fetch(base + '/api/events.stream?kind=nope', {
      headers: { authorization: 'Bearer ' + TOKEN }, signal: AbortSignal.timeout(3000),
    })
    assert.equal(badKind.status, 400)
    await badKind.body.cancel()
  } finally {
    await stopGateway(child)
  }
})

test('the stream replays a batch frame and keeps the connection alive with heartbeats', async () => {
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({
    PORT: String(port),
    HOST: '127.0.0.1',
    DSH_UPSTREAM: `http://127.0.0.1:${await freePort()}`,
    GATEWAY_EVENT_STREAM_HEARTBEAT_MS: '5000',
  })
  try {
    await waitHealth(base)
    const { controller, response } = await openStream(base + '/api/events.stream?kind=mux&since=0&pending=1')
    try {
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type') || '', /text\/event-stream/)
      const text = await readText(response, value => value.includes(':hb'))
      assert.match(text, /:connected/)
      const batchLine = text.split('\n').find(line => line.startsWith('data: '))
      assert.ok(batchLine, 'a batch frame must be delivered first')
      const payload = JSON.parse(batchLine.slice('data: '.length))
      assert.equal(payload.ok, true)
      assert.equal(payload.kind, 'mux')
      assert.equal(payload.latestSeq, 0)
      assert.deepEqual(payload.events, [])
      assert.match(text, /event: batch/)
      assert.match(text, /:hb/, 'a heartbeat comment must keep proxies from idling out')
    } finally {
      controller.abort()
    }
  } finally {
    await stopGateway(child)
  }
})

test('the stream refuses work beyond the configured client cap', async () => {
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({
    PORT: String(port),
    HOST: '127.0.0.1',
    DSH_UPSTREAM: `http://127.0.0.1:${await freePort()}`,
    GATEWAY_EVENT_STREAM_MAX_CLIENTS: '1',
    GATEWAY_EVENT_STREAM_HEARTBEAT_MS: '5000',
  })
  try {
    await waitHealth(base)
    const first = await openStream(base + '/api/events.stream?kind=mux&since=0')
    try {
      assert.equal(first.response.status, 200)
      // Keep the first stream open (unread body) so the server still counts it.
      await new Promise(resolve => setTimeout(resolve, 300))
      const second = await openStream(base + '/api/events.stream?kind=mux&since=0')
      assert.equal(second.response.status, 503)
      await second.response.body.cancel()
    } finally {
      first.controller.abort()
    }
  } finally {
    await stopGateway(child)
  }
})

test('a direct client negotiates the gateway stream and resets an expired cursor', async () => {
  const { checkEventPoll, RealtimeStreams } = require('../public/network.js')
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const child = startGateway({ PORT: String(port), HOST: '127.0.0.1', DSH_UPSTREAM: 'http://127.0.0.1:' + await freePort() })
  try {
    await waitHealth(base)
    const pollUrl = () => base + '/api/events.poll'
    const headers = () => ({ authorization: 'Bearer ' + TOKEN })
    const reply = await checkEventPoll(pollUrl(), headers(), 'mux', AbortSignal.timeout(5000))
    assert.equal(reply.eventsStream, true)
    const client = new RealtimeStreams({ pollUrl, headers })
    client.channels.mux.eventsStream = reply.eventsStream
    const controller = new AbortController()
    const pages = []
    await client.recoverStream('mux', {}, { muxEpoch: 'old', mux: 42 }, controller.signal,
      () => !controller.signal.aborted, page => { pages.push(page); controller.abort() })
    assert.equal(pages.length, 1)
    assert.equal(pages[0].reset, true)
  } finally {
    await stopGateway(child)
  }
})
