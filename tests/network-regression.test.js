'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')

test('前端实时流遵守 DSH downlink-only 协议', () => {
  for (const file of [
    path.join(ROOT, 'public/app.js'),
    path.join(ROOT, 'public/desktop/desktop.js')
  ]) {
    const source = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(source, /\.send\(\s*['"]ping['"]\s*\)/, file)
    assert.doesNotMatch(source, /_staleTimer/, file)
    assert.match(source, /new window\.DshNetwork\.RealtimeStreams/, file)
    assert.match(source, /generation/, file)
    assert.match(source, /api\/ws-ticket/, file)
  }
  const network = fs.readFileSync(path.join(ROOT, 'public/network.js'), 'utf8')
  assert.doesNotMatch(network, /\bws\.send\(/)
  assert.match(network, /channel\.attempt === attempt && connection\.valid\(\)/)
})

test('插件自愈不因上游暂时不可达而重启网关', () => {
  const source = fs.readFileSync(path.join(ROOT, 'packages/plugin/index.mjs'), 'utf8')
  assert.doesNotMatch(source, /health\.upstreamOk\s*===\s*false/)
  assert.match(source, /upstreamReachable/)
})

test('网关为 VPN 连接暴露可调的 Ping/Pong 和握手超时', () => {
  const source = fs.readFileSync(path.join(ROOT, 'gateway.js'), 'utf8')
  assert.match(source, /GATEWAY_WS_PING_MS/)
  assert.match(source, /GATEWAY_WS_PONG_TIMEOUT_MS/)
  assert.match(source, /GATEWAY_WS_UPGRADE_TIMEOUT_MS/)
  assert.match(source, /startWsHeartbeat/)
  assert.match(source, /upstream websocket upgrade failed/)
  assert.match(source, /UPSTREAM_TRANSPORT/)
  assert.match(source, /UPSTREAM_PORT/)
})

test('网关同时保留旧版双流与新版 remote.mux 协议适配', () => {
  const source = fs.readFileSync(path.join(ROOT, 'gateway.js'), 'utf8')
  assert.match(source, /\/api\/events\.\$\{kind\}/)
  assert.match(source, /\/api\/remote\.mux/)
  assert.match(source, /endpoint: '\$events'/)
  assert.match(source, /endpoint: 'session\/control'/)
  assert.match(source, /endpoint: 'workspace\/follow'/)
  assert.match(source, /endpoint: 'session\/follow'/)
  assert.match(source, /callUpstreamRemote\('session\/list'/)
  assert.match(source, /callUpstreamRemote\('session\/events'/)
  assert.match(source, /callUpstreamRemote\('session\/page'/)
  assert.match(source, /startCompatibleEventCollectors[\s\S]*startEventCollector\('mux'\)[\s\S]*startEventCollector\('host'\)/)
})

test('反馈默认走公网 HTTPS 收集器，不依赖用户加入项目内网', () => {
  const source = fs.readFileSync(path.join(ROOT, 'gateway.js'), 'utf8')
  assert.match(source, /DSH_REMOTE_FEEDBACK_URL/)
  assert.match(source, /https:\/\/vm-0-2-ubuntu\.tail1f6fc4\.ts\.net\/submit/)
  assert.doesNotMatch(source, /https?:\/\/100\.84\.128\.29\/submit/)
})

test('同源 WebUI 不会因为 state.server 为空而误报网关离线', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /healthUrl:.*connection\.server \|\| location\.origin/, relative)
  }
})

test('mux/host 后打开的通道也会刷新用户可见总览', () => {
  const mobile = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  const desktop = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  const updateBody = source => source.match(/function updateConn\(\) \{([\s\S]*?)\n\}/)?.[1] || ''
  assert.match(updateBody(mobile), /^\s*renderOverview\(\)/m)
  assert.match(updateBody(desktop), /^\s*renderOverviewDesktop\(\)/m)
})

test('待审批请求在所属会话内完整显示，并保留主页全局入口', () => {
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const mobile = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  const mobileCss = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8')
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktop = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  const desktopCss = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.css'), 'utf8')
  assert.match(mobileHtml, /id="session-pending"[^>]*aria-live="polite"/)
  assert.match(desktopHtml, /id="session-pending"[^>]*aria-live="polite"/)
  assert.match(mobile, /state\.approvals\.filter\(a => a\.sessionId === sessionId\)/)
  assert.match(desktop, /state\.approvals\.filter\(a => a\.sessionId === sessionId\)/)
  assert.match(mobile, /function approvalDetail\([\s\S]*a\?\.arguments[\s\S]*a\?\.callId/)
  assert.match(desktop, /function desktopApprovalDetail\([\s\S]*a\?\.arguments[\s\S]*a\?\.callId/)
  assert.match(mobileCss, /\.overview-item-title[^}]*overflow-wrap:anywhere/)
  assert.match(desktopCss, /\.ds-overview-item-title[^}]*overflow-wrap:anywhere/)
})

test('并发会话卡片请求不会重复追加子代理', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /const renderGeneration = \+\+sessionCardsRenderGeneration/, relative)
    assert.match(source, /renderGeneration !== sessionCardsRenderGeneration \|\| state\.current !== sessionId/, relative)
  }
})

test('手机与桌面使用共享子代理树组件', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.ok(source.includes('DshSubagents?.configure'), relative)
    assert.ok(source.includes('read: loadSessionSubagents'), relative)
  }
  for (const relative of ['public/index.html', 'public/desktop/desktop.html']) {
    const html = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.ok(html.includes('subagents.js') && html.includes('subagents.css'), relative)
  }
})

