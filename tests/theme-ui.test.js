'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g, '')
const css = read('public/theme-vars.css')

test('plugin pages mount before the skin picker and pass the companion only on preview', () => {
  const companion = {id:'harbor', name:'晴港', revision:1, version:3}
  for (const desktop of [false, true]) {
    const source = read(desktop ? 'public/desktop/desktop.js' : 'public/app.js')
    const entry = desktop ? 'openDesktopPlugins' : 'openPluginPage'
    const start = source.indexOf('function ' + entry + '(')
    const end = source.indexOf('\n}', start) + 2
    let config
    const context = vm.createContext({
      window:{DshExtensions:{mount(value) { config = value }}},
      $:() => ({}), CAP:null, clientIdHeaders:() => ({}),
      captureConnection:() => ({token:'test-only', valid:() => true}),
    })
    vm.runInContext(source.slice(start,end), context)
    context[entry]('pages')
    const previews = []
    if (desktop) {
      context.window.DSHTheme = {openPicker:options => previews.push(options.companion)}
      Object.assign(context,{THEME_META:{}, I18N:{lang:'zh'}, themeGet:() => 'light', themeSet() {}})
    } else context.openThemePanel = skin => previews.push(skin)
    config.previewSkin(companion)
    assert.deepEqual(previews, [companion])
  }
})

test('native startup applies the saved theme immediately without forcing style resolution during parsing', () => {
  const frames = [], tasks = [], reads = []
  const meta = { setAttribute(name, value) { this[name] = value } }, attrs = {}
  const document = {
    readyState: 'loading',
    documentElement: { setAttribute(name, value) { attrs[name] = value } },
    querySelector() { return meta }
  }
  const window = { Capacitor: { isNativePlatform: () => true }, matchMedia: () => ({}), dispatchEvent() {} }
  window.parent = window
  const context = {
    window, document, CustomEvent: class {}, localStorage: { getItem: () => 'dark', setItem() {} },
    requestAnimationFrame: fn => frames.push(fn), setTimeout: fn => tasks.push(fn),
    getComputedStyle() {
      reads.push(attrs['data-theme'])
      return { getPropertyValue: () => attrs['data-theme'] === 'dark' ? '#111' : '#eee' }
    }
  }
  vm.runInNewContext(read('public/theme.js'), context)
  assert.equal(attrs['data-theme'], 'dark')
  assert.deepEqual(reads, [])
  frames.shift()()
  assert.deepEqual(reads, [])
  document.readyState = 'interactive'
  window.DSHTheme.set('light')
  assert.equal(meta.content, '#eee')
  tasks.shift()()
  assert.deepEqual(reads, ['light','light'])
  assert.equal(meta.content, '#eee')
})

test('fresh, invalid and unavailable theme storage default to fish before paint and after initialization', () => {
  const pages = ['public/index.html', 'public/admin.html', 'public/plugin.html', 'public/desktop/desktop.html']
  const valid = ['default', 'dark', 'light', 'neutral', 'mono', 'fish', 'penguin', 'penguin-night', 'bocchi', 'nijika', 'ryo', 'kita', 'penguin-logistics', 'miku']
  for (const saved of [null, 'obsolete', 'denied', ...valid]) {
    for (const light of [false, true]) {
      const expected = valid.includes(saved) ? saved : 'fish'
      let applied, writes = 0, selected
      const localStorage = {
        getItem() { if (saved === 'denied') throw Error('denied'); return selected ?? saved },
        setItem(key, value) { writes++; selected = value },
      }
      const document = {
        documentElement: { setAttribute(key, value) { assert.equal(key, 'data-theme'); applied = value } },
        querySelector() { return null },
      }
      const window = { matchMedia: () => ({ matches: light }), dispatchEvent() {} }
      window.parent = window
      const context = { window, document, localStorage, CustomEvent: class {},
        getComputedStyle: () => ({ getPropertyValue: () => '' }) }
      for (const page of pages) {
        const script = [...read(page).matchAll(/<script>([\s\S]*?)<\/script>/g)].find(match => match[1].includes('dshTheme'))[1]
        vm.runInNewContext(script, context)
        assert.equal(applied, expected, `${page}: ${saved}, light=${light}`)
      }
      vm.runInNewContext(read('public/theme.js'), context)
      assert.equal(applied, expected); assert.equal(window.DSHTheme.get(), expected)
      assert.equal(writes, 0, 'initialization preserves the stored preference')
      // Desktop has its own theme adapter, which must not remove the first-frame theme.
      const source = read('public/desktop/desktop.js')
      const begin = source.indexOf('const THEME_META ='), end = source.indexOf('/* ---------------- 状态', begin)
      vm.runInNewContext(source.slice(begin, end), { document, LS: { get: () => saved, set() {} },
        $: () => null, t: key => key })
      assert.equal(applied, expected, `desktop adapter: ${saved}`)
      window.DSHTheme.set('mono')
      assert.equal(applied, 'mono'); assert.equal(writes, 1)
    }
  }
})

function themeBlock(id) {
  const marker = `html[data-theme="${id}"] {`
  const start = css.lastIndexOf(marker)
  assert.notEqual(start, -1, `missing ${id} theme`)
  const open = css.indexOf('{', start)
  let depth = 1
  let index = open + 1
  for (; depth && index < css.length; index += 1) {
    if (css[index] === '{') depth += 1
    else if (css[index] === '}') depth -= 1
  }
  return css.slice(open + 1, index - 1)
}

