#!/usr/bin/env node
/**
 * DSH Remote 网关 —— 零依赖 Node 服务
 *
 * 作用:
 *   1. 静态托管 mobile web 控制台 (public/) 与管理页 (/admin)
 *   2. 把 /api/* 请求(HTTP + WebSocket)代理到本机 DSH (127.0.0.1:3080)
 *   3. Bearer Token 认证 + 已连接设备/请求状态监控
 *
 * 用法:
 *   node gateway.js                    # 默认 0.0.0.0:8787
 *   PORT=9000 TOKEN=xxx node gateway.js
 *   DSH_UPSTREAM=http://127.0.0.1:3080 node gateway.js
 *
 * 环境变量:
 *   PORT        监听端口, 默认 8787
 *   HOST        监听地址, 默认 0.0.0.0
 *   DSH_UPSTREAM  DSH web 服务地址, 默认 http://127.0.0.1:3080
 *   TOKEN       访问令牌; 不设置则读 TOKEN_FILE, 仍没有则自动生成
 *   TOKEN_FILE  令牌文件, 默认 ~/.dsh-remote/token
 *   DSH_REMOTE_DEVICE_KEYS 独立设备密钥状态文件, 默认 ~/.dsh-remote/device-keys.json
 *   DSH_REMOTE_HARMONY_PUSH_CONFIG 华为 Push Kit 服务账号 JSON 路径，留空时不发送
 *   DSH_REMOTE_FS_ROOT       文件传输额外允许根, 默认 ~, 使用系统路径分隔符配置多根
 *   DSH_REMOTE_FS_MAX_UPLOAD 上传字节上限, 默认 2147483648 (2GB)
 *   DSH_REMOTE_WORKBENCH     工作台绑定文件, 默认 ~/.dsh-remote/workbench.json
 *   DSH_REMOTE_ADVERTISE_HOSTS 额外写入配对二维码的宿主 IP/主机名, 逗号或空白分隔
 *   DSH_REMOTE_DSH_CONTROL_MODE DSH 生命周期后端: auto/systemd/windows/process/disabled
 *   DSH_REMOTE_DSH_LAUNCH_FILE 本机 DSH 启动配置, 默认 ~/.dsh-remote/dsh-launch.json
 */
'use strict'

const http = require('node:http')
const https = require('node:https')
const { execFile, spawn } = require('node:child_process')
const net = require('node:net')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { pipeline } = require('node:stream')
const { pipeline: pipelineAsync, finished } = require('node:stream/promises')

// BEGIN LINUX LOGIN VALIDATION
// Only fixed names can select a subdirectory, service or registry entry.
// Login supervisors validate the saved scope before restoring their env.
function gatewayInstance(env) {
  const value = env?.DSH_REMOTE_INSTANCE
  if (!value || value === 'default') return ''
  if (value === 'web' || value === 'desktop' || /^p-[0-9a-f]{24}$/.test(value)) return value
  throw Error('Invalid DSH_REMOTE_INSTANCE')
}
function validateLinuxLogin(config, dir, home, packaged, runtime, entry) {
  const { bundle, executable, args, env } = config
  const target = path.join(bundle, packaged ? 'gateway.exe' : 'gateway.cjs')
  if (config.version !== 1 || !path.isAbsolute(home) || dir !== path.join(home, '.dsh-remote', gatewayInstance(env), 'autostart') ||
      path.dirname(bundle) !== dir || !/^bundle-[a-f0-9]{16}$/.test(path.basename(bundle)) ||
      !fs.lstatSync(bundle).isDirectory() || !fs.lstatSync(target).isFile() ||
      !path.isAbsolute(executable) || !fs.statSync(executable).isFile() ||
      (runtime && fs.realpathSync(executable) !== fs.realpathSync(runtime)) || (entry && target !== entry) ||
      !Array.isArray(args) || args.at(-1) !== '--supervise' ||
      (packaged ? executable !== target || args.length !== 1 :
        args.length !== 2 || args[0] !== target || !fs.statSync(path.join(bundle, 'public', 'admin.html')).isFile()))
    throw Error('invalid login entry')
  if (!env || typeof env !== 'object' || Array.isArray(env) ||
      Object.entries(env).some(([key, value]) => typeof value !== 'string' || value.includes('\0') ||
        /^(NODE_OPTIONS|NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE|DSH_REMOTE_SUPERVIS.*)$/.test(key)) ||
      env.HOME !== home || env.USERPROFILE !== home || !path.isAbsolute(env.XDG_CONFIG_HOME) ||
      !env.HOST?.trim() || /\s/.test(env.HOST) || !/^[1-9]\d{0,4}$/.test(env.PORT) || Number(env.PORT) > 65535 ||
      !['http:', 'https:'].includes(new URL(env.DSH_UPSTREAM).protocol))
    throw Error('invalid login environment')
}
// END LINUX LOGIN VALIDATION

// The login supervisor must restore its private environment before reading
// any gateway settings. Workers inherit it and never reload a newer bundle.
const linuxLogin = process.platform === 'linux' && process.argv.includes('--login-config')
if (linuxLogin) {
  const bundle = path.dirname(process.pkg ? process.execPath : __filename)
  try {
    if (!process.argv.includes('--supervise')) throw Error('invalid login arguments')
    const config = JSON.parse(fs.readFileSync(path.join(bundle, '..', 'launch.json'), 'utf8'))
    validateLinuxLogin(config, path.dirname(bundle), config.env.HOME, !!process.pkg, process.execPath, process.pkg ? process.execPath : __filename)
    Object.assign(process.env, config.env)
    process.argv.splice(process.argv.indexOf('--login-config'), 1)
  } catch {
    console.error('[autostart] cannot restore launch configuration')
    process.exit(78)
  }
}

// BEGIN GENERATED RELAY HOST
const embeddedRelayHost = (() => {
const factories = {
"./registry.cjs": function(require, module, exports) {
'use strict'
// Operator-owned relay state. This is separate from every user's Remote profile.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const net = require('node:net')

function fault(code, status = 400) { return Object.assign(new Error(code), { code, status }) }
function hostname(value) {
  const name = String(value || '').toLowerCase()
  if (name.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(name)) throw fault('INVALID_HOST')
  return name
}
function publicKey(value) {
  if (typeof value !== 'string' || value.length > 1024) throw fault('INVALID_PUBLIC_KEY')
  let key
  try { key = crypto.createPublicKey(value) } catch { throw fault('INVALID_PUBLIC_KEY') }
  if (key.asymmetricKeyType !== 'ed25519') throw fault('INVALID_PUBLIC_KEY')
  return key.export({ format: 'pem', type: 'spki' }).toString()
}
const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const live = (grant, now = Date.now()) => grant && !grant.revokedAt && grant.expiresAt > now
const isEarlyTest = grant => grant?.displayPlan === 'early-test' && !grant.plan
const RENEW_WINDOW = 7 * 86400000
const SPONSOR_ORDER_WINDOW = 3 * 86400000
const SPONSOR_PACK_BYTES = 5_000_000_000
const renewalWindow = (state, grant) => state.sponsorship?.serviceOrders && grant.sponsorPeriods ? SPONSOR_ORDER_WINDOW : RENEW_WINDOW
const reserved = (row, now) => row.status === 'submitted' || row.status === 'draft' && row.reservedUntil > now
function holdsSlot(grant, now, window = RENEW_WINDOW) {
  if (grant.revokedAt) return false
  if (grant.plan === 'afdian-31' && grant.afdianPending?.length) return true
  if (live(grant, now)) return true
  const deadline = grant.expiresAt + window
  return grant.plan === 'sponsor-basic' && (window === RENEW_WINDOW ? now <= deadline : now < deadline)
}
function currentGrant(grant, now) {
  if (!grant?.sponsorPeriods) return grant
  const period = grant.sponsorPeriods.findLast(period => period.startsAt <= now)
  return { ...grant, periodStartsAt: period?.startsAt, expiresAt: period?.expiresAt ?? 0,
    serviceExpiresAt: grant.expiresAt, packIds: period?.packIds || [] }
}
function occupiedSlots(state, now) {
  const occupied = new Set(state.grants.filter(grant => holdsSlot(grant, now, renewalWindow(state, grant))).map(grant => grant.id))
  let newDrafts = 0
  for (const row of state.sponsorship?.applications || []) {
    if (!reserved(row, now) || row.order?.kind === 'packs') continue
    const grantId = row.orderGrantId || row.renewalGrantId
    if (grantId) occupied.add(grantId)
    else newDrafts++
  }
  return occupied.size + newDrafts
}
const signingText = (nonce, id, role, session = '', e2ee, fileLane = false) => Buffer.from(JSON.stringify(
  e2ee ? ['dsh-relay-e2ee-v1', nonce, id, role, session, e2ee.routeTokenHash, e2ee.policy, ...(e2ee.allowPlain === undefined ? [] : [e2ee.allowPlain]), ...(e2ee.devices === undefined ? [] : [e2ee.devices.map(d => [d.id, d.routeTokenHash, d.expiresAt])]), ...(fileLane ? ['file-lane-v1'] : [])] : ['dsh-relay-v1', nonce, id, role, session]))
// A service occupies one billing slot. Each additional computer has its own
// tenant domain, public key and tunnel, but no independent quota or clock.
function endpoints(grant) {
  return [grant, ...(grant.seats || [])]
}
function lookup(state, predicate, now) {
  for (const root of state.grants) {
    const seat = endpoints(root).find(predicate)
    if (!seat) continue
    const service = currentGrant(root, now)
    if (seat === root) return root.detachedAt ? { ...service, revokedAt: root.detachedAt } : service
    return { ...service, ...seat, serviceId: root.id, revokedAt: root.revokedAt || seat.detachedAt || null }
  }
}
function issueInState(state, { label = '', domain, expiresAt, plan, now = Date.now() } = {}) {
  if (state.grants.filter(g => live(g, now)).length >= state.maxUsers) throw fault('PILOT_FULL', 409)
  const id = crypto.randomBytes(8).toString('hex')
  const assigned = hostname(domain || `r-${id}.${state.baseDomain}`)
  if (!assigned.endsWith('.' + state.baseDomain) || assigned === new URL(state.origin).hostname || assigned === state.tunnelHost) throw fault('INVALID_TENANT_DOMAIN')
  if (state.grants.some(g => endpoints(g).some(s => s.domain === assigned))) throw fault('DOMAIN_ALREADY_ASSIGNED', 409)
  const code = `dsrp_${id}.${crypto.randomBytes(32).toString('base64url')}`
  const grant = { id, label: String(label).slice(0, 80), domain: assigned, expiresAt, createdAt: now, codeHash: digest(code), publicKey: null, revokedAt: null, ...(plan ? { plan } : {}) }
  state.grants.push(grant)
  return { code, grant }
}

class Registry {
  constructor(file, now = Date.now) { this.file = path.resolve(file); this.now = now }
  read() {
    const state = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    if (state.version !== 1 || !Array.isArray(state.grants)) throw fault('INVALID_REGISTRY', 503)
    return state
  }
  change(fn) {
    const lock = this.file + '.lock'
    let fd
    try { fd = fs.openSync(lock, 'wx', 0o600) } catch { throw fault('REGISTRY_BUSY', 503) }
    try {
      const state = this.read()
      const result = fn(state)
      const temp = this.file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
      try {
        const output = fs.openSync(temp, 'wx', 0o600)
        try { fs.writeFileSync(output, JSON.stringify(state, null, 2) + '\n'); fs.fsyncSync(output) } finally { fs.closeSync(output) }
        fs.renameSync(temp, this.file)
        if (process.platform !== 'win32') { const dir = fs.openSync(path.dirname(this.file), 'r'); try { fs.fsyncSync(dir) } finally { fs.closeSync(dir) } }
      } finally { try { fs.unlinkSync(temp) } catch {} }
      return result
    } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
  }
  static init(file, config) {
    const origin = new URL(config.origin)
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw fault('HTTPS_ORIGIN_REQUIRED')
    const baseDomain = hostname(config.baseDomain)
    const tunnelValue = config.tunnelHost || origin.hostname
    const tunnelHost = net.isIP(tunnelValue) ? tunnelValue : hostname(tunnelValue)
    const tunnelPort = Number(config.tunnelPort || origin.port || 443)
    if (!Number.isInteger(tunnelPort) || tunnelPort < 1 || tunnelPort > 65535) throw fault('INVALID_PORT')
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, JSON.stringify({ version: 1, origin: origin.origin, baseDomain, tunnelHost, tunnelPort, maxUsers: 5, grants: [] }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return new Registry(file)
  }
  issue({ label = '', domain, expiresAt }) {
    const expires = Number(expiresAt)
    if (!Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + 90 * 86400000) throw fault('INVALID_EXPIRY')
    return this.change(state => {
      if (occupiedSlots(state, Date.now()) >= state.maxUsers) throw fault('PILOT_FULL', 409)
      const { code, grant } = issueInState(state, { label, domain, expiresAt: expires })
      return { code, grant: this.view(grant) }
    })
  }
  view(grant) {
    const now = this.now(), g = currentGrant(grant, now)
    return { id: g.id, label: g.label, domain: g.domain, expiresAt: g.expiresAt, state: g.revokedAt ? 'revoked' : !live(g, now) ? 'expired' : g.publicKey ? 'bound' : 'invited', fingerprint: g.publicKey ? digest(g.publicKey) : null }
  }
  list() { return this.read().grants.map(g => this.view(g)) }
  revoke(id) {
    return this.change(state => {
      const grant = state.grants.find(g => g.id === id)
      if (!grant) throw fault('NOT_FOUND', 404)
      grant.revokedAt ||= Date.now()
      return this.view(grant)
    })
  }
  enroll(code, key, { allowAfdian = false } = {}) {
    const match = /^(dsrp|dsra)_([a-f0-9]{16})\.[A-Za-z0-9_-]{43}$/.exec(String(code || ''))
    if (!match) throw fault('INVALID_AUTHORIZATION', 403)
    const normalized = publicKey(key)
    return this.change(state => {
      const grant = state.grants.find(g => endpoints(g).some(s => s.id === match[2]))
      const seat = grant && endpoints(grant).find(s => s.id === match[2])
      const now = this.now()
      const codeHash = digest(code)
      const matchesHash = hash => /^[a-f0-9]{64}$/.test(hash || '') &&
        crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(codeHash, 'hex'))
      const activation = match[1] === 'dsra' && seat === grant ? [grant?.activation, grant?.inboxActivation].find(item => matchesHash(item?.hash)) : null
      const expected = match[1] === 'dsrp' ? seat?.codeHash : activation?.hash
      if (!seat || seat.detachedAt || grant.revokedAt || !matchesHash(expected)) throw fault('INVALID_AUTHORIZATION', 403)
      if (seat.treeFingerprint && digest(normalized) !== seat.treeFingerprint) throw fault('HOST_ALREADY_BOUND', 409)
      if (seat.publicKey && seat.publicKey !== normalized) throw fault('HOST_ALREADY_BOUND', 409)
      if (!seat.publicKey && state.grants.some(g => !g.revokedAt && (live(g, now) || g.afdianPending?.length) && endpoints(g).some(s =>
        s !== seat && !s.detachedAt && (s.publicKey === normalized || s.treeFingerprint === digest(normalized))))) throw fault('HOST_ALREADY_CONFIGURED', 409)
      if (grant.plan === 'afdian-31' && !seat.publicKey && !allowAfdian) throw fault('SALES_CLOSED', 409)
      if (grant.plan === 'afdian-31' && !seat.publicKey && (grant.afdianPending?.length || !grant.publicKey && !grant.treeBinding)) {
        if (!Array.isArray(grant.afdianPending) || !grant.afdianPending.length || grant.afdianPending.length > 3) throw fault('INVALID_AUTHORIZATION',403)
        const credits = state.afdian.orders.filter(o => o.owner === grant.afdianOwner).flatMap(o => o.units)
        let cursor = now
        for (const id of grant.afdianPending) {
          const credit = credits.find(u => u.id === id && u.hostId === grant.id && u.status === 'pending')
          if (!credit) throw fault('INVALID_AUTHORIZATION',403)
          credit.status = 'bound'
          credit.start = cursor
          cursor += 31 * 86400000
          credit.end = cursor
          grant.afdianEnds.push(cursor)
        }
        grant.afdianPending = []
        grant.expiresAt = cursor
      }
      const current = currentGrant(grant, now)
      if (!live(current, now) || !matchesHash(expected)) throw fault('INVALID_AUTHORIZATION', 403)
      if (activation && (activation.expiresAt <= now || activation.codeHash !== grant.codeHash)) throw fault('ACTIVATION_FILE_EXPIRED', 409)
      seat.publicKey = normalized
      // The first bind consumes the grant for all other hosts. The same public
      // key can recover a lost enrollment reply until the file expires.
      const display = grant.plan === 'afdian-31' ? { displayPlan: 'afdian-31', unlimited: true }
        : isEarlyTest(grant) ? { displayPlan: 'early-test' } : {}
      // Older gateways use this enrollment flag to choose the signed tunnel
      // policy. File access is instead enabled by authenticated live usage.
      return { grantId: seat.id, domain: seat.domain, expiresAt: grant.expiresAt, publicUrl: `https://${seat.domain}`, ...display, unlimited: true, fileTransfer: true, ...(grant.plan === 'sponsor-basic' ? { quotaPeriod: 'month' } : { dailyLimitBytes: Number.MAX_SAFE_INTEGER }), timezone: 'Asia/Shanghai', transport: 'https-upgrade', tunnelOrigin: state.origin, tunnelHost: state.tunnelHost, tunnelPort: state.tunnelPort }
    })
  }
  get(id) { return lookup(this.read(), s => s.id === id, this.now()) }
  byDomain(domain) { return lookup(this.read(), s => s.domain === domain, this.now()) }
}

module.exports = { endpoints, Registry, fault, hostname, publicKey, digest, live, currentGrant, isEarlyTest, signingText, issueInState, occupiedSlots, reserved, holdsSlot, renewalWindow, SPONSOR_ORDER_WINDOW, SPONSOR_PACK_BYTES, RENEW_WINDOW }
},
"./wire.cjs": function(require, module, exports) {
'use strict'
const { fault } = require('./registry.cjs')

// One bounded JSON line for each state transition, then unmodified TCP bytes.
// Pausing and unshifting the tail preserves coalesced handshake + HTTP packets.
function line(socket, timeout = 10000, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0), length = 0
    const timer = setTimeout(() => finish(fault('HANDSHAKE_TIMEOUT', 408)), timeout)
    const clean = () => { clearTimeout(timer); socket.off('data', data); socket.off('error', error); socket.off('close', closed) }
    const finish = (err, result) => { clean(); err ? reject(err) : resolve(result) }
    const error = () => finish(fault('CHANNEL_ERROR', 503))
    const closed = () => finish(fault('CHANNEL_CLOSED', 503))
    const data = chunk => {
      const end = chunk.indexOf(10)
      const count = end < 0 ? chunk.length : end
      if (length + count > maxBytes) return finish(fault('HANDSHAKE_TOO_LARGE', 413))
      if (length + count > buffered.length) {
        const next = Buffer.allocUnsafe(Math.min(maxBytes, Math.max(buffered.length * 2, length + count, 256)))
        buffered.copy(next, 0, 0, length)
        buffered = next
      }
      chunk.copy(buffered, length, 0, count)
      length += count
      if (end < 0) return
      socket.pause()
      const tail = chunk.subarray(end + 1)
      if (tail.length) socket.unshift(tail)
      try { finish(null, JSON.parse(buffered.subarray(0, length).toString('utf8'))) } catch { finish(fault('INVALID_HANDSHAKE')) }
    }
    socket.on('data', data); socket.once('error', error); socket.once('close', closed)
    socket.resume()
  })
}
function send(socket, value) { if (!socket.destroyed) socket.write(JSON.stringify(value) + '\n') }
function link(left, right) {
  left.on('error', () => right.destroy()); right.on('error', () => left.destroy())
  // pipe() ends the destination after EOF. Let its queued writes drain before closing.
  left.once('close', () => { if (!left.readableEnded) right.destroy() })
  right.once('close', () => { if (!right.readableEnded) left.destroy() })
  left.pipe(right); right.pipe(left)
  left.resume(); right.resume()
}
module.exports = { line, send, link }
},
"./options.cjs": function(require, module, exports) {
'use strict'
module.exports = function options(args) {
  const result = { _: [] }
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) result._.push(args[i])
    else {
      const key = args[i].slice(2)
      if (!key || i + 1 >= args.length || args[i + 1].startsWith('--') || Object.hasOwn(result, key)) throw new Error('Invalid CLI option')
      result[key] = args[++i]
    }
  }
  return result
}
},
"./client.cjs": function(require, module, exports) {
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const https = require('node:https')
const tls = require('node:tls')
const net = require('node:net')
const dns = require('node:dns').promises
const { EventEmitter } = require('node:events')
const { line, send, link } = require('./wire.cjs')
const { signingText, fault } = require('./registry.cjs')

function gatewayAddress(value) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw fault('LOCAL_GATEWAY_REQUIRED')
  return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 80) }
}
function enroll(origin, code, publicKey, ca) {
  return postRelay(origin, '/relay/v1/enroll', { code, publicKey }, ca)
}

function postRelay(origin, route, input, ca) {
  const url = new URL(route, origin)
  if (new URL(origin).origin !== String(origin).replace(/\/$/, '') || url.protocol !== 'https:' || url.username || url.password) return Promise.reject(fault('HTTPS_ORIGIN_REQUIRED'))
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(input))
    const request = https.request(url, { method: 'POST', ca, headers: { 'content-type': 'application/json', 'content-length': data.length }, timeout: route.startsWith('/sponsor/') ? 8000 : 12000 }, response => {
      const chunks = []; let bytes = 0
      response.on('data', chunk => { bytes += chunk.length; if (bytes > (route === '/relay/v1/tree' ? 197120 : 8192)) request.destroy(fault('INVALID_SERVER_RESPONSE')); else chunks.push(chunk) })
      response.on('error', () => reject(fault('ENROLLMENT_CONNECTION_FAILED', 503)))
      response.on('end', () => {
        if (response.statusCode !== 200) {
          let code = route.startsWith('/sponsor/') ? 'HOST_BILLING_UNAVAILABLE' : 'ENROLLMENT_REJECTED'
          try {
            const candidate = JSON.parse(Buffer.concat(chunks).toString('utf8')).error
            if (route === '/relay/v1/tree' && /^[A-Z_]{2,48}$/.test(candidate || '')) code = candidate
            if (['HOST_APPLICATION_UNAVAILABLE', 'HOST_PROOF_INVALID'].includes(candidate)) code = candidate
            if (['INVALID_AUTHORIZATION', 'ACTIVATION_FILE_EXPIRED', 'HOST_ALREADY_BOUND', 'HOST_ALREADY_CONFIGURED', 'REGISTRY_BUSY', 'TRY_LATER', 'INVALID_PUBLIC_KEY', 'INVALID_ENROLLMENT'].includes(candidate)) code = candidate
          } catch {}
          return reject(fault(code, response.statusCode))
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { reject(fault('INVALID_SERVER_RESPONSE')) }
      })
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => reject(fault('ENROLLMENT_CONNECTION_FAILED', 503)))
    request.end(data)
  })
}

// Only the built-in service has alternate DNS names. Never take a destination
// from an invitation, a redirect or a broker message. Host and TLS identity
// always stay on the canonical origin, including when dialing a different IP.
const OFFICIAL = 'https://relay-pilot.blankalwaysgoeson.site'
const BACKUPS = ['relay-a.blankalwaysgoeson.site', 'relay-b.blankalwaysgoeson.site']

function dialOptions(target, via) {
  if (!via) return {}
  return { hostname: via, servername: target.hostname, agent: false }
}

async function singleAddress(name) {
  const answers = await dns.lookup(name, { all: true })
  const unique = new Set(answers.map(row => row.address))
  return unique.size === 1 ? answers[0].address : null
}

// Two independent alias records must agree before moving a working tunnel.
// A split rollout, round-robin answer or distinct fake-IP mapping is inconclusive.
async function migrationTarget(origin, current) {
  if (origin !== OFFICIAL) return null
  const [main, a, b] = await Promise.all([new URL(origin).hostname, ...BACKUPS]
    .map(name => singleAddress(name).catch(() => null)))
  if (!a || a !== b || a === current) return null
  return { address: a, index: main === a ? 0 : 1 }
}

function healthy(origin, address, ca, signal) {
  return new Promise(resolve => {
    const target = new URL('/health', origin)
    const req = https.get(target, { ...dialOptions(target, address), ca, signal,
      headers: { host: target.host, accept: 'application/json' } }, res => {
      if (res.statusCode !== 200) { res.destroy(); return resolve(false) }
      let data = ''
      res.setEncoding('utf8')
      res.on('data', part => { data += part; if (data.length > 1024) res.destroy() })
      res.on('error', () => resolve(false))
      res.on('end', () => {
        try {
          const value = JSON.parse(data)
          resolve(value.ok === true && value.service === 'dsh-relay-pilot')
        } catch { resolve(false) }
      })
      res.on('close', () => resolve(false))
    })
    req.on('error', () => resolve(false))
  })
}

function upgradeChannel(origin, ca, via, signal) {
  const target = new URL(origin)
  if (target.protocol !== 'https:' || target.username || target.password || target.pathname !== '/' || target.search || target.hash) return Promise.reject(fault('HTTPS_ORIGIN_REQUIRED'))
  return new Promise((resolve, reject) => {
    const request = https.request(new URL('/relay/v1/tunnel', target), {
      ...dialOptions(target, via), ca, signal,
      headers: { host: target.host, connection: 'Upgrade', upgrade: 'dsh-relay-v1' }
    })
    // Bound DNS, TLS and upgrade together, but never time out a parked socket here.
    const timer = setTimeout(() => request.destroy(), 12000)
    request.on('close', () => clearTimeout(timer))
    request.on('upgrade', (response, socket, head) => {
      clearTimeout(timer)
      request.setTimeout(0)
      if (String(response.headers.upgrade).toLowerCase() !== 'dsh-relay-v1') { socket.destroy(); return reject(fault('INVALID_TUNNEL_UPGRADE')) }
      socket.pause()
      if (head.length) socket.unshift(head)
      resolve(socket)
    })
    request.on('response', response => { response.destroy(); reject(fault('TUNNEL_UPGRADE_REJECTED', response.statusCode)) })
    request.on('timeout', () => request.destroy())
    request.on('error', () => reject(fault('TUNNEL_CONNECTION_FAILED', 503)))
    request.end()
  })
}

class RelayClient extends EventEmitter {
  constructor({ grantId, privateKey, tunnelHost, tunnelPort, tunnelOrigin, expiresAt, gateway = 'http://127.0.0.1:8787', ca, poolSize, reconnectMs = 1500, e2ee }) {
    super()
    if (!/^[a-f0-9]{16}$/.test(grantId || '') || !Number.isInteger(Number(tunnelPort)) || tunnelPort < 1 || tunnelPort > 65535 || !Number.isFinite(expiresAt)) throw fault('INVALID_CLIENT_CONFIG')
    this.grantId = grantId; this.privateKey = crypto.createPrivateKey(privateKey)
    if (this.privateKey.asymmetricKeyType !== 'ed25519') throw fault('INVALID_PRIVATE_KEY')
    this.target = gatewayAddress(gateway)
    this.e2ee = e2ee
    if (e2ee && (!/^[a-f0-9]{64}$/.test(e2ee.routeTokenHash || '') || !['standard', 'sponsor-basic'].includes(e2ee.policy) || typeof e2ee.accept !== 'function')) throw fault('INVALID_E2EE_CONFIG')
    this.tunnelHost = tunnelHost; this.tunnelPort = Number(tunnelPort); this.expiresAt = expiresAt; this.ca = ca
    this.tunnelOrigin = tunnelOrigin
    this.routeIndex = 0; this.nextAddress = null; this.migrateAfter = 0
    // Park a few authenticated work channels ahead of demand so an E2EE request starts without
    // waiting for a fresh host->relay handshake. DSH_REMOTE_RELAY_POOL overrides (1-6; the broker
    // parks at most 8). Explicit poolSize from callers (and tests) still wins.
    const configuredPool = Number.isInteger(poolSize) ? poolSize : Number(process.env.DSH_REMOTE_RELAY_POOL)
    this.poolSize = Math.min(6, Math.max(1, Number.isInteger(configuredPool) ? configuredPool : 4)); this.reconnectMs = reconnectMs
    this.context = null; this.running = false; this.timer = null; this.failures = 0; this.controlSocket = null; this.epoch = 0
  }
  async checkMigration(context) {
    if (context !== this.context || context.closing || context.checking || Date.now() < this.migrateAfter) return
    if (context.active) { context.checkWhenIdle = true; return }
    context.checkWhenIdle = false
    context.checking = true
    try {
      const next = await migrationTarget(this.tunnelOrigin, context.socket.remoteAddress)
      if (!next || context.closing || this.context !== context) return
      if (context.active) { context.checkWhenIdle = true; return }
      const signal = AbortSignal.any([context.abort.signal, AbortSignal.timeout(5000)])
      if (!await healthy(this.tunnelOrigin, next.address, this.ca, signal)) return
      if (context.closing || this.context !== context || !this.running) return
      if (context.active) { context.checkWhenIdle = true; return }
      // One control per grant. Retire the old one only after the replacement
      // endpoint is verified and there are no in-flight user streams.
      // A healthy HTTP front may still fail the tunnel upgrade. Don't bounce
      // back to it every time a fallback connection succeeds.
      this.migrateAfter = Date.now() + 300000
      this.routeIndex = next.index
      this.nextAddress = next.address
      context.migrating = true
      context.socket.destroy()
    } finally { context.checking = false }
  }
  async authenticate(role, session = '', context) {
    const epoch = this.epoch
    const via = context ? context.address : this.nextAddress || (this.routeIndex ? BACKUPS[this.routeIndex - 1] : undefined)
    if (!context) this.nextAddress = null
    const signal = context ? context.abort.signal : this.connectAbort.signal
    const socket = this.tunnelOrigin ? await upgradeChannel(this.tunnelOrigin, this.ca, via, signal) : tls.connect({ host: this.tunnelHost, port: this.tunnelPort, servername: net.isIP(this.tunnelHost) ? undefined : this.tunnelHost, ca: this.ca, minVersion: 'TLSv1.2', rejectUnauthorized: true })
    if (epoch !== this.epoch || !this.running || context?.closing) { socket.destroy(); throw fault('STALE_WORK') }
    socket.on('error', () => {}); socket.setNoDelay(true); socket.setKeepAlive(true, 30000)
    if (context) { context.sockets.add(socket); socket.once('close', () => context.sockets.delete(socket)) }
    else this.controlSocket = socket
    try {
      const challenge = await line(socket)
      if (challenge.type !== 'challenge' || !/^[A-Za-z0-9_-]{43}$/.test(challenge.nonce || '')) throw fault('INVALID_CHALLENGE')
      const capability = role === 'control' && this.e2ee ? { routeTokenHash: this.e2ee.routeTokenHash, policy: this.e2ee.policy, ...(this.e2ee.allowPlain === true ? { allowPlain: true } : {}), ...(this.e2ee.devices ? { devices: this.e2ee.devices } : {}) } : undefined
      const fileLane = !!capability && this.e2ee.fileLane === true && challenge.fileLane === true
      const signature = crypto.sign(null, signingText(challenge.nonce, this.grantId, role, session, capability, fileLane), this.privateKey).toString('base64url')
      send(socket, { grantId: this.grantId, role, session, signature, ...(capability ? { e2ee: capability, ...(fileLane ? { fileLane: true } : {}) } : {}) })
      const accepted = await line(socket)
      if (accepted.type === 'rejected') {
        const error = fault(accepted.code || 'CONNECTION_NOT_ACCEPTED', accepted.code === 'AUTHORIZATION_INACTIVE' ? 403 : 409)
        if (Number.isFinite(accepted.retryAfterMs)) error.retryAfterMs = Math.min(60000, Math.max(0, accepted.retryAfterMs))
        throw error
      }
      if (!this.running || Date.now() >= this.expiresAt || accepted.type !== (role === 'control' ? 'accepted' : 'parked')) throw fault('CONNECTION_NOT_ACCEPTED')
      return { socket, accepted }
    } catch (error) { socket.destroy(); throw error }
  }
  start() { if (!this.running) { this.running = true; this.epoch++; this.connect() }; return this }
  async connect() {
    if (!this.running) return
    if (Date.now() >= this.expiresAt) { this.stop(); this.emit('status', 'expired'); return }
    let context
    let retryHint = 0
    this.connectAbort = new AbortController()
    const epoch = this.epoch
    try {
      const { socket, accepted } = await this.authenticate('control')
      if (epoch !== this.epoch) { socket.destroy(); return }
      context = { socket, session: accepted.session, sockets: new Set([socket]), pending: 0, active: 0,
        closing: false, retryTimer: null, abort: new AbortController(),
        address: this.tunnelOrigin === OFFICIAL ? socket.remoteAddress : undefined }
      this.context = context; this.failures = 0
      if (this.e2ee && accepted.e2ee !== true) throw fault('E2EE_BROKER_UNSUPPORTED')
      if (accepted.authorization) this.emit('authorization', accepted.authorization)
      if (accepted.usage) this.emit('usage', accepted.usage)
      if (this.tunnelOrigin === OFFICIAL) {
        const check = () => {
          this.checkMigration(context).catch(() => {}).finally(() => {
            if (this.context === context && !context.closing) {
              context.probeTimer = setTimeout(check, 300000 + Math.random() * 30000)
              context.probeTimer.unref()
            }
          })
        }
        context.probeTimer = setTimeout(check, 3000)
        context.probeTimer.unref()
      }
      this.emit('status', 'online'); this.refill(context)
      while (this.running && !context.closing) {
        const message = await line(socket, 65000)
        if (message.type === 'usage') {
          if (message.authorization) this.emit('authorization', message.authorization)
          this.emit('usage', message.usage); continue
        }
        if (message.type !== 'ping') throw fault('INVALID_CONTROL_MESSAGE')
        if (message.authorization) this.emit('authorization', message.authorization)
        if (message.usage) this.emit('usage', message.usage)
        send(socket, { type: 'pong' })
      }
    } catch (error) {
      if (!this.running || epoch !== this.epoch) return
      // Rotate only for transport failures. Never follow a redirect, retry
      // enrollment or evade an authorization, duplicate-host or rate-limit reply.
      if (!context && this.tunnelOrigin === OFFICIAL &&
          (['TUNNEL_CONNECTION_FAILED', 'HANDSHAKE_TIMEOUT', 'CHANNEL_ERROR', 'CHANNEL_CLOSED'].includes(error.code) ||
           (error.code === 'TUNNEL_UPGRADE_REJECTED' && [502, 503, 504].includes(error.status)))) {
        this.routeIndex = (this.routeIndex + 1) % (BACKUPS.length + 1)
      }
      if (error.code === 'AUTHORIZATION_INACTIVE') { this.stop(); this.emit('status', 'authorization-inactive') }
      else if (this.running) {
        this.emit('status', 'reconnecting')
        retryHint = context?.migrating ? 150 : error.retryAfterMs || 0
      }
    }
    finally {
      if (context) this.dispose(context)
      if (context && this.controlSocket === context.socket) this.controlSocket = null
      if (this.running && epoch === this.epoch) {
        // A restarted gateway can race a broker that still holds the previous control
        // socket. Retry quickly for the first minute so recovery does not inherit the
        // exponential backoff of a stale registration.
        const failures = this.failures++
        const fast = retryHint > 0 && failures < 24 ? retryHint : 0
        const wait = fast || Math.min(failures < 12 ? 5000 : 60000, this.reconnectMs * 2 ** Math.min(failures, 6))
        this.timer = setTimeout(() => this.connect(), wait)
      }
    }
  }
  refill(context) {
    if (!this.running || context.closing || this.context !== context || Date.now() >= this.expiresAt) return
    while (context.pending < this.poolSize) { context.pending++; this.work(context) }
  }
  async work(context) {
    let pending = true, remote, local, failed = false
    try {
      const accepted = await this.authenticate('work', context.session, context)
      remote = accepted.socket
      // Older brokers park without a deadline; keep the legacy 60s wait in that case.
      const start = await line(remote, 60000)
      if (start.type !== 'start' || context.closing || this.context !== context) throw fault('STALE_WORK')
      context.pending--; pending = false; context.active++
      this.refill(context)
      if (start.transport === 'relay-plain-v1') {
        if (!this.e2ee?.allowPlain || typeof this.e2ee.acceptPlain !== 'function') throw fault('PLAIN_RELAY_NOT_SUPPORTED')
        this.e2ee.acceptPlain(remote, start.fileTraffic === true, start.pacing === 'grant-v1')
        await new Promise(resolve => remote.once('close', resolve))
        return
      }
      if (start.transport === 'e2ee-v1') {
        if (!this.e2ee) throw fault('E2EE_NOT_CONFIGURED')
        this.e2ee.accept(remote, start.fileTraffic === true, start.pacing === 'grant-v1')
        await new Promise(resolve => remote.once('close', resolve))
        return
      }
      if (start.transport !== undefined || this.e2ee) throw fault('E2EE_TRANSPORT_REQUIRED')
      local = net.connect(this.target); context.sockets.add(local)
      require('./gateway-sockets.cjs').track(local)
      local.setNoDelay(true)
      const connectTimer = setTimeout(() => local.destroy(), 5000)
      local.once('connect', () => clearTimeout(connectTimer))
      local.once('close', () => clearTimeout(connectTimer))
      // A work channel is single-use. Failed writes are never replayed.
      const closed = [remote, local].map(socket => new Promise(resolve => socket.once('close', resolve)))
      link(remote, local)
      await Promise.all(closed)
    } catch (error) {
      failed = true
      if (this.context === context && error.code === 'AUTHORIZATION_INACTIVE') { this.stop(); this.emit('status', 'authorization-inactive') }
    }
    finally {
      remote?.destroy(); local?.destroy()
      if (remote) context.sockets.delete(remote)
      if (local) context.sockets.delete(local)
      if (pending) context.pending--
      else if (--context.active === 0 && context.checkWhenIdle && !context.closing) {
        this.checkMigration(context).catch(() => {})
      }
      if (!context.closing && this.running && this.context === context) {
        // Retry failed pool connections at most once per second, not in a hot loop.
        if (failed) {
          if (!context.retryTimer) context.retryTimer = setTimeout(() => { context.retryTimer = null; this.refill(context) }, 1000)
        } else this.refill(context)
      }
    }
  }
  dispose(context) {
    context.closing = true; clearTimeout(context.retryTimer); clearTimeout(context.probeTimer); context.abort.abort()
    for (const socket of context.sockets) socket.destroy()
    context.sockets.clear()
    if (this.context === context) this.context = null
  }
  stop() {
    this.running = false; this.epoch++; clearTimeout(this.timer); this.connectAbort?.abort(); this.controlSocket?.destroy()
    if (this.context) this.dispose(this.context)
  }
}

async function main() {
  const args = require('./options.cjs')(process.argv.slice(2))
  if (!args.state) throw fault('STATE_DIRECTORY_REQUIRED')
  const root = path.resolve(args.state)
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const ca = args.ca ? fs.readFileSync(args.ca) : undefined
  const configFile = path.join(root, 'connection.json')
  const keyFile = path.join(root, 'host-private.pem')
  const stopFile = path.join(root, 'stop.request')
  if (args._[0] === 'enroll') {
    const invite = JSON.parse(fs.readFileSync(args.invite, 'utf8'))
    const gateway = args.gateway || 'http://127.0.0.1:8787'
    gatewayAddress(gateway)
    if (!fs.existsSync(keyFile)) {
      const keys = crypto.generateKeyPairSync('ed25519')
      fs.writeFileSync(keyFile, keys.privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
    }
    const key = crypto.createPrivateKey(fs.readFileSync(keyFile))
    const pub = crypto.createPublicKey(key).export({ format: 'pem', type: 'spki' }).toString()
    const config = await enroll(invite.server, invite.code, pub, ca)
    fs.writeFileSync(configFile, JSON.stringify({ ...config, gateway }, null, 2) + '\n', { mode: 0o600 })
    console.log(JSON.stringify({ publicUrl: config.publicUrl, expiresAt: config.expiresAt }))
  } else if (args._[0] === 'run') {
    if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile)
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    const client = new RelayClient({ ...config, privateKey: fs.readFileSync(keyFile), ca })
    let stopTimer
    const stop = () => { clearInterval(stopTimer); client.stop(); setTimeout(() => process.exit(0), 100) }
    client.on('status', status => { console.log(JSON.stringify({ status })); if (['expired', 'authorization-inactive'].includes(status)) stop() })
    stopTimer = setInterval(() => { if (fs.existsSync(stopFile)) stop() }, 500)
    process.once('SIGTERM', stop); process.once('SIGINT', stop)
    client.start()
  } else if (args._[0] === 'stop') {
    fs.writeFileSync(stopFile, 'stop\n', { mode: 0o600 })
    console.log('Relay stop requested.')
  } else throw fault('USE_ENROLL_RUN_OR_STOP')
}
if (require.main === module) main().catch(error => { console.error(error.code || 'CLIENT_FAILED'); process.exitCode = 1 })
module.exports = { RelayClient, enroll, postRelay, gatewayAddress }
},
"./e2ee-channel.cjs": function(require, module, exports) {
'use strict'

// Native-client inner TLS. Never send application bytes before connectPinned resolves.
// TLS implements key agreement, AEAD records and sequence numbers (RFC 8446).
const tls = require('node:tls')
const { Duplex } = require('node:stream')
const { X509Certificate, createHash, timingSafeEqual } = require('node:crypto')

const PROTOCOL = 'dsh-remote-native-tls13-prototype-v1'
const DEVICE_PROTOCOL = 'dsh-remote-native-tls13-v2'
const fingerprint = raw => createHash('sha256').update(raw).digest('hex')
const fault = code => Object.assign(new Error(code), { code })

// Call ONLY with a certificate obtained directly from the owner's host through
// a trusted local pairing step. Fetching it from the relay defeats pinning.
function createPairing(certificate, hostname) {
  if (typeof certificate !== 'string' || certificate.length > 8192
      || (certificate.match(/-----BEGIN CERTIFICATE-----/g) || []).length !== 1
      || typeof hostname !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(hostname)) {
    throw fault('INVALID_E2EE_PAIRING')
  }
  let cert
  try { cert = new X509Certificate(certificate) } catch { throw fault('INVALID_E2EE_CERTIFICATE') }
  if (tls.checkServerIdentity(hostname, cert.toLegacyObject())) throw fault('E2EE_HOSTNAME_MISMATCH')
  return Object.freeze({ protocol: PROTOCOL, hostname, certificate: cert.toString(), fingerprint: fingerprint(cert.raw) })
}

function validatePairing(value) {
  if (!value || ![PROTOCOL,DEVICE_PROTOCOL].includes(value.protocol) || typeof value.fingerprint !== 'string'
      || !/^[a-f0-9]{64}$/.test(value.fingerprint)) throw fault('INVALID_E2EE_PAIRING')
  // Snapshot inputs before opening a connection. No trust-on-first-use or pin refresh.
  const pair = createPairing(value.certificate, value.hostname)
  if (!timingSafeEqual(Buffer.from(pair.fingerprint, 'hex'), Buffer.from(value.fingerprint, 'hex'))) {
    throw fault('E2EE_PIN_MISMATCH')
  }
  if(value.protocol===DEVICE_PROTOCOL){
    if(!/^[a-f0-9]{32}$/.test(value.deviceId||'')||!/^[A-Za-z0-9_-]{43}$/.test(value.deviceSecret||'')||!Number.isFinite(value.expiresAt)||value.expiresAt<=Date.now())throw fault('INVALID_E2EE_DEVICE_PAIRING')
    return Object.freeze({...pair,protocol:DEVICE_PROTOCOL,deviceId:value.deviceId,deviceSecret:value.deviceSecret,expiresAt:value.expiresAt})
  }
  return pair
}

// The supplied Duplex carries ONLY inner TLS records. For example, it may be an
// already authenticated outer HTTPS Upgrade tunnel; no token is sent outside it.
// Resolve only after CA, name, version and exact certificate checks succeed.
function connectPinned({ socket, pairing, timeoutMs = 10000 }) {
  return new Promise((resolve, reject) => {
    let pair
    try {
      pair = validatePairing(pairing)
      if (!(socket instanceof Duplex)
          || socket.destroyed || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
        throw fault('INVALID_E2EE_TRANSPORT')
      }
    } catch (error) { socket?.destroy?.(); reject(error); return }

    let channel, settled = false
    const fail = error => {
      if (!settled) { settled = true; clearTimeout(timer); reject(error) }
      channel?.destroy()
      socket.destroy()
    }
    const closed = () => { if (!settled) fail(fault('E2EE_CHANNEL_CLOSED')); else channel?.destroy() }
    const transportError = error => { if (!settled) fail(error); else channel?.destroy(error) }
    const timer = setTimeout(() => fail(fault('E2EE_HANDSHAKE_TIMEOUT')), timeoutMs)
    socket.on('error', transportError)
    socket.once('close', closed)
    try {
      channel = tls.connect({
        socket, servername: pair.hostname, ca: pair.certificate,
        rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3',
        ALPNProtocols: ['http/1.1'],
        // Never supply a cached session or early data. Each connect reauthenticates.
        checkServerIdentity(host, cert) {
          const error = tls.checkServerIdentity(host, cert)
          if (error) return error
          if (!cert.raw || fingerprint(cert.raw) !== pair.fingerprint) return fault('E2EE_PIN_MISMATCH')
        },
      })
      channel.on('error', error => { if (!settled) fail(error) })
      channel.once('close', () => {
        if (!settled) fail(fault('E2EE_CHANNEL_CLOSED'))
        clearTimeout(timer)
        socket.off('error', transportError)
        socket.off('close', closed)
        socket.destroy()
      })
      channel.once('secureConnect', () => {
        if (settled) return
        const cert = channel.getPeerCertificate()
        if (!channel.authorized || channel.getProtocol() !== 'TLSv1.3' || channel.isSessionReused()
            || !cert.raw || fingerprint(cert.raw) !== pair.fingerprint) return fail(fault('E2EE_PEER_REJECTED'))
        clearTimeout(timer); settled = true; resolve(channel)
      })
    } catch (error) { fail(error) }
  })
}

module.exports = { createPairing, validatePairing, connectPinned, DEVICE_PROTOCOL }
},
"./e2ee-identity.cjs": function(require, module, exports) {
'use strict'
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createPairing } = require('./e2ee-channel.cjs')
const { fault } = require('./registry.cjs')
const HOSTNAME = 'dsh-remote-e2ee.local'

// DER for one self-signed X.509 v3 identity. Signing and verification use native
// node:crypto. This implements a certificate encoding, not a cipher/protocol.
function der(tag, ...parts) {
  const value = Buffer.concat(parts), length = value.length
  const size = length < 128 ? Buffer.from([length]) : length < 256 ? Buffer.from([0x81, length]) : Buffer.from([0x82, length >> 8, length & 255])
  return Buffer.concat([Buffer.from([tag]), size, value])
}
const seq = (...parts) => der(0x30, ...parts)
const oid = hex => der(6, Buffer.from(hex, 'hex'))
const bit = bytes => der(3, Buffer.from([0]), bytes)
const extension = (id, value, critical = false) => seq(oid(id), ...(critical ? [Buffer.from([1, 1, 255])] : []), der(4, value))
function generateIdentity(now = Date.now()) {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const algorithm = seq(oid('2a8648ce3d040302')) // ecdsa-with-SHA256
  const name = seq(der(0x31, seq(oid('550403'), der(12, Buffer.from(HOSTNAME)))))
  const time = value => {
    const date = new Date(value), stamp = date.toISOString().replace(/[-:T]/g, '').replace(/\.\d{3}Z$/, 'Z')
    return date.getUTCFullYear() >= 1950 && date.getUTCFullYear() < 2050 ? der(23, Buffer.from(stamp.slice(2))) : der(24, Buffer.from(stamp))
  }
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; serial[0] ||= 1
  const tbs = seq(der(0xa0, der(2, Buffer.from([2]))), der(2, serial), algorithm, name,
    seq(time(now - 300000), time(now + 365 * 86400000)), name,
    pair.publicKey.export({ format: 'der', type: 'spki' }),
    der(0xa3, seq(extension('551d13', seq(), true),
      extension('551d0f', der(3, Buffer.from([7, 0x80])), true),
      extension('551d25', seq(oid('2b06010505070301'))),
      extension('551d11', seq(der(0x82, Buffer.from(HOSTNAME)))))))
  const bytes = seq(tbs, algorithm, bit(crypto.sign('sha256', tbs, pair.privateKey)))
  const certificate = '-----BEGIN CERTIFICATE-----\n' + bytes.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n'
  const parsed = new crypto.X509Certificate(certificate)
  if (!parsed.verify(pair.publicKey)) throw fault('E2EE_IDENTITY_INVALID')
  return { certificate, privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), routeToken: crypto.randomBytes(32).toString('base64url') }
}
function validateIdentity(value) {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value.routeToken || '')) throw fault('E2EE_IDENTITY_INVALID')
  const cert = new crypto.X509Certificate(value.certificate), key = crypto.createPrivateKey(value.privateKey)
  const now = Date.now(), from = Date.parse(cert.validFrom), to = Date.parse(cert.validTo)
  if (!Number.isFinite(from) || !Number.isFinite(to) || !cert.checkPrivateKey(key) || !cert.verify(cert.publicKey) || now < from || now >= to) throw fault('E2EE_IDENTITY_INVALID')
  createPairing(value.certificate, HOSTNAME)
  return value
}
function privateDirectory(root) {
  const dir = path.join(root, 'e2ee'), file = path.join(dir, 'identity.json')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (fs.lstatSync(dir).isSymbolicLink() || fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw fault('E2EE_IDENTITY_INVALID')
  if (process.platform === 'win32') {
    // Apply before writing secrets. An ACL failure is fatal, never a warning.
    const script = "$ErrorActionPreference='Stop'; $acl=New-Object System.Security.AccessControl.DirectorySecurity; $acl.SetAccessRuleProtection($true,$false); $owner=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; $acl.SetOwner($owner); foreach($sid in @($owner,(New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')))) { $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.AddAccessRule($rule) }; [System.IO.Directory]::SetAccessControl($env:DSH_E2EE_PRIVATE_DIRECTORY,$acl)"
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...process.env, DSH_E2EE_PRIVATE_DIRECTORY: dir }, windowsHide: true, stdio: 'pipe', timeout: 10000,
    })
    if (result.status !== 0) throw fault('E2EE_PRIVATE_DIRECTORY_UNAVAILABLE', 503)
  } else fs.chmodSync(dir, 0o700)
  return {dir, file}
}
function rotateIdentity(root) {
  const {file,dir} = privateDirectory(root), value = generateIdentity()
  const temp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
  try { fs.writeFileSync(temp, JSON.stringify(value) + '\n', {flag:'wx',mode:0o600}); fs.renameSync(temp,file) }
  finally { fs.rmSync(temp,{force:true}) }
  // An interruption before this reset makes the mismatched store fail closed.
  const pairing = createPairing(value.certificate, HOSTNAME)
  const store = path.join(dir,'devices.json'), pending = store + '.reset.tmp'
  try { fs.writeFileSync(pending, JSON.stringify({schema:1,fingerprint:pairing.fingerprint,devices:[]})+'\n',{flag:'wx',mode:0o600}); fs.renameSync(pending,store) }
  finally { fs.rmSync(pending,{force:true}) }
  fs.rmSync(path.join(dir,'pairing.json'),{force:true})
  return value
}
function loadIdentity(root) {
  const {file} = privateDirectory(root)
  if (fs.existsSync(file)) return validateIdentity(JSON.parse(fs.readFileSync(file, 'utf8')))
  const value = generateIdentity(), temp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 })
    // Exclusive link avoids replacing an identity generated by another process.
    try { fs.linkSync(temp, file) } catch (error) { if (error.code !== 'EEXIST') throw error }
  } finally { fs.rmSync(temp, { force: true }) }
  return validateIdentity(JSON.parse(fs.readFileSync(file, 'utf8')))
}
module.exports = { HOSTNAME, generateIdentity, validateIdentity, loadIdentity, rotateIdentity }
},
"./e2ee-devices.cjs": function(require, module, exports) {
'use strict'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const {fault}=require('./registry.cjs')
const {createPairing,DEVICE_PROTOCOL}=require('./e2ee-channel.cjs')
const {HOSTNAME}=require('./e2ee-identity.cjs')
const hash=value=>crypto.createHash('sha256').update(value).digest('hex')
const ID=/^[a-f0-9]{32}$/,HASH=/^[a-f0-9]{64}$/
class DeviceStore{
  constructor(root,identity){
    this.file=path.join(root,'e2ee','devices.json')
    this.identity=identity;this.fingerprint=createPairing(identity.certificate,HOSTNAME).fingerprint
    if(fs.existsSync(this.file)){
      const stat=fs.lstatSync(this.file)
      if(stat.isSymbolicLink()||!stat.isFile()||stat.size>256*1024)throw fault('E2EE_DEVICE_STATE_INVALID')
      try{this.state=JSON.parse(fs.readFileSync(this.file,'utf8'))}catch{throw fault('E2EE_DEVICE_STATE_INVALID')}
      if(this.state?.schema!==1||this.state.fingerprint!==this.fingerprint||!Array.isArray(this.state.devices)
        ||this.state.devices.some(d=>!ID.test(d?.id||'')||!HASH.test(d?.routeTokenHash||'')||!HASH.test(d?.secretHash||'')||!Number.isFinite(d.expiresAt)||!Number.isFinite(d.createdAt)||d.revokedAt!==null&&!Number.isFinite(d.revokedAt)||typeof d.label!=='string'||!d.label.trim()||d.label.length>80||/[\x00-\x1f]/.test(d.label))
        ||new Set(this.state.devices.map(d=>d.id)).size!==this.state.devices.length)throw fault('E2EE_DEVICE_STATE_INVALID')
    }else this.save({schema:1,fingerprint:this.fingerprint,devices:[]})
  }
  save(state,reserve=0){
    const temp=this.file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp'
    const serialized=JSON.stringify(state)+'\n'
    if(Buffer.byteLength(serialized)+reserve>256*1024)throw fault('E2EE_DEVICE_STORAGE_FULL',409)
    try{fs.writeFileSync(temp,serialized,{mode:0o600,flag:'wx'});fs.renameSync(temp,this.file);this.state=state}
    finally{fs.rmSync(temp,{force:true})}
  }
  active(id){const d=this.state.devices.find(d=>d.id===id);return d&&!d.revokedAt&&d.expiresAt>Date.now()?d:null}
  list(){return this.state.devices.map(({id,label,createdAt,expiresAt,revokedAt,firstPublicAccessAt,setupId})=>({id,label,createdAt,expiresAt,revokedAt:revokedAt||null,active:!!this.active(id),firstPublicAccessAt:Number.isFinite(firstPublicAccessAt)?firstPublicAccessAt:null,...(ID.test(setupId||'')?{setupId}:{})}))}
  rememberPublicAccess(id) {
    const device = this.active(id)
    if (!device || Number.isFinite(device.firstPublicAccessAt)) return
    const firstPublicAccessAt = Date.now()
    this.save({...this.state, devices: this.state.devices.map(row => row.id === id ? {...row, firstPublicAccessAt} : row)})
  }
  routes(until=Infinity){return this.state.devices.filter(d=>!d.revokedAt&&d.expiresAt>Date.now()).map(({id,routeTokenHash,expiresAt})=>({id,routeTokenHash,expiresAt:Math.min(expiresAt,until)})).sort((a,b)=>a.id.localeCompare(b.id))}
  create({label,expiresAt,publicUrl,setupId}){
    if(typeof label!=='string'||!label.trim()||label.length>80||/[\x00-\x1f]/.test(label)||!Number.isFinite(expiresAt)||expiresAt<=Date.now()||expiresAt>Date.now()+366*86400000)throw fault('INVALID_DEVICE')
    if(setupId&&this.state.devices.some(device=>device.setupId===setupId))throw fault('E2EE_SETUP_ALREADY_USED',409)
    const origin=new URL(publicUrl);if(origin.protocol!=='https:'||origin.username||origin.password)throw fault('INVALID_DEVICE')
    const id=crypto.randomBytes(16).toString('hex'),routeToken=crypto.randomBytes(32).toString('base64url'),deviceSecret=crypto.randomBytes(32).toString('base64url')
    const record={id,label:label.trim(),routeTokenHash:hash(routeToken),secretHash:hash(deviceSecret),createdAt:Date.now(),expiresAt,revokedAt:null,...(ID.test(setupId||'')?{setupId}:{})}
    const now=Date.now(),active=d=>!d.revokedAt&&d.expiresAt>now
    const retained=this.state.devices.filter(active).concat(this.state.devices.filter(d=>!active(d)).slice(-31))
    // Leave room for both timestamps even when the last pairing fills the store.
    const devices=[...retained,record]
    const reserve=devices.reduce((n,d)=>n+(active(d)?(d.firstPublicAccessAt?12:52):0),0)
    this.save({...this.state,devices},reserve)
    const certificate=new crypto.X509Certificate(this.identity.certificate)
    return {device:{id,label:record.label,expiresAt},pairing:{...createPairing(this.identity.certificate,HOSTNAME),protocol:DEVICE_PROTOCOL,
      relayUrl:new URL('/relay/v1/e2ee',origin).href,routeToken,deviceId:id,deviceSecret,expiresAt,
      publicKeyHash:hash(certificate.publicKey.export({type:'spki',format:'der'})),label:record.label}}
  }
  revoke(id){
    if(!ID.test(id||'')||!this.state.devices.some(d=>d.id===id))throw fault('DEVICE_NOT_FOUND',404)
    this.save({...this.state,devices:this.state.devices.map(d=>d.id===id?{...d,revokedAt:d.revokedAt||Date.now()}:d)})
  }
  authorize(value){
    const match=/^([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/.exec(String(value||''))
    const device=match&&this.active(match[1])
    if(!device||!crypto.timingSafeEqual(Buffer.from(hash(match[2]),'hex'),Buffer.from(device.secretHash,'hex')))throw fault('RELAY_DEVICE_UNAUTHORIZED',403)
    return device.id
  }
}
module.exports={DeviceStore}
},
"./gateway-sockets.cjs": function(require, module, exports) {
'use strict'
// Record actual TCP provenance, rather than trusting forwarded headers or Host.
const ports = new Set()
function track(socket) {
  const register = () => {
    const port = socket.localPort
    if (!port || socket.destroyed) return
    ports.add(port); socket.once('close', () => ports.delete(port))
  }
  if (socket.connecting) socket.once('connect', register); else register()
}
function contains(req) { return ports.has(req.socket.remotePort) }
module.exports = { track, contains }
},
"./e2ee-endpoint.cjs": function(require, module, exports) {
'use strict'
const http = require('node:http')
const https = require('node:https')
const { headersOf } = require('./http-headers.cjs')
const { basicPolicy, basicBody, basicUploadRequest, fileTrafficRequest, basicDownloadRequest, guardBasicDownload, imagePreflight, imageResponse, relayFileRequest, rejectOverrides } = require('./basic-policy.cjs')
const { link } = require('./wire.cjs')
const { fault } = require('./registry.cjs')
const { FileRate } = require('./file-rate.cjs')

// Attached only to authenticated reverse work streams, never a listening port.
// Access authentication remains owned by the real local gateway.
class E2eeEndpoint {
  constructor({ identity, target, policy, expiresAt, devices, allowFiles = () => false, allowSmallUploads = () => false, requireFileLane = () => false }) {
    if (!['standard', 'sponsor-basic'].includes(policy) || !Number.isFinite(expiresAt)) throw fault('E2EE_POLICY_REQUIRED')
    this.policy = policy; this.expiresAt = expiresAt; this.sockets = new Set(); this.active = 0; this.buffered = 0; this.files = 0
    this.devices = devices
    this.allowFiles = allowFiles
    this.allowSmallUploads = allowSmallUploads
    this.requireFileLane = requireFileLane
    this.expiryTimer = setInterval(() => {
      for (const socket of this.sockets) if (Date.now() >= this.expiresAt || socket.deviceId && !this.devices?.active(socket.deviceId)) socket.destroy()
    }, 1000); this.expiryTimer.unref()
    this.target = target
    // Bind pacing to the authenticated work socket, never to a user header.
    this.servers = [false, true, false, true].map((fileTraffic, index) => {
      const request = (req, res) => this.proxy(req, res, fileTraffic, index >= 2)
      const secure = https.createServer({ cert: identity.certificate, key: identity.privateKey,
        minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', handshakeTimeout: 10000,
        ALPNProtocols: ['http/1.1'] }, request)
      secure.on('secureConnection', socket => this.track(socket))
      secure.on('tlsClientError', (_, socket) => socket.destroy())
      const plain = http.createServer(request)
      for (const server of [secure, plain]) {
        server.headersTimeout = 15000; server.requestTimeout = 120000; server.maxHeadersCount = 100
        server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head, fileTraffic))
      }
      return { secure, plain }
    })
  }
  track(socket) { this.sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => this.sockets.delete(socket)) }
  accept(socket, fileTraffic = false, paced = false) {
    if (Date.now() >= this.expiresAt || this.sockets.size >= 64) return socket.destroy()
    this.track(socket); this.servers[Number(fileTraffic) + (paced ? 2 : 0)].secure.emit('connection', socket); socket.resume()
  }
  acceptPlain(socket, fileTraffic = false, paced = false) {
    if (Date.now() >= this.expiresAt || this.sockets.size >= 64) return socket.destroy()
    this.track(socket); this.servers[Number(fileTraffic) + (paced ? 2 : 0)].plain.emit('connection', socket); socket.resume()
  }
  check(req, upgrade = false, fileTraffic = false) {
    if (!req.url.startsWith('/') || req.url.startsWith('//')) throw fault('INVALID_REQUEST_TARGET')
    if (Date.now() >= this.expiresAt) throw fault('AUTHORIZATION_INACTIVE', 403)
    if (this.devices) req.socket.deviceId = this.devices.authorize(req.headers['x-dsh-relay-device'])
    if (this.active >= 32) throw fault('HOST_BUSY', 503)
    if (this.policy !== 'sponsor-basic') return null
    if (!upgrade && ((this.allowFiles() && relayFileRequest(req)) || (this.allowSmallUploads() && basicUploadRequest(req)))) {
      rejectOverrides(req)
      const transfer = fileTrafficRequest(req)
      if (fileTraffic && !transfer) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
      if (transfer && !fileTraffic && !this.allowFiles() && this.requireFileLane()) throw fault('FILE_QUOTA_ROUTE_REQUIRED', 403)
      return !this.allowFiles() && basicDownloadRequest(req) ? 'limited-download' : 'file'
    }
    if (fileTraffic) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
    if (!upgrade && imagePreflight(req)) {
      rejectOverrides(req)
      return 'preflight'
    }
    const mode = basicPolicy(req)
    if (upgrade && (mode || req.method !== 'GET' || !/^\/api\/events\.(?:mux|host)(?:\?|$)/.test(req.url))) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
    return mode
  }
  request(req, upgrade) {
    // target is parsed once by gatewayAddress(), never chosen by the request.
    const headers = headersOf(req.headers, upgrade)
    delete headers['x-dsh-relay-device']
    const request = http.request({ ...this.target, method: req.method, path: req.url, headers, agent: false })
    request.on('socket', socket => require('./gateway-sockets.cjs').track(socket))
    request.setTimeout(120000, () => request.destroy())
    return request
  }
  async proxy(req, res, fileTraffic, paced) {
    let request, counted = false, buffered = false, file = false, upload, download
    const release = () => {
      if (counted) { counted = false; this.active-- }; if (buffered) { buffered = false; this.buffered-- }
      if (file) { file = false; this.files-- }; upload?.destroy(); download?.destroy()
    }
    const fail = error => {
      release()
      if (res.headersSent) return res.destroy()
      res.writeHead(error.status || 503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ error: error.code || 'HOST_CONNECTION_LOST' }))
    }
    try {
      const mode = this.check(req, false, fileTraffic)
      const pathname = new URL(req.url, 'http://relay.invalid').pathname
      if (mode === 'file' || mode === 'limited-download' || !mode && (pathname === '/fs' || pathname.startsWith('/fs/'))) {
        if (this.files >= 2) throw fault('FILE_TRANSFER_BUSY', 429)
        this.files++; file = true
      }
      if (this.policy === 'sponsor-basic' && !file && mode !== 'preflight' && (mode || req.method === 'POST' && req.url.startsWith('/api/'))) {
        if (this.buffered >= 4) throw fault('HOST_BUSY', 503)
        this.buffered++; buffered = true
      }
      this.active++; counted = true
      res.once('close', release); res.once('finish', release)
      const body = this.policy === 'sponsor-basic' && !file ? await basicBody(req) : null
      if (res.destroyed || req.aborted) { release(); return }
      request = this.request(req, false)
      req.once('aborted', () => request.destroy())
      res.once('close', () => { if (!res.writableFinished) request.destroy() })
      request.on('error', fail)
      request.on('response', response => {
        if (res.destroyed) return response.destroy()
        if (pathname === '/relay' && req.method === 'GET' && response.statusCode === 200 && req.socket.deviceId) {
          // This is an authenticated public read. A metadata write failure must not interrupt it.
          try { this.devices.rememberPublicAccess(req.socket.deviceId) } catch {}
        }
        if (mode === 'limited-download' && !guardBasicDownload(req, response, res)) return
        if (mode === 'preflight') {
          // Only the gateway's preflight headers may cross this exception.
          const headers = headersOf(response.headers)
          delete headers['content-length']
          res.writeHead(response.statusCode, headers)
          res.end()
          response.destroy()
          return
        }
        if (mode === 'image' || mode === 'attachment') { void imageResponse(response, res, mode); return }
        res.writeHead(response.statusCode, headersOf(response.headers))
        response.on('error', () => res.destroy())
        if (file && !paced) {
          download = new FileRate(102400); download.on('error', () => res.destroy()); response.pipe(download).pipe(res)
        } else response.pipe(res)
      })
      if (body) request.end(body)
      else if (file && !paced) {
        upload = new FileRate(102400); upload.on('error', () => request.destroy()); req.pipe(upload).pipe(request)
      } else req.pipe(request)
    } catch (error) { request?.destroy(); fail(error) }
  }
  upgrade(req, socket, head, fileTraffic) {
    let request, counted = false
    const release = () => { if (counted) { counted = false; this.active-- } }
    const fail = error => {
      request?.destroy(); release()
      if (!socket.destroyed) socket.end(`HTTP/1.1 ${error.status || 503} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
    try {
      if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || req.method !== 'GET') throw fault('INVALID_UPGRADE')
      this.check(req, true, fileTraffic); this.active++; counted = true
      socket.once('close', () => { release(); request?.destroy() })
      request = this.request(req, true); request.on('error', fail)
      request.on('response', response => {
        socket.write(`HTTP/1.1 ${response.statusCode} Rejected\r\n` + Object.entries(headersOf(response.headers)).map(([k,v]) => `${k}: ${v}\r\n`).join('') + '\r\n')
        response.on('error', () => socket.destroy()); response.pipe(socket)
      })
      request.on('upgrade', (response, remote, remoteHead) => {
        if (socket.destroyed) return remote.destroy()
        socket.write('HTTP/1.1 101 Switching Protocols\r\n' + Object.entries(headersOf(response.headers, true)).map(([k,v]) => `${k}: ${v}\r\n`).join('') + '\r\n')
        if (head.length) remote.write(head)
        if (remoteHead.length) socket.write(remoteHead)
        link(socket, remote)
      })
      request.end()
    } catch (error) { fail(error) }
  }
  close() { clearInterval(this.expiryTimer); for (const socket of this.sockets) socket.destroy(); for (const { secure, plain } of this.servers) { secure.close(); plain.close() } }
}
module.exports = { E2eeEndpoint }
},
"./http-headers.cjs": function(require, module, exports) {
'use strict'
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])
function headersOf(input, upgrade = false) {
  const denied = new Set([...HOP, ...String(input.connection || '').toLowerCase().split(',').map(s => s.trim())])
  const out = {}
  for (const [key, value] of Object.entries(input)) if (!denied.has(key.toLowerCase()) && value !== undefined) out[key] = value
  if (upgrade) { out.connection = 'Upgrade'; out.upgrade = 'websocket' }
  else out.connection = 'close'
  return out
}
module.exports = { headersOf }
},
"./file-rate.cjs": function(require, module, exports) {
'use strict'
const { Transform } = require('node:stream')
class FileRate extends Transform {
  constructor(rate) {
    super(); this.rate = rate; this.nextAt = 0; this.timer = null
    this.once('close', () => clearTimeout(this.timer))
  }
  _transform(chunk, encoding, done) {
    let offset = 0
    const step = () => {
      if (this.destroyed) return
      const wait = this.nextAt - performance.now()
      if (wait > 1) { this.timer = setTimeout(step, wait); return }
      const end = Math.min(offset + 16384, chunk.length)
      this.push(chunk.subarray(offset, end))
      this.nextAt = Math.max(performance.now(), this.nextAt) + (end - offset) / this.rate * 1000
      offset = end
      if (offset === chunk.length) done()
      else step()
    }
    step()
  }
}

module.exports = { FileRate }
},
"./basic-policy.cjs": function(require, module, exports) {
'use strict'
const { fault } = require('./registry.cjs')
const IMAGE = /^image\/(?:png|jpeg|gif|webp)$/
const IMAGE_MAX = 12 * 1024 * 1024
const BASIC_UPLOAD_BYTES = 5_000_000
const BASIC_FILE_BYTES = 10_000_000
const ROUTING_OVERRIDES = ['x-http-method', 'x-http-method-override', 'x-method-override', 'x-original-url', 'x-rewrite-url', 'x-forwarded-uri', 'x-forwarded-prefix']
function rejectOverrides(req) {
  if (ROUTING_OVERRIDES.some(name => Object.hasOwn(req.headers, name))) throw fault('RELAY_ROUTING_OVERRIDE_NOT_ALLOWED', 403)
}
const FILE_READS = new Set(['/fs/list', '/fs/file', '/fs/preview', '/fs/upload-probe', '/fs/inbox-file',
  '/api/session-file', '/remote/api/session-file', '/api/file-inbox'])
const FILE_WRITES = new Set(['/fs/upload', '/fs/mkdir', '/fs/upload-control', '/api/file-inbox'])
function relayFileRequest(req) {
  const route = req.url.split('?', 1)[0]
  if (req.method === 'OPTIONS') return FILE_READS.has(route) || FILE_WRITES.has(route)
  return (req.method === 'GET' || req.method === 'HEAD') && FILE_READS.has(route) ||
    req.method === 'POST' && FILE_WRITES.has(route)
}

function exactQuery(query, required, optional = []) {
  return required.every(name => query.getAll(name).length === 1)
    && [...query.keys()].every(name => required.includes(name) || optional.includes(name) && query.getAll(name).length === 1)
}

function fileTrafficRequest(req) {
  return req.method === 'POST' && req.url.split('?', 1)[0] === '/fs/upload' ||
    req.method !== 'OPTIONS' && basicDownloadRequest(req)
}
function basicDownloadRequest(req) {
  if (req.url.split('?', 1)[0] !== '/fs/file') return false
  const method = req.method === 'OPTIONS' ? req.headers['access-control-request-method'] : req.method
  if (!['GET', 'HEAD'].includes(method) || req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0) return false
  const query = new URL(req.url, 'http://relay.invalid').searchParams
  return exactQuery(query, ['path', 'download'], ['token']) && !!query.get('path') && query.get('download') === '1'
}
// Enforce the whole file size even when Android resumes a partial download.
function guardBasicDownload(req, response, res) {
  if (req.method === 'OPTIONS' || response.statusCode >= 400 || response.statusCode === 304) return true
  const h = response.headers
  const length = Number(h['content-length'])
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h['content-range'] || '')
  const valid = !h['content-encoding'] && !h['transfer-encoding'] && Number.isSafeInteger(length) && length >= 0 && length <= BASIC_FILE_BYTES &&
    (response.statusCode === 200 && !h['content-range'] ||
      response.statusCode === 206 && req.headers.range && range && Number(range[3]) <= BASIC_FILE_BYTES &&
      Number(range[2]) < Number(range[3]) && Number(range[2]) - Number(range[1]) + 1 === length && length > 0)
  if (valid) {
    h['content-type'] = 'application/octet-stream'
    h['x-content-type-options'] = 'nosniff'
    if (!/^attachment\b/i.test(h['content-disposition'] || '')) h['content-disposition'] = 'attachment'
    return true
  }
  if (req.headers.origin && h['access-control-allow-origin'] === req.headers.origin) res.setHeader('access-control-allow-origin', req.headers.origin)
  res.writeHead(413, { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'Origin' })
  res.end(JSON.stringify({ error: 'BASIC_DOWNLOAD_TOO_LARGE', limit: BASIC_FILE_BYTES }))
  response.destroy()
  return false
}
function basicUploadRequest(req) {
  const route = req.url.split('?', 1)[0]
  const preflight = req.method === 'OPTIONS'
  const method = preflight ? req.headers['access-control-request-method'] : req.method
  const length = req.headers['content-length']
  if (req.headers['transfer-encoding']) return false
  const empty = length === undefined || length === '0'
  if (route === '/fs/list') return method === 'GET' && empty
  if (route === '/fs/file') return basicDownloadRequest(req)
  if (!['/fs/upload', '/fs/upload-probe', '/fs/upload-control'].includes(route)) return false
  const query = new URL(req.url, 'http://relay.invalid').searchParams
  const fileTarget = ['path', 'name', 'session']
  if (route === '/fs/upload-probe') {
    return method === 'GET' && empty && exactQuery(query, fileTarget, ['size'])
  }
  if (method !== 'POST') return false
  if (route === '/fs/upload-control') {
    return empty && exactQuery(query, [...fileTarget, 'action']) && query.get('action') === 'cancel'
  }
  const chat = query.has('chatSessionId')
  if (chat) {
    if (!exactQuery(query, ['chatSessionId', 'fileName', 'uploadId', 'size', 'offset'])
        || !query.get('chatSessionId') || !query.get('fileName') || !/^[a-f0-9]{32}$/.test(query.get('uploadId'))) return false
  } else if (!exactQuery(query, [...fileTarget, 'size', 'offset'], ['finish', 'sha256', 'overwrite'])
      || fileTarget.some(key => !query.get(key))) return false
  const size = Number(query.get('size')), offset = Number(query.get('offset'))
  if (!/^\d+$/.test(query.get('size')) || !/^\d+$/.test(query.get('offset'))
      || !Number.isSafeInteger(size) || !Number.isSafeInteger(offset) || offset > size) return false
  if (size > (chat ? BASIC_UPLOAD_BYTES : BASIC_FILE_BYTES)) throw fault(chat ? 'BASIC_CHAT_UPLOAD_TOO_LARGE' : 'BASIC_UPLOAD_TOO_LARGE', 413)
  if (preflight) return empty
  const type = req.headers['content-type']
  return (type === 'application/octet-stream' || !chat && type === undefined) && /^\d+$/.test(length || '')
    && Number(length) <= size - offset && (!chat || Number(length) > 0 || size === 0)
}

// Both relay transports validate the read itself separately after preflight.
function imagePreflight(req) {
  if (req.method !== 'OPTIONS' || req.headers.range || req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] || 0) !== 0) return false
  const route = req.url.split('?', 1)[0]
  const method = String(req.headers['access-control-request-method'] || '').toUpperCase()
  if (/(^|,)\s*range\s*(,|$)/i.test(String(req.headers['access-control-request-headers'] || ''))) return false
  if (route === '/api/session.attachment') return method === 'POST'
  if (route !== '/fs/file' || !['GET', 'HEAD'].includes(method)) return false
  const query = new URL(req.url, 'http://relay.invalid').searchParams
  return !query.has('download') && query.getAll('path').length === 1 && /\.(?:png|jpe?g|gif|webp)$/i.test(query.get('path'))
}

function basicPolicy(req) {
  const url = new URL(req.url, 'http://relay.invalid')
  let route
  try { route = decodeURIComponent(url.pathname).replace(/\/+$/, '') } catch { throw fault('INVALID_PATH') }
  if (/[\\%]/.test(route)) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
  if (route === '/fs/file' && !url.searchParams.has('download') && ['GET', 'HEAD'].includes(req.method)
      && url.searchParams.getAll('path').length === 1 && /\.(?:png|jpe?g|gif|webp)$/i.test(url.searchParams.get('path')) && !req.headers.range) return 'image'
  if (route === '/fs' || route.startsWith('/fs/') || /^\/(?:remote\/)?(?:admin\/)?api\/(?:session-file|file-inbox)(?:\/|$)/.test(route)
      || /^\/api\/(?:session[./](?:export|uploadFile(?:Binary)?)|fileUploads[./]upload|attachments?(?:[./]|$)|files?(?:[./]|$))/i.test(route)) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
  if (route === '/api/session.attachment') return 'attachment'
  return null
}
async function imageResponse(response, res, mode) {
  // Filtering the body rebuilds the headers. Keep the gateway's CORS decision
  // for success, 304 and local validation errors without forwarding cookies.
  const origin = res.req.headers.origin
  res.setHeader('vary', 'Origin')
  if (origin && response.headers['access-control-allow-origin'] === origin) {
    res.setHeader('access-control-allow-origin', origin)
    const expose = response.headers['access-control-expose-headers']
    if (expose) res.setHeader('access-control-expose-headers', expose)
  }
  const deny = () => {
    response.destroy()
    if (res.headersSent) return res.destroy()
    res.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ error: 'FILE_TRANSFER_NOT_ALLOWED', message: '此接口仅支持预览对话图片。' }))
  }
  // Buffer only bounded image responses. No arbitrary file bytes reach the browser first.
  try {
    const parts = []; let size = 0
    const max = mode === 'attachment' ? Math.ceil(IMAGE_MAX / 3) * 4 + 16384 : IMAGE_MAX
    if (Number(response.headers['content-length']) > max || response.headers['content-encoding']) return deny()
    if (response.statusCode === 304) { res.writeHead(304, { 'cache-control': 'no-cache' }); res.end(); return }
    if (mode === 'image' && !IMAGE.test(String(response.headers['content-type'] || '').split(';')[0])) return deny()
    for await (const chunk of response) { size += chunk.length; if (size > max) return deny(); parts.push(chunk) }
    const data = Buffer.concat(parts)
    if (mode === 'attachment') {
      const envelope = JSON.parse(data.toString('utf8')), value = envelope?.result?.value
      if (envelope?.result?.ok !== true || !IMAGE.test(value?.attachment?.mediaType || '') || typeof value?.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) return deny()
      if (!imageMagic(Buffer.from(value.data, 'base64'), value.attachment.mediaType)) return deny()
    } else if (!imageMagic(data, String(response.headers['content-type']).split(';')[0]) && data.length) return deny()
    res.writeHead(response.statusCode, { 'content-type': mode === 'attachment' ? 'application/json' : response.headers['content-type'], 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff', ...(response.headers.etag ? { etag: response.headers.etag } : {}) })
    res.end(data)
  } catch { deny() }
}
function imageMagic(bytes, type) {
  if (type === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  if (type === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (type === 'image/gif') return /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
  return type === 'image/webp' && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
}
async function basicBody(req) {
  const url = new URL(req.url, 'http://relay.invalid')
  if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) return null
  const parts = []; let size = 0
  for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024 * 1024) throw fault('BODY_TOO_LARGE', 413); parts.push(chunk) }
  const raw = Buffer.concat(parts)
  if (raw.length === 0 && url.pathname === '/api/ws-ticket') return raw
  let value
  try { value = JSON.parse(raw.toString('utf8')) } catch { throw fault('INVALID_JSON') }
  if (value?.type === 'client-request' && value.method !== decodeURIComponent(url.pathname.slice(5))) throw fault('RPC_ROUTE_MISMATCH', 403)
  // The operations endpoint must not be used to tunnel a file/attachment request.
  if (url.pathname === '/api/operations' && /^(?:session[./](?:attachment|export)|files?[./])/.test(String(value?.method))) throw fault('FILE_TRANSFER_NOT_ALLOWED', 403)
  return raw
}
module.exports = { BASIC_UPLOAD_BYTES, BASIC_FILE_BYTES, basicPolicy, imagePreflight, imageResponse, basicBody, basicUploadRequest, fileTrafficRequest, basicDownloadRequest, guardBasicDownload, relayFileRequest, rejectOverrides }
},
"./tunnel-ws.cjs": function(require, module, exports) {
'use strict'
// Cloudflare supports a WebSocket upgrade. Only binary TLS records cross it.
const { Duplex } = require('node:stream')
const crypto = require('node:crypto')
const tls = require('node:tls')
const http = require('node:http')
const { loadIdentity, rotateIdentity } = require('./e2ee-identity.cjs')
const { DeviceStore } = require('./e2ee-devices.cjs')
const path = require('node:path')
const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const route = '/dsh/v1/encrypted'

function frame(data, opcode = 2) {
  const n = data.length
  const header = Buffer.alloc(n < 126 ? 2 : n <= 65535 ? 4 : 10)
  header[0] = 128 | opcode
  header[1] = n < 126 ? n : n <= 65535 ? 126 : 127
  if (n >= 126 && n <= 65535) header.writeUInt16BE(n, 2)
  if (n > 65535) header.writeBigUInt64BE(BigInt(n), 2)
  return Buffer.concat([header, data])
}

function websocket(socket, head) {
  let pending = head, fragmented = false
  const stream = new Duplex({
    read() { socket.resume() },
    write(bytes, _, done) { socket.write(frame(bytes), done) },
    final(done) { socket.end(frame(Buffer.alloc(0), 8), done) },
    destroy(err, done) { socket.destroy(); done(err) }
  })
  const read = chunk => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
    while (pending.length >= 2) {
      const opcode = pending[0] & 15, fin = pending[0] & 128
      let size = pending[1] & 127, off = 2
      if (pending[0] & 112 || !(pending[1] & 128) ||
          (opcode >= 8 && (!fin || size > 125))) return stream.destroy()
      if (size === 126) {
        if (pending.length < 4) return
        size = pending.readUInt16BE(2); off = 4
      } else if (size === 127) {
        if (pending.length < 10) return
        if (pending.readUInt32BE(2)) return stream.destroy()
        size = pending.readUInt32BE(6); off = 10
      }
      if (size > 65536) return stream.destroy()
      if (pending.length < off + 4 + size) return
      const payload = pending.subarray(off + 4, off + 4 + size)
      for (let i = 0; i < size; i++) payload[i] ^= pending[off + (i & 3)]
      pending = pending.subarray(off + 4 + size)
      if (opcode === 8) return stream.destroy()
      if (opcode === 9) { if (!socket.write(frame(payload, 10))) { socket.pause(); socket.once('drain', () => socket.resume()) }; continue }
      if (opcode === 10) continue
      if (opcode !== (fragmented ? 0 : 2)) return stream.destroy()
      fragmented = !fin
      if (!stream.push(payload)) socket.pause()
    }
  }
  socket.on('data', read)
  socket.on('error', () => stream.destroy())
  socket.on('close', () => stream.destroy())
  stream.on('error', () => socket.destroy())
  if (head.length) read(Buffer.alloc(0))
  return stream
}

function encryptedEntry(root, session, dispatch) {
  const directory = path.join(root, session.fixed ? digest(session.url) : 'temporary')
  const identity = session.fixed ? loadIdentity(directory) : rotateIdentity(directory)
  const devices = new DeviceStore(directory, identity)
  const active = id => {
    const d = devices.active(id)
    return d && (d.firstPublicAccessAt || Date.now() - d.createdAt < 120000)
  }
  function expireUnused() {
    for (const d of devices.routes()) if (!active(d.id)) devices.revoke(d.id)
  }
  const inner = http.createServer()
  for (const event of ['request', 'upgrade']) inner.on(event, (req, ...rest) => {
    try {
      const id = devices.authorize(req.headers['x-dsh-relay-device'])
      if (id !== req.socket.deviceId || !active(id)) return req.socket.destroy()
      devices.rememberPublicAccess(id)
      delete req.headers['x-dsh-relay-device']
      req.headers.authorization = 'Bearer ' + session.token
      dispatch(session, event, req, ...rest)
    } catch { req.socket.destroy() }
  })
  const context = tls.createSecureContext({ cert: identity.certificate, key: identity.privateKey,
    minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' })
  return {
    pair() {
      expireUnused()
      // Replace an unredeemed QR immediately, keeping paired devices intact.
      for (const d of devices.list()) if (d.active && !d.firstPublicAccessAt) devices.revoke(d.id)
      const { pairing } = devices.create({ label: 'Android', expiresAt: Date.now() + 90 * 86400000, publicUrl: session.url })
      return { url: session.url, pairing: { ...pairing, relayUrl: session.url + route } }
    },
    forget() {
      for (const d of devices.routes()) devices.revoke(d.id)
      for (const socket of session.sockets) socket.destroy()
      session.reached = false
    },
    handle(event, req, socket, head) {
      if (event === 'request') {
        socket.writeHead(404, { 'cache-control': 'no-store' })
        return socket.end()
      }
      const key = req.headers['sec-websocket-key']
      const token = /^DSHRelay ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
      const device = token && devices.routes().find(d => d.routeTokenHash === digest(token))
      if (!device || !active(device.id) || req.url !== route || req.method !== 'GET' ||
          req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
          !/^[\w+/]{22}==$/.test(key || '')) return socket.destroy()
      const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
      const stream = websocket(socket, head)
      const secure = new tls.TLSSocket(stream, { isServer: true, secureContext: context })
      const timer = setTimeout(() => socket.destroy(), 10000)
      const expiry = setInterval(() => { if (!active(device.id)) socket.destroy() }, 5000)
      socket.once('close', () => { clearTimeout(timer); clearInterval(expiry); secure.destroy() })
      secure.on('error', () => socket.destroy())
      secure.once('secure', () => {
        clearTimeout(timer)
        secure.deviceId = device.id
        inner.emit('connection', secure)
      })
    }
  }
}
module.exports = { encryptedEntry }
},
"./cloudflare.cjs": function(require, module, exports) {
'use strict'
// Optional, temporary Cloudflare Quick Tunnel. No shell, login or system install.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { pipeline } = require('node:stream/promises')

// https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2
const version = '2026.12.2'
const assets = {
  'win32-x64': ['windows-amd64.exe', '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
  'win32-ia32': ['windows-386.exe', '017709a6d7e6bebb1e6691a0e856002a78ba1431531a31495ce85a04c69305b1'],
  'linux-x64': ['linux-amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
  'linux-arm64': ['linux-arm64', '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
  'linux-arm': ['linux-arm', 'e175a36a85d351d0eb2078bd1f7b7b1ce65330644ab85ce30849244f4eb60010'],
}
const failed = code => Object.assign(new Error(code), { reason: code })
const limit = 100 * 1024 * 1024
async function verify(file, checksum, signal) {
  const stat = await fs.promises.lstat(file)
  if (!stat.isFile() || stat.size > limit) throw failed('INTEGRITY')
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk)
  if (hash.digest('hex') !== checksum) throw failed('INTEGRITY')
}

async function executable(dir, signal, downloading) {
  await fs.promises.mkdir(dir, { mode: 0o700, recursive: true })
  const custom = process.env.DSH_REMOTE_CLOUDFLARED
  if (custom) {
    if (!path.isAbsolute(custom)) throw failed('BINARY')
    return custom
  }
  const asset = assets[process.platform + '-' + process.arch]
  if (!asset) {
    for (const file of ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared']) {
      if (fs.existsSync(file)) return file
    }
    throw failed('BINARY')
  }
  const [name, checksum] = asset
  const file = path.join(dir, version + '-' + name)
  if (!fs.existsSync(file)) {
    downloading()
    const tmp = file + '.' + crypto.randomBytes(12).toString('hex')
    try {
      const url = 'https://github.com/cloudflare/cloudflared/releases/download/' + version + '/cloudflared-' + name
      const response = await fetch(url, { signal })
      if (!response.ok || !response.url.startsWith('https://') || Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel()
        throw failed('DOWNLOAD')
      }
      await pipeline(response.body, async function * (source) {
        let size = 0
        for await (const chunk of source) {
          size += chunk.length
          if (size > limit) throw failed('DOWNLOAD')
          yield chunk
        }
      }, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o700 }), { signal })
      await verify(tmp, checksum, signal)
      await fs.promises.rename(tmp, file)
    } finally {
      await fs.promises.unlink(tmp).catch(() => {})
    }
  }
  await verify(file, checksum, signal)
  return file
}

function fixedOrigin(value) {
  if (typeof value !== 'string' || value.length > 253 ||
      !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/?$/i.test(value)) return ''
  const url = new URL(value)
  if (/(?:^|\.)(?:localhost|local|internal|trycloudflare\.com|lan|home|arpa)$/i.test(url.hostname)) return ''
  return url.origin
}

class QuickTunnel {
  constructor({ dispatch, revoke, launch = spawn, prepare = executable, directory = path.join(os.homedir(), '.dsh-remote', 'cloudflare') }) {
    this.directory = directory
    this.dispatch = dispatch
    this.revoke = revoke
    this.launch = launch
    this.prepare = prepare
    this.error = ''
  }
  status() {
    const s = this.current
    if (!s) return { phase: this.error ? 'failed' : 'off', error: this.error }
    const ready = s.url && s.registered
    return { phase: ready ? 'registered' : s.phase, url: ready ? s.url : '', reached: !!s.reached,
      ...(s.fixed ? { fixed: true, port: s.port } : {}), ...(s.encrypted ? { encrypted: true } : {}) }
  }
  pairing() {
    if (this.status().phase !== 'registered') return null
    if (this.current.entry) return this.current.entry.pair()
    return { url: this.current.url, token: this.current.token }
  }
  stop(error = '') {
    const s = this.current
    this.current = null
    this.error = error
    if (!s) return
    s.abort.abort()
    clearTimeout(s.timer)
    s.listener?.close()
    for (const socket of s.sockets) socket.destroy()
    if (s.child?.pid && s.child.exitCode === null && !s.child.signalCode) s.child.kill('SIGKILL')
    this.revoke(s.id)
  }
  start({ fixed = false, url, port = 18787, encrypted = false } = {}) {
    if (this.current) return this.status()
    const origin = fixed && fixedOrigin(url)
    if (fixed && (!origin || !Number.isInteger(port) || port < 1024 || port > 65535)) throw failed('ADDRESS')
    if ((fixed || encrypted) && process.env.DSH_REMOTE_RELAY_E2EE === '0') throw failed('POLICY')
    this.error = ''
    const s = this.current = { phase: 'starting', fixed, encrypted: fixed || encrypted, url: origin || '', port: fixed ? port : 0, sockets: new Set(), abort: new AbortController(),
      token: crypto.randomBytes(32).toString('base64url'), id: crypto.randomBytes(16).toString('hex') }
    s.timer = setTimeout(() => this.stop('TIMEOUT'), 180000)
    this.run(s).catch(error => {
      if (this.current === s) this.stop(error.reason || (s.phase === 'downloading' ? 'DOWNLOAD' : 'BINARY'))
    })
    return this.status()
  }
  async run(s) {
    const dir = this.directory
    if (s.encrypted) {
      try { s.entry = require('./tunnel-ws.cjs').encryptedEntry(path.join(dir, 'devices'), s, this.dispatch) }
      catch { throw failed('IDENTITY') }
    }
    const bin = s.fixed ? null : await this.prepare(dir, s.abort.signal, () => { s.phase = 'downloading' })
    if (this.current !== s) return
    s.phase = 'starting'
    // Only the mobile entry point listens here. Never forward to the LAN management port.
    const listener = s.listener = http.createServer()
    listener.maxConnections = 64
    listener.on('connection', socket => {
      s.sockets.add(socket)
      socket.once('close', () => s.sockets.delete(socket))
    })
    for (const event of ['request', 'upgrade']) listener.on(event, (req, ...rest) => {
      if (this.current !== s || !s.registered || !s.url) return req.socket.destroy()
      if (s.entry) return s.entry.handle(event, req, ...rest)
      this.dispatch(s, event, req, ...rest)
    })
    listener.on('error', () => { if (this.current === s) this.stop('LISTENER') })
    listener.listen({ port: s.port, host: '127.0.0.1', signal: s.abort.signal })
    await once(listener, 'listening', { signal: s.abort.signal })
    if (this.current !== s) return
    if (s.fixed) {
      s.registered = true
      clearTimeout(s.timer)
      return
    }
    const origin = 'http://127.0.0.1:' + listener.address().port
    const env = { HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir }
    for (const key of ['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG']) if (process.env[key]) env[key] = process.env[key]
    const child = s.child = this.launch(bin, ['tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:0',
      '--grace-period', '1s', '--protocol', 'http2', '--url', origin],
      { cwd: dir, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    child.once('error', () => { if (this.current === s) this.stop('BINARY') })
    child.once('exit', () => { if (this.current === s) this.stop('DISCONNECTED') })
    clearTimeout(s.timer)
    s.timer = setTimeout(() => this.stop('TIMEOUT'), 60000)
    for (const stream of [child.stdout, child.stderr]) {
      let partial = ''
      stream.setEncoding('utf8')
      stream.on('data', chunk => {
        if (this.current !== s) return
        const lines = (partial + chunk).split(/[\r\n]/)
        partial = lines.pop().slice(-2048)
        for (const line of lines) {
          const match = line.match(/\|\s+(https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com)\s+\|/i)
          if (match && !s.url) s.url = match[1]
          if (line.includes('Registered tunnel connection')) s.registered = true
          if (/Unregistered tunnel connection|Retrying connection|Connection terminated|Serve tunnel error/i.test(line)) {
            s.registered = false
            s.phase = 'reconnecting'
          }
          if (s.registered && s.url) clearTimeout(s.timer)
        }
      })
    }
  }
}
module.exports = { QuickTunnel, executable }
},
"./host.cjs": function(require, module, exports) {
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { RelayClient, enroll, postRelay } = require('./client.cjs')
const { fault } = require('./registry.cjs')
const { loadIdentity, HOSTNAME } = require('./e2ee-identity.cjs')
const { createPairing } = require('./e2ee-channel.cjs')
const { E2eeEndpoint } = require('./e2ee-endpoint.cjs')
const { DeviceStore } = require('./e2ee-devices.cjs')
const { BASIC_UPLOAD_BYTES, BASIC_FILE_BYTES } = require('./basic-policy.cjs')
const DEFAULT_ORIGIN = 'https://relay-pilot.blankalwaysgoeson.site'

// Runs inside the gateway process: no launcher, scheduled task or runtime install.
class RelayHost {
  constructor({ root, gateway, origin = DEFAULT_ORIGIN, ca, e2eeEnabled }) {
    this.root = root; this.gateway = gateway; this.origin = origin; this.ca = ca
    this.file = path.join(root, 'connection.json'); this.keyFile = path.join(root, 'host-private.pem')
    this.legacyRoot = path.join(path.dirname(root), 'owner-preview')
    this.client = null; this.phase = 'disabled'; this.daily = null; this.updatedAt = null; this.busy = false
    this.config = null; this.error = ''
    this.e2eeOverride = e2eeEnabled; this.endpoint = null; this.e2eeFingerprint = ''; this.devices = null
    if (fs.existsSync(this.file)) {
      try { this.config = JSON.parse(fs.readFileSync(this.file, 'utf8')) }
      catch { this.phase = 'error'; this.error = 'LOCAL_STATE_INVALID' }
    }
    this.e2eeEnabled = e2eeEnabled ?? (this.config?.e2eeEnabled === true)
  }
  save(config) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const temp = this.file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
    try { fs.writeFileSync(temp, JSON.stringify(config) + '\n', { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, this.file) }
    finally { try { fs.unlinkSync(temp) } catch {} }
    this.config = config
  }
  e2eeAllowed() {
    // Encryption is independent of file-transfer and quota entitlements.
    return !!this.config && !this.config.detached && this.e2eeOverride !== false
  }
  enrollmentFingerprint() {
    fs.mkdirSync(this.root,{recursive:true,mode:0o700})
    if(!fs.existsSync(this.keyFile)){
      const pair=crypto.generateKeyPairSync('ed25519')
      fs.writeFileSync(this.keyFile,pair.privateKey.export({format:'pem',type:'pkcs8'}),{flag:'wx',mode:0o600})
    }
    const key=crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(this.keyFile)))
    return crypto.createHash('sha256').update(key.export({format:'pem',type:'spki'})).digest('hex')
  }
  regularQuotaAvailable() {
    return (this.daily?.unlimited || this.daily?.remainingBytes > 0) && this.daily.resetsAt > Date.now()
  }
  fullFileAccess() {
    return this.daily?.fileTransfer === true && this.daily.resetsAt > Date.now()
  }
  uploadLimit(req, filePage = false) {
    return this.isRelayRequest(req) && this.config?.quotaPeriod === 'month' && !this.fullFileAccess()
      ? (filePage ? BASIC_FILE_BYTES : BASIC_UPLOAD_BYTES) : null
  }
  status() {
    const config = this.config?.detached ? null : this.config
    let phase = this.phase
    const e2eeAllowed = this.e2eeAllowed()
    if (config && Date.now() >= config.expiresAt) phase = 'expired'
    else if (config?.enabled && this.daily?.exhausted && (this.e2eeEnabled || !this.daily.fallbackRemainingBytes)) phase = 'quota-exceeded'
    else if (config?.enabled && this.daily?.unavailable) phase = 'quota-unavailable'
    const daily = this.daily?.unlimited
      ? { unlimited: true, period: this.daily.period, usedBytes: this.daily.usedBytes,
          resetsAt: this.daily.resetsAt, fileTransfer: true }
      : this.daily
    return { supported: true, enabled: !!config?.enabled, configured: !!config, phase,
      publicUrl: config?.publicUrl || '', expiresAt: config?.expiresAt || null,
      ...(['early-test','afdian-31'].includes(config?.displayPlan) ? { displayPlan: config.displayPlan } : {}),
      fingerprint: config?.fingerprint || '', daily, usageUpdatedAt: this.updatedAt,
      quotaPending: !!config?.enabled && !this.daily, error: this.error,
      quotaPeriod: config?.quotaPeriod || 'day', fileTransfer: config?.quotaPeriod === 'month' ? this.daily?.fileTransfer === true : config?.fileTransfer !== false,
      e2ee: { allowed: e2eeAllowed, enabled: e2eeAllowed && this.e2eeEnabled, configured: e2eeAllowed && !!this.endpoint, fingerprint: e2eeAllowed ? this.e2eeFingerprint : '', deviceCount: e2eeAllowed ? this.devices?.routes().length || 0 : 0 },
      server: this.origin, busy: this.busy, legacyAvailable: !config && !!this.legacy(),
      activationImport: true, ...(config?.activationId ? { activationId: config.activationId } : {}) }
  }
  legacy() {
    try {
      const config = JSON.parse(fs.readFileSync(path.join(this.legacyRoot,'connection.json'),'utf8'))
      if (config.tunnelOrigin !== this.origin || config.expiresAt <= Date.now() || !fs.existsSync(path.join(this.legacyRoot,'host-private.pem'))) return null
      return config
    } catch { return null }
  }
  startSaved() {
    if (this.config?.enabled) {
      try { this.start() } catch { this.phase = 'error'; this.error = 'LOCAL_STATE_INVALID' }
    }
  }
  start() {
    this.stop()
    this.daily = null
    if (!this.config || !fs.existsSync(this.keyFile)) throw fault('HOST_NOT_CONFIGURED', 409)
    if (this.config.expiresAt <= Date.now()) { this.phase = 'expired'; return }
    // Only the operator-configured service is allowed, never a target supplied by a browser.
    if (this.config.tunnelOrigin !== this.origin) throw fault('RELAY_SERVER_MISMATCH', 409)
    this.e2eeEnabled = this.e2eeAllowed() && (this.e2eeOverride ?? (this.config.e2eeEnabled === true))
    let e2ee
    if (this.e2eeEnabled) {
      const identity = loadIdentity(this.root)
      this.devices = new DeviceStore(this.root, identity)
      const policy = this.config.quotaPeriod === 'month' ? 'sponsor-basic'
        : this.config.quotaPeriod !== 'month' && Number(this.config.dailyLimitBytes) > 0 ? 'standard' : null
      if (!policy) throw fault('E2EE_POLICY_REQUIRED')
      const { gatewayAddress } = require('./client.cjs')
      this.endpoint = new E2eeEndpoint({ identity, target: gatewayAddress(this.gateway), policy, expiresAt: this.config.expiresAt, devices: this.devices,
        allowFiles: () => this.fullFileAccess(), allowSmallUploads: () => this.regularQuotaAvailable(),
        requireFileLane: () => Number(this.daily?.basicReserveBytes) > 0 })
      const endpoint = this.endpoint
      e2ee = { routeTokenHash: crypto.createHash('sha256').update(identity.routeToken).digest('hex'), devices: this.devices.routes(this.config.expiresAt), policy, allowPlain: true, fileLane: true,
        accept: (...args) => endpoint.accept(...args), acceptPlain: (...args) => endpoint.acceptPlain(...args) }
      const pairing = createPairing(identity.certificate, HOSTNAME)
      this.e2eeFingerprint = pairing.fingerprint
      // Shared prototype credentials are no longer usable or exported.
      fs.rmSync(path.join(this.root, 'e2ee', 'pairing.json'), {force:true})
    }
    const client = new RelayClient({ ...this.config, gateway: this.gateway, privateKey: fs.readFileSync(this.keyFile), ca: this.ca, e2ee })
    this.client = client; this.phase = 'connecting'; this.error = ''
    client.on('status', status => { if (this.client === client) this.phase = status })
    client.on('authorization', authorization => {
      if (this.client !== client) return
      const monthly = this.config?.quotaPeriod === 'month'
      if (!monthly && !['early-test','afdian-31'].includes(authorization.displayPlan)) return
      const { expiresAt } = authorization
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > 8.64e15) return
      if (!monthly && this.config.displayPlan !== authorization.displayPlan || this.config.expiresAt !== expiresAt) {
        try { this.save({ ...this.config, ...(!monthly ? { displayPlan: authorization.displayPlan } : {}), expiresAt }) }
        catch { this.error = 'LOCAL_STATE_WRITE_FAILED'; return }
      }
      client.expiresAt = expiresAt
      if (this.endpoint) this.endpoint.expiresAt = expiresAt
    })
    client.on('usage', daily => {
      if (this.client !== client) return
      this.daily = daily; this.updatedAt = Date.now()
    })
    client.start()
  }
  stop() { const client = this.client; this.client = null; client?.stop(); this.endpoint?.close(); this.endpoint = null; this.phase = 'disabled' }
  isRelayRequest(req) { return require('./gateway-sockets.cjs').contains(req) }
  deviceStatus() { return { ...this.status(), devices: this.devices?.list() || [] } }
  pairingActivity() {
    return (this.devices?.list() || []).filter(device => device.active)
      .map(({setupId, createdAt, firstPublicAccessAt}) => ({setupId, createdAt, firstPublicAccessAt}))
  }
  async changeDevice(value) {
    if (this.busy) throw fault('RELAY_OPERATION_BUSY',409)
    if (!this.config) throw fault('HOST_NOT_CONFIGURED',409)
    if (this.e2eeOverride === false && ['enable-encryption','rotate-identity'].includes(value.action)) throw fault('E2EE_DISABLED_BY_POLICY',409)
    this.busy = true
    try {
      if (value.action === 'enable-encryption') {
        this.e2eeOverride = undefined
        this.save({...this.config,e2eeEnabled:true})
      } else if (value.action === 'rotate-identity') {
        if (value.confirm !== 'REPAIR_ALL_DEVICES') throw fault('E2EE_CONFIRMATION_REQUIRED')
        this.stop(); require('./e2ee-identity.cjs').rotateIdentity(this.root)
        this.devices = null; this.e2eeFingerprint = ''; this.e2eeOverride = undefined
        this.save({...this.config,e2eeEnabled:true})
      } else {
        if (!this.e2eeEnabled || !this.devices) throw fault('E2EE_NOT_CONFIGURED',409)
        if (value.action === 'create-device') {
          const days = Number(value.days)
          if (!Number.isInteger(days) || days < 1 || days > 30) throw fault('INVALID_DEVICE')
          const identity = loadIdentity(this.root)
          const expiresAt = Math.min(this.config.expiresAt, Date.parse(new crypto.X509Certificate(identity.certificate).validTo), Date.now()+days*86400000)
          const result = this.devices.create({label:value.label,expiresAt,publicUrl:this.config.publicUrl,setupId:value.setupId})
          if (this.config.enabled) this.start()
          return {...this.deviceStatus(),...result}
        } else if (value.action === 'revoke-device') this.devices.revoke(value.id)
        else throw fault('INVALID_RELAY_ACTION')
      }
      if (this.config.enabled) this.start()
      else if (this.config.e2eeEnabled) {
        const identity=loadIdentity(this.root);this.devices=new DeviceStore(this.root,identity)
        this.e2eeEnabled=true;this.e2eeFingerprint=createPairing(identity.certificate,HOSTNAME).fingerprint
      }
      return this.deviceStatus()
    } finally {this.busy=false}
  }
  treeSignature(id, binding) {
    if (!this.config || this.config.grantId !== id || this.config.tunnelOrigin !== this.origin || !fs.existsSync(this.keyFile))
      throw fault('HOST_NOT_CONFIGURED', 409)
    return crypto.sign(null, Buffer.from(JSON.stringify(['dsh-relay-tree-v1', id, binding])),
      fs.readFileSync(this.keyFile)).toString('base64url')
  }
  async billingAccess() {
    const config = this.config
    if (!config || !fs.existsSync(this.keyFile)) throw fault('HOST_NOT_CONFIGURED', 409)
    if (this.busy || this.billingBusy) throw fault('RELAY_OPERATION_BUSY', 409)
    if (config.tunnelOrigin !== this.origin) throw fault('RELAY_SERVER_MISMATCH', 409)
    const { grantId } = config
    if (!/^[a-f0-9]{16}$/.test(grantId)) throw fault('HOST_NOT_CONFIGURED', 409)
    this.billingBusy = true
    try {
      const { nonce } = await postRelay(this.origin, '/sponsor/api/host/challenge', { grantId }, this.ca)
      if (typeof nonce !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(nonce)) throw fault('INVALID_SERVER_RESPONSE', 502)
      const proof = Buffer.from(JSON.stringify(['dsh-host-billing-v1', grantId, nonce]))
      const signature = crypto.sign(null, proof, fs.readFileSync(this.keyFile)).toString('base64url')
      const result = await postRelay(this.origin, '/sponsor/api/host/access', { grantId, nonce, signature }, this.ca)
      if (this.config?.grantId !== grantId || this.config?.fingerprint !== config.fingerprint || this.busy) throw fault('RELAY_OPERATION_BUSY', 409)
      if (!/^R[A-F0-9]{16}$/.test(result?.id) || !/^hr1\.[A-Za-z0-9_-]{43}$/.test(result?.token)) throw fault('INVALID_SERVER_RESPONSE', 502)
      return { id: result.id, token: result.token }
    } finally { this.billingBusy = false }
  }
  async detach(id) {
    if (this.config?.grantId !== id || this.config.detached) return
    await this.change('disable')
    if (this.config?.grantId !== id || this.config.enabled) throw fault('HOST_CHANGED', 409)
    this.save({ ...this.config, detached: true })
    this.daily = null; this.updatedAt = null
  }
  async change(action, key, activationId) {
    if (this.busy) throw fault('RELAY_OPERATION_BUSY', 409)
    this.busy = true
    try {
      if (action === 'import') {
        if (this.config) throw fault('HOST_ALREADY_CONFIGURED',409)
        const config=this.legacy()
        if (!config) throw fault('LEGACY_RELAY_UNAVAILABLE',409)
        const privateKey=fs.readFileSync(path.join(this.legacyRoot,'host-private.pem'))
        new RelayClient({...config,gateway:this.gateway,privateKey,ca:this.ca})
        const publicKey=crypto.createPublicKey(crypto.createPrivateKey(privateKey)).export({format:'pem',type:'spki'}).toString()
        fs.mkdirSync(this.root,{recursive:true,mode:0o700})
        if (fs.existsSync(this.keyFile)) fs.copyFileSync(this.keyFile,this.keyFile+'.before-import-'+crypto.randomBytes(8).toString('hex'),fs.constants.COPYFILE_EXCL)
        const temp=this.keyFile+'.'+crypto.randomBytes(8).toString('hex')+'.tmp'
        try { fs.writeFileSync(temp,privateKey,{flag:'wx',mode:0o600});fs.renameSync(temp,this.keyFile) }
        finally { try { fs.unlinkSync(temp) } catch {} }
        this.save({...config,fingerprint:crypto.createHash('sha256').update(publicKey).digest('hex'),enabled:true})
        // The old launcher observes this file and exits normally. Never kill a PID
        // supplied by a browser or terminate the user's DSH/gateway processes.
        fs.writeFileSync(path.join(this.legacyRoot,'stop.request'),'stop\n',{mode:0o600})
        await new Promise(resolve=>setTimeout(resolve,700))
        this.start()
      } else if (action === 'enroll' || action === 'activate-file') {
        const code = String(key || '').trim()
        const imported = action === 'activate-file'
        const match = (imported ? /^dsra_([a-f0-9]{16})\.[A-Za-z0-9_-]{43}$/ : /^dsrp_([a-f0-9]{16})\.[A-Za-z0-9_-]{43}$/).exec(code)
        if (!match) throw fault('INVALID_AUTHORIZATION', 400)
        if (imported && this.config && !this.config.detached && this.config.grantId !== match[1]) throw fault('HOST_ALREADY_CONFIGURED', 409)
        const activationHash = imported ? crypto.createHash('sha256').update(code).digest('hex') : null
        if (activationHash && this.config?.activationHash === activationHash && this.config.enabled) return this.status()
        fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
        if (!fs.existsSync(this.keyFile)) {
          const pair = crypto.generateKeyPairSync('ed25519')
          fs.writeFileSync(this.keyFile, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
        }
        const privateKey = crypto.createPrivateKey(fs.readFileSync(this.keyFile))
        const publicKey = crypto.createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString()
        const config = await enroll(this.origin, code, publicKey, this.ca)
        // Construct before replacing a working configuration; a malformed response cannot disable it.
        new RelayClient({ ...config, gateway: this.gateway, privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }), ca: this.ca })
        if (config.tunnelOrigin !== this.origin || new URL(config.publicUrl).protocol !== 'https:') throw fault('INVALID_SERVER_RESPONSE', 502)
        this.save({ ...config, fingerprint: crypto.createHash('sha256').update(publicKey).digest('hex'), enabled: true,
          e2eeEnabled: this.e2eeOverride ?? (this.config ? this.e2eeEnabled : false),
          ...(imported ? { activationId, activationHash } : {}) })
        this.daily = null; this.updatedAt = null; this.start()
      } else if (action === 'enable') {
        if (!this.config || this.config.detached) throw fault('HOST_NOT_CONFIGURED', 409)
        this.save({ ...this.config, enabled: true }); this.start()
      } else if (action === 'disable') {
        if (this.config) this.save({ ...this.config, enabled: false })
        // Allow the setting response to cross the tunnel before closing it.
        const client = this.client; this.client = null; this.phase = 'disabled'
        const endpoint = this.endpoint; this.endpoint = null
        const timer = setTimeout(() => { client?.stop(); endpoint?.close() }, 250); timer.unref?.()
      } else throw fault('INVALID_RELAY_ACTION', 400)
      return this.status()
    } finally { this.busy = false }
  }
}
module.exports = { AccountTree: require('./account-tree.cjs').AccountTree, RelayHost, DEFAULT_ORIGIN, QuickTunnel: require('./cloudflare.cjs').QuickTunnel }
},
"./account-tree.cjs": function(require, module, exports) {
'use strict'
// One owner per gateway profile. Only physical, locally managed hosts hold the
// account seed. No relay private key, Web session, LAN token or password is synced.
const fs=require('node:fs')
const crypto=require('node:crypto')
const path=require('node:path')
const {digest,fault}=require('./registry.cjs')
const {TreeBilling}=require('./tree-billing.cjs')
const random=n=>crypto.randomBytes(n).toString('base64url')
const un64=s=>Buffer.from(s,'base64url')
const idOK=s=>typeof s==='string' && /^[0-9a-f]{32}$/.test(s)
const roles=['manager','personal','limited']
const label=s=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,26):''
function check(ok,code='INVALID_TREE'){
  if(!ok)throw fault(code,code==='OWNER_REQUIRED'?403:409)
}
function equal(a,b){
  return typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)))
}
function mac(seed,domain,...args){
  return crypto.createHmac('sha256',un64(seed)).update(JSON.stringify(['remote-tree-v1',domain,...args])).digest()
}
function seal(key,value,domain){
  const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(Buffer.from(domain))
  const body=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()])
  return Buffer.concat([nonce,cipher.getAuthTag(),body]).toString('base64url')
}
function open(key,raw,domain){
  try{
    if(typeof raw!=='string'||raw.length>262144||!/^[\w-]+$/.test(raw))throw Error()
    const bytes=un64(raw),cipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
    cipher.setAAD(Buffer.from(domain))
    cipher.setAuthTag(bytes.subarray(12,28))
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8'))
  }catch{throw fault('INVALID_TREE',409)}
}
function freshPair(){
  const pair=crypto.createECDH('prime256v1')
  pair.generateKeys()
  return pair
}
function sessionKey(pair,other,nonce,usage){
  try{
    const shared=pair.computeSecret(un64(other))
    return Buffer.from(crypto.hkdfSync('sha256',shared,Buffer.from(nonce),Buffer.from(usage),32))
  }catch{throw fault('OWNER_REQUIRED',403)}
}
function atomic(file,value){
  const tmp=file+'.'+random(10)+'.tmp'
  try{
    const fd=fs.openSync(tmp,'wx',0o600)
    try{fs.writeFileSync(fd,value);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    fs.renameSync(tmp,file)
  }finally{try{fs.unlinkSync(tmp)}catch{}}
}
function normalizedRoutes(values){
  const urls=new Set()
  for(const text of values){
    try{
      const u=new URL(text)
      if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.hash||u.search||
        u.origin.length>250||['127.0.0.1','localhost','[::1]','0.0.0.0'].includes(u.hostname))continue
      urls.add(u.origin)
    }catch{}
  }
  return [...urls].slice(0,12)
}
function assertTree(t){
  check(t?.version===1&&idOK(t.account))
  // Controllers do not consume host slots. Bound snapshots by serialized bytes
  // (including tombstones), independently of the number of phones in a plan.
  check(Buffer.byteLength(JSON.stringify(t))<138000,'TREE_FULL')
  if(t.name!==undefined||t.nameSeq!==undefined)
    check(!!t.name&&label(t.name)===t.name&&Number.isSafeInteger(t.nameSeq)&&t.nameSeq>=1)
  for(const key of ['hosts','devices']){
    check(Array.isArray(t[key])&&(key!=='hosts'||t.hosts.length<=48)&&new Set(t[key].map(x=>x.id)).size===t[key].length)
    for(const r of t[key]){
      check(idOK(r.id)&&label(r.name)===r.name&&!!r.name&&Number.isSafeInteger(r.seq)&&r.seq>=1)
      check(r.nameSeq===undefined||Number.isSafeInteger(r.nameSeq)&&r.nameSeq>=1)
      if(key==='hosts')check((r.autoName===undefined||typeof r.autoName==='boolean')&&
        Array.isArray(r.urls)&&JSON.stringify(normalizedRoutes(r.urls))===JSON.stringify(r.urls)&&
        /^[0-9a-f]{64}$/.test(r.fingerprint))
      else {
        check(typeof r.pub==='string'&&digest(r.pub).slice(0,32)===r.id&&
          (r.defaultManager===undefined||typeof r.defaultManager==='boolean')&&
          (r.role===undefined||roles.includes(r.role))&&(r.role!=='limited'||idOK(r.scope)))
        if(r.roleHistory&&!r.removed)normalizeRole(r)
      }
    }
  }
}
// One counter per writing computer. Only the current, concurrent choices need
// to travel with the encrypted snapshot. A write replaces all choices it saw,
// but keeps their counters so a late packet cannot bring them back.
const canonical=x=>JSON.stringify(x)
const stamp=x=>digest(canonical(x)).slice(0,32)
function choice(by,role,scope,automatic){
  return {by,role,...(role==='limited'?{scope}:{}),...(automatic?{automatic:true}:{})}
}
function firstPhoneFlags(a,b){
  return {...(a.proposed||b.proposed?{proposed:true}:{}),...(a.dismissed||b.dismissed?{dismissed:true}:{})}
}
function historyOf(row){
  if(row.roleHistory)return row.roleHistory
  // A v1 row has no author. Distinct restrictions must remain distinguishable
  // even when disconnected older computers assigned the same sequence.
  const role=row.role||'legacy'
  const by=stamp(['v1',role,row.scope,!!row.defaultManager])
  return {clock:{[by]:row.seq},heads:[choice(by,role,row.scope,row.defaultManager)],
    ...(row.defaultManager?{proposed:true}:{})}
}
function joinHistory(a,b){
  const writers=[...new Set([...Object.keys(a.clock),...Object.keys(b.clock)])].sort()
  const clock=Object.fromEntries(writers.map(by=>[by,Math.max(a.clock[by]||0,b.clock[by]||0)]))
  const live=new Map()
  for(const [left,right] of [[a,b],[b,a]]){
    const concurrent=new Set(right.heads.map(h=>h.by))
    for(const h of left.heads){
      const seq=left.clock[h.by],seen=right.clock[h.by]||0
      if(seq>seen||seq===seen&&concurrent.has(h.by))live.set(canonical(h),h)
    }
  }
  check(live.size>0)
  return {clock,heads:[...live.keys()].sort().map(k=>live.get(k)),...firstPhoneFlags(a,b)}
}
function roleChoices(history){
  const written=history.heads.filter(h=>h.role!=='legacy')
  const manual=written.filter(h=>!h.automatic)
  if(!manual.length&&history.dismissed)return [{role:'personal'}]
  const distinct=new Map()
  for(const {role,scope} of manual.length?manual:written){
    const item=role==='limited'?{role,scope}:{role}
    distinct.set(canonical(item),item)
  }
  return [...distinct.keys()].sort().map(k=>distinct.get(k))
}
function applyHistory(row,history){
  const choices=roleChoices(history)
  check(choices.length>0)
  const scopes=choices.filter(h=>h.role==='limited').map(h=>h.scope)
  delete row.defaultManager
  delete row.scope
  delete row.roleSuspended
  // Project the intersection onto fields even old gateways understand.
  // For disjoint scopes there is no eligible host. Also deny explicitly on
  // upgraded gateways, regardless of the unavailable scope placeholder.
  row.role=scopes.length?'limited':choices.some(h=>h.role==='personal')?'personal':'manager'
  if(scopes.length>1){
    row.roleSuspended=true
    row.scope=stamp(['suspended',row.id])
  }else if(scopes.length)row.scope=scopes[0]
  if(row.role==='manager'&&!history.heads.some(h=>!h.automatic&&h.role==='manager'))row.defaultManager=true
  row.roleHistory=history
  row.seq=Object.values(history.clock).reduce((a,b)=>a+b,history.dismissed?1:0)
  check(Number.isSafeInteger(row.seq))
}
function normalizeRole(row){
  const {clock,heads}=row.roleHistory
  check(clock&&typeof clock==='object'&&!Array.isArray(clock)&&Array.isArray(heads)&&heads.length)
  check(row.roleHistory.proposed===undefined||row.roleHistory.proposed===true)
  check(row.roleHistory.dismissed===undefined||row.roleHistory.dismissed===true&&row.roleHistory.proposed)
  for(const [id,n] of Object.entries(clock))check(idOK(id)&&Number.isSafeInteger(n)&&n>0)
  for(const h of heads)check(idOK(h?.by)&&clock[h.by]&&
    (roles.includes(h.role)||h.role==='legacy')&&(h.role!=='limited'||idOK(h.scope))&&
    (h.automatic===undefined||h.automatic===true))
  const projected={id:row.id}
  applyHistory(projected,row.roleHistory)
  // Older gateways keep unknown properties on an edit but change the v1
  // projection. They cannot attest to having reviewed a concurrent conflict.
  if(projected.seq!==row.seq||projected.role!==row.role||projected.scope!==row.scope||
     !!projected.defaultManager!==!!row.defaultManager){
    applyHistory(row,joinHistory(row.roleHistory,historyOf({...row,roleHistory:undefined})))
  }else if(projected.roleSuspended)row.roleSuspended=true
}
function roleView(row,manage){
  const history=historyOf(row),choices=roleChoices(history)
  return {roleVersion:stamp([row.id,history]),roleSeq:row.seq,
    ...(manage&&choices.length>1?{roleConflict:choices}:{}),
    ...(row.roleSuspended?{roleSuspended:true}:{})}
}
function writeRole(row,by,role,scope,automatic=false){
  const before=historyOf(row)
  const clock={...before.clock,[by]:(before.clock[by]||0)+1}
  applyHistory(row,{clock:Object.fromEntries(Object.keys(clock).sort().map(k=>[k,clock[k]])),
    heads:[choice(by,role,scope,automatic)],...firstPhoneFlags(before,{proposed:automatic})})
}
// A relay enrollment belongs to one host, even after its pairing ID was reset.
// Leave existing stores readable. Reject a conflicting addition before committing it.
function checkHostIdentity(hosts,row){
  check(!hosts.some(h=>h.id!==row.id&&h.fingerprint===row.fingerprint),'ALREADY_LINKED')
}
// Name edits must not overwrite a concurrent route refresh or permission
// reduction. Older snapshots have no independent display-name revision.
function newerName(a,b){
  const n=(a.nameSeq||0)-(b.nameSeq||0)
  return n>0||(!n&&a.name>b.name)?a:b
}
function newerRow(old,row,isDevice){
  if(!!row.removed!==!!old.removed)return row.removed?row:old
  if(row.seq!==old.seq)return row.seq>old.seq?row:old
  // Automatic conflict resolution is not a manual permission edit.
  // An explicit choice at another host always beats the proposal.
  if(isDevice&&!!row.defaultManager!==!!old.defaultManager)return row.defaultManager?old:row
  return JSON.stringify(row)>JSON.stringify(old)?row:old
}
function mergeTree(before,after){
  assertTree(after)
  check(after.account===before.account,'ACCOUNT_MISMATCH')
  const result={version:1,account:before.account}
  const title=newerName(before,after)
  if(title.nameSeq){result.name=title.name;result.nameSeq=title.nameSeq}
  for(const name of ['hosts','devices']){
    const rows=new Map()
    for(const r of [...before[name],...after[name]]){
      const old=rows.get(r.id)
      // Revocations are terminal. Offline copies can never re-add a revoked controller.
      if(!old){rows.set(r.id,r);continue}
      let winner=newerRow(old,r,name==='devices')
      if(name==='devices'&&!winner.removed&&
          (old.roleHistory||r.roleHistory||old.role!==r.role||old.scope!==r.scope||!!old.defaultManager!==!!r.defaultManager)){
        const a=historyOf(old),b=historyOf(r)
        if(canonical(a)!==canonical(b)){
          winner={...winner}
          applyHistory(winner,joinHistory(a,b))
        }
      }
      const display=newerName(old,r)
      rows.set(r.id,winner.removed||!display.nameSeq||display===winner?winner:{
        ...winner,name:display.name,nameSeq:display.nameSeq,...(name==='hosts'?{autoName:false}:{})})
    }
    result[name]=[...rows.values()].sort((a,b)=>a.id.localeCompare(b.id))
    if(name==='hosts')for(const row of result.hosts){
      if(!before.hosts.some(h=>h.id===row.id&&h.fingerprint===row.fingerprint))
        checkHostIdentity(result.hosts,row)
    }
  }
  // Two hosts may each have approved their first phone while disconnected.
  // Choose from the historical proposals, not today's visible managers.
  // Otherwise an explicit edit arriving first could let a different default
  // survive on that replica. Dismissing a proposal never overrides a manual edit.
  let hasDefault=false
  result.devices=result.devices.map(row=>{
    if(!row.defaultManager&&!row.roleHistory?.proposed)return row
    if(!hasDefault){hasDefault=true;return row}
    if(row.removed||row.roleHistory?.dismissed)return row
    const next={...row}
    applyHistory(next,{...historyOf(row),dismissed:true})
    return next
  })
  assertTree(result)
  return result
}
class AccountTree {
  constructor({root,identity,describe,relay,now=Date.now,post,onRevoke=()=>{}}){
    Object.assign(this,{root,identity,describe,relay,now,onRevoke})
    this.file=path.join(root,'owner-tree.v1')
    this.keyFile=this.file+'.key'
    this.sessions=new Map()
    this.billing=new TreeBilling(this,post)
    this.data=null
    if(fs.existsSync(this.file)){
      try{
        this.data=open(this.localKey(),fs.readFileSync(this.file,'utf8'),'local:'+identity())
        assertTree(this.tree)
        check(this.tree.account===digest(this.data.seed).slice(0,32))
      }catch{this.data=null;this.damaged=true}
    }
  }
  get tree(){return this.data?.tree}
  localKey(){
    if(!fs.existsSync(this.file)&&!fs.existsSync(this.keyFile)){
      fs.mkdirSync(this.root,{recursive:true,mode:0o700})
      fs.writeFileSync(this.keyFile,crypto.randomBytes(32),{flag:'wx',mode:0o600})
    }
    const key=fs.readFileSync(this.keyFile)
    check(key.length===32)
    return key
  }
  save(next){
    check(!this.damaged,'TREE_DAMAGED')
    assertTree(next.tree)
    const sealed=seal(this.localKey(),next,'local:'+this.identity())
    check(sealed.length<=262144,'TREE_FULL')
    atomic(this.file,sealed)
    this.data=next
  }
  edit(change){
    const next=structuredClone(this.data)
    change(next);this.save(next)
  }
  record(name){
    const id=this.identity()
    check(idOK(id),'HOST_ID_UNAVAILABLE')
    const source=this.describe(),prior=this.tree?.hosts.find(h=>h.id===id)
    if(source.grant&&source.grant===this.data?.relayDetached){
      source.grant='';source.expiry=0;source.plan=''
      source.urls=source.urls.filter(u=>u!==this.relay.config?.publicUrl)
    }
    // Preserve the actual name for pairing and identification. Controllers
    // can use a compact label only when the owner hasn't chosen a name.
    const custom=label(name),system=label(source.name)||'主机 '+id.slice(-6)
    const row={id,name:custom||prior?.name||system,
      autoName:!custom&&(!prior||(prior.autoName??(prior.name===system))),
      fingerprint:source.fingerprint,urls:normalizedRoutes(source.urls),grant:source.grant||'',
      plan:source.plan||'',expiry:source.expiry||0,cloud:this.data?.cloud!==false,encrypted:!!source.encrypted,auto:prior?.auto!==false,seq:prior?.seq||1}
    if(row.grant&&row.grant===this.data?.relaySeat)row.treeRelay=true
    if(prior?.recovery)row.recovery=prior.recovery
    if(prior?.nameSeq)row.nameSeq=prior.nameSeq
    if(prior&&custom&&(custom!==prior.name||prior.autoName!==false))row.nameSeq=(prior.nameSeq||0)+1
    if(prior&&JSON.stringify(row)!==JSON.stringify(prior))row.seq++
    return row
  }
  publish(name){
    if(!this.data)return
    const row=this.record(name),old=this.tree.hosts.find(h=>h.id===row.id)
    if(old?.removed||JSON.stringify(row)===JSON.stringify(old))return
    checkHostIdentity(this.tree.hosts,row)
    this.edit(d=>{d.tree.hosts=d.tree.hosts.filter(h=>h.id!==row.id).concat(row).sort((a,b)=>a.id.localeCompare(b.id))})
  }
  rename({target='host',id,name,account}){
    check(this.data,'TREE_NOT_READY')
    if(account!==undefined)check(account===this.tree.account,'ACCOUNT_MISMATCH')
    const display=label(name)
    check(display&&display===name.trim()&&!/[\ud800-\udfff]/u.test(display),'INVALID_NAME')
    const kind=target==='host'?'hosts':target==='device'?'devices':null
    if(target==='host'&&id===undefined&&account===undefined)id=this.identity()
    check(target==='tree'?id===this.tree.account:kind&&idOK(id),'INVALID_TARGET')
    this.edit(d=>{
      const row=kind?d.tree[kind].find(x=>x.id===id&&!x.removed):d.tree
      check(row,'UNKNOWN_DEVICE')
      if(row.name===display&&(target!=='host'||row.autoName===false))return
      row.name=display
      row.nameSeq=(row.nameSeq||0)+1
      if(target==='host')row.autoName=false
    })
  }
  create(name,wallet,cloud=true){
    check(!this.data&&!this.damaged,'ALREADY_LINKED')
    const seed=random(32)
    if(wallet)check(typeof wallet==='string'&&/^dsw_[\w-]{43}$/.test(wallet),'INVALID_WALLET')
    const enabled=cloud===true||!!wallet
    this.save({seed,wallet:wallet||'dsw_'+random(32),cloud:enabled,
      tree:{version:1,account:digest(seed).slice(0,32),hosts:[{...this.record(name),cloud:enabled}],devices:[]}})
  }
  // A recovery kit is deliberately separate from the billing receipt. Only
  // the last standalone PC needs one; other PCs can rejoin an existing owner.
  standalone(){
    check(this.data&&this.roster().soleComputer&&!this.damaged,'USE_PRIMARY')
    check(!this.data.purchase,'PURCHASE_PENDING')
    check(!this.billing.lock,'BUSY')
  }
  exportKit(){
    this.standalone()
    const {seed,wallet,tree}=this.data
    const key=random(32)
    const archive='dtb1.'+seal(un64(key),{seed,wallet,tree,host:this.identity()},'owner-kit-v1')
    check(archive.length<262144,'TREE_FULL')
    this.exported=digest(JSON.stringify(this.data))
    return {archive,key:'dtk1.'+key}
  }
  restoreKit({archive,key}){
    check(!this.data&&!this.damaged,'ALREADY_LINKED')
    check(typeof key==='string'&&/^dtk1\.[\w-]{43}$/.test(key)&&
      typeof archive==='string'&&archive.startsWith('dtb1.'),'INVALID_TREE')
    let kit
    try{kit=open(un64(key.slice(5)),archive.slice(5),'owner-kit-v1')}catch{throw fault('INVALID_KIT',409)}
    const {seed,wallet,host,tree}=kit
    assertTree(tree)
    check(/^[\w-]{43}$/.test(seed)&&/^dsw_[\w-]{43}$/.test(wallet)&&tree.account===digest(seed).slice(0,32))
    const current=tree.hosts.filter(h=>!h.removed)
    check(current.length===1&&current[0].id===host)
    const row={...this.record(current[0].name),cloud:false,recovery:random(16),seq:current[0].seq+1}
    if(current[0].autoName===true)row.autoName=true
    // Never restore access from a potentially stale backup. Keep revocations,
    // retire the old host and require fresh, local approval after a reinstall.
    tree.hosts=tree.hosts.filter(h=>h.id!==row.id&&h.fingerprint!==row.fingerprint)
      .map(h=>h.removed?h:{...h,removed:true,seq:h.seq+1}).concat(row)
    tree.devices=tree.devices.filter(d=>d.removed)
    this.save({seed,wallet,cloud:false,tree,recovery:row.recovery})
    this.resetSessions()
  }
  resetSessions(){
    this.sessions.clear()
    this.upgrade=null
    this.code=this.pending=this.pairing=this.exported=null
    this.billing.manual=null;this.billing.value=null;this.billing.services=null;this.billing.error='';this.billing.next=0
    this.onRevoke(true)
  }
  // Only the requesting host can open the short-lived reply.
  prepare(name,moving=false){
    if(moving){
      this.standalone()
      check(this.exported===digest(JSON.stringify(this.data)),'BACKUP_REQUIRED')
    }else check(!this.data&&!this.damaged,'ALREADY_LINKED')
    return this.prepareRequest(name,moving?this.exported:null)
  }
  prepareRequest(name,source,unify){
    const moving=!!source
    const pair=freshPair(),nonce=random(24),until=this.now()+(unify?120000:600000),host=this.record(name)
    if(moving)host.seq=1
    this.pending={pair,nonce,until,host,source,unify}
    return 'dtr1.'+Buffer.from(JSON.stringify({nonce,until,host,...(moving?{moving:true}:{}),pub:pair.getPublicKey('base64url')})).toString('base64url')
  }
  readRequest(text){
    check(this.data&&typeof text==='string'&&/^dtr1\.[\w-]{60,8192}$/.test(text))
    const {nonce,until,host,pub,moving}=JSON.parse(un64(text.slice(5)))
    check(typeof nonce==='string'&&/^[\w-]{32}$/.test(nonce)&&Number.isSafeInteger(until)&&until>this.now()&&until<=this.now()+660000,'EXPIRED')
    check(host?.id!==this.identity()&&host.seq===1&&!host.removed&&!this.tree.hosts.some(h=>h.id===host.id),'ALREADY_LINKED')
    return {nonce,until,host,pub,moving}
  }
  approve(text,defer=false){
    const {nonce,host,pub,moving}=this.readRequest(text)
    const pair=freshPair(),key=sessionKey(pair,pub,nonce,'tree-invite-v1')
    const {seed,wallet,cloud,tree}=this.data
    const next=mergeTree(tree,{...tree,hosts:[host],devices:[]})
    const response=seal(key,{seed,wallet,cloud,tree:next},nonce)
    if(!defer&&moving!==true)this.edit(d=>{d.tree=next})
    return 'dta1.'+pair.getPublicKey('base64url')+'.'+response
  }
  accept(text,managerId,moving=false,preview=false){
    const p=this.pending
    check(p&&p.until>this.now()&&!!p.source===moving,'EXPIRED')
    if(p.unify)check(managerId===p.unify.device&&this.manager(managerId),'OWNER_REQUIRED')
    if(moving){
      this.standalone()
      check(p.source===digest(JSON.stringify(this.data)),'BACKUP_REQUIRED')
    }else check(!this.data,'EXPIRED')
    check(typeof text==='string'&&/^dta1\.[\w-]+\.[\w-]+$/.test(text))
    const [,pub,raw]=text.split('.')
    const value=open(sessionKey(p.pair,pub,p.nonce,'tree-invite-v1'),raw,p.nonce)
    check(value.tree.account===digest(value.seed).slice(0,32)&&value.tree.hosts.some(h=>JSON.stringify(h)===JSON.stringify(p.host)))
    assertTree(value.tree)
    if(managerId)check(value.tree.devices.some(d=>d.id===managerId&&!d.removed&&d.role==='manager'),'OWNER_REQUIRED')
    if(p.unify)check(value.tree.account===p.unify.account&&
      value.tree.hosts.some(h=>!h.removed&&h.id===p.unify.primary),'ACCOUNT_MISMATCH')
    if(moving){
      check(this.tree.account!==value.tree.account,'ALREADY_LINKED')
      check(value.tree.hosts.some(h=>!h.removed&&h.id!==this.identity()))
      if(preview){
        p.reviewed=digest(text)
        return {target:value.tree.account,hosts:value.tree.hosts.filter(h=>!h.removed&&h.id!==this.identity()).map(h=>h.name)}
      }
      check(p.reviewed===digest(text),'REVIEW_REQUIRED')
      value.cloud=false
    }
    this.save(value);this.pending=null
    if(moving)this.resetSessions()
  }
  // Automatic consolidation is deliberately narrower than desktop migration.
  // Only a stand-alone, local phone pairing can move. Leave any shared,
  // recovered or paid tree to the existing backup and review workflow.
  canConsolidate(device){
    const d=this.data
    return !!(this.manager(device)&&d.cloud===false&&!d.purchase&&!d.recovery&&!d.relaySeat&&!d.relayDetached&&
      this.tree.hosts.length===1&&this.tree.hosts[0].id===this.identity()&&!this.tree.hosts[0].grant&&
      this.tree.devices.length===1&&!this.relay.config&&!this.relay.busy&&!this.relay.error&&
      !this.billing.value?.orders?.length&&!this.billing.services?.length&&!this.billing.manual?.orders.length)
  }
  // A legacy signature can propose a move, never approve its own elevation.
  // Keep the exact encrypted handoff in memory only, scoped to one request.
  requestUpgrade(input,device){
    const {account,primary,source,request,service}=input
    const row=this.active(device)
    check(row&&!row.role,'OWNER_REQUIRED')
    check(account===this.tree.account&&primary===this.identity()&&idOK(source)&&account!==source,'ACCOUNT_MISMATCH')
    const {host,moving,until,nonce,pub}=this.readRequest(request)
    check(moving===true&&host.id===input.host&&host.cloud===false&&!host.grant&&host.fingerprint===input.fingerprint,'REVIEW_REQUIRED')
    sessionKey(freshPair(),pub,nonce,'tree-invite-v1')
    mergeTree(this.tree,{...this.tree,hosts:[host],devices:[]})
    const grant=this.relay.config
    check(grant&&!grant.detached&&grant.grantId===service&&grant.expiresAt>this.now()&&!this.data.purchase,'REVIEW_REQUIRED')
    const prev=this.upgrade
    if(prev?.until>this.now()&&['waiting','processing'].includes(prev.status)){
      check(prev.device===device&&prev.request===request&&prev.source===source&&prev.service===service,'BUSY')
      return this.upgradeResult(prev.id,device)
    }
    const id=random(16)
    this.upgrade={id,device,account,primary,source,service,request,host,seq:row.seq,
      status:'waiting',until:Math.min(until,this.now()+120000),roster:digest(JSON.stringify(this.tree.devices))}
    return this.upgradeResult(id,device)
  }
  upgradeResult(id,device){
    const p=this.upgrade
    check(p&&p.id===id&&p.until>this.now()&&p.account===this.tree?.account,'EXPIRED')
    check(p.device===device&&this.active(device),'OWNER_REQUIRED')
    if(p.status==='approved')check(this.manager(device)&&this.active(device).seq===p.seq+1,'OWNER_REQUIRED')
    return {id,host:p.primary,account:p.account,device,target:p.host.id,service:p.service,until:p.until,status:p.status,
      ...(p.status==='approved'?{response:p.response}:{})}
  }
  async decideUpgrade({id,decision}){
    const p=this.upgrade
    check(p&&p.id===id&&p.status==='waiting'&&p.until>this.now(),'EXPIRED')
    if(decision==='deny'){p.status='denied';return}
    check(decision==='approve','REVIEW_REQUIRED')
    const valid=()=>{
      const row=this.active(p.device),grant=this.relay.config
      check(p===this.upgrade&&this.now()<p.until&&p.account===this.tree.account&&p.primary===this.identity()&&
        row&&!row.role&&row.seq===p.seq&&p.roster===digest(JSON.stringify(this.tree.devices))&&
        !this.data.purchase&&grant?.grantId===p.service&&!grant.detached&&grant.expiresAt>this.now(),'REVIEW_REQUIRED')
      this.readRequest(p.request)
      mergeTree(this.tree,{...this.tree,hosts:[p.host],devices:[]})
    }
    p.status='processing'
    try{
      await this.billing.run(async()=>{
        valid()
        await this.billing.list()
        valid()
        const billing=this.billing
        check(billing.manual&&!billing.manual.orders.length,'REVIEW_REQUIRED')
        if(!billing.services.some(s=>s.id===p.service)){
          const hash=digest('relay-service-v1\0'+billing.proof())
          const signature=this.relay.treeSignature(p.service,hash)
          await billing.access('link',{id:p.service,signature})
          await billing.list()
          valid()
        }
        const service=billing.services.find(s=>s.id===p.service)
        check(service?.active&&service.seats.some(s=>s.fingerprint===this.describe().fingerprint)&&
          !(billing.manual?.closed&&service.plan==='afdian-31'),'REVIEW_REQUIRED')
        check(service.seats.length<(service.maxHosts??billing.maxHosts),'TREE_HOST_LIMIT')
        check(!billing.services.some(g=>g.seats.some(s=>s.fingerprint===p.host.fingerprint)),'HOST_ALREADY_CONFIGURED')
        await billing.enrollSeat()
        valid()
        this.changeRole(p.device,'manager',false,p.host)
        p.response=this.approve(p.request,true)
        p.status='approved'
      })
    }catch(e){p.status='failed';throw e}
  }
  async consolidate(input,device){
    const {account,primary,source,host,action}=input
    const valid=()=>this.canConsolidate(device)&&host===this.identity()&&source===this.tree.account&&
      idOK(account)&&account!==source&&idOK(primary)&&primary!==host
    check(valid(),'REVIEW_REQUIRED')
    this.standalone()
    const before=this.data
    // A pending order or a seat which has not yet been claimed is not visible
    // in the local connection file. Query only the service ledger, never enable cloud sync.
    await this.billing.run(()=>this.billing.list())
    check(before===this.data&&valid()&&this.billing.manual,'REVIEW_REQUIRED')
    const pending=this.pending
    if(action==='prepareConsolidation'){
      check(!pending||pending.until<=this.now()||pending.unify?.device===device,'BUSY')
      const request=this.prepareRequest('',digest(JSON.stringify(this.data)),{account,primary,device})
      return {host,device,request}
    }
    check(pending?.unify?.device===device&&pending.unify.account===account&&pending.unify.primary===primary,'EXPIRED')
    this.accept(input.response,device,true,true)
    // Store the original encrypted state using the same private host key.
    // Refuse to replace a changed file or proceed after a backup failure.
    const raw=fs.readFileSync(this.file,'utf8')
    check(digest(JSON.stringify(open(this.localKey(),raw,'local:'+host)))===pending.source,'BACKUP_REQUIRED')
    atomic(this.file+'.before-'+source,raw)
    this.accept(input.response,device,true)
    return {host,device,account,blob:this.packet()}
  }
  packet(){
    return seal(mac(this.data.seed,'snapshot'),this.tree,'tree-v1')
  }
  merge(raw){
    check(this.data)
    const other=open(mac(this.data.seed,'snapshot'),raw,'tree-v1')
    // Validation can reconcile an edit made by a v1 writer. Compare the
    // result with the actual incoming bytes so backup republishes a repair.
    const incoming=JSON.stringify(other)
    // A pre-reinstall cloud snapshot must not reinstate old credentials.
    const stale=this.data.recovery&&!other.hosts?.some(h=>h.id===this.identity()&&h.recovery===this.data.recovery)
    if(stale){
      assertTree(other)
      delete other.name;delete other.nameSeq
      other.hosts=[]
      other.devices=other.devices.filter(d=>d.removed)
    }
    const next=mergeTree(this.tree,other)
    if(JSON.stringify(next)!==JSON.stringify(this.tree)){
      this.edit(d=>{d.tree=next})
      this.onRevoke()
    }
    return !stale&&JSON.stringify(next)===incoming
  }
  token(hostId,deviceId){
    return 'dt1_'+deviceId+'.'+mac(this.data.seed,'access',hostId,deviceId).toString('base64url')
  }
  active(id){
    return this.tree?.devices.find(d=>!d.removed&&!d.roleSuspended&&d.id===id&&(d.role!=='limited'||d.scope===this.identity()))
  }
  // A legacy grant keeps its original service access. It never becomes a manager.
  manager(id){return this.active(id)?.role==='manager'}
  changeRole(id,role,automatic=false,upgradeHost,request){
    const current=this.tree?.devices.find(d=>!d.removed&&d.id===id)
    check(roles.includes(role)&&current,'INVALID_ROLE')
    const {roleVersion,roleConflict}=roleView(current,true)
    if(request){
      if(request.account!==undefined)check(request.account===this.tree.account,'ACCOUNT_MISMATCH')
      if(request.host!==undefined)check(request.host===this.identity(),'HOST_CHANGED')
      if(request.expectedRoleVersion!==undefined)check(request.expectedRoleVersion===roleVersion,'ROLE_CHANGED')
      if(request.resolveConflict===true)check(roleConflict&&request.expectedRoleVersion===roleVersion,'ROLE_CHANGED')
      // Keep the first legacy edit and unversioned reductions compatible.
      // A blind edit must not undo a versioned restriction or change scopes.
      if((current.roleHistory||current.role==='limited')&&!request.expectedRoleVersion&&!roleConflict)
        check(current.role==='manager'||current.role==='personal'&&role!=='manager'||
          current.role==='limited'&&role==='limited'&&current.scope===this.identity(),'ROLE_CHANGED')
    }
    if(roleConflict)check(request?.resolveConflict===true&&request.expectedRoleVersion===roleVersion,'ROLE_CONFLICT')
    this.edit(d=>{
      const row=d.tree.devices.find(x=>x.id===id)
      writeRole(row,this.identity(),role,this.identity(),automatic&&role==='manager')
      if(upgradeHost)d.upgradeReceipt={device:id,host:upgradeHost.id,fingerprint:upgradeHost.fingerprint}
      else if(d.upgradeReceipt?.device===id)delete d.upgradeReceipt
    })
    this.onRevoke()
  }
  // Only a local administrator can display a QR. Neither a scan nor the
  // management panel's polling identifier is an access credential.
  beginPair(){
    check(!this.damaged,'TREE_DAMAGED')
    const pair=freshPair(),id=random(16),ticket=random(32),host=this.identity()
    check(idOK(host),'HOST_ID_UNAVAILABLE')
    this.pairing={id,pair,ticket,until:this.now()+120000,status:'ready'}
    return {id,ticket,host,pin:pair.getPublicKey('base64url')}
  }
  getPair(id){
    const p=this.pairing
    check(p&&p.until>this.now()&&p.id===id,'EXPIRED')
    return p
  }
  // Count the entire local roster, including offline entries. Never infer
  // ownership from a route, a display name or a limited controller's view.
  roster(candidate){
    const hosts=new Set([this.identity(),...(this.tree?.hosts||[]).filter(h=>!h.removed).map(h=>h.id)])
    const rows=this.tree?.devices||[]
    const devices=new Set(rows.filter(d=>!d.removed).map(d=>d.id))
    if(candidate)devices.add(candidate)
    return {computers:hosts.size,controllers:devices.size,
      soleComputer:hosts.size===1,soleController:devices.size===1,
      firstController:devices.size===1&&!rows.some(d=>d.removed)}
  }
  pairStatus(id){
    const p=this.getPair(id)
    const known=this.active(p.device)
    const roster=this.roster(p.device)
    // A sole legacy controller with no recorded role needs a new approval.
    // Explicit restrictions and revoked identities never become defaults.
    const upgrade=!!known&&!known.role&&roster.firstController
    return {host:this.identity(),id,status:p.status,device:p.device,name:p.name,
      join:!!p.join,role:known?.role||(roster.firstController?'manager':'personal'),
      known:!!known,upgrade,roster}
  }
  decidePair({id,device,role,defaultRole}){
    const p=this.getPair(id)
    check(p.status==='waiting'&&p.device===device,'EXPIRED')
    if(role==='deny'){p.status='denied';return this.pairStatus(id)}
    const proposal=this.pairStatus(id)
    const automatic=role===undefined||defaultRole!==undefined
    if(defaultRole!==undefined)check(defaultRole===proposal.role&&role===defaultRole,'PAIR_ROLE_CHANGED')
    if(role===undefined)role=proposal.role
    check(roles.includes(role),'INVALID_ROLE')
    if(p.join){
      // Someone may have configured this PC while the QR was awaiting approval.
      check(!this.data,'ACCOUNT_MISMATCH')
      check(role==='manager','INVALID_ROLE')
      p.request=this.prepare()
      p.status='joining'
      return this.pairStatus(id)
    }
    if(!this.data)this.create('',null,false)
    const existing=this.tree.devices.find(d=>d.id===device)
    check(!existing||this.active(device),'DEVICE_REVOKED')
    if(!existing)this.edit(d=>d.tree.devices.push({id:device,name:p.name,pub:p.pub,seq:1,role,
      ...(automatic&&role==='manager'?{defaultManager:true}:{}),
      ...(role==='limited'?{scope:this.identity()}:{})}))
    else if(proposal.upgrade)this.changeRole(device,role,automatic)
    this.publish()
    p.status='approved'
    return this.pairStatus(id)
  }
  joiningPair(){
    const p=this.pairing
    return p?.status==='joining'&&p.until>this.now()?p.id:null
  }
  pairRequest(input,large=false){
    const p=this.getPair(input.pairId)
    if(large&&(p.status!=='joining'||input.action!=='signed'||input.pub!==p.pub))
      throw fault('PAIR_BODY_TOO_LARGE',413)
    if(input.action==='challenge')return this.challenge(p)
    check(input.action==='signed','OWNER_REQUIRED')
    const proof=this.authenticate(input,p)
    const {id,reply,input:request}=proof
    check(request.action==='pair'&&equal(p.ticket,request.ticket),'OWNER_REQUIRED')
    if(large&&!request.response)throw fault('PAIR_BODY_TOO_LARGE',413)
    if(p.status==='ready'){
      check(!this.tree?.devices.some(d=>d.id===id&&!this.active(id)),'DEVICE_REVOKED')
      if(request.join&&request.account&&this.data)
        check(request.account===this.tree.account,'ACCOUNT_MISMATCH')
      p.join=!this.data&&request.join===true
      p.device=id;p.pub=input.pub;p.name=label(request.name)||'手机';p.status='waiting'
    }
    check(id===p.device&&input.pub===p.pub,'OWNER_REQUIRED')
    if(p.status==='joining'&&request.response){
      check(this.pending?.nonce===JSON.parse(un64(p.request.slice(5))).nonce,'EXPIRED')
      this.accept(request.response,id)
      p.status='approved'
    }
    // A pending scanner must not receive the local inventory.
    const {roster,...value}=this.pairStatus(p.id)
    // Only the verified ticket holder may compare the scanned computer's
    // display name. Do not expose other hosts, controllers or credentials.
    if(p.status==='waiting'){
      value.computer=this.tree?.hosts.find(h=>h.id===value.host)?.name||label(this.describe().name)
      value.firstManager=roster.firstController&&value.role==='manager'&&!value.known
    }
    if(p.status==='joining')value.request=p.request
    if(p.status==='approved'||p.status==='received'){
      check(this.active(id),'DEVICE_REVOKED')
      value.token=this.token(this.identity(),id)
      const computer=this.tree.hosts.find(h=>h.id===this.identity())
      value.computer=computer?.name
      value.computerAuto=computer?.autoName
      p.status='received'
    }
    return reply(value)
  }
  authorize(value){
    if(typeof value!=='string'||!/^dt1_[a-f0-9]{32}\.[\w-]{43}$/.test(value))return null
    const id=value.slice(4,36)
    return this.active(id)&&equal(this.token(this.identity(),id),value)?id:null
  }
  addressKeys(){
    return this.tree?.devices.filter(d=>this.active(d.id)).map(d=>this.token(this.identity(),d.id))||[]
  }
  invite(){
    check(this.data)
    const code=crypto.randomInt(1e11,1e12).toString()
    this.code={code,until:this.now()+300000,left:5}
    return code
  }
  revoke(id){
    check(this.tree?.devices.some(d=>d.id===id&&!d.removed),'UNKNOWN_DEVICE')
    this.edit(d=>{const row=d.tree.devices.find(x=>x.id===id);row.removed=true;row.seq++})
    this.onRevoke()
  }
  challenge(pairing){
    const now=this.now()
    for(const [k,v] of this.sessions)if(v.until<=now)this.sessions.delete(k)
    check(this.sessions.size<96,'BUSY')
    const nonce=random(24),pair=pairing?.pair||freshPair()
    this.sessions.set(nonce,{pair,until:now+60000,pairId:pairing?.id})
    return {nonce,host:this.identity(),pub:pair.getPublicKey('base64url')}
  }
  authenticate({nonce,pub,session,body,signature},pairing){
    const challenge=this.sessions.get(nonce)
    this.sessions.delete(nonce)
    check(challenge&&challenge.pairId===pairing?.id&&challenge.until>this.now()&&typeof pub==='string'&&pub.length<200,'OWNER_REQUIRED')
    const key=sessionKey(challenge.pair,session,nonce,'tree-session-v1')
    const msg=Buffer.from(JSON.stringify(['tree-v1',this.identity(),nonce,session,body]))
    let verified=false
    try{
      const pk=crypto.createPublicKey({key:un64(pub),type:'spki',format:'der'})
      verified=pk.asymmetricKeyType==='ec'&&pk.asymmetricKeyDetails.namedCurve==='prime256v1'&&
        crypto.verify('sha256',msg,{key:pk,dsaEncoding:'ieee-p1363'},un64(signature))
    }catch{}
    check(verified,'OWNER_REQUIRED')
    const input=open(key,body,'request:'+nonce),id=digest(pub).slice(0,32)
    const proof={id,input,reply:value=>({body:seal(key,value,'reply:'+nonce)})}
    if(pairing)return proof
    if(input.action==='claim'){
      const invitation=this.code
      check(invitation&&invitation.until>this.now()&&invitation.left-->0&&equal(invitation.code,input.code),'WRONG_CODE')
      this.code=null
      check(!this.tree.devices.some(d=>d.id===id&&d.removed),'DEVICE_REVOKED')
      if(!this.active(id))this.edit(d=>d.tree.devices.push({id,pub,name:label(input.name)||'控制设备',seq:1}))
    }
    check(this.active(id)?.pub===pub,'OWNER_REQUIRED')
    return proof
  }
  view(device){
    if(this.damaged)throw fault('TREE_DAMAGED',503)
    if(!this.data)return {configured:false,host:this.identity(),roster:this.roster()}
    if(device)check(this.active(device),'OWNER_REQUIRED')
    const {account,hosts,devices}=this.tree
    const limited=this.active(device)?.role==='limited'
    const p=this.pairing
    const pending=this.manager(device)&&p?.until>this.now()&&p.status==='waiting'?this.pairStatus(p.id):undefined
    const u=this.upgrade
    const receipt=this.data.upgradeReceipt
    const upgraded=receipt&&device===receipt.device&&this.manager(device)&&
      hosts.some(h=>!h.removed&&h.id===receipt.host&&h.fingerprint===receipt.fingerprint)
    const upgrade=!device&&u?.until>this.now()&&u.account===account&&u.status==='waiting'&&this.active(u.device)&&!this.active(u.device).role?
      {id:u.id,device:u.device,phone:this.active(u.device).name,computer:u.host.name,target:u.host.id,until:u.until}:undefined
    return {configured:true,account,host:this.identity(),device,cloud:this.data.cloud,pending,
      ...(upgrade?{upgrade}:{}),...(device&&!this.active(device).role?{legacyUpgrade:1}:{}),
      ...(upgraded?{upgradedHost:receipt.host}:{}),
      ...(device?{consolidation:1,canConsolidate:this.canConsolidate(device)}:{}),
      name:limited?undefined:this.tree.name,canRename:!device||this.manager(device),
      ...(!device||this.manager(device)?{roster:this.roster()}:{}),
      canManageServices:!device||!this.active(device).role||this.manager(device),
      ...(!limited?{retiredHosts:hosts.filter(h=>h.removed).map(h=>h.id)}:{}),
      hosts:hosts.filter(h=>!h.removed&&(!limited||h.id===this.identity())).map(h=>({...h,...(device&&h.id!==this.identity()?{token:this.token(h.id,device)}:{})})),
      devices:devices.filter(d=>!d.removed&&(!limited||d.id===device)).map(d=>({
        name:d.name,id:d.id,role:d.role||'personal',scope:d.scope,...roleView(d,!device||this.manager(device))})),
      blob:limited?undefined:this.packet(),billing:limited?{hosts:[],orders:[]}:this.billing.summary()}
  }
  async action(input,device){
    const {action}=input
    if(action==='requestRelayUpgrade')return this.requestUpgrade(input,device||input.device)
    if(action==='relayUpgradeResult')return this.upgradeResult(input.id,device||input.device)
    if(action==='prepareConsolidation'||action==='completeConsolidation'){
      check(device&&this.manager(device),'OWNER_REQUIRED')
      return this.consolidate(input,device)
    }
    if(device){
      const row=this.active(device)
      // Only a previously approved signing key may resume its own connection.
      // A shared bearer, a legacy claim or a host ID cannot grant a role.
      if(action==='resumeController'){
        check(row?.role&&input.host===this.identity(),'OWNER_REQUIRED')
        const host=this.tree.hosts.find(h=>!h.removed&&h.id===input.host)
        check(host,'HOST_CHANGED')
        return {host:host.id,device,token:this.token(host.id,device),role:row.role,
          computer:host.name,computerAuto:host.autoName}
      }
      const permitted=['sync','claim']
      if(!row?.role||row.role==='manager')permitted.push('refresh','buy','cancel','check')
      if(this.manager(device))permitted.push('checkout','linkRelay','addRelayHost','removeRelayHost','decidePair','revoke','setRole','approveHost','rename')
      check(row&&permitted.includes(action),'OWNER_REQUIRED')
      if(['revoke','setRole'].includes(action))check(input.id!==device,'OWNER_REQUIRED')
    }
    if(action==='approveHost'){
      check(device&&this.manager(device),'OWNER_REQUIRED')
      if(input.account!==undefined)check(input.account===this.tree.account&&input.primary===this.identity(),'ACCOUNT_MISMATCH')
      // Do not register a ghost host on interrupted scans. The new host's
      // authenticated snapshot is merged only after it accepts this packet.
      return {host:this.identity(),response:this.approve(input.request,true)}
    }
    if(action==='decidePair')return this.decidePair(input)
    if(action==='revoke')this.revoke(input.id)
    if(action==='setRole')this.changeRole(input.id,input.role,false,undefined,input)
    if(action==='rename')this.rename(input)
    if(!device){
      if(action==='decideRelayUpgrade')await this.decideUpgrade(input)
      if(action==='beginPair')return this.beginPair()
      if(action==='pairStatus')return this.pairStatus(input.id)
      if(action==='create')this.create(input.name,input.wallet,input.cloud)
      if(action==='exportKit')return this.exportKit()
      if(action==='restoreKit')this.restoreKit(input)
      if(action==='prepareMove')return {request:this.prepare('',true)}
      if(action==='reviewMove')return this.accept(input.response,null,true,true)
      if(action==='finishMove')this.accept(input.response,null,true)
      if(action==='prepare')return {request:this.prepare(input.name)}
      if(action==='approve'){
        const response=this.approve(input.request)
        this.billing.next=0
        return {response}
      }
      if(action==='accept')this.accept(input.response)
      if(action==='invite')return {code:this.invite()}
      if(action==='backup'){check(this.data);return {wallet:this.data.wallet}}
      if(action==='cloud')this.edit(d=>{d.cloud=input.enabled===true})
    }
    if(this.data){
      if(action==='sync'&&Array.isArray(input.blobs))for(const blob of input.blobs.slice(0,12))this.merge(blob)
      if(device)check(this.active(device),'OWNER_REQUIRED')
      this.publish()
      if(['linkRelay','addRelayHost','removeRelayHost'].includes(action))await this.billing.manage(input,device)
      if(action==='checkout')return this.billing.checkout(input,device)
      if(action==='buy')await this.billing.buy(input.targets,input.need,device)
      if(action==='cancel')this.billing.cancel()
      if(action==='check')await this.billing.refresh(input.trade)
      if(action==='refresh')await this.billing.refresh()
      if(['cloud','revoke','rename','setRole'].includes(action))this.billing.next=0
      if(['sync','claim','create','accept','cloud','revoke','rename','setRole'].includes(action))this.billing.schedule()
    }
    return this.view(device)
  }
}
module.exports={AccountTree,mergeTree,normalizedRoutes}
},
"./tree-billing.cjs": function(require, module, exports) {
'use strict'
const crypto=require('node:crypto')
const https=require('node:https')
const {fault,digest}=require('./registry.cjs')

const {postRelay}=require('./client.cjs')
// A v1 client unable to echo a quote only knows the original manual offer.
const legacyOffer={currency:'CNY',priceCents:500,maxHosts:3,maxInitialPeriods:3}
const afdianMaxTerms=3
const positive=n=>Number.isSafeInteger(n)&&n>0
function request(relay,wallet,method,input){
  const origin=new URL(relay.origin)
  if(origin.protocol!=='https:'||origin.username||origin.password||origin.origin!==relay.origin)throw fault('INVALID_SERVER')
  const payload=Buffer.from(JSON.stringify(input))
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(fault('CLOUD_UNAVAILABLE',503))
    const req=https.request(new URL('/sponsor/afdian/'+method,origin),{
      method:'POST',ca:relay.ca,signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json','content-length':payload.length,authorization:'Bearer '+wallet}
    },res=>{
      const chunks=[]
      let size=0
      res.on('data',b=>{if((size+=b.length)>1024*1024){req.destroy();fail()}else chunks.push(b)})
      res.on('error',fail)
      res.on('end',()=>{
        try{
          const data=JSON.parse(Buffer.concat(chunks))
          if(res.statusCode!==200)return reject(fault(/^[A-Z_]{2,48}$/.test(data.error)?data.error:'CLOUD_UNAVAILABLE',409))
          resolve(data)
        }catch{fail()}
      })
    })
    req.on('error',fail)
    req.end(payload)
  })
}
// Billing belongs to the service, enrollment to the exact host key. Never
// use the root activation code to refresh a different member of that service.
function memberOf(row,services){
  const matches=services?.filter(s=>s.seats.some(m=>m.fingerprint===row.fingerprint))||[]
  return matches.find(s=>s.active)||matches.find(s=>s.seats.some(m=>m.id===row.grant))||matches.at(-1)
}
function findGrant(row,ledger,group){
  if(group)return ledger.hosts.find(g=>g.shared&&g.id===group.id)
  return ledger.hosts.find(g=>!g.shared&&!g.detached&&(g.id===row.grant||g.fingerprint===row.fingerprint))
}
function checkOperator(owner,device){
  if(!device)return
  const row=owner.active(device)
  if(!row||row.role&&row.role!=='manager')throw fault('OWNER_REQUIRED',403)
}
class TreeBilling{
  constructor(owner,post){
    this.owner=owner
    this.post=(route,value={})=>(post||request)(owner.relay,owner.data.wallet,route,value)
    this.value=null;this.error='';this.next=0
    this.maxHosts=legacyOffer.maxHosts
  }
  proof(){
    return crypto.createHmac('sha256',Buffer.from(this.owner.data.seed,'base64url')).update('relay-tree-access-v1').digest('hex')
  }
  access(action,input={}){
    const {origin,ca}=this.owner.relay
    return postRelay(origin,'/relay/v1/tree',{action,proof:this.proof(),...input},ca)
  }
  async list(){
    const v=await this.access('list')
    if(!positive(v.maxHosts)||!Array.isArray(v.services)||v.services.some(s=>
       !Array.isArray(s?.seats)||!positive(s.maxHosts??v.maxHosts)||s.seats.length>(s.maxHosts??v.maxHosts))||
       new Set(v.services.map(s=>s.id)).size!==v.services.length)
      throw fault('SERVER_UPDATE_REQUIRED',409)
    const currency=v.currency??legacyOffer.currency
    const maxInitialPeriods=v.maxInitialPeriods??legacyOffer.maxInitialPeriods
    if(v.manual===true&&(!positive(v.priceCents)||currency!=='CNY'||!positive(maxInitialPeriods)||
       !Number.isSafeInteger(v.priceCents*maxInitialPeriods)||
       (v.currency===undefined&&v.priceCents!==legacyOffer.priceCents)))
      throw fault('SERVER_UPDATE_REQUIRED',409)
    this.maxHosts=v.maxHosts
    this.services=v.services
    this.manual=v.manual===true?{closed:v.closed,orders:v.orders||[],currency,priceCents:v.priceCents,maxInitialPeriods}:null
  }
  serviceSummary(){
    return (this.services||[]).map(s=>({
      id:s.id,expiresAt:s.expiresAt,active:s.active,plan:s.plan,pending:s.pending,maxHosts:s.maxHosts??this.maxHosts,
      ...(this.manual?{usedBytes:s.usedBytes,renewable:s.renewable}:{}),
      seats:s.seats.map(seat=>({id:seat.id,pending:seat.pending,
        host:this.owner.tree.hosts.find(h=>!h.removed&&h.fingerprint===seat.fingerprint)?.id||''}))
    }))
  }
  checkout({id,service,months,quote},device){
    return this.run(async()=>{
      const owner=this.owner
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      await this.list()
      if(!this.manual)throw fault('SALES_CLOSED',409)
      if(!positive(months)||typeof service!=='string')throw fault('INVALID_TARGET')
      const group=this.services.find(g=>g.id===service)
      const approved=quote===undefined?legacyOffer:quote
      if(approved?.priceCents!==this.manual.priceCents||approved.currency!==this.manual.currency||
         approved.maxHosts!==(group?.maxHosts??this.maxHosts)||approved.maxInitialPeriods!==this.manual.maxInitialPeriods)
        throw fault('QUOTE_CHANGED',409)
      if(months>this.manual.maxInitialPeriods)throw fault('INVALID_TARGET')
      const host=owner.tree.hosts.find(h=>!h.removed&&h.id===id)
      const pending=this.manual.orders.some(a=>a.months===months&&(service?a.service===service:host&&a.target===host.fingerprint))
      if(this.manual.closed&&!pending)throw fault('SALES_CLOSED',409)
      if(service){
        if(id!==''||!group||!pending&&!(group.renewable>=months))throw fault('RENEWAL_UNAVAILABLE',409)
      }else if(!host||memberOf(host,this.services)?.active||host.grant&&!host.treeRelay&&!this.services.some(g=>g.id===host.grant)){
        throw fault('HOST_ALREADY_CONFIGURED',409)
      }
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      const result=await this.access('checkout',{id:service,months,target:host?.fingerprint})
      if(!/^R[A-F0-9]{16}$/.test(result.id)||!/^[\w-]{43}$/.test(result.ticket))throw fault('INVALID_SERVER_RESPONSE',502)
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      return {host:owner.identity(),order:{id:result.id,ticket:result.ticket}}
    })
  }
  async manage(input,device){
    return this.run(async()=>{
      const owner=this.owner, {action,id,service,seat}=input
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      await this.list()
      const group=this.services.find(g=>g.id===service)
      const row=owner.tree.hosts.find(h=>h.id===id&&!h.removed)
      if(device&&!owner.manager(device))throw fault('OWNER_REQUIRED',403)
      if(action==='linkRelay'){
        if(!row||row.id!==owner.identity()||!row.grant||row.grant!==service)throw fault('HOST_CHANGED',409)
        const hash=digest('relay-service-v1\0'+this.proof())
        await this.access('link',{id:service,signature:owner.relay.treeSignature(service,hash)})
      }else if(action==='addRelayHost'){
        if(!group||!row)throw fault('INVALID_TARGET')
        await this.access('add',{id:group.id,target:row.fingerprint})
      }else if(action==='removeRelayHost'){
        const member=group?.seats.find(s=>s.id===seat)
        if(!member)throw fault('UNKNOWN_TARGET',409)
        await this.access('remove',{id:group.id,target:member.fingerprint,seat})
      }else throw fault('INVALID_ACTION')
      await this.list()
      await this.enrollSeat()
      owner.publish()
    })
  }
  async enrollSeat(){
    const owner=this.owner, local=owner.relay.config
    const me=owner.tree.hosts.find(h=>h.id===owner.identity()&&!h.removed)
    if(!me||!this.services)return
    const group=this.services.find(s=>s.active&&s.seats.some(m=>m.fingerprint===me.fingerprint))
    const seat=group?.seats.find(s=>s.fingerprint===me.fingerprint)
    // A grant on another provider or an unlinked legacy plan must never be
    // overwritten just because a local copy of the tree was merged.
    const last=owner.data.relaySeat
    const tracked=local&&(last===local.grantId||this.services.some(s=>s.id===local.grantId&&!s.seats.some(m=>m.id===s.id)))
    if(!seat){
      if(tracked&&!this.services.some(s=>s.seats.some(m=>m.id===local.grantId))){
        await owner.relay.detach(local.grantId)
        if(owner.data.relayDetached!==local.grantId)owner.edit(d=>{d.relayDetached=local.grantId})
        owner.publish()
      }
      return
    }
    if(local&&local.grantId!==seat.id&&!tracked&&local.expiresAt>owner.now())return
    if(local?.grantId===seat.id&&last!==seat.id){
      owner.edit(d=>{d.relaySeat=seat.id})
      owner.publish()
    }
    if(group.id===seat.id&&!group.treeIssued)return
    if(local?.grantId===seat.id&&(!local.enabled||local.expiresAt>=group.expiresAt))return
    const {key}=await this.access('key',{id:group.id,target:me.fingerprint})
    if(!/^dsrp_[a-f0-9]{16}\.[\w-]{43}$/.test(key)||key.slice(5,21)!==seat.id)throw fault('INVALID_SERVER_RESPONSE',502)
    if(owner.relay.config!==local||owner.describe().fingerprint!==me.fingerprint)throw fault('HOST_CHANGED',409)
    await owner.relay.change('enroll',key)
    owner.edit(d=>{d.relaySeat=seat.id;delete d.relayDetached})
    owner.publish()
    if(group.pending||seat.pending)await this.list()
  }
  summary(){
    const v=this.value,p=this.owner.data?.purchase
    const paid=!!p?.need&&v?.orders.some(o=>o.checkout===p.checkout)
    return {services:this.serviceSummary(),maxHosts:this.maxHosts,treeReady:!!this.services,known:!!this.manual||!!v,closed:this.manual?.closed??v?.closed,
      ...(this.manual?{manual:true,currency:this.manual.currency,priceCents:this.manual.priceCents,maxInitialPeriods:this.manual.maxInitialPeriods,
        applications:this.manual.orders.map(({id,service,months,status,target})=>({
        id,service,months,status,host:this.owner.tree.hosts.find(h=>!h.removed&&h.fingerprint===target)?.id||''
      }))}:{}),available:v?.available||0,slots:v?.slots,
      error:this.error||(v&&(!this.services||v.treeServices!==1)?'SERVER_UPDATE_REQUIRED':''),waiting:p?{count:p.need,ids:p.ids,paid:!!paid,url:paid?'':p.url}:null,
      orders:v?.orders.slice(-12).map(o=>({trade:o.trade,at:o.at,units:o.units.length}))||[],
      hosts:this.owner.tree.hosts.map(row=>{
        const member=memberOf(row,this.services)
        const g=v&&findGrant(row,v,member)
        const prior=row.grant&&!row.treeRelay&&!this.services?.some(s=>s.id===row.grant)
        const legacy=!!prior&&!g&&!member
        const linkable=!member&&prior&&row.id===this.owner.identity()&&row.grant||undefined
        return {id:row.id,legacy,service:member?.id,active:!!member?.active,linkable,count:g?.count||0,capacity:!this.services||v?.treeServices!==1||legacy||member&&!g||g&&!g.shared?0:g?.capacity??afdianMaxTerms,
          expiresAt:member?.expiresAt||g?.expiresAt||(prior?row.expiry:0),pending:!!g?.pending||!!member?.seats.find(s=>s.fingerprint===row.fingerprint)?.pending,next:g?.next}
      })}
  }
  cancel(){
    if(this.lock)throw fault('BUSY',409)
    this.owner.edit(d=>{delete d.purchase})
  }
  run(fn){
    // A reconnect can still be publishing its snapshot when the user buys.
    // Run the new action after it finishes and fetch a fresh quote under lock.
    if(this.lock){
      const retry=()=>this.run(fn)
      return this.lock.then(retry,retry)
    }
    this.error=''
    this.lock=Promise.resolve().then(fn).catch(e=>{
      this.error=/^[A-Z_]+$/.test(e.code)?e.code:'CLOUD_UNAVAILABLE'
      throw e
    }).finally(()=>{this.lock=null;this.next=this.owner.now()+(this.owner.data.purchase?15000:90000)})
    return this.lock
  }
  schedule(){
    const {data,relay}=this.owner
    if(!data||this.lock||this.owner.now()<this.next)return
    if(data.cloud||data.purchase)this.refresh().catch(()=>{})
    else if(data.relaySeat&&relay.config?.grantId===data.relaySeat&&!relay.config.detached){
      // A local-only tree still needs to receive withdrawals and seat changes.
      // Do not send a wallet, query orders or read/write a tree snapshot here.
      this.run(async()=>{await this.list();await this.enrollSeat()}).catch(()=>{})
    }
  }
  async state(trade){
    const p=this.owner.data.purchase
    const data=trade?await this.post('check',{trade}):await this.post('state',{requestId:p?.requestId})
    if(data.deviceTree!==1||!/^DSH-[a-f0-9]{32}$/.test(data.note)||!/^[a-f0-9]{32}$/.test(data.planId)||
      !Array.isArray(data.hosts)||!Array.isArray(data.orders))throw fault('SERVER_UPDATE_REQUIRED',409)
    this.value=data
    return data
  }
  async backup(){
    const owner=this.owner
    if(!owner.data.cloud)return
    const manual=this.manual&&this.services?.some(s=>s.active&&s.plan==='sponsor-basic')
    if(!manual&&!this.value?.orders.length)return
    const snapshot=data=>manual?this.access('backup',{snapshot:data}):this.post('tree',data)
    for(let i=0;i<3;i++){
      const {revision,blob}=await snapshot()
      if(blob&&owner.merge(blob))return
      try{await snapshot({revision,blob:owner.packet()});return}
      catch(e){if(e.code!=='TREE_CONFLICT'||i===2)throw e}
    }
  }
  async settle(){
    const owner=this.owner,p=owner.data.purchase
    let v=this.value
    if(p&&!v.closed){
      const paid=p.need&&v.orders.find(o=>o.checkout===p.checkout&&o.units.length===p.need)
      if(!p.shared&&!v.received&&v.treeServices===1)throw fault('LEGACY_CHECKOUT',409)
      if(v.received||!p.need||paid){
        if(!v.received){
          v=await this.post('allocate',{requestId:p.requestId,targets:p.targets,...(p.shared?{proof:this.proof()}:{}),...(paid?{checkout:paid.trade}:{})})
          this.value=v
        }
        if(p.shared)await this.list()
        owner.edit(d=>{delete d.purchase})
      }
    }
    const me=owner.tree.hosts.find(h=>h.id===owner.identity())
    const group=memberOf(me,this.services)
    const grant=findGrant(me,v,group),local=owner.relay.config
    if(!grant||grant.detached||grant.fingerprint&&grant.fingerprint!==me.fingerprint)return
    const replacing=local&&local.grantId!==grant.id
    if(replacing&&local.grantId!==owner.data.relayDetached&&local.grantId!==owner.data.relaySeat&&local.expiresAt>owner.now())return
    const first=(grant.pending||(!local||replacing)&&grant.expiresAt>owner.now())&&grant.fingerprint===me.fingerprint&&!v.closed
    const stale=local?.enabled&&grant.expiresAt>local.expiresAt&&grant.expiresAt>owner.now()
    if(!first&&!stale)return
    const {key}=await this.post('key',{id:grant.id,...(grant.shared?{proof:this.proof()}:{})})
    if(!/^dsrp_[a-f0-9]{16}\.[\w-]{43}$/.test(key)||key.slice(5,21)!==grant.id)throw fault('INVALID_SERVER_RESPONSE',502)
    if(owner.relay.config!==local||owner.describe().fingerprint!==me.fingerprint)throw fault('HOST_CHANGED',409)
    await owner.relay.change('enroll',key)
    if(grant.shared)owner.edit(d=>{d.relaySeat=grant.id;delete d.relayDetached})
    owner.publish()
    await this.state()
  }
  refresh(trade){
    if(this.lock&&!trade)return this.lock
    return this.run(async()=>{
      this.owner.publish()
      // Existing services also work on brokers which do not offer new sales.
      try{await this.list()}catch(e){this.services=null;this.manual=null;if(e.code!=='NOT_FOUND'&&e.code!=='ENROLLMENT_REJECTED')throw e}
      await this.enrollSeat()
      if(this.manual&&!trade){
        this.value=null
        await this.backup()
        return
      }
      try{await this.state(trade)}catch(e){
        if(this.services&&!trade&&!this.owner.data.purchase&&e.code==='NOT_FOUND'){this.value=null;return}
        throw e
      }
      const purchase=this.owner.data.purchase
      await this.settle()
      if(purchase&&!this.owner.data.purchase&&this.services)await this.list()
      if(this.services)await this.enrollSeat()
      await this.backup()
    })
  }
  buy(items,expected,device){
    const owner=this.owner
    return this.run(async()=>{
      checkOperator(owner,device)
      if(owner.data.purchase)throw fault('PURCHASE_PENDING',409)
      if(!Array.isArray(items)||!items.length||items.length>48||new Set(items.map(i=>i.id)).size!==items.length)throw fault('INVALID_TARGET')
      const v=await this.state()
      if(v.closed)throw fault('SALES_CLOSED',409)
      if(v.treeServices!==1)throw fault('SERVER_UPDATE_REQUIRED',409)
      await this.list()
      if(this.manual)throw fault('SALES_CLOSED',409)
      if(v.hosts.some(g=>g.shared&&!this.services.some(s=>s.id===g.id)))throw fault('TREE_MISMATCH',409)
      if(items.length>this.maxHosts)throw fault('TREE_HOST_LIMIT',409)
      if(items.some(i=>i.count!==items[0].count))throw fault('SHARED_TERM_REQUIRED',409)
      const total=items[0].count
      const targets=items.map(({id,count,service})=>{
        const row=owner.tree.hosts.find(h=>h.id===id)
        if(!row||row.removed)throw fault('INVALID_TARGET')
        const group=memberOf(row,this.services)
        const g=findGrant(row,v,group)
        if(service!==undefined&&service!==(group?.id||''))throw fault('QUOTE_CHANGED',409)
        if(group&&!g)throw fault('HOST_ALREADY_CONFIGURED',409)
        if(row.grant&&!g&&!row.treeRelay&&!this.services.some(s=>s.id===row.grant))throw fault('OLD_PLAN',409)
        if(group?.seats.some(m=>this.services.some(s=>s!==group&&s.active&&s.seats.some(x=>x.fingerprint===m.fingerprint))))throw fault('HOST_ALREADY_CONFIGURED',409)
        if(!Number.isInteger(count)||count<1||count>(g?.capacity??afdianMaxTerms))throw fault('TERM_LIMIT',409)
        if(g&&items.length>1)throw fault('SHARED_TERM_REQUIRED',409)
        if(g?.shared&&!this.services.some(s=>s.id===g.id))throw fault('TREE_MISMATCH',409)
        if(g&&!g.shared)throw fault('LINK_TREE_FIRST',409)
        return g?{id:g.id,count}:{name:'资格 · '+crypto.randomBytes(6).toString('hex'),count,fingerprint:row.fingerprint}
      })
      const target=targets[0]
      if(!target.id)target.seats=targets.slice(1).map(item=>item.fingerprint)
      const prior=target.id&&v.hosts.find(g=>g.id===target.id)
      if(!prior?.count&&v.slots<1)throw fault('PILOT_FULL',409)
      const need=Math.max(0,total-v.available)
      if(need!==expected||need>afdianMaxTerms)throw fault('QUOTE_CHANGED',409)
      checkOperator(owner,device)
      const requestId=crypto.randomBytes(24).toString('base64url'),checkout=digest(requestId).slice(0,16)
      const url=need?'https://ifdian.net/order/create?'+new URLSearchParams({plan_id:v.planId,product_type:'0',remark:v.note+'-'+checkout,month:String(need)}):''
      owner.edit(d=>{
        d.purchase={shared:true,need,url,targets:[target],ids:items.map(r=>r.id),requestId,checkout}
      })
      await this.settle()
      if(!owner.data.purchase){await this.list();await this.enrollSeat()}
      await this.backup()
    })
  }
}
module.exports={TreeBilling}
}
}
const cache = Object.create(null)
function load(name) {
  if (!factories[name]) return require(name)
  if (cache[name]) return cache[name].exports
  const entry = cache[name] = { exports: {} }
  factories[name](load, entry, entry.exports)
  return entry.exports
}
return load('./host.cjs')
})()
// END GENERATED RELAY HOST

// Compression is local to Remote responses, without changing DSH prototypes.
const HTTP_COMPRESSION = process.env.GATEWAY_HTTP_COMPRESSION !== '0'
function acceptsGzip(req) {
  const choices = new Map(String(req.headers['accept-encoding'] || '').toLowerCase().split(',').map(part => {
    const [name, ...params] = part.trim().split(';')
    const weight = params.find(p => /^\s*q\s*=/.test(p))
    const q = weight ? Number(weight.split('=')[1]) : 1
    return [name, Number.isFinite(q) && q >= 0 && q <= 1 ? q : 0]
  }))
  return (choices.get('gzip') ?? choices.get('*') ?? 0) > 0
}
function compressibleType(type) {
  return /^(?:text\/(?:html|css|plain|javascript|xml)|application\/(?:javascript|json|manifest\+json|xml)|image\/svg\+xml)(?:;|$)/i.test(String(type || ''))
}
function addEncodingVary(headers, existing = '') {
  const values = (String(existing || '') + ',' + String(headers.vary || '')).split(',').map(v => v.trim()).filter(Boolean)
  if (!values.some(v => v.toLowerCase() === 'accept-encoding' || v === '*')) values.push('Accept-Encoding')
  headers.vary = values.join(', ')
  return headers
}
function sendHttpBody(res, status, headers, body, compress = false) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''))
  const req = res.req, out = { ...headers }
  if (compress) addEncodingVary(out, res.getHeader?.('vary'))
  const finish = bytes => {
    if (res.destroyed || res.writableEnded) return
    res.writeHead(status, { ...out, 'content-length': bytes.length })
    res.end(req?.method === 'HEAD' ? undefined : bytes)
  }
  if (!compress || !HTTP_COMPRESSION || !req || req.method === 'HEAD' || status !== 200 || data.length < 1024
      || req.headers.range || out['content-encoding'] || /no-transform/i.test(out['cache-control'] || '')
      || !compressibleType(out['content-type']) || !acceptsGzip(req)) return finish(data)
  zlib.gzip(data, { level: 3 }, (error, zipped) => {
    if (error || zipped.length >= data.length) return finish(data)
    out['content-encoding'] = 'gzip'
    finish(zipped)
  })
}
function compressibleRpc(req) {
  const pathname = String(req?.url || '').split('?')[0]
  return ['/api/session.history', '/api/session.list', '/api/workspace.list', '/api/host.describe'].includes(pathname)
}

// Crash records deliberately contain facts and source positions, never arbitrary error text.
const INSTANCE = gatewayInstance(process.env)
const INSTANCE_DIR = path.join(os.homedir(), '.dsh-remote', INSTANCE)
const DEFAULT_GATEWAY_PORT = INSTANCE ? 8788 : 8787
const CRASH_LOG_FILE=process.env.DSH_REMOTE_CRASH_LOG_FILE || path.join(INSTANCE_DIR,'crashes.jsonl')
const AUTO_RESTART=process.env.DSH_REMOTE_AUTO_RESTART!=='0'
const CRASH_KINDS=new Set(['fatal','exit','restart','restart-failed','restart-limit','manual-stop','startup','desktop-crash','lease-recovered','lease-conflict','lease-failed','log-unavailable'])
const CRASH_COMPONENTS=new Set(['gateway','dsh','desktop'])
const CRASH_CODES=new Set(['EADDRINUSE','EACCES','EPERM','ENOENT','ENOMEM','ECONNRESET','ETIMEDOUT','EINVAL','ENAMETOOLONG','EPIPE','EBADF','EIO','ERR_STREAM_DESTROYED','ERR_OUT_OF_MEMORY','WINDOWS_APPLICATION_ERROR','PROCESS_START_FAILED','PROCESS_STOP_TIMEOUT','EXTERNAL_PROCESS','PORT_IN_USE','SERVICE_FAILED','SERVICE_TIMEOUT','EVENTS_TIMEOUT','UPSTREAM_TIMEOUT','INTERNAL_ERROR','LAUNCH_CONFIG_INVALID','STATUS_PARSE_FAILED','SUPERVISOR_ALREADY_RUNNING','SUPERVISOR_IDENTITY_UNAVAILABLE','SUPERVISOR_ENDPOINT_TOO_LONG','SUPERVISOR_LEASE_STALE','SUPERVISOR_LEASE_INVALID'])
function safeCrashRecord(value) {
  const row={at:Number.isFinite(value?.at)?value.at:Date.now(),component:CRASH_COMPONENTS.has(value?.component)?value.component:'gateway',kind:CRASH_KINDS.has(value?.kind)?value.kind:'fatal'}
  if(Number.isInteger(value?.exitCode))row.exitCode=value.exitCode
  if(/^(SIG[A-Z]+)$/.test(value?.signal||''))row.signal=value.signal
  if(CRASH_CODES.has(value?.code))row.code=value.code
  if(['Error','TypeError','RangeError','ReferenceError','SyntaxError','URIError','AggregateError'].includes(value?.errorName))row.errorName=value.errorName
  if(Number.isInteger(value?.attempt)&&value.attempt>=0&&value.attempt<=10)row.attempt=value.attempt
  if(Array.isArray(value?.frames))row.frames=value.frames.slice(0,4).filter(f=>['gateway.js','gateway.cjs','index.js'].includes(f?.file)&&Number.isInteger(f.line)&&Number.isInteger(f.column)).map(f=>({file:f.file,line:f.line,column:f.column}))
  return row
}
function crashErrorFacts(error) {
  const frames=[]
  for(const line of String(error?.stack||'').split('\n').slice(1,12)){
    const match=line.match(/(?:[\\/])(gateway\.(?:js|cjs)|index\.js):(\d+):(\d+)\)?$/)
    if(match)frames.push({file:match[1],line:Number(match[2]),column:Number(match[3])})
  }
  return {code:error?.code,errorName:error?.name,frames}
}
function recordCrash(component,kind,facts={}) {
  const row=safeCrashRecord({at:Date.now(),component,kind,...facts})
  try {
    fs.mkdirSync(path.dirname(CRASH_LOG_FILE),{recursive:true,mode:0o700})
    if(fs.existsSync(CRASH_LOG_FILE)&&fs.statSync(CRASH_LOG_FILE).size>128*1024){try{fs.unlinkSync(CRASH_LOG_FILE+'.1')}catch{};fs.renameSync(CRASH_LOG_FILE,CRASH_LOG_FILE+'.1')}
    fs.appendFileSync(CRASH_LOG_FILE,JSON.stringify(row)+'\n',{mode:0o600})
  } catch {}
  return row
}
function crashRecords(limit=40) {
  const rows=[]
  for(const file of [CRASH_LOG_FILE+'.1',CRASH_LOG_FILE])try{const stat=fs.statSync(file);if(stat.size>256*1024)continue;for(const line of fs.readFileSync(file,'utf8').split('\n'))try{rows.push(safeCrashRecord(JSON.parse(line)))}catch{}}catch{}
  return rows.slice(-Math.min(40,limit))
}
function crashReply(res,status,value) {res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value))}
function crashUploadSummary() {
  // The deployed collector already persists serverInfo (500 chars), so this works before any server upgrade.
  const recent=crashRecords().filter(r=>r.kind!=='startup'&&r.kind!=='manual-stop').slice(-3)
  const report={schema:1,records:recent}
  while(JSON.stringify(report).length>490){if(report.records.some(r=>r.frames?.length)){for(const r of report.records)delete r.frames}else report.records.shift()}
  return report
}
// A detached gateway can outlive the launcher that was reading its output.
// Only output-stream I/O failures are recoverable here; never ignore a socket
// error or an arbitrary uncaught exception merely because it has the same code.
const OUTPUT_CLOSED_CODES=new Set(['EPIPE','EBADF','EIO','ERR_STREAM_DESTROYED'])
for(const stream of [process.stdout,process.stderr]) {
  let reported=false
  stream.on('error',error=>{
    if(!OUTPUT_CLOSED_CODES.has(error?.code))throw error
    if(reported)return
    reported=true
    // Do not log to either console stream from its error handler.
    recordCrash('gateway','log-unavailable',{code:error.code})
  })
}
// BEGIN LOGIN AUTOSTART
// A per-user login entry. No registration happens until the admin opts in.
function createLoginAutostart(options) {
  const { home, platform, executable, script, packaged, electron, sourceDir, env, port, host, upstream, run } = options
  // The upstream can change while the gateway stays alive (DSH restarts on a new port),
  // so allow the caller to pass a getter and always persist the current origin.
  const upstreamOrigin = () => String(typeof upstream === 'function' ? upstream() : upstream)
  const instance = gatewayInstance(env)
  const dir = path.join(home, '.dsh-remote', instance, 'autostart')
  const linux = platform === 'linux'
  const launcher = path.join(dir, linux ? 'launch.sh' : 'launch.ps1'), configFile = path.join(dir, 'launch.json')
  const name = instance ? 'DSHRemoteGateway-' + instance : 'DSHRemoteGateway'
  const quote = value => "'" + String(value).replace(/'/g, "''") + "'"
  const command = `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${launcher}"`
  const registry = async (action, value = '') => {
    const key = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run'
    const preamble = `$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$key=${quote(key)};$name=${quote(name)};`
    const body = action === 'get'
      ? `$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($key);try{if($null -ne $k){$v=$k.GetValue($name,$null);if($null -ne $v){[Console]::Write([string]$v)}}}finally{if($null -ne $k){$k.Dispose()}}`
      : action === 'set'
        ? `$k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($key);try{$k.SetValue($name,${quote(value)},[Microsoft.Win32.RegistryValueKind]::String)}finally{$k.Dispose()}`
        : `$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($key,$true);try{if($null -ne $k){$k.DeleteValue($name,$false)}}finally{if($null -ne $k){$k.Dispose()}}`
    return String(await run(preamble + body)).trim()
  }
  const atomic = (file, value) => {
    const temp = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp'
    try { fs.writeFileSync(temp, value, { mode: 0o600 }); fs.renameSync(temp, file) }
    finally { try { fs.unlinkSync(temp) } catch {} }
  }
  // Install the persistent dependency offline. Never start a second gateway
  // or stop the current one, and leave the plugin's transient unit alone.
  const configHome = path.isAbsolute(env.XDG_CONFIG_HOME || '') ? env.XDG_CONFIG_HOME : path.join(home, '.config')
  const unitDir = path.join(configHome, 'systemd', 'user')
  const unitName = instance ? 'dsh-remote-' + instance + '-login.service' : 'dsh-remote-login.service'
  const unit = path.join(unitDir, unitName)
  const wants = path.join(unitDir, 'default.target.wants', unitName)
  // ':' disables systemd variable substitution. Escape specifiers and C quotes.
  const unitText = `[Unit]
Description=DSH Remote login gateway

[Service]
Type=exec
UMask=0077
ExecStart=:/bin/sh ${JSON.stringify(launcher).replaceAll('%', '%%')}
StandardOutput=null
StandardError=null

[Install]
WantedBy=default.target
`
  const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  function linuxLauncher(config) {
    return `#!/bin/sh
set -eu
umask 077
unset NODE_OPTIONS NODE_CHANNEL_FD NODE_CHANNEL_SERIALIZATION_MODE DSH_REMOTE_SUPERVISED DSH_REMOTE_SUPERVISOR_PID
cd ${shellQuote(dir)}
${config.env.ELECTRON_RUN_AS_NODE === '1' ? 'export ELECTRON_RUN_AS_NODE=1' : 'unset ELECTRON_RUN_AS_NODE'}
exec ${[config.executable, ...config.args].map(shellQuote).join(' ')} --login-config
`
  }
  const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
  function linuxRegistration() {
    if (stat(path.dirname(wants))?.isSymbolicLink() || stat(dir)?.isSymbolicLink()) return 'conflict'
    const service = stat(unit), link = stat(wants)
    if (service && !service.isFile()) return 'conflict'
    const content = service && fs.readFileSync(unit, 'utf8')
    const legacy = content === unitText.replace('StandardError=null\n', 'StandardError=null\nSuccessExitStatus=78\n')
    if (service && content !== unitText && !legacy) return 'conflict'
    if (link && (!link.isSymbolicLink() || path.resolve(path.dirname(wants), fs.readlinkSync(wants)) !== unit)) return 'conflict'
    if (legacy) return link ? 'legacy' : 'legacy-off'
    return !link ? 'off' : service ? 'on' : 'missing'
  }
  function setLinux(enabled) {
    const state = linuxRegistration()
    if (state === 'conflict') throw Object.assign(Error('发现其他启动配置'), { code: 'STARTUP_CONFLICT', status: 409 })
    if (!enabled) {
      if (state !== 'off' && state !== 'legacy-off') fs.unlinkSync(wants)
      if (stat(unit)) fs.unlinkSync(unit)
      return
    }
    fs.mkdirSync(path.dirname(wants), { recursive: true })
    if (state.startsWith('legacy')) atomic(unit, unitText)
    else if (!stat(unit)) fs.writeFileSync(unit, unitText, { flag: 'wx', mode: 0o600 })
    if (state === 'off' || state === 'legacy-off') fs.symlinkSync('../' + unitName, wants)
  }
  async function status() {
    let state
    if (linux) {
      if (!(options.systemdAvailable ?? (fs.existsSync('/run/systemd/system') && fs.existsSync('/usr/bin/systemctl'))))
        return { supported: false, enabled: false, code: 'SYSTEMD_UNAVAILABLE', scope: 'login' }
      state = linuxRegistration()
      if (state === 'legacy-off') state = 'off'
      if (state === 'missing' || state === 'legacy') return { supported: true, enabled: true, code: 'STARTUP_FILES_MISSING', scope: 'login' }
    } else if (platform === 'win32') {
      const registered = await registry('get')
      state = !registered ? 'off' : registered === command ? 'on' : 'conflict'
    } else return { supported: false, enabled: false, code: 'UNSUPPORTED_PLATFORM', scope: 'login' }
    if (state === 'off') return { supported: true, enabled: false, scope: 'login' }
    if (state === 'conflict') return { supported: true, enabled: false, code: 'STARTUP_CONFLICT', scope: 'login' }
    try {
      const config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
      if (linux) {
        validateLinuxLogin(config, dir, home, config.args?.length === 1)
        if (fs.readFileSync(launcher, 'utf8') !== linuxLauncher(config)) throw Error('missing')
      }
      if (![launcher, config.executable, ...config.args.filter(arg => arg !== '--supervise')].every(file => fs.existsSync(file))) throw Error('missing')
      return { supported: true, enabled: true, scope: 'login', port: Number(config.env.PORT) }
    } catch { return { supported: true, enabled: true, code: 'STARTUP_FILES_MISSING', scope: 'login' } }
  }
  function prepare() {
    if (!linux && (command.length > 260 || /["\r\n]/.test(launcher))) throw Object.assign(Error('登录启动路径过长或含不支持的字符'), { code: 'STARTUP_PATH_INVALID' })
    if (!fs.existsSync(executable)) throw Object.assign(Error('网关运行时不存在'), { code: 'STARTUP_RUNTIME_MISSING' })
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (linux) fs.chmodSync(dir, 0o700)
    // Keep an independent bundle: pnpm may remove the old plugin during upgrades.
    let previous = null
    try { previous = JSON.parse(fs.readFileSync(configFile, 'utf8')) } catch {}
    const digest = crypto.createHash('sha256')
    digest.update(fs.readFileSync(packaged ? executable : script))
    for (const file of ['gateway-stats.cjs', 'public/build.json', 'public/version.json']) {
      try { digest.update(fs.readFileSync(path.join(sourceDir, file))) } catch {}
    }
    const fingerprint = digest.digest('hex')
    let bundle = previous?.fingerprint === fingerprint ? previous.bundle : null
    if (linux && bundle) {
      try { validateLinuxLogin(previous, dir, home, packaged) } catch { bundle = null }
    }
    if (!bundle || path.dirname(bundle) !== dir || !fs.existsSync(path.join(bundle, packaged ? 'gateway.exe' : 'gateway.cjs'))
        || (!packaged && !fs.existsSync(path.join(bundle, 'public', 'admin.html')))) {
      bundle = path.join(dir, 'bundle-' + crypto.randomBytes(8).toString('hex'))
      fs.mkdirSync(bundle, { mode: 0o700 })
      if (packaged) fs.copyFileSync(executable, path.join(bundle, 'gateway.exe'))
      else {
        fs.copyFileSync(script, path.join(bundle, 'gateway.cjs'))
        for (const file of ['gateway-stats.cjs', 'public', 'apk']) {
          const source = path.join(sourceDir, file)
          if (fs.existsSync(source)) copyTree(source, path.join(bundle, file))
        }
      }
    }
    const savedEnv = {}
    for (const [key, value] of Object.entries(env)) {
      if ((key.startsWith('DSH_REMOTE_') || /^(HOME|USERPROFILE|DSH_HOME|TOKEN|TOKEN_FILE|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|http_proxy|https_proxy|all_proxy|no_proxy|UPDATE_CHECK_URL|UPDATE_PROXY)$/.test(key)) && !/^DSH_REMOTE_SUPERVIS/.test(key)) savedEnv[key] = value
    }
    Object.assign(savedEnv, { HOME: home, USERPROFILE: home, PORT: String(port), HOST: host, DSH_UPSTREAM: upstreamOrigin() })
    if (linux) savedEnv.XDG_CONFIG_HOME = configHome
    if (electron && !packaged) savedEnv.ELECTRON_RUN_AS_NODE = '1'
    const config = { version: 1, fingerprint, bundle, executable: packaged ? path.join(bundle, 'gateway.exe') : executable,
      args: packaged ? ['--supervise'] : [path.join(bundle, 'gateway.cjs'), '--supervise'], env: savedEnv }
    // No credentials or user-controlled shell expressions in the registry command.
    if (linux) {
      validateLinuxLogin(config, dir, home, packaged)
      atomic(launcher, linuxLauncher(config))
    } else atomic(launcher, `\ufeff$ErrorActionPreference = 'Stop'\ntry {\n  $c = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'launch.json') -Raw -Encoding UTF8 | ConvertFrom-Json\n  foreach ($p in $c.env.PSObject.Properties) { [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value, 'Process') }\n  Remove-Item Env:NODE_OPTIONS,Env:NODE_CHANNEL_FD,Env:NODE_CHANNEL_SERIALIZATION_MODE,Env:DSH_REMOTE_SUPERVISED,Env:DSH_REMOTE_SUPERVISOR_PID -ErrorAction SilentlyContinue\n  Set-Location -LiteralPath $PSScriptRoot\n  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n  $PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'\n  $ErrorActionPreference = 'Continue'\n  & $c.executable @($c.args) *>> (Join-Path $PSScriptRoot 'gateway.log')\n  exit $LASTEXITCODE\n} catch {\n  Add-Content -LiteralPath (Join-Path $PSScriptRoot 'startup-error.log') -Value ((Get-Date -Format o) + ' STARTUP_FAILED')\n  exit 1\n}\n`)
    atomic(configFile, JSON.stringify(config, null, 2) + '\n')
    // Keep the previous bundle for rollback and never delete a running bundle.
    for (const entry of fs.readdirSync(dir)) {
      if (!/^bundle-[a-f0-9]{16}$/.test(entry)) continue
      const target = path.resolve(dir, entry)
      if (path.dirname(target) !== path.resolve(dir) || target === bundle || target === previous?.bundle
          || script.startsWith(target + path.sep) || executable.startsWith(target + path.sep)) continue
      try { if (!fs.lstatSync(target).isSymbolicLink()) fs.rmSync(target, { recursive: true, force: true }) } catch {}
    }
  }
  function copyTree(source, target) {
    const info = fs.lstatSync(source)
    if (info.isSymbolicLink()) throw Object.assign(Error('网关资源包含符号链接，无法建立独立启动副本'), { code: 'STARTUP_LINK_UNSUPPORTED' })
    if (!info.isDirectory()) { fs.copyFileSync(source, target); return }
    fs.mkdirSync(target, { recursive: true })
    for (const entry of fs.readdirSync(source)) copyTree(path.join(source, entry), path.join(target, entry))
  }
  let busy = false
  async function change(enabled) {
    if (typeof enabled !== 'boolean') throw Object.assign(Error('enabled 必须是布尔值'), { code: 'INVALID_ENABLED', status: 400 })
    if (busy) throw Object.assign(Error('自启设置正在更新，请稍后重试'), { code: 'STARTUP_BUSY', status: 409 })
    busy = true
    try {
      const before = await status()
      if (!before.supported) throw Object.assign(Error('登录自启需要 Windows 或使用 systemd 的 Linux'), { code: before.code, status: 409 })
      if (before.code === 'STARTUP_CONFLICT') throw Object.assign(Error('发现其他启动配置，请先在本机检查'), { code: before.code, status: 409 })
      if (enabled) prepare()
      if (linux) setLinux(enabled)
      else if (enabled) await registry('set', command)
      else await registry('remove')
      const after = await status()
      if (after.enabled !== enabled || after.code) throw Object.assign(Error('登录自启设置校验失败'), { code: 'STARTUP_VERIFY_FAILED' })
      return after
    } finally { busy = false }
  }
  // Refresh only an existing opt-in, e.g. after plugin updates or a port change.
  async function refresh() {
    if ((!linux && platform !== 'win32') || busy || !fs.existsSync(configFile)) return
    busy = true
    try { if (linux ? linuxRegistration() === 'on' : (await registry('get')) === command) prepare() } finally { busy = false }
  }
  return { status, change, refresh }
}
// END LOGIN AUTOSTART

// Legacy leases contain no process birth identity. During migration, compare both
// the command and its creation time with the lease; kill(pid, 0) alone permits PID reuse.
async function legacyGatewaySupervisorAlive(owner, modifiedAt) {
  if(!Number.isSafeInteger(owner?.pid)||owner.pid<=0)return false
  try{process.kill(owner.pid,0)}catch(error){if(error.code==='ESRCH')return false}
  const run=(file,args)=>new Promise((resolve,reject)=>execFile(file,args,{windowsHide:true,timeout:5000,maxBuffer:64*1024,encoding:'utf8',env:{...process.env,LC_ALL:'C'}},(error,stdout)=>error?reject(error):resolve(stdout)))
  let command,started
  try {
    if(process.platform==='win32'){
      const code=`Get-CimInstance Win32_Process -Filter 'ProcessId=${owner.pid}' -ErrorAction Stop | ForEach-Object { [pscustomobject]@{command=$_.CommandLine;started=$_.CreationDate.ToUniversalTime().ToString('o')} } | ConvertTo-Json -Compress`
      const raw=await run('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')])
      if(!raw.trim())return false
      const value=JSON.parse(raw.replace(/^\uFEFF/,''));command=value.command;started=Date.parse(value.started)
    }else{
      const raw=(await run('ps',['-p',String(owner.pid),'-o','lstart=','-o','command='])).trim()
      if(!raw)return false
      started=Date.parse(raw.slice(0,24));command=raw.slice(24).trim()
    }
    if(typeof command!=='string'||!Number.isFinite(started))throw Error('identity unavailable')
  }catch{
    try{process.kill(owner.pid,0)}catch(error){if(error.code==='ESRCH')return false}
    throw Object.assign(Error('cannot verify legacy supervisor identity'),{code:'SUPERVISOR_IDENTITY_UNAVAILABLE'})
  }
  if(started>modifiedAt+1000)return false // ps has second precision.
  if(!/(?:^|\s)--supervise(?:\s|$)/.test(command))return false
  if(process.pkg)return command.toLowerCase().includes(path.basename(process.execPath).toLowerCase())
  return /(?:^|[\\/\s"'])gateway\.(?:js|cjs)(?:["'\s]|$)/i.test(command)
}

function supervisorSocketPath(tmpdir,key) {
  return path.join(tmpdir,'dsh-remote-supervisor-'+key+'.sock')
}
function pickSupervisorEndpoint({tmpdir,key,fallback='/tmp'}) {
  for(const directory of [tmpdir,fallback]){
    const candidate=supervisorSocketPath(directory,key)
    // Leave room for sun_path's terminator on macOS (104 bytes including NUL).
    if(Buffer.byteLength(candidate)<=100)return candidate
  }
  throw fault('SUPERVISOR_ENDPOINT_TOO_LONG')
}
async function listenSupervisorEndpoint(endpoint,fileSocket) {
  const lock=net.createServer(socket=>socket.destroy())
  const listen=()=>new Promise((resolve,reject)=>{
    const failed=error=>{lock.removeListener('listening',ready);reject(error)}
    const ready=()=>{lock.removeListener('error',failed);resolve(lock)}
    lock.once('error',failed);lock.once('listening',ready);lock.listen(endpoint)
  })
  try {
    await listen().catch(async error=>{
      if(!fileSocket||error.code!=='EADDRINUSE')throw error
      let before
      try{before=fs.statSync(endpoint)}catch(error){if(error.code!=='ENOENT')throw error}
      if(before){
        const unused=await new Promise(resolve=>{
          const socket=net.connect(endpoint),done=value=>{socket.destroy();resolve(value)}
          socket.once('connect',()=>done(false));socket.once('error',e=>done(e.code==='ECONNREFUSED'||e.code==='ENOENT'));socket.setTimeout(1000,()=>done(false))
        })
        if(!unused)throw error
        let now
        try{now=fs.statSync(endpoint)}catch(error){if(error.code!=='ENOENT')throw error}
        if(now){if(now.ino!==before.ino||now.mtimeMs!==before.mtimeMs)throw error;fs.unlinkSync(endpoint)}
      }
      await listen()
    })
    if(fileSocket)fs.chmodSync(endpoint,0o600)
    return lock
  }catch(error){
    if(lock.listening)lock.close()
    if(fileSocket&&['EINVAL','ENAMETOOLONG'].includes(error.code))throw Object.assign(fault('SUPERVISOR_ENDPOINT_TOO_LONG'),{cause:error})
    throw error
  }
}
async function lockGatewaySupervisor(lease) {
  // Key by the real state directory + port, independent of package/cwd upgrades.
  let identity=path.join(fs.realpathSync(path.dirname(lease)),path.basename(lease))
  if(process.platform==='win32')identity=identity.toLowerCase()
  const key=crypto.createHash('sha256').update(identity).digest('hex').slice(0,40)
  const [major,minor]=process.versions.node.split('.').map(Number)
  const abstract=process.platform==='linux'&&(major>20||(major===20&&minor>=8))
  const fileSocket=process.platform!=='win32'&&!abstract,tmpdir=os.tmpdir()
  // Keep Windows named pipes and Linux abstract names byte-for-byte compatible.
  const endpoint=process.platform==='win32'?'\\\\.\\pipe\\dsh-remote-supervisor-'+key
    :abstract?'\0dsh-remote-supervisor-'+key:pickSupervisorEndpoint({tmpdir,key:key.slice(0,16)})
  const locks=[]
  try {
    locks.push(await listenSupervisorEndpoint(endpoint,fileSocket))
    if(fileSocket){
      const legacy=supervisorSocketPath(tmpdir,key),limit=process.platform==='linux'?107:103
      // Also hold an old, usable endpoint: an older binary may start during upgrade.
      if(legacy!==endpoint&&Buffer.byteLength(legacy)<=limit)locks.push(await listenSupervisorEndpoint(legacy,true))
    }
    return {verifyLease:fileSocket,close:()=>{for(const lock of locks)lock.close()}}
  }catch(error){
    for(const lock of locks)lock.close()
    throw error
  }
}

async function runGatewaySupervisor() {
  const port=Number(process.env.PORT)||DEFAULT_GATEWAY_PORT,lease=path.join(path.dirname(CRASH_LOG_FILE),'gateway-supervisor-'+port+'.json')
  const nonce=crypto.randomBytes(12).toString('hex')
  let lock=null
  try {
    fs.mkdirSync(path.dirname(lease),{recursive:true,mode:0o700})
    lock=await lockGatewaySupervisor(lease)
    let old=null,modifiedAt=0,recovered=''
    try{
      const raw=fs.readFileSync(lease,'utf8');modifiedAt=fs.statSync(lease).mtimeMs
      try{old=JSON.parse(raw);recovered='SUPERVISOR_LEASE_STALE'}catch{recovered='SUPERVISOR_LEASE_INVALID'}
    }catch(error){if(error.code!=='ENOENT')throw error}
    // File endpoints may move after shortening or TMPDIR fallback. Check even v2
    // leases during that migration, using command + birth identity, never PID alone.
    // Named pipes/abstract locks retain their names and remain authoritative for v2.
    if((old?.version!==2||lock.verifyLease)&&await legacyGatewaySupervisorAlive(old,modifiedAt)){
      throw Object.assign(Error('supervisor already running'),{code:'SUPERVISOR_ALREADY_RUNNING'})
    }
    const temporary=lease+'.'+nonce+'.tmp'
    try{fs.writeFileSync(temporary,JSON.stringify({version:2,pid:process.pid,nonce}),{flag:'wx',mode:0o600});fs.renameSync(temporary,lease)}
    finally{try{fs.unlinkSync(temporary)}catch{}}
    if(recovered){console.error('[recovery] reclaimed stale supervisor lease');recordCrash('gateway','lease-recovered',{code:recovered})}
  } catch(error){
    let conflict=error.code==='SUPERVISOR_ALREADY_RUNNING'||(!linuxLogin && error.code==='EADDRINUSE')
    if(linuxLogin && !lock && error.code==='EADDRINUSE'){
      // An occupied endpoint alone does not identify its owner. Fail closed
      // on missing, stale or unreadable leases and identity lookup errors.
      try{
        const owner=JSON.parse(fs.readFileSync(lease,'utf8'))
        conflict=await legacyGatewaySupervisorAlive(owner,fs.statSync(lease).mtimeMs)
      }catch{}
    }
    if(linuxLogin && conflict){lock?.close();process.exit(0);return}
    recordCrash('gateway',conflict?'lease-conflict':'lease-failed',{exitCode:78,code:conflict?'SUPERVISOR_ALREADY_RUNNING':CRASH_CODES.has(error.code)?error.code:'INTERNAL_ERROR'})
    console.error(conflict?'[recovery] supervisor already running':'[recovery] cannot acquire supervisor lease ('+(CRASH_CODES.has(error.code)?error.code:'INTERNAL_ERROR')+')')
    lock?.close();process.exit(78);return
  }
  let worker=null,stopping=false,timer=null,attempts=[]
  const cleanup=()=>{try{if(JSON.parse(fs.readFileSync(lease,'utf8')).nonce===nonce)fs.unlinkSync(lease)}catch{};lock.close()}
  process.once('exit',cleanup)
  const stop=()=>{if(stopping)return;stopping=true;clearTimeout(timer);recordCrash('gateway','manual-stop');if(worker)worker.kill();else process.exit(0)}
  process.on('SIGTERM',stop);process.on('SIGINT',stop)
  const launch=()=>{
    const env={...process.env,DSH_REMOTE_SUPERVISED:'1',DSH_REMOTE_SUPERVISOR_PID:String(process.pid)}
    delete env.NODE_CHANNEL_FD;delete env.NODE_CHANNEL_SERIALIZATION_MODE
    const args=process.pkg?process.argv.slice(2).filter(a=>a!=='--supervise'):[__filename,...process.argv.slice(2).filter(a=>a!=='--supervise')]
    // 复用 supervisor 自己的 process.execPath 拉起 worker，前提是它已经是"正确的解释器"：
    // 插件托管网关时，packages/plugin/index.mjs 的 resolveGatewayRuntime() 会保证它是
    // 位于 DSH 安装目录之外的 node（~/.dsh-remote/runtime/node-<ver>.exe 或 PATH 中的 node），
    // 不能再把它当作 DSH 桌面版可执行文件；独立运行（node / pkg 单文件）时它就是普通 node
    // 或网关自身。Windows 上若这里回落到安装目录内的 exe，DSH 原地更新会被占用而失败。
    try{worker=spawn(process.execPath,args,{cwd:process.cwd(),env,windowsHide:true,stdio:['ignore','inherit','inherit']})}catch(error){recordCrash('gateway','restart-failed',crashErrorFacts(error));process.exit(1)}
    let handled=false
    const exited=(code,signal)=>{
      if(handled)return;handled=true;worker=null
      if(stopping||code===0||code===78){process.exit(code===78?78:0);return}
      recordCrash('gateway','exit',{exitCode:code,signal})
      if(!AUTO_RESTART){process.exit(1);return}
      const now=Date.now();attempts=attempts.filter(t=>now-t<5*60_000)
      if(attempts.length>=5){recordCrash('gateway','restart-limit',{attempt:5});process.exit(1);return}
      attempts.push(now);recordCrash('gateway','restart',{attempt:attempts.length})
      timer=setTimeout(launch,Math.min(30000,1000*2**(attempts.length-1)))
    }
    worker.once('error',error=>{recordCrash('gateway','restart-failed',crashErrorFacts(error));exited(1,null)})
    worker.once('exit',exited)
  }
  launch()
}
if(process.argv.includes('--supervise')&&process.env.DSH_REMOTE_SUPERVISED!=='1'){
  void runGatewaySupervisor()
}else{


let statsCore = null
let statsStore = null
try {
  statsCore = require('./gateway-stats.cjs')
  statsStore = new statsCore.StatsStore(path.join(INSTANCE_DIR, 'stats'))
} catch (err) {
  console.warn('[stats] 统计模块初始化失败, 统计 API 将不可用: ' + (err?.message || err))
}

const ROOT = __dirname
const PUBLIC_DIR = path.join(ROOT, 'public')
const ANNOUNCEMENTS_FILE = process.env.DSH_REMOTE_ANNOUNCEMENTS_FILE || path.join(PUBLIC_DIR, 'announcements.json')
const DEFAULT_ANNOUNCEMENTS_URL = 'https://vm-0-2-ubuntu.tail1f6fc4.ts.net/announcements.json'
const ANNOUNCEMENTS_URL = process.env.DSH_REMOTE_ANNOUNCEMENTS_URL === undefined
  ? DEFAULT_ANNOUNCEMENTS_URL
  : String(process.env.DSH_REMOTE_ANNOUNCEMENTS_URL || '').trim()
const ANNOUNCEMENTS_CACHE_MS = durationEnv('DSH_REMOTE_ANNOUNCEMENTS_CACHE_MS', 15_000, 100, 10 * 60_000)
const ANNOUNCEMENTS_MAX_BYTES = 512 * 1024
const PORT = Number(process.env.PORT) || DEFAULT_GATEWAY_PORT
const HOST = process.env.HOST || '0.0.0.0'
const relayHost = new embeddedRelayHost.RelayHost({
  root: process.env.DSH_REMOTE_RELAY_STATE || path.join(INSTANCE_DIR, 'relay-pilot', 'integrated'),
  gateway: `http://127.0.0.1:${PORT}`,
  origin: process.env.DSH_REMOTE_RELAY_ORIGIN || embeddedRelayHost.DEFAULT_ORIGIN,
  ca: process.env.DSH_REMOTE_RELAY_CA_FILE ? fs.readFileSync(process.env.DSH_REMOTE_RELAY_CA_FILE) : undefined,
  e2eeEnabled: process.env.DSH_REMOTE_RELAY_E2EE === undefined ? undefined : process.env.DSH_REMOTE_RELAY_E2EE === '1',
})

function durationEnv(name, fallback, min, max) {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

// 远程/VPN 用户的 RTT 和短暂抖动明显高于同机连接，默认使用 30s Ping、90s
// Pong 等待；关闭心跳时才退回到可选的硬空闲超时。0 是明确的禁用值。
const WS_PING_MS = durationEnv('GATEWAY_WS_PING_MS', 30000, 0, 10 * 60 * 1000)
const WS_PONG_TIMEOUT_MS = durationEnv('GATEWAY_WS_PONG_TIMEOUT_MS', 90000, 1000, 15 * 60 * 1000)
const WS_IDLE_MS = durationEnv('GATEWAY_WS_IDLE_MS', 180000, 0, 24 * 60 * 60 * 1000)
const WS_UPGRADE_TIMEOUT_MS = durationEnv('GATEWAY_WS_UPGRADE_TIMEOUT_MS', 15000, 1000, 5 * 60 * 1000)
const UPSTREAM_REQUEST_TIMEOUT_MS = durationEnv('GATEWAY_UPSTREAM_TIMEOUT_MS', 30000, 1000, 10 * 60 * 1000)
// Keep only Host-confirmed Remote creations for the local Desktop's manual order.
const recentRemoteSessions = new Map()
// DSH restarts on a new loopback port. Keeping the gateway process alive avoids
// tearing down the relay control channel (and the public path) for every restart.
let UPSTREAM = new URL(process.env.DSH_UPSTREAM || 'http://127.0.0.1:3080')
// URL 中 IPv6 带方括号，http.request 的 hostname 则要求裸地址。
let UPSTREAM_HOSTNAME = UPSTREAM.hostname.replace(/^\[|\]$/g, '')
let UPSTREAM_TRANSPORT = UPSTREAM.protocol === 'https:' ? https : http
let UPSTREAM_PORT = Number(UPSTREAM.port) || (UPSTREAM.protocol === 'https:' ? 443 : 80)
let UPSTREAM_AUTHORITY = `${UPSTREAM.hostname}${UPSTREAM.port ? ':' + UPSTREAM.port : ''}`
let upstreamReadScope = new AbortController()
// A URL object is a generation, including the case A -> B -> A. Bind the
// original object through body reads, protocol probes and vision fallbacks.
const upstreamRequests = new (require('node:async_hooks').AsyncLocalStorage)()
function checkUpstreamOwner() {
  const owner = upstreamRequests.getStore()
  if (owner && owner !== UPSTREAM) throw Object.assign(new Error('upstream-changed'), { status: 409 })
}
/** Point the gateway at another loopback DSH origin without restarting the process. */
function applyUpstream(value) {
  let next
  try { next = new URL(String(value || '').trim()) } catch { return null }
  if (next.protocol !== 'http:' && next.protocol !== 'https:') return null
  if (next.username || next.password || next.search || next.hash) return null
  const host = next.hostname.replace(/^\[|\]$/g, '')
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return null
  if (next.origin === UPSTREAM.origin) return UPSTREAM.origin
  resetUpstreamStreams()
  for (const [key, job] of chatUploads) if (!job.busy) removeChatUpload(key, job)
  upstreamReadScope.abort(new Error('DSH upstream changed'))
  upstreamReadScope = new AbortController()
  recentRemoteSessions.clear()
  fsWorkspaceRootsCache = { roots: [], reals: [], fetchedAt: 0 }
  fsWorkspaceRootsFetch = null
  UPSTREAM = new URL(next.origin)
  UPSTREAM_HOSTNAME = UPSTREAM.hostname.replace(/^\[|\]$/g, '')
  UPSTREAM_TRANSPORT = UPSTREAM.protocol === 'https:' ? https : http
  UPSTREAM_PORT = Number(UPSTREAM.port) || (UPSTREAM.protocol === 'https:' ? 443 : 80)
  UPSTREAM_AUTHORITY = `${UPSTREAM.hostname}${UPSTREAM.port ? ':' + UPSTREAM.port : ''}`
  upstreamApiFlavor = 'unknown'
  upstreamApiAuthRejected = false
  upstreamApiFlavorProbe = null
  upstreamApiFlavorCheckedAt = 0
  healthProbeState = { ok: false, reachable: false, status: 0, checkedAt: 0, error: '' }
  healthProbeTask = null
  try { void loginAutostart.refresh().catch(() => {}) } catch {}
  void refreshHealthProbe(true).catch(() => {})
  return UPSTREAM.origin
}
// DSH desktop binds a fresh random loopback port on every launch. A gateway that
// started before DSH (Windows logon autostart) therefore holds the previous
// session's origin, and the plugin hot swap is the only thing that used to correct
// it. The plugin writes the live origin to the launch config on every apply, so a
// dead upstream can be repaired without waiting for a client request.
const UPSTREAM_DISCOVERY_MS = durationEnv('GATEWAY_UPSTREAM_DISCOVERY_MS', 2000, 500, 60000)
const UPSTREAM_STARTING_GRACE_MS = durationEnv('GATEWAY_UPSTREAM_STARTING_GRACE_MS', 60000, 5000, 10 * 60 * 1000)
let upstreamSource = 'env'
let upstreamEverReachable = false
let upstreamDiscoveryTask = null
let upstreamDiscoveryAt = 0

/** Loopback origin recorded by the plugin for the DSH instance that last started. */
function launchUpstreamHint() {
  try {
    const stat = fs.statSync(DSH_LAUNCH_FILE)
    if (!stat.isFile() || stat.size > 64 * 1024) return ''
    const config = JSON.parse(fs.readFileSync(DSH_LAUNCH_FILE, 'utf8'))
    const value = typeof config?.upstream === 'string' ? config.upstream.trim() : ''
    if (!value || value.length > 200) return ''
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    if (url.username || url.password || url.search || url.hash) return ''
    if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname.replace(/^\[|\]$/g, ''))) return ''
    if (!Number(url.port)) return ''
    return url.origin
  } catch { return '' }
}

async function originAnswers(origin) {
  try {
    // Deliberately without the DSH session cookie: this only proves a listener,
    // and a squatter on a recycled loopback port must never receive credentials.
    const response = await fetch(new URL(DSH_HEALTH_PATH, origin), {
      signal: AbortSignal.timeout(1500),
      redirect: 'manual',
      cache: 'no-store',
    })
    void response.body?.cancel().catch(() => {})
    // Any answer below 5xx proves a listener; the health probe grades it properly.
    return response.status < 500
  } catch { return false }
}

/** Adopt the launch-config origin when the configured upstream is dead. */
function discoverUpstream(reason = '') {
  if (upstreamDiscoveryTask) return upstreamDiscoveryTask
  if (Date.now() - upstreamDiscoveryAt < UPSTREAM_DISCOVERY_MS) return Promise.resolve(false)
  upstreamDiscoveryAt = Date.now()
  const task = (async () => {
    const owner = UPSTREAM
    const candidate = launchUpstreamHint()
    if (!candidate || candidate === UPSTREAM.origin) return false
    if (!await originAnswers(candidate)) return false
    if (owner !== UPSTREAM || candidate !== launchUpstreamHint() || candidate === UPSTREAM.origin) return false
    const applied = applyUpstream(candidate)
    if (!applied) return false
    upstreamSource = 'launch-file'
    recordCompatibility('upstream-discovery', { reason, status: 200 })
    console.log('[upstream] 采用 DSH 启动配置: ' + applied)
    return true
  })().catch(() => false).finally(() => { if (upstreamDiscoveryTask === task) upstreamDiscoveryTask = null })
  upstreamDiscoveryTask = task
  return task
}

function watchDshLaunchFile() {
  try {
    const watcher = fs.watch(path.dirname(DSH_LAUNCH_FILE), { persistent: false }, (_event, file) => {
      if (file && file !== path.basename(DSH_LAUNCH_FILE)) return
      void discoverUpstream('launch-file')
    })
    watcher.on('error', () => watcher.close())
  } catch {}
}

function upstreamPhase() {
  if (!healthProbeState.checkedAt) return 'checking'
  if (healthProbeState.ok) return 'ready'
  if (healthProbeState.reachable) return 'http-error'
  if (healthProbeState.code === 'DSH_PROBE_TIMEOUT') return 'timeout'
  if (upstreamEverReachable) return 'unreachable'
  // Never answered since this process started: DSH is still booting, not hung.
  return Date.now() - STARTED_AT < UPSTREAM_STARTING_GRACE_MS ? 'starting' : 'stopped'
}
const DSH_HEALTH_PATH = String(process.env.DSH_HEALTH_PATH || '/').startsWith('/')
  ? String(process.env.DSH_HEALTH_PATH || '/')
  : '/' + String(process.env.DSH_HEALTH_PATH)
const DSH_UPSTREAM_COOKIE_FILE = process.env.DSH_REMOTE_DSH_COOKIE_FILE || path.join(INSTANCE_DIR, 'dsh-upstream.cookie')
const TOKEN_FILE = process.env.TOKEN_FILE || path.join(INSTANCE_DIR, 'token')
const PAIRING_LOG_FILE = process.env.DSH_REMOTE_PAIR_LOG || path.join(INSTANCE_DIR, 'pairing.log')
const PAIRING_LOG_LIMIT_BYTES = 512 * 1024
const DSH_CONTROL_DIR = path.join(path.dirname(TOKEN_FILE), 'lifecycle-' + PORT)
const NOTES_FILE = process.env.DSH_REMOTE_NOTES || path.join(INSTANCE_DIR, 'device-notes.json')
const DEVICE_KEYS_FILE = process.env.DSH_REMOTE_DEVICE_KEYS || path.join(INSTANCE_DIR, 'device-keys.json')
const PAIRING_ID_FILE = path.join(INSTANCE_DIR, 'pairing-host-id')
const HARMONY_PUSH_CONFIG = process.env.DSH_REMOTE_HARMONY_PUSH_CONFIG || ''
const HARMONY_PUSH_DIR = DEVICE_KEYS_FILE + '.harmony-push'
const HARMONY_PUSH_REGISTRY = path.join(HARMONY_PUSH_DIR, 'devices.json')
const WORKBENCH_FILE = process.env.DSH_REMOTE_WORKBENCH || path.join(INSTANCE_DIR, 'workbench.json')
const HANDOFF_FILE = process.env.DSH_REMOTE_HANDOFF || path.join(INSTANCE_DIR, 'handoff.json')
const STARTED_AT = Date.now()
const DSH_SERVICE = String(process.env.DSH_REMOTE_DSH_SERVICE || 'dsh-web').trim()
const SYSTEMCTL = String(process.env.DSH_REMOTE_SYSTEMCTL || 'systemctl').trim() || 'systemctl'
const WINDOWS_SC = String(process.env.DSH_REMOTE_WINDOWS_SC || 'sc.exe').trim() || 'sc.exe'
const DSH_CONTROL_MODE_RAW = String(process.env.DSH_REMOTE_DSH_CONTROL_MODE || 'auto').trim().toLowerCase()
const DSH_CONTROL_MODE = ['auto', 'systemd', 'windows', 'process', 'disabled'].includes(DSH_CONTROL_MODE_RAW) ? DSH_CONTROL_MODE_RAW : 'auto'
const DSH_LAUNCH_FILE = process.env.DSH_REMOTE_DSH_LAUNCH_FILE || path.join(INSTANCE_DIR, 'dsh-launch.json')
const DSH_CONTROL_TIMEOUT_MS = durationEnv('DSH_REMOTE_DSH_CONTROL_TIMEOUT_MS', 45000, 2000, 5 * 60 * 1000)
const DSH_CONTROL_POLL_MS = durationEnv('DSH_REMOTE_DSH_CONTROL_POLL_MS', 500, 50, 5000)
const HTTP_REQUEST_TIMEOUT_MS = durationEnv('GATEWAY_HTTP_REQUEST_TIMEOUT_MS', 15 * 60 * 1000, 0, 24 * 60 * 60 * 1000)
const HTTP_HEADERS_TIMEOUT_MS = durationEnv('GATEWAY_HTTP_HEADERS_TIMEOUT_MS', 120000, 1000, 10 * 60 * 1000)
const HTTP_KEEPALIVE_TIMEOUT_MS = durationEnv('GATEWAY_HTTP_KEEPALIVE_TIMEOUT_MS', 65000, 1000, 10 * 60 * 1000)

/** 读取插件兑换的新版 DSH 会话 Cookie；动态读取允许 DSH 重启后原地刷新。 */
function dshUpstreamCookie() {
  try {
    const value = fs.readFileSync(DSH_UPSTREAM_COOKIE_FILE, 'utf8').trim()
    if (!value.includes('=') || value.length > 4096 || /[\0\r\n]/.test(value)) return ''
    return value
  } catch {
    return ''
  }
}

function watchUpstreamCookie() {
  let lastCookie = dshUpstreamCookie()
  try {
    const watcher = fs.watch(path.dirname(DSH_UPSTREAM_COOKIE_FILE), { persistent: false }, (_event, file) => {
      if (file && file !== path.basename(DSH_UPSTREAM_COOKIE_FILE)) return
      const cookie = dshUpstreamCookie()
      if (cookie === lastCookie) return
      lastCookie = cookie
      if (!cookie) return
      const upstream = UPSTREAM
      if (upstreamApiFlavor === 'unknown' || !healthProbeState.ok) {
        healthProbeTask = null
        void refreshHealthProbe(true)
      }
      // A probe already on the wire may still be using the previous cookie.
      void Promise.resolve(upstreamApiFlavorProbe).then(async () => {
        if (UPSTREAM !== upstream) return
        if (upstreamApiFlavor === 'unknown') await startCompatibleEventCollectors()
        if (UPSTREAM === upstream) reconnectUpstreamCollectors()
      }).catch(() => {})
    })
    watcher.on('error', () => watcher.close())
  } catch {} // Unsupported file watches still have the background probe.
}

function dshUpstreamHeaders(base = {}) {
  const headers = { ...base }
  const cookie = dshUpstreamCookie()
  if (cookie) headers.cookie = cookie
  return headers
}

// 更新检查: GitHub 为默认源, 可用环境变量覆盖(国内镜像 / 代理)
const UPDATE_CHECK_URL = process.env.UPDATE_CHECK_URL ||
  'https://api.github.com/repos/Blank-not-black/dsh-Remote/releases/latest'
const UPDATE_INTERVAL_MS = Number(process.env.UPDATE_INTERVAL_MS) || 6 * 3600 * 1000
const latestState = { version: null, url: null, tag: null, checkedAt: 0, error: '' }

function gatewayVersion() {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'version.json'), 'utf8'))
    return v.version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function containerRuntimeDetected() {
  if (fs.existsSync('/.dockerenv')) return true
  try { return /(?:docker|containerd|kubepods|podman|lxc)/i.test(fs.readFileSync('/proc/1/cgroup', 'utf8')) } catch { return false }
}

function dshControlSupport() {
  if (DSH_CONTROL_MODE === 'process') return { supported: true, manager: 'process' }
  if (DSH_CONTROL_MODE === 'disabled') {
    return { supported: false, code: 'EXTERNAL_LIFECYCLE', message: '当前 DSH 由 Docker、面板或其他外部平台管理' }
  }
  if (process.platform === 'win32') {
    if (DSH_CONTROL_MODE === 'systemd') return { supported: false, code: 'CONTROL_MODE_MISMATCH', message: 'Windows 环境不能使用 systemd 控制 DSH' }
    return { supported: true, manager: 'windows' }
  }
  if (DSH_CONTROL_MODE === 'windows') return { supported: false, code: 'CONTROL_MODE_MISMATCH', message: '当前系统不能使用 Windows Service 控制 DSH' }
  if (DSH_CONTROL_MODE === 'systemd' || (process.env.DSH_REMOTE_SYSTEMCTL && SYSTEMCTL !== 'systemctl')) {
    return { supported: true, manager: 'systemd' }
  }
  if (containerRuntimeDetected()) {
    return { supported: false, code: 'EXTERNAL_LIFECYCLE', message: '当前网关运行在容器中，DSH 生命周期应由 Docker、面板或其他外部平台管理' }
  }
  if (!fs.existsSync('/run/systemd/system')) {
    return { supported: false, code: 'EXTERNAL_LIFECYCLE', message: '当前环境没有 systemd，DSH 可能由 Docker、面板或其他外部平台管理' }
  }
  return { supported: true, manager: 'systemd' }
}

const ADVERTISED_HOSTS = configuredAdvertisedHosts()
const LAN_CHOICES_FILE = path.join(INSTANCE_DIR, 'lan-choices.json')
const lanChoices = new Map()
try {
  const prefs = JSON.parse(fs.readFileSync(LAN_CHOICES_FILE, 'utf8'))
  if (prefs.host === HOST) for (const [ip, enabled] of Object.entries(prefs.choices || {})) {
    if (typeof enabled === 'boolean') lanChoices.set(ip, enabled)
  }
} catch (err) { if (err.code !== 'ENOENT') console.warn('Cannot read saved LAN choices') }
const DSH_CONTROL_SUPPORT = dshControlSupport()
const VERSION = gatewayVersion()
const PROTOCOL_VERSION = 1
const CAPABILITIES = Object.freeze({
  pairingAddresses: 1,
  wsTicket: 1,
  wsReplayReady: 1,
  streamContinuity: 2,
  eventPolling: 1,
  eventsStream: 1,
  eventEpoch: 1,
  operations: 1,
  receiptScope: 1,
  sessionContinuation: 1,
  cloudRelay: 1,
  workspaceFiles: 2,
  chatFileUpload: 1,
  fileInbox: 1,
  imagePromptTransport: 1,
  dshLifecycle: DSH_CONTROL_SUPPORT.supported ? 2 : 0,
  centralAnnouncements: 2,
  feedback: 1,
  compatibilityAdapter: 2,
  diagnostics: 1,
  deviceKeys: 1,
  pairingSession: 1,
  personalPair: 1,
  healthProbes: 1,
  resumableUploads: 2,
})

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive'
}

// ---------- /fs 文件传输 ----------
// 允许访问的根目录: DSH_REMOTE_FS_ROOT 使用系统路径分隔符分隔多个根,
// POSIX 为 ':'、Windows 为 ';'；Windows 默认用户目录及 C 盘以外的可用盘符。
// 所有 /fs/* 路径 resolve 后都必须位于某个根内, 已存在的路径还会用 realpath
// 复核一次, 防止 ../ 穿越与符号链接逃逸。
const FS_DEFAULT_ROOT = path.resolve(os.homedir())
function fsConfiguredRoot(value) {
  const raw = String(value || '').trim()
  if (!raw || raw === '~') return raw === '~' ? FS_DEFAULT_ROOT : ''
  if (/^~[\\/]/.test(raw)) return path.resolve(FS_DEFAULT_ROOT, raw.slice(2))
  return path.resolve(raw)
}
function fsDefaultRoots(platform, home, isDirectory) {
  const roots = [home]
  if (platform === 'win32') {
    for (const letter of 'ABDEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${letter}:\\`
      try { if (isDirectory(root)) roots.push(root) } catch {}
    }
  }
  return roots
}
const FS_ROOTS = process.env.DSH_REMOTE_FS_ROOT
  ? process.env.DSH_REMOTE_FS_ROOT.split(path.delimiter).map(fsConfiguredRoot).filter(Boolean)
  : fsDefaultRoots(process.platform, FS_DEFAULT_ROOT, root => fs.statSync(root).isDirectory())
const FS_WINDOWS_DEFAULT = process.platform === 'win32' && !process.env.DSH_REMOTE_FS_ROOT
const FS_WORKSPACE_CACHE_MS = durationEnv('DSH_REMOTE_FS_WORKSPACE_CACHE_MS', 15_000, 1000, 10 * 60_000)
const configuredFsUpload = Number(process.env.DSH_REMOTE_FS_MAX_UPLOAD)
const FS_MAX_UPLOAD = Number.isSafeInteger(configuredFsUpload) && configuredFsUpload > 0 ? configuredFsUpload : 2 * 1024 * 1024 * 1024
function filePageUploadLimit(req) {
  return Math.min(FS_MAX_UPLOAD, relayHost.uploadLimit(req, true) ?? FS_MAX_UPLOAD)
}
const FS_UPLOAD_TTL_MS = durationEnv('DSH_REMOTE_FS_UPLOAD_TTL_MS', 24 * 60 * 60 * 1000, 60_000, 7 * 24 * 60 * 60 * 1000)
let FS_ROOT_REALS = null
let fsWorkspaceRootsCache = { roots: [], reals: [], fetchedAt: 0 }
let fsWorkspaceRootsFetch = null
function fsRootReals() {
  if (!FS_ROOT_REALS) {
    FS_ROOT_REALS = FS_ROOTS.map(r => { try { return (fs.realpathSync.native || fs.realpathSync)(r) } catch { return null } }).filter(Boolean)
  }
  return FS_ROOT_REALS
}
function fsInsideReal(real) {
  // 默认 Windows 授权不能被已登记工作区或盘符的 junction / SUBST 目标扩大。
  if (FS_WINDOWS_DEFAULT) return FS_ROOTS.some(root => fsInsideRoot(real, root))
  for (const root of [...fsRootReals(), ...fsWorkspaceRootsCache.reals]) {
    if (fsInsideRoot(real, root)) return true
  }
  return false
}
// 网关自身的状态与安装目录永远不出现在 /fs 通道里: 设备密钥同样能访问 /fs,
// 若允许读取就等同于把主令牌(以及其它设备密钥)直接交出去, 允许写入还能替换
// 正在对外提供的静态资源或网关文件。显式配置到其它位置的状态文件按精确路径保护。
function fsCanonicalPath(value) {
  let current = path.resolve(value)
  const suffix = []
  while (true) {
    try { return path.join((fs.realpathSync.native || fs.realpathSync)(current), ...suffix) }
    catch (error) {
      const parent = path.dirname(current)
      if (!['ENOENT', 'ENOTDIR'].includes(error.code) || parent === current) return path.resolve(value)
      suffix.unshift(path.basename(current)); current = parent
    }
  }
}
const FS_PROTECTED_DIRS = [...new Set([
  path.resolve(path.join(FS_DEFAULT_ROOT, '.dsh-remote')),
  path.resolve(ROOT),
  path.resolve(DSH_CONTROL_DIR),
  path.resolve(HARMONY_PUSH_DIR),
].flatMap(value => [value, fsCanonicalPath(value)]))]
const FS_PROTECTED_FILES = [...new Set([TOKEN_FILE, DEVICE_KEYS_FILE, PAIRING_ID_FILE, NOTES_FILE, WORKBENCH_FILE,
  HANDOFF_FILE, DSH_UPSTREAM_COOKIE_FILE, DSH_LAUNCH_FILE, HARMONY_PUSH_CONFIG, HARMONY_PUSH_REGISTRY,
  process.env.DSH_REMOTE_HTTPS_KEY, process.env.DSH_REMOTE_HTTPS_CERT].filter(Boolean)
  .flatMap(value => [path.resolve(String(value)), fsCanonicalPath(String(value))]))]

function fsSamePath(left, right) {
  return fsInsideRoot(left, right) && fsInsideRoot(right, left)
}

/** 路径是否命中受保护目录(目录内全部)或受保护文件(精确匹配)。realpath 结果同样适用。 */
function fsProtectedPath(abs) {
  if (!abs) return true
  const candidate = path.resolve(String(abs))
  for (const dir of FS_PROTECTED_DIRS) {
    if (fsInsideRoot(candidate, dir)) return true
  }
  for (const file of FS_PROTECTED_FILES) {
    if (fsSamePath(candidate, file)) return true
  }
  return false
}


const FS_MIME = {
  ...MIME,
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.epub': 'application/epub+zip',
  '.wasm': 'application/wasm',
}
const FS_PREVIEW_MAX = 1024 * 1024
const FS_PREVIEW_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.log', '.json', '.jsonl', '.js', '.mjs', '.cjs', '.jsx',
  '.ts', '.tsx', '.py', '.css', '.html', '.htm', '.xml', '.yaml', '.yml', '.toml',
  '.ini', '.conf', '.env', '.sh', '.bash', '.zsh', '.fish', '.sql', '.java', '.kt',
  '.kts', '.go', '.rs', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.rb', '.vue',
  '.svelte', '.gradle', '.properties', '.gitignore', '.dockerfile'
])

const loginAutostart = createLoginAutostart({
  home: os.homedir(), platform: process.platform, executable: process.execPath,
  script: __filename, packaged: !!process.pkg, electron: !!process.versions.electron,
  sourceDir: ROOT, env: process.env, port: PORT, host: HOST, upstream: () => UPSTREAM.origin,
  run: code => new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 15000, maxBuffer: 64 * 1024, encoding: 'utf8' }, (error, stdout) => {
        if (error) reject(Object.assign(new Error('无法读取或更新 Windows 登录自启，请在主机上检查系统权限'), { code: 'STARTUP_SYSTEM_ERROR' }))
        else resolve(stdout)
      })
  }),
})

// ---------- token ----------
function loadToken() {
  if (process.env.DSH_REMOTE_TOKEN || process.env.TOKEN) return process.env.DSH_REMOTE_TOKEN || process.env.TOKEN
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
    if (t) return t
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`无法读取令牌文件 ${TOKEN_FILE}: ${err.message}`)
  }
  const token = crypto.randomBytes(24).toString('base64url')
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true })
    fs.writeFileSync(TOKEN_FILE, token + '\n', { mode: 0o600 })
    if (fs.readFileSync(TOKEN_FILE, 'utf8').trim() !== token) throw new Error('令牌写入后校验失败')
  } catch (err) {
    throw new Error(`无法持久化令牌文件 ${TOKEN_FILE}: ${err.message}`)
  }
  return token
}

const TOKEN_FROM_ENV = !!(process.env.DSH_REMOTE_TOKEN || process.env.TOKEN)
let TOKEN = loadToken()
// 仅恢复缺失文件，绝不覆盖另一个进程或管理员已写入的令牌。
function restoreMissingTokenFile() {
  if (TOKEN_FROM_ENV) return
  try {
    fs.lstatSync(TOKEN_FILE)
    return
  } catch (err) {
    if (err.code !== 'ENOENT') return
  }
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true })
    fs.writeFileSync(TOKEN_FILE, TOKEN + '\n', { mode: 0o600, flag: 'wx' })
    console.warn('[token] 已恢复缺失的令牌文件')
  } catch (err) {
    if (err.code !== 'EEXIST') console.error(`[token] 恢复令牌文件失败: ${err.message}`)
  }
}
const WS_TICKET_TTL_MS = durationEnv('GATEWAY_WS_TICKET_TTL_MS', 90000, 10000, 10 * 60 * 1000)
const wsTickets = new Map()

// BEGIN EMBEDDED LAN PAIRING
function configuredAdvertisedHosts(value = process.env.DSH_REMOTE_ADVERTISE_HOSTS) {
  const hosts = new Set()
  for (const host of String(value || '').split(/[\s,]+/)) {
    if (!host || host.length > 253 || /^(?:0\.|127\.)|(?:^|\.)localhost$/i.test(host)) continue
    if (!host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) continue
    // Reject malformed IPv4 and short/hex numeric aliases interpreted as loopback by browsers.
    try { if (new URL('http://' + host).hostname === host.toLowerCase()) hosts.add(host.toLowerCase()) } catch {}
  }
  return [...hosts]
}

function lanAdapterKind(name) {
  const key = String(name).normalize('NFKC').trim().toLowerCase()
  // A Hyper-V external switch can be the host's only physical LAN route.
  // Match known host-only switches, even with a vendor prefix or localized alias.
  if (/(?:vethernet|hyper[- ]?v|虚拟以太网|虛擬乙太網)/.test(key) &&
      /default[ -]?switch|(?:默[认認]|預設)交[换換][机機器]|\bwsl\d*\b|\b(?:docker(?:nat)?|nat|internal|private)\b|内部交换机|专用交换机/.test(key)) return 'isolated'
  if (/\bhost[ -]?only\b|仅主机|僅限主機|\bvmnet\d+\b|\bvboxnet\d+\b|(?:^|\s)docker(?:nat|\s+desktop)\b/.test(key)) return 'isolated'
  if (/^(?:docker\d+|docker_gwbridge|br-[a-f0-9]{6,}|virbr\d+(?:-nic)?|veth[a-f0-9]+|lxcbr\d+|lxdbr\d+|podman\d+|cni\d+|flannel\.\d+|kube-ipvs\d+|awdl\d+|llw\d+)$/.test(key)) return 'isolated'
  if (/flclash|clash(?:[ -]?meta)?$|mihomo|sing-box|meta tunnel/.test(key)) return 'proxy'
  if (/^(?:本地连接|區域連線|local area connection)\s*\*\s*\d+$|wi-?fi direct/.test(key)) return 'hotspot'
  if (/radmin vpn/.test(key)) return 'vpn'
  if (/tailscale|zerotier|wireguard|vpn|virtual|vethernet|hyper-v|bluetooth|蓝牙|^(?:utun|tun|tap|wg|zt|ppp)/.test(key)) return 'overlay'
  return /wi-?fi|wlan|无线|airport/.test(key) ? 'wifi' : 'other'
}

// Re-read on every request so DHCP changes and adapter renames take effect.
// Explicit advertisements may name a NAT endpoint absent from local interfaces.
function lanCandidates({ host = '0.0.0.0', advertised = [], choices = new Map(), interfaces = require('node:os').networkInterfaces } = {}) {
  const { isIPv4 } = require('node:net')
  // One checkbox per reachable listener address, even on multihomed bridges.
  const candidates = new Map(), matching = []
  const add = (ip, kind, priority) => {
    if (!candidates.has(ip) || priority < candidates.get(ip).priority) candidates.set(ip, { ip, kind, priority })
  }
  for (const ip of advertised) add(ip.toLowerCase(), 'configured', -1)
  let groups
  try { groups = Object.entries(interfaces()) } catch { groups = [] }
  for (const [name, group] of groups) {
    const adapter = lanAdapterKind(name)
    for (const nic of group || []) {
      const ip = nic?.address
      if (nic?.internal || !['IPv4', 4].includes(nic?.family) || !isIPv4(ip) ||
          /^(?:0|127)\./.test(ip) || Number(ip.split('.')[0]) >= 224 ||
          !['0.0.0.0', '::', ip].includes(host)) continue
      const kind = host === ip ? 'configured' : /^198\.1[89]\./.test(ip) ? 'proxy' :
        adapter === 'isolated' || adapter === 'proxy' ? adapter : ip.startsWith('169.254.') ? 'linkLocal' : adapter
      add(ip, kind, { configured:-1, wifi:0, other:0, overlay:1, hotspot:2, vpn:3, linkLocal:4, isolated:5, proxy:6 }[kind])
      matching.push(nic)
    }
  }
  const sorted = [...candidates.values()].sort((a,b) => a.priority - b.priority)
  const options = sorted.map(({ ip, kind, priority }) => {
    // With no normal LAN, allow a hotspot, VPN or a direct cable as a fallback.
    const recommended = priority <= 1 || priority < 5 && priority === sorted[0].priority
    return { ip, kind, recommended, enabled: choices.get(ip) ?? recommended, custom: choices.has(ip) }
  })
  const addresses = options.filter(o => o.enabled).map(o => o.ip)
  const ignored = new Set(options.filter(o => !o.enabled).map(o => o.ip))
  return { addresses, options, ignored, adapters: matching.filter(nic => !ignored.has(nic.address)) }
}

// AccountTree.normalizedRoutes caps each host record at twelve routes.
function lanTreeUrls(addresses, port, relay) {
  const urls = [...new Set(addresses)].filter(require('node:net').isIPv4).slice(0, relay ? 11 : 12)
    .map(ip => 'http://' + ip + ':' + port)
  if (relay) urls.push(relay)
  return urls
}

function createLanPairing(options) {
  const crypto = require('node:crypto'), dgram = require('node:dgram')
  const clock = options.clock || Date.now
  const instanceId = crypto.randomBytes(16).toString('hex')
  let secret = null, expiresAt = 0, socket = null, timer = null, failures = 0, error = '', revision = 0
  const challenges = new Map(), peers = new Map()
  const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }) }
  const localPeer = address => {
    const ip = String(address || '').replace(/^::ffff:/, '')
    if (ip === '::1' || /^(fc|fd)[0-9a-f]{2}:/i.test(ip) || /^fe[89ab][0-9a-f]:/i.test(ip)) return true
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false
    const bytes = ip.split('.').map(Number)
    if (bytes.length !== 4 || bytes.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
    return bytes[0] === 10 || bytes[0] === 127 || bytes[0] === 192 && bytes[1] === 168
      || bytes[0] === 172 && bytes[1] >= 16 && bytes[1] <= 31 || bytes[0] === 169 && bytes[1] === 254
  }
  const active = () => !!secret && clock() < expiresAt && options.deviceMode()
  const status = () => ({ supported: true, enabled: active() && !!socket, expiresAt: active() ? expiresAt : 0,
    port: Number(options.discoveryPort || 8788), error })
  // An already paired client can find its own host after DHCP changes. This
  // does not enable public discovery, issue a credential or authenticate HTTP.
  let listening = null, routesEnabled = false
  const recent = new Map()
  const canListen = () => !/^(127\.|localhost$|\[?::1\]?$)/i.test(options.host)
  function sameSubnet(ip) {
    if (ip.startsWith('127.')) return options.discoveryHost === '127.0.0.1'
    const bytes = ip.split('.').map(Number)
    try {
      const { adapters } = lanCandidates({ host: options.host, advertised: options.advertised, choices: options.choices, interfaces: options.interfaces })
      return adapters.some(nic => {
        if (!localPeer(nic.address) || !nic.netmask) return false
        const mask = nic.netmask.split('.').map(Number)
        return mask.some(Boolean) && nic.address.split('.').every((octet, i) => ((Number(octet) ^ bytes[i]) & mask[i]) === 0)
      })
    } catch { return false }
  }
  function replyRoute(query, peer, candidate) {
    if (!routesEnabled || typeof query.proof !== 'string' || !/^[a-f0-9]{64}$/.test(query.proof)) return
    const id = options.hostId()
    if (!id) return
    const proof = crypto.createHmac('sha256', id).update('dsh-rediscover-v1\n' + query.nonce).digest()
    if (!crypto.timingSafeEqual(proof, Buffer.from(query.proof, 'hex'))) return
    const now = clock()
    for (const [nonce, item] of recent) {
      if (now - item.at > 60000) recent.delete(nonce)
      else if (item.ip === peer.address && now - item.at < 250) return
    }
    if (recent.has(query.nonce) || recent.size >= 512 || !sameSubnet(peer.address)) return
    recent.set(query.nonce, { ip: peer.address, at: now })
    const reply = Buffer.from(JSON.stringify({ type: 'dsh-remote-route', version: 1, nonce: query.nonce, port: options.port }))
    candidate.send(reply, peer.port, peer.address, () => {})
  }
  function close() {
    revision++
    secret = null; expiresAt = 0; challenges.clear(); peers.clear()
    clearTimeout(timer); timer = null
    if (!routesEnabled && socket) { try { socket.close() } catch {} socket = null }
  }
  function shutdown() {
    routesEnabled = false
    recent.clear()
    close()
  }
  async function listen() {
    if (socket) return
    if (listening) return listening
    // Both hosts must receive the client's subnet broadcast on the fixed
    // discovery port. Each validates its own identity and replies over UDP
    // with its own TCP port. Do not load-balance packets with reusePort.
    const candidate = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    listening = new Promise((resolve, reject) => {
      candidate.once('error', reject)
      candidate.bind(Number(options.discoveryPort || 8788), options.discoveryHost || '0.0.0.0', () => {
        candidate.removeListener('error', reject); resolve()
      })
    }).then(() => {
      if (!routesEnabled && !secret) { candidate.close(); return }
      socket = candidate
      socket.unref?.()
      socket.on('error', () => {
        if (socket !== candidate) return
        shutdown(); error = 'DISCOVERY_SOCKET_FAILED'
      })
      socket.on('message', (message, peer) => {
        if (socket !== candidate || message.length < 256 || message.length > 512 || !localPeer(peer.address) || !peer.port) return
        let query
        try { query = JSON.parse(message.toString('utf8')) } catch { return }
        if (query?.version !== 1 || typeof query.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(query.nonce)) return
        if (query.type === 'dsh-remote-rediscover') return replyRoute(query, peer, candidate)
        if (!active() || query.type !== 'dsh-remote-discover') return
        if (!peer.address.startsWith('127.') && !sameSubnet(peer.address)) return
        const now = clock(), previous = peers.get(peer.address)
        if (previous && now - previous.at < 500) return
        if (peers.size >= 128 && !peers.has(peer.address)) return
        peers.set(peer.address, { at: now, count: previous?.count || 0 })
        const reply = Buffer.from(JSON.stringify({ type: 'dsh-remote-host', version: 1, nonce: query.nonce,
          instanceId, name: String(options.name || 'DSH Remote').slice(0, 40), port: options.port }))
        if (reply.length <= message.length) candidate.send(reply, peer.port, peer.address, () => {})
      })
    }).catch(() => {
      try { candidate.close() } catch {}
      error = 'DISCOVERY_PORT_UNAVAILABLE'
      fail(503, error)
    }).finally(() => { listening = null })
    return listening
  }
  async function enableRoutes() {
    if (!canListen() || !options.hostId?.()) return false
    routesEnabled = true
    await listen()
    return !!socket
  }
  async function open() {
    close(); error = ''
    const openingRevision = revision
    if (!options.deviceMode()) fail(409, 'DEVICE_KEYS_REQUIRED')
    if (!canListen()) fail(409, 'LAN_LISTENER_REQUIRED')
    const code = crypto.randomBytes(10).toString('hex').toUpperCase()
    secret = crypto.createHash('sha256').update(code).digest(); failures = 0
    expiresAt = clock() + 10 * 60 * 1000
    try { await listen() } catch (err) {
      if (revision === openingRevision) close()
      throw err
    }
    if (revision !== openingRevision || !socket) fail(409, 'PAIRING_CLOSED')
    timer = setTimeout(close, 10 * 60 * 1000); timer.unref?.()
    return { ...status(), code: code.match(/.{4}/g).join('-') }
  }
  const proof = (role, transcript) => crypto.createHmac('sha256', secret).update(role + '\n' + transcript).digest('hex')
  function pair(address, input) {
    address = String(address || '').replace(/^::ffff:/, '')
    if (!localPeer(address)) fail(403, 'LAN_ONLY')
    if (!active()) { close(); fail(410, 'PAIRING_CLOSED') }
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'BAD_REQUEST')
    const now = clock()
    for (const [id, challenge] of challenges) if (challenge.expires <= now) challenges.delete(id)
    if (input.step === 'hello') {
      const limit = peers.get(address) || { at: 0, count: 0 }
      if (limit.count >= 12 || challenges.size >= 32 || peers.size >= 128 && !peers.has(address)) fail(429, 'PAIRING_RATE_LIMIT')
      peers.set(address, { ...limit, count: limit.count + 1 })
      if (input.instanceId !== instanceId || !/^[a-f0-9]{32}$/.test(input.nonce || '')
          || typeof input.clientPublic !== 'string' || input.clientPublic.length > 200
          || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.clientPublic)
          || Buffer.from(input.clientPublic, 'base64').toString('base64') !== input.clientPublic) fail(400, 'BAD_REQUEST')
      let clientKey, shared
      const keys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      try {
        clientKey = crypto.createPublicKey({ key: Buffer.from(input.clientPublic, 'base64'), format: 'der', type: 'spki' })
        if (clientKey.asymmetricKeyType !== 'ec' || clientKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') fail(400, 'BAD_KEY')
        shared = crypto.diffieHellman({ privateKey: keys.privateKey, publicKey: clientKey })
      } catch { fail(400, 'BAD_KEY') }
      const serverPublic = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
      const challengeId = crypto.randomBytes(16).toString('hex')
      const transcript = ['dsh-lan-v1', instanceId, challengeId, input.nonce, input.clientPublic, serverPublic].join('\n')
      challenges.set(challengeId, { address, shared, transcript, expires: now + 30000 })
      return { challengeId, serverPublic, serverProof: proof('server', transcript) }
    }
    if (input.step !== 'finish') fail(400, 'BAD_REQUEST')
    const challenge = challenges.get(input.challengeId)
    challenges.delete(input.challengeId) // A challenge can be used only once, including failed attempts.
    if (!challenge || challenge.address !== address || challenge.expires <= now) fail(410, 'CHALLENGE_EXPIRED')
    const expected = proof('client', challenge.transcript), supplied = String(input.proof || '')
    if (!/^[a-f0-9]{64}$/.test(supplied) || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      failures++; if (failures >= 10) close()
      fail(401, 'PAIRING_CODE_INVALID')
    }
    const entry = options.issueDevice()
    if (!entry) fail(503, 'DEVICE_KEY_WRITE_FAILED')
    const key = crypto.createHmac('sha256', secret).update('key\n' + challenge.transcript + '\n').update(challenge.shared).digest()
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(challenge.transcript))
    const hostId = options.hostId?.() || undefined
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ token: entry.token, deviceId: entry.id, hostId })), cipher.final()])
    const result = { iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') }
    close() // Successful pairing closes discovery and the one-time code.
    return result
  }
  return { open, close, status, pair, localPeer, enableRoutes, shutdown }
}

const parseManualOrigin = (() => {
const net = require('node:net');
const MAX_REDIRECTS = 10;
const REQUIRED_PROXY_CAPABILITIES = Object.freeze([
  'http-request', 'websocket', 'upload', 'download', 'long-lived-connection', 'cross-origin', 'streaming', 'server-sent-events',
]);
const DEFAULT_PROFILE = 'default';
const TLS_TYPES = Object.freeze(['dns', 'ip']); const PROTECTIONS = Object.freeze(['plain-https', 'e2ee', 'none', 'unknown']);
class EntryError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'EntryError'; this.code = code; this.status = status; }
}
function fail(code, message, status = 400) { throw new EntryError(code, message, status); }
// IPv4 ranges: [base, prefixBits, kind]. Documentation ranges are only usable with the explicit test flag.
const V4_RANGES = [
  ['0.0.0.0', 8, 'reserved'], ['10.0.0.0', 8, 'private'], ['100.64.0.0', 10, 'shared'], ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local'], ['172.16.0.0', 12, 'private'], ['192.0.0.0', 24, 'reserved'], ['192.0.2.0', 24, 'documentation'],
  ['192.88.99.0', 24, 'reserved'], ['192.168.0.0', 16, 'private'], ['198.18.0.0', 15, 'reserved'], ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'], ['224.0.0.0', 4, 'multicast'], ['240.0.0.0', 4, 'reserved'],
];
function ipv4ToInt(ip) { return ip.split('.').reduce((acc, part) => ((acc * 256) + Number(part)) >>> 0, 0); }
function checkV4(ip, allowDocs) {
  const value = ipv4ToInt(ip);
  for (const [base, bits, kind] of V4_RANGES) {
    const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
    if (((value & mask) >>> 0) === ((ipv4ToInt(base) & mask) >>> 0)) {
      if (kind === 'documentation' && allowDocs) return;
      fail(kind === 'documentation' ? 'documentation-address' : 'blocked-address', `IPv4 address ${ip} is not a public unicast address (${kind})`);
    }
  }
}
function ipv6Bytes(addr) {
  const parts = addr.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':').map((h) => parseInt(h, 16)) : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':').map((h) => parseInt(h, 16)) : [];
  const fill = 8 - head.length - tail.length;
  if ((parts.length === 1 && fill !== 0) || fill < 0) return null;
  const groups = [...head, ...new Array(fill).fill(0), ...tail];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  const bytes = [];
  for (const g of groups) bytes.push((g >> 8) & 0xff, g & 0xff);
  return bytes;
}
function checkV6(bytes, allowDocs) {
  const zero = (from, to) => bytes.slice(from, to).every((b) => b === 0);
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) fail('blocked-address', 'IPv4-mapped IPv6 addresses are not allowed');
  if (zero(0, 8) && bytes[8] === 0xff && bytes[9] === 0xff) fail('blocked-address', 'IPv4-translated IPv6 addresses are not allowed');
  if (zero(0, 12)) fail('blocked-address', 'unspecified, loopback and IPv4-compatible IPv6 addresses are not allowed');
  const doc = (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8)
    || (bytes[0] === 0x3f && bytes[1] === 0xff && (bytes[2] & 0xf0) === 0);
  if (doc) { if (allowDocs) return; fail('documentation-address', 'IPv6 documentation address is not a public unicast address'); }
  if ((bytes[0] & 0xfe) === 0xfc) fail('blocked-address', 'IPv6 unique-local addresses are not allowed');
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) fail('blocked-address', 'IPv6 link-local addresses are not allowed');
  if (bytes[0] === 0xff) fail('blocked-address', 'IPv6 multicast addresses are not allowed');
}
function normalizeHost(raw, allowDocs) {
  const host = raw.toLowerCase();
  if (net.isIPv4(host)) { checkV4(host, allowDocs); return { hostKind: 'ipv4', hostname: host, tlsIdentity: { type: 'ip', value: host } }; }
  if (/^[0-9.]+$/.test(host)) fail('invalid-host', 'host looks like a non-canonical IPv4 address');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) fail('blocked-host', 'local host names are not allowed');
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((label) => /^(0x[0-9a-f]+|[0-9]+)$/i.test(label))) fail('invalid-host', 'host must be a DNS name or canonical IP literal');
  if (host.length > 253 || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) fail('invalid-host', 'invalid DNS host name');
  return { hostKind: 'dns', hostname: host, tlsIdentity: { type: 'dns', value: host } };
}
function normalizePath(rawPath) {
  if (rawPath.includes('//')) fail('unsafe-path', 'duplicate slashes are not allowed');
  if (rawPath.includes('%')) fail('unsafe-path', 'percent-encoded characters are not allowed in the path');
  if (rawPath === '/') return '/';
  const body = rawPath.endsWith('/') ? rawPath.slice(1, -1) : rawPath.slice(1);
  const segments = body.split('/');
  if (body === '' || segments.some((segment) => segment === '')) fail('unsafe-path', 'empty path segments are not allowed');
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !/^[A-Za-z0-9._~-]+$/.test(segment)) fail('unsafe-path', 'dot segments or unsafe path characters are not allowed');
  }
  return `/${segments.join('/')}/`;
}
function parsePort(text) {
  if (text === undefined) return 443;
  if (!/^[1-9][0-9]{0,4}$/.test(text)) fail('invalid-port', 'port must be a canonical integer between 1 and 65535');
  const port = Number(text);
  if (port > 65535) fail('invalid-port', 'port must be between 1 and 65535');
  return port;
}
function parsePublicEntry(input, options = {}) {
  if (typeof input !== 'string' || input.length === 0) fail('invalid-input', 'entry must be a non-empty string');
  if (/[\s\u0000-\u001f\u007f]/.test(input)) fail('invalid-input', 'whitespace and control characters are not allowed');
  if (input.includes('\\')) fail('backslash-not-allowed', 'backslashes are not allowed');
  if (input.includes('?')) fail('query-not-allowed', 'query strings are not allowed');
  if (input.includes('#')) fail('fragment-not-allowed', 'fragments are not allowed');
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(input);
  if (!scheme) fail('invalid-input', 'an absolute https URL is required');
  if (scheme[1].toLowerCase() !== 'https') fail('unsupported-scheme', 'only https URLs are allowed');
  const rest = input.slice(scheme[0].length);
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const rawPath = slash === -1 ? '/' : rest.slice(slash);
  if (authority === '') fail('invalid-host', 'host is required');
  if (authority.includes('@')) fail('userinfo-not-allowed', 'userinfo is not allowed');
  if (authority.includes('%')) fail('invalid-host', 'percent-encoding is not allowed in the host');
  let hostnameRaw; let portText; let bracketed = false;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end === -1) fail('invalid-host', 'unterminated IPv6 literal');
    hostnameRaw = authority.slice(1, end); const after = authority.slice(end + 1);
    if (after !== '' && !after.startsWith(':')) fail('invalid-host', 'unexpected characters after IPv6 literal');
    portText = after === '' ? undefined : after.slice(1); if (!net.isIPv6(hostnameRaw)) fail('invalid-host', 'invalid IPv6 literal');
    bracketed = true;
  } else {
    const parts = authority.split(':');
    if (parts.length > 2) fail('invalid-host', 'IPv6 literals must be enclosed in brackets');
    hostnameRaw = parts[0]; portText = parts.length === 2 ? parts[1] : undefined;
    if (hostnameRaw === '') fail('invalid-host', 'host is required');
  }
  if (portText === '') fail('invalid-port', 'port must not be empty');
  const port = parsePort(portText);
  const allowDocs = options && options.allowDocumentationAddresses === true;
  let hostKind; let hostname; let tlsIdentity;
  if (bracketed) {
    hostname = new URL(`https://[${hostnameRaw}]/`).hostname.slice(1, -1); const bytes = ipv6Bytes(hostname);
    if (!bytes) fail('invalid-host', 'invalid IPv6 literal');
    checkV6(bytes, allowDocs); hostKind = 'ipv6'; tlsIdentity = { type: 'ip', value: hostname };
  } else {
    ({ hostKind, hostname, tlsIdentity } = normalizeHost(hostnameRaw, allowDocs));
  }
  const pathPrefix = normalizePath(rawPath);
  const host = hostKind === 'ipv6' ? `[${hostname}]${port === 443 ? '' : `:${port}`}` : `${hostname}${port === 443 ? '' : `:${port}`}`;
  const origin = `https://${host}`;
  const displayHost = hostKind === 'ipv6' ? `[${hostname}]` : hostname;
  return {
    url: origin + pathPrefix, origin, protocol: 'https:', hostname, host, port, isDefaultPort: port === 443, pathPrefix, hostKind,
    tlsIdentity, tlsServerName: hostKind === 'dns' ? hostname : null, displayHost,
  };
}
return parsePublicEntry
})()
// END EMBEDDED LAN PAIRING

function newAccessToken() {
  return crypto.randomBytes(24).toString('base64url')
}

function safeTokenEqual(left, right) {
  const a = Buffer.from(String(left || ''))
  const b = Buffer.from(String(right || ''))
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b)
}

function normalizeDeviceKey(value) {
  if (!value || typeof value !== 'object') return null
  const id = String(value.id || '').replace(/[^A-Za-z0-9._~-]/g, '').slice(0, 96)
  const accessToken = String(value.token || '').trim()
  if (!id || accessToken.length < 16 || accessToken.length > 256) return null
  return {
    id,
    note: String(value.note || '').trim().slice(0, 40),
    hostStateReadOnly: value.hostStateReadOnly === true,
    expiresAt: value.expiresAt == null ? 0 : Number.isSafeInteger(value.expiresAt) ? value.expiresAt : -1,
    token: accessToken,
    createdAt: Number(value.createdAt) || Date.now(),
    updatedAt: Number(value.updatedAt) || Number(value.createdAt) || Date.now(),
    lastUsedAt: Number(value.lastUsedAt) || 0,
    lastIp: String(value.lastIp || '').slice(0, 128),
    lastKind: String(value.lastKind || '').slice(0, 24),
  }
}

function loadDeviceKeys() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DEVICE_KEYS_FILE, 'utf8'))
    return {
      enabled: parsed?.enabled === true,
      keys: Array.isArray(parsed?.keys) ? parsed.keys.map(normalizeDeviceKey).filter(Boolean).slice(0, 100) : [],
    }
  } catch {
    return { enabled: false, keys: [] }
  }
}

const deviceKeyState = loadDeviceKeys()
let deviceKeysSaveTimer = null

const HARMONY_PUSH_LEASE_MS = 7 * 24 * 60 * 60 * 1000
const HARMONY_PUSH_AUDIENCE = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token'
const HARMONY_PUSH_TOKEN = /^[A-Za-z0-9._~+/=-]{1,512}$/

function loadHarmonyPushConfig() {
  if (!HARMONY_PUSH_CONFIG) return null
  try {
    const stat = fs.statSync(HARMONY_PUSH_CONFIG)
    if (!stat.isFile() || stat.size > 32768 || (process.platform !== 'win32' && stat.mode & 0o077)) throw new Error()
    const { projectId, key_id: keyId, sub_account: issuer, private_key: privateKey, category, testMessage } =
      JSON.parse(fs.readFileSync(HARMONY_PUSH_CONFIG, 'utf8'))
    if (typeof projectId !== 'string' || !/^\d{8,64}$/.test(projectId) ||
        typeof keyId !== 'string' || !/^[\w.-]{1,128}$/.test(keyId) ||
        typeof issuer !== 'string' || !/^[\w.@-]{1,256}$/.test(issuer) ||
        typeof privateKey !== 'string' ||
        typeof category !== 'string' || !/^[A-Z_]{1,32}$/.test(category)) throw new Error()
    const key = crypto.createPrivateKey(privateKey.startsWith('-----BEGIN') ? privateKey.replace(/\\n/g, '\n') :
      { key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' })
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails?.modulusLength < 2048) throw new Error()
    return { projectId, keyId, issuer, key, category, testMessage: testMessage === true }
  } catch {
    console.warn('[harmony-push] configuration rejected')
    return null
  }
}

const harmonyPushConfig = loadHarmonyPushConfig()
let harmonyPushJwt

function harmonyPushCredential(device) {
  return crypto.createHash('sha256').update('dsh-harmony-push-registration\0').update(device.token).digest('hex')
}

function liveHarmonyPushDevice(id, tag) {
  return deviceKeyState.enabled && deviceKeyState.keys.find(row => row.id === id && deviceKeyLive(row) && harmonyPushCredential(row) === tag)
}

function loadHarmonyPushRegistry() {
  if (!harmonyPushConfig) return new Map()
  try {
    if (fs.statSync(HARMONY_PUSH_REGISTRY).size > 128 * 1024) return new Map()
    const data = JSON.parse(fs.readFileSync(HARMONY_PUSH_REGISTRY, 'utf8'))
    if (data?.projectId !== harmonyPushConfig.projectId || !Array.isArray(data.devices)) return new Map()
    return new Map(data.devices.slice(0, 100).filter(row => row && typeof row.id === 'string' &&
      typeof row.token === 'string' && HARMONY_PUSH_TOKEN.test(row.token) && Number.isSafeInteger(row.expiresAt) &&
      row.expiresAt > Date.now() && liveHarmonyPushDevice(row.id, row.tag)).map(row => [row.id, row]))
  } catch {
    return new Map()
  }
}

let harmonyPushRegistrations = loadHarmonyPushRegistry()

function writeHarmonyPushRegistry(registrations) {
  const temporary = path.join(HARMONY_PUSH_DIR, crypto.randomUUID() + '.tmp')
  try {
    fs.mkdirSync(HARMONY_PUSH_DIR, { recursive: true, mode: 0o700 })
    fs.writeFileSync(temporary, JSON.stringify({ projectId: harmonyPushConfig.projectId,
      devices: [...registrations.values()] }) + '\n', { mode: 0o600, flag: 'wx' })
    try {
      fs.renameSync(temporary, HARMONY_PUSH_REGISTRY)
    } finally {
      try { fs.unlinkSync(temporary) } catch {}
    }
    return true
  } catch {
    return false
  }
}

function activeHarmonyPushRegistration(id, now = Date.now()) {
  const row = harmonyPushRegistrations.get(id)
  return row?.expiresAt > now && liveHarmonyPushDevice(id, row.tag) ? row : undefined
}

function replaceHarmonyPushRegistry(next) {
  const previous = harmonyPushRegistrations
  harmonyPushRegistrations = next
  for (const row of previous.values()) {
    if (next.get(row.id) !== row) cancelHarmonyPush(row)
  }
}

function pruneHarmonyPushRegistrations() {
  if (!harmonyPushRegistrations.size) return
  const next = new Map([...harmonyPushRegistrations].filter(([id]) => activeHarmonyPushRegistration(id)))
  if (next.size === harmonyPushRegistrations.size) return
  // Revocation/rotation/disable already took effect: clear the invalid rows and
  // cancel their work immediately, even if persisting the cleanup later fails.
  replaceHarmonyPushRegistry(next)
  if (!writeHarmonyPushRegistry(next)) {
    console.warn('[harmony-push] could not persist registry cleanup')
  }
}

async function serveHarmonyPush(req, res, url) {
  cors(res)
  res.setHeader('access-control-allow-methods', 'GET, PUT, DELETE, OPTIONS')
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (req.headers.origin && !res.getHeader('access-control-allow-origin')) return reply(403, { error: 'ORIGIN_DENIED' })
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
  if (!/^Bearer\s+\S+$/i.test(req.headers.authorization || '') || !authorized(req, url)) {
    return reply(401, { error: 'UNAUTHORIZED' })
  }
  if (!['GET', 'PUT', 'DELETE'].includes(req.method)) return reply(405, { error: 'METHOD_NOT_ALLOWED' })
  const auth = req.dshRemoteAuth
  const configured = !!harmonyPushConfig && auth.type === 'device'
  const row = configured ? activeHarmonyPushRegistration(auth.id) : undefined
  if (req.method === 'GET') return reply(200, { configured, expiresAt: row?.expiresAt || 0,
    ...(auth.type === 'tree' ? { unavailableReason: 'independent-device-grant-required' } : {}) })
  if (!configured) return reply(409, { error: 'PUSH_UNAVAILABLE' })
  const previousExpiry = row?.expiresAt
  const before = deviceKeyState.keys.find(device => device.id === auth.id)
  const tag = before && harmonyPushCredential(before)
  if (!tag) return reply(401, { error: 'UNAUTHORIZED' })
  let token
  let renewFrom
  if (req.method === 'PUT') {
    try {
      const input = JSON.parse(await readBody(req, 2048))
      if (typeof input?.token !== 'string' || !HARMONY_PUSH_TOKEN.test(input.token)) throw new Error()
      token = input.token
      renewFrom = input.renewFrom
      if (renewFrom !== undefined && (!Number.isSafeInteger(renewFrom) || renewFrom <= 0)) throw new Error()
    } catch {
      return reply(400, { error: 'INVALID_PUSH_TOKEN' })
    }
  }
  if (!liveHarmonyPushDevice(auth.id, tag)) return reply(401, { error: 'UNAUTHORIZED' })
  const current = activeHarmonyPushRegistration(auth.id)
  if (renewFrom !== undefined && renewFrom !== current?.expiresAt) {
    return reply(200, { configured, expiresAt: current?.expiresAt || 0 })
  }
  if (token && (row !== current || previousExpiry !== current?.expiresAt)) {
    return reply(409, { error: 'PUSH_REGISTRATION_CHANGED' })
  }
  const next = new Map([...harmonyPushRegistrations].filter(([id]) => activeHarmonyPushRegistration(id)))
  const expiresAt = token ? Date.now() + HARMONY_PUSH_LEASE_MS : 0
  if (token) next.set(auth.id, { id: auth.id, tag, token, expiresAt })
  else next.delete(auth.id)
  if (!writeHarmonyPushRegistry(next)) return reply(503, { error: 'PUSH_REGISTRY_UNAVAILABLE' })
  // A lease extension keeps the identity held by queued sends. A new token or
  // a registration made after removal must use a new identity.
  if (current && current.token === token) {
    current.expiresAt = expiresAt
    next.set(auth.id, current)
  }
  // One write also drops unrelated expired rows: cancel every superseded row,
  // not only the requesting device. Only durable replacements reach this point.
  replaceHarmonyPushRegistry(next)
  return reply(200, { configured, expiresAt })
}

function harmonyPushBearer(now = Math.floor(Date.now() / 1000)) {
  if (harmonyPushJwt?.iat <= now && harmonyPushJwt.exp > now + 60) return harmonyPushJwt.jwt
  const { keyId, issuer, key } = harmonyPushConfig
  const exp = now + 3600
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = encode({ alg: 'PS256', kid: keyId, typ: 'JWT' }) + '.' +
    encode({ aud: HARMONY_PUSH_AUDIENCE, iss: issuer, iat: now, exp })
  const signature = crypto.sign('sha256', Buffer.from(input), { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 })
  const jwt = input + '.' + signature.toString('base64url')
  harmonyPushJwt = { iat: now, exp, jwt }
  return jwt
}

const harmonyPushTasks = []
const harmonyPushInFlight = new Set()

function cancelHarmonyPush(row) {
  if (!row) return
  for (let i = harmonyPushTasks.length - 1; i >= 0; i--) {
    if (harmonyPushTasks[i].row === row) harmonyPushTasks.splice(i, 1)
  }
  for (const entry of harmonyPushInFlight) if (entry.row === row) entry.controller.abort()
}

function offerHarmonyPush(kind, full) {
  if (!harmonyPushConfig || !harmonyPushRegistrations.size || kind !== 'mux') return
  const { payload, rpcId } = full
  if (payload?.replay === true || full.replay === true || typeof rpcId !== 'string' || !rpcId || rpcId.length > 256 ||
      typeof payload?.sessionId !== 'string' || !payload.sessionId || payload.sessionId.length > 256) return
  const approval = payload.type === 'approval/requested' && typeof payload.approvalId === 'string' && !!payload.approvalId &&
    payload.approvalId.length <= 256
  const question = payload.type === 'question/requested' && Array.isArray(payload.questions) &&
    payload.questions.some(item => typeof item?.id === 'string' && item.id && typeof item.question === 'string')
  if (!approval && !question) return
  const key = approval ? 'approval:' + payload.approvalId : 'question:' + rpcId
  if (collectorReplay.mux.has(key)) return
  const identity = JSON.stringify([payload.sessionId, key, rpcId])
  const deadline = Date.now() + 30_000
  for (const id of harmonyPushRegistrations.keys()) {
    if (harmonyPushTasks.length >= 100) break
    const row = activeHarmonyPushRegistration(id)
    if (row) harmonyPushTasks.push({ row, identity, key, approval, deadline })
  }
  // Wait for the collector to record the pending request before checking that it still exists.
  queueMicrotask(drainHarmonyPush)
}

function drainHarmonyPush() {
  while (harmonyPushInFlight.size < 4 && harmonyPushTasks.length) {
    const job = harmonyPushTasks.shift()
    if (job.deadline <= Date.now() || activeHarmonyPushRegistration(job.row.id) !== job.row ||
        !collectorReplay.mux.has(job.key)) continue
    const entry = { row: job.row, controller: new AbortController() }
    harmonyPushInFlight.add(entry)
    void sendHarmonyPush(job, entry.controller).finally(() => {
      harmonyPushInFlight.delete(entry)
      drainHarmonyPush()
    })
  }
}

async function sendHarmonyPush({ row, identity, approval }, controller) {
  // A superseded registration aborts this controller so stale sends neither
  // occupy the four delivery slots nor reach a replaced device token.
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 8000)
  timeout.unref?.()
  try {
    const device = liveHarmonyPushDevice(row.id, row.tag)
    if (!device) return
    const appMessageId = crypto.createHash('sha256').update(JSON.stringify([device.token, identity])).digest('hex')
    const { projectId, category, testMessage } = harmonyPushConfig
    const notification = {
      title: approval ? 'DSH Remote 有待审批请求' : 'DSH Remote 有待回答请求',
      body: '打开 DSH Remote 查看待处理请求。',
      clickAction: { actionType: 0 },
      foregroundShow: false,
      appMessageId,
      category
    }
    const response = await fetch('https://push-api.cloud.huawei.com/v3/' + projectId + '/messages:send', {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { authorization: 'Bearer ' + harmonyPushBearer(), 'content-type': 'application/json', 'push-type': '0' },
      body: JSON.stringify({ payload: { notification }, target: { token: [row.token] }, pushOptions: { ttl: 120, testMessage } })
    })
    const data = JSON.parse(await readResponseText(response, 16384))
    if (!response.ok || data.code !== '80000000') {
      const code = /^\d{8}$/.test(data.code) ? data.code : response.status
      console.warn('[harmony-push] delivery rejected: ' + code)
    }
  } catch {
    // Expected cancellation is silent; timeouts and provider failures stay visible.
    if (timedOut || !controller.signal.aborted) console.warn('[harmony-push] delivery unavailable')
  } finally {
    clearTimeout(timeout)
  }
}

function saveDeviceKeys() {
  try {
    fs.mkdirSync(path.dirname(DEVICE_KEYS_FILE), { recursive: true })
    fs.writeFileSync(DEVICE_KEYS_FILE, JSON.stringify({ version: 1, ...deviceKeyState }, null, 2) + '\n', { mode: 0o600 })
    try { fs.chmodSync(DEVICE_KEYS_FILE, 0o600) } catch {}
    return true
  } catch (err) {
    console.warn('[device-keys] 保存失败: ' + (err?.message || err))
    return false
  }
}

function scheduleDeviceKeysSave() {
  if (deviceKeysSaveTimer) return
  deviceKeysSaveTimer = setTimeout(() => {
    deviceKeysSaveTimer = null
    saveDeviceKeys()
  }, 500)
  deviceKeysSaveTimer.unref?.()
}

// Reserve a token in memory while the desktop is displaying a QR. Merely
// opening the panel or redrawing it must not create permanent device keys.
const pairingReservations = new Map()
function pendingPairKeys() {
  const now = Date.now()
  for (const [session, entry] of pairingReservations) {
    if (entry.until <= now || !deviceKeyState.enabled) pairingReservations.delete(session)
  }
  return [...pairingReservations.values()]
}
function claimPairKey(token) {
  if (!token || !pairingReservations.size || deviceKeyState.keys.length >= 100) return null
  const entry = pendingPairKeys().find(item => safeTokenEqual(token, item.token))
  if (!entry) return null
  const record = createDeviceKey('新手机', false, entry)
  if (record) pairingReservations.delete(entry.session)
  return record
}

function createDeviceKey(note = '', hostStateReadOnly = false, reserved = null, days = 0) {
  const now = Date.now()
  const record = {
    id: reserved?.id || crypto.randomUUID?.() || crypto.randomBytes(16).toString('hex'),
    note: String(note || '').trim().slice(0, 40) || '新设备',
    hostStateReadOnly,
    expiresAt: days ? now + days * 86400000 : 0,
    token: reserved?.token || newAccessToken(),
    createdAt: now,
    updatedAt: now,
    lastUsedAt: 0,
    lastIp: '',
    lastKind: '',
  }
  deviceKeyState.keys.push(record)
  if (!saveDeviceKeys()) {
    deviceKeyState.keys.pop()
    return null
  }
  return record
}

function deviceKeyViews() {
  return deviceKeyState.keys.map(record => ({ ...record }))
}

const lanPairing = createLanPairing({
  host: HOST, port: PORT, name: os.hostname(), hostId: pairingHostIdentity,
  advertised: ADVERTISED_HOSTS, choices: lanChoices,
  discoveryPort: Number(process.env.DSH_REMOTE_DISCOVERY_PORT) || 8788,
  deviceMode: () => deviceKeyState.enabled,
  issueDevice: () => deviceKeyState.enabled && deviceKeyState.keys.length < 100 ? createDeviceKey('局域网配对设备') : null,
})

async function serveLanPair(req, res) {
  cors(res)
  const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
  if (req.headers.origin && !res.getHeader('access-control-allow-origin')) return reply(403, { error: 'ORIGIN_DENIED' })
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  if (req.method !== 'POST') return reply(405, { error: 'POST_REQUIRED' })
  if (!lanPairing.localPeer(req.socket.remoteAddress)) return reply(403, { error: 'LAN_ONLY' })
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return reply(415, { error: 'JSON_REQUIRED' })
  try {
    const body = await readBody(req, 2048)
    let input
    try { input = JSON.parse(body) } catch { return reply(400, { error: 'BAD_REQUEST' }) }
    return reply(200, lanPairing.pair(req.socket.remoteAddress, input))
  } catch (err) { return reply(err.status || 400, { error: err.code || 'PAIRING_FAILED' }) }
}

function deviceKeyLive(record) {
  return record.expiresAt === 0 || record.expiresAt > Date.now()
}
function findDeviceKeyByToken(value) {
  return deviceKeyState.keys.find(record => deviceKeyLive(record) && safeTokenEqual(value, record.token)) || null
}

function authKind(req) {
  const marked = String(req.headers['x-dsh-remote-client'] || '')
  return marked === 'app' || marked === 'web' || marked === 'admin' ? marked : kindOf(req)
}

function rememberDeviceKeyUse(record, req) {
  if (!record) return
  const now = Date.now()
  const nextIp = ipOf(req)
  const nextKind = authKind(req)
  const needsSave = now - record.lastUsedAt > 30_000 || record.lastIp !== nextIp || record.lastKind !== nextKind
  record.lastUsedAt = now
  record.lastIp = nextIp
  record.lastKind = nextKind
  if (needsSave) scheduleDeviceKeysSave()
}

/** 一键轮换令牌: 写回 TOKEN_FILE 并立即生效(旧令牌/旧连接全部失效)。 */
function rotateToken() {
  if (TOKEN_FROM_ENV) return { error: 'token-from-env', detail: '令牌来自 TOKEN 环境变量, 请修改环境变量后重启' }
  const next = newAccessToken()
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true })
    fs.writeFileSync(TOKEN_FILE, next + '\n', { mode: 0o600 })
  } catch (err) {
    return { error: 'write-failed', detail: err.message }
  }
  TOKEN = next
  lanPairing.close()
  revokeTickets('shared')
  revokeTickets('admin')
  pruneWebSessions()
  return { ok: true, token: next }
}

function tokenOf(req, url) {
  if (req.webSession) return webCredential(req.webSession)
  const auth = req.headers.authorization || ''
  const m = /^Bearer\s+(.+)$/i.exec(auth)
  if (m) return m[1]
  return req.socket.encrypted || req.headers['sec-fetch-site'] || req.headers.origin ? null : url.searchParams.get('token')
}

function authorized(req, url, options = {}) {
  const presented = tokenOf(req, url)
  if (req.quickTunnel) {
    if (req.quickTunnel !== quickTunnel.current) return false
    if (safeTokenEqual(presented, req.quickTunnel.token)) {
      req.dshRemoteAuth = { type: 'quick', id: req.quickTunnel.id }
      req.quickTunnel.reached = true
      return true
    }
  } else if (!deviceKeyState.enabled && safeTokenEqual(presented, TOKEN)) {
    req.dshRemoteAuth = { type: 'shared', id: 'shared' }
    return true
  }
  if (!req.quickTunnel && deviceKeyState.enabled) {
    const record = findDeviceKeyByToken(presented) || claimPairKey(presented)
    if (record) {
      req.dshRemoteAuth = { type: 'device', id: record.id, hostStateReadOnly: record.hostStateReadOnly }
      rememberDeviceKeyUse(record, req)
      return true
    }
  }
  if (!req.quickTunnel && !req.webSession && req.headers.authorization && presented?.startsWith('dt1_')) {
    const id = accountTree.authorize(presented)
    if (id) { req.dshRemoteAuth = {type:'tree',id}; return true }
  }
  if (options.consumeTicket) {
    const ticket = url.searchParams.get('ticket')
    const record = ticket && wsTickets.get(ticket)
    if (record && (record.auth?.type === 'quick' ? record.auth.id !== req.quickTunnel?.id : req.quickTunnel)) return false
    if (record && record.expiresAt > Date.now()) {
      if (record.auth?.type === 'device' && !deviceKeyState.keys.some(item => item.id === record.auth.id && deviceKeyLive(item))) return false
      if (record.auth?.type === 'tree' && !accountTree.active(record.auth.id)) return false
      if (record.webKey) {
        const row = webSession(req)
        if (!row || record.webKey !== row.key || !sameWebOrigin(req, true)) return false
        req.webSession = row
      }
      req.dshRemoteAuth = record.auth || { type: 'shared', id: 'shared' }
      record.uses--
      if (record.uses <= 0) wsTickets.delete(ticket)
      return true
    }
    if (ticket) wsTickets.delete(ticket)
  }
  return false
}

function adminAuthorized(req, url) {
  if (req.webSession && !req.webSession.admin) return false
  if (req.quickTunnel) return false
  const ok = safeTokenEqual(tokenOf(req, url), TOKEN)
  if (ok) req.dshRemoteAuth = { type: 'admin', id: 'admin' }
  return ok
}

function controlAuthorized(req, url) {
  return adminAuthorized(req, url) || authorized(req, url)
}

function issueWsTicket(auth, webKey) {
  const now = Date.now()
  for (const [ticket, record] of wsTickets) {
    if (record.expiresAt <= now) wsTickets.delete(ticket)
  }
  const ticket = crypto.randomBytes(24).toString('base64url')
  wsTickets.set(ticket, { expiresAt: now + WS_TICKET_TTL_MS, uses: 4, webKey, auth: auth || { type: 'shared', id: 'shared' } })
  return { ticket, expiresAt: now + WS_TICKET_TTL_MS }
}

// ---------- 设备监控 ----------
const devices = new Map()   // ip[|clientId] -> device
const legacyDeviceAliases = new Map() // ip -> { clientId, ua, expiresAt }
// 设备 TTL 是“记录保留时间”，和下方 online 判断的 60s 活跃窗口是两回事：
// online 只看最近 60s 是否有请求；TTL 用于防止长期运行的网关内存/响应无限膨胀。
const DEVICE_TTL_MS = 24 * 60 * 60 * 1000
let totalRequests = 0
let authFailures = 0
const runtimeState = {
  uncaughtExceptions: 0,
  unhandledRejections: 0,
  lastErrorAt: 0,
  lastError: '',
  recovery: {enabled:AUTO_RESTART,supervised:process.env.DSH_REMOTE_SUPERVISED==='1',supervisorPid:Number(process.env.DSH_REMOTE_SUPERVISOR_PID)||0},
}

function pruneDevices(now = Date.now()) {
  for (const [ip, d] of devices) {
    if (!d.sockets.size && now - d.lastSeen > DEVICE_TTL_MS) devices.delete(ip)
  }
  for (const [ip, alias] of legacyDeviceAliases) {
    if (!alias || alias.expiresAt <= now) legacyDeviceAliases.delete(ip)
  }
}

function loadNotes() {
  try { return JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8')) } catch { return {} }
}
function saveNotes(notes) {
  try {
    fs.mkdirSync(path.dirname(NOTES_FILE), { recursive: true })
    fs.writeFileSync(NOTES_FILE, JSON.stringify(notes, null, 2))
  } catch {}
}
const deviceNotes = loadNotes()

function ipOf(req) {
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || 'unknown'
}

function kindOf(req) {
  const marked = req.headers['x-dsh-remote-client']
  if (marked === 'app') return 'app'
  if (marked === 'web') return 'web'
  if (marked === 'admin') return 'admin'
  const ua = String(req.headers['user-agent'] || '')
  if (/DSHRemoteApp/i.test(ua)) return 'app'
  return 'browser'
}

function mergeDeviceRecords(target, legacy) {
  if (!target || !legacy || target === legacy) return
  target.firstSeen = Math.min(target.firstSeen || Date.now(), legacy.firstSeen || Date.now())
  target.lastSeen = Math.max(target.lastSeen || 0, legacy.lastSeen || 0)
  target.requests += legacy.requests || 0
  target.authFailures += legacy.authFailures || 0
  target.credentialId ||= legacy.credentialId || ''
  target.model ||= legacy.model || ''
  if (!target.ua || (legacy.ua && legacy.ua.length > target.ua.length)) target.ua = legacy.ua
  for (const channel of new Set([...Object.keys(legacy.channelCounts || {}), ...Object.keys(target.channelCounts || {})])) {
    target.channelCounts[channel] = (target.channelCounts[channel] || 0) + (legacy.channelCounts?.[channel] || 0)
    target.channels[channel] = !!(target.channelCounts[channel] || target.channels[channel] || legacy.channels?.[channel])
  }
  for (const socket of legacy.sockets || []) {
    target.sockets.add(socket)
    socket.once('close', () => target.sockets.delete(socket))
  }
  legacy.mergedInto = target
}

function legacyDeviceFor(ip, clientId, req, ownerKey) {
  if (!clientId) return null
  const legacy = devices.get(ownerKey)
  if (!legacy || legacy.clientId) return null
  const requestUa = String(req.headers['user-agent'] || '')
  const sameUa = requestUa && legacy.ua && requestUa === legacy.ua
  const legacyBackgroundPoll = /^Dalvik\/2\.1\.0/i.test(legacy.ua || '') && req.headers['x-dsh-remote-client'] === 'app'
  if (!sameUa && !legacyBackgroundPoll) return null
  return legacy
}

function knownDeviceForLegacy(ip, req, ownerKey) {
  const requestUa = String(req.headers['user-agent'] || '')
  if (!requestUa) return null
  const candidates = [...devices.values()].filter(d => {
    if (d.ip !== ip || !d.clientId || d.ownerKey !== ownerKey) return false
    return (d.ua && d.ua === requestUa) || (d.kind === 'app' && /^Dalvik\/2\.1\.0/i.test(requestUa))
  })
  return candidates.length === 1 ? candidates[0] : null
}

function touchDevice(req, extra = {}) {
  pruneDevices()
  const ip = ipOf(req)
  // A client id describes an installation. Never let it transfer a live
  // socket, the credential id, or the legacy alias to a different grant.
  const auth = extra.failedAuth ? null : req.dshRemoteAuth
  // Some control endpoints also accept the master token. Attribute ordinary
  // shared-mode requests consistently without changing their permissions.
  const shared = auth?.type === 'admin' && !deviceKeyState.enabled && !req.webSession?.admin &&
    ['app','web'].includes(req.headers['x-dsh-remote-client']) && !req.url?.startsWith('/admin/')
  const authType = shared ? 'shared' : auth?.type || 'anonymous'
  const ownerKey = ip + '|' + authType + '|' + operationHash(shared ? 'shared' : String(auth?.id || '')).slice(0, 24)
  const headerClientId = req.headers['x-dsh-remote-client-id']
  let clientId = String(extra.clientId || headerClientId || '').replace(/[^A-Za-z0-9._~-]/g, '').slice(0, 96)
  const requestUa = String(req.headers['user-agent'] || '')
  if (extra.failedAuth) clientId = ''
  else if (!clientId) {
    const alias = legacyDeviceAliases.get(ownerKey)
    if (alias && alias.expiresAt > Date.now() && alias.ua && alias.ua === requestUa) clientId = alias.clientId
    else clientId = knownDeviceForLegacy(ip, req, ownerKey)?.clientId || ''
  }
  const deviceKey = clientId ? ownerKey + '|' + clientId : ownerKey
  totalRequests++
  let d = devices.get(deviceKey)
  if (!d) {
    d = {
      id: deviceKey, ip, ownerKey, authType, clientId, kind: kindOf(req), ua: '', firstSeen: Date.now(), lastSeen: 0,
      credentialId: '', requests: 0, authFailures: 0, channels: {}, channelCounts: {}, sockets: new Set()
    }
    devices.set(deviceKey, d)
  }
  if (clientId) {
    const legacy = legacyDeviceFor(ip, clientId, req, ownerKey)
    if (legacy && legacy !== d) {
      mergeDeviceRecords(d, legacy)
      devices.delete(ownerKey)
      legacyDeviceAliases.set(ownerKey, { clientId, ua: legacy.ua, expiresAt: Date.now() + DEVICE_TTL_MS })
    }
  }
  d.lastSeen = Date.now()
  d.requests++
  if (extra.channel) {
    d.channelCounts[extra.channel] = (d.channelCounts[extra.channel] || 0) + 1
    d.channels[extra.channel] = true
  }
  if (extra.closeChannel) {
    const count = Math.max(0, (d.channelCounts[extra.closeChannel] || 1) - 1)
    d.channelCounts[extra.closeChannel] = count
    d.channels[extra.closeChannel] = count > 0
  }
  if (extra.failedAuth) d.authFailures++
  if (authType === 'device') d.credentialId = auth.id
  const marked = req.headers['x-dsh-remote-client']
  if (!extra.failedAuth && ['app', 'web', 'admin'].includes(marked)) d.kind = marked
  const ua = requestUa
  if (ua && ua.length > d.ua.length) d.ua = ua
  return d
}

// Gateway-only metadata on an authenticated RPC envelope. Never pass it through
// to DSH or use it for identifying/authorizing a device.
function consumeDeviceModel(req, body, raw) {
  if (body?.method !== 'host.describe' || (!Object.hasOwn(body, 'deviceModel') && !Object.hasOwn(body, 'pairSession'))) return raw
  const d = req.dshRemoteDevice
  if (d?.clientId && ['app', 'web'].includes(req.headers['x-dsh-remote-client']) &&
      typeof body.pairSession === 'string' && /^[a-f0-9]{32}$/.test(body.pairSession)) {
    d.pairSession = body.pairSession
    d.pairSeen = Date.now()
  }
  delete body.pairSession
  if (d?.clientId && req.headers['x-dsh-remote-client'] === 'app' && typeof body.deviceModel === 'string') {
    const model = body.deviceModel.slice(0, 64).replace(/[^\p{L}\p{M}\p{N} ._+()/-]/gu, '').replace(/ +/g, ' ').trim()
    if (model) d.model = model
  }
  delete body.deviceModel
  return JSON.stringify(body)
}
function deviceViews() {
  return [...devices.values()]
    .map(d => ({
      ip: d.ip,
      id: d.id,
      clientId: d.clientId || '',
      authType: d.authType,
      credentialId: d.credentialId || '',
      note: (d.clientId && deviceNotes['client:' + d.clientId]) || deviceNotes[d.ip] || '',
      model: d.model || '',
      ...(d.pairSeen && Date.now() - d.pairSeen < 120000 ? { pairSession: d.pairSession } : {}),
      kind: d.kind,
      ua: d.ua,
      firstSeen: d.firstSeen,
      lastSeen: d.lastSeen,
      requests: d.requests,
      authFailures: d.authFailures,
      channels: { ...d.channels },
      channelCounts: { ...d.channelCounts },
      online: d.sockets.size > 0 || Date.now() - d.lastSeen < 60_000
    }))
    .sort((a, b) => b.lastSeen - a.lastSeen)
}

function kickDevice(ip) {
  const targets = [...devices.values()].filter(d => d.id === ip || (d.ip === ip && d.sockets.size))
  if (targets.length > 1) return null
  if (!targets.length) return 0
  let n = 0
  for (const d of targets) {
    for (const sock of d.sockets) {
      try { sock.destroy() } catch {}
      n++
    }
    d.sockets.clear()
    d.channels = {}
    d.channelCounts = {}
  }
  return n
}

function kickCredential(credentialId) {
  const targets = [...devices.values()].filter(d => d.authType === 'device' && d.credentialId === credentialId)
  let n = 0
  for (const d of targets) {
    for (const sock of d.sockets) {
      try { sock.destroy() } catch {}
      n++
    }
    d.sockets.clear()
    d.channels = {}
    d.channelCounts = {}
  }
  return n
}

function revokeTickets(type, id) {
  for (const [key, row] of wsTickets)
    if (row.auth?.type === type && (!id || row.auth.id === id)) wsTickets.delete(key)
}
function kickRemoteClients(type) {
  quickTunnel.stop()
  let n = 0
  for (const d of devices.values()) {
    if (d.authType !== type) continue
    for (const sock of d.sockets) {
      try { sock.destroy() } catch {}
      n++
    }
    d.sockets.clear()
    d.channels = {}
    d.channelCounts = {}
  }
  return n
}

function deviceKeysPayload(mask = false) {
  return {
    supported: true,
    enabled: deviceKeyState.enabled,
    entries: mask ? deviceKeyViews().map(({token, ...meta}) => meta) : deviceKeyViews(),
  }
}

// ---------- GitHub/镜像 更新检查 ----------
function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim())
  if (!m) return { core: [0, 0, 0], pre: null }
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null }
}
function cmpVersion(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    const d = pa.core[i] - pb.core[i]
    if (d) return d
  }
  if (!pa.pre && !pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  const sa = String(pa.pre).split('.'), sb = String(pb.pre).split('.')
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    const x = sa[i] ?? '', y = sb[i] ?? ''
    if (x === y) continue
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) { const d = Number(x) - Number(y); if (d) return d }
    else if (nx !== ny) return nx ? -1 : 1
    else { const d = x.localeCompare(y); if (d) return d }
  }
  return 0
}

function httpGetJson(url, cb) {
  let u
  try { u = new URL(url) } catch (e) { cb(new Error('更新源地址无效')); return }
  const isHttps = u.protocol === 'https:'
  const lib = isHttps ? https : http
  const proxyEnv = process.env.UPDATE_PROXY ||
    (isHttps
      ? (process.env.HTTPS_PROXY || process.env.https_proxy)
      : (process.env.HTTP_PROXY || process.env.http_proxy)) || ''
  const done = (err, value) => { if (settled) return; settled = true; cb(err, value) }
  let settled = false
  const timer = setTimeout(() => done(new Error('检查超时')), 6000)

  const request = (agent) => {
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      method: 'GET',
      path: u.pathname + u.search,
      headers: {
        'user-agent': 'dsh-remote-gateway/' + VERSION,
        accept: 'application/json'
      },
      agent
    }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', c => { body += c; if (Buffer.byteLength(body) > 512 * 1024) res.destroy() })
      res.on('end', () => {
        if (res.statusCode >= 400) return done(new Error('HTTP ' + res.statusCode))
        try { done(null, JSON.parse(body)) } catch (e) { done(e) }
      })
      res.on('error', (e) => done(e))
    })
    req.on('error', (e) => done(e))
    req.end()
  }

  if (proxyEnv) {
    try {
      const p = new URL(proxyEnv)
      if (isHttps) {
        // https 经 http CONNECT 隧道
        const connect = http.request({
          hostname: p.hostname,
          port: p.port || 80,
          method: 'CONNECT',
          path: `${u.hostname}:${u.port || 443}`
        })
        connect.setTimeout(5000, () => { connect.destroy(); done(new Error('代理超时')) })
        connect.on('connect', (res, socket) => {
          if (res.statusCode !== 200) { socket.destroy(); return done(new Error('代理拒绝 ' + res.statusCode)) }
          const agent = new https.Agent({ keepAlive: true, createConnection: () => socket })
          request(agent)
        })
        connect.on('error', (e) => done(e))
        connect.end()
        return
      }
      // http 代理: 完整 URL + 主机头
      const req = http.request({
        hostname: p.hostname,
        port: p.port || 80,
        method: 'GET',
        path: url,
        headers: { host: u.host, 'user-agent': 'dsh-remote-gateway/' + VERSION, accept: 'application/json' }
      }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', c => { body += c; if (Buffer.byteLength(body) > 512 * 1024) res.destroy() })
        res.on('end', () => {
          if (res.statusCode >= 400) return done(new Error('HTTP ' + res.statusCode))
          try { done(null, JSON.parse(body)) } catch (e) { done(e) }
        })
        res.on('error', (e) => done(e))
      })
      req.on('error', (e) => done(e))
      req.end()
      return
    } catch (e) {
      done(e)
      return
    }
  }
  request(undefined)
}

let checkingUpdates
function checkForUpdates(verbose) {
  if (checkingUpdates) return checkingUpdates
  checkingUpdates = new Promise(resolve => httpGetJson(UPDATE_CHECK_URL, (err, data) => {
    latestState.checkedAt = Date.now()
    resolve()
    if (!err && !/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/i.test(data?.tag_name || data?.name || '')) err = Error('版本信息无效')
    if (err) {
      latestState.error = err.message || String(err)
      if (verbose) console.log('  检查更新失败(可忽略): ' + latestState.error)
      return
    }
    latestState.error = ''
    const ver = String(data?.tag_name || data?.name || '').replace(/^v/i, '')
    latestState.version = ver || null
    latestState.tag = data?.tag_name || null
    latestState.url = data?.html_url || null
    if (latestState.version && cmpVersion(latestState.version, VERSION) > 0) {
      console.log(`  ⚡ 发现新版本 v${latestState.version} (当前 v${VERSION})`)
      console.log('    下载: ' + (latestState.url || UPDATE_CHECK_URL))
    } else if (verbose) {
      console.log(`  已是最新版本 v${VERSION}`)
    }
  })).finally(() => { checkingUpdates = null })
  return checkingUpdates
}
function updateView() {
  return { ...latestState, newer: !!(latestState.version && cmpVersion(latestState.version, VERSION) > 0) }
}
function pairingRelayView() {
  const relay = relayHost.status()
  if (!relay.configured || !relay.enabled || relay.phase === 'expired') return null
  try {
    const url = new URL(relay.publicUrl)
    if (url.protocol === 'https:' && url.href === url.origin + '/') return { publicUrl: url.origin, encrypted: !!relay.e2ee?.enabled }
  } catch {}
  return null
}

// ---------- CORS ----------
const CORS_ORIGINS = new Set(String(process.env.DSH_REMOTE_CORS_ORIGINS || '')
  .split(',').map(v => v.trim()).filter(Boolean))
const BUILTIN_CORS_ORIGINS = new Set([
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'https://localhost',
])

function cors(res, req = res.req) {
  const origin = String(req?.headers?.origin || '').trim()
  let allowed = !origin
  if (origin) {
    allowed = CORS_ORIGINS.has('*') || CORS_ORIGINS.has(origin) || BUILTIN_CORS_ORIGINS.has(origin)
    if (!allowed) {
      try {
        const originUrl = new URL(origin)
        const requestHost = String(req?.headers?.host || '').toLowerCase()
        const localhostApp = ['http:', 'https:', 'capacitor:', 'ionic:'].includes(originUrl.protocol) && originUrl.hostname === 'localhost'
        allowed = localhostApp || ((originUrl.protocol === 'http:' || originUrl.protocol === 'https:') && originUrl.host.toLowerCase() === requestHost)
      } catch {}
    }
  }
  // A paired browser can move between the owner's declared origins. This
  // exception never permits cookies, the shared admin key or old device keys.
  if (!allowed && !req.headers.cookie && !req.quickTunnel &&
      (req.method==='OPTIONS'||/^Bearer dt1_|^DSH-Addresses /.test(req.headers.authorization||''))) {
    allowed=accountTree.tree?.hosts.some(h=>!h.removed&&h.urls.includes(origin))
  }
  if (allowed) res.setHeader('access-control-allow-origin', origin || '*')
  res.setHeader('vary', 'Origin')
  res.setHeader('access-control-allow-headers', 'authorization, content-type, x-dsh-remote-client, x-dsh-remote-client-id, x-dsh-remote-inbox-key, if-none-match, if-modified-since, range, if-range, upload-offset, upload-length')
  res.setHeader('access-control-expose-headers', 'etag, last-modified, accept-ranges, content-range')
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
  res.setHeader('access-control-max-age', '600')
}

function readBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    req.on('data', chunk => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        settled = true
        chunks.length = 0
        reject(Object.assign(new Error('request body too large'), { status: 413, code: 'body-too-large' }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', err => {
      if (settled) return
      settled = true
      reject(err)
    })
    req.once('aborted', () => {
      if (settled) return
      settled = true
      reject(Object.assign(new Error('request aborted'), { status: 400, code: 'request-aborted' }))
    })
  })
}

function withRequestBody(req, res, limit, callback) {
  void readBody(req, limit).then(callback).catch(error => {
    if (res.writableEnded || res.destroyed) return
    if (res.headersSent) return res.destroy()
    fsJson(res, error.status || 500, { error: error.status === 413 ? 'body-too-large' : 'bad-request' }, { connection: 'close' })
  })
}

async function readResponseText(response, maxBytes) {
  const chunks = []; let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > maxBytes) throw Object.assign(new Error('response too large'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function execFileResult(file, args, timeout = 5000) {
  return new Promise((resolvePromise) => {
    execFile(file, args, { timeout, windowsHide: true }, (error, stdout, stderr) => {
      resolvePromise({
        ok: !error,
        code: error?.code ?? 0,
        signal: error?.signal || '',
        killed: error?.killed === true,
        timedOut: error?.code === 'ETIMEDOUT' || (error?.killed === true && error?.signal === 'SIGTERM'),
        error: String(error?.message || '').trim(),
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      })
    })
  })
}

function parseSystemdShow(output) {
  const values = {}
  for (const line of String(output || '').split(/\r?\n/)) {
    const split = line.indexOf('=')
    if (split > 0) values[line.slice(0, split)] = line.slice(split + 1)
  }
  return values
}

function classifySystemctlFailure(result) {
  const detail = [result?.stderr, result?.stdout, result?.error].filter(Boolean).join(' · ').slice(0, 1000)
  if (result?.timedOut) return { code: 'COMMAND_TIMEOUT', message: 'systemctl 命令执行超时', detail }
  if (result?.code === 'ENOENT' || /ENOENT|not found/i.test(detail)) return { code: 'SYSTEMCTL_NOT_FOUND', message: '系统中找不到 systemctl', detail }
  if (/Failed to connect to bus|No medium found|user bus|DBUS/i.test(detail)) return { code: 'SYSTEMD_UNAVAILABLE', message: '无法连接当前用户的 systemd 会话', detail }
  if (/access denied|permission denied|not authorized|authentication is required/i.test(detail)) return { code: 'PERMISSION_DENIED', message: '当前用户无权控制 DSH 服务', detail }
  return { code: 'COMMAND_FAILED', message: 'systemctl 未能接受 DSH 控制命令', detail }
}

const WINDOWS_SERVICE_STATE_NAMES = Object.freeze({
  1: 'STOPPED',
  2: 'START_PENDING',
  3: 'STOP_PENDING',
  4: 'RUNNING',
  5: 'CONTINUE_PENDING',
  6: 'PAUSE_PENDING',
  7: 'PAUSED',
})

function parseWindowsServiceQuery(output) {
  const text = String(output || '')
  const state = /\bSTATE\s*:\s*(\d+)(?:\s+([^\r\n(]+))?/i.exec(text)
  if (!state) return null
  const stateCode = Number(state[1])
  const stateName = WINDOWS_SERVICE_STATE_NAMES[stateCode] || String(state[2] || 'UNKNOWN').trim().split(/\s+/)[0].toUpperCase()
  const pid = /\bPID\s*:\s*(\d+)/i.exec(text)
  const pending = [2, 3, 5, 6].includes(stateCode)
  return {
    stateCode,
    stateName,
    pending,
    running: stateCode === 4,
    mainPid: Number(pid?.[1]) || 0,
  }
}

function classifyWindowsServiceFailure(result) {
  const detail = [result?.stderr, result?.stdout, result?.error].filter(Boolean).join(' · ').slice(0, 1000)
  const code = String(result?.code ?? '')
  if (result?.timedOut) return { code: 'COMMAND_TIMEOUT', message: 'Windows 服务控制命令超时', detail }
  if (code === 'ENOENT') return { code: 'SERVICE_CONTROL_NOT_FOUND', message: '系统中找不到 sc.exe', detail }
  if (code === '1060' || /1060|does not exist|cannot find the file specified|找不到指定的服务/i.test(detail)) {
    return { code: 'SERVICE_NOT_FOUND', message: `未找到 Windows 服务 ${DSH_SERVICE}`, detail }
  }
  if (code === '1058' || /1058|disabled|禁用/i.test(detail)) return { code: 'SERVICE_DISABLED', message: `Windows 服务 ${DSH_SERVICE} 已被禁用`, detail }
  if (/access is denied|permission denied|not authorized|需要提升|拒绝访问/i.test(detail)) return { code: 'PERMISSION_DENIED', message: '当前用户无权控制 Windows DSH 服务', detail }
  if (code === 'SERVICE_STOP_TIMEOUT') return { code, message: `Windows 服务 ${DSH_SERVICE} 停止超时`, detail }
  return { code: 'COMMAND_FAILED', message: 'Windows 服务控制命令失败', detail }
}

function classifyDshServiceFailure(result) {
  return process.platform === 'win32' ? classifyWindowsServiceFailure(result) : classifySystemctlFailure(result)
}

async function windowsServiceStatus() {
  const r = await execFileResult(WINDOWS_SC, ['queryex', DSH_SERVICE], 5000)
  if (!r.ok) {
    const failure = classifyWindowsServiceFailure(r)
    if (failure.code === 'SERVICE_NOT_FOUND') {
      return { ok: true, supported: false, running: false, service: DSH_SERVICE, ...failure }
    }
    return { ok: false, supported: false, running: false, service: DSH_SERVICE, ...failure }
  }
  const parsed = parseWindowsServiceQuery([r.stdout, r.stderr].filter(Boolean).join('\n'))
  if (!parsed) {
    return {
      ok: false, supported: false, running: false, service: DSH_SERVICE,
      code: 'STATUS_PARSE_FAILED', message: '无法解析 Windows DSH 服务状态', detail: r.stdout || r.stderr || 'sc.exe 没有返回 STATE',
    }
  }
  const activeState = parsed.running ? 'active' : parsed.stateCode === 7 ? 'paused' : parsed.pending ? 'activating' : 'inactive'
  return {
    ok: true,
    supported: true,
    running: parsed.running,
    service: DSH_SERVICE,
    state: activeState,
    loadState: 'loaded',
    activeState,
    subState: parsed.stateName.toLowerCase(),
    unitFileState: 'windows-service',
    mainPid: parsed.mainPid,
    result: '',
    execMainStatus: 0,
    serviceStateCode: parsed.stateCode,
    serviceState: parsed.stateName,
  }
}

// Only a live ChildProcess handle grants restart authority. Never trust a saved PID:
// a gateway restart or PID reuse must not turn an unrelated process into our child.
let dshManagedChild = null
let dshManagedExit = null
const intentionalDshStops=new WeakSet()
const desktopChildren=new Map()
function readDshLaunch() {
  const config = JSON.parse(fs.readFileSync(DSH_LAUNCH_FILE, 'utf8'))
  if (config.kind === 'desktop') return readDesktopLaunch(config)
  if (config.version !== 1 || !path.isAbsolute(config.executable || '') ||
      !path.isAbsolute(config.cwd || '') || !Array.isArray(config.args) ||
      !config.args.length || !config.args.every(arg => typeof arg === 'string' && !arg.includes('\0')) ||
      !path.isAbsolute(config.args[0]) || !fs.statSync(config.args[0]).isFile() ||
      !fs.statSync(config.executable).isFile() || !fs.statSync(config.cwd).isDirectory()) {
    throw new Error('DSH 启动配置无效，请从 DSH Web 插件重新生成')
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(UPSTREAM.hostname) || config.upstream !== UPSTREAM.origin) {
    throw new Error('DSH 启动配置与本机上游地址不匹配')
  }
  const env = {}
  for (const key of ['DSH_HOME', 'HOME', 'USERPROFILE', 'PATH', 'NODE_OPTIONS']) {
    if (typeof config.env?.[key] === 'string') env[key] = config.env[key]
  }
  return { ...config, env }
}

// Desktop roots are adopted only with birth time, executable, Host ancestry and TCP ownership evidence.
// Never use taskkill /T: the detached gateway must survive the desktop's exit.
function readDesktopLaunch(config) {
  const d = config.desktop, validPid = value => Number.isSafeInteger(value) && value > 0
  if (process.platform !== 'win32' || config.version !== 1 || config.profile !== 'desktop' ||
      !path.isAbsolute(config.executable || '') || !fs.statSync(config.executable).isFile() ||
      !path.isAbsolute(config.cwd || '') || !fs.statSync(config.cwd).isDirectory() ||
      !Array.isArray(config.args) || config.args.length || !d || !validPid(d.root?.pid) || !validPid(d.host?.pid) || d.root.pid === d.host.pid ||
      !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(d.root.started || '') || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(d.host.started || '') ||
      !path.isAbsolute(d.profilePath || '') || !path.isAbsolute(d.hostScript || '') ||
      !/[\\/]@deepseek-ai[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/.test(d.hostScript) ||
      !['127.0.0.1','localhost','[::1]'].includes(UPSTREAM.hostname) || config.upstream !== UPSTREAM.origin) throw new Error('Desktop 启动配置无效或与当前上游不匹配')
  return { ...config, env:typeof config.env?.DSH_HOME === 'string' ? {DSH_HOME:config.env.DSH_HOME} : {} }
}
async function desktopProcessEvidence(config) {
  const d = config.desktop
  const script = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $rows=@(' + [d.root.pid,d.host.pid].map(pid =>
    "Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "' | ForEach-Object { @{pid=$_.ProcessId;parent=$_.ParentProcessId;executable=$_.ExecutablePath;command=$_.CommandLine;started=$_.CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')} }").join('; ') +
    '); $owners=@(Get-NetTCPConnection -State Listen -LocalPort ' + UPSTREAM_PORT + ' -ErrorAction SilentlyContinue | ForEach-Object {@{pid=$_.OwningProcess;address=$_.LocalAddress}}); @{rows=$rows;owners=$owners} | ConvertTo-Json -Compress -Depth 4'
  const result = await execFileResult('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],10000)
  if (!result.ok) throw new Error('无法读取 Desktop 进程身份: ' + result.stderr)
  return JSON.parse(result.stdout)
}
function verifyDesktopEvidence(config, evidence) {
  const d=config.desktop, rows=evidence.rows || []
  const target=UPSTREAM.hostname.replace(/^\[|\]$/g,'').toLowerCase()
  const owners=(evidence.owners || []).filter(owner=>typeof owner==='number' ||
    (owner.address==='0.0.0.0' && !target.includes(':')) || owner.address==='::' ||
    (target==='localhost' ? ['127.0.0.1','::1'].includes(owner.address) : owner.address===target))
    .map(owner=>typeof owner==='number'?owner:owner.pid)
  const root=rows.find(row=>row.pid===d.root.pid), host=rows.find(row=>row.pid===d.host.pid)
  const sameExecutable=row=>row?.executable && path.resolve(row.executable).toLowerCase()===path.resolve(config.executable).toLowerCase()
  const rootValid=sameExecutable(root) && root.started===d.root.started && !/--(?:type|expose-internals)\b/.test(root.command || '')
  const hostValid=sameExecutable(host) && host.started===d.host.started && host.parent===d.root.pid &&
    (host.command || '').toLowerCase().includes(d.hostScript.toLowerCase()) && (host.command || '').toLowerCase().includes(d.profilePath.toLowerCase())
  return {rootValid:!!rootValid,hostValid:!!hostValid,occupied:owners.length>0,ownedPort:owners.length>0 && owners.every(pid=>pid===d.host.pid),rootPresent:!!root,hostPresent:!!host}
}
async function dshDesktopStatus(config) {
  try {
    const proof=verifyDesktopEvidence(config,await desktopProcessEvidence(config))
    const external=(proof.rootPresent&&!proof.rootValid)||(proof.hostPresent&&!proof.hostValid)||(proof.occupied&&(!proof.hostValid||!proof.ownedPort))
    return {ok:true,supported:true,manager:'desktop',service:'DSH Desktop',running:proof.rootValid,mainPid:proof.rootValid?config.desktop.root.pid:0,
      canRestart:proof.rootValid&&!external,canStart:!external,activeState:proof.rootValid?'active':'inactive',subState:external?'external':proof.rootValid?'running':'stopped',
      ...(external?{code:'EXTERNAL_PROCESS',message:'Desktop 进程身份或端口归属已变化，请从当前 Desktop 重新加载 Remote 插件'}:{})}
  } catch(error) {return {ok:false,supported:false,manager:'desktop',code:'STATUS_PARSE_FAILED',message:'无法核验 Desktop 进程身份',detail:error.message,canRestart:false}}
}
async function executeDshDesktopAction(action, config) {
  let proof=verifyDesktopEvidence(config,await desktopProcessEvidence(config))
  if ((proof.rootPresent&&!proof.rootValid)||(proof.hostPresent&&!proof.hostValid)||(proof.occupied&&(!proof.hostValid||!proof.ownedPort))) return {ok:false,code:'EXTERNAL_PROCESS',error:'Desktop 进程身份或端口归属已变化，未停止任何进程'}
  if (action==='restart' && proof.rootValid) {
    const literal=value=>"'"+String(value).replace(/'/g,"''")+"'"
    const script="$ErrorActionPreference='Stop'; $p=Get-Process -Id "+config.desktop.root.pid+"; if($p.Path -ine "+literal(config.executable)+" -or $p.StartTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') -ne "+literal(config.desktop.root.started)+") {throw 'Desktop process identity changed'}; $p.Kill(); if(-not $p.WaitForExit(10000)){throw 'Desktop stop timed out'}"
    const ownedChild=desktopChildren.get(config.desktop.root.pid)
    if(ownedChild)intentionalDshStops.add(ownedChild)
    const stopped=await execFileResult('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],12000)
    if(!stopped.ok)return {ok:false,code:'PROCESS_STOP_TIMEOUT',error:'Desktop 未完成退出，未启动第二个实例'}
    // Host handles parent IPC disconnect through its normal shutdown service.
    const stopDeadline=Date.now()+15000
    do {
      proof=verifyDesktopEvidence(config,await desktopProcessEvidence(config))
      if(!proof.occupied&&!proof.hostPresent)break
      if(proof.hostPresent&&!proof.hostValid)return {ok:false,code:'EXTERNAL_PROCESS',error:'退出期间 Host 身份已变化，未启动第二个实例'}
      await delay(250)
    } while(Date.now()<stopDeadline)
    if(proof.occupied||proof.hostPresent)return {ok:false,code:'PROCESS_STOP_TIMEOUT',error:'Desktop Host 尚未退出，未启动第二个实例'}
  } else if(proof.rootValid)return {ok:true,code:'ALREADY_RUNNING'}
  if(await dshPortOccupied())return {ok:false,code:'PORT_IN_USE',error:'DSH 端口已被占用，未启动重复实例'}
  const env={...process.env,...config.env}
  for(const key of ['ELECTRON_RUN_AS_NODE','NODE_CHANNEL_FD','NODE_CHANNEL_SERIALIZATION_MODE','NODE_OPTIONS'])delete env[key]
  const child=spawn(config.executable,[],{cwd:config.cwd,env,detached:true,windowsHide:true,shell:false,stdio:'ignore'})
  try {await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})}catch(error){return {ok:false,code:'SERVICE_FAILED',error:'Desktop 启动失败: '+error.message}}
  child.on('error',()=>{});child.unref()
  desktopChildren.set(child.pid,child);watchDshChild(child,'desktop')
  return {ok:true,code:'STARTED',pid:child.pid}
}

function dshPortOccupied() {
  return new Promise(resolve => {
    const socket = net.connect({ host: UPSTREAM.hostname.replace(/^\[|\]$/g, ''), port: UPSTREAM.port || (UPSTREAM.protocol === 'https:' ? 443 : 80) })
    const finish = value => { socket.destroy(); resolve(value) }
    socket.once('connect', () => finish(true))
    socket.once('error', err => finish(err.code !== 'ECONNREFUSED'))
    socket.setTimeout(1500, () => finish(true)) // uncertainty must not spawn a duplicate
  })
}

async function dshProcessStatus({ cachedProbe = false } = {}) {
  const base = { ok: true, supported: true, manager: 'process', service: 'dsh-process', running: false, mainPid: 0, canRestart: false }
  try { readDshLaunch() } catch (err) {
    return { ...base, supported: false, code: 'LAUNCH_CONFIG_INVALID', message: '缺少有效 DSH 启动配置，请先从 DSH Web 启动 Remote 插件', detail: err.message }
  }
  const launch = readDshLaunch()
  if (launch.kind === 'desktop') return dshDesktopStatus(launch)
  if (dshManagedChild) {
    return { ...base, running: true, mainPid: dshManagedChild.pid, owned: true, canRestart: true, activeState: 'active', subState: 'running' }
  }
  const occupied = await dshPortOccupied()
  const probe = occupied ? await (cachedProbe ? refreshHealthProbe() : probeDshUpstream()) : null
  return { ...base, running: !!probe?.ok, occupied, owned: false,
    activeState: occupied ? (probe?.ok ? 'active' : 'inactive') : dshManagedExit ? 'failed' : 'inactive',
    subState: occupied ? 'external' : 'stopped',
    ...(dshManagedExit && !occupied ? { result: 'process-exited', execMainStatus: dshManagedExit.code, logFile: dshManagedExit.logFile } : {}),
  }
}

async function executeDshProcessAction(action) {
  const config = readDshLaunch()
  if (config.kind === 'desktop') return executeDshDesktopAction(action, config)
  if (action === 'restart' && !dshManagedChild && await dshPortOccupied()) {
    return { ok: false, code: 'EXTERNAL_PROCESS', error: '当前 DSH 并非本网关启动，不能安全重启；请在原启动器中停止后重试' }
  }
  if (action === 'restart' && dshManagedChild) {
    const child = dshManagedChild
    const stopped = new Promise(resolve => {
      const timer = setTimeout(() => { child.removeListener('exit', onExit); resolve(false) }, 5000)
      const onExit = () => { clearTimeout(timer); resolve(true) }
      child.once('exit', onExit)
    })
    intentionalDshStops.add(child)
    child.kill()
    if (!await stopped) return { ok: false, code: 'PROCESS_STOP_TIMEOUT', error: 'DSH 进程未及时退出，未启动第二个实例' }
  }
  if (dshManagedChild || await dshPortOccupied()) return { ok: false, code: 'PORT_IN_USE', error: 'DSH 端口已被占用，未启动重复实例' }
  const logFile = path.join(path.dirname(DSH_LAUNCH_FILE), 'dsh-process.log')
  fs.mkdirSync(path.dirname(logFile), { recursive: true })
  const fd = fs.openSync(logFile, 'a', 0o600)
  let child
  try {
    child = spawn(config.executable, config.args, {
      cwd: config.cwd, env: { ...process.env, ...config.env },
      detached: true, windowsHide: true, shell: false, stdio: ['ignore', fd, fd],
    })
  } finally { fs.closeSync(fd) }
  dshManagedChild = child
  dshManagedExit = null
  watchDshChild(child,'dsh')
  child.once('exit', code => {
    if (dshManagedChild === child) { dshManagedChild = null; dshManagedExit = { code, logFile } }
  })
  return new Promise(resolve => {
    child.once('error', err => {
      if (dshManagedChild === child) { dshManagedChild = null; dshManagedExit = { code: err.code, logFile } }
      resolve({ ok: false, code: 'PROCESS_START_FAILED', error: `${err.message}；日志：${logFile}` })
    })
    child.once('spawn', () => { child.unref(); resolve({ ok: true, code: 0 }) })
  })
}

async function dshServiceStatus(options = {}) {
  if (!/^[A-Za-z0-9_.@-]+$/.test(DSH_SERVICE)) {
    return { ok: false, supported: false, running: false, service: DSH_SERVICE, code: 'INVALID_SERVICE', message: 'DSH_REMOTE_DSH_SERVICE 服务名配置不合法' }
  }
  if (!DSH_CONTROL_SUPPORT.supported) {
    return { ok: true, supported: false, running: false, service: DSH_SERVICE, ...DSH_CONTROL_SUPPORT }
  }
  if (DSH_CONTROL_MODE === 'process') return dshProcessStatus(options)
  if (process.platform === 'win32') {
    const service = await windowsServiceStatus()
    if (DSH_CONTROL_MODE === 'auto' && service.code === 'SERVICE_NOT_FOUND') return dshProcessStatus(options)
    return { ...service, manager: 'windows' }
  }
  const r = await execFileResult(SYSTEMCTL, [
    '--user', 'show', DSH_SERVICE,
    '--property=Id,LoadState,ActiveState,SubState,UnitFileState,MainPID,Result,ExecMainStatus',
    '--no-pager'
  ], 5000)
  if (!r.ok) {
    const failure = classifySystemctlFailure(r)
    return { ok: false, supported: false, running: false, service: DSH_SERVICE, ...failure }
  }
  const value = parseSystemdShow(r.stdout)
  const loadState = value.LoadState || 'unknown'
  const activeState = value.ActiveState || 'unknown'
  const subState = value.SubState || 'unknown'
  const mainPid = Number(value.MainPID) || 0
  if (loadState === 'not-found') {
    return {
      ok: true, supported: false, running: false, service: DSH_SERVICE,
      code: 'SERVICE_NOT_FOUND', message: `未找到 systemd 用户服务 ${DSH_SERVICE}`,
      loadState, activeState, subState, mainPid,
    }
  }
  return {
    ok: true,
    supported: true,
    running: activeState === 'active' && (subState === 'running' || subState === 'exited'),
    service: value.Id || DSH_SERVICE,
    state: activeState,
    loadState,
    activeState,
    subState,
    unitFileState: value.UnitFileState || '',
    mainPid,
    result: value.Result || '',
    execMainStatus: Number(value.ExecMainStatus) || 0,
  }
}

async function executeDshServiceAction(action, initial) {
  if (['process','desktop'].includes(initial?.manager)) return executeDshProcessAction(action)
  if (process.platform !== 'win32') {
    return execFileResult(SYSTEMCTL, ['--user', '--no-block', action, DSH_SERVICE], 5000)
  }
  if (action === 'restart' && initial?.running) {
    const stop = await execFileResult(WINDOWS_SC, ['stop', DSH_SERVICE], 5000)
    if (!stop.ok) {
      const current = await windowsServiceStatus()
      if (!current.supported || current.running || current.serviceStateCode !== 1) return stop
    }
    let stopped = false
    const checks = Math.max(1, Math.ceil(DSH_CONTROL_TIMEOUT_MS / Math.max(50, DSH_CONTROL_POLL_MS)))
    for (let i = 0; i < checks; i++) {
      const current = await windowsServiceStatus()
      if (!current.supported) {
        return { ok: false, code: current.code || 'SERVICE_STATUS_FAILED', error: current.message, stderr: current.detail }
      }
      if (current.serviceStateCode === 1) { stopped = true; break }
      await delay(DSH_CONTROL_POLL_MS)
    }
    if (!stopped) return { ok: false, code: 'SERVICE_STOP_TIMEOUT', error: `Windows 服务 ${DSH_SERVICE} 停止超时` }
  }
  return execFileResult(WINDOWS_SC, ['start', DSH_SERVICE], 5000)
}

function delay(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

async function probeDshUpstream(timeoutMs = 2500) {
  const startedAt = Date.now()
  try {
    const probe = await fetch(new URL(DSH_HEALTH_PATH, UPSTREAM), {
      headers: dshUpstreamHeaders(),
      signal: AbortSignal.timeout(Math.min(timeoutMs, UPSTREAM_REQUEST_TIMEOUT_MS)),
      cache: 'no-store',
    })
    void probe.body?.cancel().catch(() => {})
    return {
      ok: probe.ok,
      reachable: true,
      status: probe.status,
      elapsedMs: Date.now() - startedAt,
      error: probe.ok ? '' : `DSH HTTP ${probe.status}`,
      code: probe.ok ? '' : `DSH_HTTP_${probe.status}`,
    }
  } catch (err) {
    return { ok: false, reachable: false, status: 0, elapsedMs: Date.now() - startedAt,
      code: err?.name === 'TimeoutError' ? 'DSH_PROBE_TIMEOUT' : 'DSH_UNREACHABLE',
      error: String(err?.message || err || '连接失败').slice(0, 500) }
  }
}

let dshControlOperation = null
const dshControlOwner = crypto.randomUUID()
const validDshOperationId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{16,80}$/.test(id)
function dshControlSnapshot(operation) {
  if (!operation) return null
  const { owner, target, commandIssued, ...publicValue } = operation
  return { ...publicValue, elapsedMs: operation.done ? operation.elapsedMs : Date.now() - operation.startedAt }
}
function readDshControlRecord(id) {
  if (!validDshOperationId(id)) return null
  try {
    const file = path.join(DSH_CONTROL_DIR, id + '.json')
    if (fs.statSync(file).size > 128 * 1024) return null
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    return value.operationId === id && Number.isFinite(value.startedAt) && Date.now() - value.startedAt < 86400000 ? value : null
  } catch { return null }
}
function withDshControlLock(fn) {
  fs.mkdirSync(DSH_CONTROL_DIR, { recursive: true, mode: 0o700 })
  const lock = path.join(DSH_CONTROL_DIR, 'lock')
  let fd
  try { fd = fs.openSync(lock, 'wx', 0o600) } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const pid = Number(fs.readFileSync(lock, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 1) throw error
    try { process.kill(pid, 0); throw error } catch (probe) { if (probe.code !== 'ESRCH') throw error }
    fs.unlinkSync(lock); fd = fs.openSync(lock, 'wx', 0o600)
  }
  try { fs.writeFileSync(fd, String(process.pid)); return fn() }
  finally { fs.closeSync(fd); fs.unlinkSync(lock) }
}
function saveDshControlRecord(operation, claim = false) {
  return withDshControlLock(() => {
    const previous = readDshControlRecord(operation.operationId)
    if (previous && previous.owner !== operation.owner && !claim) throw Object.assign(new Error('Lifecycle ownership transferred'), { code: 'CONTROL_HANDED_OFF' })
    if (claim) operation.owner = dshControlOwner
    const file = path.join(DSH_CONTROL_DIR, operation.operationId + '.json'), tmp = file + '.' + dshControlOwner + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(operation), { mode: 0o600 }); fs.renameSync(tmp, file)
    const pointer = path.join(DSH_CONTROL_DIR, 'current'), pointerTmp = pointer + '.' + dshControlOwner + '.tmp'
    fs.writeFileSync(pointerTmp, operation.operationId, { mode: 0o600 }); fs.renameSync(pointerTmp, pointer)
  })
}
function dshControlTarget(status) {
  if (status.manager === 'desktop') {
    const config = readDshLaunch()
    return { manager: 'desktop', executable: config.executable, profilePath: config.desktop.profilePath,
      pid: config.desktop.root.pid, started: config.desktop.root.started }
  }
  return { manager: status.manager, service: status.service, pid: status.mainPid || 0 }
}
function dshRecoveryMatches(operation, status) {
  const target = operation.target
  if (!operation.commandIssued || !target || !status.supported || !status.running) return false
  if (target.manager === 'desktop') {
    const config = readDshLaunch()
    return status.manager === 'desktop' && status.canRestart === true && config.kind === 'desktop' &&
      fsSamePath(config.executable, target.executable) && fsSamePath(config.desktop.profilePath, target.profilePath) &&
      Date.parse(config.desktop.root.started) >= operation.startedAt - 1000 &&
      (!target.expectedPid || config.desktop.root.pid === target.expectedPid) &&
      (operation.action === 'start' || config.desktop.root.pid !== target.pid || config.desktop.root.started !== target.started)
  }
  return status.manager === target.manager && status.service === target.service && status.mainPid > 0 &&
    (operation.action === 'start' || status.mainPid !== target.pid)
}
function desktopHandoffPending(operation) {
  if (operation.target?.manager !== 'desktop' || !operation.commandIssued) return false
  try {
    const config = JSON.parse(fs.readFileSync(DSH_LAUNCH_FILE, 'utf8')), target = operation.target
    return config.version === 1 && config.kind === 'desktop' && config.upstream !== UPSTREAM.origin &&
      fsSamePath(config.executable, target.executable) && fsSamePath(config.desktop.profilePath, target.profilePath) &&
      Date.parse(config.desktop.root.started) >= operation.startedAt - 1000 &&
      (!target.expectedPid || config.desktop.root.pid === target.expectedPid) &&
      (config.desktop.root.pid !== target.pid || config.desktop.root.started !== target.started)
  } catch { return false }
}
async function reconcileDshControl(operation) {
  // A recovered receipt is observation-only: never replay the lifecycle command.
  try {
    while (Date.now() < operation.deadlineAt) {
      const status = await dshServiceStatus()
      if (dshRecoveryMatches(operation, status)) {
        const upstream = await probeDshUpstream(), events = dshEventChannelStatus()
        if (upstream.ok && events.ok) {
          dshOperationStep(operation, 'complete', '重启后已核验 DSH 进程、HTTP 与实时通道', { done: true, ok: true, code: 'SUCCESS', status, upstream, events,
            evidence: { observed: status, upstream, events } })
          return
        }
      }
      await delay(DSH_CONTROL_POLL_MS)
    }
    dshOperationStep(operation, 'unknown', '重启结果待确认，请检查主机状态；未重复执行命令', { done: true, ok: false, code: 'RESULT_UNKNOWN' })
  } catch (error) {
    if (error.code === 'CONTROL_HANDED_OFF') return
    try { dshOperationStep(operation, 'unknown', '无法确认原操作结果；未重复执行命令', { done: true, ok: false, code: 'RESULT_UNKNOWN' }) } catch {}
  }
}
function restoreDshControl() {
  if (dshControlOperation) return
  try {
    const id = fs.readFileSync(path.join(DSH_CONTROL_DIR, 'current'), 'utf8'), operation = readDshControlRecord(id)
    if (!operation) return
    if (!operation.done) {
      saveDshControlRecord(operation, true)
      dshControlOperation = operation
      void reconcileDshControl(operation)
    } else dshControlOperation = operation
  } catch {}
}

// Owned children expose abnormal exit codes. Adopted Desktop instances require an exact Windows crash event.
const recoveryAttempts=new Map(),recoveryTimers=new Map()
function watchDshChild(child,component) {
  child.once('exit',(exitCode,signal)=>{
    desktopChildren.delete(child.pid)
    if(intentionalDshStops.has(child)||exitCode===0)return
    recordCrash(component,'exit',{exitCode,signal})
    let config;try{config=readDshLaunch()}catch{return}
    if(component==='desktop'&&config.desktop.root.pid!==child.pid)return
    scheduleDshRecovery(component,component==='desktop'?config.desktop.root.started:'owned',child.pid,'start')
  })
}
function scheduleDshRecovery(component,identity,pid,action) {
  if(!AUTO_RESTART||recoveryTimers.has(component))return
  const now=Date.now(),attempts=(recoveryAttempts.get(component)||[]).filter(t=>now-t<5*60_000)
  if(attempts.length>=5){recordCrash(component,'restart-limit',{attempt:5});return}
  attempts.push(now);recoveryAttempts.set(component,attempts)
  recordCrash(component,'restart',{attempt:attempts.length})
  const run=async()=>{
    if(dshControlOperation&&!dshControlOperation.done){recoveryTimers.set(component,setTimeout(run,1000));return}
    recoveryTimers.delete(component)
    try{
      const config=readDshLaunch()
      if(component==='desktop'&&(config.kind!=='desktop'||config.desktop.root.pid!==pid||config.desktop.root.started!==identity))return
      if(component==='dsh'&&dshManagedChild)return
      const operation={operationId:crypto.randomUUID(),action,startedAt:Date.now(),updatedAt:Date.now(),done:false,ok:false,stage:'queued',steps:[],automatic:true}
      dshControlOperation=operation
      await runDshControlOperation(operation)
      if(!operation.ok)recordCrash(component,'restart-failed',{code:operation.code})
    }catch(error){recordCrash(component,'restart-failed',crashErrorFacts(error))}
  }
  recoveryTimers.set(component,setTimeout(()=>{void run()},Math.min(30000,1000*2**(attempts.length-1))))
}
function matchingDesktopCrash(config,records) {
  const d=config.desktop
  return records.some(row=>{
    const pid=Number(row.pid),expected=pid===d.root.pid?d.root:pid===d.host.pid?d.host:null
    return expected&&path.resolve(String(row.executable||'')).toLowerCase()===path.resolve(config.executable).toLowerCase()&&
      Number.isFinite(Date.parse(row.at))&&Date.parse(row.at)>=Date.parse(expected.started)&&Date.now()-Date.parse(row.at)<120000
  })
}
async function desktopCrashEvidence(config) {
  // Application Error event 1000 contains executable, PID and timestamp; no message text is retained.
  const script=String.raw`[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $rows=@(Get-WinEvent -FilterHashtable @{LogName='Application';Id=1000;StartTime=(Get-Date).AddMinutes(-2)} -MaxEvents 20 -ErrorAction SilentlyContinue | ForEach-Object { [xml]$xml=$_.ToXml(); $data=@{}; foreach($item in $xml.Event.EventData.Data){$data[$item.Name]=$item.'#text'}; @{pid=$data.ProcessId;executable=$data.AppPath;at=$_.TimeCreated.ToUniversalTime().ToString('o')} }); ConvertTo-Json -InputObject $rows -Compress`
  const result=await execFileResult('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],10000)
  if(!result.ok)return false
  try{return matchingDesktopCrash(config,JSON.parse(result.stdout||'[]'))}catch{return false}
}
let desktopWatchBusy=false
const desktopCrashSeen=new Set()
const desktopMissingSince=new Map()
async function checkDesktopCrash() {
  if(!AUTO_RESTART||!DSH_CONTROL_SUPPORT.supported||desktopWatchBusy||(dshControlOperation&&!dshControlOperation.done))return
  let config;try{config=readDshLaunch()}catch{return}
  if(config.kind!=='desktop')return
  const alive=pid=>{try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}}
  if(alive(config.desktop.root.pid)&&alive(config.desktop.host.pid)){desktopMissingSince.clear();return}
  const identity=config.desktop.root.started+':'+config.desktop.root.pid+':'+config.desktop.host.pid
  if(desktopCrashSeen.has(identity)||recoveryTimers.has('desktop'))return
  if(!desktopMissingSince.has(identity)){desktopMissingSince.clear();desktopMissingSince.set(identity,Date.now())}
  // Event logs can arrive late, but a normal quit must not poll crash logs forever.
  if(Date.now()-desktopMissingSince.get(identity)>=120000){
    desktopCrashSeen.add(identity);if(desktopCrashSeen.size>20)desktopCrashSeen.delete(desktopCrashSeen.values().next().value)
    desktopMissingSince.delete(identity);return
  }
  desktopWatchBusy=true
  try{
    if(await desktopCrashEvidence(config)){
      desktopCrashSeen.add(identity);if(desktopCrashSeen.size>20)desktopCrashSeen.delete(desktopCrashSeen.values().next().value)
      recordCrash('desktop','desktop-crash',{code:'WINDOWS_APPLICATION_ERROR'})
      scheduleDshRecovery('desktop',config.desktop.root.started,config.desktop.root.pid,'restart')
    }
  }catch{}finally{desktopWatchBusy=false}
}


function dshOperationStep(operation, stage, message, extra = {}) {
  const now = Date.now()
  operation.stage = stage
  operation.message = message
  operation.updatedAt = now
  Object.assign(operation, extra)
  if (operation.done) operation.elapsedMs = now - operation.startedAt
  operation.steps.push({ stage, message, at: now, elapsedMs: now - operation.startedAt })
  if (operation.owner) saveDshControlRecord(operation)
}

function failDshOperation(operation, code, message, detail = '', status = null) {
  dshOperationStep(operation, 'failed', message, {
    ok: false,
    done: true,
    code,
    detail: String(detail || '').slice(0, 1000),
    ...(status ? { status } : {}),
  })
  if (status) operation.observed = status
  operation.evidence = { observed: status || operation.observed || null, upstream: operation.upstream || null, events: operation.events || null }
}

function dshEventChannelStatus() {
  const pick = kind => ({
    connected: eventCollectorState[kind].connected,
    attempt: eventCollectorState[kind].attempt,
    lastError: eventCollectorState[kind].lastError,
  })
  const mux = pick('mux')
  const host = pick('host')
  return { ok: mux.connected && host.connected, mux, host }
}

function reconnectDshEventCollectors() {
  if (upstreamApiFlavor === 'unknown') {
    // The lifecycle operation already verified DSH HTTP. Start discovery now
    // even if the background health snapshot has not refreshed yet.
    void startCompatibleEventCollectors()
  } else reconnectUpstreamCollectors()
}

async function runDshControlOperation(operation) {
  try {
    dshOperationStep(operation, 'checking', '正在检查 DSH 启动配置与运行状态')
    const initial = await dshServiceStatus()
    operation.initialStatus = initial
    operation.observed = initial
    operation.target = dshControlTarget(initial)
    const manager = initial.manager === 'desktop' ? 'DSH Desktop' : initial.manager === 'process' ? '本机进程' : process.platform === 'win32' ? 'Windows 服务' : 'systemd 用户服务'
    operation.service = initial.service
    if (!initial.supported) {
      failDshOperation(operation, initial.code || 'UNSUPPORTED', initial.message || '当前 DSH 服务不可控', initial.detail, initial)
      return
    }
    dshOperationStep(operation, 'command', `正在向 ${manager} 提交 DSH ${operation.action === 'start' ? '启动' : '重启'}命令`)
    operation.commandIssued = true
    if (operation.owner) saveDshControlRecord(operation)
    const command = operation.action === 'start' && initial.running
      ? { ok: true, code: 'ALREADY_RUNNING' }
      : await executeDshServiceAction(operation.action, initial)
    operation.command = { ok: command.ok, code: command.code, signal: command.signal }
    if (command.pid && operation.target?.manager === 'desktop') operation.target.expectedPid = command.pid
    if (!command.ok) {
      const failure = ['process','desktop'].includes(initial.manager)
        ? { code: command.code, message: command.error, detail: '' }
        : classifyDshServiceFailure(command)
      failDshOperation(operation, failure.code, failure.message, failure.detail, await dshServiceStatus())
      return
    }

    dshOperationStep(operation, 'waiting-service', `命令已接受，正在等待 ${initial.service} 进入运行状态`)
    const initialPid = initial.mainPid || 0
    let restartObserved = operation.action === 'start' || !initial.running || initialPid <= 0
    let waitingUpstreamReported = false
    let waitingEventsReported = false
    let lastEventReconnectAt = 0
    let lastStatus = initial
    let lastProbe = null
    const deadline = operation.deadlineAt || Date.now() + DSH_CONTROL_TIMEOUT_MS
    while (Date.now() < deadline) {
      const status = await dshServiceStatus()
      lastStatus = status
      operation.status = status
      operation.observed = status
      if (!status.supported) {
        if (desktopHandoffPending(operation)) {
          if (operation.stage !== 'waiting-gateway') dshOperationStep(operation, 'waiting-gateway', 'Desktop 端口已更新，正在等待新网关接续核验')
          await delay(DSH_CONTROL_POLL_MS)
          continue
        }
        failDshOperation(operation, status.code || 'STATUS_FAILED', status.message || '无法读取 DSH 服务状态', status.detail, status)
        return
      }
      if (operation.action === 'restart' && (status.mainPid > 0 && status.mainPid !== initialPid || status.activeState !== 'active')) restartObserved = true
      if (status.activeState === 'failed') {
        failDshOperation(operation, 'SERVICE_FAILED', `DSH 启动进程已退出（Result=${status.result || 'unknown'}，ExecMainStatus=${status.execMainStatus}）`, status.logFile ? `启动日志：${status.logFile}` : '', status)
        return
      }
      if (status.running && restartObserved) {
        if (!waitingUpstreamReported) {
          waitingUpstreamReported = true
          dshOperationStep(operation, 'waiting-upstream', `服务进程已运行（PID ${status.mainPid || '未知'}），正在等待 DSH HTTP 接口 ${UPSTREAM.origin}${DSH_HEALTH_PATH} 恢复`)
        }
        lastProbe = await probeDshUpstream()
        operation.upstream = lastProbe
        if (lastProbe.ok) {
          if (!waitingEventsReported) {
            waitingEventsReported = true
            dshOperationStep(operation, 'waiting-events', `DSH HTTP 已恢复（${lastProbe.status}），正在连接 mux/host 实时消息通道`)
          }
          if (Date.now() - lastEventReconnectAt >= 1500) {
            lastEventReconnectAt = Date.now()
            reconnectDshEventCollectors()
          }
          const events = dshEventChannelStatus()
          operation.events = events
          if (events.ok) {
            dshOperationStep(operation, 'complete', `DSH ${operation.action === 'start' ? '启动' : '重启'}成功：服务已运行，HTTP ${lastProbe.status}，实时通道已连接，PID ${status.mainPid || '未知'}`, {
              ok: true, done: true, code: 'SUCCESS', status, upstream: lastProbe, events,
            })
            operation.evidence = { observed: status, upstream: lastProbe, events }
            return
          }
        }
      }
      await delay(DSH_CONTROL_POLL_MS)
    }
    if (desktopHandoffPending(operation)) {
      dshOperationStep(operation, 'unknown', '网关交接结果待确认；未重复执行重启命令', { done: true, ok: false, code: 'RESULT_UNKNOWN' })
      return
    }
    if (!lastStatus.running || !restartObserved) {
      const reason = operation.action === 'restart' && !restartObserved
        ? `未观察到 ${initial.service} 进程完成重启（初始 PID ${initialPid || '未知'}，当前 PID ${lastStatus.mainPid || '未知'}）`
        : `${initial.service} 未在 ${Math.round(DSH_CONTROL_TIMEOUT_MS / 1000)} 秒内进入运行状态（${lastStatus.activeState}/${lastStatus.subState}）`
      failDshOperation(operation, 'SERVICE_TIMEOUT', reason, '', lastStatus)
      return
    }
    if (lastProbe?.ok) {
      const events = dshEventChannelStatus()
      failDshOperation(
        operation,
        'EVENTS_TIMEOUT',
        `DSH 服务和 HTTP 已恢复，但 mux/host 实时消息通道未在 ${Math.round(DSH_CONTROL_TIMEOUT_MS / 1000)} 秒内连接`,
        ['mux', 'host'].map(kind => `${kind}: ${events[kind].connected ? 'connected' : events[kind].lastError || `retry ${events[kind].attempt}`}`).join(' · '),
        lastStatus,
      )
      operation.events = events
      return
    }
    failDshOperation(operation, 'UPSTREAM_TIMEOUT', `服务进程已运行，但 DSH HTTP 接口在 ${Math.round(DSH_CONTROL_TIMEOUT_MS / 1000)} 秒内未恢复`, lastProbe?.error || '', lastStatus)
  } catch (err) {
    if (err.code === 'CONTROL_HANDED_OFF') return
    try { failDshOperation(operation, 'INTERNAL_ERROR', 'DSH 控制流程发生未预期错误', String(err?.stack || err)) }
    catch { Object.assign(operation, { done: true, ok: false, stage: 'unknown', code: 'RESULT_UNKNOWN', message: '无法确认操作结果；未重复执行命令' }) }
  }
}

async function serveDshControl(req, res, url) {
  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204)
    res.end()
    return
  }
  if (!controlAuthorized(req, url)) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    cors(res)
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  touchDevice(req, { kind: 'admin' })
  restoreDshControl()
  if (req.method === 'GET') {
    const operationId = String(url.searchParams.get('operation') || '').trim()
    cors(res)
    if (operationId) {
      const operation = dshControlOperation?.operationId === operationId ? dshControlOperation : readDshControlRecord(operationId)
      if (!operation) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: false, done: true, code: 'OPERATION_NOT_FOUND', error: '找不到该 DSH 控制操作，网关可能已重启' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({
        ...dshControlSnapshot(operation),
      }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    const status = await dshServiceStatus()
    res.end(JSON.stringify({ ...status, operation: dshControlOperation && !dshControlOperation.done ? dshControlSnapshot(dshControlOperation) : null }))
    return
  }
  if (req.method !== 'POST') {
    cors(res)
    res.writeHead(405, { allow: 'GET, POST' })
    res.end()
    return
  }
  let body = {}
  try { body = JSON.parse((await readBody(req, 4096)) || '{}') } catch (err) {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, code: 'INVALID_JSON', error: '请求体不是有效 JSON', detail: String(err?.message || err) }))
    return
  }
  const action = body?.action
  const operationId = body.requestId === undefined ? crypto.randomUUID() : body.requestId
  if (!validDshOperationId(operationId)) {
    cors(res); res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ code: 'INVALID_REQUEST_ID', error: 'requestId 无效' })); return
  }
  if (action !== 'start' && action !== 'restart') {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, code: 'INVALID_ACTION', error: 'action 必须是 start 或 restart' }))
    return
  }
  const previous = readDshControlRecord(operationId)
  if (previous) {
    cors(res); res.writeHead(previous.action === action ? 200 : 409, { 'content-type': 'application/json' })
    res.end(JSON.stringify(previous.action === action ? dshControlSnapshot(previous) : { code: 'IDEMPOTENCY_CONFLICT', error: 'requestId 已用于其他操作' })); return
  }
  if (dshControlOperation && !dshControlOperation.done) {
    cors(res)
    res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, code: 'OPERATION_IN_PROGRESS', error: '已有 DSH 控制操作正在执行', operation: dshControlSnapshot(dshControlOperation) }))
    return
  }
  const now = Date.now()
  dshControlOperation = {
    operationId, owner: dshControlOwner, action, service: DSH_SERVICE,
    desired: { service: DSH_SERVICE, running: true, action },
    observed: null,
    evidence: null,
    ok: false, accepted: true, done: false, stage: 'queued', code: 'ACCEPTED',
    message: `已接收 DSH ${action === 'start' ? '启动' : '重启'}请求，等待检查服务`,
    startedAt: now, updatedAt: now, deadlineAt: now + DSH_CONTROL_TIMEOUT_MS, steps: [],
  }
  try { saveDshControlRecord(dshControlOperation) } catch {
    dshControlOperation = null
    cors(res); res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ code: 'RECEIPT_UNAVAILABLE', error: '无法保存控制回执，未执行命令' })); return
  }
  const operation = dshControlOperation
  setImmediate(() => { void runDshControlOperation(operation) })
  cors(res)
  res.writeHead(202, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(dshControlSnapshot(operation)))
}

// ---------- 事件轮询缓冲 ----------
// 网关每个通道只维护一条到 DSH 的 mux/host WebSocket，同时把事件写入
// 内存环形缓冲并广播给已认证客户端；前端在 WebSocket 被隧道/受限网络
// 阻断时改走 GET /api/events.poll 增量拉取。
const EVENT_BUFFER_MAX = durationEnv('GATEWAY_EVENT_BUFFER_MAX', 1000, 100, 10000)
const EVENT_POLL_WAIT_MAX = durationEnv('GATEWAY_EVENT_POLL_WAIT_MS', 25000, 0, 60000)
const EVENT_BUFFER_MAX_BYTES = durationEnv('GATEWAY_EVENT_BUFFER_MAX_BYTES', 8 * 1024 * 1024, 65536, 64 * 1024 * 1024)
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const eventBuffers = { mux: [], host: [] }
const eventNextSeq = { mux: 1, host: 1 }
let EVENT_STREAM_EPOCH = crypto.randomUUID()
const WS_CLIENT_BUFFER_MAX = durationEnv('GATEWAY_WS_CLIENT_BUFFER_MAX', 2 * 1024 * 1024, 65536, 16 * 1024 * 1024)
const collectorClients = { mux: new Set(), host: new Set() }
const continuitySockets = new Map()
const continuityKey = (auth, kind, id) => JSON.stringify([auth.type, auth.id, kind, id])
const collectorReplay = { mux: new Map(), host: new Map() }
const eventPollWaiters = { mux: new Set(), host: new Set() }
const eventCollectorState = {
  mux: { connected: false, lastEventAt: 0, lastConnectAt: 0, reconnects: 0, lastError: '', lastCloseCode: 0, lastCloseReason: '', attempt: 0, clients: 0, framesBroadcast: 0, lastBroadcastAt: 0 },
  host: { connected: false, lastEventAt: 0, lastConnectAt: 0, reconnects: 0, lastError: '', lastCloseCode: 0, lastCloseReason: '', attempt: 0, clients: 0, framesBroadcast: 0, lastBroadcastAt: 0 },
}
const eventCollectors = { mux: null, host: null }

// DSH 0.1.2-alpha.1 replaced dotted RPC names and the two downlink sockets with
// generated slash RPCs over one logical-stream mux.  Keep the public Remote
// contract stable here so older DSH releases and newer generated Remotes can
// both serve the same zero-build clients.
let upstreamApiFlavor = 'unknown'
let upstreamApiAuthRejected = false
let upstreamApiFlavorProbe = null
let upstreamApiFlavorCheckedAt = 0
let upstreamApiFlavorChangedAt = 0
let compatibleCollectorFlavor = ''
let compatibleCollectorRestartScheduled = false
const UPSTREAM_API_FLAVOR_RECHECK_MS = durationEnv('DSH_REMOTE_UPSTREAM_API_RECHECK_MS', 15_000, 3_000, 10 * 60_000)
// A cold DSH scans session projections before it answers session/list. A 2.5s budget
// reported "unknown" on those launches, and unknown used to strand the collectors on
// the legacy protocol until a client request triggered another probe.
const UPSTREAM_FLAVOR_PROBE_MS = durationEnv('GATEWAY_FLAVOR_PROBE_MS', 8000, 1000, 30000)
const COMPATIBILITY_LOG_MAX = durationEnv('DSH_REMOTE_COMPATIBILITY_LOG_MAX', 80, 10, 500)
const compatibilityLog = []

// Compatibility diagnostics deliberately record protocol facts only.  RPC payloads,
// token values, cookies, host paths, and DSH conversation content must never leave
// the local machine as part of a support report.
function redactDiagnosticText(value, limit = 240) {
  return String(value || '')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(token|access[_-]?token|cookie|authorization)(\s*[=:]\s*)[^\s,;]+/gi, '$1$2[redacted]')
    .replace(/https?:\/\/[^\s,;]+/gi, '<url>')
    .replace(/(?:[A-Za-z]:)?[/\\](?:[^\s/\\]+[/\\])+[^\s/\\]*/g, '<path>')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, limit)
}

function recordCompatibility(kind, fields = {}) {
  const item = {
    at: new Date().toISOString(),
    kind: String(kind || 'unknown').replace(/[^a-z0-9._/-]/gi, '').slice(0, 48) || 'unknown',
    ...fields,
  }
  if (item.method !== undefined) item.method = String(item.method).replace(/[^a-z0-9._/-]/gi, '').slice(0, 120)
  if (item.detail !== undefined) item.detail = redactDiagnosticText(item.detail)
  if (item.status !== undefined) item.status = Number(item.status) || 0
  compatibilityLog.push(item)
  while (compatibilityLog.length > COMPATIBILITY_LOG_MAX) compatibilityLog.shift()
}

function diagnosticErrorCategory(value) {
  const text = String(value || '').toLowerCase()
  if (!text) return ''
  if (/timeout|timed out|abort/.test(text)) return 'timeout'
  if (/401|403|auth|cookie/.test(text)) return 'authentication'
  if (/404|405|501|not found|unavailable/.test(text)) return 'method-unavailable'
  if (/websocket|socket|econn|network/.test(text)) return 'transport'
  return 'upstream-error'
}

function scheduleCompatibleCollectorRestart() {
  if (compatibleCollectorRestartScheduled) return
  compatibleCollectorRestartScheduled = true
  setImmediate(() => {
    compatibleCollectorRestartScheduled = false
    const upstream = UPSTREAM
    void startCompatibleEventCollectors().then(() => {
      if (UPSTREAM === upstream) reconnectUpstreamCollectors()
    })
  })
}
const modernState = {
  home: '',
  hostInfo: { version: null, cwd: null, attachedSessions: null },
  eventClientId: '',
  sessions: new Map(),
  sessionCursors: new Map(),
  workspaces: { items: [], archivedSessionIds: [], pinnedSessionIds: [] },
  pendingEvents: new Map(),
  assistantStreams: new Map(),
  sessionInterests: new Map(),
  followedSessions: new Set(),
}

async function callUpstreamRemote(endpoint, args, rpcId = crypto.randomUUID(), signal = AbortSignal.timeout(UPSTREAM_REQUEST_TIMEOUT_MS)) {
  checkUpstreamOwner()
  const target = new URL('/api/' + endpoint, UPSTREAM)
  const response = await fetch(target, {
    method: 'POST',
    headers: dshUpstreamHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
    signal,
    redirect: 'manual',
  })
  const body = await response.json().catch(error => {
    if (signal.aborted) throw error
    return null
  })
  checkUpstreamOwner()
  return { status: response.status, body }
}

async function detectUpstreamApiFlavor(force = false) {
  // RPCs use the confirmed protocol immediately while recovery probes run separately.
  if (!force && upstreamApiFlavor !== 'unknown') return upstreamApiFlavor
  if (upstreamApiFlavorProbe) return upstreamApiFlavorProbe
  const upstream = UPSTREAM
  // Declared before the probe: a synchronous throw inside the IIFE reaches the
  // `finally` before `task` would be assigned, which used to surface as a TDZ
  // error that hid the real failure.
  let task
  task = (async () => {
    try {
      const signal = AbortSignal.timeout(Math.min(UPSTREAM_FLAVOR_PROBE_MS, UPSTREAM_REQUEST_TIMEOUT_MS))
      const probe = await callUpstreamRemote('session/list', { _request: {} }, undefined, signal)
      let detected
      let authRejected = probe.status === 401 || probe.status === 403
      if (isSessionListReply(probe.status, probe.body)) {
        detected = 'modern'
      } else if ([404, 405, 501].includes(probe.status) || (probe.status >= 200 && probe.status < 300)) {
        // A missing slash route or an HTML response alone does not establish legacy support.
        // The legacy probe needs its own budget: reusing the modern signal meant a probe
        // that consumed the timeout aborted the fallback immediately.
        const raw = JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'session.list', payload: {} })
        const legacySignal = AbortSignal.timeout(Math.min(UPSTREAM_FLAVOR_PROBE_MS, UPSTREAM_REQUEST_TIMEOUT_MS))
        const legacy = await forwardLegacyRpc(new URL('/api/session.list', upstream), raw, false, legacySignal)
        if (isSessionListReply(legacy.status, parseRpcJson(legacy.raw))) detected = 'legacy'
        authRejected = legacy.status === 401 || legacy.status === 403
      }
      if (UPSTREAM !== upstream) return upstreamApiFlavor
      upstreamApiAuthRejected = authRejected
      const previous = upstreamApiFlavor
      if (detected) upstreamApiFlavor = detected
      if (detected === 'modern') {
        updateModernSessions(probe.body.result.value?.items)
      }
      if (previous !== upstreamApiFlavor) {
        upstreamApiFlavorChangedAt = Date.now()
        recordCompatibility('protocol-switch', { from: previous, to: upstreamApiFlavor, status: probe.status })
        scheduleCompatibleCollectorRestart()
      }
    } catch (error) {
      // 网络级失败（上游未启动/cookie 未就绪）不改变 flavor：
      // 把 unknown 定格成 legacy 会让新版 DSH 被永久当旧服务器探测，
      // events 双流从此连不上（websocket error 循环）。保持 unknown，
      // 下一轮 recheck 再探；已有明确 flavor 的也不因瞬断回退。
      if (UPSTREAM === upstream) recordCompatibility('protocol-probe-failed', { detail: error?.message || error })
    } finally {
      if (upstreamApiFlavorProbe === task) {
        upstreamApiFlavorCheckedAt = Date.now()
        upstreamApiFlavorProbe = null
      }
    }
    return upstreamApiFlavor
  })()
  upstreamApiFlavorProbe = task
  return task
}

function isSessionListReply(status, body) {
  return status === 200 && body?.result?.ok === true && Array.isArray(body.result.value?.items)
}

function updateModernSessions(items) {
  if (!Array.isArray(items)) return
  modernState.sessions.clear()
  for (const item of items) {
    if (!item?.sessionId) continue
    modernState.sessions.set(item.sessionId, item)
    const cursor = Number(item.projections?.asOfSeq)
    if (modernState.followedSessions?.has(item.sessionId) && item.projections?.kind !== 'cached' && Number.isSafeInteger(cursor) && cursor >= -1) modernState.sessionCursors.set(item.sessionId, cursor)
  }
  eventCollectors.mux?.syncSessions?.()
}

function legacyEnvelope(rpcId, result) {
  return { rpcId, result }
}

function modernError(message, code = 'upstream-incompatible', details = {}) {
  return { ok: false, error: { code, message, details } }
}

function modernResponseNeedsLegacyFallback(response) {
  if (!response) return false
  const status = Number(response.status)
  if (status >= 500 && status !== 501) return false
  const code = String(response.body?.result?.error?.code || response.body?.error?.code || response.body?.error || '').toLowerCase()
  if (['method-unavailable', 'unsupported-method', 'unsupported_endpoint'].includes(code)) return true
  // An RPC result (e.g. session/not-found) is a business response even if HTTP is 404.
  if (typeof response.body?.result?.ok === 'boolean') return false
  return [404, 405, 501].includes(status) || code === 'not-found'
}

function remoteFailureKind(response) {
  const raw = String(response?.body?.result?.error?.code || response?.body?.error?.code || response?.body?.error || '')
  const code = raw.replace(/[^a-z0-9._/-]/gi, '').slice(0, 80)
  return code || `http-${Number(response?.status) || 0}`
}

function legacyFallback(reason) {
  return { __dshRemoteLegacyFallback: true, reason: redactDiagnosticText(reason, 120) }
}

function legacyHistoryValue(value, summary) {
  const records = Array.isArray(value?.records) ? value.records : []
  return {
    events: records.map(record => ({ event: record?.event })).filter(entry => entry.event),
    hasMore: !!value?.hasMore,
    ...(summary?.projections ? { projections: summary.projections } : {}),
  }
}

async function readModernSessionPage(request, rpcId, signal) {
  const response = await callUpstreamRemote('session/events', { request }, rpcId, signal)
  if (response.status === 401 || response.status === 403) return response
  const missing = response.status === 404 && response.body?.result?.error?.code === 'gateway/method-unavailable'
  return missing || modernResponseNeedsLegacyFallback(response)
    ? callUpstreamRemote('session/page', { request }, rpcId, signal)
    : response
}

function sessionHistoryAddress({ sessionId, parentSessionId, subagentMode }) {
  return parentSessionId && typeof subagentMode === 'string'
    ? { kind: 'subagent', parentSessionId, childSessionId: sessionId, mode: ['one-shot', 'continuable'].includes(subagentMode) ? subagentMode : 'unknown' }
    : { kind: 'session', sessionId }
}

function imageReference(event, id) {
  const data = event?.data
  if (!data || !['user/message', 'assistant/message', 'tool/result'].includes(event.type)) return null
  const content = data.message?.content ?? data.content
  const image = block => block?.type === 'image' && block.attachment?.attachmentId === id
  const found = Array.isArray(content) && content.find(image)
  if (found) return found.attachment
  if (event.type === 'assistant/message' && Array.isArray(data.stream)) {
    return data.stream.find(record => record?.type === 'chunk' && record.chunk?.type === 'block-end' && image(record.chunk.block))?.chunk.block.attachment
  }
  return null
}

async function readModernSessionImage(payload, rpcId) {
  const { sessionId } = payload
  const attachmentId = payload.attachment?.attachmentId ?? payload.attachmentId
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || typeof attachmentId !== 'string' || !/^(?:sha256:)?[a-f0-9]{64}$/.test(attachmentId)) {
    return legacyEnvelope(rpcId, modernError('Invalid image reference.', 'session/attachment-invalid'))
  }
  // The new Host reads by store ID. Prove that this exact image occurs in the
  // addressed history before using the Host cookie, for every Remote credential.
  const signal = AbortSignal.timeout(UPSTREAM_REQUEST_TIMEOUT_MS)
  const upstream = UPSTREAM
  const projection = await callUpstreamRemote('session/projections', { request: { sessionId } }, rpcId, signal)
  const baseline = projection.body?.result?.ok && projection.body.result.value
  if (UPSTREAM !== upstream || !Number.isSafeInteger(baseline?.asOfSeq) || baseline.asOfSeq < 0 || baseline.kind === 'cached') {
    return legacyEnvelope(rpcId, modernError('The image could not be verified in this session.', 'session/attachment-not-in-history'))
  }
  const request = { address: sessionHistoryAddress(payload), throughSeq: baseline.asOfSeq, maxMessages: 100 }
  for (let page = 0; page < 100; page++) {
    const response = await readModernSessionPage(request, rpcId, signal)
    const value = response.body?.result?.ok && response.body.result.value
    if (UPSTREAM !== upstream || response.status !== 200 || !Array.isArray(value?.records)) break
    for (const record of value.records) {
      const attachment = imageReference(record?.event, attachmentId)
      if (!attachment) continue
      const endpoint = 'session/attachment'
      let image = await callUpstreamRemote(endpoint, { request: { sessionId, attachment } }, rpcId, signal)
      if (UPSTREAM === upstream && image.body?.result?.error?.code === 'gateway/input-invalid') {
        image = await callUpstreamRemote(endpoint, { request: { sessionId, attachmentId } }, rpcId, signal)
      }
      return UPSTREAM === upstream && image.body?.result ? legacyEnvelope(rpcId, image.body.result)
        : legacyEnvelope(rpcId, modernError('The Host could not read this image.', 'session/attachment-unavailable'))
    }
    const beforeSeq = value.records[0]?.event?.seq
    if (!value.hasMore || !Number.isSafeInteger(beforeSeq) || beforeSeq <= 0 || beforeSeq >= (request.beforeSeq ?? Infinity)) break
    request.beforeSeq = beforeSeq
  }
  return legacyEnvelope(rpcId, modernError('The image could not be verified in this session.', 'session/attachment-not-in-history'))
}

async function refreshModernSessions(signal) {
  const upstream = UPSTREAM
  const response = await callUpstreamRemote('session/list', { _request: {} }, undefined, signal)
  if (UPSTREAM === upstream && response.status === 200 && response.body?.result?.ok) updateModernSessions(response.body.result.value?.items)
  return response
}

// The permission catalog mixes configured presets, the live experimental `auto`
// contribution and derived `custom`. Remote republishes only rows a client can
// render, with bounded text; `custom` is display-only and never a switch target.
function modernPermissionCatalog(value) {
  const option = item => {
    const row = item && typeof item === 'object' ? item : {}
    const name = typeof row.value === 'string' ? row.value.trim() : ''
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) return null
    const label = typeof row.name === 'string' && row.name.trim() ? row.name.trim().slice(0, 80) : name
    const description = typeof row.description === 'string' ? row.description.trim().slice(0, 400) : ''
    return { value: name, name: label, ...(description ? { description } : {}) }
  }
  const rows = (list, limit) => Array.isArray(list)
    ? list.slice(0, limit).map(option).filter(row => row && row.value !== 'custom')
    : []
  return {
    options: rows(value?.options, 20),
    defaultOptions: rows(value?.defaultOptions, 20),
    defaultPreset: typeof value?.defaultPreset === 'string' ? value.defaultPreset.slice(0, 64) : '',
  }
}

function modernInboxItems(inbox) {
  return ['next-turn', 'next-step'].flatMap(target =>
    (Array.isArray(inbox?.[target]) ? inbox[target] : []).filter(message => message?.id).map(message => ({
      id: message.id,
      placement: target === 'next-turn' ? 'queued' : message.source?.kind === 'user' ? 'steering' : 'context',
      message,
    })))
}

async function readModernQueue(sessionId, rpcId) {
  const request = { sessionId }
  const state = await callUpstreamRemote('session/state', { request }, rpcId)
  if (!modernResponseNeedsLegacyFallback(state)) {
    if (state.body?.result?.ok === true) {
      const { queue, cursor, running } = state.body.result.value || {}
      if (Array.isArray(queue)) return { items: queue, seq: cursor, running: running === true }
      if (queue === null) {
        const projections = await callUpstreamRemote('session/projections', { request }, rpcId)
        const value = projections.body?.result?.value
        if (projections.body?.result?.ok && value?.kind === 'sequenced') {
          return { items: modernInboxItems(value.values?.inbox), seq: value.asOfSeq, running: false }
        }
        return { failure: projections }
      }
    }
    return { failure: state }
  }
  const list = await callUpstreamRemote('session/list', { _request: {} }, rpcId)
  if (!list.body?.result?.ok) return { failure: list }
  const row = list.body.result.value?.items?.find(item => item.sessionId === sessionId)
  const projected = row?.projections
  if (projected?.kind === 'sequenced' && projected.values && Object.hasOwn(projected.values, 'inbox')) {
    return { items: modernInboxItems(projected.values.inbox), seq: projected.asOfSeq, running: row.running === true }
  }
  return { failure: { status: 404 } }
}

function hostStateError(response, unavailableCode) {
  const error = response?.body?.result?.error
  if (response?.status === 403 || /(?:forbidden|permission.denied|access.denied)/i.test(error?.code || '')) {
    return modernError('This device cannot perform that Host operation.', 'host-state/access-denied')
  }
  if (modernResponseNeedsLegacyFallback(response)) return modernError('This Host does not expose the required API.', unavailableCode)
  return error ? { ok: false, error } : modernError('Host state could not be read.', 'host-state/unavailable')
}

function scheduledExecution(records, messageId, running) {
  const events = records.map(record => record?.event).filter(Boolean)
  const entered = events.findIndex(event => event.type === 'user/message' && event.data?.id === messageId)
  if (entered < 0) return 'unverified'
  let stepped = false
  for (const event of events.slice(entered + 1)) {
    if (event.type === 'turn/start') return 'unverified'
    if (event.type === 'step/start') stepped = true
    if (event.type === 'turn/end') {
      const reason = event.data?.reason?.kind
      if (reason === 'completed') return 'completed'
      if (reason === 'aborted' || reason === 'interrupted') return 'aborted'
      if (['error', 'failed', 'blocked', 'max-tokens', 'rejected'].includes(reason)) return 'failed'
      return 'unverified'
    }
  }
  return running && stepped ? 'running' : 'unverified'
}

// A generated route a Host does not mount answers 404/405/501 or returns no RPC
// envelope at all. A Host that mounts the gateway but not this generated method
// answers `gateway/method-unavailable` (the code readModernSessionPage checks)
// or the older `method-unavailable`/`unsupported-method` codes. Any other RPC
// result — permission, validation or provider failure — is the Host's real
// answer and must never be replayed on another route, so a business error is
// never mistaken for "this version is too old".
const UNMOUNTED_METHOD_ERROR_CODES = new Set([
  'gateway/method-unavailable', 'method-unavailable', 'unsupported-method', 'unsupported_endpoint', 'unsupported-endpoint',
])
function modernRouteMissing(response) {
  if (!response) return true
  const status = Number(response.status)
  if (status === 401 || status === 403) return false
  if (status >= 500 && status !== 501) return false
  if (response.body?.result) return UNMOUNTED_METHOD_ERROR_CODES.has(String(response.body.result.error?.code || '').toLowerCase())
  if ([404, 405, 501].includes(status)) return true
  return status >= 200 && status < 300
}

// New Hosts only expose search as a finite mux stream. Give each query its
// own socket so aborting it never tears down the shared event subscriptions.
async function readModernSessionSearch(args, rpcId, signal) {
  if (typeof WebSocket !== 'function') return null
  checkUpstreamOwner()
  signal ??= AbortSignal.any([upstreamReadScope.signal, AbortSignal.timeout(UPSTREAM_REQUEST_TIMEOUT_MS)])
  signal.throwIfAborted()
  const owner = UPSTREAM
  const url = (owner.protocol === 'https:' ? 'wss://' : 'ws://') + UPSTREAM_AUTHORITY + '/api/remote.mux'
  const headers = dshUpstreamHeaders()
  const ws = Object.keys(headers).length ? new WebSocket(url, { headers }) : new WebSocket(url)
  return new Promise((resolve, reject) => {
    const items = []
    let finished = false
    let remaining = 4 * 1024 * 1024
    function finish(result, error) {
      if (finished) return
      finished = true
      signal.removeEventListener('abort', abort)
      try { ws.close() } catch {}
      if (error) reject(error)
      else resolve(result && legacyEnvelope(rpcId, result))
    }
    function abort() { finish(null, signal.reason || new Error('upstream-changed')) }
    function incomplete() { finish(modernError('Incomplete session search stream', 'session/search-incomplete')) }
    signal.addEventListener('abort', abort, { once: true })
    ws.onclose = ws.onerror = incomplete
    ws.onopen = () => {
      if (finished || owner !== UPSTREAM) return abort()
      try { ws.send(JSON.stringify({ type: 'open', streamId: 'search', endpoint: 'session/searchStream', payload: { args } })) }
      catch { incomplete() }
    }
    ws.onmessage = event => {
      if (finished || owner !== UPSTREAM) return abort()
      try {
        if ((remaining -= Buffer.byteLength(event.data)) < 0) return incomplete()
        const frame = JSON.parse(event.data)
        if (frame.streamId !== 'search') return
        if (frame.type === 'error') {
          const code = frame.error?.code
          if (UNMOUNTED_METHOD_ERROR_CODES.has(code) || code === 'gateway/definition-unavailable') return finish(null)
          return finish(modernError(frame.error?.message || 'Session search failed', code))
        }
        if (frame.type === 'end') return incomplete()
        if (frame.type !== 'item') return
        const value = frame.value
        if (value?.type === 'matches' && Array.isArray(value.items)) {
          for (const item of value.items) {
            if (typeof item?.sessionId !== 'string') return incomplete()
            items.push(item)
          }
          return
        }
        if (value?.type !== 'done' || typeof value.available !== 'boolean' ||
            typeof value.complete !== 'boolean' || typeof value.hasMore !== 'boolean') return incomplete()
        if (!value.available) return finish(modernError('Session search disabled', 'session/search-disabled'))
        finish({ ok: true, value: { items, hasMore: value.hasMore, complete: value.complete } })
      } catch { incomplete() }
    }
  })
}

async function translateModernRpc(method, payload, rpcId, strictReceipt = false, readSignal) {
  const creationHost = method === 'session.create' && payload.sessionId === undefined ? UPSTREAM : null
  const migrationFailure = response => method === 'session.history' && /cannot safely transform unclassified message source|migration-required|source v0 artifact remains unchanged/i.test(JSON.stringify(response.body?.result?.error || {}))
  const migrationReply = () => legacyEnvelope(rpcId, modernError('The source session format cannot be migrated by DSH. Update DSH and open the original session there before retrying; Remote will not rewrite its log.', 'session/migration-required', { sessionId: payload.sessionId }))
  let endpoint = ''
  let args = {}
  let transform = value => value

  if (method === 'host.describe') {
    // Modern ready frames often contain only home. Ask our plugin in the Host
    // for process metadata; an older/missing plugin keeps the known WS fields.
    const host = { ...modernState.hostInfo, home: modernState.home || null }
    try {
      const response = await fetch(new URL('/remote/api/host-description', UPSTREAM), {
        headers: dshUpstreamHeaders({ authorization: 'Bearer ' + TOKEN }),
        signal: AbortSignal.timeout(3000), redirect: 'error',
      })
      if (response.ok) {
        const value = await response.json()
        if (value.ok === true && value.metadataOnly === true) {
          for (const [key, limit] of [['version', 100], ['cwd', 2000], ['home', 2000]]) {
            if (typeof value[key] === 'string' && value[key]) host[key] = value[key].slice(0, limit)
          }
          if (Number.isSafeInteger(value.attachedSessions) && value.attachedSessions >= 0) host.attachedSessions = value.attachedSessions
        }
      } else await response.body?.cancel()
    } catch {}
    return legacyEnvelope(rpcId, { ok: true, value: { ...host, canOpenPath: false, metadataOnly: true } })
  }
  if (method === 'workspace.list') {
    return legacyEnvelope(rpcId, { ok: true, value: modernState.workspaces })
  }
  if (method === 'session.list') {
    const response = await refreshModernSessions(readSignal)
    if (modernResponseNeedsLegacyFallback(response)) return legacyFallback('generated RPC session/list unavailable')
    return response.body || legacyEnvelope(rpcId, modernError('DSH session/list returned no JSON response'))
  }
  if (method === 'session.attachment') return readModernSessionImage(payload, rpcId)
  if (method === 'session.history') {
    let summary = modernState.sessions.get(payload.sessionId)
    if (!summary) {
      await refreshModernSessions(readSignal)
      summary = modernState.sessions.get(payload.sessionId)
    }
    if (summary?.formatStatus === 'migration-required') return legacyEnvelope(rpcId, modernError('Open the source session in DSH to complete migration, then refresh.', 'session/migration-required', { sessionId: payload.sessionId }))
    const address = sessionHistoryAddress(payload)
    const isChild = address.kind === 'subagent'
    let throughSeq = modernState.sessionCursors.get(payload.sessionId) ?? Number(summary?.projections?.asOfSeq)
    if (isChild || summary?.projections?.kind === 'cached' || !modernState.followedSessions?.has(payload.sessionId)) {
      // Cached storage watermarks are not connected stream sequence numbers.
      // Child logs also need a fresh durable cursor and Host address validation.
      const projection = await callUpstreamRemote('session/projections', { request: { sessionId: payload.sessionId } }, rpcId, readSignal)
      if (!projection.body?.result?.ok) return migrationFailure(projection) ? migrationReply() : projection.body || legacyEnvelope(rpcId, modernError('DSH history cursor unavailable'))
      if (projection.body.result.value?.kind === 'migration-required') return legacyEnvelope(rpcId, modernError('Open the source session in DSH to complete migration, then refresh.', 'session/migration-required', { sessionId: payload.sessionId }))
      throughSeq = projection.body.result.value?.asOfSeq
      if (projection.body.result.value) summary = { ...summary, projections: projection.body.result.value }
    }
    if (!Number.isSafeInteger(throughSeq) || throughSeq < -1) {
      return legacyEnvelope(rpcId, modernError('DSH did not expose a history cursor for this session', 'session-not-found'))
    }
    args = { request: {
      address,
      throughSeq,
      ...(payload.beforeSeq === undefined ? {} : { beforeSeq: payload.beforeSeq }),
      ...(payload.maxMessages === undefined ? {} : { maxMessages: payload.maxMessages }),
    } }
    transform = value => {
      if (!isChild) requestModernSessionStream(payload.sessionId)
      return { ...legacyHistoryValue(value, summary), ...modernReasoningValue(payload.sessionId) }
    }
  } else if (method === 'session.continue') {
    if (!strictReceipt) return legacyEnvelope(rpcId, modernError('Continuation requires an operation receipt.', 'session/continuation-unavailable'))
    const { sessionId, ending } = payload
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || !Number.isSafeInteger(ending) || ending < 0) {
      return legacyEnvelope(rpcId, modernError('Invalid continuation request.', 'session/continuation-unavailable'))
    }
    const upstream = UPSTREAM
    const projection = await callUpstreamRemote('session/projections', { request: { sessionId } }, rpcId)
    const value = projection.body?.result?.ok && projection.body.result.value
    if (UPSTREAM !== upstream || value?.kind !== 'sequenced' || value.values?.conversationContinuation !== ending) {
      return legacyEnvelope(rpcId, modernError('This failed turn is no longer available to continue.', 'session/continuation-unavailable'))
    }
    endpoint = 'session/prompt'
    args = { request: { sessionId, requestId: rpcId, mode: 'queue', content: [] } }
  } else if (method === 'session.models') {
    // DSH 0.3 moved the Host model catalog to models/catalog and dropped the
    // session-scoped alias; older Hosts only mount session/modelCatalog.
    endpoint = 'models/catalog'
    args = {}
    // The effective selection stays Session-scoped, so a Session the gateway has
    // not listed yet (created in another tab or by a caller) needs one refresh.
    // A failed refresh must not hide a catalog the Host can still answer.
    if (typeof payload.sessionId === 'string' && payload.sessionId && !modernState.sessions.has(payload.sessionId)) {
      try { await refreshModernSessions(readSignal) } catch {}
    }
    transform = catalog => {
      const summary = modernState.sessions.get(payload.sessionId)
      const projected = summary?.projections?.values?.modelSelection
      // 0.2 and 0.3 publish the effective selection as `next` (0.3 folds its
      // internal `pending` into `next`); `pending` stays accepted as a fallback
      // for a Host that publishes the raw state instead of the view.
      const current = projected?.next || projected?.pending || projected?.lastUsed || catalog?.default
      return {
        current,
        routable: !!current && (!Array.isArray(catalog?.routableProviders) || catalog.routableProviders.includes(current.provider)),
        groups: catalog?.groups || [],
        failures: catalog?.failures || [],
      }
    }
  } else if (method === 'agentPresets.list') {
    endpoint = 'agentPresets/list'
    args = {}
  } else if (method === 'permissionPresets.catalog') {
    endpoint = 'permissionPresets/catalog'
    args = {}
    transform = modernPermissionCatalog
  } else if (method === 'skills.list') {
    endpoint = 'skills/list'
    args = { request: { sessionId: payload.sessionId } }
    transform = value => ({ skills: (Array.isArray(value?.skills) ? value.skills : []).flatMap(skill => {
      if (typeof skill?.name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,199}$/.test(skill.name)) return []
      return [{ name: skill.name, description: typeof skill.description === 'string' ? skill.description.slice(0, 500) : '' }]
    }) })
  } else if (method === 'session.queueState') {
    const snapshot = await readModernQueue(payload.sessionId, rpcId)
    return legacyEnvelope(rpcId, snapshot.failure ? hostStateError(snapshot.failure, 'session/queue-state-unsupported') : { ok: true, value: snapshot })
  } else if (method === 'session.deliveryStatus') {
    const snapshot = await readModernQueue(payload.sessionId, rpcId)
    if (snapshot.failure) return legacyEnvelope(rpcId, hostStateError(snapshot.failure, 'session/queue-state-unsupported'))
    const request = { address: { kind: 'session', sessionId: payload.sessionId }, throughSeq: snapshot.seq, maxMessages: 32 }
    if (snapshot.items.some(item => item.id === payload.messageId)) return legacyEnvelope(rpcId, { ok: true, value: { status: 'pending' } })
    let records = []
    for (let page = 0; page < 4; page++) {
      const response = await readModernSessionPage(request, rpcId)
      if (!response.body?.result?.ok) return legacyEnvelope(rpcId, hostStateError(response, 'session/queue-state-unsupported'))
      const value = response.body.result.value
      const pageRecords = value?.records
      if (!Array.isArray(pageRecords) || !pageRecords.length) break
      records = [...pageRecords, ...records]
      const firstSeq = pageRecords[0]?.event?.seq
      if (pageRecords.some(record => record?.event?.type === 'user/message' && record.event.data?.id === payload.messageId)
        || !value.hasMore || !Number.isSafeInteger(firstSeq) || (request.beforeSeq !== undefined && firstSeq >= request.beforeSeq)) break
      request.beforeSeq = firstSeq
    }
    return legacyEnvelope(rpcId, { ok: true, value: { status: scheduledExecution(records, payload.messageId, snapshot.running) } })
  } else if (['schedule.list', 'schedule.view', 'schedule.history', 'schedule.create', 'schedule.edit', 'schedule.run'].includes(method)) {
    endpoint = 'schedule/' + method.slice('schedule.'.length)
    args = { request: payload }
  } else if (method.startsWith('session.')) {
    const verb = method.slice('session.'.length)
    if (!['search', 'create', 'selectModel', 'rename', 'fork', 'prompt', 'updateQueue', 'cancel'].includes(verb)) return legacyFallback('no generated RPC adapter')
    endpoint = 'session/' + verb
    let request = verb === 'prompt' && !payload.requestId
      ? { ...payload, requestId: rpcId }
      : payload
    if (verb === 'updateQueue' && payload.action?.kind === 'edit') {
      const snapshot = await readModernQueue(payload.sessionId, rpcId)
      if (snapshot.failure) return legacyEnvelope(rpcId, hostStateError(snapshot.failure, 'session/queue-state-unsupported'))
      const row = snapshot.items.find(item => item.id === payload.itemId && item.placement !== 'context')
      if (!row) return legacyEnvelope(rpcId, modernError('This item is no longer pending.', 'session/queue-item-not-found'))
      const content = row.message?.content ?? row.content
      if (!Array.isArray(content) || !content.length || content.some(block => block?.type !== 'text' || typeof block.text !== 'string')) {
        return legacyEnvelope(rpcId, modernError('The Host cannot preserve attachments during an edit.', 'session/queue-edit-attachments'))
      }
      if (!Object.hasOwn(payload, 'expectedContent') || operationJson(content) !== operationJson(payload.expectedContent)) {
        return legacyEnvelope(rpcId, modernError('The queue item changed; reopen the editor.', 'session/queue-conflict'))
      }
      request = { sessionId: payload.sessionId, itemId: payload.itemId, action: payload.action }
    }
    args = { request }
  } else if (method.startsWith('workspace.')) {
    const verb = method.slice('workspace.'.length)
    if (!['create', 'rename', 'delete', 'insertBefore', 'insertSessionBefore', 'archiveSession',
      'unarchiveSession', 'pinSession', 'unpinSession'].includes(verb)) return legacyFallback('no generated RPC adapter')
    endpoint = 'workspace/' + verb
    args = { request: payload }
    transform = value => {
      // The HTTP receipt precedes workspace/follow on another connection.
      // Publish the committed navigation change before a client's immediate refresh.
      if (verb === 'rename' && value?.workspace) applyModernWorkspaceFrame({ type: 'upsert', workspace: value.workspace })
      else if (verb === 'delete' && value?.deleted === true) applyModernWorkspaceFrame({ type: 'remove', workspaceId: payload.workspaceId })
      else if (verb === 'archiveSession' || verb === 'unarchiveSession') {
        if (Array.isArray(value?.archivedSessionIds)) applyModernWorkspaceFrame({ type: 'archived', ...value })
      } else if (verb === 'pinSession' || verb === 'unpinSession') {
        if (Array.isArray(value?.pinnedSessionIds)) applyModernWorkspaceFrame({ type: 'pinned', ...value })
      }
      return value
    }
  } else if (method === 'commands.list') {
    if (!payload?.sessionId) return legacyFallback('session id required for command catalog')
    endpoint = 'commands/list'
    args = { agentId: payload.sessionId }
  } else if (method === 'session.search') {
    endpoint = 'session/search'
    args = { request: { query: payload.query } }
  } else if (method === 'fileReferences.list') {
    if (!payload?.sessionId) return legacyFallback('session id required for file references')
    endpoint = 'fileReferences/list'
    args = { agentId: payload.sessionId, query: String(payload.query || '') }
  } else if (method === 'sessionReferenceResolver.candidates') {
    if (!payload?.sessionId) return legacyFallback('session id required for session references')
    endpoint = 'sessionReferenceResolver/candidates'
    args = { agentId: payload.sessionId, query: String(payload.query || '') }
  } else if (method === 'cotTranslation.limits') {
    // Optional bundle: a Host without it rejects the generated endpoint and
    // the client simply keeps the original reasoning.
    endpoint = 'cotTranslation/limits'
    args = {}
  } else if (method === 'cotTranslation.translate') {
    const language = typeof payload?.targetLanguage === 'string' ? payload.targetLanguage : ''
    if (typeof payload?.text !== 'string' || !payload.text || payload.text.length > 20000
      || !/^(?:auto|[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*)$/.test(language)) {
      return legacyEnvelope(rpcId, modernError('Invalid translation request.', 'cotTranslation/invalid-request'))
    }
    endpoint = 'cotTranslation/translate'
    args = { request: {
      text: payload.text,
      targetLanguage: language,
      ...(typeof payload.sessionId === 'string' && payload.sessionId.length > 0 && payload.sessionId.length <= 256 ? { sessionId: payload.sessionId } : {}),
      ...(['google', 'bing', 'deepseek-account', 'deepseek-official'].includes(payload.provider) ? { provider: payload.provider } : {}),
      ...(typeof payload.sourceLanguage === 'string' && payload.sourceLanguage.length > 0 && payload.sourceLanguage.length <= 32 ? { sourceLanguage: payload.sourceLanguage } : {}),
    } }
  } else if (method.startsWith('goal.')) {
    const verb = method.slice('goal.'.length)
    if (!['create', 'edit', 'pause', 'resume', 'complete', 'clear'].includes(verb)) return legacyFallback('no generated RPC adapter')
    endpoint = 'goals/' + verb
    args = verb === 'create'
      ? { agentId: payload.sessionId, request: { objective: payload.objective, ...(payload.maxGoalRounds === undefined ? {} : { maxGoalRounds: payload.maxGoalRounds }) } }
      : { agentId: payload.sessionId, ref: payload.ref, ...(verb === 'edit' ? { request: { ...(payload.objective === undefined ? {} : { objective: payload.objective }), ...(payload.maxGoalRounds === undefined ? {} : { maxGoalRounds: payload.maxGoalRounds }) } } : {}) }
    transform = value => verb === 'create'
      ? value
      : verb === 'clear'
        ? { cleared: true }
        : { ref: { id: value?.id, revision: value?.revision } }
  } else if (method === 'subagent.list') {
    endpoint = 'subagents/list'
    args = { parentSessionId: payload.parentSessionId }
  } else if (method === 'subagent.interrupt') {
    if (typeof payload.childSessionId !== 'string' || !payload.childSessionId.trim() || payload.childSessionId.length > 256) {
      return legacyEnvelope(rpcId, modernError('A valid child session is required', 'subagent/invalid-target'))
    }
    endpoint = 'subagents/interruptByUser'
    args = { childSessionId: payload.childSessionId }
  } else if (method === 'settings.describe') {
    endpoint = 'settings/describe'
    args = {}
  } else if (method === 'settings.mutate') {
    endpoint = 'settings/mutate'
    args = { ns: payload.ns, ops: payload.ops, expectedRevision: payload.expectedRevision }
  } else if (method === 'settings.openDocument') {
    endpoint = 'settings/openSettingsDocument'
    args = {}
  } else if (method.startsWith('credentials.')) {
    const verb = method.slice('credentials.'.length)
    if (!['describe', 'set', 'unset'].includes(verb)) return legacyFallback('no generated RPC adapter')
    endpoint = 'credentials/' + verb
    args = verb === 'describe' ? { refs: payload.refs } : verb === 'set' ? { ref: payload.ref, value: payload.value } : { ref: payload.ref }
    if (verb !== 'describe') transform = () => ({})
  } else if (method === 'llm.providers') {
    endpoint = 'llm/listConfigurableProviders'
    args = {}
    transform = values => ({ providers: (Array.isArray(values) ? values : []).map(entry => ({
      provider: entry.provider,
      displayName: entry.displayName,
      settingsNs: entry.settingsNs,
      settingsPath: entry.settingsPath || [],
      active: true,
      ...(entry.declared === undefined ? {} : { declared: entry.declared }),
    })) })
  } else if (method === 'llm.discoverModels') {
    endpoint = 'llm/discoverModels'
    args = {
      settingsNs: payload.settingsNs,
      request: Object.fromEntries(Object.entries(payload).filter(([key, value]) => key !== 'settingsNs' && value !== undefined)),
    }
    transform = models => ({ models: Array.isArray(models) ? models : [] })
  } else {
    return legacyFallback('no generated RPC adapter')
  }

  // Translation may wait on a provider call or Session activation; it gets its own
  // deadline instead of the generic upstream RPC bound.
  const operationSignal = method === 'cotTranslation.translate' ? AbortSignal.timeout(120000) : method === 'session.search' ? readSignal : undefined
  let response = method === 'session.history' ? await readModernSessionPage(args.request, rpcId, readSignal) : await callUpstreamRemote(endpoint, args, rpcId, operationSignal)
  if (method === 'session.search' && !response.body?.result?.ok) {
    const code = response.body?.result?.error?.code ?? response.body?.error?.code ?? response.body?.error
    const missing = modernRouteMissing(response) && (code
      ? UNMOUNTED_METHOD_ERROR_CODES.has(code) || code === 'not-found' && !response.body?.result
      : [404, 405, 501].includes(response.status))
    if (missing) {
      const reply = await readModernSessionSearch(args, rpcId, readSignal)
      if (reply) return reply
      return legacyFallback('session search unavailable')
    }
    return response.body?.result ? response.body : legacyEnvelope(rpcId, modernError('DSH session search failed (HTTP ' + response.status + ')', typeof code === 'string' ? code : undefined))
  }
  let receiptStage = 'modern-request'
  if (method === 'session.models' && modernRouteMissing(response)) {
    // DSH 0.2 and earlier only served the catalog on session/modelCatalog. Retry
    // that route once; a business or permission error from either route is final.
    const legacyCatalog = await callUpstreamRemote('session/modelCatalog', args, rpcId)
    if (!modernRouteMissing(legacyCatalog)) response = legacyCatalog
    else recordCompatibility('models-catalog-route-missing', { method, status: response.status, detail: 'session/modelCatalog ' + (Number(legacyCatalog.status) || 0) })
  }
  if (method.startsWith('schedule.')) {
    if (response.status === 403 || modernResponseNeedsLegacyFallback(response)) return legacyEnvelope(rpcId, hostStateError(response, 'schedule/unsupported'))
    if (method === 'schedule.list' && response.body?.result?.error?.code === 'gateway/input-invalid') {
      return legacyEnvelope(rpcId, modernError('This Host does not support the paginated Schedule contract.', 'schedule/unsupported'))
    }
    if (response.body?.result?.ok && (response.body.result.value?.code || (method === 'schedule.list' && !Array.isArray(response.body.result.value?.items)))) {
      const code = response.body.result.value?.code || 'schedule/unsupported'
      return legacyEnvelope(rpcId, modernError(code, code))
    }
  }
  if (method === 'session.updateQueue' && response.status === 403) return legacyEnvelope(rpcId, hostStateError(response))
  if (strictReceipt && ((response.status >= 500 && response.status !== 501) || (typeof response.body?.result?.ok !== 'boolean' && ![404,405,501].includes(response.status)))) throw Object.assign(new Error('upstream-uncertain'), { httpStatus: response.status, receiptCategory: response.status >= 500 ? 'upstream-http' : 'invalid-response', receiptStage })
  if (method === 'session.prompt' && imageAdmissionRejected(response.body)) {
    let bridged
    try {
      bridged = await bridgeVisionPrompt(args.request)
    } catch (error) {
      // The original image request was explicitly rejected and no replacement
      // prompt has been submitted. Preparation failure is a known rejection.
      return legacyEnvelope(rpcId, modernError(error.message, 'image-vision-failed', { reason: error.code }))
    }
    if (bridged) {
      receiptStage = 'vision-submit'
      try { response = await callUpstreamRemote(endpoint, { ...args, request: bridged }, rpcId) }
      catch (error) { if (error && typeof error === 'object') error.receiptStage = receiptStage; throw error }
    }
  }
  if (method === 'subagent.interrupt' && modernResponseNeedsLegacyFallback(response)) {
    // A valid RPC rejection or an uncertain write must never be replayed.
    endpoint = 'subagents/interruptByParent'
    response = await callUpstreamRemote(endpoint, {
      childSessionId: payload.childSessionId, parentSessionId: payload.parentSessionId, mode: payload.mode,
    }, rpcId)
  }
  if (method === 'subagent.list' && modernResponseNeedsLegacyFallback(response)) {
    // DSH 0.2 removed subagents/list; discovery is now a non-activating
    // read of the parent's durable catalog and each child's projections.
    const parent = await callUpstreamRemote('session/projections', { request: { sessionId: payload.parentSessionId } }, rpcId)
    if (modernResponseNeedsLegacyFallback(parent)) return legacyFallback('generated subagent catalog unavailable')
    if (!parent.body?.result?.ok) return parent.body || legacyEnvelope(rpcId, modernError('DSH subagent catalog read failed'))
    if (parent.body.result.value?.kind === 'migration-required') return legacyEnvelope(rpcId, modernError('Open the source session in DSH to complete migration, then refresh.', 'session/migration-required', { sessionId: payload.parentSessionId }))
    const catalog = parent.body.result.value?.values?.subagentCatalog
    if (!Array.isArray(catalog)) return legacyEnvelope(rpcId, modernError('DSH did not expose a subagent catalog projection', 'subagent/projections-unavailable'))
    await refreshModernSessions()
    const entries = await Promise.all(catalog.map(async child => {
      if (!['one-shot', 'continuable'].includes(child.mode)) return { kind: 'diagnostic', id: child.id, ...(child.label === undefined ? {} : { label: child.label }), reason: child.mode === 'external' ? 'external' : 'unsupported' }
      try {
        const read = await callUpstreamRemote('session/projections', { request: { sessionId: child.id } })
        if (!read.body?.result?.ok || !read.body.result.value) return { kind: 'diagnostic', id: child.id, reason: 'unavailable' }
        if (read.body.result.value.kind === 'migration-required') return { kind: 'diagnostic', id: child.id, ...(child.label === undefined ? {} : { label: child.label }), reason: 'migration-required' }
        const values = read.body.result.value.values
        const identity = values?.subagent
        if (!identity || identity.mode !== child.mode) return { kind: 'diagnostic', id: child.id, reason: 'corrupt' }
        const timing = values.subagentTiming
        const running = !!modernState.sessions.get(child.id)?.running || !!timing?.active
        const duration = timing?.settledMs + (timing?.active ? Math.max(0, timing.active.through - timing.active.since) : 0)
        return { kind: 'child', id: child.id, mode: identity.mode,
          ...(typeof child.name === 'string' && child.name ? { name: child.name } : {}),
          ...(identity.label || child.label ? { label: identity.label || child.label } : {}),
          activity: running ? 'running' : 'inactive',
          ...(Number.isFinite(duration) && duration >= 0 ? { durationMs: duration } : {}),
          ...(!running && timing?.lastTurnCompleted === true ? { completed: true } : {}),
          hasChildren: Array.isArray(values.subagentCatalog) && values.subagentCatalog.length > 0 }
      } catch { return { kind: 'diagnostic', id: child.id, reason: 'unavailable' } }
    }))
    const { values, asOfSeq } = parent.body.result.value
    return legacyEnvelope(rpcId, { ok: true, value: { entries, parentAvailable: !!modernState.sessions.get(payload.parentSessionId)?.agentAvailable,
      ...(values?.agentTeam ? { agentTeam: values.agentTeam, teamSeq: asOfSeq } : {}) } })
  }
  if (strictReceipt && ((response.status >= 500 && response.status !== 501) || (typeof response.body?.result?.ok !== 'boolean' && ![404,405,501].includes(response.status)))) throw Object.assign(new Error('upstream-uncertain'), { httpStatus: response.status, receiptCategory: response.status >= 500 ? 'upstream-http' : 'invalid-response', receiptStage })
  if (modernResponseNeedsLegacyFallback(response)) {
    if (method === 'session.continue') return legacyEnvelope(rpcId, modernError('This Host cannot continue generation.', 'session/continuation-unavailable'))
    return legacyFallback(`generated RPC ${endpoint || 'session/events'} unavailable`)
  }
  if (!response.body?.result?.ok) {
    if (migrationFailure(response)) return migrationReply()
    recordCompatibility('generated-rpc-error', { method, status: response.status, detail: remoteFailureKind(response) })
    return response.body || legacyEnvelope(rpcId, modernError(`DSH ${endpoint || 'session/events'} returned no JSON response`))
  }
  if (creationHost && creationHost === UPSTREAM) {
    const id = response.body.result.value?.sessionId
    if (typeof id === 'string' && id && id.length <= 256 &&
        (payload.workspaceId == null || typeof payload.workspaceId === 'string' && payload.workspaceId.length <= 256)) {
      recentRemoteSessions.set(id, { workspaceId: payload.workspaceId || '', at: Date.now() })
      if (recentRemoteSessions.size > 128) recentRemoteSessions.delete(recentRemoteSessions.keys().next().value)
    }
  }
  return legacyEnvelope(rpcId, { ok: true, value: transform(response.body.result.value) })
}

function wsAccept(key) {
  return crypto.createHash('sha1').update(String(key || '') + WS_GUID).digest('base64')
}

function encodeWsText(text) {
  const payload = Buffer.from(String(text), 'utf8')
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  if (payload.length < 65536) {
    const header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(payload.length, 2)
    return Buffer.concat([header, payload])
  }
  const header = Buffer.alloc(10)
  header[0] = 0x81
  header[1] = 127
  header.writeBigUInt64BE(BigInt(payload.length), 2)
  return Buffer.concat([header, payload])
}

function rememberCollectorReplay(kind, full, raw) {
  const payload = full?.payload
  if (!payload || typeof payload !== 'object') return
  const replay = collectorReplay[kind]
  let key = ''
  if (payload.type === 'session/subscribed' && payload.sessionId) key = `session:${payload.sessionId}`
  else if (payload.type === 'session/reasoning' && payload.sessionId) key = `reasoning:${payload.sessionId}`
  else if (payload.type === 'session/queue' && payload.sessionId) key = `queue:${payload.sessionId}`
  else if (payload.type === 'session/jobs' && payload.sessionId) key = `jobs:${payload.sessionId}`
  else if (payload.type === 'approval/requested' && payload.approvalId) key = `approval:${payload.approvalId}`
  else if (payload.type === 'question/requested' && full.rpcId) key = `question:${full.rpcId}`
  else if (payload.type === 'approval/resolved' && payload.approvalId) replay.delete(`approval:${payload.approvalId}`)
  else if (payload.type === 'question/resolved' && payload.questionRpcId) replay.delete(`question:${payload.questionRpcId}`)
  else if (payload.type === 'host/session-removed' && payload.sessionId) {
    replay.delete(`session:${payload.sessionId}`)
    for (const prefix of ['session:', 'reasoning:', 'queue:', 'jobs:']) collectorReplay.mux.delete(prefix + payload.sessionId)
  }
  if (!key) return
  replay.delete(key)
  replay.set(key, raw)
  while (replay.size > 500) replay.delete(replay.keys().next().value)
}

function broadcastCollectorFrame(kind, raw) {
  const state = eventCollectorState[kind]
  const frame = encodeWsText(raw)
  for (const socket of collectorClients[kind]) {
    if (socket.destroyed || !socket.writable) {
      collectorClients[kind].delete(socket)
      continue
    }
    // A slow phone must not retain an unbounded queue on the host. Reconnection
    // restores the baseline/history; committed events are never selectively dropped.
    if (socket.writableLength + frame.length > WS_CLIENT_BUFFER_MAX) {
      collectorClients[kind].delete(socket)
      socket.destroy()
      continue
    }
    try { socket.write(frame) } catch { try { socket.destroy() } catch {} }
  }
  state.clients = collectorClients[kind].size
  state.framesBroadcast++
  state.lastBroadcastAt = Date.now()
}

function pushEvent(kind, full, raw = JSON.stringify(full)) {
  if (!eventBuffers[kind] || !full || typeof full !== 'object') return
  if (kind === 'host' && ['host/session-status', 'host/agent-error'].includes(full.payload?.type)) {
    // One delivery identity for the same host lifecycle event over WS and poll.
    // Upstream rpcId may identify a stream and must not be used as an event ID.
    full = { ...full, remoteEventId: `${EVENT_STREAM_EPOCH}:${kind}:${eventNextSeq[kind]}` }
    raw = JSON.stringify(full)
  }
  if (eventCollectorState[kind]) eventCollectorState[kind].lastEventAt = Date.now()
  const buf = eventBuffers[kind]
  const size = Buffer.byteLength(raw), record = { seq: eventNextSeq[kind]++, ts: Date.now(), event: JSON.parse(raw) }
  Object.defineProperty(record, 'bytes', { value: size })
  buf.push(record); buf.retainedBytes = (buf.retainedBytes || 0) + size
  // Evict whole records, never alter message content. Keep the newest complete
  // event even if it alone exceeds the target budget; cursor gaps trigger reset.
  while (buf.length > 1 && (buf.length > EVENT_BUFFER_MAX || buf.retainedBytes > EVENT_BUFFER_MAX_BYTES)) buf.retainedBytes -= buf.shift().bytes
  offerHarmonyPush(kind, full)
  rememberCollectorReplay(kind, full, raw)
  broadcastCollectorFrame(kind, raw)
  fanOutEventStream(kind, record)
  flushEventPollWaiters(kind)
}

function replayFrames(kind) {
  return [...collectorReplay[kind].values()].map(raw => {
    try { return JSON.parse(raw) } catch { return null }
  }).filter(Boolean)
}

// Narrow replay for clients that persist a `since` cursor. `baseline` is only
// sent on the first request or after a reset, so an incrementally polling
// client would otherwise never see a request whose reminder was not delivered
// (permission denied, notification cleared, service restart). Only the two
// still-pending request kinds are exposed; resolved entries are already removed
// by rememberCollectorReplay().
function collectorPendingFrames(kind) {
  return replayFrames(kind).filter(frame => {
    const type = frame?.payload?.type
    return type === 'approval/requested' || type === 'question/requested'
  })
}

function eventPollPayload(kind, since, waitSupported = false, epoch = '', withPending = false) {
  const buf = eventBuffers[kind]
  const events = buf.filter(r => r.seq > since)
  const latestSeq = buf.length ? buf[buf.length - 1].seq : 0
  const truncated = buf.length > 0 && since < buf[0].seq - 1
  const reset = !!epoch && epoch !== EVENT_STREAM_EPOCH || latestSeq < since || truncated
  const baseline = since === 0 || reset ? replayFrames(kind) : []
  const payload = { ok: true, kind, epoch: EVENT_STREAM_EPOCH, since, latestSeq, truncated, reset, waitSupported,
    baseline, events: reset ? buf.slice() : events }
  // pending=1 is an additive snapshot: it is not part of the incremental
  // events/latestSeq/reset contract and must not wake or short-circuit a long
  // poll (otherwise a client that keeps receiving the same pending request
  // would spin). Default responses keep exactly the old shape.
  if (withPending) payload.pending = collectorPendingFrames(kind)
  return payload
}

function hostTaskResume(query, latestSeq) {
  const rawSince = query.get('taskSince')
  if (query.get('taskEpoch') !== EVENT_STREAM_EPOCH || !/^(0|[1-9]\d*)$/.test(rawSince ?? '')) return undefined
  const since = Number(rawSince)
  const buffer = eventBuffers.host
  if (!Number.isSafeInteger(since) || since > latestSeq || (buffer.length && since < buffer[0].seq - 1)) return undefined
  const events = []
  for (const record of buffer) {
    if (record.seq <= since) continue
    const payload = record.event?.payload
    if (typeof payload?.sessionId !== 'string' || !payload.sessionId || payload.sessionId.length > 1024 || payload.replay === true) continue
    const { type, sessionId, running } = payload
    if (type !== 'host/agent-error' && type !== 'host/session-removed' &&
      (type !== 'host/session-status' || typeof running !== 'boolean')) continue
    if (events.length >= 128) return undefined
    events.push({ seq: record.seq, event: {
      remoteEventId: record.event.remoteEventId,
      payload: { type, sessionId, ...(type === 'host/session-status' && { running }) }
    } })
  }
  return { since, events }
}

function inboxSubscription(req, url, kind) {
  const notice = req.headers['x-dsh-remote-inbox-notice']
  if (kind !== 'mux' || req.quickTunnel || !/^[a-f0-9]{64}$/.test(notice || '')) return
  const token = tokenOf(req, url)
  if (!token) return
  const auth = inboxAuthHash(token)
  const current = fileInbox.notices(auth, notice)
  // Older clients omit the cursor. They still get woken by the next change.
  const cursor = req.headers['x-dsh-remote-inbox-since']
  const previous = cursor === '-' ? '' : /^[a-f0-9]{24}(,[a-f0-9]{24}){0,19}$/.test(cursor || '') ? cursor : current
  return { auth, notice, current, previous }
}

// A change to one inbox must never wake a different device's idle connection.
// Run only after the snapshot is durable. The response path rechecks authorization.
function wakeInboxPolls(auth, notice) {
  for (const waiter of eventPollWaiters.mux) {
    const inbox = waiter.inbox
    if (!inbox || (auth && auth !== inbox.auth) || (notice && notice !== inbox.notice)) continue
    const next = fileInbox.notices(inbox.auth, inbox.notice)
    if (next !== undefined && next !== (inbox.previous ?? '')) finishEventPollWaiter(waiter)
  }
}

function sendEventPollResponse(waiter, payload) {
  if (waiter.req.destroyed || waiter.res.destroyed) return
  const row = waiter.req.webSession
  if ((row && webSessions.get(row.key) !== row) || !authorized(waiter.req,waiter.url)) return waiter.res.destroy()
  const inbox = waiter.inbox
  if (inbox) payload.inboxPending = fileInbox.notices(inbox.auth, inbox.notice)
  cors(waiter.res)
  sendHttpBody(waiter.res, 200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  }, JSON.stringify(payload), true)
}

function finishEventPollWaiter(waiter, send = true) {
  if (!eventPollWaiters[waiter.kind]?.delete(waiter)) return
  clearTimeout(waiter.timer)
  if (send) sendEventPollResponse(waiter, eventPollPayload(waiter.kind, waiter.since, true, waiter.epoch, waiter.withPending))
}

function flushEventPollWaiters(kind) {
  for (const waiter of [...eventPollWaiters[kind]]) {
    const payload = eventPollPayload(kind, waiter.since, true, waiter.epoch)
    if (payload.events.length || payload.reset) finishEventPollWaiter(waiter, true)
  }
}

// ---------- 事件流（SSE） ----------
// A long-lived stream removes the per-round handshake of the long poll and gives
// a native foreground service a transport that is independent of the WebView.
// Frames reuse the poll payload contract so a client can switch transports and
// keep the same `since` cursor.
const eventStreamClients = { mux: new Set(), host: new Set() }
const EVENT_STREAM_HEARTBEAT_MS = durationEnv('GATEWAY_EVENT_STREAM_HEARTBEAT_MS', 15000, 5000, 60000)
const EVENT_STREAM_MAX_CLIENTS = durationEnv('GATEWAY_EVENT_STREAM_MAX_CLIENTS', 32, 1, 512)
const EVENT_STREAM_BUFFER_MAX = 512 * 1024

function sendEventStreamFrame(res, event, payload) {
  if (res.destroyed || res.writableEnded) return false
  // A phone that stops reading must not retain an unbounded host queue; it
  // reconnects with its cursor and replays from the buffer instead.
  if (res.writableLength > EVENT_STREAM_BUFFER_MAX) return false
  try {
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n')
    return true
  } catch { return false }
}

function dropEventStreamClient(client) {
  const set = eventStreamClients[client.kind]
  if (!set || !set.delete(client)) return
  clearInterval(client.heartbeat)
  try { client.res.end() } catch {}
}

function fanOutEventStream(kind, record) {
  const set = eventStreamClients[kind]
  if (!set?.size) return
  const payload = { ok: true, kind, epoch: EVENT_STREAM_EPOCH, since: record.seq - 1,
    latestSeq: record.seq, truncated: false, reset: false, waitSupported: true,
    baseline: [], events: [record] }
  for (const client of [...set]) {
    if (!sendEventStreamFrame(client.res, 'batch', payload)) dropEventStreamClient(client)
  }
}

function serveEventStream(req, res, url) {
  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204)
    res.end()
    return
  }
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET, OPTIONS' })
    res.end()
    return
  }
  if (!authorized(req, url)) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    cors(res)
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  const kind = url.searchParams.get('kind')
  if (kind !== 'mux' && kind !== 'host') {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'bad-kind', detail: 'kind 必须是 mux 或 host' }))
    return
  }
  trackWebStream(req, res)
  if (eventStreamClients[kind].size >= EVENT_STREAM_MAX_CLIENTS) {
    cors(res)
    res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'too-many-streams' }))
    return
  }
  const sinceRaw = url.searchParams.get('since')
  const since = sinceRaw === null ? 0 : Number(sinceRaw)
  if (!Number.isSafeInteger(since) || since < 0) {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'bad-since', detail: 'since 必须是非负整数' }))
    return
  }
  const epoch = String(url.searchParams.get('epoch') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 96)
  const withPending = url.searchParams.get('pending') === '1'
  const device = touchDevice(req)
  device.sockets.add(res)
  res.once('close', () => device.sockets.delete(res))
  cors(res)
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  res.write(':connected\n\n')
  // Replay under the same reset/baseline rules as the incremental poll so a
  // client that switches transports keeps exactly one cursor.
  sendEventStreamFrame(res, 'batch', eventPollPayload(kind, since, true, epoch, withPending))
  const client = { kind, req, res, heartbeat: null }
  eventStreamClients[kind].add(client)
  client.heartbeat = setInterval(() => {
    if (res.destroyed || res.writableEnded) { dropEventStreamClient(client); return }
    try {
      // Keeps proxies and the device "online" bookkeeping alive without events.
      res.write(':hb\n\n')
      touchDevice(req)
    } catch { dropEventStreamClient(client) }
  }, EVENT_STREAM_HEARTBEAT_MS)
  client.heartbeat.unref?.()
  const closed = () => dropEventStreamClient(client)
  req.once('close', closed)
  res.once('close', closed)
  res.once('error', closed)
}

function serveWsTicket(req, res, url) {
  if (req.method === 'OPTIONS') {
    cors(res, req)
    res.writeHead(204)
    res.end()
    return
  }
  if (req.method !== 'POST' && req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET, POST' })
    res.end()
    return
  }
  if (!authorized(req, url)) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    cors(res, req)
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  cors(res, req)
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify({ ok: true, ...issueWsTicket(req.dshRemoteAuth, req.webSession?.key) }))
}

function serveEventPoll(req, res, url) {
  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204)
    res.end()
    return
  }
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET, OPTIONS' })
    res.end()
    return
  }
  if (!authorized(req, url)) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    cors(res)
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  const device = touchDevice(req)
  const kind = url.searchParams.get('kind')
  if ((kind === 'mux' || kind === 'host') && url.searchParams.has('wsProbe')) {
    const id = url.searchParams.get('stream'), nonce = url.searchParams.get('wsProbe')
    const socket = /^[a-f0-9]{32}$/.test(id || '') && /^[a-f0-9]{32}$/.test(nonce || '')
      ? continuitySockets.get(continuityKey(req.dshRemoteAuth, kind, id)) : null
    const frame = socket && encodeWsText(JSON.stringify({ type: 'relay/ws-probe', nonce }))
    const available = socket?.writable && !socket.destroyed && socket.writableLength + frame.length <= WS_CLIENT_BUFFER_MAX
    if (available) socket.write(frame)
    cors(res)
    res.writeHead(available ? 204 : 404, { 'cache-control': 'no-store' })
    res.end()
    return
  }
  if (kind !== 'mux' && kind !== 'host') {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'bad-kind', detail: 'kind 必须是 mux 或 host' }))
    return
  }
  if (url.searchParams.get('check') === '1') {
    cors(res)
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    const stream = url.searchParams.get('fallback') === '1' && !req.quickTunnel && !relayHost.isRelayRequest(req)
    res.end(JSON.stringify({ ok: true, kind, check: true, ...(stream ? { eventsStream: 1 } : {}) }))
    return
  }
  const sinceRaw = url.searchParams.get('since')
  const since = sinceRaw === null ? 0 : Number(sinceRaw)
  if (!Number.isSafeInteger(since) || since < 0) {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'bad-since', detail: 'since 必须是非负整数' }))
    return
  }
  const waitRaw = url.searchParams.get('wait')
  const requestedWait = waitRaw === null ? 0 : Number(waitRaw)
  if (!Number.isFinite(requestedWait) || requestedWait < 0) {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'bad-wait', detail: 'wait 必须是非负数字' }))
    return
  }
  const pendingRaw = url.searchParams.get('pending')
  if (pendingRaw !== null && pendingRaw !== '0' && pendingRaw !== '1') {
    cors(res)
    res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'bad-pending', detail: 'pending 只能是 0 或 1' }))
    return
  }
  const withPending = pendingRaw === '1'
  const wait = Math.min(Math.floor(requestedWait), EVENT_POLL_WAIT_MAX)
  const waitSupported = wait > 0 && EVENT_POLL_WAIT_MAX > 0
  const epoch = String(url.searchParams.get('epoch') || '').slice(0, 80)
  const payload = eventPollPayload(kind, since, waitSupported, epoch, withPending)
  // Pending replay is not a wake-up condition: answering an empty long poll
  // immediately with the same still-pending snapshot would make the client
  // re-request in a tight loop. It is attached when the poll would return anyway.
  const inbox = inboxSubscription(req, url, kind)
  const inboxChanged = inbox?.current !== undefined && inbox.current !== inbox.previous
  if (inboxChanged || payload.events.length || payload.reset || payload.baseline.length || wait <= 0 || EVENT_POLL_WAIT_MAX <= 0) {
    if (inbox) payload.inboxPending = inbox.current
    cors(res)
    sendHttpBody(res, 200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }, JSON.stringify(payload), true)
    return
  }
  const waiter = { req, res, url, kind, since, epoch, withPending, inbox, timer: null }
  trackWebStream(req,res)
  device.sockets.add(res)
  res.once('close', () => {
    device.sockets.delete(res)
    finishEventPollWaiter(waiter,false)
  })
  eventPollWaiters[kind].add(waiter)
  waiter.timer = setTimeout(() => finishEventPollWaiter(waiter, true), wait)
  waiter.timer.unref?.()
  req.once('close', () => finishEventPollWaiter(waiter, false))
  // 事件可能刚好在首次检查和加入等待集合之间到达，加入后再检查一次避免漏唤醒。
  if (eventPollPayload(kind, since, true, epoch).events.length) finishEventPollWaiter(waiter, true)
}

/** 网关自带上游事件采集：mux/host 各一条 WS，断线自动重连。 */
function startEventCollector(kind) {
  if (typeof WebSocket !== 'function') return null
  const state = eventCollectorState[kind]
  let ws = null
  let stopped = false
  let retryTimer = null
  let connectTimer = null
  const scheme = UPSTREAM.protocol === 'https:' ? 'wss' : 'ws'
  const url = `${scheme}://${UPSTREAM_AUTHORITY}/api/events.${kind}?client=web`
  const schedule = () => {
    if (stopped || retryTimer) return
    const attempt = state.attempt++
    const base = Math.min(1500 * Math.pow(2, attempt), 60000)
    const delay = Math.round(base * (0.8 + Math.random() * 0.4))
    retryTimer = setTimeout(() => { retryTimer = null; connect() }, delay)
    retryTimer.unref?.()
  }
  const connect = () => {
    if (stopped) return
    let current
    try {
      const headers = dshUpstreamHeaders()
      current = Object.keys(headers).length ? new WebSocket(url, { headers }) : new WebSocket(url)
      ws = current
    } catch (err) {
      state.lastError = String(err?.message || err)
      state.connected = false
      state.reconnects++
      schedule()
      return
    }
    let finished = false
    const clearConnectTimer = () => {
      if (connectTimer) clearTimeout(connectTimer)
      connectTimer = null
    }
    // Node WebSocket 在 CONNECTING 阶段失败时可能只触发 error，
    // 调用 close() 后不保证再触发 close。每次尝试因此必须有一个
    // 幂等的收口，任何 error/close/timeout 都只安排一次重连。
    const finishAndRetry = (closeCode = 0, closeReason = '') => {
      if (finished) return
      finished = true
      clearConnectTimer()
      if (stopped) return
      state.connected = false
      state.lastCloseCode = Number(closeCode) || 0
      state.lastCloseReason = String(closeReason || '')
      if (ws === current) ws = null
      state.reconnects++
      schedule()
    }
    connectTimer = setTimeout(() => {
      if (!finished && ws === current && current.readyState === 0) {
        state.lastError = 'websocket connect timeout'
        finishAndRetry()
        try { current.close() } catch {}
      }
    }, WS_UPGRADE_TIMEOUT_MS)
    connectTimer.unref?.()
    current.onopen = () => {
      if (finished || ws !== current || stopped) {
        try { current.close() } catch {}
        return
      }
      clearConnectTimer()
      state.connected = true
      state.lastConnectAt = Date.now()
      state.lastError = ''
      state.attempt = 0
    }
    current.onmessage = (ev) => {
      if (stopped) return
      try {
        const data = typeof ev.data === 'string' ? ev.data : Buffer.isBuffer(ev.data) ? ev.data.toString() : String(ev.data)
        pushEvent(kind, JSON.parse(data), data)
      } catch {}
    }
    current.onclose = (ev) => {
      finishAndRetry(ev?.code, ev?.reason)
    }
    current.onerror = (err) => {
      if (finished || stopped) return
      state.lastError = String(err?.error?.message || err?.message || 'websocket error')
      finishAndRetry()
      try { current.close() } catch {}
    }
  }
  connect()
  return {
    kind,
    reconnectNow() {
      if (stopped || state.connected || ws?.readyState === 0) return
      clearTimeout(retryTimer)
      retryTimer = null
      state.attempt = 0
      connect()
    },
    close() {
      stopped = true
      clearTimeout(retryTimer)
      clearTimeout(connectTimer)
      retryTimer = null
      connectTimer = null
      try { ws?.close() } catch {}
    }
  }
}

function legacyPush(kind, payload, rpcId = crypto.randomUUID()) {
  pushEvent(kind, { rpcId, payload })
}

function requestModernSessionStream(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 500) return
  // Current clients refresh visible history every 15s. Keep bounded, expiring demand
  // without changing their protocol or opening history just because it was listed.
  const interests = modernState.sessionInterests
  interests.delete(sessionId)
  interests.set(sessionId, Date.now() + 90000)
  while (interests.size > 8) interests.delete(interests.keys().next().value)
  eventCollectors.mux?.syncSessions?.()
}

function modernSessionStreamAvailable(sessionId) {
  const summary = modernState.sessions.get(sessionId)
  // DSH follow promotes a cold ordinary session to a writable Agent. Only observe
  // sessions already activated by the host/user; history itself stays a cold read.
  return !!summary && (summary.agentAvailable === true || summary.running === true)
    && summary.origin !== 'subagent' && summary.formatStatus !== 'migration-required'
    && (modernState.sessionFailures?.get(sessionId)?.until || 0) <= Date.now()
}

function openModernSessionStream(ws, sessionId, streams = { session: 'session:' + sessionId, jobs: 'jobs:' + sessionId }) {
  if (ws.readyState !== 1 || !modernSessionStreamAvailable(sessionId)) return null
  try {
    ws.send(JSON.stringify({
      type: 'open', streamId: streams.session, endpoint: 'session/follow',
      payload: { args: { request: { address: { kind: 'session', sessionId }, assistantStream: true } } },
    }))
    ws.send(JSON.stringify({
      type: 'open', streamId: streams.jobs, endpoint: 'job/list',
      payload: { args: { request: { sessionId } } },
    }))
    return streams
  } catch {
    // A carrier closing during the history response must not fail the cold read.
    for (const streamId of Object.values(streams)) try { ws.send(JSON.stringify({ type: 'cancel', streamId })) } catch {}
    return null
  }
}

function forgetModernSessionStream(sessionId) {
  modernState.followedSessions.delete(sessionId)
  modernState.sessionCursors.delete(sessionId)
  modernState.assistantStreams.delete(sessionId)
  for (const prefix of ['session:', 'reasoning:', 'jobs:']) collectorReplay.mux.delete(prefix + sessionId)
}

function syncModernSessionStreams(ws, opened) {
  const interests = modernState.sessionInterests, now = Date.now()
  for (const [sessionId, until] of interests) if (until <= now) interests.delete(sessionId)
  for (const [sessionId, streams] of opened) {
    if (interests.has(sessionId) && modernSessionStreamAvailable(sessionId)) continue
    if (ws?.readyState === 1) for (const streamId of Object.values(streams)) {
      try { ws.send(JSON.stringify({ type: 'cancel', streamId })) } catch {}
    }
    opened.delete(sessionId)
    forgetModernSessionStream(sessionId)
  }
  if (ws?.readyState !== 1) return
  for (const sessionId of interests.keys()) {
    if (opened.has(sessionId) || !modernSessionStreamAvailable(sessionId)) continue
    // Cancellation completes asynchronously at DSH. A fresh stream id allows a
    // quick revisit without colliding with a still-closing invocation or its frames.
    const key = crypto.randomUUID()
    const streams = openModernSessionStream(ws, sessionId, { session: 'session:' + key, jobs: 'jobs:' + key })
    if (streams) { opened.set(sessionId, streams); modernState.followedSessions.add(sessionId) }
  }
}

function handleModernStreamFailure(ws, frame, observedSessionId = '', streams) {
  const text = String(frame.error?.message || '')
  const streamId = String(frame.streamId || '')
  const sessionId = observedSessionId || (streamId.startsWith('session:') ? streamId.slice(8) : streamId.startsWith('jobs:') ? streamId.slice(5)
    : text.match(/failed to observe session ["']([^"']+)["']/i)?.[1])
  if (!sessionId || !modernState.sessions.has(sessionId)) return false
  const migration = /cannot safely transform unclassified message source|migration-required|source v0 artifact remains unchanged/i.test(text + ' ' + frame.error?.code)
  const error = { code: migration ? 'session/migration-required' : 'session/stream-unavailable', message: migration
    ? 'This source session requires migration in DSH. Other sessions remain available.' : 'Live updates for this session are unavailable. Retry this session after checking DSH.' }
  modernState.sessionFailures ||= new Map()
  if (modernState.sessionFailures.size >= 200) modernState.sessionFailures.delete(modernState.sessionFailures.keys().next().value)
  modernState.sessionFailures.set(sessionId, { until: Date.now() + 60000, error })
  for (const id of new Set(streams ? Object.values(streams) : ['session:' + sessionId, 'jobs:' + sessionId, streamId])) if (id) {
    try { ws.send(JSON.stringify({ type: 'cancel', streamId: id })) } catch {}
  }
  legacyPush('mux', { type: 'session/stream-error', sessionId, error })
  return true
}

function applyModernProjection(sessionId, key, value, seq) {
  legacyPush('mux', { type: 'session/projection', sessionId, key, value, seq })
  if (key === 'inbox') {
    // DSH 0.2 stores queue/steer state in the durable Inbox projection.
    legacyPush('mux', { type: 'session/queue', sessionId, items: modernInboxItems(value), seq })
  }
}

function applyModernJobFrame(sessionId, value) {
  if (value?.type === 'rows' && Array.isArray(value.jobs)) {
    legacyPush('mux', { type: 'session/jobs', sessionId, jobs: value.jobs })
  }
}

function applyModernControlFrame(value) {
  if (value?.type === 'baseline') {
    for (const [sessionId, items] of Object.entries(value.value?.queues || {})) {
      legacyPush('mux', { type: 'session/queue', sessionId, items })
    }
    for (const [sessionId, jobs] of Object.entries(value.value?.jobs || {})) {
      legacyPush('mux', { type: 'session/jobs', sessionId, jobs })
    }
    for (const [sessionId, block] of Object.entries(value.value?.projections || {})) {
      for (const [key, projection] of Object.entries(block?.values || {})) {
        applyModernProjection(sessionId, key, projection, block?.asOfSeq ?? 0)
      }
    }
    return
  }
  if (value?.type === 'queue') legacyPush('mux', { type: 'session/queue', sessionId: value.sessionId, items: value.items || [] })
  else if (value?.type === 'jobs') legacyPush('mux', { type: 'session/jobs', sessionId: value.sessionId, jobs: value.jobs || [] })
  else if (value?.type === 'projection') applyModernProjection(value.sessionId, value.key, value.value, value.seq)
}

function applyModernWorkspaceFrame(value) {
  if (value?.type === 'baseline') {
    modernState.workspaces = {
      items: Array.isArray(value.value?.items) ? value.value.items : [],
      archivedSessionIds: Array.isArray(value.value?.archivedSessionIds) ? value.value.archivedSessionIds : [],
      pinnedSessionIds: Array.isArray(value.value?.pinnedSessionIds) ? value.value.pinnedSessionIds : [],
    }
    return
  }
  if (value?.type === 'upsert' && value.workspace) {
    const items = modernState.workspaces.items.filter(item => item.workspaceId !== value.workspace.workspaceId)
    items.push(value.workspace)
    modernState.workspaces = { ...modernState.workspaces, items }
    legacyPush('host', { type: 'host/workspace-changed', workspace: value.workspace })
  } else if (value?.type === 'remove') {
    modernState.workspaces = {
      ...modernState.workspaces,
      items: modernState.workspaces.items.filter(item => item.workspaceId !== value.workspaceId),
    }
    legacyPush('host', { type: 'host/workspace-removed', workspaceId: value.workspaceId })
  } else if (value?.type === 'order') {
    const byId = new Map(modernState.workspaces.items.map(item => [item.workspaceId, item]))
    const ordered = (value.workspaceIds || []).map(id => byId.get(id)).filter(Boolean)
    for (const item of modernState.workspaces.items) if (!value.workspaceIds?.includes(item.workspaceId)) ordered.push(item)
    modernState.workspaces = { ...modernState.workspaces, items: ordered }
    legacyPush('host', { type: 'host/workspace-order-changed', workspaceIds: value.workspaceIds || [] })
  } else if (value?.type === 'archived') {
    modernState.workspaces = { ...modernState.workspaces, archivedSessionIds: value.archivedSessionIds || [] }
    legacyPush('host', { type: 'host/archived-sessions-changed', archivedSessionIds: value.archivedSessionIds || [] })
  } else if (value?.type === 'pinned') {
    modernState.workspaces = { ...modernState.workspaces, pinnedSessionIds: value.pinnedSessionIds || [] }
    legacyPush('host', { type: 'host/pinned-sessions-changed', pinnedSessionIds: value.pinnedSessionIds || [] })
  }
}

// 0.1.5 streams are process-local and have no durable seq. Keep a bounded,
// replaceable preview for HTTP history, polling and late WS clients.
function modernReasoningValue(sessionId) {
  const stream = modernState.assistantStreams.get(sessionId)
  return stream ? { partialReasoning: [...stream.blocks.values()], partialText: [...stream.textBlocks.values()] } : {}
}

function applyModernAssistantStream(sessionId, value, baseline = false) {
  let stream = modernState.assistantStreams.get(sessionId)
  const publish = () => {
    if (stream.textTimer) clearTimeout(stream.textTimer)
    stream.textTimer = null
    if (stream.textDirty) stream.lastTextPublish = Date.now()
    stream.textDirty = false
    legacyPush('mux', { type: 'session/reasoning', sessionId, ...modernReasoningValue(sessionId) })
  }
  const fold = chunk => {
    if (!chunk || !Number.isSafeInteger(chunk.index) || chunk.index < 0 || chunk.index >= 64) return ''
    const kind = chunk.type === 'text-delta' ? 'text' : chunk.type === 'reasoning-delta' ? 'reasoning'
      : chunk.type === 'block-start' ? chunk.blockType : chunk.type === 'block-end' ? chunk.block?.type : ''
    if (kind !== 'text' && kind !== 'reasoning') return ''
    const blocks = kind === 'text' ? stream.textBlocks : stream.blocks
    const item = blocks.get(chunk.index) || { turn: stream.turn, step: stream.step, index: chunk.index, text: '' }
    const text = chunk.type === 'block-start' ? '' : chunk.type === 'block-end' ? String(chunk.block.text ?? chunk.block.content ?? '')
      : item.text + String(chunk.text || '')
    let room = 12000
    if (kind === 'text') {
      for (const [index, block] of blocks) if (index !== chunk.index) room -= block.text.length
    }
    item.text = text.slice(0, Math.max(0, room))
    blocks.set(chunk.index, item)
    return kind
  }
  if (baseline || value?.type === 'start') {
    if (stream?.textTimer) clearTimeout(stream.textTimer)
    const attempt = baseline ? value?.activeAttempt : value
    stream = { revision: value?.revision || 0, attemptId: attempt?.attemptId, turn: attempt?.turn, step: attempt?.step,
      nextIndex: attempt?.nextIndex || 0, blocks: new Map(), textBlocks: new Map(), lastTextPublish: 0 }
    modernState.assistantStreams.set(sessionId, stream)
    for (const record of attempt?.stream || []) {
      if (record.type === 'chunk') fold(record.chunk)
      else if (record.type === 'reasoning-chunks') fold({ type: 'reasoning-delta', index: record.index, text: (record.texts || []).join('') })
    }
    publish()
    return
  }
  if (!stream || value?.revision <= stream.revision) return
  if (value?.revision !== stream.revision + 1 || value.attemptId !== stream.attemptId || value.index !== stream.nextIndex) {
    stream.blocks.clear()
    stream.textBlocks.clear()
    stream.attemptId = undefined
    stream.revision = value?.revision || stream.revision
    publish()
    return
  }
  stream.revision = value.revision
  if (value.type === 'end') {
    stream.blocks.clear()
    stream.textBlocks.clear()
    stream.attemptId = undefined
    publish()
  } else if (value.type === 'chunk') {
    stream.nextIndex++
    const kind = fold(value.chunk)
    if (kind === 'reasoning') publish()
    else if (kind === 'text') {
      stream.textDirty = true
      const delay = 80 - (Date.now() - stream.lastTextPublish)
      if (delay <= 0) publish()
      else if (!stream.textTimer) {
        const owner = stream
        stream.textTimer = setTimeout(() => {
          if (modernState.assistantStreams.get(sessionId) === owner) publish()
        }, delay)
        stream.textTimer.unref?.()
      }
    }
  }
}

function applyModernSessionFrame(sessionId, value) {
  if (value?.type === 'snapshot') {
    modernState.sessionFailures?.delete(sessionId)
    if (value.assistantStream) applyModernAssistantStream(sessionId, value.assistantStream, true)
    modernState.sessionCursors.set(sessionId, value.cursor)
    legacyPush('mux', { type: 'session/subscribed', sessionId, lastSeq: value.cursor })
    for (const record of value.records || []) {
      if (record?.event) legacyPush('mux', { type: 'session/event', sessionId, event: record.event, replay: true })
    }
    for (const [key, projection] of Object.entries(value.projections?.values || {})) {
      applyModernProjection(sessionId, key, projection, value.projections?.asOfSeq ?? value.cursor)
    }
    return
  }
  if (value?.type === 'event' && value.event) {
    modernState.sessionCursors.set(sessionId, value.event.seq)
    legacyPush('mux', { type: 'session/event', sessionId, event: value.event })
  } else if (value?.type === 'assistant-stream') {
    applyModernAssistantStream(sessionId, value.frame)
  }
}

function resolveModernPendingEvent(eventId, cancelled = false) {
  const pending = modernState.pendingEvents.get(eventId)
  if (!pending) return
  modernState.pendingEvents.delete(eventId)
  if (pending.event === 'approval/request') {
    legacyPush('mux', {
      type: 'approval/resolved', sessionId: pending.sessionId, approvalId: eventId,
      outcome: cancelled ? 'cancelled' : pending.outcome,
    })
  } else if (pending.event === 'user-questions/request') {
    legacyPush('mux', {
      type: 'question/resolved', sessionId: pending.sessionId, questionRpcId: eventId,
      outcome: cancelled ? 'cancelled' : 'answered',
    })
  }
}

function applyModernRemoteEvent(ws, value) {
  if (value?.type === 'ready') {
    modernState.eventClientId = value.clientId || ''
    modernState.home = value.host?.home || modernState.home
    const host = value.host || {}
    modernState.hostInfo = { version: typeof host.version === 'string' ? host.version.slice(0, 100) : null,
      cwd: typeof host.cwd === 'string' ? host.cwd.slice(0, 2000) : null,
      attachedSessions: Number.isSafeInteger(host.attachedSessions) && host.attachedSessions >= 0 ? host.attachedSessions : null }
    return
  }
  if (value?.type === 'cancel') {
    resolveModernPendingEvent(value.eventId, true)
    return
  }
  if (value?.type === 'waterfall') {
    const sessionId = value.agentId
    modernState.pendingEvents.set(value.eventId, { event: value.event, sessionId, outcome: '' })
    if (value.event === 'approval/request') {
      legacyPush('mux', {
        type: 'approval/requested', sessionId, approvalId: value.eventId,
        toolName: value.request?.toolName || '',
        ...(value.request?.callId === undefined ? {} : { callId: value.request.callId }),
        ...(value.request?.reason === undefined ? {} : { reason: value.request.reason }),
      }, value.eventId)
    } else if (value.event === 'user-questions/request') {
      legacyPush('mux', { type: 'question/requested', sessionId, questions: value.request?.questions || [] }, value.eventId)
    }
    return
  }
  if (value?.type !== 'emit') return
  const args = value.args || []
  if (value.event === 'api-session/added') {
    const summary = args[0]
    if (summary?.sessionId) {
      modernState.sessions.set(summary.sessionId, summary)
      eventCollectors.mux?.syncSessions?.()
      legacyPush('host', {
        type: 'host/session-added', sessionId: summary.sessionId, blank: !!summary.blank,
        ...(summary.parentSessionId === undefined ? {} : { parentSessionId: summary.parentSessionId }),
        ...(summary.origin === undefined ? {} : { origin: summary.origin }),
        ...(summary.cwd === undefined ? {} : { cwd: summary.cwd }),
      })
    }
  } else if (value.event === 'api-session/removed') {
    modernState.sessions.delete(args[0])
    modernState.sessionInterests.delete(args[0])
    modernState.sessionCursors.delete(args[0])
    modernState.assistantStreams.delete(args[0])
    collectorReplay.mux.delete(`reasoning:${args[0]}`)
    collectorReplay.mux.delete(`session:${args[0]}`)
    collectorReplay.mux.delete(`queue:${args[0]}`)
    collectorReplay.mux.delete(`jobs:${args[0]}`)
    eventCollectors.mux?.syncSessions?.()
    legacyPush('host', { type: 'host/session-removed', sessionId: args[0] })
  } else if (value.event === 'api-session/status') {
    const summary = modernState.sessions.get(args[0])
    if (summary) modernState.sessions.set(args[0], { ...summary, running: !!args[1] })
    eventCollectors.mux?.syncSessions?.()
    legacyPush('host', { type: 'host/session-status', sessionId: args[0], running: !!args[1] })
  } else if (value.event === 'api-session/activity') {
    const sessionId = String(args[0] || '')
    const updatedAt = Number(args[1]) || Date.now()
    const summary = modernState.sessions.get(sessionId)
    if (summary) modernState.sessions.set(sessionId, { ...summary, updatedAt })
    legacyPush('host', { type: 'host/session-activity', sessionId, updatedAt })
  } else if (value.event === 'api-session/error') {
    legacyPush('host', { type: 'host/agent-error', sessionId: args[0], message: String(args[1] || '') })
  } else if (value.event === 'schedule/changed') {
    legacyPush('host', { type: 'schedule/changed' })
  } else {
    legacyPush('host', { type: 'host/remote-event', event: value.event, args })
  }
}

function startModernEventCollector() {
  if (typeof WebSocket !== 'function') return null
  let ws = null
  let stopped = false
  let retryTimer = null
  let connectTimer = null
  let attempt = 0
  let finishConnection = null
  const sessionStreams = new Map()
  const syncSessions = () => syncModernSessionStreams(ws, sessionStreams)
  const interestTimer = setInterval(syncSessions, 15000)
  interestTimer.unref?.()
  const scheme = UPSTREAM.protocol === 'https:' ? 'wss' : 'ws'
  const url = `${scheme}://${UPSTREAM_AUTHORITY}/api/remote.mux`
  const setConnected = (connected, error = '') => {
    for (const state of Object.values(eventCollectorState)) {
      state.connected = connected
      if (connected) {
        state.lastConnectAt = Date.now()
        state.lastError = ''
        state.attempt = 0
      } else if (error) state.lastError = error
    }
  }
  const schedule = () => {
    if (stopped || retryTimer) return
    const delay = Math.round(Math.min(1500 * Math.pow(2, attempt++), 60000) * (0.8 + Math.random() * 0.4))
    retryTimer = setTimeout(() => { retryTimer = null; connect() }, delay)
    retryTimer.unref?.()
  }
  const connect = () => {
    if (stopped) return
    for (const sessionId of sessionStreams.keys()) forgetModernSessionStream(sessionId)
    sessionStreams.clear()
    let current
    try {
      const headers = dshUpstreamHeaders()
      current = Object.keys(headers).length ? new WebSocket(url, { headers }) : new WebSocket(url)
      ws = current
    } catch (error) {
      setConnected(false, String(error?.message || error))
      schedule()
      return
    }
    let finished = false
    const finish = (code = 0, reason = '', error = '') => {
      if (finished) return
      finished = true
      if (ws !== current) return
      finishConnection = null
      clearTimeout(connectTimer)
      for (const sessionId of sessionStreams.keys()) forgetModernSessionStream(sessionId)
      sessionStreams.clear()
      modernState.eventClientId = ''
      // A closed upstream stream leaves every pending approval/question unanswerable:
      // its old event clientId will never return. Resolve them as cancelled now, or
      // reconnecting clients replay dead cards from the baseline forever.
      for (const eventId of [...modernState.pendingEvents.keys()]) resolveModernPendingEvent(eventId, true)
      setConnected(false, error)
      for (const state of Object.values(eventCollectorState)) {
        state.lastCloseCode = Number(code) || 0
        state.lastCloseReason = String(reason || '')
        state.reconnects++
      }
      if (ws === current) ws = null
      if (!stopped) schedule()
    }
    finishConnection = finish
    connectTimer = setTimeout(() => {
      finish(0, '', 'websocket connect timeout')
      try { current.close() } catch {}
    }, WS_UPGRADE_TIMEOUT_MS)
    connectTimer.unref?.()
    current.onopen = () => {
      if (finished || stopped || ws !== current) return
      clearTimeout(connectTimer)
      attempt = 0
      setConnected(true)
      current.send(JSON.stringify({ type: 'open', streamId: 'events', endpoint: '$events', payload: { args: {} } }))
      current.send(JSON.stringify({ type: 'open', streamId: 'control', endpoint: 'session/control', payload: { args: {} } }))
      current.send(JSON.stringify({ type: 'open', streamId: 'workspaces', endpoint: 'workspace/follow', payload: { args: {} } }))
      syncSessions()
    }
    current.onmessage = ev => {
      if (finished || stopped || ws !== current) return
      try {
        const data = typeof ev.data === 'string' ? ev.data : Buffer.isBuffer(ev.data) ? ev.data.toString() : String(ev.data)
        const frame = JSON.parse(data)
        if (frame.streamId === 'events' && (frame.type === 'end' || frame.type === 'error')) {
          // The event client and its pending requests belong to the logical
          // stream. Its lifetime can end before the WebSocket closes.
          const message = frame.type === 'end' ? 'modern event stream ended' : frame.error?.message || 'modern stream error'
          finish(0, '', message)
          try { current.close() } catch {}
          if (frame.type === 'error') legacyPush('mux', { type: 'stream/error', error: frame.error || { message } })
          return
        }
        const observed = [...sessionStreams].find(([, streams]) => streams.session === frame.streamId || streams.jobs === frame.streamId)
        if ((frame.streamId?.startsWith('session:') || frame.streamId?.startsWith('jobs:')) && !observed) return
        if (frame.type === 'error') {
          // Old generated-RPC Hosts may have no job namespace. This optional
          // roster must not degrade the working session and approval streams.
          if (frame.streamId?.startsWith('jobs:') && ['gateway/definition-unavailable', 'gateway/invocation-unavailable', 'gateway/service-unavailable', 'gateway/method-unavailable', 'method-unavailable', 'not-found'].includes(frame.error?.code)) return
          if (handleModernStreamFailure(current, frame, observed?.[0], observed?.[1])) {
            if (observed) { sessionStreams.delete(observed[0]); forgetModernSessionStream(observed[0]) }
            return
          }
          const message = frame.error?.message || 'modern stream error'
          for (const state of Object.values(eventCollectorState)) state.lastError = message
          legacyPush('mux', { type: 'stream/error', error: frame.error || { message } })
          return
        }
        if (frame.type !== 'item') return
        if (frame.streamId === 'events') applyModernRemoteEvent(current, frame.value)
        else if (frame.streamId === 'control') applyModernControlFrame(frame.value)
        else if (frame.streamId === 'workspaces') applyModernWorkspaceFrame(frame.value)
        else if (frame.streamId.startsWith('jobs:')) applyModernJobFrame(observed[0], frame.value)
        else if (frame.streamId.startsWith('session:')) applyModernSessionFrame(observed[0], frame.value)
      } catch {}
    }
    current.onclose = ev => finish(ev?.code, ev?.reason)
    current.onerror = err => {
      finish(0, '', String(err?.error?.message || err?.message || 'websocket error'))
      try { current.close() } catch {}
    }
  }
  connect()
  return {
    kind: 'modern',
    syncSessions,
    reconnectNow() {
      if (stopped || ws?.readyState === 0 || ws?.readyState === 1) return
      clearTimeout(retryTimer)
      retryTimer = null
      attempt = 0
      connect()
    },
    close() {
      stopped = true
      clearTimeout(retryTimer)
      clearTimeout(connectTimer)
      clearInterval(interestTimer)
      const socket = ws
      finishConnection?.()
      try { socket?.close() } catch {}
    },
  }
}

function reconnectUpstreamCollectors() {
  for (const collector of new Set(Object.values(eventCollectors))) collector?.reconnectNow()
}

function resetUpstreamStreams() {
  // Empty subscribers first. Shutting down a modern collector emits local
  // cancellations which belong entirely to the previous generation.
  for (const kind of ['mux', 'host']) {
    for (const socket of collectorClients[kind]) socket.destroy()
    collectorClients[kind].clear()
    for (const client of [...eventStreamClients[kind]]) dropEventStreamClient(client)
  }
  for (const socket of rawUpstreamSockets) socket.destroy()
  rawUpstreamSockets.clear()
  continuitySockets.clear()
  wsTickets.clear()
  modernState.pendingEvents.clear()
  stopCompatibleEventCollectors()
  EVENT_STREAM_EPOCH = crypto.randomUUID()
  for (const kind of ['mux', 'host']) {
    eventBuffers[kind] = []
    eventNextSeq[kind] = 1
    collectorReplay[kind].clear()
    Object.assign(eventCollectorState[kind], { clients: 0, lastEventAt: 0, lastConnectAt: 0,
      lastCloseCode: 0, lastCloseReason: '', reconnects: 0, lastBroadcastAt: 0, framesBroadcast: 0 })
    for (const waiter of [...eventPollWaiters[kind]]) finishEventPollWaiter(waiter)
  }
  for (const value of Object.values(modernState)) if (value instanceof Map || value instanceof Set) value.clear()
  modernState.eventClientId = modernState.home = ''
  modernState.hostInfo = { version: null, cwd: null, attachedSessions: null }
  modernState.workspaces = { items: [], archivedSessionIds: [], pinnedSessionIds: [] }
}

function stopCompatibleEventCollectors() {
  for (const collector of new Set(Object.values(eventCollectors))) collector?.close()
  eventCollectors.mux = eventCollectors.host = null
  compatibleCollectorFlavor = ''
  for (const state of Object.values(eventCollectorState)) {
    state.connected = false
    state.attempt = 0
    state.lastError = ''
  }
}

async function startCompatibleEventCollectors() {
  const upstream = UPSTREAM
  const flavor = await detectUpstreamApiFlavor()
  if (UPSTREAM !== upstream) return
  if (flavor === 'unknown' && upstreamApiAuthRejected) {
    stopCompatibleEventCollectors()
    return
  }
  if (compatibleCollectorFlavor === flavor && eventCollectors.mux) return
  stopCompatibleEventCollectors()
  compatibleCollectorFlavor = flavor
  recordCompatibility('collector-mode', { detail: flavor })
  if (flavor === 'modern') {
    const collector = startModernEventCollector()
    eventCollectors.mux = collector
    eventCollectors.host = collector
    return
  }
  eventCollectors.mux = startEventCollector('mux')
  eventCollectors.host = startEventCollector('host')
}

// ---------- 统计 API ----------
let statsScanning = false
async function scanStatsOnce(delay) {
  if (statsScanning || !statsStore) return
  statsScanning = true
  if (delay) await new Promise(r => setTimeout(r, delay))
  try {
    const out = await statsStore.scanAll()
    if (out.files) console.log(`[stats] 历史回填扫描完成: ${out.processed} 个新事件 (${out.files} 个会话文件)`)
    if (out.errors?.length) console.warn(`[stats] ${out.errors.length} 个会话回填失败，保留原统计游标: ${out.errors.map(item => item.error).join(', ')}`)
  } catch (err) {
    console.warn('[stats] 历史回填扫描失败: ' + (err?.message || err))
  } finally {
    statsScanning = false
  }
}

function serveStats(req, res, url) {
  cors(res)
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }
  if (!statsStore) {
    res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'stats unavailable' }))
    return
  }
  if (!authorized(req, url)) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  touchDevice(req)
  const pathname = url.pathname

  if (pathname === '/stats/summary' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ ok: true, days: statsStore.summary(url.searchParams.get('days')) }))
    return
  }

  if (pathname === '/stats/detail' && req.method === 'GET') {
    const date = url.searchParams.get('date') || statsCore.beijingDate(Date.now())
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'invalid date', expect: 'YYYY-MM-DD' }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ ok: true, ...statsStore.detail(date) }))
    return
  }

  if (pathname === '/stats/ingest' && req.method === 'POST') {
    withRequestBody(req, res, 256 * 1024, body => {
      let payload
      try {
        payload = JSON.parse(body || '{}')
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid object')
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'invalid json' }))
        return
      }
      const sessionId = payload.sessionId
      const event = payload.event
      if (!sessionId || !event || typeof event !== 'object') {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'sessionId 与 event 必填' }))
        return
      }
      // 统计是旁路能力，不能让同步落盘阻塞插件的实时事件链路；
      // 先确认已入队，具体聚合由 StatsStore 自己串行处理。
      setImmediate(() => {
        statsStore.ingestEvent(sessionId, event, payload.fallbackModel).then((out) => {
          if (out.gap) scanStatsOnce(3000)
        }).catch((err) => {
          console.warn('[stats] 实时事件落盘失败: ' + (err?.message || err))
        })
      })
      res.writeHead(202, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, queued: true }))
    })
    return
  }

  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ error: 'not found' }))
}

// ---------- 反馈提交 ----------
const feedbackThrottle = new Map()   // ip -> 上次受理时间戳
// Per-ballot random identifiers, never a device identity or a copy of the answers.
const pollReceipts = new Map()
const pendingPolls = new Map()
const FEEDBACK_WINDOW_MS = 60 * 1000
// A full diagnostic upload can outlast the former eight-second budget on Funnel.
// Share one deadline with the explicit legacy-size fallback; never retry timeouts.
const FEEDBACK_FORWARD_TIMEOUT_MS = 30 * 1000
// 反馈收集器: 环境变量可覆盖, 默认使用 Tailscale Funnel 提供的公网 HTTPS
// 入口。这里是公开的 ts.net 域名，不要求提交反馈的用户加入 tailnet。
const FEEDBACK_URL = process.env.DSH_REMOTE_FEEDBACK_URL || 'https://vm-0-2-ubuntu.tail1f6fc4.ts.net/submit'

function maskIp(ip) {
  if (!ip) return 'unknown'
  const s = String(ip).replace(/^::ffff:/, '')
  if (s.includes(':')) {
    const groups = s.split(':').filter(Boolean)
    return (groups.slice(0, 2).join(':') || '::') + '::x'
  }
  const parts = s.split('.')
  if (parts.length === 4) return parts.slice(0, 3).join('.') + '.x'
  return s
}

let announcementsCache = null
let announcementsFetch = null

function parseAnnouncements(raw) {
  if (Buffer.byteLength(raw, 'utf8') > ANNOUNCEMENTS_MAX_BYTES) throw new Error('announcements too large')
  const data = JSON.parse(raw)
  const items = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [data])
  if (items.length > 200 || items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('invalid announcements payload')
  }
  return { data: Array.isArray(data) ? { items: data } : data, items }
}

function localAnnouncements() {
  try {
    const raw = fs.readFileSync(ANNOUNCEMENTS_FILE, 'utf8')
    const parsed = parseAnnouncements(raw)
    return { ...parsed, raw: JSON.stringify(parsed.data), source: 'local', stale: false, fetchedAt: Date.now() }
  } catch {
    const data = { items: [] }
    return { data, items: data.items, raw: JSON.stringify(data), source: 'empty', stale: false, fetchedAt: Date.now() }
  }
}

function safeAnnouncementsUrl(value) {
  const target = new URL(value)
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(target.hostname)
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && loopback)) {
    throw new Error('central announcements URL must use HTTPS')
  }
  return target.href
}

async function loadCentralAnnouncements(force = false) {
  const now = Date.now()
  if (!ANNOUNCEMENTS_URL) return localAnnouncements()
  if (!force && announcementsCache && now - announcementsCache.fetchedAt < ANNOUNCEMENTS_CACHE_MS) return announcementsCache
  if (announcementsFetch) return announcementsFetch
  announcementsFetch = (async () => {
    try {
      const headers = { accept: 'application/json' }
      if (announcementsCache?.etag) headers['if-none-match'] = announcementsCache.etag
      const res = await fetch(safeAnnouncementsUrl(ANNOUNCEMENTS_URL), {
        headers,
        cache: 'no-store',
        redirect: 'follow',
        signal: AbortSignal.timeout(8000),
      })
      safeAnnouncementsUrl(res.url)
      if (res.status === 304 && announcementsCache) {
        announcementsCache = { ...announcementsCache, fetchedAt: now, stale: false }
        return announcementsCache
      }
      if (!res.ok) throw new Error(`central announcements HTTP ${res.status}`)
      const declared = Number(res.headers.get('content-length') || 0)
      if (declared > ANNOUNCEMENTS_MAX_BYTES) { await res.body?.cancel(); throw new Error('announcements too large') }
      const raw = await readResponseText(res, ANNOUNCEMENTS_MAX_BYTES)
      const parsed = parseAnnouncements(raw)
      announcementsCache = {
        ...parsed,
        raw: JSON.stringify(parsed.data),
        source: 'central',
        stale: false,
        fetchedAt: now,
        etag: String(res.headers.get('etag') || ''),
      }
      return announcementsCache
    } catch (err) {
      if (announcementsCache?.source === 'central') {
        return { ...announcementsCache, stale: true, error: String(err?.message || err) }
      }
      return { ...localAnnouncements(), error: String(err?.message || err) }
    } finally {
      announcementsFetch = null
    }
  })()
  return announcementsFetch
}

async function serveAnnouncements(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  const snapshot = await loadCentralAnnouncements()
  cors(res)
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(snapshot.raw),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-dsh-announcements-source': snapshot.source,
    ...(snapshot.stale ? { warning: '110 - "Response is stale"' } : {}),
  })
  if (req.method === 'HEAD') res.end()
  else res.end(snapshot.raw)
}

// BEGIN EMBEDDED ANNOUNCEMENT FORMS
function createAnnouncementForms() {
  const string = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : ''
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
  function normalize(value, announcementId) {
    if (!value || typeof value !== 'object') return null
    const id = string(value.id || announcementId, 120)
    const legacy = !Array.isArray(value.questions) && !value.type || value.legacy === true
    const rows = Array.isArray(value.questions) ? value.questions : [{ ...value, id: 'answer' }]
    if (!id || !rows.length || rows.length > 8) return null
    const ids = new Set(), questions = []
    for (const row of rows) {
      const questionId = string(row?.id, 120), question = string(row?.question || row?.label, 300), type = row?.type || 'single'
      if (!questionId || ids.has(questionId) || !question || !['single','multiple','text'].includes(type)) return null
      ids.add(questionId)
      const required = row.required !== false, options = [], seen = new Set()
      if (type !== 'text') {
        if (!Array.isArray(row.options) || row.options.length < 2 || row.options.length > 12) return null
        for (const option of row.options) {
          const optionId = string(option?.id, 120), label = string(option?.label, 200)
          if (!optionId || !label || seen.has(optionId)) return null
          seen.add(optionId); options.push({ id: optionId, label, description: string(option.description || '', 500) })
        }
      }
      const min = type === 'text' ? (required ? 1 : 0) : row.minSelections ?? row.min ?? (required ? 1 : 0)
      const max = type === 'text' ? row.maxLength ?? row.max ?? 600 : type === 'single' ? 1 : row.maxSelections ?? row.max ?? options.length
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < Math.max(1, min) || max > (type === 'text' ? 1200 : options.length)) return null
      questions.push({ id: questionId, question, type, required, options, min, max, placeholder: string(row.placeholder || '', 200) })
    }
    return { id, legacy: !!legacy, question: string(value.question || value.title, 300) || questions[0].question,
      options: questions.length === 1 ? questions[0].options : [], questions }
  }
  function validate(poll, payload) {
    if (!poll) return { error: 'poll not found' }
    const rows = poll.legacy && typeof payload.optionId === 'string' ? [{ questionId: poll.questions[0].id, optionIds: [payload.optionId] }] : payload.answers
    if (!Array.isArray(rows) || rows.length > poll.questions.length) return { error: 'invalid answers' }
    const byId = new Map()
    for (const row of rows) {
      if (!row || typeof row.questionId !== 'string' || byId.has(row.questionId) || !poll.questions.some(q => q.id === row.questionId)) return { error: 'invalid question' }
      byId.set(row.questionId, row)
    }
    const answers = []
    for (const q of poll.questions) {
      const row = byId.get(q.id)
      if (q.type === 'text') {
        const value = row?.text ?? ''
        if (typeof value !== 'string' || value.trim().length < q.min || value.trim().length > q.max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) return { error: 'invalid text', questionId: q.id }
        if (value.trim()) answers.push({ questionId: q.id, text: value.trim() })
      } else {
        const values = row?.optionIds ?? []
        if (!Array.isArray(values) || values.length < q.min || values.length > q.max || new Set(values).size !== values.length) return { error: 'invalid selection count', questionId: q.id }
        if (values.some(id => typeof id !== 'string' || !q.options.some(option => option.id === id))) return { error: 'poll option not found', questionId: q.id }
        if (values.length) answers.push({ questionId: q.id, optionIds: q.options.filter(option => values.includes(option.id)).map(option => option.id) })
      }
    }
    if (!answers.length) return { error: 'answer required' }
    return poll.legacy ? { optionId: answers[0].optionIds[0] } : { answers }
  }
  function encode(announcementId, pollId, answer) {
    const message = 'POLL ' + JSON.stringify({ announcementId, pollId, ...answer })
    return message.length <= 2000 ? message : null
  }
  function render(poll, answers = [], disabled = false, english = false) {
    return poll.questions.map((q, index) => {
      const answer = answers.find(row => row.questionId === q.id), off = disabled ? ' disabled' : ''
      const label = q.question + (q.required ? ' *' : '')
      const body = q.type === 'text'
        ? `<textarea aria-label="${esc(label)}" id="announcement-field-${index}" maxlength="${q.max}" rows="2" placeholder="${esc(q.placeholder)}"${q.required ? ' required' : ''}${off}>${esc(answer?.text || '')}</textarea>`
        : q.options.map(option => `<label class="announcement-poll-option"><input type="${q.type === 'multiple' ? 'checkbox' : 'radio'}" name="announcement-q-${index}" value="${esc(option.id)}"${answer?.optionIds?.includes(option.id) ? ' checked' : ''}${off}><span><strong>${esc(option.label)}</strong>${option.description ? `<small>${esc(option.description)}</small>` : ''}</span></label>`).join('')
      const hint = q.type === 'multiple' ? (english ? `Choose ${q.min}–${q.max}` : `选择 ${q.min}–${q.max} 项`) : q.type === 'text' ? (english ? `Up to ${q.max} characters` : `最多 ${q.max} 字`) : ''
      return `<fieldset class="announcement-form-field" data-form-question="${esc(q.id)}"><legend>${esc(label)}</legend>${hint ? `<p class="announcement-form-hint">${esc(hint)}</p>` : ''}${body}</fieldset>`
    }).join('')
  }
  function read(panel, poll) {
    const fields = [...panel.querySelectorAll('[data-form-question]')]
    return poll.questions.map(q => {
      const field = fields.find(el => el.dataset.formQuestion === q.id)
      return q.type === 'text' ? { questionId: q.id, text: field?.querySelector('textarea')?.value || '' }
        : { questionId: q.id, optionIds: [...(field?.querySelectorAll('input:checked') || [])].map(el => el.value) }
    })
  }
  return { normalize, validate, encode, render, read }
}
const announcementForms = createAnnouncementForms()
// END EMBEDDED ANNOUNCEMENT FORMS

function findPollVote(items, announcementId, pollId, payload) {
  const item = items.find(item => String(item?.id || '').trim() === announcementId)
  if (!item?.poll || String(item.poll.id || '').trim() !== pollId) return { error: 'poll not found' }
  const starts = Date.parse(item.publishedAt || item.startsAt || ''), expires = Date.parse(item.expiresAt || '')
  if (item.poll.closed === true || Number.isFinite(starts) && starts > Date.now() || Number.isFinite(expires) && expires <= Date.now()) return { error: 'poll closed' }
  const poll = announcementForms.normalize(item.poll, announcementId)
  const answer = announcementForms.validate(poll, payload)
  if (answer.error) return answer
  return { announcementId, pollId, ...answer, ...(poll.legacy ? { optionLabel: poll.options.find(option => option.id === answer.optionId).label } : {}) }
}

async function validatePollVote(payload) {
  const announcementId = String(payload.announcementId || '').trim()
  const pollId = String(payload.pollId || '').trim()
  if (!announcementId || !pollId) return { error: 'poll fields required' }
  if (announcementId.length > 120 || pollId.length > 120) return { error: 'poll fields too long' }
  let snapshot = await loadCentralAnnouncements()
  let result = findPollVote(snapshot.items, announcementId, pollId, payload)
  // 中央公告刚发布、网关缓存尚未到期时，投票请求触发一次强制刷新，避免出现公告可见但选项暂不可投。
  if (result.error && ANNOUNCEMENTS_URL) {
    snapshot = await loadCentralAnnouncements(true)
    result = findPollVote(snapshot.items, announcementId, pollId, payload)
  }
  return result
}

// BEGIN EMBEDDED CLIENT DIAGNOSTICS
function createDiagnosticSchema() {
  const MAX_EVENTS=160,MAX_CRITICAL=40,MAX_BYTES=48000
  const kinds=new Set(['rpc','history.load','history.cache','history.render','history.row','session.open','session.back','stream.state','stream.retry','poll.state','client.lifecycle','client.error','feedback.submit','announcement.storage','announcement.fetch','announcement.show','announcement.close','announcement.vote','storage.write','diagnostics.persist','relay.http','relay.fetch'])
  kinds.add('relay.native')
  const enums={phase:['start','response','prepared','rendered','complete','failed','navigate','cleanup','hit','miss','retry'],channel:['mux','host'],status:['open','closed','connecting','poll','ws','visible','hidden','online','offline','running','stopped','starting','disabled','start-failed','timeout','error','unknown','granted','denied','default'],category:['authentication','timeout','network','render','syntax','upstream','unknown'],errorName:['Error','TypeError','RangeError','SyntaxError','ReferenceError','AbortError','TimeoutError','NetworkError']}
  enums.serviceState=['starting','running','stopped','disabled','start-failed','system-timeout','auth-expired']
  enums.storageKey=['seen','history','votes']
  enums.storageBackend=['session','memory']
  enums.storageBackend.push('local','indexeddb')
  enums.storageKey.push('settings','session-list','diagnostics','approvals','receipts')
  enums.phase.push('received','shown','dismissed','acknowledged','skipped')
  enums.category.push('storage','validation')
  enums.errorName.push('QuotaExceededError','SecurityError','InvalidStateError','DataError','UnknownError')
  enums.reason=['already-open','already-read','version-warning','empty','http','network','invalid-json','too-large','unavailable']
  enums.httpMethod=['GET','OPTIONS','POST']
  enums.relayRoute=['session.list','session.history','ws-ticket','operations']
  enums.relayStage=['received','opening-channel','forwarding-headers','waiting-response','response','local-busy','connect-failed','forward-failed','request-closed','closed-before-response','response-timeout','response-invalid','response-header-limit','resolve-failed','fetch-failed','accepted','reading-headers','worker-rejected','accept-interrupted','header-eof','header-timeout','header-too-large','header-read-failed','request-line-rejected','request-headers-rejected','listener-closed']
  enums.relayStage.push('native-response','native-timeout','native-network','native-unavailable','native-too-large','native-invalid','native-aborted')
  enums.relayCors=['allowed','missing','mismatch']
  enums.relayMode=['mapped','direct']
  enums.relayListenerBefore=['open','closed','missing']
  enums.relayListenerAfter=['open','closed','missing']
  const numbers=['durationMs','httpStatus','closeCode','attempt','delayMs','count','rawCount','renderedCount','renderErrors','lastSuccessAt','intervalMin','apiLevel','storageChars','storageKeys','legacyCacheChars','legacyCacheKeys','historyCacheChars','sessionCacheChars','announcementChars','diagnosticChars','droppedEvents']
  numbers.push('relayProxyId','relayAcceptNumber','relayAcceptBefore','relayAcceptAfter')
  numbers.push('relaySlotLimit','relaySlotsUsedBefore','relaySlotsUsedAfter','relayBusyBefore','relayBusyAfter')
  const booleans=['reset','cached','loading','loaded','hasMore','online','enabled','serviceRunning','loginExpired','powerSave','ignoreBatteryOptimizations','notificationsEnabled','persisted','indexedDbAvailable','storageAvailable','relayForwarded','relayBodyForwarded']
  const methods=new Set(['session.list','session.history','session.create','session.prompt','session.fork','session.cancel','session.rename','session.selectModel','session.updateQueue','session.getModels','session.getQueue','session.getCompactionStatus','workspace.list','workspace.create','workspace.archiveSession','host.describe','subagent.list','subagent.interrupt','goal.edit','goal.pause','goal.resume','goal.complete','goal.clear'])
  for(const method of ['session.models','llm.discoverModels','llm.providers','credentials.describe','credentials.set','credentials.unset','settings.describe','settings.mutate','settings.openDocument'])methods.add(method)
  const hex=(v,n)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v)?v:undefined
  const version=v=>typeof v==='string'&&/^\d+\.\d+\.\d+(?:[.-][a-zA-Z0-9.-]{1,30})?$/.test(v)?v:'unknown'
  function facts(input={}) {
    const out={}
    for(const [key,values]of Object.entries(enums))if(values.includes(input[key]))out[key]=input[key]
    for(const key of numbers)if(typeof input[key]==='number'&&Number.isFinite(input[key])&&input[key]>=0)out[key]=Math.min(input[key],Number.MAX_SAFE_INTEGER)
    for(const key of booleans)if(typeof input[key]==='boolean')out[key]=input[key]
    if(methods.has(input.method))out.method=input.method
    for(const key of ['sessionRef','serverRef','hostRef','connectionRef','announcementRef'])if(hex(input[key],16))out[key]=input[key]
    if(hex(input.traceId,24))out.traceId=input.traceId
    if(Array.isArray(input.frames))out.frames=input.frames.slice(0,3).filter(f=>['app.js','desktop.js','history.js','activity.js','turn-results.js','network.js','operations.js','diagnostics.js'].includes(f?.file)&&Number.isSafeInteger(f.line)&&f.line>0&&Number.isSafeInteger(f.column)&&f.column>0).map(f=>({file:f.file,line:f.line,column:f.column}))
    return out
  }
  const critical=row=>row.kind==='client.error'||row.phase==='failed'
  function retain(events) {
    const errors=events.filter(critical).slice(-MAX_CRITICAL),keep=new Set([...events.slice(-(MAX_EVENTS-errors.length)),...errors])
    return events.filter(row=>keep.has(row))
  }
  function shrink(events,budget) {
    while(events.length&&JSON.stringify(events).length>budget){const index=events.findIndex(row=>!critical(row));events.splice(index<0?0:index,1)}
    return events
  }
  function sanitizeReport(input) {
    if(!input||input.schema!==1||!Array.isArray(input.events))return null
    const report={schema:1,reportId:hex(input.reportId,24)||'000000000000000000000000',capturedAt:typeof input.capturedAt==='number'&&Number.isFinite(input.capturedAt)?input.capturedAt:0,
      client:{version:version(input.client?.version),buildId:hex(input.client?.buildId,64)||'unknown',surface:['mobile','desktop'].includes(input.client?.surface)?input.client.surface:'mobile'},
      snapshot:facts(input.snapshot),events:[]}
    for(const item of input.events)if(item&&kinds.has(item.kind)&&typeof item.at==='number'&&Number.isFinite(item.at))report.events.push({at:item.at,kind:item.kind,...facts(item)})
    report.events=retain(report.events)
    if(input.persistence&&typeof input.persistence==='object'){
      report.persistence={}
      for(const key of ['local','session','indexeddb'])if(['unknown','saved','failed','unavailable','pending'].includes(input.persistence[key]))report.persistence[key]=input.persistence[key]
    }
    while(JSON.stringify(report).length>MAX_BYTES&&report.events.length){const index=report.events.findIndex(row=>!critical(row));report.events.splice(index<0?0:index,1)}
    return report
  }
  return {MAX_EVENTS,MAX_CRITICAL,MAX_BYTES,kinds,facts,sanitizeReport,retain,shrink,
    definition:{MAX_EVENTS,MAX_CRITICAL,MAX_BYTES,kinds:[...kinds],enums,numbers,booleans,methods:[...methods]}}
}
const clientDiagnosticSchema = createDiagnosticSchema()
// END EMBEDDED CLIENT DIAGNOSTICS

function compatibilityDiagnostics() {
  const events = Object.fromEntries(Object.entries(eventCollectorState).map(([kind, state]) => [kind, {
    connected: state.connected === true,
    reconnects: Number(state.reconnects) || 0,
    lastError: diagnosticErrorCategory(state.lastError),
    lastCloseCode: Number(state.lastCloseCode) || 0,
  }]))
  return {
    schema: 1,
    capturedAt: new Date().toISOString(),
    gateway: { version: VERSION, protocol: PROTOCOL_VERSION, platform: process.platform, node: process.versions.node },
    upstream: {
      apiFlavor: upstreamApiFlavor,
      checkedAt: upstreamApiFlavorCheckedAt ? new Date(upstreamApiFlavorCheckedAt).toISOString() : '',
      changedAt: upstreamApiFlavorChangedAt ? new Date(upstreamApiFlavorChangedAt).toISOString() : '',
      collectorFlavor: compatibleCollectorFlavor,
    },
    events,
    recent: compatibilityLog.slice(-20),
  }
}

function serveDiagnostics(req, res, url) {
  cors(res)
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' })
    res.end()
    return
  }
  if (!authorized(req, url)) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  touchDevice(req)
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(compatibilityDiagnostics()))
}

function feedbackDiagnosticSummary(client, gateway, crashes) {
  const summary={schema:2,gateway:gateway.gateway.version}
  if(client){
    summary.reportId=client.reportId;summary.client=client.client.version
    summary.storage={chars:client.snapshot.storageChars,legacy:client.snapshot.legacyCacheChars,keys:client.snapshot.legacyCacheKeys}
    summary.errors=client.events.filter(row=>row.phase==='failed'||row.kind==='client.error').slice(-2).map(row=>({kind:row.kind,error:row.errorName,status:row.httpStatus,...(row.frames?.[0]?{frame:row.frames[0]}:{})}))
  }
  if(crashes)summary.crashes=crashes.records
  while(JSON.stringify(summary).length>500){if(summary.crashes?.length)summary.crashes.shift();else if(summary.errors?.length)summary.errors.shift();else{delete summary.storage;break}}
  return JSON.stringify(summary)
}

function serveFeedback(req, res, url, admin = false) {
  cors(res)
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'method not allowed' }))
    return
  }
  if (!(admin ? adminAuthorized(req, url) : authorized(req, url))) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  touchDevice(req)

  withRequestBody(req, res, 256 * 1024, async body => {
    let payload
    try {
      payload = JSON.parse(body || '{}')
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid object')
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'invalid json' }))
      return
    }
    const type = payload.type
    let message = String(payload.message || '').trim()
    const contact = String(payload.contact || '').trim()
    const appVersion = String(payload.appVersion || '').trim()
    const includeDiagnostics = payload.includeDiagnostics === true
    const includeCrashLogs = payload.includeCrashLogs === true
    const clientDiagnostics=includeDiagnostics&&payload.clientDiagnostics?clientDiagnosticSchema.sanitizeReport(payload.clientDiagnostics):null
    if(includeDiagnostics&&payload.clientDiagnostics&&!clientDiagnostics){
      res.writeHead(400,{'content-type':'application/json; charset=utf-8'})
      res.end(JSON.stringify({error:'invalid client diagnostics'}))
      return
    }
    if (!['bug', 'suggestion', 'other', 'poll'].includes(type)) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'invalid type', expect: 'bug|suggestion|other|poll' }))
      return
    }
    const pollVote = type === 'poll' ? await validatePollVote(payload) : null
    if (pollVote?.error) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: pollVote.error }))
      return
    }
    // 公网收集器的旧版只保留 type/message 等通用字段。同时发送结构化
    // 字段和稳定的 message 编码，旧收集器也能用 scripts/summarize-polls.mjs 汇总。
    if (pollVote) {
      message = announcementForms.encode(pollVote.announcementId, pollVote.pollId, pollVote.answers ? { answers: pollVote.answers } : { optionId: pollVote.optionId })
      if (message === null) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'answers too long', max: 2000 }))
        return
      }
    }
    if (!message) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'message required' }))
      return
    }
    const messageLimit = type === 'poll' ? 2000 : 20000
    if (message.length > messageLimit) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'message too long', max: messageLimit }))
      return
    }
    if (contact.length > 200) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'contact too long', max: 200 }))
      return
    }

    const pollRequestId = pollVote ? payload.pollRequestId : undefined
    if (pollRequestId !== undefined && (typeof pollRequestId !== 'string' || !/^[a-f0-9]{32}$/.test(pollRequestId))) {
      res.writeHead(400, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'invalid poll request id' }))
    }
    const ip = ipOf(req)
    const now = Date.now()
    const pollDigest = pollRequestId && crypto.createHash('sha256').update(message).digest('hex')
    if (pollRequestId) {
      const receipt = pollReceipts.get(pollRequestId)
      const pending = pendingPolls.get(pollRequestId)
      if (receipt?.expires > now || pending) {
        const same = (pending || receipt.digest) === pollDigest
        res.writeHead(same && !pending ? 200 : 409, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(same && !pending ? { ok: true } : {
          uncertain: true, error: same ? 'poll-in-progress' : 'poll-request-conflict'
        }))
      }
      if (pendingPolls.size >= 512) {
        res.writeHead(429, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: 'rate_limited' }))
      }
    }
    const last = feedbackThrottle.get(ip) || 0
    if (now - last < FEEDBACK_WINDOW_MS) {
      res.writeHead(429, { 'content-type': 'application/json; charset=utf-8', 'retry-after': String(Math.ceil((FEEDBACK_WINDOW_MS - (now - last)) / 1000)) })
      res.end(JSON.stringify({ error: 'rate_limited', retryAfter: Math.ceil((FEEDBACK_WINDOW_MS - (now - last)) / 1000) }))
      return
    }

    // 转发收集器(收集器服务端已做校验/节流/落盘)。节流只在收集器确认成功后占位,
    // 失败(429/502/网络错误)不占位, 用户可立即重试。
    const gatewayDiagnostics=includeDiagnostics?compatibilityDiagnostics():null
    const crashes=includeCrashLogs?crashUploadSummary():null
    const outbound={
        type,
        message,
        contact: contact || undefined,
        appVersion: appVersion || 'unknown',
        gatewayVersion: VERSION,
        clientIp: maskIp(ip),
        ...(includeDiagnostics ? { includeDiagnostics:true,diagnostics: gatewayDiagnostics, ...(clientDiagnostics?{clientDiagnostics}:{}) } : {}),
        ...(includeDiagnostics ? {serverInfo:feedbackDiagnosticSummary(clientDiagnostics,gatewayDiagnostics,crashes)} : crashes?{serverInfo:JSON.stringify(crashes)}:{}),
        ...(pollVote || {}),
        ...(pollRequestId ? { pollRequestId } : {})
      }
    const deadline = Date.now() + FEEDBACK_FORWARD_TIMEOUT_MS
    const send=body=>fetch(FEEDBACK_URL,{method:'POST',...(pollVote?{redirect:'error'}:{}),headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(Math.max(1, deadline - Date.now()))})
    if (pollRequestId) pendingPolls.set(pollRequestId, pollDigest)
    send(outbound).then(async (r) => {
      let data = await r.json().catch(() => ({}))
      // A size rejection happens before acceptance. Retry only this explicit
      // rejection with the legacy summary; never retry an uncertain network send.
      if(clientDiagnostics&&(r.status===413||r.status===400&&data.error==='bad body size')){
        const {clientDiagnostics:ignoredClient,diagnostics:ignoredGateway,includeDiagnostics:ignoredConsent,...brief}=outbound
        r=await send(brief);data=await r.json().catch(()=>({}))
      }
      if (r.status === 429) {
        res.writeHead(429, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'rate_limited' }))
      } else if (r.status === 413 || r.status === 400 && data.error === 'bad body size') {
        res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'collector-body-limit' }))
      } else if (r.status === 400 && (/message.*(?:<=|≤)\s*2000/i.test(String(data.error || '')) || Number.isSafeInteger(data.max) && data.max > 0 && data.max < message.length)) {
        res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'collector-message-limit', max: Number.isSafeInteger(data.max) ? data.max : 2000 }))
      } else if (r.ok && data.ok && data.messageSha256 && data.messageSha256 !== crypto.createHash('sha256').update(message).digest('hex')) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'feedback-content-unconfirmed' }))
      } else if (r.ok && data.ok) {
        feedbackThrottle.set(ip, now)
        if (pollRequestId) {
          pollReceipts.delete(pollRequestId)
          pollReceipts.set(pollRequestId, { digest: pollDigest, expires: Date.now() + 3600000 })
          if (pollReceipts.size > 4096) pollReceipts.delete(pollReceipts.keys().next().value)
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: true,...(clientDiagnostics?{diagnostics:{reportId:clientDiagnostics.reportId,saved:data.clientDiagnosticsReceived===clientDiagnostics.reportId}}:{}) }))
      } else {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'upstream_error' }))
      }
    }).catch(() => {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'feedback_service_unavailable', uncertain: true }))
    }).finally(() => {
      if (pollRequestId) pendingPolls.delete(pollRequestId)
    })
  })
}

// ---------- 静态文件 ----------
// Only the current bundle's stamped JS/CSS can skip a browser round trip.
// Unstamped development builds and older pages retain normal validation.
const staticBuildId = (() => {
  try {
    const build = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'build.json'), 'utf8'))
    if (build.version === VERSION && /^[a-f0-9]{64}$/.test(build.buildId)) return build.buildId
  } catch {}
  return ''
})()

// BEGIN EMBEDDED PAGE ASSETS
function pageAssetGroups(staticBuildId) {
  const pageGroups = new Map()
  function pageGroup(id, ext, names) {
    const files = names.split(' ').map(name => name + '.' + ext)
    const tags = files.map(file => {
      const url = file + '?dsr-build=' + staticBuildId
      return ext === 'js' ? '<script src="' + url + '"></script>' : '<link rel="stylesheet" href="' + url + '">'
    })
    const patterns = ['', '../'].map(prefix => {
      const sequence = tags.map((tag, i) => tag.replace(files[i], prefix + files[i]))
      const pattern = new RegExp(sequence.map(tag => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'))
      return { pattern, replacement: sequence[0].replace(staticBuildId, staticBuildId + '&amp;dsr-pack=' + id) }
    })
    pageGroups.set(id, { files, ext, patterns })
  }
  if (staticBuildId) {
    const tools = 'remote-extensions extensions insights workflow relay-settings subagents'
    pageGroup('mobile', 'css', 'styles slash-suggestions genui plugin-center skills doctor device-hub ' + tools)
    pageGroup('tools', 'css', 'slash-suggestions plugin-center skills doctor ' + tools)
    pageGroup('themes', 'css', 'blue-fish penguin bocchi kessoku nijika ryo kita penguin-logistics miku'
      .split(' ').map(name => 'skins/' + name + '/skin').join(' '))
    pageGroup('picker', 'css', 'theme-picker host-state')
    pageGroup('editor', 'css', 'composer-tools session-search session-management plan-review turn-diff bc-integration')
    pageGroup('custom', 'js', 'skins/custom/pack skins/custom/library')
    pageGroup('transport', 'js', 'e2ee-config relay-autopair e2ee-transport')
    pageGroup('chat', 'js', 'genui chat-files')
    pageGroup('plugins', 'js', 'plugin-center skills insights teams task-board remote-extensions extensions')
    pageGroup('history', 'js', 'doctor history session-cache')
    pageGroup('events', 'js', 'cua activity reasoning-translation turn-results image-cache chat-copy image-preview link-check network operations')
    pageGroup('desktop-actions', 'js', 'host-queue host-schedule workflow sponsor-entry e2ee-config')
    pageGroup('actions', 'js', 'workflow sponsor-entry')
    pageGroup('controls', 'js', 'relay-devices account-tree relay-settings subagents session-presets permission-presets approval-records approval-summary doctor-entry')
    pageGroup('queue', 'js', 'slash-suggestions host-queue host-schedule')
    pageGroup('compose', 'js', 'composer-tools session-search session-management plan-review turn-diff')
  }
  return pageGroups
}
function combinePageGroup(group, sources) {
  // Keep each file's strict-mode directive local. Global declarations,
  // deferred scripts, modules and scripts using currentScript stay separate.
  return group.ext === 'js'
    ? sources.map(source => ';(function(){\n' + source + '\n}).call(window);').join('\n')
    : groupedStyles(group.files, sources)
}
function groupedStyles(files, sources) {
  const path = require('node:path')
  // Shipped skins use relative image paths. Preserve the URL resolved by
  // each original sheet, including installations under a relay path prefix.
  const base = path.posix.dirname(files[0])
  return sources.map((css, i) => {
    const dir = path.posix.dirname(files[i])
    if (dir === base) return css
    return css.replace(/url\((["']?)([\w./-]+)\1\)/g, (_, quote, file) =>
      'url("' + path.posix.relative(base, path.posix.join(dir, file)) + '")')
  }).join('\n')
}
// END EMBEDDED PAGE ASSETS
const pageGroups = pageAssetGroups(staticBuildId)
function groupPageAssets(html, pathname) {
  if (!staticBuildId || !webPages.has(pathname)) return html
  const desktop = pathname === '/desktop/desktop.html'
  for (const group of pageGroups.values()) {
    const { pattern, replacement } = group.patterns[desktop ? 1 : 0]
    html = html.replace(pattern, replacement)
  }
  return html
}
async function servePageGroup(req, res, url, pathname) {
  const id = url.searchParams.get('dsr-pack')
  const group = pageGroups.get(id)
  if (!group || pathname !== '/' + group.files[0] || url.search !== '?dsr-build=' + staticBuildId + '&dsr-pack=' + id)
    return webReply(res, 404)
  // Share concurrent reads only, so a local replacement is visible on revalidation.
  if (!group.pending) {
    group.pending = Promise.all(group.files.map(file => fs.promises.readFile(path.join(PUBLIC_DIR, file), 'utf8')))
      .then(sources => {
        const text = combinePageGroup(group, sources)
        const bytes = Buffer.from(text)
        return { bytes, etag: 'W/"' + crypto.createHash('sha256').update(bytes).digest('hex') + '"' }
      }).finally(() => { group.pending = null })
  }
  let asset
  try { asset = await group.pending } catch { return webReply(res, 503) }
  if (res.destroyed || res.writableEnded) return
  cors(res)
  const headers = { 'content-type': MIME['.' + group.ext], etag: asset.etag, vary: 'Cookie, Authorization',
    'cache-control': 'private, max-age=300, must-revalidate' }
  if (String(req.headers['if-none-match'] || '').split(',').some(tag => tag.trim() === asset.etag || tag.trim() === '*')) {
    res.writeHead(304, addEncodingVary(headers, res.getHeader('vary')))
    return res.end()
  }
  sendHttpBody(res, 200, headers, asset.bytes, true)
}
const staticAssetCache = new Map()
const staticAssetCacheBudget = 8 * 1024 * 1024
let staticAssetCacheBytes = 0
async function readStaticAsset(file, stat, cacheable) {
  // Include ctime and file identity so same-size replacements with a restored mtime are reread.
  const key = stat.dev + ':' + stat.ino + ':' + stat.size + ':' + stat.mtimeMs + ':' + stat.ctimeMs
  const cached = staticAssetCache.get(file)
  if (cacheable && cached?.key === key) {
    staticAssetCache.delete(file)
    staticAssetCache.set(file, cached)
    return cached
  }
  const bytes = await fs.promises.readFile(file)
  const asset = { key, bytes, digest: crypto.createHash('sha256').update(bytes).digest('hex') }
  if (cacheable && bytes.length > 0 && bytes.length <= staticAssetCacheBudget / 4) {
    const previous = staticAssetCache.get(file)
    if (previous) staticAssetCacheBytes -= previous.bytes.length
    staticAssetCache.delete(file)
    staticAssetCache.set(file, asset)
    staticAssetCacheBytes += bytes.length
    while (staticAssetCacheBytes > staticAssetCacheBudget || staticAssetCache.size > 128) {
      const oldest = staticAssetCache.keys().next().value
      staticAssetCacheBytes -= staticAssetCache.get(oldest).bytes.length
      staticAssetCache.delete(oldest)
    }
  }
  return asset
}
// Browser authentication is separate from native Bearer authentication.
// A public page handle selects the session; only an HttpOnly cookie can prove it.
const webSessions = new Map()
const webAttempts = new Map()
const webEntry = process.env.DSH_REMOTE_WEB_ENTRY || ''
const entryValid = !webEntry || /^[A-Za-z0-9_-]{22,96}$/.test(webEntry)
if (!entryValid) console.error('[web] DSH_REMOTE_WEB_ENTRY 格式错误，已关闭浏览器登录。')
const webHash = value => crypto.createHash('sha256').update(value).digest('hex')
const webNonce = () => crypto.randomBytes(32).toString('base64url')
const webPages = new Set(['/', '/index.html', '/desktop/desktop.html'])
const adminPages = new Set(['/admin', '/admin/', '/admin.html'])
const publicUpdates = new Set(['/update.json', '/version.json', '/harmonyos-update.json',
  '/dsh-remote.apk', '/dsh-remote-harmonyos.hap', '/dsh-remote-harmonyos-unsigned.hap', '/announcements.json'])
const webDownloads = new Set(['/fs/file', '/remote/api/session-file', '/api/session.export'])
function webOrigin(req) {
  const host = req.headers.host
  if (!host || !/^[a-z0-9.:\[\]_-]+$/i.test(host)) return ''
  try {
    // A TLS terminator must preserve Host. Only the Secure cookie is accepted
    // for an HTTPS origin, regardless of forwarding headers.
    const secure = req.socket.encrypted || relayHost.isRelayRequest(req) ||
      req.headers.origin === new URL('https://' + host).origin ||
      (req.headers.cookie || '').split(/;\s*/).some(item => item.startsWith('__Host-dsr-' + PORT + '-'))
    return new URL((secure ? 'https://' : 'http://') + host).origin
  } catch { return '' }
}
function webCookieName(req, admin) {
  return (webOrigin(req).startsWith('https:') ? '__Host-' : '') + 'dsr-' + PORT + (admin ? '-admin' : '-web')
}
function webCookie(req, admin, value) {
  return webCookieName(req, admin) + '=' + value + '; Path=/; HttpOnly; SameSite=Strict' +
    (webOrigin(req).startsWith('https:') ? '; Secure' : '') + (value ? '' : '; Max-Age=0')
}
const deviceStreams = new Map()
function trackWebStream(req, stream) {
  if(req.dshRemoteAuth?.type==='tree'){
    treeStreams.set(stream,req.dshRemoteAuth.id)
    stream.once('close',()=>treeStreams.delete(stream))
  }
  const row = req.webSession
  if (row) {
    row.streams.add(stream)
    stream.once('close', () => row.streams.delete(stream))
  }
  const auth = req.dshRemoteAuth
  if (auth?.type === 'device') {
    deviceStreams.set(stream, auth.id)
    stream.once('close', () => deviceStreams.delete(stream))
  }
}
function closeWebSession(row) {
  webSessions.delete(row.key)
  for (const [ticket, item] of wsTickets) if (item.webKey === row.key) wsTickets.delete(ticket)
  for (const socket of row.streams) socket.destroy()
}
function webCredential(row) {
  if (!row || row.until <= Date.now() || row.idle <= Date.now()) return null
  if (row.deviceMode !== deviceKeyState.enabled && !row.admin) return null
  const record = row.device && deviceKeyState.keys.find(item => item.id === row.device && deviceKeyLive(item))
  const credential = row.device ? record?.token : TOKEN
  return credential && webHash(credential) === row.tag ? credential : null
}
function pruneWebSessions() {
  for (const [stream, id] of deviceStreams) {
    if (!deviceKeyState.enabled || !deviceKeyState.keys.some(key => key.id === id && deviceKeyLive(key))) stream.destroy()
  }
  for (const row of webSessions.values()) if (!webCredential(row)) closeWebSession(row)
}
function webSession(req, admin = false) {
  const prefix = webCookieName(req, admin) + '='
  const cookie = (req.headers.cookie || '').split(/;\s*/).find(part => part.startsWith(prefix))
  if (!cookie) return null
  const row = webSessions.get(webHash(cookie.slice(prefix.length)))
  if (!row || row.admin !== admin || row.origin !== webOrigin(req)) return null
  if (!webCredential(row)) { closeWebSession(row); return null }
  return row
}
function sameWebOrigin(req, required = false) {
  const origin = webOrigin(req)
  return !!origin && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin') &&
    (req.headers.origin ? req.headers.origin === origin : !required)
}
function webReply(res, status, body = '') {
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' })
  res.end(body)
}
function webFailure(ip, now) {
  let row = webAttempts.get(ip)
  if (!row || now >= row.until) row = { count: 0, until: now + 300000 }
  if (++row.count >= 5) row.until = now + 900000
  if (webAttempts.size >= 4096 && !webAttempts.has(ip)) webAttempts.delete(webAttempts.keys().next().value)
  webAttempts.set(ip, row)
  authFailures++
}
async function webLogin(req, res, admin) {
  if (!sameWebOrigin(req, true) || req.headers['content-type'] !== 'application/json') return webReply(res, 403)
  // Relay sockets terminate on loopback. Never charge their failures to
  // a local operator, or trust forwarded addresses to select the bucket.
  const source = relayHost.isRelayRequest(req) ? 'relay' : localRelayManagement(req) ? 'local' : 'direct:' + ipOf(req)
  const ip = source + (admin ? ':admin' : ':web')
  const blocked = () => {
    const row = webAttempts.get(ip)
    if (!row || row.count < 5 || row.until <= Date.now()) return false
    res.setHeader('retry-after', Math.ceil((row.until - Date.now()) / 1000))
    webReply(res, 429)
    return true
  }
  if (blocked()) return
  let input
  try { input = JSON.parse(await readBody(req, 2048)) }
  catch { return webReply(res, 400) }
  if (blocked()) return
  const value = typeof input?.token === 'string' ? input.token.trim() : ''
  const device = !admin && deviceKeyState.enabled
  const record = device && findDeviceKeyByToken(value)
  if (!value || (device ? !record : !safeTokenEqual(value, TOKEN))) {
    webFailure(ip, Date.now())
    return webReply(res, 401)
  }
  webAttempts.delete(ip)
  const previous = webSession(req, admin)
  if (previous) closeWebSession(previous)
  pruneWebSessions()
  if (webSessions.size >= 256) return webReply(res, 503)
  const secret = webNonce(), key = webHash(secret)
  webSessions.set(key, {
    key, handle: 'web.' + webNonce(), tag: webHash(value), admin, device: record?.id,
    origin: webOrigin(req), deviceMode: deviceKeyState.enabled, streams: new Set(), downloads: new Map(),
    // Keep the existing receiver namespace across browser logins and upgrades.
    inboxScope: webHash('file-inbox-device\0' + value),
    until: Date.now() + 12 * 3600000, idle: Date.now() + 1800000,
  })
  res.setHeader('set-cookie', webCookie(req, admin, secret))
  return webReply(res, 204)
}
function webLoginPage(req, res, admin, target) {
  const nonce = webNonce()
  const title = admin ? '登录管理控制台' : '连接到电脑'
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'",
  })
  res.end(
`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;display:grid;min-height:100svh;place-items:center;padding:22px;
background:#f2f6fa;color:#18283c;font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif}
main{width:min(100%,390px);padding:30px;background:white;border:1px solid #dce5ee;border-radius:20px;box-shadow:0 16px 50px #1534550d}
small{color:#2364bb;font-weight:700;letter-spacing:1px}h1{font-size:24px;margin:6px 0 24px}
input,button{font:inherit;width:100%;border:1px solid #aebed0;border-radius:10px;padding:11px 13px;margin-top:6px}
input{font-size:16px;background:transparent;color:inherit}button{border:none;background:#195fbd;color:white;margin-top:16px;cursor:pointer}
button:disabled{opacity:.6}output{color:#c23224;display:block}aside{margin-top:22px;padding-top:16px;border-top:1px solid #dae2eb;font-size:13px;color:#53667c}
strong{display:block;color:#a45606} @media(prefers-color-scheme:dark){body{background:#121922;color:#eff5ff}main{background:#1c2736;border-color:#364154}small{color:#8cbafa}aside{color:#bfcbda;border-color:#384555}strong,output{color:#ffbe70}}
</style></head><body><main><small>DSH Remote</small><h1>${title}</h1>
<form><label for="key">${admin ? '管理令牌' : '访问令牌'}</label><input id="key" type="password" required maxlength="1024" autocomplete="current-password">
<button>登录</button><output role="alert"></output></form>
<aside><strong>${webOrigin(req).startsWith('https:') ? 'HTTPS 仅加密传输' : '当前连接使用明文 HTTP'}</strong>
仅在可信网络输入令牌。获得访问权限的人可能查看文件、对话或让 AI 操作电脑。请勿向公网开放网关，也不要向 AI、他人或截图提供令牌、二维码和私钥。</aside>
</main><script nonce="${nonce}">
const form=document.querySelector('form'),field=form.querySelector('input'),button=form.querySelector('button'),message=form.querySelector('output')
form.onsubmit=async e=>{
 e.preventDefault()
 if(button.disabled)return
 button.disabled=true;message.textContent=''
 try{
  const response=await fetch(location.pathname,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:field.value}),redirect:'error'})
  field.value=''
  if(response.status===204){location.replace(${JSON.stringify(target)});return}
  message.textContent=response.status===429?'尝试次数过多，请在 '+response.headers.get('retry-after')+' 秒后重试。':response.status===403?'登录请求被拒绝。基础档中转请联系运营者更新服务，或使用已配对的 App。请勿开放公网端口。':response.status===401?'令牌无效或已过期。':'暂时无法登录，请检查网关。'
 }catch{message.textContent='连接中断，请重试。'}finally{button.disabled=false}
}
</script></body></html>`)
}
function webBootstrap(row) {
  // Only the per-login CSRF handle is exposed to JS. No long-term credential or cookie.
  return `<script>
  (() => {
    const handle = ${JSON.stringify(row.handle)}
    const end = () => location.replace(${JSON.stringify((webEntry ? '/' + webEntry : '') + (row.admin ? '/admin' : webEntry ? '' : '/'))})
    const request = (path, method) => fetch(path, {method, headers:{authorization:'Bearer '+handle},cache:'no-store',redirect:'error'})
    const check = async () => {
      try { if ((await request('/auth/session','GET')).status === 401) end() } catch {}
    }
    let lastActivity = 0
    function activity(event) {
      if (!event.isTrusted || document.hidden || Date.now() - lastActivity < 15000) return
      lastActivity = Date.now()
      request('/auth/activity','POST').then(res => { if(res.status === 401) end() }).catch(() => { lastActivity = 0 })
    }
    for (const type of ['pointerdown','keydown','wheel','touchstart']) {
      addEventListener(type, activity, {capture:true, passive:true})
    }
    window.DshWebSession = {handle, inboxScope: ${JSON.stringify(row.admin ? '' : row.inboxScope)}, async logout() {
      try {
        const response = await request('/auth/logout','POST')
        if(response.ok || response.status === 401) return end()
      } catch {}
      alert('未能确认退出，请检查网络或清除此网站的 Cookie。')
    }}
    addEventListener('DOMContentLoaded', () => {
      const slot = document.getElementById('token-desc') || document.getElementById('btn-logout')
      const keys = ['token','server','servers','servers-v2','activeServer','dshAdminToken']
      try {
        if (!slot || !keys.some(k => localStorage.getItem(k))) return
        const clear = document.createElement('button')
        clear.className = 'mini-btn'
        clear.textContent = '清除此浏览器的旧连接'
        clear.onclick = () => {
          if (!confirm('本次登录已隔离旧连接。清除本站旧版服务器地址和令牌后需要手动重新添加，其他设备不受影响。继续？')) return
          for (const key of keys) localStorage.removeItem(key)
          clear.remove()
        }
        slot.after(clear)
      } catch {}
    })
    addEventListener('pageshow', check)
    addEventListener('visibilitychange', () => { if(!document.hidden) check() })
    setInterval(() => { if(!document.hidden) check() }, 30000)
  })()
  </script>`
}
function bindWebSession(req, url) {
  const bearer = /^Bearer (web\.[\w-]{43})$/.exec(req.headers.authorization || '')
  const ticket = url.searchParams.get('webDownload')
  const download = !req.headers.authorization && req.method === 'GET' && webDownloads.has(url.pathname) &&
    (ticket || req.headers['sec-fetch-site'] === 'same-origin')
  if (!bearer && !download) return true
  const write = !['HEAD','GET','OPTIONS'].includes(req.method)
  if (!sameWebOrigin(req, write)) return false
  const row = [webSession(req), ...(!download ? [webSession(req, true)] : [])]
    .find(r => r && (download || safeTokenEqual(r.handle, bearer[1])))
  if (!row) return false
  if (download && ticket) {
    const grant = row.downloads.get(ticket)
    row.downloads.delete(ticket)
    url.searchParams.delete('webDownload')
    if (!grant || grant.until <= Date.now() || grant.target !== url.pathname + url.search) return false
    req.url = grant.target
  }
  req.webSession = row
  return true
}
async function webDownloadGrant(req, res, row) {
  if (!row || row.admin || req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return webReply(res, 403)
  let target
  try {
    target = new URL(JSON.parse(await readBody(req, 8192)).target, row.origin)
  } catch { return webReply(res, 400) }
  if (target.origin !== row.origin || !webDownloads.has(target.pathname) || target.username || target.password ||
      target.searchParams.has('webDownload') || target.searchParams.has('token')) return webReply(res, 400)
  const now = Date.now()
  for (const [key, grant] of row.downloads) if (grant.until <= now) row.downloads.delete(key)
  if (row.downloads.size >= 32 || !webCredential(row)) return webReply(res, 429)
  target.searchParams.sort()
  const ticket = webNonce()
  row.downloads.set(ticket, { target: target.pathname + target.search, until: now + 60000 })
  target.searchParams.set('webDownload', ticket)
  res.writeHead(200, {'cache-control':'no-store', 'content-type':'application/json'})
  res.end(JSON.stringify({href:target.pathname + target.search}))
}
function webStatic(req, res, url) {
  const path = url.pathname
  if (publicUpdates.has(path)) return serveStatic(req, res, url)
  const admin = adminPages.has(path)
  const page = admin || webPages.has(path)
  const entry = webEntry && path === '/' + webEntry
  const adminEntry = webEntry && path === '/' + webEntry + '/admin'
  const role = admin || !!adminEntry
  const login = entryValid && (webEntry ? entry || adminEntry : page)
  if (url.searchParams.has('token') && (login || !webEntry)) return webReply(res, 400, '请移除网址中的令牌并通过登录页连接。')
  if (login && req.method === 'POST') return webLogin(req, res, role)
  const row = webSession(req, role)
  if (login && !row && ['GET','HEAD'].includes(req.method)) {
    const target = role ? '/admin/' : path === '/desktop/desktop.html' ? path : url.searchParams.get('layout') === 'mobile' ? '/?layout=mobile' : '/'
    return webLoginPage(req, res, role, target)
  }
  if (row && (entry || adminEntry)) {
    res.writeHead(303, {location: role ? '/admin/' : '/', 'cache-control':'no-store'})
    return res.end()
  }
  if (page && row) {
    req.webPage = row
    return serveStatic(req, res, url)
  }
  if (!page && (row || webSession(req, true) || (/^Bearer /i.test(req.headers.authorization || '') &&
      (authorized(req, url) || adminAuthorized(req, url))))) return serveStatic(req, res, url)
  return webReply(res, 404, 'Not Found')
}
function webSecurityHeaders(res) {
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('x-frame-options', 'DENY')
}
function manualHttps() {
  if (process.env.DSH_REMOTE_HTTPS !== '1') return
  try {
    const port = Number(process.env.DSH_REMOTE_HTTPS_PORT || 8443)
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port === PORT) throw Error()
    const readPem = file => {
      if (!file || !path.isAbsolute(file) || fs.statSync(file).size > 524288) throw Error()
      return fs.readFileSync(file)
    }
    const cert = readPem(process.env.DSH_REMOTE_HTTPS_CERT)
    const key = readPem(process.env.DSH_REMOTE_HTTPS_KEY)
    const leaf = new crypto.X509Certificate(cert)
    if ((!leaf.checkIP('127.0.0.1') && !leaf.checkHost('localhost')) || Date.parse(leaf.validFrom) > Date.now() || Date.parse(leaf.validTo) <= Date.now() ||
        !leaf.checkPrivateKey(crypto.createPrivateKey({key, passphrase: ''}))) throw Error()
    const secure = https.createServer({cert, key, minVersion: 'TLSv1.2'}, gatewayRequest)
    secure.on('upgrade', gatewayUpgrade)
    secure.requestTimeout = HTTP_REQUEST_TIMEOUT_MS
    secure.headersTimeout = HTTP_HEADERS_TIMEOUT_MS
    secure.keepAliveTimeout = HTTP_KEEPALIVE_TIMEOUT_MS
    secure.on('error', () => console.error('[https] 本机 HTTPS 监听失败，请检查端口。'))
    secure.listen(port, '127.0.0.1', () => {
      const host = leaf.checkIP('127.0.0.1') ? '127.0.0.1' : 'localhost'
      console.log('[https] 仅本机 https://' + host + ':' + port + ' · 证书到期 ' + leaf.validTo + ' · 请勿映射公网')
    })
    server.once('close', () => secure.close())
  } catch {
    console.error('[https] 未开启，请检查端口、本机证书名称、有效期、PEM 文件与私钥匹配情况。')
  }
}


// A source checkout may have no apk/ or an ignored APK from an earlier
// build. Only the two shipped locations can satisfy the published checksum.
const androidApkDigests = new Map()
async function androidApkDirectory() {
  const raw = await fs.promises.readFile(path.join(PUBLIC_DIR, 'update.json'), 'utf8')
  const expected = JSON.parse(raw).sha256
  if (!/^[a-f0-9]{64}$/i.test(expected)) return null
  for (const dir of [path.join(ROOT, 'apk'), path.join(ROOT, 'packages', 'plugin', 'apk')]) {
    const file = path.join(dir, 'dsh-remote.apk')
    try {
      const st = await fs.promises.lstat(file)
      if (!st.isFile()) continue
      const key = [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':')
      let entry = androidApkDigests.get(file)
      if (entry?.key !== key) {
        const digest = new Promise((resolve, reject) =>
          sha256FileHex(file, (err, value) => err ? reject(err) : resolve(value)))
        entry = { key, digest }
        androidApkDigests.set(file, entry)
      }
      if (await entry.digest === expected.toLowerCase()) return dir
    } catch { androidApkDigests.delete(file) }
  }
  return null
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('405 Method Not Allowed')
    return
  }
  let pathname
  try {
    pathname = decodeURIComponent(url.pathname)
    if (pathname.includes('\0')) throw new Error('invalid path')
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('400 Bad Request')
    return
  }
  if (pathname === '/') pathname = '/index.html'
  if (pathname === '/admin' || pathname === '/admin/') pathname = '/admin.html'
  if (url.searchParams.has('dsr-pack')) return servePageGroup(req, res, url, pathname)
  if (pathname === '/announcements.json') {
    void serveAnnouncements(req, res)
    return
  }
  // 兼容旧版 App(版本比较不认 -rc): 无 local 参数的请求把 0.5.2-rc.1 显示为 0.5.2,
  // 引导升级到新 APK; 新 App 带 ?local= 拿到真实 rc 版本, 不会循环提示。
  if (pathname === '/update.json') {
    fs.readFile(path.join(PUBLIC_DIR, 'update.json'), 'utf8', (err, raw) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('404 Not Found')
        return
      }
      let json = {}
      try { json = JSON.parse(raw) } catch {}
      if (!url.searchParams.has('local')) {
        json = { ...json, version: String(json.version || '').replace(/-.*$/, '') }
      }
      cors(res)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(json))
    })
    return
  }
  const hap = pathname === '/dsh-remote-harmonyos-unsigned.hap' || pathname === '/dsh-remote-harmonyos.hap'
  let baseDir = hap ? path.join(ROOT, 'apk') : PUBLIC_DIR
  if (pathname === '/dsh-remote.apk') {
    cors(res)
    res.setHeader('cache-control', 'no-store')
    baseDir = await androidApkDirectory().catch(() => null)
    if (res.destroyed || res.writableEnded) return
    if (!baseDir) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('404 Not Found')
    }
  }
  const filePath = path.normalize(path.join(baseDir, pathname))
  if (filePath !== baseDir && !filePath.startsWith(baseDir + path.sep)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('403 Forbidden')
    return
  }
  fs.stat(filePath, async (err, st) => {
    if (res.destroyed || res.writableEnded) return
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('404 Not Found')
      return
    }
    const ext = path.extname(filePath).toLowerCase()
    const lastModified = st.mtime.toUTCString()
    const mtimeSec = Math.floor(st.mtime.getTime() / 1000) * 1000
    const type = MIME[ext] || 'application/octet-stream'
    const text = compressibleType(type)
    const zipped = HTTP_COMPRESSION && text && st.size >= 1024 && req.method !== 'HEAD' && !req.headers.range && acceptsGzip(req)
    const versioned = ['.html','.js','.css'].includes(ext) || pathname === '/build.json'
    let asset
    if(versioned) {
      // Mutable pages and unversioned resource requests keep full content revalidation.
      const version = url.searchParams.get('dsr-build')
      const cacheable = (ext === '.js' || ext === '.css') && /^[a-f0-9]{64}$/.test(version || '')
      try { asset = await readStaticAsset(filePath, st, cacheable) }
      catch { if(!res.destroyed){res.writeHead(503,{'cache-control':'no-store'});res.end()}return }
      if(res.destroyed||res.writableEnded)return
    }
    if (req.webPage) {
      const page = groupPageAssets(asset.bytes.toString('utf8'), pathname)
        .replace(/<head[^>]*>/i, head => head + '<meta charset="utf-8">' + webBootstrap(req.webPage))
      res.writeHead(200, { 'content-type': type, 'cache-control': 'private, no-store' })
      res.end(req.method === 'HEAD' ? undefined : page)
      return
    }
    const body = asset?.bytes
    const digest = asset?.digest ?? st.size+'-'+st.mtimeMs
    const etag = `W/"${digest}-${zipped ? 'gzip' : 'identity'}"`
    cors(res)
    const ims = req.headers['if-modified-since']
    const matched = req.headers['if-none-match']
    const stamped = staticBuildId && (ext === '.js' || ext === '.css') && url.search === '?dsr-build=' + staticBuildId
    const cache = ['/dsh-remote.apk','/harmonyos-update.json','/build.json'].includes(pathname) ? 'no-store'
      : publicUpdates.has(pathname) ? 'public, max-age=300'
      : stamped ? 'private, max-age=300, must-revalidate' : 'private, no-cache'
    const headers = { 'content-type': type, 'cache-control': cache, 'last-modified': lastModified, etag }
    if (stamped) headers.vary = 'Cookie, Authorization'
    if (text) addEncodingVary(headers, res.getHeader('vary'))
    if (cache !== 'no-store' && (matched ? String(matched).split(',').some(v => v.trim() === etag || v.trim() === '*') : !versioned && ims && new Date(ims).getTime() >= mtimeSec)) {
      res.writeHead(304, headers)
      res.end()
      return
    }
    if (zipped) headers['content-encoding'] = 'gzip'
    else headers['content-length'] = body?.length ?? st.size
    res.writeHead(200, headers)
    if (req.method === 'HEAD') res.end()
    else {
      const stream = body ? require('node:stream').Readable.from([body]) : fs.createReadStream(filePath)
      const done = error => { if (error && !res.destroyed) res.destroy() }
      if (zipped) pipeline(stream, zlib.createGzip({ level: 3 }), res, done)
      else pipeline(stream, res, done)
    }
  })
}

// ---------- 管理 API ----------
function upstreamReachable(cb) {
  void refreshHealthProbe()
  cb(healthProbeState.reachable)
}

function gatewayRuntimeIdentity() {
  return { pid: process.pid, executable: process.execPath, version: process.versions.node,
    supervisorPid: Number(process.env.DSH_REMOTE_SUPERVISOR_PID) || 0 }
}

async function serveAdminApi(req, res, url) {
  const sub = url.pathname.slice('/admin/api'.length) || '/'
  if (sub === '/cloudflare') {
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    const peer = req.socket.remoteAddress?.replace(/^::ffff:/, '')
    if (!['127.0.0.1', '::1'].includes(peer) || !directCuaPreview(req) || req.headers.origin ||
        req.headers['x-dsh-remote-client'] !== 'admin' || url.search || !adminAuthorized(req, url)) return reply(403, { error: 'FORBIDDEN' })
    if (req.method !== 'POST') return reply(405, { error: 'POST_REQUIRED' })
    let input
    try { input = JSON.parse(await readBody(req, 1024)) } catch { return reply(400, { error: 'INVALID_ACTION' }) }
    if (input?.action === 'pair') {
      let pair
      try { pair = quickTunnel.pairing() } catch { return reply(409, { error: 'DEVICE_LIMIT' }) }
      return pair ? reply(200, pair) : reply(409, { error: 'NOT_READY' })
    }
    if (['start','start-secure'].includes(input?.action) && input.confirm === true) {
      const secure = input.action === 'start-secure'
      if (!secure && (input.fixed || input.encrypted)) return reply(400, { error: 'INVALID_ACTION' })
      if (quickTunnel.current && (secure || quickTunnel.current.encrypted)) return reply(409, { error: 'ALREADY_ACTIVE' })
      try { quickTunnel.start({ fixed: input.fixed === true, url: input.url, port: input.port, encrypted: secure }) }
      catch (e) { return reply(400, { error: e.reason === 'POLICY' ? 'POLICY' : 'ADDRESS' }) }
    } else if (input?.action === 'forget' && input.confirm === true && quickTunnel.current?.entry) {
      try { quickTunnel.current.entry.forget() } catch { quickTunnel.stop(); return reply(409, { error: 'REVOKE_FAILED' }) }
    } else if (input?.action === 'stop') quickTunnel.stop()
    else return reply(400, { error: 'INVALID_ACTION' })
    return reply(200, quickTunnel.status())
  }
  if (sub === '/feedback') return serveFeedback(req, res, url, true)
  if (sub === '/session-creations') {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
    if (!adminAuthorized(req, url)) return reply(401, { error: 'unauthorized' })
    if (req.method !== 'GET') return reply(405, { error: 'invalid-method' })
    if (!localRelayManagement(req) || !directCuaPreview(req) || req.webSession || req.headers.origin ||
        req.headers['x-dsh-remote-client'] !== 'admin' || url.search) return reply(403, { error: 'LOCAL_MANAGEMENT_REQUIRED' })
    const sessions = [], expiresBefore = Date.now() - 24 * 60 * 60 * 1000
    for (const [sessionId, row] of recentRemoteSessions) {
      if (row.at <= expiresBefore) recentRemoteSessions.delete(sessionId)
      else sessions.push({ sessionId, workspaceId: row.workspaceId })
    }
    return reply(200, { ok: true, sessions })
  }
  // The admin token deliberately cannot authenticate on /stats/* in
  // dedicated-key mode. Keep that isolation and expose only daily totals.
  if (sub === '/usage') {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
    if (!adminAuthorized(req, url)) return reply(401, { error: 'unauthorized' })
    if (req.method !== 'GET') return reply(405, { error: 'invalid-method' })
    if (!statsStore) return reply(503, { error: 'stats-unavailable' })
    const days = statsStore.summary(7).map(({ date, total }) => ({ date, total }))
    return reply(200, { ok: true, days })
  }
  if (sub === '/updates') {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
    if (!adminAuthorized(req, url)) return reply(401, { error: 'unauthorized' })
    if (!['GET', 'POST'].includes(req.method)) return reply(405, { error: 'invalid-method' })
    if (req.method === 'POST' && Date.now() - latestState.checkedAt > 15000) await checkForUpdates(false)
    return reply(200, { ok: true, version: VERSION, latest: updateView() })
  }
  if (sub === '/lan') {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
    if (!adminAuthorized(req, url)) return reply(401, { error: 'unauthorized' })
    if (req.method === 'GET') return reply(200, { ok: true, ...lanPairing.status() })
    if (req.method !== 'POST') return reply(405, { error: 'POST_REQUIRED' })
    try {
      const input = JSON.parse(await readBody(req, 1024))
      if (typeof input?.enabled !== 'boolean') return reply(400, { error: 'BAD_REQUEST' })
      if (!input.enabled) { lanPairing.close(); return reply(200, { ok: true, ...lanPairing.status() }) }
      return reply(200, { ok: true, ...await lanPairing.open() })
    } catch (err) { return reply(err.status || 400, { error: err.code || 'PAIRING_FAILED' }) }
  }
  // 实际进程信息只通过认证管理接口返回，公共 /health 不暴露本机解释器路径。
  if (sub === '/runtime') {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (!adminAuthorized(req, url)) return reply(401, { error: 'unauthorized' })
    if (req.method !== 'GET') { res.setHeader('allow', 'GET'); return reply(405, { error: 'method-not-allowed' }) }
    return reply(200, { ok: true, gatewayRuntime: gatewayRuntimeIdentity() })
  }
  if (sub === '/autostart') {
    const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)) }
    if (!adminAuthorized(req, url)) return reply(401, { error: 'unauthorized' })
    if (!['GET', 'POST'].includes(req.method)) { res.setHeader('allow', 'GET, POST'); return reply(405, { error: 'method-not-allowed' }) }
    try {
      if (req.method === 'GET') return reply(200, { ok: true, ...await loginAutostart.status() })
      const body = await readBody(req, 1024)
      let input
      try { input = JSON.parse(body) } catch { return reply(400, { error: 'bad-request' }) }
      if (!input || typeof input.enabled !== 'boolean' || Object.keys(input).some(key => key !== 'enabled')) return reply(400, { error: 'bad-request' })
      return reply(200, { ok: true, ...await loginAutostart.change(input.enabled) })
    } catch (error) { return reply(error.status || 500, { ok: false, error: error.code || 'STARTUP_FAILED', detail: error.message }) }
  }
  if (sub === '/tree') return serveAccountTree(req,res,url)
  if (sub === '/relay') return serveRelaySettings(req, res, url)
  if (sub === '/relay/e2ee') return serveRelayDevices(req, res, url)
  if (sub === '/relay/pair') return serveRelayPair(req, res, url)
  if (sub === '/dsh') return serveDshControl(req, res, url)
  res.setHeader('cache-control', 'no-store')
  if (sub === '/lan-choices') {
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json' ||
        req.headers['x-dsh-remote-client'] !== 'admin' || req.headers.origin || req.webSession || url.search ||
        !localRelayManagement(req) || !directCuaPreview(req) || !adminAuthorized(req, url)) return webReply(res, 403)
    let input
    try { input = JSON.parse(await readBody(req, 32768)) } catch { return webReply(res, 400) }
    if (!Array.isArray(input?.changes) || !input.changes.length || input.changes.length > 256 ||
        input.instance !== (INSTANCE || 'default') || input.host !== HOST) return webReply(res, 400)
    const current = lanSnapshot(), next = new Map(lanChoices)
    for (const item of input.changes) {
      if (!current.lanOptions.some(o => o.ip === item?.ip) ||
          (typeof item.enabled !== 'boolean' && item.enabled !== null)) return webReply(res, 400)
      if (item.enabled === null) next.delete(item.ip)
      else next.set(item.ip, item.enabled)
    }
    // Persist only actual user decisions. A new interface gets its own recommendation.
    const temp = LAN_CHOICES_FILE + '.' + process.pid + '.tmp'
    try {
      fs.mkdirSync(INSTANCE_DIR, { recursive: true, mode: 0o700 })
      fs.writeFileSync(temp, JSON.stringify({ host: HOST, choices: Object.fromEntries(next) }), { mode: 0o600 })
      fs.renameSync(temp, LAN_CHOICES_FILE)
    } catch { return webReply(res, 500) }
    lanChoices.clear()
    for (const [ip, enabled] of next) lanChoices.set(ip, enabled)
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ ok:true, ...lanSnapshot() }))
  }
  if (sub === '/credential') {
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json' || !adminAuthorized(req, url)) return webReply(res, 403)
    let body
    try { body = JSON.parse(await readBody(req, 1024)) } catch { return webReply(res, 400) }
    if (body?.confirm !== true || typeof body.id !== 'string' || !adminAuthorized(req, url)) return webReply(res, 400)
    const value = body.id === '' ? TOKEN : deviceKeyState.keys.find(item => item.id === body.id && deviceKeyLive(item))?.token
    if (!value) return webReply(res, 404)
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({token: value}))
  }
  // Optional metadata for an operator-managed HTTPS origin. Never dial it,
  // publish it in discovery, grant access to it or modify a listener here.
  if (sub === '/public-entry') {
    const reply = (code, data) => {
      res.writeHead(code, { 'content-type':'application/json', 'cache-control':'no-store' })
      res.end(JSON.stringify(data))
    }
    if (!adminAuthorized(req, url)) return reply(401, {error:'unauthorized'})
    if (req.method !== 'GET') return reply(405, {error:'get-required'})
    if (url.search) return reply(400, {error:'unexpected-query'})
    const raw = process.env.DSH_REMOTE_PUBLIC_ORIGIN
    if (!raw) return reply(200, {configured:false})
    try {
      const entry = parseManualOrigin(raw)
      if (entry.pathPrefix !== '/') throw Error()
      return reply(200, {configured:true, origin:entry.origin, hostKind:entry.hostKind,
        pairingHostId:pairingHostIdentity(), verified:false})
    } catch { return reply(422, {error:'invalid-public-origin'}) }
  }
  if (sub === '/state' && req.method === 'GET') {
    if (!adminAuthorized(req, url)) {
      authFailures++
      touchDevice(req, { failedAuth: true })
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    const control = await dshControlDescription()
    upstreamReachable((reachable) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        ok: true,
        mode: 'gateway',
        version: VERSION,
        pid: process.pid,
        platform: process.platform,
        gatewayRuntime: gatewayRuntimeIdentity(),
        hostname: os.hostname(),
        ...lanSnapshot(), lanAddressPolicy: 1,
        pairingHostId: pairingHostIdentity(),
        instance: INSTANCE || 'default',
        pairingRelay: pairingRelayView(),
        ...(directCuaPreview(req) && /^(?:127\.0\.0\.1|::1)$/.test(req.socket.remoteAddress.replace(/^::ffff:/, ''))
          ? { cloudflare: quickTunnel.status() } : {}),
        startedAt: STARTED_AT,
        uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
        host: HOST,
        port: PORT,
        protocol: { version: PROTOCOL_VERSION },
        capabilities: { ...CAPABILITIES, dshLifecycle: control.supported ? 2 : 0 },
        dshControl: control,
        upstream: { url: UPSTREAM.origin, reachable },
        latest: updateView(),
        token: req.webSession ? undefined : TOKEN,
        tokenFromEnv: TOKEN_FROM_ENV,
        tokenMasked: TOKEN.slice(0, 4) + '…' + TOKEN.slice(-4),
        tokenLength: TOKEN.length,
        deviceKeys: deviceKeysPayload(!!req.webSession),
        totalRequests,
        authFailures,
        deviceCount: devices.size,
        onlineCount: [...devices.values()].filter(d => Date.now() - d.lastSeen < 60_000).length,
        events: eventCollectorState,
        devices: deviceViews()
      }))
    })
    return
  }
  if (sub.startsWith('/device-keys/') && req.method === 'POST') {
    if (!adminAuthorized(req, url)) {
      authFailures++
      touchDevice(req, { failedAuth: true })
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    withRequestBody(req, res, 8192, body => {
      let payload = {}
      try { payload = JSON.parse(body || '{}') } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'bad-request', detail: '请求内容不是有效 JSON' }))
        return
      }
      const send = (status, value) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        if (req.webSession && value.deviceKeys) value.deviceKeys = deviceKeysPayload(true)
        if (req.webSession && value.entry && sub !== '/device-keys/create' && sub !== '/device-keys/reserve') delete value.entry.token
        res.end(JSON.stringify(value))
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || (payload.note !== undefined && typeof payload.note !== 'string')) {
        return send(400, { error: 'bad-request' })
      }
      if (sub === '/device-keys/mode') {
        if (typeof payload.enabled !== 'boolean') return send(400, { error: 'bad-request', detail: 'enabled 必须是布尔值' })
        if (payload.enabled && deviceKeyState.keys.length === 0 && !createDeviceKey(payload.note || '我的设备')) {
          return send(500, { error: 'write-failed', detail: '无法创建首个设备密钥' })
        }
        const previous = deviceKeyState.enabled
        deviceKeyState.enabled = payload.enabled
        if (!saveDeviceKeys()) {
          deviceKeyState.enabled = previous
          return send(500, { error: 'write-failed', detail: '无法保存独立设备密钥设置' })
        }
        pruneHarmonyPushRegistrations()
        const oldType = previous ? 'device' : 'shared'
        if (previous !== payload.enabled) revokeTickets(oldType)
        pruneWebSessions()
        pairingReservations.clear()
        lanPairing.close()
        const disconnected = previous !== payload.enabled ? kickRemoteClients(oldType) : 0
        return send(200, { ok: true, disconnected, deviceKeys: deviceKeysPayload() })
      }
      if (sub === '/device-keys/reserve') {
        const { session } = payload
        if (typeof session !== 'string' || !/^[a-f0-9]{32}$/.test(session)) return send(400, { error: 'bad-request' })
        if (!deviceKeyState.enabled) return send(409, { error: 'device-keys-required' })
        pendingPairKeys()
        let entry = pairingReservations.get(session)
        if (!entry) {
          if (payload.id) return send(409, { error: 'pairing-expired' })
          if (pairingReservations.size >= 12 || deviceKeyState.keys.length >= 100)
            return send(409, { error: 'too-many-device-keys' })
          entry = { id: crypto.randomUUID(), token: newAccessToken(), session, until: Date.now() + 120000 }
          pairingReservations.set(session, entry)
        }
        if (payload.id && entry.id !== payload.id) return send(409, { error: 'pairing-changed' })
        return send(200, { ok: true, entry: { id: entry.id, token: entry.token, remaining: entry.until - Date.now() } })
      }
      if (sub === '/device-keys/create') {
        if (deviceKeyState.keys.length >= 100) return send(409, { error: 'too-many-device-keys', detail: '设备密钥数量已达到上限' })
        const days = payload.days ?? 0
        if (!Number.isInteger(days) || days < 0 || days > 365) return send(400, { error: 'invalid-days' })
        const record = createDeviceKey(payload.note, payload.hostStateReadOnly === true, null, days)
        return record
          ? send(201, { ok: true, entry: { ...record }, deviceKeys: deviceKeysPayload() })
          : send(500, { error: 'write-failed', detail: '无法保存设备密钥' })
      }
      const id = String(payload.id || '').trim()
      const index = deviceKeyState.keys.findIndex(record => record.id === id)
      if (index < 0) return send(404, { error: 'device-key-not-found', detail: '找不到该设备密钥' })
      const record = deviceKeyState.keys[index]
      if (sub === '/device-keys/host-state-access') {
        if (typeof payload.readOnly !== 'boolean') return send(400, { error: 'bad-access' })
        const previous = record.hostStateReadOnly
        record.hostStateReadOnly = payload.readOnly
        if (!saveDeviceKeys()) {
          record.hostStateReadOnly = previous
          return send(500, { error: 'write-failed' })
        }
        return send(200, { ok: true, entry: { ...record } })
      }
      if (sub === '/device-keys/note') {
        const previous = { note: record.note, updatedAt: record.updatedAt }
        record.note = String(payload.note || '').trim().slice(0, 40)
        record.updatedAt = Date.now()
        if (!saveDeviceKeys()) {
          Object.assign(record, previous)
          return send(500, { error: 'write-failed', detail: '无法保存备注' })
        }
        return send(200, { ok: true, entry: { ...record } })
      }
      if (sub === '/device-keys/rotate') {
        if (!deviceKeyLive(record)) return send(409, { error: 'device-key-expired', detail: '密钥已过期，请新建设备密钥。' })
        const previous = { token: record.token, updatedAt: record.updatedAt, lastUsedAt: record.lastUsedAt }
        record.token = newAccessToken()
        record.updatedAt = Date.now()
        record.lastUsedAt = 0
        if (!saveDeviceKeys()) {
          Object.assign(record, previous)
          return send(500, { error: 'write-failed', detail: '无法轮换设备令牌' })
        }
        pruneHarmonyPushRegistrations()
        revokeTickets('device', record.id); pruneWebSessions()
        const disconnected = kickCredential(record.id)
        return send(200, { ok: true, disconnected, entry: { ...record } })
      }
      if (sub === '/device-keys/revoke') {
        deviceKeyState.keys.splice(index, 1)
        if (!saveDeviceKeys()) {
          deviceKeyState.keys.splice(index, 0, record)
          return send(500, { error: 'write-failed', detail: '无法退出设备' })
        }
        pruneHarmonyPushRegistrations()
        revokeTickets('device', record.id); pruneWebSessions()
        const disconnected = kickCredential(record.id)
        return send(200, { ok: true, disconnected, id: record.id })
      }
      return send(404, { error: 'not-found' })
    })
    return
  }
  if (sub === '/token/rotate' && req.method === 'POST') {
    if (!adminAuthorized(req, url)) {
      authFailures++
      touchDevice(req, { failedAuth: true })
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    const r = rotateToken()
    if (!r.ok) {
      res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: r.error, detail: r.detail }))
      return
    }
    // 旧令牌立即失效: 断开已连接的 App/浏览器, 让它们重新扫码/输入
    kickRemoteClients('shared')
    touchDevice(req)
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, token: r.token, tokenMasked: r.token.slice(0, 4) + '…' + r.token.slice(-4) }))
    return
  }
  if (sub === '/shutdown' && req.method === 'POST') {
    if (!adminAuthorized(req, url)) {
      authFailures++
      touchDevice(req, { failedAuth: true })
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, bye: true }))
    // 给响应留出发送时间, 然后退出; 由插件/系统按需再拉起
    setTimeout(() => {
      recordCrash('gateway','manual-stop')
      console.log('[shutdown] 收到管理端停止指令, 网关退出')
      process.exit(0)
    }, 150)
    return
  }
  if (sub === '/upstream' && req.method === 'POST') {
    if (!adminAuthorized(req, url)) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    withRequestBody(req, res, 4096, body => {
      let value
      try { value = JSON.parse(body || '{}') } catch { value = null }
      const applied = value && typeof value.url === 'string' ? applyUpstream(value.url) : null
      if (!applied) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'invalid-upstream' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, upstream: applied }))
    })
    return
  }
  if (sub === '/note' && req.method === 'POST') {
    if (!adminAuthorized(req, url)) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    withRequestBody(req, res, 4096, body => {
      try {
        const { ip, name, id } = JSON.parse(body || '{}')
        if (typeof ip !== 'string' || typeof name !== 'string') throw new Error('bad')
        const device = id && devices.get(id)
        if (id && device?.ip !== ip) throw new Error('device changed')
        const key = device?.clientId ? 'client:' + device.clientId : ip
        const note = name.trim().slice(0, 40)
        if (note) deviceNotes[key] = note
        else delete deviceNotes[key]
        saveNotes(deviceNotes)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: true }))
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'bad-request' }))
      }
    })
    return
  }
  if (sub === '/kick' && req.method === 'POST') {
    if (!adminAuthorized(req, url)) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    withRequestBody(req, res, 1024, body => {
      try {
        const ip = JSON.parse(body || '{}').ip
        const n = typeof ip === 'string' ? kickDevice(ip) : 0
        if (n === null) {
          res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' })
          return res.end(JSON.stringify({ error: 'ambiguous-device' }))
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ kicked: n }))
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'bad-request' }))
      }
    })
    return
  }
  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ error: 'not-found' }))
}

let relayActivationRequest = null

function currentRelayActivation() {
  if (relayActivationRequest?.expiresAt <= Date.now() && relayActivationRequest.phase !== 'binding') relayActivationRequest = null
  return relayActivationRequest
}

function relayActivationView(req, canManage, request = currentRelayActivation()) {
  if (!request || !(canManage && localRelayManagement(req)) && request.owner !== relayActivationOwner(req)) return {}
  const { id, phase, expiresAt, error } = request
  return { activationRequest: { id, phase, expiresAt, ...(error ? { error } : {}) } }
}

function relayActivationOwner(req) {
  return JSON.stringify([req.dshRemoteAuth.type, req.dshRemoteAuth.id, String(req.headers['x-dsh-remote-client-id'] || '').slice(0, 96)])
}

async function activateRelayFile(code, id) {
  const before = relayHost.status().activationId
  const status = await relayHost.change('activate-file', code, id)
  if (status.activationId !== before) legacyPush('host', { type: 'host/relay-activation', activationId: status.activationId })
  return status
}

async function changeRelayActivation(req, canManage, value) {
  const fail = (code, status) => { throw Object.assign(new Error(code), { code, status }) }
  if (!localRelayPairing(req)) fail('LOCAL_PAIRING_REQUIRED', 403)
  if (value.action === 'activate-file') {
    const file = value.activation
    if (Object.keys(value).some(key => !['action', 'activation'].includes(key)) || !file ||
        Object.keys(file).some(key => !['type', 'version', 'code', 'expiresAt'].includes(key)) ||
        file.type !== 'dsh-remote-relay-activation' || file.version !== 1 || !Number.isSafeInteger(file.expiresAt) ||
        typeof file.code !== 'string' || !/^dsra_[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/.test(file.code)) fail('INVALID_ACTIVATION_FILE', 400)
    if (file.expiresAt <= Date.now()) fail('ACTIVATION_FILE_EXPIRED', 409)
    const pending = currentRelayActivation()
    if (pending?.phase === 'binding' || pending?.phase === 'pending' && (canManage || pending.code !== file.code || pending.owner !== relayActivationOwner(req))) {
      fail('RELAY_ACTIVATION_PENDING', 409)
    }
    if (canManage) return activateRelayFile(file.code, crypto.randomBytes(16).toString('hex'))
    if (!pending || pending.phase !== 'pending') relayActivationRequest = {
      id: crypto.randomBytes(16).toString('hex'), phase: 'pending', owner: relayActivationOwner(req), code: file.code,
      expiresAt: Math.min(file.expiresAt, Date.now() + 5 * 60 * 1000),
    }
    return { ...relayHost.status(), ...relayActivationView(req, canManage) }
  }
  if (!canManage || !localRelayManagement(req)) fail('RELAY_ADMIN_REQUIRED', 403)
  if (Object.keys(value).some(key => !['action', 'requestId'].includes(key))) fail('INVALID_RELAY_ACTION', 400)
  const pending = currentRelayActivation()
  if (pending?.phase !== 'pending' || pending.id !== value.requestId) fail('RELAY_ACTIVATION_NOT_PENDING', 409)
  const code = pending.code
  delete pending.code
  pending.phase = value.action === 'approve-activation' ? 'binding' : 'rejected'
  if (pending.phase === 'binding') {
    try {
      await activateRelayFile(code, pending.id)
      pending.phase = 'bound'
    } catch (error) {
      pending.phase = 'failed'
      pending.error = error.code || 'RELAY_OPERATION_FAILED'
    }
  }
  return { ...relayHost.status(), ...relayActivationView(req, canManage) }
}

async function serveRelaySettings(req, res, url) {
  cors(res)
  const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)) }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
  if (!['GET', 'POST'].includes(req.method)) { res.setHeader('allow', 'GET, POST, OPTIONS'); return reply(405, { error: 'METHOD_NOT_ALLOWED' }) }
  const canManage = adminAuthorized(req, url)
  if (!canManage && !authorized(req, url)) return reply(401, { error: 'unauthorized' })
  if (req.method === 'GET') {
    const canManageDevices = canManage && localRelayManagement(req)
    const pairingActivity = canManageDevices ? relayHost.pairingActivity() : undefined
    return reply(200, { ...relayHost.status(), canManage, canManageDevices, canPairLocally: localRelayPairing(req), pairingActivity, ...relayActivationView(req, canManage),
      ...(!req.quickTunnel&&!req.dshRemoteAuth?.hostStateReadOnly?{ownerTree:1}:{}) })
  }
  try {
    const chunks = []; let size = 0
    for await (const chunk of req) { size += chunk.length; if (size > 4096) return reply(413, { error: 'BODY_TOO_LARGE' }); chunks.push(chunk) }
    let value
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return reply(400, { error: 'INVALID_JSON' }) }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return reply(400, { error: 'INVALID_RELAY_ACTION' })
    if (value.action === 'host-billing') {
      // The temporary session can pay for this service only. Keep it out of
      // relay status, pairing data, logs and query-token requests.
      if (Object.keys(value).length !== 1 || !/^Bearer\s+/i.test(req.headers.authorization || '') ||
          req.dshRemoteAuth?.hostStateReadOnly) return reply(403, { error: 'RELAY_ADMIN_REQUIRED' })
      const session = await relayHost.billingAccess()
      if (!controlAuthorized(req, url) || req.dshRemoteAuth?.hostStateReadOnly) return reply(403, { error: 'RELAY_ADMIN_REQUIRED' })
      return reply(200, session)
    }
    if (['activate-file', 'approve-activation', 'reject-activation'].includes(value.action)) {
      const result = await changeRelayActivation(req, canManage, value)
      return reply(200, { ...result, canManage, canManageDevices: canManage && localRelayManagement(req), canPairLocally: true })
    }
    if (!canManage) return reply(403, { error: 'RELAY_ADMIN_REQUIRED' })
    if (Object.keys(value).some(key => !['action', 'key'].includes(key))) return reply(400, { error: 'INVALID_RELAY_ACTION' })
    const result = await relayHost.change(value.action, value.key)
    return reply(200, { ...result, canManage: true })
  } catch (error) {
    const known = new Set(['INVALID_AUTHORIZATION', 'HOST_ALREADY_BOUND', 'REGISTRY_BUSY', 'TRY_LATER', 'ENROLLMENT_CONNECTION_FAILED', 'ENROLLMENT_REJECTED', 'RELAY_OPERATION_BUSY', 'HOST_NOT_CONFIGURED', 'INVALID_RELAY_ACTION', 'RELAY_SERVER_MISMATCH', 'INVALID_SERVER_RESPONSE', 'HOST_ALREADY_CONFIGURED', 'LEGACY_RELAY_UNAVAILABLE', 'LOCAL_PAIRING_REQUIRED', 'INVALID_ACTIVATION_FILE', 'ACTIVATION_FILE_EXPIRED', 'RELAY_ACTIVATION_PENDING', 'RELAY_ACTIVATION_NOT_PENDING', 'RELAY_ADMIN_REQUIRED'])
    for (const code of ['HOST_BILLING_UNAVAILABLE', 'HOST_APPLICATION_UNAVAILABLE', 'HOST_PROOF_INVALID']) known.add(code)
    return reply(error.status || 503, { error: known.has(error.code) ? error.code : 'RELAY_OPERATION_FAILED' })
  }
}

// A preview must stay on the directly connected interface. A private Host alone
// cannot qualify a forwarded, brokered or public socket.
function directCuaPreview(req) {
  if (req.quickTunnel) return false
  if (!localRelayPairing(req) || req.headers.via || req.headers['x-forwarded-proto']) return false
  try {
    const host = new URL('http://' + req.headers.host).hostname.replace(/^\[|\]$/g, '')
    const local = String(req.socket.localAddress || '').replace(/^::ffff:/, '')
    const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '')
    const loop = ip => ip === '::1' || ip === '127.0.0.1'
    return (host === local || (host === 'localhost' && loop(local))) && loop(peer) === loop(local)
  } catch { return false }
}

// The embedded relay registers its own loopback sockets. A public Host or
// forwarded header is never proof of relay origin. Keep LAN-only management
// and the legacy shot/status queries separate from this narrow read path.
function relayCuaPreview(req, params) {
  if (req.quickTunnel || String(req.socket.remoteAddress).replace(/^::ffff:/, '') !== '127.0.0.1' ||
      !relayHost.isRelayRequest(req)) return false
  const id = params.get('sessionId')
  return !!id && id.length <= 256 && (params.size === 1 || (params.size === 2 && params.get('live') === '1'))
}

function localRelayPairing(req) {
  // Pairing trust must come from a direct local connection, never the broker.
  const privateAddress = value => {
    const ip = String(value || '').replace(/^::ffff:/, '').replace(/^\[|\]$/g, '')
    if (net.isIP(ip) === 4) {
      const [a,b] = ip.split('.').map(Number)
      return a === 10 || a === 127 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31
    }
    return net.isIP(ip) === 6 && (ip === '::1' || /^(?:fc|fd|fe[89ab])/i.test(ip))
  }
  if (!privateAddress(req.socket.remoteAddress) || relayHost.isRelayRequest(req)) return false
  if (['forwarded','x-forwarded-for','x-forwarded-host','x-real-ip'].some(key => req.headers[key])) return false
  try {
    const host = new URL('http://' + req.headers.host)
    return (host.hostname === 'localhost' || privateAddress(host.hostname)) && Number(host.port || 80) === req.socket.localPort
  } catch { return false }
}
function appendPairingLog(entry) {
  try {
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'
    fs.mkdirSync(path.dirname(PAIRING_LOG_FILE), { recursive: true, mode: 0o700 })
    try {
      if (fs.statSync(PAIRING_LOG_FILE).size + Buffer.byteLength(line) > PAIRING_LOG_LIMIT_BYTES) {
        try { fs.rmSync(PAIRING_LOG_FILE + '.1', { force: true }) } catch {}
        fs.renameSync(PAIRING_LOG_FILE, PAIRING_LOG_FILE + '.1')
      }
    } catch {}
    fs.appendFileSync(PAIRING_LOG_FILE, line, { mode: 0o600 })
  } catch {}
}
async function serveRelayPair(req, res, url) {
  cors(res)
  const started = Date.now(), source = String(req.socket.remoteAddress || ''), hostHeader = String(req.headers.host || '')
  const pairLog = (event, detail = {}) => appendPairingLog({ event, source, host: hostHeader, method: req.method, ms: Date.now() - started, ...detail })
  const reply = (status, value) => { res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}); res.end(JSON.stringify(value)) }
  if (!localRelayPairing(req)) { pairLog('pair.denied', { reason: 'local-only' }); return reply(403,{error:'LOCAL_PAIRING_REQUIRED'}) }
  if (req.method === 'OPTIONS') {res.writeHead(204);return res.end()}
  if (!/^Bearer \S+$/i.test(req.headers.authorization || '') || !adminAuthorized(req,url) && !authorized(req,url)) { pairLog('pair.denied', { reason: 'unauthorized' }); return reply(401,{error:'unauthorized'}) }
  if (req.method !== 'POST') { pairLog('pair.denied', { reason: 'method' }); return reply(405,{error:'METHOD_NOT_ALLOWED'}) }
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) { pairLog('pair.denied', { reason: 'content-type' }); return reply(415,{error:'JSON_REQUIRED'}) }
  pairLog('pair.attempt')
  try {
    const chunks=[]; let size=0
    for await (const chunk of req) {size+=chunk.length;if(size>1024){pairLog('pair.rejected',{code:'BODY_TOO_LARGE'});return reply(413,{error:'BODY_TOO_LARGE'})};chunks.push(chunk)}
    let value
    try {value=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{pairLog('pair.rejected',{code:'INVALID_JSON'});return reply(400,{error:'INVALID_JSON'})}
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key=>!['fingerprint','label','setupId'].includes(key)) || (value.setupId !== undefined && (typeof value.setupId !== 'string' || !/^[a-f0-9]{32}$/.test(value.setupId)))) { pairLog('pair.rejected',{code:'INVALID_DEVICE'}); return reply(400,{error:'INVALID_DEVICE'}) }
    if (!relayHost.e2eeEnabled || !relayHost.endpoint) { pairLog('pair.rejected',{code:'E2EE_NOT_CONFIGURED'}); return reply(409,{error:'E2EE_NOT_CONFIGURED'}) }
    if (value.fingerprint !== relayHost.e2eeFingerprint) { pairLog('pair.rejected',{code:'E2EE_PAIRING_CHANGED'}); return reply(409,{error:'E2EE_PAIRING_CHANGED'}) }
    const result=await relayHost.changeDevice({action:'create-device',label:value.label,days:30,setupId:value.setupId})
    pairLog('pair.created', { deviceId: String(result?.pairing?.deviceId || '').slice(0, 64), expiresAt: Number(result?.pairing?.expiresAt) || 0, label: String(value.label || '').slice(0, 80), relayPhase: String(relayHost.phase || '') })
    return reply(200,{pairing:result.pairing})
  } catch(error) {
    const known=new Set(['INVALID_DEVICE','E2EE_DEVICE_LIMIT','E2EE_SETUP_ALREADY_USED','RELAY_OPERATION_BUSY','E2EE_NOT_CONFIGURED','HOST_NOT_CONFIGURED'])
    pairLog('pair.failed', { code: String(error?.code || 'E2EE_OPERATION_FAILED'), httpStatus: Number(error?.status) || 503 })
    return reply(error.status||503,{error:known.has(error.code)?error.code:'E2EE_OPERATION_FAILED'})
  }
}
function localRelayManagement(req) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) || relayHost.isRelayRequest(req)) return false
  try {
    const host = new URL('http://' + req.headers.host)
    if (!['localhost','127.0.0.1','[::1]'].includes(host.hostname)) return false
    if (Number(host.port || 80) !== req.socket.localPort) return false
    if (req.headers.origin && new URL(req.headers.origin).host !== host.host) return false
    return true
  } catch { return false }
}
async function serveRelayDevices(req, res, url) {
  const reply = (status, value) => {res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value))}
  if (!localRelayManagement(req)) return reply(403,{error:'LOCAL_MANAGEMENT_REQUIRED'})
  if (!adminAuthorized(req,url)) return reply(403,{error:'RELAY_ADMIN_REQUIRED'})
  if (req.method === 'GET') return reply(200,relayHost.deviceStatus())
  if (req.method !== 'POST') return reply(405,{error:'METHOD_NOT_ALLOWED'})
  try {
    const chunks=[];let size=0
    for await (const chunk of req) {size+=chunk.length;if(size>2048)return reply(413,{error:'BODY_TOO_LARGE'});chunks.push(chunk)}
    let value
    try {value=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return reply(400,{error:'INVALID_JSON'})}
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k=>!['action','id','label','days','confirm'].includes(k))) return reply(400,{error:'INVALID_RELAY_ACTION'})
    return reply(200,await relayHost.changeDevice(value))
  } catch(error) {
    const known = new Set(['RELAY_OPERATION_BUSY','HOST_NOT_CONFIGURED','E2EE_CONFIRMATION_REQUIRED','E2EE_NOT_CONFIGURED','INVALID_DEVICE','DEVICE_NOT_FOUND','E2EE_DEVICE_LIMIT','INVALID_RELAY_ACTION','E2EE_IDENTITY_INVALID','E2EE_DEVICE_STATE_INVALID','E2EE_DISABLED_BY_POLICY'])
    return reply(error.status||503,{error:known.has(error.code)?error.code:'E2EE_OPERATION_FAILED'})
  }
}

// ---------- /fs 文件传输: 实现 ----------
function fsJson(res, status, body, extraHeaders = {}) {
  cors(res)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...extraHeaders })
  res.end(JSON.stringify(body))
}

// Only compress successful directory and text-preview reads. File bytes,
// resume offsets, upload receipts and errors keep their own wire format.
function fsReadJson(res, body) {
  cors(res)
  sendHttpBody(res, 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify(body), true)
}

function fsAuthorized(req, url, res) {
  const ok = authorized(req, url)
  touchDevice(req, ok ? {} : { failedAuth: true })
  if (!ok) {
    authFailures++
    fsJson(res, 401, { error: 'unauthorized' })
    return false
  }
  return true
}

function fsInsideRootFor(pathApi, abs, root, caseInsensitive = false) {
  const normal = value => pathApi.sep === '\\'
    ? String(value || '').replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '') : String(value || '')
  let candidate = pathApi.resolve(normal(abs))
  let boundary = pathApi.resolve(normal(root))
  if (caseInsensitive) {
    candidate = candidate.toLowerCase()
    boundary = boundary.toLowerCase()
  }
  const relative = pathApi.relative(boundary, candidate)
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + pathApi.sep) && !pathApi.isAbsolute(relative))
}

function fsInsideRoot(abs, root) {
  return fsInsideRootFor(path, abs, root, process.platform === 'win32')
}

function fsWorkspacePath(value) {
  const raw = String(value?.path || value?.cwd || value?.root || '').trim()
  if (!raw || !path.isAbsolute(raw)) return ''
  return path.resolve(raw)
}

async function loadFsWorkspaceRoots(force = false) {
  const owner = UPSTREAM
  const now = Date.now()
  if (!force && now - fsWorkspaceRootsCache.fetchedAt < FS_WORKSPACE_CACHE_MS) return fsWorkspaceRootsCache
  if (fsWorkspaceRootsFetch) return fsWorkspaceRootsFetch
  fsWorkspaceRootsFetch = (async () => {
    try {
      let value
      if (await detectUpstreamApiFlavor() === 'modern') {
        value = modernState.workspaces
        // The slash protocol receives workspace state over a stream. Immediately
        // after a protocol switch that baseline may not have arrived yet; retain
        // a working dotted workspace.list implementation when this particular
        // DSH release still exposes it instead of denying an otherwise valid root.
        if (!Array.isArray(value?.items) || !value.items.length) {
          try {
            const legacy = await forwardLegacyRpc(new URL('/api/workspace.list', UPSTREAM), JSON.stringify({
              type: 'client-request', rpcId: crypto.randomUUID(), method: 'workspace.list', payload: {},
            }))
            const body = JSON.parse(legacy.raw || '{}')
            if (legacy.status === 200 && body?.result?.ok) value = body.result.value
          } catch {}
        }
      } else {
        const target = new URL('/api/workspace.list', UPSTREAM)
        const res = await fetch(target, {
          method: 'POST',
          headers: dshUpstreamHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({ type: 'client-request', rpcId: crypto.randomUUID(), method: 'workspace.list', payload: {} }),
          signal: AbortSignal.timeout(Math.min(8000, UPSTREAM_REQUEST_TIMEOUT_MS)),
        })
        if (!res.ok) throw new Error(`workspace.list HTTP ${res.status}`)
        const body = await res.json()
        value = body?.result?.ok ? body.result.value : null
      }
      const items = Array.isArray(value?.items) ? value.items : []
      const roots = [...new Set(items.map(fsWorkspacePath).filter(Boolean))]
      const reals = roots.map(root => { try { return (fs.realpathSync.native || fs.realpathSync)(root) } catch { return null } }).filter(Boolean)
      if (owner === UPSTREAM) fsWorkspaceRootsCache = { roots, reals, fetchedAt: Date.now() }
    } catch {
      // DSH 重启期间保留上次成功的工作区根；缓存为空时仍仅允许显式 FS_ROOTS。
      if (owner === UPSTREAM) fsWorkspaceRootsCache = { ...fsWorkspaceRootsCache, fetchedAt: Date.now() }
    } finally {
      if (owner === UPSTREAM) fsWorkspaceRootsFetch = null
    }
    return fsWorkspaceRootsCache
  })()
  return fsWorkspaceRootsFetch
}

/** 把用户给的 path 解析为绝对路径，并仅允许显式根或 DSH 已登记工作区。 */
async function fsResolve(input) {
  const raw = String(input ?? '').trim()
  let abs
  if (!raw || raw === '~') abs = FS_ROOTS[0]
  else if (/^~[\\/]/.test(raw)) abs = path.resolve(FS_DEFAULT_ROOT, raw.slice(2))
  else if (path.isAbsolute(raw)) abs = path.resolve(raw)
  else abs = path.resolve(FS_ROOTS[0], raw) // 相对路径按默认根解析
  if (fsProtectedPath(abs)) return { error: 'forbidden' }
  if (FS_ROOTS.some(root => fsInsideRoot(abs, root))) return { abs }
  if (FS_WINDOWS_DEFAULT) return { error: 'forbidden' }
  let workspaces = await loadFsWorkspaceRoots(false)
  if (workspaces.roots.some(root => fsInsideRoot(abs, root))) return { abs }
  // 新建/刚加入的工作区可能还没进入 15s 缓存，未命中时强制刷新一次。
  workspaces = await loadFsWorkspaceRoots(true)
  if (workspaces.roots.some(root => fsInsideRoot(abs, root))) return { abs }
  return { error: 'forbidden' }
}

/** realpath 复核: 符号链接目标也必须落在允许根内。 */
function fsRealChecked(abs) {
  let real
  try {
    real = (fs.realpathSync.native || fs.realpathSync)(abs)
  } catch (err) {
    return { error: err.code === 'ENOENT' ? 'not-found' : 'permission-denied' }
  }
  if (!fsInsideReal(real)) return { error: 'forbidden' }
  if (fsProtectedPath(real)) return { error: 'forbidden' }
  return { abs: real }
}

function fsContentDisposition(name) {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download'
  const star = encodeURIComponent(name).replace(/['()*]/g, c =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`
}

/** 单段 Range: bytes=a-b / bytes=a- / bytes=-n。多段或不合法返回 null(按 200 整文件处理)。 */
function fsParseRange(header, size) {
  if (!header || size <= 0) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim())
  if (!m) return null
  const s = m[1], e = m[2]
  if (s === '' && e === '') return null
  if (s === '') { // 末尾 n 字节
    const n = Number(e)
    if (!Number.isFinite(n) || n <= 0) return null
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(s)
  if (!Number.isFinite(start) || start < 0) return null
  if (e === '') return { start, end: size - 1 }
  const end = Number(e)
  if (!Number.isFinite(end) || end < start) return null
  return { start, end: Math.min(end, size - 1) }
}

function fsEntityTag(st) {
  return `"${Number(st.size).toString(16)}-${Math.floor(Number(st.mtimeMs)).toString(16)}"`
}

function fsIfRangeMatches(value, etag, mtimeMs) {
  if (!value) return true
  if (String(value).trim() === etag) return true
  const time = Date.parse(String(value))
  return Number.isFinite(time) && time >= Math.floor(Number(mtimeMs) / 1000) * 1000
}

const compareFileNames = new Intl.Collator('zh-CN', { numeric: true }).compare
async function fsList(req, res, url) {
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' })
    res.end()
    return
  }
  if (!fsAuthorized(req, url, res)) return
  const resolved = await fsResolve(url.searchParams.get('path') ?? '')
  if (resolved.error) return fsJson(res, resolved.error === 'forbidden' ? 403 : 404, { error: resolved.error })
  const checked = fsRealChecked(resolved.abs)
  if (checked.error) return fsJson(res, checked.error === 'forbidden' ? 403 : 404, { error: checked.error })

  let st
  try { st = fs.statSync(checked.abs) } catch (err) {
    return fsJson(res, err.code === 'ENOENT' ? 404 : 403, { error: err.code === 'ENOENT' ? 'not-found' : 'permission-denied' })
  }
  if (!st.isDirectory()) return fsJson(res, 400, { error: 'not-a-directory' })

  let dirents
  try { dirents = fs.readdirSync(checked.abs, { withFileTypes: true }) } catch {
    return fsJson(res, 403, { error: 'permission-denied' })
  }
  const entries = []
  for (const d of dirents) {
    const full = path.join(checked.abs, d.name)
    if (fsProtectedPath(full)) continue
    try {
      // 符号链接指向允许根之外时直接不展示, 点进去/下载也必然被 realpath 复核拒绝
      if (d.isSymbolicLink()) {
        const real = (fs.realpathSync.native || fs.realpathSync)(full)
        if (!fsInsideReal(real) || fsProtectedPath(real)) continue
      }
      const info = fs.statSync(full)
      if (!info.isFile() && !info.isDirectory()) continue
      entries.push({
        name: d.name,
        // Keep entry addresses in the same namespace as the requested directory.
        // Native realpath may expand Windows short names or change their casing.
        path: path.join(resolved.abs, d.name),
        type: info.isDirectory() ? 'dir' : 'file',
        size: info.isDirectory() ? 0 : info.size,
        mtimeMs: Math.round(info.mtimeMs)
      })
    } catch {
      // 单个条目无权限/已消失: 跳过, 不让整个列表失败
    }
  }
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
    return compareFileNames(a.name, b.name)
  })
  fsReadJson(res, {
    path: resolved.abs,
    entries,
    roots: FS_ROOTS,
    platform: process.platform,
    separator: path.sep,
  })
}

async function fsFile(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  if (!fsAuthorized(req, url, res)) return
  const resolved = await fsResolve(url.searchParams.get('path') ?? '')
  if (resolved.error) return fsJson(res, resolved.error === 'forbidden' ? 403 : 404, { error: resolved.error })
  const checked = fsRealChecked(resolved.abs)
  if (checked.error) return fsJson(res, checked.error === 'forbidden' ? 403 : 404, { error: checked.error })

  let st
  try { st = fs.statSync(checked.abs) } catch (err) {
    return fsJson(res, err.code === 'ENOENT' ? 404 : 403, { error: err.code === 'ENOENT' ? 'not-found' : 'permission-denied' })
  }
  if (!st.isFile()) return fsJson(res, 400, { error: 'not-a-file' })

  if (url.searchParams.get('download') === '1') {
    const limit = relayHost.uploadLimit(req, true)
    if (limit !== null && st.size > limit) return fsJson(res, 413, { error: 'BASIC_DOWNLOAD_TOO_LARGE', limit })
  }
  const etag = fsEntityTag(st)
  const lastModified = st.mtime.toUTCString()
  if (!req.headers.range && req.headers['if-none-match'] === etag) {
    cors(res)
    res.writeHead(304, { etag, 'last-modified': lastModified, 'cache-control': 'no-cache' })
    res.end()
    return
  }
  const range = fsIfRangeMatches(req.headers['if-range'], etag, st.mtimeMs)
    ? fsParseRange(req.headers.range, st.size)
    : null
  if (range && range.start >= st.size) {
    cors(res)
    res.writeHead(416, {
      'content-type': 'application/json; charset=utf-8',
      'content-range': `bytes */${st.size}`,
      'accept-ranges': 'bytes'
    })
    res.end(JSON.stringify({ error: 'range-not-satisfiable', size: st.size }))
    return
  }

  const ext = path.extname(checked.abs).toLowerCase()
  cors(res)
  res.writeHead(range ? 206 : 200, {
    'content-type': FS_MIME[ext] || 'application/octet-stream',
    'content-length': range ? range.end - range.start + 1 : st.size,
    'content-disposition': fsContentDisposition(path.basename(checked.abs)),
    'accept-ranges': 'bytes',
    etag,
    'last-modified': lastModified,
    'cache-control': 'no-cache',
    ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${st.size}` } : {})
  })
  if (req.method === 'HEAD') { res.end(); return }
  const stream = range
    ? fs.createReadStream(checked.abs, { start: range.start, end: range.end })
    : fs.createReadStream(checked.abs)
  stream.on('error', () => { try { res.destroy() } catch {} })
  stream.pipe(res)
}

async function fsPreview(req, res, url) {
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' })
    res.end()
    return
  }
  if (!fsAuthorized(req, url, res)) return
  const resolved = await fsResolve(url.searchParams.get('path') ?? '')
  if (resolved.error) return fsJson(res, resolved.error === 'forbidden' ? 403 : 404, { error: resolved.error })
  const checked = fsRealChecked(resolved.abs)
  if (checked.error) return fsJson(res, checked.error === 'forbidden' ? 403 : 404, { error: checked.error })

  let st
  try { st = fs.statSync(checked.abs) } catch (err) {
    return fsJson(res, err.code === 'ENOENT' ? 404 : 403, { error: err.code === 'ENOENT' ? 'not-found' : 'permission-denied' })
  }
  if (!st.isFile()) return fsJson(res, 400, { error: 'not-a-file' })

  const name = path.basename(checked.abs)
  const lowerName = name.toLowerCase()
  const extension = lowerName === 'dockerfile' ? '.dockerfile' : path.extname(lowerName)
  if (!FS_PREVIEW_EXTENSIONS.has(extension)) {
    return fsJson(res, 415, { error: 'preview-unsupported', extension })
  }
  if (st.size > FS_PREVIEW_MAX) {
    return fsJson(res, 413, { error: 'preview-too-large', size: st.size, limit: FS_PREVIEW_MAX })
  }

  let content
  try {
    const bytes = fs.readFileSync(checked.abs)
    if (bytes.includes(0)) return fsJson(res, 415, { error: 'preview-binary' })
    content = bytes.toString('utf8')
  } catch (err) {
    return fsJson(res, 403, { error: 'permission-denied', detail: err.message })
  }
  fsReadJson(res, { name, path: resolved.abs, extension, size: st.size, content })
}

function fsValidName(name) {
  if (typeof name !== 'string') return false
  if (!name || name === '.' || name === '..') return false
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false
  if (path.basename(name) !== name) return false
  if (Buffer.byteLength(name, 'utf8') > 255 || name.length > 255) return false
  return true
}

/** 流式计算文件 SHA-256(十六进制)。2GB 也就一次顺序读, 落盘前校验足够快。 */
function sha256FileHex(file, cb) {
  const hash = crypto.createHash('sha256')
  let stream
  try {
    stream = fs.createReadStream(file)
  } catch (err) {
    cb(err)
    return
  }
  stream.on('error', (err) => cb(err))
  stream.on('data', (chunk) => hash.update(chunk))
  stream.on('end', () => cb(null, hash.digest('hex')))
}

/* 进行中的续传写流: 取消时先 destroy 再删分片, 避免“先删后写”竞态 */
const activeUploads = new Map()
const uploadPartDirs = new Set()
// Two gateways may expose the same workspace. Keep their temporary files
// disjoint even if both clients chose the same upload session.
const uploadPartOwner = '.v2-' + operationHash(JSON.stringify([INSTANCE_DIR, path.resolve(TOKEN_FILE)])).slice(0, 24)
function fsActiveKey(dirReal, name, session) {
  const key = fsPartPath(dirReal, name, session)
  return process.platform === 'win32' ? key.toLowerCase() : key
}

function rememberUploadDir(dirReal) {
  uploadPartDirs.add(dirReal)
}

function uploadDirHasActive(dirReal) {
  const dir = process.platform === 'win32' ? dirReal.toLowerCase() : dirReal
  for (const key of activeUploads.keys()) if (path.dirname(key) === dir) return true
  return false
}

function cleanupExpiredUploadParts(dirReal = '') {
  const dirs = dirReal ? [dirReal] : [...uploadPartDirs]
  const now = Date.now()
  for (const dir of dirs) {
    if (uploadDirHasActive(dir)) continue
    let entries
    try { entries = fs.readdirSync(dir) } catch { continue }
    for (const name of entries) {
      if (!name.startsWith('.') || !name.includes('.dsh-remote-part-') || !name.endsWith(uploadPartOwner)) continue
      const file = path.join(dir, name)
      try {
        const st = fs.statSync(file)
        if (st.isFile() && now - st.mtimeMs > FS_UPLOAD_TTL_MS) fs.unlinkSync(file)
      } catch {}
    }
  }
}

const uploadCleanupTimer = setInterval(() => cleanupExpiredUploadParts(), 15 * 60 * 1000)
uploadCleanupTimer.unref?.()

function fsUploadHeaders(offset, length = null, expiresAt = null) {
  const headers = { 'upload-offset': String(Math.max(0, Number(offset) || 0)) }
  if (Number.isSafeInteger(length) && length >= 0) headers['upload-length'] = String(length)
  if (Number.isFinite(expiresAt)) headers['upload-expires'] = new Date(expiresAt).toUTCString()
  return headers
}

/** 打开上传目标: 同名冲突/符号链接/临时文件都在这层判定。 */
function fsOpenUploadTarget(res, url, dirLex, dirReal, name) {
  if (!fsValidName(name)) {
    fsJson(res, 400, { error: 'bad-name', detail: '文件名不能为空且不能包含路径分隔符' })
    return null
  }
  const target = path.join(dirReal, name)
  const overwrite = url.searchParams.get('overwrite') === '1' || url.searchParams.get('overwrite') === 'true'
  if (fsProtectedPath(target)) {
    fsJson(res, 403, { error: 'forbidden' })
    return null
  }
  let exists = false
  try {
    const st = fs.lstatSync(target)
    exists = true
    if (st.isSymbolicLink()) {
      fsJson(res, 403, { error: 'symlink-forbidden', detail: '拒绝覆盖符号链接' })
      return null
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      fsJson(res, 403, { error: 'permission-denied', detail: err.message })
      return null
    }
  }
  if (exists && !overwrite) {
    fsJson(res, 409, { error: 'conflict', detail: '文件已存在, 追加 overwrite=1 可覆盖' })
    return null
  }
  let temporaryName = `.${name}.dsh-remote-part-${process.pid}-${crypto.randomBytes(4).toString('hex')}${uploadPartOwner}`
  if (Buffer.byteLength(temporaryName) > 255) temporaryName = `.dsh-remote-part-${crypto.randomBytes(16).toString('hex')}${uploadPartOwner}`
  const tmp = path.join(dirReal, temporaryName)
  let stream
  try {
    stream = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 })
  } catch (err) {
    fsJson(res, 403, { error: 'permission-denied', detail: err.message })
    return null
  }
  return { stream, tmp, target, displayPath: path.join(dirLex, name), name, overwrite, bytes: 0 }
}

/** 上传管道: 计数限量, 成功后 rename(先写 .part 再原子落位)。 */
function fsUploadPipe(res, url, dirLex, dirReal, name) {
  const up = fsOpenUploadTarget(res, url, dirLex, dirReal, name)
  return up ? fsUploadPipeFromTarget(res, up) : null
}

/** 同目录提交：覆盖用原子 rename；禁止覆盖用排他 link，绝不先删旧文件。 */
function fsCommitUpload(tmp, target, overwrite) {
  if (overwrite) fs.renameSync(tmp, target)
  else {
    fs.linkSync(tmp, target)
    // 目标已提交，临时名字清理失败不应把成功误报为失败。
    try { fs.unlinkSync(tmp) } catch {}
  }
}

function fsUploadPipeFromTarget(res, up) {
  let finished = false
  let ending = false
  let written = false
  const cleanup = () => {
    if (finished) return
    finished = true
    try { up.stream.destroy() } catch {}
    up.stream.once('close', () => { try { fs.unlinkSync(up.tmp) } catch {} })
  }
  up.stream.on('error', () => {
    if (finished) return
    finished = true
    up.stream.once('close', () => { try { fs.unlinkSync(up.tmp) } catch {} })
    if (!res.headersSent) fsJson(res, 500, { error: 'write-failed' })
    else try { res.destroy() } catch {}
  })
  up.stream.once('finish', () => { written = true })
  up.stream.once('close', () => {
    if (finished || !written) return
    finished = true
    try {
      fsCommitUpload(up.tmp, up.target, up.overwrite)
    } catch (err) {
      try { fs.unlinkSync(up.tmp) } catch {}
      if (!res.headersSent) fsJson(res, err.code === 'EEXIST' ? 409 : 403, { error: err.code === 'EEXIST' ? 'conflict' : 'write-failed', detail: err.message })
      return
    }
    fsJson(res, 201, { ok: true, path: up.displayPath, name: up.name, size: up.bytes })
  })
  return {
    write(chunk) {
      if (finished || ending) return
      up.bytes += chunk.length
      if (up.bytes > FS_MAX_UPLOAD) {
        cleanup()
        if (!res.headersSent) fsJson(res, 413, { error: 'too-large', limit: FS_MAX_UPLOAD })
        else try { res.destroy() } catch {}
        return
      }
      up.stream.write(chunk)
    },
    end() {
      if (finished || ending) return
      ending = true
      up.stream.end()
    },
    abort(status, msg) {
      cleanup()
      if (!res.headersSent) fsJson(res, status, { error: msg })
      else try { res.destroy() } catch {}
    }
  }
}

function fsUploadRaw(req, res, url, dirLex, dirReal) {
  const name = url.searchParams.get('name') || ''
  const pipe = fsUploadPipe(res, url, dirLex, dirReal, name)
  if (!pipe) return
  req.on('aborted', () => pipe.abort(400, 'client-aborted'))
  req.on('error', () => pipe.abort(400, 'client-aborted'))
  req.on('data', (chunk) => pipe.write(chunk))
  req.on('end', () => pipe.end())
}

/** 零依赖流式 multipart 解析: 只取第一个文件部分, 2GB 也不会整块进内存。 */
function fsUploadMultipart(req, res, url, dirLex, dirReal, boundary) {
  const queryName = url.searchParams.get('name') || ''
  if (!boundary || boundary.length > 70 || /[^\x20-\x7e]/.test(boundary)) return fsJson(res, 400, { error: 'bad-multipart' })
  const marker = Buffer.from('\r\n--' + boundary)
  const first = Buffer.from('--' + boundary + '\r\n')
  let head = Buffer.alloc(0)
  let tail = Buffer.alloc(0)
  let state = 'headers' // headers -> data -> remainder/closed -> done
  let pipe = null

  const fail = (status, msg) => {
    if (state === 'failed' || state === 'done') return
    state = 'failed'
    if (pipe) pipe.abort(status, msg)
    else if (!res.headersSent) fsJson(res, status, { error: msg })
  }

  const process = (buf, final = false) => {
    if (['closed', 'failed', 'done'].includes(state)) return
    if (state === 'headers') {
      head = Buffer.concat([head, buf])
      if (head.length > 64 * 1024) return fail(400, 'multipart-headers-too-large')
      const idx = head.indexOf('\r\n\r\n')
      if (idx === -1) return
      if (!head.subarray(0, first.length).equals(first)) return fail(400, 'bad-multipart')
      const headerText = head.slice(0, idx).toString('utf8')
      let partName = queryName
      if (!partName) {
        const m = /filename="([^"]*)"/i.exec(headerText)
        partName = m ? path.basename(String(m[1]).replace(/\\/g, '/')) : ''
      }
      if (!fsValidName(partName)) return fail(400, 'bad-name')
      pipe = fsUploadPipe(res, url, dirLex, dirReal, partName)
      if (!pipe) { state = 'done'; return }
      const rest = head.slice(idx + 4)
      head = null
      state = 'data'
      if (rest.length) process(rest)
      return
    }
    // A boundary prefix inside file data is not a delimiter unless its suffix is valid.
    buf = Buffer.concat([tail, buf])
    let from = 0
    while (true) {
      const idx = buf.indexOf(marker, from)
      if (idx < 0) break
      const suffix = idx + marker.length
      if (buf.length < suffix + 2) {
        if (state === 'data' && idx) pipe.write(buf.subarray(0, idx))
        tail = buf.subarray(idx); return
      }
      const ending = buf.subarray(suffix, suffix + 2).toString('ascii')
      if (ending === '--') {
        const after = suffix + 2
        if (!final && buf.length < after + 2) {
          if (state === 'data' && idx) pipe.write(buf.subarray(0, idx))
          tail = buf.subarray(idx); return
        }
        if (buf.length === after || buf.subarray(after, after + 2).toString('ascii') === '\r\n') {
          if (state === 'data' && idx) pipe.write(buf.subarray(0, idx))
          tail = Buffer.alloc(0); state = 'closed'; return
        }
      } else if (ending === '\r\n') {
        if (state === 'data' && idx) pipe.write(buf.subarray(0, idx))
        state = 'remainder'
        buf = buf.subarray(suffix + 2); from = 0; continue
      }
      from = idx + 1
    }
    const keep = Math.min(buf.length, marker.length + 3)
    if (state === 'data' && buf.length > keep) pipe.write(buf.subarray(0, buf.length - keep))
    tail = buf.subarray(buf.length - keep)
  }

  req.on('aborted', () => { if (pipe) pipe.abort(400, 'client-aborted') })
  req.on('error', () => { if (pipe) pipe.abort(400, 'client-aborted') })
  req.on('data', (chunk) => process(chunk))
  req.on('end', () => {
    if (state === 'failed' || state === 'done') return
    if (state === 'headers') return fail(400, 'no-file-part')
    if (state !== 'closed') process(Buffer.alloc(0), true)
    if (state !== 'closed') return fail(400, 'bad-multipart')
    state = 'done'; pipe.end()
  })
}

/* ---------- /fs/upload 断点续传 ----------
 * 分块模式: POST /fs/upload?path=..&name=..&session=<uuid>&offset=N[&finish=1][&overwrite=1]
 *   - 每一块是 raw body, 服务端写到 .<name>.dsh-remote-part-<session> 的 offset 处
 *   - offset=0 重开; offset<已有大小 = 回卷重写; offset>已有大小 = 409 offset-mismatch
 *   - finish=1 时原子 rename 到目标名; 否则返回 {partial:true,size,offset}
 * 查询进度: GET /fs/upload-probe?path=..&name=..&session=<uuid>
 */
function fsPartPath(dirReal, name, session) {
  const s = String(session || 'default').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'default'
  let partName = `.${name}.dsh-remote-part-${s}${uploadPartOwner}`
  if (Buffer.byteLength(partName) > 255) partName = `.dsh-remote-part-${crypto.createHash('sha256').update(name).digest('hex').slice(0, 32)}-${s}${uploadPartOwner}`
  return path.join(dirReal, partName)
}

function fsTargetState(target) {
  try {
    const st = fs.lstatSync(target)
    if (st.isSymbolicLink()) return { status: 403, error: 'symlink-forbidden', detail: '拒绝覆盖符号链接' }
    return { exists: true }
  } catch (err) {
    if (err.code === 'ENOENT') return { exists: false }
    return { status: 403, error: 'permission-denied', detail: err.message }
  }
}

async function fsUploadProbe(req, res, url) {
  if (req.method !== 'GET') {
    res.writeHead(405, { allow: 'GET' })
    res.end()
    return
  }
  if (!fsAuthorized(req, url, res)) return
  touchDevice(req)
  const resolved = await fsResolve(url.searchParams.get('path') ?? '')
  if (resolved.error) return fsJson(res, resolved.error === 'forbidden' ? 403 : 404, { error: resolved.error })
  const checked = fsRealChecked(resolved.abs)
  if (checked.error) return fsJson(res, checked.error === 'forbidden' ? 403 : 404, { error: checked.error })
  rememberUploadDir(checked.abs)
  cleanupExpiredUploadParts(checked.abs)
  const name = url.searchParams.get('name') || ''
  if (!fsValidName(name)) return fsJson(res, 400, { error: 'bad-name' })
  const part = fsPartPath(checked.abs, name, url.searchParams.get('session') || 'default')
  let partialSize = 0, partExists = false
  let expiresAt = null
  try {
    const st = fs.statSync(part)
    if (st.isFile()) { partialSize = st.size; partExists = true; expiresAt = st.mtimeMs + FS_UPLOAD_TTL_MS }
  } catch {}
  const lengthRaw = url.searchParams.get('size')
  const uploadLength = lengthRaw === null || lengthRaw === '' ? null : Number(lengthRaw)
  if (uploadLength !== null && (!Number.isSafeInteger(uploadLength) || uploadLength < 0)) {
    return fsJson(res, 400, { error: 'bad-length', detail: 'size 必须是非负整数' })
  }
  const probeTarget = path.join(checked.abs, name)
  if (fsProtectedPath(probeTarget)) return fsJson(res, 403, { error: 'forbidden' })
  const target = fsTargetState(probeTarget)
  let targetSize = 0
  if (target.exists) {
    try { targetSize = fs.statSync(path.join(checked.abs, name)).size } catch {}
  }
  fsJson(res, 200, {
    ok: true,
    name,
    partialSize,
    partExists,
    targetExists: !!target.exists,
    targetSize,
    uploadLength,
    expiresAt
  }, fsUploadHeaders(partialSize, uploadLength, expiresAt))
}

/** POST /fs/mkdir?path=<parent>&name=<directory> 创建一个工作区目录。 */
async function fsMkdir(req, res, url) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  if (!fsAuthorized(req, url, res)) return
  touchDevice(req)
  const resolved = await fsResolve(url.searchParams.get('path') ?? '')
  if (resolved.error) return fsJson(res, resolved.error === 'forbidden' ? 403 : 404, { error: resolved.error })
  const checked = fsRealChecked(resolved.abs)
  if (checked.error) return fsJson(res, checked.error === 'forbidden' ? 403 : 404, { error: checked.error })
  try {
    if (!fs.statSync(checked.abs).isDirectory()) return fsJson(res, 400, { error: 'not-a-directory' })
  } catch (err) {
    return fsJson(res, err.code === 'ENOENT' ? 404 : 403, { error: err.code === 'ENOENT' ? 'not-found' : 'permission-denied' })
  }

  const name = url.searchParams.get('name') || ''
  if (!fsValidName(name)) return fsJson(res, 400, { error: 'bad-name', detail: '目录名不能为空且不能包含路径分隔符' })
  const target = path.join(checked.abs, name)
  if (fsProtectedPath(target)) return fsJson(res, 403, { error: 'forbidden' })
  try {
    fs.mkdirSync(target)
  } catch (err) {
    if (err.code === 'EEXIST') return fsJson(res, 409, { error: 'exists' })
    return fsJson(res, ['EACCES', 'EPERM', 'EROFS'].includes(err.code) ? 403 : 400, { error: 'mkdir-failed', detail: err.message })
  }
  fsJson(res, 201, { ok: true, name, path: path.join(resolved.abs, name) })
}

function fsUploadResumable(req, res, url, dirLex, dirReal, maxUpload = FS_MAX_UPLOAD) {
  rememberUploadDir(dirReal)
  cleanupExpiredUploadParts(dirReal)
  const name = url.searchParams.get('name') || ''
  if (!fsValidName(name)) return fsJson(res, 400, { error: 'bad-name', detail: '文件名不能为空且不能包含路径分隔符' })
  const session = url.searchParams.get('session') || ''
  if (!session) return fsJson(res, 400, { error: 'missing-session', detail: '断点续传需要 session 参数' })
  const activeKey = fsActiveKey(dirReal, name, session)
  if (activeUploads.has(activeKey)) return fsJson(res, 409, { error: 'upload-busy' })
  const queryOffsetRaw = url.searchParams.get('offset')
  const headerOffsetRaw = req.headers['upload-offset']
  const offsetRaw = queryOffsetRaw ?? headerOffsetRaw
  const offset = Number(offsetRaw)
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return fsJson(res, 400, { error: 'bad-offset', detail: 'offset 必须是非负整数' })
  }
  if (queryOffsetRaw !== null && headerOffsetRaw !== undefined && Number(headerOffsetRaw) !== offset) {
    return fsJson(res, 400, { error: 'offset-mismatch', detail: 'URL offset 与 Upload-Offset 不一致' })
  }
  const lengthRaw = url.searchParams.get('size') ?? req.headers['upload-length']
  const uploadLength = lengthRaw === null || lengthRaw === undefined || lengthRaw === '' ? null : Number(lengthRaw)
  if (uploadLength !== null && (!Number.isSafeInteger(uploadLength) || uploadLength < 0)) {
    return fsJson(res, 400, { error: 'bad-length', detail: 'size/Upload-Length 必须是非负整数' })
  }
  if (uploadLength !== null && uploadLength > maxUpload) return fsJson(res, 413, { error: 'too-large', limit: maxUpload })
  const finish = url.searchParams.get('finish') === '1' || url.searchParams.get('complete') === '1'
  const overwrite = url.searchParams.get('overwrite') === '1' || url.searchParams.get('overwrite') === 'true'
  const sha256Expected = (url.searchParams.get('sha256') || '').trim().toLowerCase()
  if (sha256Expected && !/^[0-9a-f]{64}$/.test(sha256Expected)) {
    return fsJson(res, 400, { error: 'bad-sha256', detail: 'sha256 必须是 64 位十六进制' })
  }
  const part = fsPartPath(dirReal, name, session)
  const target = path.join(dirReal, name)

  // 已有分片尺寸对齐: 回卷重写允许, 越界/缺洞拒绝
  if (fsProtectedPath(target)) return fsJson(res, 403, { error: 'forbidden' })
  let existing = 0
  try {
    const st = fs.statSync(part)
    if (!st.isFile()) return fsJson(res, 409, { error: 'part-conflict', detail: '分片路径被占用' })
    existing = st.size
  } catch (err) {
    if (err.code !== 'ENOENT') return fsJson(res, 403, { error: 'permission-denied', detail: err.message })
  }
  if (offset === 0) {
    try { if (existing > 0) fs.truncateSync(part, 0) } catch (err) {
      return fsJson(res, 403, { error: 'permission-denied', detail: err.message })
    }
  } else {
    if (offset > existing) return fsJson(res, 409, { error: 'offset-mismatch', partialSize: existing, detail: 'offset 超过已有分片大小, 请先 probe' })
    if (offset < existing) {
      try { fs.truncateSync(part, offset) } catch (err) {
        return fsJson(res, 403, { error: 'permission-denied', detail: err.message })
      }
    }
  }

  if (finish) {
    const st = fsTargetState(target)
    if (st.status) return fsJson(res, st.status, { error: st.error, detail: st.detail })
    if (st.exists && !overwrite) {
      return fsJson(res, 409, { error: 'conflict', detail: '文件已存在, overwrite=1 可覆盖' })
    }
  }

  let stream
  try {
    stream = fs.createWriteStream(part, { flags: offset === 0 ? 'w' : 'r+', start: offset, mode: 0o600 })
  } catch (err) {
    return fsJson(res, 403, { error: 'permission-denied', detail: err.message })
  }
  activeUploads.set(activeKey, stream)

  let bytes = 0
  let finished = false
  let written = false
  let cancelled = false
  const release = () => {
    if (activeUploads.get(activeKey) === stream) activeUploads.delete(activeKey)
  }
  res.once('finish', () => { finished = true; if (!cancelled) release() })
  const abort = (status, msg, extra = {}) => {
    if (finished) return
    finished = true
    cancelled = true
    const cleanup = () => {
      if (status === 413 || status === 500 || msg === 'cancelled') { try { fs.unlinkSync(part) } catch {} }
      release()
    }
    if (stream.closed) cleanup()
    else stream.once('close', cleanup)
    try { stream.destroy() } catch {}
    // 网络中断时保留分片, 客户端 probe 后续传; 只有超限/写失败才删
    if (!res.headersSent) fsJson(res, status, { error: msg, ...extra })
    else try { res.destroy() } catch {}
  }
  stream.cancelUpload = () => {
    const closed = stream.closed ? Promise.resolve() : new Promise(resolve => stream.once('close', resolve))
    abort(409, 'cancelled')
    return closed
  }
  res.once('close', () => { if (!finished) abort(400, 'client-aborted') })

  stream.on('error', (err) => {
    abort(500, err.code === 'ENOENT' ? 'part-missing' : 'write-failed', { detail: err.message })
  })
  req.on('aborted', () => abort(400, 'client-aborted', { partialSize: offset + bytes }))
  req.on('error', () => abort(400, 'client-aborted', { partialSize: offset + bytes }))
  req.on('data', (chunk) => {
    if (finished) return
    bytes += chunk.length
    if (offset + bytes > maxUpload) {
      abort(413, 'too-large', { limit: maxUpload })
      return
    }
    stream.write(chunk)
  })
  req.on('end', () => {
    if (finished) return
    stream.end()
  })
  stream.once('finish', () => { written = true })
  stream.once('close', () => {
      if (finished || !written) return
      const total = offset + bytes
      try {
        const st = fs.statSync(part)
        if (!st.isFile() || st.size !== total) throw new Error('part-size-mismatch')
        if (uploadLength !== null && total > uploadLength) {
          fsJson(res, 409, { error: 'length-exceeded', size: total, uploadLength, session }, fsUploadHeaders(total, uploadLength, Date.now() + FS_UPLOAD_TTL_MS))
          return
        }
        if (!finish) {
          fsJson(res, 200, { ok: true, partial: true, name, size: total, offset: total, session, uploadLength }, fsUploadHeaders(total, uploadLength, Date.now() + FS_UPLOAD_TTL_MS))
          return
        }
        if (uploadLength !== null && total !== uploadLength) {
          fsJson(res, 409, { error: 'length-incomplete', size: total, uploadLength, session }, fsUploadHeaders(total, uploadLength, Date.now() + FS_UPLOAD_TTL_MS))
          return
        }
        const commit = (actualSha256) => {
          if (cancelled) return
          try {
            const ts = fsTargetState(target)
            if (ts.status) return fsJson(res, ts.status, { error: ts.error, detail: ts.detail })
            if (ts.exists && !overwrite) return fsJson(res, 409, { error: 'conflict', detail: '文件已存在, overwrite=1 可覆盖' })
            fsCommitUpload(part, target, overwrite)
            fsJson(res, 201, { ok: true, name, path: path.join(dirLex, name), size: total, resumed: offset > 0, session, uploadLength, ...(actualSha256 ? { sha256: actualSha256 } : {}) }, fsUploadHeaders(total, uploadLength))
          } catch (err) {
            if (!res.headersSent) fsJson(res, err.code === 'EEXIST' ? 409 : 403, { error: err.code === 'EEXIST' ? 'conflict' : 'write-failed', detail: err.message })
            else try { res.destroy() } catch {}
          }
        }
        if (sha256Expected) {
          // 落盘前校验: 不匹配保留分片并返回 422, 客户端可重传或取消
          sha256FileHex(part, (err, actual) => {
            if (cancelled) return
            if (err) return fsJson(res, 403, { error: 'checksum-failed', detail: err.message })
            if (actual !== sha256Expected) {
              return fsJson(res, 422, { error: 'checksum-mismatch', expected: sha256Expected, actual, partialSize: total, session }, fsUploadHeaders(total, uploadLength, Date.now() + FS_UPLOAD_TTL_MS))
            }
            commit(actual)
          })
        } else {
          commit(null)
        }
      } catch (err) {
        if (!res.headersSent) fsJson(res, 403, { error: 'write-failed', detail: err.message })
        else try { res.destroy() } catch {}
      }
  })
}

/* POST /fs/upload-control?path&name&session&action=cancel
 * 取消续传: 停止在途写流并删除分片(暂停由客户端 abort 完成, 分片保留)。 */
async function fsUploadControl(req, res, url) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  if (!fsAuthorized(req, url, res)) return
  touchDevice(req)
  const resolved = await fsResolve(url.searchParams.get('path') ?? '')
  if (resolved.error) return fsJson(res, resolved.error === 'forbidden' ? 403 : 404, { error: resolved.error })
  const checked = fsRealChecked(resolved.abs)
  if (checked.error) return fsJson(res, checked.error === 'forbidden' ? 403 : 404, { error: checked.error })
  rememberUploadDir(checked.abs)
  cleanupExpiredUploadParts(checked.abs)
  const name = url.searchParams.get('name') || ''
  if (!fsValidName(name)) return fsJson(res, 400, { error: 'bad-name' })
  const session = url.searchParams.get('session') || 'default'
  const action = url.searchParams.get('action') || ''
  if (action !== 'cancel' && action !== 'abort') return fsJson(res, 400, { error: 'bad-action', detail: 'action 只支持 cancel' })

  const part = fsPartPath(checked.abs, name, session)
  const active = activeUploads.get(fsActiveKey(checked.abs, name, session))
  if (active) {
    await active.cancelUpload()
    return fsJson(res, 200, { ok: true, cancelled: true, session })
  }
  // 无活动写流时同步删除，不留下可被新上传插入的延时窗口。
    let removed = false
    try { fs.unlinkSync(part); removed = true } catch (err) {
      if (err.code !== 'ENOENT') return fsJson(res, 403, { error: 'permission-denied', detail: err.message })
    }
    fsJson(res, 200, { ok: true, cancelled: true, removed, session })
}

const CHAT_FILE_LIMIT = 30_000_000
const CHAT_FILE_CHUNK = 4 * 1024 * 1024
const CHAT_UPLOAD_DIR = path.join(INSTANCE_DIR, 'chat-uploads', String(PORT))
const DSH_CHAT_UPLOAD_PATH = '/api/session/uploadFileBinary'
const chatUploads = new Map()
rememberUploadDir(CHAT_UPLOAD_DIR)

function removeChatUpload(key, job) {
  clearTimeout(job.timer)
  chatUploads.delete(key)
  try { fs.unlinkSync(job.part) } catch {}
}

async function finishChatUpload(res, job) {
  if (job.owner !== UPSTREAM) throw new Error('upstream-changed')
  const upstream = new URL(DSH_CHAT_UPLOAD_PATH, job.owner)
  upstream.searchParams.set('sessionId', job.sessionId)
  upstream.searchParams.set('name', job.fileName)
  const body = job.size ? fs.createReadStream(job.part) : Buffer.alloc(0)
  const closed = job.size ? finished(body).catch(() => {}) : undefined
  const abort = new AbortController()
  const cancel = () => abort.abort()
  res.once('close', cancel)
  try {
    const reply = await fetch(upstream, {
      method: 'POST', redirect: 'error', body, duplex: 'half',
      headers: dshUpstreamHeaders({ 'content-type': 'application/octet-stream', 'content-length': String(job.size) }),
      signal: AbortSignal.any([abort.signal, upstreamReadScope.signal, AbortSignal.timeout(90_000)]),
    })
    const result = parseRpcJson(await readResponseText(reply, 16384))
    return { status: reply.status === 200 && !result ? 502 : reply.status,
      result: result || { error: 'chat-file-host-unsupported' } }
  } finally {
    res.off('close', cancel)
    if (closed) {
      body.destroy()
      await closed
    }
  }
}

async function proxyChatUpload(req, res, url) {
  const query = url.searchParams
  const sessionId = query.get('chatSessionId')
  const fileName = query.get('fileName')
  const uploadId = query.get('uploadId')
  const size = Number(query.get('size'))
  const offset = Number(query.get('offset'))
  if (!sessionId || sessionId.length > 200 || /[\x00-\x1f]/.test(sessionId) || !fsValidName(fileName) ||
      /[\x00-\x1f]/.test(fileName) || !/^[a-f0-9]{32}$/.test(uploadId || '') || query.size !== 5 ||
      new Set(query.keys()).size !== 5 || !/^\d+$/.test(query.get('size') || '') ||
      !/^\d+$/.test(query.get('offset') || '') || !Number.isSafeInteger(size) || !Number.isSafeInteger(offset)) {
    return fsJson(res, 400, { error: 'invalid-chat-file' })
  }
  if (size >= CHAT_FILE_LIMIT) return fsJson(res, 413, { error: 'chat-file-too-large', limit: CHAT_FILE_LIMIT })
  const relayLimit = relayHost.uploadLimit(req)
  if (relayLimit !== null && size > relayLimit) return fsJson(res, 413, { error: 'BASIC_CHAT_UPLOAD_TOO_LARGE', limit: relayLimit })
  if (req.headers['content-type'] !== 'application/octet-stream') return fsJson(res, 415, { error: 'invalid-chat-file-type' })
  const length = Number(req.headers['content-length'] ?? (size === 0 && !req.headers['transfer-encoding'] ? 0 : NaN))
  if (!Number.isSafeInteger(length) || length < 0) return fsJson(res, 411, { error: 'content-length-required' })
  if (length > CHAT_FILE_CHUNK || offset > size - length || (!length && size)) {
    return fsJson(res, 413, { error: 'invalid-chat-file-chunk', limit: CHAT_FILE_CHUNK })
  }
  const { type, id } = req.dshRemoteAuth
  const key = JSON.stringify([type, id, operationHash(String(tokenOf(req, url))), uploadId])
  let job = chatUploads.get(key)
  try {
    if (!job && !offset) {
      if (chatUploads.size >= 32) return fsJson(res, 429, { error: 'chat-upload-busy' })
      fs.mkdirSync(CHAT_UPLOAD_DIR, { recursive: true, mode: 0o700 })
      job = { owner: UPSTREAM, sessionId, fileName, size, offset: 0, part: fsPartPath(CHAT_UPLOAD_DIR, 'chat-file', crypto.randomUUID()) }
      chatUploads.set(key, job)
    }
    if (!job || job.busy || job.owner !== UPSTREAM || job.offset !== offset || job.size !== size || job.sessionId !== sessionId || job.fileName !== fileName) {
      return fsJson(res, 409, { error: 'chat-upload-conflict' })
    }
    clearTimeout(job.timer)
    job.busy = true
    await pipelineAsync(req, fs.createWriteStream(job.part, { flags: offset ? 'a' : 'wx', mode: 0o600 }))
    if (job.owner !== UPSTREAM || !authorized(req, url)) throw new Error('chat-upload-owner-changed')
    job.offset += length
    if (job.offset < size) {
      job.busy = false
      job.timer = setTimeout(() => removeChatUpload(key, job), 10 * 60_000)
      job.timer.unref?.()
      return fsJson(res, 200, { ok: true, offset: job.offset })
    }
    const { status, result } = await finishChatUpload(res, job)
    if (job.owner !== UPSTREAM || !authorized(req, url)) throw new Error('chat-upload-owner-changed')
    removeChatUpload(key, job)
    if (!res.destroyed) fsJson(res, status, result)
  } catch {
    if (job) removeChatUpload(key, job)
    if (!res.headersSent && !res.destroyed) {
      if (job && job.owner !== UPSTREAM) fsJson(res, 409, { error: 'upstream-changed' })
      else fsJson(res, 502, { error: 'chat-file-upload-failed' })
    }
  }
}

async function serveFs(req, res, url) {
  const sub = url.pathname.slice('/fs'.length)

  // 跨域预检: 浏览器控制台可能从 DSH /remote 页访问网关(Authorization 非简单头)
  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204)
    res.end()
    return
  }

  if (sub === '/list') return fsList(req, res, url)
  if (sub === '/file') return fsFile(req, res, url)
  if (sub === '/preview') return fsPreview(req, res, url)
  if (sub === '/mkdir') return fsMkdir(req, res, url)
  if (sub === '/upload-probe') return fsUploadProbe(req, res, url)
  if (sub === '/upload-control') return fsUploadControl(req, res, url)

  if (sub === '/upload') {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    if (!fsAuthorized(req, url, res)) return
    // Keep conversation uploads on the file route already gated by both relay transports.
    if (url.searchParams.has('chatSessionId')) return proxyChatUpload(req, res, url)
    const relayLimit = relayHost.uploadLimit(req, true)
    if (relayLimit !== null) {
      const size = url.searchParams.get('size'), offset = url.searchParams.get('offset')
      if (!url.searchParams.get('session') || !/^\d+$/.test(size || '') || !/^\d+$/.test(offset || '') || Number(offset) > Number(size)) {
        return fsJson(res, 400, { error: 'invalid-file-upload' })
      }
      if (Number(size) > relayLimit) return fsJson(res, 413, { error: 'BASIC_UPLOAD_TOO_LARGE', limit: relayLimit })
    }
    touchDevice(req)
    if (url.searchParams.has('chatSessionId')) return proxyChatUpload(req, res, url)
    const resolved = await fsResolve(url.searchParams.get('path') ?? '')
    if (resolved.error) return fsJson(res, resolved.error === 'forbidden' ? 403 : 404, { error: resolved.error })
    const checked = fsRealChecked(resolved.abs)
    if (checked.error) return fsJson(res, checked.error === 'forbidden' ? 403 : 404, { error: checked.error })
    try {
      const st = fs.statSync(checked.abs)
      if (!st.isDirectory()) return fsJson(res, 400, { error: 'not-a-directory' })
    } catch (err) {
      return fsJson(res, err.code === 'ENOENT' ? 404 : 403, { error: err.code === 'ENOENT' ? 'not-found' : 'permission-denied' })
    }
    const contentLength = Number(req.headers['content-length'])
    if (Number.isFinite(contentLength) && contentLength > FS_MAX_UPLOAD) {
      return fsJson(res, 413, { error: 'too-large', limit: FS_MAX_UPLOAD })
    }
    // 带 session/offset 进入分块续传模式; 不带则保持 raw/multipart 一次性上传
    if (url.searchParams.has('session') || url.searchParams.has('offset')) {
      return fsUploadResumable(req, res, url, resolved.abs, checked.abs, filePageUploadLimit(req))
    }
    const contentType = String(req.headers['content-type'] || '')
    if (contentType.startsWith('multipart/form-data')) {
      const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)
      const boundary = (m ? (m[1] || m[2]) : '').trim()
      if (!boundary) return fsJson(res, 400, { error: 'bad-multipart', detail: '缺少 boundary' })
      return fsUploadMultipart(req, res, url, resolved.abs, checked.abs, boundary)
    }
    return fsUploadRaw(req, res, url, resolved.abs, checked.abs)
  }

  fsJson(res, 404, { error: 'not-found' })
}

// ---------- /workbench 工作台绑定 ----------
// 工作台绑定一个文件夹；其下的子文件夹由客户端映射为 DSH 项目工作区。
function workbenchPathInfo(rawPath) {
  if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) return { error: 'bad-path' }
  const abs = path.resolve(rawPath)
  let st
  try { st = fs.statSync(abs) } catch (err) {
    return { error: err.code === 'ENOENT' ? 'not-found' : 'permission-denied' }
  }
  if (!st.isDirectory()) return { error: 'not-a-directory' }
  const checked = fsRealChecked(abs)
  if (checked.error) return { error: checked.error === 'forbidden' ? 'outside-roots' : checked.error }
  return { path: checked.abs }
}

/* ---------- /handoff 跨端接续指针 ----------
 * 单条记录：最近一次"正在查看的会话"。双端客户端离开会话时 PUT，
 * 进入会话列表时 GET，发现是另一台设备写的就展示"在 xx 上打开过"接续卡片。
 * 只存指针（sessionId + 设备名），不存消息内容——消息仍由 DSH 实时通道下发。
 * 支持多服务器共用一个网关：key 是上游会话所属服务器没有区分需求，
 * 这里按"该 token 能看到的同一个 DSH"即单工作台语义，只存一份。
 */
const HANDOFF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
let handoffMemory = null

function handoffLoad() {
  if (handoffMemory) return handoffMemory
  try {
    const raw = JSON.parse(fs.readFileSync(HANDOFF_FILE, 'utf8'))
    if (raw && typeof raw === 'object' && typeof raw.sessionId === 'string' && raw.sessionId) {
      handoffMemory = {
        sessionId: String(raw.sessionId).slice(0, 128),
        title: String(raw.title || '').slice(0, 200),
        device: String(raw.device || '').slice(0, 80),
        clientId: String(raw.clientId || '').slice(0, 96),
        at: Number(raw.at) || 0
      }
    }
  } catch {}
  return handoffMemory
}

function handoffSave(record) {
  handoffMemory = record
  try {
    fs.mkdirSync(path.dirname(HANDOFF_FILE), { recursive: true })
    fs.writeFileSync(HANDOFF_FILE, JSON.stringify(record, null, 2) + '\n')
  } catch {}
}

function handoffFresh() {
  const rec = handoffLoad()
  if (!rec) return null
  if (!rec.at || Date.now() - rec.at > HANDOFF_MAX_AGE_MS) return null
  return rec
}

function serveHandoff(req, res, url) {
  cors(res)
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }
  if (req.method !== 'GET' && req.method !== 'PUT' && req.method !== 'DELETE') {
    res.writeHead(405, { allow: 'GET, PUT, DELETE' })
    res.end()
    return
  }
  if (!authorized(req, url)) {
    authFailures++
    touchDevice(req, { failedAuth: true })
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  touchDevice(req)

  if (req.method === 'GET') {
    const rec = handoffFresh()
    fsJson(res, 200, { ok: true, handoff: rec })
    return
  }

  if (req.method === 'DELETE') {
    handoffMemory = null
    try { fs.rmSync(HANDOFF_FILE, { force: true }) } catch {}
    fsJson(res, 200, { ok: true })
    return
  }

  // PUT：读 JSON 体，字段白名单 + 截断，4KB 上限
  withRequestBody(req, res, 4096, body => {
    let payload
    try {
      payload = JSON.parse(body || '{}')
    } catch {
      fsJson(res, 400, { error: 'invalid json' })
      return
    }
    // JSON 允许 null/数组/标量：后续读 payload.sessionId 会在 end 回调里抛
    // TypeError（外层 try/catch 接不住，请求悬挂无响应，2026-09-20 评审复现）。
    // 先校验为普通对象，不合规直接 400。
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      fsJson(res, 400, { error: 'object body required' })
      return
    }
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
    if (!sessionId) {
      fsJson(res, 400, { error: 'sessionId required' })
      return
    }
    // 白名单字段只接受字符串：对象/数字/数组等一律按空串处理，
    // 避免 String({}) 产出 '[object Object]' 之类垃圾落盘并广播到其他设备
    const str = (v) => typeof v === 'string' ? v : ''
    handoffSave({
      sessionId: sessionId.slice(0, 128),
      title: str(payload.title).slice(0, 200),
      device: str(payload.device).slice(0, 80),
      clientId: str(payload.clientId).slice(0, 96),
      at: Date.now()
    })
    fsJson(res, 200, { ok: true })
  })
}

function loadWorkbench() {
  try {
    const raw = JSON.parse(fs.readFileSync(WORKBENCH_FILE, 'utf8'))
    if (!raw || typeof raw.path !== 'string' || !raw.path) return null
    const checked = workbenchPathInfo(raw.path)
    return checked.path ? { path: checked.path } : null
  } catch {
    return null
  }
}

function saveWorkbench(binding) {
  try {
    fs.mkdirSync(path.dirname(WORKBENCH_FILE), { recursive: true })
    fs.writeFileSync(WORKBENCH_FILE, JSON.stringify(binding, null, 2) + '\n')
    return true
  } catch {
    return false
  }
}

function serveWorkbench(req, res, url) {
  const sub = url.pathname.slice('/workbench'.length)
  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204)
    res.end()
    return
  }
  if (!fsAuthorized(req, url, res)) return

  if (sub === '' && req.method === 'GET') {
    const binding = loadWorkbench()
    fsJson(res, 200, {
      bound: !!binding,
      path: binding?.path || null,
      title: binding ? path.basename(binding.path) : null
    })
    return
  }

  if (sub === '/bind' && req.method === 'POST') {
    let done = false
    const fail = (status, payload) => {
      if (done || res.headersSent) return
      done = true
      fsJson(res, status, payload)
    }
    withRequestBody(req, res, 4096, body => {
      if (done) return
      try {
        const rawPath = JSON.parse(body || '{}')?.path
        const checked = workbenchPathInfo(rawPath)
        if (checked.error) {
          const status = checked.error === 'forbidden' ? 403 : 400
          fail(status, { error: checked.error, detail: checked.error === 'outside-roots' ? '绑定目录必须在文件传输允许根目录内' : undefined })
          return
        }
        if (!saveWorkbench({ path: checked.path })) {
          fail(500, { error: 'save-failed' })
          return
        }
        done = true
        fsJson(res, 200, { bound: true, path: checked.path, title: path.basename(checked.path) })
      } catch {
        fail(400, { error: 'bad-request' })
      }
    })
    return
  }

  if (sub === '/unbind' && req.method === 'POST') {
    try { fs.rmSync(WORKBENCH_FILE, { force: true }) } catch {}
    fsJson(res, 200, { bound: false })
    return
  }

  res.writeHead(405, { allow: 'GET, POST' })
  res.end()
}

// ---------- /api 代理 ----------
const ADAPTIVE_RPC_METHODS = new Set([
  'session.queueState', 'session.deliveryStatus', 'schedule.list', 'schedule.view', 'schedule.history', 'schedule.create', 'schedule.edit', 'schedule.run',
  'agentPresets.list', 'permissionPresets.catalog', 'skills.list',
  'host.describe', 'session.list', 'session.history', 'session.models', 'session.search',
  'session.create', 'session.selectModel', 'session.rename', 'session.fork', 'session.prompt',
  'session.attachment', 'session.updateQueue', 'session.cancel', 'workspace.list',
  'workspace.create', 'workspace.rename', 'workspace.delete', 'workspace.insertBefore',
  'workspace.insertSessionBefore', 'workspace.archiveSession', 'workspace.unarchiveSession',
  'workspace.pinSession', 'workspace.unpinSession', 'goal.create', 'goal.edit',
  'goal.pause', 'goal.resume', 'goal.complete', 'goal.clear', 'subagent.list',
  'subagent.interrupt', 'commands.list', 'fileReferences.list',
  'sessionReferenceResolver.candidates', 'settings.describe', 'settings.mutate', 'settings.openDocument',
  'credentials.describe', 'credentials.set', 'credentials.unset', 'llm.providers', 'llm.discoverModels',
  // Reasoning machine translation from the optional cot-translation bundle.
  'cotTranslation.limits', 'cotTranslation.translate',
])

function readApiRequest(req, maxBytes = 4 * 1024 * 1024) {
  return readBody(req, maxBytes)
}

// Only the explicit pre-admission image rejection is safe to retry. Never retry
// a timeout, ambiguous transport failure, or an already accepted prompt.
function imageAdmissionRejected(body) {
  const result = body?.result
  return result?.ok === false && result.error?.code === 'session/attachment-invalid'
    && result.error?.details?.reason === 'MODEL_DOES_NOT_SUPPORT_IMAGES'
}

async function bridgeVisionPrompt(payload) {
  if (!Array.isArray(payload?.content) || !payload.content.some(part => part?.type === 'image')) return null
  const pluginFetch = (route, options = {}) => {
    checkUpstreamOwner()
    return fetch(new URL('/api/dsh-image-vision/' + route, UPSTREAM), {
      ...options,
      headers: dshUpstreamHeaders({ 'content-type': 'application/json' }),
      signal: AbortSignal.timeout(UPSTREAM_REQUEST_TIMEOUT_MS),
      redirect: 'error',
    })
  }
  const configResponse = await pluginFetch('config')
  if (configResponse.status === 404) throw Object.assign(new Error('当前模型不支持图片，未找到兼容的 dsh-image-vision 插件；请安装并启用视觉辅助插件，或切换视觉模型。'), { code: 'VISION_PLUGIN_MISSING' })
  if (!configResponse.ok) throw new Error('无法检查视觉辅助插件状态，请稍后重试。')
  const config = await configResponse.json()
  if (config?.config?.enabled !== true) throw Object.assign(new Error('当前模型不支持图片，视觉辅助插件尚未开启。请在 DSH 中启用插件后重试。'), { code: 'VISION_PLUGIN_DISABLED' })
  const content = []
  for (const part of payload.content) {
    if (part?.type !== 'image') { content.push(part); continue }
    if (typeof part.data !== 'string' || !part.data || typeof part.mediaType !== 'string') {
      throw new Error('视觉辅助转换失败：图片缺少内联数据，请重新选择图片。')
    }
    const response = await pluginFetch('attach', { method: 'POST', body: JSON.stringify({
      data: part.data, mediaType: part.mediaType,
      ...(typeof part.name === 'string' ? { name: part.name } : {}),
    }) })
    const value = await response.json().catch(() => null)
    // Accept only the plugin's same-upstream attachment reference, not arbitrary
    // returned text/URLs. Preserve every other block and the original send mode.
    if (!response.ok || value?.ok !== true || typeof value.markdown !== 'string'
      || !/^!\[图片\]\(\/api\/dsh-image-vision\/raw\/[A-Za-z0-9%._~-]+\?[^\s()<>]+\)$/.test(value.markdown)) {
      throw new Error('视觉辅助图片上传失败，消息尚未发送，请检查插件后重试。')
    }
    content.push({ type: 'text', text: value.markdown })
  }
  return { ...payload, content }
}

function parseRpcJson(raw) {
  try { return JSON.parse(raw) } catch { return null }
}

async function forwardLegacyRpc(url, raw, allowVisionBridge = true, signal = AbortSignal.timeout(UPSTREAM_REQUEST_TIMEOUT_MS)) {
  checkUpstreamOwner()
  const target = new URL(url.pathname + url.search, UPSTREAM)
  const response = await fetch(target, {
    method: 'POST',
    headers: dshUpstreamHeaders({ 'content-type': 'application/json' }),
    body: raw,
    signal,
    redirect: 'manual',
  })
  const result = { status: response.status, headers: response.headers, raw: await response.text() }
  checkUpstreamOwner()
  if (allowVisionBridge) {
    let body, request
    try { body = JSON.parse(result.raw); request = JSON.parse(raw) } catch {}
    if (request?.method === 'session.prompt' && imageAdmissionRejected(body)) {
      try {
        const bridged = await bridgeVisionPrompt(request.payload)
        if (bridged) return forwardLegacyRpc(url, JSON.stringify({ ...request, payload: bridged }), false)
      } catch (error) {
        return { ...result, status: 200, raw: JSON.stringify(legacyEnvelope(request.rpcId, modernError(error.message, 'image-vision-failed', { reason: error.code }))) }
      }
    }
  }
  return result
}

function sendBufferedUpstreamResponse(res, response) {
  cors(res)
  if (isSessionListRequest(res.req) && typeof response.raw === 'string') {
    try {
      const parsed = JSON.parse(response.raw)
      compactSessionList(parsed)
      response = { ...response, raw: JSON.stringify(parsed) }
    } catch { }
  }
  sendHttpBody(res, response.status || 502, {
    'content-type': response.headers?.get?.('content-type') || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  }, response.raw || '', compressibleRpc(res.req))
}

// A durable receipt records intent before forwarding. Only a hash of the
// payload is stored. A crash/timeout is UNKNOWN, never permission to replay a
// potentially committed upstream write. Old DSH needs no invented RPC support.
const OPERATION_METHODS = new Set(['session.fork', 'session.create', 'session.prompt', 'session.continue', 'session.updateQueue',
  'schedule.create', 'schedule.edit', 'schedule.run',
  'session.selectModel', 'session.rename', 'session.cancel', 'workspace.create',
  'workspace.archiveSession', 'goal.edit', 'goal.pause', 'goal.resume', 'goal.complete', 'goal.clear'])
const OPERATION_DIR = path.join(path.dirname(TOKEN_FILE), 'operations')
const OPERATION_TTL = 24 * 60 * 60 * 1000
const operationJobs = new Map()
function operationHash(value) { return crypto.createHash('sha256').update(value).digest('hex') }
function operationJson(value) {
  if (Array.isArray(value)) return '[' + value.map(operationJson).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + operationJson(value[k])).join(',') + '}'
  return JSON.stringify(value)
}
function saveOperation(key, job) {
  fs.mkdirSync(OPERATION_DIR, { recursive: true, mode: 0o700 })
  const target = path.join(OPERATION_DIR, key + '.json')
  fs.writeFileSync(target + '.tmp', JSON.stringify(job), { mode: 0o600 })
  fs.renameSync(target + '.tmp', target)
}
function loadOperation(key) {
  if (operationJobs.has(key)) {
    const job = operationJobs.get(key)
    if (Date.now() - job.createdAt <= OPERATION_TTL) return job
    operationJobs.delete(key)
  }
  let raw
  try { raw = fs.readFileSync(path.join(OPERATION_DIR, key + '.json'), 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  const job = JSON.parse(raw)
  if (!Number.isFinite(job?.createdAt) || !['running', 'unknown', 'rejected', 'complete'].includes(job.phase)) {
    throw new Error('invalid-operation-receipt')
  }
  if (Date.now() - job.createdAt > OPERATION_TTL) return null
  if (job.phase === 'running') { job.phase = 'unknown'; job.error = 'gateway-restarted'; saveOperation(key, job) }
  operationJobs.set(key, job)
  return job
}
function operationSnapshot(job) {
  return { id: job.id, method: job.method, phase: job.phase, createdAt: job.createdAt,
    completedAt: job.completedAt || null, ...(job.result ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}), ...(job.diagnostic ? { diagnostic: job.diagnostic } : {}) }
}
function operationFailureFacts(error, stage, createdAt) {
  const categories = ['upstream-http', 'invalid-response', 'network', 'timeout']
  const code = error?.cause?.code || error?.code
  const timeout = ['AbortError', 'TimeoutError'].includes(error?.name) || ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)
  const network = ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET'].includes(code)
  const category = categories.includes(error?.receiptCategory) ? error.receiptCategory : timeout ? 'timeout' : network ? 'network' : 'upstream-uncertain'
  const stages = ['protocol-detection', 'modern-request', 'legacy-request', 'response-validation', 'vision-submit']
  const httpStatus = error?.httpStatus
  return { category, stage: stages.includes(error?.receiptStage) ? error.receiptStage : stage,
    ...(Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}),
    durationMs: Math.max(0, Date.now() - createdAt) }
}
function operationResult(body, method) {
  const guidance = {
    'image-vision-failed': '图片处理未完成，消息尚未提交。请检查视觉辅助插件或切换支持图片的模型。',
    'session/agent-busy': '当前会话正忙，请等待当前任务结束后再操作。',
    'session/not-found': '会话不存在，请刷新列表后重新打开。',
    'session/model-not-found': '所选模型不可用，请重新选择模型。',
    'session/attachment-invalid': '图片或附件未被主机接受，请检查文件及所选模型的支持情况。',
    'schedule/input-invalid': '主机拒绝了任务设置。请核对时间、时区、重复规则和投递目标。',
  }
  const visionGuidance = {
    VISION_PLUGIN_MISSING: '当前模型不支持图片，且未安装视觉辅助插件。请安装并启用 dsh-image-vision，或切换支持图片的模型。',
    VISION_PLUGIN_DISABLED: '当前模型不支持图片，视觉辅助插件尚未开启。请启用插件或切换支持图片的模型。',
  }
  const code = String(body.result.error?.code || 'operation-rejected').slice(0, 120)
  if (body.result.ok !== true) return { result: { ok: false, error: {
    code,
    message: (code === 'image-vision-failed' && Object.hasOwn(visionGuidance, body.result.error?.details?.reason) && visionGuidance[body.result.error.details.reason]) || (Object.hasOwn(guidance, code) && guidance[code]) || '主机拒绝了操作，请核对会话和当前配置。'
  } } }
  const input = body.result.value || {}, value = {}
  const fields = method?.startsWith('schedule.') ? ['id', 'deleted']
    : ['accepted', 'deleted', 'sessionId', 'workspaceId', 'archivedSessionIds', 'pinnedSessionIds', 'ref', 'selected', 'model', 'cleared', 'title', 'seq']
  for (const key of fields) {
    if (input[key] !== undefined) value[key] = input[key]
  }
  if (input.workspace) value.workspace = Object.fromEntries(['workspaceId','path','title','sessionIds'].filter(key => input.workspace[key] !== undefined).map(key => [key,input.workspace[key]]))
  return { result: { ok: true, value } }
}
async function executeOperation(key, job, payload) {
  const request = { type: 'client-request', rpcId: job.id, method: job.method,
    payload: job.method === 'session.prompt' ? { ...payload, requestId: job.id } : payload }
  let stage = 'protocol-detection'
  let responseStatus
  try {
    let body
    const url = new URL('/api/' + job.method, UPSTREAM)
    const modernFirst = job.method === 'session.continue' || await detectUpstreamApiFlavor() === 'modern'
    if (modernFirst) {
      stage = 'modern-request'
      body = await translateModernRpc(job.method, request.payload, request.rpcId, true)
    }
    if (!body || body.__dshRemoteLegacyFallback) {
      stage = 'legacy-request'
      const legacy = await forwardLegacyRpc(url, JSON.stringify(request))
      responseStatus = legacy.status
      const legacyBody = parseRpcJson(legacy.raw)
      if (modernResponseNeedsLegacyFallback({ status: legacy.status, body: legacyBody })) {
        if (!modernFirst) {
          stage = 'modern-request'
          body = await translateModernRpc(job.method, request.payload, request.rpcId, true)
        }
        if (body?.__dshRemoteLegacyFallback) body = null
      } else if (legacy.status >= 500) throw Object.assign(new Error('upstream-uncertain'), { httpStatus: legacy.status, receiptCategory: 'upstream-http' })
      else body = legacyBody
    }
    stage = 'response-validation'
    if (typeof body?.result?.ok !== 'boolean' || Buffer.byteLength(JSON.stringify(body)) > 256 * 1024) throw Object.assign(new Error('upstream-uncertain'), { receiptCategory: 'invalid-response', httpStatus: responseStatus })
    job.result = operationResult(body, job.method)
    if (job.method === 'session.prompt' && job.result.result.value?.accepted === true
      && Array.isArray(payload.content) && payload.content.some(block => block?.type === 'file')) {
      job.result.result.value.requestId = job.id
    }
    job.phase = body.result.ok === true ? 'complete' : 'rejected'
  } catch (error) {
    job.phase = 'unknown'
    job.error = 'result-unconfirmed'
    job.diagnostic = operationFailureFacts(error, stage, job.createdAt)
  }
  job.completedAt = Date.now()
  if (job.diagnostic) {
    const facts = { method: job.method, phase: job.phase, ...job.diagnostic }
    recordCompatibility('operation-result', facts)
    console.warn('[operation]', JSON.stringify(facts))
  }
  try { saveOperation(key, job) } catch {
    // The durable intent remains running and becomes unknown after restart.
    // Do not return a success that could not be durably recorded.
    job.phase = 'unknown'; delete job.result; job.error = 'receipt-save-failed'
  }
}
// Only a locally managed launch record for the *current* upstream proves
// continuity across loopback ports. An arbitrary upstream remains origin-bound.
function operationTarget(req, url) {
  const grant = String(tokenOf(req, url) || '')
  const installation = pairingHostIdentity()
  let target = UPSTREAM.origin
  if (installation) {
    try {
      const config = readDshLaunch()
      const home = config.desktop?.profilePath || config.env?.DSH_HOME
      if (config.upstream === UPSTREAM.origin && config.profile && path.isAbsolute(home || ''))
        target = JSON.stringify(['profile-v1', installation, INSTANCE, config.profile, path.resolve(home)])
    } catch { /* Standalone gateways keep their original receipt partition. */ }
  }
  const scoped = value => crypto.createHmac('sha256', grant).update(JSON.stringify(value)).digest('hex')
  const instance = [installation || EVENT_STREAM_EPOCH, INSTANCE, target]
  return {
    key: (id, legacy = false) => operationHash((legacy ? UPSTREAM.origin : target) + '\0' + grant + '\0' + id),
    receiptScope: scoped(['receipt-v1', ...instance, req.dshRemoteAuth?.type, req.dshRemoteAuth?.id]),
    instanceRef: scoped(['instance-v1', ...instance]),
    grantRef: scoped(['grant-v1', installation || EVENT_STREAM_EPOCH, INSTANCE, req.dshRemoteAuth?.type, req.dshRemoteAuth?.id]),
    epoch: EVENT_STREAM_EPOCH,
  }
}

async function serveOperations(req, res, url) {
  cors(res, req)
  const reply = (status, value) => sendHttpBody(res, status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'
  }, JSON.stringify(value), true)
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    return res.end()
  }
  if (!['GET', 'POST'].includes(req.method)) return reply(405, { error: 'method-not-allowed' })
  if (!controlAuthorized(req, url)) return reply(401, { error: 'unauthorized' })
  touchDevice(req)
  const owner = UPSTREAM
  const target = operationTarget(req, url)
  if (req.method === 'GET' && url.searchParams.get('scope') === '1' && url.searchParams.size === 1) {
    const { receiptScope, instanceRef, grantRef, epoch } = target
    const auth = req.dshRemoteAuth?.type
    return reply(200, { receiptScope, instanceRef, grantRef, epoch,
      access: { extensions: !!remoteExtensionScope(req), harmonyPush: auth === 'device' && !!harmonyPushConfig,
        ...(auth === 'tree' ? { unavailableReason: 'independent-device-grant-required' } : {}) } })
  }
  const id = String(url.searchParams.get('id') || '')
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) return reply(400, { error: 'bad-operation-id' })
  const key = target.key(id), legacy = target.key(id, true)
  const previous = () => loadOperation(key) || (legacy !== key && loadOperation(legacy))
  if (req.method === 'GET') {
    if (url.searchParams.has('expectedReceiptScope') && url.searchParams.get('expectedReceiptScope') !== target.receiptScope)
      return reply(409, { error: 'operation-target-changed' })
    try {
      const old = previous()
      return old ? reply(200, operationSnapshot(old)) : reply(404, { error: 'operation-not-found' })
    } catch { return reply(503, { error: 'receipt-unavailable' }) }
  }
  let body
  try { body = JSON.parse(await readApiRequest(req)) } catch (error) { return reply(error.status === 413 ? 413 : 400, { error: error.status === 413 ? 'body-too-large' : 'bad-operation' }) }
  if (!OPERATION_METHODS.has(body?.method) || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) {
    return reply(400, { error: 'unsupported-operation' })
  }
  if (owner !== UPSTREAM || (body.expectedEpoch !== undefined && body.expectedEpoch !== target.epoch) ||
      (body.expectedReceiptScope !== undefined && body.expectedReceiptScope !== target.receiptScope))
    return reply(409, { error: 'operation-target-changed' })
  if (!controlAuthorized(req, url) || operationTarget(req, url).receiptScope !== target.receiptScope)
    return reply(403, { error: 'operation-grant-changed' })
  if (req.dshRemoteAuth?.hostStateReadOnly && hostStateWrite(body.method)) return reply(403, { error: 'host-state/access-denied' })
  const fingerprint = operationHash(operationJson({ method: body.method, payload: body.payload }))
  let old
  try { old = previous() } catch { return reply(503, { error: 'receipt-unavailable' }) }
  if (old) {
    if (old.fingerprint !== fingerprint) return reply(409, { error: 'operation-conflict' })
    return reply(old.phase === 'running' ? 202 : 200, operationSnapshot(old))
  }
  // Bounded receipts. Never evict an uncertain intent merely to allow replay.
  const receiptUnavailable = () => {
    const facts = { method: body.method, stage: 'receipt-save', status: 503 }
    recordCompatibility('operation-admission-failed', facts)
    console.warn('[operation]', JSON.stringify(facts))
    return reply(503, { error: 'receipt-unavailable' })
  }
  try {
    fs.mkdirSync(OPERATION_DIR, { recursive: true, mode: 0o700 })
    for (const name of fs.readdirSync(OPERATION_DIR)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      const target = path.join(OPERATION_DIR, name)
      if (Date.now() - fs.statSync(target).mtimeMs > OPERATION_TTL) {
        fs.unlinkSync(target); operationJobs.delete(name.slice(0, -5))
      }
    }
    if (fs.readdirSync(OPERATION_DIR).filter(n => n.endsWith('.json')).length >= 1000) return reply(429, { error: 'operation-capacity' })
  } catch { return receiptUnavailable() }
  const job = { id, method: body.method, fingerprint, phase: 'running', createdAt: Date.now() }
  try { saveOperation(key, job) } catch { return receiptUnavailable() }
  operationJobs.set(key, job)
  // Reply before the upstream completes. A dropped HTTP response never cancels
  // or starts a second operation. The client only retries GET status requests.
  reply(202, operationSnapshot(job))
  void executeOperation(key, job, body.payload)
}

async function proxyLegacyRpcWithModernFallback(req, res, url) {
  let raw = await readApiRequest(req)
  let body
  try { body = JSON.parse(raw || '{}') } catch { body = null }
  raw = consumeDeviceModel(req, body, raw)
  if (decodeURIComponent(url.pathname) === '/api/session.attachment' && body?.method !== 'session.attachment') {
    cors(res)
    return sendHttpBody(res, 400, { 'content-type': 'application/json' }, JSON.stringify({ error: 'bad-request' }))
  }
  if (req.dshRemoteAuth?.hostStateReadOnly && hostStateWrite(body?.method)) {
    sendHttpBody(res, 403, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'host-state/access-denied' }))
    return
  }
  const legacy = await forwardLegacyRpc(url, raw)
  if (!modernResponseNeedsLegacyFallback({ status: legacy.status, body: parseRpcJson(legacy.raw) })) {
    if (legacy.status >= 400) recordCompatibility('legacy-rpc-error', { method: url.pathname.slice('/api/'.length), status: legacy.status })
    sendBufferedUpstreamResponse(res, legacy)
    return
  }
  if (body?.type !== 'client-request' || typeof body.rpcId !== 'string' || !ADAPTIVE_RPC_METHODS.has(body.method)) {
    sendBufferedUpstreamResponse(res, legacy)
    return
  }
  recordCompatibility('legacy-404-fallback', { method: body.method, status: legacy.status })
  const translated = await translateModernRpc(body.method, body.payload || {}, body.rpcId)
  if (!translated || translated.__dshRemoteLegacyFallback) {
    sendBufferedUpstreamResponse(res, legacy)
    return
  }
  // A generated RPC completed, so subsequent requests and live collectors can use
  // the modern contract immediately instead of waiting for the periodic probe.
  if (!['host.describe', 'workspace.list'].includes(body.method) && !['schedule/unsupported', 'session/queue-state-unsupported'].includes(translated.result?.error?.code)) {
    const previous = upstreamApiFlavor
    upstreamApiFlavor = 'modern'
    upstreamApiFlavorCheckedAt = Date.now()
    if (previous !== 'modern') {
      upstreamApiFlavorChangedAt = upstreamApiFlavorCheckedAt
      recordCompatibility('protocol-switch', { from: previous, to: 'modern', detail: 'legacy dotted RPC returned 404' })
      scheduleCompatibleCollectorRestart()
    }
  }
  cors(res)
  if (body.method === 'session.list') compactSessionList(translated)
  sendHttpBody(res, 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify(translated), compressibleRpc(req))
}

// Session projections include the full per-session context headers and activity feed. The
// Remote session list never renders either one, and here they were about 76% of the payload.
function isSessionListRequest(req) {
  return String(req?.url || '').split('?')[0] === '/api/session.list'
}
function compactSessionList(response) {
  const items = response?.result?.value?.items
  if (!Array.isArray(items)) return
  for (const item of items) {
    const values = item?.projections?.values
    if (!values || typeof values !== 'object') continue
    delete values.contextHeaders
    delete values.contextActivity
  }
}

async function proxyModernApi(req, res, url) {
  if (req.method !== 'POST' || url.pathname.startsWith('/remote/')) return false
  // dsh-context is a Connection Fetch route with its own JSON contract, not RPC.
  if (url.pathname === '/api/dsh-context/detail') return false
  if (await detectUpstreamApiFlavor() !== 'modern') return false
  let raw = ''
  let cancelRead
  try {
    raw = await readApiRequest(req)
    checkUpstreamOwner()
    const body = JSON.parse(raw || '{}')
    raw = consumeDeviceModel(req, body, raw)
    cors(res)
    if (url.pathname === '/api/respond') {
      const eventId = body.rpcId
      const pending = modernState.pendingEvents.get(eventId)
      if (!pending || !modernState.eventClientId) {
        // A pending request without a live event client is dead: drop it and tell
        // every connected client, so the card does not reappear after reconnect.
        if (pending) resolveModernPendingEvent(eventId, true)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ accepted: false }))
        return true
      }
      const value = body.result?.value
      const answer = pending.event === 'approval/request' ? value?.outcome : value?.answer
      pending.outcome = answer
      const response = await callUpstreamRemote('$events/result', {
        clientId: modernState.eventClientId,
        eventId,
        outcome: { kind: 'result', value: answer },
      })
      const accepted = response.status === 200 && response.body?.result?.ok === true
      // accepted:false means the host no longer holds this request. Clear the
      // replay baseline and broadcast a cancelled resolution instead of leaving a
      // stale card that every reconnect restores.
      if (accepted) resolveModernPendingEvent(eventId, false)
      else resolveModernPendingEvent(eventId, true)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ accepted }))
      return true
    }
    if (body.type !== 'client-request' || typeof body.rpcId !== 'string' || typeof body.method !== 'string') {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'bad-request' }))
      return true
    }
    if (req.dshRemoteAuth?.hostStateReadOnly && hostStateWrite(body.method)) {
      sendHttpBody(res, 403, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'host-state/access-denied' }))
      return true
    }
    let readSignal
    if (body.method === 'session.list' || body.method === 'session.history' || body.method === 'session.search') {
      const controller = new AbortController()
      cancelRead = () => controller.abort()
      res.once('close', cancelRead)
      if (res.destroyed) cancelRead()
      readSignal = AbortSignal.any([controller.signal, upstreamReadScope.signal, AbortSignal.timeout(UPSTREAM_REQUEST_TIMEOUT_MS)])
    }
    const translated = await translateModernRpc(body.method, body.payload || {}, body.rpcId, false, readSignal)
    if (res.destroyed) return true
    checkUpstreamOwner()
    if (translated?.__dshRemoteLegacyFallback) {
      recordCompatibility('modern-legacy-fallback', { method: body.method, detail: translated.reason })
      const legacy = await forwardLegacyRpc(url, raw, true, readSignal)
      sendBufferedUpstreamResponse(res, legacy)
      return true
    }
    if (body.method === 'session.list') compactSessionList(translated)
    sendHttpBody(res, 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify(translated), compressibleRpc(req))
    return true
  } catch (error) {
    if (res.destroyed) return true
    const timeout = error?.name === 'TimeoutError'
    if (!res.headersSent) {
      cors(res)
      res.writeHead(error.status === 413 ? 413 : timeout ? 504 : 502, { 'content-type': 'application/json; charset=utf-8' })
    }
    if (!res.writableEnded) res.end(JSON.stringify(error.status === 413 ? { error: 'body-too-large', max: 4 * 1024 * 1024 } : { error: timeout ? 'upstream-timeout' : 'upstream-incompatible', detail: String(error?.message || error) }))
    return true
  } finally {
    if (cancelRead) res.off('close', cancelRead)
  }
}

// Legacy /api/respond proxies straight to DSH. When DSH answers accepted:false the
// request is already gone; clear its replay baseline and broadcast the resolution so
// phones do not restore a dead card on every reconnect.
function resolveLegacyPending(body) {
  const value = body?.result?.value && typeof body.result.value === 'object' ? body.result.value : {}
  const rpcId = typeof body?.rpcId === 'string' ? body.rpcId : ''
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId : ''
  const approvalId = typeof value.approvalId === 'string' ? value.approvalId : ''
  if (approvalId) legacyPush('mux', { type: 'approval/resolved', sessionId, approvalId, outcome: 'cancelled' })
  else if (rpcId) legacyPush('mux', { type: 'question/resolved', sessionId, questionRpcId: rpcId, outcome: 'cancelled' })
}

async function proxyLegacyRespond(req, res) {
  let raw
  try {
    raw = await readBody(req, 64 * 1024)
  } catch (error) {
    cors(res)
    res.writeHead(error.status === 413 ? 413 : 400, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: error.status === 413 ? 'body-too-large' : 'bad-request' }))
    return
  }
  checkUpstreamOwner()
  const headers = { host: UPSTREAM.host, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) }
  Object.assign(headers, dshUpstreamHeaders())
  let upstream, text = ''
  try {
    upstream = await fetch(UPSTREAM.origin + '/api/respond', {
      method: 'POST', headers, body: raw, redirect: 'error',
      signal: AbortSignal.timeout(UPSTREAM_REQUEST_TIMEOUT_MS),
    })
    text = await upstream.text()
  } catch (error) {
    cors(res)
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'upstream-unreachable', detail: String(error?.message || error) }))
    return
  }
  checkUpstreamOwner()
  let accepted = null
  try { accepted = JSON.parse(text)?.accepted } catch {}
  if (upstream.ok && accepted === false) {
    try { resolveLegacyPending(JSON.parse(raw)) } catch {}
  }
  cors(res)
  res.writeHead(upstream.status, {
    'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(text)
}

// Remote UI v1 扩展端点: 仅以下精确路径作为客户端路径(设备密钥/共享令牌可访问),
// 其余 /remote/ 管理路径仍只接受主令牌。方法不匹配由上游插件返回 405。
const REMOTE_EXTENSION_PATHS = new Set([
  '/remote/api/extensions/list',
  '/remote/api/extensions/manifest',
  '/remote/api/extensions/render',
  '/remote/api/extensions/action',
  '/remote/api/extensions/close',
  '/remote/api/extensions/events',
  '/remote/api/extensions/status',
  '/remote/api/extensions/resource',
])
const REMOTE_EXTENSION_HEADER_PREFIX = 'x-dsh-remote-ext-'
// 把网关已核验的凭据翻译成插件唯一可信的作用域与只读标记。客户端自带的
// x-dsh-remote-ext-* 一律丢弃；未知/异常凭据不写入可信头, 也不转发扩展请求。
function remoteExtensionScope(req) {
  const auth = req.dshRemoteAuth
  if (!auth || typeof auth !== 'object') return null
  if (auth.type === 'device') {
    // Internal ids are UUID/hex; stay within the runtime's scope grammar so a
    // malformed credential can never produce a header the plugin rejects or
    // interprets differently.
    if (typeof auth.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(auth.id)) return null
    return `device:${auth.id}`
  }
  if (auth.type === 'shared') return 'shared:shared'
  if (auth.type === 'admin') return 'admin:admin'
  return null
}

async function proxyLegacyApi(req, res, url) {
  const method = url.pathname.startsWith('/api/') ? decodeURIComponent(url.pathname.slice('/api/'.length)) : ''
  const sessionFile = url.pathname === '/remote/api/session-file' && ['GET', 'HEAD'].includes(req.method)
  if (req.method === 'POST' && url.pathname === '/api/respond') return proxyLegacyRespond(req, res)
  if (req.method === 'POST' && ADAPTIVE_RPC_METHODS.has(method)) {
    return proxyLegacyRpcWithModernFallback(req, res, url)
  }
  const headers = {}
  const connectionHeaders = String(req.headers.connection || '').toLowerCase().split(',').map(value => value.trim())
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue
    const key = k.toLowerCase()
    if (['host', 'authorization', 'cookie', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade',
      'proxy-connection', 'te', 'trailer', 'proxy-authenticate', 'proxy-authorization', 'accept-encoding', 'origin', 'referer',
      'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-user',
      'x-dsh-remote-client'].includes(key)) continue
    // Extension trust headers are gateway-owned. Never forward client copies,
    // regardless of case or which upstream route receives the request.
    if (key.startsWith(REMOTE_EXTENSION_HEADER_PREFIX)) continue
    if (!connectionHeaders.includes(key)) headers[k] = v
  }
  headers.host = UPSTREAM.host
  if (url.pathname === '/remote/api/cua-snapshot' || url.pathname === '/remote/api/cua-preview') {
    headers['x-dsh-remote-client'] = url.pathname === '/remote/api/cua-preview'
      ? req.cuaPreviewClient : directCuaPreview(req) ? 'cua-shot-local' : 'cua-shot-public'
    for (const key of ['forwarded','x-forwarded-for','x-forwarded-host','x-real-ip']) delete headers[key]
  }
  if (url.pathname === '/remote/admin/api/extension-grants') headers['x-dsh-remote-client'] = 'extension-owner'
  Object.assign(headers, dshUpstreamHeaders())
  // /remote/* 由 DSH 插件端点处理；插件侧用网关自身 token 鉴权。
  if (url.pathname.startsWith('/remote/')) headers.authorization = 'Bearer ' + TOKEN
  // Only the exact listed extension routes get trusted metadata, and only after
  // proxyApi authenticated the caller. Other upstream requests stay untouched.
  if (REMOTE_EXTENSION_PATHS.has(url.pathname)) {
    const scope = remoteExtensionScope(req)
    if (!scope) {
      cors(res)
      if (req.dshRemoteAuth?.type === 'tree')
        return sendHttpBody(res, 403, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' },
          JSON.stringify({error:'independent-device-grant-required'}))
      return sendHttpBody(res, 401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify({ error: 'unauthorized' }))
    }
    headers[REMOTE_EXTENSION_HEADER_PREFIX + 'device'] = scope
    headers[REMOTE_EXTENSION_HEADER_PREFIX + 'readonly'] = req.dshRemoteAuth.hostStateReadOnly === true ? '1' : '0'
  }

  let responseDone = false
  const readScope = upstreamReadScope.signal
  const upstreamReq = UPSTREAM_TRANSPORT.request({
    signal: readScope,
    hostname: UPSTREAM_HOSTNAME,
    port: UPSTREAM_PORT,
    method: req.method,
    path: url.pathname + url.search,
    headers
  }, (upstreamRes) => {
    if (readScope.aborted) return upstreamRes.destroy()
    const out = { ...upstreamRes.headers }
    for (const key of ['connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', ...String(out.connection || '').toLowerCase().split(',').map(value => value.trim())]) delete out[key]
    if (!sessionFile) delete out['content-length']
    cors(res)
    res.writeHead(upstreamRes.statusCode || 502, out)
    upstreamRes.on('error', (err) => {
      if (responseDone || res.destroyed) return
      responseDone = true
      if ((readScope.aborted || sessionFile) && res.headersSent) return res.destroy()
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'upstream-response-error', detail: String(err.message || err) }))
    })
    upstreamRes.pipe(res)
  })

  const requestTimeout = ['/api/session.export', '/remote/api/command', '/remote/api/plugins/preflight'].includes(url.pathname)
    ? Math.max(UPSTREAM_REQUEST_TIMEOUT_MS, 130000)
    : url.pathname === '/remote/api/extensions/events'
      ? Math.max(UPSTREAM_REQUEST_TIMEOUT_MS, 30000)
      : UPSTREAM_REQUEST_TIMEOUT_MS
  upstreamReq.setTimeout(requestTimeout, () => {
    upstreamReq.destroy(new Error('upstream request timeout'))
  })
  upstreamReq.on('error', (err) => {
    if (responseDone || res.destroyed) return
    responseDone = true
    if (readScope.aborted && res.headersSent) return res.destroy()
    cors(res)
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'upstream-unreachable', detail: String(err.message || err) }))
  })

  req.on('error', () => { upstreamReq.destroy() })
  req.on('aborted', () => { upstreamReq.destroy() })
  res.on('close', () => {
    if (!res.writableEnded) upstreamReq.destroy()
  })
  req.pipe(upstreamReq)
}

function hostStateWrite(method) {
  const name = method.replace(/\//g, '.').replace(/\.+$/, '')
  return name === 'session.updateQueue' || (name.startsWith('schedule.') && !['schedule.list', 'schedule.history', 'schedule.catalog', 'schedule.view', 'schedule.deliveryLimits'].includes(name))
}

function proxyApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204)
    res.end()
    return
  }
  // Credential exchange is restricted to named client endpoints. Administrative
  // plugin routes must authenticate the master token before reaching DSH.
  const remoteClientPath = ['/remote/api/command', '/remote/api/command-status', '/remote/admin/api/dsh'].includes(url.pathname)
    || (url.pathname === '/remote/api/session-file' && ['GET','HEAD'].includes(req.method))
    || (url.pathname === '/remote/api/insights/cost' && req.method === 'GET')
    || (url.pathname === '/remote/api/insights/peak-reminders' && req.method === 'GET')
    || (url.pathname === '/remote/api/teams' && req.method === 'GET')
    || (url.pathname === '/remote/api/cua-snapshot' && req.method === 'POST')
    || (url.pathname === '/remote/api/cua-preview' && req.method === 'GET')
    || (url.pathname === '/remote/api/task-board' && req.method === 'GET')
    || (url.pathname === '/remote/api/approval-summary' && req.method === 'POST')
    || (url.pathname === '/remote/api/doctor/target' && req.method === 'GET')
    || /^\/remote\/api\/skills\/(list|read)$/.test(url.pathname)
    || /^\/remote\/api\/plugins\/(state|details|readme|market(?:\/indexes)?|operations|preflight|recover)$/.test(url.pathname)
    || REMOTE_EXTENSION_PATHS.has(url.pathname)
  const remoteAdminPath = url.pathname.startsWith('/remote/') && !remoteClientPath
  const ok = remoteAdminPath ? adminAuthorized(req, url) : remoteClientPath ? controlAuthorized(req, url) : authorized(req, url)
  const device = touchDevice(req, ok ? {} : { failedAuth: true })
  if (ok) req.dshRemoteDevice = device
  if (ok && url.pathname === '/api/respond' && url.searchParams.has('expectedEpoch') &&
      url.searchParams.get('expectedEpoch') !== EVENT_STREAM_EPOCH) {
    cors(res)
    return sendHttpBody(res, 409, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({error:'upstream-changed'}))
  }
  if (!ok) {
    authFailures++
    cors(res)
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'unauthorized' }))
    return
  }
  // A forwarded request arrives at the embedded plugin over loopback.
  // Never treat that as proof the browser opened the local Host panel.
  if (url.pathname === '/remote/admin/api/tree') {
    cors(res)
    res.writeHead(403, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' })
    return res.end(JSON.stringify({error:'LOCAL_MANAGEMENT_REQUIRED'}))
  }
  if (url.pathname === '/remote/admin/api/extension-grants' &&
      (!localRelayManagement(req) || !sameWebOrigin(req) || req.method !== 'POST' || url.search ||
       req.headers['x-dsh-remote-client'] !== 'admin' || req.headers['content-type'] !== 'application/json' ||
       !/^Bearer /i.test(req.headers.authorization || '') ||
       ['forwarded','via','x-real-ip','x-forwarded-for','x-forwarded-host','x-forwarded-proto'].some(k => k in req.headers))) {
    return sendHttpBody(res, 403, {'content-type':'application/json','cache-control':'no-store'}, JSON.stringify({error:'LOCAL_MANAGEMENT_REQUIRED'}))
  }
  if (url.pathname === '/remote/api/cua-snapshot' && (req.method !== 'POST' || req.dshRemoteAuth?.hostStateReadOnly ||
      url.searchParams.size !== 1 || !url.searchParams.get('sessionId') || url.searchParams.get('sessionId').length > 256)) {
    cors(res)
    return sendHttpBody(res, 403, {'content-type':'application/json','cache-control':'no-store'}, JSON.stringify({error:'snapshot-only'}))
  }
  if (url.pathname === '/remote/api/cua-preview') {
    req.cuaPreviewClient = directCuaPreview(req) ? 'cua-direct'
      : relayCuaPreview(req, url.searchParams) ? 'cua-relay' : null
    if (!req.cuaPreviewClient || req.dshRemoteAuth?.hostStateReadOnly || req.method !== 'GET') {
      cors(res)
      return sendHttpBody(res, 403, { 'content-type': 'application/json', 'cache-control': 'no-store' }, JSON.stringify({ error: 'preview-not-allowed' }))
    }
  }
  if (url.pathname === '/api/host-state-access' && req.method === 'GET') {
    cors(res)
    return sendHttpBody(res, 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify({ writable: req.dshRemoteAuth?.hostStateReadOnly !== true }))
  }
  let rpcRoute
  try { rpcRoute = decodeURIComponent(url.pathname).replace(/\/{2,}/g, '/').replace(/\/+$/, '') } catch { rpcRoute = '' }
  const hostFileUpload = /^\/api\/(?:session[./]uploadFile(?:Binary)?|fileUploads[./]upload)$/i.test(rpcRoute)
  if (hostFileUpload || rpcRoute === '/api/session/attachment' || (rpcRoute === '/api/session.attachment' && (url.pathname !== '/api/session.attachment' || req.method !== 'POST')) || rpcRoute === '/api/session.continue') {
    cors(res)
    return sendHttpBody(res, 404, { 'content-type': 'application/json' }, JSON.stringify({ error: 'unsupported-endpoint' }))
  }
  if (req.dshRemoteAuth?.hostStateReadOnly && hostStateWrite(rpcRoute.slice('/api/'.length))) {
    cors(res)
    return sendHttpBody(res, 403, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'host-state/access-denied' }))
  }
  void proxyModernApi(req, res, url).then(handled => {
    checkUpstreamOwner()
    if (!handled) return proxyLegacyApi(req, res, url)
  }).catch(error => {
    if (res.writableEnded || res.destroyed) return
    if (res.headersSent) return res.destroy()
    if (error.status === 409) {
      cors(res)
      return sendHttpBody(res, 409, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'upstream-changed' }))
    }
    cors(res)
    if (!res.headersSent) res.writeHead(error.status === 413 ? 413 : 502, { 'content-type': 'application/json; charset=utf-8' })
    if (!res.writableEnded) res.end(JSON.stringify(error.status === 413 ? { error: 'body-too-large', max: 4 * 1024 * 1024 } : { error: 'upstream-unreachable', detail: String(error?.message || error) }))
  })
}

// BEGIN FILE INBOX — local durable single-file deliveries, no external service.
function createFileInbox({ root, resolveSource, validAuth, onPendingChange = () => {}, now = Date.now, maxFile = 50 * 1024 * 1024, ttl = 86400000 }) {
  const digest = value => crypto.createHash('sha256').update(value).digest('hex')
  const fail = (code, status = 400) => Object.assign(new Error(code), { code, status })
  const idOk = value => typeof value === 'string' && value.length >= 16 && value.length <= 80 && !/[^a-zA-Z0-9-]/.test(value)
  const keyOk = value => typeof value === 'string' && value.length === 64 && !/[^a-f0-9]/.test(value)
  const terminal = new Set(['complete', 'downloaded', 'rejected', 'expired'])
  let state, persisted, serial = Promise.resolve()
  const file = id => path.join(root, id + '.bin')
  const save = () => {
    const temp = path.join(root, 'index.' + process.pid + '.tmp')
    try {
      fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 })
      fs.renameSync(temp, path.join(root, 'index.json'))
      persisted = JSON.parse(JSON.stringify(state))
    } catch (error) { state = JSON.parse(JSON.stringify(persisted)); throw error }
  }
  const clean = () => {
    let changed = false
    for (const row of state.transfers) if ((row.expiresAt <= now() || !validAuth(row.auth)) && !row.snapshotDeleted) {
      if (!terminal.has(row.phase)) { row.phase = 'expired'; row.expiresAt = Math.min(row.expiresAt, now()) }
      delete row.ticketHash; row.snapshotDeleted = true; changed = true
      try { fs.unlinkSync(file(row.id)) } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
    const old = state.transfers.length
    state.transfers = state.transfers.filter(row => row.expiresAt > now() - ttl)
    if (changed || old !== state.transfers.length) save()
  }
  const lock = work => {
    const result = serial.catch(() => {}).then(async () => {
      if (!state) {
        fs.mkdirSync(root, { recursive: true, mode: 0o700 })
        try { state = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8')) }
        catch (e) { if (e.code !== 'ENOENT') throw fail('inbox-storage-invalid', 503); state = { devices: [], transfers: [] } }
        if (!Array.isArray(state?.devices) || !Array.isArray(state?.transfers) || state.transfers.some(r => !idOk(r.id))) { state = null; throw fail('inbox-storage-invalid', 503) }
        persisted = JSON.parse(JSON.stringify(state))
        // Failed/crashed snapshots are private, bounded, and never exposed as deliveries.
        for (const name of fs.readdirSync(root)) if (/^[a-zA-Z0-9-]{16,80}\.(bin|part)$/.test(name)) {
          const id = name.replace(/\.(bin|part)$/, '')
          if (!state.transfers.some(row => row.id === id)) fs.unlinkSync(path.join(root, name))
        }
      }
      clean()
      return work()
    })
    serial = result
    return result
  }
  const device = (auth, key) => {
    if (!keyOk(key)) throw fail('receiver-key-required', 403)
    const found = state.devices.find(row => row.auth === auth && row.keyHash === digest(key))
    if (!found || !validAuth(auth)) throw fail('receiver-not-registered', 403)
    return found
  }
  const view = row => Object.fromEntries(['id', 'deviceId', 'fileName', 'size', 'sha256', 'phase', 'title', 'message', 'sessionId', 'createdAt', 'expiresAt', 'updatedAt'].map(k => [k, row[k]]))
  const owned = (auth, key, id) => {
    const d = device(auth, key), row = state.transfers.find(row => row.id === id && row.deviceId === d.id)
    if (!row) throw fail('transfer-not-found', 404)
    return row
  }
  return {
    register: (auth, key, name, legacyKey) => lock(() => {
      if (!keyOk(key) || !validAuth(auth) || (legacyKey !== undefined && !keyOk(legacyKey))) throw fail('invalid-receiver', 403)
      const keyHash = digest(key)
      const legacyHash = legacyKey ? digest(legacyKey) : keyHash
      let d = state.devices.find(row => row.auth === auth && row.keyHash === keyHash)
      const legacy = legacyHash === keyHash ? null : state.devices.find(row => row.auth === auth && row.keyHash === legacyHash)
      if (!d && legacy) {
        d = legacy; d.keyHash = keyHash
      } else if (d && legacy) {
        for (const row of state.transfers) if (row.deviceId === legacy.id && row.auth === auth) row.deviceId = d.id
        state.devices = state.devices.filter(row => row !== legacy)
      }
      if (!d) {
        state.devices = state.devices.filter(row => validAuth(row.auth) && row.lastSeenAt > now() - 30 * ttl)
        if (state.devices.length >= 100) throw fail('too-many-receivers', 409)
        d = { id: crypto.randomUUID(), auth, keyHash }; state.devices.push(d)
      }
      d.name = String(name || 'Remote 设备').replace(/[\x00-\x1f]/g, '').slice(0, 60)
      d.lastSeenAt = now(); save()
      if (legacy) onPendingChange(auth)
      return { id: d.id, name: d.name, maxFile, ttl, notice: digest('notice:' + d.keyHash) }
    }),
    // The background capability can only read opaque pending markers.
    // Never put names, tickets or full inbox keys into the event feed.
    notices(auth, notice) {
      if (!state) {
        // Load on first use after restart without delaying the event poll.
        if (!this.loading) this.loading = lock(() => onPendingChange()).catch(() => {}).finally(() => { this.loading = null })
        return
      }
      const d = state.devices.find(item => item.auth === auth && digest('notice:' + item.keyHash) === notice)
      if (!d || !validAuth(auth)) return ''
      return state.transfers.filter(r => r.auth === auth && r.deviceId === d.id && r.phase === 'pending' && r.expiresAt > now())
        .map(r => digest('pending:' + notice + ':' + r.id).slice(0, 24)).join(',')
    },
    devices: () => lock(() => state.devices.filter(d => validAuth(d.auth)).map(d => ({ id: d.id, name: d.name, lastSeenAt: d.lastSeenAt, online: now() - d.lastSeenAt < 45000 }))),
    list: (auth, key) => lock(() => {
      const d = device(auth, key)
      const rows = state.transfers.filter(row => row.deviceId === d.id).reverse()
      let historyLimit = 50 - rows.filter(row => !terminal.has(row.phase)).length
      return rows.filter(row => !terminal.has(row.phase) || historyLimit-- > 0).map(view)
    }),
    send: body => lock(async () => {
      if (!idOk(body.id) || typeof body.path !== 'string' || typeof body.workspaceRoot !== 'string' || typeof body.deviceId !== 'string' || typeof body.sessionId !== 'string') throw fail('invalid-delivery')
      const requestHash = digest(JSON.stringify([body.deviceId, body.path, body.workspaceRoot, body.sessionId, body.title || '', body.message || '']))
      const previous = state.transfers.find(row => row.id === body.id)
      if (previous) { if (previous.requestHash !== requestHash) throw fail('delivery-id-conflict', 409); return view(previous) }
      const recipient = state.devices.find(d => d.id === body.deviceId && validAuth(d.auth))
      if (!recipient) throw fail('receiver-not-found', 404)
      if (state.transfers.length >= 200 || state.transfers.filter(row => !terminal.has(row.phase)).length >= 20 || state.transfers.filter(row => row.expiresAt > now() && !row.snapshotDeleted && row.phase !== 'rejected').reduce((sum, row) => sum + row.size, 0) >= 200 * 1024 * 1024) throw fail('inbox-full', 409)
      const source = await resolveSource(body.path, body.workspaceRoot)
      let input, output
      const part = path.join(root, body.id + '.part')
      try {
        input = await fs.promises.open(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
        const before = await input.stat()
        if (!before.isFile() || before.size > maxFile) throw fail('file-too-large-or-not-regular', 413)
        if (state.transfers.filter(row => row.expiresAt > now() && !row.snapshotDeleted && row.phase !== 'rejected').reduce((sum, row) => sum + row.size, 0) + before.size > 200 * 1024 * 1024) throw fail('inbox-full', 409)
        // Recheck path policy after opening; aliases must still identify the opened inode.
        if (await resolveSource(body.path, body.workspaceRoot) !== source) throw fail('source-changed', 409)
        const current = await fs.promises.stat(source)
        if (current.dev !== before.dev || current.ino !== before.ino) throw fail('source-changed', 409)
        output = await fs.promises.open(part, 'wx', 0o600)
        const hasher = crypto.createHash('sha256'), buffer = Buffer.alloc(65536)
        let size = 0
        for (;;) {
          const { bytesRead } = await input.read(buffer, 0, buffer.length, null)
          if (!bytesRead) break
          size += bytesRead
          if (size > maxFile) throw fail('file-too-large', 413)
          const chunk = buffer.subarray(0, bytesRead); hasher.update(chunk); await output.writeFile(chunk)
        }
        const after = await input.stat()
        if (size !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw fail('source-changed', 409)
        await output.close(); output = null
        await fs.promises.rename(part, file(body.id))
        const row = { id: body.id, deviceId: recipient.id, auth: recipient.auth, requestHash, fileName: path.basename(source).replace(/[\x00-\x1f]/g, '').slice(0, 180), size, sha256: hasher.digest('hex'), phase: 'pending', title: String(body.title || '').slice(0, 120), message: String(body.message || '').slice(0, 600), sessionId: body.sessionId.slice(0, 200), createdAt: now(), updatedAt: now(), expiresAt: now() + ttl }
        state.transfers.push(row)
        try { save() } catch (e) { state.transfers = state.transfers.filter(row => row.id !== body.id); await fs.promises.unlink(file(body.id)); throw e }
        onPendingChange(recipient.auth, digest('notice:' + recipient.keyHash))
        return view(row)
      } finally {
        await input?.close(); await output?.close()
        try { await fs.promises.unlink(part) } catch (e) { if (e.code !== 'ENOENT') throw e }
      }
    }),
    status: (id, sessionId) => lock(() => {
      const row = state.transfers.find(r => r.id === id && r.sessionId === sessionId)
      if (!row) throw fail('transfer-not-found', 404)
      return view(row)
    }),
    decide: (auth, key, id, action) => lock(() => {
      const row = owned(auth, key, id)
      if (row.expiresAt <= now()) throw fail('transfer-expired', 410)
      if (action === 'reject') {
        if (row.phase === 'rejected') return view(row)
        if (row.phase !== 'pending') throw fail('transfer-already-decided', 409)
        row.phase = 'rejected'; row.updatedAt = now(); save()
        onPendingChange(auth, digest('notice:' + digest(key)))
        try { fs.unlinkSync(file(row.id)) } catch (e) { if (e.code !== 'ENOENT') throw e }
        return view(row)
      }
      if (action !== 'accept' || !['pending', 'accepted', 'downloading', 'failed'].includes(row.phase)) throw fail('transfer-already-decided', 409)
      const ticket = crypto.randomBytes(24).toString('hex')
      row.phase = 'accepted'; row.ticketHash = digest(ticket); row.ticketExpiresAt = Math.min(row.expiresAt, now() + 1800000); row.updatedAt = now(); save()
      onPendingChange(auth, digest('notice:' + digest(key)))
      return { ...view(row), ticket }
    }),
    download: (auth, id, ticket) => lock(async () => {
      const row = state.transfers.find(r => r.id === id && r.auth === auth)
      if (!row || !validAuth(auth) || typeof ticket !== 'string' || !row.ticketHash || row.ticketHash !== digest(ticket) || row.ticketExpiresAt <= now() || !['accepted', 'downloading'].includes(row.phase)) throw fail('download-not-authorized', 403)
      const bytes = await fs.promises.readFile(file(row.id))
      if (bytes.length !== row.size || digest(bytes) !== row.sha256) { row.phase = 'failed'; delete row.ticketHash; save(); throw fail('snapshot-integrity-failed', 409) }
      row.phase = 'downloading'; row.updatedAt = now(); save()
      return { bytes, row: view(row) }
    }),
    acknowledge: (auth, key, id, phase) => lock(() => {
      const row = owned(auth, key, id)
      if (!['downloaded', 'complete', 'failed'].includes(phase)) throw fail('invalid-receipt')
      if (row.phase === phase) return view(row)
      if (row.phase !== 'downloading' && !(phase === 'failed' && row.phase === 'accepted')) throw fail('download-not-started', 409)
      row.phase = phase; row.updatedAt = now(); delete row.ticketHash; save()
      return view(row)
    }),
  }
}
// END FILE INBOX STORE
const inboxAuthHash = token => crypto.createHash('sha256').update(String(token || '')).digest('hex')
const fileInbox = createFileInbox({
  onPendingChange: wakeInboxPolls,
  root: path.join(INSTANCE_DIR, 'file-inbox'),
  validAuth: hash => {
    // Match live request identities on this host. Never authorize a pending or revoked pairing.
    const legacy = deviceKeyState.enabled ? deviceKeyState.keys.filter(deviceKeyLive).map(d => d.token) : [TOKEN]
    const matches = token => inboxAuthHash(token) === hash
    return legacy.some(matches) || accountTree.addressKeys().some(matches)
  },
  resolveSource: async (input, workspaceRoot) => {
    if (!path.isAbsolute(input) || !path.isAbsolute(workspaceRoot)) throw Object.assign(Error('absolute-local-path-required'), { status: 400 })
    const resolved = await fsResolve(input)
    const checked = !resolved.error && fsRealChecked(resolved.abs)
    let root
    try { root = (fs.realpathSync.native || fs.realpathSync)(workspaceRoot) } catch {}
    if (!root || !checked?.abs || !fsInsideRoot(checked.abs, root)) throw Object.assign(Error('source-outside-workspace-or-forbidden'), { status: 403 })
    return checked.abs
  },
})
async function serveFileInbox(req, res, url) {
  cors(res)
  const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); res.end(JSON.stringify(value)) }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  const admin = url.pathname === '/admin/api/file-inbox'
  if (!(admin ? adminAuthorized(req, url) : authorized(req, url))) return reply(401, { error: 'unauthorized' })
  const auth = inboxAuthHash(tokenOf(req, url)), key = req.headers['x-dsh-remote-inbox-key']
  try {
    const body = req.method === 'POST' ? JSON.parse(await readBody(req, 16384)) : {}
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { error: 'invalid-body' })
    if (admin) {
      if (req.method === 'GET') return reply(200, { devices: await fileInbox.devices() })
      if (req.method !== 'POST') return reply(405, { error: 'method-not-allowed' })
      if (body.action === 'send') return reply(200, await fileInbox.send(body))
      if (body.action === 'status') return reply(200, await fileInbox.status(body.id, body.sessionId))
      return reply(400, { error: 'invalid-action' })
    }
    touchDevice(req)
    if (url.pathname === '/fs/inbox-file') {
      if (req.method !== 'GET') return reply(405, { error: 'method-not-allowed' })
      const out = await fileInbox.download(auth, url.searchParams.get('id'), url.searchParams.get('ticket'))
      const size = out.bytes.length, etag = '"' + out.row.sha256 + '"'
      const range = !req.headers['if-range'] || req.headers['if-range'] === etag
        ? fsParseRange(req.headers.range, size) : null
      const headers = { etag, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }
      if (range && (range.start >= size || range.end < range.start)) {
        res.writeHead(416, { ...headers, 'content-range': 'bytes */' + size })
        return res.end()
      }
      const bytes = range ? out.bytes.subarray(range.start, range.end + 1) : out.bytes
      if (range) headers['content-range'] = 'bytes ' + range.start + '-' + range.end + '/' + size
      res.writeHead(range ? 206 : 200, { ...headers, 'content-type': 'application/octet-stream',
        'content-length': bytes.length, 'content-disposition': fsContentDisposition(out.row.fileName) })
      res.end(bytes); return
    }
    if (url.pathname !== '/api/file-inbox') return reply(404, { error: 'not-found' })
    if (req.method === 'GET') return reply(200, { transfers: await fileInbox.list(auth, key) })
    if (req.method !== 'POST') return reply(405, { error: 'method-not-allowed' })
    if (body.action === 'register') return reply(200, await fileInbox.register(auth, key, body.name))
    if (body.action === 'register-device') return reply(200, await fileInbox.register(auth, key, body.name, body.legacyKey))
    if (['accept', 'reject'].includes(body.action)) return reply(200, await fileInbox.decide(auth, key, body.id, body.action))
    if (body.action === 'receipt') return reply(200, await fileInbox.acknowledge(auth, key, body.id, body.phase))
    return reply(400, { error: 'invalid-action' })
  } catch (e) { return reply(e.status || (e instanceof SyntaxError ? 400 : 503), { error: e.status ? e.message : 'inbox-unavailable' }) }
}
// ---------- 其它 ----------
// Expensive OS/upstream checks run once in the background; public status never
// grants restart authority. Actual lifecycle actions still verify fresh evidence.
let healthProbeState = { ok: false, reachable: false, status: 0, checkedAt: 0, error: '' }
let healthProbeTask = null
// `/health?probe=fresh` deliberately bypasses the cache below, so its response is bounded
// only by this probe budget. The web/desktop clients abort that request after 6500ms
// (GATEWAY_PROBE_ABORT_MS), which must stay strictly above the ceiling here, otherwise a
// merely slow upstream is reported to the user as a probe failure.
// tests/health-probe-budget.test.js locks that relationship. Concurrent callers still
// share the single in-flight probe.
const DSH_PROBE_TIMEOUT_MS = durationEnv('DSH_PROBE_TIMEOUT_MS', 5000, 500, 6000)
function refreshHealthProbe(force = false) {
  if (healthProbeTask) return healthProbeTask
  if (!force && healthProbeState.checkedAt && Date.now() - healthProbeState.checkedAt < 5000) return Promise.resolve(healthProbeState)
  const upstream = UPSTREAM
  const task = probeDshUpstream(DSH_PROBE_TIMEOUT_MS).then(value => {
    if (UPSTREAM !== upstream || healthProbeTask !== task) return healthProbeState
    const recovered = value.reachable && (!healthProbeState.reachable || (value.ok && !healthProbeState.ok))
    healthProbeState = { ...value, checkedAt: Date.now() }
    if (value.ok && value.reachable) upstreamEverReachable = true
    if (recovered) {
      if (upstreamApiFlavor === 'unknown') scheduleCompatibleCollectorRestart()
      else reconnectUpstreamCollectors()
    }
    // A dead configured origin usually means DSH restarted on a new port. Look for
    // the origin the plugin recorded instead of waiting for a client request.
    if (!value.reachable) void discoverUpstream('probe-failed')
    return healthProbeState
  }).finally(() => { if (healthProbeTask === task) healthProbeTask = null })
  healthProbeTask = task
  return task
}
let controlDescriptionState = null
let controlDescriptionTask = null
let controlDescriptionAt = 0
async function dshControlDescription(force = false) {
  if (!DSH_CONTROL_SUPPORT.supported) return DSH_CONTROL_SUPPORT
  if (process.platform !== 'win32' && DSH_CONTROL_MODE !== 'process') return DSH_CONTROL_SUPPORT
  if (DSH_CONTROL_MODE === 'process') {
    try { readDshLaunch() } catch (error) {
      return { supported: false, manager: 'process', code: 'LAUNCH_CONFIG_INVALID', message: '缺少有效 DSH 启动配置，请先从 DSH 插件重新生成', canRestart: false }
    }
  }
  if (!controlDescriptionTask && (force || Date.now() - controlDescriptionAt >= 5000)) {
    controlDescriptionTask = dshServiceStatus({ cachedProbe: true }).then(status => {
      controlDescriptionState = { supported: status.supported, manager: status.manager || DSH_CONTROL_SUPPORT.manager,
        ...(status.code ? { code: status.code, message: status.message } : {}),
        ...(status.canRestart !== undefined ? { canRestart: status.canRestart } : {}) }
      controlDescriptionAt = Date.now()
    }).catch(() => {
      controlDescriptionState = { supported: false, code: 'STATUS_PARSE_FAILED', message: '无法读取 DSH 生命周期状态', canRestart: false }
      controlDescriptionAt = Date.now()
    }).finally(() => { controlDescriptionTask = null })
  }
  return controlDescriptionState || { ...DSH_CONTROL_SUPPORT, canRestart: false, checking: true }
}

// An opaque installation ID, independent of the NIC and master credential.
let pairingId = ''
function pairingHostIdentity() {
  if (pairingId) return pairingId
  try {
    fs.mkdirSync(path.dirname(PAIRING_ID_FILE), { recursive: true })
    if (!fs.existsSync(PAIRING_ID_FILE)) {
      try { fs.writeFileSync(PAIRING_ID_FILE, crypto.randomBytes(16).toString('hex'), { flag: 'wx', mode: 0o600 }) }
      catch (err) { if (err.code !== 'EEXIST') throw err }
    }
    const id = fs.readFileSync(PAIRING_ID_FILE, 'utf8').trim()
    if (/^[a-f0-9]{32}$/.test(id)) pairingId = id
  } catch { /* Read-only hosts still support static pairing. */ }
  return pairingId
}

// The old DHCP lease may now point to a different computer. Do not require
// the phone to send its bearer token while verifying a candidate address.

const treeStreams=new Map()
const accountTree=new embeddedRelayHost.AccountTree({
  root:relayHost.root,identity:pairingHostIdentity,relay:relayHost,
  describe(){
    const c=relayHost.config?.detached?null:relayHost.config
    return {name:os.hostname(),fingerprint:relayHost.enrollmentFingerprint(),
      urls:lanTreeUrls(lanAddresses(),PORT,c?.publicUrl),
      grant:c?.grantId,plan:c?.displayPlan|| (c?.quotaPeriod==='month'?'sponsor-basic':''),
      encrypted:relayHost.e2eeEnabled,expiry:c?.expiresAt}
  },
  onRevoke(all=false){
    for(const [socket,id] of treeStreams)if(all||!accountTree.active(id))socket.destroy()
    for(const [key,t] of wsTickets)if(t.auth?.type==='tree'&&(all||!accountTree.active(t.auth.id)))wsTickets.delete(key)
  }
})
const treeRate=new Map()
async function serveAccountTree(req,res,url,exchange=false){
  cors(res)
  const reply=(status,value)=>{
    res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
    res.end(JSON.stringify(value))
  }
  if(req.quickTunnel||url.search)return reply(403,{error:'OWNER_REQUIRED'})
  const pairing=exchange==='pair'
  if(pairing&&(!localRelayPairing(req)||req.headers.via||req.headers['x-forwarded-proto']))
    return reply(403,{error:'LOCAL_PAIRING_REQUIRED'})
  if(exchange){
    // This endpoint only accepts and returns authenticated ciphertext. Browser
    // relays must omit cookies and must never forward another gateway's bearer.
    if(req.headers.cookie||req.headers.authorization)return reply(403,{error:'OWNER_REQUIRED'})
    res.setHeader('access-control-allow-origin','*')
    res.setHeader('access-control-allow-headers','content-type')
  }else if(req.headers.origin&&!res.hasHeader('access-control-allow-origin'))return reply(403,{error:'ORIGIN_DENIED'})
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return}
  if(req.method!=='POST'||!/^application\/json\b/i.test(req.headers['content-type']||''))return reply(400,{error:'INVALID_TREE_REQUEST'})
  if(!exchange&&(!req.headers.authorization||!controlAuthorized(req,url)||req.dshRemoteAuth?.hostStateReadOnly))
    return reply(403,{error:'OWNER_REQUIRED'})
  const now=Date.now(),ip=req.socket.remoteAddress
  for(const [addr,entry] of treeRate)if(entry.until<now)treeRate.delete(addr)
  const counter=treeRate.get(ip)||{until:now+60000,count:0}
  if(++counter.count>240||treeRate.size>1024)return reply(429,{error:'TRY_LATER'})
  treeRate.set(ip,counter)
  // A join receipt wraps the entire tree twice (dta1 inside a signed request).
  // Only a locally approved join needs the extra space. Bind it to this QR
  // even if the operator replaces the QR while the body is arriving.
  const joining=pairing&&accountTree.joiningPair()
  let input,large=false
  try{
    const raw=await readBody(req,pairing?(joining?256*1024:8192):exchange?197000:350000)
    input=JSON.parse(raw)
    large=pairing&&Buffer.byteLength(raw)>8192
  }catch(e){
    if(pairing&&e.status===413)return reply(413,{error:'PAIR_BODY_TOO_LARGE'})
    return reply(400,{error:'INVALID_TREE_REQUEST'})
  }
  if(!input||typeof input!=='object'||Array.isArray(input))return reply(400,{error:'INVALID_TREE_REQUEST'})
  try{
    if(large&&input.pairId!==joining)return reply(413,{error:'PAIR_BODY_TOO_LARGE'})
    if(pairing)return reply(200,accountTree.pairRequest(input,large))
    if(exchange){
      if(!accountTree.data)return reply(409,{error:'INVALID_TREE'})
      accountTree.merge(input.blob)
      accountTree.publish()
      return reply(200,{blob:accountTree.packet()})
    }
    if(!controlAuthorized(req,url)||req.dshRemoteAuth?.hostStateReadOnly)return reply(403,{error:'OWNER_REQUIRED'})
    if(input.action==='challenge'){
      if(!accountTree.data)return reply(409,{error:'TREE_NOT_READY'})
      return reply(200,accountTree.challenge())
    }
    if(input.action==='signed'){
      const proof=accountTree.authenticate(input)
      if(req.dshRemoteAuth?.type==='tree'&&req.dshRemoteAuth.id!==proof.id)return reply(403,{error:'OWNER_REQUIRED'})
      if(['requestRelayUpgrade','relayUpgradeResult'].includes(proof.input.action)&&
        (!localRelayPairing(req)||req.headers.via||req.headers['x-forwarded-proto']))
        return reply(403,{error:'LOCAL_PAIRING_REQUIRED'})
      const consolidating=['prepareConsolidation','completeConsolidation'].includes(proof.input.action)
      if(consolidating&&(req.dshRemoteAuth?.type!=='tree'||!localRelayPairing(req)||req.headers.via||req.headers['x-forwarded-proto']))
        return reply(403,{error:'LOCAL_PAIRING_REQUIRED'})
      const result=await accountTree.action(proof.input,proof.id)
      // The former bearer was invalidated by the move. Only return the sealed
      // snapshot to the same manager in the original signed session.
      if(proof.input.action==='completeConsolidation'&&accountTree.manager(proof.id)&&result.device===proof.id&&
        accountTree.tree.account===result.account)return reply(200,proof.reply(result))
      if(!controlAuthorized(req,url)||!accountTree.active(proof.id))return reply(403,{error:'OWNER_REQUIRED'})
      return reply(200,proof.reply(result))
    }
    if(!adminAuthorized(req,url)||!localRelayManagement(req)||!localRelayPairing(req)||
      req.headers['x-dsh-remote-client']!=='admin'||req.headers.origin&&!sameWebOrigin(req,true))
      return reply(403,{error:'LOCAL_MANAGEMENT_REQUIRED'})
    return reply(200,await accountTree.action(input))
  }catch(e){
    const known=e.status>=400&&e.status<=599&&/^[A-Z_]+$/.test(e.code)
    return reply(known?e.status:409,{error:known?e.code:'INVALID_TREE'})
  }
}

const pairingNonces = new Set()
function servePairingAddresses(req, res) {
  cors(res)
  res.setHeader('cache-control', 'no-store')
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }
  if (req.headers.origin && !res.getHeader('access-control-allow-origin')) return reply(403, { error: 'ORIGIN_DENIED' })
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  if (req.method !== 'GET') return reply(405, { error: 'GET_REQUIRED' })
  const match = /^DSH-Addresses ([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(req.headers.authorization || '')
  if (!match) return reply(401, { error: 'UNAUTHORIZED' })
  const [, nonce, proof] = match
  const sign = (key, message) => crypto.createHmac('sha256', key).update(JSON.stringify(message)).digest('hex')
  // A valid address proof only identifies the host. Commit an independent
  // key on the first authenticated connection, never on a discovery probe.
  const credentials = deviceKeyState.enabled ? [...deviceKeyState.keys.filter(deviceKeyLive), ...pendingPairKeys()].map(entry => entry.token) : [TOKEN]
  credentials.push(...accountTree.addressKeys())
  const key = credentials.find(value => safeTokenEqual(proof, sign(value, ['dsh-addresses-v1', 'request', nonce])))
  if (!key || pairingNonces.has(nonce)) return reply(401, { error: 'UNAUTHORIZED' })
  pairingNonces.add(nonce)
  if (pairingNonces.size > 2048) pairingNonces.delete(pairingNonces.values().next().value)
  const hostId = pairingHostIdentity()
  if (!hostId) return reply(503, { error: 'HOST_ID_UNAVAILABLE' })
  const addresses = lanAddresses().filter(ip => net.isIPv4(ip) && !/^(?:127|0)\./.test(ip)).slice(0, 64)
  const name = os.hostname().split('.')[0]
  const localName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(name) ? name.toLowerCase() + '.local' : ''
  const peer = relayHost.isRelayRequest(req) ? '' : String(req.socket.localAddress || '').replace(/^::ffff:/, '')
  const result = [hostId, PORT, addresses, localName, peer]
  return reply(200, { result, proof: sign(key, ['dsh-addresses-v1', 'reply', nonce, result]) })
}

async function serveHealth(req, res, url) {
  if (url.searchParams.get('probe') === 'addresses') return servePairingAddresses(req, res)
  // Local plugin supervision needs the PID. Remote probes only need liveness.
  if ((!localRelayManagement(req) || req.headers.forwarded || req.headers['x-forwarded-for'] ||
      req.headers['x-forwarded-host'] || req.headers['x-forwarded-proto']) &&
      !authorized(req, url) && !adminAuthorized(req, url)) {
    cors(res)
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    // Released HarmonyOS clients negotiate these capabilities before sending
    // a credential. Never expose runtime, upstream, process or event details.
    const { operations, sessionContinuation, wsReplayReady, eventsStream, fileInbox } = CAPABILITIES
    const capabilities = url.searchParams.has('probe') ? undefined : {
      operations, sessionContinuation, wsReplayReady, eventsStream, fileInbox,
      chatFileUploadMaxBytes: relayHost.uploadLimit(req) ?? CHAT_FILE_LIMIT - 1,
      filePageUploadMaxBytes: filePageUploadLimit(req),
    }
    // Android 0.9.5 reads health.version before offering an update. Origin
    // only selects the response shape, never access to authenticated data.
    const appProbe = BUILTIN_CORS_ORIGINS.has(req.headers.origin) &&
      ['live', 'fresh'].includes(url.searchParams.get('probe'))
    return res.end(JSON.stringify({ ok: true, service: 'dsh-remote', protocol: { version: PROTOCOL_VERSION }, capabilities,
      version: appProbe ? VERSION : undefined }))
  }
  restoreMissingTokenFile()
  const eventHealth = Object.fromEntries(Object.entries(eventCollectorState).map(([kind, state]) => [kind, {
    connected: state.connected,
    lastEventAt: state.lastEventAt,
    eventLagMs: state.lastEventAt ? Math.max(0, Date.now() - state.lastEventAt) : null,
    lastConnectAt: state.lastConnectAt,
    reconnects: state.reconnects,
    attempt: state.attempt,
    lastError: state.lastError,
    clients: state.clients,
  }]))
  const liveness = { ok: true, pid: process.pid, uptimeMs: Math.max(0, Date.now() - STARTED_AT), runtime: runtimeState }
  const live = url?.searchParams.get('probe') === 'live'
  const fresh = url?.searchParams.get('probe') === 'fresh'
  const probeTask = refreshHealthProbe(fresh)
  if (fresh) await probeTask
  // A small cold-start budget preserves useful readiness on fast local upstreams.
  if (!live && !healthProbeState.checkedAt) await Promise.race([probeTask, delay(100)])
  const { ok: upstreamOk, reachable: upstreamReachable, status: upstreamStatus, error: upstreamError, code: upstreamCode, elapsedMs: upstreamLatencyMs } = healthProbeState
  const eventsOk = eventHealth.mux.connected && eventHealth.host.connected
  const readiness = { ok: upstreamOk && eventsOk, upstreamOk, eventsOk }
  const status = readiness.ok ? 'ready' : upstreamReachable ? 'degraded' : 'offline'
  const control = await dshControlDescription()
  cors(res)
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({
    ok: true,
    service: 'dsh-remote',
    instance: INSTANCE || 'default',
    ...(live ? { probe: 'live' } : {}),
    status,
    liveness,
    readiness,
    version: VERSION,
    protocol: { version: PROTOCOL_VERSION },
    capabilities: { ...CAPABILITIES, dshLifecycle: control.supported ? 2 : 0,
      chatFileUploadMaxBytes: relayHost.uploadLimit(req) ?? CHAT_FILE_LIMIT - 1,
      filePageUploadMaxBytes: filePageUploadLimit(req), filePageDownloadMaxBytes: relayHost.uploadLimit(req, true) },
    dshControl: control,
    pid: process.pid,
    upstream: UPSTREAM.origin,
    upstreamProbe: DSH_HEALTH_PATH,
    upstreamOk,
    upstreamReachable,
    upstreamStatus,
    upstreamCheckedAt: healthProbeState.checkedAt,
    upstreamChecking: !!healthProbeTask,
    upstreamPhase: upstreamPhase(),
    upstreamSource,
    upstreamEverReachable,
    ...(upstreamCode ? { upstreamCode } : {}),
    ...(Number.isFinite(upstreamLatencyMs) ? { upstreamLatencyMs } : {}),
    ...(upstreamError ? { upstreamError } : {}),
    events: eventHealth,
    runtime: runtimeState,
  }))
}

function lanSnapshot() {
  const { addresses, options } = lanCandidates({ host: HOST, advertised: ADVERTISED_HOSTS, choices: lanChoices })
  return { lanIPs: addresses, lanOptions: options }
}

function lanAddresses() {
  return lanSnapshot().lanIPs
}

// Cloudflare terminates HTTPS. Give the App a separate short-lived capability,
// never the shared admin key, LAN credentials, or a public management page.
const quickTunnel = new embeddedRelayHost.QuickTunnel({
  directory: path.join(INSTANCE_DIR, 'cloudflare'),
  revoke(id) {
    for (const [key, record] of wsTickets) if (record.auth?.type === 'quick' && record.auth.id === id) wsTickets.delete(key)
  },
  dispatch(session, event, req, response, head) {
    let url
    try { url = new URL(req.url, 'http://dsh-remote.local') } catch { return req.socket.destroy() }
    req.quickTunnel = session
    const route = url.pathname
    if (event === 'upgrade') {
      if (!['/api/events.mux', '/api/events.host'].includes(route)) return req.socket.destroy()
      return server.emit(event, req, response, head)
    }
    cors(response, req)
    response.setHeader('cache-control', 'private, no-store')
    if (req.method === 'OPTIONS') { response.writeHead(204); return response.end() }
    if (route === '/health' && req.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(JSON.stringify({ ok: true, service: 'dsh-remote', protocol: { version: PROTOCOL_VERSION },
        ...(authorized(req, url) ? { version: VERSION, upstreamOk: healthProbeState.ok,
          upstreamReachable: healthProbeState.reachable, upstreamCheckedAt: healthProbeState.checkedAt } : {}),
        capabilities: { ...CAPABILITIES, dshLifecycle: 0, cloudRelay: 0, eventsStream: 0, pairingAddresses: 0,
          deviceKeys: 0, personalPair: 0, pairingSession: 0, fileInbox: 0 } }))
    }
    if (!/^\/(?:api\/|remote\/api\/|stats\/|fs(?:\/|$)|feedback$|handoff$|workbench(?:\/|$))/.test(route) ||
        ['/api/lan-pair', '/remote/api/cua-preview', '/api/events.stream', '/api/harmony-push', '/fs/inbox-file'].includes(route) ||
        route.startsWith('/api/file-inbox') || route.startsWith('/remote/api/extensions/')) {
      response.writeHead(404); return response.end()
    }
    if (!authorized(req, url)) { response.writeHead(401); return response.end() }
    server.emit('request', req, response)
  }
})
process.once('exit', () => quickTunnel.stop())
// The supervisor handles intentional stops itself. A signal sent only to
// its worker must still trigger recovery after the exit hook cleans up.
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  const signaled = signal === 'SIGTERM' ? 143 : 130
  process.exit(process.env.DSH_REMOTE_SUPERVISED === '1' ? signaled : 0)
})
const server = http.createServer(gatewayRequest)
async function gatewayRequest(req, res) {
  try {
    const url = new URL(req.url, 'http://dsh-remote.local')
    webSecurityHeaders(res)
    if (!bindWebSession(req, url)) return webReply(res, 401)
    if (url.pathname === '/auth/download') return await webDownloadGrant(req, res, req.webSession)
    if (url.pathname === '/auth/activity' || url.pathname === '/auth/session' || url.pathname === '/auth/logout') {
      const row = req.webSession
      if (!row) return webReply(res, 401)
      if (url.pathname === '/auth/activity' && req.method === 'POST') {
        row.idle = Math.min(row.until, Date.now() + 1800000)
        return webReply(res, 204)
      }
      if (url.pathname === '/auth/session' && req.method === 'GET') return webReply(res, 204)
      if (url.pathname !== '/auth/logout' || req.method !== 'POST') return webReply(res, 405)
      closeWebSession(row)
      res.setHeader('set-cookie', webCookie(req, row.admin, ''))
      return webReply(res, 204)
    }
    if (url.pathname === '/device-tree/pair') return await serveAccountTree(req,res,url,'pair')
    if (url.pathname === '/device-tree/exchange') return await serveAccountTree(req,res,url,true)
    if (url.pathname === '/api/lan-pair') return await serveLanPair(req, res)
    if (url.pathname === '/api/file-inbox' || url.pathname.startsWith('/api/file-inbox/') || url.pathname === '/fs/inbox-file' || url.pathname === '/admin/api/file-inbox') return await serveFileInbox(req, res, url)
    if (url.pathname === '/relay') return await serveRelaySettings(req, res, url)
    if (url.pathname === '/relay/e2ee') return await serveRelayDevices(req, res, url)
    if (url.pathname === '/relay/pair') return await serveRelayPair(req, res, url)
    if (url.pathname === '/fs' || url.pathname.startsWith('/fs/')) return await serveFs(req, res, url)
    if (url.pathname === '/workbench' || url.pathname.startsWith('/workbench/')) return serveWorkbench(req, res, url)
    if (url.pathname === '/diagnostics') return serveDiagnostics(req, res, url)
    if (url.pathname === '/crash-logs') {
      cors(res)
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return}
      if(req.method!=='GET'){res.setHeader('allow','GET, OPTIONS');return crashReply(res,405,{error:'read-only'})}
      if(!authorized(req,url))return crashReply(res,401,{error:'unauthorized'})
      touchDevice(req)
      return crashReply(res,200,{schema:1,recovery:runtimeState.recovery,records:crashRecords(),upload:crashUploadSummary()})
    }
    if (url.pathname === '/feedback') return serveFeedback(req, res, url)
    if (url.pathname === '/handoff') return serveHandoff(req, res, url)
    if (url.pathname.startsWith('/admin/api')) return await serveAdminApi(req, res, url)
    if (url.pathname.startsWith('/stats')) return serveStats(req, res, url)
    if (url.pathname === '/api/ws-ticket') return serveWsTicket(req, res, url)
    if (url.pathname === '/api/harmony-push') return await serveHarmonyPush(req, res, url)
    if (url.pathname === '/api/operations') return await upstreamRequests.run(UPSTREAM, serveOperations, req, res, url)
    if (url.pathname === '/api/events.stream') return serveEventStream(req, res, url)
    if (url.pathname === '/api/events.poll') return serveEventPoll(req, res, url)
    if (url.pathname.startsWith('/remote/') || url.pathname.startsWith('/api/'))
      return upstreamRequests.run(UPSTREAM, proxyApi, req, res, url)
    if (url.pathname === '/health') return serveHealth(req, res, url)
    return await webStatic(req, res, url)
  } catch (err) {
    // 响应已发一半(客户端中断/上游竞态)时绝不能再次写头, 否则进程崩溃
    try {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'internal' }))
      } else {
        res.destroy()
      }
    } catch {}
  }
}
// 长连接与 VPN 上传需要比 Node 默认值更宽松的请求窗口；WebSocket upgrade
// 完成后不受 HTTP requestTimeout 影响，升级握手另由 WS_UPGRADE_TIMEOUT_MS 管理。
server.requestTimeout = HTTP_REQUEST_TIMEOUT_MS
server.headersTimeout = HTTP_HEADERS_TIMEOUT_MS
server.keepAliveTimeout = HTTP_KEEPALIVE_TIMEOUT_MS
server.timeout = 0

// Fatal state is recorded synchronously, then a supervised worker exits for a clean restart.
let fatalExiting=false
function fatalGateway(error,kind) {
  if(fatalExiting)return
  fatalExiting=true
  runtimeState[kind==='uncaughtException'?'uncaughtExceptions':'unhandledRejections']++
  runtimeState.lastErrorAt=Date.now();runtimeState.lastError='fatal '+kind
  recordCrash('gateway','fatal',crashErrorFacts(error))
  try{console.error('[recovery] '+kind+'; see local crash records')}catch{}
  // Exit on the next turn; never continue accepting work in an undefined state.
  setImmediate(()=>process.exit(error?.code==='EADDRINUSE'?78:1))
}
process.on('uncaughtException',error=>fatalGateway(error,'uncaughtException'))
process.on('unhandledRejection',error=>fatalGateway(error,'unhandledRejection'))

function wsPingFrame(masked) {
  if (!masked) return Buffer.from([0x89, 0x00])
  const mask = crypto.randomBytes(4)
  return Buffer.concat([Buffer.from([0x89, 0x80]), mask])
}

/**
 * 从缓冲头部解析一个完整客户端帧（RFC6455 §5.2）。
 * 返回 null 表示数据不够、需要等下一个 chunk；解析成功返回
 * { fin, opcode, payload(已解掩码), total(帧总长) }。
 * 客户端帧必须带掩码位（§5.1），无掩码直接按协议错误返回 null 并由调用方清缓冲。
 * 只支持 ≤125 载荷的控制帧上限约束交由调用方（Ping 载荷协议上限 125）；
 * 长度用 126/127 扩展格式完整解析，保证数据帧边界正确跳过。
 */
function wsParseClientFrame(buf) {
  if (buf.length < 2) return null
  const fin = (buf[0] & 0x80) !== 0
  const opcode = buf[0] & 0x0f
  const masked = (buf[1] & 0x80) !== 0
  let len = buf[1] & 0x7f
  let off = 2
  if (len === 126) {
    if (buf.length < 4) return null
    len = buf.readUInt16BE(2)
    off = 4
  } else if (len === 127) {
    if (buf.length < 10) return null
    const big = buf.readBigUInt64BE(2)
    if (big > BigInt(1 << 20)) return 'oversize'
    len = Number(big)
    off = 10
  }
  if (!masked) return 'unmasked'
  if (buf.length < off + 4 + len) return null
  const mask = buf.subarray(off, off + 4)
  const payload = Buffer.alloc(len)
  const src = buf.subarray(off + 4, off + 4 + len)
  for (let i = 0; i < len; i++) payload[i] = src[i] ^ mask[i & 3]
  return { fin, opcode, payload, total: off + 4 + len }
}

/**
 * 原始 TCP 透传也要维护 WebSocket 控制帧活性:
 * - 浏览器侧收到网关的未掩码 Ping 后会自动回 Pong;
 * - DSH 侧作为 WebSocket 服务端会自动回网关的掩码 Ping;
 * - 业务事件可以长时间静默, 不能再把“无业务数据”当作死连接。
 */
function startWsHeartbeat(clientSocket, upstreamSocket, destroyBoth) {
  let clientActivity = Date.now()
  let upstreamActivity = Date.now()
  let lastClientPing = 0
  let lastUpstreamPing = 0
  let timer = null

  const touchClient = () => { clientActivity = Date.now() }
  const touchUpstream = () => { upstreamActivity = Date.now() }
  clientSocket.on('data', touchClient)
  upstreamSocket.on('data', touchUpstream)

  const intervalMs = WS_PING_MS > 0
    ? Math.max(100, Math.min(Math.round(WS_PING_MS / 4), 5000))
    : WS_IDLE_MS > 0 ? Math.max(1000, Math.min(Math.round(WS_IDLE_MS / 4), 5000)) : 0
  if (intervalMs > 0) {
    timer = setInterval(() => {
      const now = Date.now()
      if (WS_PING_MS > 0) {
        if (now - clientActivity > WS_PONG_TIMEOUT_MS || now - upstreamActivity > WS_PONG_TIMEOUT_MS) {
          destroyBoth()
          return
        }
        if (now - lastClientPing >= WS_PING_MS && !clientSocket.destroyed) {
          clientSocket.write(wsPingFrame(false))
          lastClientPing = now
        }
        if (now - lastUpstreamPing >= WS_PING_MS && !upstreamSocket.destroyed) {
          upstreamSocket.write(wsPingFrame(true))
          lastUpstreamPing = now
        }
      } else if ((now - clientActivity > WS_IDLE_MS) || (now - upstreamActivity > WS_IDLE_MS)) {
        destroyBoth()
      }
    }, intervalMs)
    timer.unref?.()
  }

  return () => {
    if (timer) clearInterval(timer)
    timer = null
  }
}

function startWsClientHeartbeat(socket, destroy) {
  let activity = Date.now()
  let lastPing = 0
  let timer = null
  socket.on('data', () => { activity = Date.now() })
  const intervalMs = WS_PING_MS > 0
    ? Math.max(100, Math.min(Math.round(WS_PING_MS / 4), 5000))
    : WS_IDLE_MS > 0 ? Math.max(1000, Math.min(Math.round(WS_IDLE_MS / 4), 5000)) : 0
  if (intervalMs > 0) {
    timer = setInterval(() => {
      const now = Date.now()
      if (WS_PING_MS > 0) {
        if (now - activity > WS_PONG_TIMEOUT_MS) {
          destroy()
          return
        }
        if (now - lastPing >= WS_PING_MS && !socket.destroyed) {
          socket.write(wsPingFrame(false))
          lastPing = now
        }
      } else if (now - activity > WS_IDLE_MS) {
        destroy()
      }
    }, intervalMs)
    timer.unref?.()
  }
  return () => {
    if (timer) clearInterval(timer)
    timer = null
  }
}

function acceptCollectorClient(req, socket, head, kind, device) {
  const key = req.headers['sec-websocket-key']
  if (!key) {
    if (device) {
      device.sockets.delete(socket)
      const count = Math.max(0, (device.channelCounts[kind] || 1) - 1)
      device.channelCounts[kind] = count
      device.channels[kind] = count > 0
    }
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${wsAccept(key)}\r\n\r\n`
  )
  if (head?.length) socket.unshift(head)
  socket.setNoDelay(true)
  collectorClients[kind].add(socket)
  const query = new URL(req.url, 'http://dsh-remote.local').searchParams
  const streamId = query.get('stream')
  if (/^[a-f0-9]{32}$/.test(streamId || '')) {
    const id = continuityKey(req.dshRemoteAuth, kind, streamId)
    continuitySockets.set(id, socket)
    socket.once('close', () => { if (continuitySockets.get(id) === socket) continuitySockets.delete(id) })
  }
  eventCollectorState[kind].clients = collectorClients[kind].size
  // 客户端（鸿蒙 lws 等严格 RFC 实现）会发掩码 Ping 并等待 Pong；
  // 网关必须按 RFC6455 回 Pong(0x8A)，且服务端→客户端方向不带掩码位
  // （RFC6455 §5.1：客户端帧必须掩码，服务端帧必须不掩码，违规即断链）。
  // TCP 不保证帧边界与 data 事件对齐，逐字节扫描当前 chunk 会把跨包帧、
  // 其他帧的掩码/载荷误认成帧头（2026-09-20 评审复现：掩码后拆包回出错误
  // Pong 8a03010203）。这里按 RFC6455 组帧：维护 per-socket 缓冲，帧头
  // （含 126/127 扩展长度）与载荷凑齐才应答，整帧消费，控制帧间数据帧安全跳过。
  let rx = Buffer.alloc(0)
  let closing = false
  let stopHeartbeat = () => {}
  socket.on('data', (chunk) => {
    if (closing) return
    rx = rx.length ? Buffer.concat([rx, chunk]) : chunk
    while (true) {
      let frame
      try {
        frame = wsParseClientFrame(rx)
      } catch {
        rx = Buffer.alloc(0)
        break
      }
      if (!frame) break
      if (typeof frame === 'string') { rx = Buffer.alloc(0); break }
      rx = rx.subarray(frame.total)
      if (frame.opcode === 0x8) {
        // Complete the peer's close handshake instead of retaining a CLOSING
        // client until its implementation timeout (and still broadcasting to it).
        let payload = frame.payload, errorCode = 0
        if (!frame.fin || payload.length > 125 || payload.length === 1) errorCode = 1002
        else if (payload.length >= 2) {
          const code = payload.readUInt16BE(0)
          if (!(code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code) || code >= 3000 && code <= 4999)) errorCode = 1002
          else try { new TextDecoder('utf-8', { fatal: true }).decode(payload.subarray(2)) } catch { errorCode = 1007 }
        }
        if (errorCode) { payload = Buffer.alloc(2); payload.writeUInt16BE(errorCode) }
        closing = true
        rx = Buffer.alloc(0)
        stopHeartbeat()
        collectorClients[kind].delete(socket)
        eventCollectorState[kind].clients = collectorClients[kind].size
        const reply = Buffer.alloc(2 + payload.length)
        reply[0] = 0x88; reply[1] = payload.length; payload.copy(reply, 2)
        const timer = setTimeout(() => socket.destroy(), 1000)
        timer.unref?.()
        socket.once('close', () => clearTimeout(timer))
        try { socket.end(reply) } catch { socket.destroy() }
        return
      }
      if (frame.payload.length > 125) continue
      if (frame.fin === false) continue
      // 仅应答 Ping（RFC6455 §5.5 控制帧载荷上限 125）；Pong（0xA）消费后丢弃，
      // 其余 opcode（含数据帧/分片）跳过
      if (frame.opcode === 0x9) {
        const pong = Buffer.alloc(2 + frame.payload.length)
        pong[0] = 0x8a
        pong[1] = frame.payload.length
        frame.payload.copy(pong, 2)
        try { socket.write(pong) } catch {}
      }
    }
    if (rx.length > 1 << 20) rx = Buffer.alloc(0)
  })
  if (query.get('streamEpoch') === '1' && !socket.destroyed && socket.writable)
    socket.write(encodeWsText(JSON.stringify({ type:'remote/events-epoch', kind, epoch:EVENT_STREAM_EPOCH })))
  for (const raw of collectorReplay[kind].values()) {
    if (socket.destroyed || !socket.writable) break
    try {
      const frame=encodeWsText(raw)
      if(socket.writableLength+frame.length>WS_CLIENT_BUFFER_MAX){socket.destroy();break}
      socket.write(frame)
    } catch { socket.destroy(); break }
  }
  if (query.get('replayReady') === '1' && !socket.destroyed && socket.writable) {
    const latestSeq = eventNextSeq[kind] - 1
    const resume = kind === 'host' ? { epoch: EVENT_STREAM_EPOCH, latestSeq, taskResume: hostTaskResume(query, latestSeq) } : {}
    const ready = encodeWsText(JSON.stringify({ type: 'remote/events-ready', kind, ...resume }))
    if (socket.writableLength + ready.length > WS_CLIENT_BUFFER_MAX) socket.destroy()
    else socket.write(ready)
  }
  stopHeartbeat = startWsClientHeartbeat(socket, () => socket.destroy())
  const release = () => {
    stopHeartbeat()
    collectorClients[kind].delete(socket)
    eventCollectorState[kind].clients = collectorClients[kind].size
    device = device?.mergedInto || device
    if (device?.sockets.delete(socket)) {
      const count = Math.max(0, (device.channelCounts[kind] || 1) - 1)
      device.channelCounts[kind] = count
      device.channels[kind] = count > 0
    }
  }
  socket.once('close', release)
  socket.once('error', () => { try { socket.destroy() } catch {} })
}

function writeUpgradeFailure(socket, statusCode, statusMessage) {
  if (socket.destroyed || !socket.writable) return
  const text = `upstream websocket upgrade failed: ${statusCode} ${statusMessage || ''}`.trim()
  const body = Buffer.from(text + '\n')
  const headers =
    `HTTP/1.1 ${statusCode} ${statusMessage || 'Bad Gateway'}\r\n` +
    'Connection: close\r\n' +
    'Content-Type: text/plain; charset=utf-8\r\n' +
    `Content-Length: ${body.length}\r\n\r\n`
  socket.end(Buffer.concat([Buffer.from(headers), body]))
}

server.on('upgrade', gatewayUpgrade)
const rawUpstreamSockets = new Set()
function gatewayUpgrade(req, socket, head) {
  let url
  try { url = new URL(req.url, 'http://dsh-remote.local') } catch { return socket.destroy() }
  if (!url.pathname.startsWith('/api/')) {
    socket.destroy()
    return
  }
  const ok = authorized(req, url, { consumeTicket: true })
  const channel = url.pathname.includes('events.mux') ? 'mux' : url.pathname.includes('events.host') ? 'host' : null
  const clientId = url.searchParams.get('clientId') || ''
  const deviceExtra = ok && channel ? { channel, clientId } : { failedAuth: !ok, clientId }
  const d = touchDevice(req, deviceExtra)
  if (!ok) {
    authFailures++
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
    try { socket.destroy() } catch {}
    return
  }

  trackWebStream(req, socket)
  if (channel) {
    d.sockets.add(socket)
    acceptCollectorClient(req, socket, head, channel, d)
    return
  }

  if (d) d.sockets.add(socket)
  rawUpstreamSockets.add(socket)
  const release = () => {
    rawUpstreamSockets.delete(socket)
    d.sockets.delete(socket)
    try { socket.destroy() } catch {}
  }
  socket.once('close', release)

  const headers = {}
  const connectionHeaders = String(req.headers.connection || '').toLowerCase().split(',').map(value => value.trim())
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue
    const key = k.toLowerCase()
    if (['host', 'authorization', 'cookie', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'sec-websocket-key',
      'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol',
      'proxy-connection', 'te', 'trailer', 'proxy-authenticate', 'proxy-authorization', 'accept-encoding', 'origin', 'referer',
      'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-user',
      'x-dsh-remote-client'].includes(key)) continue
    // Trust metadata is HTTP-only and gateway-owned; never relay client copies.
    if (key.startsWith(REMOTE_EXTENSION_HEADER_PREFIX)) continue
    if (!connectionHeaders.includes(key)) headers[k] = v
  }
  headers.host = UPSTREAM.host
  Object.assign(headers, dshUpstreamHeaders())
  headers.connection = 'Upgrade'
  headers.upgrade = 'websocket'
  if (req.headers['sec-websocket-key']) headers['sec-websocket-key'] = req.headers['sec-websocket-key']
  if (req.headers['sec-websocket-version']) headers['sec-websocket-version'] = req.headers['sec-websocket-version']
  if (req.headers['sec-websocket-protocol']) headers['sec-websocket-protocol'] = req.headers['sec-websocket-protocol']
  if (req.headers['sec-websocket-extensions']) headers['sec-websocket-extensions'] = req.headers['sec-websocket-extensions']

  let upgraded = false
  let handshakeTimer = null
  const finishHandshake = () => {
    if (handshakeTimer) clearTimeout(handshakeTimer)
    handshakeTimer = null
  }
  const upstreamReq = UPSTREAM_TRANSPORT.request({
    hostname: UPSTREAM_HOSTNAME,
    port: UPSTREAM_PORT,
    method: req.method,
    path: url.pathname + url.search,
    headers
  })
  socket.once('close', () => {
    finishHandshake()
    if (!upgraded) upstreamReq.destroy()
  })

  upstreamReq.on('upgrade', (upRes, upSocket, upHead) => {
    upgraded = true
    finishHandshake()
    if (socket.destroyed) { upSocket.destroy(); return }
    const lines = [`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage}`]
    for (const [k, v] of Object.entries(upRes.headers)) {
      if (Array.isArray(v)) for (const vv of v) lines.push(`${k}: ${vv}`)
      else if (v !== undefined) lines.push(`${k}: ${v}`)
    }
    lines.push('', '')
    socket.write(lines.join('\r\n'))
    if (upHead?.length) upSocket.unshift(upHead)
    if (head?.length) socket.unshift(head)
    socket.setNoDelay(true)
    upSocket.setNoDelay(true)
    upSocket.pipe(socket)
    socket.pipe(upSocket)
    const destroyBoth = () => {
      heartbeatStop()
      upSocket.destroy()
      socket.destroy()
    }
    const close = () => {
      heartbeatStop()
      upSocket.destroy()
      socket.destroy()
    }
    const heartbeatStop = startWsHeartbeat(socket, upSocket, destroyBoth)
    upSocket.on('error', close)
    socket.on('error', close)
    upSocket.on('close', () => { heartbeatStop(); if (!socket.destroyed) socket.end() })
    socket.on('close', () => { heartbeatStop(); if (!upSocket.destroyed) upSocket.end() })
  })

  upstreamReq.on('response', (upRes) => {
    finishHandshake()
    if (upgraded || socket.destroyed) { upRes.resume(); return }
    upRes.resume()
    writeUpgradeFailure(socket, upRes.statusCode || 502, upRes.statusMessage)
    socket.destroy()
  })

  upstreamReq.setTimeout(WS_UPGRADE_TIMEOUT_MS, () => {
    upstreamReq.destroy(new Error('websocket upgrade timeout'))
  })
  handshakeTimer = setTimeout(() => {
    upstreamReq.destroy(new Error('websocket upgrade timeout'))
  }, WS_UPGRADE_TIMEOUT_MS)
  handshakeTimer.unref?.()

  upstreamReq.on('error', (err) => {
    finishHandshake()
    if (!socket.destroyed) {
      writeUpgradeFailure(socket, 502, err?.message || 'Bad Gateway')
      socket.destroy()
    }
  })
  upstreamReq.end()
}

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
})

server.listen(PORT, HOST, () => {
  manualHttps()
  setInterval(() => {
    pruneWebSessions()
    for (const [ip, attempt] of webAttempts) if (attempt.until <= Date.now()) webAttempts.delete(ip)
  }, 15000).unref()
  // No host advertisement without a pairing window. An occupied UDP port
  // must never prevent normal LAN or relay connections.
  if (process.env.DSH_REMOTE_REDISCOVERY !== '0') void lanPairing.enableRoutes().catch(() => {})
  server.once('close', () => lanPairing.shutdown())
  restoreDshControl()
  relayHost.startSaved()
  accountTree.billing.schedule()
  const treeTimer=setInterval(()=>{if(accountTree.data)accountTree.billing.schedule()},10000)
  treeTimer.unref()
  server.once('close',()=>clearInterval(treeTimer))
  void loginAutostart.refresh().catch(() => { console.error('[autostart] refresh failed; reopen login startup settings') })
  watchUpstreamCookie()
  watchDshLaunchFile()
  void discoverUpstream('startup')
  void refreshHealthProbe()
  void dshControlDescription()
    const healthRefresh = setInterval(() => {
      void refreshHealthProbe(true)
      void dshControlDescription(true)
      // A Host still booting can reject the first RPC probe after its HTTP listener opens.
      // Retry discovery even when every mobile client is offline.
      if (upstreamApiFlavor === 'unknown') void detectUpstreamApiFlavor()
    }, 5000)
  healthRefresh.unref?.()
  recordCrash('gateway','startup')
  const crashWatch=setInterval(()=>{void checkDesktopCrash()},5000);crashWatch.unref?.()
  const entryHint = webEntry ? '/<自定义入口>' : '/'
  console.log('DSH Remote 网关 v' + VERSION + ' 已启动')
  console.log('  本机:  http://127.0.0.1:' + PORT + entryHint)
  for (const ip of lanAddresses()) {
    console.log('  手机(同一网络): http://' + ip + ':' + PORT + entryHint)
  }
  console.log('  管理页: http://127.0.0.1:' + PORT + (webEntry ? '/<自定义入口>/admin' : '/admin'))
  if (HOST === '127.0.0.1') {
    console.log('  提示: 监听在 127.0.0.1, 手机请改用 Tailscale serve 或设置 HOST=0.0.0.0')
  }
  console.log('  上游:  ' + UPSTREAM.origin + '  (Ctrl+C 退出)')
  // Reachability and credential updates drive discovery. The timer covers missed
  // notifications and a protocol change on a listener whose URL stayed the same.
  const protocolRecheck = setInterval(() => {
    if (upstreamApiFlavor === 'unknown') void startCompatibleEventCollectors()
    else if (!eventCollectorState.mux.connected || !eventCollectorState.host.connected) void detectUpstreamApiFlavor(true)
  }, UPSTREAM_API_FLAVOR_RECHECK_MS)
  protocolRecheck.unref?.()
  // 启动 8 秒后首查, 之后每 6 小时查一次 GitHub/镜像最新版
  setTimeout(() => checkForUpdates(false), 8000)
  setInterval(() => checkForUpdates(false), UPDATE_INTERVAL_MS)
  // 统计回填: 启动 2 秒后全量扫描一次, 之后每 5 分钟增量扫描(seq 游标保证幂等)
  scanStatsOnce(2000)
  setInterval(() => scanStatsOnce(0), 5 * 60 * 1000)
})

} // gateway worker
