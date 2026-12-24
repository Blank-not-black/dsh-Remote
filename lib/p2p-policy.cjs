'use strict';
/**
 * p2p-policy.cjs — 实验纯策略
 * 实验纯策略，不实现真实 P2P/ICE/WebRTC/TURN 传输，不接入现行计费。
 * 纯 CommonJS、确定性、无 IO/网络/定时器/依赖；所有事实由调用者提供，
 * 绝不从源地址推断权限，也不创建订单、不写入任何真实账本。
 */

const PATH_TYPES = Object.freeze({
  lan: 'lan', selfHosted: 'self-hosted', p2pDirect: 'p2p-direct',
  officialRelay: 'official-relay', selfRelay: 'self-relay', turnRelay: 'turn-relay',
});
const PATH_TYPE_VALUES = new Set(Object.values(PATH_TYPES));
const RELAY_TYPES = new Set(['official-relay', 'self-relay', 'turn-relay']);
const DIRECT_TYPES = new Set(['lan', 'self-hosted', 'p2p-direct']);
const PROTECTION_VALUES = new Set(['plain-https', 'e2ee', 'unknown', 'none']);
const OPERATION_KINDS = new Set(['read', 'write', 'upload', 'approval']);
const UPLOAD_RETRY_STATUSES = new Set(['unknown', 'failed', 'error', 'interrupted', 'retrying', 'retry', 'not-committed', 'partial']);
const SECURITY_PRIORITY = ['revoked', 'permission-denied', 'certificate-error', 'identity-mismatch', 'device-auth-denied', 'e2ee-downgrade'];
const PATH_LABELS = Object.freeze({ lan: '局域网直连', 'self-hosted': '自备入口', 'p2p-direct': 'P2P 直连', 'official-relay': '官方中转', 'self-relay': '自建中转', 'turn-relay': 'TURN 中转' });
const TYPE_TIEBREAK = { lan: 0, 'self-hosted': 1, 'p2p-direct': 2, 'official-relay': 3, 'self-relay': 4, 'turn-relay': 5 };
const isRelayPath = (type) => RELAY_TYPES.has(type);
const nonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const validId = (v) => nonEmptyString(v) || (typeof v === 'number' && Number.isFinite(v));
const finiteNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const validFileId = validId;
/** 显示层只依据候选事实；未知/缺失保护级别绝不显示为已加密或 E2EE。 */
function describePath(candidate) {
  const c = candidate && typeof candidate === 'object' ? candidate : {};
  const type = PATH_TYPE_VALUES.has(c.type) ? c.type : 'unknown';
  const relay = isRelayPath(type);
  const protection = PROTECTION_VALUES.has(c.protection) ? c.protection : 'unknown';
  const e2ee = protection === 'e2ee';
  const transportEncrypted = e2ee || protection === 'plain-https';
  const protectionLabel = e2ee ? '端到端加密'
    : protection === 'plain-https' ? 'HTTPS 传输加密（非端到端）'
      : protection === 'none' ? '无传输保护' : '保护级别未证实';
  return {
    pathId: validId(c.id) ? c.id : null, type, displayType: relay ? 'relay' : type,
    label: relay ? PATH_LABELS[type] : (PATH_LABELS[type] || '未知路径'),
    isRelay: relay, relay, isP2p: type === 'p2p-direct', p2pDirect: type === 'p2p-direct',
    protection, protectionLabel, e2ee, endToEndEncrypted: e2ee,
    encrypted: transportEncrypted, transportEncrypted,
  };
}
function normalizeReason(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s_]+/g, '-') : '';
}
function securityDetail(rawReason) {
  const r = normalizeReason(rawReason);
  if (!r) return null;
  if (/revok|revoc/.test(r)) return 'revoked';
  if (/permission|forbidden|unauthorized|access-denied/.test(r)) return 'permission-denied';
  if (/cert/.test(r)) return 'certificate-error';
  if (/identity|host-mismatch|host-id/.test(r)) return 'identity-mismatch';
  if (/device-auth/.test(r)) return 'device-auth-denied';
  if (/downgrade/.test(r)) return 'e2ee-downgrade';
  return null;
}
function pathTier(c) {
  return c.type === 'lan' ? (c.wasStable === true ? 0 : 1) : (DIRECT_TYPES.has(c.type) ? 1 : 2);
}
function successMetrics(c) {
  let rate = null;
  for (const key of ['recentSuccessRate', 'successRate']) {
    if (finiteNumber(c[key])) { rate = c[key]; break; }
  }
  if (rate === null && finiteNumber(c.successCount) && finiteNumber(c.attemptCount) && c.attemptCount > 0) rate = c.successCount / c.attemptCount;
  return { rate: rate === null ? -Infinity : rate, lastSuccess: finiteNumber(c.lastSuccessAt) ? c.lastSuccessAt : -Infinity, latency: finiteNumber(c.latencyMs) && c.latencyMs >= 0 ? c.latencyMs : Infinity };
}
function compareEligible(a, b) {
  const ca = a.candidate, cb = b.candidate, ma = successMetrics(ca), mb = successMetrics(cb);
  const sa = ca.wasStable === true ? 0 : 1, sb = cb.wasStable === true ? 0 : 1;
  return (pathTier(ca) - pathTier(cb)) || (sa - sb) || (mb.rate - ma.rate) || (mb.lastSuccess - ma.lastSuccess)
    || (ma.latency - mb.latency) || (TYPE_TIEBREAK[ca.type] - TYPE_TIEBREAK[cb.type]) || (a.index - b.index);
}
function evaluateCandidate(c, ctx, index) {
  const base = {
    candidate: c, index, pathId: c && validId(c.id) ? c.id : null, type: c && PATH_TYPE_VALUES.has(c.type) ? c.type : 'unknown',
    isRelay: !!(c && isRelayPath(c.type)), usable: false, reason: 'invalid-candidate', security: null,
  };
  if (!c || typeof c !== 'object' || Array.isArray(c)) return base;
  const fail = (reason, security = null) => ({ ...base, usable: false, reason, security });
  // 1) 安全类失败：显式原因或可核验事实，必须硬停而非降级/绕行。
  let detail = securityDetail(c.failureReason);
  if (!detail && nonEmptyString(c.verifiedHostId) && c.verifiedHostId !== ctx.expectedHostId) detail = 'identity-mismatch';
  if (!detail && c.revoked === true) detail = 'revoked';
  if (!detail && c.permissionDenied === true) detail = 'permission-denied';
  if (!detail && c.certificateValid === false) detail = 'certificate-error';
  if (!detail && c.reachable === true && c.deviceAuthOk === false) detail = 'device-auth-denied';
  if (detail) return fail(`security:${detail}`, detail);
  // 2) 结构、策略与事实核验（全部通过才可用）。
  if (!PATH_TYPE_VALUES.has(c.type)) return fail('invalid-path-type');
  if (!validId(c.id)) return fail('invalid-candidate-id');
  if (base.isRelay) {
    if (ctx.policy === 'no-relay') return fail('relay-forbidden-by-policy');
    if (c.userDesignatedRelay !== true) return fail('relay-not-designated');
    if (ctx.allowRelay === false) return fail('relay-not-allowed');
    if (ctx.allowRelay !== true && c.requiresRelayConsent === false) return fail('relay-consent-required');
  }
  if (c.reachable !== true) return fail(normalizeReason(c.failureReason) || 'unreachable');
  if (!nonEmptyString(c.verifiedHostId)) return fail('unverified-host');
  if (c.verifiedHostId !== ctx.expectedHostId) return fail('security:identity-mismatch', 'identity-mismatch');
  if (c.deviceAuthOk !== true) return fail('device-auth-unverified');
  if (!nonEmptyString(c.profile) || c.profile !== ctx.targetProfile) return fail('profile-mismatch');
  if (ctx.requireE2ee) {
    if (c.protection !== 'e2ee') return fail('e2ee-required');
  } else if (c.protection !== 'e2ee' && c.protection !== 'plain-https') return fail('protection-unverified');
  return { ...base, usable: true, reason: 'eligible' };
}
const summarize = (evs) => evs.map((e) => ({ id: e.pathId, pathId: e.pathId, type: e.type, isRelay: e.isRelay, usable: e.usable, reason: e.reason }));
/**
 * 纯选路：只消费调用者给出的事实。fixed 从不改选；no-relay 永不用任何中转；
 * auto 仅在用户指定且获准的中转中回退，不购买/不创建订单。
 */
