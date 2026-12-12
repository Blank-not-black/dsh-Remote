'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const service = name => join(project, 'services', name + '.ets')
const load = async name => import('data:text/javascript,' +
  encodeURIComponent(stripTypeScriptTypes(readFileSync(service(name), 'utf8'))))
const read = path => readFileSync(path, 'utf8')

const checkpointRaw = (scope, lastSuccess, extra = {}) => JSON.stringify({
  version: 1,
  records: [{ scope, mux: { sequence: 0, epoch: '' }, host: { sequence: 0, epoch: '' }, pending: [],
    lastSuccess, primed: true, ...extra }]
})

test('HarmonyOS background tiers accept only off/20/30/60 and fall back to off', async () => {
  const policy = await load('BackgroundPollingPolicy')
  for (const value of [0, 20, 30, 60]) assert.equal(policy.validBackgroundMinutes(value), true)
  for (const value of [15, 10, 45, 61, -20, 1, 20.5, NaN, Infinity, '20', '60', null, undefined]) {
    assert.equal(policy.validBackgroundMinutes(value), false, String(value) + ' must be rejected')
    assert.equal(policy.readBackgroundMinutes(value), 0)
  }
  assert.equal(policy.readBackgroundMinutes(30), 30)
  assert.equal(policy.backgroundMinutesLabel(0), '关闭')
  assert.equal(policy.backgroundMinutesLabel(20), '20 分钟')
  assert.equal(policy.backgroundMinutesLabel(15), '关闭')
})

test('HarmonyOS background checkpoint rejects corrupt data and never leaks another scope', async () => {
  const policy = await load('BackgroundPollingPolicy')
  const history = await load('HistoryCache')
  const scopeA = history.historyCacheScope('https://a.test', 'token-a')
  const scopeB = history.historyCacheScope('https://a.test', 'token-b')
  assert.match(scopeA, /^[0-9a-f]{64}$/)
  assert.notEqual(scopeA, scopeB, 'the same address with a different token is another scope')

  const now = 10000
  const raw = policy.writeBackgroundState('', scopeA, {
    scope: scopeA, mux: { sequence: 12, epoch: 'epoch-1' }, host: { sequence: 7, epoch: 'epoch-1' },
    pending: ['a1', 'a2'], lastSuccess: 9000, primed: true
  }, now)
  assert.deepEqual(policy.readBackgroundState(raw, scopeA, now), {
    scope: scopeA, mux: { sequence: 12, epoch: 'epoch-1' }, host: { sequence: 7, epoch: 'epoch-1' },
    pending: ['a1', 'a2'], lastSuccess: 9000, primed: true
  })
  const other = policy.readBackgroundState(raw, scopeB, now)
  assert.deepEqual(other.pending, [], 'pending requests are not inherited by another scope')
  assert.equal(other.lastSuccess, 0, 'last check time is not inherited by another scope')
  assert.equal(other.primed, false)

  const switched = policy.writeBackgroundState(raw, scopeB, {
    scope: scopeB, mux: { sequence: 3, epoch: 'epoch-b' }, host: { sequence: 1, epoch: 'epoch-b' },
    pending: ['b1'], lastSuccess: 9500, primed: true
  }, now)
  assert.equal(policy.backgroundLastSuccess(switched, scopeA, now), 9000, 'A -> B keeps the A record')
  assert.equal(policy.backgroundLastSuccess(switched, scopeB, now), 9500)
  assert.deepEqual(policy.readBackgroundState(switched, scopeA, now).pending, ['a1', 'a2'])

  assert.equal(policy.readBackgroundState('{not json', scopeA, now).lastSuccess, 0)
  assert.equal(policy.readBackgroundState('null', scopeA, now).pending.length, 0)
  assert.equal(policy.readBackgroundState(raw, '', now).pending.length, 0)
  assert.equal(policy.readBackgroundState('', scopeA, now).primed, false)
  assert.equal(policy.readBackgroundState(JSON.stringify({ version: 99, records: [] }), scopeA, now).lastSuccess, 0)
  assert.equal(policy.backgroundLastSuccess(checkpointRaw(scopeA, 9000, { pending: ['bad id'] }), scopeA, now), 0)

  const removed = policy.removeBackgroundScope(switched, scopeA, now)
  assert.equal(policy.backgroundLastSuccess(removed, scopeA, now), 0)
  assert.equal(policy.backgroundLastSuccess(removed, scopeB, now), 9500)
})

