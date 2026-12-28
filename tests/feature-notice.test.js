'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const vm = require('node:vm')
const app = readFileSync('public/app.js', 'utf8').replaceAll('\r\n', '\n')
const html = readFileSync('public/index.html', 'utf8')
const section = (from, to) => {
  const start = app.indexOf(from), end = app.indexOf(to, start)
  assert.ok(start >= 0 && end > start, from)
  return app.slice(start, end)
}

function fixture({ updated = true, native = true, storage = new Map(), version = '0.10.1.rc.5', status = 'permission', notes = '' } = {}) {
  const elements = new Map()
  function $(id) {
    if (!elements.has(id)) {
      const classes = new Set()
      const node = Object.assign(new EventTarget(), {
        hidden: id === 'first-pair', open: false, disabled: false, focus() {},
        showModal() { assert.ok(!this.open); this.open = true },
        close() { this.open = false; this.dispatchEvent(new Event('close')) },
        querySelector(selector) { return $(String(id) + selector) },
        setAttribute(key, value) { this[key] = value },
        replaceChildren(...children) { this.children = children },
        click() {
          if (this.disabled) return
          if (this.id?.endsWith('-switch')) {
            this.checked = !this.checked
            this.dispatchEvent(new Event('change'))
          } else this.dispatchEvent(new Event('click'))
        },
        classList: {
          toggle(name, on) { if (on) classes.add(name); else classes.delete(name) },
          contains: name => classes.has(name),
          add: name => classes.add(name)
        }
      })
      elements.set(id, node)
    }
    return elements.get(id)
  }
  $('feature-setting').content = { firstElementChild: { cloneNode: () => $(elements.size) } }
  const c = vm.createContext({
    $, storage, status, calls: 0, state: {}, doctorSessionHandoff: false, pendingNavigationBusy: false,
    setTimeout(fn) { c.retry = fn }, clearTimeout() { c.retry = null },
    window: Object.assign(new EventTarget(), { NativeUpdate: { isAppUpdate: () => updated, getInstalledVersion: () => version, getInstalledUpdateNotes: () => notes } }),
    document: Object.assign(new EventTarget(), { querySelector: () => c.busy, createElement: () => $(elements.size) }),
    I18N: { lang:'zh' },
    CAP: { isNativePlatform: () => native },
    isAppVersionWarningOpen: () => c.warning, groupDrawerOpen: () => false,
    t: (key, args) => args ? key + ' ' + args.version : key,
    LS: { get: (key, fallback) => storage.get(key) ?? fallback, set: (key, value) => storage.set(key, value), del: key => storage.delete(key) },
    fetchAnnouncements: async () => false, closeAnnouncementHistory() { c.historyClosed = true }
  })
  vm.runInContext([
    section('function parseVersion(', 'function versionRelation('),
    section('const ANNOUNCEMENTS_KEY =', 'function readSeenAnnouncements('),
    section('function checkAnnouncements()', 'function startAnnouncementPolling()'),
    section('function installedFeatures(', '/* ---------------- 更新内容弹窗')
  ].join('\n'), c)
  c.window.NativeBackground = {
    floatingShortcutEnabled() {
      if (c.status === 'failed') throw Error('unavailable')
      return c.status === 'enabled'
    },
    setFloatingShortcut(value) {
      c.calls++
      c.requestedValue = value
      if (c.failWrite) throw Error('unavailable')
    }
  }
  c.init = (...others) => (c.state.featureNotice = c.initFeatureNotice([...c.installedFeatures(), ...others]))
  c.input = (index = 0) => $('feature-list').children[index].querySelector('input')
  c.message = (index = 0) => $('feature-list').children[index].querySelector('.feature-status').textContent
  return c
}

