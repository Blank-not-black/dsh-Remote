'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const source = file => fs.readFileSync(path.join(__dirname, '..', 'public', file + '.js'), 'utf8')
const app = source('app')
function section(first, last) {
  const start = app.indexOf(first), end = app.indexOf(last, start)
  assert.ok(start >= 0 && end > start, first)
  return app.slice(start, end)
}

const account = 'f'.repeat(32), device = 'c'.repeat(32)
const a = 'a'.repeat(32), b = 'bbbbbb' + '1'.repeat(26)
const ta = 'dt1_' + device + '.' + 'a'.repeat(43), tb = 'dt1_' + device + '.' + 'b'.repeat(43)
const group = 'PC bbbbbb', split = 'DESKTOP-TEST123'
function oldBook() {
  const servers = Array.from({ length: 29 }, (_, i) => {
    const other = i >= 25 && i < 28
    return {
      id: 's' + i, group: other ? group : i === 28 ? split : '默认',
      url: i === 28 ? 'http://172.28.96.1:8787' : 'http://10.0.0.' + (i + 1) + ':8787',
      token: other ? tb : ta, note: i === 1 ? '用户备注' : '',
      computer: other ? 'laptop' : split, computerAuto: true,
      pairing: { id: other ? b : a, source: i === 28 || i === 2 ? 'manual' : 'qr', excluded: [] },
      ...(i === 28 ? { treeOwner: account, treeHost: a } : {})
    }
  })
  const relay = servers[27]
  relay.url = relay.cacheRelayOrigin = 'https://relay.example.test'
  relay.cacheRelayPin = '3'.repeat(64)
  relay.pairing.source = 'relay'
  return {
    groups: ['默认', group, split], activeGroup: group,
    groupActive: { 默认: 's0', [group]: 's25', [split]: 's28' },
    autoSelect: { 默认: true, [group]: true, [split]: true },
    hostNumbers: { [a]: 1, [b]: 2 }, servers,
    treeRouteState: [[account, device, a, 4], [account, device, '', 1, '']]
  }
}
function snapshot() {
  return {
    account, device, host: b, devices: [{ id: device, role: 'manager', roleSeq: 2 }],
    hosts: [
      { id: a, name: split, autoName: true, token: ta, seq: 6, urls: ['http://10.0.0.1:8787'] },
      { id: b, name: 'laptop', autoName: true, seq: 5, urls: ['http://10.0.0.26:8787'] }
    ]
  }
}
function client(storage = new Map([['servers-v2', JSON.stringify(oldBook())], ['token', tb]])) {
  const notices = [], probes = [], reminders = []
  const state = { server: '', token: storage.get('token'), serverLatency: {} }
  const ctx = vm.createContext({
    state, URL, URLSearchParams, TextEncoder, TextDecoder, Headers, clearTimeout, setTimeout,
    crypto: require('node:crypto').webcrypto, atob, btoa, document: { addEventListener() {} }, $: () => ({}),
    LS: { get: (k, d) => storage.get(k) ?? d, set: (k, v) => storage.set(k, v) },
    I18N: { lang: 'zh' }, CAP: { isNativePlatform: () => true },
    NativeBackground: { savePeakReminderConfig: raw => reminders.push(JSON.parse(raw)) },
    toast: message => notices.push(message), t: k => k,
    hostDescribeFailures: 0, hostDescribeRetryTimer: null, pairedGuard: { invalidate() {} },
    pendingMove: () => false, resetFsForServer() {}, renderServers() {}, syncBgConfig() {},
    schedulePairedRefresh() {}, openStreams() {}, refreshAll() {}, refreshHostDescription() {},
    maybeWarnVersionMismatch() {}, captureConnection() {
      const { server, token } = state
      return { server, token, valid: () => server === state.server && token === state.token }
    },
    pingServer: async url => { probes.push(url); return 1 }
  })
  ctx.window = ctx
  for (const file of ['session-cache', 'network', 'device-hub', 'account-tree']) vm.runInContext(source(file), ctx)
  vm.runInContext([
    section('function newServerId()', 'async function pingServer('),
    section('async function selectFastestServer(', 'function serverTitle('),
    section('function applyPairUrl(', 'let jsqrLoading'),
    section('function disableE2eeState()', 'function initToken()'),
    section('function importPersonalTree(', 'async function selectPersonalHost(')
  ].join('\n'), ctx)
  ctx.loadServers()
  const names = () => Array.from(ctx.DshDeviceHub.hosts(state, id => id), h => [h.name, h.active])
  const rename = (id, name) => ctx.DshDeviceHub.setHostAlias(state, id, name, ctx.saveServers)
  return { ctx, state, storage, notices, probes, reminders, names, rename }
}

