'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next')
const root = join(project, 'entry/src/main/ets')
const read = name => readFileSync(join(root, name), 'utf8')

// Appearance.ets 只在 palette('') 回退时才访问 $r；给 Node 一个最小桩即可加载真实源码。
globalThis.$r = name => name
const loadAppearance = () => import('data:text/javascript,' + encodeURIComponent(
  stripTypeScriptTypes(read('services/Appearance.ets'))))

const uiKit = read('components/UiKit.ets').replace(/\r\n?/g, '\n')

// 按 struct 切段做源码断言：从 `export struct X` 到下一个 struct/文件尾。
function structSource(name, nextName) {
  const start = uiKit.indexOf('export struct ' + name)
  assert.ok(start >= 0, `UiKit.ets must define ${name}`)
  const end = nextName ? uiKit.indexOf('export struct ' + nextName, start) : uiKit.length
  assert.ok(end > start, `${nextName} must follow ${name}`)
  return uiKit.slice(start, end)
}

// 把「外壳 Column + 内层 Button」切开：Column() { 的花括号配平行是外壳的落点。
// 内层只取 Button 自己那串属性（有内容块时跳过内容：内容里的装饰圆点等可以带 borderRadius），
// 外壳是闭合行之后挂在 Column 上的属性。
// 真机验收坑（docs/harmonyos-ui-parity.md §4.5）：Button 同时设 border+borderRadius、外层再
// clip(true) 时 1px 描边会被圆角裁断；描边/底色/圆角/裁切必须只在外壳上。
function columnShell(source, name) {
  const lines = source.split('\n')
  const start = lines.findIndex(line => line.trim() === 'Column() {')
  assert.ok(start >= 0, `${name} must wrap its Button in a Column shell`)
  let depth = 0
  let close = -1
  for (let index = start; index < lines.length && close < 0; index++) {
    for (const char of lines[index]) {
      if (char === '{') depth++
      else if (char === '}') {
        depth--
        if (depth === 0) {
          close = index
          break
        }
      }
    }
  }
  assert.ok(close > start, `${name} Column shell must close`)
  const button = lines.findIndex((line, index) => index > start && index < close && line.trim().startsWith('Button('))
  assert.ok(button > start, `${name} shell must wrap a Button`)
  let chain = button
  if (lines[button].trim().endsWith('{')) {
    let inner = 0
    let contentClose = -1
    for (let index = button; index < close && contentClose < 0; index++) {
      for (const char of lines[index]) {
        if (char === '{') inner++
        else if (char === '}') {
          inner--
          if (inner === 0) {
            contentClose = index
            break
          }
        }
      }
    }
    assert.ok(contentClose >= button, `${name} Button content block must close`)
    chain = contentClose + 1
  }
  return { chain: lines.slice(chain, close).join('\n'), shell: lines.slice(close).join('\n') }
}

const SEMANTIC_DARK = ['#4BCF7E', '#FF9E64', '#FF8F6B', '#7DCFFF']
const SEMANTIC_LIGHT = ['#237A46', '#965A0B', '#B7423F', '#2563C0']
const NEW_SLOTS = ['bg2', 'panel2', 'accentSoft', 'accentLine', 'textDisabled', 'codeBg', 'overlay', 'shadow',
  'panelGlass',
  'success', 'successSoft', 'successLine', 'warning', 'warningSoft', 'warningLine',
  'error', 'errorSoft', 'errorLine', 'info', 'infoSoft', 'infoLine']

