'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  PLAN_POLICIES, resolvePlanPolicy, quotaStatus, buildEntitlementView,
  normalizeUsage, createFairUseObserver, rehearseMigration, formatPriceCents,
} = require('../relay/plan-policy.cjs');

const GB = 1024 ** 3;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-06-01T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test('PLAN_POLICIES: 旧档仅描述、新档拟议未生效、unknown 保守', () => {
  const legacy = PLAN_POLICIES['legacy-basic'];
  assert.equal(legacy.priceCentsPerServiceMonth, 500);
  assert.equal(legacy.experimental, false);
  assert.equal(legacy.effective, true);
  assert.equal(legacy.quota.mode, 'metered-shared');
  assert.equal(legacy.quota.monthlyCapBytes, 5 * GB);
  assert.equal(legacy.quota.uplinkDownlinkShared, true);
  assert.equal(legacy.quota.trafficPacks, true);

  const unlimited = PLAN_POLICIES['unlimited-v1'];
  assert.equal(unlimited.experimental, true);
  assert.equal(unlimited.effective, false);
  assert.equal(unlimited.proposedPriceCentsPerServiceMonth, 700);
  assert.equal(unlimited.suggestedInitialSeats, 100);
  assert.equal(unlimited.quota.monthlyCapBytes, null);
  assert.equal(unlimited.quota.uplinkDownlinkShared, true);
  assert.equal(unlimited.quota.trafficPacks, false);
  assert.equal(unlimited.speed.peakMbpsPerEntitlement, 20);
  assert.equal(unlimited.speed.guaranteedMbps, null);
  assert.equal(unlimited.speed.dynamicFairUse, true);

  assert.equal(PLAN_POLICIES.unknown.planId, 'unknown');
  assert.equal(PLAN_POLICIES.unknown.effective, false);
  assert.equal(PLAN_POLICIES.unknown.quota.monthlyCapBytes, null);
  assert.ok(Object.isFrozen(PLAN_POLICIES['unlimited-v1'].quota));
  assert.ok(Object.isFrozen(PLAN_POLICIES['legacy-basic'].notes));
});

test('resolvePlanPolicy: 显式识别、缺失/未知/冲突不默认不限量、价格不推断', () => {
  const legacy = resolvePlanPolicy({ policyVersion: 'legacy-basic', priceCentsPerServiceMonth: 600 });
  assert.equal(legacy.planId, 'legacy-basic');
  assert.equal(legacy.known, true);
  assert.equal(legacy.experimental, false);
  assert.equal(legacy.effective, true);
  assert.deepEqual(legacy.price, { amountCents: 600, currency: null, source: 'grant.priceCentsPerServiceMonth', inferred: false });
  assert.equal(legacy.referencePriceCentsPerServiceMonth, 500);

  const byPlanId = resolvePlanPolicy({ planId: 'unlimited-v1' });
  assert.equal(byPlanId.planId, 'unlimited-v1');
  assert.equal(byPlanId.experimental, true);
  assert.equal(byPlanId.effective, false);
  assert.equal(byPlanId.proposedPriceCentsPerServiceMonth, 700);
  assert.equal(byPlanId.price.amountCents, null);
  assert.equal(byPlanId.price.inferred, false);
  assert.match(byPlanId.price.note, /不推断|未从/);

  const fromOrder = resolvePlanPolicy({ policyVersion: 'unlimited-v1', order: { amountCents: 699, currency: 'CNY' } });
  assert.deepEqual(fromOrder.price, { amountCents: 699, currency: 'CNY', source: 'order.amountCents', inferred: false });

  for (const grant of [undefined, null, {}, { policyVersion: '' }, { planId: '' }]) {
    const missing = resolvePlanPolicy(grant);
    assert.equal(missing.planId, 'unknown');
    assert.equal(missing.known, false);
    assert.equal(missing.experimental, false);
    assert.equal(missing.effective, false);
    assert.equal(missing.quota.mode, 'unknown');
    assert.equal(missing.price.amountCents, null);
    assert.deepEqual(missing.eligibility, { e2ee: 'unknown', files: 'unknown', realtimeVideo: 'unknown' });
    assert.equal(missing.reason, 'missing-policy-version');
  }
  assert.equal(resolvePlanPolicy({ policyVersion: 'unlimited-v2' }).planId, 'unknown');
  assert.equal(resolvePlanPolicy({ policyVersion: 'unlimited-v2' }).reason, 'unrecognized-policy-version');
  assert.equal(resolvePlanPolicy({ policyVersion: 'unknown' }).planId, 'unknown');
  assert.equal(resolvePlanPolicy({ planId: 'legacy-basic', policyVersion: 'unlimited-v1' }).planId, 'unknown');
  assert.equal(resolvePlanPolicy({ planId: 'legacy-basic', policyVersion: 'unlimited-v1' }).reason, 'conflicting-policy-version');
  assert.equal(resolvePlanPolicy({ planId: 'legacy-basic', policyVersion: 'legacy-basic' }).planId, 'legacy-basic');

  const overridden = resolvePlanPolicy({ planId: 'legacy-basic', eligibility: { files: false } });
  assert.deepEqual(overridden.eligibility, { e2ee: 'eligible', files: 'ineligible', realtimeVideo: 'eligible' });
});

