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
  return { PRIMARY_ENTRIES, MORE_GROUPS, SIDEBAR_GROUPS, SIDEBAR_RAIL, sidebarRailControlIds, sidebarRailByKey,
    moreEntryEnabled, moreEntryByKey, moreControlIds, sidebarControlIds, primaryEntryLabel };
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

test('inbox back keeps the current directory and delivery target, leaving Files resets the inbox', () => {
  const back = page.slice(page.indexOf('  onBackPress(): boolean {'), page.indexOf('\n  }', page.indexOf('  onBackPress(): boolean {')) + 4)
  const Back = Function('return ' + stripTypeScriptTypes('class Back { ' + back + ' }'))()
  const target = { path: '/work/a.txt' }
  const ui = navPage({ primaryTab: 'files', filesPath: '/work', deliveredFile: target,
    showFiles: true, showFileInbox: true, filesBack: 3 })
  assert.equal(Back.prototype.onBackPress.call(ui), true)
  assert.equal(ui.showFileInbox, false)
  assert.equal(ui.filesBack, 3)
  assert.equal(ui.filesPath, '/work')
  assert.equal(ui.deliveredFile, target)
  assert.deepEqual(ui.calls, [])
  assert.equal(Back.prototype.onBackPress.call(ui), true)
  assert.equal(ui.filesBack, 4)
  ui.showFileInbox = true
  ui.selectPrimaryTab('more')
  assert.equal(ui.showFileInbox, false)
  ui.selectPrimaryTab('files')
  assert.equal(ui.showFileInbox, false)
})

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
  // 进入会话后隐藏底部 dock（in-session），只留输入卡。
  assert.match(page, /if \(!this\.wideLayout && !this\.active\) this\.primaryTabBar\(\)/)
  assert.equal(count(page, 'this.sessionBrowser()'), 1, 'session split only renders inside the entry shell')
  assert.equal(count(page, 'HostFilesPage({'), 1, 'files entry owns the single HostFilesPage mount')
  assert.equal(count(page, 'ForEach(MORE_GROUPS'), 1, '更多 rows render from the shared groups')
  assert.equal(count(page, 'ForEach(SIDEBAR_GROUPS'), 1, '侧栏 rows render from the shared groups')
  assert.equal(count(page, 'controlId: entry.controlId'), 2, '更多/设置行都经 UiRow 透传 control id')
  // 更多页与设置面板每组一个分组标题/容器；连接页（未连接时的首页）另有 4 个分组标题、
  // 3 张分组容器（局域网/配对/手动连接），两个配对复核各 1 张信息容器；
  // 通知与后台页（v8 重排）再按通知 / 后台检查 / 离线推送 / 峰谷提醒加 4 组与 7 行。
  assert.equal(count(page, 'UiGroupHead('), 11, '更多/设置 + 连接页四段 + 通知页五组')
  assert.equal(count(page, 'UiGroup({'), 12, '我的设备 + 更多/设置 + 连接页三张 + 两张复核信息容器 + 通知页四张')
  // 多出的一行是「操作回执」：与 APPEARANCE_ENTRY 相同，单列在「主机」组末尾。
  assert.equal(count(page, 'UiRow({'), 18,
    '我的设备、云中转、主机工具 + 更多页动态行 + 操作回执行 + 外观行 + 设置面板动态行 +「+」sheet 四行 + 通知页七行')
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
  // 排序是高频操作，仍留在页面上（一个 34 高的小控件，两种模式共用）。
  assert.equal(count(page, "'sort_sessions_time'"), 1)
  assert.equal(count(page, "'sort_sessions_workspace'"), 1)
  assert.equal(count(page, ".id('workspace_selector')"), 1)
  assert.equal(count(page, ".id('workspace_more')"), 1)
})

