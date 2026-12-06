'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const project = path.join(__dirname, '../harmonyos-next')
const root = path.join(project, 'entry/src/main/ets')
const read = name => fs.readFileSync(path.join(root, name), 'utf8')

const navSource = read('services/PrimaryNav.ets').replace(/\bexport /g, '')
const nav = Function('return ' + stripTypeScriptTypes(`(function () {
  ${navSource}
  return { PRIMARY_ENTRIES, MORE_GROUPS, SIDEBAR_GROUPS, moreEntryEnabled, moreEntryByKey, moreControlIds,
    sidebarControlIds, primaryEntryLabel };
})()`))()

const page = read('pages/Index.ets')
// 会话入口方法：文件入口的打开/关闭、三入口切换、更多页分发。与 pairing 测试同法擦除类型后执行。
const methods = page.slice(page.indexOf('  private openFiles('), page.indexOf('  private async openCreate('))
const createPage = Function('moreEntryEnabled', 'return ' + stripTypeScriptTypes(`class NavPage {
  ${methods}
}`))

// 侧栏分发只做「先关抽屉，再调用既有入口方法」，可以脱离 ArkUI 单独执行。
const sidebarMethods = page.slice(page.indexOf('  private openSidebarEntry('), page.indexOf('  private sidebarEntryUsable('))
const createSidebarPage = Function('return ' + stripTypeScriptTypes(`class SidebarPage {
  ${sidebarMethods}
}`))

function entry(key) {
  const found = nav.moreEntryByKey(key)
  assert.ok(found, `missing more entry ${key}`)
  return found
}

function navPage(overrides) {
  const Page = createPage(nav.moreEntryEnabled)
  const ui = new Page()
  const calls = []
  Object.assign(ui, {
    primaryTab: 'sessions', showFiles: false, filesPath: '', deliveredFile: undefined,
    connected: true, gateway: { connection: { address: 'http://host', token: 't' } }, activeHostId: 'host-1',
    sending: false, sendUncertain: false, showUsage: false, showCommunity: false, showAbout: false,
    openPendingNotice() { calls.push('pending'); }, openTaskNotice() { calls.push('task'); },
    restoreChatPosition() { calls.push('restore'); },
    openConnectionStatus() { calls.push('connection'); }, openWorkspaceManager() { calls.push('workspace'); },
    openSchedule() { calls.push('schedule'); }, openPlugins() { calls.push('plugins'); },
    openNotificationSettings() { calls.push('notifications'); },
    disconnect() { calls.push('disconnect'); },
  }, overrides ?? {})
  ui.calls = calls
  return ui
}

test('HarmonyOS 0.8 keeps exactly three primary entries and keeps 待办 inside the session home', () => {
  assert.deepEqual(nav.PRIMARY_ENTRIES.map(item => [item.key, item.label]),
    [['sessions', '会话'], ['files', '文件'], ['more', '更多']])
  assert.equal(nav.primaryEntryLabel('sessions'), '会话')
  assert.equal(nav.primaryEntryLabel('more'), '更多')
  assert.deepEqual(nav.MORE_GROUPS.map(group => group.key), ['host', 'extend', 'settings'])
})

test('the 更多 page aggregates the old session-home entries without renaming their control ids', () => {
  const ids = nav.moreControlIds()
  for (const legacy of ['open_usage', 'open_workspace_manager', 'open_host_schedule', 'open_plugins', 'open_community',
    'open_notification_settings', 'open_app_about']) {
    assert.ok(ids.includes(legacy), `control id ${legacy} must stay reachable from 更多`)
  }
  assert.ok(ids.includes('more_open_connection_status'))
  assert.equal(new Set(ids).size, ids.length, 'control ids must stay unique')
  // 主页（健康/用量）由连接与健康、用量统计两个入口承担，插件/社区/设置各自保留入口。
  assert.deepEqual(nav.MORE_GROUPS.find(group => group.key === 'host').entries.map(item => item.key),
    ['connection', 'usage', 'workspace', 'schedule'])
  assert.deepEqual(nav.MORE_GROUPS.find(group => group.key === 'settings').entries.map(item => item.key),
    ['notifications', 'about'])
})

test('更多 entries stay disabled while disconnected, while sending, or without a selected host', () => {
  const connected = { connected: true, hostReady: true, sending: false }
  for (const group of nav.MORE_GROUPS) {
    for (const item of group.entries) {
      assert.equal(nav.moreEntryEnabled(item, connected), true, `${item.key} should open when connected`)
      assert.equal(nav.moreEntryEnabled(item, { ...connected, connected: false }), false)
    }
  }
  assert.equal(nav.moreEntryEnabled(entry('usage'), { ...connected, sending: true }), false)
  assert.equal(nav.moreEntryEnabled(entry('plugins'), { ...connected, sending: true }), false)
  assert.equal(nav.moreEntryEnabled(entry('about'), { ...connected, sending: true }), true)
  assert.equal(nav.moreEntryEnabled(entry('notifications'), { ...connected, sending: true }), true)
  assert.equal(nav.moreEntryEnabled(entry('plugins'), { ...connected, hostReady: false }), false)
  assert.equal(nav.moreEntryEnabled(entry('usage'), { ...connected, hostReady: false }), true)
})