test('the colour helpers mix, alpha-blend and measure luminance deterministically', async () => {
  const appearance = await loadAppearance()
  // mixHex 的权重是目标色占比，四舍五入到两位十六进制。
  assert.equal(appearance.mixHex('#000000', '#FFFFFF', 0.5), '#808080')
  assert.equal(appearance.mixHex('#000000', '#FFFFFF', 0), '#000000')
  assert.equal(appearance.mixHex('#000000', '#FFFFFF', 1), '#FFFFFF')
  assert.equal(appearance.mixHex('#000000', '#FFFFFF', -3), '#000000')
  assert.equal(appearance.mixHex('#000000', '#FFFFFF', 9), '#FFFFFF')
  // 皮肤色的实际派生向量：bg2（canvas→surface 55%）、panel2（surface→白 12%）、textDisabled（muted 60%）。
  assert.equal(appearance.mixHex('#0D1117', '#161B22', 0.55), '#12171D')
  assert.equal(appearance.mixHex('#161B22', '#FFFFFF', 0.12), '#32363D')
  assert.equal(appearance.mixHex('#A7B0BC', '#161B22', 0.4), '#6D747E')
  assert.equal(appearance.mixHex('#ffffff', '#000000', 0.5), '#808080', 'lowercase input is normalised')
  // withAlpha 输出 ArkUI 的 #AARRGGBB，并统一大写。
  assert.equal(appearance.withAlpha('#58a6ff', '1f'), '#1F58A6FF')
  assert.equal(appearance.withAlpha('#58A6FF', '66'), '#6658A6FF')
  assert.equal(appearance.withAlpha('#176B87', '0F'), '#0F176B87')
  // luminance：黑 0、白 1、中灰（#808080）约 0.216。
  assert.equal(appearance.luminance('#000000'), 0)
  assert.ok(Math.abs(appearance.luminance('#FFFFFF') - 1) < 1e-9)
  assert.ok(Math.abs(appearance.luminance('#808080') - 0.2158) < 0.001)
  assert.equal(appearance.isDarkColor('#0D1117'), true)
  assert.equal(appearance.isDarkColor('#F5F7F8'), false)
  assert.equal(appearance.isDarkColor('#808080'), true)
  assert.equal(appearance.isDarkColor('#CCCCCC'), false)
})