test('rc.16 book survives first sync, local rename, another sync and restart with the second host selected', () => {
  const { ctx, state, names, rename, storage } = client()
  assert.deepEqual(names(), [['主机1', false], ['主机2', true]])
  assert.deepEqual(Array.from(state.groups, name => ctx.groupServers(name).length), [25, 3, 1])
  assert.ok(rename(a, '家里台式机'))
  assert.ok(rename(b, '工作笔记本'))
  const tree = snapshot()
  ctx.importPersonalTree(tree)
  assert.deepEqual(Array.from(state.groups, name => ctx.groupServers(name).length), [25, 3])
  const saved = storage.get('servers-v2')
  ctx.importPersonalTree(tree)
  assert.equal(storage.get('servers-v2'), saved)
  const reopened = client(storage)
  assert.deepEqual(reopened.names(), [['家里台式机', false], ['工作笔记本', true]])
  assert.equal(reopened.state.token, tb)
  assert.equal(reopened.ctx.currentServerEntry().id, 's25')
  assert.equal(reopened.state.servers[1].note, '用户备注')
  assert.equal(reopened.state.servers[2].pairing.source, 'manual')
  assert.equal(reopened.state.servers[27].cacheRelayPin, '3'.repeat(64))
  assert.equal(reopened.state.servers[27].cacheRelayOrigin, 'https://relay.example.test')
  assert.ok(reopened.rename(b, ''))
  assert.deepEqual(client(storage).names(), [['家里台式机', false], ['主机2', true]])
})

test('a stale window cannot clobber the address book, report success or show an unsaved name', () => {
  const first = client(), other = client(first.storage)
  assert.ok(first.rename(a, '客厅'))
  assert.equal(other.rename(b, '公司'), false)
  assert.deepEqual(other.names(), [['主机1', false], ['主机2', true]])
  assert.match(other.notices[0], /其他窗口/)
  assert.deepEqual(client(first.storage).names(), [['客厅', false], ['主机2', true]])
})

test('retiring the selected imported route must stay disconnected through reload and periodic selection', async () => {
  const book = oldBook()
  const stale = book.servers[28]
  stale.url = 'https://old-relay.example.test'
  stale.pairing.source = 'relay'
  stale.group = '默认'
  book.groupActive['默认'] = stale.id
  book.activeGroup = '默认'
  const { ctx, state, storage, reminders } = client(new Map([['servers-v2', JSON.stringify(book)], ['token', ta]]))
  const tree = snapshot()
  tree.host = a
  tree.hosts[0].encrypted = true
  delete tree.hosts[0].token
  tree.hosts[1].token = tb
  ctx.importPersonalTree(tree)
  assert.equal(state.server, '')
  assert.equal(state.token, '')
  assert.deepEqual(reminders, [{ enabled: false }])
  assert.equal(JSON.parse(storage.get('servers-v2')).disconnected, true)
  const reopened = client(storage)
  assert.equal(reopened.state.token, '')
  assert.equal(reopened.state.server, '')
  await reopened.ctx.selectFastestServer({ silent: true })
  assert.deepEqual(reopened.probes, [])
  assert.equal(reopened.state.token, '')
  assert.equal(reopened.state.server, '')
})

test('removing encrypted routes at startup cannot jump to the first unrelated computer', () => {
  const book = oldBook()
  book.groupActive[group] = 's27'
  const { ctx, storage, state, reminders } = client(new Map([['servers-v2', JSON.stringify(book)], ['token', tb]]))
  ctx.disableE2eeState()
  assert.equal(state.servers.some(s => s.id === 's27'), false)
  assert.equal(state.servers[0].token, ta)
  assert.deepEqual([state.server, state.token], ['', ''])
  assert.equal(state.groupActive[group], '')
  assert.deepEqual(reminders, [{ enabled: false }])
  assert.deepEqual(client(storage).names(), [['主机1', false], ['主机2', false]])
})

test('a missing saved selection may recover a unique computer and grant, never a mixed group', () => {
  for (const change of ['none', 'host', 'credential', 'unverified']) {
    const book = oldBook()
    book.groupActive[group] = 'removed'
    const route = book.servers[26]
    if (change === 'host') route.pairing.id = a
    if (change === 'credential') route.token = ta
    if (change === 'unverified') delete route.pairing
    const { state } = client(new Map([['servers-v2', JSON.stringify(book)], ['token', tb]]))
    assert.equal(state.server, change === 'none' ? book.servers[25].url : '', change)
    assert.equal(state.token, change === 'none' ? tb : '', change)
  }
})

