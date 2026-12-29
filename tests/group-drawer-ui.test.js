'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')

test('快捷切换抽屉在手机按电脑切换，在桌面保留服务器分组', () => {
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
  const mobileJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const mobileCss = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8')
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public', 'desktop', 'desktop.html'), 'utf8')
  const desktopJs = fs.readFileSync(path.join(ROOT, 'public', 'desktop', 'desktop.js'), 'utf8')
  const desktopCss = fs.readFileSync(path.join(ROOT, 'public', 'desktop', 'desktop.css'), 'utf8')

  assert.match(mobileHtml, /id="group-drawer-trigger"[^>]+aria-controls="group-drawer"[^>]+aria-expanded="false"/)
  assert.match(mobileHtml, /id="group-drawer"[^>]+role="dialog"[^>]+aria-modal="true"/)
  assert.match(mobileHtml, /id="group-drawer-manage"/)
  const rail = mobileHtml.slice(mobileHtml.indexOf('class="group-drawer-rail"'), mobileHtml.indexOf('id="group-drawer-panel"'))
  const previewButtons = Array.from(rail.matchAll(/<button\b[^>]*>/g), match => match[0])
    .filter(button => !button.includes('id="group-drawer-close"'))
  const panelKeys = previewButtons.map(button => {
    assert.doesNotMatch(button, /data-drawer-view=/)
    const [, name, id] = button.match(/data-drawer-open-panel="([^"]+)"[^>]*aria-controls="([^"]+)"/) || []
    assert.ok(name && id, button)
    assert.ok(mobileHtml.includes(`id="${id}" data-drawer-panel="${name}"`))
    return name
  })
  assert.deepEqual(panelKeys, ['new', 'search', 'recent', 'files', 'operations', 'plugins', 'groups', 'settings', 'version', 'edit'])
  assert.match(mobileJs, /function renderGroupDrawer\(\)/)
  assert.match(mobileJs, /data-quick-host=/)
  assert.doesNotMatch(mobileJs, /data-quick-group=/)
  assert.match(mobileJs, /function keepGroupDrawerFocus\(event\)/)
  assert.match(mobileJs, /DshDeviceHub\.select\(host\)/)
  assert.match(mobileJs, /showSettingsPage\('servers'\)/)
  assert.match(mobileCss, /\.group-drawer \{[^}]*position: fixed/)
  assert.match(mobileCss, /@media \(prefers-reduced-motion: reduce\)/)

  assert.match(desktopHtml, /id="ds-group-drawer-trigger"[^>]+aria-controls="ds-group-drawer"[^>]+aria-expanded="false"/)
  assert.match(desktopHtml, /id="ds-group-drawer"[^>]+role="dialog"[^>]+aria-modal="true"/)
  assert.match(desktopHtml, /id="ds-group-drawer-manage"/)
  assert.match(desktopJs, /function renderDesktopGroupDrawer\(\)/)
  assert.match(desktopJs, /data-ds-quick-group=/)
  assert.match(desktopJs, /function keepDesktopGroupDrawerFocus\(event\)/)
  assert.match(desktopJs, /if \(group !== state\.activeGroup\) switchGroup\(group\)/)
  assert.match(desktopCss, /\.ds-group-drawer \{[^}]*position: fixed/)
  assert.match(desktopCss, /@media \(prefers-reduced-motion: reduce\)/)
})

