'use strict'
// Issue 54: the mobile shell used a hard-coded 720px column, so a tablet in
// landscape showed wide empty gutters. The breakpoints are intentionally asserted
// here so a later cleanup cannot silently drop large-screen support again.
const {test} = require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const getCss = () => fs.readFileSync(path.join(__dirname,'..','public','styles.css'),'utf8').replaceAll('\r\n','\n')

test('large-screen breakpoints widen the shared content column and composer', () => {
  const css = getCss()
  const tablet = /@media \(min-width: 900px\) \{([\s\S]*?)\n\}/.exec(css)
  assert.ok(tablet, 'missing the 900px breakpoint')
  assert.match(tablet[1], /\.main \{[^}]*max-width: 1100px/)
  assert.match(tablet[1], /\.main \{[^}]*padding-left: 28px/)
  assert.match(tablet[1], /\.main \{[^}]*padding-right: 28px/)
  assert.match(tablet[1], /\.composer-wrap \{[^}]*max-width: 1100px/)
  const wide = /@media \(min-width: 1400px\) \{([\s\S]*?)\n\}/.exec(css)
  assert.ok(wide, 'missing the 1400px breakpoint')
  assert.match(wide[1], /\.main \{[^}]*max-width: 1320px/)
  assert.match(wide[1], /\.composer-wrap \{[^}]*max-width: 1320px/)
})

test('phone widths keep the 720px column and only got the larger breakpoints', () => {
  const css = getCss()
  assert.match(css, /\.main \{ padding: 12px 12px 20px; max-width: 720px; margin: 0 auto; \}/)
  assert.match(css, /\.composer-wrap \{[\s\S]*?max-width: 720px; margin: 0 auto;/)
  // The big-screen rules must only exist inside the two min-width blocks.
  const outside = css.replace(/@media \(min-width: 900px\) \{[\s\S]*?\n\}/,'').replace(/@media \(min-width: 1400px\) \{[\s\S]*?\n\}/,'')
  assert.doesNotMatch(outside, /max-width: 1100px/)
  assert.doesNotMatch(outside, /max-width: 1320px/)
})

test('Web navigation keeps a single visible section current across chat and plugin routes', () => {
  const script = fs.readFileSync(path.join(__dirname, '../public/desktop/desktop.js'), 'utf8')
  const items = ['sessions', 'files', 'schedule', 'plugins', 'settings'].map(name => ({
    dataset: { view: 'view-' + name },
    classList: { toggle(key, active) { this[key] = active } },
    setAttribute(key, value) { this[key] = value },
    removeAttribute(key) { delete this[key] },
  }))
  const ctx = {
    window: { DshWorkflow: { isMounted: () => true } },
    document: { querySelectorAll: () => items },
  }
  const source = script.slice(script.indexOf('function markDesktopNavigation('), script.indexOf('function showView('))
  require('node:vm').runInNewContext(source, ctx)
  function check(view, expected) {
    ctx.markDesktopNavigation('view-' + view)
    const selected = items.filter(item => item.classList.active)
    assert.deepEqual(selected.map(item => item.dataset.view), ['view-' + expected])
    assert.deepEqual(items.filter(item => item['aria-current'] === 'page'), selected)
  }
  check('sessions', 'sessions')
  check('chat', 'sessions')
  check('files', 'files')
  check('schedule', 'schedule')
  check('plugins', 'settings')
  delete ctx.window.DshWorkflow
  check('plugins', 'plugins')
})

test('Web composer stacks the tool anchor above a full-width editor and accommodates text send labels', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/desktop/desktop.css'), 'utf8')
  assert.match(css, /#view-chat \.ds-composer-input\s*\{[^}]*display:\s*block/)
  assert.match(css, /#view-chat #composer\s*\{[^}]*width:\s*100%/)
  assert.match(css, /\.ds-composer-actions #btn-send\s*\{[^}]*width:\s*auto/)
  assert.match(css, /#history \.ds-msg\.user\s*\{[^}]*margin-inline-start:\s*auto/)
})
