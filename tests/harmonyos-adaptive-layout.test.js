'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

// 第四轮多设备/字体放大：先执行 AdaptiveLayout 的真实纯逻辑，再对页面/组件的接线做源码断言。
// 真机上的横竖屏旋转、软键盘、安全区与字体缩放观感不能由 Node 代替，见文末「未验证」。
const project = join(__dirname, '../harmonyos-next')
const root = join(project, 'entry/src/main/ets')
const read = name => readFileSync(join(root, name), 'utf8').replace(/\r\n?/g, '\n')

const adaptive = read('services/AdaptiveLayout.ets')
const page = read('pages/Index.ets')
const uiKit = read('components/UiKit.ets')
const files = read('components/HostFilesPage.ets')
const appearance = read('components/AppearancePage.ets')
const backdrop = read('components/SkinBackdrop.ets')

const loadAdaptive = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(adaptive)))

function count(source, needle) {
  let total = 0
  let index = source.indexOf(needle)
  while (index !== -1) {
    total++
    index = source.indexOf(needle, index + needle.length)
  }
  return total
}

test('viewport lengths and font scales are normalised at their boundaries', async () => {
  const layout = await loadAdaptive()
  assert.equal(layout.normalizeLength(390), 390)
  assert.equal(layout.normalizeLength(390.126), 390.13)
  assert.equal(layout.normalizeLength(0), 0)
  assert.equal(layout.normalizeLength(-1), 0)
  assert.equal(layout.normalizeLength(NaN), 0)
  assert.equal(layout.normalizeLength(Infinity), 0)
  assert.equal(layout.normalizeLength(undefined), 0)

  assert.equal(layout.normalizeFontScale(undefined), 1)
  assert.equal(layout.normalizeFontScale(0), 1)
  assert.equal(layout.normalizeFontScale(NaN), 1)
  assert.equal(layout.normalizeFontScale(0.5), 0.8)
  assert.equal(layout.normalizeFontScale(0.8), 0.8)
  assert.equal(layout.normalizeFontScale(1), 1)
  assert.equal(layout.normalizeFontScale(1.333), 1.33)
  assert.equal(layout.normalizeFontScale(2), 2)
  assert.equal(layout.normalizeFontScale(9), 2)
})

test('breakpoints match the documented 600/840 split and orientation is edge-safe', async () => {
  const layout = await loadAdaptive()
  assert.equal(layout.WIDE_LAYOUT_WIDTH, 600)
  assert.equal(layout.EXPANDED_LAYOUT_WIDTH, 840)
  assert.equal(layout.classifyLayout(320), 'compact')
  assert.equal(layout.classifyLayout(390), 'compact')
  assert.equal(layout.classifyLayout(599), 'compact')
  assert.equal(layout.classifyLayout(600), 'medium')
  assert.equal(layout.classifyLayout(839), 'medium')
  assert.equal(layout.classifyLayout(840), 'expanded')
  assert.equal(layout.classifyLayout(1024), 'expanded')
  assert.equal(layout.classifyLayout(1024, 390), 'medium', 'a short landscape phone is not an expanded tablet')
  assert.equal(layout.classifyLayout(1024, 600), 'expanded')
  assert.equal(layout.classifyLayout(0), 'compact', 'first frame without a size stays phone-first')

  assert.equal(layout.layoutOrientation(390, 844), 'portrait')
  assert.equal(layout.layoutOrientation(844, 390), 'landscape')
  assert.equal(layout.layoutOrientation(600, 600), 'portrait', 'square windows are not landscape')
  assert.equal(layout.layoutOrientation(0, 844), 'portrait')
  assert.equal(layout.layoutOrientation(844, 0), 'portrait')
})

