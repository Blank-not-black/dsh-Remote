'use strict';
/**
 * 中转套餐策略实验核心（纯 CommonJS、无 IO、无依赖、确定性）。
 * 实验策略，未接入生产结算/权益变更，新档价格/阈值仅拟议未生效。
 * legacy-basic 仅描述现行旧档（5 元/服务月、5GB 上下行合计、可加流量包）；unlimited-v1 为拟议实验档
 * （约 7 元/服务月、无常规月流量上限但不保底速率、每资格共享峰值 20Mbps、动态公平限速、建议初期 100 名额仅参考；
 * experimental:true，effective:false）。缺失/未知版本一律 unknown，绝不默认不限量；价格只取 grant/订单显式值。
 * 公平观察只回建议、不执行动作；迁移预演只读、不写订单、不折算/退款/换档。金额一律整数分。
 */
const crypto = require('node:crypto');
const GB = 1024 ** 3, HOUR = 60 * 60 * 1000, MIN = 60 * 1000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v); const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const readCount = (v) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null); const readNumber = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const labelOf = (v) => (v === undefined || v === null || v === '' ? '缺失' : String(v));
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}
const PLAN_POLICIES = deepFreeze({
  'legacy-basic': {
    planId: 'legacy-basic', label: '现行旧档（基础）', experimental: false, effective: true, priceCentsPerServiceMonth: 500,
    quota: { mode: 'metered-shared', monthlyCapBytes: 5 * GB, uplinkDownlinkShared: true, trafficPacks: true },
    speed: { peakMbpsPerEntitlement: null, guaranteedMbps: null, dynamicFairUse: false, text: '按现行规则，不承诺保底速率' },
    eligibility: { e2ee: true, files: true, realtimeVideo: true },
    notes: ['仅描述现行旧档：5 元/服务月、5GB 上行+下行合计、有月度额度、可加流量包；实际金额与额度以 grant/订单为准。'],
  },
  'unlimited-v1': {
    planId: 'unlimited-v1', label: '拟议新档（实验，未生效）', experimental: true, effective: false,
    proposedPriceCentsPerServiceMonth: 700, suggestedInitialSeats: 100,
    quota: { mode: 'fair-use-no-regular-cap', monthlyCapBytes: null, uplinkDownlinkShared: true, trafficPacks: false },
    speed: { peakMbpsPerEntitlement: 20, guaranteedMbps: null, dynamicFairUse: true, text: '不保底速率；每资格共享峰值 20Mbps；动态公平限速（拟议未生效）' },
    eligibility: { e2ee: true, files: true, realtimeVideo: true },
    notes: ['拟议约 7 元/服务月，仅参考未生效；无常规月流量上限但不保底速率，受动态公平限速约束。', '建议初期 100 名额仅参考，不是承诺或硬上限；实际价格只取 grant/订单。'],
  },
  unknown: {
    planId: 'unknown', label: '未知套餐', experimental: false, effective: false,
    quota: { mode: 'unknown', monthlyCapBytes: null, uplinkDownlinkShared: null, trafficPacks: null },
    speed: { peakMbpsPerEntitlement: null, guaranteedMbps: null, dynamicFairUse: null, text: '未知' },
    eligibility: { e2ee: null, files: null, realtimeVideo: null },
    notes: ['缺少或无法识别的显式 policyVersion/planId：不默认不限量，不假设为 0GB、免费或旧档额度。'],
  },
});
function toMillis(value) {
  if (value === undefined || value === null || value === '') return null;
  const ms = typeof value === 'number' ? value : value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : null;
}
const toIso = (value) => { const ms = toMillis(value); return ms === null ? null : new Date(ms).toISOString(); };
function selectPlanId(grant) {
  if (!isObj(grant)) return { planId: 'unknown', reason: 'invalid-grant' };
  const version = grant.policyVersion, plan = grant.planId;
  const hasV = version !== undefined && version !== null && version !== '', hasP = plan !== undefined && plan !== null && plan !== '';
  if (!hasV && !hasP) return { planId: 'unknown', reason: 'missing-policy-version' };
  const values = [hasV ? version : undefined, hasP ? plan : undefined].filter((v) => v !== undefined);
  const known = (v) => typeof v === 'string' && v !== 'unknown' && Object.prototype.hasOwnProperty.call(PLAN_POLICIES, v);
  if (!values.every(known)) return { planId: 'unknown', reason: 'unrecognized-policy-version' };
  if (new Set(values).size !== 1) return { planId: 'unknown', reason: 'conflicting-policy-version' };
  return { planId: values[0], reason: null };
}
function resolvePrice(grant) {
  const g = isObj(grant) ? grant : {}, order = isObj(g.order) ? g.order : {};
  const candidates = [['grant.priceCentsPerServiceMonth', g.priceCentsPerServiceMonth], ['grant.priceCents', g.priceCents], ['order.amountCents', order.amountCents], ['grant.amountCents', g.amountCents]];
  for (const [source, raw] of candidates) {
    const amountCents = readCount(raw);
    if (amountCents !== null) {
      const currency = typeof g.currency === 'string' && g.currency ? g.currency : typeof order.currency === 'string' && order.currency ? order.currency : null;
      return { amountCents, currency, source, inferred: false };
    }
  }
  return { amountCents: null, currency: null, source: null, inferred: false, note: '未从 grant/订单取得价格，不做推断' };
}
function resolveEligibility(base, grant) {
  const explicit = [grant.eligibility, grant.entitlements, grant.features].find(isObj) || {}, out = {};
  for (const key of ['e2ee', 'files', 'realtimeVideo']) {
    if (base.planId === 'unknown') out[key] = 'unknown';
    else if (typeof explicit[key] === 'boolean') out[key] = explicit[key] ? 'eligible' : 'ineligible';
    else out[key] = base.eligibility[key] === true ? 'eligible' : 'unknown';
  }
  return out;
}
/** 按显式 policyVersion/planId 识别并返回归一化描述、能力与 grant/订单价格。 */
function resolvePlanPolicy(grant) {
  const g = isObj(grant) ? grant : {}, picked = selectPlanId(g), base = PLAN_POLICIES[picked.planId];
  const out = { planId: picked.planId, known: picked.planId !== 'unknown', reason: picked.reason, requested: { policyVersion: g.policyVersion ?? null, planId: g.planId ?? null },
    label: base.label, experimental: base.experimental, effective: base.effective, quota: { ...base.quota }, speed: { ...base.speed }, eligibility: resolveEligibility(base, g), price: resolvePrice(g), notes: [...base.notes] };
  if (base.suggestedInitialSeats !== undefined) out.suggestedInitialSeats = base.suggestedInitialSeats;
  if (base.priceCentsPerServiceMonth !== undefined) out.referencePriceCentsPerServiceMonth = base.priceCentsPerServiceMonth;
  if (base.proposedPriceCentsPerServiceMonth !== undefined) out.proposedPriceCentsPerServiceMonth = base.proposedPriceCentsPerServiceMonth;
  return out;
}
const grantReadFailed = (g) => Boolean(g.readFailed || g.statsError || g.usageReadFailed || (isObj(g.usage) && (g.usage.readFailed || g.usage.error)) || (isObj(g.stats) && (g.stats.readFailed || g.stats.error)));
function extractUsage(grant) {
  const g = isObj(grant) ? grant : {};
  if (grantReadFailed(g)) return { status: 'unavailable', readFailed: true, uplinkBytes: null, downlinkBytes: null, totalBytes: null };
  const u = [g.usage, g.usageStats, g.stats].find(isObj) || {};
  const up = readCount(u.uplinkBytes ?? u.upBytes ?? g.uplinkBytes), down = readCount(u.downlinkBytes ?? u.downBytes ?? g.downlinkBytes);
  let total = readCount(u.totalBytes ?? u.usedBytes ?? g.usedBytes ?? g.totalUsedBytes);
  if (total === null && up !== null && down !== null && Number.isSafeInteger(up + down)) total = up + down;
  const any = up !== null || down !== null || total !== null;
  return { status: !any ? 'unknown' : up !== null && down !== null && total !== null ? 'known' : 'partial', readFailed: false, uplinkBytes: up, downlinkBytes: down, totalBytes: total };
}
function extractQuota(grant, scope) {
  const g = isObj(grant) ? grant : {}, q = isObj(g.quota) ? g.quota : {};
  if (scope === 'uplink') return readCount(q.uplinkBytes ?? q.upBytes ?? g.uplinkQuotaBytes);
  if (scope === 'downlink') return readCount(q.downlinkBytes ?? q.downBytes ?? g.downlinkQuotaBytes);
  return readCount(q.totalBytes ?? q.bytes ?? g.quotaBytes ?? g.monthlyQuotaBytes ?? g.totalQuotaBytes);
}
function normalizeScope(scope) {
  if (scope === undefined || scope === null || scope === '' || ['all', 'total', 'combined'].includes(scope)) return 'all';
  if (scope === 'uplink' || scope === 'up') return 'uplink';
  if (scope === 'downlink' || scope === 'down') return 'downlink';
  return null;
}
/** 返回 has-remaining | exhausted | unlimited | unknown；unlimited 仅限显式新档且统计未失败。 */
function quotaStatus(grant, options = {}) {
  const g = isObj(grant) ? grant : {}, scope = normalizeScope(isObj(options) ? options.scope : undefined);
  if (!scope || grantReadFailed(g)) return 'unknown';
  const policy = resolvePlanPolicy(g);
  if (policy.planId === 'unlimited-v1') return 'unlimited';
  if (policy.planId !== 'legacy-basic') return 'unknown';
  const usage = extractUsage(g), quotaBytes = extractQuota(g, scope);
  const usedBytes = scope === 'uplink' ? usage.uplinkBytes : scope === 'downlink' ? usage.downlinkBytes : usage.totalBytes;
  if (quotaBytes === null || usedBytes === null) return 'unknown';
  return usedBytes < quotaBytes ? 'has-remaining' : 'exhausted';
}
function resolvePeriod(g, now) {
  const p = isObj(g.period) ? g.period : {};
  const startAt = toIso(g.startAt ?? g.periodStart ?? g.start ?? p.startAt ?? p.start), endAt = toIso(g.endAt ?? g.periodEnd ?? g.end ?? p.endAt ?? p.end), nowMs = toMillis(now);
  let phase = 'unknown';
  if (nowMs !== null && (startAt !== null || endAt !== null)) {
    const startMs = startAt === null ? -Infinity : Date.parse(startAt), endMs = endAt === null ? Infinity : Date.parse(endAt);
    phase = nowMs < startMs ? 'upcoming' : nowMs >= endMs ? 'ended' : 'active';
  }
  return { startAt, endAt, phase };
}
const readCurrentRate = (g) => { const u = isObj(g.usage) ? g.usage : {}; return readNumber(g.currentRateMbps ?? g.rateMbps ?? g.observedMbps ?? u.currentRateMbps ?? u.rateMbps); };
/** 权益展示视图：方案版本、起止、计量、限速、资格、兼容降级与平台范围；不写任何状态。 */
function buildEntitlementView(grant, options = {}) {
  const g = isObj(grant) ? grant : {}, opts = isObj(options) ? options : {}, policy = resolvePlanPolicy(g), usage = extractUsage(g), rate = readCurrentRate(g);
  const platform = String(opts.platform ?? g.platform ?? '').toLowerCase(), harmony = platform === 'harmonyos';
  const degraded = policy.planId === 'unlimited-v1' && opts.clientUnderstandsPlans === false;
  const base = {
    planVersion: policy.planId, planLabel: degraded ? '新套餐（当前客户端暂不支持）' : policy.label, status: policy.planId === 'unknown' ? 'unknown' : policy.experimental ? 'experimental-proposed' : 'current',
    experimental: policy.experimental, effective: policy.effective, asOf: toIso(opts.now), period: resolvePeriod(g, opts.now), price: policy.price, extensionUi: harmony ? false : null, publicDirect: harmony ? false : null,
    platformScope: { platform: harmony ? 'harmonyos' : platform || 'default', standaloneFiling: harmony, relayEntitlementsAffected: false, note: harmony ? '单独备案范围：extensionUi=false、publicDirect=false；既有中转权益不变。' : '未限定单独备案范围；本模块不改变既有中转权益。' },
  };
  const usageOut = (extra = {}) => ({ status: usage.status, uplinkBytes: usage.uplinkBytes, downlinkBytes: usage.downlinkBytes, totalBytes: usage.totalBytes, ...extra });
  const speedOut = () => ({ ...policy.speed, currentRateMbps: rate, unit: 'Mbps' });
  if (degraded) return {
    ...base, compatibility: { supported: false, mode: 'safe-degrade', knownPlan: 'unlimited-v1', notice: '当前客户端尚不支持该套餐版本，已安全降级显示：相关字段为未知，请升级客户端后查看。' },
    metering: { mode: 'degraded', status: 'unknown', label: '当前客户端暂不支持展示该套餐计量信息（未知）', showQuota: false, showRemaining: false }, usage: usageOut({ currentRateMbps: null }),
    speed: { peakMbpsPerEntitlement: null, guaranteedMbps: null, dynamicFairUse: null, currentRateMbps: null, unit: 'Mbps', text: '未知（当前客户端暂不支持该套餐）' },
    eligibility: { e2ee: 'unknown', files: 'unknown', realtimeVideo: 'unknown' }, notices: ['旧客户端兼容：仅展示兼容提示，不呈现未识别的权益承诺。'],
  };
  if (policy.planId === 'unlimited-v1') return {
    ...base, compatibility: { supported: true, mode: 'native', notice: null },
    metering: { mode: 'fair-use-no-regular-cap', label: '无常规月流量上限；不保底速率，动态公平限速（拟议未生效）', showQuota: false, showRemaining: false, trafficPacks: false },
    usage: usageOut({ currentRateMbps: rate, label: '累计用量（上行 / 下行 / 合计）' }), speed: speedOut(), eligibility: policy.eligibility,
    notices: ['实验策略：新档未生效，仅显示累计用量、当前速率与限速说明，额度字段不适用。', '累计用量仅含实际路径提供的数据；上下行合计共享限速。'],
  };
  if (policy.planId === 'legacy-basic') {
    const quotaBytes = extractQuota(g, 'all'), usedBytes = usage.totalBytes;
    let remainingBytes = null, status = 'unknown';
    if (quotaBytes !== null && usedBytes !== null) { remainingBytes = Math.max(0, quotaBytes - usedBytes); status = usedBytes < quotaBytes ? 'has-remaining' : 'exhausted'; }
    return {
      ...base, compatibility: { supported: true, mode: 'native', notice: null },
      metering: { mode: 'metered-shared', status, label: '月度额度 5GB，上行+下行合计；可加流量包（现行旧档）', showQuota: true, showRemaining: true, quotaBytes, usedBytes, remainingBytes, trafficPacks: true },
      usage: usageOut({ currentRateMbps: rate }), speed: speedOut(), eligibility: policy.eligibility,
      notices: usage.readFailed ? ['用量读取失败：额度状态显示未知，不按 0 或无限量处理。'] : [],
    };
  }
  return {
    ...base, compatibility: { supported: true, mode: 'unknown', notice: '套餐版本未知，相关字段显示为未知。' },
    metering: { mode: 'unknown', status: 'unknown', label: '未知', showQuota: false, showRemaining: false },
    usage: usageOut({ currentRateMbps: rate }), speed: speedOut(), eligibility: policy.eligibility,
    notices: ['套餐版本缺失或无法识别：不默认不限量，也不按 0GB 或免费处理。'],
  };
}
const policyIdOf = (value) => typeof value === 'string' ? resolvePlanPolicy({ planId: value }).planId
  : isObj(value) && (value.planId !== undefined || value.policyVersion !== undefined) ? resolvePlanPolicy(value).planId : 'unknown';
