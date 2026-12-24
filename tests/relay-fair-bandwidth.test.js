'use strict';

// Tests for the experimental relay/fair-bandwidth.cjs scheduling core.
// Pure fake-clock simulation (no timers, sockets, files or external packages).

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBandwidthScheduler, DEFAULT_GLOBAL_BPS } = require('../relay/fair-bandwidth.cjs');

const MBPS = 1e6; // bits per second
const GLOBAL_BYTES_PER_SEC = 200e6 / 8; // 25,000,000 B/s  = 200 Mbit/s
const NORMAL_BYTES_PER_SEC = 180e6 / 8; // 22,500,000 B/s  = 180 Mbit/s
const PER_ENT_BYTES_PER_SEC = 20e6 / 8; //  2,500,000 B/s  =  20 Mbit/s
const BURST_MS = 50;
const G_BURST_BYTES = (GLOBAL_BYTES_PER_SEC * BURST_MS) / 1000; // 1,250,000
const P_BURST_BYTES = (NORMAL_BYTES_PER_SEC * BURST_MS) / 1000; // 1,125,000
const E_BURST_BYTES = (PER_ENT_BYTES_PER_SEC * BURST_MS) / 1000; // 125,000
const G_RATE_PER_MS = GLOBAL_BYTES_PER_SEC / 1000;
const P_RATE_PER_MS = NORMAL_BYTES_PER_SEC / 1000;

function toMbps(bytes, ms) {
  return (bytes * 8) / (ms / 1000) / MBPS;
}

function sum(values) {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function expectCoded(fn, code, pattern) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof Error, 'expected an Error instance');
    assert.equal(err.code, code, `expected code ${code}, got ${String(err.code)} (${err.message})`);
    if (pattern !== undefined) {
      assert.match(err.message, pattern);
    }
    return true;
  });
}

function normalSpecs(n, prefix = 'n') {
  return Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, leases: [{ priority: 'normal' }] }));
}

function prioritySpecs(n, priority, prefix) {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    leases: [{ priority }],
  }));
}

// Open entitlements/leases on a fake clock starting at t = 0.
// specs: [{ id?, maxBps?, leases?: [{ priority?, weight? }] }]
function openRig(specs, options = {}) {
  const clock = { t: 0 };
  const scheduler = createBandwidthScheduler({ now: () => clock.t, ...options });
  const ents = [];
  const groups = [];
  const sent = [];
  specs.forEach((spec, i) => {
    const id = spec.id === undefined ? `e${i}` : spec.id;
    const ent = scheduler.openEntitlement(id, spec.maxBps === undefined ? undefined : { maxBps: spec.maxBps });
    ents.push(ent);
    const leases = (spec.leases || [{}]).map((leaseOptions) => ent.openLease(leaseOptions));
    groups.push(leases);
    sent.push(leases.map(() => 0));
  });
  return { clock, scheduler, ents, groups, sent };
}

// Drive every listed track in round-robin order, advancing the fake clock by
// the scheduler's waitMs whenever a request is denied.  `indices` lets a test
// stop driving some entitlements (idle / released) while others continue.
function drive(rig, endT, { indices, chunk = 65536, onGrant } = {}) {
  const order = indices || rig.groups.map((_, i) => i);
  let guard = 0;
  while (rig.clock.t < endT) {
    if (++guard > 5_000_000) throw new Error('simulation did not converge');
    for (const i of order) {
      const leases = rig.groups[i];
      for (let j = 0; j < leases.length; j++) {
        const result = leases[j].request(chunk);
        if (result.bytes > 0) {
          assert.equal(result.waitMs, 0);
          assert.ok(result.bytes <= chunk, 'grant must not exceed maxBytes');
          rig.sent[i][j] += result.bytes;
          if (onGrant) onGrant(i, j, result, rig.clock.t);
        } else {
          assert.equal(result.bytes, 0);
          assert.ok(Number.isFinite(result.waitMs) && result.waitMs >= 1, `bad waitMs ${result.waitMs}`);
          assert.equal(typeof result.reason, 'string');
          rig.clock.t += result.waitMs;
        }
      }
    }
  }
}

function trackBytes(rig, i) {
  return sum(rig.sent[i]);
}

function trackTotal(rig) {
  return sum(rig.sent.map((leaseSends) => sum(leaseSends)));
}

// ---------------------------------------------------------------------------
// 1. Defaults, lifecycle, snapshot shape
// ---------------------------------------------------------------------------

test('defaults: 200 Mbps global, 20 Mbps peak, 20 Mbps control reserve, ~180 Mbps pool', () => {
  assert.equal(DEFAULT_GLOBAL_BPS, 25_000_000);

  const clock = { t: 0 };
  const scheduler = createBandwidthScheduler({ now: () => clock.t });
  const empty = scheduler.snapshot();
  assert.equal(empty.now, 0);
  assert.equal(empty.activeEntitlements, 0);
  assert.equal(empty.activeLeases, 0);
  assert.equal(empty.openEntitlements, 0);
  assert.equal(empty.openLeases, 0);
  assert.equal(empty.sentBytes, 0);
  assert.equal(empty.config.globalBps, 25_000_000);
  assert.equal(empty.config.perEntitlementBps, 2_500_000);
  assert.equal(empty.config.controlReserveBps, 2_500_000);
  assert.equal(empty.config.normalPoolBps, 22_500_000);
  assert.equal(empty.config.bulkMinBps, 1_125_000);
  assert.equal(empty.config.globalBitsPerSecond, 200e6);
  assert.equal(empty.config.perEntitlementBitsPerSecond, 20e6);
  assert.equal(empty.config.controlReserveBitsPerSecond, 20e6);
  assert.equal(empty.config.normalPoolBitsPerSecond, 180e6);
  assert.equal(empty.config.bulkMinBitsPerSecond, 9e6);
  assert.equal(empty.config.burstMs, 50);
  assert.equal(empty.config.demandHoldMs, 100);
  assert.equal(empty.config.maxWaitMs, 5000);
  assert.equal(empty.config.maxEntitlements, 4096);
  assert.equal(empty.config.maxLeasesPerEntitlement, 256);
  assert.equal(empty.buckets.globalCapacityBytes, G_BURST_BYTES);
  assert.equal(empty.buckets.normalPoolCapacityBytes, P_BURST_BYTES);
  assert.equal(empty.buckets.globalTokensBytes, G_BURST_BYTES);
  assert.equal(empty.buckets.normalPoolTokensBytes, P_BURST_BYTES);

  const ent = scheduler.openEntitlement('alice');
  assert.equal(ent.id, 'alice');
  const lease = ent.openLease();
  assert.equal(lease.entitlementId, 'alice');
  assert.equal(lease.priority, 'normal');
  assert.equal(lease.weight, 1);
  assert.ok(Object.isFrozen(ent) && Object.isFrozen(lease));

  // request() on the lease, scheduler.take() and scheduler.request() are the
  // same operation; 64 KiB fits in the initial entitlement burst.
  assert.deepEqual(lease.request(65536), { bytes: 65536, waitMs: 0 });
  assert.deepEqual(scheduler.take(lease, 4096), { bytes: 4096, waitMs: 0 });
  assert.deepEqual(scheduler.request(lease, 1024), { bytes: 1024, waitMs: 0 });
  let snap = scheduler.snapshot();
  assert.equal(snap.activeEntitlements, 1);
  assert.equal(snap.activeLeases, 1);
  assert.equal(snap.entitlements[0].usedBytes, 65536 + 4096 + 1024);
  assert.equal(snap.entitlements[0].capBps, 2_500_000);
  assert.equal(snap.entitlements[0].capBitsPerSecond, 20e6);

  lease.release();
  snap = scheduler.snapshot();
  assert.equal(snap.activeEntitlements, 0);
  assert.equal(snap.activeLeases, 0);
  assert.equal(snap.openLeases, 0);
  assert.equal(snap.openEntitlements, 1);
  assert.equal(snap.entitlements[0].usedBytes, 65536 + 4096 + 1024);
  assert.equal(snap.entitlements[0].active, false);
  assert.equal(snap.entitlements[0].allocatedBps, 0);

  scheduler.closeEntitlement('alice');
  snap = scheduler.snapshot();
  assert.equal(snap.openEntitlements, 0);
  assert.equal(snap.activeEntitlements, 0);
  assert.equal(snap.sentBytes, 65536 + 4096 + 1024);
  assert.equal(snap.entitlements.length, 0);

  // A reopened id is a fresh entitlement with a fresh bucket and counter.
  const bob = scheduler.openEntitlement('alice');
  assert.notEqual(bob, ent);
  assert.deepEqual(bob.openLease().request(2048), { bytes: 2048, waitMs: 0 });
  snap = scheduler.snapshot();
  assert.equal(snap.entitlements.length, 1);
  assert.equal(snap.entitlements[0].id, 'alice');
  assert.equal(snap.entitlements[0].usedBytes, 2048);
  assert.equal(snap.sentBytes, 65536 + 4096 + 1024 + 2048);
  scheduler.dispose();
  scheduler.dispose(); // idempotent
  expectCoded(() => scheduler.snapshot(), 'ERR_DISPOSED', /disposed/);
  expectCoded(() => scheduler.openEntitlement('x'), 'ERR_DISPOSED', /disposed/);
  expectCoded(() => lease.request(1), 'ERR_DISPOSED', /disposed/);
  expectCoded(() => bob.openLease(), 'ERR_DISPOSED', /disposed/);
});

test('default clock option (performance.now) works without injection', () => {
  const scheduler = createBandwidthScheduler();
  const lease = scheduler.openEntitlement('real-clock').openLease();
  const first = lease.request(1024);
  assert.deepEqual(first, { bytes: 1024, waitMs: 0 });
  assert.equal(scheduler.snapshot().activeEntitlements, 1);
  scheduler.dispose();
});

// ---------------------------------------------------------------------------
// 2. Per-entitlement cap and burst accounting
// ---------------------------------------------------------------------------

