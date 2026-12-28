'use strict'
const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const source = fs.readFileSync(path.join(__dirname, '../packages/plugin/client.js'), 'utf8')
function fixture({ desktop = false, more = true, settings = false, storage = new Map(), hash = '', blocked = false } = {}) {
  const slots = new Map(), disposers = [], calls = [], opened = [], replaced = [], timers = []
  let plugin, state, store, queued = null
  const React = { useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: fn => { const cleanup = fn(); if (cleanup) disposers.push(cleanup) },
    createElement: (tag, props, ...children) => ({ tag, props, children }) }
  const c = vm.createContext({ Symbol, Set, URL, AbortController,
    location: { protocol: desktop ? 'dsh-app:' : 'http:', hash, replace: value => replaced.push(value) },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    window: { __ModuleLoader__: { load: module => { plugin = module.factory(name => {
      if (name === 'react') return React
      if (name === '@deepseek-ai/dsh-client-ui-primitives') throw Error('optional')
      return { defineStore: definition => { state = definition.init(); store = definition; return definition } }
    }) } }, open: (...args) => { opened.push(args); if (blocked) throw Error('open-denied'); return null } },
    fetch: async (...args) => { calls.push(args); return queued ? queued(...args) : { ok: true, json: async () => ({ ok: true, url: 'http://127.0.0.1:12345/?token=fixture#dsh-remote-connect' }) } },
    setTimeout: fn => { timers.push(fn); return timers.length }, clearTimeout() {},
  })
  vm.runInContext(source, c)
  const ctx = { effect: fn => { const cleanup = fn(); if (cleanup) disposers.push(cleanup) }, slots: {
    inject: (name, fn) => name === 'sidebar.panellist.actions' && !more || name.startsWith('settings.') && !settings ? () => {} : fn(),
    register: (options, component) => { const key = options.name; slots.set(key, { options, component }); return () => slots.delete(key) },
  } }
  plugin.apply(ctx)
  const actions = state ? Object.fromEntries(Object.entries(store.actions).map(([name, fn]) => [name, () => fn(state)])) : {}
  const props = name => ({ ...slots.get(name).options.inject(), actions, useStore: select => select(state), wide: true, onDismiss() {} })
  const render = name => slots.get(name).component(props(name))
  return { React, c, calls, opened, replaced, slots, state, storage, timers, actions, props, render,
    setFetch: fn => { queued = fn }, dispose: () => disposers.reverse().forEach(fn => fn()) }
}
const text = node => typeof node === 'string' ? node : (node?.children || []).flat(Infinity).map(text).join(' ')
test('current Desktop has a native settings section and More reuses it without opening a browser', () => {
  const f = fixture({ settings: true, desktop: true })
  const options = f.slots.get('settings.section').options
  assert.equal(options.label(), '手机连接')
  assert.equal(f.slots.get('settings.section.icon').options.id, options.id)
  assert.match(text(f.render('shell.overlay')), /设置 → 手机连接/)
  assert.equal(f.calls.length, 0)
  f.render('sidebar.panellist.actions').props.onClick()
  assert.equal(f.state.panel, true)
  assert.equal(f.opened.length, 0)
  assert.equal(f.calls.length, 0)
  f.actions.closePanel()
  assert.equal(f.state.panel, false)
  f.dispose()
  assert.equal(f.slots.size, 0)
})
test('local DSH settings expose authorization before any relay purchase and never launch the gateway console', () => {
  const f = fixture({ settings: true, desktop: true })
  let view = { page: 'home', excluded: [], form: {}, data: {
    running: true, upstream: true, ips: [], keys: [], devices: [], local: false,
  } }
  f.React.useRef = current => ({ current })
  f.React.useState = () => [view, next => { view = next }]
  f.React.useEffect = () => {}
  const pane = () => f.render('settings.section')
  const buttons = node => node?.tag === 'button' ? [node] : (node?.children || []).flat(Infinity).flatMap(buttons)
  const click = label => buttons(pane()).find(b => text(b).includes(label)).props.onClick()
  assert.doesNotMatch(text(pane()), /我的设备/)
  view.data.local = true
  click('我的设备')
  assert.equal(view.page, 'owner')
  view.tree = { configured: false }
  assert.match(text(pane()), /规划我的设备.*从这台电脑开始.*已有其他管理电脑.*添加电脑/)
  assert.equal(buttons(pane()).filter(b => b.props.onClick && /显示配对码|连接手机/.test(text(b))).length, 1)
  assert.match(text(pane()), /创建我的设备树.*仅在本地创建.*加入已有设备树/)
  view.tree = { configured: true, account: 'a', host: 'h', hosts: [{id: 'h', name: 'Desk', urls: []}], devices: [],
    billing: { manual: true, known: true, available: 0, hosts: [{id: 'h', capacity: 3}], orders: [] } }
  assert.match(text(pane()), /连接手机.*添加电脑.*我的电脑.*手机与浏览器.*中转资格/)
  assert.doesNotMatch(text(pane()), /本人授权码|12 位授权码/)
  click('＋'); click('＋')
  assert.equal(buttons(pane()).find(b => text(b).includes('＋')).props.disabled, true)
  assert.match(text(pane()), /开通中转 · ¥15/)
  view.tree.roster = { soleComputer: true }
  assert.match(text(pane()), /找不到手机里已连接的其他电脑.*其他已连接电脑/s)
  view.tree.roster = { soleComputer: false }
  view.tree.canRename = true
  view.tree.upgrade = { id: 'proposal', phone: '旧手机', computer: '笔记本', device: '00abcdef', target: '1234abcdef', until: Date.now()+60000 }
  assert.match(text(pane()), /核对旧版设备与中转.*旧手机.*ABCDEF.*笔记本.*不扣费.*确认升级并开启中转/s)
  delete view.tree.upgrade
  view.tree.name = '我的工作树'
  view.tree.devices.push({ id: 'first', role: 'manager', name: '我的手机' })
  assert.match(text(pane()), /我的工作树.*修改设备树名称.*建议不超过 4 个字.*控制设备名称/)
  assert.equal(buttons(pane()).filter(b => text(b).includes('保存名称')).length, 3)
  view.tree.hosts.push(...['2', '3', '4'].map(id => ({ id, name: '主机' + id, urls: [] })))
  const plan = { id: 'a'.repeat(16), active: true, renewable: 2, expiresAt: Date.now() + 86400000,
    seats: view.tree.hosts.slice(0, 3).map(host => ({ id: 'seat-' + host.id, host: host.id })) }
  view.tree.billing.services = [plan]
  const switches = () => buttons(pane()).filter(b => b.props.role === 'switch')
  assert.match(text(pane()), /中转资格.*资格 1 · 3\/3 台.*主机分配.*Desk.*主机2.*主机3.*主机4/s)
  assert.deepEqual(switches().map(b => b.props['aria-checked']), ['true', 'true', 'true', 'false'])
  assert.equal(switches()[3].props.disabled, true)
  assert.equal(buttons(pane()).filter(b => text(b).includes('增购 3 个名额')).length, 1)
  switches()[0].props.onClick()
  assert.match(text(pane()), /释放「Desk」的名额.*到期日.*局域网配对/s)
  assert.equal(switches()[0].props['aria-checked'], 'true')
  click('取消')
  assert.doesNotMatch(text(pane()), /释放「Desk」/)
  plan.seats.pop()
  assert.equal(switches()[3].props.disabled, false)
  assert.doesNotMatch(text(pane()), /增购/)
  view.tree.billing.services.push({ ...plan, id: 'b'.repeat(16), seats: [] })
  switches()[3].props.onClick()
  assert.match(text(pane()), /为「主机4」开启中转.*无需付费.*使用资格 1.*使用资格 2/s)
  click('取消')
  assert.equal(f.calls.length, 0)
  view.page = 'pair'
  view.data.ips = ['192.168.0.2']
  view.code = { pairId: 'qr' }
  view.pair = { id: 'qr', status: 'waiting', name: 'Test', device: 'fedcba', role: 'manager' }
  assert.match(text(pane()), /Test 请求连接.*FEDCBA.*允许并设为管理设备/)
  view.pair.roster = { soleController: true, controllers: 1 }
  view.pair.known = true
  view.pair.upgrade = true
  assert.match(text(pane()), /唯一的控制设备.*允许并设为管理设备/)
  view.pair.upgrade = false
  assert.match(text(pane()), /沿用原有权限.*允许连接/)
  view.pair.known = false
  view.pair.role = 'personal'
  assert.match(text(pane()), /允许并设为普通设备/)
  view.pair.join = true
  assert.match(text(pane()), /允许加入/)
  assert.equal(f.opened.length, 0)
  assert.equal(f.calls.length, 0)
})
test('desktop phone settings keep uncommon actions one level down and diagnostics only prepare a draft', () => {
  const f = fixture({ settings: true, desktop: true })
  // Supply the outcome of polling directly. Only exercise the synchronous
  // view and navigation, never start a network request or a real timer.
  let view = { page: 'home', excluded: [], messages: [], form: {}, data: {
    running: true, upstream: true, ips: ['192.168.10.1'], port: 8787, keys: [], devices: [],
    relay: { configured: true, enabled: true, canManageDevices: true, encryptedAllowed: true, phase: 'reconnecting' },
  } }
  f.React.useRef = current => ({ current })
  f.React.useState = () => [view, next => { view = next }]
  f.React.useEffect = () => {}
  const pane = () => f.render('settings.section')
  const buttons = node => node?.tag === 'button' ? [node] : (node?.children || []).flat(Infinity).flatMap(buttons)
  function click(label) {
    const button = buttons(pane()).find(b => b.props['aria-label'] === label || text(b).includes(label))
    assert.ok(button, label)
    button.props.onClick()
  }
  assert.match(text(pane()), /重连中/)
  assert.doesNotMatch(text(pane()), /Cloudflare/)
  view.data.local = true
  view.data.cloudflare = { phase: 'off' }
  click('Cloudflare 隧道')
  click('已有域名')
  assert.match(text(pane()), /127\.0\.0\.1:18787/)
  assert.match(text(pane()), /仅允许端到端加密/)
  assert.match(text(pane()), /开启本机入口/)
  click('免账号临时隧道')
  assert.match(text(pane()), /开启临时隧道/)
  assert.match(text(pane()), /不提供端到端加密/)
  view.data.cloudflare = { phase: 'registered', url: 'https://test-only.trycloudflare.com' }
  assert.match(text(pane()), /等待手机连接/)
  assert.match(text(pane()), /关闭临时隧道/)
  view.data.cloudflare.reached = true
  assert.match(text(pane()), /手机已通过验证/)
  click('返回')
  assert.doesNotMatch(text(pane()), /浏览器打开|重置主机身份|轮换共享令牌|限时配对/)
  view.data.relay.phase = 'authorization-inactive'
  assert.match(text(pane()), /授权已失效/)
  click('高级设置')
  for (const name of ['访问密钥', '限时配对', '中转加密设备', '网关端口', '连接诊断', '运行统计']) assert.ok(text(pane()).includes(name))
  click('连接诊断')
  click('带上诊断去反馈')
  assert.equal(view.page, 'feedback')
  assert.match(view.feedback.message, /局域网地址/)
  assert.doesNotMatch(view.feedback.message, /192\.168\.10\.1/)
  for (const expected of ['doctor', 'advanced', 'home']) {
    click('返回')
    assert.equal(view.page, expected)
  }
  assert.equal(f.calls.length, 0)
  assert.equal(f.opened.length, 0)
  f.dispose()
})