function selectPath(input) {
  const i = input && typeof input === 'object' ? input : {};
  const policy = i.policy === undefined ? 'auto' : i.policy;
  const candidates = Array.isArray(i.candidates) ? i.candidates : [];
  if (!['auto', 'fixed', 'no-relay'].includes(policy)) return { action: 'fail', reason: 'invalid-policy', candidates: [] };
  if (!nonEmptyString(i.expectedHostId)) return { action: 'fail', reason: 'invalid-expected-host-id', candidates: [] };
  if (!nonEmptyString(i.targetProfile)) return { action: 'fail', reason: 'invalid-target-profile', candidates: [] };
  if (policy === 'fixed' && !validId(i.fixedPathId)) return { action: 'fail', reason: 'fixed-path-missing', candidates: [] };
  const ctx = { policy, expectedHostId: i.expectedHostId, targetProfile: i.targetProfile, requireE2ee: i.requireE2ee === true, allowRelay: i.allowRelay === true ? true : i.allowRelay === false ? false : undefined };
  const inFlight = i.inFlight === true;
  const currentPathId = validId(i.currentPathId) ? i.currentPathId : undefined;
  const evaluations = candidates.map((c, index) => evaluateCandidate(c, ctx, index));
  const summary = summarize(evaluations);
  const out = (result) => ({ ...result, candidates: summary });
  const describe = (e) => describePath(e.candidate);
  // 安全失败优先于一切回退：撤销/权限拒绝/证书/身份不符绝不静默绕行。
  const securityHits = evaluations.filter((e) => e.security).sort((a, b) => SECURITY_PRIORITY.indexOf(a.security) - SECURITY_PRIORITY.indexOf(b.security) || a.index - b.index);
  if (securityHits.length > 0) {
    const hit = securityHits[0];
    return out({ action: 'fail', reason: `security-failure:${hit.security}`, securityReason: hit.security, pathId: currentPathId });
  }
  if (policy === 'fixed') {
    const matches = evaluations.filter((e) => e.pathId === i.fixedPathId);
    const target = matches.find((e) => e.usable) || matches[0];
    if (!target) return out({ action: 'fail', reason: 'fixed-path-not-found' });
    if (!target.usable) return out({ action: 'fail', reason: `fixed-path-unusable:${target.reason}`, fixedPathId: i.fixedPathId });
    if (currentPathId === target.pathId) return out({ action: 'stay', pathId: target.pathId, path: describe(target), reason: 'fixed-path-active' });
    if (currentPathId !== undefined && inFlight) {
      return out({ action: 'defer', pathId: currentPathId, pendingPathId: target.pathId, pendingPath: describe(target), reason: 'in-flight-operation', pendingReason: 'fixed-path' });
    }
    return out({ action: 'connect', pathId: target.pathId, path: describe(target), reason: 'fixed-path' });
  }
  const usable = evaluations.filter((e) => e.usable).sort(compareEligible);
  const current = currentPathId !== undefined ? evaluations.find((e) => e.pathId === currentPathId) : undefined;
  const best = usable[0];
  const connectOrDefer = (target, newReason, pendingReason) => {
    if (currentPathId !== undefined && inFlight) {
      return out({ action: 'defer', pathId: currentPathId, pendingPathId: target.pathId, pendingPath: describe(target), reason: 'in-flight-operation', pendingReason: pendingReason || newReason });
    }
    return out({
      action: 'connect', pathId: target.pathId, path: describe(target), reason: newReason,
      ...(currentPathId !== undefined ? { previousPathId: currentPathId } : {}),
    });
  };
  const noUsable = () => {
    if (ctx.requireE2ee && evaluations.some((e) => e.reason === 'e2ee-required')) return out({ action: 'fail', reason: 'e2ee-required-no-eligible-path', details: summary });
    let reason = 'no-candidates';
    if (evaluations.length > 0) {
      const reasons = new Set(evaluations.map((e) => e.reason));
      reason = reasons.size === 1 ? evaluations[0].reason : 'no-usable-path';
    }
    return out({ action: 'offline', reason, details: summary, ...(currentPathId !== undefined ? { previousPathId: currentPathId } : {}) });
  };
  // 当前路径仍可用：默认保持，不因轻微延迟波动切换；仅显式升级/验证恢复才切。
  if (current && current.usable) {
    // 直连恢复必须经全量核验；显式标记为不稳定的直连不抢回稳定中转。
    const bestDirect = usable.find((e) => !e.isRelay && e.candidate.wasStable !== false);
    let target = null, switchReason = '';
    if (current.isRelay && bestDirect) {
      target = bestDirect; switchReason = 'direct-recovered';
    } else if (!current.isRelay && best && best.pathId !== current.pathId) {
      const tierCur = pathTier(current.candidate), tierBest = pathTier(best.candidate);
      if (tierBest < tierCur) {
        target = best; switchReason = tierBest === 0 ? 'preferred-lan-available' : 'preferred-direct-available';
      } else if (current.candidate.wasStable === false && best.candidate.wasStable === true && !best.isRelay) {
        target = best; switchReason = 'stable-path-recovered';
      }
    }
    if (!target) return out({ action: 'stay', pathId: current.pathId, path: describe(current), reason: 'current-path-stable' });
    return connectOrDefer(target, switchReason, switchReason);
  }
  if (!best) return noUsable();
  let reason = 'direct-path';
  if (best.isRelay) reason = 'designated-relay';
  else if (pathTier(best.candidate) === 0) reason = 'stable-lan';
  if (current && !current.usable) return connectOrDefer(best, 'failover', 'failover');
  return connectOrDefer(best, reason, reason);
}
/**
 * 路径会话：代次防迟到事件；in-flight 操作未收尾时切换只返回 defer；
 * 未知/有副作用的操作不得自动重放；上传续传须可核对。
 */
