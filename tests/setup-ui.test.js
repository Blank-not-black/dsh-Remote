'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// 最小 DOM 执行真实组件，验证交互和网络请求，不依赖 UI 文本源码匹配。
class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.hidden = false; this.disabled = false; this.attrs = {}; this._text = ''; this._value = '' }
  append(...nodes) {
    for (const node of nodes) {
      if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node)
      node.parent = this; this.children.push(node)
    }
  }
  insertBefore(node,before) {
    if(node.parent)node.parent.children=node.parent.children.filter(child=>child!==node)
    const index=this.children.indexOf(before)
    node.parent=this
    if(index<0)this.children.push(node);else this.children.splice(index,0,node)
  }
  replaceChildren(...nodes) { this.children.forEach(node => { node.parent = null }); this.children = []; this._text = ''; this.append(...nodes) }
  set textContent(value) { this.replaceChildren(); this._text = value }
  get textContent() { return this._text + this.children.map(node => node.textContent).join('') }
  set innerHTML(value) { this.replaceChildren(); this.html = value }
  setAttribute(key, value) { this.attrs[key] = value }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  get visible() { return !this.hidden && (!this.parent || this.parent.visible) }
  focus() { this.focused = true }
  click() { if (!this.disabled) return Promise.all((this.listeners.click || []).map(fn => fn())) }
  get options() { return this.children }
  get value() { return this._value || (this.tagName === 'select' ? this.children[0]?.value || '' : '') }
  set value(value) { this._value = value }
}
const flush = () => new Promise(resolve => setImmediate(resolve))
const healthy = { mode: 'gateway', host: '0.0.0.0', port: 8787, lanIPs: ['192.168.1.8', '100.64.1.8'], token: 'private-token', upstream: { reachable: true }, devices: [] }
function harness({ missing = false, fail = false, canStart = true } = {}) {
  const root = new Element('main'), requests = [], codes = [], calls = []
  const window = { I18N: { lang: 'zh' }, qrcode() { return { addData(value) { codes.push(value) }, make() {}, createSvgTag() { return '<svg></svg>' } } } }
  let missingPackage = missing
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/setup.js'), 'utf8'), {
    window, document: { createElement: tag => new Element(tag) }, URLSearchParams, AbortSignal,
    fetch: async (url, options) => {
      requests.push({ url, ...options })
      if (fail) throw Error('network failure')
      return url.includes('.apk') ? new Response(null, { status: missingPackage ? 404 : 200,
        headers: { 'content-length': '2097152', 'content-type': 'application/vnd.android.package-archive' } })
        : Response.json({ version: '0.8.0-rc.6', apkUrl: 'https://untrusted.invalid/app.apk' })
    }
  })
  const setup = window.DshSetup.mount(root, { base: '/remote/', canStart,
    start: () => calls.push('start'), console: () => calls.push('console'), deviceKey: () => calls.push('key') })
  function all(el = root) { return [el, ...el.children.flatMap(child => all(child))] }
  const find = (tag, text) => all().find(el => el.tagName === tag && el.textContent === text)
  return { root, setup, requests, codes, calls, find, all, window, available() { missingPackage = false } }
}

test('首次引导只探测本机包，展示体积，下载不会误报连接完成', async () => {
  const h = harness(); h.setup.update(healthy); await flush()
  assert.equal(h.root.children[0].open, true)
  assert.deepEqual(h.requests.map(r => r.url), ['/remote/dsh-remote.apk', '/remote/update.json?local=setup'])
  assert.equal(h.requests[0].method, 'HEAD')
  const link = h.find('a', '下载到当前设备')
  assert.equal(link.hidden, false); assert.equal(link.href, '/remote/dsh-remote.apk')
  assert.match(h.root.textContent, /0.8.0-rc.6 · 2.0 MB/)
  await link.click()
  assert.match(h.root.textContent, /已请求浏览器下载/)
  assert.match(h.root.textContent, /等待手机连接/)
  assert.doesNotMatch(h.root.textContent, /已检测到手机或浏览器在线/)
  assert.equal(h.requests.length, 2, '不预先把整个 APK 拉进浏览器内存')
})