test('phone, portrait/landscape phone and tablet metrics stay inside sane caps', async () => {
  const layout = await loadAdaptive()

  const phone = layout.computeLayoutMetrics(390, 844, 1)
  assert.equal(phone.size, 'compact')
  assert.equal(phone.split, false)
  assert.equal(phone.rail, false)
  assert.equal(phone.catalogWidth, '100%')
  assert.equal(phone.catalogMinWidth, 0)
  assert.equal(phone.contentMaxWidth, 720)
  assert.equal(phone.pagePadding, 12)
  assert.equal(phone.dockHeight, 60)
  assert.equal(phone.composerMaxHeight, 120)
  assert.equal(phone.previewStageHeight, 280)
  assert.equal(phone.fileTitleLines, 2)

  const small = layout.computeLayoutMetrics(320, 640, 2)
  assert.equal(small.size, 'compact')
  assert.equal(small.compactWidth, true)
  assert.equal(small.brandMaxWidth, 104, 'narrow header leaves room for the connection pill')
  assert.equal(small.fileTitleLines, 4, 'large fonts get more file-name lines')
  assert.equal(small.composerMaxHeight, 100)

  const landscape = layout.computeLayoutMetrics(844, 390, 1)
  assert.equal(landscape.orientation, 'landscape')
  assert.equal(landscape.compactHeight, true)
  assert.equal(landscape.split, true)
  assert.equal(landscape.catalogWidth, '46%')
  assert.equal(landscape.catalogMaxWidth, 360)
  assert.equal(landscape.catalogMinWidth, 260, 'the catalog pane never collapses below 260vp')
  assert.equal(landscape.dockHeight, 56)
  assert.equal(landscape.composerMaxHeight, 84, 'landscape leaves room for the message list above the keyboard')
  assert.equal(landscape.previewStageHeight, 140)
  assert.equal(landscape.previewScrollLimit, 180)
  assert.equal(landscape.artworkMaxHeight, 300)

  const tablet = layout.computeLayoutMetrics(1024, 1366, 1.3)
  assert.equal(tablet.size, 'expanded')
  assert.equal(tablet.split, true)
  assert.equal(tablet.catalogWidth, '36%')
  assert.equal(tablet.catalogMaxWidth, 420)
  assert.equal(tablet.railWidth, 92)
  assert.equal(tablet.contentMaxWidth, 880)
  assert.equal(tablet.pagePadding, 20)
  assert.equal(tablet.formMaxWidth, 640)
  assert.equal(tablet.brandMaxWidth, 200)
  assert.equal(tablet.artworkMaxWidth, 640)
  assert.equal(tablet.previewStageHeight, 280)
  assert.equal(tablet.previewScrollLimit, 336)
})

test('zero and invalid viewports fall back to the phone reference without negative geometry', async () => {
  const layout = await loadAdaptive()
  for (const [width, height, scale] of [[0, 0, 1], [-1, -1, -1], [NaN, Infinity, NaN], [undefined, undefined, undefined]]) {
    const metrics = layout.computeLayoutMetrics(width, height, scale)
    assert.equal(metrics.split, false)
    assert.equal(metrics.catalogMinWidth, 0)
    assert.ok(metrics.contentMaxWidth > 0)
    assert.ok(metrics.pagePadding > 0)
    assert.ok(metrics.dockHeight > 0)
    assert.ok(metrics.previewStageHeight > 0)
    assert.ok(metrics.previewScrollLimit > metrics.previewStageHeight)
    assert.ok(metrics.artworkMaxWidth > 0)
    assert.ok(metrics.artworkMaxHeight > 0)
    assert.ok([1, 2, 3, 4].includes(metrics.fileTitleLines))
    assert.equal(metrics.fontScale, 1)
  }
})

test('long-text helpers grow with font scale but are capped at 3x', async () => {
  const layout = await loadAdaptive()
  assert.equal(layout.fileTitleLines(0.8), 2)
  assert.equal(layout.fileTitleLines(1), 2)
  assert.equal(layout.fileTitleLines(1.29), 2)
  assert.equal(layout.fileTitleLines(1.3), 3)
  assert.equal(layout.fileTitleLines(1.59), 3)
  assert.equal(layout.fileTitleLines(1.6), 4)
  assert.equal(layout.fileTitleLines(2), 4)
  assert.equal(layout.readableLines(2, 1), 2)
  assert.equal(layout.readableLines(2, 1.3), 3)
  assert.equal(layout.readableLines(2, 2), 4)
  assert.equal(layout.readableLines(2, 9), 4, 'font scale is capped at 2x before growing the line count')
  assert.equal(layout.readableLines(3, 2), 6, 'the 3x line cap still holds for taller base cards')
  assert.equal(layout.readableLines(0, 2), 2, 'a zero base still gets at least one line, scaled')
})