test('morphicons 以本地 Web Component 接入并保留静态 SVG 回退', () => {
  const init = fs.readFileSync(path.join(ROOT, 'public/morphicons-init.js'), 'utf8')
  assert.match(init, /defineMorphIcon\(\)/)
  assert.match(init, /new MutationObserver/)
  assert.match(init, /data-morph-state/)
  for (const file of [
    'public/vendor/morphicons/LICENSE',
    'public/vendor/morphicons/README.md',
    'public/vendor/morphicons/element.js',
    'public/vendor/morphicons/controller-CXZuwJ_M.js',
    'public/vendor/morphicons/dom.js',
    'public/vendor/morphicons/spring-CFHloqPP.js',
    'public/vendor/morphicons/normalize-CYnN3Npw.js'
  ]) assert.ok(fs.existsSync(path.join(ROOT, file)), file)
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const pluginHtml = fs.readFileSync(path.join(ROOT, 'public/plugin.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const pluginJs = fs.readFileSync(path.join(ROOT, 'public/plugin.js'), 'utf8')
  assert.match(mobileHtml, /type="module" src="morphicons-init\.js"/)
  assert.match(desktopHtml, /type="module" src="\.\.\/morphicons-init\.js"/)
  assert.match(mobileHtml, /id="fs-ico"[\s\S]{0,400}data-morph-open=/)
  assert.match(pluginHtml, /id="plugin-toggle-icon"[\s\S]{0,300}data-morph-open=/)
  assert.match(pluginHtml, /type="module" src="morphicons-init\.js"/)
  assert.match(pluginJs, /plugin-toggle-icon.*data-morph-state/, 'plugin toggle state')
})

test('GSAP 动效层使用 timeline、stagger 和 reduced-motion 保护', () => {
  const motion = fs.readFileSync(path.join(ROOT, 'public/motion.js'), 'utf8')
  assert.ok(fs.existsSync(path.join(ROOT, 'public/vendor/gsap/gsap.min.js')))
  assert.ok(fs.existsSync(path.join(ROOT, 'public/vendor/gsap/NOTICE.md')))
  assert.match(motion, /gsap\.timeline\(/)
  assert.match(motion, /gsap\.fromTo\(/)
  assert.match(motion, /prefers-reduced-motion/)
  assert.match(motion, /stagger:/)
  assert.match(motion, /power2\.out/)
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /DshMotion\?\.view/, relative)
    assert.match(source, /DshMotion\?\.list/, relative)
  }
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  assert.match(mobileHtml, /vendor\/gsap\/gsap\.min\.js/)
  assert.match(mobileHtml, /src="motion\.js"/)
  assert.match(desktopHtml, /\.\.\/vendor\/gsap\/gsap\.min\.js/)
  assert.match(desktopHtml, /src="\.\.\/motion\.js"/)
})

test('跨界面动效覆盖分组页面、弹层和导航反馈，并避免重复 CSS 入场动画', () => {
  const motion = fs.readFileSync(path.join(ROOT, 'public/motion.js'), 'utf8')
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const adminHtml = fs.readFileSync(path.join(ROOT, 'public/admin.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const pluginHtml = fs.readFileSync(path.join(ROOT, 'public/plugin.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  assert.match(motion, /function panel\(node\)/)
  assert.match(motion, /function popover\(node\)/)
  assert.match(motion, /function activate\(node\)/)
  assert.match(motion, /reduceQuery\?\.addEventListener/)
  assert.match(motion, /opacity: 0\.72, y: 8/)
  assert.doesNotMatch(motion, /function view\(view\)[\s\S]{0,650}autoAlpha: 0/)
  assert.match(motion, /\.sheet-backdrop/)
  assert.match(mobileHtml, /class="setting-row setting-link"/)
  assert.match(desktopHtml, /class="ds-setting-row ds-setting-link"/)
  assert.match(mobileHtml, /class="settings-subpage hidden" data-motion-panel/)
  assert.match(desktopHtml, /class="ds-settings hidden" data-motion-panel/)
  for (const source of [adminHtml, pluginHtml]) {
    assert.match(source, /vendor\/gsap\/gsap\.min\.js/)
    assert.match(source, /motion\.js/)
    assert.match(source, /data-motion-view/)
  }
  assert.doesNotMatch(adminHtml, /animation:\s*fb-in/)
})

test('桌面窄屏使用可访问侧栏抽屉，移动顶栏由状态按钮负责刷新', () => {
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktopCss = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.css'), 'utf8')
  const desktopJs = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  const mobileJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  assert.match(desktopHtml, /id="btn-mobile-nav"[^>]+aria-controls="ds-sidebar"[^>]+aria-expanded="false"/)
  assert.match(desktopHtml, /id="ds-sidebar-backdrop"/)
  assert.match(desktopCss, /\.ds-sidebar\.mobile-open/)
  assert.match(desktopCss, /transform:\s*translateX\(-104%\)/)
  assert.doesNotMatch(desktopCss, /@media \(max-width: 1023px\)[\s\S]{0,160}\.ds-sidebar\s*\{\s*display:\s*none/)
  assert.match(desktopJs, /function setMobileSidebar\(open\)/)
  assert.match(desktopJs, /sidebar\.inert = narrowSidebarQuery\.matches && !visible/)
  assert.match(desktopJs, /event\.key === 'Escape'/)
  assert.doesNotMatch(mobileJs, /\$\('btn-refresh'\)/)
  assert.match(mobileJs, /\$\('conn-badge'\)\.addEventListener\('click'/)
})

test('第二阶段动效对工作区和会话列表使用位置重排过渡', () => {
  const motion = fs.readFileSync(path.join(ROOT, 'public/motion.js'), 'utf8')
  assert.match(motion, /function relayout\(container, selector, render\)/)
  assert.match(motion, /getBoundingClientRect\(\)/)
  assert.match(motion, /gsap\.set\(node, \{ x, y \}\)/)
  assert.match(motion, /motionListSignature/)
  assert.match(motion, /forEach\(node => view\(node\)\)/)
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /DshMotion\?\.relayout/, relative)
    assert.match(source, /data-motion-key=/, relative)
    assert.match(source, /DshMotion\?\.list\(panel, '\.(?:wb-session|ds-wb-session)'\)/, relative)
  }
})

test('工作区和工作区内会话支持长按拖动并保存当前设备顺序', () => {
  const motion = fs.readFileSync(path.join(ROOT, 'public/motion.js'), 'utf8')
  assert.match(motion, /function bindLongPressReorder\(container, selector, options = \{\}\)/)
  assert.match(motion, /LONG_PRESS_MS = 300/)
  assert.match(motion, /MOVE_TOLERANCE = 28/)
  assert.match(motion, /pointerdown/)
  assert.match(motion, /touchstart/)
  assert.match(motion, /touchmove/)
  assert.match(motion, /reorder-scroll-lock/)
  assert.match(motion, /document\.addEventListener\('touchmove', onDocumentMove, \{ passive: false, capture: true \}\)/)
  assert.match(motion, /event\.preventDefault\(\)/)
  assert.match(motion, /const autoScroll = drag =>/)
  assert.match(motion, /scrollTargetsFrom/)
  assert.match(motion, /const reorderDraggedItems = \(drag, clientY\) =>/)
  assert.match(motion, /scrollTop = Math\.max\(/)
  assert.match(motion, /document\.addEventListener\('pointerup'/)
  assert.match(motion, /document\.addEventListener\('touchcancel'/)
  assert.match(motion, /visibilitychange/)
  assert.match(motion, /reorder-placeholder/)
  assert.match(motion, /gsap\.quickTo\(press\.item, 'y'/)
  assert.match(motion, /gsap\.fromTo\(drag\.item, \{ x: dx, y: dy, scale: 1\.02 \}/)
  assert.match(motion, /const payload = \{ item: drag\.item, list: drag\.list, group: drag\.group, order \}/)
  const mobile = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  const desktop = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  for (const source of [mobile, desktop]) {
    assert.match(source, /WORKBENCH_ORDER_CACHE_KEY = 'workbenchOrderV1'/)
    assert.match(source, /orderedWorkspaceItems/)
    assert.match(source, /orderedWorkspaceSessions/)
    assert.match(source, /bindLongPressReorder/, 'long press reorder binding')
    assert.match(source, /commitWorkspaceOrder/, 'workspace order commit')
    assert.match(source, /commitWorkspaceSessionOrder/, 'session order commit')
    assert.match(source, /data-reorder-handle/, 'visible drag affordance')
  }
  assert.match(mobile, /bindLongPressReorder\(panel, '\.session-swipe'/)
  assert.match(desktop, /bindLongPressReorder\(panel, '\.ds-wb-session'/)
  assert.match(mobile, /bindLongPressReorder\(list, '\.session-workspace-group'/)
  assert.match(desktop, /bindLongPressReorder\(list, '\.ds-session-workspace-group'/)
  const mobileCss = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8')
  const desktopCss = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.css'), 'utf8')
  for (const css of [mobileCss, desktopCss]) {
    assert.match(css, /touch-action: pan-y/)
    assert.match(css, /reorder-dragging[^\n]*touch-action: none/)
  }
})

test('P0 会话生命周期：重命名、停止本轮、归档和重连重建', () => {
  const mobile = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  const desktop = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  for (const source of [mobile, desktop]) {
    assert.match(source, /session\.rename/, 'native rename RPC')
    assert.match(source, /session\.cancel/, 'native cancel RPC')
    assert.match(source, /workspace\.archiveSession/, 'native archive RPC')
    assert.match(source, /hydrateSessionProjections/, 'history projection hydration')
    assert.match(source, /pendingProjections/, 'projection race buffer')
    assert.match(source, /resyncAfterStreamOpen/, 'reconnect state rebuild')
  }
  assert.match(mobile, /sessionId, title/, 'mobile rename payload')
  assert.match(desktop, /sessionId, title/, 'desktop rename payload')
  assert.match(mobileHtml, /id="btn-rename-session"/)
  assert.match(mobileHtml, /id="btn-archive-session"/)
  assert.match(mobileHtml, /id="modal-rename"/)
  assert.match(desktopHtml, /id="btn-rename-session"/)
  assert.match(desktopHtml, /id="btn-archive-session"/)
  assert.match(desktopHtml, /id="btn-cancel"[^>]*data-i18n="ds\.sessionStop"/)
  assert.match(desktopHtml, /id="modal-rename"/)
})

test('移动端和桌面端共用主机队列管理', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /session\/queue/, relative)
    assert.match(source, /DshHostQueue\?\.create/, relative)
    assert.match(source, /queue-dock/, relative)
  }
})

test('会话排序只在本轮开始/结束时更新时间，不跟随中间事件抖动', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /sessionTurnTimes/, relative)
    assert.match(source, /event\??\.type === 'turn\/start' \|\| event\??\.type === 'turn\/end'/, relative)
    assert.match(source, /function sessionSortTime\(s\)/, relative)
    assert.doesNotMatch(source, /s\.updatedAt = Date\.now\(\)/, relative)
  }
})

test('运行中的会话在输入框上方显示动态状态', () => {
  const mobileHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const mobile = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  const desktop = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  assert.match(mobileHtml, /id="composer-status"/, 'mobile html')
  assert.match(desktopHtml, /id="composer-status"/, 'desktop html')
  assert.match(mobile, /composerStatus\.classList\.toggle\('hidden', !s\?\.running && !compact && !queued\)/, 'mobile js')
  assert.match(mobile, /session\.compacting/, 'mobile compaction status')
  assert.match(desktop, /function updateComposerStatus\(\)/, 'desktop js')
  assert.match(desktop, /ds\.compacting/, 'desktop compaction status')
})

test('重连重放审批和提问时按稳定 ID 去重', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    const approval = source.indexOf("if (f.type === 'approval/requested')")
    const question = source.indexOf("if (f.type === 'question/requested')")
    assert.ok(approval >= 0 && question >= 0, relative)
    assert.match(source.slice(approval, approval + 360), /state\.approvals = state\.approvals\.filter\(a => a\.approvalId !== f\.approvalId\)/, relative)
    assert.match(source.slice(question, question + 360), /state\.questions = state\.questions\.filter\(q => q\.rpcId !== full\.rpcId\)/, relative)
  }
})

test('设备识别使用跨标签页持久化 client ID，并让 HTTP 与 WS 共用它', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /const key = 'dshRemoteClientIdV2'[\s\S]{0,80}localStorage\.getItem\(key\)/, relative)
    assert.match(source, /x-dsh-remote-client-id/, relative)
    assert.match(source, /clientIdHeaders\(\)/, relative)
    assert.doesNotMatch(source, /sessionStorage\.getItem\('dshRemoteClientId'\)/, relative)
  }
  const gateway = fs.readFileSync(path.join(ROOT, 'gateway.js'), 'utf8')
  assert.match(gateway, /x-dsh-remote-client-id/, 'gateway')
  assert.match(gateway, /extra\.clientId \|\| headerClientId/, 'gateway')
  assert.match(gateway, /legacyDeviceAliases/, 'gateway legacy aliases')
  assert.match(gateway, /sameUa = requestUa && legacy\.ua && requestUa === legacy\.ua/, 'gateway legacy fingerprint')
  assert.match(gateway, /knownDeviceForLegacy/, 'gateway reverse legacy migration')
  assert.match(gateway, /Dalvik\\\/2\\\.1\\\.0/, 'gateway native poll fingerprint')
  assert.match(gateway, /devices\.delete\(ip\)/, 'gateway legacy migration')
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  assert.match(app, /clientId: CLIENT_ID/, 'background service config')
  const activity = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/dshremote/app/MainActivity.java'), 'utf8')
  assert.match(activity, /putString\("client_id", clientId/, 'native client ID persistence')
  const poll = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/dshremote/app/RemotePollService.java'), 'utf8')
  assert.match(poll, /X-Dsh-Remote-Client-Id/, 'native poll client ID')
  assert.match(poll, /X-Dsh-Remote-Client/, 'native poll client kind')
  assert.match(poll, /newFixedThreadPool\(MAX_PARALLEL_CHANNELS\)/, 'bounded native worker pool')
  assert.match(poll, /new Channel\("mux"\), status = new Channel\("host"\)/, 'independent mux and host channels per listener')
  assert.match(poll, /for \(PollHosts\.Host host : next\.hosts\.values\(\)\)[\s\S]{0,280}listener\.start\(\)/, 'start every new host')
  assert.match(poll, /optBoolean\("truncated", false\)/, 'native poll truncated replay')
  assert.match(poll, /PollBatch\.effectiveSince\(reset, since\)/, 'native poll cursor reset')
  assert.match(poll, /pending=1/, 'native poll narrow pending replay')
  assert.match(poll, /TaskNotifications\.handle/, 'native poll shares the task result policy')
  const taskNotifications = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/dshremote/app/TaskNotifications.java'), 'utf8')
  assert.match(taskNotifications, /host\/session-status/, 'native task status classification')
  assert.match(poll, /waitMillis\(listeners\.size\(\)\)/, 'native long poll shares the time budget across host waves')
  assert.match(poll, /registerDefaultNetworkCallback/, 'native network recovery')
  assert.match(poll, /onAvailable\(Network network\)/, 'native network recovery callback')
  assert.match(gateway, /eventPollWaiters/, 'gateway long poll waiters')
  assert.match(gateway, /waitSupported/, 'gateway long poll capability')
  assert.match(gateway, /flushEventPollWaiters/, 'gateway wakes long poll')
  assert.match(app, /since: String\(since\), wait: '25000'/, 'web long poll')
  const network = fs.readFileSync(path.join(ROOT, 'public/network.js'), 'utf8')
  assert.match(network, /url\.searchParams\.set\('clientId', scope\.id\)/, 'shared WebSocket client ID')
  assert.match(gateway, /healthProbes: 1/, 'health probe capability')
  assert.match(gateway, /probe.*live/, 'liveness probe')
  assert.match(gateway, /readiness/, 'readiness state')
  assert.match(gateway, /fsEntityTag/, 'file ETag')
  assert.match(gateway, /upload-expires/, 'upload expiration')
  assert.match(gateway, /cleanupExpiredUploadParts/, 'upload cleanup')
  assert.match(gateway, /req\.headers\['upload-offset'\]/, 'legacy upload offset header')
  assert.match(gateway, /req\.headers\['upload-length'\]/, 'legacy upload length header')
})

test('扫码连接优先使用实时摄像头取帧，识别失败仍保留拍照回退', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const source = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  assert.match(html, /id="modal-scan-live"/)
  assert.match(html, /id="scan-live-video"[^>]*autoplay[^>]*playsinline/)
  assert.match(source, /navigator\.mediaDevices\?\.getUserMedia/)
  assert.match(source, /window\.BarcodeDetector/)
  assert.match(html, /id="scan-live-gallery"[^>]*data-i18n="scan.promptGallery"/)
  assert.match(source, /window\.jsQR\?\./)
  assert.match(source, /new Worker\(scan\.workerUrl\)/)
  assert.match(source, /worker\.postMessage\(/)
  assert.match(source, /xhr\.setRequestHeader\('x-dsh-remote-client-id'/)
  assert.match(source, /if \(source === 'CAMERA'\) \{[\s\S]{0,600}scanPairLive\(\)/)
  assert.match(source, /camera\.getPhoto\(/)
})

test('二维码配对会携带并导入全部主机 IP，同时兼容旧单地址', () => {
  const admin = fs.readFileSync(path.join(ROOT, 'public', 'admin.js'), 'utf8')
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')

  const setup = fs.readFileSync(path.join(ROOT, 'public', 'setup.js'), 'utf8')
  const helperStart = admin.indexOf('const { validManualHost,')
  const helperEnd = admin.indexOf('const setup = window.DshSetup', helperStart)
  const pairStart = admin.indexOf('function pairTarget')
  const pairEnd = admin.indexOf('function renderQr', pairStart)
  const adminContext = {
    URLSearchParams,
    location: { hostname: 'test-host' },
    localStorage: { getItem() { return null }, setItem() {} },
  }
  adminContext.window = adminContext
  vm.createContext(adminContext)
  vm.runInContext(setup, adminContext)
  vm.runInContext(`${admin.slice(helperStart, helperEnd)}\n${admin.slice(pairStart, pairEnd)}\nthis.pairTarget = pairTarget`, adminContext)

  const target = adminContext.pairTarget({
    lanIPs: ['192.168.1.10', '100.64.0.2', '192.168.1.10'],
    port: 9876,
  }, 'qr-token')
  const pairUrl = new URL(target.url)
  assert.deepEqual(pairUrl.searchParams.getAll('server'), [
    'http://192.168.1.10:9876',
    'http://100.64.0.2:9876',
  ])
  assert.equal(target.base, 'http://192.168.1.10:9876')

  const linkLocal = adminContext.pairTarget({ lanIPs: ['169.254.1.2', '10.0.0.10', '10.0.0.10'] }, 'qr-token')
  assert.deepEqual(new URL(linkLocal.url).searchParams.getAll('server'), [
    'http://10.0.0.10:8787', 'http://169.254.1.2:8787',
  ])
  assert.equal(linkLocal.base, 'http://10.0.0.10:8787')

  adminContext.localStorage.getItem = key => key === 'dshAdminEnabledHostIPsV1'
    ? JSON.stringify({ 'test-host|0.0.0.0': ['100.64.0.2'] })
    : null
  const selected = adminContext.pairTarget({
    hostname: 'test-host', host: '0.0.0.0',
    lanIPs: ['192.168.1.10', '100.64.0.2'], port: 9876,
  }, 'qr-token')
  assert.deepEqual(new URL(selected.url).searchParams.getAll('server'), ['http://100.64.0.2:9876'])
  assert.equal(selected.base, 'http://100.64.0.2:9876')

  adminContext.localStorage.getItem = key => key === 'dshAdminManualHostIPsV1'
    ? JSON.stringify({ 'docker-host': ['100.105.242.110', 'dsh-host.tailnet.test'] })
    : null
  const dockerTarget = adminContext.pairTarget({
    hostname: 'docker-host', host: '0.0.0.0', lanIPs: ['172.18.0.2'], port: 8787,
  }, 'qr-token')
  assert.deepEqual(new URL(dockerTarget.url).searchParams.getAll('server'), [
    'http://172.18.0.2:8787',
    'http://100.105.242.110:8787',
    'http://dsh-host.tailnet.test:8787',
  ])

  const scanStart = app.indexOf('function applyPairUrl')
  const scanEnd = app.indexOf('/** 拍照/相册得到的 dataUrl', scanStart)
  let nextId = 0
  let fsResetCount = 0
  let saved = null
  const elements = new Map()
  const appContext = {
    URL,
    state: { token: '', server: '', servers: [], activeGroup: '默认', groupActive: {} },
    LS: { set() {} },
    normalizedServerToken: token => typeof token === 'string' ? token.trim() : '',
    syncGroupToken() {}, selectFastestServer() {},
    newServerId: () => `qr-${++nextId}`,
    saveServers: () => { saved = appContext.state.servers.map(server => server.url) },
    resetFsForServer: () => { fsResetCount++ },
    renderServers() {},
    syncBgConfig() {},
    t: key => key,
    $: id => elements.get(id) || (() => {
      const element = { textContent: '' }
      elements.set(id, element)
      return element
    })(),
  }
  vm.createContext(appContext)
  vm.runInContext(`${app.slice(scanStart, scanEnd)}\nthis.applyPairUrl = applyPairUrl`, appContext)

  assert.equal(appContext.applyPairUrl(target.url), true)
  assert.equal(appContext.state.token, 'qr-token')
  assert.equal(appContext.state.server, 'http://192.168.1.10:9876')
  assert.deepEqual(appContext.state.servers.map(server => server.url), [
    'http://192.168.1.10:9876',
    'http://100.64.0.2:9876',
  ])
  assert.deepEqual(appContext.state.servers.map(server => server.token), ['qr-token', 'qr-token'])
  assert.deepEqual(saved, appContext.state.servers.map(server => server.url))
  assert.equal(fsResetCount, 1)

  appContext.state = { token: '', server: '', servers: [], activeGroup: '默认', groupActive: {} }
  assert.equal(appContext.applyPairUrl('dshremote://pair?token=legacy&server=http%3A%2F%2F10.0.0.8%3A8787'), true)
  assert.equal(appContext.state.token, 'legacy')
  assert.deepEqual(appContext.state.servers.map(server => server.url), ['http://10.0.0.8:8787'])
  assert.equal(fsResetCount, 2)

  appContext.state = {
    token: 'old-token', server: 'http://10.0.0.8:8787', activeGroup: '默认', groupActive: {},
    servers: [{ id: 'old', url: 'http://10.0.0.8:8787', note: 'old', group: '默认', token: 'old-token' }],
  }
  assert.equal(appContext.applyPairUrl('dshremote://pair?token=new-token&server=http%3A%2F%2F10.0.0.8%3A8787'), true)
  assert.deepEqual(appContext.state.servers.map(server => server.token), ['new-token', 'old-token'])
  assert.equal(appContext.state.token, 'new-token')
  assert.equal(fsResetCount, 3)
})

test('服务器连接身份同时包含地址和令牌，避免测速与切换混用令牌', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    const start = source.indexOf('function normalizedServerToken')
    const end = source.indexOf('function currentServerEntry', start)
    const context = {}
    vm.createContext(context)
    vm.runInContext(`${source.slice(start, end)}\nthis.serverIdentity = serverIdentity`, context)
    assert.notEqual(context.serverIdentity('http://gateway.test', 'token-a'), context.serverIdentity('http://gateway.test', 'token-b'), relative)
    assert.equal(context.serverIdentity('http://gateway.test/', 'token-a'), context.serverIdentity('http://gateway.test', 'token-a'), relative)
    assert.match(source, /serverLatency\[serverKey\(/, relative)
    assert.match(source, /token: normalizedServerToken\(state\.token\)/, relative)
  }
})

test('旧单选在无网关地址或明确收到 401 时支持直投，普通反馈仍走网关', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  assert.match(source, /DIRECT_POLL_FEEDBACK_URL\s*=\s*'https:\/\/vm-0-2-ubuntu\.tail1f6fc4\.ts\.net\/submit'/)
  const vote = source.slice(source.indexOf('async function submitAnnouncementVote'), source.indexOf('function closeAnnouncement', source.indexOf('async function submitAnnouncementVote')))
  assert.match(vote, /if \(\(!res \|\| res\.status === 401\) && poll\.legacy !== false/)
  assert.match(vote, /fetch\(DIRECT_POLL_FEEDBACK_URL[\s\S]{0,260}mode: 'cors'/)
  const feedback = source.slice(source.indexOf('async function submitFeedback'), source.indexOf('function fmtTime', source.indexOf('async function submitFeedback')))
  assert.doesNotMatch(feedback, /DIRECT_POLL_FEEDBACK_URL/)
})

test('桌面统计保留 token 量和费用趋势', () => {
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktop = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  for (const source of [desktopHtml, desktop]) assert.match(source, /stats-token-chart/)
  assert.match(desktop, /const maxCost/)
  assert.match(desktop, /const maxTokens/)
  assert.match(desktopHtml, /ds\.statsCostTrend/)
})

test('移动端插件管理保留独立主导航入口并移除重复设置入口', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const source = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')
  assert.match(html, /section id="view-plugins"/)
  assert.match(html, /data-view="view-plugins"/)
  assert.match(html, /data-i18n="nav.plugins"/)
  assert.doesNotMatch(html, /view-stats|stats-token-chart|data-stats-mode/)
  assert.doesNotMatch(source, /loadStats|applyStatsChartMode|statsChartModeV1/)
  assert.match(source, /if \(id === 'view-plugins'\) openPluginPage\(pluginRoute\)/)
  assert.match(source, /DshExtensions\.mount/)
  assert.doesNotMatch(html, /id="btn-plugin-center"/)
  assert.doesNotMatch(source, /getElementById\('btn-plugin-center'\)/)
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.html'), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g,'')
  const desktopSource = fs.readFileSync(path.join(ROOT, 'public/desktop/desktop.js'), 'utf8')
  assert.match(desktopHtml, /data-view="view-plugins"/)
  assert.match(desktopSource, /if \(id === 'view-plugins'\) openDesktopPlugins\(pluginRoute\)/)
  assert.doesNotMatch(desktopHtml, /id="btn-plugin-center"/)
})

test('鸿蒙手机和平板主导航将统计入口替换为插件管理', () => {
  const base = path.join(ROOT, 'harmonyos/entry/src/main/ets')
  const phone = fs.readFileSync(path.join(base, 'pages/Index.ets'), 'utf8')
  const tablet = fs.readFileSync(path.join(base, 'pages/tablet/TabletIndex.ets'), 'utf8')
  const sidebar = fs.readFileSync(path.join(base, 'pages/tablet/TabletSidebar.ets'), 'utf8')
  const plugin = fs.readFileSync(path.join(base, 'pages/PluginCenterPage.ets'), 'utf8')
  assert.match(phone, /PluginCenterPageView\(\{ embedded: true \}\)/)
  assert.doesNotMatch(phone, /StatsPage\(\)/)
  assert.match(tablet, /name === AppNav\.R_PLUGINS[\s\S]{0,150}PluginCenterPageView/)
  assert.doesNotMatch(tablet, /StatsPage\(\)/)
  assert.match(sidebar, /I18n\.t\('插件', 'Plugins'\).*AppNav\.R_PLUGINS/)
  assert.match(plugin, /@Prop embedded: boolean = false/)
  assert.match(plugin, /if \(!this\.embedded\)/)
})

test('总览使用统一的连接状态，并在 host.describe 失败后重试', () => {
  for (const relative of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8')
    assert.match(source, /function overviewChecks\(\)[\s\S]{0,400}dsh: links\.dsh\.state === 'ok'/)
    assert.match(source, /hostDescribeFailures\+\+[\s\S]{0,100}scheduleHostDescribeRetry/)
    assert.match(source, /state\.streamsOk\.mux && state\.streamsOk\.host[^\n]*refreshHostDescription/)
  }
})

function androidPairFixture({ auto = true, preferred = Infinity, launch } = {}) {
  const js = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8').replaceAll('\r\n', '\n')
  const extract = start => {
    const pos = js.indexOf(start)
    const end = js.indexOf('\n}', pos)
    assert.ok(pos !== -1 && end > pos, start)
    return js.slice(pos, end + 2)
  }
  const first = 'http://192.168.1.20:8787', spare = 'http://192.168.1.84:8787'
  const link = new URL('dshremote://pair?token=qr')
  for (const url of [first, spare, spare]) link.searchParams.append('server', url)
  const state = {
    server: '', token: '', activeGroup: 'A', autoSelect: { A: auto }, groupActive: {}, serverLatency: {},
    servers: [{ id: 'other', url: 'http://old.test', group: 'A', token: 'qr' },
      { id: 'different', url: spare, group: 'B', token: 'qr' }],
  }
  const requests = [], opened = [], listeners = {}
  let id = 0
  const App = { addListener(name, cb) { listeners[name] = cb }, getLaunchUrl: async () => launch && { url: link.href } }
  const ctx = vm.createContext({
    URL, state, window: { confirm: () => true }, CAP: { isNativePlatform: () => true, Plugins: { App } },
    LS: { set() {} }, $: () => ({}), newServerId: () => 'added-' + (++id), connectionGeneration: 0,
    hostDescribeFailures: 0, hostDescribeRetryTimer: null, renderServers() {}, saveServers() {},
    resetFsForServer() {}, syncBgConfig() {}, toast() {}, t: k => k, maybeWarnVersionMismatch: async () => {},
    openStreams() { opened.push(state.server) }, refreshAll() {},
    pingServer: async (url, token) => { requests.push([url, token]); return url === first ? preferred : 1 },
  })
  const group = js.slice(js.indexOf('function groupServers('), js.indexOf('function currentServerEntry('))
  vm.runInContext([group, ...['captureConnection', 'serverCandidates', 'applyPairUrl', 'bindNativeLinks']
    .map(name => extract('function ' + name + '(')), extract('async function selectFastestServer(')].join('\n'), ctx)
  ctx.bindNativeLinks()
  return { first, spare, link: link.href, state, opened, requests, incoming: listeners.appUrlOpen, ctx }
}

test('Android pairing probes only imported addresses and immediately reconnects to a working backup', async () => {
  const f = androidPairFixture()
  f.incoming({ url: f.link })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.requests, [[f.first, 'qr'], [f.spare, 'qr']])
  assert.equal(f.state.server, f.spare)
  assert.equal(f.opened.at(-1), f.spare)
  const entry = f.state.servers.find(item => item.id === f.state.groupActive.A)
  assert.equal(entry.group, 'A')
  assert.equal(entry.url, f.spare)
})

test('Android launch links connect immediately, keeping a healthy preferred address over a faster backup', async () => {
  const f = androidPairFixture({ preferred: 90, launch: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.state.server, f.first)
  assert.deepEqual(f.opened, [f.first])
  assert.equal(f.requests.length, 2)
})

test('Android pairing respects manual selection, cancelled changes and a newer choice', async () => {
  const manual = androidPairFixture({ auto: false })
  manual.incoming({ url: manual.link })
  assert.deepEqual(manual.opened, [manual.first])
  assert.deepEqual(manual.requests, [])
  const cancelled = androidPairFixture()
  cancelled.ctx.window.confirm = () => false
  cancelled.incoming({ url: cancelled.link.replace('token=qr', 'token=other') })
  assert.deepEqual(cancelled.opened, [])
  assert.deepEqual(cancelled.requests, [])
  const changed = androidPairFixture({ launch: true })
  changed.incoming({ url: changed.link })
  changed.state.server = 'http://new-choice.test'
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(changed.state.server, 'http://new-choice.test')
  assert.equal(changed.requests.length, 2)
})
