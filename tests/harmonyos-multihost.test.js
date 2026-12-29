'use strict'
// Exercise the same ArkTS decisions used by the devices, without any system API,
// real profile or network. Scheduling clocks and notification completion are controlled.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { stripTypeScriptTypes } = require('node:module')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const read = (file, legacy = false) => readFileSync(join(__dirname, legacy ? '../harmonyos' : '../harmonyos-next',
  'entry/src/main/ets', file + '.ets'), 'utf8').replaceAll('\r\n', '\n')
const service = name => read('services/' + name)
function section(text, from, to) {
  const start = text.indexOf(from), end = text.indexOf(to, start)
  assert.ok(start >= 0 && end > start, from)
  return text.slice(start, end)
}
function evaluate(sources, exports, bindings = {}) {
  const js = stripTypeScriptTypes(sources.join('\n').replace(/^import [^\n]*$/gm, '').replace(/\bexport /g, ''))
  return Function(...Object.keys(bindings), js + '\nreturn {' + exports + '}')(...Object.values(bindings))
}
const id = n => n.toString(16).padStart(32, '0')
const device = id(100), account = id(101), token = n => 'dt1_' + device + '.' + id(n).padStart(43, '0')
const host = n => ({ id: 'row-' + n, computerId: id(n), token: token(n), addresses: ['http://10.0.0.' + n] })
const a = host(1), b = { ...host(2), importedFrom: account, note: 'alias', group: 'work', opened: [{ id: 'same', at: 50 }],
  excluded: ['10.9.0.1'], localName: 'pc.local', fixedAddress: 'http://10.0.0.2' }
const relay = { ...host(2), id: 'relay', addresses: ['https://relay.test'], relayPairing: 'fixture' }
const api = evaluate(['DeviceHub', 'DeviceAccess', 'DeviceRoutes'].map(service),
  'roleCommand,allowedCommand,readAccess,importRoutes,computers,ExchangeRotation,reviewRoutes,exchangeBatches')
const signed = rows => ({ device, account, host: a.computerId, hosts: rows.map(row =>
  ({ id: row.computerId, token: row.token, urls: row.addresses.slice() })), devices: [{ id: device, role: 'manager' }] })
const merge = (profiles, tree, active = a.id) => api.importRoutes(profiles, active, tree,
  api.readAccess(tree, device), new Set(relay.addresses), () => 'added')

test('role commands preserve version, require explicit conflict resolution and accept legacy rows', () => {
  const tree = signed([a])
  const row = { id: id(2), role: 'limited', roleVersion: id(11), roleSuspended: true, roleConflict: [
    { role: 'limited', scope: a.computerId }, { role: 'limited', scope: b.computerId },
  ] }
  tree.devices.push(row)
  const view = api.readAccess(tree, device)
  const choose = api.roleCommand(view.devices[1], 'limited')
  assert.deepEqual(choose, { action: 'setRole', id: row.id, role: 'limited', resolveConflict: true,
    expectedRoleVersion: row.roleVersion })
  assert.equal(api.allowedCommand(view, choose), true)
  assert.equal(api.allowedCommand(view, { ...choose, resolveConflict: false }), false)
  assert.equal(api.allowedCommand(view, { ...choose, expectedRoleVersion: id(19) }), false)
  assert.throws(() => api.readAccess({ ...tree, devices: [tree.devices[0], { ...row, roleVersion: undefined }] }, device))
  tree.devices[1] = { id: id(2), role: 'personal' }
  const old = api.readAccess(tree, device)
  assert.deepEqual(api.roleCommand(old.devices[1], 'limited'), { action: 'setRole', role: 'limited', id: row.id })
  assert.equal(api.allowedCommand(old, choose), false)
})