test('竖屏侧栏默认展开最近会话，遵守隐藏偏好并将焦点还给对话页入口', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const nodes = new Map()
  const panels = []
  const hidden = new Set()
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, {
      dataset: {},
      classList: { add() {}, remove() {}, contains: key => key === 'phone-portrait' },
      setAttribute(key, value) { this[key] = value },
      focus() { this.focused = true },
      querySelector: () => ({}),
    })
    return nodes.get(id)
  }
  const context = vm.createContext({
    $, document: { body: $('body') },
    requestAnimationFrame() {}, applyGroupDrawerShortcuts() {}, readGroupDrawerHiddenShortcuts: () => hidden,
    setGroupDrawerPanel: key => panels.push(key), groupDrawerReturnFocus: null, groupDrawerRoute: null,
  })
  const start = source.indexOf('function backGroupDrawer(')
  const end = source.indexOf('\n}', source.indexOf('function closeGroupDrawer(', start)) + 2
  vm.runInContext(source.slice(start, end), context)
  const trigger = $('session-drawer-trigger')
  context.openGroupDrawer(trigger)
  assert.equal(trigger['aria-expanded'], 'true')
  assert.equal(panels.at(-1), 'recent')
  context.closeGroupDrawer()
  assert.equal(trigger['aria-expanded'], 'false')
  assert.equal(trigger.focused, true)
  const search = $('btn-search-sessions')
  context.openGroupDrawer(search, '')
  assert.equal($('group-drawer').dataset.fullSearch, 'true')
  context.backGroupDrawer()
  assert.equal(search.focused, true)
  assert.equal($('group-drawer').dataset.fullSearch, undefined)
  hidden.add('recent')
  context.openGroupDrawer(trigger)
  assert.equal(panels.at(-1), '')
})

test('快捷侧栏、顶栏与底栏的待处理数量一起更新和清空', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const start = source.indexOf('function updatePendingBadge()')
  const end = source.indexOf('\n/*', start)
  const badges = new Map()
  for (const id of ['nav-pending', 'group-drawer-pending', 'quick-pending']) {
    const badge = { hidden: true, textContent: '' }
    badge.classList = { toggle(name, hidden) { assert.equal(name, 'hidden'); badge.hidden = hidden } }
    badges.set(id, badge)
  }
  const state = { approvals: [{}], questions: [{}, {}] }
  const context = vm.createContext({ state, $: id => badges.get(id) })
  vm.runInContext(source.slice(start, end), context)

  context.updatePendingBadge()
  for (const badge of badges.values()) {
    assert.equal(badge.hidden, false)
    assert.equal(badge.textContent, 3)
  }
  state.approvals = []
  state.questions = []
  context.updatePendingBadge()
  for (const badge of badges.values()) {
    assert.equal(badge.hidden, true)
    assert.equal(badge.textContent, '')
  }
})

test('快捷侧栏按活动时间显示最近五条会话并跳过归档、空白和子代理会话', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const start = source.indexOf('function renderGroupDrawerSessions()')
  const list = { innerHTML: '', contains: () => false }
  const empty = { hidden: true }
  const nodes = {
    'group-drawer-sessions': list,
    'group-drawer-recent': { hidden: false },
    'group-drawer-recent-empty': empty,
    'view-session': { classList: { contains: () => false } },
  }
  const state = {
    current: 'session-5',
    wbArchived: ['archived'],
    sessions: [
      ...Array.from({ length: 7 }, (_, time) => ({ sessionId: 'session-' + time, time })),
      { sessionId: 'archived', time: 99 },
      { sessionId: 'blank', blank: true, time: 99 },
      { sessionId: 'child', origin: 'subagent', time: 99 },
    ],
  }
  const context = vm.createContext({
    state, $: id => nodes[id], groupDrawerOpen: () => true, document: {},
    isVisibleSession: session => !session.blank && session.origin !== 'subagent',
    sessionSortTime: session => session.time,
    phoneDate: value => String(value),
    sessionLabelOf: session => session.sessionId,
    sessionWorkspaceName: () => 'workspace',
    esc: value => value,
  })
  vm.runInContext(source.slice(start, source.indexOf('function openGroupDrawer(', start)), context)
  context.renderGroupDrawerSessions()
  assert.equal(empty.hidden, true)
  assert.deepEqual([...list.innerHTML.matchAll(/data-drawer-session="([^"]+)"/g)].map(match => match[1]),
    ['session-6', 'session-5', 'session-4', 'session-3', 'session-2'])
  assert.match(list.innerHTML, /data-drawer-session="session-5" aria-current="true"/)
  state.sessions = []
  context.renderGroupDrawerSessions()
  assert.equal(empty.hidden, false)
  assert.equal(list.innerHTML, '')
})

