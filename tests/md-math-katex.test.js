'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const mdToHtml = require('../public/md.js')
const boundedMarkdown = require('./fixtures/bounded-markdown.cjs')

const katexFile = path.resolve(__dirname, '../public/vendor/katex/katex.min.js')
const katexVersion = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../public/vendor/katex/upstream.json'), 'utf8')).version

// The vendored file is loaded as-is. It is part of the app, so these tests
// fail instead of skipping if it is missing, broken, or substituted.
function loadKatex() {
  try {
    const required = require(katexFile)
    if (required && typeof required.renderToString === 'function') return required
  } catch (_) {}
  try {
    const sandbox = { module: { exports: {} }, exports: {}, console, setTimeout, clearTimeout }
    sandbox.window = sandbox
    sandbox.self = sandbox
    sandbox.globalThis = sandbox
    vm.runInNewContext(fs.readFileSync(katexFile, 'utf8'), sandbox, { timeout: 5000 })
    const loaded = sandbox.katex || sandbox.module.exports
    if (loaded && typeof loaded.renderToString === 'function') return loaded
  } catch (_) {}
  return null
}

const katex = loadKatex()
const render = katex
  ? boundedMarkdown({ browser: true, globals: { katex } })
  : () => { throw new Error('bundled public/vendor/katex/katex.min.js is missing or unloadable') }

test(`the bundled KaTeX ${katexVersion} library is present and loadable`, () => {
  assert.ok(fs.existsSync(katexFile), 'missing ' + katexFile)
  assert.ok(katex, 'bundled KaTeX did not expose renderToString')
  assert.equal(katex.version, katexVersion)
  assert.equal(typeof katex.renderToString, 'function')
})

test('when no engine is available formulas become collapsed escaped source inside the paragraph', () => {
  const html = mdToHtml(String.raw`前 $\unknown{<script>x</script>}$ 后`)
  assert.match(html, /^<p>前 <label class="md-math-fallback md-math-fallback-inline" data-math-fallback="unavailable">/)
  assert.match(html, /<input type="checkbox" class="md-math-toggle"/)
  assert.match(html, /<span class="md-math-hint" aria-hidden="true">公式渲染组件未加载<\/span>/)
  assert.match(html, /<span class="md-math-action" aria-hidden="true">查看原文<\/span>/)
  assert.match(html, /<code class="md-math-source" translate="no">\$\\unknown\{&lt;script&gt;x&lt;\/script&gt;\}\$<\/code>/)
  assert.doesNotMatch(html, /<script|<img|<em/)
  assert.match(html, /<\/p>$/)
})

test('display formulas use the existing block container and a closed native details fallback', () => {
  const html = mdToHtml(String.raw`$$\unknown{a < b & c}$$` + '\n# after')
  assert.match(html, /^<div class="md-math-block md-math-block-fallback"><details class="md-math-fallback" data-math-fallback="unavailable">/)
  assert.match(html, /<summary><span class="md-math-hint">公式渲染组件未加载<\/span><span class="md-math-action">查看原文<\/span><\/summary>/)
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/)
  assert.match(html, /<code class="md-math-source" translate="no">\$\$\\unknown\{a &lt; b &amp; c\}\$\$<\/code>/)
  assert.match(html, /<h1>after<\/h1>$/)
})

test('inline fallbacks remain phrasing content in paragraphs and list items', () => {
  const html = mdToHtml(String.raw`段落 $\unknown{x}$ 结尾` + '\n\n- 条目 $\\unknown{y}$ 尾部')
  assert.equal((html.match(/<p>/g) || []).length, 1)
  assert.equal((html.match(/<ul>/g) || []).length, 1)
  assert.equal((html.match(/<li>/g) || []).length, 1)
  assert.ok(html.startsWith('<p>段落 '))
  assert.ok(html.includes(' 结尾</p><ul><li>条目 '))
  assert.equal((html.match(/<label class="md-math-fallback md-math-fallback-inline"/g) || []).length, 2)
  assert.doesNotMatch(html, /<details/)
})