test('automatic LAN survives sync beside a manual relay and keeps pin, exclusions, alias and draft identity', () => {
  const tree = signed([a, b])
  tree.hosts[1].urls.push('http://10.9.0.1', 'http://10.9.0.2', relay.addresses[0])
  const rows = merge([a, b, relay], tree)
  assert.deepEqual(rows[1], { ...b, addresses: [b.addresses[0], 'http://10.9.0.2'], lastAddress: b.addresses[0],
    computerName: undefined })
  assert.equal(rows[2], relay)
  assert.equal(merge(rows, tree), rows)
  assert.equal(merge(rows, signed([a])), rows)
  assert.equal(merge(rows, signed([a, { ...b, addresses: [] }])), rows)
  assert.equal(merge(rows, { ...tree, retiredHosts: [b.computerId] }), rows, 'contradictory tree ignored')
  assert.deepEqual(merge(rows, { ...signed([a]), retiredHosts: [b.computerId] }), [a, relay])
  assert.deepEqual(merge(rows, { ...tree, devices: [{ id: device, role: 'limited' }] }), [a, relay])
  const fromRelay = merge([a, relay], tree)
  assert.equal(fromRelay[2].token, b.token)
  assert.deepEqual(fromRelay[1], relay)
  const rotation = merge(rows, signed([a, { ...b, token: token(27), addresses: ['http://10.9.9.9'] }]))
  assert.equal(rotation[2], relay)
  assert.equal(rotation[1].id, 'added')
  assert.equal(rotation[1].token, token(27))
  assert.deepEqual(rotation[1].addresses, ['http://10.9.9.9'])
  assert.equal(rotation[1].opened, undefined)
  assert.equal(api.computers(rotation, a.id)[1].selected.id, 'added')
  assert.equal(api.computers(JSON.parse(JSON.stringify(rotation)), a.id)[1].selected.id, 'added')
})

for (const count of [5, 16, 47]) {
  test('four offline peers do not starve any of ' + count + ' peers, including across page recreation', () => {
    const rows = [a, ...Array.from({ length: count }, (_, i) => host(i + 2))]
    const tree = signed(rows), items = api.computers(rows, a.id)
    const first = new Map(), last = new Map(), worst = new Map()
    let rotation = new api.ExchangeRotation()
    const bound = Math.ceil(count / 4)
    for (let round = 1; round <= bound * 5; round++) {
      if (round === 2) rotation = new api.ExchangeRotation(rotation.cursor())
      const batch = rotation.reserve(items.slice().reverse(), tree, [], round * 12000)
      assert(batch.length <= 4)
      assert.equal(new Set(batch.map(p => p.id)).size, batch.length)
      for (const peer of batch) {
        const ok = peer.id > id(5)
        if (!first.has(peer.id)) first.set(peer.id, round)
        worst.set(peer.id, Math.max(worst.get(peer.id) || 0, round - (last.get(peer.id) || 0)))
        last.set(peer.id, round)
        rotation.finish(peer.id, ok, round * 12000)
      }
    }
    assert.equal(first.size, count)
    assert.equal(Math.max(...first.values()), bound)
    assert.equal(first.has(a.computerId), false)
    for (const [owner, gap] of worst) if (owner > id(5)) assert(gap <= bound)
  })
}

test('snapshot exchange verifies same grant, respects exclusions/pins and tries a second LAN route', async () => {
  const profile = { ...b, fixedAddress: '', addresses: [...b.addresses, 'http://10.9.0.1',
    'http://10.9.0.2', 'http://10.9.0.3', 'https://public.test'] }
  const tree = signed([a, profile]), plan = new api.ExchangeRotation()
  const peers = api.computers([relay, a, profile], a.id)
  const [peer] = plan.reserve(peers, tree, ['http://10.9.0.2'], 1000)
  assert.deepEqual(peer.addresses, [b.addresses[0], 'http://10.9.0.3'])
  const attempts = [], closed = []
  class Gateway {
    constructor(connection) { this.connection = connection }
    async exchangeDevices(blob) {
      assert.equal(blob, 'fixture')
      assert.equal(this.connection.computerId, b.computerId)
      assert.equal(this.connection.token, b.token)
      attempts.push(this.connection.address)
      if (attempts.length === 1) throw Error('offline')
      return 'reply'
    }
    close() { closed.push(this.connection.address) }
  }
  const body = section(read('components/DeviceHubPage'), '  private async sendSnapshot(', '  private async exchange(')
  const { Hub } = evaluate(['class Hub {', body, '}'], 'Hub', { Gateway })
  const hub = Object.assign(new Hub(), { mounted: true, foreground: true, readers: new Set() })
  assert.equal(await hub.sendSnapshot(peer, 'fixture'), 'reply')
  assert.deepEqual(attempts, peer.addresses)
  assert.deepEqual(closed, attempts)
  assert.equal(hub.readers.size, 0)
  plan.finish(peer.id, false, 1000)
  assert.deepEqual(plan.reserve(peers, tree, [], 13000), [])
  assert.equal(plan.reserve(peers, tree, [], 25000).length, 1)
  assert.deepEqual(plan.reserve(peers, signed([a, { ...b, token: token(14) }]), [], 26000), [])
  const pinned = api.computers([a, { ...profile, fixedAddress: b.fixedAddress }], a.id)
  assert.deepEqual(plan.reserve(pinned, tree, [], 27000)[0].addresses, [b.fixedAddress])
})