test('图标栏按需显示一个子面板，返回时先收起面板并还原焦点', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const start = source.indexOf('function setGroupDrawerPanel(')
  const keys = ['recent', 'groups', 'version']
  const active = []
  const buttons = keys.map(key => ({
    dataset: { drawerOpenPanel: key, i18nAria: key },
    setAttribute(name, value) { assert.equal(name, 'aria-expanded'); this.expanded = value },
    focus() { active.push(key) },
  }))
  const sections = keys.map(key => ({ dataset: { drawerPanel: key }, hidden: true }))
  const drawer = {
    dataset: {},
    querySelector: () => ({}),
    querySelectorAll: selector => selector === '[data-drawer-open-panel]' ? buttons : sections,
  }
  const panel = {}
  const title = { focus: () => active.push('title') }
  const nodes = { 'group-drawer': drawer, 'group-drawer-panel': panel, 'group-drawer-panel-title': title }
  const context = vm.createContext({
    $: id => nodes[id], t: key => key, renderGroupDrawerSessions: () => {},
    renderGroupDrawer: () => {}, closeGroupDrawer: () => active.push('close'), groupDrawerPreviewRead: null,
  })
  vm.runInContext(source.slice(start, source.indexOf('function openGroupDrawer(', start)), context)
  context.setGroupDrawerPanel('', false)
  assert.equal(panel.hidden, true)
  assert.deepEqual(active, [])
  context.setGroupDrawerPanel('recent')
  assert.deepEqual(sections.map(section => section.hidden), [false, true, true])
  context.setGroupDrawerPanel('groups')
  assert.equal(title.textContent, 'groups')
  assert.deepEqual(buttons.map(button => button.expanded), ['false', 'true', 'false'])
  assert.deepEqual(sections.map(section => section.hidden), [true, false, true])
  context.backGroupDrawer()
  assert.equal(panel.hidden, true)
  assert.equal(active.at(-1), 'groups')
  context.backGroupDrawer()
  assert.equal(active.at(-1), 'close')
})

test('文件和插件预览在切换面板后丢弃旧响应', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const start = source.indexOf('async function readGroupDrawerPreview(')
  const end = source.indexOf('function groupDrawerFilesLocation(', start)
  const lists = new Map(['files', 'plugins'].flatMap(name => [
    [`group-drawer-${name}-list`, { replaceChildren() {} }],
    [`group-drawer-${name}-status`, { textContent: '' }],
  ]))
  const reads = []
  const renders = []
  let panel = 'files'
  const context = vm.createContext({
    $: id => lists.get(id), t: key => key,
    captureConnection: () => ({ token: 'test', valid: () => true }),
    AbortController, AbortSignal, groupDrawerPreviewRead: null, isGroupDrawerPanel: name => panel === name,
    fetch: (url, options) => new Promise(resolve => reads.push({ url, signal: options.signal, resolve })),
  })
  vm.runInContext(source.slice(start, end), context)
  const files = context.readGroupDrawerPreview('files', '/fs/list', {}, value => renders.push(value))
  context.groupDrawerPreviewRead.abort()
  panel = 'plugins'
  const plugins = context.readGroupDrawerPreview('plugins', '/remote/api/plugins/state', {}, value => renders.push(value))
  assert.equal(reads[0].signal.aborted, true)
  reads[1].resolve({ ok: true, json: async () => 'plugins' })
  await plugins
  reads[0].resolve({ ok: true, json: async () => 'old files' })
  await files
  assert.deepEqual(renders, ['plugins'])
})