test('the fallback hint follows the page language', () => {
  const english = boundedMarkdown({ browser: true, globals: { I18N: { lang: 'en' } } })(String.raw`$\unknown{x}$`)
  assert.match(english, /data-math-fallback="unavailable"/)
  assert.match(english, /Formula renderer not loaded/)
  assert.match(english, /View source/)
  assert.doesNotMatch(english, /公式渲染组件未加载/)
})

test('code, prices, links and unfinished streaming formulas keep their old protections', () => {
  const source = [
    'Price $5 and $10. Inline `$x$`',
    String.raw`Escaped \$x and $y$.`,
    '[link](https://example.com/$x$/file)',
    '```', '$x$', '```',
    String.raw`$\frac{x$`,
    '$$', String.raw`\frac{1}{`
  ].join('\n')
  const html = mdToHtml(source)
  assert.match(html, /Price \$5 and \$10\. Inline <code>\$x\$<\/code>/)
  assert.match(html, /Escaped \\\$x and <label class="md-math-fallback md-math-fallback-inline"/)
  assert.match(html, /href="https:\/\/example\.com\/\$x\$\/file"/)
  assert.match(html, /<pre><code>\$x\$<\/code><\/pre>/)
  assert.ok(html.includes(String.raw`$\frac{x$`))
  assert.ok(html.includes(String.raw`$$<br>\frac{1}{`))
  assert.doesNotMatch(html, /<script/)
  assert.equal((html.match(/data-math-fallback=/g) || []).length, 1)
})

test('spaced display environments are recognized without turning spaced currency into math', () => {
  const html = mdToHtml(String.raw`$ \begin{aligned} a &= b + c \\ d &= e \end{aligned} $`)
  assert.match(html, /data-math-fallback="unavailable"/)
  assert.doesNotMatch(html, /^<p>\$ /)
  for (const money of ['Price $ 5 and $ 10.', 'Price $5 and $10.', 'Price $ 5 $ 10']) {
    assert.equal(mdToHtml(money), '<p>' + money + '</p>', money)
  }
})

test('deep and oversized formulas fall back without blocking the next block', () => {
  for (const formula of ['{'.repeat(40) + 'x' + '}'.repeat(40), 'x'.repeat(4200)]) {
    const html = mdToHtml('$$' + formula + '$$\n# after')
    assert.ok(html.includes(formula))
    assert.match(html, /data-math-fallback="syntax"/)
    assert.doesNotMatch(html, /<span class="katex"/)
    assert.match(html, /<h1>after<\/h1>/)
  }
})

test('real KaTeX renders #85 aligned, cases, matrix, text, boxed, scripts and tag formulas', () => {
  const source = [
    String.raw`行内 $x_i^2$ 与 $\boxed{E=mc^2}$。`,
    '',
    String.raw`$$\begin{aligned} a &= b + c \\ d &= e \end{aligned}$$`,
    '',
    String.raw`$$\begin{cases} x>0 & 1 \\ x\le 0 & 0 \end{cases}$$`,
    '',
    String.raw`$$\begin{matrix} 1 & 2 \\ 3 & 4 \end{matrix}$$`,
    '',
    String.raw`$$E=mc^2 \tag{1}$$`,
    '',
    String.raw`$\text{中文变量}+\alpha$`
  ].join('\n')
  const html = render(source)
  assert.match(html, /<span class="md-math"><span class="katex">/)
  assert.match(html, /class="katex-mathml"/)
  assert.match(html, /<math/)
  assert.match(html, /class="katex-html"/)
  assert.equal((html.match(/<div class="md-math-block">/g) || []).length, 4)
  assert.ok(html.includes('中文变量'))
  assert.doesNotMatch(html, /data-math-fallback/)
  // The MathML annotation keeps the original TeX source, so only the
  // delimiters must be gone; \begin and \tag legitimately remain there.
  assert.doesNotMatch(html, /\$\$|\$\\begin|\$\\tag/)
})

