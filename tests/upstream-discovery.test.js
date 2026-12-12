'use strict'

/**
 * 上游发现（DSH 随机端口）
 *
 * 现场背景：Windows 登录自启动会在 DSH 之前拉起网关，launch.json 里固化的是
 * 上一次会话的 DSH 端口。DSH 桌面版每次启动都换随机回环端口，插件把真实地址
 * 写进 dsh-launch.json，但只有插件自己的热切换会通知网关。这里覆盖网关侧：
 *   - 配置的上游已死、launch 配置里的新地址存活 → 自动采用（不依赖客户端请求）
 *   - DSH 从未应答 → /health 给出 starting/stopped 而不是笼统的"无响应"
 *   - launch 配置不可用（非回环 / 端口非法）→ 不采用
 *
 * 隔离：HOME/USERPROFILE/DSH_REMOTE_FS_ROOT 指向临时目录，固定 TOKEN，
 * 清空代理变量，更新检查与公告都指向本机不可达端口。
 */

const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { once } = require('node:events')

const ROOT = path.join(__dirname, '..')
const GATEWAY = path.join(ROOT, 'gateway.js')
const TOKEN = 'test-token'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-discovery-'))
const children = new Set()
const servers = new Set()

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

/** Minimal DSH stand-in: only the health path the gateway probes has to answer. */
function startFakeDsh() {
  return new Promise((resolve, reject) => {
    const sockets = new Set()
    const server = http.createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<html><body>dsh</body></html>')
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      servers.add({ server, sockets })
      resolve({ server, sockets, port: server.address().port })
    })
  })
}

async function stopFakeDsh(fake) {
  for (const socket of fake.sockets) socket.destroy()
  await new Promise(resolve => fake.server.close(resolve))
  for (const entry of servers) {
    if (entry.server === fake.server) servers.delete(entry)
  }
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
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      NO_PROXY: '*',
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

async function readHealth(base) {
  const response = await fetch(base + '/health', { signal: AbortSignal.timeout(2000) })
  return response.json()
}

async function waitFor(fn, timeoutMs = 10000, label = 'condition') {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) { last = error }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('timed out waiting for ' + label + (last ? ': ' + last.message : ''))
}

async function waitHealth(base) {
  await waitFor(async () => {
    try { return (await readHealth(base)).ok === true } catch { return false }
  }, 10000, 'gateway health')
}