test('下载码不含凭据，连接码由用户主动显示，并随地址和令牌更新', async () => {
  const h = harness(); h.setup.update(healthy); await flush()
  assert.equal(h.codes.length, 0, '未点击时不暴露连接码')
  await h.find('button', '用手机扫码下载').click()
  assert.equal(h.codes.at(-1), 'http://192.168.1.8:8787/dsh-remote.apk')
  assert.doesNotMatch(h.codes.at(-1), /token/)
  const select = h.all().find(el => el.tagName === 'select')
  assert.equal(select.attrs['aria-label'], '仅用于下载安装包的地址')
  select.value = 'http://100.64.1.8:8787'
  select.listeners.change[0]()
  assert.equal(h.codes.at(-1), select.value + '/dsh-remote.apk')
  await h.find('button', '已有 App，显示连接二维码').click()
  assert.equal(select.visible, false)
  assert.equal(h.all().filter(el => el.className === 'setup-qr' && el.visible).length, 1)
  const pair = new URL(h.codes.at(-1))
  assert.equal(pair.protocol, 'dshremote:'); assert.equal(pair.searchParams.get('token'), 'private-token')
  assert.deepEqual(pair.searchParams.getAll('server'), ['http://192.168.1.8:8787', 'http://100.64.1.8:8787'])
  h.setup.update({ ...healthy, token: 'rotated' })
  assert.equal(new URL(h.codes.at(-1)).searchParams.get('token'), 'rotated')
  const generated = h.codes.length
  for (let i = 0; i < 5; i++) h.setup.update({ ...healthy, token: 'rotated' })
  assert.equal(h.codes.length, generated, '状态轮询不反复生成相同二维码')
  h.setup.update({ ...healthy, mode: 'plugin', gatewayRunning: false })
  assert.ok(h.all().filter(el => el.className === 'setup-qr').every(el => el.hidden))
})

test('无 APK 或网络错误时提供重试；恢复后再显示下载入口', async () => {
  for (const options of [{ missing: true }, { fail: true }]) {
    const h = harness(options); h.setup.update(healthy); await flush()
    assert.equal(h.find('a', '下载到当前设备').hidden, true)
    assert.equal(h.find('button', '用手机扫码下载').disabled, true)
    assert.match(h.root.textContent, /未附带可下载的 APK，或请求失败/)
    assert.equal(h.find('button', '重新检查安装包').disabled, false)
  }
  const h = harness({ missing: true }); h.setup.update(healthy); await flush()
  h.available(); await h.find('button', '重新检查安装包').click(); await flush()
  assert.equal(h.find('a', '下载到当前设备').hidden, false)
})

test('管理页在线不算手机成功，真实手机连接才确认；已有用户默认收起', async () => {
  const h = harness()
  h.setup.update({ ...healthy, devices: [{ kind: 'admin', online: true }] }); await flush()
  assert.match(h.root.textContent, /等待手机连接/)
  h.setup.update({ ...healthy, devices: [{ kind: 'app', online: true }] })
  assert.match(h.root.textContent, /已检测到手机或浏览器在线/)
  const existing = harness(); existing.setup.update({ ...healthy, devices: [{ kind: 'web', online: true }] })
  assert.equal(existing.root.children[0].open, false)
})

test('设备密钥模式不发共享令牌码；无可达地址或认证失败时阻止配对', async () => {
  const h = harness(); h.setup.update({ ...healthy, deviceKeys: { enabled: true } }); await flush()
  await h.find('button', '添加设备并配对').click()
  assert.deepEqual(h.calls, ['key']); assert.equal(h.codes.length, 0)
  for (const changes of [{ lanIPs: [] }, { host: '127.0.0.1' }, { gatewayAuthError: 'wrong token' }]) {
    h.setup.update({ ...healthy, ...changes })
    assert.equal(h.find('button', '显示连接二维码').disabled, true)
    assert.equal(h.find('button', '用手机扫码下载').disabled, true)
  }
  await h.find('button', '打开控制台').click()
  assert.equal(h.calls.at(-1), 'console', '认证失败不能变成启动或停止操作')
  h.setup.update({ ...healthy, mode: 'plugin', gatewayRunning: true })
  await h.find('button', '打开控制台').click()
  assert.equal(h.calls.at(-1), 'console', '管理状态不可用时不能误停已运行网关')
})

