'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const read = file => fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets', file + '.ets'), 'utf8')
const index = read('pages/Index'), hub = read('services/DeviceHub'), routes = read('services/DeviceRoutes')
const strip = s => stripTypeScriptTypes(s.replace(/^import .+$/gm, '').replace(/\bexport /g, ''))
const slice = (source, from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start + 1)
  assert(start >= 0 && end > start, from)
  return source.slice(start, end)
}
const shared = strip(hub + '\n' + routes)
const { importRoutes, fastest, probeBatch, computers, routeOrder, matchingProfiles, sessionPreviews } =
  Function(shared + ';return {importRoutes,fastest,probeBatch,computers,routeOrder,matchingProfiles,sessionPreviews}')()
const id = n => n.toString(16).padStart(32, '0')
const device = id(9), account = id(10)
const token = n => 'dt1_' + device + '.' + String(n).repeat(43)
const make = n => ({ id: 'p' + n, computerId: id(n), addresses: ['http://192.168.1.' + n], token: token(n) })
const a = make(1), b = make(2), old = { ...b, id: 'old', token: 'legacy' }
const relay = { ...b, id: 'relay', relayPairing: 'isolated', addresses: ['https://gateway.example'] }

test('inactive PCs prefer a personal grant and fallback only within that grant', () => {
  assert.equal(computers([a, old, b], a.id)[1].selected.id, b.id)
  assert.equal(computers([a, old, b], old.id)[0].selected.id, old.id)
  assert.deepEqual(matchingProfiles(relay, [a, relay, old, b]), [b, relay])
  assert.deepEqual(matchingProfiles(old, [a, relay, old, b]), [old])
  const manual = { ...b, addresses: [...b.addresses, 'http://10.1.1.2'], fixedAddress: 'http://10.1.1.2' }
  assert.deepEqual(matchingProfiles(manual, [manual, relay]), [manual])
  assert.deepEqual(routeOrder(manual), [manual.fixedAddress])
  assert.deepEqual(routeOrder({ ...relay, localName: 'desk.local' }), relay.addresses)
  assert.deepEqual(probeBatch([...relay.addresses, ...manual.addresses], true), manual.addresses)
})

test('only a signed tree can supply routes to the same controller, manual entries survive a scope reduction', () => {
  const view = { device, devices: [{ id: device, role: 'personal' }] }
  const target = { id: b.computerId, token: b.token, name: 'Office', urls: [...b.addresses, 'http://8.8.8.8',
    'http://192.168.1.5@public.example', 'https://encrypted.example', 'https://remote.example'] }
  const tree = { device, account, host: a.computerId, hosts: [{ id: a.computerId }, target] }
  const merge = (rows, data = tree, roles = view) => importRoutes(rows, 'p1', data, roles, new Set(['https://encrypted.example']), () => 'import')
  const rows = merge([a, old])
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[2].addresses, [...b.addresses, 'https://remote.example'])
  assert.equal(rows[2].importedFrom, account)
  assert.equal(merge(rows), rows)
  assert.deepEqual(merge(rows, tree, { device, devices: [{ id: device, role: 'limited' }] }), [a, old])
  assert.equal(merge(rows, { ...tree, hosts: [tree.hosts[0]] }), rows)
  assert.deepEqual(merge(rows, { ...tree, hosts: [tree.hosts[0]], retiredHosts: [b.computerId] }), [a, old])
  assert.deepEqual(merge([a, b]), [a, b])
  assert.deepEqual(merge([a], { ...tree, hosts: [tree.hosts[0], { ...target, token: token(2).replace(device, id(11)) }] }), [a])
  assert.deepEqual(merge([a], { ...tree, hosts: [tree.hosts[0], { ...target, encrypted: true }] })[1].addresses, b.addresses)
  assert.deepEqual(merge([a], { ...tree, host: id(22) }), [a])
  assert.deepEqual(merge([a], { ...tree, device: id(22) }), [a])
})