test('two plugin QR codes, signed join, repeated pairing and restart leave two computers with their own names', async t => {
  const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const decode = require('./fixtures/decode-qr.cjs')
  const { ctx, state, storage, rename } = client(new Map([['token', '']]))
  const { personalCode, signed } = ctx.DshAccountTree
  const controller = await ctx.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])

  async function createComputer(ip) {
    const card = address => [{ family: 'IPv4', address, internal: false, netmask: '255.255.255.0' }]
    const stack = await createRealisticStack({
      token: 'fixture-multihost-' + ip,
      gatewayNodeArgs: ['--require', path.join(__dirname, 'fixtures', 'lan-loopback.cjs')],
      gatewayEnvironment: () => ({
        HOST: '0.0.0.0', DSH_REMOTE_REDISCOVERY: '0', DSH_REMOTE_ADVERTISE_HOSTS: '',
        DSH_TEST_LAN_INTERFACES: JSON.stringify({ 'vEthernet (Default Switch)': card('172.28.96.1'), 'Wi-Fi': card(ip) })
      })
    })
    t.after(() => stack.stop())
    const base = 'http://' + ip + ':' + new URL(stack.base).port
    // Only the QR and address book see the simulated LAN. All traffic goes to the fixture's loopback socket.
    const send = async (route, method, body, token) => {
      const headers = { 'content-type': 'application/json' }
      if (token) headers.authorization = 'Bearer ' + token
      if (token === stack.token) headers['x-dsh-remote-client'] = 'admin'
      const res = await fetch(stack.base + route, { method, headers, body: method === 'POST' ? body : undefined, redirect: 'error' })
      const json = await res.json()
      assert.equal(res.status, 200, route + ' ' + (json.error || ''))
      return { json, status: res.status }
    }
    const proxyGateway = (route, method, body) => send(route, method || 'GET', body, stack.token)
    const plugin = createPhoneSettings({ proxyGateway })
    const admin = async input => (await proxyGateway('/admin/api/tree', 'POST', JSON.stringify(input))).json
    let token, host
    const control = input => signed(async payload =>
      (await send('/admin/api/tree', 'POST', JSON.stringify(payload), token)).json, controller, input, { host })
    async function pair(manager) {
      const qr = await plugin({ action: 'pair', personal: true, dedicated: false }, { local: true })
      const code = personalCode(decode(qr.matrix).href)
      assert.deepEqual(Array.from(code.bases), [base])
      host = code.host
      const scan = response => signed(async payload =>
        (await send('/device-tree/pair', 'POST', JSON.stringify({ pairId: code.pairId, ...payload }))).json,
        controller, { action: 'pair', ticket: code.ticket, name: 'Phone', join: !!manager, response }, code)
      const pending = await scan()
      assert.equal(pending.status, 'waiting')
      await admin({ action: 'decidePair', id: code.pairId, device: pending.device })
      let result = await scan()
      if (manager) {
        assert.equal(result.status, 'joining')
        const approved = await manager.control({ action: 'approveHost', request: result.request })
        result = await scan(approved.response)
      }
      token = result.token
      assert.ok(token?.startsWith('dt1_'))
      const link = new URLSearchParams({ hostId: host, token, server: base })
      assert.ok(ctx.applyPairUrl('dshremote://pair?' + link,
        { personal: true, computer: result.computer, computerAuto: result.computerAuto }))
      ctx.importPersonalTree(await control({ action: 'sync' }))
      return host
    }
    return { pair, control }
  }
  const desk = await createComputer('10.1.2.3'), book = await createComputer('10.1.2.4')
  const home = await desk.pair()
  assert.ok(rename(home, '书房'))
  const office = await book.pair(desk)
  assert.notEqual(home, office)
  assert.ok(rename(office, '公司'))
  assert.equal(state.groups.length, 2)
  assert.equal(state.servers.length, 2)
  const latest = await book.control({ action: 'sync' })
  assert.equal(latest.hosts.length, 2)
  await desk.control({ action: 'sync', blobs: [latest.blob] })
  const groups = Array.from(state.groups)
  for (const computer of [book, desk, book]) {
    const id = await computer.pair()
    assert.equal(state.servers.length, 2)
    assert.deepEqual(Array.from(state.groups), groups)
    assert.equal(ctx.currentServerEntry().pairing.id, id)
    assert.ok(state.servers.every(s => !s.url.includes('172.28.96.1')))
  }
  const reopened = client(storage)
  assert.deepEqual(reopened.names(), [['书房', false], ['公司', true]])
  assert.equal(reopened.ctx.currentServerEntry().pairing.id, office)
})
