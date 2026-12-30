'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const H = require('../public/history.js')

for (const file of ['app.js', 'desktop/desktop.js']) test.describe(file, () => {
const app = fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8')
const endOfLoad = file === 'app.js' ? 'function insertLiveEvent(' : 'const INTERESTING_EVENTS'

function prefetchHarness() {
  const start = app.indexOf('function prefetchSessionHistory(')
  const end = app.indexOf('async function openSession(', start)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  const calls = []
  const state = { byId: new Map([['plain', { sessionId: 'plain' }], ['child', { sessionId: 'child', origin: 'subagent', parentSessionId: 'parent', subagentMode: 'task' }]]) }
  const context = vm.createContext({
    state,
    AbortController,
    rpc: (method, payload, timeout, signal) => { calls.push({ method, payload, timeout, signal }); return Promise.resolve({ events: [] }) },
    window: {
      DshNetwork: {
        profile: () => ({ historyPageSize: 60, readTimeout: 45000 }),
        readWithDeadline: (run, timeout, signal) => run(signal),
      },
    },
  })
  vm.runInContext(`${app.slice(start, end)}\nthis.prefetch = prefetchSessionHistory`, context)
  return { context, calls }
}

test('预取请求在缓存恢复之前发出并与 loadHistory 复用', () => {
  const openStart = app.indexOf('async function openSession(')
  const openEnd = app.indexOf(file === 'app.js' ? 'function sessionHasPendingActivity(' : 'async function closeSession(', openStart)
  const open = app.slice(openStart, openEnd)
  assert.ok(open.indexOf('prefetchSessionHistory(id)') >= 0, 'openSession 应创建预取')
  assert.ok(open.indexOf('prefetchSessionHistory(id)') < open.indexOf('restoreCachedHistory()'), '预取必须早于缓存恢复')
  assert.match(open, /await loadHistory\(true, historyPrefetchCancelled \? null : historyPrefetch\)/)
  assert.equal((open.match(/historyPrefetch\.controller\.abort\(\)/g) || []).length, 2, '两个提前返回都要取消预取')
  assert.match(app, /async function loadHistory\(reset = true, prefetched = null\)/)
  assert.match(app, /v=prefetched\r?\n\s*\? await prefetched\.promise\r?\n\s*: await window\.DshNetwork\.readWithDeadline/)
})

test('prefetchSessionHistory 复用 rpc 并带上子会话参数', async () => {
  const { context, calls } = prefetchHarness()
  const plain = context.prefetch('plain')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'session.history')
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].payload)), { sessionId: 'plain', maxMessages: 60 })
  assert.equal(calls[0].timeout, 45000)
  assert.equal(calls[0].signal, plain.controller.signal)
  await plain.promise

  const child = context.prefetch('child')
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].payload)), { sessionId: 'child', maxMessages: 60, parentSessionId: 'parent', subagentMode: 'task' })
  await child.promise
})