/** 归一化单资格用量：只统计实际路径提供的数据，入口/出口不重复计数由调用方保证；上下行共享限速与额度。 */
function normalizeUsage(sample) {
  const s = isObj(sample) ? sample : {};
  const entitlementId = typeof s.entitlementId === 'string' && s.entitlementId ? s.entitlementId : null;
  const windowStart = toIso(s.windowStart), windowEnd = s.windowEnd === undefined || s.windowEnd === null ? null : toIso(s.windowEnd), invalidFields = [];
  if (s.windowStart !== undefined && s.windowStart !== null && windowStart === null) invalidFields.push('windowStart');
  if (s.windowEnd !== undefined && s.windowEnd !== null && windowEnd === null) invalidFields.push('windowEnd');
  const readFailed = Boolean(s.readFailed);
  let status = 'unknown', uplinkBytes = null, downlinkBytes = null, totalBytes = null;
  if (!readFailed) {
    const take = (key) => { if (s[key] === undefined || s[key] === null) return null; const v = readCount(s[key]); if (v === null) invalidFields.push(key); return v; };
    uplinkBytes = take('uplinkBytes'); downlinkBytes = take('downlinkBytes');
    if (uplinkBytes !== null && downlinkBytes !== null) {
      if (Number.isSafeInteger(uplinkBytes + downlinkBytes)) { totalBytes = uplinkBytes + downlinkBytes; status = 'ok'; } else invalidFields.push('totalBytes');
    } else if (uplinkBytes !== null || downlinkBytes !== null) status = 'partial';
  }
  return {
    status, entitlementId, policy: policyIdOf(s.policy), windowStart, windowEnd, uplinkBytes, downlinkBytes, totalBytes, readFailed, invalidFields, sharedLimit: true,
    note: '仅统计实际路径提供的数据；入口与出口不重复计数由调用方保证；上行、下行与合计共享限速与额度。',
  };
}
const FAIR_USE_DEFAULTS = Object.freeze({ nearCapMs: 30 * MIN, cooldownMs: 30 * MIN, heavySustainedMs: 2 * HOUR, dailyTotalGB: 100, maxConcurrency: 12, maxReconnectPerMinute: 8 });
const HIGH_LOAD_LOG_LIMIT = 100;
function pickThreshold(config, keys, fallback) {
  for (const key of keys) { const v = config[key]; if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v; }
  return fallback;
}
function firstNonNeg(values) {
  for (const v of values) if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  return null;
}
/**
 * 公平使用观察器：只回建议，不执行动作；状态仅在闭包内。阈值可配（默认 FAIR_USE_DEFAULTS）。
 * 样本：nearCapMs（持续接近上限毫秒）、highLoadMs（可选，持续高负载毫秒）、dailyTotalGB（或 dailyBytes）、concurrency、reconnectPerMinute、flag（可选，原样回显）。
 */