function cssValue(block, name) {
  const match = block.match(new RegExp(`${name}:\\s*([^;]+);`))
  assert.ok(match, `${name} missing`)
  return match[1].trim()
}

function luminance(hex) {
  const channels = hex.match(/[0-9a-f]{2}/ig).map(value => parseInt(value, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}

function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (values[0] + 0.05) / (values[1] + 0.05)
}

test('竖屏主机切换条用皮肤的柔和选中色，普通标签和紧凑菜单一致', () => {
  const hub = read('public/device-hub.css')
  const portrait = hub.match(/@media\s*\(orientation:\s*portrait\)\s*\{([\s\S]*?)\n\}/)?.[1]
  assert.ok(portrait)
  for (const selector of ['.hub-tab[aria-pressed=true]', '.hub-menu:not(:has(option:first-child:checked))', '.hub-count']) {
    const rule = portrait.split('}').find(block => block.split('{')[0].includes(selector))
    assert.ok(rule, selector)
    assert.equal(cssValue(rule, 'color'), 'var(--dsr-accent-strong)')
    assert.equal(cssValue(rule, 'background'), 'var(--dsr-accent-soft)')
  }
})

test('企鹅物流使用无占位的背景立绘、货运线描图标和夜间配色', () => {
  const id = 'penguin-logistics'
  const theme = read('public/theme.js')
  assert.match(theme, /id: 'arknights', zh: '明日方舟', en: 'Arknights', themes: \['penguin-logistics'\]/)
  assert.match(theme, /'penguin-logistics': 'penguin-logistics\/standing\.png'/)
  const skin = read('public/skins/penguin-logistics/skin.css')
  for (const file of ['standing.png', 'mark.svg', 'radio.svg', 'cargo.svg', 'console.svg']) {
    assert.ok(skin.includes(`url("${file}")`), file)
    assert.ok(fs.existsSync(path.join(ROOT, 'public/skins/penguin-logistics', file)), file)
  }
  assert.match(skin, /body:is\(.*\)::before \{[\s\S]*?position: fixed;[\s\S]*?pointer-events: none;/)
  for (const entry of ['index', 'admin', 'plugin', 'desktop/desktop']) {
    const html = read(`public/${entry}.html`)
    assert.ok(html.includes(`skins/${id}/skin.css`), entry)
    if (entry === 'plugin') continue
    assert.ok(html.includes(`theme.${id}': '企鹅物流'`), entry)
    assert.ok(html.includes(`theme.${id}': 'Penguin Logistics'`), entry)
  }
  const block = themeBlock(id)
  for (const surface of ['--dsr-bg', '--dsr-panel', '--dsr-panel-2']) {
    const background = cssValue(block, surface)
    assert.ok(contrast(cssValue(block, '--dsr-text'), background) >= 7)
    assert.ok(contrast(cssValue(block, '--dsr-muted'), background) >= 4.5)
  }
  assert.ok(contrast(cssValue(block, '--dsr-on-accent'), cssValue(block, '--dsr-accent')) >= 4.5)
  assert.ok(contrast(cssValue(block, '--dsr-nav-muted'), cssValue(block, '--dsr-nav-bg')) >= 4.5)
  assert.match(block, /color-scheme: dark/)
})

test('黑曜白主题贯穿主题存储、首帧脚本和所有客户端入口', () => {
  const themeJs = read('public/theme.js')
  assert.match(themeJs, /\['default', 'dark', 'light', 'neutral', 'mono', 'fish', 'penguin', 'penguin-night', 'bocchi', 'nijika', 'ryo', 'kita', 'penguin-logistics', 'miku'\]/)
  for (const relative of [
    'public/index.html',
    'public/admin.html',
    'public/plugin.html',
    'public/desktop/desktop.html'
  ]) assert.match(read(relative), /t!==['"]mono['"]/, relative)
  for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
    assert.match(read(relative), /id: 'mono', sw: \['#050505', '#333333', '#F5F5F5'\]/, relative)
  }
  assert.match(read('public/index.html'), /'theme\.mono': '黑曜白'/)
  assert.match(read('public/index.html'), /'theme\.mono': 'Monochrome'/)
  assert.match(read('public/admin.html'), /'theme\.mono': '黑曜白'/)
  assert.match(read('public/desktop/desktop.html'), /'ds\.theme\.mono': '黑曜白'/)
})

test('黑曜白保持纯灰阶并满足正文与弱化文字对比度', () => {
  const mono = themeBlock('mono')
  const bg = cssValue(mono, '--dsr-bg')
  const text = cssValue(mono, '--dsr-text')
  const muted = cssValue(mono, '--dsr-muted')
  const accent = cssValue(mono, '--dsr-accent')
  const onAccent = cssValue(mono, '--dsr-on-accent')
  assert.ok(contrast(text, bg) >= 7, 'primary text should meet enhanced contrast')
  assert.ok(contrast(muted, bg) >= 4.5, 'muted text should meet normal text contrast')
  assert.ok(contrast(onAccent, accent) >= 7, 'accent button should meet enhanced contrast')
  for (const value of mono.match(/#[0-9A-Fa-f]{6}/g) || []) {
    const [, r, g, b] = value.match(/#(..)(..)(..)/)
    assert.equal(r.toLowerCase(), g.toLowerCase(), `${value} is not grayscale`)
    assert.equal(g.toLowerCase(), b.toLowerCase(), `${value} is not grayscale`)
  }
  assert.match(css, /html\[data-theme="mono"\] body[\s\S]{0,220}radial-gradient/)
})

test('蓝色大肥鱼主题贯穿主题存储、首帧脚本、客户端入口与皮肤样式表', () => {
  const themeJs = read('public/theme.js')
  assert.match(themeJs, /\['default', 'dark', 'light', 'neutral', 'mono', 'fish', 'penguin', 'penguin-night', 'bocchi', 'nijika', 'ryo', 'kita', 'penguin-logistics', 'miku'\]/)
  for (const relative of [
    'public/index.html',
    'public/admin.html',
    'public/plugin.html',
    'public/desktop/desktop.html'
  ]) assert.match(read(relative), /t!==['"]fish['"]/, relative)
  for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
    assert.match(read(relative), /id: 'fish', sw: \['#EAF6FF', '#FFFFFF', '#2F52D0'\]/, relative)
  }
  for (const relative of ['public/index.html', 'public/admin.html']) {
    assert.match(read(relative), /'theme\.fish': '蓝色大肥鱼'/, relative)
    assert.match(read(relative), /'theme\.fish': 'Blue Fat Fish'/, relative)
  }
  const desktopHtml = read('public/desktop/desktop.html')
  assert.match(desktopHtml, /'ds\.theme\.fish': '蓝色大肥鱼'/)
  assert.match(desktopHtml, /'ds\.theme\.fish': 'Blue Fat Fish'/)
  assert.match(desktopHtml, /'ds\.themeDesc': '默认深空 \/ 落日 \/ 易北爱乐厅 \/ 草原孤塔 \/ 黑曜白 \/ 蓝色大肥鱼 \/ 企鹅女管·白昼 \/ 企鹅女管·极夜 \/ 波奇酱 \/ 伊地知虹夏 \/ 山田凉 \/ 喜多郁代 \/ 企鹅物流 \/ 初音未来'/)
  assert.match(desktopHtml, /'ds\.themeDesc': 'Deep Space \/ Sunset \/ Elbphilharmonie \/ Prairie Tower \/ Monochrome \/ Blue Fat Fish \/ Penguin Admin Day \/ Penguin Admin Night \/ Bocchi \/ Nijika \/ Ryo \/ Kita \/ Penguin Logistics \/ Hatsune Miku'/)
  assert.match(read('scripts/sync-plugin.mjs'), /'skins'/)
  assert.match(read('public/index.html'), /href="skins\/blue-fish\/skin\.css"/)
  assert.match(read('public/plugin.html'), /href="skins\/blue-fish\/skin\.css"/)
  assert.match(read('public/admin.html'), /href="\.\.\/skins\/blue-fish\/skin\.css"/)
  assert.match(desktopHtml, /href="\.\.\/skins\/blue-fish\/skin\.css"/)
  assert.match(read('public/plugin.html'), /html\[data-theme="fish"\]/)
  const skin = read('public/skins/blue-fish/skin.css')
  assert.match(skin, /html\[data-theme="fish"\]/, 'skin.css should be scoped to the fish theme')
  assert.match(skin.slice(0, 240), /fish|大肥鱼/, 'skin.css header or first selector should name the fish skin')
  // 角色素材: 立绘/头像/背景瓦片必须随皮肤包一起存在, 且 skin.css 真正引用它们
  for (const asset of ['icon.png', 'icon-star.png', 'icon-wink.png', 'icon-sleep.png', 'icon-smile.png', 'icon-blush.png', 'face.png', 'mascot.png', 'pattern.png']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'blue-fish', asset)), asset)
    assert.match(skin, new RegExp(`url\\("${asset}"\\)`), asset)
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'blue-fish', 'preview.html')))
})

test('蓝色大肥鱼保持亮色底上的正文与弱化文字对比度', () => {
  const fish = themeBlock('fish')
  const bg = cssValue(fish, '--dsr-bg')
  const text = cssValue(fish, '--dsr-text')
  const muted = cssValue(fish, '--dsr-muted')
  const accent = cssValue(fish, '--dsr-accent')
  const onAccent = cssValue(fish, '--dsr-on-accent')
  assert.ok(contrast(text, bg) >= 7, 'primary text should meet enhanced contrast')
  assert.ok(contrast(muted, bg) >= 4.5, 'muted text should meet normal text contrast')
  assert.ok(contrast(onAccent, accent) >= 4.5, 'accent button should meet normal text contrast')
})

test('落日、易北爱乐厅和草原孤塔采用优化后的表面与文字层级', () => {
  const base = themeBlock('default')
  const dark = themeBlock('dark')
  const light = themeBlock('light')
  const neutral = themeBlock('neutral')
  assert.equal(cssValue(base, '--dsr-bg'), '#0D1117')
  assert.equal(cssValue(base, '--dsr-panel'), '#161B22')
  assert.equal(cssValue(base, '--dsr-accent'), '#58A6FF')
  assert.equal(cssValue(base, '--dsr-accent-2'), '#A5D6FF')
  assert.equal(cssValue(dark, '--dsr-bg'), '#161316')
  assert.equal(cssValue(dark, '--dsr-muted'), '#D2BEB0')
  assert.equal(cssValue(light, '--dsr-bg'), '#F5F7F8')
  assert.equal(cssValue(light, '--dsr-muted'), '#52616A')
  assert.equal(cssValue(light, '--dsr-nav-bg'), 'rgba(255, 255, 255, .96)')
  assert.equal(cssValue(neutral, '--dsr-bg'), '#EEF1E8')
  assert.equal(cssValue(neutral, '--dsr-accent'), '#47643C')
  assert.equal(cssValue(neutral, '--dsr-nav-bg'), 'rgba(250, 251, 246, .96)')
  for (const block of [base, dark, light, neutral]) {
    assert.ok(contrast(cssValue(block, '--dsr-text'), cssValue(block, '--dsr-bg')) >= 7)
    assert.ok(contrast(cssValue(block, '--dsr-muted'), cssValue(block, '--dsr-bg')) >= 4.5)
    assert.ok(contrast(cssValue(block, '--dsr-on-accent'), cssValue(block, '--dsr-accent')) >= 4.5)
  }
  assert.match(read('public/theme-picker.css'), /\.dsr-theme-grid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(read('public/theme.js'), /setAttribute\('aria-pressed', String\(selected\)\)/)
  for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
    assert.match(read(relative), /window\.DSHTheme\.openPicker\(/, relative)
  }
  for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
    const source = read(relative)
    assert.match(source, /id: 'default', sw: \['#0D1117', '#21262D', '#58A6FF'\]/, relative)
    assert.match(source, /id: 'light', sw: \['#F5F7F8', '#FFFFFF', '#176B87'\]/, relative)
    assert.match(source, /id: 'neutral', sw: \['#EEF1E8', '#FAFBF6', '#47643C'\]/, relative)
  }
})

test('底部导航统一主题色，主页球保持双主色且设置齿轮内外同心', () => {
  const styles = read('public/styles.css')
  const desktopStyles = read('public/desktop/desktop.css')
  const mobileHtml = read('public/index.html')
  const desktopHtml = read('public/desktop/desktop.html')
  assert.doesNotMatch(styles, /\.nav-btn:nth-of-type\([^)]*\)\s*\{\s*--nav-tint/)
  assert.match(styles, /\.nav-btn:not\(\.nav-home\) \.nav-ico \{ color: var\(--dsr-nav-muted\)/)
  assert.match(styles, /\.nav-btn\.active:not\(\.nav-home\) \.nav-ico \{ color: var\(--dsr-nav-active\)/)
  assert.match(styles, /\.nav-home\.active \.nav-home-orb \{ background: linear-gradient\(145deg, var\(--dsr-accent-2\), var\(--dsr-accent\) 64%\)/)
  assert.doesNotMatch(styles, /\.nav-home\.active \.nav-home-orb[^}]+var\(--dsr-info\)/)
  for (const html of [mobileHtml, desktopHtml]) {
    assert.match(html, /class="settings-gear"[\s\S]{0,200}M12\.22 2h-\.44/)
    assert.match(html, /class="settings-gear"[\s\S]{0,1200}<circle cx="12" cy="12" r="3"/)
  }
  assert.doesNotMatch(styles, /view-settings[^}]+transform: translate/)
  assert.doesNotMatch(desktopStyles, /view-settings[^}]+transform: translate/)
})

test('企鹅女管（白昼/极夜）主题贯穿主题存储、首帧脚本、客户端入口与皮肤样式表', () => {
  const themeJs = read('public/theme.js')
  assert.match(themeJs, /\['default', 'dark', 'light', 'neutral', 'mono', 'fish', 'penguin', 'penguin-night', 'bocchi', 'nijika', 'ryo', 'kita', 'penguin-logistics', 'miku'\]/)
  for (const relative of [
    'public/index.html',
    'public/admin.html',
    'public/plugin.html',
    'public/desktop/desktop.html'
  ]) {
    assert.match(read(relative), /t!==['"]penguin['"]/, relative)
    assert.match(read(relative), /t!==['"]penguin-night['"]/, relative)
  }
  for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
    assert.match(read(relative), /id: 'penguin', sw: \['#EDF3FA', '#FFFFFF', '#2B6CB0'\]/, relative)
    assert.match(read(relative), /id: 'penguin-night', sw: \['#10151B', '#1A222C', '#F2C230'\]/, relative)
  }
  for (const relative of ['public/index.html', 'public/admin.html']) {
    assert.match(read(relative), /'theme\.penguin': '企鹅女管·白昼'/, relative)
    assert.match(read(relative), /'theme\.penguin-night': '企鹅女管·极夜'/, relative)
    assert.match(read(relative), /'theme\.penguin': 'Penguin Admin Day'/, relative)
  }
  const desktopHtml = read('public/desktop/desktop.html')
  assert.match(desktopHtml, /'ds\.theme\.penguin': '企鹅女管·白昼'/)
  assert.match(desktopHtml, /'ds\.theme\.penguin-night': '企鹅女管·极夜'/)
  assert.match(desktopHtml, /'ds\.theme\.penguin': 'Penguin Admin Day'/)
  assert.match(desktopHtml, /'ds\.themeDesc': '默认深空 \/ 落日 \/ 易北爱乐厅 \/ 草原孤塔 \/ 黑曜白 \/ 蓝色大肥鱼 \/ 企鹅女管·白昼 \/ 企鹅女管·极夜 \/ 波奇酱 \/ 伊地知虹夏 \/ 山田凉 \/ 喜多郁代 \/ 企鹅物流 \/ 初音未来'/)
  assert.match(read('public/index.html'), /href="skins\/penguin\/skin\.css"/)
  assert.match(read('public/plugin.html'), /href="skins\/penguin\/skin\.css"/)
  assert.match(read('public/admin.html'), /href="\.\.\/skins\/penguin\/skin\.css"/)
  assert.match(desktopHtml, /href="\.\.\/skins\/penguin\/skin\.css"/)
  assert.match(read('public/plugin.html'), /html\[data-theme="penguin"\]/)
  const skin = read('public/skins/penguin/skin.css')
  assert.match(skin, /html:is\(\[data-theme="penguin"\], \[data-theme="penguin-night"\]\)/, 'skin.css should be scoped to both penguin themes')
  assert.match(skin.slice(0, 400), /企鹅|管理员/, 'skin.css header should name the penguin skin')
  // 角色素材: 表情/头像/立绘/背景瓦片必须随皮肤包一起存在, 且 skin.css 真正引用它们
  for (const asset of ['icon.png', 'icon-dizzy.png', 'icon-wink.png', 'icon-sleep.png', 'icon-smile.png', 'icon-blush.png', 'icon-laugh.png', 'face.png', 'mascot.png']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'penguin', asset)), asset)
    assert.match(skin, new RegExp(`url\\("${asset}"\\)`), asset)
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'penguin', 'preview.html')))
})

