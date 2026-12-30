'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const source = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8').replaceAll('\r\n', '\n')
const app = source('app.js')
const hostId = '1'.repeat(32), token = 'isolated-handoff-fixture'
const old = 'http://10.0.0.6:8787', next = 'http://192.168.5.8:8787', relay = 'https://public.example.test'
const hmac = (key, message) => crypto.createHmac('sha256', key).update(message).digest('hex')
const mac = fields => hmac(token, JSON.stringify(['dsh-addresses-v1', ...fields]))

function transport() {
  const hosts = new Map(), probes = [], sent = [], broadcasts = []
  let epoch = 0
  const context = vm.createContext({
    module: { exports: {} }, location: { href: 'https://localhost/' },
    crypto: crypto.webcrypto, Headers, URL, TextEncoder, performance, AbortController, setTimeout, clearTimeout,
    NativeLan: {
      routeEpoch: () => epoch,
      rediscover(nonce, proof) {
        broadcasts.push({ nonce, proof })
        assert.equal(proof, hmac(hostId, 'dsh-rediscover-v1\n' + nonce))
        return true
      },
      readRoutes(nonce) {
        assert.equal(nonce, broadcasts.at(-1).nonce)
        return JSON.stringify(['http://192.168.5.2:8787', 'http://192.168.5.3:8787', 'https://example.test:443',
          'http://192.168.5.4:8787', 'http://8.8.8.8:8787', next])
      }
    },
    async fetch(input, options = {}) {
      const url = new URL(input), origin = url.origin
      const auth = new Headers(options.headers).get('authorization')
      if (url.searchParams.get('probe') === 'addresses') {
        probes.push(origin)
        const nonce = auth.split(' ')[1].split('.')[0]
        assert.equal(auth, 'DSH-Addresses ' + nonce + '.' + mac(['request', nonce]))
        const host = hosts.get(origin)
        if (!host) throw new Error('offline')
        await host.wait
        const result = [host.id || hostId, 8787, [url.hostname], '', host.peer ?? url.hostname]
        return Response.json({ result, proof: mac(['reply', nonce, result]) })
      }
      if (auth) sent.push({ origin, auth, redirect: options.redirect })
      return Response.json(url.pathname === '/health' ? { ok: true, service: 'dsh-remote' } : { events: [] })
    }
  })
  vm.runInContext(source('network.js'), context)
  return { api: context.module.exports, context, probes, hosts, sent, broadcasts, change() { epoch++ } }
}

test('expired DHCP lease and unavailable DNS recover only the proven, non-excluded Wi-Fi reply', async () => {
  const h = transport()
  h.hosts.set('http://192.168.5.2:8787', { id: '2'.repeat(32) })
  h.hosts.set('http://192.168.5.3:8787', { peer: '192.168.5.9' })
  h.hosts.set(next, {})
  const options = { current: old, hostId, token, routes: [old], excluded: ['192.168.5.4'], port: 8787, localName: 'pc.local' }
  assert.equal(await h.api.refreshPairedHost(options), null)
  assert.equal(h.broadcasts.length, 0)
  const answer = await h.api.refreshPairedHost({ ...options, rediscover: true })
  assert.equal(answer.currentVerified, false)
  assert.deepEqual([...answer.found], [next])
  assert.equal(h.broadcasts.length, 1)
  assert.ok(!JSON.stringify(h.broadcasts).includes(token))
  assert.ok(!JSON.stringify(h.broadcasts).includes(hostId))
  assert.doesNotMatch(h.probes.join(' '), /192\.168\.5\.4|8\.8\.8\.8|example\.test/)
  assert.deepEqual(h.sent, [])
})

function route(url, source) {
  return { url, id: source, group: 'main', token, pairing: { id: hostId, source, excluded: [] } }
}
test('startup reads share a challenge and never send a bearer to a reused IP, including a late proof', async () => {
  const h = transport(), entry = route(old, 'qr')
  h.api.guardPairedRequests(origin => origin === old ? entry : null)
  const read = () => h.context.fetch(old + '/api/session.list', { headers: { Authorization: 'Bearer ' + token } })
  h.hosts.set(old, { peer: '10.0.0.7' })
  await assert.rejects(read(), /UNVERIFIED/)
  let release
  h.hosts.set(old, { wait: new Promise(resolve => { release = resolve }) })
  const first = read(), second = read()
  h.change()
  release()
  for (const p of [first, second]) await assert.rejects(p, /UNVERIFIED/)
  assert.equal(h.probes.length, 2)
  assert.deepEqual(h.sent, [])
  await read()
  assert.deepEqual(h.sent, [{ origin: old, auth: 'Bearer ' + token, redirect: 'error' }])
  h.change()
  h.hosts.set(old, { id: '2'.repeat(32) })
  await assert.rejects(read(), /UNVERIFIED/)
  assert.equal(h.sent.length, 1)
})