test('signed name changes preserve manual aliases, routes and other grants', () => {
  const current = { ...a, computerName: 'Old', note: 'Private alias', fixedAddress: a.addresses[0] }
  const changed = { ...b, computerName: 'First', opened: [{ id: 'test', at: 10 }] }
  const other = { ...b, id: 'other', computerName: 'Separate', token: token(4) }
  const rows = [current, changed, other, relay]
  const view = { device, devices: [{ id: device, role: 'manager' }] }
  const tree = { device, account, host: a.computerId, hosts: [{ id: a.computerId, name: 'New' },
    { id: b.computerId, token: b.token, name: 'Office', autoName: false }] }
  const apply = list => importRoutes(list, current.id, tree, view, new Set(), () => assert.fail())
  const next = apply(rows)
  assert.equal(current.computerName, 'Old')
  assert.equal(next[0].computerName, 'New')
  assert.equal(next[0].fixedAddress, current.fixedAddress)
  assert.equal(computers(next, current.id)[0].name, 'Private alias')
  assert.equal(next[1].computerName, 'Office')
  assert.deepEqual(next[1].opened, changed.opened)
  assert.equal(next[2], other)
  assert.equal(next[3].relayPairing, relay.relayPairing)
  assert.equal(next[3].computerName, 'Office')
  assert.equal(apply(next), next)
})

test('the first verified route wins, the other probes are closed and a pin prevents fallback', async () => {
  let released = 0
  const batch = ['one', 'two', 'three'].map(address => ({ address, gateway: { address, close() { released++ } } }))
  const defer = Promise.withResolvers()
  const winner = await fastest(batch, async reader => {
    if (reader.address === 'one') throw Error('offline')
    if (reader.address === 'two') await defer.promise
  })
  assert.equal(winner.address, 'three')
  assert.equal(released, 2)
  defer.resolve()
  await assert.rejects(fastest(batch, async () => { throw Error('offline') }), /offline/)
  assert.equal(released, 5)
})

test('pending, running and pinned sessions are not hidden behind the former eight-line preview limit', () => {
  const input = Array.from({ length: 15 }, (_, i) => ({ sessionId: 'r' + i }))
  const ids = input.slice(0, 9).map(s => s.sessionId)
  input[9].running = true
  input[11].origin = 'subagent'
  input[12].parentSessionId = 'r0'
  const result = sessionPreviews('p2', input, ['r13'], ['r10'], ids, [{ id: 'r14', at: 9 }])
  assert.equal(result.length, 12)
  assert.deepEqual(result.slice(0,9).map(r => r.id), ids)
  assert.deepEqual(result.slice(9).map(r => r.status), ['运行中','置顶','最近打开'])
})

class GatewayError extends Error {}
function switching(behavior) {
  const closed = []
  class Gateway {
    constructor(conn) { this.connection = conn }
    close() { closed.push(this.connection.address) }
    async check() { return behavior('check', this.connection) }
    async sessions() { return behavior('sessions', this.connection) }
  }
  const source = slice(index, '  private cancelChecks():', '  private saveHosts(')
  const Client = Function('Gateway', 'GatewayError', 'diagnosticTask', 'connectionOrigin',
    shared + '\n' + strip('class Client {\n' + source + '\n}') + ';return Client')(Gateway, GatewayError, async (_, f) => f(), x => x)
  const original = new Gateway({ address: 'original', token: a.token })
  const client = Object.assign(new Client(), { profiles: [a,b], connected: true, activeHostId: a.id, connecting: false,
    gateway: original, connectionGeneration: 5, switchRevision: 0, pairingRevision: 0, relayOrigins: new Set(),
    checkingRoutes: new Set(), sessions: [{ sessionId: 'old' }], sessionDrafts: new Map([['old','draft']]), visible: true,
    currentPolicy() { return {} }, switchHint(msg) { this.errorText = msg },
    stopLanSearch(){}, closeSidebar(){}, openSession(s) { this.opened = s.sessionId } })
  return { client, original, closed }
}

