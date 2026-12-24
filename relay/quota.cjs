'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { Duplex } = require('node:stream')
const { fault, SPONSOR_PACK_BYTES } = require('./registry.cjs')
const DAILY_BYTES = 5_000_000_000
const FALLBACK_BYTES = 1_000_000_000
const OFFSET = 8 * 3600000
function dayAt(now) { return new Date(now + OFFSET).toISOString().slice(0, 10) }
function resetAt(now) { return (Math.floor((now + OFFSET) / 86400000) + 1) * 86400000 - OFFSET }

// Reserve before forwarding: a crash may charge at most one unused 64 KiB
// reservation per grant; it cannot restore previously forwarded quota.
class DailyQuota {
  constructor(file, { now = Date.now, limit = DAILY_BYTES, block = 65536 } = {}) {
    this.file = path.resolve(file); this.now = now; this.limit = limit; this.block = block
    this.used = new Map(); this.failed = false
    if (fs.existsSync(this.file)) {
      this.state = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (this.state.version !== 1 || !this.state.accounts || Array.isArray(this.state.accounts)) throw fault('QUOTA_STORAGE_UNAVAILABLE', 503)
      for (const [id, row] of Object.entries(this.state.accounts)) {
        if (!/^[a-f0-9]{16}$/.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || !Number.isSafeInteger(row.reserved) || row.reserved < 0) throw fault('QUOTA_STORAGE_UNAVAILABLE', 503)
      }
    } else { this.state = { version: 1, accounts: {} }; this.save() }
  }
  save() {
    const temp = this.file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
    let fd
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      fd = fs.openSync(temp, 'wx', 0o600)
      fs.writeFileSync(fd, JSON.stringify(this.state) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined
      fs.renameSync(temp, this.file)
      if (process.platform !== 'win32') { const dir = fs.openSync(path.dirname(this.file), 'r'); try { fs.fsyncSync(dir) } finally { fs.closeSync(dir) } }
    } catch { this.failed = true; throw fault('QUOTA_STORAGE_UNAVAILABLE', 503) }
    finally { if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(temp) } catch {} }
  }
  account(id) {
    if (this.failed) throw fault('QUOTA_STORAGE_UNAVAILABLE', 503)
    const day = dayAt(this.now())
    let row = this.state.accounts[id]
    if (!row || row.day !== day) {
      row = this.state.accounts[id] = { day, reserved: 0 }
      this.used.set(id, 0)
    }
    if (!this.used.has(id)) this.used.set(id, row.reserved)
    return row
  }
  view(id) {
    const row = this.account(id), usedBytes = Math.min(this.limit, this.used.get(id))
    return { day: row.day, timezone: 'Asia/Shanghai', limitBytes: this.limit, usedBytes,
      remainingBytes: Math.max(0, this.limit - usedBytes), resetsAt: resetAt(this.now()), exhausted: usedBytes >= this.limit }
  }
  consume(id, bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw fault('INVALID_BYTE_COUNT')
    const row = this.account(id), current = this.used.get(id)
    const next = Math.min(this.limit, current + bytes)
    if (next > row.reserved) {
      row.reserved = Math.min(this.limit, Math.ceil(next / this.block) * this.block)
      this.save()
    }
    this.used.set(id, next)
    return current + bytes <= this.limit
  }
  checkpoint() {
    if (this.failed) return
    for (const id of this.used.keys()) { const row = this.account(id); row.reserved = this.used.get(id) }
    this.save()
  }
}

// Sponsor periods follow the approved service month, never the server's next midnight.
// A new approval renews the same grant with a new periodStartsAt, keeping its host binding.
class MonthlyQuota extends DailyQuota {
  constructor(file, registry, options) {
    super(file, options); this.registry = registry
    this.fallbackUsed = new Map()
    for (const row of Object.values(this.state.accounts)) {
      if (!Number.isSafeInteger(row.period) || row.period < 0 ||
          row.fallbackReserved !== undefined && (!Number.isSafeInteger(row.fallbackReserved) || row.fallbackReserved < 0 || row.fallbackReserved > FALLBACK_BYTES)) {
        throw fault('QUOTA_STORAGE_UNAVAILABLE', 503)
      }
    }
  }
  account(id, grant = this.registry.get(id)) {
    if (this.failed) throw fault('QUOTA_STORAGE_UNAVAILABLE', 503)
    if (grant?.plan !== 'sponsor-basic' || !Number.isSafeInteger(grant.periodStartsAt) || !Number.isSafeInteger(grant.expiresAt)) throw fault('QUOTA_STORAGE_UNAVAILABLE', 503)
    let row = this.state.accounts[id]
    if (!row || row.period !== grant.periodStartsAt) {
      row = this.state.accounts[id] = { day: dayAt(grant.periodStartsAt), period: grant.periodStartsAt, reserved: 0 }
      this.used.set(id, 0)
      this.fallbackUsed.set(id, 0)
    }
    if (!this.used.has(id)) this.used.set(id, row.reserved)
    if (!this.fallbackUsed.has(id)) this.fallbackUsed.set(id, row.fallbackReserved || 0)
    return row
  }
  limitFor(grant) { return this.limit + (grant.packIds?.length || 0) * SPONSOR_PACK_BYTES }
  view(id, grant = this.registry.get(id)) {
    const row = this.account(id, grant), limitBytes = this.limitFor(grant)
    const usedBytes = Math.min(limitBytes, this.used.get(id))
    const packs = grant.packIds || []
    const fallbackUsedBytes = this.fallbackUsed.get(id)
    const remainingBytes = limitBytes - usedBytes
    const basicReserveBytes = packs.length ? 0 : Math.floor(limitBytes / 5)
    return { day: row.day, timezone: 'Asia/Shanghai', limitBytes, usedBytes, remainingBytes, exhausted: !remainingBytes,
      basicReserveBytes, fileRemainingBytes: Math.max(0, remainingBytes - basicReserveBytes),
      period: 'month', startsAt: grant.periodStartsAt, resetsAt: grant.expiresAt,
      fileTransfer: !!packs.length && remainingBytes > 0,
      fallbackLimitBytes: packs.length ? FALLBACK_BYTES : 0, fallbackUsedBytes,
      fallbackRemainingBytes: packs.length ? Math.max(0, FALLBACK_BYTES - fallbackUsedBytes) : 0 }
  }
  consume(id, bytes, fallback = false, grant = this.registry.get(id), fileTraffic = false) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw fault('INVALID_BYTE_COUNT')
    const row = this.account(id, grant), limit = this.limitFor(grant)
    const ceiling = fileTraffic && !grant.packIds?.length ? limit - Math.floor(limit / 5) : limit
    const current = this.used.get(id), spare = Math.max(0, ceiling - current)
    const regular = Math.min(bytes, spare)
    const fallbackLimit = fallback && grant.packIds?.length ? FALLBACK_BYTES : 0
    const usedFallback = this.fallbackUsed.get(id)
    const extra = Math.min(bytes - regular, Math.max(0, fallbackLimit - usedFallback))
    const next = current + regular, nextFallback = usedFallback + extra
    let save = false
    if (next > row.reserved) {
      row.reserved = Math.min(ceiling, Math.ceil(next / this.block) * this.block)
      save = true
    }
    if (nextFallback > (row.fallbackReserved || 0)) {
      row.fallbackReserved = Math.min(fallbackLimit, Math.ceil(nextFallback / this.block) * this.block)
      save = true
    }
    if (save) this.save()
    this.used.set(id, next); this.fallbackUsed.set(id, nextFallback)
    return regular + extra === bytes
  }
  checkpoint() {
    if (this.failed) return
    for (const [id, row] of Object.entries(this.state.accounts)) {
      if (this.used.has(id)) row.reserved = this.used.get(id)
      if (row.fallbackReserved !== undefined) row.fallbackReserved = this.fallbackUsed.get(id) ?? row.fallbackReserved
    }
    this.save()
  }
}