test('switching entries keeps the file route in sync and never leaves the files entry half-open', () => {
  const ui = navPage()
  ui.selectPrimaryTab('files')
  assert.equal(ui.primaryTab, 'files')
  assert.equal(ui.showFiles, true, 'files entry still drives the existing showFiles guards')
  assert.equal(ui.filesPath, '')
  assert.equal(ui.deliveredFile, undefined)

  ui.selectPrimaryTab('more')
  assert.equal(ui.primaryTab, 'more')
  assert.equal(ui.showFiles, false)
  // 离开文件入口等同关闭它：文件页挡住的提醒要补投。
  assert.deepEqual(ui.calls, ['pending', 'task'])

  ui.calls.length = 0
  ui.openFiles('/workspace/demo')
  assert.equal(ui.primaryTab, 'files')
  assert.equal(ui.filesPath, '/workspace/demo')
  assert.equal(ui.showFiles, true)

  ui.closeFiles()
  assert.equal(ui.primaryTab, 'sessions')
  assert.equal(ui.showFiles, false)
  assert.equal(ui.filesPath, '')
  assert.deepEqual(ui.calls, ['pending', 'task'])
})

test('opening a session always lands on the session entry', () => {
  const backToSessions = page.slice(page.indexOf('  private backToSessions('), page.indexOf('  private openSession('))
  assert.match(backToSessions, /this\.primaryTab = 'sessions';/)
  assert.match(backToSessions, /this\.showFiles = false;/)
})

test('the 更多 page dispatches to the existing routes and keeps gateway-guarded entries closed', () => {
  const ui = navPage()
  for (const key of ['connection', 'workspace', 'schedule', 'plugins', 'notifications']) {
    ui.openMoreEntry(key)
  }
  ui.openMoreEntry('about')
  assert.deepEqual(ui.calls, ['connection', 'workspace', 'schedule', 'plugins', 'notifications'])
  assert.equal(ui.showAbout, true)
  ui.openMoreEntry('usage')
  ui.openMoreEntry('community')
  assert.equal(ui.showUsage, true)
  assert.equal(ui.showCommunity, true)

  const offline = navPage({ gateway: undefined, showUsage: false, showCommunity: false })
  offline.openMoreEntry('usage')
  offline.openMoreEntry('community')
  assert.equal(offline.showUsage, false)
  assert.equal(offline.showCommunity, false)
})

test('Index.ets renders three entries for phone and wide layouts and routes files through the entry', () => {
  assert.equal(count(page, 'ForEach(PRIMARY_ENTRIES'), 2, 'bottom tabs and wide rail share PRIMARY_ENTRIES')
  assert.equal(count(page, ".id('primary_tab_' + entry.key)"), 2)
  assert.equal(count(page, 'this.primaryShell()'), 1, 'mainPage falls back to the entry shell')
  assert.equal(count(page, 'this.sessionBrowser()'), 1, 'session split only renders inside the entry shell')
  assert.equal(count(page, 'HostFilesPage({'), 1, 'files entry owns the single HostFilesPage mount')
  assert.equal(count(page, 'ForEach(MORE_GROUPS'), 1, '更多 rows render from the shared groups')
  assert.equal(count(page, 'ForEach(SIDEBAR_GROUPS'), 1, '侧栏 rows render from the shared groups')
  assert.equal(count(page, '.id(entry.controlId)'), 2, '更多 rows and sidebar rows share .id(entry.controlId)')
  for (const legacy of ['open_usage', 'open_plugins', 'open_community', 'open_app_about',
    'open_workspace_manager', 'open_host_schedule', 'open_notification_settings']) {
    assert.equal(count(page, `.id('${legacy}')`), 0, `${legacy} moved into 更多; ids stay in PrimaryNav.ets`)
  }
  // 会话首页的按钮墙收进侧栏：这些 id 只由 PrimaryNav 的 SIDEBAR_GROUPS 提供，页面按 entry.controlId 渲染。
  for (const moved of ['open_session_search', 'open_host_files', 'open_insights', 'open_model_providers',
    'toggle_archived', 'open_connection_status', 'open_send_preferences', 'clear_history_cache']) {
    assert.equal(count(page, `.id('${moved}')`), 0, `${moved} must stay inside the sidebar`)
  }
  assert.equal(count(page, ".id('open_pending')"), 0, 'the sidebar owns open_pending')
  assert.equal(count(page, ".id('open_pending_badge')"), 1, 'the page keeps a distinct pending badge')
  assert.equal(count(page, ".id('open_app_sidebar')"), 1, 'the page header opens the drawer')
  assert.equal(count(page, ".id('host_settings')"), 1)
  // 排序是高频操作，仍留在页面上。
  assert.equal(count(page, ".id('sort_sessions_time')"), 1)
  assert.equal(count(page, ".id('sort_sessions_workspace')"), 1)
})