function createFairUseObserver(config = {}) {
  const c = isObj(config) ? config : {};
  const thresholds = {
    nearCapMs: pickThreshold(c, ['nearCapMs', 'nearCapDurationMs'], FAIR_USE_DEFAULTS.nearCapMs), cooldownMs: pickThreshold(c, ['cooldownMs', 'highLoadCooldownMs', 'dedupeMs'], FAIR_USE_DEFAULTS.cooldownMs),
    heavySustainedMs: pickThreshold(c, ['heavySustainedMs', 'sustainedHeavyMs', 'heavyLoadMs'], FAIR_USE_DEFAULTS.heavySustainedMs), dailyTotalGB: pickThreshold(c, ['dailyTotalGB', 'dailyGB', 'maxDailyGB'], FAIR_USE_DEFAULTS.dailyTotalGB),
    maxConcurrency: pickThreshold(c, ['maxConcurrency', 'concurrencyLimit'], FAIR_USE_DEFAULTS.maxConcurrency), maxReconnectPerMinute: pickThreshold(c, ['maxReconnectPerMinute', 'reconnectLimit', 'reconnectRatePerMinute'], FAIR_USE_DEFAULTS.maxReconnectPerMinute),
  };
  let lastHighLoadMs = null, observations = 0, recordedHighLoadEvents = 0, suppressedHighLoadEvents = 0;
  const highLoadLog = [];
  function observe(sample, now) {
    const s = isObj(sample) ? sample : {}, explicitNow = toMillis(now), nowMs = explicitNow === null ? Date.now() : explicitNow;
    observations += 1;
    const nearCapMs = firstNonNeg([s.nearCapMs, s.nearLimitMs, s.sustainedNearCapMs]) ?? 0;
    const heavyMs = Math.max(nearCapMs, firstNonNeg([s.highLoadMs, s.sustainedHighLoadMs, s.heavyLoadMs]) ?? 0);
    let dailyGB = firstNonNeg([s.dailyTotalGB, s.dailyGb, s.dailyGB]);
    if (dailyGB === null) { const dailyBytes = readCount(s.dailyBytes); if (dailyBytes !== null) dailyGB = dailyBytes / GB; }
    const concurrency = firstNonNeg([s.concurrency, s.concurrentConnections, s.concurrent]);
    const reconnectRate = firstNonNeg([s.reconnectPerMinute, s.reconnectRatePerMinute, s.reconnectRate, s.reconnectsPerMinute]);
    const events = [], suggestions = [];
    let highLoad = { detected: false, recorded: false, deduped: false };
    if (nearCapMs >= thresholds.nearCapMs) {
      const deduped = lastHighLoadMs !== null && nowMs - lastHighLoadMs < thresholds.cooldownMs;
      if (!deduped) {
        lastHighLoadMs = nowMs; recordedHighLoadEvents += 1;
        highLoadLog.push({ at: new Date(nowMs).toISOString(), nearCapMs });
        if (highLoadLog.length > HIGH_LOAD_LOG_LIMIT) highLoadLog.shift();
        events.push({ type: 'high-load', continuousNearCapMs: nearCapMs, action: 'observe', enforced: false });
      } else suppressedHighLoadEvents += 1;
      highLoad = { detected: true, recorded: !deduped, deduped };
      suggestions.push({ action: 'observe', reason: '持续接近上限达到观察阈值：记录 high-load 事件（仅观察，不执行动作）' });
    }
    const reviewReasons = [];
    if (heavyMs >= thresholds.heavySustainedMs) reviewReasons.push(`连续高负载 ${(heavyMs / HOUR).toFixed(2)} 小时，达到 ${(thresholds.heavySustainedMs / HOUR).toFixed(2)} 小时阈值`);
    if (dailyGB !== null && dailyGB > thresholds.dailyTotalGB) reviewReasons.push(`单日 ${dailyGB}GB 超过 ${thresholds.dailyTotalGB}GB 阈值`);
    if (reviewReasons.length > 0) {
      events.push({ type: 'manual-review', reasons: [...reviewReasons], action: 'notify', requiresManualReview: true, enforced: false });
      suggestions.push({ action: 'notify', target: 'manual-review', reason: `${reviewReasons.join('；')}：建议通知并由人工核实` });
      suggestions.push({ action: 'manual-review', reason: '仅人工核实；不自动停服、不自动扣额、不自动限速' });
    }
    const connReasons = [];
    if (concurrency !== null && concurrency > thresholds.maxConcurrency) connReasons.push(`并发 ${concurrency} 超过 ${thresholds.maxConcurrency}`);
    if (reconnectRate !== null && reconnectRate > thresholds.maxReconnectPerMinute) connReasons.push(`重连速率 ${reconnectRate} 次/分钟超过 ${thresholds.maxReconnectPerMinute}`);
    if (connReasons.length > 0) {
      events.push({ type: 'abnormal-connections', reasons: [...connReasons], action: 'limit-new-connections', onlyNewConnections: true, preserveExistingSessions: true, enforced: false });
      suggestions.push({ action: 'limit-new-connections', onlyNewConnections: true, preserveExistingSessions: true, reason: `${connReasons.join('；')}：仅建议限制新连接，保护已有会话` });
    }
    if (suggestions.length === 0) suggestions.push({ action: 'normal', reason: '短时满速或正常使用，未达到任何观察/人工核实/连接保护阈值' });
    const actions = suggestions.map((x) => x.action);
    const verdict = actions.includes('manual-review') ? 'manual-review' : actions.includes('limit-new-connections') ? 'limit-new-connections' : actions.includes('observe') ? 'observe' : 'normal';
    return {
      observedAt: new Date(nowMs).toISOString(), verdict, events, suggestions, highLoad, enforced: false, actionsExecuted: [], automaticActions: false,
      note: '仅观察建议：不执行停服、扣额、限速或任何权益变更；人工核实前不处置。', sampleFlag: s.flag === undefined ? null : s.flag,
    };
  }
  function snapshot() {
    return { thresholds: { ...thresholds }, observations, recordedHighLoadEvents, suppressedHighLoadEvents, lastHighLoadAt: lastHighLoadMs === null ? null : new Date(lastHighLoadMs).toISOString(), highLoadEvents: highLoadLog.map((e) => ({ ...e })) };
  }
  function reset() {
    lastHighLoadMs = null; observations = 0; recordedHighLoadEvents = 0; suppressedHighLoadEvents = 0; highLoadLog.length = 0;
    return snapshot();
  }
  return { observe, snapshot, reset, thresholds: Object.freeze({ ...thresholds }) };
}
const MIGRATION_TYPES = Object.freeze(['base-subscription', 'traffic-pack', 'order', 'retention', 'special-grant', 'e2ee-enabled']);
const PACK_ACTIONS = {
  used: ['retain-used-pack', '已使用流量包保持原状：不折算服务期、不退款、不按新价重算。'],
  prepaid: ['retain-prepaid-pack', '预购流量包保留原记录与预购状态：不自动折算、不退款、不按新价重算，待原规则使用或另行人工确认。'],
  retained: ['retain-retained-pack', '留存流量包保持留存状态与原记录：不丢失、不自动折算、不退款。'],
  refunding: ['keep-refunding-state', '退款中流量包保持原退款流程与原记录：不撤回、不转为服务期、不重复退款。'],
};
const ORDER_ACTIONS = {
  unpaid: ['keep-unpaid-order', '未支付订单保持未支付状态：不纳入已付合计、不按新价重算、不自动扣款或生成收费权益。'],
  'paid-pending-review': ['retain-paid-order-pending-review', '已付待审订单保留原实付金额与待审状态，不按新价重算；仅人工复核，不自动换档、退款或补差。'],
  'refund-requested': ['keep-refund-requested', '退款申请中订单保持原退款流程与实付记录，不按新价重算、不自动撤回退款或抵扣新档。'],
};
function stableStringify(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (t === 'bigint') return JSON.stringify(`${value}n`);
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (t === 'undefined' || t === 'function' || t === 'symbol') return 'null';
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== 'function' && typeof value[k] !== 'symbol').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
function cloneInput(value) {
  try { return structuredClone(value); } catch { return JSON.parse(JSON.stringify(value ?? null)); }
}
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
/**
 * 迁移预演：只读，不改输入、不写订单、不折算/退款/换档；重复调用深度相等，digest 基于稳定序列化。
 * 已付有效期/预付月份完整保留；未用包候选折算或退款需人工选择；待审已付订单不按新价重算。
 * options.approve（true 或索引数组）仅在报告中标记拟人工确认项，不改外部记录、不生效；confirmed 恒为 false。
 */