test('real KaTeX blocks unsafe trust commands and keeps injected markup inert', () => {
  const formulas = [
    String.raw`$\href{javascript:alert(1)}{click}$`,
    String.raw`$\url{https://example.com}$`,
    String.raw`$\htmlStyle{color:red}{x}$`,
    String.raw`$\htmlClass{evil}{x}$`,
    String.raw`$\htmlData{foo=bar}{x}$`,
    String.raw`$\includegraphics{https://example.com/a.png}$`,
    String.raw`$\input{/etc/passwd}$`,
    String.raw`$\write18{rm -rf /}$`
  ]
  for (const source of formulas) {
    const html = render(source)
    assert.match(html, /data-math-fallback="syntax"/, source)
    assert.doesNotMatch(html, /<a\b|<img\b|<iframe\b|<script\b/, source)
    assert.doesNotMatch(html, /href="javascript:|style="color:red"|class="evil"/, source)
  }
})

test('real KaTeX bounds macro expansion, clamps sizes and isolates cross-expression macros', () => {
  const recursive = render(String.raw`$\def\loop{\loop}\loop$`)
  assert.match(recursive, /data-math-fallback="syntax"/)

  // The bundled KaTeX clamps oversized explicit dimensions to maxSize instead
  // of throwing. Verify the rendered box is bounded, not the 500em request.
  const huge = render(String.raw`$\rule{500em}{500em}$`)
  assert.match(huge, /<span class="md-math"><span class="katex">/)
  assert.match(huge, /width="20em" height="20em"/)
  assert.match(huge, /border-right-width:20em;border-top-width:20em/)
  assert.doesNotMatch(huge, /(?:width|height):\s*500em|(?:width|height)="500em"|border-[a-z-]*-width:\s*500em/)

  const first = render(String.raw`$\def\leak{secret}\leak$`)
  assert.match(first, /<span class="md-math"><span class="katex">/)
  assert.doesNotMatch(first, /data-math-fallback/)
  const second = render(String.raw`$\leak$`)
  assert.match(second, /data-math-fallback="syntax"/)
  assert.doesNotMatch(second, /secret/)

  const globalFirst = render(String.raw`$\gdef\globalLeak{global-secret}\globalLeak$`)
  assert.match(globalFirst, /<span class="md-math"><span class="katex">/)
  assert.doesNotMatch(globalFirst, /data-math-fallback/)
  const globalSecond = render(String.raw`$\globalLeak$`)
  assert.match(globalSecond, /data-math-fallback="syntax"/)
  assert.doesNotMatch(globalSecond, /global-secret/)

  const expanding = String.raw`$\def\a{\b\b}\def\b{\c\c}\def\c{\d\d}\def\d{\e\e}\def\e{\f\f}\def\f{\g\g}\def\g{\h\h}\def\h{\i\i}\def\i{\j\j}\def\j{\k\k}\def\k{\l\l}\def\l{x}\a$`
  const byExpansion = render(expanding)
  assert.match(byExpansion, /data-math-fallback="syntax"/)
  assert.doesNotMatch(byExpansion, /<span class="katex"/)
})

test('extreme negative dimensions fall back while normal negative spacing renders', () => {
  for (const source of [
    String.raw`$\raisebox{-1000000em}{x}$`,
    String.raw`$\kern{-1000000em}x$`,
    String.raw`$\rule{-1000000em}{1em}$`
  ]) {
    const html = render(source)
    assert.match(html, /data-math-fallback="syntax"/, source)
    assert.doesNotMatch(html, /<span class="katex"/, source)
    assert.doesNotMatch(html, /(?:style|width|height|voffset|depth|mathsize)="[^"]*-?1000000em/, source)
  }

  const kern = render(String.raw`$\kern{-1em}x$`)
  assert.match(kern, /<span class="md-math"><span class="katex">/)
  assert.match(kern, /margin-right:-1em/)
  assert.match(kern, /<mspace width="-1em"\/>/)
  assert.doesNotMatch(kern, /data-math-fallback/)

  const raise = render(String.raw`$\raisebox{-0.5em}{x}$`)
  assert.match(raise, /voffset="-0.5em"/)
  assert.match(raise, /vertical-align:-0.5em/)
  assert.doesNotMatch(raise, /data-math-fallback/)
})

