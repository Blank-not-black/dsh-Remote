'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const sources = ['public/app.js', 'public/desktop/desktop.js']
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function section(source, start, end = '\n}') {
  const a = source.indexOf(start); assert.ok(a >= 0, start)
  return source.slice(a, source.indexOf(end, a) + (end === '\n}' ? 2 : 0))
}
function fixture(file) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replaceAll('\r\n', '\n')
  const elements = new Map()
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { value: 'project', classList: { add() {}, remove() {}, toggle() {} }, querySelectorAll: () => [] })
    return elements.get(id)
  }
  const store = new Map()
  const context = vm.createContext({ $, AbortSignal, TextEncoder, Uint8Array, Uint32Array, Map, Set, clearTimeout, setTimeout,
    location: { origin: 'http://origin' }, window: {DshSessionPresets:{selection:()=>({valid:true,payload:{}})}},
    LS: { get: (key, fallback) => store.get(key) ?? fallback, set: (key, value) => store.set(key, value), del: key => store.delete(key) },
    emptyHistory: () => ({ visible: [] }), emptyDesktopHistory: () => ({ visible: [] }), scheduleHistoryCacheSave() {},
    writeSessionCache() {}, readSessionCache: () => null, syncGroupToken() {},
    t: key => key, toast() {}, renderSessions() {}, renderOverviewDesktop() {}, applyPendingProjections() {}, refreshWorkbench() {}, scheduleWorkbenchRefresh() {},
    renderWorkspaceNavigation() {}, renderFs() {}, renderFsRootsDesktop() {}, fsPathInside: () => true,
    fsApiUrl: () => 'http://A/fs', fsHeaders: () => ({}), fsAuthError() {}, esc: value => value,
    closeWorkspaceModal() {}, loadFs: async () => {}, refreshSessions: async () => {}, openSession() {},
  })
  vm.runInContext(section(source, 'const state = {') + '\n' + section(source, 'function cancelHistoryLoad(') + '\n' + section(source, '// Increment on every identity transition', file.includes('desktop') ? '\nfunction esc(' : '\nconst $') + '\n' + section(source, 'var connectionHealthMonitor', '\nfunction connectionHeaders') + section(source, 'function resetRealtimeConnection()') + '\nthis.state = state; this.captureConnection = captureConnection', context)
  context.state.server = 'http://A'; context.state.token = 'token-a'
  if (!file.includes('desktop')) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/sha256.js'), 'utf8') + '\n' + section(source, 'const CACHE = {', '\nconst state'), context)
  return { context, source, store, $ }
}
for (const file of sources) {
  test(file + ': automatic handoff cancels the old read and exits the invalidated chat', () => {
    const { context: c } = fixture(file), tasks=[],views=[]
    let aborted=false,inSession=true
    c.queueMicrotask=fn=>tasks.push(fn)
    c.document={getElementById:()=>null,body:{classList:{contains:()=>inSession,remove:()=>{inSession=false}}}}
    c.restoreCachedSessionList=()=>{}
    c.renderPending=c.renderNotifStack=c.renderModelSettings=()=>{}
    c.showView=id=>{views.push(id);c.state.view=id}
    c.state.current='old';c.state.view='view-chat'
    c.state.history={loading:true,loadController:{abort:()=>{aborted=true}}}
    c.state.server='http://B';c.state.token='token-b'
    for(const run of tasks)run()
    assert.equal(aborted,true);assert.equal(c.state.current,null)
    assert.deepEqual(views,[file.includes('desktop')?'view-sessions':'view-home'])
  })
  test(file + ': connection generation rejects ABA and token-only changes', () => {
    const { context: c } = fixture(file)
    const first = c.captureConnection(); c.state.server = 'http://B'; c.state.server = 'http://A'
    assert.equal(first.valid(), false)
    const second = c.captureConnection(); c.state.token = 'new-token'
    assert.equal(second.valid(), false)
    assert.equal(c.captureConnection().valid(), true)
  })
  test(file + ': switching host clears pending prompts, approvals, questions, queues and models', () => {
    const { context: c } = fixture(file)
    c.state.approvals = [{ rpcId: 'private-A' }]; c.state.questions = [{ rpcId: 'private-A' }]
    c.state.questionModal = c.state.questions[0]; c.state.queues = { same: ['queued-A'] }
    c.state.compactions = { same: { active: true } }; c.state.pendingCommands = { same: 'compact' }
    c.state.models.loading = true; c.state.sessionActivity.add('same')
    c.state.subagentSessions = { child: { sessionId: 'child', parentSessionId: 'private-A' } }
    c.state.server = 'http://B'
    assert.equal(c.state.approvals.length, 0); assert.equal(c.state.questions.length, 0); assert.equal(c.state.questionModal, null)
    assert.equal(Object.keys(c.state.queues).length, 0); assert.equal(Object.keys(c.state.compactions).length, 0)
    assert.equal(Object.keys(c.state.pendingCommands).length, 0); assert.equal(c.state.models.loading, false)
    assert.equal(c.state.sessionActivity.size, 0)
    assert.equal(Object.keys(c.state.subagentSessions).length, 0)
  })
  test(file + ': late session response cannot replace a new connection or a newer request', async () => {
    const { context: c, source } = fixture(file)
    const old = deferred(), newer = deferred(); let count = 0
    c.safeRpc = () => (++count === 1 ? old.promise : newer.promise)
    vm.runInContext(section(source, 'async function refreshSessions()'), c)
    const a = c.refreshSessions(); c.state.server = 'http://B'
    const b = c.refreshSessions(); newer.resolve({ items: [{ sessionId: 'B' }] }); await b
    old.resolve({ items: [{ sessionId: 'A' }] }); await a
    assert.equal(c.state.sessions[0].sessionId, 'B')
    count = 0; const first = deferred(), second = deferred()
    c.safeRpc = () => (++count === 1 ? first.promise : second.promise)
    const p1 = c.refreshSessions(), p2 = c.refreshSessions()
    second.resolve({ items: [{ sessionId: 'new' }] }); await p2
    first.resolve({ items: [{ sessionId: 'old' }] }); await p1
    assert.equal(c.state.sessions[0].sessionId, 'new')
  })
  test(file + ': file lists guard both response body delay and directory request order', async () => {
    const { context: c, source } = fixture(file)
    vm.runInContext(section(source, 'async function loadFs('), c)
    const body = deferred()
    c.fetch = async () => ({ ok: true, status: 200, json: () => body.promise })
    const p = c.loadFs('/A'); await Promise.resolve(); c.state.token = 'other-token'
    body.resolve({ path: '/A/private', roots: ['/A'], entries: [] }); await p
    assert.equal(c.state.fs.path, null)
    const first = deferred(), second = deferred(); let count = 0
    c.fetch = () => (++count === 1 ? first.promise : second.promise)
    const p1 = c.loadFs('/old'), p2 = c.loadFs('/new')
    second.resolve({ ok: true, status: 200, json: async () => ({ path: '/new', entries: [] }) }); await p2
    first.resolve({ ok: true, status: 200, json: async () => ({ path: '/old', entries: [] }) }); await p1
    assert.equal(c.state.fs.path, '/new')
  })
  for (const stage of ['mkdir', 'listing', 'workspace', 'session', 'refresh']) {
    test(file + ': workspace creation stops after connection switches during ' + stage, async () => {
      const { context: c, source, $ } = fixture(file)
      const pause = deferred(), reached = deferred(), calls = []
      async function step(name, value) {
        calls.push({ name, server: c.state.server })
        if (stage === name) { reached.resolve(); await pause.promise }
        return value
      }
      c.fetch = async () => step('mkdir', { ok: true, status: 201, json: async () => ({ path: '/A/project' }) })
      c.loadFs = async () => step('listing')
      c.rpc = async () => step('workspace', { workspace: { workspaceId: 'A-project' } })
      c.safeRpc = async () => step('session', { sessionId: 'A-session' })
      c.refreshSessions = async () => step('refresh')
      vm.runInContext(section(source, 'async function createWorkspace()'), c)
      const p = c.createWorkspace(); await reached.promise
      c.state.server = 'http://B'; pause.resolve(); await p
      assert.ok(calls.every(call => call.server === 'http://A'), JSON.stringify(calls))
      assert.equal(c.state.current, null)
      assert.equal($('workspace-create').disabled, false)
    })
  }
  test(file + ': workbench resync cannot register directories from a previous host', async () => {
    const { context: c, source } = fixture(file)
    const listing = deferred(), reached = deferred(), mutations = []
    c.state.wb = { bound: false, path: '' }
    const wb = { bound: true, path: '/A/root' }
    c.wbGateway = async () => wb
    c.fetch = async url => {
      if (url.includes('/workbench')) return { ok: true, json: async () => wb }
      reached.resolve(); return listing.promise
    }
    c.apiUrl = path => 'http://A' + path
    c.CAP = null; c.clientIdHeaders = () => ({})
    c.wbPathKey = value => value; c.wbJoin = (root, name) => root + '/' + name; c.wbStrictInside = () => true
    c.orderedWorkspaceItems = value => value; c.renderWorkbench = () => {}
    c.safeRpc = async () => ({ items: [] })
    c.rpc = async (method, payload) => {
      if (method === 'workspace.list') return { items: [] }
      mutations.push({ server: c.state.server, path: payload.path }); return { workspace: { workspaceId: 'created' } }
    }
    vm.runInContext(section(source, 'async function refreshWorkbench('), c)
    const resync = c.refreshWorkbench({ discover: true }); await reached.promise
    c.state.server = 'http://B'
    listing.resolve({ ok: true, json: async () => ({ entries: [{ name: 'old-project', type: 'dir' }] }) }); await resync
    assert.equal(mutations.length, 0)
    assert.equal(c.state.wb?.path || '', '')
  })
}
test('mobile session cache and history namespace partition by address and token', () => {
  const { context: c, store } = fixture('public/app.js')
  vm.runInContext("cacheWrite(CACHE.sessions, [{ sessionId: 'same', title: 'A' }]); this.originalScope = CACHE.history", c)
  c.state.server = 'http://B'
  assert.equal(vm.runInContext('cacheRead(CACHE.sessions, []).length', c), 0)
  assert.notEqual(vm.runInContext('CACHE.history', c), c.originalScope)
  c.state.server = 'http://A'; c.state.token = 'new-token'
  assert.equal(vm.runInContext('cacheRead(CACHE.sessions, []).length', c), 0)
  c.state.token = 'token-a'
  assert.equal(vm.runInContext('cacheRead(CACHE.sessions, [])[0].title', c), 'A')
  assert.ok([...store.keys()].every(key => !key.includes('token-a')))
})