test('网关停用时仍可下载；只有插件页可启动网关；切换语言保留地址控件', async () => {
  const h = harness(); h.setup.update({ ...healthy, mode: 'plugin', gatewayInstalled: true }); await flush()
  assert.equal(h.find('a', '下载到当前设备').hidden, false)
  await h.find('button', '启动网关').click(); assert.deepEqual(h.calls, ['start'])
  h.window.I18N.lang = 'en'; h.setup.update(healthy)
  assert.ok(h.find('button', 'Show connection QR'))
  assert.match(h.root.textContent, /Package on this host/)
  assert.equal(h.all().filter(el => el.tagName === 'select').length, 1)
  const standalone = harness({ canStart: false }); standalone.setup.update({ mode: 'plugin' }); await flush()
  assert.equal(standalone.find('button', '启动网关'), undefined)
})

test('分步引导保留手动步骤，继续配对不伪造连接结果，离开时清除二维码', async () => {
  const h=harness();h.setup.update(healthy);await flush()
  const steps=h.all().filter(el=>el.tagName==='li')
  assert.deepEqual(steps.map(el=>el.hidden),[true,false,true])
  await h.find('button','已有 App，显示连接二维码').click()
  assert.deepEqual(steps.map(el=>el.hidden),[true,true,false])
  assert.equal(h.find('button','隐藏连接二维码').focused, true)
  assert.equal(h.codes.length, 1)
  h.setup.update(healthy)
  assert.deepEqual(steps.map(el=>el.hidden),[true,true,false])
  assert.match(h.root.textContent,/等待手机连接/)
  await h.find('button','返回下载').click()
  h.setup.show(2)
  assert.ok(h.all().filter(el=>el.className==='setup-qr').every(el=>el.hidden))
  await h.find('button','显示连接二维码').click()
  h.setup.conceal()
  assert.ok(h.all().filter(el=>el.className==='setup-qr').every(el=>el.hidden))
})

test('快捷配对导入所有已启用地址，链路本地排后，下载和网页地址不改变配对', async () => {
  const h = harness(), saved = new Map()
  h.window.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
  const state = { ...healthy, hostname: 'pc', token: 'fixture+&=', lanIPs: [
    '169.254.1.2', '172.31.1.1', '192.168.1.20', '192.168.1.84', '192.168.1.20', '127.0.0.1', '0.0.0.0'
  ] }
  h.setup.update(state); await flush()
  h.setup.show(2)
  assert.equal(h.find('button', '显示连接二维码').focused, true)
  assert.equal(h.find('strong', '一次配对 · 已启用 4 个地址').visible, true)
  await h.find('button', '显示连接二维码').click()
  const servers = () => new URL(h.codes.at(-1)).searchParams.getAll('server')
  const addresses = ['172.31.1.1', '192.168.1.20', '192.168.1.84', '169.254.1.2'].map(ip => 'http://' + ip + ':8787')
  assert.deepEqual(servers(), addresses)
  assert.match(h.root.textContent, /包含 4 个地址/)
  assert.deepEqual(new URL(h.codes.at(-1)).searchParams.getAll('token'), [state.token])
  assert.ok(!h.root.textContent.includes(state.token))
  const select = h.all().find(el => el.tagName === 'select')
  assert.equal(select.visible, false)
  await h.find('button', '先用手机版网页').click()
  assert.equal(select.visible, true)
  assert.equal(select.attrs['aria-label'], '仅用于打开网页版的地址')
  select.value = addresses[2]; select.listeners.change[0]()
  assert.equal(h.codes.at(-1), addresses[2] + '/')
  await h.find('button', '显示连接二维码').click()
  assert.equal(select.visible, false)
  assert.deepEqual(servers(), addresses)
  h.window.DshSetup.saveManualHostIPs(state, ['home.test'])
  h.window.DshSetup.saveEnabledHostIPs(state, ['192.168.1.84', 'home.test'])
  h.setup.update(state)
  assert.deepEqual(servers(), [addresses[2], 'http://home.test:8787'])
  h.window.DshSetup.saveEnabledHostIPs(state, ['192.168.1.20'])
  h.setup.update(state)
  assert.equal(select.value, addresses[1])
  assert.deepEqual(servers(), [addresses[1]])
  await h.find('button', '先用手机版网页').click()
  assert.equal(h.codes.at(-1), addresses[1] + '/')
  assert.ok(![...saved.values()].join('').includes(state.token))
})

