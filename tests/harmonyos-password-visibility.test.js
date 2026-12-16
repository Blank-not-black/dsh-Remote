'use strict'

// 回归：首次连接页「访问令牌」的可见性按钮。
// 系统 TextInput 自带的 ohos_show_password / ohos_hide_password 是固定 #000000 的 SVG，
// resources/dark 下没有变体；深色皮肤的输入框底 bg2=#12171D 时黑图标只有 1.17:1，实测几乎不可见。
// 契约：默认仍用 InputType.Password 遮住令牌；可见性按钮改用系统 SymbolGlyph eye/eye_slash +
// 主题 muted 上色，点击/读屏可切换，且不像系统图标那样写死颜色。这里同时守住令牌不落日志、不持久化。

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next')
const root = join(project, 'entry/src/main/ets')
const read = name => readFileSync(join(root, name), 'utf8').replace(/\r\n?/g, '\n')

const page = read('pages/Index.ets')

// Appearance.ets 只在 palette('') 回退时才访问 $r；给 Node 一个最小桩即可加载真实源码。
globalThis.$r = name => name
const loadAppearance = () => import('data:text/javascript,' + encodeURIComponent(
  stripTypeScriptTypes(read('services/Appearance.ets'))))

function setupFieldSource() {
  const start = page.indexOf('  private setupField(')
  const end = page.indexOf('  // 已保存主机', start)
  assert.ok(start >= 0 && end > start, 'Index.ets must keep the shared setupField builder')
  return page.slice(start, end)
}

function sourceBetween(startMarker, endMarker, label) {
  const start = page.indexOf(startMarker)
  const end = page.indexOf(endMarker, start + startMarker.length)
  assert.ok(start >= 0 && end > start, `Index.ets must keep ${label}`)
  return page.slice(start, end)
}

function resetConnectionSource() {
  return sourceBetween('  private resetConnection(): void {', '\n  private ', 'resetConnection()')
}

// —— WCAG 对比度（与 tests/harmonyos-contrast.test.js 同一公式）——

function parseColor(value) {
  const hex = String(value).replace('#', '')
  const offset = hex.length === 8 ? 2 : 0
  return {
    red: parseInt(hex.slice(offset, offset + 2), 16),
    green: parseInt(hex.slice(offset + 2, offset + 4), 16),
    blue: parseInt(hex.slice(offset + 4, offset + 6), 16),
  }
}

function linear(channel) {
  const value = channel / 255
  return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
}

function luminance(color) {
  const value = parseColor(color)
  return 0.2126 * linear(value.red) + 0.7152 * linear(value.green) + 0.0722 * linear(value.blue)
}