test('quotaStatus: 剩余/用尽/不限量/未知，额度 0 与读取失败不混淆', () => {
  const base = { policyVersion: 'legacy-basic', quotaBytes: 5 * GB, usage: { uplinkBytes: GB, downlinkBytes: GB } };
  assert.equal(quotaStatus(base), 'has-remaining');
  assert.equal(quotaStatus(base, { scope: 'all' }), 'has-remaining');
  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 100, usedBytes: 99 }), 'has-remaining');
  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 100, usedBytes: 100 }), 'exhausted');
  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 100, usedBytes: 101 }), 'exhausted');

  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 0, usedBytes: 0 }), 'exhausted');
  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 0, usedBytes: 5 }), 'exhausted');
  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 0 }), 'unknown');
  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 500 }), 'unknown');
  assert.equal(quotaStatus({ policyVersion: 'legacy-basic', usedBytes: 10 }), 'unknown');

  const directional = { policyVersion: 'legacy-basic', quota: { totalBytes: 300, uplinkBytes: 100, downlinkBytes: 200 }, usage: { uplinkBytes: 100, downlinkBytes: 20 } };
  assert.equal(quotaStatus(directional, { scope: 'total' }), 'has-remaining');
  assert.equal(quotaStatus(directional, { scope: 'uplink' }), 'exhausted');
  assert.equal(quotaStatus(directional, { scope: 'downlink' }), 'has-remaining');
  assert.equal(quotaStatus(directional, { scope: 'sideways' }), 'unknown');

  for (const bad of [NaN, Infinity, -1, 1.5, '100', {}, []]) {
    assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: bad, usedBytes: 10 }), 'unknown');
    assert.equal(quotaStatus({ policyVersion: 'legacy-basic', quotaBytes: 100, usedBytes: bad }), 'unknown');
  }
  assert.equal(quotaStatus({ ...base, readFailed: true }), 'unknown');
  assert.equal(quotaStatus({ ...base, statsError: 'timeout' }), 'unknown');
  assert.equal(quotaStatus({ ...base, usage: { uplinkBytes: 10, downlinkBytes: 10, readFailed: true } }), 'unknown');
  assert.equal(quotaStatus({ ...base, usage: { uplinkBytes: 10, error: 'io' } }), 'unknown');

  assert.equal(quotaStatus({ policyVersion: 'unlimited-v1' }), 'unlimited');
  assert.equal(quotaStatus({ planId: 'unlimited-v1', usage: { uplinkBytes: 1, downlinkBytes: 1 } }), 'unlimited');
  assert.equal(quotaStatus({ policyVersion: 'unlimited-v1', readFailed: true }), 'unknown');
  assert.equal(quotaStatus({ policyVersion: 'mystery', quotaBytes: 100, usedBytes: 10 }), 'unknown');
  assert.equal(quotaStatus({ quotaBytes: 100, usedBytes: 10 }), 'unknown');
});

test('buildEntitlementView: 旧档展示剩余、起止、计量、限速与资格', () => {
  const grant = {
    policyVersion: 'legacy-basic', priceCentsPerServiceMonth: 600, currency: 'CNY',
    startAt: '2026-06-01T00:00:00.000Z', endAt: '2026-07-01T00:00:00.000Z', quotaBytes: 5 * GB,
    usage: { uplinkBytes: GB, downlinkBytes: 0.5 * GB, currentRateMbps: 3.5 },
  };
  const view = buildEntitlementView(grant, { now: '2026-06-15T00:00:00.000Z' });
  assert.equal(view.planVersion, 'legacy-basic');
  assert.equal(view.experimental, false);
  assert.equal(view.effective, true);
  assert.equal(view.status, 'current');
  assert.equal(view.asOf, '2026-06-15T00:00:00.000Z');
  assert.deepEqual(view.period, { startAt: '2026-06-01T00:00:00.000Z', endAt: '2026-07-01T00:00:00.000Z', phase: 'active' });
  assert.equal(view.price.amountCents, 600);
  assert.equal(view.compatibility.supported, true);
  assert.equal(view.compatibility.mode, 'native');
  assert.equal(view.metering.mode, 'metered-shared');
  assert.equal(view.metering.status, 'has-remaining');
  assert.equal(view.metering.showQuota, true);
  assert.equal(view.metering.showRemaining, true);
  assert.equal(view.metering.quotaBytes, 5 * GB);
  assert.equal(view.metering.usedBytes, 1.5 * GB);
  assert.equal(view.metering.remainingBytes, 3.5 * GB);
  assert.equal(view.metering.trafficPacks, true);
  assert.equal(view.usage.status, 'known');
  assert.equal(view.usage.uplinkBytes, GB);
  assert.equal(view.usage.downlinkBytes, 0.5 * GB);
  assert.equal(view.usage.totalBytes, 1.5 * GB);
  assert.equal(view.usage.currentRateMbps, 3.5);
  assert.equal(view.speed.peakMbpsPerEntitlement, null);
  assert.equal(view.speed.guaranteedMbps, null);
  assert.equal(view.speed.dynamicFairUse, false);
  assert.match(view.speed.text, /不承诺保底速率/);
  assert.deepEqual(view.eligibility, { e2ee: 'eligible', files: 'eligible', realtimeVideo: 'eligible' });
  assert.equal(view.extensionUi, null);
  assert.equal(view.publicDirect, null);
  assert.equal(view.platformScope.standaloneFiling, false);
  assert.equal(view.platformScope.relayEntitlementsAffected, false);

  assert.equal(buildEntitlementView(grant, { now: '2026-05-31T23:59:59.000Z' }).period.phase, 'upcoming');
  assert.equal(buildEntitlementView(grant, { now: '2026-07-01T00:00:00.000Z' }).period.phase, 'ended');
  assert.equal(buildEntitlementView(grant).period.phase, 'unknown');
  assert.equal(buildEntitlementView(grant).asOf, null);

  const exhausted = buildEntitlementView({ policyVersion: 'legacy-basic', quotaBytes: 500, usedBytes: 500 });
  assert.equal(exhausted.metering.status, 'exhausted');
  assert.equal(exhausted.metering.remainingBytes, 0);
  const zeroQuota = buildEntitlementView({ policyVersion: 'legacy-basic', quotaBytes: 0, usedBytes: 0 });
  assert.equal(zeroQuota.metering.status, 'exhausted');
  assert.equal(zeroQuota.metering.remainingBytes, 0);

  const failed = buildEntitlementView({ policyVersion: 'legacy-basic', quotaBytes: 5 * GB, usage: { uplinkBytes: GB, downlinkBytes: GB, readFailed: true } });
  assert.equal(failed.usage.status, 'unavailable');
  assert.equal(failed.metering.status, 'unknown');
  assert.equal(failed.metering.remainingBytes, null);
  assert.notEqual(failed.metering.remainingBytes, 0);
  assert.match(failed.notices.join(' '), /读取失败/);
  assert.ok(!/Infinity/.test(JSON.stringify(failed.metering)));
});