test('pairing diagnosis previews the selected LAN scope, requires confirmation and keeps reports private', async () => {
  const f = fixture({ settings: true, desktop: true })
  const ip = '192.168.66.122'
  let view = { page: 'pair', excluded: [], form: {}, messages: [], code: { matrix: [] }, data: {
    running: true, upstream: true, ips: [ip], port: 8788, local: true, devices: [], keys: [],
  } }
  f.c.document = { hidden: false }
  f.React.useRef = current => ({ current })
  f.React.useState = () => [view, next => { view = next }]
  f.React.useEffect = () => {}
  const pane = () => f.render('settings.section')
  const buttons = node => node?.tag === 'button' ? [node] : (node?.children || []).flat(Infinity).flatMap(buttons)
  const click = label => buttons(pane()).find(b => b.props['aria-label'] === label).props.onClick()
  click('扫码没反应？检查连接')
  assert.equal(view.page, 'doctor')
  assert.equal(view.code, null)
  const item = { ip, name: 'wlan0', engine: 'firewalld', profile: 'public', cidr: '192.168.66.0/24', ticket: 'opaque-value', status: 'missing' }
  view.lanReport = { port: 8788, adapters: [item] }
  click('放行 TCP 8788')
  assert.match(text(pane()), /长期允许 192\.168\.66\.0\/24 访问 192\.168\.66\.122 的 TCP 8788/)
  click('取消')
  assert.equal(f.calls.length, 0)
  f.setFetch(async () => ({ ok: true, json: async () => ({ ok: true, port: 8788, adapters: [
    { ...item, ticket: undefined, status: 'allowed', applied: true }
  ] }) }))
  click('放行 TCP 8788')
  click('确认放行 TCP 8788')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.calls.length, 1)
  assert.deepEqual(JSON.parse(f.calls[0][1].body), { action: 'lanAllow', ticket: 'opaque-value', confirm: true, excluded: [] })
  assert.match(text(pane()), /已放行并核对/)
  assert.doesNotMatch(text(pane()), /确认放行/)
  click('带上诊断去反馈')
  assert.match(view.feedback.message, /已有相关放行规则/)
  assert.doesNotMatch(view.feedback.message, /192\.168\.|wlan0|opaque-value/)
  view.page = 'network'
  click('检查局域网连接')
  click('返回')
  assert.equal(view.page, 'network')
  f.dispose()
})