test('a saved relay now requiring encryption is stopped before any probe, including a previous plain opt-in', async () => {
  const h=transport(),entry={...route(relay,'relay'),treeEncrypted:true}
  const guard=h.api.guardPairedRequests(()=>entry)
  h.hosts.set(relay,{})
  await assert.rejects(guard.check(relay,token),/IDENTITY_CHANGED/)
  Object.assign(entry,{allowPlainRelay:true,cacheRelayPin:'a'.repeat(64),cacheRelayOrigin:relay})
  await assert.rejects(guard.check(relay,token),/IDENTITY_CHANGED/)
  assert.deepEqual(h.probes,[])
  assert.deepEqual(h.sent,[])
})
test('a removed active route may only keep a live session on an equivalent duplicate within the selected group',()=>{
  const {api}=transport(),current={...route(old,'auto'),group:'group'}
  const state={activeGroup:'group',server:old,token,servers:[],groupActive:{}}
  const duplicate={...current,id:'safe-copy'}
  for(const extra of [{token:'other'},{url:next},{group:'other'},{cacheRelayPin:'pin'},{pairing:{id:'other'}}]){
    state.servers=[{...duplicate,...extra}]
    assert.equal(api.lostTreeRoute(state,current),true)
  }
  state.servers=[duplicate]
  assert.equal(api.lostTreeRoute(state,current),false)
  assert.equal(state.groupActive.group,duplicate.id)
})
test('an encrypted relay with a missing or changed pin cannot silently turn into HTTPS', async () => {
  const h = transport(), entry = route(relay, 'relay')
  entry.cacheRelayPin = 'a'.repeat(64)
  const pair = { configured: false, fingerprint: entry.cacheRelayPin }
  h.context.NativeE2ee = { info: () => JSON.stringify(pair) }
  h.hosts.set(relay, {})
  const guard = h.api.guardPairedRequests(() => entry)
  await assert.rejects(guard.check(relay, token), /IDENTITY_CHANGED/)
  pair.configured = true
  pair.encrypted = false
  await assert.rejects(guard.check(relay, token), /IDENTITY_CHANGED/)
  pair.encrypted = true
  pair.fingerprint = 'b'.repeat(64)
  await assert.rejects(guard.check(relay, token), /IDENTITY_CHANGED/)
  assert.deepEqual(h.probes, [])
  pair.fingerprint = entry.cacheRelayPin
  assert.equal((await guard.check(relay, token)).id, hostId)
})

function section(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start)
  assert.ok(start >= 0 && end > start, from)
  return app.slice(start, end)
}
test('Android switches only inside the same verified pairing and keeps the conversation, drafts and attachments', async () => {
  const h = transport(), c = h.context
  const direct = route(old, 'qr'), cloud = route(relay, 'relay')
  const state = { server: old, token, activeGroup: 'main', groupActive: { main: 'qr' }, autoSelect: { main: true },
    servers: [direct, cloud, { ...route('https://unapproved.example.test', 'manual'), pairing: null }],
    current: 'conversation', sessions: [{ sessionId: 'conversation' }], history: { items: [1] },
    composerFiles: new Set(['file']), composerImages: ['image'], gatewayHealth: {}, serverLatency: {} }
  const oldHistory = state.history, recovered = [], described = []
  Object.assign(c, { state, CAP: { isNativePlatform: () => true }, DshNetwork: h.api, clientIdHeaders: () => ({}),
    pairedGuard: h.api.guardPairedRequests((url, token) => state.servers.find(s => s.pairing && s.url === url && s.token === token)),
    hostDescribeFailures: 0, hostDescribeRetryTimer: null, LS: { set() {} }, cancelHistoryLoad() {},
    resetRealtimeConnection() {}, resetFsForServer() {}, openStreams() {}, renderServers() {}, renderOverview() {},
    syncBgConfig() {}, schedulePairedRefresh() {}, maybeWarnVersionMismatch() {}, refreshAll() {},
    refreshHostDescription() { described.push(state.server) },
    recoverSessionHistory() { recovered.push(state.current) } })
  vm.runInContext(section('// Increment on every identity transition', 'const $ =') +
    section('function newServerId()', 'function activeGatewayCapability(') +
    section('async function selectFastestServer(', 'function serverTitle(') +
    section('const composerDrafts =', 'function stashComposerDraft(') +
    '\ncomposerDrafts.set(state.current, "unfinished")', c)
  const select = () => c.selectFastestServer({ silent: true })
  h.hosts.set(old, {})
  h.hosts.set(relay, { peer: '' })
  await select()
  assert.equal(state.server, old)
  assert.ok(!h.probes.includes(relay), 'healthy direct route does not spend relay traffic')
  const previous = c.captureConnection()
  state.models = { loading:true }
  state.modelSettings = { status:'loading' }
  h.hosts.delete(old)
  h.change()
  await select()
  assert.equal(state.server, relay)
  assert.equal(state.models.loading, false)
  assert.equal(state.modelSettings.status, 'idle')
  assert.equal(previous.valid(), false)
  h.hosts.set(next, {})
  state.servers.push(route(next, 'auto'))
  h.change()
  await select()
  assert.equal(state.server, next)
  assert.equal(state.groupActive.main, 'auto')
  assert.deepEqual(recovered, ['conversation', 'conversation'])
  assert.deepEqual(described, [relay, next])
  assert.equal(state.history, oldHistory)
  assert.equal(state.composerFiles.size, 1)
  assert.deepEqual(state.composerImages, ['image'])
  assert.equal(vm.runInContext('composerDrafts.get(state.current)', c), 'unfinished')
  assert.ok(!h.sent.some(call => call.origin.includes('unapproved')))
  state.autoSelect.main = false
  h.hosts.delete(next)
  h.change()
  await select()
  assert.equal(state.server, next)
})

