'use strict'

const assert = require('node:assert/strict')
const { readFileSync, existsSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next')
const root = join(project, 'entry/src/main/ets')
const read = name => readFileSync(join(root, name), 'utf8')

// Appearance.ets 的模块级数据必须保持纯逻辑：$r 只在 palette('') 回退到原生色时才被访问。
// 这里给 Node 一个最小 $r 桩，加载的是真实源码而不是副本。
globalThis.$r = name => name
const loadAppearance = () => import('data:text/javascript,' + encodeURIComponent(
  stripTypeScriptTypes(read('services/Appearance.ets'))))

const page = read('pages/Index.ets')
const nav = read('services/PrimaryNav.ets')
const store = read('services/AppearanceStore.ets')
const appearancePage = read('components/AppearancePage.ets')
const backdrop = read('components/SkinBackdrop.ets')

function count(source, needle) {
  let total = 0
  let index = source.indexOf(needle)
  while (index !== -1) {
    total++
    index = source.indexOf(needle, index + needle.length)
  }
  return total
}

test('HarmonyOS ships 14 unique skins and a finish for every one of them', async () => {
  const appearance = await loadAppearance()
  assert.equal(appearance.SKINS.length, 14)
  const ids = appearance.SKINS.map(skin => skin.id)
  assert.equal(new Set(ids).size, ids.length, 'skin ids must stay unique')
  assert.ok(ids.includes('default'))
  for (const id of ids) {
    const finish = appearance.skinFinish(id)
    assert.ok(finish, `missing finish for ${id}`)
    assert.equal(finish.id, id)
    assert.match(finish.wash, /^#[0-9A-Fa-f]{6}$/)
    assert.match(finish.paper, /^#[0-9A-Fa-f]{6}$/)
    assert.match(finish.line, /^#[0-9A-Fa-f]{6}$/)
    assert.ok(finish.radius > 0)
  }
  assert.equal(appearance.skinFinish('missing'), undefined)
  assert.equal(appearance.findSkin('missing'), undefined)
  assert.equal(appearance.findSkin('fish').label, '蓝色大肥鱼')
})

test('PALETTE_KEY stays stable and every skin palette exposes all semantic slots', async () => {
  const appearance = await loadAppearance()
  assert.equal(appearance.PALETTE_KEY, 'dsh_remote_palette')
  const slots = ['canvas', 'surface', 'ink', 'muted', 'accent', 'accentText', 'onAccent', 'bubble',
    'card', 'article', 'glass', 'panelGlass', 'navGlass', 'navInk', 'navAccent', 'navSelection', 'line']
  for (const skin of appearance.SKINS) {
    const value = appearance.palette(skin.id)
    for (const slot of slots) assert.ok(value[slot], `${skin.id}.${slot} must be set`)
    assert.equal(value.canvas, skin.canvas)
    assert.equal(value.accent, skin.accent)
    assert.match(String(value.bubble), /^#26[0-9A-Fa-f]{6}$/, 'bubble keeps a 15% accent wash')
    assert.match(String(value.card), /^#E8[0-9A-Fa-f]{6}$/)
    assert.match(String(value.glass), /^#DA[0-9A-Fa-f]{6}$/, 'input/header/dock glass keeps 85.5%')
    assert.match(String(value.panelGlass), /^#C4[0-9A-Fa-f]{6}$/, 'panel glass is the more transparent 76.9%')
    assert.equal(value.panelGlass, '#C4' + skin.surface.slice(1))
    assert.match(String(value.line), /^#[0-9A-Fa-f]{6}$/)
  }
})

test('palette() falls back to the native resource palette for empty or unknown ids', async () => {
  const appearance = await loadAppearance()
  const fallback = appearance.palette('')
  assert.equal(fallback.canvas, 'app.color.canvas')
  assert.equal(fallback.surface, 'app.color.surface')
  assert.equal(fallback.ink, 'app.color.ink')
  assert.equal(fallback.navGlass, 'app.color.surface')
  assert.equal(fallback.panelGlass, '#C4161B22', 'native fallback mirrors the default-skin panel glass')
  assert.deepEqual(appearance.palette('unknown-skin'), fallback)
  const theme = appearance.appearanceTheme('')
  assert.equal(theme.colors.backgroundPrimary, 'app.color.canvas')
  assert.equal(theme.colors.fontPrimary, 'app.color.ink')
})

test('muted text is mixed 5% toward ink for the frosted panels', async () => {
  const appearance = await loadAppearance()
  assert.equal(appearance.MUTED_INK_MIX, 0.05)
  for (const skin of appearance.SKINS) {
    const value = appearance.palette(skin.id)
    assert.notEqual(value.muted, skin.muted, `${skin.id} muted must shift toward ink`)
    for (const offset of [1, 3, 5]) {
      const before = parseInt(skin.muted.slice(offset, offset + 2), 16)
      const after = parseInt(String(value.muted).slice(offset, offset + 2), 16)
      const ink = parseInt(String(value.ink).slice(offset, offset + 2), 16)
      assert.ok(Math.abs(after - before) <= 16, `${skin.id} muted shift stays a small global nudge`)
      if (ink > before) assert.ok(after >= before, `${skin.id} muted moves toward ink`)
      if (ink < before) assert.ok(after <= before, `${skin.id} muted moves toward ink`)
    }
  }
})

test('validPalette() only accepts a registered skin id and normalises everything else', async () => {
  const appearance = await loadAppearance()
  assert.equal(appearance.validPalette(''), 'default')
  assert.equal(appearance.validPalette('nope'), 'default')
  assert.equal(appearance.validPalette('x'.repeat(65)), 'default')
  assert.equal(appearance.validPalette('x'.repeat(4096)), 'default')
  assert.equal(appearance.validPalette(undefined), 'default')
  assert.equal(appearance.validPalette(42), 'default')
  for (const skin of appearance.SKINS) assert.equal(appearance.validPalette(skin.id), skin.id)
})

test('AppearanceStore persists PALETTE_KEY in preferences and normalises loaded values', () => {
  assert.match(store, /import \{ preferences \} from '@kit\.ArkData'/)
  assert.match(store, /import \{ PALETTE_KEY, validPalette \} from '\.\/Appearance'/)
  assert.match(store, /storage\.get\(PALETTE_KEY, ''\)/)
  assert.match(store, /storage\.put\(PALETTE_KEY, next\)/)
  assert.match(store, /storage\.flush\(\)/)
  assert.match(store, /return validPalette\(typeof value === 'string' \? value : ''\)/)
  assert.match(store, /return 'default'/)
})

test('Index.ets restores, applies and persists the selected skin without restarting', () => {
  assert.match(page, /new AppearanceStore\(context\)/)
  assert.match(page, /void this\.restoreAppearance\(\)/)
  assert.match(page, /await store\.load\(\)/)
  assert.match(page, /const id = validPalette\(await store\.load\(\)\)/)
  assert.match(page, /AppStorage\.setOrCreate\(PALETTE_KEY, next\)/)
  assert.match(page, /animateTo\(\{ duration: 220, curve: Curve\.EaseOut \}/)
  assert.ok(count(page, 'validPalette(') >= 2, 'both startup and selection go through validPalette')
  assert.match(page, /AppearancePage\(\{ onExit: \(\) => this\.closeAppearance\(\),/)
  assert.match(page, /controlId: APPEARANCE_ENTRY\.controlId/, '外观行由 UiRow 透传 control id')
  assert.match(page, /this\.openMoreEntry\('appearance'\)/)
})

test('the ability sets the skin as the system default theme before the first frame', () => {
  const ability = read('entryability/EntryAbility.ets')
  assert.match(ability, /ThemeControl\.setDefaultTheme\(appearanceTheme\(id\)\)/)
  assert.match(ability, /new AppearanceStore\(this\.context\)\.load\(\)/)
  assert.match(ability, /AppStorage\.setOrCreate\(PALETTE_KEY, id\)/)
  // 主题必须在 loadContent 之前设置，否则系统默认按钮不会跟随皮肤。
  assert.ok(ability.indexOf('setDefaultTheme') < ability.indexOf("stage.loadContent('pages/Index')"), 'theme must precede loadContent')
  assert.match(ability, /stage\.loadContent\('pages\/Index'\)/)
})
test('the entry shell renders SkinBackdrop below content and never blocks taps', () => {
  // 连接后所有页面都画立绘：showArtwork 恒 true，明暗交给 artworkLevel 三档。
  assert.match(page, /SkinBackdrop\(\{ skinId: this\.paletteId, showArtwork: this\.backdropArtwork\(\),/)
  assert.match(page, /artworkLevel: this\.backdropLevel\(\)/)
  assert.match(page, /private backdropArtwork\(\): boolean \{\s*return true;/)
  assert.match(page, /private backdropLevel\(\): string/)
  assert.match(page, /if \(!this\.connected\) return 'quiet'/)
  assert.match(page, /return 'full'/)
  assert.match(page, /return 'panel'/)
  // 立绘强度/尺寸一律取 Appearance 的集中常量，便于真机微调。
  assert.match(backdrop, /import \{ ARTWORK_OPACITY, ARTWORK_SIZE, palette, skinFinish \} from '\.\.\/services\/Appearance'/)
  assert.match(backdrop, /import type \{ ArtworkSize \} from '\.\.\/services\/Appearance'/)
  assert.match(backdrop, /@Prop artworkLevel: string = 'panel'/)
  assert.match(backdrop, /private lineArtOpacity\(\): number/)
  assert.match(backdrop, /private wallpaperOpacity\(\): number/)
  assert.match(backdrop, /private artworkSize\(\): ArtworkSize/)
  assert.match(backdrop, /return ARTWORK_SIZE\.full/)
  assert.match(backdrop, /return ARTWORK_SIZE\.quiet/)
  assert.match(backdrop, /return ARTWORK_SIZE\.panel/)
  assert.match(backdrop, /return ARTWORK_OPACITY\.full\.lineArt/)
  assert.match(backdrop, /return ARTWORK_OPACITY\.quiet\.lineArt/)
  assert.match(backdrop, /return ARTWORK_OPACITY\.panel\.lineArt/)
  assert.match(backdrop, /return ARTWORK_OPACITY\.full\.wallpaper/)
  assert.match(backdrop, /return ARTWORK_OPACITY\.quiet\.wallpaper/)
  assert.match(backdrop, /return ARTWORK_OPACITY\.panel\.wallpaper/)
  assert.match(backdrop, /\.width\(this\.artworkSize\(\)\.wallpaperWidth\)\.height\(this\.artworkSize\(\)\.wallpaperHeight\)/)
  assert.match(backdrop, /hitTestBehavior\(HitTestMode\.None\)/)
  assert.match(backdrop, /backgroundColor\(palette\(this\.skinId\)\.canvas\)/)
  assert.match(backdrop, /\.backgroundBlurStyle|linearGradient/)
  assert.match(backdrop, /no-hide-descendants/)
  // 外观页自己画背景，用同一 panel 档而不是旧的 quiet。
  assert.match(appearancePage, /SkinBackdrop\(\{ skinId: this\.paletteId, artworkLevel: 'panel' \}\)/)
})

test('the tab bar, wide rail, chat header and composer use frosted translucent surfaces', () => {
  const tabBar = page.slice(page.indexOf('private primaryTabBar()'), page.indexOf('private primaryRail()'))
  const rail = page.slice(page.indexOf('private primaryRail()'), page.indexOf('private filesEntry()'))
  const conversation = page.slice(page.indexOf('private conversation()'), page.indexOf('private primaryShell()'))
  for (const [name, source] of [['tab bar', tabBar], ['wide rail', rail], ['conversation', conversation]]) {
    assert.match(source, /palette\(this\.paletteId\)\.(navGlass|glass)/, `${name} needs a glass background`)
    assert.match(source, /backgroundBlurStyle\(BlurStyle\.COMPONENT_(THICK|REGULAR), \{ colorMode: this\.blurMode\(\) \}\)/, `${name} needs a skin-aware blur style`)
  }
  assert.ok(count(conversation, 'backgroundBlurStyle(') >= 2, 'chat header and composer are both frosted')
  assert.match(conversation, /\.id\('composer'\)/)
  assert.match(conversation, /\.placeholderColor\(palette\(this\.paletteId\)\.muted\)/)
})

test('the bottom dock uses the skin nav artwork and falls back to sys.symbol', async () => {
  const appearance = await loadAppearance()
  const rawRoot = join(project, 'entry/src/main/resources/rawfile/skins')
  const withNav = appearance.SKINS.filter(skin => appearance.skinFinish(skin.id).nav)
  assert.equal(withNav.length, 8, 'fish/logistics/penguin/penguin-night/bocchi/nijika/ryo/kita ship nav art')
  for (const skin of withNav) {
    const nav = appearance.skinFinish(skin.id).nav
    assert.equal(nav.length, 3, `${skin.id} needs 会话/文件/更多 三张图标`)
    for (const name of nav) {
      assert.match(name, /\.(png|svg)$/)
      assert.ok(existsSync(join(rawRoot, name)), `${skin.id} nav asset ${name} must exist`)
    }
  }
  const tabBar = page.slice(page.indexOf('private primaryTabBar()'), page.indexOf('private primaryRail()'))
  assert.match(page, /private primaryTabNavIcon\(index: number\): string \{[\s\S]{0,260}?skinFinish\(this\.paletteId\)/,
    'the dock reads the skin finish')
  assert.match(tabBar, /this\.primaryTabNavIcon\(index\)/, 'the dock asks for the skin nav artwork per entry')
  assert.match(tabBar, /Image\(\$rawfile\('skins\/' \+ this\.primaryTabNavIcon\(index\)\)\)/)
  assert.match(tabBar, /SymbolGlyph\(\$r\('sys\.symbol\.' \+ this\.primaryTabSymbol\(entry\.key\)\)\)/,
    'skins without nav art keep sys.symbol icons')
  assert.match(tabBar, /\.opacity\(this\.primaryTab === entry\.key \? 1 : 0\.72\)/)
  assert.match(tabBar, /\.scale\(\{ x: this\.primaryTab === entry\.key \? 1\.06 : 1,/)
  assert.match(page, /private primaryTabNavIcon\(index: number\): string \{[\s\S]{0,260}?finish\.nav\[index\]/)
})

test('entry switches and new rows use restrained native animations', () => {
  assert.match(page, /animateTo\(\{ duration: 200, curve: Curve\.EaseOut \}, \(\) => this\.selectPrimaryTab\(entry\)\)/)
  assert.match(page, /TransitionEffect\.OPACITY\.combine\(TransitionEffect\.translate/)
  assert.match(page, /private entryTransition\(\): TransitionEffect/)
  assert.match(page, /\.transition\(TransitionEffect\.OPACITY\.animation\(\{ duration: 200, curve: Curve\.EaseOut \}\)\)/)
  assert.match(page, /clickEffect\(\{ level: ClickEffectLevel\.LIGHT/)
  assert.doesNotMatch(page, /infinite|repeat: true|setInterval/)
})

test('the appearance page exposes stable uitest ids and its own skin backdrop', () => {
  assert.match(appearancePage, /\.id\('appearance_page'\)/)
  assert.match(appearancePage, /\.id\('appearance_skin_' \+ skin\.id\)/)
  assert.match(appearancePage, /SkinBackdrop\(\{ skinId: this\.paletteId/)
  // 皮肤行改为一张分组容器里的分隔行（需要 index 控制首行不画分隔线），其余语义不变。
  // 外观页自己画 SkinBackdrop，容器开启磨砂后所选皮肤的立绘/水洗会透出来。
  assert.match(appearancePage, /ForEach\(SKINS, \(skin: Skin, index: number\) =>/)
  assert.match(appearancePage, /UiGroup\(\{ viewId: 'appearance_skins', translucent: true \}\)/)
  assert.match(appearancePage, /UiGroupHead\(\{ title: '皮肤 · ' \+ SKINS\.length \+ ' 套'/)
  assert.match(appearancePage, /palette\(this\.paletteId\)\./)
  assert.match(page, /AppearancePage\(\{/)
})

test('every skin row keeps its tap target and adds an expandable preview entry', () => {
  const rows = appearancePage.slice(appearancePage.indexOf('private skinThumb('),
    appearancePage.indexOf('private previewStage()'))
  // 缩略图改成 44×56 竖向 Contain（panel2 底 + 圆角 10），不再用 42×42 Cover 裁掉长条立绘。
  assert.match(rows, /\.width\(44\)[\s\S]{0,40}?\.height\(56\)/)
  assert.match(rows, /objectFit\(ImageFit\.Contain\)/)
  assert.match(rows, /backgroundColor\(palette\(this\.paletteId\)\.panel2\)/)
  assert.match(rows, /borderRadius\(10\)/)
  assert.match(rows, /this\.skinArt\(skin\) !== ''/, '无立绘的皮肤走占位分支，行左缘仍对齐')
  assert.doesNotMatch(appearancePage, /ImageFit\.Cover/, '外观页不再用 Cover 裁切立绘')

  // 每行在 ›/✓ 之前有一个 32 高的「预览」chip，id 为 appearance_preview_<skin.id>。
  assert.match(rows, /UiChip\(\{ label: '预览', viewId: 'preview_' \+ skin\.id, onTap: \(\) => \{ this\.previewId = skin\.id; \} \}\)/)
  assert.match(rows, /\.id\('appearance_preview_' \+ skin\.id\)/)
  const chip = rows.slice(rows.indexOf("UiChip({ label: '预览'"), rows.indexOf(".id('appearance_preview_'"))
  assert.doesNotMatch(chip, /onSelect/, '预览入口只改 previewId，不动当前皮肤')
  assert.ok(rows.indexOf("appearance_preview_' + skin.id") < rows.indexOf("'✓' : '›'"),
    '预览 chip 在 ›/✓ 之前')

  // 行本身仍是整行可点、直接切换皮肤；id 与选中态不变。
  assert.match(rows, /\.id\('appearance_skin_' \+ skin\.id\)/)
  assert.match(rows, /\.onClick\(\(\) => this\.onSelect\(skin\.id\)\)/)
  assert.match(rows, /\.accessibilitySelected\(this\.paletteId === skin\.id\)/)
})

test('the skin preview sheet is a UiSheet with an uncropped stage and one use action', () => {
  assert.match(appearancePage, /@State private previewId: string = ''/)
  // 按 previewId 条件挂载，与其它 sheet 一样不占整页路由。
  assert.match(appearancePage, /if \(this\.previewId !== ''\) this\.previewSheet\(\)/)
  assert.match(appearancePage, /private previewSkin\(\): Skin \{[\s\S]{0,160}?findSkin\(this\.previewId\)/)
  assert.match(appearancePage, /private previewArt\(\): string \{[\s\S]{0,80}?this\.skinArt\(this\.previewSkin\(\)\)/)

  const stage = appearancePage.slice(appearancePage.indexOf('private previewStage()'),
    appearancePage.indexOf('private previewSheet()'))
  const sheet = appearancePage.slice(appearancePage.indexOf('private previewSheet()'),
    appearancePage.indexOf('  build()'))
  assert.match(sheet,
    /UiSheet\(\{ viewId: 'appearance_preview', title: this\.previewSkin\(\)\.label \+ ' · 预览', heightMode: 'max62',/)
  assert.match(sheet, /closeControlId: 'appearance_preview_sheet_close'/)
  assert.match(sheet, /maskLabel: '关闭皮肤预览', closeLabel: '关闭皮肤预览'/)
  // 遮罩/关闭与「取消」都只重置 previewId；只有「使用此皮肤」才回调 onSelect。
  assert.match(sheet, /onClose: \(\) => \{ this\.previewId = ''; \}/)
  assert.equal((sheet.match(/onSelect\(/g) ?? []).length, 1, '打开/关闭预览不改当前皮肤')
  assert.doesNotMatch(sheet, /\.height\('100%'\)/, 'sheet 内容自适应，不写整页高')

  // 大图：宽 100%、高 280、Contain；容器 panel2 + 圆角 14 + 1px line，不裁切立绘。
  assert.match(stage, /Image\(\$rawfile\('skins\/' \+ this\.previewArt\(\)\)\)[\s\S]{0,120}?\.width\('100%'\)/)
  assert.match(stage, /Image\(\$rawfile\('skins\/' \+ this\.previewArt\(\)\)\)[\s\S]{0,160}?\.height\(280\)/)
  assert.match(stage, /Image\(\$rawfile\('skins\/' \+ this\.previewArt\(\)\)\)[\s\S]{0,220}?\.objectFit\(ImageFit\.Contain\)/)
  assert.match(stage, /\.backgroundColor\(palette\(this\.paletteId\)\.panel2\)/)
  assert.match(stage, /\.borderRadius\(14\)/)
  assert.match(stage, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  // 没有立绘素材的皮肤用配色 + 名称占位。
  assert.match(stage, /这套皮肤没有立绘素材，以配色预览/)

  // 信息行：深色/浅色 tag、4 个 16–18 色板、皮肤 id（11 muted）。
  assert.match(stage, /this\.previewSkin\(\)\.dark \? '深色' : '浅色'/)
  assert.match(stage, /\.width\(17\)[\s\S]{0,40}?\.height\(17\)/)
  assert.match(stage, /Text\(this\.previewSkin\(\)\.id\)[\s\S]{0,120}?\.fontSize\(11\)[\s\S]{0,80}?\.fontColor\(palette\(this\.paletteId\)\.muted\)/)
  assert.ok((stage.match(/this\.swatches\(this\.previewSkin\(\)\)/g) ?? []).length >= 2,
    '占位与信息行都读同一份色板')

  // 底部按钮行：32 高「取消」chip（id appearance_preview_close）+ 满宽主按钮（id appearance_use_<id>）。
  assert.match(sheet, /UiChip\(\{ label: '取消', viewId: 'preview_cancel', onTap: \(\) => \{ this\.previewId = ''; \} \}\)[\s\S]{0,40}?\.id\('appearance_preview_close'\)/)
  assert.match(sheet, /label: this\.paletteId === this\.previewSkin\(\)\.id \? '当前使用中' : '使用此皮肤'/)
  assert.match(sheet, /isEnabled: this\.paletteId !== this\.previewSkin\(\)\.id/)
  assert.match(sheet, /\.id\('appearance_use_' \+ this\.previewSkin\(\)\.id\)[\s\S]{0,40}?\.layoutWeight\(1\)/)
  assert.match(sheet, /this\.onSelect\(id\);[\s\S]{0,80}?this\.previewId = '';/)
  for (const source of [stage, sheet]) {
    assert.doesNotMatch(source, /#[0-9A-Fa-f]{6,8}\b/, '预览面板的颜色全部来自 palette()')
  }
})

test('the 更多 page routes the appearance entry without reshuffling the existing groups', () => {
  assert.match(nav, /controlId: 'open_appearance'/)
  assert.match(nav, /key: 'appearance'/)
  const settingsGroup = nav.slice(nav.indexOf("key: 'settings'"), nav.indexOf('export const APPEARANCE_ENTRY'))
  assert.doesNotMatch(settingsGroup, /appearance/, 'existing 设置 group order must stay unchanged')

  // 与 nav3 同法：擦除类型后直接执行纯逻辑。
  const source = nav.replace(/\bexport /g, '')
  const loaded = Function('return ' + stripTypeScriptTypes(`(function () {
    ${source}
    return { MORE_GROUPS, APPEARANCE_ENTRY, moreEntryByKey, moreControlIds };
  })()`))()
  assert.equal(loaded.APPEARANCE_ENTRY.controlId, 'open_appearance')
  assert.equal(loaded.APPEARANCE_ENTRY.key, 'appearance')
  assert.equal(loaded.moreEntryByKey('appearance').controlId, 'open_appearance')
  assert.ok(loaded.moreControlIds().includes('open_appearance'))
  assert.deepEqual(loaded.MORE_GROUPS.map(group => group.key), ['host', 'extend', 'settings'])
  assert.deepEqual(loaded.MORE_GROUPS[2].entries.map(entry => entry.key), ['notifications', 'about'])
})

test('the session drawer reuses the skin tokens, keeps unique ids and closes on scrim taps', () => {
  const source = nav.replace(/\bexport /g, '')
  const loaded = Function('return ' + stripTypeScriptTypes(`(function () {
    ${source}
    return { SIDEBAR_GROUPS, sidebarControlIds, moreControlIds, APPEARANCE_ENTRY };
  })()`))()
  assert.equal(loaded.SIDEBAR_GROUPS.length, 3, '会话 / 数据 / 设置 三组')
  const ids = loaded.sidebarControlIds()
  assert.equal(new Set(ids).size, ids.length, 'sidebar control ids must stay unique')
  for (const group of loaded.SIDEBAR_GROUPS) {
    assert.ok(group.entries.length > 0, `${group.key} must not be empty`)
    for (const entry of group.entries) assert.ok(entry.controlId.trim().length > 0, `${entry.key} needs a control id`)
  }
  const entries = loaded.SIDEBAR_GROUPS.flatMap(group => group.entries)
  const appearance = entries.find(entry => entry.key === 'appearance')
  assert.ok(appearance, 'the drawer keeps the 外观与皮肤 entry')
  assert.equal(appearance.controlId, 'side_appearance')
  // 更多页仍用 open_appearance；侧栏改用 side_appearance，同一棵树里不会撞 id。
  assert.ok(loaded.moreControlIds().includes(loaded.APPEARANCE_ENTRY.controlId))
  for (const id of ids) assert.ok(!loaded.moreControlIds().includes(id), `${id} must not collide with 更多`)

  const drawer = page.slice(page.indexOf('private sidebarPanel()'), page.indexOf('private mainPage()'))
  // 顶栏入口是 brand 风格按钮（品牌名 + 当前主机 + 侧栏图标），不再是一个孤立的 ☰。
  assert.match(page, /Text\('DSH Remote'\)\.fontSize\(13\.5\)[\s\S]{0,1600}?\.id\('open_app_sidebar'\)/)
  assert.match(page, /\.accessibilityText\('打开侧栏'\)/)
  assert.match(page, /if \(this\.sidebarOpen\) this\.sidebarPanel\(\)/)
  // 两栏抽屉：左图标栏（数据来自 SIDEBAR_RAIL）+ 右内容面板（设置面板复用 SIDEBAR_GROUPS）。
  assert.match(drawer, /this\.sidebarRail\(\)[\s\S]*?if \(this\.sidebarPanelKey !== ''\) this\.sidebarPanelBody\(\)/)
  assert.match(drawer, /ForEach\(this\.sidebarRailMiddle\(\), \(rail: SidebarRailDef\) =>/)
  assert.match(drawer, /\.id\(rail\.controlId\)/)
  assert.match(drawer, /ForEach\(SIDEBAR_GROUPS, \(group: SidebarGroupDef\) =>/)
  assert.match(drawer, /controlId: entry\.controlId/)
  assert.match(drawer, /\.width\(SIDEBAR_RAIL_WIDTH\)/)
  assert.match(drawer, /\.constraintSize\(\{ maxWidth: SIDEBAR_SLIDE_DISTANCE \}\)/)
  assert.match(drawer, /\.backgroundColor\(palette\(this\.paletteId\)\.surface\)/)
  assert.match(drawer, /backgroundBlurStyle\(BlurStyle\.COMPONENT_THICK, \{ colorMode: this\.blurMode\(\) \}\)/)
  assert.match(drawer, /\.border\(\{ width: \{ right: 1 \}, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(drawer, /\.translate\(\{ x: this\.sidebarShift \* SIDEBAR_SLIDE_DISTANCE \}\)/)
  // 遮罩是半透明黑，点一下就关；图标栏与面板保持正常命中测试，才能点条目。
  assert.match(drawer, /\.backgroundColor\(Color\.Black\)/)
  assert.match(drawer, /\.opacity\(this\.sidebarShade \* 0\.45\)/)
  assert.match(drawer, /\.onClick\(\(\) => this\.closeSidebar\(\)\)/)
  assert.match(drawer, /\.hitTestBehavior\(HitTestMode\.Block\)/, '遮罩要挡住下层页面')
  // 滑入容器本身 Transparent：收起面板后右侧空白仍能把点击让给遮罩。
  assert.match(drawer, /\.hitTestBehavior\(HitTestMode\.Transparent\)/)
  assert.match(drawer, /\.onClick\(\(\) => \{ \}\)/, '点图标栏/面板空白处不关闭抽屉')
  // 开合都由 200ms EaseOut 的 animateTo 驱动整体位移与遮罩透明度。
  assert.match(page, /private openSidebar\(\): void \{[\s\S]*?animateTo\(\{ duration: 200, curve: Curve\.EaseOut \}, \(\) => \{[\s\S]*?this\.sidebarShift = 0;/)
  assert.match(page, /private closeSidebar\(\): void \{[\s\S]*?animateTo\(\{ duration: 200, curve: Curve\.EaseOut \}, \(\) => \{[\s\S]*?this\.sidebarShift = -1;/)
})

test('the skin work keeps zero new runtime dependencies', () => {
  for (const file of ['oh-package.json5', 'entry/oh-package.json5']) {
    const source = readFileSync(join(project, file), 'utf8')
    assert.match(source, /"dependencies":\s*\{\s*\}/, `${file} dependencies must stay empty`)
  }
})




