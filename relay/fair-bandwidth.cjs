'use strict';

/**
 * relay/fair-bandwidth.cjs
 * ============================================================================
 * Broker scheduling core. Rates are bytes per second. Only enabled by the
 * broker when DSH_RELAY_FAIR_BANDWIDTH=1. No payloads or billing data here.
 * Model
 * -----
 * Capacity is expressed as a single global stream G (default 200 Mbps) and a
 * normal/bulk pool P (default 180 Mbps = global - controlReserveBps).
 *
 *   - Every granted byte is debited from G, so no class can push the total
 *     above the global rate (plus the bounded burst window).
 *   - normal and bulk bytes are additionally debited from P.  P therefore caps
 *     their aggregate long-term rate at 180 Mbps and leaves the 20 Mbps
 *     control reserve in G for control traffic.
 *   - control bytes debit only G.  The control class budget is whatever G rate
 *     is not committed to normal/bulk, so an idle control class does not waste
 *     capacity that active normal/bulk classes can use up to their caps, while
 *     active control always has the 20 Mbps reserve available.
 *   - Each entitlement has exactly one token bucket shared by ALL of its
 *     leases (any priority), refilled at its current fair-share rate and capped
 *     by min(openEntitlement.maxBps, perEntitlementBps, globalBps) times the
 *     burst window.  Releasing a lease, opening a new lease, or re-opening an
 *     already open entitlement id never resets this bucket or usedBytes.
 *     Inside the entitlement, demanding leases are weighted round-robin-style
 *     by per-lease sub-buckets whose refill rates split the entitlement rate
 *     by lease weight (a lone demanding lease gets the whole entitlement
 *     rate; an idle sibling's share is redistributed on the next request).
 *     The entitlement bucket remains the hard aggregate cap, so the sibling
 *     shapers can never lift an entitlement above its peak.
 *   - Fair shares are recomputed with weighted max-min progressive filling
 *     whenever the demanding set changes:
 *       normal: pool budget = normalPoolBps - bulkMinBps when any bulk
 *               entitlement is demanding, else normalPoolBps;
 *       bulk:   gets the rest of the pool after normal allocations, which is
 *               at least bulkMinBps while bulk is demanding and normal demand
 *               fills the pool (bulk can use spare pool capacity when normal
 *               demand is low);
 *       control: gets globalBps - (normal + bulk allocations), shared by
 *               weighted max-min.
 *     A demanding entitlement is one that has requested within demandHoldMs,
 *     or was denied and is still inside its indicated wait (+ demandHoldMs).
 *     Idle or closed entitlements hold no share.  With ten full-demand normal
 *     entitlements the pool gives each ~18 Mbps; with nine or fewer active
 *     normal entitlements each reaches its 20 Mbps cap (the idle reserve is
 *     visible as that headroom over the 18 Mbps even split).
 *   - No queues are kept: request() is a non-blocking token-bucket take that
 *     returns either a grant or {bytes: 0, waitMs, reason}.  "Queued" metrics
 *     in snapshot() only count leases whose most recent request was denied.
 *
 * Grant / wait semantics
 * ----------------------
 * take(lease, maxBytes) / lease.request(maxBytes):
 *   - Returns { bytes, waitMs: 0 } on success.  bytes is the largest whole
 *     number of bytes (1..maxBytes) currently available in every bucket the
 *     request must debit: the entitlement's shared bucket, the global bucket
 *     and, for normal/bulk, the pool bucket.  A request may therefore be
 *     granted partially; call again for the remainder.  No grant can exceed
 *     maxBytes or the burst capacity of any bucket.
 *   - On denial returns { bytes: 0, waitMs, reason }:
 *       reason 'throttled'  - buckets are empty; waitMs (integer ms, >= 1)
 *                             is enough time for at least one byte under the
 *                             current rates (retry with the same or a smaller
 *                             maxBytes);
 *       reason 'wait-limit' - that time exceeds maxWaitMs; waitMs is clamped
 *                             to floor(maxWaitMs) (retry afterwards);
 *       reason 'no-share'   - the entitlement currently has zero allocated
 *                             rate (only possible with e.g. controlReserveBps
 *                             of 0 while normal/bulk fill the global capacity);
 *                             waitMs is floor(maxWaitMs).
 *     The caller advances its own clock and retries; nothing sleeps here.
 *     A denied lease stays counted as demanding through waitMs+demandHoldMs.
 *
 * snapshot(now?) -> plain, detached monitoring object (never contains payloads)
 *   { now, activeEntitlements, activeLeases, openEntitlements, openLeases,
 *     sentBytes, usedBytes,
 *     buckets: { globalTokensBytes, normalPoolTokensBytes,
 *                globalCapacityBytes, normalPoolCapacityBytes },
 *     priorities: { control|normal|bulk: {
 *        activeEntitlements, openEntitlements, activeLeases, openLeases,
 *        queuedLeases, queuedEntitlements, queuedBytes,
 *        sentBytes, allocatedBps, measuredBps } },
 *     byPriority: same object as priorities,
 *     entitlements: [{ id, active, weight, capBps (bytes/s),
 *        capBytesPerSecond, capBitsPerSecond, leases, usedBytes, sentBytes,
 *        allocatedBps, rateBps (bits/s), allocatedBytesPerSecond,
 *        measuredBps (bits/s), measuredBytesPerSecond, tokensBytes,
 *        waitingLeases, queuedBytes,
 *        classAllocatedBps: {control,normal,bulk} (bits/s),
 *        sentByPriority: {control,normal,bulk}, lastDemandAt, demandUntil }],
 *     config: {...effective options...} }
 *   UNITS: option and config values named *Bps are BYTES per second (matching
 *   the suggested defaults 200e6/8 etc.); config also exposes *BitsPerSecond.
 *   Monitoring rate fields named *Bps (allocatedBps, rateBps, measuredBps,
 *   classAllocatedBps) are BITS per second, so an even ten-way split reports
 *   allocatedBps ~= 18e6.  allocatedBps/rateBps are the current fair-share
 *   rates; measuredBps is an EWMA of transmitted bits/s with a 500 ms time
 *   constant (decays while idle).  snapshot(now) lazily advances timers to
 *   now, validates that now is not in the past, and returns fresh objects.
 *
 * Options (all optional; invalid values throw TypeError/RangeError with .code)
 *   globalBps              BYTES/s, default 200e6/8 (25 MB/s = 200 Mbit/s)
 *   perEntitlementBps      BYTES/s, default globalBps * 0.1 (2.5 MB/s = 20 Mbit/s)
 *   controlReserveBps      BYTES/s, default globalBps * 0.1 (20 Mbit/s); must be
 *                          >= 0 and < globalBps; normalPoolBps = global - this
 *   bulkMinBps             BYTES/s, default normalPoolBps * 0.05 (1.125 MB/s =
 *                          9 Mbit/s); must be > 0 and < normalPoolBps; reserving it is
 *                          work-conserving (normal sees the full pool when no
 *                          bulk entitlement is demanding)
 *   burstMs                default 50; token-bucket burst window in ms
 *   demandHoldMs           default 100; how long an entitlement stays
 *                          "demanding" after its last request
 *   maxWaitMs              default 5000, must be >= 1; cap on reported waitMs
 *                          (waitMs is an integer in [1, floor(maxWaitMs)])
 *   maxEntitlements        default 4096; exceeding throws .code ERR_LIMIT
 *   maxLeasesPerEntitlement default 256; exceeding throws .code ERR_LIMIT
 *   maxIdLength            default 128; longer entitlement ids throw .code
 *                          ERR_INVALID_ID
 *   now                    default () => performance.now(); must be monotonic
 *                          and return finite milliseconds
 *
 * Errors: thrown errors carry a stable .code (ERR_INVALID_OPTION,
 * ERR_INVALID_ID, ERR_INVALID_BYTES, ERR_LIMIT, ERR_UNKNOWN_LEASE,
 * ERR_UNKNOWN_ENTITLEMENT, ERR_INVALID_HANDLE, ERR_TIME, ERR_DISPOSED).
 *
 * Trust boundary: per-entitlement limits hold for the lifetime of an
 * entitlement id.  closeEntitlement() ends that lifetime; a later
 * openEntitlement() for the same (or a new) id is a NEW entitlement with a
 * fresh burst bucket and usedBytes starting at zero.  This pure core cannot
 * authenticate callers, so production admission must bind entitlement ids to
 * authenticated principals and rate-limit new admissions; otherwise id churn
 * could reclaim bursts (global and pool bursts remain bounded regardless).
 *
 * API
 *   const sched = createBandwidthScheduler(options?);
 *   const ent   = sched.openEntitlement(id, { maxBps? }); // idempotent
 *   const lease = ent.openLease({ priority?: 'control'|'normal'|'bulk',
 *                                 weight?: 1 });
 *   const r     = lease.request(maxBytes);
 *   const r2    = sched.take(lease, maxBytes);            // same as request
 *   sched.release(lease);                    // or lease.release()
 *   sched.closeEntitlement(id);              // or ent.close()
 *   sched.snapshot(now?);
 *   sched.dispose();
 *   Handles are frozen; entitlement ids are caller-owned strings; lease ids are
 *   auto-generated.  Re-opening an existing & still-open entitlement id returns
 *   the SAME handle and preserves its bucket/usedBytes; only
 *   closeEntitlement() removes it, after which a fresh entitlement may be
 *   opened.  An entitlement's weight is the maximum weight among its open
 *   leases; its hard cap is min(maxBps, perEntitlementBps, globalBps).
 */