test('HarmonyOS background cursors are resumable only inside one uninterrupted epoch', async () => {
  const policy = await load('BackgroundPollingPolicy')
  const cursor = { sequence: 10, epoch: 'epoch-1' }
  assert.equal(policy.backgroundResumable(12, 'epoch-1', false, false, cursor), true)
  assert.equal(policy.backgroundResumable(12, 'epoch-2', false, false, cursor), false, 'epoch change resets')
  assert.equal(policy.backgroundResumable(12, 'epoch-1', true, false, cursor), false, 'gateway reset is not resumable')
  assert.equal(policy.backgroundResumable(12, 'epoch-1', false, true, cursor), false, 'truncated buffer is not resumable')
  assert.equal(policy.backgroundResumable(9, 'epoch-1', false, false, cursor), false, 'cursor regression resets')
  assert.equal(policy.backgroundResumable(-1, 'epoch-1', false, false, cursor), false)
  assert.equal(policy.backgroundResumable(12, 'bad epoch!', false, false, cursor), false)
  assert.equal(policy.backgroundResumable(12, 'epoch-1', false, false, { sequence: 0, epoch: '' }), true,
    'a fresh cursor is a legal baseline position')
  assert.equal(policy.backgroundCursor(12, '').sequence, 12)
  assert.equal(policy.backgroundCursor(1.5, 'epoch-1'), undefined)
})

test('HarmonyOS background reminders a request once and treats a reappearance as new', async () => {
  const policy = await load('BackgroundPollingPolicy')
  assert.deepEqual(policy.newBackgroundPending([], ['a'], false), [], 'the first observation only primes')
  assert.deepEqual(policy.newBackgroundPending(['a'], ['a', 'b'], true), ['b'], 'the same approval is reminded once')
  assert.deepEqual(policy.newBackgroundPending(['a', 'b'], ['a', 'b'], true), [])
  assert.deepEqual(policy.newBackgroundPending(['a'], ['a', 'a', 'b'], true), ['b'])
  const gone = policy.nextBackgroundPending(['a', 'b'], ['b'], true)
  assert.deepEqual(gone, ['b'], 'a full snapshot forgets a handled request')
  assert.deepEqual(policy.newBackgroundPending(gone, ['a', 'b'], true), ['a'],
    'a request that disappears and comes back counts as new')
  assert.deepEqual(policy.nextBackgroundPending(['a'], ['b'], false), ['a', 'b'],
    'an incremental page keeps earlier identities so they cannot be reminded twice')

  const many = Array.from({ length: 600 }, (_, index) => 'id' + index)
  assert.equal(policy.nextBackgroundPending([], many, true).length, 512)
  assert.equal(policy.newBackgroundPending([], many, true).length, 512)
  assert.equal(policy.writeBackgroundState('', 'scope-a', {
    scope: 'scope-a', mux: { sequence: 0, epoch: '' }, host: { sequence: 0, epoch: '' },
    pending: many, lastSuccess: 1, primed: true
  }, 100).includes('id600'), false)
})

