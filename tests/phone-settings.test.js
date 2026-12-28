'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const jsQR = require('../public/jsqr.min.js')
const state = {
  ok: true, hostname: 'Desk-Test', host: '0.0.0.0', port: 8787, token: 'test-gateway-token',
  lanIPs: ['169.254.1.8', '10.0.0.5', '127.0.0.1', '192.168.5.6', '10.0.0.5'], pairingHostId: 'c'.repeat(32),
  devices: [
    { id: 'phone', clientId: 'same', kind: 'app', ip: '10.0.0.6', requests: 2, online: true, ua: 'private ua' },
    { id: 'other', clientId: 'same', kind: 'app', ip: '10.0.0.7', requests: 2 },
    { id: 'invalid', kind: 'app', requests: 1, authFailures: 1 },
    { id: 'admin', kind: 'admin', requests: 2 },
  ],
  deviceKeys: { enabled: false, entries: [{ id: 'key', token: 'test-device-token', note: '手机' }] },
}
function decode(matrix) {
  const scale = 5, width = (matrix.length + 8) * scale
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255)
  for (let y = 0; y < matrix.length * scale; ++y) for (let x = 0; x < matrix.length * scale; ++x) {
    if (matrix[Math.floor(y / scale)][Math.floor(x / scale)] !== '1') continue
    const pixel = ((y + 4 * scale) * width + x + 4 * scale) * 4
    rgba.fill(0, pixel, pixel + 3)
  }
  return new URL(jsQR(rgba, width, width).data)
}
test('manual order uses local owner only and returns just the confirmed session and workspace ids', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const service = createPhoneSettings({ proxyGateway: async (url, method) => {
    assert.equal(url, '/admin/api/session-creations')
    assert.equal(method, 'GET')
    return {status: 200, json: {ok: true, sessions: [{sessionId: 'a',workspaceId: 'w',title: 'private'}, {}]}}
  } })
  const input = {action: 'sessionCreations'}
  await assert.rejects(service(input), {status: 403})
  assert.deepEqual(await service(input, {local: true}), {sessions: [{sessionId: 'a',workspaceId: 'w'}]})
})
test('native owner controls are local, scoped and omit wallet, host secrets and replication packets', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const calls = []
  const sample = { configured: true, account: 'user', host: 'one', cloud: true,
    roster: { computers: 1, controllers: 2, ignored: 'private' },
    blob: 'private', wallet: 'private', devices: [{ id: 'device', name: 'phone', pub: 'private' }],
    hosts: [{ id: 'one', name: 'studio', urls: [], token: 'private' }],
    billing: { known: true, available: 2, hosts: [{ id: 'one', capacity: 3, key: 'private' }], orders: [] } }
  const service = createPhoneSettings({ proxyGateway: async (url, method, body) => {
    assert.equal(url, '/admin/api/tree')
    assert.equal(method, 'POST')
    const q = JSON.parse(body)
    calls.push(q)
    return { status: 200, json: q.action === 'invite' ? { code: '123456789098', secret: 'private' } : sample }
  } })
  const call = (operation, args = {}, local = true) => service({ action: 'ownerTree', operation, ...args }, { local })
  for (const op of ['sync', 'invite', 'backup', 'buy', 'cloud', 'revoke', 'exportKit', 'restoreKit', 'prepareMove', 'reviewMove', 'finishMove'])
    await assert.rejects(call(op, { confirm: true }, false), { status: 403 })
  for (const op of ['signed', 'challenge', 'claim', 'toString', 'unknown'])
    await assert.rejects(call(op), { code: 'INVALID_ACTION' })
  await assert.rejects(call('invite'), { code: 'CONFIRM_REQUIRED' })
  await assert.rejects(call('buy', { confirm: true, need: 1, targets: [{ id: 'one', count: 4 }] }), { code: 'INVALID_TARGET' })
  assert.equal(calls.length, 0)
  const state = await call('sync', { blobs: ['private'] })
  assert.equal(state.tree.devices[0].name, 'phone')
  assert.deepEqual(state.tree.roster, { computers: 1, controllers: 2, soleComputer: true, soleController: false })
  assert.doesNotMatch(JSON.stringify(state), /private/)
  assert.deepEqual(calls[0], { action: 'sync' })
  assert.deepEqual(await call('invite', { confirm: true }), { result: '123456789098' })
  await call('buy', { confirm: true, need: 1, targets: [{ id: 'one', count: 3, extra: 1 }] })
  assert.deepEqual(calls.at(-1), { action: 'buy', targets: [{ id: 'one', count: 3 }], need: 1 })
  sample.billing.waiting = { url: 'https://ifdian.net.invalid/order/create?bad' }
  await assert.rejects(call('sync'), { code: 'INVALID_TREE' })
})

