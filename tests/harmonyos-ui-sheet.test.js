'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')

// 守住 v8 底部 sheet 与「剩余整页表单 / 裸弹窗 / 老式提示」的重排：
// - UiKit 只提供一个通用 UiSheet（遮罩 + 贴底容器 + 把手 + 标题 + 关闭 + 高度上限）；
// - 「+」附件与语音输入两个既有 sheet 迁到它上面，id / 高度策略 / 过渡 / 行为不变；
// - 新建会话不再是整页，改成同一套 sheet；待处理、通知、图片查看器与回执提示按 v8 卡片语言重排。
// 断言只读源码结构（与其它 harmonyos-*.test.js 一致），不启动构建或模拟器。
const project = join(__dirname, '../harmonyos-next')
const root = join(project, 'entry/src/main/ets')
const page = readFileSync(join(root, 'pages/Index.ets'), 'utf8').replace(/\r\n?/g, '\n')
const uiKit = readFileSync(join(root, 'components/UiKit.ets'), 'utf8').replace(/\r\n?/g, '\n')

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `${startMarker} must exist`)
  const end = endMarker === undefined ? -1 : source.indexOf(endMarker, start)
  assert.ok(endMarker === undefined || end > start, `${endMarker} must follow ${startMarker}`)
  return source.slice(start, end === -1 ? undefined : end)
}

function structSource(name, nextName) {
  const start = uiKit.indexOf('export struct ' + name)
  assert.ok(start >= 0, `UiKit.ets must define ${name}`)
  const end = nextName ? uiKit.indexOf('export struct ' + nextName, start) : uiKit.length
  assert.ok(end > start, `${nextName} must follow ${name}`)
  return uiKit.slice(start, end)
}