test('HarmonyOS background stays quiet in the foreground, with notifications off or with live push', async () => {
  const policy = await load('BackgroundPollingPolicy')
  const until = policy.backgroundForegroundUntil(1000, true)
  assert.equal(until, 1000 + policy.BACKGROUND_FOREGROUND_GRACE)
  assert.equal(policy.backgroundInForegroundGrace(until, until - 1), true)
  assert.equal(policy.backgroundInForegroundGrace(until, until), false)
  assert.equal(policy.backgroundInForegroundGrace(0, 1), false)
  assert.equal(policy.backgroundForegroundUntil(1000, false), 0)

  assert.equal(policy.backgroundNoticeKind(true, true, false, 3, 1), policy.BACKGROUND_NOTICE_NONE,
    'a foreground app already shows the live reminder')
  assert.equal(policy.backgroundNoticeKind(false, false, false, 3, 1), policy.BACKGROUND_NOTICE_NONE,
    'a disabled message toggle publishes nothing')
  assert.equal(policy.backgroundNoticeKind(true, false, true, 3, 0), policy.BACKGROUND_NOTICE_NONE,
    'a live Push Kit registration covers pending requests')
  assert.equal(policy.backgroundNoticeKind(true, false, true, 0, 1), policy.BACKGROUND_NOTICE_ACTIVITY,
    'push does not cover task results')
  assert.equal(policy.backgroundNoticeKind(true, false, false, 2, 1), policy.BACKGROUND_NOTICE_PENDING)
  assert.equal(policy.backgroundNoticeKind(true, false, false, 0, 0), policy.BACKGROUND_NOTICE_NONE)

  assert.equal(policy.backgroundPushCoversPending(true, 5000, 4999), true)
  assert.equal(policy.backgroundPushCoversPending(true, 5000, 5000), false, 'an expired registration no longer covers')
  assert.equal(policy.backgroundPushCoversPending(false, 5000, 1), false)
  assert.equal(policy.backgroundPushCoversPending(true, 0, 1), false)
})

test('HarmonyOS last background check only accepts a safe past integer', async () => {
  const policy = await load('BackgroundPollingPolicy')
  const scope = 'scope-a'
  const now = 1700000000000
  for (const value of [1.5, -1, Number.MAX_SAFE_INTEGER, '123', null, true, {}, []]) {
    assert.equal(policy.backgroundLastSuccess(checkpointRaw(scope, value), scope, now), 0,
      String(value) + ' must not become a check time')
  }
  assert.equal(policy.backgroundLastSuccess(checkpointRaw(scope, 0), scope, now), 0)
  assert.equal(policy.backgroundLastSuccess(checkpointRaw(scope, now - 1), scope, now), now - 1)
  assert.equal(policy.backgroundLastSuccess('', scope, now), 0)
  assert.equal(policy.backgroundLastSuccess('{"version":1,"records":[]}', scope, now), 0)
  assert.equal(policy.backgroundCheckLabel(0, now), '还没有记录')
  assert.equal(policy.backgroundCheckLabel(now - 30000, now), '刚刚')
  assert.equal(policy.backgroundCheckLabel(now - 5 * 60000, now), '5 分钟前')
  assert.equal(policy.backgroundCheckLabel(now - 2 * 3600000, now), '2 小时前')
  assert.equal(policy.backgroundCheckLabel(now + 1, now), '还没有记录')
})

