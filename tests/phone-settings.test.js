'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const decode = require('./fixtures/decode-qr.cjs')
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

const owner = { account: 'a'.repeat(32), host: 'b'.repeat(32) }
const version = 'c'.repeat(32), other = 'd'.repeat(32), device = 'e'.repeat(32)
const offer = { currency: 'CNY', priceCents: 625, maxInitialPeriods: 4, maxHosts: 5 }
const conflict = [{ role: 'limited', scope: owner.host }, { role: 'limited', scope: other }]
function ownerSnapshot() {
  return { configured: true, ...owner,
    hosts: [{ id: owner.host, name: '书房', urls: [] }, { id: other, name: '客厅', urls: [] }],
    devices: [{ id: device, name: '手机', role: 'limited', roleVersion: version, roleSeq: 12,
      roleConflict: structuredClone(conflict), roleSuspended: true }],
    billing: { manual: true, known: true, ...offer, services: [], hosts: [], orders: [] } }
}
test('owner tree passes only confirmed role versions, reviewed choices and numeric service quotes', async () => {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const tree = ownerSnapshot(), calls = []
  tree.devices[0].roleConflict[0].pub = tree.devices[0].roleHistory = 'private'
  tree.billing.services.push({ id: '1'.repeat(16), active: true, maxHosts: 2, seats: [], token: 'private' })
  const service = createPhoneSettings({ proxyGateway: async (url, method, body) => {
    const request = JSON.parse(body)
    calls.push(request)
    if (request.action === 'checkout') return { status: 200, json: { order: { id: 'R' + 'B'.repeat(16), ticket: 'x'.repeat(43) } } }
    return { status: 200, json: tree }
  } })
  const call = (operation, fields = {}, local = true) => service({ action: 'ownerTree', operation, confirm: true, ...fields }, { local })
  const role = { ...owner, id: device, role: 'manager', expectedRoleVersion: version, resolveConflict: true }
  const order = { id: owner.host, service: '', months: 4, quote: offer }
  for (const [op, fields] of [['setRole', role], ['checkout', order]]) {
    await assert.rejects(call(op, { ...fields, confirm: false }), { code: 'CONFIRM_REQUIRED' })
    await assert.rejects(call(op, fields, false), { code: 'FORBIDDEN' })
  }
  for (const patch of [{ resolveConflict: 'yes' }, { expectedRoleVersion: undefined }, { host: 'other' }, { account: [] }])
    await assert.rejects(call('setRole', { ...role, ...patch }), { code: 'INVALID_ACTION' })
  for (const patch of [{ currency: 'USD' }, { priceCents: Number.MAX_SAFE_INTEGER }, { maxHosts: 0 }, { maxInitialPeriods: 3 }])
    await assert.rejects(call('checkout', { ...order, quote: { ...offer, ...patch } }), { code: 'INVALID_ACTION' })
  await assert.rejects(call('checkout', { ...order, quote: undefined }), { code: 'INVALID_ACTION' })
  assert.equal(calls.length, 0)
  const { tree: projected } = await call('sync')
  assert.doesNotMatch(JSON.stringify(projected), /private/)
  assert.deepEqual(projected.devices[0].roleConflict, conflict)
  assert.equal(projected.devices[0].roleSuspended, true)
  assert.equal(projected.devices[0].roleVersion, version)
  assert.equal(projected.devices[0].roleSeq, 12)
  for (const [key, value] of Object.entries(offer)) assert.equal(projected.billing[key], value)
  assert.equal(projected.billing.services[0].maxHosts, 2)
  await call('setRole', { ...role, scope: other, roleHistory: 'private' })
  assert.deepEqual(calls.at(-1), { action: 'setRole', ...role })
  await call('checkout', { ...order, quote: { ...offer, wallet: 'private' } })
  assert.deepEqual(calls.at(-1), { action: 'checkout', ...order })
  await call('setRole', { id: device, role: 'personal' })
  assert.deepEqual(calls.at(-1), { action: 'setRole', id: device, role: 'personal' })
  await call('checkout', { id: owner.host, service: '', months: 3 })
  assert.deepEqual(calls.at(-1), { action: 'checkout', id: owner.host, service: '', months: 3 })
})

