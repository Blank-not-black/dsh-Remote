'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../lib/p2p-policy.cjs');

const {
  PATH_TYPES, isRelayPath, describePath, classifyRouteDisplay, selectPath, createPathSession,
  shouldReplayOperation, resumeUpload, canResumeUpload, requiresPreviewReverify, mustStopPreview,
  canReusePreviewAfterSwitch, attributePathBytes,
} = policy;

const HOST = 'host-alpha';
const OTHER_HOST = 'host-beta';
const PROFILE = 'work-profile';

function path(id, type, extra = {}) {
  return {
    id, type, reachable: true, verifiedHostId: HOST, expectedHostId: HOST, deviceAuthOk: true,
    profile: PROFILE, targetProfile: PROFILE, protection: 'e2ee', latencyMs: 20, wasStable: true, ...extra,
  };
}

const lan = (extra = {}) => path('lan-1', 'lan', { latencyMs: 8, protection: 'e2ee', ...extra });
const selfHosted = (extra = {}) => path('self-1', 'self-hosted', { latencyMs: 12, protection: 'plain-https', ...extra });
const direct = (extra = {}) => path('p2p-1', 'p2p-direct', { latencyMs: 15, protection: 'e2ee', ...extra });
const official = (extra = {}) => path('relay-official', 'official-relay', { latencyMs: 45, userDesignatedRelay: true, ...extra });
const selfRelay = (extra = {}) => path('relay-self', 'self-relay', { latencyMs: 35, userDesignatedRelay: true, ...extra });
const turn = (extra = {}) => path('relay-turn', 'turn-relay', { latencyMs: 50, userDesignatedRelay: true, ...extra });

function pick(candidates, extra = {}) {
  return selectPath({ policy: 'auto', expectedHostId: HOST, targetProfile: PROFILE, candidates, ...extra });
}

function eligibleCandidates(result) {
  return (result.candidates || []).filter((c) => c.usable).map((c) => c.pathId);
}

// ---------------------------------------------------------------------------
// 1. 路径类型与显示层
// ---------------------------------------------------------------------------

test('PATH_TYPES frozen, exact members, relay classification', () => {
  assert.deepEqual(PATH_TYPES, {
    lan: 'lan', selfHosted: 'self-hosted', p2pDirect: 'p2p-direct',
    officialRelay: 'official-relay', selfRelay: 'self-relay', turnRelay: 'turn-relay',
  });
  assert.equal(Object.isFrozen(PATH_TYPES), true);
  for (const t of ['official-relay', 'self-relay', 'turn-relay']) assert.equal(isRelayPath(t), true, t);
  for (const t of ['lan', 'self-hosted', 'p2p-direct', 'unknown', '', null, undefined]) assert.equal(isRelayPath(t), false, String(t));
});

test('TURN is displayed as relay, never as p2p-direct', () => {
  const d = describePath(turn({ protection: 'e2ee', latencyMs: 9 }));
  assert.equal(d.type, 'turn-relay');
  assert.equal(d.isRelay, true);
  assert.equal(d.relay, true);
  assert.equal(d.displayType, 'relay');
  assert.notEqual(d.displayType, 'p2p-direct');
  assert.equal(d.isP2p, false);
  assert.equal(d.p2pDirect, false);
  assert.equal(d.e2ee, true);
  assert.match(d.label, /TURN/);
  assert.deepEqual(classifyRouteDisplay(turn()), describePath(turn()));
  assert.equal(classifyRouteDisplay({ type: 'turn-relay' }).displayType, 'relay');
  for (const c of [official(), selfRelay()]) {
    const relay = describePath(c);
    assert.equal(relay.isRelay, true);
    assert.equal(relay.displayType, 'relay');
    assert.equal(relay.p2pDirect, false);
  }
});

test('self-hosted plain HTTPS is transport encrypted but not displayed as E2EE', () => {
  const d = describePath(selfHosted({ protection: 'plain-https' }));
  assert.equal(d.type, 'self-hosted');
  assert.equal(d.isRelay, false);
  assert.equal(d.displayType, 'self-hosted');
  assert.equal(d.e2ee, false);
  assert.equal(d.endToEndEncrypted, false);
  assert.equal(d.encrypted, true);
  assert.equal(d.transportEncrypted, true);
  assert.match(d.protectionLabel, /非端到端/);
  assert.doesNotMatch(d.protectionLabel, /端到端加密$/);
});

test('unknown/missing/none protection is never reported as encrypted or E2EE', () => {
  for (const candidate of [
    path('u1', 'p2p-direct', { protection: 'unknown' }),
    path('u2', 'p2p-direct', { protection: undefined }),
    path('u3', 'self-hosted', { protection: 'none' }),
    { id: 'broken' }, null, 42,
  ]) {
    const d = describePath(candidate);
    assert.equal(d.e2ee, false);
    assert.equal(d.endToEndEncrypted, false);
    assert.equal(d.encrypted, false);
    assert.equal(d.transportEncrypted, false);
    assert.notEqual(d.protection, 'e2ee');
  }
  assert.equal(describePath(null).type, 'unknown');
  assert.equal(describePath(null).isRelay, false);
});

// ---------------------------------------------------------------------------
// 2. fixed / no-relay / auto 选路
// ---------------------------------------------------------------------------

test('fixed connects only fixedPathId and never falls back on unreachable or missing path', () => {
  const gone = direct({ reachable: false });
  const r1 = pick([gone, official()], { policy: 'fixed', fixedPathId: 'p2p-1' });
  assert.equal(r1.action, 'fail');
  assert.match(r1.reason, /fixed-path-unusable/);
  assert.equal(r1.pathId, undefined);
  assert.equal(eligibleCandidates(r1).includes('relay-official'), true, 'relay is usable but must not be selected');

  const r2 = pick([selfHosted()], { policy: 'fixed', fixedPathId: 'ghost' });
  assert.equal(r2.action, 'fail');
  assert.equal(r2.reason, 'fixed-path-not-found');

  const r3 = pick([selfHosted()], { policy: 'fixed' });
  assert.equal(r3.action, 'fail');
  assert.equal(r3.reason, 'fixed-path-missing');

  const r4 = pick([lan(), selfHosted(), official()], { policy: 'fixed', fixedPathId: 'self-1' });
  assert.equal(r4.action, 'connect');
  assert.equal(r4.pathId, 'self-1');
  assert.equal(r4.reason, 'fixed-path');
  assert.equal(r4.path.displayType, 'self-hosted');
});