function createPathSession(options = {}) {
  const base = options && typeof options === 'object' ? { ...options } : {};
  const operations = new Map();
  const state = {
    generation: Number.isSafeInteger(base.generation) && base.generation >= 0 ? base.generation : 0,
    currentPathId: validId(base.currentPathId) ? base.currentPathId : null,
    connected: base.connected === true || (validId(base.currentPathId) && base.connected !== false),
    lastPreview: { pathId: null, mustStop: false, verified: false },
  };
  const hasPending = () => Array.from(operations.values()).some((op) => op.status === 'pending');
  const visibleOps = () => Array.from(operations.values(), (op) => ({ ...op }));
  return {
    get generation() { return state.generation; },
    get currentPathId() { return state.connected ? state.currentPathId : null; },
    get pathId() { return state.connected ? state.currentPathId : null; },
    get connected() { return state.connected; },
    get inFlight() { return hasPending(); },
    get operations() { return visibleOps(); },
    get preview() { return { ...state.lastPreview }; },
    snapshot() {
      return {
        generation: state.generation, currentPathId: state.connected ? state.currentPathId : null,
        connected: state.connected, inFlight: hasPending(), operations: visibleOps(), preview: { ...state.lastPreview },
      };
    },
    decide(input = {}) {
      const raw = input && typeof input === 'object' ? input : {};
      const previousPathId = state.connected ? state.currentPathId : (validId(raw.currentPathId) ? raw.currentPathId : null);
      const inFlight = raw.inFlight === true || hasPending();
      const request = { ...base, ...raw, currentPathId: previousPathId === null ? undefined : previousPathId, inFlight };
      delete request.generation; delete request.connected;
      const result = selectPath(request);
      const previousGeneration = state.generation;
      if (result.action === 'connect') {
        state.generation += 1; state.currentPathId = result.pathId; state.connected = true;
      } else if (result.action === 'stay') {
        state.connected = true; if (validId(result.pathId)) state.currentPathId = result.pathId;
      } else if (result.action === 'defer') {
        if (previousPathId !== null) { state.currentPathId = previousPathId; state.connected = true; }
      } else {
        state.connected = false; state.currentPathId = null;
      }
      let mustStop = false;
      if (result.action === 'connect') mustStop = requiresPreviewReverify(previousPathId, result.pathId);
      else if (result.action === 'fail' || result.action === 'offline') mustStop = true;
      state.lastPreview = {
        pathId: state.connected ? state.currentPathId : null, mustStop,
        verified: result.action === 'stay' ? state.lastPreview.verified : false, generation: state.generation,
      };
      return {
        ...result, generation: state.generation, previousGeneration, previousPathId,
        switched: result.action === 'connect', previewMustStop: mustStop,
        previewRecheckRequired: result.action === 'stay' ? !state.lastPreview.verified : true,
      };
    },
    /** 观看条件由调用者在界面侧复核后显式确认；切换/恢复会自动清除确认。 */
    markPreviewVerified() {
      if (!state.connected) return false;
      state.lastPreview.verified = true;
      return true;
    },
    acceptEvent(eventGeneration) {
      return typeof eventGeneration === 'number' && Number.isFinite(eventGeneration) && eventGeneration === state.generation;
    },
    beginOperation(input) {
      if (!input || typeof input !== 'object') throw new TypeError('beginOperation requires {id, kind}');
      const { id, kind } = input;
      if (!nonEmptyString(id)) throw new TypeError('operation id must be a non-empty string');
      if (!OPERATION_KINDS.has(kind)) throw new TypeError(`unsupported operation kind: ${String(kind)}`);
      const existing = operations.get(id);
      if (existing && (existing.status === 'pending' || existing.status === 'unknown')) throw new Error(`operation already unresolved: ${id}`);
      const record = {
        id, kind, generation: state.generation, pathId: state.connected ? state.currentPathId : null,
        status: 'pending', committed: undefined, unknown: false, retryable: input.retryable !== false,
      };
      operations.set(id, record);
      return { ...record };
    },
    markUnknown(id) {
      const rec = operations.get(id);
      if (!rec) return false;
      if (rec.status === 'committed' || rec.committed === true || rec.status === 'not-committed') return false;
      rec.status = 'unknown'; rec.unknown = true; rec.committed = undefined;
      return true;
    },
    settleOperation(id, result) {
      if (!result || typeof result.committed !== 'boolean') throw new TypeError('settleOperation requires {committed: boolean}');
      const rec = operations.get(id);
      if (!rec) return false;
      if (rec.committed === true && result.committed === false) throw new Error(`cannot uncommit operation: ${id}`);
      if (rec.status === 'not-committed' && result.committed === true) throw new Error(`cannot commit operation already known uncommitted: ${id}`);
      rec.committed = result.committed; rec.status = result.committed ? 'committed' : 'not-committed';
      rec.unknown = false; rec.settled = true;
      return true;
    },
    shouldReplayOperation(opOrId) {
      if (typeof opOrId === 'string') {
        const rec = operations.get(opOrId);
        return rec ? shouldReplayOperation(rec) : false;
      }
      return shouldReplayOperation(opOrId);
    },
  };
}
/** 仅“明确未提交 + 非未知 + 纯只读”才可自动重试；写/上传/审批及未知一律不重放。 */
function shouldReplayOperation(op) {
  if (!op || typeof op !== 'object') return false;
  if (op.unknown === true || op.uncertain === true || op.status === 'unknown') return false;
  if (op.committed !== false || op.kind !== 'read') return false;
  if (op.status === 'committed' || op.retryable === false || op.autoRetry === false) return false;
  return true;
}
/**
 * 断点续传安全门：只有通道与操作均不拒绝续传、同源、文件标识一致、
 * 两端偏移吻合且落在文件大小内、操作仍处可重试错误范围时才允许拼接。
 */