test('buildEntitlementView: 新档仅展示累计用量与速率，不出现剩余/无限额度', () => {
  const grant = {
    policyVersion: 'unlimited-v1', priceCentsPerServiceMonth: 700, startAt: '2026-06-01T00:00:00.000Z', endAt: '2026-07-01T00:00:00.000Z',
    usage: { uplinkBytes: 100, downlinkBytes: 250, currentRateMbps: 12.5 },
  };
  const view = buildEntitlementView(grant, { now: '2026-06-15T00:00:00.000Z', clientUnderstandsPlans: true });
  assert.equal(view.planVersion, 'unlimited-v1');
  assert.equal(view.experimental, true);
  assert.equal(view.effective, false);
  assert.equal(view.status, 'experimental-proposed');
  assert.equal(view.price.amountCents, 700);
  assert.equal(view.compatibility.supported, true);
  assert.equal(view.compatibility.mode, 'native');
  assert.equal(view.metering.mode, 'fair-use-no-regular-cap');
  assert.equal(view.metering.showQuota, false);
  assert.equal(view.metering.showRemaining, false);
  assert.ok(!('remainingBytes' in view.metering));
  assert.ok(!('quotaBytes' in view.metering));
  assert.ok(!('usedBytes' in view.metering));
  assert.ok(!('remainingBytes' in view));
  assert.equal(view.usage.status, 'known');
  assert.equal(view.usage.uplinkBytes, 100);
  assert.equal(view.usage.downlinkBytes, 250);
  assert.equal(view.usage.totalBytes, 350);
  assert.equal(view.usage.currentRateMbps, 12.5);
  assert.equal(view.speed.peakMbpsPerEntitlement, 20);
  assert.equal(view.speed.guaranteedMbps, null);
  assert.equal(view.speed.dynamicFairUse, true);
  assert.equal(view.speed.currentRateMbps, 12.5);
  assert.match(view.speed.text, /不保底速率/);
  assert.match(view.speed.text, /20Mbps/);
  assert.match(view.speed.text, /拟议未生效/);
  assert.deepEqual(view.eligibility, { e2ee: 'eligible', files: 'eligible', realtimeVideo: 'eligible' });
  const text = JSON.stringify(view);
  assert.ok(!/remainingBytes|剩余|不限量|无限额度/.test(text), '新档视图不应展示剩余或无限额度');

  const missing = buildEntitlementView({ planId: 'unlimited-v1' });
  assert.equal(missing.usage.status, 'unknown');
  assert.equal(missing.usage.uplinkBytes, null);
  assert.equal(missing.usage.downlinkBytes, null);
  assert.equal(missing.usage.totalBytes, null);
  assert.equal(missing.usage.currentRateMbps, null);
  assert.equal(missing.speed.currentRateMbps, null);
  assert.equal(missing.metering.showRemaining, false);
  assert.equal(missing.price.amountCents, null);

  const failed = buildEntitlementView({ planId: 'unlimited-v1', usage: { uplinkBytes: 50, readFailed: true }, readFailed: true });
  assert.equal(failed.usage.status, 'unavailable');
  assert.equal(failed.usage.uplinkBytes, null);
  assert.equal(failed.usage.totalBytes, null);
  assert.equal(failed.usage.currentRateMbps, null);
  assert.ok(!('remainingBytes' in failed.metering));
});

test('buildEntitlementView: 旧客户端不认识新档时兼容提示+安全降级，不伪造 0GB/免费/无限', () => {
  const grant = { policyVersion: 'unlimited-v1', priceCentsPerServiceMonth: 700, usage: { uplinkBytes: 100, downlinkBytes: 200, currentRateMbps: 5 } };
  const view = buildEntitlementView(grant, { clientUnderstandsPlans: false, now: '2026-06-15T00:00:00.000Z' });
  assert.equal(view.planVersion, 'unlimited-v1');
  assert.equal(view.experimental, true);
  assert.equal(view.effective, false);
  assert.equal(view.compatibility.supported, false);
  assert.equal(view.compatibility.mode, 'safe-degrade');
  assert.match(view.compatibility.notice, /不支持/);
  assert.match(view.compatibility.notice, /升级/);
  assert.equal(view.metering.mode, 'degraded');
  assert.equal(view.metering.status, 'unknown');
  assert.equal(view.metering.showQuota, false);
  assert.equal(view.metering.showRemaining, false);
  assert.ok(!('remainingBytes' in view.metering));
  assert.ok(!('quotaBytes' in view.metering));
  assert.equal(view.usage.status, 'known');
  assert.equal(view.usage.uplinkBytes, 100);
  assert.equal(view.usage.totalBytes, 300);
  assert.equal(view.usage.currentRateMbps, null);
  assert.equal(view.speed.peakMbpsPerEntitlement, null);
  assert.equal(view.speed.guaranteedMbps, null);
  assert.equal(view.speed.dynamicFairUse, null);
  assert.equal(view.speed.currentRateMbps, null);
  assert.deepEqual(view.eligibility, { e2ee: 'unknown', files: 'unknown', realtimeVideo: 'unknown' });
  assert.ok(!/remainingBytes|0GB|免费|不限量|无限额度/.test(JSON.stringify(view)));

  const legacy = buildEntitlementView({ policyVersion: 'legacy-basic', quotaBytes: 500, usedBytes: 100 }, { clientUnderstandsPlans: false });
  assert.equal(legacy.compatibility.supported, true);
  assert.equal(legacy.metering.remainingBytes, 400);
});

test('buildEntitlementView: 未知套餐所有能力字段为未知，不默认旧档或新档', () => {
  const view = buildEntitlementView({ policyVersion: 'mystery-plan', priceCents: 123, quotaBytes: 5 * GB }, { now: '2026-06-15T00:00:00.000Z' });
  assert.equal(view.planVersion, 'unknown');
  assert.equal(view.status, 'unknown');
  assert.equal(view.experimental, false);
  assert.equal(view.effective, false);
  assert.equal(view.compatibility.mode, 'unknown');
  assert.equal(view.metering.mode, 'unknown');
  assert.equal(view.metering.status, 'unknown');
  assert.equal(view.metering.showQuota, false);
  assert.equal(view.metering.showRemaining, false);
  assert.ok(!('remainingBytes' in view.metering));
  assert.equal(view.usage.status, 'unknown');
  assert.equal(view.usage.totalBytes, null);
  assert.equal(view.speed.peakMbpsPerEntitlement, null);
  assert.equal(view.speed.guaranteedMbps, null);
  assert.equal(view.speed.dynamicFairUse, null);
  assert.equal(view.speed.text, '未知');
  assert.deepEqual(view.eligibility, { e2ee: 'unknown', files: 'unknown', realtimeVideo: 'unknown' });
  assert.equal(view.price.amountCents, 123);
});