test('企鹅女管白昼/极夜均满足正文、弱化文字与主按钮对比度', () => {
  const light = themeBlock('penguin')
  const night = themeBlock('penguin-night')
  for (const [name, block] of [['penguin', light], ['penguin-night', night]]) {
    const bg = cssValue(block, '--dsr-bg')
    assert.ok(contrast(cssValue(block, '--dsr-text'), bg) >= 7, `${name}: primary text`)
    assert.ok(contrast(cssValue(block, '--dsr-muted'), bg) >= 4.5, `${name}: muted text`)
    assert.ok(contrast(cssValue(block, '--dsr-on-accent'), cssValue(block, '--dsr-accent')) >= 4.5, `${name}: accent button`)
  }
  assert.equal(cssValue(light, '--dsr-bg'), '#EDF3FA')
  assert.equal(cssValue(night, '--dsr-bg'), '#10151B')
  assert.equal(cssValue(night, '--dsr-accent'), '#F2C230')
  assert.match(css, /--pgn-beak:/)
})

test('波奇酱主题贯穿主题存储、首帧脚本、客户端入口与皮肤样式表', () => {
  const themeJs = read('public/theme.js')
  assert.match(themeJs, /\['default', 'dark', 'light', 'neutral', 'mono', 'fish', 'penguin', 'penguin-night', 'bocchi', 'nijika', 'ryo', 'kita', 'penguin-logistics', 'miku'\]/)
  for (const relative of [
    'public/index.html',
    'public/admin.html',
    'public/plugin.html',
    'public/desktop/desktop.html'
  ]) assert.match(read(relative), /t!==['"]bocchi['"]/, relative)
  for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
    assert.match(read(relative), /id: 'bocchi', sw: \['#FFD9E8', '#FFFFFF', '#D0105A'\]/, relative)
  }
  assert.match(read('public/index.html'), /'theme\.bocchi': '波奇酱'/)
  assert.match(read('public/index.html'), /'theme\.bocchi': 'Bocchi'/)
  assert.match(read('public/admin.html'), /'theme\.bocchi': '波奇酱'/)
  assert.match(read('public/desktop/desktop.html'), /'ds\.theme\.bocchi': '波奇酱'/)
  const desktopHtml = read('public/desktop/desktop.html')
  assert.match(desktopHtml, /'ds\.themeDesc': '默认深空 \/ 落日 \/ 易北爱乐厅 \/ 草原孤塔 \/ 黑曜白 \/ 蓝色大肥鱼 \/ 企鹅女管·白昼 \/ 企鹅女管·极夜 \/ 波奇酱 \/ 伊地知虹夏 \/ 山田凉 \/ 喜多郁代 \/ 企鹅物流 \/ 初音未来'/)
  assert.match(desktopHtml, /'ds\.themeDesc': 'Deep Space \/ Sunset \/ Elbphilharmonie \/ Prairie Tower \/ Monochrome \/ Blue Fat Fish \/ Penguin Admin Day \/ Penguin Admin Night \/ Bocchi \/ Nijika \/ Ryo \/ Kita \/ Penguin Logistics \/ Hatsune Miku'/)
  assert.match(read('public/index.html'), /href="skins\/bocchi\/skin\.css"/)
  assert.match(read('public/plugin.html'), /href="skins\/bocchi\/skin\.css"/)
  assert.match(read('public/admin.html'), /href="\.\.\/skins\/bocchi\/skin\.css"/)
  assert.match(read('public/admin.html'), /theme\.bocchi': 'Bocchi'/)
  assert.match(desktopHtml, /href="\.\.\/skins\/bocchi\/skin\.css"/)
  assert.match(read('public/plugin.html'), /html\[data-theme="bocchi"\]/)
  const skin = read('public/skins/bocchi/skin.css')
  assert.match(skin, /html\[data-theme="bocchi"\]/, 'skin.css should be scoped to the bocchi theme')
  assert.match(skin.slice(0, 400), /波奇|后藤一里/, 'skin.css header should name the bocchi skin')
  // 角色素材: 表情/头像/立绘/背景瓦片必须随皮肤包一起存在, 且 skin.css 真正引用它们
  for (const asset of ['icon.png', 'icon-star.png', 'icon-wink.png', 'icon-sleep.png', 'icon-smile.png',
    'icon-blush.png', 'face.png', 'pattern-soft.png', 'stand.png', 'grain.png']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'bocchi', asset)), asset)
    assert.match(skin, new RegExp(`url\\("${asset}"\\)`), asset)
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'bocchi', 'pattern.png')), 'pattern.png')
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'bocchi', 'preview.html')))
})