test('native Wi-Fi changes and overlapping resume events trigger one fresh election, manual selection stays fixed', () => {
  const events = {}, timers = new Map(), calls = []
  const state = { servers: [route(old, 'qr')], token, activeGroup: 'main', autoSelect: { main: true } }
  let serial = 0
  const c = vm.createContext({
    state, document: { hidden: false }, navigator: { onLine: true }, Date,
    window: { addEventListener: (name, callback) => { events[name] = callback } },
    currentServerEntry: () => state.servers[0],
    pairedGuard: { invalidate: () => calls.push('invalidate') },
    pairingRefresh: null, pairingTimer: null, verifiedPairing: null, wsTicketPromise: null, wsTicketConnection: null,
    realtimeStreams: { suspend() {}, resume() {} }, getRealtimeStreams: () => c.realtimeStreams,
    realtimeWasHidden: false, connectionHealthMonitor: null, recoveryPending: null, lastRealtimeRecovery: 0,
    setTimeout(fn) { const id = ++serial; timers.set(id, fn); return id },
    clearTimeout(id) { timers.delete(id) },
    resetRealtimeConnection() { timers.clear(); c.recoveryPending = null; c.lastRealtimeRecovery = 0 },
    openStreams: () => calls.push('open'), schedulePairedRefresh: () => calls.push('refresh'),
    selectFastestServer: () => calls.push('select'), updateConn() {}, recoverSessionHistory() {}
  })
  vm.runInContext(section('function markRealtimeBackgrounded()', '// Only an actual interface type change'), c)
  const tick = () => { assert.equal(timers.size, 1); [...timers.values()][0](); timers.clear() }
  events['dshremote:route-change']()
  events['dshremote:resume']()
  events.online()
  tick()
  assert.deepEqual(calls, ['invalidate', 'invalidate', 'refresh', 'select', 'open'])
  calls.length = 0
  c.document.hidden = true
  c.markRealtimeBackgrounded()
  events['dshremote:route-change']()
  assert.equal(timers.size, 0)
  state.autoSelect.main = false
  c.document.hidden = false
  events['dshremote:resume']()
  c.recoverRealtime()
  tick()
  assert.deepEqual(calls, ['invalidate', 'invalidate', 'refresh', 'open'])
  calls.length = 0
  state.servers = [{ url: old, token }]
  c.wsTicketPromise = Promise.resolve('expired')
  const reset = c.resetRealtimeConnection
  c.resetRealtimeConnection = () => { calls.push('reset'); reset() }
  events['dshremote:route-change']()
  events['dshremote:resume']()
  tick()
  assert.equal(c.wsTicketPromise, null)
  assert.deepEqual(calls, ['reset', 'open'])
})