function preferencesFixture() {
  const prefs = new Map()
  const preferences = { getPreferences: async (_ctx, key) => {
    if (!prefs.has(key)) {
      const map = new Map()
      map.put = map.set
      map.flush = async () => {}
      prefs.set(key, map)
    }
    return prefs.get(key)
  } }
  return evaluate(['HistoryCache', 'HostEventResume', 'TaskCheckpointStore', 'FileInbox', 'FileInboxIdentity'].map(service),
    'preferences,authorizationScope,historyCacheScope,encodeTaskCheckpoint,TaskCheckpointStore,migrateInboxIdentity,forgetInboxIdentity',
    { preferences })
}

test('task publications stay scoped across A→B→A, aliases, deletion and process recreation', async () => {
  const { preferences, authorizationScope, TaskCheckpointStore, encodeTaskCheckpoint } = preferencesFixture()
  const scope = row => authorizationScope(row.addresses[0], 'shared-token', row.computerId)
  assert.equal(scope(b), scope(relay))
  assert.notEqual(scope(a), scope(b))
  assert.notEqual(scope(a), authorizationScope(a.addresses[0], 'different', a.computerId))
  const snap = (row, seq) => ({ hostId: scope(row), position: { epoch: 'same', seq }, runs: [{ sessionId: 'same' }] })
  const store = new TaskCheckpointStore({}), held = Promise.withResolvers()
  store.checkpoint(snap(a, 1), held.promise)
  store.checkpoint(snap(b, 2), Promise.resolve())
  assert.deepEqual(await store.load(scope(relay), relay.id), snap(b, 2))
  held.resolve()
  assert.deepEqual(await store.load(scope(a), a.id), snap(a, 1))
  const cold = new TaskCheckpointStore({})
  assert.deepEqual(await cold.load(scope(b), b.id), snap(b, 2))
  const delayed = Promise.withResolvers()
  cold.checkpoint(snap(b, 3), delayed.promise)
  cold.forget(scope(b), b.id)
  delayed.resolve()
  assert.equal(await cold.load(scope(b), b.id), undefined)
  assert.deepEqual(await cold.load(scope(a), a.id), snap(a, 1))
  const prefs = await preferences.getPreferences({}, 'remote_task_resume')
  prefs.set('checkpoint', encodeTaskCheckpoint({ ...snap(b, 4), hostId: b.id }))
  assert.equal(await cold.load(scope(relay), relay.id), undefined)
  assert.deepEqual(await cold.load(scope(b), b.id), snap(b, 4))
  assert.equal(prefs.has('checkpoint'), false)
  assert(![...prefs.keys()].some(key => key.includes('shared-token')))
})

test('legacy inbox migration rejects ambiguous receipt ownership and keeps credentials off storage keys', async () => {
  const { preferences, historyCacheScope, authorizationScope, migrateInboxIdentity, forgetInboxIdentity } = preferencesFixture()
  const storage = await preferences.getPreferences({}, 'remote_file_inbox')
  const uid = row => authorizationScope(row.addresses[0], row.token, row.computerId)
  const legacy = row => 'receipt_' + historyCacheScope('file-inbox-device', row.token)
  const same = { ...host(3), token: a.token }
  storage.set('receiver_key', 'c'.repeat(64))
  storage.set(legacy(a), 'a'.repeat(22))
  storage.set(legacy(b), 'b'.repeat(22))
  await migrateInboxIdentity({}, [a, same, b, relay])
  assert.equal(storage.has('receiver_key'), false)
  assert.equal(storage.get('receipt_' + uid(a)), undefined)
  assert.equal(storage.get('receipt_' + uid(same)), undefined)
  assert.equal(storage.get('receipt_' + uid(relay)), 'b'.repeat(22))
  assert.equal(storage.get(legacy(a)), 'a'.repeat(22))
  assert.equal(storage.has(legacy(b)), false)
  await migrateInboxIdentity({}, [host(6)])
  assert.equal(storage.has('legacy_' + uid(host(6))), false)
  await forgetInboxIdentity({}, uid(b))
  assert(!storage.has('legacy_' + uid(relay)))
  assert(!storage.has('receipt_' + uid(b)))
  assert(![...storage.keys()].some(key => key.includes(a.token)))
})