test('只有链路本地地址也能连接，发现常规地址后更新默认值并保留备用地址', async () => {
  const h = harness()
  h.setup.update({ ...healthy, lanIPs: ['169.254.1.2'] }); await flush()
  h.setup.show(2)
  await h.find('button', '显示连接二维码').click()
  assert.deepEqual(new URL(h.codes.at(-1)).searchParams.getAll('server'), ['http://169.254.1.2:8787'])
  h.setup.update({ ...healthy, lanIPs: ['169.254.1.2', '10.1.2.3'] })
  assert.deepEqual(new URL(h.codes.at(-1)).searchParams.getAll('server'),
    ['http://10.1.2.3:8787', 'http://169.254.1.2:8787'])
})

test('快捷连接码用随包编码器生成后，扫码可还原四个地址和一份凭据', async () => {
  const h = harness()
  const qr = require('../public/qrcode.min.js')(0, 'M')
  h.window.qrcode = () => qr
  h.setup.update({ ...healthy, token: 'test+encoded/&=', hostname: 'PC-12.corp.example', pairingHostId: 'a'.repeat(32),
    lanIPs: ['169.254.1.2', '172.31.1.1', '192.168.1.20', '192.168.1.84'] })
  await flush()
  h.setup.show(2)
  await h.find('button', '显示连接二维码').click()
  const n = qr.getModuleCount(), scale = 5, width = (n + 8) * scale
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255)
  for (let y = 0; y < n * scale; y++) {
    for (let x = 0; x < n * scale; x++) {
      if (!qr.isDark(Math.floor(y / scale), Math.floor(x / scale))) continue
      const pixel = ((y + 4 * scale) * width + x + 4 * scale) * 4
      rgba.fill(0, pixel, pixel + 3)
    }
  }
  const decoded = require('../public/jsqr.min.js')(rgba, width, width)
  assert.ok(decoded)
  const link = new URL(decoded.data)
  assert.equal(link.protocol, 'dshremote:')
  assert.deepEqual(link.searchParams.getAll('token'), ['test+encoded/&='])
  assert.equal(link.searchParams.get('hostId'), 'a'.repeat(32))
  assert.equal(link.searchParams.get('localName'), 'pc-12.local')
  assert.doesNotMatch(link.href, /corp\.example/)
  assert.deepEqual(link.searchParams.getAll('server'), ['http://172.31.1.1:8787', 'http://192.168.1.20:8787',
    'http://192.168.1.84:8787', 'http://169.254.1.2:8787'])
})

test('V1 迁移保留旧选择，此后新接口自动加入，隐藏的地址可一键恢复', async () => {
  const h = harness()
  const st = { ...healthy, hostname: 'pc', pairingHostId: 'b'.repeat(32) }
  const scope = 'pc|0.0.0.0'
  const saved = new Map([['dshAdminEnabledHostIPsV1', JSON.stringify({ [scope]: [st.lanIPs[1]] })]])
  h.window.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
  h.setup.update({ ...st, lanIPs: [] }); await flush()
  assert.equal(saved.has('dshAdminExcludedHostIPsV2'), false)
  h.setup.update(st)
  assert.deepEqual(JSON.parse(saved.get('dshAdminExcludedHostIPsV2'))[scope], [st.lanIPs[0]])
  const all = h.find('button', '启用全部当前地址')
  assert.equal(all.visible, true)
  assert.match(h.root.textContent, /未启用的地址：192\.168\.1\.8/)
  await h.find('button', '已有 App，显示连接二维码').click()
  const query = () => new URL(h.codes.at(-1)).searchParams
  assert.deepEqual(query().getAll('server'), ['http://100.64.1.8:8787'])
  assert.deepEqual(query().getAll('exclude'), ['192.168.1.8'])
  const changed = { ...st, lanIPs: [st.lanIPs[0], '10.1.2.3', '10.1.2.4'] }
  h.setup.update(changed)
  assert.deepEqual(query().getAll('server'), ['http://10.1.2.3:8787', 'http://10.1.2.4:8787'])
  assert.equal(h.find('strong', '一次配对 · 已启用 2 个地址').visible, true)
  await all.click()
  assert.deepEqual(query().getAll('server'), changed.lanIPs.map(ip => 'http://' + ip + ':8787'))
  assert.deepEqual(query().getAll('exclude'), [])
  assert.equal(all.visible, false)
  assert.ok(![...saved.values()].join('').includes(st.token))
})

