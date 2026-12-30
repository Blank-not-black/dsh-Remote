'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { createHash } = require('node:crypto')
const app = fs.readFileSync('public/app.js', 'utf8').replaceAll('\r\n', '\n')
const hub = fs.readFileSync('public/device-hub.js', 'utf8')
function part(start, end = '\n}') {
  const i = app.indexOf(start), j = app.indexOf(end, i)
  assert.ok(i >= 0 && j > i, start)
  return app.slice(i, end === '\n}' ? j + 2 : j)
}
const code = [
  hub, part('function recordAddressChange('), part('function personalComputers('), part('function saveServers('),
  part('function bgBridge()', '/* ---------------- 预设提示词'),
  part('async function selectPersonalHost('), part('function activateVerifiedRoute('),
  part('let pendingNavigationBusy =', "window.addEventListener('dsh-pending-navigation'"),
  part('async function clearWorkflowData('),
  'pendingNavigationReady = true',
].join('\n')
const A = 'a'.repeat(32), B = 'b'.repeat(32), pin = 'c'.repeat(64)
function identity(base, token) {
  return createHash('sha256').update(base + '\n' + token).digest('hex')
}
function entry(host, port, relay = false) {
  const group = host[0]
  const url = (relay ? 'https://' : 'http://') + '127.0.0.1:' + port
  return { id: String(port), group, token: 'dt1_fixture_' + group, url,
    pairing: { id: host, source: relay ? 'relay' : 'auto' },
    ...(relay ? { cacheRelayPin: pin, cacheRelayOrigin: url } : {}) }
}
function fixture() {
  const a = entry(A, 5101), b = entry(B, 5102), relay = entry(B, 5103, true), alt = entry(B, 5104)
  const state = {
    servers: [a, b, alt, relay], activeGroup: a.group, groupActive: { a: a.id, b: b.id }, autoSelect: {},
    server: a.url, token: a.token, current: '', byId: new Map([['S', {}]]),
    questions: [{ sessionId: 'S', rpcId: 'old' }, { sessionId: 'S', rpcId: 'new' }],
    approvals: [{ sessionId: 'S', approvalId: 'allowed' }],
  }
  let raw = '', seq = 0
  const configs = [], calls = [], probes = [], live = new Map()
  const bridge = {
    saveBackgroundConfig: value => { configs.push(JSON.parse(value)); return true },
    setPendingNotificationsEnabled: on => calls.push('pending ' + on),
    getPendingNavigation: () => raw,
    matchesPendingNavigation: (base, token, hash) => hash === identity(base, token),
    acknowledgePendingNavigation: ack => { if (ack === raw) raw = '' },
  }
  const c = vm.createContext({
    state, URL, queueMicrotask, location: { origin: 'https://localhost' }, CLIENT_ID: 'fixture',
    NativeBackground: bridge, DshSessionDeck: { focusApproval: id => calls.push('approval ' + id) },
    I18N: { lang: 'en' }, LS: { set() {}, del() {} }, $: id => id === 'opt-bg-poll' ? { checked: true } : null,
    personalHostScope: identity, serverToken: s => s.token, liveHostRoute: host => live.get(host.id),
    captureConnection() {
      const { server, token } = state
      return { valid: () => state.server === server && state.token === token }
    },
    pingServer: async (url, token, pairing, probe) => { probes.push([url, token, pairing?.id, probe.verifyHost]); return 1 },
    selectFastestServer() {}, resetFsForServer() {}, renderServers() {}, schedulePairedRefresh() {},
    openStreams() {}, refreshHostDescription() {}, syncPeakReminders() {},
    reloadHostSessions: async () => true, openSession: async id => { calls.push(state.activeGroup + '/' + id); state.current = id },
    openQuestionModal: q => calls.push('question ' + q.rpcId), showView: view => calls.push(view),
    toast: message => calls.push(message), t: key => key, confirm: () => true, cancelHistoryLoad() {},
    connectionCacheReadKeys: () => [], currentServerEntry: () => a, resetRealtimeConnection() {}, showSettingsPage() {},
  })
  c.window = c
  vm.runInContext(code, c)
  function tap(route, changes = {}) {
    raw = JSON.stringify({ navigationId: ++seq, base: route.url, identity: identity(route.url, route.token),
      pairingId: route.pairing?.id, sessionId: 'S', ...changes })
    return c.openPendingNavigation()
  }
  return { c, state, a, b, alt, relay, live, configs, calls, probes, tap }
}