// Socket facade meters HTTP headers/bodies and all WS frames on the cloud side.
// Handshake/control bytes and TLS overhead are excluded, never application data.
function meteredSocket(raw, charge, exhausted, lease) {
  // The stream owns a single chunk in each direction. Do not acknowledge a
  // write or pull another chunk while the shared grant is waiting for credit.
  // Keep chunk boundaries for quota checks; no timer queue of copied data.
  const pace = (size, next) => {
    const started = performance.now()
    const step = () => {
      if (wrapped.destroyed) return
      let grant
      try { grant = lease.request(size) } catch (error) { wrapped.destroy(error); return }
      size -= grant.bytes
      if (size === 0) return next()
      if (performance.now() - started > 30000) return wrapped.destroy(fault('BANDWIDTH_WAIT_TIMEOUT', 503))
      const timer = setTimeout(() => { timers.delete(timer); step() }, Math.max(3, Math.min(50, grant.waitMs)))
      timers.add(timer)
    }
    if (lease && size) step()
    else next()
  }
  const timers = new Set()
  let pulling = false, ended = false, pendingWrite

  let stopping = false
  const stop = error => {
    if (stopping) return
    stopping = true; wrapped.destroy(error); exhausted(error)
  }
  const wrapped = new Duplex({
    read() { if (!pulling) raw.resume() },
    write(chunk, encoding, done) {
      pendingWrite = done
      pace(chunk.length, () => {
        pendingWrite = null
        try {
          if (!charge(chunk.length, 'upstream')) { done(fault('DAILY_QUOTA_EXCEEDED', 429)); stop(fault('DAILY_QUOTA_EXCEEDED', 429)); return }
          raw.write(chunk, encoding, done)
        } catch (error) { done(error); stop(error) }
      })
    },
    final(done) { if (raw.writableEnded || raw.destroyed) done(); else raw.end(done) },
    destroy(error, done) {
      for (const timer of timers) clearTimeout(timer)
      lease?.release()
      raw.destroy()
      pendingWrite?.(error || fault('CHANNEL_CLOSED', 503))
      done(error)
    },
  })
  wrapped.connecting = false
  for (const method of ['setNoDelay', 'setKeepAlive', 'ref', 'unref']) wrapped[method] = (...args) => { raw[method]?.(...args); return wrapped }
  wrapped.setTimeout = (ms, callback) => { raw.setTimeout(ms); if (callback) wrapped.once('timeout', callback); return wrapped }
  raw.on('timeout', () => wrapped.emit('timeout'))
  raw.on('data', chunk => {
    if (lease) { pulling = true; raw.pause() }
    pace(chunk.length, () => {
      try {
        if (!charge(chunk.length, 'downstream')) return stop(fault('DAILY_QUOTA_EXCEEDED', 429))
        pulling = false
        const more = wrapped.push(chunk)
        if (ended) wrapped.push(null)
        else if (!more) raw.pause()
        else if (lease && !wrapped.destroyed) raw.resume()
      } catch (error) { stop(error) }
    })
  })
  raw.once('end', () => { ended = true; if (!pulling) wrapped.push(null) })
  raw.once('error', error => wrapped.destroy(error))
  // A complete upstream can close while a paced download still drains buffered
  // bytes. Preserve its readable tail; abort only an incomplete transport.
  raw.once('close', () => { if (!raw.readableEnded) wrapped.destroy() })
  wrapped.on('error', () => {})
  raw.pause()
  return wrapped
}
module.exports = { DailyQuota, MonthlyQuota, DAILY_BYTES, dayAt, resetAt, meteredSocket }