test('verified LAN and encrypted relay share cached sessions without sharing across credentials or peers', () => {
  const { context: c, source } = fixture('public/app.js')
  const lan = 'http://A', relay = 'https://relay.example.test', pin = 'f'.repeat(64)
  c.state.servers = [
    { id: 'lan', url: lan, token: 'token-a', group: '默认' },
    { id: 'relay', url: relay, token: 'token-a', group: '默认' },
    { id: 'other', url: 'http://B', token: 'token-a', group: '默认' },
    { id: 'other-key', url: relay, token: 'token-b', group: '默认' }
  ]
  let fingerprint = pin
  c.window.NativeE2ee = { info: origin => JSON.stringify({ configured: origin === relay, encrypted: true, fingerprint }) }
  Object.assign(c, { serverToken: entry => entry.token, saveServers() {}, renderServers() {}, syncBgConfig() {}, restoreCachedSessionList() {} })
  vm.runInContext(section(source, 'function saveAutoPairedRelay('), c)
  vm.runInContext("cacheWrite(CACHE.sessions, [{ sessionId: 'cached-on-lan' }]); this.legacyScope = CACHE.history", c)
  c.saveAutoPairedRelay(relay, { valid: () => true, headers: { authorization: 'Bearer token-a' }, url: route => lan + route })
  const shared = vm.runInContext('CACHE.history', c)
  c.state.server = relay
  assert.equal(vm.runInContext('CACHE.history', c), shared)
  assert.equal(c.readCachedSessions()[0]?.sessionId, 'cached-on-lan')
  assert.ok(Array.from(c.connectionCacheReadKeys('history')).includes(c.legacyScope))
  c.state.token = 'token-b'
  assert.notEqual(vm.runInContext('CACHE.history', c), shared)
  assert.equal(c.readCachedSessions().length, 0)
  c.state.server = 'http://B'; c.state.token = 'token-a'
  assert.notEqual(vm.runInContext('CACHE.history', c), shared)
  assert.equal(c.readCachedSessions().length, 0)
  c.state.server = relay
  fingerprint = 'a'.repeat(64)
  assert.notEqual(vm.runInContext('CACHE.history', c), shared)
  assert.equal(c.readCachedSessions().length, 0)
})