test('升级后离线介绍一次，略过不改设置，后续版本可以从历史回看', async () => {
  const c = fixture()
  const notice = c.init()
  assert.equal(await c.checkAnnouncements(), true)
  assert.equal(notice.open, true)
  assert.equal(c.$('feature-version').textContent, 'v0.10.1-rc.5')
  const row = c.$('feature-list').children[0]
  assert.equal(row.querySelector('.setting-name').htmlFor, c.input().id)
  assert.equal(row.querySelector('svg path').d, c.installedFeatures()[0].iconPath)
  assert.equal(c.input().checked, false)
  assert.equal(await c.checkAnnouncements(), true, 'polling keeps the current modal')
  c.$('feature-dismiss').click()
  assert.equal(c.calls, 0)
  assert.equal(await c.checkAnnouncements(), false)
  const next = fixture({ storage: c.storage, version: '0.10.1-rc.5' })
  const saved = next.init()
  assert.equal(saved.offer(), false)
  assert.ok(saved.renderHistory())
  next.$('feature-history').children[0].click()
  assert.ok(next.historyClosed && saved.open)
  assert.equal(next.$('feature-version').textContent, 'v0.10.1-rc.5')
  saved.close()
  assert.equal(next.calls, 0)
})

test('首次安装、浏览器、平板副窗、旧桥和开发版不打扰', () => {
  const fresh = fixture({ updated: false })
  assert.equal(fresh.init(), undefined)
  assert.equal(fixture({ storage: fresh.storage }).init().offer(), false, 'same-version reinstall')
  const dev = fixture({ storage: fresh.storage, version: '0.10.1-rc.6-dev.1' })
  const before = [...fresh.storage]
  assert.equal(dev.init(), undefined)
  assert.deepEqual([...fresh.storage], before)
  const upgraded = fixture({ storage: fresh.storage, version: '0.10.1-rc.6', notes: '修复断线重连。' })
  assert.equal(upgraded.init().offer(), true)
  assert.equal(upgraded.$('feature-list').children.length, 0)
  assert.equal(upgraded.$('feature-summary').children[0].textContent, '修复断线重连。')
  assert.equal(fixture({ native: false }).init(), undefined)
  const embedded = fixture()
  embedded.DshTablet = { embedded: true }
  assert.equal(embedded.init(), undefined)
  const old = fixture()
  delete old.window.NativeUpdate.isAppUpdate
  assert.equal(old.init(), undefined)
  assert.equal(fixture({ version: '' }).init(), undefined)
})

test('升级时开关已开启也展示更新说明，不自动修改设置', () => {
  const enabled = fixture({ status: 'enabled', notes:'新版本说明' })
  const notice = enabled.init()
  assert.equal(notice.offer(), true)
  assert.equal(enabled.input().checked, true)
  assert.deepEqual(Array.from(enabled.$('feature-summary').children, p => p.textContent), ['新版本说明', 'feature.float.body'])
  notice.close()
  enabled.status = 'off'
  assert.equal(notice.offer(), false)
  assert.equal(enabled.calls, 0)
})

test('没有开关也按已安装版本逐次展示，跳版只看当前版，同版和回退不重复，历史保留原始纯文本', () => {
  const storage = new Map([['seenNotesVersion', '0.10.1']])
  const versions = ['0.10.1.rc.5', '0.10.1-rc.12', '0.10.1', '0.11.0']
  for (const version of versions) {
    const c = fixture({ version, storage, notes: '说明 ' + version + ' <b>文本</b>' })
    delete c.window.NativeBackground.setFloatingShortcut
    c.state.localVersion = '9.9.9'
    const notice = c.init()
    assert.equal(notice.offer(), true)
    assert.equal(c.$('feature-summary').children[0].textContent, '说明 ' + version + ' <b>文本</b>')
    assert.equal(c.$('feature-list').children.length, 0)
    notice.close()
    assert.equal(notice.offer(), false)
    assert.equal(fixture({ version, storage }).init().offer(), false)
  }
  const older = fixture({ storage, version:'0.10.2' })
  const saved = older.init()
  assert.equal(saved.offer(), false)
  assert.equal(saved.renderHistory(), true)
  const entries = older.$('feature-history').children
  assert.equal(entries.length, versions.length)
  assert.equal(entries[0].textContent, 'feature.title v0.11.0')
  entries[2].click()
  assert.equal(older.$('feature-version').textContent, 'v0.10.1-rc.12')
  assert.equal(older.$('feature-summary').children[0].textContent, '说明 0.10.1-rc.12 <b>文本</b>')
})