test('V1 部分或全部旧地址已消失时提示重置并纳入新地址，后续遵守 V2 排除', async () => {
  for (const previous of [['100.64.1.8', '192.168.0.2'], ['192.168.0.2']]) {
    const h = harness(), st = { ...healthy, hostname: 'pc' }, scope = 'pc|0.0.0.0'
    const saved = new Map([['dshAdminEnabledHostIPsV1', JSON.stringify({ [scope]: previous })]])
    h.window.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
    h.setup.update(st); await flush()
    const notice = h.all().find(el => el.tagName === 'p' && el.textContent.includes('旧版筛选已重置'))
    assert.equal(notice.visible, true)
    assert.deepEqual(JSON.parse(saved.get('dshAdminExcludedHostIPsV2'))[scope], [])
    await h.find('button', '已有 App，显示连接二维码').click()
    assert.deepEqual(new URL(h.codes.at(-1)).searchParams.getAll('server'), st.lanIPs.map(ip => 'http://' + ip + ':8787'))
    h.window.DshSetup.saveEnabledHostIPs(st, [st.lanIPs[0]])
    h.setup.update({ ...st, lanIPs: [st.lanIPs[1], '192.168.2.5'] })
    assert.equal(notice.visible, false)
    assert.deepEqual(new URL(h.codes.at(-1)).searchParams.getAll('server'), ['http://192.168.2.5:8787'])
    assert.deepEqual(new URL(h.codes.at(-1)).searchParams.getAll('exclude'), [st.lanIPs[1]])
  }
})

test('同名主机的多实例分别保存手动地址与排除项，默认实例兼容旧键', async () => {
  const h = harness(), saved = new Map()
  h.window.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
  const api = h.window.DshSetup
  const before = { ...healthy, hostname:'pc' }
  const main = { ...before, instance:'default' }
  const second = { ...before, instance:'p-' + 'a'.repeat(24) }
  api.saveManualHostIPs(before, ['first.test'])
  api.saveEnabledHostIPs(before, [before.lanIPs[0], 'first.test'])
  assert.deepEqual([...api.enabledHostIPs(main)], [before.lanIPs[0], 'first.test'])
  assert.deepEqual([...api.enabledHostIPs(second)], before.lanIPs)
  api.saveManualHostIPs(second, ['second.test'])
  api.saveEnabledHostIPs(second, [before.lanIPs[1], 'second.test'])
  assert.deepEqual([...api.enabledHostIPs(second)], [before.lanIPs[1], 'second.test'])
  assert.deepEqual([...api.enabledHostIPs(main)], [before.lanIPs[0], 'first.test'])
  h.setup.update(main); await flush()
  await h.find('button','已有 App，显示连接二维码').click()
  assert.equal(h.codes.length, 1)
  h.setup.update(second)
  assert.equal(h.codes.length, 1)
  assert.ok(h.all().filter(el => el.className === 'setup-qr').every(el => el.hidden && !el.children.length))
})

test('关闭的接口暂时消失不丢失排除项；只剩关闭地址时不静默重启用或生成空码', async () => {
  const h = harness(), saved = new Map()
  h.window.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
  const st = { ...healthy, hostname: 'pc' }
  const api = h.window.DshSetup
  api.saveEnabledHostIPs(st, [st.lanIPs[0]])
  const other = { ...st, lanIPs: ['192.168.1.8', '10.1.2.3'] }
  api.saveEnabledHostIPs(other, ['10.1.2.3'])
  h.setup.update(st); await flush()
  h.setup.show(2)
  assert.equal(h.find('button', '显示连接二维码').disabled, true)
  assert.equal(h.codes.length, 0)
  h.setup.update({ ...other, lanIPs: [...other.lanIPs, st.lanIPs[1]] })
  await h.find('button', '显示连接二维码').click()
  const q = new URL(h.codes.at(-1)).searchParams
  assert.deepEqual(q.getAll('exclude').sort(), [...st.lanIPs].sort())
  assert.deepEqual(q.getAll('server'), ['http://10.1.2.3:8787'])
  h.setup.update({ ...st, deviceKeys: { enabled: true } })
  h.setup.update(healthy)
  assert.ok(h.all().filter(el => el.className === 'setup-qr').every(el => el.hidden && !el.children.length))
})