test('multiline aligned and less-than keep single HTML escaping', () => {
  const aligned = render([
    '$$ \\begin{aligned}',
    'a &= b + c \\\\',
    'd &= e',
    '\\end{aligned} $$'
  ].join('\n'))
  assert.match(aligned, /<mtable/)
  assert.ok(aligned.includes('a &amp;= b + c'))
  assert.ok(aligned.includes('d &amp;= e'))
  assert.doesNotMatch(aligned, /&amp;amp;/)
  assert.doesNotMatch(aligned.replace(/&(?:amp|lt);/g, ''), /(?:amp|lt);/)

  const less = render('$a < b$')
  assert.match(less, /<mo>&lt;<\/mo>/)
  assert.ok(less.includes('a &lt; b'))
  assert.doesNotMatch(less, /&amp;lt;/)
  assert.doesNotMatch(less.replace(/&(?:amp|lt);/g, ''), /(?:amp|lt);/)
})

test('real KaTeX leaves code, prices, links and streamed prefixes intact', () => {
  const source = [
    'Price $5 and $10. Inline `$x$`',
    '[link](https://example.com/$x$/file)',
    '```', String.raw`$\frac{1}{2}$`, '```',
    String.raw`$<img src=x onerror=alert(1)>$`
  ].join('\n')
  const html = render(source)
  assert.match(html, /Price \$5 and \$10\. Inline <code>\$x\$<\/code>/)
  assert.match(html, /href="https:\/\/example\.com\/\$x\$\/file"/)
  assert.match(html, /<pre><code>\$\\frac\{1\}\{2\}\$<\/code><\/pre>/)
  assert.doesNotMatch(html, /<img\b|<script\b/)
  for (const prefix of [String.raw`$\frac{x$`, '$$\n' + String.raw`\frac{1}{`, String.raw`$\unknown{`]) {
    const partial = render(prefix)
    assert.equal(typeof partial, 'string')
    assert.doesNotMatch(partial, /<script\b/, prefix)
  }
})

test('multiline display accepts content on the opening and closing delimiter lines', () => {
  const row = 'a &= b + c \\\\'
  const cases = [
    String.raw`$$ \begin{aligned} a &= b + c \\ d &= e \end{aligned} $$`,
    String.raw`\[ \begin{aligned} a &= b + c \\ d &= e \end{aligned} \]`,
    ['$$ \\begin{aligned}', row, 'd &= e', '\\end{aligned} $$'].join('\n'),
    ['\\[ \\begin{aligned}', row, 'd &= e', '\\end{aligned} \\]'].join('\n'),
    ['$$', '\\begin{aligned}', row, 'd &= e', '\\end{aligned}', '$$'].join('\n'),
    ['\\[', '\\begin{aligned}', row, 'd &= e', '\\end{aligned}', '\\]'].join('\n')
  ]
  for (const source of cases) {
    const html = render(source + '\n# after')
    assert.match(html, /^<div class="md-math-block"><span class="katex-display">/, JSON.stringify(source))
    assert.match(html, /<math[^>]*display="block"/, JSON.stringify(source))
    assert.match(html, /class="katex-html"/, JSON.stringify(source))
    assert.doesNotMatch(html, /data-math-fallback/, JSON.stringify(source))
    assert.equal((html.match(/<div class="md-math-block">/g) || []).length, 1, JSON.stringify(source))
    assert.doesNotMatch(html, /\$\$/, JSON.stringify(source))
    assert.match(html, /<h1>after<\/h1>$/, JSON.stringify(source))
  }
})