const DEFAULT_GLOBAL_BPS = 200e6 / 8;
const DEFAULT_BURST_MS = 50;
const DEFAULT_DEMAND_HOLD_MS = 100;
const DEFAULT_MAX_WAIT_MS = 5000;
const DEFAULT_MAX_ENTITLEMENTS = 4096;
const DEFAULT_MAX_LEASES_PER_ENTITLEMENT = 256;
const DEFAULT_MAX_ID_LENGTH = 128;
const METER_TAU_MS = 500;
const EPS = 1e-6;
const PRIORITIES = ['control', 'normal', 'bulk'];

function codedError(ErrorType, code, message) {
  const err = new ErrorType(message);
  err.code = code;
  return err;
}

function invalidOption(message) {
  return codedError(RangeError, 'ERR_INVALID_OPTION', message);
}

function readPositiveNumber(name, value, fallback) {
  const v = value === undefined ? fallback : value;
  if (typeof v !== 'number') {
    throw codedError(TypeError, 'ERR_INVALID_OPTION', `option ${name} must be a number, got ${typeof v}`);
  }
  if (!Number.isFinite(v) || v <= 0) {
    throw invalidOption(`option ${name} must be a positive finite number, got ${v}`);
  }
  return v;
}

function readNonNegativeNumber(name, value, fallback) {
  const v = value === undefined ? fallback : value;
  if (typeof v !== 'number') {
    throw codedError(TypeError, 'ERR_INVALID_OPTION', `option ${name} must be a number, got ${typeof v}`);
  }
  if (!Number.isFinite(v) || v < 0) {
    throw invalidOption(`option ${name} must be a non-negative finite number, got ${v}`);
  }
  return v;
}