test('a message summary opens the conversation and never a pending question', async () => {
  for (const changes of [{kind:'messages'}, {}, {kind:'messages',pairingId:undefined}]) {
    const { b, tap, calls } = fixture()
    await tap(b, changes)
    assert.deepEqual(calls,['b/S'])
  }
  const java = 'android/app/src/main/java/com/dshremote/app/'
  assert.match(fs.readFileSync(java+'RemotePollService.java','utf8'),/putExtra\("pending_messages", true\)/)
  assert.match(fs.readFileSync(java+'MainActivity.java','utf8'),/getBooleanExtra\("pending_messages", false\)\) value.put\("kind", "messages"\)/)
})
test('removing the active route also retires its peak reminder, keeping other host polls',async()=>{
  const { c, a, configs } = fixture(), peak=[]
  c.state.groups=['a','b']
  c.NativeBackground.savePeakReminderConfig = raw=>peak.push(JSON.parse(raw))
  Object.assign(c,{verifiedCachePeer(){},cacheKeyFor:()=>'',clearSessionCache(){},groupServers:()=>[],
    DshHistory:{cacheClear(){}}, resetFsForServer(){},t:s=>s})
  vm.runInContext(part('function removeServer('),c)
  c.removeServer(a.id)
  await Promise.resolve()
  assert.deepEqual(peak,[{enabled:false}])
  assert.deepEqual(configs.at(-1).hosts.map(h=>h.pairingId),[B])
})

test('receiver groups by verified host and credential, prefers live routes and keeps one relay fallback near the front', () => {
  const { c, a, b, relay, alt, live, configs, state } = fixture()
  live.set(B, alt)
  state.servers.push({ ...entry(B, 5105), token: 'dt1_old' }, { ...entry(B, 5106), treeHost: B, pairing: undefined })
  c.saveBgConfig(true)
  assert.deepEqual(configs[0].hosts, [
    { pairingId: A, name: a.group, token: a.token, routes: [{ base: a.url, pairingPin: '' }] },
    { pairingId: B, name: b.group, token: b.token, routes: [
      { base: alt.url, pairingPin: '' }, { base: relay.url, pairingPin: pin }, { base: b.url, pairingPin: '' },
    ] },
  ])
  assert.equal(configs[0].base, a.url)
  assert.equal(configs[0].pairingId, A)
  state.autoSelect.b = false
  state.groupActive.b = relay.id
  c.saveBgConfig(true)
  assert.deepEqual(configs[1].hosts[1].routes, [{ base: relay.url, pairingPin: pin }])
  relay.allowPlainRelay = true
  c.saveBgConfig(true)
  assert.deepEqual(configs[2].hosts[1].routes, [{ base: relay.url, pairingPin: pin, allowPlainRelay: true }])
})

test('only verified host aliases reach the receiver, without unpinned encrypted routes',()=>{
  const { c, a, relay, configs, state }=fixture()
  state.hostAliases={[A]:'台式机',[B]:'笔记本'}
  relay.treeEncrypted=true
  delete relay.cacheRelayPin
  c.saveBgConfig(true)
  assert.equal(configs[0].name,'台式机')
  assert.deepEqual(configs[0].hosts.map(h=>h.name),['台式机','笔记本'])
  assert.ok(!configs[0].hosts[1].routes.some(r=>r.base===relay.url))
  assert.equal(configs[0].base,a.url)
})
test('receiver excludes ambiguous owners, excluded adapters, altered pins and noncanonical URLs', () => {
  const { c, b, alt, relay, state, configs } = fixture()
  state.servers.push({ ...b, pairing: { id: A, source: 'auto' } },
    { ...relay, cacheRelayPin: 'd'.repeat(64) }, { ...entry(B, 5107), url: 'http://127.0.0.1:5107/?secret' },
    { ...entry(B, 5108), pairing: { id: B, source: 'relay' } }, { ...entry(B, 5109, true), cacheRelayOrigin: relay.url })
  alt.pairing.excluded = ['127.0.0.1']
  c.saveBgConfig(true)
  assert.deepEqual(configs[0].hosts.map(h => h.pairingId), [A])
})