test('inline dollar formulas accept trailing whitespace before the closer', () => {
  const html = render('前 $\\frac{1}{2} $ 后')
  assert.match(html, /^<p>前 <span class="md-math"><span class="katex">/)
  assert.match(html, / 后<\/p>$/)
  assert.match(html, /<mfrac>/)
  assert.doesNotMatch(html, /\$/)

  const paren = render('值 \\(x + 1 \\) 完')
  assert.match(paren, /^<p>值 <span class="md-math"><span class="katex">/)
  assert.match(paren, / 完<\/p>$/)

  for (const money of [
    'Price $5 and $10.',
    'Price $ 5 and $ 10.',
    'Price $5 and $ 10.',
    'Price $5 and $10',
    'Price $5-$10.',
    'Price $ 5 $ 10'
  ]) {
    assert.equal(mdToHtml(money), '<p>' + money + '</p>', money)
  }
})

test('inline math still renders in table cells and headings', () => {
  const html = render([
    '| symbol | value |',
    '| --- | --- |',
    String.raw`| $x$ | $\frac{1}{2}$ |`,
    '',
    '### $y$'
  ].join('\n'))
  assert.equal((html.match(/<span class="md-math">/g) || []).length, 3)
  assert.match(html, /<td><span class="md-math"><span class="katex">/)
  assert.match(html, /<h3><span class="md-math"><span class="katex">/)
  assert.match(html, /<mfrac>/)
  assert.doesNotMatch(html, /data-math-fallback/)
})

test('math output is identical for LF and CRLF documents', () => {
  const source = [
    '$$ \\begin{aligned}',
    'a &= b + c \\\\',
    'd &= e',
    '\\end{aligned} $$',
    '',
    'inline $\\frac{1}{2} $'
  ].join('\n')
  assert.equal(render(source.replace(/\n/g, '\r\n')), render(source))
})

test('the shipped plugin renderer matches the bundled source for math', () => {
  const plugin = boundedMarkdown({
    browser: true,
    filename: require.resolve('../packages/plugin/public/md.js'),
    globals: { katex }
  })
  const source = [
    '$$ \\begin{aligned}',
    'a &= b + c \\\\',
    'd &= e',
    '\\end{aligned} $$',
    '',
    'inline $\\frac{1}{2} $ and $x$'
  ].join('\n')
  assert.equal(plugin(source), render(source))
})

test('display delimiters inside fenced code stay source and do not consume the block', () => {
  const html = render([
    '```',
    '$$',
    '\\frac{1}{2}',
    '$$',
    '```',
    '',
    '$$\\frac{3}{4}$$'
  ].join('\n'))
  assert.match(html, /<pre><code>\$\$\n\\frac\{1\}\{2\}\n\$\$<\/code><\/pre>/)
  assert.equal((html.match(/<div class="md-math-block">/g) || []).length, 1)
  assert.match(html, /<mfrac>/)
})

test('unfinished display formulas stay text and never swallow following blocks', () => {
  for (const source of [
    '$$\n\\frac{1}{',
    '$$ \\begin{aligned}\na &= b',
    '\\[ \\begin{aligned}\na &= b'
  ]) {
    const html = render(source + '\n# after')
    assert.equal((html.match(/<div class="md-math-block"/g) || []).length, 0, JSON.stringify(source))
    assert.doesNotMatch(html, /data-math-fallback/, JSON.stringify(source))
    assert.match(html, /<h1>after<\/h1>$/, JSON.stringify(source))
    assert.doesNotMatch(html, /<script\b/, JSON.stringify(source))
  }
})

test('HTML+MathML output does not depend on a native MathML or DOM probe', () => {
  const dom = {
    documentElement: { lang: 'zh' },
    addEventListener() {},
    createElementNS() { throw new Error('native MathML probe must not run') }
  }
  const html = boundedMarkdown({ browser: true, globals: { katex, document: dom } })('$x$')
  assert.match(html, /<span class="md-math"><span class="katex">/)
  assert.match(html, /class="katex-html"/)
  assert.match(html, /<math/)
  assert.doesNotMatch(html, /data-math-fallback/)
})

