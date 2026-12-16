'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const service = join(project, 'services/PendingNoticeTarget.ets')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const loadPolicy = () => import('data:text/javascript,' + encodeURIComponent(
  stripTypeScriptTypes(readFileSync(join(project, 'services/NetworkPolicy.ets'), 'utf8'))))

const nextTurn = () => new Promise(resolve => setImmediate(resolve))

async function muxRetryHarness(pollResult) {
  const retries = Promise.withResolvers()
  const secondSocket = Promise.withResolvers()
  const polls = [], batches = []
  let attempts = 0
  class Gateway {
    constructor() {}
    adoptEventCapabilities() {}
    setPolicy() {}
    async eventSocket() {
      if (++attempts === 1) throw new Error('Fixture WebSocket failure')
      return secondSocket.promise
    }
    async poll(...args) { polls.push(args); return pollResult }
    close() { secondSocket.resolve(undefined) }
  }
  // EventFeed 会从 NetworkPolicy 引入纯策略函数；在 Function 作用域里逐个展开同名常量/函数。
  const policy = await loadPolicy()
  const shim = Object.entries(policy)
    .filter(([, value]) => typeof value === 'function' || typeof value === 'string')
    .map(([name]) => `const ${name} = __policy.${name};`).join('\n')
  const source = readFileSync(join(project, 'services/EventFeed.ets'), 'utf8')
    .replace(/^import\b[\s\S]*?;\r?\n/gm, '').replace(/\bexport /g, '')
  const EventFeed = Function('Gateway', '__policy',
    shim + '\n' + stripTypeScriptTypes(source) + '\nreturn EventFeed')(Gateway, policy)
  const feed = new EventFeed({ connection: {}, wsReplayReady: true, supportsEventStream: false }, 'mux',
    batch => batches.push(batch), () => {})
  feed.pause = () => retries.promise
  const finished = feed.run()
  return { feed, retries, polls, batches, finished, attempts: () => attempts }
}

test('HarmonyOS restores pending requests during the first mux reconnect delay', async () => {
  const frame = requestFrame('visible-during-retry')
  const h = await muxRetryHarness(Promise.resolve({ latestSeq: 12, pending: [frame], baseline: [], events: [] }))
  await nextTurn()
  try {
    assert.equal(h.attempts(), 1)
    assert.deepEqual(h.polls, [['mux', 0, '', 0, true]])
    assert.deepEqual(h.batches, [{ frames: [], baseline: [frame], reset: true,
      pendingSnapshot: true, pendingOnly: true, resync: false }])
    assert.equal(h.feed.since, 0, 'the pending snapshot must not advance the stream cursor')
  } finally {
    h.feed.stop()
    h.retries.resolve()
    await h.finished
  }
})

test('HarmonyOS ignores a pending-only response after the next mux attempt has started', async () => {
  const delayed = Promise.withResolvers()
  const h = await muxRetryHarness(delayed.promise)
  await nextTurn()
  h.retries.resolve()
  await nextTurn()
  try {
    assert.equal(h.attempts(), 2)
    assert.deepEqual(h.polls, [['mux', 0, '', 0, true]])
    delayed.resolve({ latestSeq: 12, pending: [requestFrame('late')], baseline: [], events: [] })
    await nextTurn()
    assert.deepEqual(h.batches, [])
  } finally {
    h.feed.stop()
    await h.finished
  }
})

test('HarmonyOS notification taps expire and are scoped to the exact active Host, session and request', async () => {
  const { parsePendingNotice, requestForPendingNotice } = await load()
  const approval = { sessionId: 's', key: 'approval:a', rpcId: 'r' }
  const target = { ...approval, hostId: 'host-a', expiresAt: 12000 }
  assert.deepEqual(parsePendingNotice(JSON.stringify(target), 11000), target)
  assert.equal(parsePendingNotice(JSON.stringify(target), 12000), undefined)
  assert.equal(parsePendingNotice(JSON.stringify({ ...target, key: 'question:different' }), 11000), undefined)
  assert.equal(parsePendingNotice(JSON.stringify({ ...target, expiresAt: Number.MAX_SAFE_INTEGER }), 11000), undefined)
  assert.equal(requestForPendingNotice(target, 'host-b', [approval]), undefined)
  assert.equal(requestForPendingNotice(target, 'host-a', [{ ...approval, sessionId: 'different' }]), undefined)
  assert.equal(requestForPendingNotice(target, 'host-a', [{ ...approval, rpcId: 'replacement' }]), undefined)
  assert.equal(requestForPendingNotice(target, 'host-a', [approval]), approval)
})

test('HarmonyOS only notifies for new live requests that remain pending after processing the batch', async () => {
  const { newPendingNotices } = await load()
  const old = { sessionId: 's', key: 'approval:a', rpcId: 'old' }
  const current = { ...old, rpcId: 'new' }
  const question = { sessionId: 't', key: 'question:q', rpcId: 'q' }
  assert.deepEqual(newPendingNotices([old], [old, question], [old, question]), [question])
  assert.deepEqual(newPendingNotices([], [question], []), [])
  assert.deepEqual(newPendingNotices([], [], [question]), [])
  assert.deepEqual(newPendingNotices([old], [current], [current]), [current])
})