test('deleting one connection updates the background host list without turning off approvals on the other host', async () => {
  const { c, b, calls, configs, state } = fixture()
  await c.clearWorkflowData('connection')
  assert.equal(calls.includes('pending false'), false)
  assert.equal(configs.length, 1)
  assert.equal(configs[0].enabled, true)
  assert.equal(configs[0].base, b.url)
  assert.deepEqual(configs[0].hosts.map(h => h.pairingId), [B])
  state.servers = []
  c.saveServers()
  c.saveServers()
  await Promise.resolve()
  assert.equal(configs.length, 2)
  assert.equal(configs[1].enabled, false)
  assert.equal(configs[1].token, '')
  assert.deepEqual(configs[1].hosts, [])
})

test('clearing all connections cannot be undone by a queued refresh or late standby connection', async () => {
  const { c, calls, configs } = fixture()
  Object.assign(c, {
    clearTimeout() {}, scheduleHistoryCacheSave() {}, cancelPeakReminders() { c.saveServers() },
    DshImageCache: { clear() {} }, DshHistory: { cacheClear() {} }, clearAllSessionCaches() {},
    resetAnnouncementStorage() {}, DshWorkflow: { clearStorage() {} }, location: { reload() {} },
  })
  c.saveServers()
  await c.clearWorkflowData('all')
  c.syncSavedBackgroundRoutes()
  await Promise.resolve()
  assert.equal(calls.includes('pending false'), true)
  assert.equal(configs.length, 1)
  assert.equal(configs[0].enabled, false)
  assert.deepEqual(configs[0].hosts, [])
  assert.equal(configs[0].token, '')
})

test('a legacy active address may coexist with paired hosts but cannot strip another route’s pin or identity', async () => {
  const { c, state, a, b, configs, tap, probes } = fixture()
  delete a.pairing
  c.saveBgConfig(true)
  assert.equal(configs[0].base, a.url)
  assert.equal(configs[0].pairingId, '')
  assert.deepEqual(configs[0].hosts.map(h => h.pairingId), [B])
  state.servers.push(entry(A, 5101))
  c.saveBgConfig(true)
  assert.equal(configs[1].base, b.url)
  await tap(a)
  assert.equal(probes.length, 0)
  assert.equal(state.current, '')
})

for (const workflow of [false, true]) test('a cold-start tap does not wait for the previous computer or allow its startup selection to override the tap, workflow=' + workflow, async () => {
  const { c, b, calls, tap, state } = fixture()
  const idle = () => {}
  for (const name of ['initToken', 'bindUi', 'renderAnnouncementBoard', 'renderLangBtn', 'bindNativeBack',
    'bindNativeLinks', 'applyNativeInsets', 'updateConn', 'restoreCachedSessionList', 'maybeWarnVersionMismatch',
    'loadDshControl', 'initFeatureNotice', 'installedFeatures', 'startAnnouncementPolling', 'scheduleStartupNotices',
    'renderPending', 'initTurnDiffSetting', 'openFloatingShortcut', 'dispatchEvent']) c[name] = idle
  Object.assign(c, {
    Event, doctorSessionHandoff: false, loadLocalVersion: async () => {},
    selectFastestServer: () => calls.push('startup probe'),
    refreshAll: async () => calls.push('refresh ' + state.activeGroup),
  })
  if (workflow) c.DshWorkflow = { mount() {} }
  vm.runInContext(part('async function boot(') + '\npendingNavigationReady = false', c)
  await tap(b, { request: 'approval:allowed' })
  await c.boot()
  assert.deepEqual(calls, [workflow ? 'view-home' : 'view-activity', 'b/S', 'approval allowed', 'refresh b'])
})