test('buildEntitlementView: HarmonyOS 单独备案范围关闭扩展入口，不改既有中转权益', () => {
  const legacyGrant = { policyVersion: 'legacy-basic', quotaBytes: 5 * GB, usedBytes: GB, usage: { uplinkBytes: GB, downlinkBytes: 0 } };
  const normal = buildEntitlementView(legacyGrant);
  const harmony = buildEntitlementView(legacyGrant, { platform: 'harmonyos' });
  const fromGrant = buildEntitlementView({ ...legacyGrant, platform: 'harmonyos' });
  for (const view of [harmony, fromGrant]) {
    assert.equal(view.extensionUi, false);
    assert.equal(view.publicDirect, false);
    assert.equal(view.platformScope.platform, 'harmonyos');
    assert.equal(view.platformScope.standaloneFiling, true);
    assert.equal(view.platformScope.relayEntitlementsAffected, false);
    assert.match(view.platformScope.note, /单独备案范围/);
    assert.match(view.platformScope.note, /既有中转权益不变/);
    assert.equal(view.planVersion, 'legacy-basic');
    assert.deepEqual(view.metering, normal.metering);
    assert.deepEqual(view.eligibility, normal.eligibility);
    assert.deepEqual(view.price, normal.price);
    assert.equal(view.usage.totalBytes, normal.usage.totalBytes);
  }
  assert.equal(normal.extensionUi, null);
  assert.equal(normal.publicDirect, null);
  const newPlanHarmony = buildEntitlementView({ policyVersion: 'unlimited-v1', usage: { uplinkBytes: 10, downlinkBytes: 20 } }, { platform: 'harmonyos', clientUnderstandsPlans: true });
  assert.equal(newPlanHarmony.extensionUi, false);
  assert.equal(newPlanHarmony.publicDirect, false);
  assert.equal(newPlanHarmony.planVersion, 'unlimited-v1');
  assert.equal(newPlanHarmony.metering.showRemaining, false);
  assert.equal(newPlanHarmony.usage.totalBytes, 30);
});

test('normalizeUsage: 聚合上下行与合计；缺失、非法、读取失败保留 null 不填 0', () => {
  const ok = normalizeUsage({
    entitlementId: 'ent-1', policy: 'legacy-basic', windowStart: '2026-06-01T00:00:00Z', windowEnd: '2026-06-02T00:00:00Z',
    uplinkBytes: 1024, downlinkBytes: 2048,
  });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.entitlementId, 'ent-1');
  assert.equal(ok.policy, 'legacy-basic');
  assert.equal(ok.windowStart, '2026-06-01T00:00:00.000Z');
  assert.equal(ok.windowEnd, '2026-06-02T00:00:00.000Z');
  assert.equal(ok.uplinkBytes, 1024);
  assert.equal(ok.downlinkBytes, 2048);
  assert.equal(ok.totalBytes, 3072);
  assert.equal(ok.readFailed, false);
  assert.deepEqual(ok.invalidFields, []);
  assert.equal(ok.sharedLimit, true);
  assert.match(ok.note, /调用方保证/);
  assert.match(ok.note, /共享限速/);

  const partial = normalizeUsage({ entitlementId: 'ent-2', policy: 'unlimited-v1', windowStart: '2026-06-01T00:00:00Z', uplinkBytes: 10 });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.policy, 'unlimited-v1');
  assert.equal(partial.uplinkBytes, 10);
  assert.equal(partial.downlinkBytes, null);
  assert.equal(partial.totalBytes, null);
  assert.equal(partial.windowEnd, null);

  const missing = normalizeUsage({ windowStart: '2026-06-01T00:00:00Z' });
  assert.equal(missing.status, 'unknown');
  assert.equal(missing.policy, 'unknown');
  assert.equal(missing.uplinkBytes, null);
  assert.equal(missing.downlinkBytes, null);
  assert.equal(missing.totalBytes, null);

  const failed = normalizeUsage({ entitlementId: 'ent-3', policy: 'legacy-basic', windowStart: '2026-06-01T00:00:00Z', uplinkBytes: 10, downlinkBytes: 20, readFailed: true });
  assert.equal(failed.status, 'unknown');
  assert.equal(failed.readFailed, true);
  assert.equal(failed.uplinkBytes, null);
  assert.equal(failed.downlinkBytes, null);
  assert.equal(failed.totalBytes, null);

  const invalid = normalizeUsage({ entitlementId: 'ent-4', policy: 'legacy-basic', windowStart: 'bad', windowEnd: 'worse', uplinkBytes: -5, downlinkBytes: 12.5 });
  assert.equal(invalid.status, 'unknown');
  assert.equal(invalid.windowStart, null);
  assert.equal(invalid.windowEnd, null);
  assert.equal(invalid.uplinkBytes, null);
  assert.equal(invalid.downlinkBytes, null);
  assert.equal(invalid.totalBytes, null);
  assert.deepEqual(invalid.invalidFields, ['windowStart', 'windowEnd', 'uplinkBytes', 'downlinkBytes']);

  const mixed = normalizeUsage({ entitlementId: 'ent-5', policy: { planId: 'legacy-basic' }, windowStart: '2026-06-01T00:00:00Z', uplinkBytes: '10', downlinkBytes: 20 });
  assert.equal(mixed.status, 'partial');
  assert.equal(mixed.policy, 'legacy-basic');
  assert.equal(mixed.uplinkBytes, null);
  assert.equal(mixed.downlinkBytes, 20);
  assert.equal(mixed.totalBytes, null);
  assert.deepEqual(mixed.invalidFields, ['uplinkBytes']);

  const nonFinite = normalizeUsage({ uplinkBytes: NaN, downlinkBytes: Infinity });
  assert.equal(nonFinite.status, 'unknown');
  assert.equal(nonFinite.uplinkBytes, null);
  assert.equal(nonFinite.downlinkBytes, null);
  assert.deepEqual(nonFinite.invalidFields, ['uplinkBytes', 'downlinkBytes']);
});