test('offline target and rejected session listing both leave the previous connection, list and drafts intact', async () => {
  for (const fail of ['check','sessions']) {
    const {client, original, closed} = switching(stage => { if (stage === fail) throw new GatewayError('offline') })
    await client.openComputer('p2','same')
    assert.equal(client.gateway, original)
    assert(client.connected && !client.connecting)
    assert.equal(client.sessions[0].sessionId,'old')
    assert.equal(client.sessionDrafts.get('old'),'draft')
    assert.deepEqual(closed, b.addresses)
    assert.match(client.errorText,/保留原连接/)
  }
})

test('when a newer UI action cancels the switch, a late read cannot replace the original gateway', async () => {
  const gate = Promise.withResolvers()
  const {client, original, closed} = switching(async stage => { if (stage === 'check') await gate.promise })
  const pending = client.openComputer('p2','late')
  client.cancelChecks()
  gate.resolve()
  await pending
  assert.equal(client.gateway, original)
  assert(!closed.includes('original'))
  assert(!client.connecting)
})

test('a fresh preview opens only after an active-host refresh and rejects subagent placeholders', async () => {
  const { client } = switching(() => assert.fail('must reuse the active connection'))
  client.refreshSessions = async () => { client.sessions = [{ sessionId:'fresh' }, { sessionId:'child', origin:'subagent' }]; return true }
  await client.openComputer('p1','fresh')
  assert.equal(client.opened,'fresh')
  await client.openComputer('p1','child')
  assert.equal(client.opened,'fresh')
})

test('workspace folder creation validates names and does not retry conflicts or an unknown outcome', async () => {
  const method = slice(read('services/Gateway'), '  async createDirectory(', '  async filePreview(')
  const Api = Function('GatewayError','http', strip('class Api {' + method + '}') + ';return Api')(GatewayError,{RequestMethod:{POST:'POST'}})
  const api = new Api()
  let calls = 0
  api.request = async (route,method) => {
    calls++
    assert.equal(route, '/fs/mkdir?path=%2Ftest&name=x%20%26%20y')
    assert.equal(method, 'POST')
    return {ok:true,name:'x & y',path:'/test/x & y'}
  }
  for (const name of ['','..','a/b','..\\file']) await assert.rejects(api.createDirectory('/test',name))
  assert.equal(calls,0)
  assert.equal(await api.createDirectory('/test','x & y'),'/test/x & y')
  api.request = async () => { calls++; throw Object.assign(new GatewayError('conflict'),{status:409}) }
  await assert.rejects(api.createDirectory('/test','same'), /同名/)
  api.request = async () => { calls++; throw Error('timeout') }
  await assert.rejects(api.createDirectory('/test','x'), /timeout/)
  assert.equal(calls,3)
})

test('manual language wins over locale and slow restore, unknown UI text is preserved', async () => {
  const state = new Map(), written = []
  const store = { get: async () => 'en', put: async (_, choice) => written.push(choice), flush: async () => {} }
  const { restoreLanguage, saveLanguage, resolveLanguage, uiLabel } = Function('AppStorage', 'i18n', 'preferences',
    strip(read('services/UiLabels') + '\n' + read('services/UiLanguage')) +
    ';return {restoreLanguage,saveLanguage,resolveLanguage,uiLabel}')(
      { setOrCreate: (key, value) => state.set(key, value) }, { System: { getSystemLanguage: () => 'en-GB' } },
      { getPreferences: async () => store })
  await Promise.all([restoreLanguage({}), saveLanguage({}, 'zh')])
  assert.equal(state.get('remoteUiLanguage'), 'zh')
  await Promise.all([saveLanguage({}, 'en'), saveLanguage({}, 'system')])
  assert.deepEqual(written, ['zh', 'en', 'system'])
  assert.equal(state.get('remoteUiLanguage'), 'en')
  assert.equal(resolveLanguage('system', 'zh-CN'), 'zh')
  assert.equal(resolveLanguage('en', 'zh-CN'), 'en')
  assert.equal(uiLabel('会话', 'en'), 'Chats')
  assert.equal(uiLabel('my-project', 'en'), 'my-project')
})
