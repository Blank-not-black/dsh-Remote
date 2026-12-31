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

function sessionListFixture(items, native = true) {
  class Element {
    constructor(html = '') { this.html = html; this.children = []; this.classList = { toggle() {} } }
    get innerHTML() { return this.html + this.children.map(child => child.innerHTML).join('') }
    get firstElementChild() { return this.children[0] || null }
    get nextElementSibling() { return this.parent.children[this.parent.children.indexOf(this) + 1] || null }
    remove() { if (this.parent) this.parent.removeChild(this) }
    removeChild(node) { this.children.splice(this.children.indexOf(node), 1); node.parent = null; return node }
    insertBefore(node, cursor) {
      node.remove()
      this.children.splice(cursor ? this.children.indexOf(cursor) : this.children.length, 0, node)
      node.parent = this
    }
    replaceChildren() { for (const node of [...this.children]) node.remove() }
  }
  function createElement(tag) {
    assert.equal(tag, 'template')
    const content = new Element()
    return { content, set innerHTML(value) {
      if (!value) return
      for (const html of value.split(/(?=<(?:div class="(?:session-swipe|session-workspace-group|empty)"|button class="archived-toggle"))/)) {
        const node = new Element(html)
        if (html.includes('data-workspace-group')) node.insertBefore(new Element('label'), null)
        content.insertBefore(node, null)
      }
    } }
  }
  const frames = new Map(), list = new Element(), stats = {}
  let id = 0, formatted = 0
  const state = { sessions: items, approvals: [], questions: [], queues: {} }
  const context = vm.createContext({
    state, window: { Capacitor: { isNativePlatform: () => native } }, connectionGeneration: 1,
    document: { createElement, body: { classList: { contains: () => false } } }, LS: { get: () => '1' },
    requestAnimationFrame: fn => { frames.set(++id, fn); return id }, cancelAnimationFrame: key => frames.delete(key),
    $: id => ({ 'session-list': list, 'stat-strip': stats })[id],
    sortedSessions: () => state.sessions, workbenchOrderScopeValue: () => ({ value: {} }),
    orderedItems: groups => groups, orderedWorkspaceSessions: (_, group) => group,
    sessionWorkspaceOrderKey: s => s.group, workspaceItems: () => [], sessionWorkspaceResolver: () => () => null,
    sessionWorkspaceLabel: () => '/repo', sessionWorkspaceName: () => 'repo',
    sessionLabelOf: item => { formatted++; return item.title || '更新文档' },
    goalOf: () => null, sessionSortTime: () => 0, fmtTime: () => '12:00', t: String, esc: String,
    updatePendingBadge() {}, renderGroupDrawerSessions() {},
  })
  vm.runInContext(app.slice(app.indexOf('function renderSessions()'), app.indexOf('const emptySessionCleanup')), context)
  return { context, list, state, stats, formatted: () => formatted, tick() {
    for (const [key, fn] of [...frames]) { frames.delete(key); fn() }
  } }
}

test('列表可同时读出待处理和运行状态，两项都结束后清除标记', () => {
  const item = { sessionId: 'a', running: true }
  const { context, list, state } = sessionListFixture([item])
  state.questions = [{ sessionId: 'a' }]
  context.renderSessions()
  assert.match(list.innerHTML, /aria-label="更新文档 · sessions\.statPending · sessions\.running"/)
  assert.match(list.innerHTML, /class="sc-activity pending"/)
  state.questions = []
  item.running = false
  context.renderSessions()
  assert.doesNotMatch(list.innerHTML, /sc-activity|statPending|sessions\.running/)
})

const sessions = n => Array.from({length:n}, (_,i) => ({sessionId: String(i), group: i < 15 ? 'one' : 'two'}))

test('手机首屏只格式化十行，刷新后只补新列表，统计包含全部会话', () => {
  const { context, list, state, stats, tick, formatted } = sessionListFixture(sessions(47))
  context.renderSessions()
  const first = list.firstElementChild
  assert.equal(formatted(), 10)
  assert.match(stats.innerHTML, />47</)
  tick()
  assert.equal(list.children.length, 10)
  state.sessions = sessions(31)
  state.sessions[3].title = 'changed'
  context.renderSessions()
  tick(); tick()
  assert.equal(list.children.length, 26)
  tick()
  assert.equal(list.children.length, 31)
  assert.equal(list.firstElementChild, first)
  assert.match(list.children[3].html, /changed/)
  const prior = [...list.children]
  state.sessions.splice(2, 1)
  state.sessions.unshift(state.sessions.pop())
  state.sessions[4].running = true
  context.renderSessions()
  assert.equal(list.children[0], prior[30])
  assert.equal(list.children[1], first)
  assert.equal(prior[2].parent, null)
  assert.notEqual(list.children[4], prior[4])
  assert.equal(list.children[5], prior[5])
})

test('跨帧保留分组与归档顺序，切换主机丢弃旧批次和同名节点', () => {
  const { context, list, state, tick } = sessionListFixture(sessions(32))
  state.sessionSort = 'workspace'
  state.wbArchived = ['31']
  context.renderSessions()
  const group = list.firstElementChild
  tick(); tick(); tick()
  assert.deepEqual(list.children.map(el => el.children.length), [16,17,0,2])
  const row = group.children[1]
  state.sessions[0].group = 'two'
  context.renderSessions()
  assert.equal(list.children[0].children[1], row)
  state.sessions = sessions(63)
  context.renderSessions()
  const prefix = list.innerHTML
  context.connectionGeneration++
  tick(); tick()
  assert.equal(list.innerHTML, prefix)
  state.sessions = sessions(1)
  context.renderSessions()
  assert.notEqual(list.firstElementChild, group)
  assert.notEqual(list.firstElementChild.children[1], row)
  state.sessions = []
  context.renderSessions()
  assert.match(list.innerHTML, /home.empty/)
  assert.doesNotMatch(list.innerHTML, /session-swipe/)
})

test('浏览器一次渲染全部卡片，内容不变时保留原节点', () => {
  const { context, list } = sessionListFixture(sessions(34), false)
  context.renderSessions()
  const row = list.children[33]
  assert.ok(row)
  context.renderSessions()
  assert.equal(list.children[33], row)
})

test('启动解析期间不争抢绘制，布局禁用动画时不测量整列', () => {
  const { context, list, tick, state } = sessionListFixture(sessions(20))
  const callbacks = []
  context.document.readyState = 'loading'
  context.document.body.classList.contains = key => key === 'workflow-v8'
  context.document.addEventListener = (name, fn) => {
    assert.equal(name, 'DOMContentLoaded')
    callbacks.push(fn)
  }
  context.window.DshMotion = { bindLongPressReorder() {}, relayout() { assert.fail('unexpected layout read') } }
  context.renderSessions()
  tick(); tick()
  assert.equal(list.children.length, 10)
  state.sessions = sessions(17)
  context.renderSessions()
  context.document.readyState = 'interactive'
  callbacks.forEach(fn => fn())
  tick(); tick()
  assert.equal(list.children.length, 17)
  state.sessions[2].title = 'updated'
  context.renderSessions()
  assert.match(list.children[2].html, /updated/)
})