function rehearseMigration(records, options = {}) {
  if (!Array.isArray(records)) throw new TypeError('rehearseMigration(records, options?) 需要记录数组');
  const opts = isObj(options) ? options : {}, approveAll = opts.approve === true, approveSet = new Set();
  if (Array.isArray(opts.approve)) for (const i of opts.approve) if (Number.isSafeInteger(i) && i >= 0 && i < records.length) approveSet.add(i);
  const approveRequested = approveAll || approveSet.size > 0, approveNorm = approveAll ? true : [...approveSet].sort((a, b) => a - b);
  const countsByType = {};
  for (const type of [...MIGRATION_TYPES, 'unknown']) countsByType[type] = 0;
  const items = [], differences = [], rollbackBasis = [], approvedIndexes = [], breakdown = { baseSubscription: 0, trafficPacks: 0, orders: 0 };
  let manualDecisionCount = 0;
  const addPaid = (bucket, cents) => {
    if (cents === null) return bucket;
    const next = bucket + cents;
    if (!Number.isSafeInteger(next)) throw new RangeError('金额合计超出安全整数范围');
    return next;
  };
  for (let index = 0; index < records.length; index++) {
    const raw = records[index], rec = isObj(raw) ? raw : {}, rawType = rec.type;
    const knownType = MIGRATION_TYPES.includes(rawType), type = knownType ? rawType : 'unknown';
    countsByType[type] += 1;
    const item = { index, type, action: '', reason: '' };
    const issueNote = (issues) => { if (issues.length) { item.reason += ` 注意：${issues.join('；')}，需人工核实。`; item.needsManualDecision = true; } };
    if (!knownType) {
      Object.assign(item, {
        action: 'manual-review-unknown-record', needsManualDecision: true, originalType: typeof rawType === 'string' ? rawType : null,
        reason: `未知记录类型「${labelOf(rawType)}」：归入 unknown 并列入人工清单，保留原记录，不丢弃、不自动处理。`,
      });
      if (!isObj(raw)) item.malformed = true;
    } else if (type === 'base-subscription') {
      const paidMonths = readCount(rec.paidMonths), amountCents = readCount(rec.amountCents), issues = [];
      if (paidMonths === null) issues.push('paidMonths 缺失或非法');
      if (amountCents === null) issues.push('amountCents 缺失或非法，未计入已付合计'); else breakdown.baseSubscription = addPaid(breakdown.baseSubscription, amountCents);
      Object.assign(item, {
        action: 'retain-paid-term', needsManualDecision: true, paidMonths: paidMonths === null ? (rec.paidMonths ?? null) : paidMonths,
        startAt: toIso(rec.startAt ?? rec.start), endAt: toIso(rec.endAt ?? rec.end), amountCents, proposal: { kind: 'remaining-term-new-feature', confirmed: false, effective: false },
        reason: '已付有效期与预付月份完整保留；可提议剩余期间体验新功能，但未确认前不生效，不按新价重算、不自动换档。',
      });
      issueNote(issues);
      if (paidMonths !== null) differences.push({ index, type, kind: 'remaining-term-benefit-proposal', from: '已付有效期/预付月份保留', to: '剩余期间可体验新功能（拟议）', confirmed: false, effective: false, applied: false });
    } else if (type === 'traffic-pack') {
      const status = rec.status, packKnown = status === 'unused' || has(PACK_ACTIONS, status), amountCents = readCount(rec.amountCents), bytes = readCount(rec.bytes), issues = [];
      if (amountCents === null) issues.push('amountCents 缺失或非法，未计入已付合计');
      else if (!packKnown) issues.push('流量包状态未知，金额未计入已付合计');
      else breakdown.trafficPacks = addPaid(breakdown.trafficPacks, amountCents);
      item.amountCents = amountCents;
      if (bytes !== null) item.bytes = bytes;
      if (status === 'unused') {
        Object.assign(item, { action: 'manual-choice-convert-or-refund', needsManualDecision: true, manualOptions: ['convert-to-service-term', 'refund'], reason: '未使用流量包：候选折算服务期或退款，需人工选择；确认前保留原记录，不自动折算、退款或换档。' });
        differences.push({ index, type, kind: 'unused-pack-candidate-outcomes', status: 'unused', amountCents, retainedUntilConfirmed: true, options: [{ action: 'convert-to-service-term', effective: false }, { action: 'refund', effective: false }], confirmed: false, applied: false });
      } else if (has(PACK_ACTIONS, status)) [item.action, item.reason] = PACK_ACTIONS[status];
      else Object.assign(item, { action: 'manual-review-pack-status', needsManualDecision: true, reason: `未知流量包状态「${labelOf(status)}」：保留原记录并列入人工清单，不自动折算或退款。` });
      issueNote(issues);
    } else if (type === 'order') {
      const status = rec.status, quotedAmountCents = readCount(rec.quotedAmountCents), paidAmountCents = readCount(rec.paidAmountCents), issues = [];
      item.quotedAmountCents = quotedAmountCents; item.paidAmountCents = paidAmountCents;
      if (status === 'paid-pending-review' || status === 'refund-requested') {
        if (paidAmountCents !== null) breakdown.orders = addPaid(breakdown.orders, paidAmountCents); else issues.push('paidAmountCents 缺失或非法，未计入已付合计');
      }
      if (has(ORDER_ACTIONS, status)) {
        [item.action, item.reason] = ORDER_ACTIONS[status];
        if (status !== 'unpaid') item.needsManualDecision = true;
        if (status === 'unpaid' && paidAmountCents !== null && paidAmountCents > 0) issues.push('状态为 unpaid 却带有正数 paidAmountCents，未计入已付合计');
      } else Object.assign(item, { action: 'manual-review-order-status', needsManualDecision: true, reason: `未知订单状态「${labelOf(status)}」：保留原记录并列入人工清单，不按新价重算、不计入已付合计。` });
      issueNote(issues);
    } else if (type === 'retention') Object.assign(item, { action: 'preserve-retention-binding', reason: '保留期绑定完整保留：原期限、绑定关系与状态不丢失、不重算、不因迁移重置。' });
    else if (type === 'special-grant') Object.assign(item, { action: 'preserve-special-grant', reason: '特殊资格保持原范围与有效性：不自动转为收费档、不自动扣费；如需调整须另行人工确认。' });
    else Object.assign(item, { action: 'preserve-e2ee', reason: '已启用加密保持启用：不降级、不重置、不关闭，预演不触碰密钥或加密状态。' });
    if (item.needsManualDecision && (approveAll || approveSet.has(index))) { item.approvedInRehearsal = true; approvedIndexes.push(index); }
    if (item.needsManualDecision) manualDecisionCount += 1;
    items.push(item);
    rollbackBasis.push({ index, type, basis: 'original-record-retained', appliedChanges: [], original: cloneInput(raw) });
  }
  const paidTotalCents = addPaid(addPaid(breakdown.baseSubscription, breakdown.trafficPacks), breakdown.orders);
  return {
    summary: { countsByType, paidTotalCents, itemCount: items.length, manualDecisionCount, paidBreakdownCents: { ...breakdown } }, items, differences, rollbackBasis,
    approvalPreview: { requested: approveRequested, markedItemIndexes: approvedIndexes, applied: false, confirmed: false, note: 'options.approve 仅在预演报告中标记人工确认项；不改外部记录、不写订单、不执行折算/退款/换档，confirmed 恒为 false。' },
    digest: sha256(stableStringify({ records, approve: approveNorm })), readOnly: true, confirmed: false,
  };
}
/** 可选费率展示 helper：整数分转金额字符串，无浮点运算。 */
function formatPriceCents(cents, currency = 'CNY') {
  const c = readCount(cents);
  if (c === null) return '未知';
  const cur = typeof currency === 'string' && currency ? currency : 'CNY', text = `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
  return cur === 'CNY' ? `¥${text}` : `${cur} ${text}`;
}
module.exports = { PLAN_POLICIES, resolvePlanPolicy, quotaStatus, buildEntitlementView, normalizeUsage, createFairUseObserver, rehearseMigration, formatPriceCents };