test('the owner settings proxy only forwards reviewed rename fields and checks default-role intent', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const calls = []
  const service = createPhoneSettings({ proxyGateway: async (url,method,body) => {
    const input=JSON.parse(body)
    calls.push(input)
    return {status:200,json:input.action==='decidePair'?{id:'qr',device:'d',role:'manager',status:'approved'}:
      {configured:true,canRename:true,name:'家中',account:'home',host:'h',hosts:[{id:'h',name:'电脑',autoName:false}],devices:[],billing:{}}}
  }})
  const rename={action:'ownerTree',operation:'rename',name:'电脑',target:'host',id:'h',account:'home'}
  await assert.rejects(service(rename,{local:true}),{code:'CONFIRM_REQUIRED'})
  await assert.rejects(service({...rename,confirm:true},{local:false}),{status:403})
  const result=await service({...rename,confirm:true,role:'manager',token:'private'},{local:true})
  assert.deepEqual(calls,[{action:'rename',name:'电脑',target:'host',id:'h',account:'home'}])
  const upgrade={action:'ownerTree',operation:'decideRelayUpgrade',id:'pending',decision:'approve'}
  await assert.rejects(service(upgrade,{local:true}),{code:'CONFIRM_REQUIRED'})
  await assert.rejects(service({...upgrade,confirm:true},{local:false}),{status:403})
  await service({...upgrade,confirm:true,device:'ignored',role:'ignored'},{local:true})
  assert.deepEqual(calls.at(-1),{action:'decideRelayUpgrade',id:'pending',decision:'approve'})
  assert.equal(result.tree.name,'家中')
  assert.equal(result.tree.canRename,true)
  assert.equal(result.tree.hosts[0].autoName,false)
  const approval={action:'ownerTree',operation:'decidePair',id:'qr',device:'d',role:'manager',confirm:true}
  await service({...approval,defaultRole:'manager'},{local:true})
  assert.equal(calls.at(-1).defaultRole,'manager')
  await service(approval,{local:true})
  assert.equal(Object.hasOwn(calls.at(-1),'defaultRole'),false)
})