function readPositiveInteger(name, value, fallback) {
  const v = value === undefined ? fallback : value;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) {
    throw invalidOption(`option ${name} must be a positive safe integer, got ${String(v)}`);
  }
  return v;
}

function validateMaxBytes(maxBytes) {
  if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw codedError(RangeError, 'ERR_INVALID_BYTES', `maxBytes must be a positive safe integer, got ${String(maxBytes)}`);
  }
}

function createBandwidthScheduler(rawOptions) {
  if (rawOptions === undefined) rawOptions = {};
  if (rawOptions === null || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
    throw codedError(TypeError, 'ERR_INVALID_OPTION', 'options must be a plain object when provided');
  }
  const options = rawOptions;

  const globalBps = readPositiveNumber('globalBps', options.globalBps, DEFAULT_GLOBAL_BPS);
  const perEntitlementBps = readPositiveNumber('perEntitlementBps', options.perEntitlementBps, globalBps * 0.1);
  const controlReserveBps = readNonNegativeNumber('controlReserveBps', options.controlReserveBps, globalBps * 0.1);
  if (!(controlReserveBps < globalBps)) {
    throw invalidOption(`option controlReserveBps (${controlReserveBps}) must be smaller than globalBps (${globalBps})`);
  }
  const normalPoolBps = globalBps - controlReserveBps;
  const bulkMinBps = readPositiveNumber('bulkMinBps', options.bulkMinBps, normalPoolBps * 0.05);
  if (!(bulkMinBps < normalPoolBps)) {
    throw invalidOption(`option bulkMinBps (${bulkMinBps}) must be smaller than normalPoolBps (${normalPoolBps})`);
  }
  const burstMs = readPositiveNumber('burstMs', options.burstMs, DEFAULT_BURST_MS);
  const demandHoldMs = readPositiveNumber('demandHoldMs', options.demandHoldMs, DEFAULT_DEMAND_HOLD_MS);
  const maxWaitMs = readPositiveNumber('maxWaitMs', options.maxWaitMs, DEFAULT_MAX_WAIT_MS);
  if (maxWaitMs < 1) {
    throw invalidOption(`option maxWaitMs must be at least 1 ms, got ${maxWaitMs}`);
  }
  const maxWaitInt = Math.max(1, Math.floor(maxWaitMs));
  const maxEntitlements = readPositiveInteger('maxEntitlements', options.maxEntitlements, DEFAULT_MAX_ENTITLEMENTS);
  const maxLeasesPerEntitlement = readPositiveInteger('maxLeasesPerEntitlement', options.maxLeasesPerEntitlement, DEFAULT_MAX_LEASES_PER_ENTITLEMENT);
  const maxIdLength = readPositiveInteger('maxIdLength', options.maxIdLength, DEFAULT_MAX_ID_LENGTH);
  let nowFn = options.now === undefined ? () => performance.now() : options.now;
  if (typeof nowFn !== 'function') {
    throw codedError(TypeError, 'ERR_INVALID_OPTION', 'option now must be a function returning milliseconds');
  }

  // Options are bytes/s (see header); internal buckets use bytes/ms.
  const globalRate = globalBps / 1000;
  const poolRate = normalPoolBps / 1000;
  const bulkFloorRate = bulkMinBps / 1000;
  const capBpsNormal = Math.min(perEntitlementBps, globalBps);

  // Burst caps are at least one byte so that even tiny (test) rates can make
  // progress instead of having sub-byte buckets that can never be granted.
  const gCap = Math.max(1, globalRate * burstMs);
  const pCap = Math.max(1, poolRate * burstMs);
  let gTokens = gCap;
  let pTokens = pCap;

  const entitlements = new Map();
  const activeSet = new Set();
  let leaseRecords = new WeakMap();
  let leaseCounter = 0;
  let totalSentBytes = 0;
  let disposed = false;
  let clock = 0;

  const priorityMeters = Object.create(null);
  for (const p of PRIORITIES) {
    priorityMeters[p] = { sentBytes: 0, meterBps: 0, meterAt: 0 };
  }

  function validateId(id) {
    if (typeof id !== 'string') {
      throw codedError(TypeError, 'ERR_INVALID_ID', `entitlement id must be a string, got ${typeof id}`);
    }
    if (id.length === 0) {
      throw codedError(RangeError, 'ERR_INVALID_ID', 'entitlement id must not be empty');
    }
    if (id.length > maxIdLength) {
      throw codedError(RangeError, 'ERR_INVALID_ID', `entitlement id is too long (${id.length} > ${maxIdLength} characters)`);
    }
    return id;
  }

  function readNow() {
    const value = nowFn();
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw codedError(RangeError, 'ERR_TIME', `now() must return a finite number of milliseconds, got ${String(value)}`);
    }
    return value;
  }

  function ensureUsable() {
    if (disposed) throw codedError(Error, 'ERR_DISPOSED', 'bandwidth scheduler has been disposed');
  }

  function checkClock(now) {
    if (typeof now !== 'number' || !Number.isFinite(now)) {
      throw codedError(RangeError, 'ERR_TIME', `time must be a finite number, got ${String(now)}`);
    }
    if (now < clock) {
      if (clock - now <= 1e-6) return clock;
      throw codedError(RangeError, 'ERR_TIME', `clock moved backwards (${now} < ${clock}); now() must be monotonic`);
    }
    return now;
  }

  function meterRefresh(meter, at) {
    if (at > meter.meterAt) {
      meter.meterBps *= Math.exp(-(at - meter.meterAt) / METER_TAU_MS);
      meter.meterAt = at;
    }
    if (!(meter.meterBps > 0)) meter.meterBps = 0;
  }

  function meterAdd(meter, bytes, at) {
    meterRefresh(meter, at);
    meter.meterBps += (bytes * 8000) / METER_TAU_MS;
  }

  function clearWaiting(ent) {
    for (const rec of ent.leases.values()) {
      rec.waiting = false;
      rec.queuedBytes = 0;
      rec.rate = 0;
    }
  }

  // Settle aggregate buckets and every demanding entitlement bucket at `at`.
  // All active entitlement buckets are always settled up to `clock`.
  function advanceTo(at) {
    const dt = at - clock;
    if (!(dt > 0)) return;
    gTokens = Math.min(gCap, gTokens + globalRate * dt);
    pTokens = Math.min(pCap, pTokens + poolRate * dt);
    for (const ent of activeSet) {
      const cap = ent.eCap;
      const next = ent.tokens + ent.rate * dt;
      ent.tokens = next >= cap ? cap : next;
      for (const rec of ent.leases.values()) {
        if (rec.rate > 0) {
          const nextLease = rec.tokens + rec.rate * dt;
          rec.tokens = nextLease >= cap ? cap : nextLease;
        }
      }
    }
    clock = at;
  }

  function deactivateEntitlement(ent) {
    ent.active = false;
    ent.rate = 0;
    ent.alloc.control = 0;
    ent.alloc.normal = 0;
    ent.alloc.bulk = 0;
    activeSet.delete(ent);
    clearWaiting(ent);
  }

  // Weighted max-min progressive filling.  `members` is an array of
  // { ent }; returns an array of byte/ms allocations aligned with members.
  function maxMinShare(members, budget) {
    const n = members.length;
    const alloc = new Array(n).fill(0);
    if (n === 0 || !(budget > 0)) return alloc;
    const order = new Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => {
      const ra = members[a].ent.capBpm / members[a].ent.weight;
      const rb = members[b].ent.capBpm / members[b].ent.weight;
      return ra - rb || a - b;
    });
    let remaining = budget;
    let remainingWeight = 0;
    for (const m of members) remainingWeight += m.ent.weight;
    for (let idx = 0; idx < n; idx++) {
      const m = members[order[idx]];
      if (!(m.ent.weight > 0) || !(remaining > 0) || !(remainingWeight > 0)) {
        alloc[order[idx]] = 0;
        continue;
      }
      const share = (remaining * m.ent.weight) / remainingWeight;
      if (share >= m.ent.capBpm - 1e-9) {
        alloc[order[idx]] = m.ent.capBpm;
        remaining -= m.ent.capBpm;
        remainingWeight -= m.ent.weight;
      } else {
        for (let j = idx; j < n; j++) {
          const mj = members[order[j]];
          alloc[order[j]] = (remaining * mj.ent.weight) / remainingWeight;
        }
        break;
      }
    }
    for (let i = 0; i < n; i++) {
      if (!(alloc[i] > 0)) alloc[i] = 0;
      if (alloc[i] > members[i].ent.capBpm) alloc[i] = members[i].ent.capBpm;
    }
    return alloc;
  }

  // Recompute fair-share rates for the current demanding set.  Must be called
  // with `clock` equal to the time at which active buckets are settled.
  // Split an active entitlement's rate among its demanding leases (those whose
  // demand hold has not elapsed) in proportion to lease weight.
  function redistributeLeaseShares(ent) {
    let totalWeight = 0;
    for (const rec of ent.leases.values()) {
      if (rec.demandUntil > clock) totalWeight += rec.weight;
    }
    for (const rec of ent.leases.values()) {
      if (ent.rate > 0 && rec.demandUntil > clock && totalWeight > 0) {
        rec.rate = (ent.rate * rec.weight) / totalWeight;
      } else {
        rec.rate = 0;
      }
      if (!(rec.rate > 0)) rec.rate = 0;
    }
  }

  function recomputeRates() {
    const normals = [];
    const bulks = [];
    const controls = [];
    for (const ent of activeSet) {
      let hasNormal = false;
      let hasBulk = false;
      let hasControl = false;
      for (const rec of ent.leases.values()) {
        if (rec.priority === 'normal') hasNormal = true;
        else if (rec.priority === 'bulk') hasBulk = true;
        else hasControl = true;
      }
      ent.alloc.control = 0;
      ent.alloc.normal = 0;
      ent.alloc.bulk = 0;
      ent.rate = 0;
      if (hasNormal) normals.push({ ent });
      if (hasBulk) bulks.push({ ent });
      if (hasControl) controls.push({ ent });
    }

    // Normal is served first out of the pool, but when any bulk entitlement is
    // demanding a floor (bulkMinBps) of the pool is kept for bulk.
    const normalBudget = poolRate - (bulks.length > 0 ? bulkFloorRate : 0);
    const normalAlloc = maxMinShare(normals, normalBudget);
    let normalTotal = 0;
    for (let i = 0; i < normals.length; i++) {
      normals[i].ent.alloc.normal = normalAlloc[i];
      normalTotal += normalAlloc[i];
    }

    // Bulk receives the remaining pool budget (at least bulkMinBps when it is
    // demanding and normal allocations are cap/pool limited).
    let bulkTotal = 0;
    if (bulks.length > 0) {
      const bulkAlloc = maxMinShare(bulks, Math.max(0, poolRate - normalTotal));
      for (let i = 0; i < bulks.length; i++) {
        bulks[i].ent.alloc.bulk = bulkAlloc[i];
        bulkTotal += bulkAlloc[i];
      }
    }

    // Control receives all global capacity not committed to the pool classes.
    if (controls.length > 0) {
      const controlBudget = Math.max(0, globalRate - normalTotal - bulkTotal);
      const controlAlloc = maxMinShare(controls, controlBudget);
      for (let i = 0; i < controls.length; i++) {
        controls[i].ent.alloc.control = controlAlloc[i];
      }
    }

    // One shared bucket per entitlement: its total refill is capped at the
    // entitlement peak even if it holds leases of several priorities.
    for (const ent of activeSet) {
      const sum = ent.alloc.control + ent.alloc.normal + ent.alloc.bulk;
      ent.rate = Math.min(ent.capBpm, sum);
      if (!(ent.rate > 0)) ent.rate = 0;
    }
    for (const ent of activeSet) {
      redistributeLeaseShares(ent);
    }
  }

  // Advance to `now`, retiring demanding entitlements whose hold (and any
  // promised wait) has elapsed before now.  Expiry events are processed in
  // chronological order so rates apply over the correct intervals.
  function refreshActive(now) {
    for (;;) {
      let nextExpiry = Infinity;
      for (const ent of activeSet) {
        if (ent.demandUntil < nextExpiry) nextExpiry = ent.demandUntil;
      }
      if (!(nextExpiry < now)) break;
      const at = nextExpiry > clock ? nextExpiry : clock;
      advanceTo(at);
      let changed = false;
      for (const ent of Array.from(activeSet)) {
        if (ent.demandUntil <= at + 1e-9) {
          deactivateEntitlement(ent);
          changed = true;
        }
      }
      if (changed) recomputeRates();
      if (at >= now) break;
    }
    advanceTo(now);
  }

  function activateEntitlement(ent, now) {
    if (!ent.active) {
      ent.active = true;
      activeSet.add(ent);
      ent.lastDemandAt = now;
      ent.demandUntil = now + demandHoldMs;
      recomputeRates();
    } else {
      ent.lastDemandAt = now;
      const until = now + demandHoldMs;
      if (until > ent.demandUntil) ent.demandUntil = until;
    }
  }

  function take(lease, maxBytes) {
    ensureUsable();
    const rec = lease && typeof lease === 'object' ? leaseRecords.get(lease) : undefined;
    if (!rec) {
      throw codedError(Error, 'ERR_UNKNOWN_LEASE', 'unknown or released lease');
    }
    validateMaxBytes(maxBytes);
    const rawNow = readNow();
    const now = checkClock(rawNow);
    refreshActive(now);
    const ent = rec.ent;
    // Mark this lease as demanding (through the hold window) before rates are
    // recomputed, so it is included in its entitlement's redistribution.
    rec.lastDemandAt = now;
    const leaseHoldUntil = now + demandHoldMs;
    if (leaseHoldUntil > rec.demandUntil) rec.demandUntil = leaseHoldUntil;
    activateEntitlement(ent, now);
    redistributeLeaseShares(ent);

    // Largest whole-byte grant currently available from every bucket this
    // priority must debit.
    let available = Math.min(ent.tokens, rec.tokens, gTokens);
    if (rec.priority !== 'control') available = Math.min(available, pTokens);
    if (available > maxBytes) available = maxBytes;
    const grant = available > 0 ? Math.floor(available + EPS) : 0;

    if (grant >= 1 && grant <= maxBytes) {
      // Clamp at zero against floating-point dust.
      ent.tokens = ent.tokens > grant ? ent.tokens - grant : 0;
      rec.tokens = rec.tokens > grant ? rec.tokens - grant : 0;
      gTokens = gTokens > grant ? gTokens - grant : 0;
      if (rec.priority !== 'control') {
        pTokens = pTokens > grant ? pTokens - grant : 0;
      }
      ent.usedBytes += grant;
      ent.sentByPriority[rec.priority] += grant;
      meterAdd(ent, grant, now);
      const pm = priorityMeters[rec.priority];
      pm.sentBytes += grant;
      meterAdd(pm, grant, now);
      totalSentBytes += grant;
      rec.sentBytes += grant;
      rec.grantedCount += 1;
      rec.lastGrantAt = now;
      rec.waiting = false;
      rec.queuedBytes = 0;
      const until = now + demandHoldMs;
      if (until > ent.demandUntil) ent.demandUntil = until;
      return { bytes: grant, waitMs: 0 };
    }

    // Nothing whole-byte is available: find time until at least 1 byte can be
    // granted by every bucket that is short.
    const needE = 1 - ent.tokens;
    const needLease = 1 - rec.tokens;
    const needG = 1 - gTokens;
    const needP = rec.priority === 'control' ? 0 : 1 - pTokens;
    let wait = 0;
    let impossible = false;
    if (needE > EPS) {
      if (!(ent.rate > 0)) impossible = true;
      else wait = Math.max(wait, needE / ent.rate);
    }
    if (needLease > EPS) {
      if (!(rec.rate > 0)) impossible = true;
      else wait = Math.max(wait, needLease / rec.rate);
    }
    if (needG > 0) wait = Math.max(wait, needG / globalRate);
    if (needP > 0) wait = Math.max(wait, needP / poolRate);

    let waitMs;
    let reason;
    if (impossible) {
      waitMs = maxWaitInt;
      reason = 'no-share';
    } else if (!Number.isFinite(wait) || wait > maxWaitMs + 1e-9) {
      waitMs = maxWaitInt;
      reason = 'wait-limit';
    } else {
      waitMs = Math.max(1, Math.ceil(wait - 1e-9));
      if (waitMs > maxWaitInt) {
        waitMs = maxWaitInt;
        reason = 'wait-limit';
      } else {
        reason = 'throttled';
      }
    }

    rec.waiting = true;
    rec.queuedBytes = maxBytes;
    rec.deniedCount += 1;
    const keepUntil = now + waitMs + demandHoldMs;
    if (keepUntil > rec.demandUntil) rec.demandUntil = keepUntil;
    if (keepUntil > ent.demandUntil) ent.demandUntil = keepUntil;
    return { bytes: 0, waitMs, reason };
  }

  function openEntitlement(id, rawEntOptions) {
    ensureUsable();
    validateId(id);
    if (rawEntOptions !== undefined && (rawEntOptions === null || typeof rawEntOptions !== 'object' || Array.isArray(rawEntOptions))) {
      throw codedError(TypeError, 'ERR_INVALID_OPTION', 'openEntitlement options must be a plain object when provided');
    }
    const entOptions = rawEntOptions === undefined ? {} : rawEntOptions;
    let maxBps;
    if (entOptions.maxBps !== undefined) {
      maxBps = readPositiveNumber('maxBps', entOptions.maxBps);
    }

    const existing = entitlements.get(id);
    if (existing) {
      // Idempotent open: never reset tokens, usedBytes or demand state.  An
      // explicit maxBps may only tighten/change the cap.
      if (maxBps !== undefined) {
        const now = checkClock(readNow());
        refreshActive(now);
        existing.capBpm = Math.min(maxBps, capBpsNormal) / 1000;
        existing.eCap = Math.max(1, existing.capBpm * burstMs);
        if (existing.tokens > existing.eCap) existing.tokens = existing.eCap;
        for (const rec of existing.leases.values()) {
          if (rec.tokens > existing.eCap) rec.tokens = existing.eCap;
        }
        recomputeRates();
      }
      return existing.handle;
    }

    if (entitlements.size >= maxEntitlements) {
      throw codedError(RangeError, 'ERR_LIMIT', `entitlement limit reached (${maxEntitlements})`);
    }

    const capBps = Math.min(maxBps === undefined ? capBpsNormal : maxBps, capBpsNormal);
    const capBpm = capBps / 1000;
    const eCap = Math.max(1, capBpm * burstMs);
    const ent = {
      id,
      capBpm,
      eCap,
      tokens: eCap,
      weight: 1,
      leases: new Map(),
      active: false,
      lastDemandAt: -Infinity,
      demandUntil: -Infinity,
      usedBytes: 0,
      sentByPriority: { control: 0, normal: 0, bulk: 0 },
      meterBps: 0,
      meterAt: clock,
      alloc: { control: 0, normal: 0, bulk: 0 },
      rate: 0,
      closed: false,
      handle: null,
    };
    ent.handle = Object.freeze({
      id,
      openLease: (leaseOptions) => openLease(ent, leaseOptions),
      close: () => {
        ensureUsable();
        closeEntRecord(ent);
      },
    });
    entitlements.set(id, ent);
    return ent.handle;
  }

  function openLease(ent, rawLeaseOptions) {
    ensureUsable();
    if (!ent || ent.closed || entitlements.get(ent.id) !== ent) {
      throw codedError(Error, 'ERR_UNKNOWN_ENTITLEMENT', `entitlement is closed or unknown`);
    }
    if (rawLeaseOptions !== undefined && (rawLeaseOptions === null || typeof rawLeaseOptions !== 'object' || Array.isArray(rawLeaseOptions))) {
      throw codedError(TypeError, 'ERR_INVALID_OPTION', 'openLease options must be a plain object when provided');
    }
    const leaseOptions = rawLeaseOptions === undefined ? {} : rawLeaseOptions;
    const priority = leaseOptions.priority === undefined ? 'normal' : leaseOptions.priority;
    if (typeof priority !== 'string' || !PRIORITIES.includes(priority)) {
      throw invalidOption(`invalid priority ${String(priority)}: expected 'control', 'normal' or 'bulk'`);
    }
    const weight = readPositiveNumber('weight', leaseOptions.weight, 1);
    if (ent.leases.size >= maxLeasesPerEntitlement) {
      throw codedError(RangeError, 'ERR_LIMIT', `lease limit reached for entitlement "${ent.id}" (${maxLeasesPerEntitlement})`);
    }
    // Refresh the clock before mutating state so a failing now() cannot leave
    // a half-registered lease behind.
    if (ent.active) {
      const now = checkClock(readNow());
      refreshActive(now);
    }
    leaseCounter += 1;
    const leaseId = `lease-${leaseCounter}`;
    const rec = {
      id: leaseId,
      ent,
      priority,
      weight,
      sentBytes: 0,
      grantedCount: 0,
      deniedCount: 0,
      waiting: false,
      queuedBytes: 0,
      lastGrantAt: null,
      tokens: ent.eCap,
      rate: 0,
      demandUntil: -Infinity,
      lastDemandAt: -Infinity,
      handle: null,
    };
    let handle;
    handle = Object.freeze({
      id: leaseId,
      entitlementId: ent.id,
      priority,
      weight,
      request: (maxBytes) => take(handle, maxBytes),
      release: () => releaseLease(rec),
    });
    rec.handle = handle;
    ent.leases.set(leaseId, rec);
    leaseRecords.set(handle, rec);
    if (ent.leases.size === 1 || weight > ent.weight) ent.weight = weight;
    if (ent.active) {
      recomputeRates();
    }
    return handle;
  }

  function releaseLease(rec) {
    ensureUsable();
    if (!rec || rec.handle === null || leaseRecords.get(rec.handle) !== rec) {
      throw codedError(Error, 'ERR_UNKNOWN_LEASE', 'unknown or already released lease');
    }
    const now = checkClock(readNow());
    refreshActive(now);
    const ent = rec.ent;
    leaseRecords.delete(rec.handle);
    ent.leases.delete(rec.id);
    let maxWeight = 0;
    for (const other of ent.leases.values()) {
      if (other.weight > maxWeight) maxWeight = other.weight;
    }
    ent.weight = maxWeight > 0 ? maxWeight : 1;
    if (ent.leases.size === 0) {
      deactivateEntitlement(ent);
    } else {
      let anyDemanding = false;
      for (const other of ent.leases.values()) {
        if (other.demandUntil > now) {
          anyDemanding = true;
          break;
        }
      }
      if (!anyDemanding) deactivateEntitlement(ent);
    }
    recomputeRates();
  }

  function closeEntRecord(ent) {
    if (!ent || ent.closed) {
      throw codedError(Error, 'ERR_UNKNOWN_ENTITLEMENT', `entitlement "${ent && ent.id}" is already closed or unknown`);
    }
    if (entitlements.get(ent.id) !== ent) {
      throw codedError(Error, 'ERR_UNKNOWN_ENTITLEMENT', `entitlement "${ent.id}" is unknown`);
    }
    const now = checkClock(readNow());
    refreshActive(now);
    for (const rec of ent.leases.values()) {
      leaseRecords.delete(rec.handle);
    }
    ent.leases.clear();
    ent.closed = true;
    deactivateEntitlement(ent);
    entitlements.delete(ent.id);
    recomputeRates();
  }

  function schedulerRelease(lease) {
    ensureUsable();
    const rec = lease && typeof lease === 'object' ? leaseRecords.get(lease) : undefined;
    if (!rec) throw codedError(Error, 'ERR_UNKNOWN_LEASE', 'unknown or already released lease');
    releaseLease(rec);
  }

  function closeEntitlement(id) {
    ensureUsable();
    validateId(id);
    const ent = entitlements.get(id);
    if (!ent) throw codedError(Error, 'ERR_UNKNOWN_ENTITLEMENT', `unknown entitlement "${id}"`);
    closeEntRecord(ent);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const ent of entitlements.values()) {
      ent.closed = true;
      ent.leases.clear();
    }
    entitlements.clear();
    activeSet.clear();
    leaseRecords = new WeakMap();
  }

  function snapshot(explicitNow) {
    ensureUsable();
    let at;
    if (explicitNow === undefined) {
      at = checkClock(readNow());
    } else {
      at = checkClock(explicitNow);
    }
    refreshActive(at);
    for (const p of PRIORITIES) meterRefresh(priorityMeters[p], at);
    for (const ent of entitlements.values()) meterRefresh(ent, at);

    const priorities = Object.create(null);
    for (const p of PRIORITIES) {
      priorities[p] = {
        activeEntitlements: 0,
        openEntitlements: 0,
        activeLeases: 0,
        openLeases: 0,
        queuedLeases: 0,
        queuedEntitlements: 0,
        queuedBytes: 0,
        sentBytes: priorityMeters[p].sentBytes,
        allocatedBps: 0,
        allocatedBitsPerSecond: 0,
        allocatedBytesPerSecond: 0,
        measuredBps: priorityMeters[p].meterBps,
        measuredBytesPerSecond: priorityMeters[p].meterBps / 8,
      };
    }

    let activeLeases = 0;
    let openLeases = 0;
    const list = [];
    for (const ent of entitlements.values()) {
      const leaseCount = { control: 0, normal: 0, bulk: 0 };
      const waitingCount = { control: 0, normal: 0, bulk: 0 };
      const waitingBytes = { control: 0, normal: 0, bulk: 0 };
      let waitingLeases = 0;
      let queuedBytes = 0;
      for (const rec of ent.leases.values()) {
        leaseCount[rec.priority] += 1;
        openLeases += 1;
        if (ent.active) {
          activeLeases += 1;
          if (rec.waiting) {
            waitingCount[rec.priority] += 1;
            waitingBytes[rec.priority] += rec.queuedBytes;
            waitingLeases += 1;
            queuedBytes += rec.queuedBytes;
          }
        }
      }
      for (const p of PRIORITIES) {
        const pr = priorities[p];
        if (leaseCount[p] > 0) {
          pr.openEntitlements += 1;
          pr.openLeases += leaseCount[p];
          if (ent.active) {
            pr.activeEntitlements += 1;
            pr.activeLeases += leaseCount[p];
            pr.allocatedBps += ent.alloc[p] * 8000;
            pr.allocatedBitsPerSecond += ent.alloc[p] * 8000;
            pr.allocatedBytesPerSecond += ent.alloc[p] * 1000;
            pr.queuedLeases += waitingCount[p];
            pr.queuedBytes += waitingBytes[p];
            if (waitingCount[p] > 0) pr.queuedEntitlements += 1;
          }
        }
      }
      const rateBps = ent.rate * 8000;
      const capBytesPerSecond = ent.capBpm * 1000;
      list.push({
        id: ent.id,
        active: ent.active,
        weight: ent.weight,
        capBps: capBytesPerSecond,
        capBytesPerSecond,
        capBitsPerSecond: capBytesPerSecond * 8,
        leases: ent.leases.size,
        usedBytes: ent.usedBytes,
        sentBytes: ent.usedBytes,
        allocatedBps: rateBps,
        rateBps,
        allocatedBitsPerSecond: rateBps,
        allocatedBytesPerSecond: ent.rate * 1000,
        measuredBps: ent.meterBps,
        measuredBytesPerSecond: ent.meterBps / 8,
        tokensBytes: ent.tokens,
        waitingLeases,
        queuedBytes,
        classAllocatedBps: {
          control: ent.alloc.control * 8000,
          normal: ent.alloc.normal * 8000,
          bulk: ent.alloc.bulk * 8000,
        },
        classAllocatedBytesPerSecond: {
          control: ent.alloc.control * 1000,
          normal: ent.alloc.normal * 1000,
          bulk: ent.alloc.bulk * 1000,
        },
        sentByPriority: {
          control: ent.sentByPriority.control,
          normal: ent.sentByPriority.normal,
          bulk: ent.sentByPriority.bulk,
        },
        lastDemandAt: Number.isFinite(ent.lastDemandAt) ? ent.lastDemandAt : null,
        demandUntil: ent.active ? ent.demandUntil : null,
      });
    }

    for (const p of PRIORITIES) {
      const pr = priorities[p];
      if (!(pr.measuredBps > 0)) pr.measuredBps = 0;
      if (!(pr.allocatedBps > 0)) pr.allocatedBps = 0;
      pr.allocatedBitsPerSecond = pr.allocatedBps;
      pr.measuredBytesPerSecond = pr.measuredBps / 8;
    }

    const plainPriorities = {};
    for (const p of PRIORITIES) plainPriorities[p] = priorities[p];

    return {
      now: clock,
      activeEntitlements: activeSet.size,
      activeLeases,
      openEntitlements: entitlements.size,
      openLeases,
      sentBytes: totalSentBytes,
      usedBytes: totalSentBytes,
      buckets: {
        globalTokensBytes: gTokens,
        normalPoolTokensBytes: pTokens,
        globalCapacityBytes: gCap,
        normalPoolCapacityBytes: pCap,
      },
      priorities: plainPriorities,
      byPriority: plainPriorities,
      entitlements: list,
      config: {
        globalBps,
        perEntitlementBps,
        controlReserveBps,
        normalPoolBps,
        bulkMinBps,
        globalBitsPerSecond: globalBps * 8,
        perEntitlementBitsPerSecond: perEntitlementBps * 8,
        controlReserveBitsPerSecond: controlReserveBps * 8,
        normalPoolBitsPerSecond: normalPoolBps * 8,
        bulkMinBitsPerSecond: bulkMinBps * 8,
        burstMs,
        demandHoldMs,
        maxWaitMs,
        maxEntitlements,
        maxLeasesPerEntitlement,
        maxIdLength,
        meterTauMs: METER_TAU_MS,
      },
    };
  }

  // Initialise the clock at creation time (buckets start full).
  clock = readNow();
  for (const p of PRIORITIES) priorityMeters[p].meterAt = clock;

  return {
    openEntitlement,
    take,
    request: take,
    release: schedulerRelease,
    closeEntitlement,
    snapshot,
    dispose,
  };
}

module.exports = { createBandwidthScheduler, DEFAULT_GLOBAL_BPS };