test('波奇酱保持粉白底上的正文、弱化文字与主按钮对比度', () => {
  const block = themeBlock('bocchi')
  const bg = cssValue(block, '--dsr-bg')
  assert.ok(contrast(cssValue(block, '--dsr-text'), bg) >= 7, 'primary text should meet enhanced contrast')
  assert.ok(contrast(cssValue(block, '--dsr-muted'), bg) >= 4.5, 'muted text should meet normal text contrast')
  assert.ok(contrast(cssValue(block, '--dsr-on-accent'), cssValue(block, '--dsr-accent')) >= 4.5,
    'accent button should meet normal text contrast')
  assert.equal(bg, '#FFD9E8')
  assert.equal(cssValue(block, '--dsr-accent'), '#D0105A')
  assert.match(block, /color-scheme: light/)
})

test('虹夏、凉、喜多分别接入所有入口与中英文选择器，资源路径可独立解析', () => {
  for (const [id, name, en] of [['nijika', '伊地知虹夏', 'Nijika'], ['ryo', '山田凉', 'Ryo'], ['kita', '喜多郁代', 'Kita']]) {
    const block = themeBlock(id)
    for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
      assert.ok(read(relative).includes(`{ id: '${id}', sw: ['${cssValue(block, '--dsr-bg')}', '#FFFFFF', '${cssValue(block, '--dsr-accent')}'] }`), relative)
    }
    for (const relative of ['public/index.html', 'public/admin.html', 'public/plugin.html', 'public/desktop/desktop.html']) {
      const source = read(relative)
      assert.ok(source.includes(`t!=='${id}'`), `${relative}: first paint`)
      assert.ok(source.includes(`skins/${id}/skin.css`), `${relative}: role stylesheet`)
      assert.ok(source.indexOf('skins/kessoku/skin.css') < source.indexOf(`skins/${id}/skin.css`), `${relative}: shared styles load first`)
      if (relative !== 'public/plugin.html') {
        assert.ok(source.includes(`theme.${id}': '${name}'`), `${relative}: Chinese label`)
        assert.ok(source.includes(`theme.${id}': '${en}'`), `${relative}: English label`)
      }
    }
    const skin = read(`public/skins/${id}/skin.css`)
    assert.ok(skin.includes(`html[data-theme="${id}"]`))
    for (const match of skin.matchAll(/url\("([^"\)]+)"\)/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', id, match[1])), `${id}: ${match[1]}`)
      assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', 'kessoku', match[1])), `${id}: resource also resolves where the shared CSS consumes the variable`)
    }
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'skins', id, 'preview.html')))
    assert.ok(skin.includes(`.theme-option[data-theme="${id}"]`), 'preview colors belong to the option, not the current theme')
  }
})