test('full access records are explicit, local and protect the admin connection', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const service = createPhoneSettings({ proxyGateway: async path => {
    assert.equal(path, '/admin/api/state')
    return { status: 200, json: state }
  } })
  await assert.rejects(service({ action: 'accessLog' }), { code: 'FORBIDDEN' })
  const { entries } = await service({ action: 'accessLog' }, { local: true })
  assert.equal(entries.length, state.devices.length)
  assert.doesNotMatch(JSON.stringify(entries), /test-device-token|test-gateway-token/)
  await assert.rejects(service({ action: 'kickAccess', id: 'admin', confirm: true }, { local: true }), { code: 'FORBIDDEN' })
  await assert.rejects(service({ action: 'kickAccess', id: 'phone' }, { local: true }), { code: 'CONFIRM_REQUIRED' })
})
async function settings() {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const source = structuredClone(state), calls = []
  const service = createPhoneSettings({
    sponsor: { summary: () => null },
    proxyGateway: async (url, method, body) => {
      calls.push([url, method, body])
      if (url === '/admin/api/state') return { status: 200, json: source }
      if (url.endsWith('/create')) return { status: 201, json: { entry: { id: 'new-device', token: 'new-token' } } }
      return { status: 200, json: { supported: true, configured: true, expiresAt: 111, fingerprint: 'private' } }
    },
  })
  return { service, source, calls }
}
test('Cloudflare QR contains only the temporary HTTPS origin and ephemeral credential', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const token = 'a'.repeat(43), url = 'https://test-only.trycloudflare.com'
  const service = createPhoneSettings({ gatewayRunning: async () => ({ running: true }),
    proxyGateway: async () => ({ status: 200, json: { url, token } }) })
  for (const action of ['quickStart', 'quickStop', 'quickPair']) await assert.rejects(service({ action }), { code: 'FORBIDDEN' })
  await assert.rejects(service({ action: 'quickStart' }, { local: true }), { code: 'CONFIRM_REQUIRED' })
  const result = await service({ action: 'quickPair' }, { local: true })
  assert.equal(result.token, undefined)
  const link = decode(result.matrix)
  assert.equal(link.protocol, 'dshremote:')
  assert.deepEqual(link.searchParams.getAll('server'), [url])
  assert.equal(link.searchParams.get('token'), token)
  assert.deepEqual([...link.searchParams.keys()].sort(), ['server', 'token'])
})
test('phone summary returns one recent authenticated phone without credentials or QR instructions', async () => {
  const { service, source } = await settings()
  const view = await service({ action: 'summary' })
  assert.deepEqual(view.ips, ['10.0.0.5', '192.168.5.6', '169.254.1.8'])
  assert.equal(view.devices.length, 1)
  assert.equal(view.devices[0].ip, '10.0.0.6')
  assert.equal(view.relay.expiresAt, 111)
  assert.doesNotMatch(JSON.stringify(view), /token|private|matrix|pairingHostId/)
  source.lanIPs = ['172.20.0.10']
  assert.deepEqual((await service({ action: 'summary' })).ips, source.lanIPs)
  await assert.rejects(service({ action: 'disconnect', id: 'admin' }), { code: 'DEVICE_NOT_FOUND' })
})
test('settings distinguish authenticated app, phone web and desktop web on one IP, preserving notes over product models', async () => {
  const { service, source, calls } = await settings()
  const phone = source.devices[0]
  Object.assign(phone, { model: 'Xiaomi 23127PN0CC', credentialId: 'key' })
  source.deviceKeys.entries[0].note = '新手机'
  source.devices.push(...['Android Mobile', 'Windows NT'].map((ua, i) => ({
    id: 'web' + i, clientId: 'web' + i, ip: phone.ip, kind: 'web', ua, requests: 1,
  })), { id: 'static', kind: 'browser', ip: phone.ip, ua: 'Android', requests: 1 })
  const summary = () => service({ action: 'summary' })
  const view = await summary()
  assert.deepEqual(view.devices.map(d => d.kind), ['app', 'mobileWeb', 'desktopWeb'])
  assert.equal(view.devices[0].name, phone.model)
  source.deviceKeys.entries[0].note = '办公手机'
  assert.equal((await summary()).devices[0].name, '办公手机')
  phone.note = '私人手机'
  assert.equal((await summary()).devices[0].name, '私人手机')
  await service({ action: 'rename', id: 'phone', name: '一号机' })
  assert.deepEqual(JSON.parse(calls.at(-1)[2]), { id: 'phone', ip: phone.ip, name: '一号机' })
})
test('a new route retains the app model, older background clients expose just the model and never borrow it by IP', async () => {
  const { service, source } = await settings()
  const [recent, older] = source.devices
  recent.ua = 'Dalvik/2.1.0 (Linux; U; Android 16; 23127PN0CC Build/hidden)'
  older.model = 'Xiaomi 23127PN0CC'
  source.devices.push({ ...recent, id: 'background', clientId: 'other', ua: 'Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/hidden)' },
    { ...recent, id: 'unknown', clientId: 'third', ua: 'Linux; Android 10; K' })
  const view = await service({ action: 'summary' })
  assert.deepEqual(view.devices.map(d => d.name), ['Xiaomi 23127PN0CC', 'Pixel 8', 'Android 设备'])
  assert.equal(view.devices[0].ip, recent.ip)
  assert.doesNotMatch(JSON.stringify(view), /Dalvik|hidden|Build\//)
})
test('settings can send feedback without a relay application, restrict fields and surface uncertain delivery', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  let response = { status: 200, json: { ok: true } }, payload
  const service = createPhoneSettings({ pluginVersion: '1.1.0', sponsor: { summary: () => null },
    proxyGateway: async (url, method, body) => {
      assert.equal(url, '/admin/api/feedback')
      assert.equal(method, 'POST')
      payload = JSON.parse(body)
      return response
    } })
  const input = { action: 'feedback', message: ' 问题 ', contact: ' 123 ', includeDiagnostics: true, token: 'never' }
  await service(input)
  assert.deepEqual(payload, { type: 'other', message: '问题', contact: '123', appVersion: '1.1.0', includeDiagnostics: false, includeCrashLogs: false })
  await assert.rejects(service({ ...input, message: ' ' }), { code: 'INVALID_FEEDBACK' })
  response = { status: 502, json: { uncertain: true } }
  await assert.rejects(service(input), { code: 'FEEDBACK_UNCERTAIN' })
  response = { status: 429 }
  await assert.rejects(service(input), { code: 'TRY_LATER' })
})
test('gateway settings show running version and cached update state, require stop confirmation and keep secrets out', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const actions = []
  const service = createPhoneSettings({ pluginVersion: '1.0.0', sponsor: { summary: () => null },
    startGateway: async () => { actions.push('start'); return { ok: true } },
    stopGateway: async () => { actions.push('stop'); return { ok: true } },
    proxyGateway: async (path, method) => {
      actions.push([path, method])
      return { status: 200, json: { ok: true, supported: true, configured: true, enabled: true, publicUrl: 'https://user:pass@relay.invalid',
        token: 'private', version: '1.0.0-rc.1', latest: { version: '1.0.0', newer: true, url: 'https://private.invalid', checkedAt: 22 } } }
    } })
  const view = await service({ action: 'summary' })
  assert.equal(view.pluginVersion, '1.0.0')
  assert.equal(view.gatewayVersion, '1.0.0-rc.1')
  assert.equal(view.relay.publicUrl, '')
  assert.equal(view.latest.newer, true)
  assert.doesNotMatch(JSON.stringify(view), /private|pass/)
  await service({ action: 'versions' })
  await service({ action: 'checkUpdates' })
  assert.deepEqual(actions.slice(-2), [['/admin/api/updates', 'GET'], ['/admin/api/updates', 'POST']])
  await assert.rejects(service({ action: 'restart' }), { code: 'CONFIRM_REQUIRED' })
  await service({ action: 'restart', confirm: true })
  assert.deepEqual(actions.slice(-2), ['stop', 'start'])
  assert.deepEqual(await service({ action: 'startup' }), { supported: true, enabled: true, problem: false })
  await assert.rejects(service({ action: 'relayKey', key: 'incomplete' }), { code: 'INVALID_KEY' })
})
test('settings QR round-trips every enabled address, signed refresh identity and exclusions through the bundled decoder', async () => {
  const { service, source } = await settings()
  source.pairingRelay = { publicUrl: 'https://relay.example.test' }
  const result = await service({ action: 'pair', dedicated: false, excluded: ['192.168.5.6'] })
  const url = decode(result.matrix)
  assert.equal(url.protocol, 'dshremote:')
  assert.equal(url.hostname, 'pair')
  assert.equal(url.searchParams.get('relay'), 'https://relay.example.test')
  assert.deepEqual(url.searchParams.getAll('server'), ['http://10.0.0.5:8787', 'http://169.254.1.8:8787'])
  assert.equal(url.searchParams.get('localName'), 'desk-test.local')
  assert.equal(url.searchParams.get('hostId'), state.pairingHostId)
  assert.equal(url.searchParams.get('token'), state.token)
  assert.deepEqual(url.searchParams.getAll('exclude'), ['192.168.5.6'])
  const download = await service({ action: 'download', ip: '10.0.0.5' })
  assert.equal(decode(download.matrix).href, 'http://10.0.0.5:8787/dsh-remote.apk')
  await assert.rejects(service({ action: 'download', ip: '1.1.1.1' }), { code: 'NO_ADDRESS' })
  source.host = '127.0.0.1'
  await assert.rejects(service({ action: 'pair', dedicated: false }), { code: 'LOCAL_ONLY' })
})
test('quick pairing reserves an independent key on demand and matches only that scan', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const session = '1'.repeat(32), requests = [], src = structuredClone(state)
  src.deviceKeys.enabled = true
  src.capabilities = { pairingSession: 1 }
  const service = createPhoneSettings({ sponsor: { summary: () => null }, proxyGateway: async (route, method, body) => {
    if (route.endsWith('/state')) return { status: 200, json: src }
    if (route.endsWith('/relay')) return null
    assert.equal(route, '/admin/api/device-keys/reserve')
    requests.push(JSON.parse(body))
    return { status: 200, json: { entry: { id: 'fresh', token: 'fixture-new', remaining: 5000 } } }
  } })
  const summary = () => service({ action: 'summary', session })
  assert.ok((await summary()).quickPair)
  assert.equal(requests.length, 0)
  const args = { action: 'pair', session, dedicated: true, reserve: true, excluded: ['10.0.0.5'] }
  const result = await service(args)
  assert.equal(result.reserved, true)
  assert.equal(result.remaining, 5000)
  const qr = decode(result.matrix)
  assert.equal(qr.searchParams.get('pairSession'), session)
  assert.equal(qr.searchParams.get('token'), 'fixture-new')
  assert.deepEqual(qr.searchParams.getAll('server'), ['http://192.168.5.6:8787', 'http://169.254.1.8:8787'])
  await service({ ...args, keyId: result.keyId })
  assert.deepEqual(requests, [{ session }, { session, id: 'fresh' }])
  src.devices[0].pairSession = 'b'.repeat(32)
  assert.ok(!(await summary()).devices[0].justPaired)
  src.devices[0].pairSession = session
  assert.equal((await summary()).devices[0].justPaired, true)
  assert.doesNotMatch(JSON.stringify(await summary()), /111111111|fixture-new/)
  const download = await service({ action: 'download', excluded: ['10.0.0.5'] })
  assert.equal(decode(download.matrix).href, 'http://192.168.5.6:8787/dsh-remote.apk')
  assert.equal(requests.length, 2)
})