test('real KaTeX renders common advanced commands and array environments', () => {
  const html = render([
    String.raw`$\dfrac{1}{2}+\sqrt[3]{8}+\sum_{i=1}^{n} i+\int_0^1 x\,dx+\mathbb{R}+\overline{AB}+\vec{v}$`,
    '',
    String.raw`$$\left\{\begin{array}{ll} x & x>0 \\ -x & x\le0 \end{array}\right.$$`
  ].join('\n'))
  assert.match(html, /<span class="md-math"><span class="katex">/)
  assert.match(html, /<div class="md-math-block"><span class="katex-display">/)
  assert.match(html, /<mfrac>/)
  assert.match(html, /<mroot>/)
  assert.match(html, /<mtable/)
  assert.match(html, /class="katex-html"/)
  assert.doesNotMatch(html, /data-math-fallback/)
})

test('formula source is never re-parsed as Markdown or raw HTML', () => {
  const success = render(String.raw`$\text{**bold** <img src=x onerror=alert(1)>}$`)
  assert.match(success, /class="katex"/)
  assert.doesNotMatch(success, /<strong>|<img\b|<script\b/)

  const failure = render(String.raw`$\unknown{**bold** <img src=x onerror=alert(1)>}$`)
  assert.match(failure, /data-math-fallback="syntax"/)
  assert.doesNotMatch(failure, /<strong>|<img\b|<script\b/)
  assert.match(failure, /&lt;img/)

  const display = render(String.raw`$$\unknown{# heading <script>alert(1)</script>}$$` + '\n# after')
  assert.match(display, /data-math-fallback="syntax"/)
  assert.doesNotMatch(display, /<strong>|<script\b/)
  assert.equal((display.match(/<h1>/g) || []).length, 1)
  assert.match(display, /<h1>after<\/h1>$/)

  assert.match(render('$a < b$'), /<mo>&lt;<\/mo>/)
})

test('the code copy contract is unchanged beside rendered formulas', () => {
  const chatCopy = require('../public/chat-copy.js')
  const renderCopy = boundedMarkdown({ browser: true, globals: { katex, DshChatCopy: chatCopy } })
  const html = renderCopy('```js\nconst x = "$x$"\n```\n\n$\\frac{1}{2}$', {
    copyCode: true,
    copyScope: 'flow-1',
    copyCodeLabel: 'Copy code'
  })
  assert.match(html, /<div class="chat-code">/)
  assert.match(html, /data-chat-copy-scope="flow-1"/)
  assert.match(html, /<pre><code>const x = &quot;\$x\$&quot;<\/code><\/pre>/)
  assert.match(html, /<span class="md-math"><span class="katex">/)
  assert.equal((html.match(/<span class="md-math">/g) || []).length, 1)
  assert.equal((html.match(/data-chat-copy-code/g) || []).length, 1)
})

test('a browser without window.katex degrades instead of throwing', () => {
  const html = boundedMarkdown({ browser: true })(String.raw`$x$`)
  assert.match(html, /data-math-fallback="unavailable"/)
  assert.doesNotMatch(html, /<script\b/)
})

test('command, nesting and source-length budgets reject oversized formulas', () => {
  const commands = String.raw`\alpha `.repeat(300)
  const byCommand = render('$' + commands + '$')
  assert.match(byCommand, /data-math-fallback="syntax"/)
  assert.doesNotMatch(byCommand, /<span class="katex"/)

  const byNesting = render('$' + '{'.repeat(40) + 'x' + '}'.repeat(40) + '$')
  assert.match(byNesting, /data-math-fallback="syntax"/)
  assert.doesNotMatch(byNesting, /<span class="katex"/)

  const byLength = render('$' + 'x'.repeat(4200) + '$')
  assert.match(byLength, /data-math-fallback="syntax"/)
  assert.doesNotMatch(byLength, /<span class="katex"/)
})
