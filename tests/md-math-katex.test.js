'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const mdToHtml = require('../public/md.js')
const boundedMarkdown = require('./fixtures/bounded-markdown.cjs')

const katexFile = path.resolve(__dirname, '../public/vendor/katex/katex.min.js')

// The vendored file is loaded as-is. If it is not present yet the positive
// cases are skipped instead of substituting a different engine.
function loadKatex() {
  if (!fs.existsSync(katexFile)) return null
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
const missing = katex ? false : 'public/vendor/katex/katex.min.js is not present'
const render = katex ? boundedMarkdown({ browser: true, globals: { katex } }) : null

test('without the vendored renderer formulas become collapsed escaped source inside the paragraph', () => {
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

test('real KaTeX renders #85 aligned, cases, matrix, text, boxed, scripts and tag formulas', { skip: missing }, () => {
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

test('real KaTeX blocks unsafe trust commands and keeps injected markup inert', { skip: missing }, () => {
  const formulas = [
    String.raw`$\href{javascript:alert(1)}{click}$`,
    String.raw`$\url{https://example.com}$`,
    String.raw`$\htmlStyle{color:red}{x}$`,
    String.raw`$\htmlClass{evil}{x}$`,
    String.raw`$\includegraphics{https://example.com/a.png}$`
  ]
  for (const source of formulas) {
    const html = render(source)
    assert.match(html, /data-math-fallback="syntax"/, source)
    assert.doesNotMatch(html, /<a\b|<img\b|<iframe\b|<script\b/, source)
    assert.doesNotMatch(html, /href="javascript:|style="color:red"|class="evil"/, source)
  }
})

test('real KaTeX bounds macro expansion, sizes and cross-expression macros', { skip: missing }, () => {
  const recursive = render(String.raw`$\def\loop{\loop}\loop$`)
  assert.match(recursive, /data-math-fallback="syntax"/)
  const huge = render(String.raw`$\rule{500em}{500em}$`)
  assert.match(huge, /data-math-fallback="syntax"/)
  assert.doesNotMatch(huge, /width:\s*500em|height:\s*500em/)

  const first = render(String.raw`$\def\leak{secret}\leak$`)
  assert.match(first, /<span class="md-math"><span class="katex">/)
  assert.doesNotMatch(first, /data-math-fallback/)
  const second = render(String.raw`$\leak$`)
  assert.match(second, /data-math-fallback="syntax"/)
  assert.doesNotMatch(second, /secret/)
})

test('real KaTeX leaves code, prices, links and streamed prefixes intact', { skip: missing }, () => {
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
