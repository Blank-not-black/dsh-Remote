'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const mobile = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8').replaceAll('\r\n', '\n')
const desktop = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8').replaceAll('\r\n', '\n')

function sessionCacheBlock(source) {
  const start = source.indexOf('function readSessionCache(')
  const end = source.indexOf('let conversationView = null', start)
  assert.ok(start >= 0 && end > start, 'session cache helpers')
  return source.slice(start, end)
}

function versionBlock(source) {
  const start = source.indexOf('async function loadLocalVersion()')
  const end = source.indexOf('\n/* ---------------- 远程公告', start)
  assert.ok(start >= 0 && end > start, 'loadLocalVersion')
  return source.slice(start, end)
}

function cacheFixture(source, cached = null) {
  const state = { sessions: [], byId: new Map() }
  const renders = []
  const context = vm.createContext({
    state,
    DshSessionCache: { read: () => cached },
    cacheRead: () => null,
    cacheWrite: () => true,
    LS: { get: () => null, del: () => {} },
    localStorage: { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} },
    historyCacheScope: () => 'historyCacheV2:test',
    renderSessions: () => renders.push(state.sessions.map(item => item.sessionId)),
  })
  vm.runInContext(sessionCacheBlock(source) + '\nthis.restore = restoreCachedSessionList', context)
  return { context, state, renders }
}

test('mobile restore renders even when the new connection has no cache', () => {
  const { context, state, renders } = cacheFixture(mobile)
  context.restore()
  assert.equal(state.sessions.length, 0)
  assert.equal(renders.length, 1)
  assert.equal(renders[0].length, 0)
})

test('desktop restore renders even when the new connection has no cache', () => {
  const { context, state, renders } = cacheFixture(desktop)
  context.restore()
  assert.equal(state.sessions.length, 0)
  assert.equal(renders.length, 1)
  assert.equal(renders[0].length, 0)
})

test('restore uses the cached list for both clients and rebuilds byId', () => {
  const cached = [{ sessionId: 'cached', title: 'Cached' }]
  for (const source of [mobile, desktop]) {
    const { context, state, renders } = cacheFixture(source, cached)
    context.restore()
    assert.deepEqual(Array.from(state.sessions), cached)
    assert.equal(state.byId.get('cached').title, 'Cached')
    assert.equal(renders.length, 1)
    assert.deepEqual(Array.from(renders[0]), ['cached'])
  }
})

test('restore filters malformed cache entries instead of rendering them', () => {
  for (const source of [mobile, desktop]) {
    const { context, state } = cacheFixture(source, [{ sessionId: 'ok' }, null, { title: 'no id' }])
    context.restore()
    assert.deepEqual(state.sessions.map(item => item.sessionId), ['ok'])
  }
})

function androidStartup(cached = [{ sessionId: 'cached' }]) {
  const { state, context: c, renders } = cacheFixture(mobile, cached)
  const events = new Map(), opened = [], classes = new Set()
  const strip = { hidden: false }
  const list = {
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener(name, fn) { if (events.get(name) === fn) events.delete(name) },
  }
  const card = { dataset: { id: 'cached' }, closest: s => s === '[data-session-swipe]' ? card : null }
  const calls = []
  Object.assign(c, {
    window: c, CAP: { isNativePlatform: () => true }, location: {}, pairedGuard: null, navigator: { onLine: true },
    DshWorkflow: { mount() {} }, NativeBackground: { getPendingNavigation: () => '' },
    doctorSessionHandoff: false, pendingNavigationReady: false, pendingNavigationBusy: false,
    matchMedia: () => ({ matches: true }),
    document: {
      body: { classList: { add: name => classes.add(name), toggle: (name, on) => on && classes.add(name) } },
    },
    $: id => id === 'session-list' ? list : id === 'stat-strip' ? strip : null,
    initToken() { calls.push('connection'); state.token = 'fixture' },
    applyNativeInsets() { calls.push('insets') },
    captureConnection() { const token = state.token; return { valid: () => token === state.token } },
    openSession: id => opened.push(id),
  })
  vm.runInContext(mobile.slice(mobile.indexOf('function prepareNativeSessionList('), mobile.indexOf('async function boot(')), c)
  const tap = (type = 'click', key) => events.get(type)?.({ type, key, target: card, preventDefault() {} })
  function finish() {
    c.pendingNavigationReady = true
    c.state.finishStartupTap?.()
    assert.equal(events.size, 0)
  }
  return { c, events, calls, opened, strip, classes, renders, tap, finish }
}

test('Android can paint the selected host list before boot and open an early activation once', () => {
  for (const event of [['click'], ['keydown', 'Enter'], ['keydown', ' ']]) {
    const { c, calls, opened, strip, classes, renders, tap, finish } = androidStartup()
    assert.equal(c.prepareNativeSessionList(), true)
    assert.deepEqual(calls, ['connection', 'insets'])
    assert.ok(strip.hidden && classes.has('phone-portrait') && classes.has('workflow-v8'))
    assert.deepEqual(Array.from(renders[0]), ['cached'])
    tap(...event)
    assert.deepEqual(opened, [])
    finish()
    assert.deepEqual(opened, ['cached'])
  }
})