test('虹夏、凉、喜多的纸面、辅助文字、按钮与导航标签达到阅读对比度要求', () => {
  for (const id of ['nijika', 'ryo', 'kita']) {
    const block = themeBlock(id)
    for (const background of ['--dsr-bg', '--btr-paper']) {
      assert.ok(contrast(cssValue(block, '--dsr-text'), cssValue(block, background)) >= 7, `${id}: ${background} body text`)
      assert.ok(contrast(cssValue(block, '--dsr-muted'), cssValue(block, background)) >= 4.5, `${id}: ${background} secondary text`)
    }
    assert.ok(contrast(cssValue(block, '--dsr-on-accent'), cssValue(block, '--dsr-accent')) >= 4.5, `${id}: primary button`)
    assert.ok(contrast(cssValue(block, '--dsr-nav-muted'), '#FFFFFF') >= 4.5, `${id}: inactive navigation label`)
    assert.match(block, /color-scheme: light/)
  }
})

test('初音未来皮肤在四端可选，素材与文字对比度有效', () => {
  for (const relative of ['public/index.html', 'public/admin.html', 'public/plugin.html', 'public/desktop/desktop.html']) {
    const source = read(relative)
    assert.ok(source.includes("t!=='miku'"), `${relative}: first paint`)
    assert.ok(source.includes('skins/miku/skin.css'), `${relative}: stylesheet`)
  }
  for (const relative of ['public/app.js', 'public/admin.js', 'public/desktop/desktop.js']) {
    assert.match(read(relative), /id: 'miku', sw: \['#F3FFFC', '#FFFFFF', '#126D69'\]/)
  }
  assert.match(read('public/theme.js'), /miku: 'miku\/chibi.png'/)
  assert.ok(fs.statSync(path.join(ROOT, 'public/skins/miku/chibi.png')).size > 100_000)
  const skin = read('public/skins/miku/skin.css')
  assert.match(skin, /html\[data-theme="miku"\]/)
  assert.match(skin, /url\("chibi.png"\)/)
  const block = themeBlock('miku')
  assert.ok(contrast(cssValue(block, '--dsr-text'), cssValue(block, '--dsr-bg')) >= 7)
  assert.ok(contrast(cssValue(block, '--dsr-muted'), cssValue(block, '--dsr-bg')) >= 4.5)
  assert.ok(contrast(cssValue(block, '--dsr-on-accent'), cssValue(block, '--dsr-accent')) >= 4.5)
})

