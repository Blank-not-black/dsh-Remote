'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { isWebAsset } = require('../relay/basic-http.cjs')
const { workspace, layout, viewportLayout } = require('../public/tablet.js')
const large = layout(1280, 800)
const compact = layout(1024, 680)

test('tablet skin artwork resolves from the shipped stylesheet and through the basic relay', () => {
  const root = path.join(__dirname, '../public')
  const css = fs.readFileSync(path.join(root, 'tablet.css'), 'utf8')
  const assets = new Set(Array.from(css.matchAll(/url\(["']?([^"')]+)["']?\)/g), match => match[1]))
  assert.ok(assets.size > 0)
  for (const file of assets) {
    assert.ok(isWebAsset({ method: 'GET', url: '/remote/' + file }), file)
    assert.ok(fs.statSync(path.join(root, file)).isFile(), file)
  }
})

test('narrow workspace toolbar drops both icon tracks with their icons', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tablet.css'), 'utf8')
  const tracks = [...css.matchAll(/body\.phone-portrait #view-home #workspace-nav \{[^{}]*grid-template-columns:([^;]+);/g)]
  const compact = tracks.at(-1)
  assert.equal(compact?.[1], 'minmax(0,1fr) auto 44px')
  const narrow = css.slice(css.lastIndexOf('@media', compact.index), css.indexOf('\n  }', compact.index))
  assert.match(narrow, /^@media \(max-width:359px\)/)
  assert.match(narrow, /#workspace-nav svg\.portrait-only \{ display:none; \}/)
})

test('landscape needs tablet space, but the IME must not destroy a live workspace', () => {
  assert.ok(large.wide && compact.wide)
  assert.equal(large.list, 300)
  for (const [w,h] of [[844,390],[960,432],[800,1280],[412,891]]) assert.equal(layout(w,h).wide, false)
  assert.equal(layout(1024,376,true).wide, true)
  assert.equal(layout(760,1024,true).wide, false)
})

test('initial phone layout reuses workflow orientation without viewport reads and remeasures on rotation',()=>{
  let reads=0,portrait=true
  const view={
    document:{body:{classList:{contains:key=>key==='phone-portrait'&&portrait}}},
    get innerWidth(){reads++;return 1280},
    get innerHeight(){reads++;return 800}
  }
  assert.deepEqual(viewportLayout(view,true,false),layout(412,891))
  assert.equal(reads,0)
  assert.deepEqual(viewportLayout(view,false,false),large)
  assert.equal(reads,2)
  portrait=false
  assert.deepEqual(viewportLayout(view,true,false),large)
  assert.equal(reads,4)
})

test('single conversation folds the list only when space is needed and preserves an explicit hide', () => {
  const s = workspace()
  s.toggle(0,'task')
  assert.ok(s.pane(0,large).list && s.pane(0,large).task)
  assert.equal(s.pane(0,compact).list, false)
  s.dismiss()
  assert.equal(s.pane(0,compact).list, true)
  s.toggle(0,'list')
  s.split(true)
  s.split(false)
  assert.equal(s.pane(0,large).list, false)
})

test('a list or task belongs to the same runtime after swapping or focusing the other chat', () => {
  const s = workspace()
  s.split(true)
  assert.ok(s.dual)
  assert.equal(s.focus, 1)
  s.toggle(0,'task')
  s.swap()
  s.select(1)
  assert.equal(s.owner, 0)
  assert.ok(s.pane(0,large).task && !s.pane(0,large).left)
  assert.equal(s.pane(1,large).task, false)
  assert.equal(s.pane(0,large).extra, large.task)
  assert.equal(s.pane(1,large).extra, 0)
  s.toggle(1,'list')
  assert.ok(s.pane(1,large).list && s.pane(1,large).left)
  assert.ok(!s.pane(0,large).task && !s.pane(0,large).list)
  assert.equal(s.pane(1,large).extra, 300)
  s.dismiss()
  assert.equal(s.tool,'')
  assert.ok(s.dual)
})

test('on a smaller tablet a drawer never consumes the other conversation', () => {
  const s = workspace()
  s.split(true)
  for (const i of [0,1]) {
    for (const tool of ['list','task']) {
      s.toggle(i,tool)
      assert.ok(s.pane(i,compact).overlay)
      assert.equal(s.pane(i,compact).extra, 0)
      assert.ok(!s.pane(1-i,compact)[tool])
      s.toggle(i,tool)
      assert.equal(s.tool,'')
      assert.ok(s.dual)
    }
  }
})

test('dragging reserves width for both composers and the owning inspector', () => {
  const {splitSize}=require('../public/tablet.js')
  assert.equal(splitSize(1200,300,0,.5),450)
  assert.equal(splitSize(1200,0,300,.5),750)
  assert.equal(splitSize(824,0,0,.25),348)
  assert.equal(splitSize(824,0,0,.75),476)
  assert.equal(splitSize(1500,0,0,.6),900)
})

test('attachments are kept in memory by authenticated host and session, then consumed or forgotten', () => {
  const files=require('../public/tablet.js').fileDrafts()
  const a=new File(['a'],'a.png'),b=new File(['b'],'b.txt')
  files.save('one','same',[a],[b])
  files.save('two','same',[],[b])
  assert.equal(files.take('one','other'),undefined)
  assert.equal(files.take('two','same').files[0],b)
  assert.equal(files.take('two','same'),undefined)
  assert.deepEqual(files.take('one','same'),{images:[a],files:[b]})
  files.save('one','same',[a],[])
  files.prune(new Set(['two']))
  assert.equal(files.take('one','same'),undefined)
})

test('平板与基础手机主题保留线条图标，手机表情导航不重复绘制系统图标', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tablet.css'), 'utf8')
  for (const layout of ['phone-portrait','pad']) {
    const icon = 'body.' + layout + ' #mobile-nav .nav-btn:not(.active) .nav-ico'
    assert.match(css.split(icon + ' svg {')[1]?.split('}')[0] || '', /display:\s*block/)
    assert.match(css.split(icon + '::after {')[1]?.split('}')[0] || '', /content:\s*none/)
  }
  // Keep the scope at zero specificity so the shared 25px icon rule still wins.
  const base = css.match(/:where\(html:not\(([^{}]+)\),html\[data-custom-skin\]\) body\.phone-portrait #mobile-nav \.nav-btn:not\(\.active\) \.nav-ico \{/)
  assert.ok(base)
  assert.deepEqual([...base[1].matchAll(/\[data-theme=([\w-]+)\]/g)].map(m => m[1]).sort(),
    ['bocchi','kita','nijika','penguin','penguin-logistics','penguin-night','ryo'])
  const icons = css.match(/html:is\(([^{}]+)\):not\(\[data-custom-skin\]\) body\.phone-portrait #mobile-nav \.nav-btn \.nav-ico svg \{ display:none;/)
  assert.ok(icons)
  for (const id of ['penguin','penguin-night','bocchi','nijika','ryo','kita']) {
    assert.ok(icons[1].includes('[data-theme=' + id + ']'), id)
  }
})

test('自动化的返回栏只在手机竖屏的自动化页面显示，不占用平板的左右会话宽度', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tablet.css'), 'utf8')
  assert.match(css, /#phone-schedule-head,[^{]*\{\s*display:\s*none/)
  assert.match(css, /body\.phone-portrait #phone-schedule-head:has\(\+ #view-schedule:not\(\.hidden\)\)\s*\{\s*display:\s*grid/)
})

test('手机竖屏隐藏顶栏后，状态栏底色与设置返回栏在滚动时保持相邻', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tablet.css'), 'utf8')
  const pages = css.match(/(body\.phone-portrait:has\(#view-settings[^{]+?) :is\(\.topbar,#mobile-nav\) \{\s*display:none/)[1]
  for (const route of ['#settings-home.hidden', '#view-plugins:not(.hidden)', '#view-schedule:not(.hidden)']) {
    assert.ok(pages.includes(route), route)
  }
  const rule = selector => css.split(selector + ' {')[1]?.split('}')[0] || ''
  assert.match(rule(pages + ' #main'), /padding-top:var\(--dsr-safe-top\)/)
  const bar = rule(pages + ' #main::before')
  assert.match(bar, /position:fixed/)
  assert.match(bar, /inset:0 0 auto/)
  assert.match(bar, /height:var\(--dsr-safe-top\)/)
  assert.match(bar, /background:var\(--dsr-bg\)/)
  const header = rule('body.phone-portrait #view-settings .workflow-subpage .workflow-subpage-head')
  assert.match(header, /position:sticky;\s*top:var\(--dsr-safe-top\)/)
  assert.match(header, /background:var\(--dsr-bg\)/)
  assert.match(header, /padding-inline:max\(var\(--mobile-page-gutter\)/)
  const main = rule('body.phone-portrait #main:has(#view-settings:not(.hidden) #settings-home.hidden)')
  assert.match(main, /max-width:none;\s*padding-inline:0/)
  assert.match(rule('body.phone-portrait #view-settings .workflow-subpage-body'), /max-width:var\(--mobile-page-width\).*padding-inline:var\(--mobile-page-gutter\)/)
  const workflow = fs.readFileSync(path.join(__dirname, '../public/workflow.css'), 'utf8')
  assert.doesNotMatch(workflow, /#main:has\([^{}]*#settings-page-notify[^{}]*\)\s*\{[^}]*padding:/)
  assert.doesNotMatch(workflow, /#settings-page-notify \.workflow-back-arrow\s*\{[^}]*border:/)
})

test('竖屏审批与操作回执只滚动正文，标题与系统栏留白不滚动', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tablet.css'), 'utf8')
  const sheet = css.split('body.phone-portrait #workflow-sheet[open]:has(.phone-operations) {')[1]?.split('}')[0] || ''
  assert.match(sheet, /grid-template-rows:auto minmax\(0,1fr\)/)
  assert.match(sheet, /overflow:hidden/)
  assert.match(sheet, /padding:var\(--dsr-safe-top\) 0 var\(--dsr-safe-b\)/)
  assert.match(css, /#workflow-sheet:has\(\.phone-operations\) \.workflow-sheet-body \{[^}]*overflow:auto/)
})

test('竖屏会话标题和工作区共用按键，副标题的空间随字号一起变化', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tablet.css'), 'utf8')
  const title = css.split('body.phone-portrait #view-session #session-head #session-title {')[1]?.split('}')[0] || ''
  const subtitle = css.split('body.phone-portrait.in-session #view-session #session-sub {')[1]?.split('}')[0] || ''
  assert.match(title, /padding:[^;]*var\(--phone-subtitle-height\)/)
  assert.match(title, /line-height:1\.\d+;/)
  assert.match(subtitle, /height:var\(--phone-subtitle-height\)/)
  assert.match(subtitle, /pointer-events:none/)
})

test('手机会话的归档操作可通过键盘显示，按工作区重排时不裁切拖动中的组', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/tablet.css'), 'utf8')
  assert.match(css, /#session-list:not\(\.workspace-sorted\):has\(\.session-swipe\)\s*\{\s*overflow:clip/)
  const archive = css.split('.session-swipe:has(.sc-archive-btn:focus-visible) .session-card {')[1]?.split('}')[0] || ''
  const gestures = fs.readFileSync(path.join(__dirname, '../public/styles.css'), 'utf8')
  const reveal = gestures.split('.session-swipe.revealed .session-card {')[1]?.split('}')[0] || ''
  const offset = rule => rule.match(/translateX\((-?\d+px)\)/)?.[1]
  assert.ok(offset(reveal))
  assert.equal(offset(archive), offset(reveal), '焦点和横滑应露出相同宽度')
})

test('短横屏的任务双列布局只用于手机，平板会话保留自己的正文和输入区', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/session-deck.css'), 'utf8')
  const compact = css.slice(css.indexOf('@media(min-width:640px) and (max-height:560px)'))
  for (const rule of ['grid-template-columns:var(--deck-width)', 'left:calc(var(--deck-width)']) {
    const style = compact.split('}').find(block => block.includes(rule))
    assert.match(style || '', /:not\(\.pad\)[^{]*#view-session[^{]*\{/, rule)
  }
  for (const height of [500, 540, 560]) assert.ok(layout(900, height).wide)
})