test('旧功能记录可迁移，说明缺失时仍显示新版本且只在实际展示后记录', () => {
  const storage = new Map([['appFeatureNoticesV1', JSON.stringify({ float:'0.10.1-rc.5' })]])
  assert.equal(fixture({ storage }).init().offer(), false)
  const c = fixture({ storage, version:'0.10.1' })
  c.window.NativeUpdate.getInstalledUpdateNotes = () => { throw Error('missing') }
  const notice = c.init()
  c.busy = true
  assert.equal(notice.offer(), false)
  c.busy = false
  assert.equal(notice.offer(), true)
  assert.equal(c.$('feature-summary').children[0].textContent, 'feature.updated')
  assert.equal(c.$('feature-list').children.length, 0)
  notice.close()
  notice.renderHistory()
  c.$('feature-history').children[1].click()
  assert.equal(c.input().id, 'feature-float-switch')
})

test('版本提醒、普通公告、通知、配对和正在输入时不抢占，也不消耗展示机会', async () => {
  const c = fixture(), notice = c.init()
  for (const [owner, field] of [[c, 'warning'], [c, 'busy'], [c, 'pendingNavigationBusy'], [c.document, 'hidden'],
    [c.state, 'announcement'], [c.state.history = {}, 'fromNotification']]) {
    owner[field] = true
    assert.equal(notice.offer(), false, field)
    owner[field] = false
  }
  c.$('view-home').classList.toggle('hidden', true)
  assert.equal(notice.offer(), false)
  c.$('view-home').classList.toggle('hidden', false)
  c.$('first-pair').hidden = false
  assert.equal(notice.offer(), false)
  c.$('first-pair').hidden = true
  c.state.pairNoticeUntil = Date.now() + 15000
  assert.equal(notice.offer(), false)
  c.state.pairNoticeUntil = 0
  c.DshDeviceHub = { planning: () => true }
  assert.equal(notice.offer(), false)
  c.DshDeviceHub = null
  c.fetchAnnouncements = async () => true
  assert.equal(await c.checkAnnouncements(), true)
  assert.equal(notice.open, false)
  assert.equal(c.storage.size, 0)
  assert.equal(notice.offer(), true)
  assert.equal(c.calls, 0)
})

test('明确操作后才请求权限，等待时禁止连点，拒绝后能重试，读回开启才显示成功', () => {
  const c = fixture(), notice = c.init()
  notice.offer()
  const button = c.input()
  assert.equal(c.calls, 0)
  button.click()
  button.click()
  assert.equal(c.calls, 1)
  assert.equal(c.requestedValue, true)
  assert.equal(button.checked, false)
  assert.equal(c.message(), 'feature.pending')
  c.status = 'permission'
  c.window.dispatchEvent(new Event('dshremote:resume'))
  assert.equal(c.message(), 'feature.float.denied')
  assert.equal(button.disabled, false)
  button.click()
  c.status = 'failed'
  c.retry()
  assert.equal(c.message(), 'feature.unavailable')
  assert.equal(button.disabled, true)
  c.status = 'off'
  c.window.dispatchEvent(new Event('dshremote:resume'))
  button.click()
  c.status = 'enabled'
  c.window.dispatchEvent(new Event('dsh-floating-changed'))
  assert.equal(c.message(), '')
  assert.equal(button.checked, true)
  button.click()
  assert.equal(c.requestedValue, false)
  assert.equal(button.checked, true)
  c.status = 'off'
  c.window.dispatchEvent(new Event('dsh-floating-changed'))
  assert.equal(button.checked, false)
  notice.close()
  c.window.dispatchEvent(new Event('dshremote:resume'))
  assert.equal(notice.open, false)
  assert.equal(c.calls, 4)
})