test('二维码仅接受合法主机标识、首段主机名和已排除的 IPv4', () => {
  const h = harness()
  h.window.localStorage = { getItem: key => key === 'dshAdminExcludedHostIPsV2'
    ? JSON.stringify({ 'pc|0.0.0.0': ['10.1.2.3', '10.1.2.3', 'bad.example', '192.168.5.256', '01.1.1.1', '0.0.0.0', '127.0.0.2'] }) : null }
  const api = h.window.DshSetup
  const query = st => new URL(api.pairingUrl('token', ['http://192.168.1.8:8787'], st)).searchParams
  const invalid = query({ ...healthy, hostname: 'pc', pairingHostId: 'a'.repeat(32) + '&token=oops' })
  assert.deepEqual(invalid.getAll('exclude'), ['10.1.2.3'])
  assert.equal(invalid.has('hostId'), false)
  assert.equal(invalid.has('localName'), false)
  assert.deepEqual(invalid.getAll('token'), ['token'])
  for (const hostname of ['_bad', '-bad', 'x'.repeat(64), 'bad-', '', null]) {
    assert.equal(query({ ...healthy, hostname, pairingHostId: 'b'.repeat(32) }).has('localName'), false)
  }
})

test('独立设备码与向导共用地址和主机标识，轮询更新地址，设备密钥失效后销毁二维码', () => {
  const h = harness(), saved = new Map(), api = h.window.DshSetup
  h.window.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
  const st = { ...healthy, hostname: 'pc', pairingHostId: 'b'.repeat(32),
    deviceKeys: { enabled: true, entries: [{ token: 'device-only' }] } }
  api.saveEnabledHostIPs(st, [st.lanIPs[1]])
  const admin = fs.readFileSync(path.join(__dirname, '../public/admin.js'), 'utf8')
  const nodes = { 'pair-qr': {}, 'pair-box': { classList: { add() {}, remove() {} } }, 'pair-hint': {} }
  const ctx = vm.createContext({ window: h.window, $: id => nodes[id], t: (key, data) => data?.count || key,
    qrToken: 'device-only', qrLabel: '', qrShown: true, shownToken: 'shared' })
  vm.runInContext(admin.slice(admin.indexOf('const { validManualHost,'), admin.indexOf('const setup = window.DshSetup')) +
    admin.slice(admin.indexOf('function pairTarget'), admin.indexOf('async function setNote')), ctx)
  ctx.renderQr(st)
  assert.equal(h.codes.at(-1), api.pairingUrl('device-only', ['http://100.64.1.8:8787'], st))
  assert.ok(!h.codes.at(-1).includes('shared'))
  ctx.renderQr({ ...st, lanIPs: [...st.lanIPs, '10.1.2.3'] })
  assert.equal(nodes['pair-hint'].textContent, '2')
  assert.deepEqual(new URL(h.codes.at(-1)).searchParams.getAll('server'), ['http://100.64.1.8:8787', 'http://10.1.2.3:8787'])
  ctx.renderQr({ ...st, lanIPs: [st.lanIPs[0]] })
  assert.equal(nodes['pair-qr'].innerHTML, '')
  assert.equal(nodes['pair-hint'].textContent, 'pair.noAddress')
  ctx.renderQr({ ...st, deviceKeys: { enabled: true, entries: [] } })
  assert.equal(ctx.qrShown, false)
  assert.equal(ctx.qrToken, '')
  assert.equal(h.codes.length, 2)
})

test('创建设备时先等待旧轮询结束再读取密钥，离开设备页后不自动展示', async () => {
  const admin = fs.readFileSync(path.join(__dirname, '../public/admin.js'), 'utf8')
  const source = admin.slice(admin.indexOf('async function createDeviceKey'), admin.indexOf('async function editDeviceKeyNote'))
  for (const active of [true, false]) {
    let finish, reads = 0, codes = 0
    const ctx = vm.createContext({
      $:()=>({value:'7'}), token: 'fixture', deviceKeyBusy: false, prompt: () => 'phone', t: key => key, toast() {},
      window: { DshConsole: { current: () => active ? 'devices' : 'overview' } },
      stateLoadJob: { promise: new Promise(resolve => { finish = resolve }) },
      deviceKeyMutation: async (action, args) => { assert.equal(args.days,7);return { entry: { token: 'device' } } },
      loadState: async () => { reads++ }, showDeviceKeyQr: () => { codes++ }
    })
    vm.runInContext(source, ctx)
    const pending = ctx.createDeviceKey()
    await flush()
    assert.equal(reads, 0)
    finish()
    await pending
    assert.equal(reads, 1)
    assert.equal(codes, active ? 1 : 0)
  }
})