test('fixed stays when already on the fixed path, and defers a required switch while in-flight', () => {
  const continueOn = pick([selfHosted()], { policy: 'fixed', fixedPathId: 'self-1', currentPathId: 'self-1' });
  assert.equal(continueOn.action, 'stay');
  assert.equal(continueOn.pathId, 'self-1');
  assert.equal(continueOn.reason, 'fixed-path-active');

  const deferred = pick([selfHosted(), direct()], { policy: 'fixed', fixedPathId: 'p2p-1', currentPathId: 'self-1', inFlight: true });
  assert.equal(deferred.action, 'defer');
  assert.equal(deferred.pathId, 'self-1');
  assert.equal(deferred.pendingPathId, 'p2p-1');
  assert.equal(deferred.reason, 'in-flight-operation');
  assert.equal(deferred.pendingReason, 'fixed-path');

  const relayNotAllowed = pick([official({ userDesignatedRelay: false }), selfHosted()], { policy: 'fixed', fixedPathId: 'relay-official' });
  assert.equal(relayNotAllowed.action, 'fail');
  assert.match(relayNotAllowed.reason, /relay-not-designated/);
});

test('no-relay never selects official, self-hosted relay, or TURN relay even when reachable and authorized', () => {
  const relays = [official({ requiresRelayConsent: true }), selfRelay(), turn()];
  const r1 = pick(relays, { policy: 'no-relay', allowRelay: true, currentPathId: 'relay-official' });
  assert.equal(r1.action, 'offline');
  assert.equal(r1.reason, 'relay-forbidden-by-policy');
  assert.equal(r1.pathId, undefined);
  assert.equal(r1.candidates.every((c) => c.usable === false && c.reason === 'relay-forbidden-by-policy'), true);

  const r2 = pick(relays, { policy: 'no-relay', allowRelay: true });
  assert.equal(r2.action, 'offline');
  assert.equal(r2.reason, 'relay-forbidden-by-policy');

  const r3 = pick([turn(), selfHosted({ latencyMs: 300 })], { policy: 'no-relay', allowRelay: true });
  assert.equal(r3.action, 'connect');
  assert.equal(r3.pathId, 'self-1');

  const r4 = pick([direct()], { policy: 'no-relay', currentPathId: 'p2p-1' });
  assert.equal(r4.action, 'stay');
  assert.equal(r4.pathId, 'p2p-1');
});

test('auto prefers stable LAN over faster self-hosted / p2p-direct / relays', () => {
  const result = pick([
    official({ latencyMs: 1 }),
    direct({ latencyMs: 2 }),
    selfHosted({ latencyMs: 3 }),
    lan({ latencyMs: 90 }),
  ]);
  assert.equal(result.action, 'connect');
  assert.equal(result.pathId, 'lan-1');
  assert.equal(result.reason, 'stable-lan');

  const stableLanBeatsFaster = pick([direct({ latencyMs: 1, wasStable: true }), lan({ latencyMs: 100, wasStable: true })]);
  assert.equal(stableLanBeatsFaster.pathId, 'lan-1');
});

test('auto ranks non-stable direct paths by stability, recent success, latency, then deterministically', () => {
  const result = pick([
    selfHosted({ wasStable: false, latencyMs: 1, recentSuccessRate: 0.99 }),
    direct({ wasStable: true, latencyMs: 40, recentSuccessRate: 0.8 }),
    selfHosted({ id: 'self-2', wasStable: true, latencyMs: 60, recentSuccessRate: 0.9 }),
  ]);
  assert.equal(result.pathId, 'self-2', 'stable direct with best recent success wins tier 1');

  const latencyTie = pick([
    direct({ id: 'p2p-slow', latencyMs: 99, lastSuccessAt: 100 }),
    direct({ id: 'p2p-fast', latencyMs: 10, lastSuccessAt: 100 }),
  ]);
  assert.equal(latencyTie.pathId, 'p2p-fast');

  const recency = pick([
    direct({ id: 'p2p-old', latencyMs: 1, lastSuccessAt: 10 }),
    direct({ id: 'p2p-recent', latencyMs: 80, lastSuccessAt: 500 }),
  ]);
  assert.equal(recency.pathId, 'p2p-recent');

  const orderA = pick([direct({ id: 'b', type: 'p2p-direct' }), selfHosted({ id: 'a' })]);
  const orderB = pick([selfHosted({ id: 'a' }), direct({ id: 'b', type: 'p2p-direct' })]);
  assert.equal(orderA.pathId, 'a');
  assert.equal(orderB.pathId, 'a');
});

test('auto falls back to a user-designated relay only when consent is not refused or allowRelay is explicit', () => {
  const notDesignated = pick([official({ userDesignatedRelay: false, requiresRelayConsent: true })]);
  assert.equal(notDesignated.action, 'offline');
  assert.equal(notDesignated.reason, 'relay-not-designated');

  const notDesignatedEvenAllowed = pick([official({ userDesignatedRelay: undefined })], { allowRelay: true });
  assert.equal(notDesignatedEvenAllowed.action, 'offline');
  assert.equal(notDesignatedEvenAllowed.reason, 'relay-not-designated');

  const consentRequired = pick([official({ requiresRelayConsent: false })]);
  assert.equal(consentRequired.action, 'offline');
  assert.equal(consentRequired.reason, 'relay-consent-required');

  const deniedExplicitly = pick([official({ requiresRelayConsent: true })], { allowRelay: false });
  assert.equal(deniedExplicitly.action, 'offline');
  assert.equal(deniedExplicitly.reason, 'relay-not-allowed');

  const designatedImplicit = pick([official()]);
  assert.equal(designatedImplicit.action, 'connect');
  assert.equal(designatedImplicit.pathId, 'relay-official');
  assert.equal(designatedImplicit.reason, 'designated-relay');

  const designatedExplicit = pick([turn({ requiresRelayConsent: false })], { allowRelay: true });
  assert.equal(designatedExplicit.action, 'connect');
  assert.equal(designatedExplicit.pathId, 'relay-turn');
  assert.equal(designatedExplicit.path.isRelay, true);

  const selfRelayFallback = pick([selfHosted({ reachable: false }), selfRelay()]);
  assert.equal(selfRelayFallback.action, 'connect');
  assert.equal(selfRelayFallback.pathId, 'relay-self');
  assert.equal(selfRelayFallback.reason, 'designated-relay');
});

test('auto cannot use a relay that is not provisioned and reports offline without creating anything', () => {
  const notProvisioned = pick([official({ reachable: false, failureReason: 'relay-not-provisioned', requiresRelayConsent: true })]);
  assert.equal(notProvisioned.action, 'offline');
  assert.equal(notProvisioned.reason, 'relay-not-provisioned');
  assert.equal(notProvisioned.pathId, undefined);

  const empty = pick([]);
  assert.equal(empty.action, 'offline');
  assert.equal(empty.reason, 'no-candidates');
  assert.deepEqual(empty.candidates, []);

  const allDown = pick([lan({ reachable: false, failureReason: 'timeout' }), direct({ reachable: false })]);
  assert.equal(allDown.action, 'offline');
  assert.equal(allDown.reason, 'no-usable-path');
  assert.equal(allDown.pathId, undefined);

  const invalidPolicy = pick([lan()], { policy: 'cheapest' });
  assert.equal(invalidPolicy.action, 'fail');
  assert.equal(invalidPolicy.reason, 'invalid-policy');
  assert.equal(selectPath(null).reason, 'invalid-expected-host-id');
  assert.equal(selectPath({ expectedHostId: HOST }).reason, 'invalid-target-profile');
});