test('HarmonyOS background classifies task outcomes and describes the limits honestly', async () => {
  const policy = await load('BackgroundPollingPolicy')
  assert.equal(policy.backgroundResultKind('turn/end', ''), policy.BACKGROUND_RESULT_ENDED)
  assert.equal(policy.backgroundResultKind('turn/end', 'error'), policy.BACKGROUND_RESULT_ERROR)
  assert.equal(policy.backgroundResultKind('agent/error', ''), policy.BACKGROUND_RESULT_ERROR)
  assert.equal(policy.backgroundResultKind('host/agent-error', ''), policy.BACKGROUND_RESULT_ERROR)
  assert.equal(policy.backgroundResultKind('goal/completed', ''), policy.BACKGROUND_RESULT_GOAL)
  assert.equal(policy.backgroundResultKind('turn/start', ''), policy.BACKGROUND_RESULT_NONE)
  assert.ok(policy.backgroundResultRank(policy.BACKGROUND_RESULT_ERROR) >
    policy.backgroundResultRank(policy.BACKGROUND_RESULT_GOAL))
  assert.match(policy.backgroundResultLabel(policy.BACKGROUND_RESULT_ERROR), /出错/)
  assert.match(policy.backgroundTierHint(0, true, true), /关闭/)
  assert.match(policy.backgroundTierHint(20, true, false), /未允许/)
  assert.match(policy.backgroundTierHint(20, false, true), /没有连接/)
  assert.match(policy.backgroundTierHint(20, true, true), /省电/)
  assert.match(policy.BACKGROUND_TIER_CAVEAT, /不保证准点/)
})

test('HarmonyOS background polling is wired into the manifest, ability and settings page', () => {
  const manifest = read(join(__dirname, '../harmonyos-next/entry/src/main/module.json5'))
  assert.match(manifest, /"extensionAbilities"/)
  assert.match(manifest, /"name": "BackgroundPollingAbility"/)
  assert.match(manifest, /"srcEntry": "\.\/ets\/entryability\/BackgroundPollingAbility\.ets"/)
  assert.match(manifest, /"type": "workScheduler"/)
  assert.match(manifest, /"exported": false/)

  const ability = read(join(project, 'entryability/BackgroundPollingAbility.ets'))
  assert.match(ability, /BACKGROUND_POLL_ID/)
  assert.match(ability, /onWorkStart\(work: workScheduler\.WorkInfo\)/)
  assert.match(ability, /onWorkStop\(work: workScheduler\.WorkInfo\)/)
  assert.match(ability, /stopWork\(work, false\)/)
  assert.match(ability, /run\.cancel\(\)/)

  const entry = read(join(project, 'entryability/EntryAbility.ets'))
  assert.match(entry, /onForeground\(\): void \{[^}]*markBackgroundVisibility\(this\.context, true\)/)
  assert.match(entry, /onBackground\(\): void \{[^}]*markBackgroundVisibility\(this\.context, false\)/)

  const index = read(join(project, 'pages/Index.ets'))
  for (const id of ['background_poll_off', 'background_poll_20', 'background_poll_30', 'background_poll_60',
    'background_poll_checked', 'background_poll_feedback', 'background_poll_limit']) {
    assert.ok(index.includes(id), id + ' must stay on the notification page')
  }
  assert.match(index, /markBackgroundVisibility\(backgroundContext, true\)/)
  assert.match(index, /markBackgroundVisibility\(backgroundContext, false\)/)
  assert.match(index, /configureBackgroundPolling\(context, minutes\)/)
  assert.match(index, /seedBackgroundPending\(context, scope, this\.pendingRequests\)/)
  assert.match(index, /this\.seedBackgroundScope\(\);/, 'pending changes are shared with the poller')

  const polling = read(service('BackgroundPolling'))
  assert.match(polling, /canIUse\(WORK_SCHEDULER_CAPABILITY\)/)
  assert.match(polling, /workScheduler\.startWork/)
  assert.match(polling, /workScheduler\.stopWork\(existing, true\)/)
  assert.match(polling, /reader\.poll\('mux', state\.mux\.sequence, state\.mux\.epoch, 0, true\)/)
  assert.match(polling, /isPersisted: true/)
  assert.match(polling, /repeatCycleTime: cycle/)

  const gateway = read(service('Gateway'))
  assert.match(gateway, /pending \? '&pending=1' : ''/, 'the existing gateway pending replay is used, not a new RPC')
  assert.match(gateway, /pending\?: LiveFrame\[\];/)

  const manifestPackage = read(join(__dirname, '../harmonyos-next/oh-package.json5'))
  assert.match(manifestPackage, /"dependencies": \{\}/)
})
