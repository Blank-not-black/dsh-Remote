'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')

const logicStart = app.indexOf('function parseVersion')
const logicEnd = app.indexOf('function openUpdateSettings', logicStart)

test('App 与网关版本比较支持正式版和 rc 语义', () => {
  const context = {}
  vm.createContext(context)
  vm.runInContext(`${app.slice(logicStart, logicEnd)}
this.behind = isAppBehindGateway
this.ahead = isGatewayBehindApp
this.relation = versionRelation`, context)

  const order = ['0.10.1-rc.5','0.10.1-rc.1-dev.6','0.10.1-rc.1-dev.10','0.10.1-rc.2-dev.1','0.10.1']
  const source = fs.readFileSync(path.join(ROOT,'gateway.js'),'utf8')
  const gateway = vm.runInNewContext(source.slice(source.indexOf('function parseVersion('),source.indexOf('function httpGetJson(')) + ';cmpVersion')
  for (const [index, version] of order.entries()) {
    for (const [other, target] of order.entries()) {
      assert.equal(context.behind(version,target), index < other)
      assert.equal(Math.sign(gateway(version,target)), Math.sign(index-other))
    }
  }
  assert.equal(context.behind('0.6.12', '0.6.13'), true)
  assert.equal(context.behind('0.6.13-rc.1', '0.6.13'), true)
  assert.equal(context.behind('0.6.13', '0.6.13-rc.2'), false)
  assert.equal(context.behind('0.6.13', '0.6.13'), false)
  assert.equal(context.behind('', '0.6.13'), false)
  assert.equal(context.behind('unknown', '0.6.13'), false)

  assert.equal(context.ahead('0.9.2', '0.9.0'), true)
  assert.equal(context.ahead('0.9.3', '0.9.3-rc.2'), true)
  assert.equal(context.ahead('0.9.2', '0.9.2'), false)
  assert.equal(context.ahead('0.9.2', '0.9.3'), false)
  assert.equal(context.ahead('', '0.9.0'), false)
  assert.equal(context.relation('0.9.2', '0.9.2'), '')
  assert.equal(context.relation('0.9.2', '0.9.3'), 'app-behind')
  assert.equal(context.relation('0.9.2', '0.9.0'), 'gateway-behind')
})

test('仅 App 环境读取当前网关 health 版本并按版本对去重提醒', () => {
  assert.match(app, /if \(!CAP\?\.isNativePlatform\?\.\(\) \|\| !state\.localVersion\) return false/)
  assert.match(app, /const gatewayVersion = String\(health\?\.version \|\| ''\)\.trim\(\)/)
  assert.match(app, /state\.warnedGatewayVersions\.has\(warningKey\)/)
  assert.match(app, /void versionReady\.then\(\(\) => maybeWarnVersionMismatch\(\{ probe: true \}\)\)/)
  assert.match(app, /await maybeWarnVersionMismatch\(\)/)
  assert.doesNotMatch(app, /await loadLocalVersion\(\)/)
})