// ---------------------------------------------------------------------------
// 3. 安全事实：E2EE、未知保护、身份/证书/撤销/权限
// ---------------------------------------------------------------------------

test('requireE2ee never downgrades to plain-https or unknown protection', () => {
  const plain = selfHosted({ protection: 'plain-https' });
  const unknown = direct({ protection: 'unknown' });
  const r1 = pick([plain, unknown, official({ protection: 'plain-https' })], { requireE2ee: true });
  assert.equal(r1.action, 'fail');
  assert.equal(r1.reason, 'e2ee-required-no-eligible-path');
  assert.equal(r1.pathId, undefined);
  assert.equal(r1.candidates.every((c) => c.usable === false && c.reason === 'e2ee-required'), true);

  const e2eeRelay = pick([plain, official({ protection: 'e2ee' })], { requireE2ee: true });
  assert.equal(e2eeRelay.action, 'connect');
  assert.equal(e2eeRelay.pathId, 'relay-official');

  const e2eeDirect = pick([plain, direct({ protection: 'e2ee' })], { requireE2ee: true });
  assert.equal(e2eeDirect.action, 'connect');
  assert.equal(e2eeDirect.pathId, 'p2p-1');
  assert.equal(e2eeDirect.path.e2ee, true);

  const noE2eePath = pick([plain, unknown], { requireE2ee: true, currentPathId: 'p2p-1' });
  assert.equal(noE2eePath.action, 'fail');
  assert.equal(noE2eePath.reason, 'e2ee-required-no-eligible-path');
});

test('unknown or unproven protection is not selected even when E2EE is not required', () => {
  for (const bad of [{ protection: 'unknown' }, { protection: undefined }, { protection: 'none' }, { protection: 'tls-ish' }]) {
    const r = pick([direct({ ...bad })]);
    assert.equal(r.action, 'offline');
    assert.equal(r.reason, 'protection-unverified');
    assert.equal(r.pathId, undefined);
    assert.equal(eligibleCandidates(r).length, 0);
  }
  const good = pick([direct({ protection: 'unknown' }), selfHosted({ protection: 'plain-https' })]);
  assert.equal(good.action, 'connect');
  assert.equal(good.pathId, 'self-1');
  assert.equal(good.path.e2ee, false);
});

test('identity mismatch, certificate error, revocation, permission denial fail and never route around', () => {
  const cases = [
    [{ verifiedHostId: OTHER_HOST }, 'identity-mismatch'],
    [{ failureReason: 'identity-mismatch' }, 'identity-mismatch'],
    [{ failureReason: 'certificate-error' }, 'certificate-error'],
    [{ certificateValid: false }, 'certificate-error'],
    [{ failureReason: 'certificate_revoked' }, 'revoked'],
    [{ revoked: true }, 'revoked'],
    [{ failureReason: 'permission-denied' }, 'permission-denied'],
    [{ permissionDenied: true }, 'permission-denied'],
    [{ failureReason: 'permission denied by user' }, 'permission-denied'],
  ];
  for (const [extra, expected] of cases) {
    const suspect = direct(extra);
    const r = pick([suspect, official(), selfHosted()], { currentPathId: suspect.id });
    assert.equal(r.action, 'fail', `${JSON.stringify(extra)} -> fail`);
    assert.equal(r.reason, `security-failure:${expected}`);
    assert.equal(r.securityReason, expected);
    assert.equal(r.pathId, 'p2p-1');
    assert.equal(eligibleCandidates(r).includes('relay-official'), true, 'relay factually usable but must not be connected');
    assert.equal(eligibleCandidates(r).includes('self-1'), true);

    const fresh = pick([suspect, lan()]);
    assert.equal(fresh.action, 'fail', 'security failure blocks even a fresh auto selection');
    assert.equal(fresh.reason, `security-failure:${expected}`);
  }
});

test('revocation and permission denial take priority and a bad non-current candidate also blocks silent bypass', () => {
  const both = pick([direct({ failureReason: 'permission-denied' }), selfHosted({ failureReason: 'revoked' }), lan()]);
  assert.equal(both.action, 'fail');
  assert.equal(both.reason, 'security-failure:revoked');

  const deviceDenied = pick([direct({ deviceAuthOk: false }), official()], { currentPathId: 'p2p-1' });
  assert.equal(deviceDenied.action, 'fail');
  assert.equal(deviceDenied.reason, 'security-failure:device-auth-denied');

  const rogueBackup = pick([lan(), direct({ id: 'p2p-rogue', verifiedHostId: OTHER_HOST })]);
  assert.equal(rogueBackup.action, 'fail');
  assert.equal(rogueBackup.reason, 'security-failure:identity-mismatch');

  const relayWeird = pick([official({ verifiedHostId: OTHER_HOST }), selfHosted()]);
  assert.equal(relayWeird.action, 'fail');
  assert.equal(relayWeird.reason, 'security-failure:identity-mismatch');
});

test('ordinary timeout/unreachable failures may fail over to a usable path', () => {
  const timedOut = pick([direct({ reachable: false, failureReason: 'timeout' }), selfHosted()], { currentPathId: 'p2p-1' });
  assert.equal(timedOut.action, 'connect');
  assert.equal(timedOut.pathId, 'self-1');
  assert.equal(timedOut.reason, 'failover');
  assert.equal(timedOut.previousPathId, 'p2p-1');
  assert.equal(timedOut.path.displayType, 'self-hosted');

  const staleAuth = pick([direct({ reachable: false, deviceAuthOk: false, failureReason: 'timeout' }), lan()], { currentPathId: 'p2p-1' });
  assert.equal(staleAuth.action, 'connect');
  assert.equal(staleAuth.pathId, 'lan-1');
  assert.equal(staleAuth.reason, 'failover');

  const dropped = pick([lan({ reachable: false }), official()]);
  assert.equal(dropped.action, 'connect');
  assert.equal(dropped.pathId, 'relay-official');
  assert.equal(dropped.reason, 'designated-relay');
});

