'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const sources = ['public/app.js', 'public/desktop/desktop.js']
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }

function openingLists() {
  const { context: c, source } = fixture('public/app.js')
  const reads = [], paints = [], writes = [], commits = []
  let epoch = 1
  c.realtimeStreams = { ownerLink: { valid: () => true, visible: () => true } }
  c.hostLinks = { app: { epoch: () => epoch }, listed: (_, rows) => commits.push(rows[0].sessionId) }
  c.queueHostSync = () => {}
  c.applyProjection = () => {}
  c.scheduleRefresh = () => {}
  c.hostEnabled = () => true
  c.safeRpc = () => { const read = deferred(); reads.push(read); return read.promise }
  c.renderSessions = () => paints.push(c.state.sessions[0]?.sessionId)
  c.writeSessionCache = rows => writes.push(rows[0].sessionId)
  vm.runInContext(['async function refreshSessions(', 'function onMuxFrame(', 'function onHostFrame(']
    .map(start => section(source, start)).join('\n'), c)
  const start = c.refreshSessions({ source: 'startup' })
  const stream = c.refreshSessions({ source: 'stream-open' })
  return { c, reads, paints, writes, commits, start, stream, changeRoute: () => epoch++ }
}
const listing = sessionId => ({ items: [{sessionId}] })

test('the queued Android read is consumed once and only by the same foreground startup', async () => {
  for (const mode of ['home', 'switched', 'network', 'manual', 'invalidated']) {
    const { context: c, source } = fixture('public/app.js')
    const calls = []
    c.activeConnectionIssue = () => false
    c.rpc = async method => { calls.push(method); return listing('fresh') }
    c.window.NativeLan = { routeEpoch: () => mode === 'network' ? 2 : 1 }
    c.state.startupList = {
      pending: Promise.resolve(listing('early')), connection: c.captureConnection(), route: 1,
    }
    if (mode === 'switched') c.state.token = 'token-b'
    if (mode === 'invalidated') c.state.startupList = null
    vm.runInContext(section(source, 'async function safeRpc(') + section(source, 'async function refreshSessions('), c)
    await c.refreshSessions({ source: mode === 'manual' ? undefined : 'startup' })
    assert.equal(c.state.sessions[0].sessionId, mode === 'home' ? 'early' : 'fresh')
    assert.deepEqual(calls, mode === 'home' ? [] : ['session.list'])
    await c.refreshSessions({ source: 'startup' })
    assert.equal(c.state.sessions[0].sessionId, 'fresh')
    assert.equal(calls.length, mode === 'home' ? 1 : 2)
  }
})

test('an opening stream keeps the first network list usable while awaiting reconciliation', async () => {
  const { c, reads, paints, writes, commits, start, stream } = openingLists()
  assert.equal(reads.length, 2)
  reads[0].resolve(listing('first'))
  assert.equal(await start, undefined)
  assert.deepEqual(paints, ['first'])
  assert.ok(c.state.byId.has('first'))
  assert.deepEqual(writes, [])
  assert.deepEqual(commits, [])
  reads[1].resolve(listing('latest'))
  assert.equal(await stream, true)
  assert.deepEqual(paints, ['first', 'latest'])
  assert.deepEqual(writes, ['latest'])
  assert.deepEqual(commits, ['latest'])
  assert.ok(!c.state.byId.has('first'))
})

test('the initial list cannot replace a settled stream result even if the latter fails', async () => {
  for (const value of [listing('latest'), null]) {
    const {c, reads, paints, start, stream} = openingLists()
    c.state.sessions = [{sessionId:'cached'}]
    reads[1].resolve(value)
    await stream
    reads[0].resolve(listing('late'))
    await start
    assert.deepEqual(paints, value ? ['latest'] : [])
    assert.equal(c.state.sessions[0].sessionId, value ? 'latest' : 'cached')
  }
})