test('every skin palette exposes the Web-derived slots with skin-derived values', async () => {
  const appearance = await loadAppearance()
  assert.equal(appearance.APP_RADIUS_DEFAULT, 14)
  let darkCode = 0
  let lightCode = 0
  for (const skin of appearance.SKINS) {
    const value = appearance.palette(skin.id)
    for (const slot of NEW_SLOTS) assert.ok(value[slot], `${skin.id}.${slot} must be set`)
    assert.equal(typeof value.radius, 'number')
    assert.equal(value.radius, appearance.skinFinish(skin.id).radius, `${skin.id}.radius comes from skinFinish`)

    assert.equal(value.accentSoft, '#1F' + skin.accent.slice(1), `${skin.id}.accentSoft is 12% accent`)
    assert.equal(value.accentLine, '#66' + skin.accent.slice(1), `${skin.id}.accentLine is 40% accent`)
    assert.match(String(value.accentSoft), /^#1F[0-9A-F]{6}$/)
    assert.match(String(value.accentLine), /^#66[0-9A-F]{6}$/)

    assert.match(String(value.bg2), /^#[0-9A-F]{6}$/)
    assert.notEqual(value.bg2, value.canvas, `${skin.id}.bg2 must differ from canvas`)
    assert.match(String(value.panel2), /^#[0-9A-F]{6}$/)
    assert.notEqual(value.panel2, value.surface, `${skin.id}.panel2 must give press feedback`)
    assert.match(String(value.textDisabled), /^#[0-9A-F]{6}$/)
    assert.notEqual(value.textDisabled, value.muted)
    assert.notEqual(value.textDisabled, value.surface)

    assert.equal(value.overlay, '#A805070E')
    assert.equal(value.shadow, '#66000000')
    if (skin.dark) {
      assert.equal(value.codeBg, '#47000000', `${skin.id} is dark and keeps the 28% code bed`)
      darkCode++
    } else {
      assert.equal(value.codeBg, '#0F000000', `${skin.id} is light and uses the 6% code bed`)
      lightCode++
    }
    // 皮肤明暗与 canvas 真实亮度必须一致，语义色/代码底色都靠它选档。
    assert.equal(appearance.isDarkColor(skin.canvas), skin.dark, `${skin.id} dark flag must match canvas luminance`)

    const semantic = skin.dark ? SEMANTIC_DARK : SEMANTIC_LIGHT
    const names = ['success', 'warning', 'error', 'info']
    names.forEach((name, index) => {
      const text = String(value[name])
      const base = semantic[index]
      assert.match(text, /^#[0-9A-F]{6}$/, `${skin.id}.${name}`)
      // 语义色以明暗两档基准为起点，再按各自底色向黑（浅色皮肤）/ 白（深色皮肤）收敛，
      // 只做最小改动，不换色相方向。
      for (let offset = 1; offset <= 5; offset += 2) {
        const actual = parseInt(text.slice(offset, offset + 2), 16)
        const start = parseInt(base.slice(offset, offset + 2), 16)
        if (skin.dark) assert.ok(actual >= start, `${skin.id}.${name} only converges toward white`)
        else assert.ok(actual <= start, `${skin.id}.${name} only converges toward black`)
      }
      assert.equal(value[name + 'Soft'], '#1F' + text.slice(1), `${skin.id}.${name}Soft is 12% of the derived text colour`)
      assert.equal(value[name + 'Line'], '#66' + text.slice(1), `${skin.id}.${name}Line is 40% of the derived text colour`)
    })
  }
  assert.equal(darkCode, 5, 'default/dark/mono/penguin-logistics/penguin-night are dark')
  assert.equal(lightCode, 9, 'the other nine skins are light')
})

test('palette() native fallback carries every derived slot without touching $r for maths', async () => {
  const appearance = await loadAppearance()
  const fallback = appearance.palette('')
  assert.equal(fallback.canvas, 'app.color.canvas')
  for (const slot of NEW_SLOTS) assert.ok(fallback[slot], `native fallback.${slot} must be set`)
  assert.equal(fallback.radius, appearance.APP_RADIUS_DEFAULT)
  assert.equal(fallback.bg2, '#12171D')
  assert.equal(fallback.panel2, '#32363D', 'native fallback mirrors the default skin')
  assert.equal(fallback.accentSoft, '#1F58A6FF')
  assert.equal(fallback.accentLine, '#6658A6FF')
  assert.equal(fallback.textDisabled, '#6D747E')
  assert.equal(fallback.codeBg, '#47000000')
  assert.equal(fallback.overlay, '#A805070E')
  assert.equal(fallback.shadow, '#66000000')
  assert.equal(fallback.success, 'app.color.positive')
  assert.equal(fallback.warning, 'app.color.warning')
  assert.equal(fallback.error, 'app.color.danger')
  assert.equal(fallback.info, 'app.color.accent')
  assert.equal(fallback.successSoft, '#1F4BCF7E')
  assert.equal(fallback.successLine, '#664BCF7E')
  assert.deepEqual(appearance.palette('unknown-skin'), fallback)
})

test('the geometry and type constants match the Web baseline', async () => {
  const appearance = await loadAppearance()
  assert.deepEqual(appearance.CONTROL_HEIGHT, { mini: 32, input: 44, icon: 34 })
  assert.deepEqual(appearance.SPACE, { xs: 4, sm: 8, md: 12, lg: 14, xl: 16 })
  assert.deepEqual(appearance.FONT,
    { caption: 11, meta: 12, body: 13, title: 15, button: 13, page: 24, stat: 21 })
  assert.equal(appearance.APP_RADIUS_DEFAULT, 14)
  // 面板磨砂/立绘的可调常量（真机观感微调只改 Appearance，不改组件）。
  assert.equal(appearance.PANEL_BLUR_RADIUS, 14)
  assert.equal(appearance.MUTED_INK_MIX, 0.05)
  assert.deepEqual(appearance.ARTWORK_OPACITY.full, { wallpaper: 0.43, lineArt: 0.22 })
  assert.deepEqual(appearance.ARTWORK_OPACITY.panel, { wallpaper: 0.55, lineArt: 0.5 })
  assert.deepEqual(appearance.ARTWORK_OPACITY.quiet, { wallpaper: 0.12, lineArt: 0.1 })
  assert.deepEqual(appearance.ARTWORK_SIZE.full,
    { lineArtWidth: '74%', lineArtHeight: '57%', wallpaperWidth: '54%', wallpaperHeight: '55%' })
  assert.deepEqual(appearance.ARTWORK_SIZE.panel,
    { lineArtWidth: '78%', lineArtHeight: '60%', wallpaperWidth: '72%', wallpaperHeight: '66%' })
  assert.deepEqual(appearance.ARTWORK_SIZE.quiet, appearance.ARTWORK_SIZE.full)
})

test('UiKit only depends on pure labels, Appearance and the system ArkUI built-ins', () => {
  const imports = uiKit.split('\n').filter(line => line.trimStart().startsWith('import '))
  assert.doesNotMatch(read('services/UiLabels.ets'), /^\s*import /m)
  assert.deepEqual(imports, ["import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';",
    "import { PALETTE_KEY, PANEL_BLUR_RADIUS, palette } from '../services/Appearance';"])
  assert.doesNotMatch(uiKit, /from '@[a-z]+\//i, 'no kit imports')
  assert.doesNotMatch(uiKit, /from '(?!\.\.\/services\/(?:UiLabels|Appearance)')[^']+'/, 'no other local imports')
  assert.doesNotMatch(uiKit, /\b(ohpm|har\b|@ibestservices|ibest)/i, 'no third-party UI kit')
  // 颜色一律来自皮肤令牌，组件源码里不出现硬编码 hex。
  assert.doesNotMatch(uiKit, /#[0-9A-Fa-f]{6,8}\b/, 'UiKit must not hardcode colours')
  assert.ok((uiKit.match(/@StorageProp\(PALETTE_KEY\) private paletteId: string = '';/g) ?? []).length >= 8,
    'every exported component must read the skin palette')
  assert.ok((uiKit.match(/palette\(this\.paletteId\)/g) ?? []).length >= 30, 'colours all go through palette()')
  // ArkUI 的 CustomComponent 已占用 enabled / onClick 作为通用属性方法，成员必须换名，否则构建报
  // “Property 'enabled' in type 'UiChip' is not assignable to the same property in base type 'CustomComponent'”。
  assert.doesNotMatch(uiKit, /@Prop enabled:/, 'enabled is reserved by CustomComponent')
  assert.doesNotMatch(uiKit, /^\s+onClick: \(\) => void/m, 'onClick is reserved by CustomComponent')
  assert.match(uiKit, /@Prop isEnabled: boolean = true;/)
  assert.match(uiKit, /onTap: \(\) => void = \(\) => \{\};/)
})

test('UiChip mirrors .mini-btn and exposes stable chip ids', () => {
  const chip = structSource('UiChip', 'UiPrimaryButton')
  assert.match(chip, /@Prop isEnabled: boolean = true/)
  assert.match(chip, /@Prop current: boolean = false/)
  assert.match(chip, /\.height\(32\)/)
  assert.match(chip, /\.padding\(\{ left: 12, right: 12 \}\)/)
  assert.match(chip, /\.borderRadius\(9\)/)
  assert.match(chip, /\.fontSize\(13\)/)
  assert.match(chip, /palette\(this\.paletteId\)\.surface/)
  assert.match(chip, /palette\(this\.paletteId\)\.line/)
  assert.match(chip, /palette\(this\.paletteId\)\.accentText/)
  assert.match(chip, /palette\(this\.paletteId\)\.accentSoft/)
  assert.match(chip, /palette\(this\.paletteId\)\.accentLine/)
  assert.match(chip, /\.id\(viewId\('ui_chip', this\.viewId\)\)/)
  assert.match(chip, /\.onClick\(\(\) => this\.onTap\(\)\)/)
  // 真机/模拟器上 Button + border 会丢圆角，组件内部必须 clip，页面不再逐个补。
  assert.match(chip, /\.clip\(true\)/)
})

test('UiPrimaryButton matches .btn.primary', () => {
  const primary = structSource('UiPrimaryButton', 'UiIconButton')
  assert.match(primary, /\.height\(44\)/)
  assert.match(primary, /\.borderRadius\(12\)/)
  assert.match(primary, /\.fontSize\(15\)/)
  assert.match(primary, /\.fontWeight\(600\)/)
  assert.match(primary, /palette\(this\.paletteId\)\.accent\)/)
  assert.match(primary, /palette\(this\.paletteId\)\.onAccent\)/)
  assert.match(primary, /\.id\(viewId\('ui_primary', this\.viewId\)\)/)
})

test('UiIconButton is a 34x34 icon target', () => {
  const icon = structSource('UiIconButton', 'UiCard')
  assert.match(icon, /\.width\(34\)/)
  assert.match(icon, /\.height\(34\)/)
  assert.match(icon, /\.borderRadius\(10\)/)
  assert.match(icon, /SymbolGlyph\(\$r\('sys\.symbol\.' \+ this\.symbol\)\)/)
  assert.match(icon, /palette\(this\.paletteId\)\.surface/)
  assert.match(icon, /palette\(this\.paletteId\)\.line/)
  assert.match(icon, /\.id\(viewId\('ui_icon', this\.viewId\)\)/)
  assert.match(icon, /\.clip\(true\)/)
})

test('UiCard is the .session-card surface with a content builder', () => {
  const card = structSource('UiCard', 'UiSectionHead')
  assert.match(card, /@BuilderParam content: \(\) => void = this\.defaultContent/)
  assert.match(card, /@Builder\s+private defaultContent\(\)/)
  assert.match(card, /\.padding\(\{ left: 13, right: 13, top: 12, bottom: 12 \}\)/)
  assert.match(card, /\.borderRadius\(palette\(this\.paletteId\)\.radius\)/)
  assert.match(card, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(card, /\.id\(viewId\('ui_card', this\.viewId\)\)/)
})

test('UiSectionHead and UiStatCard carry the section/stat typography', () => {
  const section = structSource('UiSectionHead', 'UiStatCard')
  assert.match(section, /\.fontSize\(13\)/)
  assert.match(section, /\.fontWeight\(700\)/)
  assert.match(section, /palette\(this\.paletteId\)\.muted/)
  assert.match(section, /\.letterSpacing\(1\)/)
  assert.match(section, /\.margin\(\{ left: 2, right: 2, top: 14, bottom: 8 \}\)/)
  assert.match(section, /\.id\(viewId\('ui_section', this\.viewId\)\)/)

  const stat = structSource('UiStatCard', 'UiPageHead')
  assert.match(stat, /\.fontSize\(21\)/)
  assert.match(stat, /\.fontWeight\(700\)/)
  assert.match(stat, /\.fontSize\(11\)/)
  assert.match(stat, /\.padding\(\{ left: 12, right: 12, top: 10, bottom: 10 \}\)/)
  assert.match(stat, /palette\(this\.paletteId\)\.warning/)
  assert.match(stat, /palette\(this\.paletteId\)\.info/)
  assert.match(stat, /palette\(this\.paletteId\)\.accentText/)
  assert.match(stat, /\.borderRadius\(palette\(this\.paletteId\)\.radius\)/)
  assert.match(stat, /\.id\(viewId\('ui_stat', this\.viewId\)\)/)
})

test('UiPageHead is a 24/700 title with optional actions and subtitle', () => {
  const pageHead = structSource('UiPageHead', 'UiPill')
  assert.match(pageHead, /@BuilderParam actions: \(\) => void = this\.defaultActions/)
  assert.match(pageHead, /\.fontSize\(24\)/)
  assert.match(pageHead, /\.fontWeight\(700\)/)
  assert.match(pageHead, /\.maxLines\(1\)/)
  assert.match(pageHead, /this\.actions\(\)/)
  assert.match(pageHead, /this\.subtitle !== ''/)
  // 副标题默认 12 muted；连接页按新版 UI 覆盖成 13，其余页面保持默认。
  assert.match(pageHead, /@Prop subtitleSize: number = 12/)
  assert.match(pageHead, /\.fontSize\(this\.subtitleSize\)/)
  assert.match(pageHead, /palette\(this\.paletteId\)\.ink/)
  assert.match(pageHead, /\.id\(viewId\('ui_page_head', this\.viewId\)\)/)
})

test('UiPill maps on/off/unknown to success/warning/muted at 44 high', () => {
  const pill = structSource('UiPill', 'UiKitGallery')
  assert.match(pill, /\.height\(44\)/)
  assert.match(pill, /\.borderRadius\(999\)/)
  assert.match(pill, /\.fontSize\(12\.5\)/)
  assert.match(pill, /palette\(this\.paletteId\)\.success/)
  assert.match(pill, /palette\(this\.paletteId\)\.warning/)
  assert.match(pill, /palette\(this\.paletteId\)\.muted/)
  assert.match(pill, /\.id\(viewId\('ui_pill', this\.viewId\)\)/)
  assert.match(pill, /\.clip\(true\)/)
})

test('UiChip, UiIconButton and UiPill paint their 1px stroke on the outer shell only', () => {
  // 断框修复（docs/harmonyos-ui-parity.md §4.5）：描边/底色/圆角/裁切在外壳，内层 Button 透明无边框。
  const cases = [
    { name: 'UiChip', next: 'UiPrimaryButton', id: 'ui_chip' },
    { name: 'UiIconButton', next: 'UiCard', id: 'ui_icon' },
    { name: 'UiPill', next: 'UiKitGallery', id: 'ui_pill' },
  ]
  for (const item of cases) {
    const { chain, shell } = columnShell(structSource(item.name, item.next), item.name)
    assert.doesNotMatch(chain, /\.border\(|\.borderRadius\(|\.clip\(/,
      `${item.name}: the inner Button must not carry border/radius/clip that the shell clip would shave`)
    assert.match(chain, /\.backgroundColor\(Color\.Transparent\)/, `${item.name}: the inner Button stays transparent`)
    assert.match(chain, /\.height\('100%'\)/, `${item.name}: the inner Button fills the shell height`)
    assert.match(chain, /\.onClick\(\(\) => this\.onTap\(\)\)/, `${item.name}: the tap handler stays on the Button`)
    assert.match(chain, new RegExp(`\\.id\\(viewId\\('${item.id}', this\\.viewId\\)\\)`),
      `${item.name}: the stable viewId id stays on the Button`)
    assert.match(shell, /\.border\(\{ width: 1, color:/, `${item.name}: the shell paints the 1px stroke`)
    assert.match(shell, /\.backgroundColor\(/, `${item.name}: the shell owns the fill`)
    assert.match(shell, /\.borderRadius\(/, `${item.name}: the shell owns the radius`)
    assert.match(shell, /\.clip\(true\)/, `${item.name}: the shell clips to its own radius`)
  }
})

test('UiGroupHead, UiGroup and UiRow mirror the Android grouped settings list', () => {
  const head = structSource('UiGroupHead', 'UiGroup {')
  assert.match(head, /\.fontSize\(13\)/)
  assert.match(head, /FontWeight\.Medium/)
  assert.match(head, /palette\(this\.paletteId\)\.muted/)
  assert.match(head, /\.margin\(\{ left: 2, right: 2, bottom: 6 \}\)/)
  assert.match(head, /\.id\(viewId\('ui_group_head', this\.viewId\)\)/)

  const group = structSource('UiGroup', 'UiRow')
  assert.match(group, /@BuilderParam content: \(\) => void = this\.defaultContent/)
  assert.match(group, /\.borderRadius\(16\)/)
  assert.match(group, /palette\(this\.paletteId\)\.surface/)
  assert.match(group, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(group, /\.clip\(true\)/)
  assert.match(group, /\.id\(viewId\('ui_group', this\.viewId\)\)/)

  const row = structSource('UiRow', 'UiSheet')
  // 36×36 图标块 + 15/600 标题 + 12 muted 描述（最多两行）。
  assert.match(row, /@Prop controlId: string = ''/)
  assert.match(row, /@Prop first: boolean = true/)
  assert.match(row, /@Prop isEnabled: boolean = true/)
  assert.match(row, /onTap: \(\) => void = \(\) => \{\};/)
  assert.match(row, /@BuilderParam trailing: \(\) => void = this\.defaultTrailing/)
  assert.match(row, /\.width\(36\)/)
  assert.match(row, /\.height\(36\)/)
  assert.match(row, /\.borderRadius\(10\)/)
  assert.match(row, /SymbolGlyph\(\$r\('sys\.symbol\.' \+ this\.symbol\)\)/)
  assert.match(row, /Image\(\$rawfile\(this\.rawfile\)\)/)
  assert.match(row, /palette\(this\.paletteId\)\.accentSoft/)
  assert.match(row, /palette\(this\.paletteId\)\.accentText/)
  assert.match(row, /palette\(this\.paletteId\)\.textDisabled/)
  assert.match(row, /\.fontSize\(15\)/)
  assert.match(row, /\.fontWeight\(600\)/)
  assert.match(row, /\.fontSize\(12\)/)
  assert.match(row, /\.maxLines\(2\)/)
  assert.match(row, /palette\(this\.paletteId\)\.panel2/)
  assert.match(row, /\.constraintSize\(\{ minHeight: 56 \}\)/)
  assert.match(row, /\.padding\(\{ left: 14, right: 14, top: 12, bottom: 12 \}\)/)
  assert.match(row, /\.border\(\{ width: \{ top: this\.first \? 0 : 1 \}, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(row, /\.id\(this\.controlId\)/)
  assert.match(row, /\.onClick\(\(\) => \{[\s\S]{0,80}?this\.onTap\(\);/)
  assert.match(row, /Text\('›'\)/)
})

test('UiGroup exposes an opt-in glass variant without changing its geometry', () => {
  const group = structSource('UiGroup', 'UiRow')
  // 默认关：既有调用方不传参数时仍是实色 surface（向后兼容）。
  assert.match(group, /@Prop translucent: boolean = false/)
  // 分组容器/列表容器用更透的 panelGlass（#C4），输入卡/顶栏/dock 的 glass 保持不变。
  assert.match(group, /this\.translucent \? palette\(this\.paletteId\)\.panelGlass : palette\(this\.paletteId\)\.surface/)
  assert.doesNotMatch(group, /\.glass/, 'UiGroup must not fall back to the 85.5% chrome glass')
  // 真机 backgroundBlurStyle 是近不透明材料层，面板必须用 backdropBlur；未开启时半径为 0。
  assert.match(group, /backdropBlur\(this\.translucent \? PANEL_BLUR_RADIUS : 0\)/)
  assert.doesNotMatch(group, /\.backgroundBlurStyle\(/, 'the material layer would hide the translucent background')
  assert.doesNotMatch(group, /blurMode|findSkin|ThemeColorMode/, 'backdropBlur needs no colour mode')
  // 圆角 / 1px line / clip / 内部行不变。
  assert.match(group, /\.borderRadius\(16\)/)
  assert.match(group, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(group, /\.clip\(true\)/)
  assert.match(group, /this\.content\(\)/)
})

test('the frosted containers keep a single documented rollback surface', () => {
  // 回退开关是 UiGroup 里的集中注释清单：删掉调用处的 translucent: true 即恢复实色。
  const group = structSource('UiGroup', 'UiRow')
  assert.match(group, /磨砂回退开关/)
  assert.match(group, /更多页三组/)
  assert.match(group, /AppAboutPage/)
  assert.match(group, /SessionSearchPage|文件页文件列表/)
})

test('UiKit self-check gallery exercises every component for compilation', () => {
  const gallery = structSource('UiKitGallery')
  for (const name of ['UiPageHead', 'UiIconButton', 'UiSectionHead', 'UiChip', 'UiCard', 'UiStatCard',
    'UiPrimaryButton', 'UiPill', 'UiGroupHead', 'UiGroup', 'UiRow', 'UiSheet']) {
    assert.match(gallery, new RegExp(`\\b${name}\\(`), `${name} must be instantiated in the gallery`)
  }
  assert.match(gallery, /\.id\('ui_kit_gallery'\)/)
  // 页面重排阶段直接引用基础件；UiKitGallery 仍只在组件文件内做编译自检。
  const page = read('pages/Index.ets')
  assert.match(page, /from '\.\.\/components\/UiKit'/, 'Index.ets must import the base kit')
  for (const name of ['UiChip', 'UiIconButton', 'UiSectionHead', 'UiPageHead', 'UiPill', 'UiGroupHead',
    'UiGroup', 'UiRow']) {
    assert.match(page, new RegExp(`\\b${name}\\(`), `${name} must be wired into the session/home UI`)
  }
  assert.doesNotMatch(page, /UiKitGallery/, 'the self-check gallery stays out of the page')
})

test('the appearance work keeps zero new runtime dependencies', () => {
  for (const file of ['oh-package.json5', 'entry/oh-package.json5']) {
    const source = readFileSync(join(project, file), 'utf8')
    assert.match(source, /"dependencies":\s*\{\s*\}/, `${file} dependencies must stay empty`)
  }
})