test('the 更多 page renders grouped containers with inline icons and a single host icon button', () => {
  const more = page.slice(page.indexOf('private moreEntry()'), page.indexOf('private sessionBrowser()'))
  assert.match(more, /UiPageHead\(\{ title: '更多', subtitle: this\.address/)
  assert.match(more, /controlId: 'open_device_hub'[\s\S]*?onTap: \(\) => this\.openDeviceHub\(\)/)
  assert.match(page, /DeviceHubPage\(\{ gateway: this\.gateway, items: this\.computerList\(\)/)
  assert.match(more, /UiIconButton\(\{ symbol: 'square_stack_3d'/)
  assert.match(more, /\.id\('more_host_settings'\)/)
  assert.doesNotMatch(more, /Button\('主机'\)/, '页头文字按钮换成 34×34 图标按钮')
  assert.doesNotMatch(more, /backgroundColor\(palette\(this\.paletteId\)\.card\)/, '不再每行一张卡')
  assert.match(more, /ForEach\(MORE_GROUPS[\s\S]*?UiGroupHead\(\{ title: group\.label/)
  assert.match(more, /UiGroup\(\{ viewId: 'more_' \+ group\.key, translucent: true \}\)/)
  assert.match(more, /ForEach\(group\.entries, \(entry: MoreEntryDef, index: number\)/)
  assert.match(more, /symbol: this\.moreEntrySymbol\(entry\.key\)/)
  assert.match(more, /first: index === 0/)
  assert.match(more, /isEnabled: this\.moreEntryUsable\(entry\)/)
  assert.match(more, /onTap: \(\) => this\.openMoreEntry\(entry\.key\)/)
  // 外观与皮肤保持独立数据源，但渲染为「设置」组最后一行。
  assert.match(more, /controlId: APPEARANCE_ENTRY\.controlId/)
  // entry.key → sys.symbol 映射（名字同时由文件末尾的 SDK 符号表测试核对）。
  const symbols = {
    connection: 'desktop', usage: 'doc_text', workspace: 'folder_badge_plus', schedule: 'clock',
    plugins: 'square_grid_2x2', community: 'text_bubble_left_2', notifications: 'bell',
    about: 'info_circle', appearance: 'paintbrush',
  }
  for (const [key, symbol] of Object.entries(symbols)) {
    assert.match(page, new RegExp("case '" + key + "':\\s*\\r?\\n\\s*return '" + symbol + "';"),
      `${key} must map to ${symbol}`)
  }
})

test('the 设置 panel renders three grouped containers instead of one card per row', () => {
  const settings = page.slice(page.indexOf('private sidebarSettingsPanel()'),
    page.indexOf('private sidebarVersionPanel()'))
  assert.match(settings, /ForEach\(SIDEBAR_GROUPS, \(group: SidebarGroupDef\) =>/)
  assert.match(settings, /UiGroupHead\(\{ title: group\.label/)
  assert.match(settings, /UiGroup\(\{ viewId: 'side_' \+ group\.key \}\)/)
  assert.match(settings, /ForEach\(group\.entries, \(entry: SidebarEntryDef, index: number\)/)
  assert.match(settings, /controlId: entry\.controlId, title: this\.sidebarEntryLabel\(entry\)/)
  assert.match(settings, /description: this\.sidebarEntryHint\(entry\)/)
  assert.match(settings, /first: index === 0/)
  assert.match(settings, /isEnabled: this\.sidebarEntryUsable\(entry\)/)
  assert.match(settings, /onTap: \(\) => this\.openSidebarEntry\(entry\.key\)/)
  assert.doesNotMatch(settings, /backgroundColor\(palette\(this\.paletteId\)\.card\)/, '不再每行一张卡')
})

test('the session-home button wall collapses into three 设置 panel groups with stable control ids', () => {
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

// Android/Web 的 group-drawer-rail 顺序；HarmonyOS 侧栏按同一顺序渲染图标栏。
const RAIL_ORDER = ['close', 'new', 'search', 'recent', 'files', 'operations', 'plugins', 'groups', 'settings',
  'version']

test('the sidebar rail keeps the Android/Web icon order with unique, real symbol names', () => {
  const rail = nav.SIDEBAR_RAIL
  assert.deepEqual(rail.map(item => item.key), RAIL_ORDER)
  assert.deepEqual(rail.map(item => item.controlId), RAIL_ORDER.map(key => 'side_rail_' + key))
  assert.deepEqual(nav.sidebarRailControlIds(), rail.map(item => item.controlId))
  assert.equal(new Set(nav.sidebarRailControlIds()).size, rail.length, 'rail control ids must stay unique')
  for (const item of rail) {
    assert.ok(item.label.trim().length > 0, item.key + ' needs an accessibility label')
    assert.ok(item.symbol.trim().length > 0, item.key + ' needs a sys.symbol name')
    // $r('sys.symbol.' + symbol) 是运行时解析，名字里不能带点或空格。
    assert.match(item.symbol, /^[a-z0-9_]+$/, item.key + ' symbol must be a plain symbol name')
  }
  // 关闭/新建/搜索/最近/文件/操作/插件/分组/设置/版本，与 Web 的 rail 顺序一一对应。
  assert.equal(nav.sidebarRailByKey('new').symbol, 'plus')
  assert.equal(nav.sidebarRailByKey('search').symbol, 'magnifyingglass')
  assert.equal(nav.sidebarRailByKey('recent').symbol, 'clock')
  assert.equal(nav.sidebarRailByKey('files').symbol, 'folder')
  assert.equal(nav.sidebarRailByKey('operations').symbol, 'doc_text')
  assert.equal(nav.sidebarRailByKey('settings').symbol, 'slider_horizontal_2')
  assert.equal(nav.sidebarRailByKey('version').symbol, 'info_circle')
  // 左栏与设置面板共用一棵树：两套 id 不能撞。
  for (const id of nav.sidebarRailControlIds()) {
    assert.ok(!nav.sidebarControlIds().includes(id), `${id} must not collide with the 设置 panel`)
    assert.ok(!nav.moreControlIds().includes(id), `${id} must not collide with 更多`)
  }
})

// 本机装了 DevEco 时用 SDK 的真实符号表核对；CI/无 SDK 的机器跳过（symbol 仍由唯一性/格式断言兜底）。
const devEcoSdk = process.env.DEVECO_SDK_HOME || path.join('D:\\DevEco Studio', 'sdk')
const sysResourceFile = path.join(devEcoSdk, 'default/openharmony/ets/build-tools/ets-loader/sysResource.js')
const sysResourceAvailable = fs.existsSync(sysResourceFile)

test('every sidebar rail symbol exists in the local SDK sys.symbol table',
  { skip: sysResourceAvailable ? false : 'DevEco SDK sysResource.js not installed on this machine' }, () => {
    const source = fs.readFileSync(sysResourceFile, 'utf8')
    const start = source.indexOf('    symbol: {')
    assert.ok(start >= 0, 'sysResource.js must contain a symbol section')
    const tail = source.slice(start + 1)
    const next = tail.search(/\n    [a-z]+: \{/)
    const section = next > 0 ? tail.slice(0, next) : tail
    const names = new Set([...section.matchAll(/^\s*([a-z0-9_]+):\s*\d+,/gm)].map(match => match[1]))
    assert.ok(names.size > 3000, 'the symbol table looks truncated: ' + names.size)
    for (const item of nav.SIDEBAR_RAIL) {
      assert.ok(names.has(item.symbol), `sys.symbol.${item.symbol} (${item.key}) is missing from the SDK`)
    }
    // 更多页行内图标同样必须是 SDK 真实符号（$r 运行时解析，写错只会在真机缺图标）。
    for (const symbol of ['desktop', 'doc_text', 'folder_badge_plus', 'clock', 'square_grid_2x2',
      'text_bubble_left_2', 'bell', 'info_circle', 'paintbrush']) {
      assert.ok(names.has(symbol), `sys.symbol.${symbol} (更多页行图标) is missing from the SDK`)
    }
  })

test('Index.ets renders the icon rail and mounts exactly one content panel at a time', () => {
  const drawer = page.slice(page.indexOf('private sidebarPanel()'), page.indexOf('private mainPage()'))
  assert.match(drawer, /ForEach\(this\.sidebarRailMiddle\(\), \(rail: SidebarRailDef\) =>/)
  assert.match(drawer, /SymbolGlyph\(\$r\('sys\.symbol\.' \+ rail\.symbol\)\)/)
  assert.match(drawer, /\.id\(rail\.controlId\)/, 'rail ids come from PrimaryNav.SIDEBAR_RAIL')
  assert.match(drawer, /\.width\(SIDEBAR_RAIL_WIDTH\)/)
  assert.match(drawer, /\.constraintSize\(\{ maxWidth: SIDEBAR_SLIDE_DISTANCE \}\)/)
  // 图标栏与内容面板在同一个滑入容器里。
  assert.match(drawer, /this\.sidebarRail\(\)[\s\S]*?if \(this\.sidebarPanelKey !== ''\) this\.sidebarPanelBody\(\)/)
  assert.match(drawer, /\.translate\(\{ x: this\.sidebarShift \* SIDEBAR_SLIDE_DISTANCE \}\)/)
  assert.match(drawer, /\.backgroundBlurStyle\(BlurStyle\.COMPONENT_THICK, \{ colorMode: this\.blurMode\(\) \}\)/)
  // 标题行 + 收起按钮：收起只收面板。
  assert.match(drawer, /\.id\('side_panel_title'\)/)
  assert.match(drawer, /Text\('‹ 收起'\)\.id\('collapse_sidebar_panel'\)/)
  assert.match(drawer, /this\.collapseSidebarPanel\(\)/)
  // 九个面板各有稳定 id，同一时刻只挂载一个。
  for (const key of ['new', 'search', 'recent', 'files', 'operations', 'plugins', 'groups', 'settings', 'version']) {
    assert.match(page, new RegExp("\\.id\\('side_panel_" + key + "'\\)"), `side_panel_${key} must stay stable`)
    assert.match(drawer, new RegExp("this\\.sidebarPanelKey === '" + key + "'"))
  }
  // 待处理角标：红色小点 + 计数。
  assert.match(drawer, /rail\.key === 'operations' && this\.pendingRequests\.length > 0/)
  assert.match(drawer, /this\.pendingCountLabel\(\)/)
  assert.match(drawer, /backgroundColor\(\$r\('app\.color\.danger'\)\)/)
  // 顶栏：brand 副标题（主机名）保留 host_settings 入口；右侧只有插件快捷与连接胶囊。
  assert.match(page, /Text\('DSH Remote'\)\.fontSize\(13\.5\)/)
  assert.match(page, /Text\('DSH Remote'\)\.fontSize\(13\.5\)[\s\S]{0,1600}?\.id\('open_app_sidebar'\)/)
  assert.match(page, /\.id\('open_app_sidebar'\)[\s\S]{0,220}?Blank\(\)[\s\S]{0,900}?\.id\('conn_badge'\)/)
  assert.match(page, /\.id\('open_plugin_shortcuts'\)[\s\S]{0,300}?\.id\('conn_badge'\)/)
  assert.match(page, /\.id\('host_settings'\)/, 'the brand subtitle keeps the host control id')
  assert.doesNotMatch(page, /Text\(this\.hostTitle\(\)\)/, 'brand 不再放主机地址')
  // 新版首页顶栏没有刷新/主机按钮（刷新收进侧栏），也没有统计条。
  assert.equal(count(page, ".id('refresh_session_catalog')"), 1)
  const topbarStart = page.indexOf('// 顶栏：品牌点');
  const topbarEnd = page.indexOf('// 标题行：24sp');
  assert.ok(topbarStart > 0 && topbarEnd > topbarStart, 'topbar block must stay delimited')
  assert.doesNotMatch(page.slice(topbarStart, topbarEnd), /refresh_session_catalog/)
  assert.equal(count(page, ".id('stat_running')"), 0)
  // 标题行：24sp 单行 + 实心「+ 新会话」。
  const head = page.slice(page.indexOf("Text(uiLabel(this.showArchived ? '已归档' : '会话', this.uiLanguage))"),
    page.indexOf(".id('open_create')") + 40)
  assert.match(head, /Text\(uiLabel\(this\.showArchived \? '已归档' : '会话', this\.uiLanguage\)\)\.fontSize\(FONT\.page\)[\s\S]{0,160}?\.maxLines\(1\)/)
  assert.match(head, /Button\(\{ type: ButtonType\.Normal \}\)[\s\S]{0,400}?\.id\('open_create'\)/)
  assert.match(page, /SymbolGlyph\(\$r\('sys\.symbol\.layout_left_right'\)\)/)
  // 对话页次要操作收进「更多操作」菜单，旧 id 留在 MenuItem 上；消息区有「对话」小节。
  assert.match(page, /\.id\('open_session_more'\)[\s\S]{0,80}?\.bindMenu\(this\.sessionActionsMenu, this\.menuOptions\(\)\)/)
  assert.match(page, /\.id\('chat_conversation_section'\)/)
  assert.match(page, /\.id\('open_app_sidebar'\)/)
  // 返回键：先收面板，再关抽屉。
  assert.match(page, /if \(this\.sidebarPanelKey !== ''\) this\.collapseSidebarPanel\(\);\s*else this\.closeSidebar\(\);/)
})

test('rail taps toggle one panel at a time, keep the rail when collapsing and close the drawer from ×', () => {
  const panelMethods = page.slice(page.indexOf('  private openSidebarPanel('),
    page.indexOf('  private sidebarPanelTitle('))
  const Page = Function('return ' + stripTypeScriptTypes(`class PanelPage {
  ${panelMethods}
}`))()
  const ui = new Page()
  const calls = []
  Object.assign(ui, {
    sidebarPanelKey: '',
    closeSidebar() { calls.push('close'); },
    readGatewayVersion() { calls.push('version'); },
  })
  ui.openSidebarPanel('new')
  assert.equal(ui.sidebarPanelKey, 'new', 'tapping an icon opens its panel')
  assert.deepEqual(calls, [])
  ui.openSidebarPanel('new')
  assert.equal(ui.sidebarPanelKey, '', 'tapping the active icon collapses the panel')
  ui.openSidebarPanel('recent')
  assert.equal(ui.sidebarPanelKey, 'recent', 'switching icons replaces the panel')
  ui.openSidebarPanel('version')
  assert.equal(ui.sidebarPanelKey, 'version')
  assert.deepEqual(calls, ['version'], 'the version panel reads the gateway version once')
  ui.openSidebarPanel('close')
  assert.deepEqual(calls, ['version', 'close'], '× closes the whole drawer')
  assert.equal(ui.sidebarPanelKey, 'version', '× does not try to collapse a panel first')
})

test('every panel key has a title and an unknown key falls back to an empty title', () => {
  const titleMethods = page.slice(page.indexOf('  private sidebarPanelTitle('),
    page.indexOf('  private sidebarRailSelected('))
  const Page = Function('return ' + stripTypeScriptTypes(`class TitlePage {
  ${titleMethods}
}`))()
  const ui = new Page()
  const expected = {
    new: '新建会话', search: '搜索会话', recent: '最近会话', files: '主机文件',
    operations: '待处理与回执', plugins: '插件', groups: '主机与分组', settings: '设置', version: '版本与关于',
  }
  for (const key of Object.keys(expected)) {
    ui.sidebarPanelKey = key
    assert.equal(ui.sidebarPanelTitle(), expected[key], key + ' needs a panel title')
  }
  ui.sidebarPanelKey = ''
  assert.equal(ui.sidebarPanelTitle(), '', 'the closed drawer has no title')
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