test('a live event, switch, suspension, active conversation, denied route or third read cancels the opening preview', async () => {
  for (const interrupt of [
    ({c}) => { c.state.server = 'http://other'; c.state.server = 'http://A' },
    ({c}) => { c.hostEnabled = () => false },
    ({c}) => { c.state.current = 'selected' },
    ({c}) => { c.realtimeStreams.ownerLink.denied = true },
    ({c}) => { c.realtimeStreams.ownerLink.visible = () => false },
    ({c}) => c.onMuxFrame({payload:{type:'session/projection', sessionId:'a', key:'title'}}),
    ({c}) => c.onHostFrame({payload:{type:'host/session-removed', sessionId:'a'}}),
    ({changeRoute}) => changeRoute(),
    ({c}) => { void c.refreshSessions() },
    ({c}) => { void c.refreshSessions({ source: 'stream-open' }) },
  ]) {
    const h = openingLists()
    interrupt(h)
    h.reads[0].resolve(listing('late'))
    await h.start
    assert.deepEqual(h.paints, [])
    h.reads.slice(1).forEach(r => r.resolve(listing('latest')))
    await Promise.all([h.stream, h.c.refreshSessions.latest])
  }
})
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
  const context = vm.createContext({ $, AbortController, AbortSignal, wbRefreshTimer: null, TextEncoder, Uint8Array, Uint32Array, Map, Set, clearTimeout, setTimeout,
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
function fakeDom() {
  const elements = new Map()
  const $ = id => {
    if (!elements.has(id)) {
      const classes = new Set(['hidden'])
      elements.set(id, {
        textContent: '', innerHTML: '', dataset: {},
        classList: {
          add: name => classes.add(name),
          remove: name => classes.delete(name),
          contains: name => classes.has(name),
          toggle(name, force) { if (force === undefined ? !classes.has(name) : force) classes.add(name); else classes.delete(name) },
        },
        querySelectorAll: () => [],
      })
    }
    return elements.get(id)
  }
  return { $, elements }
}
function loadOptional(context, source, start) {
  const at = source.indexOf(start)
  if (at < 0) return false
  vm.runInContext(source.slice(at, source.indexOf('\n}', at) + 2), context)
  return true
}
const settle = () => new Promise(resolve => setTimeout(resolve, 25))
test('switching to a host without an update response retires the previous download prompt',()=>{
  const {context:c}=fixture('public/app.js')
  const ui=fakeDom()
  const button=ui.$('btn-download-update'),message=ui.$('update-desc')
  button.classList.remove('hidden')
  message.textContent='A only'
  c.state.updateInfo={version:'old-host'}
  c.document={getElementById:ui.$}
  c.queueMicrotask=()=>{}
  c.resetUpdateExpand=()=>{}
  c.state.server='http://B'
  assert.equal(c.state.updateInfo,null)
  assert.equal(message.textContent,'')
  assert.equal(button.classList.contains('hidden'),true)
})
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
    vm.runInContext(section(source, 'async function refreshSessions('), c)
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
  test(file + ': workbench starts alongside the list and cannot block it', async () => {
    const { context: c, source } = fixture(file)
    vm.runInContext(section(source, 'async function refreshSessions('), c)
    const events = [], listing = deferred(), workspace = deferred()
    c.safeRpc = method => { events.push(method); return listing.promise }
    c.refreshWorkbench = () => { events.push('workbench'); return workspace.promise }
    const ready = c.refreshSessions()
    assert.deepEqual(events, ['session.list', 'workbench'])
    listing.resolve({ items: [{ sessionId: 'ready' }] })
    await ready
    assert.equal(c.state.sessions[0].sessionId, 'ready')
    workspace.resolve()
    await c.refreshSessions({ workbench: false })
    assert.deepEqual(events, ['session.list', 'workbench', 'session.list'])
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
    const signals = []
    c.fetch = (_, options) => { signals.push(options.signal); return ++count === 1 ? first.promise : second.promise }
    const p1 = c.loadFs('/old'), p2 = c.loadFs('/new')
    assert.equal(signals[0].aborted, true)
    assert.equal(signals[1].aborted, false)
    second.resolve({ ok: true, status: 200, json: async () => ({ path: '/new', entries: [] }) }); await p2
    first.resolve({ ok: true, status: 200, json: async () => ({ path: '/old', entries: [] }) }); await p1
    assert.equal(c.state.fs.path, '/new')
    assert.equal(c.state.fs.listController, null)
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

test('both layouts partition an address and shared credential by persistent host identity', () => {
  const scopes = []
  for (const file of sources) {
    const {context:c,source}=fixture(file)
    c.DshSessionCache = require('../public/session-cache.js')
    if(file.includes('desktop'))vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/sha256.js'),'utf8')+'\n'+section(source,'function historyCacheScope('),c)
    const scope=()=>vm.runInContext(file.includes('desktop')?'historyCacheScope()':'CACHE.history',c)
    const row={url:c.state.server,token:c.state.token}
    c.serverToken=s=>s.token
    c.state.servers=[row]
    const old=scope()
    row.pairing={id:'a'.repeat(32)}
    const a=scope()
    row.pairing={id:'b'.repeat(32)}
    const b=scope()
    assert.equal(new Set([old,a,b]).size,3)
    if(!file.includes('desktop'))assert.deepEqual(Array.from(c.connectionCacheReadKeys('history')),[b])
    scopes.push(b)
  }
  assert.equal(scopes[0],scopes[1])
})

test('a bound cache read checks its native identity once and deletion still protects shared routes', () => {
  const { context: c } = fixture('public/app.js')
  c.DshSessionCache = require('../public/session-cache.js')
  c.serverToken = s => s.token
  const pin = 'b'.repeat(64)
  const relay = 'https://relay.example.test'
  c.state.servers = [c.state.server, relay, 'http://B'].map(url => ({
    url, token: c.state.token, pairing: { id: 'a'.repeat(32) }, cacheRelayPin: pin, cacheRelayOrigin: relay,
  }))
  let checks = 0, fingerprint = pin
  c.window.NativeE2ee = { info() { checks++; return JSON.stringify({ configured: true, encrypted: true, fingerprint }) } }
  const [scope] = c.connectionCacheReadKeys('sessions')
  assert.equal(checks, 1)
  assert.notEqual(c.connectionCacheReadKeys('sessions', relay, c.state.token, true)[0], scope)
  fingerprint = 'c'.repeat(64)
  assert.notEqual(c.connectionCacheReadKeys('sessions')[0], scope)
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
  const removed = c.connectionCacheReadKeys('history', relay, 'token-a', true)
  assert.equal(removed.length,1)
  assert.ok(!removed.includes(shared) && !removed.includes(c.legacyScope))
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

for (const file of sources) {
  test(file + ': switching host clears the old files page and reloads it once with the new credentials', async () => {
    const { context: c, source } = fixture(file)
    const dom = fakeDom(), desktop = file.includes('desktop')
    c.$ = dom.$
    c.queueMicrotask = queueMicrotask
    loadOptional(c, source, desktop ? 'function clearFsServerViewDesktop()' : 'function clearFsServerView()')
    loadOptional(c, source, desktop ? 'function scheduleFsReloadForServerDesktop()' : 'function scheduleFsReloadForServer()')
    vm.runInContext(section(source, 'async function loadFs('), c)
    const calls = []
    c.fsApiUrl = (sub, params = {}) => { calls.push({ sub, params }); return 'http://gateway/fs' + sub }
    c.fsHeaders = () => ({ authorization: 'Bearer ' + c.state.token })
    c.fetch = async (url, options = {}) => {
      calls[calls.length - 1].headers = options.headers
      return { ok: true, status: 200, json: async () => ({ path: '/B/home', roots: ['/B'], entries: [{ name: 'B-file', type: 'file', size: 1, path: '/B/home/B-file' }] }) }
    }
    c.renderFs = data => { c.$('fs-path').textContent = data.path; c.$('fs-list').innerHTML = data.entries.map(entry => entry.name).join(',') }
    c.renderWorkspaceNavigation = () => {}
    c.desktopFsIconSvg = () => ''; c.fmtSize = size => String(size)
    c.state.fs.path = '/A/private'; c.state.fs.initial = '/A/private'; c.state.fs.loaded = true; c.state.fs.roots = ['/A']
    if (!desktop) c.state.fs.preview = { path: '/A/private/secret.txt', name: 'secret.txt' }
    dom.$('view-files').classList.remove('hidden')
    if (desktop) c.state.view = 'view-files'
    dom.$('fs-path').textContent = '/A/private'
    dom.$('fs-list').innerHTML = 'A-secret.txt'
    dom.$('modal-file-preview').classList.remove('hidden')

    c.state.server = 'http://B'
    c.state.token = 'token-b'

    assert.equal(c.state.fs.path, null)
    assert.equal(c.state.fs.loaded, false)
    assert.equal(dom.$('fs-path').textContent.includes('/A'), false)
    assert.equal(dom.$('fs-list').innerHTML.includes('A-secret'), false)
    if (!desktop) {
      assert.equal(c.state.fs.preview, null)
      assert.equal(dom.$('modal-file-preview').classList.contains('hidden'), true)
    }
    await settle()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].params.path, undefined)
    assert.equal(calls[0].headers.authorization, 'Bearer token-b')
    assert.equal(c.state.fs.path, '/B/home')
    assert.match(dom.$('fs-list').innerHTML, /B-file/)

    c.state.server = 'http://B'
    await settle()
    assert.equal(calls.length, 1)
  })

  test(file + ': a files load already started for the new host is not requested twice', async () => {
    const { context: c, source } = fixture(file)
    const dom = fakeDom(), desktop = file.includes('desktop')
    c.$ = dom.$
    c.queueMicrotask = queueMicrotask
    loadOptional(c, source, desktop ? 'function clearFsServerViewDesktop()' : 'function clearFsServerView()')
    loadOptional(c, source, desktop ? 'function scheduleFsReloadForServerDesktop()' : 'function scheduleFsReloadForServer()')
    vm.runInContext(section(source, 'async function loadFs('), c)
    const calls = []
    c.fsApiUrl = (sub, params = {}) => { calls.push({ sub, params }); return 'http://gateway/fs' + sub }
    c.fsHeaders = () => ({ authorization: 'Bearer ' + c.state.token })
    let finishBody
    const body = new Promise(resolve => { finishBody = resolve })
    c.fetch = async (url, options = {}) => {
      calls[calls.length - 1].headers = options.headers
      return { ok: true, status: 200, json: () => body }
    }
    c.renderFs = data => { c.$('fs-path').textContent = data.path; c.$('fs-list').innerHTML = data.entries.map(entry => entry.name).join(',') }
    c.renderWorkspaceNavigation = () => {}
    c.renderFsRootsDesktop = () => {}
    c.desktopFsIconSvg = () => ''; c.fmtSize = size => String(size)
    c.state.fs.path = '/A/private'; c.state.fs.loaded = true
    dom.$('view-files').classList.remove('hidden')
    if (desktop) c.state.view = 'view-files'

    c.state.server = 'http://B'
    c.state.token = 'token-b'
    const pending = c.loadFs(null, desktop ? true : { silent: true })
    await settle()
    assert.equal(calls.length, 1)
    finishBody({ path: '/B/home', roots: ['/B'], entries: [{ name: 'B-file', type: 'file', size: 1, path: '/B/home/B-file' }] })
    await pending
    await settle()
    assert.equal(calls.length, 1)
    assert.equal(c.state.fs.path, '/B/home')
    assert.match(dom.$('fs-list').innerHTML, /B-file/)
  })

  test(file + ': switching groups through the fastest-server path invalidates old rows before using the new host', async () => {
    const { context: c, source } = fixture(file)
    const dom = fakeDom(), desktop = file.includes('desktop')
    c.$ = dom.$
    c.queueMicrotask = queueMicrotask
    loadOptional(c, source, desktop ? 'function clearFsServerViewDesktop()' : 'function clearFsServerView()')
    vm.runInContext(section(source, desktop ? 'function resetFsForServerDesktop()' : 'function resetFsForServer('), c)
    vm.runInContext(section(source, 'function switchGroup('), c)
    vm.runInContext(section(source, 'async function selectFastestServer('), c)
    loadOptional(c, source, desktop ? 'function scheduleFsReloadForServerDesktop()' : 'function scheduleFsReloadForServer()')
    vm.runInContext(section(source, 'async function loadFs('), c)
    const calls = []
    c.fsApiUrl = (sub, params = {}) => { calls.push({ sub, params }); return 'http://gateway/fs' + sub }
    c.fsHeaders = () => ({ authorization: 'Bearer ' + c.state.token })
    c.fetch = async (url, options = {}) => {
      calls[calls.length - 1].headers = options.headers
      return { ok: true, status: 200, json: async () => ({ path: '/B/home', roots: ['/B'], entries: [{ name: 'B-file', type: 'file', size: 1, path: '/B/home/B-file' }] }) }
    }
    c.renderFs = data => { c.$('fs-path').textContent = data.path; c.$('fs-list').innerHTML = data.entries.map(entry => entry.name).join(',') }
    c.renderWorkspaceNavigation = () => {}
    c.desktopFsIconSvg = () => ''; c.fmtSize = size => String(size)
    Object.assign(c, {
      saveServers() {}, renderServers() {}, syncBgConfig() {}, openStreams() {}, refreshAll: async () => {}, toast() {},
      maybeWarnVersionMismatch: async () => {}, hostDescribeRetryTimer: null, hostDescribeFailures: 0,
      serverCandidates: (_,group=c.state.activeGroup) => c.state.servers.filter(server => server.group === group),
      activeServers: () => c.state.servers.filter(server => server.group === c.state.activeGroup),
      serverToken: server => server.token,
      serverKey: server => server.url + '|' + server.token,
    })
    let finishPing, pingStarted
    const ping = new Promise(resolve => { finishPing = resolve })
    const started = new Promise(resolve => { pingStarted = resolve })
    c.pingServer = () => { pingStarted(); return ping }
    c.state.servers = [
      { id: 'a', url: 'http://A', group: 'A', token: 'token-a' },
      { id: 'b', url: 'http://B', group: 'B', token: 'token-b' },
    ]
    c.state.groups = ['A', 'B']; c.state.activeGroup = 'A'
    c.state.groupActive = { A: 'a', B: 'b' }; c.state.autoSelect = { A: false, B: false }
    c.state.serverLatency = {}; c.state.server = 'http://A'; c.state.token = 'token-a'
    c.state.fs.path = '/A/private'; c.state.fs.initial = '/A/private'; c.state.fs.loaded = true; c.state.fs.roots = ['/A']
    dom.$('view-files').classList.remove('hidden')
    if (desktop) c.state.view = 'view-files'
    dom.$('fs-path').textContent = '/A/private'
    dom.$('fs-list').innerHTML = 'A-secret.txt'

    c.switchGroup('B')
    await started
    assert.equal(c.state.server, 'http://A')
    assert.equal(c.state.activeGroup, 'A')
    finishPing(5)
    await settle()
    await settle()
    assert.equal(c.state.activeGroup, 'B')

    assert.equal(calls.length, 1)
    assert.equal(calls[0].params.path, undefined)
    assert.equal(calls[0].headers.authorization, 'Bearer token-b')
    assert.equal(c.state.server, 'http://B')
    assert.equal(c.state.fs.path, '/B/home')
    assert.equal(dom.$('fs-list').innerHTML.includes('A-secret'), false)
    assert.match(dom.$('fs-list').innerHTML, /B-file/)
  })
}

test('public/app.js: a token-only identity change cancels the old upload and clears its UI; the same identity keeps it', () => {
  const { context: c, source } = fixture('public/app.js')
  const dom = fakeDom()
  c.$ = dom.$
  loadOptional(c, source, 'function clearFsServerView()')
  const aborts = [], ui = []
  const upload = { active: true, cancelled: false, controller: { abort: () => aborts.push('controller') }, xhr: { abort: () => aborts.push('xhr') } }
  c.state.fs.upload = upload
  c.hideFsProgress = () => ui.push('hide')
  c.setFsButtons = show => ui.push(show)

  c.state.token = 'token-b'

  assert.equal(upload.cancelled, true)
  assert.deepEqual(aborts, ['controller', 'xhr'])
  assert.equal(c.state.fs.upload, null)
  assert.deepEqual(ui, ['hide', false])

  const next = { active: true, controller: { abort: () => aborts.push('next') }, xhr: { abort: () => aborts.push('next') } }
  c.state.fs.upload = next
  c.state.token = 'token-b'
  assert.equal(next.cancelled, undefined)
  assert.equal(c.state.fs.upload, next)
  assert.deepEqual(ui, ['hide', false])
})

for (const file of sources) {
  test(file + ': a hidden files page and a connection without a token never request a directory', async () => {
    const { context: c, source } = fixture(file)
    const dom = fakeDom(), desktop = file.includes('desktop')
    c.$ = dom.$
    c.queueMicrotask = queueMicrotask
    loadOptional(c, source, desktop ? 'function clearFsServerViewDesktop()' : 'function clearFsServerView()')
    vm.runInContext(section(source, desktop ? 'function resetFsForServerDesktop()' : 'function resetFsForServer('), c)
    loadOptional(c, source, desktop ? 'function scheduleFsReloadForServerDesktop()' : 'function scheduleFsReloadForServer()')
    vm.runInContext(section(source, 'async function loadFs('), c)
    let requests = 0
    c.fsApiUrl = () => { requests++; return 'http://gateway/fs/list' }
    c.fsHeaders = () => ({})
    c.fetch = async () => { requests++; return { ok: true, status: 200, json: async () => ({ path: '/B', entries: [] }) } }
    c.renderFs = () => {}
    c.renderWorkspaceNavigation = () => {}
    c.renderFsRootsDesktop = () => {}
    c.desktopFsIconSvg = () => ''; c.fmtSize = size => String(size)
    c.state.fs.path = '/A/private'; c.state.fs.loaded = true

    c.state.server = 'http://B'; c.state.token = 'token-b'
    await settle()
    assert.equal(requests, 0)

    dom.$('view-files').classList.remove('hidden')
    if (desktop) c.state.view = 'view-files'
    c.state.fs.path = '/A/private'; c.state.fs.loaded = true
    c.state.token = ''
    await settle()
    assert.equal(requests, 0)
  })
}

test('public/app.js: a file preview opened on the old host cannot render after the switch', async () => {
  const { context: c, source } = fixture('public/app.js')
  const dom = fakeDom()
  c.$ = dom.$
  c.queueMicrotask = queueMicrotask
  loadOptional(c, source, 'function clearFsServerView()')
  if (!/let connectionGeneration[^\n]*fsPreviewGeneration/.test(source)) vm.runInContext('var fsPreviewGeneration = 0', c)
  vm.runInContext(section(source, 'async function openFsPreview('), c)
  c.fsPreviewExtension = () => '.txt'
  c.fsApiUrl = () => 'http://gateway/fs/preview'
  c.fsHeaders = () => ({ authorization: 'Bearer ' + c.state.token })
  let finishBody
  const body = new Promise(resolve => { finishBody = resolve })
  c.fetch = async () => ({ ok: true, status: 200, json: () => body })
  c.window.mdToHtml = () => ''
  const opened = c.openFsPreview('/A/secret.txt', 'secret.txt')
  assert.equal(dom.$('modal-file-preview').classList.contains('hidden'), false)

  c.state.token = 'token-b'
  assert.equal(dom.$('modal-file-preview').classList.contains('hidden'), true)
  finishBody({ content: 'A secret', extension: '.txt', path: '/A/secret.txt', name: 'secret.txt' })
  await opened

  assert.equal(dom.$('modal-file-preview').classList.contains('hidden'), true)
  assert.equal(c.state.fs.preview, null)
  assert.equal(dom.$('file-preview-source').textContent, '')
})

test('mobile reconnect follows the latest live list, including failure, without reusing cache or switching hosts', async () => {
  for (const mode of ['first wins race','last wins race','failed','changed identity']) {
    const { context: c, source } = fixture('public/app.js')
    const first = deferred(), second = deferred()
    let calls = 0
    c.safeRpc = () => ++calls === 1 ? first.promise : second.promise
    vm.runInContext(section(source, 'async function refreshSessions(') + '\n' + section(source, 'async function reloadHostSessions()'), c)
    c.state.byId.set('same', { sessionId:'same', cached:true })
    const navigation = c.reloadHostSessions()
    const background = c.refreshSessions()
    const late = mode === 'last wins race'
    if (!late) {
      first.resolve({ items:[{sessionId:'stale'}] })
      await new Promise(resolve => setImmediate(resolve))
    }
    if (mode === 'changed identity') c.state.server = 'http://B'
    second.resolve(mode === 'failed' ? null : { items:[{sessionId:'same'}] })
    await background
    if (late) first.resolve({ items:[{sessionId:'stale'}] })
    assert.equal(await navigation, mode.endsWith('race'), mode)
    assert.equal(c.state.byId.has('stale'), false)
    assert.equal(calls, 2)
  }
})