after(async () => {
  for (const child of children) await stopGateway(child)
  for (const fake of [...servers]) await stopFakeDsh(fake)
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

test('adopts the reachable origin recorded in the DSH launch config', async () => {
  const fake = await startFakeDsh()
  const deadPort = await freePort()
  const launchFile = path.join(tmpRoot, 'launch-live.json')
  fs.writeFileSync(launchFile, JSON.stringify({ version: 1, upstream: `http://127.0.0.1:${fake.port}` }))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({
    PORT: String(port),
    HOST: '127.0.0.1',
    DSH_UPSTREAM: `http://127.0.0.1:${deadPort}`,
    DSH_REMOTE_DSH_LAUNCH_FILE: launchFile,
    GATEWAY_UPSTREAM_DISCOVERY_MS: '200',
  })
  try {
    await waitHealth(base)
    const state = await waitFor(async () => {
      const health = await readHealth(base)
      return health.upstream === `http://127.0.0.1:${fake.port}` ? health : null
    }, 10000, 'launch-config upstream adoption')
    assert.equal(state.upstreamSource, 'launch-file')
    assert.equal(state.upstreamPhase, 'ready')
    assert.equal(state.upstreamReachable, true)
    assert.equal(state.upstreamEverReachable, true)
    assert.equal(state.status, 'degraded') // collectors are still settling; upstream is up
  } finally {
    await stopGateway(child)
    await stopFakeDsh(fake)
  }
})

test('reports a starting phase while DSH has never answered', async () => {
  const deadPort = await freePort()
  const otherDeadPort = await freePort()
  const launchFile = path.join(tmpRoot, 'launch-dead.json')
  fs.writeFileSync(launchFile, JSON.stringify({ version: 1, upstream: `http://127.0.0.1:${otherDeadPort}` }))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({
    PORT: String(port),
    HOST: '127.0.0.1',
    DSH_UPSTREAM: `http://127.0.0.1:${deadPort}`,
    DSH_REMOTE_DSH_LAUNCH_FILE: launchFile,
    GATEWAY_UPSTREAM_DISCOVERY_MS: '200',
    GATEWAY_UPSTREAM_STARTING_GRACE_MS: '60000',
  })
  try {
    await waitHealth(base)
    const state = await waitFor(async () => {
      const health = await readHealth(base)
      return health.upstreamPhase !== 'checking' ? health : null
    }, 10000, 'upstream phase')
    assert.equal(state.upstream, `http://127.0.0.1:${deadPort}`)
    assert.equal(state.upstreamSource, 'env')
    assert.equal(state.upstreamReachable, false)
    assert.equal(state.upstreamEverReachable, false)
    assert.equal(state.upstreamPhase, 'starting')
  } finally {
    await stopGateway(child)
  }
})

test('downgrades a never-reachable upstream to stopped after the grace window', async () => {
  const deadPort = await freePort()
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({
    PORT: String(port),
    HOST: '127.0.0.1',
    DSH_UPSTREAM: `http://127.0.0.1:${deadPort}`,
    DSH_REMOTE_DSH_LAUNCH_FILE: path.join(tmpRoot, 'launch-missing.json'),
    GATEWAY_UPSTREAM_STARTING_GRACE_MS: '5000',
  })
  try {
    await waitHealth(base)
    const state = await waitFor(async () => {
      const health = await readHealth(base)
      return health.upstreamPhase === 'stopped' ? health : null
    }, 15000, 'stopped phase')
    assert.equal(state.upstreamReachable, false)
    assert.equal(state.upstreamEverReachable, false)
  } finally {
    await stopGateway(child)
  }
})

test('ignores launch configs that are not a usable loopback origin', async () => {
  const deadPort = await freePort()
  const launchFile = path.join(tmpRoot, 'launch-invalid.json')
  fs.writeFileSync(launchFile, JSON.stringify({ version: 1, upstream: 'http://127.0.0.1:undefined' }))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({
    PORT: String(port),
    HOST: '127.0.0.1',
    DSH_UPSTREAM: `http://127.0.0.1:${deadPort}`,
    DSH_REMOTE_DSH_LAUNCH_FILE: launchFile,
    GATEWAY_UPSTREAM_DISCOVERY_MS: '200',
  })
  try {
    await waitHealth(base)
    // Give discovery a few rounds to prove it did not adopt the malformed origin.
    await new Promise(resolve => setTimeout(resolve, 600))
    const state = await readHealth(base)
    assert.equal(state.upstream, `http://127.0.0.1:${deadPort}`)
    assert.equal(state.upstreamSource, 'env')
  } finally {
    await stopGateway(child)
  }
})

test('keeps a configured upstream that is already reachable', async () => {
  const fake = await startFakeDsh()
  const otherDeadPort = await freePort()
  const launchFile = path.join(tmpRoot, 'launch-other.json')
  fs.writeFileSync(launchFile, JSON.stringify({ version: 1, upstream: `http://127.0.0.1:${otherDeadPort}` }))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = startGateway({
    PORT: String(port),
    HOST: '127.0.0.1',
    DSH_UPSTREAM: `http://127.0.0.1:${fake.port}`,
    DSH_REMOTE_DSH_LAUNCH_FILE: launchFile,
    GATEWAY_UPSTREAM_DISCOVERY_MS: '200',
  })
  try {
    await waitHealth(base)
    const state = await waitFor(async () => {
      const health = await readHealth(base)
      return health.upstreamPhase === 'ready' ? health : null
    }, 10000, 'ready phase')
    assert.equal(state.upstream, `http://127.0.0.1:${fake.port}`)
    assert.equal(state.upstreamSource, 'env')
    assert.equal(state.upstreamEverReachable, true)
  } finally {
    await stopGateway(child)
    await stopFakeDsh(fake)
  }
})