test('loadHistory 使用预取结果，不再发起第二个 RPC', async () => {
  const source = app.slice(app.indexOf('function trimVisible('), app.indexOf(endOfLoad))
  const state = {
    byId: new Map(),
    current: 'a',
    history: { visible: [{ seq: 10, event: { type: 'assistant/message' } }], minSeq: 10, partialReasoning: new Map(), reasoningVersion: 0, hasMore: true },
  }
  const calls = []
  const renders = []
  const context = vm.createContext({
    state, Date, Number, Map, Set, Math, AbortController, clearTimeout,
    window: { DshHistory: H },
    captureConnection: () => ({ valid: () => true }),
    getConversationView: () => ({ more: {}, options: { loadingLabel: () => '' } }),
    rpc: (...args) => { calls.push(args); return Promise.resolve({ events: [] }) },
    historySource: value => { state.history.source = value },
    setSessionRecovery: phase => { state.recovery = phase },
    hydrateSessionProjections: () => {}, applyReasoningStreamEvent: () => {},
    noteSessionTurnTime: () => {}, shouldShowEvent: () => true,
    trimVisible: () => {}, applyReasoningBaseline: () => {}, renderSessionTitle: () => {},
    renderSessionSub: () => {}, renderSessionCards: () => {}, updateSessionActions: () => {},
    renderHistory: (...args) => renders.push(args), scheduleHistoryCacheSave: () => {},
    collectApprovalEvent: () => false, renderApprovalRecords: () => {}, renderApprovalRecordsDesktop: () => {},
    document: { createElement: () => ({ addEventListener() {} }) },
    $: () => ({ innerHTML: '', textContent: '', append: () => {} }),
    t: () => '', esc: x => x, authFailure: () => {},
  })
  vm.runInContext(source, context)
  let resolvePrefetch
  const prefetched = {
    controller: new AbortController(),
    network: { historyPageSize: 60, readTimeout: 45000 },
    payload: { sessionId: 'a', maxMessages: 60 },
    promise: new Promise(resolve => { resolvePrefetch = resolve }),
  }
  const pending = context.loadHistory(true, prefetched)
  await new Promise(setImmediate)
  assert.equal(calls.length, 0, '预取提供结果时 loadHistory 不应再调用 rpc')
  resolvePrefetch({ events: [{ seq: 11, event: { type: 'assistant/message' } }], hasMore: false })
  await pending
  assert.equal(state.history.loaded, true)
  assert.equal(state.history.loading, false)
  assert.ok(renders.length >= 1)
})

test('取消（切换会话/返回）会中断预取，且不再渲染旧结果', async () => {
  const source = app.slice(app.indexOf('function trimVisible('), app.indexOf(endOfLoad))
  const state = {
    byId: new Map(),
    current: 'a',
    history: { visible: [], minSeq: 0, partialReasoning: new Map(), reasoningVersion: 0, hasMore: true },
  }
  const renders = []
  const context = vm.createContext({
    state, Date, Number, Map, Set, Math, AbortController, clearTimeout,
    window: { DshHistory: H },
    captureConnection: () => ({ valid: () => true }),
    getConversationView: () => ({ more: {}, options: { loadingLabel: () => '' } }),
    rpc: () => Promise.resolve({ events: [] }),
    historySource: () => {}, setSessionRecovery: () => {},
    hydrateSessionProjections: () => {}, applyReasoningStreamEvent: () => {},
    noteSessionTurnTime: () => {}, shouldShowEvent: () => true,
    trimVisible: () => {}, applyReasoningBaseline: () => {}, renderSessionTitle: () => {},
    renderSessionSub: () => {}, renderSessionCards: () => {}, updateSessionActions: () => {},
    renderHistory: (...args) => renders.push(args), scheduleHistoryCacheSave: () => {},
    collectApprovalEvent: () => false, renderApprovalRecords: () => {}, renderApprovalRecordsDesktop: () => {},
    document: { createElement: () => ({ addEventListener() {} }) },
    $: () => ({ innerHTML: '', textContent: '', append: () => {} }),
    t: () => '', esc: x => x, authFailure: () => {},
  })
  vm.runInContext(source, context)
  let resolvePrefetch
  const controller = new AbortController()
  const prefetched = {
    controller,
    network: { historyPageSize: 60, readTimeout: 45000 },
    payload: { sessionId: 'a', maxMessages: 60 },
    promise: new Promise(resolve => { resolvePrefetch = resolve }),
  }
  const pending = context.loadHistory(true, prefetched)
  await new Promise(setImmediate)
  context.cancelHistoryLoad()
  assert.equal(controller.signal.aborted, true, '取消应中断预取请求')
  resolvePrefetch({ events: [{ seq: 1, event: { type: 'assistant/message' } }], hasMore: false })
  await pending
  assert.notEqual(state.history.loaded, true, '已取消的结果不应写入历史')
  assert.equal(state.history.loading, false)
})

})