test('桥异常也显示公告，返回前台只读取状态，不自动再请求', () => {
  const c = fixture({ status: 'failed' }), notice = c.init()
  assert.equal(notice.offer(), true)
  assert.equal(c.input().disabled, true)
  c.status = 'off'
  c.window.dispatchEvent(new Event('dshremote:resume'))
  c.failWrite = true
  c.input().click()
  assert.equal(c.message(), 'feature.failed')
  assert.equal(c.input().disabled, false)
  c.status = 'enabled'
  c.document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(c.input().checked, true)
  assert.equal(c.calls, 1)
})

test('多功能独立开关，同版一起回看，跨版本保留分组和当前状态', () => {
  const c = fixture()
  let other = false
  const extra = { id:'other', changeEvent:'other-changed', read:() => other, set:value => { other = value } }
  const notice = c.init(extra)
  assert.equal(notice.offer(), true)
  const summary = c.$('feature-summary').children
  assert.deepEqual(Array.from(summary, p => p.textContent), ['feature.float.body', 'feature.other.body'])
  assert.equal(c.input(1)['aria-describedby'], summary[1].id + ' feature-other-status')
  assert.equal(c.$('feature-list').children.length, 2)
  c.input().click()
  c.input(1).click()
  c.window.dispatchEvent(new Event('other-changed'))
  assert.equal(c.input(1).checked, true)
  assert.equal(c.input().disabled, true)
  c.window.dispatchEvent(new Event('dsh-floating-changed'))
  assert.equal(c.input().checked, false)
  assert.equal(c.input(1).checked, true)
  notice.close()
  const next = fixture({ storage:c.storage, version:'0.10.1' })
  const saved = next.init(extra, { ...extra, id:'third', changeEvent:'third-changed', read:() => false })
  assert.equal(saved.offer(), true)
  assert.equal(next.$('feature-list').children.length, 1)
  assert.equal(next.input().id, 'feature-third-switch')
  saved.close()
  assert.equal(saved.renderHistory(), true)
  const entries = next.$('feature-history').children
  assert.equal(entries.length, 2)
  entries[1].click()
  assert.equal(next.$('feature-list').children.length, 2)
  assert.equal(next.input(1).checked, true)
  next.input(1).click()
  assert.equal(other, false)
  assert.equal(next.calls, 0)
})

test('更新识别只读取安装信息，功能文案中英文齐全', () => {
  const java = readFileSync('android/app/src/main/java/com/dshremote/app/MainActivity.java', 'utf8')
  assert.match(java, /@JavascriptInterface\s+public boolean isAppUpdate\(\)[^]*?info\.lastUpdateTime > info\.firstInstallTime/)
  assert.match(java, /getInstalledUpdateNotes\(\)[^]*?getAssets\(\)\.open\("public\/update\.json"\)[^]*?installed\.equals\(manifest\.optString\("version"\)\)/)
  assert.match(html, /<dialog id="feature-notice"[^>]+aria-labelledby="feature-title"/)
  assert.match(html, /id="feature-summary"[^]*?id="feature-list"/)
  assert.match(html, /id="feature-dismiss"[^>]*data-i18n-aria="modal.close"/)
  assert.match(html, /<template id="feature-setting">[^]*?<svg [^>]*aria-hidden="true"[^]*?<label class="setting-name"/)
  assert.doesNotMatch(html.match(/<template id="feature-setting">([^]*?)<\/template>/)[1], /setting-desc/)
  const css = readFileSync('public/styles.css', 'utf8')
  assert.match(css, /#feature-list \.setting-row\s*\{\s*flex-wrap:nowrap/)
  assert.match(css, /#feature-notice\[open\]\s*\{[^}]*inset:0;\s*margin:auto;/)
  assert.match(html, /<template id="feature-setting">[^]*?class="setting-name"[^]*?class="switch"><input type="checkbox" role="switch"/)
  for (const key of ['title', 'updated', 'pending', 'unavailable', 'failed', 'float.title', 'float.body', 'float.denied']) {
    assert.equal(html.split("'feature." + key + "':").length, 3, key)
  }
})