test('UiSheet is the shared v8 bottom sheet skeleton', () => {
  const sheet = structSource('UiSheet', 'UiKitGallery')
  // 浮层语义：遮罩拦截点击并关闭，容器贴底。
  assert.match(sheet, /Stack\(\{ alignContent: Alignment\.Bottom \}\)/)
  assert.match(sheet, /\.backgroundColor\(palette\(this\.paletteId\)\.overlay\)/)
  assert.match(sheet, /\.hitTestBehavior\(HitTestMode\.Block\)/)
  assert.match(sheet, /\.onClick\(\(\) => this\.onClose\(\)\)/)
  assert.match(sheet, /TransitionEffect\.OPACITY[^;]*duration: 200/)
  // 贴底容器：上圆角 20、bg2、顶部 1px line、阴影、底部安全区、200ms 上滑。
  assert.match(sheet, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.match(sheet, /\.borderRadius\(\{ topLeft: 20, topRight: 20 \}\)/)
  assert.match(sheet, /\.border\(\{ width: \{ left: 1, right: 1, top: 1 \}, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(sheet, /\.shadow\(\{ radius: 18, color: palette\(this\.paletteId\)\.shadow, offsetX: 0, offsetY: -4 \}\)/)
  assert.match(sheet, /\.padding\(\{ bottom: 20 \}\)/)
  assert.match(sheet, /TransitionEffect\.translate\(\{ y: 320 \}\)[\s\S]{0,120}?duration: 200/)
  assert.match(sheet, /\.clip\(true\)/)
  // 高度自适应且有硬上限：'max62' → 62%，默认 'auto' → 72%（.sheet 的 72vh），不写整页高。
  assert.match(sheet, /@Prop heightMode: string = 'auto'/)
  assert.match(sheet, /\.constraintSize\(\{ maxHeight: this\.heightMode === 'max62' \? '62%' : '72%' \}\)/)
  assert.equal((sheet.match(/\.height\('100%'\)/g) ?? []).length, 2,
    'only the wrapper and the mask fill the page; the sheet container stays content-sized')
  // 把手 38×4 + 标题行 15/600 + 34×34 关闭 icon；关闭 id 沿用调用方既有 id。
  assert.match(sheet, /\.width\(38\)[\s\S]{0,80}?\.height\(4\)[\s\S]{0,80}?\.borderRadius\(2\)/)
  assert.match(sheet, /Text\(uiLabel\(this\.title, this\.uiLanguage\)\)[\s\S]{0,120}?\.fontSize\(15\)[\s\S]{0,60}?\.fontWeight\(600\)/)
  assert.match(sheet, /UiIconButton\(\{ symbol: 'xmark'/)
  assert.match(sheet, /@Prop closeControlId: string = ''/)
  assert.match(sheet, /\.id\(this\.closeControlId !== '' \? this\.closeControlId : this\.viewId \+ '_close'\)/)
  assert.match(sheet, /\.accessibilityText\(this\.closeLabel\)/)
  // 显示由调用方条件挂载；isOpen 仍可显式收起。键盘避让用页面默认上抬。
  assert.match(sheet, /@Prop isOpen: boolean = true/)
  assert.match(sheet, /if \(this\.isOpen\) \{/)
  assert.match(sheet, /@BuilderParam content: \(\) => void = this\.defaultContent/)
  assert.doesNotMatch(sheet, /expandSafeArea\(/, 'expandSafeArea(KEYBOARD) would disable keyboard avoidance')
  assert.doesNotMatch(sheet, /#[0-9A-Fa-f]{6,8}\b/, 'colours must come from palette()')
})

test('the composer and voice sheets share UiSheet and keep their ids', () => {
  const composer = section(page, '  private composerSheet()', '  // 对话页「更多操作」菜单')
  assert.match(composer, /UiSheet\(\{ viewId: 'composer_sheet', title: '添加', heightMode: 'auto',/)
  assert.match(composer, /closeControlId: 'close_composer_sheet'/)
  assert.match(composer, /maskLabel: '关闭添加菜单'/)
  for (const id of ['pick_chat_image', 'pick_chat_file', 'open_references', 'open_voice_draft']) {
    assert.ok(composer.includes(id), `${id} must stay on the composer sheet`)
  }
  assert.match(composer, /voiceDictationSupported\(\)/)

  const voice = section(page, '  private voiceSheet()', '  private voiceStatusTone()')
  assert.match(voice, /UiSheet\(\{ viewId: 'voice_draft_page', title: '语音输入', heightMode: 'max62',/)
  assert.match(voice, /closeControlId: 'close_voice_draft'/)
  for (const id of ['voice_draft_page', 'close_voice_draft', 'voice_status', 'voice_transcript',
    'voice_live_text', 'start_voice_recording', 'stop_voice_recording', 'insert_voice_draft',
    'discard_voice_draft']) {
    assert.ok(voice.includes(id), `${id} must stay on the voice sheet`)
  }

  // 独立遮罩 builder 已收进 UiSheet；build() 只挂载一次容器。
  assert.doesNotMatch(page, /composerSheetMask|voiceSheetMask/)
  const build = section(page, '  build()')
  assert.match(build, /if \(this\.showComposerSheet\) this\.composerSheet\(\)/)
  assert.match(build, /if \(this\.showVoice\) this\.voiceSheet\(\)/)
})

test('the create-session form is a bottom sheet, not a full page', () => {
  assert.doesNotMatch(page, /private createForm\(\)/, 'the full-page create form is gone')
  const create = section(page, '  private createSheet()', '  @Builder\n  private notificationSettings()')
  assert.match(create, /UiSheet\(\{ viewId: 'create_sheet', title: '新会话', heightMode: 'max62',/)
  assert.match(create, /closeControlId: 'close_create', closeEnabled: !this\.createBusy/)
  assert.match(create, /onClose: \(\) => this\.closeCreate\(\)/)
  // 表单内全部 id 与逻辑不变。
  for (const id of ['close_create', 'create_manage_workspaces', 'create_session', 'cancel_create',
    'create_workspace', 'create_preset']) {
    assert.ok(create.includes(id), `${id} must stay on the create sheet`)
  }
  assert.match(create, /this\.openWorkspaceManager\(\)/)
  assert.match(create, /this\.createSession\(\)/)
  assert.match(create, /this\.selectedWorkspace = item\.workspaceId/)
  assert.match(create, /this\.selectedPreset = item\.id/)
  // 不再占整页：内容用高度上限兜底，底部主操作吃满剩余宽度，次操作是 32 高 chip。
  assert.doesNotMatch(create.slice(0, create.indexOf('Scroll()')), /\.height\('100%'\)/)
  assert.doesNotMatch(create, /UiPageHead/)
  assert.match(create, /\.constraintSize\(\{ maxHeight: 280 \}\)/)
  assert.match(create, /UiChip\(\{ label: '取消'[\s\S]{0,160}?\.id\('cancel_create'\)/)
  assert.match(create, /this\.setupPrimary\(\(\) => this\.createBusy \? '处理中…' : '创建会话', 'create_session'/)

  const route = section(page, '  private mainPage()', '  build()')
  assert.doesNotMatch(route, /showCreate|createSheet/, 'the create form is no longer a full-screen route')
  assert.match(section(page, '  build()'), /if \(this\.showCreate\) this\.createSheet\(\)/)
})

test('the pending-requests page uses UiPageHead and v8 cards', () => {
  const pending = section(page, '  private pendingForm()', '  private pendingSummary(')
  assert.match(pending, /UiPageHead\(\{ title: !this\.selectedPending && this\.reviewTab === 'records' \? '审批记录' : '待处理请求',/)
  assert.match(pending, /subtitle: this\.reviewTab === 'records' && !this\.selectedPending \? this\.visibleReviews\(\)\.length \+ ' 条' : this\.pendingFeedback !== '' \? this\.pendingFeedback : this\.visiblePending\(\)\.length \+ ' 条',/)
  assert.match(pending, /\.id\('close_pending'\)/)
  // 每条一张 surface + 1px line + radius 16 的卡片：类型 chip、会话名 15/600、摘要 13、12 muted 说明。
  assert.match(pending, /\.borderRadius\(16\)/)
  assert.match(pending, /\.backgroundColor\(palette\(this\.paletteId\)\.surface\)/)
  assert.match(pending, /\.fontSize\(15\)\.fontWeight\(600\)/)
  assert.match(pending, /this\.pendingKindLabel\(request\.kind\)/)
  assert.match(pending, /this\.pendingSummary\(request\)/)
  assert.match(pending, /this\.pendingMeta\(request\)/)
  // 底部主 chip（处理/查看）+ 次 chip（会话）；详情里的审批动作也换成 chip。
  assert.match(pending, /label: request\.kind === 'approval' \? '处理' : '查看'/)
  assert.match(pending, /UiChip\(\{ label: '会话'/)
  for (const id of ['reject_approval', 'allow_approval']) {
    assert.ok(pending.includes(id), `${id} must stay on the pending page`)
  }
  assert.match(pending, /this\.decide\(request, false\)/)
  assert.match(pending, /this\.decide\(request, true\)/)
  assert.match(pending, /QuestionForm\(/)
  assert.doesNotMatch(pending, /\bButton\(/, 'no bare system buttons left on the pending page')
})

test('the notification page is a v8 grouped page driven by chips', () => {
  const notice = section(page, '  private notificationSettingsContent()', '  private pendingForm()')
  assert.match(notice, /UiPageHead\(\{ title: '通知提醒',/)
  assert.match(notice, /\.id\('close_notification_settings'\)/)
  assert.ok((notice.match(/UiGroupHead\(/g) ?? []).length >= 3, 'notice / offline push / peak groups')
  assert.ok((notice.match(/UiGroup\(\{/g) ?? []).length >= 3)
  assert.ok((notice.match(/UiRow\(\{/g) ?? []).length >= 5)
  for (const id of ['close_notification_settings', 'message_notices_toggle', 'request_notifications',
    'system_notification_settings', 'check_push_readiness', 'push_readiness_status', 'offline_push_toggle',
    'refresh_offline_push', 'offline_push_registered', 'offline_push_feedback', 'peak_reminder_toggle',
    'peak_reminder_status', 'peak_reminder_phase', 'peak_reminder_next', 'peak_reminder_refresh']) {
    assert.ok(notice.includes(id), `${id} must stay on the notification page`)
  }
  // 开关/授权/检测的可用性判据原样保留。
  assert.match(notice, /isEnabled: this\.messageNoticesReady && !this\.messageNoticesSaving/)
  assert.match(notice, /isEnabled: this\.notificationAllowed === true && !this\.checkingPushReadiness/)
  assert.match(notice, /isEnabled: this\.peakReminder\.ready/)
  assert.match(notice, /this\.changeMessageNotices\(\)/)
  assert.match(notice, /this\.changeNotificationPermission\(false\)/)
  assert.match(notice, /this\.changeNotificationPermission\(true\)/)
  assert.match(notice, /this\.checkPushReadiness\(\)/)
  assert.match(notice, /this\.changeOfflinePush\(\)/)
  assert.match(notice, /this\.refreshOfflinePush\(\)/)
  assert.match(notice, /this\.peakReminders\?\.setEnabled/)
  assert.match(notice, /this\.peakReminders\?\.refresh\(\)/)
  assert.doesNotMatch(notice, /\bButton\(/, 'no bare system buttons left on the notification page')
})

test('the chat image viewer gets a floating top bar', () => {
  const viewer = section(page, '  private imageViewer()', '  private voiceSheet()')
  assert.match(viewer, /\.id\('chat_image_viewer'\)/)
  assert.match(viewer, /\.backgroundColor\(palette\(this\.paletteId\)\.canvas\)/)
  // 顶部浮动条：‹ 返回 icon + 文件名 15/600 单行 + 关闭 icon，条形本身 bg2 + line + 圆角。
  assert.match(viewer, /UiIconButton\(\{ symbol: 'arrow_left', viewId: 'chat_image_back'/)
  assert.match(viewer, /UiIconButton\(\{ symbol: 'xmark', viewId: 'chat_image_close'/)
  assert.match(viewer, /\.fontSize\(15\)\.fontWeight\(600\)/)
  assert.match(viewer, /\.maxLines\(1\)/)
  assert.match(viewer, /\.borderRadius\(18\)/)
  assert.match(viewer, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  for (const id of ['close_chat_image', 'back_chat_image', 'chat_image_pixels', 'chat_image_status']) {
    assert.ok(viewer.includes(id), `${id} must stay on the image viewer`)
  }
  assert.match(viewer, /this\.closeImage\(true\)/)
  assert.doesNotMatch(viewer, /\bButton\(/, 'the old bare close button is gone')
})

test('zip export, fork receipt, continuation and slash prompts are cards with chips', () => {
  const zip = section(page, '  private zipExportStatus()', '  private forkConfirmation()')
  assert.match(zip, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.match(zip, /\.borderRadius\(12\)/)
  assert.match(zip, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  for (const id of ['zip_export_ready', 'save_session_zip', 'discard_session_zip', 'zip_export_error',
    'retry_session_zip', 'zip_export_progress', 'zip_export_background', 'cancel_session_zip']) {
    assert.ok(zip.includes(id), `${id} must stay on the zip prompt`)
  }
  assert.match(zip, /UiChip\(\{ label: this\.savingZip \? '正在保存…' : '保存 ZIP'/)
  assert.doesNotMatch(zip, /\bButton\(/, 'no bare system buttons left on the zip prompt')

  const fork = section(page, '  private forkStatus()', '  private deliveryCard(')
  assert.match(fork, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.match(fork, /\.borderRadius\(12\)/)
  for (const id of ['fork_uncertain', 'verify_fork_receipt', 'release_fork_receipt', 'fork_running']) {
    assert.ok(fork.includes(id), `${id} must stay on the fork prompt`)
  }
  assert.match(fork, /UiChip\(\{ label: '查询分支回执'/)
  assert.doesNotMatch(fork, /\bButton\(/)

  const continuation = section(page, '  private continuationStatus()', '  private conversation()')
  assert.match(continuation, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.match(continuation, /\.borderRadius\(12\)/)
  for (const id of ['continuation_unknown', 'continuation_id', 'check_continuation', 'dismiss_continuation',
    'continuation_working']) {
    assert.ok(continuation.includes(id), `${id} must stay on the continuation prompt`)
  }
  assert.match(continuation, /UiChip\(\{ label: '核对结果'/)
  assert.doesNotMatch(continuation, /\bButton\(/)

  const conversation = section(page, '  private conversation()', '  private entryTransition(): TransitionEffect {')
  const prompts = section(conversation, "if (this.activeSlash()?.phase === 'unknown')", '      this.continuationStatus()')
  for (const id of ['slash_uncertain', 'acknowledge_slash', 'acknowledge_prompt']) {
    assert.ok(prompts.includes(id), `${id} must stay on the slash / send prompts`)
  }
  assert.match(prompts, /UiChip\(\{ label: '已核对命令，恢复发送'/)
  assert.match(prompts, /UiChip\(\{ label: '已核对，恢复编辑'/)
  assert.match(prompts, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.doesNotMatch(prompts, /\bButton\(/)
  assert.doesNotMatch(prompts, /\$r\('app\.color\.danger'\)/, 'the prompt colours come from palette() too')
})

test('the fork confirmation is a UiSheet instead of a full page', () => {
  const fork = section(page, '  private forkConfirmation()', '  private forkStatus()')
  // 贴底 sheet：标题、auto 上限 62%、关闭 id 与收起回调；内容不再占整页。
  assert.match(fork, /UiSheet\(\{ viewId: 'fork_confirmation', title: '从此处分支', heightMode: 'max62',/)
  assert.match(fork, /closeControlId: 'close_fork_confirmation'/)
  assert.match(fork, /onClose: \(\) => this\.closeForkChoice\(\)/)
  assert.doesNotMatch(fork, /\.height\('100%'\)/, 'the sheet stays content-sized with a 62% cap')
  assert.doesNotMatch(fork, /\bButton\(/, 'fork actions are UiChip / UiPrimaryButton, not bare buttons')
  // 会话名 13 ink、要点 12 muted；摘要保留原来的 5 行上限。
  assert.match(fork, /this\.pendingSessionTitle\(this\.active\.sessionId\)[\s\S]{0,80}?\.fontSize\(13\)/)
  assert.match(fork, /新会话包含截至所选回合的历史[\s\S]{0,120}?\.fontSize\(12\)/)
  assert.match(fork, /maxLines\(5\)/)
  // 既有 id、回调与文案不变。
  for (const id of ['fork_confirmation', 'cancel_fork', 'confirm_fork', 'close_fork_confirmation']) {
    assert.ok(fork.includes(id), `${id} must stay on the fork confirmation`)
  }
  assert.match(fork, /UiChip\(\{ label: '取消'/)
  assert.match(fork, /UiPrimaryButton\(\{ label: '创建分支'/)
  assert.match(fork, /this\.submitFork\(\)/)
  assert.match(fork, /this\.closeForkChoice\(\)/)
  // 不再占用 mainPage 的整页路由，与其它 sheet 一样由 build() 同层挂载。
  const route = section(page, '  private mainPage()', '  build()')
  assert.doesNotMatch(route, /forkConfirmation|forkChoice/)
  assert.match(section(page, '  build()'), /if \(this\.forkChoice\) this\.forkConfirmation\(\)/)
})

test('slash suggestions are a v8 floating list capped at six rows', () => {
  const slash = section(page, '  private slashSuggestions()', '  private zipExportStatus()')
  // 浮层：surface + 1px line + 圆角 14 + 阴影（不再用列表式裸按钮/整块磨砂面板）。
  assert.match(slash, /\.borderRadius\(14\)\.backgroundColor\(palette\(this\.paletteId\)\.surface\)/)
  assert.match(slash, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(slash, /\.shadow\(\{ radius: 14, color: palette\(this\.paletteId\)\.shadow/)
  assert.doesNotMatch(slash, /backgroundBlurStyle/, 'the popover is an opaque v8 layer, not the old glass list')
  assert.match(slash, /\.id\('slash_suggestions'\)/)
  // 行高原 44–48、命令 13/600 ink、描述 11 muted 单行、按压 panel2。
  assert.match(slash, /\.height\(46\)/)
  assert.match(slash, /Text\(item\.name\)[\s\S]{0,80}?\.fontSize\(13\)\.fontWeight\(600\)/)
  // 命令名不参与弹性挤压（最小 96vp）；长参数/签名由 hint 自己 layoutWeight + 省略号收口。
  assert.match(slash, /Text\(item\.name\)[\s\S]{0,300}?\.constraintSize\(\{ minWidth: 96 \}\)/)
  assert.match(slash, /Text\(item\.hint\)[\s\S]{0,120}?\.layoutWeight\(1\)\.maxLines\(1\)/)
  assert.match(slash, /fontColor\(palette\(this\.paletteId\)\.muted\)\.maxLines\(1\)/)
  assert.match(slash, /palette\(this\.paletteId\)\.panel2/)
  // 最多 6 条 + 底部「N 条匹配」。
  assert.match(slash, /\.slice\(0, 6\)/)
  assert.match(slash, /this\.visibleSlashRows\(\)\.length \+ ' 条匹配'/)
  // 既有 id 与回填行为不变；重试不再用系统默认按钮。
  assert.match(slash, /'slash_option_' \+ item\.name/)
  assert.match(slash, /this\.draft = '\/' \+ item\.name \+ ' '/)
  assert.match(slash, /this\.slashPanel = false;/)
  assert.match(slash, /UiChip\(\{ label: '重试'/)
  assert.doesNotMatch(slash, /Button\('重试读取主机命令'\)/)
})

test('the remaining bare prompts and attachment rows use v8 containers', () => {
  // 较早消息：32 高 chip，不再用玻璃底系统按钮。
  assert.match(page, /UiChip\(\{ label: '较早消息'/)
  assert.match(page, /isEnabled: !this\.loading/)
  assert.doesNotMatch(page, /Button\('较早消息'\)/)

  // 已选图片/附件：bg2 + 1px line + radius 12 的行内卡片，移除动作是 32 高危险 chip
  // （errorSoft 底 + errorLine 描边 + error 字），id 全部保留。
  const draft = section(page, '          ForEach(this.draftImages', '          Row({ space: 6 }) {')
  assert.match(draft, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.match(draft, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(draft, /\.borderRadius\(12\)/)
  assert.match(draft, /palette\(this\.paletteId\)\.errorSoft/)
  assert.match(draft, /palette\(this\.paletteId\)\.errorLine/)
  assert.match(draft, /\.height\(32\)/)
  for (const id of ['draft_image_', 'remove_draft_image_', 'draft_file_', 'remove_draft_file_']) {
    assert.ok(draft.includes(id), `${id} must stay on the attachment row`)
  }

  // 文件页空态主操作用 46 高 accent 主按钮（setupPrimary），不再用系统默认按钮。
  assert.match(page, /this\.setupPrimary\(\(\) => '返回会话', 'files_entry_back',/)
})