test('createFairUseObserver: 短时满速 normal、满 30min 记 high-load 并冷却去重', () => {
  const CFG = { nearCapMs: 30 * MIN, cooldownMs: 60 * MIN, heavySustainedMs: 2 * HOUR, dailyTotalGB: 100, maxConcurrency: 4, maxReconnectPerMinute: 3 };
  const obs = createFairUseObserver(CFG);
  assert.deepEqual(obs.thresholds, CFG);
  assert.deepEqual(createFairUseObserver().thresholds, { nearCapMs: 30 * MIN, cooldownMs: 30 * MIN, heavySustainedMs: 2 * HOUR, dailyTotalGB: 100, maxConcurrency: 12, maxReconnectPerMinute: 8 });

  const normal = obs.observe({ nearCapMs: 10 * MIN, dailyTotalGB: 5, concurrency: 2, reconnectPerMinute: 1, flag: 'burst' }, T0);
  assert.equal(normal.verdict, 'normal');
  assert.deepEqual(normal.suggestions.map((s) => s.action), ['normal']);
  assert.deepEqual(normal.events, []);
  assert.equal(normal.highLoad.detected, false);
  assert.equal(normal.enforced, false);
  assert.deepEqual(normal.actionsExecuted, []);
  assert.equal(normal.automaticActions, false);
  assert.equal(normal.sampleFlag, 'burst');
  assert.equal(normal.observedAt, iso(T0));

  const first = obs.observe({ nearCapMs: 30 * MIN, dailyTotalGB: 10, concurrency: 2 }, T0 + MIN);
  assert.equal(first.verdict, 'observe');
  assert.deepEqual(first.suggestions.map((s) => s.action), ['observe']);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].type, 'high-load');
  assert.equal(first.events[0].action, 'observe');
  assert.equal(first.events[0].enforced, false);
  assert.deepEqual(first.highLoad, { detected: true, recorded: true, deduped: false });
  assert.equal(first.enforced, false);
  assert.deepEqual(first.actionsExecuted, []);
  let snap = obs.snapshot();
  assert.equal(snap.observations, 2);
  assert.equal(snap.recordedHighLoadEvents, 1);
  assert.equal(snap.suppressedHighLoadEvents, 0);
  assert.equal(snap.lastHighLoadAt, iso(T0 + MIN));
  assert.deepEqual(snap.highLoadEvents, [{ at: iso(T0 + MIN), nearCapMs: 30 * MIN }]);

  const deduped = obs.observe({ nearCapMs: 45 * MIN }, T0 + 30 * MIN);
  assert.equal(deduped.verdict, 'observe');
  assert.deepEqual(deduped.events, []);
  assert.deepEqual(deduped.highLoad, { detected: true, recorded: false, deduped: true });
  snap = obs.snapshot();
  assert.equal(snap.recordedHighLoadEvents, 1);
  assert.equal(snap.suppressedHighLoadEvents, 1);
  assert.equal(snap.highLoadEvents.length, 1);

  const again = obs.observe({ nearCapMs: 31 * MIN }, T0 + MIN + 60 * MIN);
  assert.equal(again.verdict, 'observe');
  assert.equal(again.highLoad.recorded, true);
  assert.equal(again.events.length, 1);
  snap = obs.snapshot();
  assert.equal(snap.observations, 4);
  assert.equal(snap.recordedHighLoadEvents, 2);
  assert.equal(snap.suppressedHighLoadEvents, 1);
  assert.equal(snap.highLoadEvents.length, 2);
  assert.equal(snap.lastHighLoadAt, iso(T0 + MIN + 60 * MIN));

  const snapCopy = obs.snapshot();
  snapCopy.thresholds.nearCapMs = 1;
  snapCopy.highLoadEvents[0].nearCapMs = 999;
  snapCopy.highLoadEvents.push({ at: 'forged', nearCapMs: 0 });
  const snapCheck = obs.snapshot();
  assert.equal(snapCheck.thresholds.nearCapMs, 30 * MIN);
  assert.equal(snapCheck.highLoadEvents.length, 2);
  assert.equal(snapCheck.highLoadEvents[0].nearCapMs, 30 * MIN);

  assert.deepEqual(obs.reset(), createFairUseObserver(CFG).snapshot());
  const afterReset = obs.observe({ nearCapMs: 30 * MIN }, T0);
  assert.equal(afterReset.highLoad.recorded, true);
  assert.equal(obs.snapshot().recordedHighLoadEvents, 1);
});

test('createFairUseObserver: 数小时高负载/单日>100GB 仅 notify+manual-review，不自动处置', () => {
  const CFG = { nearCapMs: 30 * MIN, cooldownMs: 60 * MIN, heavySustainedMs: 2 * HOUR, dailyTotalGB: 100, maxConcurrency: 4, maxReconnectPerMinute: 3 };
  const obs = createFairUseObserver(CFG);

  const heavy = obs.observe({ highLoadMs: 2 * HOUR, dailyTotalGB: 10, concurrency: 1, reconnectPerMinute: 0 }, T0);
  assert.equal(heavy.verdict, 'manual-review');
  assert.deepEqual(heavy.suggestions.map((s) => s.action), ['notify', 'manual-review']);
  assert.equal(heavy.events.length, 1);
  assert.equal(heavy.events[0].type, 'manual-review');
  assert.equal(heavy.events[0].requiresManualReview, true);
  assert.equal(heavy.events[0].enforced, false);
  assert.match(heavy.suggestions[0].reason, /连续高负载/);
  assert.match(heavy.suggestions[1].reason, /仅人工核实/);
  assert.match(heavy.suggestions[1].reason, /不自动停服/);
  assert.match(heavy.suggestions[1].reason, /不自动扣额/);
  assert.ok(!heavy.suggestions.some((s) => s.action === 'limit-new-connections'));
  assert.equal(heavy.enforced, false);
  assert.deepEqual(heavy.actionsExecuted, []);
  assert.equal(heavy.highLoad.detected, false);

  const below = obs.observe({ highLoadMs: 2 * HOUR - 1, dailyTotalGB: 10 }, T0 + MIN);
  assert.equal(below.verdict, 'normal');
  assert.deepEqual(below.suggestions.map((s) => s.action), ['normal']);

  const exactDaily = obs.observe({ dailyTotalGB: 100, concurrency: 4, reconnectPerMinute: 3 }, T0 + 2 * MIN);
  assert.equal(exactDaily.verdict, 'normal');
  const overDaily = obs.observe({ dailyTotalGB: 100.5 }, T0 + 3 * MIN);
  assert.equal(overDaily.verdict, 'manual-review');
  assert.deepEqual(overDaily.events.map((e) => e.type), ['manual-review']);
  assert.match(overDaily.events[0].reasons.join(' '), /100\.5GB/);
  assert.deepEqual(overDaily.suggestions.map((s) => s.action), ['notify', 'manual-review']);
  assert.match(overDaily.suggestions[0].reason, /人工核实/);
  assert.equal(overDaily.enforced, false);
  assert.deepEqual(overDaily.actionsExecuted, []);
});