const legacy = file => read(file, true)
function legacyFixture(overrides = {}) {
  const source = legacy('services/AppState')
  const records = legacy('models/PendingItem')
  const gateways = [], requests = []
  const GatewayApi = { respond: async (...args) => { requests.push(args); return false }, ...overrides }
  const RealtimeService = { getInstance: () => ({
    start: (base, token, clientId, frame, mode) => gateways.push({ base, frame, mode }), stop() {},
  }) }
  const methods = section(source, '  connectionContext()', '  servers:')
    + section(source, '  private applyActiveServer(', '  private onModeChanged(')
    + section(source, '  handleFrame(', '  private applyProjection(')
    + section(source, '  async approveApproval(', '  private scheduleRefresh(')
  const { State } = evaluate([records, 'class State {', methods, 'refreshHealth() {} refreshSessions() {}',
    'onModeChanged(value) { this.mode=value }', '}'], 'State', {
    GatewayApi, RealtimeService, Constants: {}, AppStorage: { setOrCreate() {} },
    StorageService: { putString() {}, getOrCreateClientId() { return 'fixture' } }, I18n: { t: value => value },
  })
  const state = Object.assign(new State(), { connectionGeneration: 0, nextRequestId: 0,
    projectionValues: new Map(), projectionSeq: new Map(), responding: new Set(), servers: ['A', 'B'].map(id =>
      ({ id, normalizedUrl: () => 'http://fixture-' + id, token: 'fixture-' + id })) })
  const select = id => state.applyActiveServer(id, true)
  const issue = (gateway = gateways.at(-1)) => {
    const frame = (type, payload) => gateway.frame('mux', JSON.stringify({ rpcId: 'rpc', payload: {
      sessionId: 'same', type, ...payload } }))
    frame('approval/requested', { approvalId: 'same' })
    frame('question/requested', { questions: [{ id: 'q', question: 'fixture' }] })
  }
  select('A')
  return { state, issue, select, gateways, requests }
}

test('legacy controller refuses stale approval/question cards and ignores old realtime callbacks even after A→B→A', async () => {
  const { state, issue, select, gateways, requests } = legacyFixture()
  issue()
  const approval = state.pendingApprovals[0], question = state.pendingQuestions[0]
  assert(approval && question)
  state.projectionValues.set('same', 'private')
  state.sessions = ['private']
  select('B')
  gateways[0].mode('stale')
  issue(gateways[0])
  assert.equal(state.mode, 'connecting')
  assert.equal(state.sessions.length, 0)
  assert.equal(state.projectionValues.size, 0)
  assert.equal(state.pendingApprovals.length + state.pendingQuestions.length, 0)
  issue()
  assert.equal(await state.approveApproval(approval, true), false)
  assert.equal(await state.answerQuestion(question, []), false)
  assert.equal(requests.length, 0)
  assert.equal(await state.approveApproval(state.pendingApprovals[0], false), false)
  assert.equal(await state.answerQuestion(state.pendingQuestions[0], []), false)
  assert.equal(requests.length, 2)
  assert(requests.every(row => row[0] === 'http://fixture-B'))
  assert.equal(state.pendingApprovals.length + state.pendingQuestions.length, 2, 'negative receipts leave both pending')
  select('A')
  issue()
  assert.equal(await state.approveApproval(approval, true), false)
  assert.equal(await state.answerQuestion(question, []), false)
  state.server.token = 'replaced-in-place'
  assert.equal(await state.approveApproval(state.pendingApprovals[0], true), false)
  assert.equal(requests.length, 2)
})