test('快捷图标偏好只隐藏选定项，保存失败时保留原配置', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const start = source.indexOf('const GROUP_DRAWER_SHORTCUT_PREFS =')
  const shortcuts = ['plugins', 'recent', 'files'].map(key => ({ dataset: { drawerShortcut: key } }))
  let stored = JSON.stringify(['recent', null])
  let writable = true
  const errors = []
  const context = vm.createContext({
    $: () => ({ querySelectorAll: () => shortcuts }),
    cacheRead: () => JSON.parse(stored),
    LS: { set(_, value) { if (writable) stored = value; return writable } },
    t: key => key,
    toast: message => errors.push(message),
  })
  vm.runInContext(source.slice(start, source.indexOf('function renderGroupDrawerEditor()', start)), context)
  context.applyGroupDrawerShortcuts(context.readGroupDrawerHiddenShortcuts())
  assert.deepEqual(shortcuts.map(shortcut => shortcut.hidden), [false, true, false])

  assert.equal(context.saveGroupDrawerShortcuts(new Set(['plugins', 'files'])), true)
  assert.deepEqual(JSON.parse(stored), ['plugins', 'files'])
  assert.deepEqual(shortcuts.map(shortcut => shortcut.hidden), [true, false, true])
  writable = false
  assert.equal(context.saveGroupDrawerShortcuts(new Set()), false)
  assert.deepEqual(shortcuts.map(shortcut => shortcut.hidden), [true, false, true])
  assert.deepEqual(errors, ['groups.drawerSaveFailed'])

  writable = true
  assert.equal(context.saveGroupDrawerShortcuts(new Set()), true)
  assert.deepEqual(shortcuts.map(shortcut => shortcut.hidden), [false, false, false])
})

test('快捷侧栏忽略切换连接前发出的中转状态请求', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
  const start = source.indexOf('let groupDrawerRoute = null')
  const end = source.indexOf('function renderGroupDrawer', start)
  const status = { textContent: '' }
  const reads = []
  let active = 'http://lan.test'
  const elements = {
    'group-drawer': { classList: { contains: () => false } },
    'group-drawer-connection': status,
  }
  const context = vm.createContext({
    $: id => elements[id],
    captureConnection() {
      const host = active
      return { token: 'fixture-token', valid: () => active === host }
    },
    updateBase: () => active,
    adminApiUrl: path => active + path,
    t: key => key,
    window: { DshRelaySettings: { connectionCategory: data => data.category } },
    AbortSignal,
    fetch: url => new Promise(resolve => { reads.push({ url, resolve }) }),
  })
  vm.runInContext(source.slice(start, end), context)

  const oldRead = context.updateGroupDrawerRoute()
  active = 'https://relay.test'
  const newRead = context.updateGroupDrawerRoute()
  assert.deepEqual(reads.map(read => read.url), [
    'http://lan.test/admin/api/relay', 'https://relay.test/admin/api/relay',
  ])
  reads[1].resolve({ ok: true, json: async () => ({ category: 'basic' }) })
  await newRead
  reads[0].resolve({ ok: true, json: async () => ({ category: 'direct' }) })
  await oldRead
  assert.equal(status.textContent, 'groups.drawerRoute.basic')
})
test('navigation swipes respect direction, distance and vertical scroll',()=>{
  const src=fs.readFileSync(path.join(ROOT,'public/app.js'),'utf8')
  const swipe=vm.runInNewContext(src.slice(src.indexOf('function navigationSwipe('),src.indexOf('function bindNavigationSwipe('))+';navigationSwipe')
  for(const kind of ['reader','pane','open','list','drawer','tabs']){
    assert.equal(swipe(kind,45,0),'')
    assert.equal(swipe(kind,-80,60),'')
    assert.equal(swipe(kind,62,112),'')
  }
  for(const kind of ['reader','pane','open']){
    assert.equal(swipe(kind,92,7),kind)
    assert.equal(swipe(kind,-92,7),'')
  }
  for(const kind of ['list','drawer']){
    assert.equal(swipe(kind,-92,7),kind)
    assert.equal(swipe(kind,92,7),'')
  }
  assert.equal(swipe('tabs',-110,8),'next')
  assert.equal(swipe('tabs',110,8),'previous')
})