test('a tap can follow its paired host to another saved route without dialing an old notification URL', async () => {
  const { tap, b, calls, probes, state, relay } = fixture()
  state.servers = state.servers.filter(s => s !== relay)
  await tap(relay, { request: 'question:new' })
  assert.equal(state.server, b.url)
  assert.deepEqual(calls, ['b/S', 'question new'])
  assert.ok(probes.length && probes.every(([url, token, id, verify]) => url !== relay.url && token === b.token && id === B && verify))
  await tap(relay, { request: 'approval:allowed' })
  assert.deepEqual(calls.slice(-2), ['b/S', 'approval allowed'])
})

test('a host-only message summary opens that computer without selecting a session', async () => {
  const { tap, b, calls, state } = fixture()
  await tap(b, { hostOnly: true, sessionId: undefined })
  assert.equal(state.activeGroup, b.group)
  assert.deepEqual(calls, ['view-home'])
})

test('revoked credentials, changed pairing and failed probes leave the old computer selected', async () => {
  const { tap, c, a, b, probes, state, calls } = fixture()
  await tap(b, { identity: identity(b.url, 'dt1_old') })
  await tap(b, { pairingId: A })
  assert.equal(probes.length, 0)
  assert.deepEqual(calls, ['notify.hostUnavailable', 'notify.hostUnavailable'])
  c.pingServer = async () => Infinity
  await tap(b)
  assert.match(calls.at(-1), /Could not reach/)
  c.pingServer = async (_url, _token, _pairing, probe) => { probe.denied = true; return Infinity }
  await tap(b)
  assert.match(calls.at(-1), /permissions/)
  assert.equal(state.server, a.url)
  assert.equal(state.current, '')
})

test('a cached session with the same id cannot satisfy a tap after fresh listing fails', async () => {
  const { tap, c, b, calls, state } = fixture()
  c.reloadHostSessions = async () => false
  await tap(b, { request: 'question:new' })
  assert.equal(state.current, '')
  assert.equal(calls.length, 1)
  assert.match(calls[0], /Could not reach/)
})

test('a session change or a newer tap cancels a host probe before it can steal focus', async () => {
  const { tap, c, a, b, state, calls, live } = fixture()
  let resume
  state.autoSelect.b = false
  live.set(A, a)
  c.pingServer = () => new Promise(resolve => { resume = resolve })
  const moved = tap(b)
  state.current = 'user-selection'
  resume(1)
  await moved
  assert.equal(state.server, a.url)
  assert.deepEqual(calls, [])
  const first = tap(b)
  await tap(a, { request: 'question:new' })
  resume(1)
  await first
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['a/S', 'question new'])
})

test('the Activity exposes paired intent metadata only and acknowledges the exact tap', () => {
  const java = fs.readFileSync('android/app/src/main/java/com/dshremote/app/MainActivity.java', 'utf8')
  const handler = java.slice(java.indexOf('private void rememberPendingNavigation'), java.indexOf('void onNewIntent'))
  assert.match(handler, /"pending_pairing_id"/)
  assert.match(handler, /"pending_host_only"/)
  assert.doesNotMatch(handler, /token/i)
  assert.match(handler, /synchronized \(navigationLock\)[\s\S]*\+\+navigationSequence/)
  assert.match(java, /void acknowledgePendingNavigation[\s\S]{0,200}synchronized \(navigationLock\)/)
})

test('a file arrival opens the intended computer’s files without selecting a session', async () => {
  const { c, tap, b, calls, state } = fixture()
  c.DshFileInbox = { open: () => calls.push('inbox ' + state.activeGroup) }
  await tap(b, { hostOnly: true, kind: 'inbox', sessionId: undefined })
  assert.equal(state.activeGroup, b.group)
  assert.deepEqual(calls, ['view-files', 'inbox b'])
})