test('single entitlement / single lease is capped at 20 Mbps including its burst', () => {
  const rig = openRig(normalSpecs(1, 'solo'));
  let maxGrant = 0;
  drive(rig, 10_000, {
    onGrant: (i, j, r) => {
      if (r.bytes > maxGrant) maxGrant = r.bytes;
    },
  });
  const elapsed = rig.clock.t;
  const bytes = trackBytes(rig, 0);
  const bound = E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (elapsed / 1000);
  assert.ok(bytes <= bound + 1, `sent ${bytes} exceeds entitlement token bound ${bound}`);
  assert.ok(maxGrant <= 65536, `grant ${maxGrant} exceeded maxBytes`);
  const rate = toMbps(bytes, elapsed);
  assert.ok(rate >= 19.8 && rate <= 20.15, `single-lease rate ${rate} Mbps`);
  assert.ok(bytes >= 0.9 * PER_ENT_BYTES_PER_SEC * (elapsed / 1000), 'work-conserving');

  const snap = rig.scheduler.snapshot();
  assert.equal(snap.activeEntitlements, 1);
  assert.equal(snap.activeLeases, 1);
  assert.equal(snap.entitlements[0].usedBytes, bytes);
  assert.equal(snap.priorities.normal.sentBytes, bytes);
  assert.ok(Math.abs(snap.entitlements[0].allocatedBps - 20e6) < 1);
  const measured = snap.entitlements[0].measuredBps;
  assert.ok(measured > 18e6 && measured <= 20.2e6, `measured ${measured}`);
  assert.ok(snap.priorities.normal.measuredBps > 18e6 && snap.priorities.normal.measuredBps <= 20.2e6);
  assert.ok(snap.buckets.globalTokensBytes <= G_BURST_BYTES);
  assert.ok(snap.buckets.normalPoolTokensBytes <= P_BURST_BYTES);
});

test('large requests are partial, bounded by maxBytes and burst caps, and denials report waitMs', () => {
  const rig = openRig(normalSpecs(1, 'big'));
  const lease = rig.groups[0][0];
  assert.deepEqual(lease.request(1), { bytes: 1, waitMs: 0 });
  assert.deepEqual(lease.request(7), { bytes: 7, waitMs: 0 });

  // The entitlement starts with its full burst (125,000 B) and the global /
  // pool buckets are larger, so a 1 GB request is served partially, never more
  // than the entitlement burst, and never above maxBytes.
  const big = lease.request(1_000_000_000);
  assert.deepEqual(big, { bytes: E_BURST_BYTES - 8, waitMs: 0 });
  assert.equal(rig.scheduler.snapshot().entitlements[0].tokensBytes, 0);

  const denied = lease.request(65536);
  assert.equal(denied.bytes, 0);
  assert.equal(denied.reason, 'throttled');
  assert.ok(denied.waitMs >= 1 && denied.waitMs <= 2, `waitMs ${denied.waitMs}`);
  assert.ok(denied.waitMs <= 5000);

  // Small requests are honoured exactly at their own size while tokens last.
  const small = openRig(normalSpecs(1, 'small'));
  const smallLease = small.groups[0][0];
  for (let n = 1; n <= 16; n++) {
    const r = smallLease.request(n);
    assert.equal(r.bytes, n, `request(${n})`);
    assert.equal(r.waitMs, 0);
  }
});

// ---------------------------------------------------------------------------
// 3. Multiple leases on one entitlement
// ---------------------------------------------------------------------------

test('multiple leases share one entitlement bucket: aggregate <= 20 Mbps and siblings both progress', () => {
  // Two normal siblings split the entitlement fairly instead of one starving.
  {
    const rig = openRig([{ id: 'multi', leases: [{}, {}] }]);
    drive(rig, 3_000);
    const elapsed = rig.clock.t;
    const [a, b] = rig.sent[0];
    const total = a + b;
    const bound = E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (elapsed / 1000);
    assert.ok(total <= bound + 2, `aggregate ${total} exceeds ${bound}`);
    const totalRate = toMbps(total, elapsed);
    assert.ok(totalRate >= 19.8 && totalRate <= 20.4, `aggregate rate ${totalRate}`);
    const ra = toMbps(a, elapsed);
    const rb = toMbps(b, elapsed);
    assert.ok(ra >= 9.5 && ra <= 10.7, `lease A rate ${ra}`);
    assert.ok(rb >= 9.5 && rb <= 10.7, `lease B rate ${rb}`);
    assert.ok(Math.abs(ra - rb) <= 0.4, `siblings uneven: ${ra} vs ${rb}`);
    const snap = rig.scheduler.snapshot();
    assert.equal(snap.activeLeases, 2);
    assert.equal(snap.entitlements[0].leases, 2);
    assert.equal(snap.entitlements[0].usedBytes, total);
  }

  // Four leases mixing priorities still share the single 20 Mbps entitlement
  // peak; the entitlement bucket is the hard aggregate cap.
  {
    const rig = openRig([
      {
        id: 'mixed',
        leases: [
          { priority: 'control' },
          { priority: 'normal' },
          { priority: 'bulk' },
          { priority: 'bulk' },
        ],
      },
    ]);
    drive(rig, 6_000);
    const elapsed = rig.clock.t;
    const total = trackBytes(rig, 0);
    const bound = E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (elapsed / 1000);
    assert.ok(total <= bound + 2, `mixed total ${total} exceeds ${bound}`);
    const rate = toMbps(total, elapsed);
    assert.ok(rate >= 19.8 && rate <= 20.25, `mixed aggregate rate ${rate}`);
    for (const part of rig.sent[0]) assert.ok(part > 0, 'every demanding sibling lease gets service');
    const snap = rig.scheduler.snapshot();
    assert.equal(snap.activeLeases, 4);
    assert.equal(snap.entitlements[0].usedBytes, total);
    assert.ok(snap.entitlements[0].allocatedBps <= 20e6 + 1e-6);
    assert.ok(snap.priorities.control.sentBytes > 0);
    assert.ok(snap.priorities.normal.sentBytes > 0);
    assert.ok(snap.priorities.bulk.sentBytes > 0);
    assert.equal(
      snap.priorities.control.sentBytes + snap.priorities.normal.sentBytes + snap.priorities.bulk.sentBytes,
      total,
    );
  }

  // Sibling lease weights split the entitlement rate proportionally.
  {
    const rig = openRig([{ id: 'weighted-siblings', leases: [{ weight: 3 }, { weight: 1 }] }]);
    drive(rig, 8_000);
    const [a, b] = rig.sent[0];
    const ratio = a / b;
    assert.ok(ratio >= 2.8 && ratio <= 3.1, `weighted siblings ratio ${ratio}`);
    const elapsed = rig.clock.t;
    assert.ok(a + b <= E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (elapsed / 1000) + 2);
  }
});

// ---------------------------------------------------------------------------
// 4. Multi-entitlement fairness, idle reclaim, release and reconnect
// ---------------------------------------------------------------------------

test('two and three entitlements each reach their own 20 Mbps peak', () => {
  for (const n of [2, 3]) {
    const rig = openRig(normalSpecs(n, 'n'));
    drive(rig, 10_000);
    const elapsed = rig.clock.t;
    for (let i = 0; i < n; i++) {
      const bytes = trackBytes(rig, i);
      assert.ok(bytes <= E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (elapsed / 1000) + 2);
      const rate = toMbps(bytes, elapsed);
      assert.ok(rate >= 19.8 && rate <= 20.15, `n=${n} entitlement ${i}: ${rate} Mbps`);
    }
    const snap = rig.scheduler.snapshot();
    assert.equal(snap.activeEntitlements, n);
    assert.ok(Math.abs(snap.priorities.normal.allocatedBps - n * 20e6) < 1);
  }
});

test('ten full-demand normal entitlements split the ~180 Mbps pool at about 18 Mbps each', () => {
  const rig = openRig(normalSpecs(10, 'n'));
  drive(rig, 10_000);
  const elapsed = rig.clock.t;
  const rates = Array.from({ length: 10 }, (_, i) => toMbps(trackBytes(rig, i), elapsed));
  for (const [i, rate] of rates.entries()) {
    assert.ok(rate >= 17.5 && rate <= 18.6, `n${i} rate ${rate} Mbps (expected ~18)`);
  }
  const average = sum(rates) / rates.length;
  assert.ok(average >= 17.8 && average <= 18.3, `average rate ${average} Mbps`);
  assert.ok(Math.max(...rates) / Math.min(...rates) <= 1.03, `spread ${rates}`);
  const total = trackTotal(rig);
  assert.ok(total <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2, 'normal-pool token bound');
  assert.ok(total >= P_RATE_PER_MS * elapsed, 'normal pool is fully used');
  assert.ok(total <= G_BURST_BYTES + G_RATE_PER_MS * elapsed + 2, 'global token bound');
  const snap = rig.scheduler.snapshot();
  assert.equal(snap.activeEntitlements, 10);
  for (const ent of snap.entitlements) assert.ok(Math.abs(ent.allocatedBps - 18e6) < 1);
  assert.ok(Math.abs(snap.priorities.normal.allocatedBps - 180e6) < 1);
  assert.equal(snap.priorities.normal.sentBytes, total);
});

test('256 KiB request loop yields the same ~18 Mbps shares through partial grants', () => {
  const rig = openRig(normalSpecs(10, 'n'));
  let maxGrant = 0;
  let grants = 0;
  drive(rig, 8_000, {
    chunk: 262_144,
    onGrant: (i, j, r) => {
      grants += 1;
      if (r.bytes > maxGrant) maxGrant = r.bytes;
    },
  });
  const elapsed = rig.clock.t;
  const rates = Array.from({ length: 10 }, (_, i) => toMbps(trackBytes(rig, i), elapsed));
  for (const rate of rates) assert.ok(rate >= 17.6 && rate <= 18.6, `rate ${rate} Mbps`);
  assert.ok(Math.max(...rates) / Math.min(...rates) <= 1.03, `spread ${rates}`);
  assert.ok(maxGrant <= 262_144 && maxGrant > 65_536, `large chunks allowed, got max grant ${maxGrant}`);
  assert.ok(grants > 100);
  assert.ok(trackTotal(rig) <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2);
});