function resumeUpload(input) {
  if (!input || typeof input !== 'object') return false;
  const { op, fileId, offset, remoteFileId, remoteOffset, sameSource, channelSupportsResume, size } = input;
  if (!op || typeof op !== 'object' || op.kind !== 'upload') return false;
  if (op.committed === true || ['committed', 'done', 'completed', 'cancelled', 'canceled', 'aborted'].includes(op.status)) return false;
  if (op.committed !== undefined && op.committed !== false && op.committed !== null) return false;
  if (op.cancelled === true || op.aborted === true || op.retryable === false || op.errorRetryable === false || op.retry === false) return false;
  if (op.status !== undefined && op.status !== null && !UPLOAD_RETRY_STATUSES.has(op.status)) return false;
  if (channelSupportsResume !== true || op.channelSupportsResume === false || op.clientSupportsResume === false || op.remoteSupportsResume === false || op.serverSupportsResume === false || op.supportsResume === false || op.resumeSupported === false) return false;
  if (sameSource !== true) return false;
  if (!validFileId(fileId) || !validFileId(remoteFileId) || fileId !== remoteFileId) return false;
  if (op.fileId !== undefined && op.fileId !== null && op.fileId !== fileId) return false;
  if (op.remoteFileId !== undefined && op.remoteFileId !== null && op.remoteFileId !== fileId) return false;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(remoteOffset) || offset < 0 || offset !== remoteOffset) return false;
  if (!Number.isSafeInteger(size) || size <= 0 || offset >= size) return false;
  for (const key of ['size', 'totalSize', 'fileSize']) if (op[key] !== undefined && op[key] !== null && op[key] !== size) return false;
  return true;
}
const canResumeUpload = (input) => resumeUpload(input);
function previewArgs(a, b) {
  return a && typeof a === 'object' ? [a.previousPathId, a.nextPathId] : [a, b];
}
/** 任何通道切换/恢复都必须停止实时画面并重新检查观看条件。 */
function requiresPreviewReverify(previousPathId, nextPathId) {
  const [prev, next] = previewArgs(previousPathId, nextPathId);
  return prev !== next;
}
const mustStopPreview = (previousPathId, nextPathId) => requiresPreviewReverify(previousPathId, nextPathId);
const canReusePreviewAfterSwitch = (previousPathId, nextPathId) => !requiresPreviewReverify(previousPathId, nextPathId);
function zeroTriple() { return { up: 0, down: 0, total: 0 }; }
function addTo(target, direction, bytes) { target[direction] += bytes; target.total += bytes; }
function addMapTriple(map, key, direction, bytes) {
  let entry = map.get(key);
  if (!entry) { entry = zeroTriple(); map.set(key, entry); }
  addTo(entry, direction, bytes);
}
const sortedObject = (map) => Object.fromEntries(Array.from(map.entries()).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0)));
function normalizeEligibility(value) {
  if (nonEmptyString(value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return 'unknown';
}
/**
 * 纯计量归属：只有实际经过官方中转的 business 字节进入官方用户统计与资格；
 * signaling/negotiation 开销单列；直连/自建/TURN 不计官方；负数/NaN 等非法段忽略并标 invalid。
 */
function attributePathBytes(segments, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const officialRelay = nonEmptyString(opts.officialRelay) ? opts.officialRelay : PATH_TYPES.officialRelay;
  const defaultEligibility = normalizeEligibility(opts.eligibilityId);
  const officialTotal = zeroTriple();
  const byEligibilityMap = new Map(), byPathMap = new Map(), nonOfficialByPathMap = new Map();
  const excluded = { signaling: zeroTriple(), negotiation: zeroTriple(), nonOfficial: zeroTriple(), nonOfficialByPath: {}, invalid: { count: 0 } };
  if (!Array.isArray(segments)) {
    if (segments !== undefined && segments !== null) excluded.invalid.count += 1;
    return { byEligibility: {}, officialTotal, byPath: {}, excluded };
  }
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object' || Array.isArray(seg)) { excluded.invalid.count += 1; continue; }
    const pathType = seg.pathType, direction = seg.direction, service = seg.service, bytes = seg.bytes;
    const validPath = nonEmptyString(pathType) && (PATH_TYPE_VALUES.has(pathType) || pathType === officialRelay);
    const validDirection = direction === 'up' || direction === 'down';
    const validService = service === 'business' || service === 'signaling' || service === 'negotiation';
    if (!validPath || !validDirection || !validService || !Number.isSafeInteger(bytes) || bytes < 0) { excluded.invalid.count += 1; continue; }
    if (bytes === 0) continue;
    if (service !== 'business') { addTo(excluded[service], direction, bytes); continue; }
    addMapTriple(byPathMap, pathType, direction, bytes);
    if (pathType !== officialRelay) {
      addMapTriple(nonOfficialByPathMap, pathType, direction, bytes);
      addTo(excluded.nonOfficial, direction, bytes);
      continue;
    }
    addTo(officialTotal, direction, bytes);
    const raw = seg.eligibilityId;
    const eligibility = raw === undefined || raw === null || raw === '' ? defaultEligibility : normalizeEligibility(raw);
    addMapTriple(byEligibilityMap, eligibility, direction, bytes);
  }
  excluded.nonOfficialByPath = sortedObject(nonOfficialByPathMap);
  return { byEligibility: sortedObject(byEligibilityMap), officialTotal, byPath: sortedObject(byPathMap), excluded };
}
module.exports = {
  PATH_TYPES, isRelayPath, describePath, classifyRouteDisplay: describePath, selectPath, createPathSession,
  shouldReplayOperation, resumeUpload, canResumeUpload, requiresPreviewReverify, mustStopPreview,
  canReusePreviewAfterSwitch, attributePathBytes,
};