test('createFairUseObserver: 异常并发/重连只建议限制新连接并保护已有会话；阈值可配', () => {
  const CFG = { nearCapMs: 30 * MIN, cooldownMs: 60 * MIN, heavySustainedMs: 2 * HOUR, dailyTotalGB: 100, maxConcurrency: 4, maxReconnectPerMinute: 3 };
  const obs = createFairUseObserver(CFG);
  const concurrency = obs.observe({ concurrency: 5, reconnectPerMinute: 3 }, T0);
  assert.equal(concurrency.verdict, 'limit-new-connections');
  assert.deepEqual(concurrency.suggestions.map((s) => s.action), ['limit-new-connections']);
  assert.equal(concurrency.suggestions[0].onlyNewConnections, true);
  assert.equal(concurrency.suggestions[0].preserveExistingSessions, true);
  assert.match(concurrency.suggestions[0].reason, /保护已有会话/);
  assert.equal(concurrency.events[0].type, 'abnormal-connections');
  assert.equal(concurrency.events[0].action, 'limit-new-connections');
  assert.equal(concurrency.events[0].onlyNewConnections, true);
  assert.equal(concurrency.events[0].preserveExistingSessions, true);
  assert.equal(concurrency.events[0].enforced, false);
  assert.equal(concurrency.enforced, false);
  assert.deepEqual(concurrency.actionsExecuted, []);
  assert.equal(concurrency.highLoad.detected, false);

  const reconnect = obs.observe({ concurrency: 4, reconnectPerMinute: 4 }, T0 + MIN);
  assert.equal(reconnect.verdict, 'limit-new-connections');
  assert.deepEqual(reconnect.suggestions.map((s) => s.action), ['limit-new-connections']);
  assert.match(reconnect.suggestions[0].reason, /重连速率/);
  assert.equal(reconnect.suggestions[0].onlyNewConnections, true);

  const combined = obs.observe({ nearCapMs: 2 * HOUR, dailyTotalGB: 100.1, concurrency: 9, reconnectPerMinute: 1 }, T0 + 4 * HOUR);
  assert.equal(combined.verdict, 'manual-review');
  assert.deepEqual(combined.suggestions.map((s) => s.action), ['observe', 'notify', 'manual-review', 'limit-new-connections']);
  assert.deepEqual(combined.events.map((e) => e.type), ['high-load', 'manual-review', 'abnormal-connections']);
  assert.equal(combined.enforced, false);
  assert.deepEqual(combined.actionsExecuted, []);

  const small = createFairUseObserver({ nearCapMs: 1000, cooldownMs: 5000, heavySustainedMs: 10000, dailyTotalGB: 2, maxConcurrency: 1, maxReconnectPerMinute: 0.5 });
  assert.deepEqual(small.thresholds, { nearCapMs: 1000, cooldownMs: 5000, heavySustainedMs: 10000, dailyTotalGB: 2, maxConcurrency: 1, maxReconnectPerMinute: 0.5 });
  assert.equal(small.observe({ nearCapMs: 999 }, 0).verdict, 'normal');
  assert.equal(small.observe({ nearCapMs: 1000 }, 1).verdict, 'observe');
  assert.equal(small.observe({ nearCapMs: 999 }, 2).verdict, 'normal');
  const tiny = small.observe({ concurrency: 1.5, reconnectPerMinute: 0.6 }, 3);
  assert.equal(tiny.verdict, 'limit-new-connections');
  assert.match(tiny.suggestions[0].reason, /并发 1\.5 超过 1/);
  assert.match(tiny.suggestions[0].reason, /重连速率 0\.6/);
});

const MIGRATION_RECORDS = deepFreeze([
  { type: 'base-subscription', id: 'sub-12', paidMonths: 12, startAt: '2026-01-01T00:00:00.000Z', endAt: '2027-01-01T00:00:00.000Z', amountCents: 6000 },
  { type: 'base-subscription', id: 'sub-1', paidMonths: 1, startAt: '2026-12-01T00:00:00.000Z', endAt: '2027-01-01T00:00:00.000Z', amountCents: 500 },
  { type: 'traffic-pack', id: 'pack-used', status: 'used', amountCents: 1000, bytes: 5 * GB },
  { type: 'traffic-pack', id: 'pack-unused', status: 'unused', amountCents: 1500, bytes: 10 * GB },
  { type: 'traffic-pack', id: 'pack-prepaid', status: 'prepaid', amountCents: 2000 },
  { type: 'traffic-pack', id: 'pack-retained', status: 'retained', amountCents: 700 },
  { type: 'traffic-pack', id: 'pack-refunding', status: 'refunding', amountCents: 800 },
  { type: 'order', id: 'order-unpaid', status: 'unpaid', quotedAmountCents: 700, paidAmountCents: 0 },
  { type: 'order', id: 'order-pending', status: 'paid-pending-review', quotedAmountCents: 700, paidAmountCents: 800 },
  { type: 'order', id: 'order-refund', status: 'refund-requested', quotedAmountCents: 1200, paidAmountCents: 1000 },
  { type: 'retention', id: 'retention-3m', months: 3, boundTo: 'sub-12' },
  { type: 'special-grant', id: 'special-1', reason: 'trial' },
  { type: 'e2ee-enabled', id: 'e2ee-1', enabledSince: '2026-02-01' },
  { type: 'mystery-future-record', id: 'future-1', payload: { keep: true } },
]);