test('Index.ets wires the viewport detector and uses the adaptive geometry', () => {
  assert.match(page, /from '\.\.\/services\/AdaptiveLayout'/)
  assert.match(page, /private syncViewport\(width\?: number, height\?: number\): void/)
  assert.match(page, /private metrics\(\): LayoutMetrics/)
  assert.match(page, /this\.syncViewport\(Number\(current\.width\), Number\(current\.height\)\)/)
  assert.match(page, /\.onAreaChange\(\(_previous: Area, current: Area\) =>/)
  assert.match(page, /fontSizeScale/)
  assert.match(page, /normalizeFontScale\(/)
  // 断点只在尺寸/页面显示时统一更新，避免 0 宽首帧把平板误判成手机、或横屏回退。
  assert.match(page, /if \(split !== this\.wideLayout\) this\.wideLayout = split;/)
  assert.doesNotMatch(page, /const WIDE_LAYOUT_WIDTH = 600;/, 'the breakpoint lives in AdaptiveLayout only')
  // 页面消费同一份 metrics：内容上限、分栏宽度/上下限、顶栏品牌宽度、输入框高度上限。
  assert.match(page, /constraintSize\(\{ maxWidth: this\.metrics\(\)\.contentMaxWidth \}\)/)
  assert.match(page, /\.width\(this\.catalogPaneWidth\(\)\)/)
  assert.match(page, /maxWidth: this\.wideLayout \? this\.metrics\(\)\.catalogMaxWidth : this\.metrics\(\)\.contentMaxWidth/)
  assert.match(page, /minWidth: this\.metrics\(\)\.catalogMinWidth/)
  assert.match(page, /constraintSize\(\{ maxWidth: this\.metrics\(\)\.brandMaxWidth \}\)/)
  assert.match(page, /constraintSize\(\{ minHeight: 44, maxHeight: this\.metrics\(\)\.composerMaxHeight \}\)/)
  assert.match(page, /\.height\(this\.metrics\(\)\.dockHeight\)/)
})

test('small screens get a compact create button and real empty states, not an empty glass box', () => {
  // 窄屏标题行只保留「+」图标按钮，仍可点、有无障碍文案；宽屏保留「+ 新会话」。
  assert.match(page, /Text\('\+'\)[\s\S]{0,240}?if \(!this\.compactWidth\(\)\) \{\s*\n\s*Text\(uiLabel\('新会话', this\.uiLanguage\)\)/)
  assert.match(page, /\.accessibilityText\('新建会话'\)/)
  // 会话首页空态：图标 + 标题 + 说明，居中占满列表区，不再在空列表上方只留一行字。
  assert.match(page, /private catalogEmpty\(\)/)
  assert.match(page, /id\('session_catalog_empty'\)/)
  assert.match(page, /SymbolGlyph\(\$r\('sys\.symbol\.text_bubble_left_2'\)\)/)
  assert.match(page, /if \(this\.catalogIsEmpty\(\)\) \{\s*\n\s*this\.catalogEmpty\(\)/)
  // 文件入口未连接的空态：按钮不再固定 220 宽，窄屏/大字体可收缩。
  assert.match(page, /private filesEntryEmpty\(\)/)
  assert.match(page, /constraintSize\(\{ maxWidth: 260 \}\)/)
})

test('UiRow supports multi-line file names without losing the single-line default', () => {
  assert.match(uiKit, /@Prop titleLines: number = 1/)
  assert.match(uiKit, /@Prop titleBreakAll: boolean = false/)
  assert.match(uiKit, /\.maxLines\(this\.titleLines\)/)
  assert.match(uiKit, /wordBreak\(this\.titleBreakAll \? WordBreak\.BREAK_ALL : WordBreak\.BREAK_WORD\)/)
  // 既有行的默认行为不变（标题仍是单行省略），只有文件页显式放宽。
  assert.match(files, /titleLines: fileTitleLines\(this\.fontScale\)/)
  assert.match(files, /titleBreakAll: true/)
  assert.match(files, /host_file_row_/)
})

test('the files page adapts padding and shows a centred empty state', () => {
  assert.match(files, /from '\.\.\/services\/AdaptiveLayout'/)
  assert.match(files, /\.onSizeChange\(\(_previous: SizeOptions, current: SizeOptions\) =>/)
  assert.match(files, /this\.syncViewport\(Number\(current\.width\), Number\(current\.height\)\)/)
  assert.match(files, /fontSizeScale/)
  assert.match(files, /id\('host_files_empty'\)/)
  assert.match(files, /this\.pickingDirectory \? '没有子目录。' : '此目录为空。'/)
  assert.match(files, /\.padding\(\{ left: this\.metrics\(\)\.pagePadding, right: this\.metrics\(\)\.pagePadding/)
  // 长文件名：标题最多 3 行（字体放大时由 fileTitleLines 放宽），上传面板名称也收口。
  assert.match(files, /\.wordBreak\(WordBreak\.BREAK_WORD\)\.maxLines\(3\)/)
  assert.match(files, /Text\(this\.uploadName\)[\s\S]{0,160}?\.maxLines\(2\)/)
})

test('the appearance preview stage and scroll shrink on short screens', () => {
  assert.match(appearance, /from '\.\.\/services\/AdaptiveLayout'/)
  assert.match(appearance, /private metrics\(\): LayoutMetrics/)
  assert.match(appearance, /\.onSizeChange\(\(_previous: SizeOptions, current: SizeOptions\) =>/)
  // 保留 280 的基准舞台（现有断言/视觉），但在矮屏/大字体上用 constraintSize 收口。
  assert.match(appearance, /\.height\(280\)[\s\S]{0,120}?\.constraintSize\(\{ maxHeight: this\.metrics\(\)\.previewStageHeight \}\)/)
  assert.match(appearance, /constraintSize\(\{ maxHeight: this\.metrics\(\)\.previewScrollLimit \}\)/)
  assert.match(appearance, /padding\(this\.metrics\(\)\.pagePadding\)/)
})

test('the skin backdrop stays inside the window and paints under the system bars only', () => {
  assert.match(backdrop, /expandSafeArea\(\[SafeAreaType\.SYSTEM\], \[SafeAreaEdge\.TOP, SafeAreaEdge\.BOTTOM\]\)/)
  assert.match(backdrop, /constraintSize\(\{ maxWidth: 640, maxHeight: 720 \}\)/)
  assert.match(backdrop, /constraintSize\(\{ maxWidth: 560, maxHeight: 520 \}\)/)
  // 背景层仍不拦点击；安全区只扩展背景，不把正文推到状态栏/手势条下面。
  assert.match(backdrop, /hitTestBehavior\(HitTestMode\.None\)/)
  assert.doesNotMatch(page, /\.expandSafeArea\(/, 'content keeps the system default safe-area insets')
})

test('the adaptive work keeps zero new runtime dependencies and no hardcoded colours', () => {
  for (const file of ['oh-package.json5', 'entry/oh-package.json5']) {
    const source = readFileSync(join(project, file), 'utf8')
    assert.match(source, /"dependencies":\s*\{\s*\}/, `${file} dependencies must stay empty`)
  }
  for (const [name, source] of [['AdaptiveLayout', adaptive], ['HostFilesPage', files],
    ['AppearancePage', appearance], ['SkinBackdrop', backdrop]]) {
    assert.doesNotMatch(source, /#[0-9A-Fa-f]{6,8}\b/, `${name} must not hardcode colours`)
    assert.doesNotMatch(source, /from '@[a-z]+\//i, `${name} must not import a third-party kit`)
  }
  // 新增的纯服务不依赖 ArkUI，才能被 Node 直接执行。
  assert.doesNotMatch(adaptive, /^import /m, 'AdaptiveLayout must stay dependency-free')
})

test('chat reserves the entire composer, including actions below the caret, and restores window avoidance', () => {
  const input = page.slice(page.indexOf("}).id('composer').width("), page.indexOf('.onTextSelectionChange((start, end)'))
  assert.match(input, /\.onAppear\(\(\) => this\.enterComposerLayout\(\)\)/)
  assert.match(input, /\.onDisAppear\(\(\) => this\.leaveComposerLayout\(\)\)/)
  const methods = page.slice(page.indexOf('  private enterComposerLayout()'), page.indexOf('  private changeComposerSelection('))
  const create = Function('KeyboardAvoidMode', 'ui', stripTypeScriptTypes(
    'class Chat { getUIContext() { return ui } \n' + methods + '\n}') + '\nreturn new Chat()')
  for (const previous of [0, 1, 2, 3]) {
    let current = previous
    const writes = []
    const chat = create({ RESIZE: 1 }, {
      getKeyboardAvoidMode: () => current,
      setKeyboardAvoidMode: value => { writes.push(value); current = value },
    })
    chat.enterComposerLayout()
    chat.enterComposerLayout()
    assert.equal(current, 1)
    chat.leaveComposerLayout()
    chat.leaveComposerLayout()
    assert.deepEqual(writes, [1, previous])
    chat.enterComposerLayout()
    chat.leaveComposerLayout()
    assert.equal(current, previous)
  }
})