test('dedicated keys never fall back to the owner and only explicit creation issues a new key', async () => {
  const { service, source, calls } = await settings()
  source.deviceKeys.enabled = true
  assert.doesNotMatch(JSON.stringify(await service({ action: 'summary' })), /token/)
  await assert.rejects(service({ action: 'pair', dedicated: false }), { code: 'MODE_CHANGED' })
  await assert.rejects(service({ action: 'pair', dedicated: true }), { code: 'KEY_REQUIRED' })
  const existing = await service({ action: 'pair', dedicated: true, keyId: 'key' })
  assert.equal(decode(existing.matrix).searchParams.get('token'), 'test-device-token')
  assert.ok(calls.every(([, method]) => method === 'GET'))
  const created = await service({ action: 'pair', dedicated: true, create: true })
  assert.equal(decode(created.matrix).searchParams.get('token'), 'new-token')
  assert.equal(calls.at(-1)[0], '/admin/api/device-keys/create')
})

test('the encrypted phone QR correlates its own public access without exposing other devices', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const tracking = 'd'.repeat(32)
  const source = { ...state, pairingRelay: { publicUrl: 'https://relay.example.test' } }
  const activity = [{ setupId: 'a'.repeat(32), firstPublicAccessAt: 123 }]
  const service = createPhoneSettings({ sponsor: { summary: () => null },
    proxyGateway: async url => ({ status: 200, json: url.endsWith('/state') ? source :
      { supported: true, canManageDevices: true, pairingActivity: activity } }) })
  const local = action => service({ action, tracking, dedicated: false }, { local: true })
  assert.equal(decode((await local('pair')).matrix).searchParams.get('relaySetup'), tracking)
  assert.equal((await local('summary')).relay.progress, '')
  activity.push({ setupId: tracking })
  assert.equal((await local('summary')).relay.progress, 'paired')
  activity[1].firstPublicAccessAt = 456
  const summary = await local('summary')
  assert.equal(summary.relay.progress, 'reached')
  assert.doesNotMatch(JSON.stringify(summary), /firstPublicAccessAt|setupId|dddddddd/)
  assert.equal((await service({ action: 'summary', tracking })).relay.progress, '')
})

test('manual hosts join the same QR without URL credentials, loopback aliases, duplicates or lost exclusions', async () => {
  const { service } = await settings()
  const request = { action: 'pair', dedicated: false, manual: ['desk.test', '10.0.0.5', '192.168.10.10'], excluded: ['192.168.5.6'] }
  const result = await service(request)
  assert.deepEqual(result.ips, ['10.0.0.5', 'desk.test', '192.168.10.10', '169.254.1.8'])
  assert.deepEqual(decode(result.matrix).searchParams.getAll('server'), result.ips.map(ip => 'http://' + ip + ':8787'))
  assert.deepEqual(decode(result.matrix).searchParams.getAll('exclude'), request.excluded)
  for (const host of ['127.0.0.1', '127.1', '0x7f000001', '0.0.0.0', 'localhost', 'a@b', 'bad/name', 'host:8787', 'https://other', 'a?token=x']) {
    await assert.rejects(service({ ...request, manual: [host] }), { code: 'INVALID_HOST' })
  }
})

