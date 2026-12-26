'use strict'

// 鸿蒙端 14 套皮肤的文字对比度守门测试。
// 直接加载真实的 Appearance.ets（擦除类型后执行），对每套皮肤 palette() 派生出的
// 文字令牌按 WCAG 2.1 相对亮度算对比度；soft/glass 这类 #AARRGGBB 先按真实底色合成。
// 阈值是「文字可读」的底线，不是设计目标：只守护下限，不限制皮肤把自己做得更清楚。

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next')
const root = join(project, 'entry/src/main/ets')
const read = name => readFileSync(join(root, name), 'utf8')

globalThis.$r = name => name
const loadAppearance = () => import('data:text/javascript,' + encodeURIComponent(
  stripTypeScriptTypes(read('services/Appearance.ets'))))

// —— WCAG 对比度工具（与 Appearance.ets 里的实现保持同一套公式）——

function parseColor(value) {
  const hex = String(value).replace('#', '')
  assert.match(hex, /^(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/, `unsupported color: ${value}`)
  const offset = hex.length === 8 ? 2 : 0
  return {
    alpha: hex.length === 8 ? parseInt(hex.slice(0, 2), 16) / 255 : 1,
    red: parseInt(hex.slice(offset, offset + 2), 16),
    green: parseInt(hex.slice(offset + 2, offset + 4), 16),
    blue: parseInt(hex.slice(offset + 4, offset + 6), 16),
  }
}

function byte(value) {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0').toUpperCase()
}

// fg 覆盖在 bg 上后的可见色；fg 允许 #AARRGGBB，bg 必须是不透明 #RRGGBB。
function composite(fg, bg) {
  const top = parseColor(fg)
  const under = parseColor(bg)
  if (under.alpha !== 1) throw new Error(`composite() needs an opaque background, got ${bg}`)
  return '#' + byte(top.red * top.alpha + under.red * (1 - top.alpha))
    + byte(top.green * top.alpha + under.green * (1 - top.alpha))
    + byte(top.blue * top.alpha + under.blue * (1 - top.alpha))
}

function linear(channel) {
  const value = channel / 255
  return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
}

function luminance(color) {
  const value = parseColor(color)
  if (value.alpha !== 1) throw new Error(`luminance() needs an opaque color, got ${color}`)
  return 0.2126 * linear(value.red) + 0.7152 * linear(value.green) + 0.0722 * linear(value.blue)
}

function contrast(a, b) {
  const first = luminance(a)
  const second = luminance(b)
  const light = Math.max(first, second)
  const dark = Math.min(first, second)
  return (light + 0.05) / (dark + 0.05)
}

// —— 契约：文字令牌 → 它实际会落在哪些底色上 → 最低对比度 ——
// 背景写法：
//   'surface'            不透明皮肤令牌；
//   'navGlass@canvas'    #AARRGGBB 叠在 canvas 上（底部 dock / 顶部胶囊）；
//   'successSoft@canvas' 12% 状态色叠在页面底色上（UiPill 状态胶囊、停止本轮按钮）；
//   'card'               卡片是 #E8 表面色，默认合成到 canvas。
// 除任务书列出的最低集外，这里补了代码里真实存在的配对：UiRow 按压态用 panel2 而描述
// 文字是 muted；UiChip 选中/未读 badge 是 accentText on accentSoft；UiPill 的
// success/warning 文字落在各自 soft 底上；GenUI callout 的 warning 文字落在 bg2 上。
// 四个语义色统一按「surface / bg2 / 自身 12% soft 底」检查，与派生时的收敛口径一致。
const RULES = [
  { token: 'ink', on: ['canvas', 'surface', 'bg2', 'panel2', 'card'], min: 4.5 },
  { token: 'muted', on: ['canvas', 'surface', 'bg2', 'panel2'], min: 4.5 },
  // 磨砂分组容器把实色 surface 换成 #DA<surface> 的 glass（输入卡/顶栏）或更透的 #C4 panelGlass
  // （分组容器/列表容器）；页面底色上最坏按 canvas 合成量。
  { token: 'ink', on: ['glass@canvas'], min: 4.5 },
  { token: 'muted', on: ['glass@canvas'], min: 4.5 },
  { token: 'ink', on: ['panelGlass@canvas'], min: 4.5 },
  { token: 'muted', on: ['panelGlass@canvas'], min: 4.5 },
  { token: 'onAccent', on: ['accent'], min: 4.5 },
  { token: 'accentText', on: ['canvas', 'surface', 'accentSoft@canvas'], min: 4.5 },
  { token: 'navInk', on: ['navGlass@canvas'], min: 4.5 },
  { token: 'navAccent', on: ['navGlass@canvas'], min: 4.5 },
  { token: 'success', on: ['surface', 'bg2', 'successSoft@canvas', 'successSoft@surface'], min: 4.5 },
  { token: 'warning', on: ['surface', 'bg2', 'warningSoft@canvas', 'warningSoft@surface'], min: 4.5 },
  { token: 'error', on: ['surface', 'bg2', 'errorSoft@canvas', 'errorSoft@surface'], min: 4.5 },
  { token: 'info', on: ['surface', 'bg2', 'infoSoft@canvas', 'infoSoft@surface'], min: 4.5 },
  { token: 'textDisabled', on: ['surface'], min: 2.0 },
]

function resolveBackground(palette, name) {
  const [token, under] = name.split('@')
  const color = String(palette[token])
  if (under) return composite(color, String(palette[under]))
  // #AARRGGBB 的 card/glass 都叠在页面 canvas 上，先合成再量。
  return color.length === 9 ? composite(color, palette.canvas) : color
}

function measure(palette) {
  const rows = []
  for (const rule of RULES) {
    const fg = String(palette[rule.token])
    for (const name of rule.on) {
      const bg = resolveBackground(palette, name)
      rows.push({ token: rule.token, background: name, fg, bg, min: rule.min, ratio: contrast(fg, bg) })
    }
  }
  return rows
}

function tableFor(skinId, rows) {
  const header = `  ${'token'.padEnd(13)} ${'on'.padEnd(20)} ${'foreground'.padEnd(11)} ${'background'.padEnd(11)} ratio`
  return [`skin ${skinId}:`, header]
    .concat(rows.map(row => '  ' + row.token.padEnd(13) + ' ' + row.background.padEnd(20) + ' '
      + row.fg.padEnd(11) + ' ' + row.bg.padEnd(11) + ' ' + row.ratio.toFixed(2)
      + (row.ratio < row.min ? `  < ${row.min.toFixed(2)}` : '')))
    .join('\n')
}

function assertLegible(skinId, rows) {
  const failures = rows.filter(row => row.ratio < row.min)
  if (failures.length === 0) return
  const details = failures.map(row => `${skinId}/${row.token} on ${row.background}: `
    + `${row.fg} on ${row.bg} = ${row.ratio.toFixed(2)} (needs >= ${row.min.toFixed(2)})`)
  assert.fail(`${skinId}: ${failures.length}/${rows.length} contrast checks failed\n\n`
    + tableFor(skinId, rows) + '\n\n' + details.join('\n'))
}

test('contrast helpers follow WCAG and composite #AARRGGBB before measuring', () => {
  assert.equal(contrast('#000000', '#FFFFFF').toFixed(2), '21.00')
  assert.equal(contrast('#FFFFFF', '#000000').toFixed(2), '21.00')
  // #80000000 是 128/255 ≈ 50.2% 的黑，覆盖白底得到 #7F7F7F，对白底约 4.0。
  const halfBlack = composite('#80000000', '#FFFFFF')
  assert.equal(halfBlack, '#7F7F7F')
  assert.ok(Math.abs(contrast(halfBlack, '#FFFFFF') - 4.0) < 0.05)
  // 6 位色覆盖在任意底色上不改变自己。
  assert.equal(composite('#123456', '#ABCDEF'), '#123456')
  assert.ok(contrast('#FFFFFF', '#000000') > contrast('#FFFFFF', '#FFFFFF'))
})

test('every skin keeps its text tokens above the WCAG readability floor', async t => {
  const appearance = await loadAppearance()
  assert.ok(appearance.SKINS.length >= 14, 'the shipped skin set must load fully')
  for (const skin of appearance.SKINS) {
    await t.test(skin.id, () => {
      const rows = measure(appearance.palette(skin.id))
      assertLegible(skin.id, rows)
    })
  }
})

test('both native menus pair the live skin text with an opaque menu surface', () => {
  const page = read('pages/Index.ets')
  const options = page.match(/private menuOptions\(\): MenuOptions \{[\s\S]*?\n  \}/)?.[0]
  assert.ok(options)
  assert.match(options, /backgroundColor: palette\(this\.paletteId\)\.surface/)
  assert.match(options, /backgroundBlurStyle: BlurStyle\.NONE/)
  for (const name of ['workspaceMenu', 'sessionActionsMenu']) {
    assert.ok(page.includes('.bindMenu(this.' + name + ', this.menuOptions())'), name)
    const builder = page.split('private ' + name + '() {')[1].split('\n  }')[0]
    assert.match(builder, /Menu\(\) \{[\s\S]*\}\.fontColor\(palette\(this\.paletteId\)\.ink\)/, name)
  }
})

test('search and schedule selects keep normal and selected options legible after switching skins', async () => {
  for (const file of ['components/SessionSearchPage.ets', 'components/ScheduleEditor.ets']) {
    assert.match(read(file), /Select\([^\n]*\)\s*\.attributeModifier\(new SkinSelectStyle\(this\.paletteId\)\)/, file)
  }
  const source = read('components/UiKit.ets').match(/class SkinSelectStyle\b[\s\S]*?\n\}/)?.[0]
  assert.ok(source)
  const { palette, SKINS } = await loadAppearance()
  const Style = Function('palette', 'BlurStyle', 'return ' + stripTypeScriptTypes(source))(palette, { NONE: 0 })
  for (const { id } of SKINS) {
    const values = {}
    const select = new Proxy({}, { get: (_, method) => value => { values[method] = value; return select } })
    new Style(id).applyNormalAttribute(select)
    const colors = palette(id)
    assert.deepEqual(values, {
      fontColor: colors.ink, backgroundColor: colors.surface,
      menuBackgroundColor: colors.surface, menuBackgroundBlurStyle: 0,
      optionFontColor: colors.ink, optionBgColor: colors.surface,
      selectedOptionFontColor: colors.onAccent, selectedOptionBgColor: colors.accent,
    }, id)
    assert.ok(contrast(values.optionFontColor, values.optionBgColor) >= 4.5, id)
    assert.ok(contrast(values.selectedOptionFontColor, values.selectedOptionBgColor) >= 4.5, id)
  }
})