test('background poll and reminder configs carry the paired host ID and relay pin, without losing explicit choices', async () => {
  const value = route(relay, 'relay')
  value.cacheRelayPin = 'a'.repeat(64)
  const configs = [], record = json => configs.push(JSON.parse(json))
  const c = vm.createContext({
    state: { server: relay, servers: [value], token, activeGroup: 'main' },
    window: { NativeBackground: { saveBackgroundConfig: record, savePeakReminderConfig: record } },
    LS: { get: () => '0' }, CAP: { isNativePlatform: () => true }, CLIENT_ID: 'fixture',
    location: { origin: 'https://localhost' }, $: () => null
  })
  vm.runInContext(section('function bgBridge()', '/* ---------------- 预设提示词') +
    section('let peakReminderRead', '/* ---------------- 模型设置'), c)
  c.saveBgConfig(false)
  await c.syncPeakReminders()
  assert.deepEqual(configs.map(v => [v.pairingId, v.pairingPin]), [[hostId, value.cacheRelayPin], [hostId, value.cacheRelayPin]])
  assert.equal(configs[1].token,'','disabled peak reminders must not retain the credential')
  value.allowPlainRelay = true
  c.saveBgConfig(false)
  assert.equal(configs.at(-1).pairingPin, '')
  await c.syncPeakReminders()
  assert.equal(configs.at(-1).relayFingerprint,value.cacheRelayPin)
  assert.equal(configs.at(-1).allowPlainRelay,true)
  assert.equal(configs.at(-1).pairingPin,'')
})

test('only an empty native home shows the scan shortcut and it leaves existing hosts alone', () => {
  const panel = { hidden: true }
  let native = true, active = false
  const home = { classList: { toggle(key, enabled) { assert.equal(key, 'first-connection'); active = enabled } } }
  const c = vm.createContext({ state: { token: '', servers: [] }, CAP: { isNativePlatform: () => native },
    $: key => key === 'first-pair' ? panel : home })
  vm.runInContext(section('function renderFirstPair()', 'function updateConn()'), c)
  c.renderFirstPair()
  assert.equal(panel.hidden, false)
  assert.equal(active, true)
  c.state.servers.push({ url: old })
  c.renderFirstPair()
  assert.equal(active, false)
  c.state.servers = []
  c.state.token = token
  c.renderFirstPair()
  assert.equal(panel.hidden, true)
  c.state.token = ''
  native = false
  c.renderFirstPair()
  assert.equal(panel.hidden, true)
})

test('a repeated scan describes the host afresh and failed early discovery gets exactly one short retry', async () => {
  const timers = new Map(), reads = [], descriptions = []
  let id = 0
  const state = { server: '', token: '', servers: [], groups: ['main'], activeGroup: 'main', autoSelect: { main: true }, groupActive: {} }
  const c = vm.createContext({ state, URL, AbortController, connectionGeneration: 0, document: { hidden: false },
    CAP: { isNativePlatform: () => true }, navigator: { onLine: true }, LS: { set() {} },
    renderServers() {}, syncBgConfig() {}, resetFsForServer() {}, $: () => ({}), t: k => k,
    refreshHostDescription: options => descriptions.push(options.afterPair),
    selectFastestServer() {}, DshNetwork: { refreshPairedHost(options) { reads.push(options.rediscover); return null } },
    setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id }, clearTimeout(key) { timers.delete(key) }
  })
  vm.runInContext(section('function captureConnection()', 'const $ =') +
    section('function newServerId()', 'async function pingServer(') +
    section('let verifiedPairing = null', 'function renderGroupSelect()') +
    section('function applyPairUrl(', 'let jsqrLoading'), c)
  const scan = 'dshremote://pair?' + new URLSearchParams({ server: old, token, hostId })
  const session = '7'.repeat(32)
  assert.equal(c.applyPairUrl(scan + '&pairSession=' + session), true)
  assert.equal(state.pairAck.session, session)
  assert.ok(!JSON.stringify(state.servers).includes(session))
  assert.equal(c.applyPairUrl(scan), true)
  assert.equal(state.pairAck, null)
  assert.deepEqual(descriptions, [true, true])
  const tick = async delay => {
    assert.equal(timers.size, 1)
    const [timer, { fn, ms }] = [...timers][0]
    timers.delete(timer)
    assert.equal(ms, delay)
    fn()
    await new Promise(resolve => setImmediate(resolve))
  }
  await tick(320)
  await tick(5000)
  assert.deepEqual(reads, [true, true])
  assert.equal(timers.size, 0)
  assert.equal(c.applyPairUrl(scan), true)
  await tick(320)
  state.autoSelect.main = false
  await tick(5000)
  assert.equal(reads.length, 3)
})