test('advanced settings use local-only, confirmed key actions with no automatic access disclosure', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const src = structuredClone(state)
  const writes = []
  const service = createPhoneSettings({ sponsor: { summary: () => null },
    proxyGateway: async (path, method, body) => {
      if (method === 'POST') writes.push([path, JSON.parse(body)])
      return { status: path.endsWith('/create') ? 201 : 200, json: path.endsWith('/state') ? src : {
        ok: true, token: 'sensitive', entry: { id: 'key', token: 'sensitive' }, code: 'secret', supported: true,
      } }
    } })
  const local = input => service(input, { local: true })
  const mode = { action: 'keyMode', enabled: true, dedicated: false }
  await assert.rejects(service({ ...mode, confirm: true }), { code: 'FORBIDDEN' })
  await assert.rejects(local(mode), { code: 'CONFIRM_REQUIRED' })
  assert.deepEqual(writes, [])
  assert.deepEqual(await local({ ...mode, confirm: true }), {})
  assert.deepEqual(writes.pop(), ['/admin/api/device-keys/mode', { enabled: true }])
  src.deviceKeys.enabled = true
  const input = { dedicated: true, id: 'key', confirm: true }
  await assert.rejects(local({ action: 'copyAccess', ...input, id: undefined }), { code: 'KEY_REQUIRED' })
  await assert.rejects(local({ action: 'rotateShared', ...input }), { code: 'MODE_CHANGED' })
  await assert.rejects(local({ action: 'rotateKey', ...input, confirm: undefined }), { code: 'CONFIRM_REQUIRED' })
  await assert.rejects(local({ action: 'revokeKey', ...input, id: 'other' }), { code: 'KEY_REQUIRED' })
  assert.deepEqual(writes, [])
  assert.deepEqual(await local({ action: 'copyAccess', ...input }), { credential: 'test-device-token' })
  const entry = src.deviceKeys.entries.find(k => k.id === 'key')
  entry.expiresAt = Date.now() - 1
  for (const action of ['rotateKey','copyAccess']) await assert.rejects(local({action,...input}),{code:'KEY_EXPIRED'})
  delete entry.expiresAt
  const created = await local({ action: 'createKey', dedicated: true, name: ' 手机 ', readOnly: true })
  assert.equal(created.key.id, 'key')
  assert.doesNotMatch(JSON.stringify(created), /sensitive|token/)
  assert.deepEqual(writes.pop(), ['/admin/api/device-keys/create', { note: '手机', hostStateReadOnly: true }])
  await local({action:'createKey',dedicated:true,name:'临时',days:7})
  assert.deepEqual(writes.pop(), ['/admin/api/device-keys/create', {note:'临时',hostStateReadOnly:false,days:7}])
  await assert.rejects(local({action:'createKey',dedicated:true,name:'临时',days:366}),{code:'INVALID_ACTION'})
  for (const [action, path, arg, out] of [
    ['keyAccess', 'host-state-access', { readOnly: true }, { readOnly: true }],
    ['keyNote', 'note', { name: ' 测试 ' }, { note: '测试' }],
    ['rotateKey', 'rotate'], ['revokeKey', 'revoke'],
  ]) {
    assert.deepEqual(await local({ action, ...input, ...arg, path: '/unknown' }), {})
    assert.deepEqual(writes.pop(), ['/admin/api/device-keys/' + path, { id: 'key', ...out }])
  }
  src.deviceKeys.enabled = false
  await assert.rejects(local({ action: 'copyAccess', ...input }), { code: 'MODE_CHANGED' })
  src.tokenFromEnv = true
  await assert.rejects(local({ action: 'rotateShared', confirm: true, dedicated: false }), { code: 'MODE_CHANGED' })
  assert.deepEqual(writes, [])
})

test('port changes reject stale, invalid, unconfirmed and externally managed values', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const config = { port: 8787, locked: false }
  const ports = []
  const service = createPhoneSettings({ portConfig: () => config, configureGatewayPort: async port => {
    ports.push(port)
    return { status: 200, body: { ok: true, effectivePort: port, running: true, secret: 'private' } }
  } })
  const input = { action: 'setPort', confirm: true, previous: 8787, port: 8900 }
  const local = args => service({ ...input, ...args }, { local: true })
  await assert.rejects(service(input), { code: 'PORT_LOCKED' })
  await assert.rejects(local({ confirm: false }), { code: 'CONFIRM_REQUIRED' })
  await assert.rejects(local({ previous: 8899 }), { code: 'PORT_CHANGED' })
  for (const port of [0, -1, 0.5, '42', 65536]) await assert.rejects(local({ port }), { code: 'INVALID_PORT' })
  config.locked = true
  await assert.rejects(local({}), { code: 'PORT_LOCKED' })
  config.locked = false
  assert.deepEqual(await local({}), { port: 8900, running: true })
  assert.deepEqual(ports, [8900])
})

