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
