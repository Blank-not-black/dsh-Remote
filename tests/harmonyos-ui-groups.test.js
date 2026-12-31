'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')

// Android 新版「分组标题 + 一张圆角容器 + 行」在整页界面的落地约束
// （docs/harmonyos-ui-parity.md §2.1 / §4.3 / §4.4）。
// 这里只做源码结构断言：页面不再给每一行单独套一张卡片，颜色只经 palette()，既有 uitest id 不丢。

const root = join(__dirname, '../harmonyos-next/entry/src/main/ets/components')
const read = name => readFileSync(join(root, name + '.ets'), 'utf8')
const readPage = name => readFileSync(join(root, '..', 'pages', name), 'utf8')

// 这些整页已按分组容器 + 行重排；新增同类页面时在这里登记即可获得同样的守护。
const GROUPED_PAGES = ['AppAboutPage', 'CacheCleanupPage', 'ConnectionStatusPage', 'UsageStatsPage', 'InsightsPage',
  'ModelProvidersPage', 'PluginCenterPage', 'CommunityPage', 'SessionSearchPage', 'AppearancePage']

function count(source, needle) {
  let total = 0
  let index = source.indexOf(needle)
  while (index !== -1) {
    total++
    index = source.indexOf(needle, index + needle.length)
  }
  return total
}