test('插画皮肤四个入口都有独立的素材，设备图标不会叠上系统图标', () => {
  const hub = read('public/device-hub.css')
  assert.doesNotMatch(hub, /data-view="view-devices".*svg.*display:/)
  for (const id of ['blue-fish','penguin','bocchi','nijika','ryo','kita']) {
    const family = ['nijika','ryo','kita'].includes(id) ? 'kessoku' : id
    const rules = read('public/skins/'+family+'/skin.css')
    const sources = rules + '\n' + read('public/skins/'+id+'/skin.css')
    const images = ['home','files','devices','settings'].map(view => {
      const match = rules.match(new RegExp('\\[data-view="view-'+view+'"\\][^{]*\\{\\s*--\\w+-nav-image:\\s*([^;]+);'))
      assert.ok(match, id+' '+view)
      const name = match[1].match(/var\((--[\w-]+)\)/)?.[1]
      const image = name ? sources.match(new RegExp(name+':\\s*([^;]+);'))?.[1] : match[1]
      const file = image?.match(/^url\("([^"]+)"\)$/)?.[1]
      assert.ok(file && fs.existsSync(path.resolve(ROOT,'public/skins',family,file)), id+' '+image)
      return file
    })
    assert.equal(new Set(images).size,4,id)
    assert.match(read('public/skins/'+id+'/preview.html'),/data-view="view-devices"/)
  }
})