test('gate rejects unmet profile, auth, host and unverified protection facts', () => {
  const r = pick([
    lan({ profile: 'other-profile' }),
    selfHosted({ deviceAuthOk: undefined }),
    direct({ verifiedHostId: '' }),
    official({ deviceAuthOk: undefined }),
  ]);
  assert.equal(r.action, 'offline');
  assert.equal(r.reason, 'no-usable-path');
  assert.equal(eligibleCandidates(r).length, 0);
  assert.equal(r.candidates.find((c) => c.pathId === 'lan-1').reason, 'profile-mismatch');
  assert.equal(r.candidates.find((c) => c.pathId === 'self-1').reason, 'device-auth-unverified');
  assert.equal(r.candidates.find((c) => c.pathId === 'p2p-1').reason, 'unverified-host');
  assert.equal(r.candidates.find((c) => c.pathId === 'relay-official').reason, 'device-auth-unverified');
});

// ---------------------------------------------------------------------------
// 4. 抖动、直连恢复、in-flight
// ---------------------------------------------------------------------------

test('current usable path is kept despite minor latency jitter or faster same-tier newcomer', () => {
  const current = selfHosted({ latencyMs: 90, wasStable: true });
  const faster = direct({ latencyMs: 2, wasStable: true, recentSuccessRate: 1 });
  const r = pick([current, faster], { currentPathId: 'self-1' });
  assert.equal(r.action, 'stay');
  assert.equal(r.pathId, 'self-1');
  assert.equal(r.reason, 'current-path-stable');

  const jitter = pick([selfHosted({ latencyMs: 95 }), selfHosted({ id: 'self-2', latencyMs: 5 })], { currentPathId: 'self-1' });
  assert.equal(jitter.action, 'stay');
  assert.equal(jitter.pathId, 'self-1');

  const unknownStability = pick([direct({ wasStable: undefined, latencyMs: 80 }), selfHosted({ latencyMs: 1, wasStable: true })], { currentPathId: 'p2p-1' });
  assert.equal(unknownStability.action, 'stay');
  assert.equal(unknownStability.pathId, 'p2p-1');
});

test('explicit stable recovery or higher-priority LAN availability may switch an otherwise usable path', () => {
  const recovered = pick([selfHosted({ wasStable: false, latencyMs: 5 }), direct({ wasStable: true, latencyMs: 40 })], { currentPathId: 'self-1' });
  assert.equal(recovered.action, 'connect');
  assert.equal(recovered.pathId, 'p2p-1');
  assert.equal(recovered.reason, 'stable-path-recovered');
  assert.equal(recovered.previousPathId, 'self-1');

  const notYetStable = pick([selfHosted({ wasStable: false, latencyMs: 5 }), direct({ wasStable: false, latencyMs: 1 })], { currentPathId: 'self-1' });
  assert.equal(notYetStable.action, 'stay');
  assert.equal(notYetStable.pathId, 'self-1');

  const lanAppears = pick([direct({ wasStable: true, latencyMs: 2 }), lan({ wasStable: true, latencyMs: 80 })], { currentPathId: 'p2p-1' });
  assert.equal(lanAppears.action, 'connect');
  assert.equal(lanAppears.pathId, 'lan-1');
  assert.equal(lanAppears.reason, 'preferred-lan-available');

  const relayCurrent = pick([official(), selfRelay({ wasStable: false, latencyMs: 1 })], { currentPathId: 'relay-official' });
  assert.equal(relayCurrent.action, 'stay', 'another relay never displaces a usable current relay');
  assert.equal(relayCurrent.pathId, 'relay-official');
});

test('direct recovery switches back from a relay only after every eligibility check passes', () => {
  const relay = official({ wasStable: true, latencyMs: 30 });
  for (const broken of [
    direct({ reachable: false }),
    direct({ deviceAuthOk: undefined }),
    direct({ verifiedHostId: '' }),
    direct({ protection: 'unknown' }),
    direct({ wasStable: false }),
    direct({ profile: 'other-profile' }),
  ]) {
    const r = pick([relay, broken], { currentPathId: 'relay-official' });
    assert.equal(r.action, 'stay', JSON.stringify(broken));
    assert.equal(r.pathId, 'relay-official');
  }

  const recovered = pick([relay, direct({ wasStable: true, latencyMs: 60 })], { currentPathId: 'relay-official', requireE2ee: true });
  assert.equal(recovered.action, 'connect');
  assert.equal(recovered.pathId, 'p2p-1');
  assert.equal(recovered.reason, 'direct-recovered');
  assert.equal(recovered.previousPathId, 'relay-official');
  assert.equal(recovered.path.isRelay, false);

  const selfHostedRecovered = pick([relay, selfHosted({ wasStable: true, protection: 'plain-https' })], { currentPathId: 'relay-official' });
  assert.equal(selfHostedRecovered.action, 'connect');
  assert.equal(selfHostedRecovered.pathId, 'self-1');
  assert.equal(selfHostedRecovered.reason, 'direct-recovered');

  const e2eeNoDowngrade = pick([official({ protection: 'e2ee' }), selfHosted({ protection: 'plain-https' })], { currentPathId: 'relay-official', requireE2ee: true });
  assert.equal(e2eeNoDowngrade.action, 'stay');
  assert.equal(e2eeNoDowngrade.pathId, 'relay-official');
});

test('inFlight defers needed switches and preserves the current path; no switch means stay', () => {
  const failover = pick([direct({ reachable: false, failureReason: 'timeout' }), lan()], { currentPathId: 'p2p-1', inFlight: true });
  assert.equal(failover.action, 'defer');
  assert.equal(failover.pathId, 'p2p-1');
  assert.equal(failover.pendingPathId, 'lan-1');
  assert.equal(failover.reason, 'in-flight-operation');
  assert.equal(failover.pendingReason, 'failover');

  const recovery = pick([official(), direct()], { currentPathId: 'relay-official', inFlight: true });
  assert.equal(recovery.action, 'defer');
  assert.equal(recovery.pathId, 'relay-official');
  assert.equal(recovery.pendingPathId, 'p2p-1');
  assert.equal(recovery.pendingPath.isRelay, false);

  const stable = pick([selfHosted(), direct({ latencyMs: 1 })], { currentPathId: 'self-1', inFlight: true });
  assert.equal(stable.action, 'stay');
  assert.equal(stable.pathId, 'self-1');

  const newConnection = pick([lan()], { inFlight: true });
  assert.equal(newConnection.action, 'connect');
  assert.equal(newConnection.pathId, 'lan-1');
});

// ---------------------------------------------------------------------------
// 5. 会话、代次、操作重放、续传、预览
// ---------------------------------------------------------------------------