test('the session-home button wall collapses into three sidebar groups with stable control ids', () => {
  assert.deepEqual(nav.SIDEBAR_GROUPS.map(group => group.key), ['session', 'data', 'settings'])
  assert.deepEqual(nav.SIDEBAR_GROUPS.map(group => group.label), ['会话', '数据', '设置'])
  assert.deepEqual(nav.SIDEBAR_GROUPS[0].entries.map(entry => entry.controlId),
    ['open_session_search', 'open_pending', 'toggle_archived', 'open_host_files'])
  assert.deepEqual(nav.SIDEBAR_GROUPS[1].entries.map(entry => entry.controlId),
    ['open_insights', 'open_model_providers', 'side_schedule'])
  assert.deepEqual(nav.SIDEBAR_GROUPS[2].entries.map(entry => entry.controlId),
    ['open_connection_status', 'open_send_preferences', 'clear_history_cache', 'side_appearance',
      'side_notifications', 'side_about'])
  for (const group of nav.SIDEBAR_GROUPS) {
    assert.ok(group.entries.length > 0, group.key + ' must not be empty')
    for (const entry of group.entries) {
      assert.ok(entry.label.trim().length > 0, entry.key + ' needs a label')
      assert.ok(entry.hint.trim().length > 0, entry.key + ' needs a hint')
    }
  }
  const ids = nav.sidebarControlIds()
  assert.equal(new Set(ids).size, ids.length, 'sidebar control ids must stay unique')
  // 侧栏不复用更多页的 id：同一棵树里两个入口会撞 id。
  for (const id of ids) {
    assert.ok(!nav.moreControlIds().includes(id), `${id} must not collide with 更多`)
  }
  for (const moved of ['open_session_search', 'open_host_files', 'open_insights', 'open_model_providers',
    'toggle_archived', 'open_connection_status', 'open_send_preferences', 'clear_history_cache']) {
    assert.ok(ids.includes(moved), `${moved} must stay reachable from the sidebar`)
  }
})

test('the sidebar drawer dispatches every entry to an existing route after closing itself', () => {
  const Page = createSidebarPage()
  const ui = new Page()
  const calls = []
  Object.assign(ui, {
    showArchived: false, showSendPreferences: false, showModelProviders: false,
    closeSidebar() { calls.push('close'); },
    openSearch() { calls.push('search'); },
    openPending() { calls.push('pending'); },
    openFiles() { calls.push('files'); },
    openHostInsights() { calls.push('insights'); },
    openMoreEntry(key) { calls.push('more:' + key); },
    clearHistoryCache() { calls.push('cache'); },
    openAppearance() { calls.push('appearance'); },
  })
  const route = {
    session_search: 'search', pending: 'pending', host_files: 'files', insights: 'insights',
    schedule: 'more:schedule', connection: 'more:connection', clear_cache: 'cache',
    appearance: 'appearance', notifications: 'more:notifications', about: 'more:about',
  }
  for (const key of Object.keys(route)) {
    calls.length = 0
    ui.openSidebarEntry(key)
    assert.deepEqual(calls, ['close', route[key]], key + ' must close the drawer before routing')
  }
  calls.length = 0
  ui.openSidebarEntry('model_providers')
  assert.equal(ui.showModelProviders, true)
  assert.deepEqual(calls, ['close'])
  ui.openSidebarEntry('archived')
  assert.equal(ui.showArchived, true)
  ui.openSidebarEntry('archived')
  assert.equal(ui.showArchived, false, 'the archived row toggles back to 会话')
  ui.openSidebarEntry('send_preferences')
  assert.equal(ui.showSendPreferences, true, 'the send preference panel opens on the session page')
})

test('the three-entry rewrite keeps zero runtime dependencies', () => {
  for (const file of ['oh-package.json5', 'entry/oh-package.json5']) {
    const source = fs.readFileSync(path.join(project, file), 'utf8')
    assert.match(source, /"dependencies":\s*\{\s*\}/, `${file} dependencies must stay empty`)
  }
})

function count(source, needle) {
  let total = 0
  let index = source.indexOf(needle)
  while (index !== -1) {
    total++
    index = source.indexOf(needle, index + needle.length)
  }
  return total
}