test('twelve and twenty normal entitlements divide the pool fairly instead of sticking at 18 Mbps', () => {
  for (const [n, low, high] of [
    [12, 14.7, 15.35],
    [20, 8.75, 9.3],
  ]) {
    const rig = openRig(normalSpecs(n, 'n'));
    drive(rig, 10_000);
    const elapsed = rig.clock.t;
    const rates = Array.from({ length: n }, (_, i) => toMbps(trackBytes(rig, i), elapsed));
    for (const rate of rates) assert.ok(rate >= low && rate <= high, `n=${n} rate ${rate} Mbps`);
    assert.ok(Math.max(...rates) / Math.min(...rates) <= 1.05, `n=${n} spread ${rates}`);
    assert.ok(trackTotal(rig) <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2);
    const snap = rig.scheduler.snapshot();
    assert.equal(snap.entitlements.length, n);
    assert.ok(Math.abs(snap.priorities.normal.allocatedBps - 180e6) < 1);
    for (const ent of snap.entitlements) {
      assert.ok(Math.abs(ent.allocatedBps - 180e6 / n) < 1, `n=${n} allocated ${ent.allocatedBps}`);
    }
  }
});

test('idle entitlement gives up its share after the hold window and rejoins when active again', () => {
  const rig = openRig(normalSpecs(10, 'n'));
  drive(rig, 3_000);
  const beforeIdle = rig.sent.map((leaseSends) => sum(leaseSends));
  const t1 = rig.clock.t;

  // Stop calling e0 only; keep the other nine saturated.
  drive(rig, 5_000, { indices: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
  const t2 = rig.clock.t;
  const phaseIdle = rig.sent.map((leaseSends, i) => sum(leaseSends) - beforeIdle[i]);
  assert.equal(phaseIdle[0], 0, 'idle entitlement must not be served');
  for (let i = 1; i < 10; i++) {
    const rate = toMbps(phaseIdle[i], t2 - t1);
    assert.ok(rate >= 19.6 && rate <= 20.4, `peer ${i} after idle reclaim: ${rate} Mbps`);
  }
  const idleSnap = rig.scheduler.snapshot();
  assert.equal(idleSnap.activeEntitlements, 9);
  const idleEnt = idleSnap.entitlements.find((e) => e.id === 'n0');
  assert.equal(idleEnt.active, false);
  assert.equal(idleEnt.allocatedBps, 0);
  assert.equal(idleEnt.usedBytes, beforeIdle[0]);
  assert.ok(Math.abs(idleSnap.priorities.normal.allocatedBps - 180e6) < 1);

  // Resume e0; all ten are demanding again and shares fall back to ~18 Mbps.
  const beforeResume = rig.sent.map((leaseSends) => sum(leaseSends));
  const t3 = rig.clock.t;
  drive(rig, 6_000);
  const t4 = rig.clock.t;
  const phaseResume = rig.sent.map((leaseSends, i) => sum(leaseSends) - beforeResume[i]);
  const e0Rate = toMbps(phaseResume[0], t4 - t3);
  assert.ok(e0Rate >= 17.0 && e0Rate <= 19.6, `resumed e0 rate ${e0Rate} Mbps`);
  for (let i = 1; i < 10; i++) {
    const rate = toMbps(phaseResume[i], t4 - t3);
    assert.ok(rate >= 17.0 && rate <= 19.0, `returning peer ${i} rate ${rate} Mbps`);
  }
  const resumedSnap = rig.scheduler.snapshot();
  assert.equal(resumedSnap.activeEntitlements, 10);
  const resumedEnt = resumedSnap.entitlements.find((e) => e.id === 'n0');
  assert.ok(Math.abs(resumedEnt.allocatedBps - 18e6) < 1);
  assert.equal(resumedEnt.usedBytes, sum(rig.sent[0]));
  assert.ok(resumedEnt.usedBytes > beforeResume[0]);
});

test('idle open entitlements hold no fixed share until they request', () => {
  const rig = openRig(normalSpecs(10, 'n'));
  // Only nine of the ten opened entitlements ever request.
  drive(rig, 3_000, { indices: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
  const elapsed = rig.clock.t;
  for (let i = 0; i < 9; i++) {
    const rate = toMbps(trackBytes(rig, i), elapsed);
    assert.ok(rate >= 19.8 && rate <= 20.5, `active n${i}: ${rate} Mbps (20 Mbps peak, not 18)`);
  }
  assert.equal(trackBytes(rig, 9), 0);
  assert.ok(trackTotal(rig) <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2);
  const snap = rig.scheduler.snapshot();
  assert.equal(snap.activeEntitlements, 9);
  assert.equal(snap.openEntitlements, 10);
  const idle = snap.entitlements.find((e) => e.id === 'n9');
  assert.equal(idle.active, false);
  assert.equal(idle.allocatedBps, 0);
  assert.equal(idle.usedBytes, 0);
});

test('releasing a lease returns capacity immediately; closing an entitlement frees its slot', () => {
  const rig = openRig(normalSpecs(10, 'n'));
  drive(rig, 3_000);
  const usedBefore = rig.sent.map((leaseSends) => sum(leaseSends));
  const t1 = rig.clock.t;

  rig.scheduler.release(rig.groups[0][0]);
  const afterRelease = rig.scheduler.snapshot();
  assert.equal(afterRelease.activeEntitlements, 9);
  assert.equal(afterRelease.activeLeases, 9);
  assert.equal(afterRelease.openLeases, 9);
  assert.equal(afterRelease.openEntitlements, 10);
  const retired = afterRelease.entitlements.find((e) => e.id === 'n0');
  assert.equal(retired.active, false);
  assert.equal(retired.usedBytes, usedBefore[0]);
  assert.equal(retired.allocatedBps, 0);
  assert.equal(retired.leases, 0);

  expectCoded(() => rig.scheduler.take(rig.groups[0][0], 1024), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => rig.scheduler.release(rig.groups[0][0]), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => rig.groups[0][0].release(), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => rig.groups[0][0].request(1024), 'ERR_UNKNOWN_LEASE', /lease/);

  const remaining = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  drive(rig, 5_000, { indices: remaining });
  const t2 = rig.clock.t;
  for (const i of remaining) {
    const phase = sum(rig.sent[i]) - usedBefore[i];
    const rate = toMbps(phase, t2 - t1);
    assert.ok(rate >= 19.6 && rate <= 20.4, `n${i} after release: ${rate} Mbps`);
    assert.ok(sum(rig.sent[i]) <= E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (t2 / 1000) + 2);
  }
  assert.equal(sum(rig.sent[0]), usedBefore[0], 'released entitlement receives nothing more');
  const snap2 = rig.scheduler.snapshot();
  assert.equal(snap2.entitlements.find((e) => e.id === 'n0').usedBytes, usedBefore[0]);
  assert.equal(snap2.priorities.normal.sentBytes, sum(rig.sent.map((arr) => sum(arr))));

  rig.scheduler.closeEntitlement('n0');
  const snap3 = rig.scheduler.snapshot();
  assert.equal(snap3.openEntitlements, 9);
  assert.equal(snap3.entitlements.some((e) => e.id === 'n0'), false);
  assert.equal(snap3.sentBytes, sum(rig.sent.map((arr) => sum(arr))));
  expectCoded(() => rig.scheduler.closeEntitlement('n0'), 'ERR_UNKNOWN_ENTITLEMENT', /entitlement/);
});

test('reconnect / new lease / idempotent reopen never resets the entitlement bucket or used bytes', () => {
  const clock = { t: 0 };
  const scheduler = createBandwidthScheduler({ now: () => clock.t });
  const ent = scheduler.openEntitlement('r');
  const l1 = ent.openLease({ priority: 'normal' });

  // Drain the initial burst exactly.
  const first = l1.request(1_000_000_000);
  assert.deepEqual(first, { bytes: E_BURST_BYTES, waitMs: 0 });
  let snap = scheduler.snapshot();
  assert.equal(snap.entitlements[0].usedBytes, E_BURST_BYTES);
  assert.equal(snap.entitlements[0].tokensBytes, 0);
  assert.equal(snap.buckets.globalCapacityBytes, G_BURST_BYTES);

  // 10 ms later the bucket holds only 10 ms worth of tokens (25,000 B).
  clock.t = 10;
  scheduler.release(l1);
  snap = scheduler.snapshot();
  assert.equal(snap.entitlements[0].active, false);
  assert.equal(snap.entitlements[0].tokensBytes, 25_000);
  assert.equal(snap.entitlements[0].usedBytes, E_BURST_BYTES);

  // Reconnect with a new lease; re-opening the entitlement id is idempotent.
  const l2 = ent.openLease({ priority: 'normal' });
  assert.notEqual(l2, l1);
  const sameEnt = scheduler.openEntitlement('r');
  assert.equal(sameEnt, ent);

  // A reset would hand out a fresh 64 KiB; the preserved bucket yields only
  // the 25,000 tokens that had accumulated.  The request is granted (partial).
  const resumed = l2.request(65536);
  assert.deepEqual(resumed, { bytes: 25_000, waitMs: 0 });
  snap = scheduler.snapshot();
  assert.equal(snap.entitlements[0].tokensBytes, 0);
  assert.equal(snap.entitlements[0].usedBytes, E_BURST_BYTES + 25_000);

  const next = l2.request(65536);
  assert.equal(next.bytes, 0);
  assert.equal(next.reason, 'throttled');
  assert.equal(next.waitMs, 1);

  // Continue on the reconnected lease for ~4 s: cumulative usage stays within
  // the entitlement token bound from the ORIGINAL open, i.e. no burst reset.
  const rig = { clock, groups: [[l2]], sent: [[E_BURST_BYTES + 25_000]] };
  drive(rig, 4_000);
  const total = rig.sent[0][0];
  const elapsed = clock.t; // since the original open at t = 0
  const bound = E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (elapsed / 1000);
  assert.ok(total <= bound + 2, `total ${total} exceeds original-open bound ${bound}`);
  const rate = toMbps(total, elapsed);
  assert.ok(rate >= 19.9 && rate <= 20.3, `reconnected rate ${rate} Mbps`);
  snap = scheduler.snapshot();
  assert.equal(snap.entitlements[0].usedBytes, total);
  assert.equal(snap.activeLeases, 1);
  assert.ok(Math.abs(snap.entitlements[0].allocatedBps - 20e6) < 1);

  // Adding another lease while the first stays open shares the same bucket.
  const l3 = ent.openLease({ priority: 'normal' });
  const before = snap.entitlements[0].usedBytes;
  const extra = l3.request(1024);
  assert.ok(extra.bytes >= 0 && extra.bytes <= 1024);
  snap = scheduler.snapshot();
  assert.equal(snap.entitlements[0].usedBytes, before + extra.bytes);
  assert.equal(snap.entitlements[0].leases, 2);
  scheduler.dispose();
});

// ---------------------------------------------------------------------------
// 5. Priority classes: control reserve, bulk guarantee, work conservation
// ---------------------------------------------------------------------------

test('control is granted immediately and holds ~20 Mbps while normal or bulk traffic saturates the pool', () => {
  for (const kind of ['normal', 'bulk']) {
    const specs = [...prioritySpecs(10, kind, 'p'), { id: 'control', leases: [{ priority: 'control' }] }];
    const rig = openRig(specs);

    // Saturate the normal pool with the ten peer flows only.
    drive(rig, 3_000, { indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] });
    const t1 = rig.clock.t;
    assert.equal(trackBytes(rig, 10), 0, 'idle control flow has sent nothing yet');
    const saturation = toMbps(trackTotal(rig), t1);
    assert.ok(saturation >= 179.0 && saturation <= 183.5, `${kind} saturation ${saturation} Mbps`);

    // Control wakes up: first request gets a full 64 KiB immediately even
    // though the peers have saturated everything they are allowed to use.
    const control = rig.groups[10][0];
    const first = control.request(65536);
    assert.deepEqual(first, { bytes: 65536, waitMs: 0 }, `${kind}: first control grant`);
    rig.sent[10][0] += first.bytes;

    const peersBefore = Array.from({ length: 10 }, (_, i) => trackBytes(rig, i));
    const totalBefore = trackTotal(rig);
    drive(rig, 8_000);
    const t2 = rig.clock.t;
    const phaseMs = t2 - t1;

    const controlPhase = trackBytes(rig, 10) - first.bytes;
    const controlRate = toMbps(controlPhase, phaseMs);
    assert.ok(controlRate >= 19.5 && controlRate <= 20.3, `${kind}: control rate ${controlRate} Mbps`);
    for (let i = 0; i < 10; i++) {
      const peerPhase = trackBytes(rig, i) - peersBefore[i];
      const peerRate = toMbps(peerPhase, phaseMs);
      assert.ok(peerRate >= 17.6 && peerRate <= 18.4, `${kind} peer ${i} rate ${peerRate} Mbps`);
    }
    const phaseTotal = trackTotal(rig) - totalBefore;
    const phaseRate = toMbps(phaseTotal, phaseMs);
    assert.ok(phaseRate >= 199.0 && phaseRate <= 200.6, `${kind}: combined phase rate ${phaseRate} Mbps`);
    assert.ok(trackTotal(rig) <= G_BURST_BYTES + G_RATE_PER_MS * t2 + 2, 'global token bound');

    const snap = rig.scheduler.snapshot();
    const controlEnt = snap.entitlements.find((e) => e.id === 'control');
    assert.ok(Math.abs(controlEnt.allocatedBps - 20e6) < 1);
    assert.ok(Math.abs(snap.priorities.control.allocatedBps - 20e6) < 1);
    assert.ok(Math.abs(snap.priorities[kind].allocatedBps - 180e6) < 1, `${kind} peers hold the 180 Mbps pool`);
    assert.equal(snap.priorities.control.sentBytes, rig.sent[10][0]);
    assert.equal(snap.activeEntitlements, 11);
  }
});

test('the 20 Mbps control reserve is shared fairly among control entitlements when the pool is saturated', () => {
  const rig = openRig([...normalSpecs(10, 'n'), ...prioritySpecs(3, 'control', 'c')]);
  drive(rig, 10_000);
  const elapsed = rig.clock.t;

  for (let i = 0; i < 10; i++) {
    const rate = toMbps(trackBytes(rig, i), elapsed);
    assert.ok(rate >= 17.7 && rate <= 18.5, `normal n${i}: ${rate} Mbps`);
  }
  const controlBytes = [10, 11, 12].map((i) => trackBytes(rig, i));
  const controlRates = controlBytes.map((bytes) => toMbps(bytes, elapsed));
  for (const rate of controlRates) assert.ok(rate >= 6.4 && rate <= 6.95, `control rate ${rate} Mbps`);
  assert.ok(Math.max(...controlRates) / Math.min(...controlRates) <= 1.03, `control spread ${controlRates}`);
  // Control total includes its initial burst (3 x 125,000 B over 10 s ~= 0.3 Mbps).
  const controlTotalRate = toMbps(sum(controlBytes), elapsed);
  assert.ok(controlTotalRate >= 19.8 && controlTotalRate <= 20.6, `control aggregate ${controlTotalRate} Mbps`);

  const snap = rig.scheduler.snapshot();
  assert.ok(Math.abs(snap.priorities.normal.allocatedBps - 180e6) < 1);
  assert.ok(Math.abs(snap.priorities.control.allocatedBps - 20e6) < 1);
  for (const id of ['c0', 'c1', 'c2']) {
    const ent = snap.entitlements.find((e) => e.id === id);
    assert.ok(Math.abs(ent.allocatedBps - 20e6 / 3) < 0.01, `${id} allocation ${ent.allocatedBps}`);
  }
  assert.ok(trackTotal(rig) <= G_BURST_BYTES + G_RATE_PER_MS * elapsed + 2);
});

test('bulk keeps a guaranteed floor under normal saturation and is never starved', () => {
  // Ten normal flows + one bulk flow over 10 s.
  {
    const rig = openRig([...normalSpecs(10, 'n'), { id: 'bulk', leases: [{ priority: 'bulk' }] }]);
    drive(rig, 10_000);
    const elapsed = rig.clock.t;
    for (let i = 0; i < 10; i++) {
      const rate = toMbps(trackBytes(rig, i), elapsed);
      assert.ok(rate >= 16.8 && rate <= 17.4, `normal n${i}: ${rate} Mbps`);
    }
    const bulkRate = toMbps(trackBytes(rig, 10), elapsed);
    assert.ok(bulkRate >= 8.8 && bulkRate <= 9.35, `bulk floor rate ${bulkRate} Mbps (expected ~9)`);
    assert.ok(trackBytes(rig, 10) > 0);
    const total = trackTotal(rig);
    assert.ok(total <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2, 'pool bound with bulk');
    assert.ok(total >= P_RATE_PER_MS * elapsed, 'pool fully used with bulk');
    const snap = rig.scheduler.snapshot();
    assert.ok(Math.abs(snap.priorities.normal.allocatedBps - 171e6) < 1);
    assert.ok(Math.abs(snap.priorities.bulk.allocatedBps - 9e6) < 1);
    const bulkEnt = snap.entitlements.find((e) => e.id === 'bulk');
    assert.ok(Math.abs(bulkEnt.allocatedBps - 9e6) < 1);
  }

  // Ten normal flows + three bulk flows: the 9 Mbps floor is shared, all bulk
  // flows make progress and the pool total stays at 180 Mbps.
  {
    const rig = openRig([...normalSpecs(10, 'n'), ...prioritySpecs(3, 'bulk', 'b')]);
    drive(rig, 10_000);
    const elapsed = rig.clock.t;
    for (let i = 0; i < 10; i++) {
      const rate = toMbps(trackBytes(rig, i), elapsed);
      assert.ok(rate >= 16.8 && rate <= 17.4, `normal n${i}: ${rate} Mbps`);
    }
    const bulkBytes = [10, 11, 12].map((i) => trackBytes(rig, i));
    for (const bytes of bulkBytes) {
      assert.ok(bytes > 0, 'bulk flow must make progress');
      const rate = toMbps(bytes, elapsed);
      assert.ok(rate >= 2.8 && rate <= 3.35, `bulk flow rate ${rate} Mbps`);
    }
    const bulkTotalRate = toMbps(sum(bulkBytes), elapsed);
    assert.ok(bulkTotalRate >= 8.8 && bulkTotalRate <= 9.35, `bulk aggregate ${bulkTotalRate} Mbps`);
    assert.ok(trackTotal(rig) <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2);
    const snap = rig.scheduler.snapshot();
    assert.ok(Math.abs(snap.priorities.normal.allocatedBps - 171e6) < 1);
    assert.ok(Math.abs(snap.priorities.bulk.allocatedBps - 9e6) < 1);
  }
});

test('normal + bulk + control together fill 200 Mbps: 171 + 9 + 20 allocation with burst headroom', () => {
  const rig = openRig([
    ...normalSpecs(10, 'n'),
    { id: 'bulk', leases: [{ priority: 'bulk' }] },
    { id: 'control', leases: [{ priority: 'control' }] },
  ]);
  drive(rig, 8_000);
  const elapsed = rig.clock.t;
  let normalTotal = 0;
  for (let i = 0; i < 10; i++) {
    const rate = toMbps(trackBytes(rig, i), elapsed);
    assert.ok(rate >= 16.9 && rate <= 17.45, `normal n${i}: ${rate} Mbps`);
    normalTotal += trackBytes(rig, i);
  }
  const bulkBytes = trackBytes(rig, 10);
  const controlBytes = trackBytes(rig, 11);
  const bulkRate = toMbps(bulkBytes, elapsed);
  const controlRate = toMbps(controlBytes, elapsed);
  assert.ok(bulkRate >= 8.8 && bulkRate <= 9.4, `bulk rate ${bulkRate} Mbps`);
  assert.ok(controlRate >= 19.7 && controlRate <= 20.4, `control rate ${controlRate} Mbps`);
  const total = normalTotal + bulkBytes + controlBytes;
  assert.ok(total <= G_BURST_BYTES + G_RATE_PER_MS * elapsed + 2, 'global token bound');
  assert.ok(normalTotal + bulkBytes <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2, 'pool token bound');
  const totalRate = toMbps(total, elapsed);
  assert.ok(totalRate >= 199.5 && totalRate <= 201.6, `combined rate ${totalRate} Mbps`);
  const snap = rig.scheduler.snapshot();
  assert.ok(Math.abs(snap.priorities.normal.allocatedBps - 171e6) < 1);
  assert.ok(Math.abs(snap.priorities.bulk.allocatedBps - 9e6) < 1);
  assert.ok(Math.abs(snap.priorities.control.allocatedBps - 20e6) < 1);
  assert.equal(snap.sentBytes, total);
});

test('bulk uses spare normal-pool capacity when normal demand is low (work-conserving)', () => {
  // One normal + one bulk: both reach the 20 Mbps entitlement peak.
  {
    const rig = openRig([{ id: 'normal', leases: [{ priority: 'normal' }] }, { id: 'bulk', leases: [{ priority: 'bulk' }] }]);
    drive(rig, 8_000);
    const elapsed = rig.clock.t;
    for (const [i, name] of ['normal', 'bulk'].entries()) {
      const rate = toMbps(trackBytes(rig, i), elapsed);
      assert.ok(rate >= 19.9 && rate <= 20.4, `${name}: ${rate} Mbps`);
    }
  }

  // Eight normal flows cap out at 20 Mbps each (160 Mbps); bulk takes the
  // remaining 20 Mbps of pool capacity instead of being pinned at 9 Mbps.
  {
    const rig = openRig([...normalSpecs(8, 'n'), { id: 'bulk', leases: [{ priority: 'bulk' }] }]);
    drive(rig, 8_000);
    const elapsed = rig.clock.t;
    for (let i = 0; i < 8; i++) {
      const rate = toMbps(trackBytes(rig, i), elapsed);
      assert.ok(rate >= 19.9 && rate <= 20.4, `normal n${i}: ${rate} Mbps`);
    }
    const bulkRate = toMbps(trackBytes(rig, 8), elapsed);
    assert.ok(bulkRate >= 19.5 && bulkRate <= 20.4, `bulk spare capacity rate ${bulkRate} Mbps`);
    const total = trackTotal(rig);
    assert.ok(total <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2);
    assert.ok(total >= P_RATE_PER_MS * elapsed, 'pool fully used');
    const snap = rig.scheduler.snapshot();
    assert.ok(Math.abs(snap.entitlements.find((e) => e.id === 'bulk').allocatedBps - 20e6) < 1);
  }

  // A single bulk flow alone reaches its 20 Mbps peak.
  {
    const rig = openRig([{ id: 'bulk', leases: [{ priority: 'bulk' }] }]);
    drive(rig, 5_000);
    const rate = toMbps(trackBytes(rig, 0), rig.clock.t);
    assert.ok(rate >= 19.9 && rate <= 20.45, `bulk alone: ${rate} Mbps`);
  }
});

// ---------------------------------------------------------------------------
// 6. Weights, per-entitlement maxBps
// ---------------------------------------------------------------------------

test('weighted max-min shares the pool proportionally (3:1 and 2:1:1)', () => {
  // Scaled byte/s rates: 800,000 B/s global, 80,000 B/s control reserve,
  // 720,000 B/s pool, 100 ms burst.
  const options = { globalBps: 800_000, perEntitlementBps: 800_000, controlReserveBps: 80_000, burstMs: 100 };

  {
    const rig = openRig(
      [
        { id: 'a', leases: [{ priority: 'normal', weight: 3 }] },
        { id: 'b', leases: [{ priority: 'normal', weight: 1 }] },
      ],
      options,
    );
    drive(rig, 10_000, { chunk: 4096 });
    const a = trackBytes(rig, 0);
    const b = trackBytes(rig, 1);
    const ratio = a / b;
    assert.ok(ratio >= 2.9 && ratio <= 3.1, `3:1 ratio ${ratio}`);
    const snap = rig.scheduler.snapshot();
    assert.ok(Math.abs(snap.entitlements[0].allocatedBytesPerSecond - 540_000) < 1e-6);
    assert.ok(Math.abs(snap.entitlements[1].allocatedBytesPerSecond - 180_000) < 1e-6);
    assert.ok(Math.abs(snap.entitlements[0].allocatedBps - 4_320_000) < 1e-6);
    assert.ok(Math.abs(snap.entitlements[1].allocatedBps - 1_440_000) < 1e-6);
    const clockMs = rig.clock.t;
    assert.ok(a + b <= 72_000 + 720 * clockMs + 2, 'pool token bound');
  }

  {
    const rig = openRig(
      [
        { id: 'a', leases: [{ weight: 2 }] },
        { id: 'b', leases: [{ weight: 1 }] },
        { id: 'c', leases: [{ weight: 1 }] },
      ],
      options,
    );
    drive(rig, 15_000, { chunk: 4096 });
    const [a, b, c] = [trackBytes(rig, 0), trackBytes(rig, 1), trackBytes(rig, 2)];
    const ratioA = a / c;
    const ratioB = b / c;
    assert.ok(ratioA >= 1.82 && ratioA <= 2.12, `2:1:1 weight ratio ${ratioA}`);
    assert.ok(ratioB >= 0.9 && ratioB <= 1.1, `weight-1 sibling ratio ${ratioB}`);
    const snap = rig.scheduler.snapshot();
    for (const [i, expected] of [
      [0, 360_000],
      [1, 180_000],
      [2, 180_000],
    ]) {
      assert.ok(Math.abs(snap.entitlements[i].allocatedBytesPerSecond - expected) < 1e-6, `ent ${i}`);
    }
  }
});

test('per-entitlement maxBps lowers the cap; values above perEntitlementBps are clamped; reopen keeps state', () => {
  const rig = openRig([
    { id: 'low', maxBps: 5e6 / 8, leases: [{ priority: 'normal' }] },
    { id: 'high', leases: [{ priority: 'normal' }] },
    { id: 'clamped', maxBps: 100e6 / 8, leases: [{ priority: 'normal' }] },
  ]);
  drive(rig, 8_000);
  const elapsed = rig.clock.t;

  const lowBytes = trackBytes(rig, 0);
  const lowRate = toMbps(lowBytes, elapsed);
  assert.ok(lowRate >= 4.95 && lowRate <= 5.25, `low rate ${lowRate} Mbps`);
  assert.ok(lowBytes <= 31_250 + 625_000 * (elapsed / 1000) + 2, 'low entitlement token bound');
  for (const i of [1, 2]) {
    const rate = toMbps(trackBytes(rig, i), elapsed);
    assert.ok(rate >= 19.8 && rate <= 20.5, `ent ${i} rate ${rate} Mbps`);
  }

  let snap = rig.scheduler.snapshot();
  let low = snap.entitlements.find((e) => e.id === 'low');
  assert.equal(low.capBps, 625_000);
  assert.equal(low.capBitsPerSecond, 5e6);
  assert.ok(Math.abs(low.allocatedBps - 5e6) < 1);
  const clamped = snap.entitlements.find((e) => e.id === 'clamped');
  assert.equal(clamped.capBps, 2_500_000, 'maxBps above the entitlement peak is clamped');
  assert.equal(clamped.capBitsPerSecond, 20e6);
  assert.equal(clamped.capBytesPerSecond, 2_500_000);

  // Re-opening an existing id with a new maxBps returns the same handle and
  // preserves usage while updating the cap (5 Mbps -> 10 Mbps).
  const beforeUpdate = lowBytes;
  const same = rig.scheduler.openEntitlement('low', { maxBps: 10e6 / 8 });
  assert.equal(same, rig.ents[0]);
  snap = rig.scheduler.snapshot();
  low = snap.entitlements.find((e) => e.id === 'low');
  assert.equal(low.usedBytes, beforeUpdate);
  assert.equal(low.capBps, 1_250_000);
  assert.ok(Math.abs(low.allocatedBps - 10e6) < 1, `updated allocation ${low.allocatedBps}`);
  assert.equal(snap.openEntitlements, 3);
  assert.equal(snap.entitlements.find((e) => e.id === 'low').leases, 1);

  // New rate takes effect from now on.
  const t1 = rig.clock.t;
  const base = sum(rig.sent[0]);
  drive(rig, 10_000);
  const t2 = rig.clock.t;
  const phaseRate = toMbps(sum(rig.sent[0]) - base, t2 - t1);
  assert.ok(phaseRate >= 9.7 && phaseRate <= 10.4, `updated low phase rate ${phaseRate} Mbps`);
  assert.ok(sum(rig.sent[0]) <= 31_250 + 625_000 * (t1 / 1000) + 1_250_000 * ((t2 - t1) / 1000) + 4);
});

// ---------------------------------------------------------------------------
// 7. Invalid inputs, limits, explicit wait/no-share rejections
// ---------------------------------------------------------------------------

test('invalid options, ids, priorities, weights and maxBytes fail fast with coded errors', () => {
  const zeroClock = { t: 0 };
  const base = { now: () => zeroClock.t };

  for (const bad of [null, [], 'x', 5, true]) {
    expectCoded(() => createBandwidthScheduler(bad), 'ERR_INVALID_OPTION');
  }
  for (const v of [0, -1, NaN, Infinity, -Infinity, '200e6', null]) {
    expectCoded(() => createBandwidthScheduler({ ...base, globalBps: v }), 'ERR_INVALID_OPTION', /globalBps/);
  }
  for (const v of [0, -1, NaN, Infinity, -Infinity, '2.5e6', null]) {
    expectCoded(() => createBandwidthScheduler({ ...base, perEntitlementBps: v }), 'ERR_INVALID_OPTION', /perEntitlementBps/);
  }
  for (const v of [-1, -0.001, NaN, Infinity, -Infinity, '2e6', null, 25_000_000, 30_000_000]) {
    expectCoded(() => createBandwidthScheduler({ ...base, controlReserveBps: v }), 'ERR_INVALID_OPTION', /controlReserveBps/);
  }
  for (const v of [0, -1, NaN, Infinity, '9e5', 22_500_000, 30_000_000]) {
    expectCoded(() => createBandwidthScheduler({ ...base, bulkMinBps: v }), 'ERR_INVALID_OPTION', /bulkMinBps/);
  }
  for (const v of [0, -1, NaN, Infinity, '50']) {
    expectCoded(() => createBandwidthScheduler({ ...base, burstMs: v }), 'ERR_INVALID_OPTION', /burstMs/);
    expectCoded(() => createBandwidthScheduler({ ...base, demandHoldMs: v }), 'ERR_INVALID_OPTION', /demandHoldMs/);
    expectCoded(() => createBandwidthScheduler({ ...base, maxWaitMs: v }), 'ERR_INVALID_OPTION', /maxWaitMs/);
  }
  expectCoded(() => createBandwidthScheduler({ ...base, maxWaitMs: 0.5 }), 'ERR_INVALID_OPTION', /maxWaitMs/);
  for (const v of [0, -1, 1.5, NaN, Infinity, '10']) {
    expectCoded(() => createBandwidthScheduler({ ...base, maxEntitlements: v }), 'ERR_INVALID_OPTION', /maxEntitlements/);
    expectCoded(() => createBandwidthScheduler({ ...base, maxLeasesPerEntitlement: v }), 'ERR_INVALID_OPTION', /maxLeasesPerEntitlement/);
    expectCoded(() => createBandwidthScheduler({ ...base, maxIdLength: v }), 'ERR_INVALID_OPTION', /maxIdLength/);
  }
  for (const v of [null, 123, 'clock', {}]) {
    expectCoded(() => createBandwidthScheduler({ now: v }), 'ERR_INVALID_OPTION', /now/);
  }
  for (const v of [NaN, Infinity, '0', undefined]) {
    expectCoded(() => createBandwidthScheduler({ now: () => v }), 'ERR_TIME', /finite/);
  }

  const scheduler = createBandwidthScheduler({ now: () => zeroClock.t });

  // Entitlement ids: non-empty strings within maxIdLength.
  for (const badId of [undefined, null, 5, {}, ['a']]) {
    expectCoded(() => scheduler.openEntitlement(badId), 'ERR_INVALID_ID', /string/);
  }
  expectCoded(() => scheduler.openEntitlement(''), 'ERR_INVALID_ID', /empty/);
  expectCoded(() => scheduler.openEntitlement('x'.repeat(129)), 'ERR_INVALID_ID', /too long/);
  const maxLen = scheduler.openEntitlement('x'.repeat(128));
  assert.equal(maxLen.id, 'x'.repeat(128));
  maxLen.close();
  const shortIds = createBandwidthScheduler({ now: () => zeroClock.t, maxIdLength: 4 });
  assert.equal(shortIds.openEntitlement('abcd').id, 'abcd');
  expectCoded(() => shortIds.openEntitlement('abcde'), 'ERR_INVALID_ID', /too long/);
  shortIds.dispose();

  // Entitlement options.
  for (const badOpts of [null, [], 5, 'x']) {
    expectCoded(() => scheduler.openEntitlement('opts-test', badOpts), 'ERR_INVALID_OPTION', /options/);
  }
  for (const v of [0, -1, NaN, Infinity, '10', null]) {
    expectCoded(() => scheduler.openEntitlement('bpm-test', { maxBps: v }), 'ERR_INVALID_OPTION', /maxBps/);
  }

  // Lease options.
  const ent = scheduler.openEntitlement('ok');
  for (const badOpts of [null, [], 5, 'x']) {
    expectCoded(() => ent.openLease(badOpts), 'ERR_INVALID_OPTION', /options/);
  }
  for (const priority of ['urgent', '', 'CONTROL', null, 1, 'low']) {
    expectCoded(() => ent.openLease({ priority }), 'ERR_INVALID_OPTION', /priority/);
  }
  for (const weight of [0, -1, NaN, Infinity, '2', null]) {
    expectCoded(() => ent.openLease({ weight }), 'ERR_INVALID_OPTION', /weight/);
  }
  const lease = ent.openLease();
  assert.equal(scheduler.snapshot().openLeases, 1, 'rejected leases must not be registered');

  // maxBytes.
  for (const badBytes of [0, -1, 1.5, NaN, Infinity, -Infinity, '65536', null, undefined, 2 ** 53]) {
    expectCoded(() => lease.request(badBytes), 'ERR_INVALID_BYTES', /maxBytes/);
    expectCoded(() => scheduler.take(lease, badBytes), 'ERR_INVALID_BYTES', /maxBytes/);
  }

  // Unknown / foreign leases.
  expectCoded(() => scheduler.take({}, 1), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => scheduler.take(null, 1), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => scheduler.release({}), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => scheduler.release(null), 'ERR_UNKNOWN_LEASE', /lease/);
  const other = createBandwidthScheduler({ now: () => 0 });
  const foreign = other.openEntitlement('foreign').openLease();
  expectCoded(() => scheduler.take(foreign, 1), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => scheduler.release(foreign), 'ERR_UNKNOWN_LEASE', /lease/);
  other.dispose();

  // The rejected calls above left the valid lease fully intact.
  assert.deepEqual(lease.request(1024), { bytes: 1024, waitMs: 0 });

  // Double release, release then request, and closed-entitlement handles.
  scheduler.release(lease);
  expectCoded(() => scheduler.release(lease), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => lease.release(), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => lease.request(1), 'ERR_UNKNOWN_LEASE', /lease/);
  const again = ent.openLease();
  assert.ok(again.request(1).bytes >= 1);
  scheduler.closeEntitlement('ok');
  expectCoded(() => ent.openLease(), 'ERR_UNKNOWN_ENTITLEMENT', /closed|unknown/);
  expectCoded(() => again.request(1), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => ent.close(), 'ERR_UNKNOWN_ENTITLEMENT', /closed|unknown/);
  expectCoded(() => scheduler.closeEntitlement('ok'), 'ERR_UNKNOWN_ENTITLEMENT', /unknown entitlement/);
  expectCoded(() => scheduler.closeEntitlement('never-opened'), 'ERR_UNKNOWN_ENTITLEMENT', /unknown entitlement/);
  expectCoded(() => scheduler.closeEntitlement(''), 'ERR_INVALID_ID', /empty/);

  // Clock checks.
  const rig = openRig(normalSpecs(1, 'clk'));
  const clkLease = rig.groups[0][0];
  clockJump(rig, 100);
  assert.deepEqual(clkLease.request(1024), { bytes: 1024, waitMs: 0 });
  clockJump(rig, 99);
  expectCoded(() => clkLease.request(1), 'ERR_TIME', /backwards|monotonic/);
  expectCoded(() => rig.scheduler.snapshot(99), 'ERR_TIME', /backwards|monotonic/);
  expectCoded(() => rig.scheduler.snapshot(NaN), 'ERR_TIME', /finite/);
  expectCoded(() => rig.scheduler.snapshot(Infinity), 'ERR_TIME', /finite/);
  clockJump(rig, NaN);
  expectCoded(() => clkLease.request(1), 'ERR_TIME', /finite/);
  clockJump(rig, 200);
  assert.ok(clkLease.request(1024).bytes > 0);
  assert.equal(rig.scheduler.snapshot(200).now, 200);
  // A failing clock must not half-register leases or release state.
  const leaseCountBefore = rig.scheduler.snapshot(200).openLeases;
  clockJump(rig, NaN);
  expectCoded(() => rig.ents[0].openLease(), 'ERR_TIME', /finite/);
  expectCoded(() => rig.scheduler.release(clkLease), 'ERR_TIME', /finite/);
  clockJump(rig, 200);
  assert.equal(rig.scheduler.snapshot(200).openLeases, leaseCountBefore);
  assert.ok(clkLease.request(1024).bytes > 0, 'lease still usable after failed clock reads');
  scheduler.dispose();
});

function clockJump(rig, value) {
  rig.clock.t = value;
}

test('entitlement and lease limits reject new admissions and free capacity on release/close', () => {
  const clock = { t: 0 };
  const scheduler = createBandwidthScheduler({ now: () => clock.t, maxEntitlements: 2, maxLeasesPerEntitlement: 2 });
  const a = scheduler.openEntitlement('a');
  const b = scheduler.openEntitlement('b');
  expectCoded(() => scheduler.openEntitlement('c'), 'ERR_LIMIT', /entitlement limit/);
  assert.equal(scheduler.snapshot().openEntitlements, 2);

  a.close();
  const c = scheduler.openEntitlement('c');
  assert.equal(scheduler.snapshot().openEntitlements, 2);
  const c1 = c.openLease();
  const c2 = c.openLease({ priority: 'bulk' });
  expectCoded(() => c.openLease(), 'ERR_LIMIT', /lease limit/);
  assert.equal(scheduler.snapshot().openLeases, 2);
  assert.equal(scheduler.snapshot().entitlements.find((e) => e.id === 'c').leases, 2, 'no ghost leases');

  c1.release();
  const c3 = c.openLease({ priority: 'control' });
  assert.equal(scheduler.snapshot().openLeases, 2);
  assert.equal(scheduler.snapshot().openEntitlements, 2);

  // Closing an entitlement invalidates all of its leases and drops its share.
  assert.deepEqual(c3.request(1024), { bytes: 1024, waitMs: 0 });
  assert.equal(scheduler.snapshot().openLeases, 2);
  c.close();
  expectCoded(() => c3.request(1), 'ERR_UNKNOWN_LEASE', /lease/);
  expectCoded(() => c2.request(1), 'ERR_UNKNOWN_LEASE', /lease/);
  assert.equal(scheduler.snapshot().openLeases, 0);
  assert.equal(scheduler.snapshot().activeEntitlements, 0);
  assert.equal(scheduler.snapshot().sentBytes, 1024);

  const bLease = b.openLease();
  bLease.release();
  assert.equal(scheduler.snapshot().openEntitlements, 1);
  assert.equal(scheduler.snapshot().openLeases, 0);
  scheduler.dispose();
});

test('maxWaitMs caps reported waits with reason wait-limit; retrying after the cap makes progress', () => {
  // Byte/s rates chosen so the entitlement refills 0.1 B/ms: one byte needs
  // 10 ms, but maxWaitMs is 5 ms.
  const rig = openRig(
    [{ id: 'slow', leases: [{ priority: 'normal' }] }],
    { globalBps: 1000, perEntitlementBps: 100, controlReserveBps: 100, burstMs: 50, maxWaitMs: 5 },
  );
  const lease = rig.groups[0][0];
  const r1 = lease.request(1000);
  assert.deepEqual(r1, { bytes: 5, waitMs: 0 }, 'initial bucket holds min(5, 50, 45) bytes');
  assert.equal(rig.scheduler.snapshot().entitlements[0].capBps, 100);

  const r2 = lease.request(1000);
  assert.deepEqual(r2, { bytes: 0, waitMs: 5, reason: 'wait-limit' });
  assert.ok(r2.waitMs <= 5);
  rig.clock.t += r2.waitMs; // t = 5, entitlement bucket = 0.5 B

  const r3 = lease.request(1000);
  assert.equal(r3.bytes, 0);
  assert.equal(r3.waitMs, 5);
  assert.equal(r3.reason, 'throttled');

  rig.clock.t = 11; // let the bucket refill past 1 byte
  assert.deepEqual(lease.request(1000), { bytes: 1, waitMs: 0 });
  const r5 = lease.request(1000);
  assert.equal(r5.bytes, 0);
  assert.equal(r5.reason, 'wait-limit');
  assert.equal(r5.waitMs, 5);
  rig.scheduler.dispose();
});

test('a zero control reserve can leave control with no share: reason no-share and queued stats', () => {
  const rig = openRig(
    [
      { id: 'ctl', leases: [{ priority: 'control' }] },
      ...normalSpecs(10, 'n'),
    ],
    { controlReserveBps: 0, maxWaitMs: 77 },
  );
  const ctlLease = rig.groups[0][0];
  const first = ctlLease.request(1_000_000_000);
  assert.deepEqual(first, { bytes: E_BURST_BYTES, waitMs: 0 });
  rig.sent[0][0] += first.bytes;
  rig.clock.t += 1; // control bucket accrues 1 ms at 20 Mbps while still active

  // Ten normal flows now consume the entire 200 Mbps because the reserve is 0.
  drive(rig, 500, { indices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
  const loaded = rig.scheduler.snapshot();
  for (let i = 0; i < 10; i++) {
    const ent = loaded.entitlements.find((e) => e.id === `n${i}`);
    assert.ok(Math.abs(ent.allocatedBps - 20e6) < 1, `n${i} gets full 20 Mbps when reserve is 0`);
  }
  const idleCtl = loaded.entitlements.find((e) => e.id === 'ctl');
  assert.equal(idleCtl.active, false);
  assert.equal(idleCtl.allocatedBps, 0);
  assert.ok(Math.abs(idleCtl.tokensBytes - 2500) < 1e-6, 'retained only tokens earned while active');

  // Existing tokens can still be spent, then the zero allocation means no share.
  const spare = ctlLease.request(65536);
  assert.deepEqual(spare, { bytes: 2500, waitMs: 0 });
  rig.sent[0][0] += spare.bytes;
  const denied = ctlLease.request(65536);
  assert.deepEqual(denied, { bytes: 0, waitMs: 77, reason: 'no-share' });

  const queued = rig.scheduler.snapshot();
  assert.equal(queued.priorities.control.queuedLeases, 1);
  assert.equal(queued.priorities.control.queuedEntitlements, 1);
  assert.equal(queued.priorities.control.queuedBytes, 65536);
  assert.equal(queued.priorities.control.activeEntitlements, 1);
  const ctlInfo = queued.entitlements.find((e) => e.id === 'ctl');
  assert.equal(ctlInfo.active, true);
  assert.equal(ctlInfo.allocatedBps, 0);
  assert.equal(ctlInfo.waitingLeases, 1);
  assert.equal(ctlInfo.queuedBytes, 65536);
  assert.equal(queued.sentBytes, rig.sent.reduce((acc, sends) => acc + sum(sends), 0));

  // Releasing the waiting lease clears queued state and leaks nothing.
  ctlLease.release();
  const freed = rig.scheduler.snapshot();
  assert.equal(freed.priorities.control.queuedLeases, 0);
  assert.equal(freed.priorities.control.queuedEntitlements, 0);
  assert.equal(freed.priorities.control.queuedBytes, 0);
  assert.equal(freed.priorities.control.activeEntitlements, 0);
  assert.equal(freed.priorities.control.openLeases, 0);
  assert.equal(freed.entitlements.find((e) => e.id === 'ctl').active, false);
  assert.equal(freed.activeEntitlements, 10);
  rig.scheduler.dispose();
});

test('tiny byte/s configurations still make progress (minimum one-byte burst buckets)', () => {
  // 800 B/s global, 80 B/s peak, 80 B/s reserve, 50 ms burst: the entitlement
  // bucket holds only 4 bytes and the global/pool buckets 40/36 bytes.
  const rig = openRig([{ id: 'tiny', leases: [{ priority: 'normal' }] }], {
    globalBps: 800,
    perEntitlementBps: 80,
    controlReserveBps: 80,
    burstMs: 50,
    maxWaitMs: 50,
  });
  const progress = [];
  drive(rig, 5_000, {
    chunk: 64,
    onGrant: (i, j, r) => progress.push(r.bytes),
  });
  const elapsed = rig.clock.t;
  const bytes = trackBytes(rig, 0);
  const snap = rig.scheduler.snapshot();
  const low = snap.entitlements[0];
  assert.equal(low.capBps, 80);
  assert.equal(low.capBitsPerSecond, 640);
  assert.ok(Math.abs(low.allocatedBps - 640) < 1e-6, `allocated ${low.allocatedBps}`);
  const eCap = 4; // max(1, 80 B/s / 1000 * 50 ms)
  assert.ok(bytes <= eCap + 80 * (elapsed / 1000) + 2, `bytes ${bytes}`);
  assert.ok(bytes >= 390 && bytes <= 406, `tiny-config bytes over 5 s: ${bytes}`);
  assert.ok(progress.length > 100, 'many small grants');
  assert.ok(progress.every((n) => Number.isInteger(n) && n >= 1 && n <= 64));
  assert.ok(snap.buckets.globalTokensBytes >= 0 && snap.buckets.globalTokensBytes <= snap.buckets.globalCapacityBytes);
  assert.ok(snap.buckets.normalPoolTokensBytes >= 0 && snap.buckets.normalPoolTokensBytes <= snap.buckets.normalPoolCapacityBytes);
  assert.ok(Number.isFinite(low.measuredBps) && low.measuredBps > 0);
  assert.ok(Number.isFinite(snap.priorities.normal.measuredBps));
  rig.scheduler.dispose();
});

// ---------------------------------------------------------------------------
// 8. Monitoring snapshot
// ---------------------------------------------------------------------------

test('snapshot reports live per-priority and per-entitlement monitoring data without internal aliasing', () => {
  const specs = [
    { id: 'n0', leases: [{ priority: 'normal' }] },
    { id: 'n1', leases: [{ priority: 'normal' }] },
    { id: 'n2', leases: [{ priority: 'normal' }] },
    { id: 'b0', leases: [{ priority: 'bulk' }] },
    { id: 'b1', leases: [{ priority: 'bulk' }] },
    { id: 'c0', leases: [{ priority: 'control' }] },
  ];
  const rig = openRig(specs);
  drive(rig, 2_000);
  const snap = rig.scheduler.snapshot();

  assert.equal(snap.now, rig.clock.t);
  assert.equal(snap.activeEntitlements, 6);
  assert.equal(snap.activeLeases, 6);
  assert.equal(snap.openEntitlements, 6);
  assert.equal(snap.openLeases, 6);
  const actualTotal = trackTotal(rig);
  assert.equal(snap.sentBytes, actualTotal);
  assert.equal(snap.usedBytes, actualTotal);
  assert.ok(snap.buckets.globalTokensBytes >= 0 && snap.buckets.globalTokensBytes <= G_BURST_BYTES);
  assert.ok(snap.buckets.normalPoolTokensBytes >= 0 && snap.buckets.normalPoolTokensBytes <= P_BURST_BYTES);
  assert.equal(snap.buckets.globalCapacityBytes, G_BURST_BYTES);
  assert.equal(snap.buckets.normalPoolCapacityBytes, P_BURST_BYTES);

  // Per-priority rollups: 3 normal (20 Mbps each), 2 bulk (20 each), 1 control (20).
  const expectedByPriority = { normal: [0, 1, 2], bulk: [3, 4], control: [5] };
  for (const [priority, indices] of Object.entries(expectedByPriority)) {
    const pr = snap.priorities[priority];
    assert.equal(pr.activeEntitlements, indices.length, `${priority} activeEntitlements`);
    assert.equal(pr.openEntitlements, indices.length);
    assert.equal(pr.activeLeases, indices.length);
    assert.equal(pr.openLeases, indices.length);
    assert.equal(pr.sentBytes, sum(indices.map((i) => trackBytes(rig, i))), `${priority} sentBytes`);
    assert.ok(Math.abs(pr.allocatedBps - indices.length * 20e6) < 1, `${priority} allocated ${pr.allocatedBps}`);
    assert.ok(Math.abs(pr.allocatedBitsPerSecond - pr.allocatedBps) < 1e-6);
    assert.ok(Math.abs(pr.allocatedBytesPerSecond - pr.allocatedBps / 8) < 1e-6);
    assert.ok(pr.measuredBps > 0 && pr.measuredBps <= 20.5e6 * indices.length, `${priority} measured ${pr.measuredBps}`);
    assert.ok(Math.abs(pr.measuredBps - pr.allocatedBps) / pr.allocatedBps < 0.1, `${priority} measured vs allocated`);
    assert.ok(Math.abs(pr.measuredBytesPerSecond - pr.measuredBps / 8) < 1e-6);
    assert.ok(pr.queuedLeases >= 0 && pr.queuedLeases <= pr.activeLeases);
    assert.ok(pr.queuedEntitlements >= 0 && pr.queuedEntitlements <= pr.queuedLeases);
    assert.ok(pr.queuedBytes >= 0);
  }
  assert.deepEqual(snap.byPriority, snap.priorities);

  // Per-entitlement rows.
  for (let i = 0; i < 6; i++) {
    const ent = snap.entitlements[i];
    const used = trackBytes(rig, i);
    assert.equal(ent.id, specs[i].id);
    assert.equal(ent.active, true);
    assert.equal(ent.weight, 1);
    assert.equal(ent.leases, 1);
    assert.equal(ent.usedBytes, used, `${ent.id} usedBytes`);
    assert.equal(ent.sentBytes, used);
    assert.ok(Math.abs(ent.allocatedBps - 20e6) < 1, `${ent.id} allocatedBps`);
    assert.equal(ent.rateBps, ent.allocatedBps);
    assert.equal(ent.allocatedBitsPerSecond, ent.allocatedBps);
    assert.ok(Math.abs(ent.allocatedBytesPerSecond - 2_500_000) < 1e-6);
    assert.ok(ent.measuredBps > 0 && ent.measuredBps <= 20.3e6, `${ent.id} measured ${ent.measuredBps}`);
    assert.ok(Math.abs(ent.measuredBytesPerSecond - ent.measuredBps / 8) < 1e-6);
    assert.equal(ent.capBps, 2_500_000);
    assert.equal(ent.capBytesPerSecond, 2_500_000);
    assert.equal(ent.capBitsPerSecond, 20e6);
    assert.ok(ent.tokensBytes >= 0 && ent.tokensBytes <= E_BURST_BYTES + 1e-6);
    const byPriority = ent.sentByPriority;
    assert.deepEqual(Object.keys(byPriority).sort(), ['bulk', 'control', 'normal']);
    assert.equal(sum(Object.values(byPriority)), used);
    const expectedOwn = { normal: used, bulk: 0, control: 0 };
    if (specs[i].id[0] === 'b') {
      expectedOwn.normal = 0;
      expectedOwn.bulk = used;
    } else if (specs[i].id[0] === 'c') {
      expectedOwn.normal = 0;
      expectedOwn.control = used;
    }
    assert.deepEqual(byPriority, expectedOwn);
    const classAlloc = ent.classAllocatedBps;
    assert.deepEqual(Object.keys(classAlloc).sort(), ['bulk', 'control', 'normal']);
    assert.ok(Math.abs(sum(Object.values(classAlloc)) - 20e6) < 1);
    assert.ok(Math.abs(ent.classAllocatedBytesPerSecond.normal + ent.classAllocatedBytesPerSecond.bulk + ent.classAllocatedBytesPerSecond.control - 2_500_000) < 1e-6);
    assert.ok(Number.isFinite(ent.lastDemandAt));
    assert.ok(Number.isFinite(ent.demandUntil) && ent.demandUntil > snap.now);
  }

  // Force a denied request on the control lease and inspect queued metrics.
  const ctlLease = rig.groups[5][0];
  let denied = null;
  for (let attempt = 0; attempt < 4 && denied === null; attempt++) {
    const r = ctlLease.request(1_000_000_000);
    if (r.bytes > 0) rig.sent[5][0] += r.bytes;
    else denied = r;
  }
  assert.ok(denied !== null, 'control lease should eventually be empty');
  assert.equal(denied.bytes, 0);
  assert.equal(denied.reason, 'throttled');
  assert.ok(denied.waitMs >= 1);

  const queued = rig.scheduler.snapshot();
  assert.equal(queued.priorities.control.queuedLeases, 1);
  assert.equal(queued.priorities.control.queuedEntitlements, 1);
  assert.equal(queued.priorities.control.queuedBytes, 1_000_000_000);
  const ctlRow = queued.entitlements.find((e) => e.id === 'c0');
  assert.equal(ctlRow.waitingLeases, 1);
  assert.equal(ctlRow.queuedBytes, 1_000_000_000);

  // Retrying after the indicated wait with a normal request clears the queue.
  rig.clock.t += denied.waitMs;
  const retry = ctlLease.request(65536);
  assert.ok(retry.bytes > 0 && retry.waitMs === 0);
  rig.sent[5][0] += retry.bytes;
  const cleared = rig.scheduler.snapshot();
  assert.equal(cleared.priorities.control.queuedLeases, 0);
  assert.equal(cleared.priorities.control.queuedBytes, 0);
  assert.equal(cleared.entitlements.find((e) => e.id === 'c0').waitingLeases, 0);
  assert.equal(cleared.sentBytes, trackTotal(rig));

  // Detachment: mutating a returned snapshot must not affect scheduler state.
  const beforeMutate = rig.scheduler.snapshot();
  snap.entitlements[0].usedBytes = -1;
  snap.entitlements[0].sentByPriority.normal = -1;
  snap.priorities.normal.sentBytes = -1;
  snap.priorities.normal.allocatedBitsPerSecond = -1;
  snap.buckets.globalTokensBytes = -1;
  snap.config.globalBps = 1;
  snap.config.nested = { hacked: true };
  const afterMutate = rig.scheduler.snapshot();
  assert.equal(afterMutate.entitlements[0].usedBytes, beforeMutate.entitlements[0].usedBytes);
  assert.equal(afterMutate.entitlements[0].sentByPriority.normal, beforeMutate.entitlements[0].sentByPriority.normal);
  assert.equal(afterMutate.priorities.normal.sentBytes, beforeMutate.priorities.normal.sentBytes);
  assert.equal(afterMutate.priorities.normal.allocatedBps, beforeMutate.priorities.normal.allocatedBps);
  assert.equal(afterMutate.buckets.globalTokensBytes, beforeMutate.buckets.globalTokensBytes);
  assert.equal(afterMutate.config.globalBps, 25_000_000);
  assert.equal(afterMutate.config.nested, undefined);
  assert.equal(JSON.parse(JSON.stringify(afterMutate)).sentBytes, beforeMutate.sentBytes);
  assert.equal(typeof beforeMutate.priorities.normal, 'object');
  assert.equal(typeof beforeMutate.entitlements, 'object');
  rig.scheduler.dispose();
});

// ---------------------------------------------------------------------------
// 9. Long-running safety bounds and numeric stability
// ---------------------------------------------------------------------------

test('token-bucket invariants hold on every grant in a 60 s mixed-priority run', () => {
  const clock = { t: 0 };
  const scheduler = createBandwidthScheduler({ now: () => clock.t });
  const flows = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, priority: 'normal', chunk: 65536 })),
    ...Array.from({ length: 2 }, (_, i) => ({ id: `b${i}`, priority: 'bulk', chunk: 262144 })),
    ...Array.from({ length: 2 }, (_, i) => ({ id: `c${i}`, priority: 'control', chunk: 65536 })),
  ].map((flow) => ({ ...flow, lease: scheduler.openEntitlement(flow.id).openLease({ priority: flow.priority }), sent: 0 }));

  let total = 0;
  let poolTotal = 0;
  let grants = 0;
  let denials = 0;
  let maxGrant = 0;
  while (clock.t < 60_000) {
    for (const flow of flows) {
      const result = flow.lease.request(flow.chunk);
      if (result.bytes > 0) {
        grants += 1;
        assert.equal(result.waitMs, 0);
        assert.ok(Number.isInteger(result.bytes), 'byte counts are integers');
        assert.ok(result.bytes <= flow.chunk, 'never above maxBytes');
        if (result.bytes > maxGrant) maxGrant = result.bytes;
        flow.sent += result.bytes;
        total += result.bytes;
        if (flow.priority !== 'control') poolTotal += result.bytes;
        // Cumulative token bounds must hold after every single grant.
        assert.ok(total <= G_BURST_BYTES + G_RATE_PER_MS * clock.t + 2, `global oversend at t=${clock.t}: ${total}`);
        if (flow.priority !== 'control') {
          assert.ok(poolTotal <= P_BURST_BYTES + P_RATE_PER_MS * clock.t + 2, `pool oversend at t=${clock.t}: ${poolTotal}`);
        }
        assert.ok(flow.sent <= E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (clock.t / 1000) + 2, `${flow.id} oversend at t=${clock.t}`);
      } else {
        denials += 1;
        assert.ok(result.waitMs >= 1 && typeof result.reason === 'string');
        clock.t += result.waitMs;
      }
    }
  }
  const elapsed = clock.t;
  assert.ok(grants > 1000 && denials > 1000, `grants=${grants} denials=${denials}`);
  assert.ok(maxGrant <= E_BURST_BYTES, `largest grant ${maxGrant} should respect the entitlement burst`);

  // Rates: 171 Mbps normal (17.1 each) + 9 Mbps bulk (4.5 each) + 20 Mbps control (10 each).
  for (const flow of flows) {
    const rate = toMbps(flow.sent, elapsed);
    if (flow.priority === 'normal') assert.ok(rate >= 16.7 && rate <= 17.45, `${flow.id} rate ${rate} Mbps`);
    else if (flow.priority === 'bulk') assert.ok(rate >= 4.15 && rate <= 4.85, `${flow.id} rate ${rate} Mbps`);
    else assert.ok(rate >= 9.6 && rate <= 10.4, `${flow.id} rate ${rate} Mbps`);
  }
  const totalRate = toMbps(total, elapsed);
  assert.ok(totalRate >= 199.5 && totalRate <= 200.5, `total rate ${totalRate} Mbps`);
  assert.ok(poolTotal <= P_BURST_BYTES + P_RATE_PER_MS * elapsed + 2);
  assert.ok(total <= G_BURST_BYTES + G_RATE_PER_MS * elapsed + 2);

  const snap = scheduler.snapshot(elapsed);
  assert.equal(snap.sentBytes, total);
  assert.equal(snap.activeEntitlements, 14);
  assert.ok(Math.abs(snap.priorities.normal.allocatedBps - 171e6) < 1);
  assert.ok(Math.abs(snap.priorities.bulk.allocatedBps - 9e6) < 1);
  assert.ok(Math.abs(snap.priorities.control.allocatedBps - 20e6) < 1);
  for (const flow of flows) {
    assert.equal(snap.entitlements.find((e) => e.id === flow.id).usedBytes, flow.sent);
  }
  scheduler.dispose();
});

test('a 300 s single-entitlement run stays at 20 Mbps and never oversends retroactively', () => {
  const clock = { t: 0 };
  const scheduler = createBandwidthScheduler({ now: () => clock.t });
  const lease = scheduler.openEntitlement('long').openLease({ priority: 'normal' });
  let sent = 0;
  let grants = 0;
  let denials = 0;
  while (clock.t < 300_000) {
    const result = lease.request(262_144);
    if (result.bytes > 0) {
      grants += 1;
      assert.equal(result.waitMs, 0);
      assert.ok(result.bytes <= 262_144);
      sent += result.bytes;
      assert.ok(sent <= E_BURST_BYTES + PER_ENT_BYTES_PER_SEC * (clock.t / 1000) + 2, `entitlement oversend at t=${clock.t}`);
      assert.ok(sent <= G_BURST_BYTES + G_RATE_PER_MS * clock.t + 2, `global oversend at t=${clock.t}`);
    } else {
      denials += 1;
      assert.ok(result.waitMs >= 1 && typeof result.reason === 'string');
      clock.t += result.waitMs;
    }
  }
  const rate = toMbps(sent, clock.t);
  assert.ok(rate >= 19.95 && rate <= 20.02, `300 s average ${rate} Mbps`);
  assert.ok(grants > 1000 && denials > 1000);
  const snap = scheduler.snapshot();
  assert.equal(snap.entitlements[0].usedBytes, sent);
  assert.ok(Math.abs(snap.entitlements[0].allocatedBps - 20e6) < 1);
  assert.ok(snap.entitlements[0].measuredBps > 19.9e6 && snap.entitlements[0].measuredBps <= 20.1e6);
  scheduler.dispose();
});