test('皮肤筛选与官方色板一致，筛选不应用皮肤，选中后只应用一次', async () => {
  const catalogue = JSON.parse(read('public/skins/custom/official.json'))
  const themes = Object.entries(catalogue).map(([id, { skin }]) => ({
    id, sw: [skin.colors.background, skin.colors.panel, skin.colors.accent]
  }))
  const elements = []
  function createElement() {
    const el = {
      children: [], dataset: {}, attrs: {}, style: { setProperty() {} },
      append(...children) { this.children.push(...children) },
      setAttribute(name, value) { this.attrs[name] = value },
      addEventListener(event, callback) { this[event] = callback },
      querySelector() { return null },
      showModal() { this.open = true },
      focus() {}, remove() {}
    }
    elements.push(el)
    return el
  }
  const window = { matchMedia: () => ({}), dispatchEvent() {}, addEventListener() {}, removeEventListener() {} }
  window.parent = window
  const document = {
    documentElement: createElement(), body: createElement(), querySelector: () => null, createElement,
    currentScript: { src: 'https://example.invalid/remote/theme.js?v=1' }
  }
  vm.runInNewContext(read('public/theme.js'), {
    window, document, URL, CustomEvent: class {}, getComputedStyle: () => ({ getPropertyValue: () => '' })
  })
  const applied = []
  window.DSHTheme.openPicker({ themes, current: 'nijika', label: id => catalogue[id].skin.name,
    onSelect: id => applied.push(id) })
  const cards = elements.filter(el => el.dataset.theme)
  assert.deepEqual(cards.map(el => el.dataset.theme).sort(), Object.keys(catalogue).sort())
  assert.deepEqual(cards.filter(el => el.attrs['aria-pressed'] === 'true').map(el => el.dataset.theme), ['nijika'])
  for (const img of elements.filter(el => el.src)) {
    const url = new URL(img.src)
    assert.ok(url.pathname.startsWith('/remote/skins/'))
    assert.ok(fs.existsSync(path.join(ROOT, 'public', url.pathname.slice('/remote/'.length))))
  }
  for (const mode of ['dark', 'light', 'all']) {
    const filter = elements.find(el => el.dataset.filter === mode)
    filter.click()
    assert.equal(filter.attrs['aria-pressed'], 'true')
    for (const card of cards) {
      const expected = catalogue[card.dataset.theme].skin.mode
      assert.equal(card.hidden, mode !== 'all' && expected !== mode)
    }
  }
  assert.deepEqual(applied, [])
  const target = cards.find(el => el.dataset.theme === 'mono')
  await Promise.all([target.click(), target.click()])
  assert.deepEqual(applied, ['mono'])
})