test('web, embedded panes, deep links and pending notification taps keep normal boot order', () => {
  for (const configure of [
    c => { c.CAP = null }, c => { c.NativeBackground = null }, c => { c.DshWebSession = {} },
    c => { c.DshTablet = { embedded: true } }, c => { c.location.search = '?sessionId=new' },
    c => { c.location.hash = '#settings' }, c => { c.NativeBackground.getPendingNavigation = () => 'pending' },
  ]) {
    const { c, calls, renders } = androidStartup()
    configure(c)
    assert.equal(c.prepareNativeSessionList(), false)
    assert.deepEqual(calls, [])
    assert.deepEqual(renders, [])
  }
  const empty = androidStartup([])
  assert.equal(empty.c.prepareNativeSessionList(), true)
  assert.equal(empty.events.size, 0)
})

test('startup never replays a stale list tap after host changes, removal or notification handoff', () => {
  for (const interrupt of [
    c => { c.state.token = 'new' }, c => { c.state.byId.clear() }, c => { c.state.current = 'other' },
    c => { c.pendingNavigationBusy = true }, c => { c.NativeBackground.getPendingNavigation = () => 'pending' },
  ]) {
    const { c, tap, finish, opened } = androidStartup()
    c.prepareNativeSessionList()
    tap()
    interrupt(c)
    finish()
    assert.deepEqual(opened, [])
  }
})

function scheduledHome() {
  const fixture = androidStartup()
  const { c } = fixture
  const log = [], timers = new Map()
  let frame
  Object.assign(c, {
    hostEnabled: () => true,
    rpc: async method => { log.push(method); return { items: [] } },
    boot: () => { log.push('boot'); c.pendingNavigationReady = true },
    mountWorkflow: () => log.push('mount'),
    setTimeout(fn, delay) { timers.set(delay, fn); return delay },
    clearTimeout(delay) { timers.delete(delay) },
    requestAnimationFrame(fn) { frame = fn; return 1 },
    cancelAnimationFrame() { frame = null },
  })
  c.state.server = 'http://fixture'
  c.startupConnectionPrepared = c.prepareNativeSessionList()
  vm.runInContext(mobile.slice(mobile.indexOf('function startHome()'), mobile.indexOf('function mountWorkflow()')), c)
  return { ...fixture, log, timers, paint: () => frame?.() }
}

test('cached home gives the guarded read a head start and keeps tap capture through the frame', () => {
  for (const stalled of [false, true]) {
    const { c, tap, events, opened, log, timers, paint } = scheduledHome()
    c.startHome()
    assert.deepEqual(log, ['session.list'])
    const deadline = timers.get(48)
    tap()
    assert.deepEqual(opened, [])
    if (!stalled) { paint(); assert.deepEqual(opened, []); paint() }
    deadline()
    assert.deepEqual(log, ['session.list', 'boot', 'mount'])
    assert.deepEqual(opened, ['cached'])
    assert.equal(events.size, 0)
    assert.equal(c.state.startupList, null)
  }
})

test('startup never waits for a frame without a usable foreground cache', () => {
  for (const interrupt of [
    c => { c.startupConnectionPrepared = false }, c => { c.state.finishStartupTap = null },
    c => { c.hostEnabled = () => false }, c => { c.state.current = 'other' },
    c => { c.state.token = '' }, c => { c.doctorSessionHandoff = true },
    c => { c.NativeBackground.getPendingNavigation = () => 'pending' },
  ]) {
    const { c, log, timers } = scheduledHome()
    interrupt(c)
    c.startHome()
    assert.deepEqual(log, ['boot', 'mount'])
    assert.equal(timers.size, 0)
  }
})

test('a notification during first paint wins over a tap and a rejected speculative read', async () => {
  const { c, tap, opened, events, log, paint } = scheduledHome()
  c.rpc = async method => { log.push(method); throw new Error('PAIRED_ROUTE_UNVERIFIED') }
  c.startHome()
  tap()
  paint()
  c.NativeBackground.getPendingNavigation = () => 'new-host'
  await new Promise(resolve => setImmediate(resolve))
  paint()
  assert.deepEqual(log, ['session.list', 'boot', 'mount'])
  assert.equal(c.state.startupList, null)
  assert.equal(events.size, 0)
  assert.deepEqual(opened, [])
})