test('session generation increments only on real switch/new connection and rejects stale events', () => {
  const session = createPathSession({ policy: 'auto', expectedHostId: HOST, targetProfile: PROFILE });
  assert.equal(session.generation, 0);
  assert.equal(session.currentPathId, null);
  assert.equal(session.acceptEvent(0), true, 'current generation is 0 before any connection');
  assert.equal(session.acceptEvent(-1), false);

  const d1 = session.decide({ candidates: [lan()] });
  assert.equal(d1.action, 'connect');
  assert.equal(d1.generation, 1);
  assert.equal(d1.previousGeneration, 0);
  assert.equal(d1.switched, true);
  assert.equal(session.generation, 1);
  assert.equal(session.currentPathId, 'lan-1');
  assert.equal(session.acceptEvent(1), true);
  assert.equal(session.acceptEvent(0), false);
  assert.equal(session.acceptEvent(2), false);
  assert.equal(session.acceptEvent('1'), false);
  assert.equal(session.acceptEvent(undefined), false);

  assert.equal(d1.previewMustStop, true);
  assert.equal(session.preview.mustStop, true);
  assert.equal(session.preview.verified, false);
  assert.equal(session.markPreviewVerified(), true);
  assert.equal(session.preview.verified, true);

  const d2 = session.decide({ candidates: [lan({ latencyMs: 30 }), direct({ latencyMs: 1 })] });
  assert.equal(d2.action, 'stay');
  assert.equal(d2.generation, 1);
  assert.equal(d2.previousGeneration, 1);
  assert.equal(d2.switched, false);
  assert.equal(session.generation, 1);
  assert.equal(session.acceptEvent(1), true);
  assert.equal(d2.previewMustStop, false);
  assert.equal(d2.previewRecheckRequired, false);
});

test('session in-flight read defers switch; unknown read is not replayed; explicit failed read retries; new generation rejects old events', () => {
  const session = createPathSession({ policy: 'auto', expectedHostId: HOST, targetProfile: PROFILE });
  session.decide({ candidates: [lan()] });
  const read = session.beginOperation({ id: 'read-1', kind: 'read' });
  assert.equal(read.generation, 1);
  assert.equal(read.pathId, 'lan-1');
  assert.equal(read.status, 'pending');
  assert.equal(session.inFlight, true);
  assert.equal(session.shouldReplayOperation('read-1'), false, 'pending read is not yet an explicit failure');

  const dDefer = session.decide({ candidates: [lan({ reachable: false, failureReason: 'timeout' }), direct()] });
  assert.equal(dDefer.action, 'defer', 'pending operation implies in-flight even if input omits inFlight');
  assert.equal(dDefer.generation, 1);
  assert.equal(dDefer.pathId, 'lan-1');
  assert.equal(dDefer.pendingPathId, 'p2p-1');
  assert.equal(dDefer.switched, false);
  assert.equal(dDefer.previewMustStop, false);
  assert.equal(session.acceptEvent(1), true);
  assert.equal(session.currentPathId, 'lan-1');

  assert.equal(session.markUnknown('read-1'), true);
  assert.equal(session.inFlight, false);
  assert.equal(session.shouldReplayOperation('read-1'), false, 'unknown read must not auto replay');
  assert.equal(session.shouldReplayOperation(read), false, 'plain snapshot with committed undefined also not replayable');
  assert.equal(session.settleOperation('read-1', { committed: false }), true);
  const settled = session.operations.find((op) => op.id === 'read-1');
  assert.equal(settled.committed, false);
  assert.equal(settled.unknown, false);
  assert.equal(settled.status, 'not-committed');
  assert.equal(session.shouldReplayOperation('read-1'), true, 'explicitly uncommitted read-only op may retry');
  assert.equal(session.shouldReplayOperation(settled), true);

  const dFailover = session.decide({ candidates: [lan({ reachable: false, failureReason: 'timeout' }), direct()] });
  assert.equal(dFailover.action, 'connect');
  assert.equal(dFailover.pathId, 'p2p-1');
  assert.equal(dFailover.generation, 2);
  assert.equal(dFailover.previousGeneration, 1);
  assert.equal(dFailover.previousPathId, 'lan-1');
  assert.equal(dFailover.switched, true);
  assert.equal(dFailover.previewMustStop, true);
  assert.equal(dFailover.previewRecheckRequired, true);
  assert.equal(session.generation, 2);
  assert.equal(session.currentPathId, 'p2p-1');
  assert.equal(session.acceptEvent(1), false, 'late event from old generation is dropped');
  assert.equal(session.acceptEvent(2), true);
  assert.equal(session.preview.verified, false, 'preview verification is reset on switch');

  const dPreferred = session.decide({ candidates: [direct(), lan()] });
  assert.equal(dPreferred.action, 'connect');
  assert.equal(dPreferred.pathId, 'lan-1');
  assert.equal(dPreferred.reason, 'preferred-lan-available');
  assert.equal(dPreferred.generation, 3);
  assert.equal(session.acceptEvent(2), false);
  assert.equal(session.acceptEvent(3), true);

  const dOffline = session.decide({ candidates: [] });
  assert.equal(dOffline.action, 'offline');
  assert.equal(dOffline.generation, 3);
  assert.equal(dOffline.switched, false);
  assert.equal(session.currentPathId, null);
  assert.equal(session.connected, false);
  assert.equal(dOffline.previewMustStop, true);
  assert.equal(session.markPreviewVerified(), false, 'cannot verify preview while offline');

  const dReconnect = session.decide({ candidates: [direct()] });
  assert.equal(dReconnect.action, 'connect');
  assert.equal(dReconnect.generation, 4, 'new connection after offline increments even for same pathId');
  assert.equal(dReconnect.pathId, 'p2p-1');
  assert.equal(session.acceptEvent(3), false);
  assert.equal(session.acceptEvent(4), true);
});