test('LAN passcodes, encrypted pairing and activation secrets are never sent by background reads', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const writes = []
  const id = 'a'.repeat(32)
  const service = createPhoneSettings({ sponsor: { summary: () => null }, proxyGateway: async (path, method, body) => {
    if (method === 'POST') writes.push([path, JSON.parse(body)])
    return { status: 200, json: path.endsWith('/state') ? state : { ok: true, supported: true, enabled: true,
      code: 'secret', activationImport: true, canManageDevices: true, activationRequest: { phase: 'pending', id, code: 'secret' },
      devices: [{ id, label: '测试', active: true, secretHash: 'secret' }],
      pairing: { deviceId: id, routeToken: 'secret', deviceSecret: 'secret', extra: 'private' },
      days: [{ date: '2026-12-16', total: { input: 35, output: 8 }, secret: 'private' }] } }
  } })
  const local = (action, args = {}) => service({ action, ...args }, { local: true })
  for (const action of ['summary', 'lan', 'relayDevices', 'usage']) {
    assert.doesNotMatch(JSON.stringify(await local(action)), /token|secret|private|passcode|pairing/i)
  }
  assert.equal((await local('usage')).days[0].input, 35)
  assert.equal((await local('summary')).relay.pending.id, id)
  assert.equal((await service({ action: 'summary' })).relay.pending, null)
  await assert.rejects(service({ action: 'relayDevices' }), { code: 'FORBIDDEN' })
  await assert.rejects(local('rotateIdentity'), { code: 'CONFIRM_REQUIRED' })
  await assert.rejects(local('approveFile', { id: 'stale', confirm: true }), { code: 'INVALID_ACTION' })
  await assert.rejects(local('importFile', { confirm: true, file: { code: 'wrong' } }), { code: 'INVALID_FILE' })
  assert.deepEqual(writes, [])
  assert.equal((await local('setLan', { enabled: true })).passcode, 'secret')
  assert.deepEqual(writes.pop(), ['/admin/api/lan', { enabled: true }])
  assert.deepEqual(await local('approveFile', { id, confirm: true }), {})
  assert.deepEqual(writes.pop(), ['/admin/api/relay', { action: 'approve-activation', requestId: id }])
  const result = await local('createEncrypted', { name: '新设备', days: 15, confirm: true })
  assert.equal(result.pairing.deviceId, id)
  assert.equal(result.pairing.extra, undefined)
  assert.deepEqual(writes.pop(), ['/admin/api/relay/e2ee', { action: 'create-device', label: '新设备', days: 15 }])
  assert.equal((await local('revokeEncrypted', { id, confirm: true })).pairing, undefined)
  assert.deepEqual(writes.pop(), ['/admin/api/relay/e2ee', { action: 'revoke-device', id }])
})

test('desktop sponsorship saves locally, restores after restart, preserves original messages on renewal, and never relays a secret in status', async t => {
  const { createDesktopSponsor } = await import('../packages/plugin/desktop-sponsor.mjs')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-phone-binding-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const first = { id: 'R' + 'A'.repeat(16), token: 'A'.repeat(43) }
  const second = { id: 'R' + 'B'.repeat(16), token: 'B'.repeat(43) }
  let calls = 0, status = 'draft'
  function open() {
    return createDesktopSponsor({ directory, request: async (target, options) => {
      ++calls
      assert.equal(options.redirect, 'error')
      assert.equal(new URL(target).origin, 'https://relay-pilot.blankalwaysgoeson.site')
      const route = new URL(target).pathname.split('/api/')[1]
      if (route === 'config') return Response.json({ accepting: true, serviceOrders: true })
      if (route === 'applications') return Response.json(first)
      if (options.headers.authorization !== 'Bearer ' + (route.includes(first.id) ? first.token : second.token)) return Response.json({ error: 'APPLICATION_UNAUTHORIZED' }, { status: 403 })
      if (route.endsWith('/renew')) return Response.json(second)
      if (route.endsWith('/messages')) {
        assert.ok(route.includes(first.id))
        const posted = JSON.parse(options.body)
        return Response.json({ messages: [{ number: 1, sender: 'applicant', text: posted.text, token: first.token }], unread: 0 })
      }
      if (options.method === 'POST') {
        assert.equal(JSON.parse(options.body).email, 'demo@example.com')
        status = 'submitted'
      }
      return Response.json({ ...(route.includes(first.id) ? first : second), status, unreadMessages: 1, renewable: status === 'approved' })
    } })
  }
  let api = open()
  assert.equal(api.summary(), null)
  assert.equal(calls, 0)
  const draft = await api('begin', {})
  assert.equal(draft.application.status, 'draft')
  assert.doesNotMatch(JSON.stringify(draft), /token/)
  api = open()
  assert.equal(api.summary().id, first.id)
  await assert.rejects(api('restore', { id: first.id, code: first.id + '.' + second.token }), { code: 'APPLICATION_UNAUTHORIZED' })
  assert.equal(api.summary().id, first.id)
  await assert.rejects(api('submit', { id: first.id, email: '' }), { code: 'INVALID_EMAIL' })
  assert.equal((await api('submit', { id: first.id, email: 'demo@example.com', screenshot: 'data:image/png;base64,fixture' })).application.status, 'submitted')
  status = 'approved'
  const renewal = await api('renew', { id: first.id })
  assert.equal(renewal.application.id, second.id)
  assert.equal(renewal.application.inbox, first.id)
  const messages = await api('send', { id: second.id, original: true, text: 'hello', requestId: 'a'.repeat(32) })
  assert.equal(messages.messages[0].text, 'hello')
  assert.doesNotMatch(JSON.stringify(messages), /token/)
  await assert.rejects(api('begin', { id: first.id }), { code: 'APPLICATION_CHANGED' })
  await assert.rejects(api('admin', {}), { code: 'INVALID_ACTION' })
})