test('grouped pages import the shared group primitives and never hardcode a colour', () => {
  for (const name of GROUPED_PAGES) {
    const page = read(name)
    assert.match(page, /from '\.\/UiKit'/, `${name} must use the shared kit`)
    assert.match(page, /\bUiGroupHead\(/, `${name} needs a UiGroupHead`)
    // 会话搜索结果可能上千条，仍用 List 承载分组样式（surface + line + 圆角 16），不包 UiGroup。
    if (name !== 'SessionSearchPage') {
      assert.match(page, /\bUiGroup\(\{/, `${name} needs a UiGroup container`)
    }
    // 颜色只来自皮肤令牌（UiKit 之外不允许出现 #RRGGBB）。
    assert.doesNotMatch(page, /#[0-9A-Fa-f]{6,8}\b/, `${name} must not hardcode colours`)
    assert.ok(count(page, 'palette(this.paletteId)') >= 5, `${name} colours must go through palette()`)
  }
})

test('settings pages dropped the per-row UiCard pattern', () => {
  // 关于/缓存/连接状态/用量/洞察原本用 UiCard 包一行或一节，现在统一成 UiGroup。
  for (const name of ['AppAboutPage', 'CacheCleanupPage', 'ConnectionStatusPage', 'UsageStatsPage', 'InsightsPage',
    'CommunityPage']) {
    const page = read(name)
    assert.doesNotMatch(page, /\bUiCard\(/, `${name} must not wrap rows in UiCard`)
    assert.doesNotMatch(page, /from '\.\/UiKit'[\s\S]{0,0}UiCard/, `${name} must not import UiCard`)
  }
})

// 磨砂只在「分组容器 + 行」的整页上开启（docs/harmonyos-skins.md §5）：UiGroup 默认实色，
// 这些页面逐个传 translucent: true；会话搜索结果不是 UiGroup，保持实色。
const FROSTED_PAGES = ['AppAboutPage', 'CacheCleanupPage', 'ConnectionStatusPage', 'UsageStatsPage', 'InsightsPage',
  'ModelProvidersPage', 'PluginCenterPage', 'CommunityPage', 'AppearancePage']

test('every grouped settings page opts into the frosted UiGroup', () => {
  for (const name of FROSTED_PAGES) {
    const page = read(name)
    const groups = count(page, 'UiGroup({')
    assert.ok(groups > 0, `${name} must have UiGroup containers`)
    assert.equal(count(page, 'translucent: true'), groups,
      `${name}: every UiGroup must opt into frost (one translucent: true per container)`)
    // 只换底色/磨砂，圆角、描边与既有 id 不动。
    assert.match(page, /UiGroup\(\{ viewId: '[^']+', translucent: true \}\)/)
  }
  // 会话搜索页是 List 自绘（大量检索结果），本轮不铺磨砂。
  assert.doesNotMatch(read('SessionSearchPage'), /\bUiGroup\(\{/)
  assert.doesNotMatch(read('SessionSearchPage'), /translucent: true/)
})

test('the more page and the session/file list containers are frosted too', () => {
  const page = readPage('Index.ets')
  const more = page.slice(page.indexOf('private moreEntry()'), page.indexOf('private sessionBrowser()'))
  assert.match(more, /UiGroup\(\{ viewId: 'more_' \+ group\.key, translucent: true \}\)/,
    '更多页三组都走 UiGroup 的磨砂开关')
  // 会话首页会话列表是 List 自绘，直接复用 UiGroup 的 77% panelGlass + backdropBlur。
  const sessionList = page.slice(page.indexOf('private sessionList()'), page.indexOf('private conversation()'))
  assert.match(sessionList, /List\(\{ space: 0, scroller: this\.catalogScroller \}\)/)
  assert.match(sessionList, /\.backgroundColor\(palette\(this\.paletteId\)\.panelGlass\)\s*\n\s*\.backdropBlur\(PANEL_BLUR_RADIUS\)/,
    '会话列表容器面板玻璃底 + backdropBlur（不叠材料色）')
  assert.doesNotMatch(sessionList, /\.backgroundBlurStyle\(/, '列表不能用会盖住玻璃的材料层')
  assert.match(sessionList, /\.borderRadius\(16\)/)
  assert.match(sessionList, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)

  // 文件页文件列表同样是 List 自绘：保留虚拟化，视觉令牌与磨砂 UiGroup 一致。
  const files = read('HostFilesPage')
  assert.match(files, /import \{[^}]*PANEL_BLUR_RADIUS[^}]*\} from '\.\.\/services\/Appearance'/)
  const list = files.slice(files.indexOf('private entryList()'))
  assert.match(list, /\.backgroundColor\(palette\(this\.paletteId\)\.panelGlass\)\s*\n\s*\.backdropBlur\(PANEL_BLUR_RADIUS\)/,
    '文件列表容器面板玻璃底 + backdropBlur（不叠材料色）')
  assert.doesNotMatch(list, /\.backgroundBlurStyle\(/)
  assert.match(list, /List\(\) \{/)
  assert.match(list, /\.borderRadius\(16\)/)
  assert.match(list, /\.clip\(true\)/)
  // 行分隔线与描边仍用不透明 line，不因更透而淡化。
  assert.match(list, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
})

test('long-form chat and the already-frosted chrome keep their own treatments', () => {
  // 对话页助手消息卡仍是实色 surface（长文可读性优先），不为磨砂改造；
  // 顶栏/输入卡已有的 navGlass/glass 磨砂也不重复叠。
  const page = readPage('Index.ets')
  const chat = page.slice(page.indexOf('private chatMessage('), page.indexOf('private failureCard('))
  assert.doesNotMatch(chat, /translucent: true/)
  assert.doesNotMatch(chat, /backgroundBlurStyle/)
  assert.match(chat, /\.backgroundColor\(message\.user \? palette\(this\.paletteId\)\.accent : palette\(this\.paletteId\)\.surface\)/)
  const conversation = page.slice(page.indexOf('private conversation()'), page.indexOf('private primaryShell()'))
  assert.doesNotMatch(conversation, /translucent: true/)
})

test('the files page follows the new Android layout and keeps its ids', () => {
  const page = read('HostFilesPage')
  // 页头：文件 24/700（UiPageHead）+ 收件箱 chip。
  assert.match(page, /UiPageHead\(\{ title: this\.pickingDirectory \? '选择主机目录' : this\.initialFile \? '交付文件' : '文件'/)
  assert.match(page, /label: '收件箱'/)
  assert.match(page, /'host_files_inbox'/)
  // 两段选择条、路径行、按钮行、文件分组行。
  assert.match(page, /'host_files_scope_workspace'/)
  assert.match(page, /'host_files_roots'/)
  assert.match(page, /'host_files_up'/)
  assert.match(page, /'host_files_refresh'/)
  assert.match(page, /'host_directory_path'/)
  assert.match(page, /'choose_workspace_directory'/)
  assert.match(page, /'pick_host_upload'/)
  assert.match(page, /'host_files_workspace'/)
  assert.match(page, /controlId: 'host_file_row_' \+ index/)
  assert.match(page, /symbol: entry\.type === 'dir' \? 'folder' : 'doc_text'/)
  assert.match(page, /description: this\.entryDescription\(entry\)/)
  assert.match(page, /'目录' :[\s\S]{0,120}?this\.dateText\(entry\.mtimeMs\)/) // 目录 · 日期
  assert.match(page, /'文件 · ' \+ fileSizeText\(entry\.size\)/)
  // 文件列表仍用 List 虚拟化，但视觉令牌与磨砂 UiGroup 一致（panelGlass + backdropBlur + radius 16 + clip）。
  assert.match(page, /List\(\) \{\s*\n\s*ForEach\(this\.directory\.entries/)
  assert.match(page, /\.borderRadius\(16\)[\s\S]{0,200}?\.backgroundColor\(palette\(this\.paletteId\)\.panelGlass\)/)
  assert.match(page, /\.backdropBlur\(PANEL_BLUR_RADIUS\)/)
  assert.match(page, /\.clip\(true\)/)
  // 上传/下载/预览/权限逻辑保留：确认与取消上传、下载、图片预览、Markdown 预览都在。
  for (const id of ['confirm_host_upload', 'cancel_host_upload', 'host_file_download', 'cancel_host_download',
    'host_delivery_image', 'host_file_preview', 'host_files_status', 'host_file_background', 'host_files_back']) {
    assert.ok(page.includes("'" + id + "'"), `missing preserved id ${id}`)
  }
})

test('the files entry keeps the existing host file page mount', () => {
  const page = readPage('Index.ets')
  assert.equal(count(page, 'HostFilesPage({'), 1, 'files entry owns the single HostFilesPage mount')
  assert.match(page, /HostFilesPage\(\{ connection: this\.gateway\.connection, initialPath: this\.filesPath,/)
  assert.match(page, /openFiles\(\)/)
})

test('settings rows keep their original control ids as row ids', () => {
  const about = read('AppAboutPage')
  for (const id of ['close_app_about', 'installed_app_version', 'installed_app_build', 'open_cache_cleanup',
    'check_harmonyos_update', 'harmonyos_update_status', 'open_harmonyos_version_release', 'copy_harmonyos_release_sha',
    'open_project_releases']) {
    assert.ok(about.includes("'" + id + "'") || about.includes('"' + id + '"'), `about must keep ${id}`)
  }
  const cache = read('CacheCleanupPage')
  for (const id of ['cache_back', 'cache_refresh', 'cache_loading', 'cache_total_size', 'cache_total_entries',
    'cache_clear_images', 'cache_clear_history', 'cache_clear_temp', 'cache_clear_all', 'cache_confirm',
    'cache_confirm_cancel', 'cache_confirm_clear', 'cache_error', 'cache_feedback']) {
    assert.ok(cache.includes("'" + id + "'"), `cache page must keep ${id}`)
  }
  assert.match(cache, /controlId: 'cache_row_' \+ row\.kind/)
  assert.ok(cache.includes("'cache_clear_images'"), 'cache page must keep cache_clear_images')

  const connection = read('ConnectionStatusPage')
  for (const id of ['close_connection_status', 'connection_transport', 'connection_gateway', 'connection_version',
    'connection_credential', 'connection_upstream', 'connection_app_mux', 'connection_app_host',
    'connection_gateway_mux', 'connection_gateway_host', 'preview_diagnostics', 'copy_diagnostics',
    'diagnostics_preview', 'probe_connection', 'resync_connection', 'copy_connection_status',
    'connect_diagnosed_host', 'connection_feedback']) {
    assert.ok(connection.includes("'" + id + "'"), `connection page must keep ${id}`)
  }

  const usage = read('UsageStatsPage')
  for (const id of ['usage_back', 'usage_refresh', 'usage_total_tokens', 'usage_day_empty', 'usage_hour_']) {
    assert.ok(usage.includes("'" + id + "'") || usage.includes("'" + id + "' +"), `usage page must keep ${id}`)
  }
  assert.match(usage, /'usage_range_' \+ days/, 'usage range ids stay `usage_range_<days>`')
  assert.match(usage, /id\('usage_day_' \+ day\.date\)/)
})

test('the omitted pages use the same row treatment instead of per-item cards', () => {
  // 会话操作面板：五个动作改为一张容器里的行，id 由 UiRow.controlId 透传。
  const actions = read('SessionActions')
  assert.match(actions, /\bUiGroupHead\(/)
  assert.match(actions, /controlId: 'action_rename'/)
  assert.match(actions, /controlId: 'action_stop'/)
  assert.match(actions, /controlId: 'action_pin'/)
  assert.match(actions, /controlId: 'action_archive'/)
  assert.match(actions, /controlId: 'action_restore'/)

  // 回合改动：回合与文件都是分组行，id 保留。
  const changes = read('TurnChangesPage')
  assert.match(changes, /controlId: 'change_turn_' \+ item\.turn/)
  assert.match(changes, /controlId: 'change_file_' \+ file\.index/)

  // 子代理与工作区管理、自动化任务：列表行不再逐行套卡片。
  for (const name of ['SubagentsPage', 'WorkspaceManagementPage', 'HostSchedulePage']) {
    const page = read(name)
    assert.match(page, /\bUiGroupHead\(/, `${name} needs a group head over its list`)
    assert.match(page, /\.borderRadius\(16\)[\s\S]{0,200}?\.backgroundColor\(palette\(this\.paletteId\)\.surface\)/,
      `${name} list container must use the shared group tokens`)
  }
  const subagents = read('SubagentsPage')
  assert.match(subagents, /private entryRow\(row: SubagentEntry, index: number\)/)
  assert.match(subagents, /border\(\{ width: \{ top: index === 0 \? 0 : 1 \}/)
  const workspaces = read('WorkspaceManagementPage')
  assert.match(workspaces, /border\(\{ width: \{ top: index === 0 \? 0 : 1 \}/)
  const schedule = read('HostSchedulePage')
  assert.match(schedule, /private taskRow\(task: ScheduleTask, index: number\)/)
})

test('the grouped work keeps zero new runtime dependencies', () => {
  for (const file of ['oh-package.json5', 'entry/oh-package.json5']) {
    const source = readFileSync(join(__dirname, '../harmonyos-next', file), 'utf8')
    assert.match(source, /"dependencies":\s*\{\s*\}/, `${file} dependencies must stay empty`)
  }
})