test('所有内置皮肤的归档和待处理数字均在实色背景上保持对比度', () => {
  const styles = read('public/styles.css')
  for (const selector of ['.sc-archive-btn', '.archive-confirm-btn']) {
    const rule = styles.split(selector + ' {')[1].split('}')[0]
    assert.equal(cssValue(rule, 'background'), 'var(--dsr-error)')
    assert.equal(cssValue(rule, 'color'), 'var(--dsr-panel)')
  }
  const tablet = read('public/tablet.css')
  assert.match(tablet, /#quick-pending,#group-drawer-pending\) \{ background:var\(--dsr-error\); color:var\(--dsr-panel\)/)
  assert.match(tablet, /\.msg\.user a \{ color:var\(--dsr-accent-strong\)/)
  for (const id of Object.keys(JSON.parse(read('public/skins/custom/official.json')))) {
    const block = themeBlock(id)
    const error = cssValue(block.includes('--dsr-error:') ? block : themeBlock('default'), '--dsr-error')
    assert.ok(contrast(error, cssValue(block, '--dsr-panel')) >= 4.5, id)
  }
})

test('手机竖屏的主按钮、开关和选中标记随实际按钮底色切换前景色', () => {
  const tablet = read('public/tablet.css')
  const base = tablet.match(/body\.phone-portrait \{([^{}]*--phone-strong:[^{}]*)\}/)?.[1]
  assert.ok(base)
  assert.equal(cssValue(base, '--phone-on-strong'), 'white')
  assert.equal(cssValue(base, '--phone-strong'), 'var(--dsr-accent-strong)')
  const pale = tablet.match(/(html:is\([^{]+?) body\.phone-portrait \{\s*--phone-on-strong:var\(--dsr-on-accent\)/)?.[1]
  assert.ok(pale?.includes(':not([data-custom-skin])'))
  for (const id of Object.keys(JSON.parse(read('public/skins/custom/official.json')))) {
    if (id === 'penguin' || id === 'penguin-night') {
      const palette = read('public/skins/penguin/skin.css').split('html[data-theme="' + id + '"] {').find(rule => rule.split('}')[0].includes('--pgn-action-bg:'))
      assert.ok(palette, id)
      assert.ok(contrast(cssValue(palette, '--pgn-action-bg'), cssValue(palette, '--pgn-action-ink')) >= 4.5, id)
      continue
    }
    const block = themeBlock(id)
    const override = tablet.replaceAll(':not([data-skin-version="3"])','').split('html[data-theme=' + id + '] body.phone-portrait {')[1]?.split('}')[0]
    const fill = override?.includes('--phone-strong:') ? cssValue(override, '--phone-strong') : cssValue(block, '--dsr-accent-strong')
    const ink = pale.includes('[data-theme=' + id + ']') ? cssValue(block, '--dsr-on-accent') : '#FFFFFF'
    assert.ok(contrast(ink, fill) >= 4.5, id + ' ' + ink + ' on ' + fill)
  }
  for (const selector of ['#btn-send', '#new-session-create', '.deck-decision.primary', '.modal-actions button', '.hub-failure-actions button:last-child']) {
    const rules = tablet.split(selector + ' {').slice(1).map(s => s.split('}')[0]).filter(s => s.includes('background:var(--phone-strong)'))
    assert.ok(rules.length, selector)
    for (const rule of rules) assert.equal(cssValue(rule, 'color'), 'var(--phone-on-strong)', selector)
  }
  assert.match(tablet, /#settings-page-notify \.switch input:checked \+ \.slider::before \{ background:var\(--phone-on-strong\)/)
  assert.match(tablet, /\.dsr-theme-check::after \{[^}]*border:solid var\(--phone-on-strong\)/)
})

test('终末地两款竖屏皮肤保留黑黄导航、角色表情和各自的主操作颜色', () => {
  const tablet = read('public/tablet.css')
  const scope = 'html:is([data-theme=penguin],[data-theme=penguin-night]):not([data-custom-skin]) body.phone-portrait'
  const rule = suffix => tablet.split(scope + suffix + ' {')[1]?.split('}')[0] || ''
  assert.equal(cssValue(rule(''), '--phone-strong'), 'var(--pgn-action-bg)')
  assert.equal(cssValue(rule(''), '--phone-on-strong'), 'var(--pgn-action-ink)')
  const dock = rule(' #mobile-nav')
  assert.match(dock, /border-top:[^;]*var\(--pgn-beak\)/)
  const skin = read('public/skins/penguin/skin.css')
  const colors = skin.match(/\.mobile-ui #mobile-nav,[^{]*\.bottom-nav \{([^}]+)\}/)[1]
  for (const [selector, prop] of [['.nav-btn','--dsr-nav-muted'],['.nav-btn.active','--dsr-nav-active']]) {
    assert.equal(cssValue(rule(' #mobile-nav ' + selector), 'color'), 'var(' + prop + ')')
    assert.ok(contrast(cssValue(colors, prop), cssValue(dock, 'background')) >= 4.5)
  }
})

test('手机插画皮肤保留角色标记、独立的侧栏贴纸与上传弹层图案', () => {
  const tablet = read('public/tablet.css')
  const section = tablet.slice(tablet.indexOf('/* Portrait v4 · let each illustrated skin'))
  assert.doesNotMatch(section, /\[data-theme=(default|light|fish|mono|dark|neutral)\]/)
  assert.match(section, /mobile-page-head h1::before \{[^}]*var\(--btr-mark\)/)
  assert.match(section, /\.group-drawer-body::after \{[^}]*var\(--phone-sticker\)[^}]*pointer-events:none/)
  assert.match(section, /\.phone-menu-head,\.session-dialog-head\)[^{}]*::after \{[^}]*var\(--phone-symbol\)[^}]*pointer-events:none/)
  for (const id of ['bocchi','nijika','ryo','kita','miku','penguin','penguin-logistics']) {
    assert.ok(section.includes('url("skins/' + id + '/'), id)
  }
})

test('设备主题保持可读的导航底色，自定义包可以沿用主机图标', () => {
  const skin = read('public/skins/penguin/skin.css')
  const nav = skin.match(/\.mobile-ui #mobile-nav,[^{]*\.bottom-nav \{([^}]+)\}/)?.[1]
  assert.ok(nav)
  const bg = nav.match(/background:\s*(#[0-9A-Fa-f]{6});/)[1]
  for (const prop of ['--dsr-nav-active','--dsr-nav-muted']) {
    assert.ok(contrast(cssValue(nav,prop),bg)>=4.5)
  }
  const custom = read('public/skins/custom/skin.css')
  assert.match(custom, /data-view="view-devices"[\s\S]*?var\(--dsr-skin-devices, var\(--dsr-skin-host\)\)/)
  assert.match(read('public/index.html'),/class="pair-art" aria-hidden="true"/)
})