test('session write/upload/approval unknown or uncommitted are never auto replayed; only read is retryable', () => {
  const session = createPathSession({ policy: 'auto', expectedHostId: HOST, targetProfile: PROFILE });
  session.decide({ candidates: [lan()] });

  const write = session.beginOperation({ id: 'w1', kind: 'write' });
  const upload = session.beginOperation({ id: 'u1', kind: 'upload' });
  const approval = session.beginOperation({ id: 'a1', kind: 'approval' });
  assert.equal(write.kind, 'write');
  assert.equal(upload.kind, 'upload');
  assert.equal(approval.kind, 'approval');
  assert.equal(session.inFlight, true);

  assert.equal(session.markUnknown('w1'), true);
  assert.equal(session.shouldReplayOperation('w1'), false);
  assert.equal(session.settleOperation('w1', { committed: false }), true);
  assert.equal(session.shouldReplayOperation('w1'), false, 'side-effect op is not replayable even when explicitly uncommitted');

  assert.equal(session.markUnknown('u1'), true);
  assert.equal(session.shouldReplayOperation('u1'), false);
  assert.equal(session.settleOperation('u1', { committed: false }), true);
  assert.equal(session.shouldReplayOperation('u1'), false);

  assert.equal(session.markUnknown('a1'), true);
  assert.equal(session.settleOperation('a1', { committed: true }), true);
  assert.equal(session.shouldReplayOperation('a1'), false);
  assert.equal(session.markUnknown('a1'), false, 'committed approval cannot become unknown');

  assert.equal(shouldReplayOperation({ kind: 'write', committed: false }), false);
  assert.equal(shouldReplayOperation({ kind: 'upload', committed: false }), false);
  assert.equal(shouldReplayOperation({ kind: 'approval', committed: false }), false);
  assert.equal(shouldReplayOperation({ kind: 'write', committed: false, unknown: true }), false);
  assert.equal(shouldReplayOperation({ kind: 'write', committed: false, disconnected: true }), false);
  assert.equal(shouldReplayOperation({ kind: 'delete-everything', committed: false }), false, 'unknown kinds are never read-only');
  assert.equal(shouldReplayOperation({ kind: 'read', committed: true }), false);
  assert.equal(shouldReplayOperation({ kind: 'read' }), false);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false, unknown: true }), false);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false, status: 'unknown' }), false);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false, status: 'committed' }), false);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false, retryable: false }), false);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false, autoRetry: false }), false);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false }), true);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false, status: 'failed', disconnected: true }), true);
  assert.equal(shouldReplayOperation({ kind: 'read', committed: false, unknown: false }), true);
  assert.equal(shouldReplayOperation(null), false);
  assert.equal(shouldReplayOperation('missing-id'), false);

  assert.throws(() => session.beginOperation({ id: 'bad', kind: 'delete' }), /unsupported operation kind/);
  assert.throws(() => session.beginOperation({ id: '', kind: 'read' }), /non-empty string/);
  assert.throws(() => session.beginOperation(null), /requires/);
  assert.throws(() => session.settleOperation('u1', {}), /committed/);
  assert.throws(() => session.settleOperation('u1', { committed: 'yes' }), /committed/);
  assert.equal(session.settleOperation('missing', { committed: true }), false);
  assert.equal(session.markUnknown('missing'), false);
  assert.throws(() => session.settleOperation('u1', { committed: true }), /cannot commit/, 'already-known uncommitted write cannot be flipped to committed without evidence');

  const approval2 = session.beginOperation({ id: 'a2', kind: 'approval' });
  assert.equal(approval2.status, 'pending');
  assert.throws(() => session.beginOperation({ id: 'a2', kind: 'approval' }), /already unresolved/);
  assert.equal(session.settleOperation('a2', { committed: true }), true);
  assert.throws(() => session.settleOperation('a2', { committed: false }), /cannot uncommit/);
});

test('resumeUpload requires verified same-source same-id same-offset bounds and retryable range', () => {
  const op = { kind: 'upload', committed: false };
  const base = {
    op, fileId: 'file-9', offset: 256, remoteFileId: 'file-9', remoteOffset: 256,
    sameSource: true, channelSupportsResume: true, size: 4096,
  };
  assert.equal(resumeUpload(base), true);
  assert.equal(canResumeUpload(base), true);
  assert.equal(canResumeUpload({ ...base, offset: 0, remoteOffset: 0 }), true, 'resume can begin at verified zero offset');

  const rejects = [
    { channelSupportsResume: false },
    { channelSupportsResume: undefined },
    { channelSupportsResume: 'true' },
    { op: { kind: 'upload', committed: false, supportsResume: false } },
    { op: { kind: 'upload', committed: false, clientSupportsResume: false } },
    { op: { kind: 'upload', committed: false, remoteSupportsResume: false } },
    { op: { kind: 'upload', committed: false, serverSupportsResume: false } },
    { sameSource: false },
    { sameSource: undefined },
    { fileId: 'file-other' },
    { remoteFileId: 'file-other' },
    { fileId: '', remoteFileId: '' },
    { fileId: undefined },
    { remoteFileId: undefined },
    { offset: 128 },
    { remoteOffset: 128 },
    { offset: -1, remoteOffset: -1 },
    { offset: 1.5, remoteOffset: 1.5 },
    { offset: '256', remoteOffset: '256' },
    { offset: NaN, remoteOffset: NaN },
    { offset: 4096, remoteOffset: 4096 },
    { offset: 8192, remoteOffset: 8192 },
    { size: 4096, offset: 5000, remoteOffset: 5000 },
    { size: 0 },
    { size: -1 },
    { size: NaN },
    { size: Infinity },
    { size: undefined },
    { op: { kind: 'upload', committed: false, size: 2048 } },
    { op: { kind: 'upload', committed: false, totalSize: 2048 } },
    { op: { kind: 'upload', committed: false, fileId: 'other-file' } },
    { op: { kind: 'upload', committed: true } },
    { op: { kind: 'upload', status: 'committed' } },
    { op: { kind: 'upload', status: 'done' } },
    { op: { kind: 'upload', status: 'cancelled', committed: false } },
    { op: { kind: 'upload', committed: false, cancelled: true } },
    { op: { kind: 'upload', committed: false, errorRetryable: false } },
    { op: { kind: 'upload', committed: false, retryable: false } },
    { op: { kind: 'upload', status: 'pending' } },
    { op: { kind: 'upload', status: 'uploading' } },
    { op: { kind: 'upload', status: 'settled', committed: false } },
    { op: { kind: 'write', committed: false } },
    { op: { kind: 'read', committed: false } },
    { op: null },
    { op: undefined },
  ];
  for (const patch of rejects) {
    assert.equal(resumeUpload({ ...base, ...patch }), false, `must reject ${JSON.stringify(patch)}`);
    assert.equal(canResumeUpload({ ...base, ...patch }), false);
  }
  assert.equal(resumeUpload(null), false);
  assert.equal(resumeUpload(undefined), false);
  assert.equal(resumeUpload({}), false);
  assert.equal(resumeUpload({ ...base, op: { kind: 'upload', status: 'failed', committed: false } }), true);
  assert.equal(resumeUpload({ ...base, op: { kind: 'upload', status: 'unknown', committed: undefined } }), true);
  assert.equal(resumeUpload({ ...base, op: { kind: 'upload', status: 'pending' } }), false, 'still in-flight, not yet an error retry');
  assert.equal(resumeUpload({ ...base, op: { kind: 'upload', status: 'interrupted', committed: false } }), true);
});