test('host billing never exposes the service bearer or replaces an unrelated desktop login', async t => {
  const { createDesktopSponsor } = await import('../packages/plugin/desktop-sponsor.mjs')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-billing-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const first = { id: 'R' + 'A'.repeat(16), token: 'A'.repeat(43) }
  const original = { id: 'R' + 'B'.repeat(16), token: 'hr1.' + 'B'.repeat(43) }
  const second = { id: 'R' + 'C'.repeat(16), token: original.token }
  const api = createDesktopSponsor({ directory,
    proxyGateway: async (route, method, body) => {
      assert.equal(route, '/admin/api/relay')
      assert.equal(method, 'POST')
      assert.deepEqual(JSON.parse(body), { action: 'host-billing' })
      return { status: 200, json: original }
    },
    request: async (target, options) => {
      const route = new URL(target).pathname
      if (route.endsWith('/config')) return Response.json({ accepting: true, serviceOrders: true, priceCents: 500 })
      assert.equal(options.headers.authorization, 'Bearer ' + (route.includes(first.id) ? first.token : original.token))
      if (route.endsWith('/renew')) return Response.json(second)
      if (route.endsWith(second.id)) return Response.json({ id: second.id, status: 'draft', renewal: true,
        order: { kind: 'renew', amountCents: 500, periods: [{ packs: 0 }] } })
      return Response.json({ id: route.includes(first.id) ? first.id : original.id, status: 'approved', renewable: true, orderOptions: { renewalPeriods: 2 } })
    } })
  await api('restore', { code: first.id + '.' + first.token })
  const file = path.join(directory, 'desktop-sponsor.json'), saved = fs.readFileSync(file, 'utf8')
  const info = await api('host', {})
  const { id, bound } = info.application
  assert.ok(bound)
  assert.equal(id, original.id)
  assert.doesNotMatch(JSON.stringify(info), /hr1\.|token/)
  assert.equal(api.summary().id, first.id)
  for (const action of ['backup', 'activate', 'restore', 'messages', 'send', 'begin'])
    await assert.rejects(api(action, { bound, id }), { code: 'INVALID_ACTION' })
  await assert.rejects(api('renew', { id, bound: 'other' }), { code: 'HOST_SESSION_EXPIRED' })
  const child = (await api('renew', { id, bound, packs: [0] })).application
  assert.equal(child.id, second.id)
  assert.equal(child.parent, id)
  assert.equal((await api('parent', { id: child.id, bound })).application.id, id)
  assert.equal((await api('status', {})).application.id, first.id)
  assert.equal(fs.readFileSync(file, 'utf8'), saved)
})

test('desktop plan choices, prices, pending recovery and renewed service stay bound to the correct application', async t => {
  const { createDesktopSponsor } = await import('../packages/plugin/desktop-sponsor.mjs')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plan-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const [first, second, third] = ['A', 'B', 'C'].map(x => ({ id: 'R' + x.repeat(16), token: x.repeat(43) }))
  const config = { enabled: true, open: true, serviceOrders: true, priceCents: 600, maxInitialPeriods: 3, packSales: true, accepting: true }
  const original = { ...first, status: 'approved', renewable: true, orderOptions: { renewalPeriods: 2, addPacks: 1 } }
  const renewed = { ...second, status: 'draft', renewal: true, reservedUntil: 190000, renewalDeadline: 150000,
    serverTime: 100000, order: { kind: 'renew', amountCents: 3000, periods: [{ packs: 1 }, { packs: 2 }] } }
  const addon = { ...third, status: 'approved', expiresAt: 123, order: { kind: 'packs', amountCents: 600, periods: [{ packs: 1 }] } }
  const posts = []
  const open = () => createDesktopSponsor({ directory, request: async (url, options) => {
    const route = new URL(url).pathname.split('/api/')[1]
    if (route === 'config') return Response.json(config)
    const [, id, action] = route.split('/')
    const app = [original, renewed, addon].find(record => record.id === id)
    if (options.body) posts.push([id, action, JSON.parse(options.body)])
    if (!id) return Response.json(first)
    assert.equal(options.headers.authorization, 'Bearer ' + app.token)
    if (action === 'renew') return Response.json(second)
    if (action === 'add-packs') return Response.json(third)
    if (action === 'qr') return new Response(Buffer.from('89504e470d0a1a0a', 'hex'), { headers: { 'content-type': 'image/png' } })
    if (options.body) app.status = 'submitted'
    return Response.json(app)
  } })
  let api = open()
  const cfg = await api('config', {})
  assert.equal(cfg.maxPeriods, 3)
  assert.equal(cfg.packSales, true)
  const args = { id: first.id, priceCents: 600, serviceOrders: true }
  await assert.rejects(api('begin', { packs: [0, 1, 2, 0] }), { code: 'INVALID_PACK_SELECTION' })
  await api('begin', { packs: [1, 2, 0] })
  assert.deepEqual(posts.pop()[2], { packs: [1, 2, 0] })
  await assert.rejects(api('renew', { ...args, priceCents: 500 }), { code: 'ORDER_CHANGED' })
  await assert.rejects(api('renew', { ...args, recover: true }), { code: 'ORDER_CHANGED' })
  await assert.rejects(api('renew', { ...args, packs: [0, 0, 0] }), { code: 'INVALID_PACK_SELECTION' })
  await assert.rejects(api('addon', { ...args, packs: [2] }), { code: 'INVALID_PACK_SELECTION' })
  config.packSales = false
  await assert.rejects(api('renew', { ...args, packs: [1] }), { code: 'PACK_SALES_CLOSED' })
  config.packSales = true
  assert.equal(posts.length, 0)
  const { application } = await api('renew', { ...args, packs: [1, 2] })
  assert.deepEqual(posts.pop(), [first.id, 'renew', { packs: [1, 2] }])
  assert.deepEqual(application.periods.map(p => p.packs), [1, 2])
  assert.equal(application.amountCents, 3000)
  assert.equal(application.parent, first.id)
  assert.doesNotMatch(JSON.stringify(application), /token|[AB]{43}/)
  api = open()
  const id = second.id
  await assert.rejects(api('payment', { id, amountCents: 500 }), { code: 'ORDER_CHANGED' })
  await assert.rejects(api('payment', { id, amountCents: 3000, email: 'bad' }), { code: 'INVALID_EMAIL' })
  renewed.contactSaved = false
  await assert.rejects(api('payment', { id, amountCents: 3000, email: 'local@example.test' }), { code: 'CONTACT_REQUIRED' })
  delete renewed.contactSaved
  const qr = await api('payment', { id, amountCents: 3000, email: 'local@example.test' })
  assert.equal(qr.contactSaved, false)
  api = open()
  assert.equal((await api('status', {})).application.email, 'local@example.test')
  assert.ok(qr.remaining > 0 && qr.remaining <= 50000)
  renewed.serverTime = 150000
  await assert.rejects(api('payment', { id }), { code: 'APPLICATION_EXPIRED' })
  renewed.serverTime = 100000
  original.orderOptions.renewalPending = true
  await api('parent', { id })
  await assert.rejects(api('renew', args), { code: 'ORDER_CHANGED' })
  config.accepting = false
  assert.equal((await api('renew', { ...args, recover: true })).application.id, id)
  assert.deepEqual(posts.pop(), [first.id, 'renew', { packs: [] }])
  await api('submit', { id, amount: '0.01', email: 'tester@example.invalid', screenshot: 'data:image/png;base64,AA==' })
  assert.equal(posts.pop()[2].amount, '30.00')
  config.accepting = true
  Object.assign(renewed, { status: 'approved', orderOptions: { addPacks: 1 } })
  const packs = (await api('addon', { id, packs: [1] })).application
  assert.deepEqual(posts.pop(), [id, 'add-packs', { packs: [1] }])
  assert.equal(packs.expiresAt, 0)
  assert.equal(packs.inbox, first.id)
  assert.equal(packs.parent, id)
  const back = (await open()('parent', { id: third.id })).application
  assert.equal(back.id, id)
  assert.equal(back.inbox, first.id)
  assert.equal(back.parent, first.id)
})