// Render the registered Desktop settings component with the real local proxy.
// Only the host hooks and the gateway's tree response are synthetic.
async function ownerPanel(tree) {
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  let plugin, panel, state, slot, reject
  const calls = [], refs = []
  const service = createPhoneSettings({ proxyGateway: async (_, method, body) => {
    const request = JSON.parse(body)
    calls.push(request)
    if (reject) return { status: 409, json: { error: reject } }
    return { status: 200, json: request.action === 'checkout' ?
      { order: { id: 'R' + 'A'.repeat(16), ticket: 'x'.repeat(43) } } : tree }
  } })
  state = { page: 'owner', excluded: [], form: {}, data: { local: true, running: true, ips: [] },
    ...await service({ action: 'ownerTree', operation: 'sync' }, { local: true }) }
  calls.length = 0
  const React = { useState: () => [state, next => { state = next }], useEffect() {},
    useRef: current => refs[slot++] ??= { current },
    createElement: (tag, props, ...children) => ({ tag, props, children: children.flat(Infinity) }) }
  const load = module => { plugin = module.factory(name => name === 'react' ? React : { defineStore: d => d }) }
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../packages/plugin/client.js'), 'utf8'), {
    URL, AbortController, location: { protocol: 'dsh-app:' }, document: { hidden: false }, window: { __ModuleLoader__: { load } },
    setTimeout() {}, clearTimeout() {}, fetch: async (url, options) => {
      try {
        const reply = await service(JSON.parse(options.body), { local: true })
        return { ok: true, json: async () => ({ ok: true, ...reply }) }
      } catch (e) { return { ok: false, json: async () => ({ code: e.code }) } }
    },
  })
  plugin.apply({ effect: fn => fn(), slots: { inject: (name, fn) => name === 'settings.section' && fn(),
    register: (options, component) => { panel = component } } })
  const render = () => { slot = 0; return panel({ wide: true }) }
  const text = node => typeof node === 'string' ? node : (node?.children || []).map(text).join(' ')
  const buttons = node => node?.tag === 'button' ? [node] : (node?.children || []).flatMap(buttons)
  const button = title => buttons(render()).find(b => b.props['aria-label'] === title)
  const click = title => { const b = button(title); assert.ok(b && !b.props.disabled, title); b.props.onClick() }
  return { calls, text: () => text(render()), button, click, fail: code => { reject = code } }
}
const settled = () => new Promise(resolve => setImmediate(resolve))
test('Desktop resolves a specific reviewed conflict and discards confirmation if its version changes', async () => {
  const tree = ownerSnapshot(), f = await ownerPanel(tree), d = tree.devices[0]
  assert.match(f.text(), /权限冲突.*已暂停访问.*书房 bbbbbb.*客厅 dddddd/)
  for (const role of ['管理设备', '普通设备', '受限设备']) assert.ok(f.button('解决冲突并设为' + role))
  const choose = '解决冲突并设为受限设备'
  f.click('同步设备')
  f.click(choose)
  d.roleVersion = 'f'.repeat(32)
  await settled()
  assert.equal(f.button('确认' + choose), undefined)
  f.click(choose)
  assert.match(f.text(), /仅允许访问这台电脑.*书房 bbbbbb/)
  f.click('确认' + choose)
  await settled()
  assert.deepEqual(f.calls, [{ action: 'sync' }, { action: 'setRole', id: device, role: 'limited', ...owner,
    expectedRoleVersion: d.roleVersion, resolveConflict: true }])
  tree.devices = [{ id: device, name: '手机', role: 'personal', roleVersion: version }]
  f.click('同步设备')
  await settled()
  f.fail('ROLE_CHANGED')
  f.click('设为管理设备')
  f.click('确认设为管理设备')
  await settled()
  assert.deepEqual(f.calls.at(-1), { action: 'setRole', id: device, role: 'manager', ...owner, expectedRoleVersion: version })
  assert.match(f.text(), /权限已变更，请同步设备/)
})