test('resumeUpload works with session operation lifecycle; unknown upload resumes only with exact remote offset', () => {
  const session = createPathSession({ policy: 'auto', expectedHostId: HOST, targetProfile: PROFILE });
  session.decide({ candidates: [lan()] });
  session.beginOperation({ id: 'upload-1', kind: 'upload' });
  assert.equal(resumeUpload({ op: session.operations[0], fileId: 'f1', offset: 512, remoteFileId: 'f1', remoteOffset: 512, sameSource: true, channelSupportsResume: true, size: 2048 }), false, 'still-pending upload is not in the error retry range');
  assert.equal(resumeUpload({ op: session.operations[0], fileId: 'f1', offset: 512, remoteFileId: 'f1', remoteOffset: 480, sameSource: true, channelSupportsResume: true, size: 2048 }), false, 'remote offset mismatch must not splice');

  session.markUnknown('upload-1');
  const unknown = session.operations[0];
  assert.equal(unknown.status, 'unknown');
  assert.equal(session.shouldReplayOperation('upload-1'), false, 'unknown upload is not auto replayed');
  assert.equal(resumeUpload({ op: unknown, fileId: 'f1', offset: 512, remoteFileId: 'f1', remoteOffset: 512, sameSource: true, channelSupportsResume: true, size: 2048 }), true);
  assert.equal(resumeUpload({ op: unknown, fileId: 'f1', offset: 512, remoteFileId: 'f2', remoteOffset: 512, sameSource: true, channelSupportsResume: true, size: 2048 }), false);
  assert.equal(resumeUpload({ op: unknown, fileId: 'f1', offset: 2048, remoteFileId: 'f1', remoteOffset: 2048, sameSource: true, channelSupportsResume: true, size: 1024 }), false, 'offset beyond size cannot resume');

  session.settleOperation('upload-1', { committed: true });
  assert.equal(resumeUpload({ op: session.operations[0], fileId: 'f1', offset: 512, remoteFileId: 'f1', remoteOffset: 512, sameSource: true, channelSupportsResume: true, size: 2048 }), false, 'committed upload never resumes');

  session.beginOperation({ id: 'upload-2', kind: 'upload' });
  session.settleOperation('upload-2', { committed: false });
  const failed = session.operations.find((op) => op.id === 'upload-2');
  assert.equal(failed.status, 'not-committed');
  assert.equal(session.shouldReplayOperation('upload-2'), false, 'upload is still not auto-replayed from scratch');
  assert.equal(resumeUpload({ op: failed, fileId: 'f2', offset: 100, remoteFileId: 'f2', remoteOffset: 100, sameSource: true, channelSupportsResume: true, size: 300 }), true, 'verified partial resume remains allowed after explicit non-commit');
});

test('any switch or recovery requires stopping live preview and rechecking viewing conditions', () => {
  assert.equal(requiresPreviewReverify('lan-1', 'p2p-1'), true);
  assert.equal(requiresPreviewReverify('lan-1', 'lan-1'), false);
  assert.equal(requiresPreviewReverify(null, 'lan-1'), true);
  assert.equal(requiresPreviewReverify('lan-1', null), true);
  assert.equal(requiresPreviewReverify(undefined, undefined), false);
  assert.equal(requiresPreviewReverify({ previousPathId: 'a', nextPathId: 'b' }), true);
  assert.equal(requiresPreviewReverify({ previousPathId: 'a', nextPathId: 'a' }), false);
  assert.equal(mustStopPreview('lan-1', 'relay-official'), true);
  assert.equal(mustStopPreview('lan-1', 'lan-1'), false);
  assert.equal(canReusePreviewAfterSwitch('lan-1', 'lan-1'), true);
  assert.equal(canReusePreviewAfterSwitch('lan-1', 'p2p-1'), false);

  const session = createPathSession({ policy: 'auto', expectedHostId: HOST, targetProfile: PROFILE });
  const first = session.decide({ candidates: [direct()] });
  assert.equal(first.action, 'connect');
  assert.equal(first.previewMustStop, true);
  assert.equal(first.previewRecheckRequired, true);
  session.markPreviewVerified();
  const stable = session.decide({ candidates: [direct()] });
  assert.equal(stable.previewMustStop, false);
  assert.equal(stable.previewRecheckRequired, false);
  const recovered = session.decide({ candidates: [direct(), lan()] });
  assert.equal(recovered.action, 'connect');
  assert.equal(recovered.previewMustStop, true);
  assert.equal(recovered.previewRecheckRequired, true);
  assert.equal(session.preview.verified, false);
  assert.equal(session.preview.pathId, 'lan-1');
});

// ---------------------------------------------------------------------------
// 6. 计量归属
// ---------------------------------------------------------------------------

test('only official-relay business bytes count; direct/self-hosted/self-relay/TURN are excluded from official total', () => {
  const segments = [
    { pathType: 'p2p-direct', direction: 'down', bytes: 1000, service: 'business' },
    { pathType: 'lan', direction: 'up', bytes: 200, service: 'business' },
    { pathType: 'self-hosted', direction: 'down', bytes: 300, service: 'business' },
    { pathType: 'self-relay', eligibilityId: 'e1', direction: 'down', bytes: 400, service: 'business' },
    { pathType: 'turn-relay', eligibilityId: 'e1', direction: 'up', bytes: 50, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'down', bytes: 500, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e2', direction: 'up', bytes: 120, service: 'business' },
    { pathType: 'official-relay', direction: 'up', bytes: 30, service: 'business' },
  ];
  const snapshot = JSON.stringify(segments);
  const result = attributePathBytes(segments);
  assert.equal(JSON.stringify(segments), snapshot, 'input is not mutated');
  assert.deepEqual(result, attributePathBytes(segments), 'deterministic pure result');
  assert.deepEqual(result.officialTotal, { up: 150, down: 500, total: 650 });
  assert.deepEqual(result.byEligibility, {
    e1: { up: 0, down: 500, total: 500 },
    e2: { up: 120, down: 0, total: 120 },
    unknown: { up: 30, down: 0, total: 30 },
  });
  assert.deepEqual(result.byPath, {
    lan: { up: 200, down: 0, total: 200 },
    'official-relay': { up: 150, down: 500, total: 650 },
    'p2p-direct': { up: 0, down: 1000, total: 1000 },
    'self-hosted': { up: 0, down: 300, total: 300 },
    'self-relay': { up: 0, down: 400, total: 400 },
    'turn-relay': { up: 50, down: 0, total: 50 },
  });
  assert.deepEqual(result.excluded.nonOfficial, { up: 250, down: 1700, total: 1950 });
  assert.deepEqual(result.excluded.nonOfficialByPath, {
    lan: { up: 200, down: 0, total: 200 },
    'p2p-direct': { up: 0, down: 1000, total: 1000 },
    'self-hosted': { up: 0, down: 300, total: 300 },
    'self-relay': { up: 0, down: 400, total: 400 },
    'turn-relay': { up: 50, down: 0, total: 50 },
  });
  assert.equal(result.excluded.nonOfficialByPath['official-relay'], undefined);
  const eligTotal = Object.values(result.byEligibility).reduce((sum, e) => sum + e.total, 0);
  assert.equal(eligTotal, result.officialTotal.total, 'eligibility buckets sum to official total');
});

test('signaling and negotiation overhead are listed separately and never count as user traffic', () => {
  const result = attributePathBytes([
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: 10, service: 'signaling' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'down', bytes: 20, service: 'negotiation' },
    { pathType: 'p2p-direct', direction: 'up', bytes: 5, service: 'signaling' },
    { pathType: 'self-relay', eligibilityId: 'e2', direction: 'down', bytes: 7, service: 'negotiation' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'down', bytes: 700, service: 'business' },
  ]);
  assert.deepEqual(result.officialTotal, { up: 0, down: 700, total: 700 });
  assert.deepEqual(result.byEligibility, { e1: { up: 0, down: 700, total: 700 } });
  assert.deepEqual(result.byPath, { 'official-relay': { up: 0, down: 700, total: 700 } });
  assert.deepEqual(result.excluded.signaling, { up: 15, down: 0, total: 15 });
  assert.deepEqual(result.excluded.negotiation, { up: 0, down: 27, total: 27 });
  assert.deepEqual(result.excluded.nonOfficial, { up: 0, down: 0, total: 0 });
});