test('rehearseMigration: 分类规则、整数分合计、保留主张与人工清单', () => {
  const frozenBefore = structuredClone(MIGRATION_RECORDS);
  const result = rehearseMigration(MIGRATION_RECORDS);
  assert.deepEqual(MIGRATION_RECORDS, frozenBefore, '输入记录必须保持不变');
  assert.equal(result.readOnly, true);
  assert.equal(result.confirmed, false);
  assert.match(result.digest, /^[0-9a-f]{64}$/);
  assert.equal(result.summary.itemCount, MIGRATION_RECORDS.length);
  assert.deepEqual(result.summary.countsByType, {
    'base-subscription': 2, 'traffic-pack': 5, order: 3, retention: 1, 'special-grant': 1, 'e2ee-enabled': 1, unknown: 1,
  });
  assert.equal(result.summary.paidTotalCents, 14300);
  assert.equal(Number.isInteger(result.summary.paidTotalCents), true);
  assert.deepEqual(result.summary.paidBreakdownCents, { baseSubscription: 6500, trafficPacks: 6000, orders: 1800 });
  assert.equal(result.summary.manualDecisionCount, 6);
  assert.equal(result.items.length, MIGRATION_RECORDS.length);

  const items = result.items;
  items.forEach((item, i) => assert.equal(item.index, i));

  for (const i of [0, 1]) {
    const item = items[i];
    assert.equal(item.type, 'base-subscription');
    assert.equal(item.action, 'retain-paid-term');
    assert.equal(item.needsManualDecision, true);
    assert.match(item.reason, /完整保留/);
    assert.match(item.reason, /未确认前不生效/);
    assert.deepEqual(item.proposal, { kind: 'remaining-term-new-feature', confirmed: false, effective: false });
  }
  assert.equal(items[0].paidMonths, 12);
  assert.equal(items[0].amountCents, 6000);
  assert.equal(items[0].startAt, '2026-01-01T00:00:00.000Z');
  assert.equal(items[0].endAt, '2027-01-01T00:00:00.000Z');
  assert.equal(items[1].paidMonths, 1);
  assert.equal(items[1].amountCents, 500);

  assert.equal(items[2].action, 'retain-used-pack');
  assert.equal(items[2].needsManualDecision, undefined);
  assert.match(items[2].reason, /已使用流量包/);
  assert.equal(items[2].bytes, 5 * GB);

  assert.equal(items[3].action, 'manual-choice-convert-or-refund');
  assert.equal(items[3].needsManualDecision, true);
  assert.deepEqual(items[3].manualOptions, ['convert-to-service-term', 'refund']);
  assert.match(items[3].reason, /折算服务期或退款/);
  assert.match(items[3].reason, /人工选择/);
  assert.match(items[3].reason, /确认前保留原记录/);
  assert.equal(items[3].amountCents, 1500);

  assert.equal(items[4].action, 'retain-prepaid-pack');
  assert.match(items[4].reason, /预购流量包保留原记录/);
  assert.equal(items[5].action, 'retain-retained-pack');
  assert.match(items[5].reason, /留存/);
  assert.equal(items[6].action, 'keep-refunding-state');
  assert.match(items[6].reason, /退款中/);
  for (const i of [4, 5, 6]) assert.equal(items[i].needsManualDecision, undefined);

  assert.equal(items[7].action, 'keep-unpaid-order');
  assert.equal(items[7].needsManualDecision, undefined);
  assert.match(items[7].reason, /未支付/);
  assert.equal(items[7].quotedAmountCents, 700);
  assert.equal(items[7].paidAmountCents, 0);

  assert.equal(items[8].action, 'retain-paid-order-pending-review');
  assert.equal(items[8].needsManualDecision, true);
  assert.match(items[8].reason, /不按新价重算/);
  assert.equal(items[8].quotedAmountCents, 700);
  assert.equal(items[8].paidAmountCents, 800);
  assert.equal(items[9].action, 'keep-refund-requested');
  assert.equal(items[9].needsManualDecision, true);
  assert.match(items[9].reason, /退款申请中/);
  assert.equal(items[9].quotedAmountCents, 1200);
  assert.equal(items[9].paidAmountCents, 1000);

  assert.equal(items[10].action, 'preserve-retention-binding');
  assert.match(items[10].reason, /保留期绑定完整保留/);
  assert.match(items[10].reason, /不丢失/);
  assert.equal(items[10].needsManualDecision, undefined);
  assert.equal(items[11].action, 'preserve-special-grant');
  assert.match(items[11].reason, /不自动转为收费档/);
  assert.equal(items[11].needsManualDecision, undefined);
  assert.equal(items[12].action, 'preserve-e2ee');
  assert.match(items[12].reason, /不降级/);
  assert.match(items[12].reason, /不重置/);
  assert.equal(items[12].needsManualDecision, undefined);

  const unknown = items[13];
  assert.equal(unknown.type, 'unknown');
  assert.equal(unknown.originalType, 'mystery-future-record');
  assert.equal(unknown.action, 'manual-review-unknown-record');
  assert.equal(unknown.needsManualDecision, true);
  assert.match(unknown.reason, /未知记录类型/);
  assert.match(unknown.reason, /人工清单/);
  assert.match(unknown.reason, /不丢弃/);

  assert.equal(result.differences.length, 3);
  assert.deepEqual(result.differences.map((d) => d.index).sort((a, b) => a - b), [0, 1, 3]);
  for (const diff of result.differences) {
    assert.equal(diff.applied, false);
    assert.equal(diff.confirmed, false);
  }
  const baseDiff = result.differences.find((d) => d.index === 0);
  assert.equal(baseDiff.kind, 'remaining-term-benefit-proposal');
  assert.equal(baseDiff.effective, false);
  const packDiff = result.differences.find((d) => d.index === 3);
  assert.equal(packDiff.kind, 'unused-pack-candidate-outcomes');
  assert.equal(packDiff.status, 'unused');
  assert.equal(packDiff.retainedUntilConfirmed, true);
  assert.deepEqual(packDiff.options.map((o) => o.action), ['convert-to-service-term', 'refund']);
  assert.ok(packDiff.options.every((o) => o.effective === false));

  assert.equal(result.rollbackBasis.length, MIGRATION_RECORDS.length);
  result.rollbackBasis.forEach((entry, i) => {
    assert.equal(entry.index, i);
    assert.equal(entry.basis, 'original-record-retained');
    assert.deepEqual(entry.appliedChanges, []);
    assert.deepEqual(entry.original, MIGRATION_RECORDS[i]);
  });
});

