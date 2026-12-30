'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
const desktopHtml = fs.readFileSync(path.join(ROOT, 'public', 'desktop', 'desktop.html'), 'utf8')
const desktop = fs.readFileSync(path.join(ROOT, 'public', 'desktop', 'desktop.js'), 'utf8')

test('手机会话页提供工作区筛选，并在新会话中显示完整路径和切换入口', () => {
  assert.match(html, /id="session-workspace-filter"/)
  assert.match(html, /id="modal-new-session"/)
  assert.match(html, /id="new-session-workspace"/)
  assert.match(html, /id="new-session-workspace-name"/)
  assert.match(html, /id="new-session-workspace-path"/)
  assert.match(app, /session\.create', \{ workspaceId:/)
  assert.match(app, /workspaceOwnsSession/)
  assert.match(app, /workspace\.sessionIds\.some/)
  assert.match(app, /cwdKey\.startsWith/)
  assert.match(app, /const filter = [^\n]+workspaceById\(state\.workspaceFilter\)/)
  assert.match(app, /workspaceOwnsSession\(filter, s\)/)
  assert.match(app, /state\.wbProjects = state\.wbProjects\.filter\(w => !wbStrictInside/)
})

test('文件页可选择 DSH 工作区，常见文本走受限预览且 Markdown 可切换渲染', () => {
  assert.match(html, /id="fs-workspace"/)
  assert.match(html, /id="modal-file-preview"/)
  assert.match(html, /id="file-preview-rendered"/)
  assert.match(app, /fsApiUrl\('\/preview'/)
  assert.match(app, /window\.mdToHtml/)
})

  test('桌面 WebUI 新建会话可选择 DSH 工作区并传递 workspaceId', () => {
  assert.match(desktopHtml, /id="modal-new-session"/)
  assert.match(desktopHtml, /id="new-session-workspace"/)
  assert.match(desktopHtml, /id="new-session-workspace-path"/)
  assert.match(desktop, /state\.workspaces/)
  assert.match(desktop, /function renderNewSessionWorkspace\(/)
  assert.match(desktop, /btn-new-session.*openNewSessionModal/)
  assert.match(desktop, /safeRpc\('session\.create', \{ workspaceId, \.\.\.preset\.payload \}/)
  assert.match(desktop, /workspace\.create', \{ path: data\.path \}/)
  assert.match(desktop, /const sessionPayload = workspace\?\.workspaceId \? \{ workspaceId: workspace\.workspaceId \} : \{ cwd: data\.path \}/)
  })

  test('桌面 WebUI 为未命名会话显示友好名称并保留短标识', () => {
    assert.match(desktop, /function sessionTitleValue\(s\)/)
    assert.match(desktop, /function titleOf\(s\) \{ return sessionTitleValue\(s\) \|\| \(s\?\.sessionId \? t\('ds\.sessionUntitled'\)/)
    assert.match(desktop, /return `\$\{title\} · \$\{String\(s\.sessionId\)\.slice\(-8\)\}`/)
    assert.match(desktop, /const title = sessionLabelOf\(s\)/)
    assert.match(desktopHtml, /'ds\.sessionUntitled': '新会话'/)
  })

test('文件列表保持原有预览与下载判断，文件名转义，整行可用键盘打开', () => {
  const list = { querySelectorAll: () => [] }
  const nodes = { 'fs-list': list, 'fs-path': {} }
  const context = vm.createContext({
    $: id => nodes[id],
    t: key => key,
    esc: value => String(value).replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
    fsCanPreview: name => name.endsWith('.md'),
    fsPreviewExtension: name => path.extname(name),
    fmtSize: String, fmtFullTime: () => '12:00',
  })
  vm.runInContext(app.slice(app.indexOf('function renderFs('), app.indexOf('function fsOpenEntry(')), context)
  context.renderFs({ path: '/repo', entries: [
    { name: 'docs', type: 'dir' }, { name: 'a"><img>.md', type: 'file', size: 14 }, { name: 'photo.png', type: 'file', size: 32 },
  ] })
  assert.equal(nodes['fs-path'].textContent, '/repo')
  assert.equal((list.innerHTML.match(/<button type="button" class="fs-row"/g) || []).length, 3)
  assert.doesNotMatch(list.innerHTML, /<img/)
  assert.match(list.innerHTML, /fs\.preview/)
  assert.match(list.innerHTML, /fs\.download/)
})

test('竖屏日期按本地自然日切换，文件保留时分，未来时间不显示为刚刚', () => {
  const now = new Date(2026, 0, 1, 0, 0, 20).getTime()
  class Clock extends Date {
    constructor(value = now) { super(value) }
  }
  const context = vm.createContext({ Date: Clock, I18N: { lang: 'zh' }, t: key => key })
  vm.runInContext(app.slice(app.indexOf('function phoneDate('), app.indexOf('function fsIconSvg(')), context)
  assert.equal(context.phoneDate(now - 10000), 'time.justNow')
  assert.equal(context.phoneDate(now - 30000), '昨天')
  assert.equal(context.phoneDate(now - 30000, true), '昨天 23:59')
  assert.equal(context.phoneDate(now + 60000), '00:01')
  assert.equal(context.phoneDate(Infinity), '')
  assert.equal(context.phoneDate(new Date(2025, 11, 28, 12).getTime()), '周日')
  context.I18N.lang = 'en'
  assert.equal(context.phoneDate(new Date(2025, 11, 30, 12).getTime(), true), 'Tue 12:00')
  assert.equal(context.phoneDate(now, true), 'Today 00:00')
})

test('会话首页的搜索快捷键复用侧栏，打开后直接聚焦搜索框', () => {
  let click
  const events = []
  const shortcut = { classList: { remove() {} }, addEventListener: (_, fn) => { click = fn } }
  const host = { querySelector: selector => ({ focus: () => events.push(selector) }) }
  const context = vm.createContext({
    window: { DshSessionSearch: {} },
    $: id => ({ 'btn-search-sessions': shortcut, 'session-search-host': host })[id],
    openGroupDrawer: button => events.push(button === shortcut),
    setGroupDrawerPanel: name => events.push(name),
  })
  vm.runInContext(app.slice(app.indexOf('function initSessionSearchUi('), app.indexOf('function refreshDrawerSearch(')), context)
  context.initSessionSearchUi()
  click()
  assert.deepEqual(events, [true, 'search', '[data-dr-search-input]'])
})

test('列表可同时读出待处理和运行状态，两项都结束后清除标记', () => {
  const list = { classList: { toggle() {} } }
  const item = { sessionId: 'a', running: true }
  const state = { approvals: [], questions: [{ sessionId: 'a' }], queues: {} }
  const context = vm.createContext({
    state, window: {}, document: { body: { classList: { contains: () => false } } }, LS: { get: () => '0' },
    $: id => ({ 'session-list': list, 'stat-strip': {} })[id],
    sortedSessions: () => [item], topLevelSessions: () => [item],
    workspaceItems: () => [], sessionWorkspaceResolver: () => () => null,
    sessionWorkspaceLabel: () => '/repo', sessionWorkspaceName: () => 'repo', sessionLabelOf: () => '更新文档',
    goalOf: () => null, sessionSortTime: () => 0, fmtTime: () => '12:00', t: String, esc: String,
    updatePendingBadge() {}, renderGroupDrawerSessions() {},
  })
  vm.runInContext(app.slice(app.indexOf('function renderSessions()'), app.indexOf('const emptySessionCleanup')), context)
  context.renderSessions()
  assert.match(list.innerHTML, /aria-label="更新文档 · sessions\.statPending · sessions\.running"/)
  assert.match(list.innerHTML, /class="sc-activity pending"/)
  state.questions = []
  item.running = false
  context.renderSessions()
  assert.doesNotMatch(list.innerHTML, /sc-activity|statPending|sessions\.running/)
})