test('eligibility aggregates across reconnects/devices; missing eligibility goes to unknown and never mixes with others', () => {
  const result = attributePathBytes([
    { pathType: 'official-relay', eligibilityId: 'elig-A', direction: 'up', bytes: 100, service: 'business', connectionId: 'conn-1', device: 'phone' },
    { pathType: 'official-relay', eligibilityId: 'elig-A', direction: 'up', bytes: 60, service: 'business', connectionId: 'conn-2', device: 'tablet' },
    { pathType: 'official-relay', eligibilityId: 'elig-A', direction: 'down', bytes: 400, service: 'business', connectionId: 'conn-2', device: 'tablet' },
    { pathType: 'official-relay', eligibilityId: 'elig-B', direction: 'down', bytes: 90, service: 'business' },
    { pathType: 'official-relay', eligibilityId: '', direction: 'down', bytes: 11, service: 'business' },
    { pathType: 'official-relay', eligibilityId: null, direction: 'up', bytes: 12, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'unknown', direction: 'down', bytes: 13, service: 'business' },
    { pathType: 'self-relay', eligibilityId: 'elig-A', direction: 'down', bytes: 5000, service: 'business' },
  ]);
  assert.deepEqual(result.byEligibility['elig-A'], { up: 160, down: 400, total: 560 });
  assert.deepEqual(result.byEligibility['elig-B'], { up: 0, down: 90, total: 90 });
  assert.deepEqual(result.byEligibility.unknown, { up: 12, down: 24, total: 36 });
  assert.equal(result.byEligibility.unknown.total, 36, 'unknown bucket holds only unattributed bytes');
  assert.deepEqual(result.officialTotal, { up: 172, down: 514, total: 686 });
});

test('eligibilityId option is the fallback for missing segment eligibility only', () => {
  const result = attributePathBytes([
    { pathType: 'official-relay', direction: 'up', bytes: 10, service: 'business' },
    { pathType: 'official-relay', eligibilityId: '', direction: 'up', bytes: 20, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'elig-explicit', direction: 'up', bytes: 30, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'unknown', direction: 'up', bytes: 40, service: 'business' },
    { pathType: 'p2p-direct', direction: 'up', bytes: 500, service: 'business' },
  ], { officialRelay: 'official-relay', eligibilityId: 'elig-default' });
  assert.deepEqual(result.byEligibility, {
    'elig-default': { up: 30, down: 0, total: 30 },
    'elig-explicit': { up: 30, down: 0, total: 30 },
    unknown: { up: 40, down: 0, total: 40 },
  });
  assert.deepEqual(result.officialTotal, { up: 100, down: 0, total: 100 });
});

test('negative, NaN and malformed segments are ignored and marked invalid without poisoning totals', () => {
  const before = attributePathBytes([{ pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: 80, service: 'business' }]);
  const result = attributePathBytes([
    null, 42, 'x', [], {},
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: -1, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: NaN, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: Infinity, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: 1.5, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: '100', service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'sideways', bytes: 100, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: 100, service: 'advertisement' },
    { pathType: 'satellite', eligibilityId: 'e1', direction: 'up', bytes: 100, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: 100 },
    { pathType: 'official-relay', eligibilityId: 'e1', direction: 'up', bytes: 80, service: 'business' },
    { pathType: 'lan', eligibilityId: 'e1', direction: 'down', bytes: 0, service: 'business' },
  ]);
  assert.equal(result.excluded.invalid.count, 14);
  assert.deepEqual(result.officialTotal, { up: 80, down: 0, total: 80 });
  assert.deepEqual(result.officialTotal, before.officialTotal);
  assert.deepEqual(result.byEligibility, { e1: { up: 80, down: 0, total: 80 } });
  assert.deepEqual(result.byPath, { 'official-relay': { up: 80, down: 0, total: 80 } }, 'zero-byte segments add no entries');
});

test('non-array inputs are safe and yield empty deterministic attribution', () => {
  for (const input of [null, undefined, false, 0, 'segments', {}, { length: 1 }]) {
    const result = attributePathBytes(input);
    assert.deepEqual(result.officialTotal, { up: 0, down: 0, total: 0 });
    assert.deepEqual(result.byEligibility, {});
    assert.deepEqual(result.byPath, {});
    assert.deepEqual(result.excluded.signaling, { up: 0, down: 0, total: 0 });
    assert.deepEqual(result.excluded.negotiation, { up: 0, down: 0, total: 0 });
    assert.deepEqual(result.excluded.nonOfficial, { up: 0, down: 0, total: 0 });
    assert.deepEqual(result.excluded.nonOfficialByPath, {});
  }
  assert.equal(attributePathBytes(null).excluded.invalid.count, 0);
  assert.equal(attributePathBytes('segments').excluded.invalid.count, 1);
  assert.equal(attributePathBytes({}).excluded.invalid.count, 1);
  assert.equal(attributePathBytes([]).excluded.invalid.count, 0);
});

test('prototype-ish eligibility keys are handled as plain data without pollution', () => {
  const result = attributePathBytes([
    { pathType: 'official-relay', eligibilityId: '__proto__', direction: 'up', bytes: 5, service: 'business' },
    { pathType: 'official-relay', eligibilityId: 'constructor', direction: 'down', bytes: 7, service: 'business' },
  ]);
  assert.equal(Object.getPrototypeOf(result.byEligibility), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(Object.getOwnPropertyDescriptor(result.byEligibility, '__proto__').value, { up: 5, down: 0, total: 5 });
  assert.deepEqual(result.byEligibility.constructor, { up: 0, down: 7, total: 7 });
  assert.deepEqual(result.officialTotal, { up: 5, down: 7, total: 12 });
});