test('Cloudflare fixed route QR is encrypted-only and never starts an old unencrypted entry', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const url='https://phone.example.test'
  const pairing = { relayUrl:url+'/dsh/v1/encrypted', certificate:require('../relay/e2ee-identity.cjs').generateIdentity().certificate,
    fingerprint:'a'.repeat(64), routeToken:'b'.repeat(43), deviceId:'e'.repeat(32), deviceSecret:'c'.repeat(43), expiresAt:Date.now()+600000 }
  const calls=[]
  const service = createPhoneSettings({ gatewayRunning:async()=>({running:true}),proxyGateway: async (_,verb,body)=>{
    calls.push(JSON.parse(body))
    return {status:200,json:{url,pairing}}
  } })
  await service({action:'quickStart',fixed:true,confirm:true,url,port:18787},{local:true})
  assert.equal(calls[0].action,'start-secure')
  const result=await service({action:'quickPair',encrypted:true},{local:true})
  const link=decode(result.matrix)
  assert.deepEqual([...link.searchParams.keys()],['secure'])
  const fields=JSON.parse(link.searchParams.get('secure'))
  assert.equal(fields[0],url)
  assert.equal(fields[5],pairing.deviceSecret)
  assert.equal(JSON.stringify(result).includes(pairing.deviceSecret),false)
  await assert.rejects(service({action:'quickForget',confirm:true}),{code:'FORBIDDEN'})
})

test('personal QR contains a short-lived challenge and no shared access token', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  require('../public/account-tree.js')
  const pair = { id:'a'.repeat(22), host:state.pairingHostId, ticket:'b'.repeat(43), pin:'P'.repeat(87) }
  const service = createPhoneSettings({ proxyGateway: async (path, method, body) => {
    if (path === '/admin/api/state') return {status:200,json:{...state,capabilities:{personalPair:1}}}
    assert.equal(path,'/admin/api/tree')
    assert.deepEqual(JSON.parse(body),{action:'beginPair'})
    return {status:200,json:pair}
  } })
  const input = {action:'pair', personal:true, dedicated:false}
  await assert.rejects(service(input),{code:'FORBIDDEN'})
  const result = await service(input,{local:true})
  const url = decode(result.matrix)
  assert.ok(!url.searchParams.has('token'))
  assert.ok(!JSON.stringify(result).includes(pair.ticket))
  const qr = global.DshAccountTree.personalCode(url.href)
  assert.equal(qr.ticket,pair.ticket)
  assert.deepEqual(qr.bases,['http://10.0.0.5:8787','http://192.168.5.6:8787'])
  url.searchParams.append('server','http://public.example')
  assert.throws(()=>global.DshAccountTree.personalCode(url.href),/INVALID_QR/)
})