test('only the foreground Android home queues its list before stream repair and workspace reads', async () => {
  for (const mode of ['home', 'notification', 'hidden', 'handoff', 'web']) {
    const { c } = androidStartup()
    const log = []
    c.state.token = 'fixture'
    c.NativeBackground.getPendingNavigation = () => mode === 'notification' ? 'pending' : ''
    for (const name of ['bindUi','syncBgConfig','renderAnnouncementBoard','renderLangBtn','bindNativeBack',
      'bindNativeLinks','showView','updateConn','maybeWarnVersionMismatch','loadDshControl','initFeatureNotice',
      'installedFeatures','startAnnouncementPolling','scheduleStartupNotices','renderPending','initTurnDiffSetting',
      'openFloatingShortcut','dispatchEvent','selectFastestServer','refreshHostDescription']) c[name] = () => {}
    Object.assign(c, {
      Event, overviewStarting:true, doctorSessionHandoff:mode === 'handoff',
      hostEnabled: () => mode !== 'hidden', loadLocalVersion: async () => {},
      getRealtimeStreams: () => log.push('owner'), openStreams: () => log.push('streams'),
      openPendingNavigation: async () => log.push('navigation'),
      refreshAll: async source => log.push(source || 'normal'), refreshWorkbench: () => log.push('workspace'),
    })
    vm.runInContext(mobile.slice(mobile.indexOf('async function boot('), mobile.indexOf('let startupConnectionPrepared')), c)
    await c.boot(mode !== 'web')
    if (mode === 'home') assert.deepEqual(log, ['owner', 'startup', 'streams', 'workspace', 'navigation'])
    else {
      assert.deepEqual(log.filter(x => x !== 'navigation'), ['streams', 'normal'])
      if (mode === 'notification') assert.equal(log[0], 'navigation')
    }
  }
})

test('native list restore can overlap route validation without depending on its success', async () => {
  for (const mode of ['normal', 'offline', 'hidden', 'notification', 'empty']) {
    const { c, renders, finish } = androidStartup(mode === 'empty' ? [] : undefined)
    c.state.server = 'http://fixture'
    c.navigator.onLine = mode !== 'offline'
    c.document.hidden = mode === 'hidden'
    c.NativeBackground.getPendingNavigation = () => mode === 'notification' ? 'pending' : ''
    const checks = []
    c.pairedGuard = { async check(server, token) {
      checks.push([server, token, renders.length])
      throw new Error('unreachable')
    } }
    c.prepareNativeSessionList()
    await Promise.resolve()
    assert.deepEqual(checks, mode === 'normal' ? [['http://fixture', 'fixture', 1]] : [])
    if (mode !== 'notification' && mode !== 'empty') assert.equal(c.state.sessions[0].sessionId, 'cached')
    finish()
  }
})

test('loadLocalVersion bounds version.json with 1.5s and reads the body', async () => {
  const state = { localVersion: '' }
  let observedTimeout = 0
  let bodyRead = false
  const context = vm.createContext({
    state,
    fetch: async () => ({ ok: true, json: async () => { bodyRead = true; return { version: '1.2.3' } } }),
    DshNetwork: { readWithDeadline: async (read, timeout) => { observedTimeout = timeout; return read(new AbortController().signal) } },
    AbortController,
    setTimeout,
    clearTimeout,
    CAP: { isNativePlatform: () => false },
    window: {},
    $: () => ({ textContent: '' }),
    t: key => key,
  })
  vm.runInContext(versionBlock(mobile) + '\nthis.load = loadLocalVersion', context)
  assert.equal(await context.load(), '1.2.3')
  assert.equal(observedTimeout, 1500)
  assert.equal(bodyRead, true)
  assert.equal(state.localVersion, '1.2.3')
})

test('loadLocalVersion falls back to the Android installed version after a failed read', async () => {
  const state = { localVersion: '' }
  const context = vm.createContext({
    state,
    fetch: async () => { throw new Error('offline') },
    DshNetwork: { readWithDeadline: async () => { throw new TypeError('Read timed out') } },
    AbortController,
    setTimeout,
    clearTimeout,
    CAP: { isNativePlatform: () => true },
    window: { NativeUpdate: { getInstalledVersion: () => '2.0.0.rc.5' } },
    $: () => ({ textContent: '' }),
    t: key => key,
  })
  vm.runInContext(versionBlock(mobile) + '\nthis.load = loadLocalVersion', context)
  assert.equal(await context.load(), '2.0.0-rc.5')
  assert.equal(state.localVersion, '2.0.0-rc.5')
})

test('concurrent loadLocalVersion calls share one version request', async () => {
  const state = { localVersion: '' }
  let requests = 0
  let release
  const body = new Promise(resolve => { release = resolve })
  const context = vm.createContext({
    state,
    fetch: async () => { requests++; return { ok: true, json: async () => { await body; return { version: '3.0.0' } } } },
    DshNetwork: { readWithDeadline: async read => read(new AbortController().signal) },
    AbortController,
    setTimeout,
    clearTimeout,
    CAP: { isNativePlatform: () => false },
    window: {},
    $: () => ({ textContent: '' }),
    t: key => key,
  })
  vm.runInContext(versionBlock(mobile) + '\nthis.load = loadLocalVersion', context)
  const first = context.load()
  const second = context.load()
  release()
  assert.deepEqual(await Promise.all([first, second]), ['3.0.0', '3.0.0'])
  assert.equal(requests, 1)
})