test('More owns the entry; first-use notice explains its permanent path without requests or a session panel', () => {
  const f = fixture()
  assert.ok(f.slots.has('sidebar.panellist.actions'))
  assert.equal(f.render('sidebar.footer.action'), null)
  assert.equal(f.state.notice, true)
  assert.match(text(f.render('shell.overlay')), /更多 → 手机连接/)
  assert.equal(f.calls.length + f.opened.length, 0)
  assert.doesNotMatch(source, /sidebarRight|createElement\('iframe'|session\/list/)
  const notice = f.render('shell.overlay')
  notice.children.at(-1).children.at(-1).props.onClick()
  assert.equal(f.state.notice, false)
  assert.equal(fixture({ storage: f.storage }).state.notice, false)
  const old = fixture({ more: false })
  assert.ok(old.render('sidebar.footer.action'))
  assert.doesNotMatch(text(old.render('shell.overlay')), /更多 →/)
})
test('Web click opens synchronously despite noopener null; thrown failures remain retryable', async () => {
  const f = fixture()
  await f.props('sidebar.panellist.actions').openConsole(f.actions)
  assert.deepEqual(f.opened, [['/remote/admin/#remote/devices', '_blank', 'noopener,noreferrer']])
  assert.equal(f.calls.length, 0)
  assert.equal(f.state.notice, false)
  const blocked = fixture({ blocked: true })
  await blocked.props('sidebar.panellist.actions').openConsole(blocked.actions)
  assert.equal(blocked.state.error, true)
  assert.equal(blocked.state.notice, true)
  assert.equal(blocked.storage.size, 0)
})
test('Desktop asks the authenticated host only on click and accepts external-handler null without storing credentials', async () => {
  const f = fixture({ desktop: true })
  await f.props('sidebar.panellist.actions').openConsole(f.actions)
  assert.equal(f.calls[0][0], '/remote/admin/api/browser-launch')
  assert.equal(f.calls[0][1].method, 'POST')
  assert.equal(f.calls[0][1].credentials, 'same-origin')
  assert.equal(f.calls[0][1].headers['x-dsh-remote-client'], 'entry')
  assert.equal(f.opened.length, 1)
  assert.equal(f.state.error, false)
  assert.deepEqual([...f.storage.values()], ['1'])
  for (const url of ['javascript:alert(1)', 'https://other.invalid/#dsh-remote-connect', 'http://127.0.0.1:12/other#dsh-remote-connect']) {
    const bad = fixture({ desktop: true })
    bad.setFetch(async () => ({ ok: true, json: async () => ({ ok: true, url }) }))
    await bad.props('sidebar.panellist.actions').openConsole(bad.actions)
    assert.equal(bad.opened.length, 0); assert.equal(bad.state.notice, true)
  }
})
test('repeated launches coalesce; unload aborts and ignores a late host response', async () => {
  const f = fixture({ desktop: true }); let resolve
  f.setFetch(() => new Promise(done => { resolve = done }))
  const launch = f.props('sidebar.panellist.actions').openConsole(f.actions)
  await f.props('sidebar.panellist.actions').openConsole(f.actions)
  assert.equal(f.calls.length, 1)
  f.dispose()
  assert.equal(f.calls[0][1].signal.aborted, true)
  resolve({ ok: true, json: async () => ({ ok: true, url: 'http://127.0.0.1:12345/?token=fixture#dsh-remote-connect' }) })
  await launch
  assert.equal(f.opened.length, 0); assert.equal(f.storage.size, 0)
})
test('only the exact authenticated browser landing navigates to the fixed console', () => {
  const f = fixture({ hash: '#dsh-remote-connect' })
  assert.deepEqual(f.replaced, ['/remote/admin/#remote/devices'])
  assert.equal(f.slots.size, 0)
  assert.equal(fixture({ hash: '#dsh-remote-connect-other' }).replaced.length, 0)
  assert.equal(fixture({ desktop: true, hash: '#dsh-remote-connect' }).replaced.length, 0)
})