function contrast(a, b) {
  const first = luminance(a)
  const second = luminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

test('password reveal uses a theme-tinted symbol instead of the fixed black system icon', () => {
  const field = setupFieldSource()
  // 系统眼睛必须关掉，否则深色皮肤里仍会叠一个黑色图标。
  assert.match(field, /\.showPasswordIcon\(false\)/, 'the system password icon must be disabled')
  assert.doesNotMatch(field, /\.showPasswordIcon\(true\)/, 'the fixed-color system icon must not come back')
  // 自绘按钮用系统 SymbolGlyph，颜色来自当前皮肤令牌，随明暗与皮肤变化。
  assert.match(field, /\$r\('sys\.symbol\.eye'\)/, 'masked state must use the eye symbol')
  assert.match(field, /\$r\('sys\.symbol\.eye_slash'\)/, 'revealed state must use the eye-slash symbol')
  assert.match(field, /\.fontColor\(\[palette\(this\.paletteId\)\.muted\]\)/,
    'the eye must be tinted with the palette muted token, not a hard-coded color')
  assert.doesNotMatch(field, /#[0-9A-Fa-f]{3,8}\b/, 'the field must not hard-code colors')
  assert.doesNotMatch(field, /Color\.(?:Black|White)\b/, 'the field must not hard-code black/white')
})

test('the token stays masked by default and is revealed only after an explicit toggle', () => {
  const field = setupFieldSource()
  assert.match(page, /@State private revealedField: string = '';/, 'reveal state must start hidden')
  assert.match(field, /secret && this\.revealedField !== focusKey\s*\?\s*InputType\.Password\s*:\s*InputType\.Normal/,
    'masking must be the default; Normal is only used for the explicitly revealed field')
  assert.match(page, /setupField\('访问令牌', 'gateway_token',[\s\S]{0,160}?true,\s*true,/,
    'the manual-connection token must still opt into the reveal control')
  // 断开/重连后连接页会重新出现，收回显示状态，避免下次输入的新令牌默认以明文出现。
  assert.match(resetConnectionSource(), /this\.revealedField = '';/,
    'resetConnection must clear the reveal state so the token is masked again')
})

test('leaving the form or switching the token target re-masks the secret', () => {
  // 连接页每次重新出现都从遮盖态开始：离开去「关于/配对复核/连接状态」再回来不能还是明文。
  const setup = sourceBetween('  private setup() {', '\n  // 配对复核（v8）', 'setup()')
  assert.match(setup, /\.onAppear\(\(\) => \{ this\.revealedField = ''; \}\)/,
    'the connection form must re-mask whenever it appears again')
  // 切后台/离开页面也要立即收回。
  const hidden = sourceBetween('  onPageHide(): void {', '\n  onBackPress', 'onPageHide()')
  assert.match(hidden, /this\.revealedField = '';/, 'onPageHide must re-mask the token')
  // 同一表单里换到另一台主机的凭据目标时，旧主机的明文状态不能带过去。
  for (const [start, end, label] of [
    ['  private requestSavedCredential(host: HostProfile): void {', '  private savedHostGroups', 'requestSavedCredential()'],
    ['  private fillLanAddress(): void {', '  private async pairLanHost', 'fillLanAddress()'],
    ['  private async confirmPairing(): Promise<void> {', '  private cancelPairing', 'confirmPairing()'],
    ['  private async removeHost(', '  private clearHistoryCache', 'removeHost()'],
  ]) {
    assert.match(sourceBetween(start, end, label), /this\.revealedField = '';/,
      `${label} must re-mask before switching or clearing the credential target`)
  }
})

test('the reveal control is labelled for accessibility in both states', () => {
  const field = setupFieldSource()
  assert.match(field, /accessibilityText\([^\n]*'隐藏'[^\n]*'显示'[^\n]*label\)/,
    'the toggle must announce hide/show plus the field label')
  assert.match(field, /\.onClick\(\(\) => \{[\s\S]{0,200}this\.revealedField =/,
    'the toggle must flip the reveal state on click')
  assert.match(field, /getFocusController\(\)\.requestFocus\(controlId\)/,
    'tapping the toggle must return focus to the input so the keyboard stays usable')
})

test('the reveal state never reaches logs or persistence', () => {
  assert.doesNotMatch(page, /console\.[a-z]+\([^\n]*revealedField/)
  assert.doesNotMatch(page, /(?:hilog|preferences|store)[^\n]*revealedField/)
})

test('the muted eye stays legible on the input background in every skin', async () => {
  const appearance = await loadAppearance()
  const palette = appearance.palette('default')
  // 现场实测的深色输入框底色；黑色系统眼睛在此只有 1.17:1，低于图形控件 3:1 底线。
  assert.equal(palette.bg2, '#12171D')
  assert.ok(contrast('#000000', palette.bg2) < 3,
    'the old black icon must be recorded as failing on the dark input background')
  let worst = { skin: '', ratio: Infinity }
  for (const skin of appearance.SKINS) {
    const value = appearance.palette(skin.id)
    const ratio = contrast(String(value.muted), String(value.bg2))
    if (ratio < worst.ratio) worst = { skin: skin.id, ratio }
  }
  // muted 对 bg2 在全部皮肤里都有足够余量（最低约 4.82），比图形控件 3:1 更严。
  assert.ok(worst.ratio >= 4.5,
    `muted must stay >= 4.5 on bg2; worst is ${worst.skin} at ${worst.ratio.toFixed(2)}`)
})