test('legacy delayed response cannot remove the new card, duplicates are suppressed until completion', async () => {
  const hold = Promise.withResolvers(), calls = []
  const { state, issue, select } = legacyFixture({ respond: (...input) => { calls.push(input); return hold.promise } })
  issue()
  const pending = state.approveApproval(state.pendingApprovals[0], true)
  assert.equal(await state.approveApproval(state.pendingApprovals[0], false), false)
  assert.equal(calls.length, 1)
  select('B')
  issue()
  hold.resolve(true)
  assert.equal(await pending, false)
  assert.equal(state.pendingApprovals.length, 1)
  assert.equal(await state.answerQuestion(state.pendingQuestions[0], []), true)
  assert.equal(state.pendingApprovals.length, 1)
  assert.equal(state.pendingQuestions.length, 0)
})

test('legacy background callbacks and cursor belong to the captured computer and lifecycle', async () => {
  const script = legacy('services/BackgroundService')
  const body = section(script, '  private static current(', '  /**\n   * 把「网关状态')
    + section(script, '  private static async pollKind(', '  private static handleFrame(')
  const { state, select } = legacyFixture()
  const held = Promise.withResolvers(), calls = [], records = []
  const { BackgroundService: poll } = evaluate(['class BackgroundService {', body, '}'], 'BackgroundService', {
    AppState: { instance: state }, GatewayApi: { pollEvents: (...args) => {
      calls.push(args)
      if (calls.length === 1) return held.promise
      return { epoch: 'epoch-b', events: [{ seq: 5, event: { id: 'B' } }] }
    } },
  })
  Object.assign(poll, { generation: 1, running: true, sequences: new Map(), epochs: new Map(), refreshContinuous() {},
    writeFormSnapshot() {}, handleFrame(event) { records.push(event.id) } })
  const pending = poll.pollOnce(1)
  await new Promise(resolve => setImmediate(resolve))
  select('B')
  held.resolve({ epoch: 'epoch-a', events: [{ seq: 99, event: { id: 'A' } }] })
  await pending
  assert.equal(calls.length, 1)
  assert.deepEqual(records, [])
  await poll.pollOnce(1)
  assert.deepEqual(calls.slice(1).map(row => row.slice(2)), [['mux', 0, ''], ['host', 0, '']])
  await poll.pollOnce(1)
  assert.deepEqual(calls.slice(-2).map(row => row.slice(2)), [['mux', 5, 'epoch-b'], ['host', 5, 'epoch-b']])
  assert.deepEqual(records, ['B', 'B'])
})

test('ordinary controllers can read a suspended third party without manager-only conflict choices', () => {
  const data = signed([a, b])
  data.devices[0].role = 'personal'
  const suspended = { id: id(6), name: 'held', role: 'limited', roleSeq: 4, roleVersion: id(17),
    scope: id(56), roleSuspended: true }
  data.devices.push(suspended)
  const view = api.readAccess(data, device)
  assert.deepEqual(view.devices[1], suspended)
  assert.equal(view.manager, false)
  assert(!api.allowedCommand(view, api.roleCommand(view.devices[1], 'manager')))
  data.devices[0].role = 'manager'
  data.devices[1] = { ...suspended, scope: b.computerId, roleSuspended: false }
  const manager = api.readAccess(data, device)
  const move = api.roleCommand(manager.devices[1], 'limited')
  assert(api.allowedCommand(manager, move))
  assert(!api.allowedCommand({ ...manager, host: b.computerId }, move))
})