test('版本落后弹窗展示 App 和网关版本、双向文案与各自入口', async () => {
  assert.match(html, /id="modal-app-version-warning"[^>]*role="dialog"/)
  assert.match(html, /id="app-version-warning-title"/)
  assert.match(html, /id="app-version-warning-body"/)
  assert.match(html, /id="app-version-warning-hint"/)
  assert.match(html, /id="app-version-current"/)
  assert.match(html, /id="app-version-gateway"/)
  assert.match(html, /id="app-version-later"/)
  assert.match(html, /id="app-version-update"/)
  assert.equal((html.match(/'update\.gatewayBehindTitle'/g) || []).length, 2, '中英文案都要有')
  assert.equal((html.match(/'update\.gatewayBehindAction'/g) || []).length, 2, '中英文案都要有')
  assert.match(app, /showSettingsPage\('about'\)/)
  assert.match(app, /void checkUpdate\(false\)/)
  assert.match(app, /showView\('view-plugins'\)/)

  const calls = []
  const el = () => ({ textContent: '', removeAttribute() {}, focus() {} })
  const elements = {
    'app-version-current': el(), 'app-version-gateway': el(),
    'app-version-warning-title': el(), 'app-version-warning-body': el(),
    'app-version-warning-hint': el(), 'app-version-update': el(),
  }
  const modal = { classList: { hidden: true, add() { this.hidden = true }, remove() { this.hidden = false }, contains() { return this.hidden } } }
  elements['modal-app-version-warning'] = modal
  const show = async (appVersion, gatewayVersion) => {
    const state = {
      localVersion: appVersion,
      server: 'https://gateway.test',
      gatewayHealth: { 'https://gateway.test': { version: gatewayVersion } },
      warnedGatewayVersions: new Set(),
      versionWarningMode: '',
    }
    const sample = { connection: { valid: () => true }, health: state.gatewayHealth[state.server] }
    const context = vm.createContext({
      state, $: id => elements[id],
      CAP: { isNativePlatform: () => true },
      document: { querySelectorAll: () => [] },
      t: key => key,
      setTimeout: fn => fn(),
      getConnectionMonitor: () => ({ current: () => sample, check: async () => {} }),
      showView: view => calls.push(['view', view]),
      openUpdateSettings: () => calls.push(['update']),
      scheduleStartupNotices: () => calls.push(['notices']),
    })
    vm.runInContext(`${app.slice(logicStart, logicEnd)}
this.warn = maybeWarnVersionMismatch
this.close = closeAppVersionWarning`, context)
    const shown = await context.warn()
    return { state, modal, shown, close: context.close, warn: context.warn, sample }
  }

  const behindGateway = await show('0.9.2', '0.9.0')
  assert.equal(behindGateway.shown, true)
  assert.equal(behindGateway.modal.classList.hidden, false)
  assert.equal(behindGateway.state.versionWarningMode, 'gateway-behind')
  assert.equal(elements['app-version-warning-title'].textContent, 'update.gatewayBehindTitle')
  assert.equal(elements['app-version-warning-body'].textContent, 'update.gatewayBehindBody')
  assert.equal(elements['app-version-warning-hint'].textContent, 'update.gatewayBehindHint')
  assert.equal(elements['app-version-update'].textContent, 'update.gatewayBehindAction')
  assert.equal(elements['app-version-gateway'].textContent, 'v0.9.0')
  behindGateway.close(true)
  assert.deepEqual(calls, [['view', 'view-plugins']])

  calls.length = 0
  const behindApp = await show('0.9.2', '0.9.3')
  assert.equal(behindApp.shown, true)
  assert.equal(behindApp.state.versionWarningMode, 'app-behind')
  assert.equal(elements['app-version-warning-title'].textContent, 'update.gatewayAheadTitle')
  assert.equal(elements['app-version-update'].textContent, 'update.checkNow')
  behindApp.close(true)
  assert.deepEqual(calls, [['update']])

  const live = await show('0.10.1-rc.4-dev.9', '0.10.1-rc.4-dev.8')
  assert.equal(live.shown, true)
  live.sample.health = { version: 'unknown' }
  await live.warn()
  assert.equal(modal.classList.hidden, false, 'unavailable health does not establish equality')
  live.sample.health = { version: '0.10.1-rc.4-dev.10' }
  await live.warn()
  assert.equal(live.state.versionWarningMode, 'app-behind')
  assert.equal(elements['app-version-gateway'].textContent, 'v0.10.1-rc.4-dev.10')
  live.sample.health = { version: live.state.localVersion }
  await live.warn()
  assert.equal(modal.classList.hidden, true, 'updated host clears the stale modal')
  assert.equal(live.state.versionWarningMode, '')
  live.sample.health = { version: '0.10.1-rc.4-dev.8' }
  assert.equal(await live.warn(), false, 'same host and version pair remains dismissed')
  live.state.server = 'https://other.test'
  live.sample.connection.valid = () => false
  assert.equal(await live.warn(), false, 'stale connection cannot reopen the warning')
  live.sample.connection.valid = () => true
  assert.equal(await live.warn(), true, 'different host has its own warning')
})

test('启动公告和自动更新检查不会覆盖版本落后提醒', () => {
  assert.match(app, /if \(isAppVersionWarningOpen\(\)\) return/)
  assert.match(app, /if \(!shown && state\.token && !isAppVersionWarningOpen\(\)\) checkUpdate\(true\)/)
  assert.match(app, /scheduleStartupNotices\(\)/)
})

test('侧栏显示当前客户端版本，并将手动检查定位到版本设置', async () => {
  const calls = []
  const elements = {
    'group-drawer-version': {},
    'update-desc': {},
    'settings-update-row': { scrollIntoView: options => calls.push(['scroll', options.block]) },
    'btn-check-update': { focus: options => calls.push(['focus', options.preventScroll]) },
  }
  const state = { localVersion: '' }
  const context = vm.createContext({
    state, $: id => elements[id], CAP: undefined, window: {},
    t: (key, values) => values?.version || key,
    fetch: async () => ({ ok: true, json: async () => ({ version: '0.8.9-rc.3' }) }),
    showView: id => calls.push(['view', id]),
    showSettingsPage: name => calls.push(['page', name]),
    checkUpdate: silent => calls.push(['check', silent]),
  })
  const open = app.indexOf('function openUpdateSettings()')
  const version = app.indexOf('async function loadLocalVersion()')
  vm.runInContext(app.slice(open, app.indexOf('function resetUpdateExpand', open)) +
    app.slice(version, app.indexOf('\n/*', version)), context)

  await context.loadLocalVersion()
  assert.equal(elements['group-drawer-version'].textContent, 'v0.8.9-rc.3')
  context.openUpdateSettings()
  assert.deepEqual(calls, [
    ['view', 'view-settings'], ['page', 'about'], ['scroll', 'start'], ['focus', true], ['check', false],
  ])
})