test('panel glass stays legible over the darkest wallpaper pixel', async () => {
  const appearance = await loadAppearance()
  // 立绘按 ARTWORK_OPACITY.panel.wallpaper 叠在水洗渐变（wash/paper）上；取纯黑像素作为最坏背景，
  // 再覆盖 #C4 的 panelGlass = 76.9% surface，就是磨砂分组/列表容器实际能遇到的最暗底。
  // muted 已向 ink 混 MUTED_INK_MIX（5%）再收敛；0.55 是该组合下仍 ≥4.5 的最大一档。
  const wallpaper = appearance.ARTWORK_OPACITY.panel.wallpaper
  assert.equal(wallpaper, 0.55, 'panel wallpaper opacity is tuned to the contrast floor')
  assert.equal(appearance.MUTED_INK_MIX, 0.05)
  const artAlpha = '#' + Math.round(wallpaper * 255).toString(16).padStart(2, '0').toUpperCase() + '000000'
  let minInk = Infinity
  let minMuted = Infinity
  for (const skin of appearance.SKINS) {
    const finish = appearance.skinFinish(skin.id)
    assert.ok(finish, `${skin.id} must have a skin finish`)
    const value = appearance.palette(skin.id)
    assert.match(String(value.panelGlass), /^#C4[0-9A-Fa-f]{6}$/, 'panelGlass is the 76.9% surface layer')
    for (const under of [finish.wash, finish.paper]) {
      const bg = composite(value.panelGlass, composite(artAlpha, under))
      minInk = Math.min(minInk, contrast(String(value.ink), bg))
      minMuted = Math.min(minMuted, contrast(String(value.muted), bg))
    }
  }
  assert.ok(minInk >= 4.5, `ink over frosted artwork must stay >= 4.5, got ${minInk.toFixed(2)}`)
  assert.ok(minMuted >= 4.5, `muted over frosted artwork must stay >= 4.5, got ${minMuted.toFixed(2)}`)
})