test('HarmonyOS saves only pending identities and scopes recovery to the recent checkpoint of the same host', async () => {
  const { pendingNoticeCheckpoint, readPendingNoticeCheckpoint, recoverPendingNotices, PENDING_NOTICE_LIFETIME } = await load()
  const previous = { sessionId: 's', key: 'approval:a', rpcId: 'rpc-a', detail: 'private arguments' }
  const fresh = { sessionId: 's', key: 'question:rpc-b', rpcId: 'rpc-b', questions: ['private question'] }
  const value = pendingNoticeCheckpoint('host-a', [previous], 100)
  const raw = JSON.stringify(value)
  assert.doesNotMatch(raw, /private/)
  assert.equal(readPendingNoticeCheckpoint(raw, 'host-b', 200), undefined)
  assert.equal(readPendingNoticeCheckpoint(raw, 'host-a', 99), undefined)
  assert.equal(readPendingNoticeCheckpoint(raw, 'host-a', 100 + PENDING_NOTICE_LIFETIME), undefined)
  assert.equal(readPendingNoticeCheckpoint(JSON.stringify({ ...value, identities: ['invalid'] }), 'host-a', 200), undefined)
  assert.deepEqual(recoverPendingNotices(readPendingNoticeCheckpoint(raw, 'host-a', 200), 'host-a', [previous, fresh], 200), [fresh])
  assert.deepEqual(recoverPendingNotices(value, 'host-b', [fresh], 200), [])
  assert.deepEqual(recoverPendingNotices(undefined, 'host-a', [previous], 200), [])
})

function viewHarness(checkpoint, save) {
  const noticeCode = readFileSync(service, 'utf8').replace(/^import .*;$/gm, '').replace(/\bexport /g, '')
  const page = readFileSync(join(project, 'pages/Index.ets'), 'utf8')
  const methods = page.slice(page.indexOf('  private applyPending('), page.indexOf('  private applyHistory('))
  const source = readFileSync(join(project, 'services/Interactions.ets'), 'utf8')
  const apply = source.slice(source.indexOf('export function updatePending(')).trim().replace('export ', '')
  const { View, newPendingNotices } = Function('return ' + stripTypeScriptTypes(`(function () {
    ${noticeCode}
    const description = () => '';
    const planReview = () => undefined;
    ${apply}
    class View { ${methods} }
    return { View, newPendingNotices };
  })()`))()
  const view = new View(), publications = []
  Object.assign(view, {
    activeHostId: 'host-a', connectionGeneration: 1, visible: true, pendingRequests: [],
    pendingNoticeWrites: Promise.resolve(), pendingNoticeSnapshot: checkpoint,
    store: { savePendingNoticeCheckpoint: save }, openPendingNotice() {},
    notices: { update(host, previous, current, incoming = []) {
      assert.equal(host, 'host-a')
      publications.push(...newPendingNotices(previous, current, incoming))
    } },
  })
  return { view, publications }
}

const requestFrame = (id, replay = false) => ({ rpcId: 'rpc-' + id, payload: { type: 'approval/requested',
  sessionId: 's', approvalId: id, reason: 'private request', replay } })
const revokeFrame = id => ({ payload: { type: 'approval/resolved', approvalId: id } })
const baseline = (...frames) => ({ reset: true, pendingSnapshot: true, baseline: frames, frames: [] })
const flush = async view => { await view.pendingNoticeWrites; await new Promise(resolve => setImmediate(resolve)) }

test('HarmonyOS keeps first sync quiet and publishes only the newly outstanding request after a cold return', async () => {
  let stored
  const save = async (_host, value) => { stored = value }
  const initial = viewHarness(undefined, save)
  initial.view.applyPending(baseline(requestFrame('known')))
  await flush(initial.view)
  assert.equal(initial.publications.length, 0)
  const reopened = viewHarness(stored, save)
  reopened.view.applyPending(baseline(requestFrame('known'), requestFrame('unresolved'),
    requestFrame('gone'), revokeFrame('gone'), requestFrame('replayed', true)))
  await flush(reopened.view)
  assert.deepEqual(reopened.publications.map(row => row.approvalId), ['unresolved'])
  const restart = viewHarness(stored, save)
  restart.view.applyPending(baseline(requestFrame('known'), requestFrame('unresolved')))
  await flush(restart.view)
  assert.equal(restart.publications.length, 0)
})

test('HarmonyOS validates an outstanding request again after persistence and rejects an unmarked snapshot', async () => {
  const { pendingNoticeCheckpoint } = await load()
  let release
  const save = async () => { await new Promise(resolve => { release = resolve }) }
  const { view, publications } = viewHarness(pendingNoticeCheckpoint('host-a', []), save)
  view.applyPending({ ...baseline(requestFrame('no-marker')), pendingSnapshot: false })
  await flush(view)
  assert.equal(publications.length, 0)
  view.applyPending(baseline(requestFrame('withdrawn')))
  await Promise.resolve()
  view.applyPending({ reset: false, live: false, frames: [revokeFrame('withdrawn')] })
  release()
  await flush(view)
  assert.equal(publications.length, 0)
})