test('persisted scope and host high-water marks reject stale snapshots before route import and exchange', () => {
  const prior = signed([a, b])
  prior.devices[0].roleSeq = 2
  prior.hosts.forEach(h => { h.seq = 1 })
  let states = [], rows = [a, b]
  const apply = data => {
    const view = api.readAccess(data, device)
    const result = api.reviewRoutes(states, data, view)
    states = JSON.parse(JSON.stringify(result.states))
    rows = merge(rows, result.reply)
    return result.reply
  }
  apply(prior)
  const changed = structuredClone(prior)
  changed.hosts[1].seq++
  changed.hosts[1].urls = ['http://10.0.0.27']
  apply(changed)
  assert.deepEqual(rows[1].addresses, changed.hosts[1].urls)
  const stale = apply(prior)
  assert.deepEqual(rows[1].addresses, changed.hosts[1].urls)
  assert.deepEqual(new api.ExchangeRotation().reserve(api.computers(rows, a.id), stale, [], 0), [])
  const limited = signed([a])
  limited.hosts[0].seq = 1
  limited.devices[0] = { id: device, role: 'limited', scope: a.computerId, roleSeq: 3 }
  apply(limited)
  assert.deepEqual(rows, [a])
  assert.throws(() => apply(changed), /ROLE_CHANGED/)
  const legacy = structuredClone(changed)
  delete legacy.devices[0].roleSeq
  assert.throws(() => apply(legacy), /ROLE_CHANGED/)
  assert.deepEqual(rows, [a])
  changed.devices[0].roleSeq = 4
  apply(changed)
  assert.equal(rows.length, 2)
  const retired = structuredClone(changed)
  retired.hosts.pop()
  retired.retiredHosts = [b.computerId]
  apply(retired)
  assert.deepEqual(rows, [a])
  assert.equal(apply(changed).hosts.length, 1)
  assert.deepEqual(rows, [a])
  assert(!JSON.stringify(states).includes('dt1_'))
  assert.equal(apply({ ...changed, account: id(88) }).hosts.length, 2)
})

test('encrypted relay upgrade retires unpinned automatic TLS endpoints while preserving LAN and the pinned relay', () => {
  const old = 'https://formerly-direct.test'
  const direct = { ...b, addresses: [old], lastAddress: old, fixedAddress: old }
  const next = signed([a, direct])
  next.hosts[1].encrypted = true
  assert.deepEqual(merge([a, direct, relay], next), [a, relay])
  const updated = merge([a, { ...direct, addresses: [old, ...b.addresses] }, relay], next)
  assert.equal(updated[2], relay)
  assert.deepEqual(updated[1].addresses, b.addresses)
  assert.equal(updated[1].fixedAddress, undefined)
  assert.equal(updated[1].lastAddress, b.addresses[0])
})

test('large replies all reach the source, split across sync commands without replaying a role edit', async () => {
  const rows = Array.from({ length: 16 }, (_, i) => host(i + 2))
  const tree = { ...signed([a, ...rows]), blob: 'fixture' }
  const stored = new Map()
  stored.put = stored.set
  stored.flush = async () => {}
  const page = read('components/DeviceHubPage')
  const body = section(page, '  private async exchange(', '  private async manage(')
  const { Hub } = evaluate([service('DeviceHub'), 'class Hub {', body, '}'], 'Hub', {
    preferences: { getPreferences: async () => stored }, ExchangeRotation: api.ExchangeRotation, rotations: new Map(),
  })
  const gateway = { connection: a, deviceRequest: async () => ({}) }
  const hub = Object.assign(new Hub(), { gateway, mounted: true, foreground: true, relayOrigins: [],
    getUIContext: () => ({ getHostContext: () => ({}) }), shown: api.computers([a, ...rows], a.id),
    sendSnapshot: async peer => peer.id.padEnd(50000, 'a') })
  const commands = []
  const { accessRequest } = evaluate([service('DeviceHub'), service('DeviceAccess')], 'accessRequest', {
    signedRequest: async (_challenge, _host, _pin, _pair, input) => { commands.push(input); return tree },
  })
  for (let i = 0; i < 4; i++) {
    const input = i === 0 ? { action: 'setRole', id: id(91), role: 'personal' } : { action: 'sync' }
    await accessRequest(gateway, input, (_ids, blob, packet) => hub.exchange(packet, blob))
  }
  assert.equal(commands.filter(c => c.action === 'setRole').length, 1)
  const batches = commands.filter(c => c.blobs)
  assert(batches.every(c => c.action === 'sync' && JSON.stringify(c).length < 181000))
  assert.deepEqual(batches.flatMap(c => c.blobs.map(p => p.slice(0, 32))), rows.map(h => h.computerId))
  assert.deepEqual(api.exchangeBatches(['a'.repeat(184000), 'x']).map(row => row.length), [1, 1])
})