test('Desktop confirms the quoted amount, distinguishes renewal seats and blocks stale or unsupported offers', async () => {
  const tree = ownerSnapshot(), service = '1'.repeat(16)
  tree.billing.services = [{ id: service, active: true, maxHosts: 1, renewable: 2,
    seats: [{ id: 'occupied', host: owner.host }] }]
  const f = await ownerPanel(tree)
  assert.match(f.text(), /¥6.25.*任选 5 台主机.*资格 1 · 1\/1 台.*增购资格 · 增加 5 个名额.*另留 4 个空位/)
  assert.equal(f.button('客厅的中转名额').props.disabled, true)
  f.click('续费资格 1 · ¥6.25')
  f.click('确认续费资格 1 · ¥6.25')
  await settled()
  assert.deepEqual(f.calls.at(-1), { action: 'checkout', service, id: '', months: 1, quote: { ...offer, maxHosts: 1 } })
  tree.billing.services[0].renewable = 0
  f.click('刷新权益')
  await settled()
  for (let i = 1; i < 4; ++i) f.click('＋')
  assert.equal(f.button('＋').props.disabled, true)
  f.click('增购 5 个名额 · ¥25')
  f.click('刷新权益')
  tree.billing.priceCents = 675
  await settled()
  assert.doesNotMatch(f.text(), /确认增购/)
  f.click('增购 5 个名额 · ¥27')
  f.click('确认增购 5 个名额 · ¥27')
  await settled()
  assert.deepEqual(f.calls.at(-1), { action: 'checkout', service: '', id: other, months: 4, quote: { ...offer, priceCents: 675 } })
  tree.billing.currency = 'USD'
  f.click('刷新权益')
  await settled()
  assert.match(f.text(), /报价格式暂不支持/)
  assert.doesNotMatch(f.text(), /增购资格|确认增购/)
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
test('a tree and two device keys on the same installation remain independent disconnect targets', async () => {
  const { service, source, calls } = await settings()
  const phone = source.devices[0], session = 'a'.repeat(32)
  source.deviceKeys.entries.push({ id: 'new', note: '新密钥', token: 'test-new-key' })
  source.devices = [
    { ...phone, id:'old', authType:'device', credentialId:'key', model:'Old model' },
    { ...phone, id:'tree', authType:'tree', credentialId:'key', pairSession:session },
    { ...phone, id:'new', authType:'device', credentialId:'new' },
  ]
  const view = await service({ action:'summary', session })
  assert.deepEqual(view.devices.map(d => [d.id, d.authType, d.keyId, d.name, !!d.justPaired]), [
    ['old', 'device', 'key', '手机', false],
    ['tree', 'tree', '', 'Android 设备', true],
    ['new', 'device', 'new', '新密钥', false],
  ])
  assert.doesNotMatch(JSON.stringify(view), /test-new-key|test-device-token/)
  const log = await service({action:'accessLog'}, {local:true})
  assert.deepEqual(log.entries.map(d=>d.authType), ['device', 'tree', 'device'])
  await service({action:'disconnect', id:'old'})
  assert.deepEqual(calls.at(-1), ['/admin/api/kick', 'POST', JSON.stringify({ip:'old'})])
  await service({action:'disconnect', id:'tree'})
  assert.deepEqual(calls.at(-1), ['/admin/api/kick', 'POST', JSON.stringify({ip:'tree'})])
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
  source.instance = 'p-' + 'a'.repeat(24)
  assert.equal((await service({action:'summary'})).instance, source.instance)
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

test('plugin preserves explicitly advertised names and lets an owner re-add a hidden virtual address', async () => {
  const { service, source } = await settings()
  source.lanIPs = ['desk.tailnet.test', '100.70.1.2', '172.28.96.22', '127.1', 'bad/name']
  const enabled = ['desk.tailnet.test', '100.70.1.2', '172.28.96.22']
  assert.deepEqual((await service({ action: 'summary' })).ips, enabled)
  const pair = await service({ action: 'pair', dedicated: false, manual: ['172.28.96.1'] })
  assert.deepEqual(decode(pair.matrix).searchParams.getAll('server'),
    [...enabled, '172.28.96.1'].map(ip => 'http://' + ip + ':8787'))
  source.lanIPs = []
  await assert.rejects(service({ action: 'pair', dedicated: false }), { code: 'NO_ADDRESS' })
  const manual = await service({ action: 'pair', dedicated: false, manual: ['172.28.96.1'] })
  assert.deepEqual(decode(manual.matrix).searchParams.getAll('server'), ['http://172.28.96.1:8787'])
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

test('local plugin lists optional NICs but only enabled addresses enter the QR; no static denylist for evolving defaults',async()=>{
  const { service,source }=await settings()
  source.lanIPs=['10.0.0.5']
  source.lanOptions=[{ip:'10.0.0.5',kind:'wifi',enabled:true,recommended:true},{ip:'172.28.96.1',kind:'isolated',enabled:false}]
  const admin={local:true}
  const local=await service({action:'summary'},admin)
  assert.deepEqual(local.ips,['10.0.0.5','172.28.96.1'])
  assert.equal(local.lanOptions[1].enabled,false)
  assert.deepEqual((await service({action:'summary'})).ips,['10.0.0.5'])
  await assert.rejects(service({action:'lanChoices'}),{code:'FORBIDDEN'})
  const args={action:'pair',dedicated:false,excluded:['172.28.96.1']}
  const qr=decode((await service(args,admin)).matrix)
  assert.deepEqual(qr.searchParams.getAll('server'),['http://10.0.0.5:8787'])
  assert.deepEqual(qr.searchParams.getAll('exclude'),[])
  source.lanIPs.push('172.28.96.1')
  source.lanOptions[1].enabled=true
  const all=decode((await service({...args,excluded:[],manual:['Desk.TEST','desk.test']},admin)).matrix)
  assert.deepEqual(all.searchParams.getAll('server'),['http://10.0.0.5:8787','http://172.28.96.1:8787','http://desk.test:8787'])
})

test('Desktop network panel remembers explicit choices across refresh and leaves new adapters on recommendations',async()=>{
  const {createPhoneSettings}=await import('../packages/plugin/phone-settings.mjs')
  const source = structuredClone(state)
  source.lanOptions = [
    {ip:'10.0.0.5',kind:'wifi',recommended:true},
    {ip:'192.168.5.6',kind:'other',recommended:true},
    {ip:'172.28.96.1',kind:'isolated',recommended:false}
  ]
  const choices = new Map(), storage = new Map([['dshAdminExcludedHostIPsV2', JSON.stringify({'Desk-Test|0.0.0.0':['192.168.5.6']})]])
  const service = createPhoneSettings({ sponsor:{summary:()=>null}, proxyGateway:async(url,method,body)=>{
    if (url==='/admin/api/lan-choices') {
      for (const o of JSON.parse(body).changes) {
        if (o.enabled===null) choices.delete(o.ip)
        else choices.set(o.ip,o.enabled)
      }
    }
    for(const o of source.lanOptions) Object.assign(o,{custom:choices.has(o.ip), enabled:choices.get(o.ip)??o.recommended})
    source.lanIPs = source.lanOptions.filter(o=>o.enabled).map(o=>o.ip)
    return {status:200,json:source}
  }})
  let plugin, panel, slot, stateUI={page:'network',excluded:[],form:{},messages:[],data:{running:true,ips:[]}}
  const refs=[]
  const React={useState:()=>[stateUI,next=>{stateUI=next}],useEffect(){},useRef:current=>refs[slot++]??={current},
    createElement:(tag,props,...children)=>({tag,props,children:children.flat(Infinity)})}
  const load=module=>{plugin=module.factory(name=>name==='react'?React:{defineStore:d=>d})}
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../packages/plugin/client.js'),'utf8'),{
    URL,AbortController,location:{protocol:'dsh-app:'},document:{hidden:false},window:{__ModuleLoader__:{load}},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},setTimeout(){},clearTimeout(){},
    fetch:async(_,options)=>({ok:true,json:async()=>({ok:true,...await service(JSON.parse(options.body),{local:true})})})
  })
  plugin.apply({effect:fn=>fn(),slots:{inject:(name,fn)=>name==='settings.section'&&fn(),
    register:(_,component)=>{panel=component}}})
  const nodes=()=>{slot=0; const walk=n=>n?.tag?[n,...n.children.flatMap(walk)]:[];return walk(panel({wide:true}))}
  const click=async selector=>{
    const item=typeof selector==='number'?boxes()[selector]:nodes().find(n=>n.props?.['aria-label']===selector)
    assert.ok(item)
    ;(item.props.onClick||item.props.onChange)()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(stateUI.error,'')
  }
  const boxes=()=>nodes().filter(n=>n.tag==='input'&&n.props.type==='checkbox')
  const selected=()=>boxes().map(n=>n.props.checked)
  await click('刷新')
  assert.deepEqual(selected(),[true,false,false])
  await click(2)
  await click(0)
  assert.deepEqual(selected(),[false,false,true])
  source.lanOptions.push({ip:'198.18.0.1',kind:'proxy',recommended:false},{ip:'10.0.0.8',kind:'wifi',recommended:true})
  await click('刷新')
  assert.deepEqual(selected(),[false,false,true,false,true])
  await click('全部启用')
  assert.deepEqual(selected(),[true,true,true,true,true])
  await click('恢复推荐')
  assert.deepEqual(selected(),[true,true,false,false,true])
  assert.equal(choices.size,0)
})