test('rehearseMigration: 重复调用深度相等、摘要稳定、输入冻结未变、键序不影响摘要', () => {
  const before = structuredClone(MIGRATION_RECORDS);
  const first = rehearseMigration(MIGRATION_RECORDS);
  const second = rehearseMigration(MIGRATION_RECORDS);
  assert.deepEqual(second, first);
  assert.equal(second.digest, first.digest);
  assert.deepEqual(MIGRATION_RECORDS, before);

  const a = rehearseMigration([{ type: 'retention', months: 3, id: 'r-1', meta: { b: 2, a: 1 } }]);
  const b = rehearseMigration([{ meta: { a: 1, b: 2 }, id: 'r-1', months: 3, type: 'retention' }]);
  assert.equal(a.digest, b.digest);
  assert.notEqual(a.digest, rehearseMigration([{ type: 'retention', months: 4, id: 'r-1' }]).digest);

  const sourceA = [{ type: 'retention', id: 'r-2' }];
  const sourceB = [{ id: 'r-2', type: 'retention' }];
  assert.equal(rehearseMigration(sourceA).digest, rehearseMigration(sourceB).digest);
});

test('rehearseMigration: options.approve 只做预演标记，不改外部记录、confirmed 恒 false', () => {
  const before = structuredClone(MIGRATION_RECORDS);
  const baseline = rehearseMigration(MIGRATION_RECORDS);
  const approved = rehearseMigration(MIGRATION_RECORDS, { approve: true });
  assert.deepEqual(MIGRATION_RECORDS, before);
  assert.equal(approved.readOnly, true);
  assert.equal(approved.confirmed, false);
  assert.equal(approved.approvalPreview.requested, true);
  assert.equal(approved.approvalPreview.applied, false);
  assert.equal(approved.approvalPreview.confirmed, false);
  assert.deepEqual(approved.approvalPreview.markedItemIndexes, [0, 1, 3, 8, 9, 13]);
  assert.deepEqual(approved.summary, baseline.summary);
  assert.notEqual(approved.digest, baseline.digest);
  approved.items.forEach((item, i) => {
    if (baseline.items[i].needsManualDecision) assert.equal(item.approvedInRehearsal, true);
    else assert.equal(item.approvedInRehearsal, undefined);
    const { approvedInRehearsal, ...rest } = item;
    assert.deepEqual(rest, baseline.items[i]);
  });

  const partial = rehearseMigration(MIGRATION_RECORDS, { approve: [3, 13, 99, -1, 1.5] });
  assert.deepEqual(partial.approvalPreview.markedItemIndexes, [3, 13]);
  assert.equal(partial.items[3].approvedInRehearsal, true);
  assert.equal(partial.items[13].approvedInRehearsal, true);
  assert.equal(partial.items[0].approvedInRehearsal, undefined);
  assert.equal(partial.confirmed, false);
  assert.deepEqual(MIGRATION_RECORDS, before);
  assert.deepEqual(rehearseMigration(MIGRATION_RECORDS), baseline);
});

test('rehearseMigration: 非法金额/缺失实付/未知状态/非对象记录不丢且不计入已付合计', () => {
  const messy = [
    { type: 'base-subscription', paidMonths: 2, amountCents: 12.5 },
    { type: 'traffic-pack', status: 'unused', amountCents: -100 },
    { type: 'order', status: 'paid-pending-review', quotedAmountCents: 700 },
    { type: 'order', status: 'unpaid', quotedAmountCents: 700, paidAmountCents: 500 },
    { type: 'traffic-pack', status: 'mystery', amountCents: 300 },
    { type: 'order', status: 'mystery-order', quotedAmountCents: 700, paidAmountCents: 500 },
    null,
    { type: 'e2ee-enabled', amountCents: 'not-money' },
  ];
  const before = structuredClone(messy);
  const result = rehearseMigration(messy);
  assert.deepEqual(messy, before);
  assert.equal(result.summary.itemCount, 8);
  assert.equal(result.summary.paidTotalCents, 0);
  assert.deepEqual(result.summary.paidBreakdownCents, { baseSubscription: 0, trafficPacks: 0, orders: 0 });
  assert.deepEqual(result.summary.countsByType, {
    'base-subscription': 1, 'traffic-pack': 2, order: 3, retention: 0, 'special-grant': 0, 'e2ee-enabled': 1, unknown: 1,
  });
  const items = result.items;
  assert.equal(items[0].action, 'retain-paid-term');
  assert.equal(items[0].amountCents, null);
  assert.equal(items[0].needsManualDecision, true);
  assert.match(items[0].reason, /未计入已付合计/);
  assert.match(items[0].reason, /人工核实/);
  assert.equal(items[1].action, 'manual-choice-convert-or-refund');
  assert.equal(items[1].amountCents, null);
  assert.equal(items[1].needsManualDecision, true);
  assert.match(items[1].reason, /未计入已付合计/);
  assert.equal(items[2].action, 'retain-paid-order-pending-review');
  assert.equal(items[2].paidAmountCents, null);
  assert.equal(items[2].needsManualDecision, true);
  assert.match(items[2].reason, /未计入已付合计/);
  assert.equal(items[3].action, 'keep-unpaid-order');
  assert.equal(items[3].needsManualDecision, true);
  assert.match(items[3].reason, /却带有正数 paidAmountCents/);
  assert.equal(items[4].action, 'manual-review-pack-status');
  assert.equal(items[4].needsManualDecision, true);
  assert.match(items[4].reason, /流量包状态未知/);
  assert.match(items[4].reason, /未计入已付合计/);
  assert.equal(items[5].action, 'manual-review-order-status');
  assert.equal(items[5].needsManualDecision, true);
  assert.equal(items[6].type, 'unknown');
  assert.equal(items[6].action, 'manual-review-unknown-record');
  assert.equal(items[6].needsManualDecision, true);
  assert.equal(items[6].malformed, true);
  assert.equal(items[6].originalType, null);
  assert.equal(items[7].action, 'preserve-e2ee');
  assert.equal(items[7].needsManualDecision, undefined);
  assert.equal(result.rollbackBasis[6].original, null);
  assert.equal(result.summary.manualDecisionCount, 7);
  assert.throws(() => rehearseMigration(null), TypeError);
});

test('formatPriceCents: 整数分展示无浮点误差', () => {
  assert.equal(formatPriceCents(500), '¥5.00');
  assert.equal(formatPriceCents(700), '¥7.00');
  assert.equal(formatPriceCents(12345), '¥123.45');
  assert.equal(formatPriceCents(0), '¥0.00');
  assert.equal(formatPriceCents(123, 'USD'), 'USD 1.23');
  for (const bad of [null, undefined, -1, 12.5, NaN, '500']) assert.equal(formatPriceCents(bad), '未知');
});
