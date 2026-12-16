'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const PUBLIC = path.join(ROOT, 'public')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const clean = source => source.replace(/\?dsr-build=[a-f0-9]{64}/g, '')

function htmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? htmlFiles(full) : entry.name.endsWith('.html') ? [full] : []
  })
}

function tags(html, name) {
  return [...html.matchAll(new RegExp('<' + name + '\\b[^>]*>', 'g'))].map(match => match[0])
}

function localPrefix(file) {
  const relative = path.relative(path.dirname(file), PUBLIC).replaceAll('\\', '/')
  return relative ? relative + '/' : ''
}

test('every page that loads md.js loads the bundled KaTeX first, with build fingerprints', () => {
  const pages = htmlFiles(PUBLIC)
    .filter(file => /<script\b[^>]*\bsrc="[^"]*md\.js[^"]*"/.test(clean(fs.readFileSync(file, 'utf8'))))
  assert.deepEqual(
    pages.map(file => path.relative(PUBLIC, file).replaceAll('\\', '/')).sort(),
    ['desktop/desktop.html', 'index.html']
  )

  for (const file of pages) {
    const rawHtml = fs.readFileSync(file, 'utf8')
    const html = clean(rawHtml)
    const prefix = localPrefix(file)
    const hrefs = tags(html, 'link').map(tag => tag.match(/\bhref="([^"]+)"/)?.[1] || '')
    const scripts = tags(html, 'script').filter(tag => /\bsrc="/.test(tag))
    const sources = scripts.map(tag => tag.match(/\bsrc="([^"]+)"/)?.[1] || '')
    const katexCss = hrefs.indexOf(prefix + 'vendor/katex/katex.min.css')
    const pageCss = hrefs.findIndex(href => href === prefix + 'styles.css' || href === 'desktop.css')
    const katexJs = sources.indexOf(prefix + 'vendor/katex/katex.min.js')
    const mdJs = sources.findIndex(src => src === prefix + 'md.js')

    assert.notEqual(katexCss, -1, path.relative(ROOT, file))
    assert.notEqual(katexJs, -1, path.relative(ROOT, file))
    assert.notEqual(mdJs, -1, path.relative(ROOT, file))
    assert.ok(katexCss < pageCss, 'KaTeX CSS must precede page CSS in ' + path.relative(ROOT, file))
    assert.ok(katexJs < mdJs, 'KaTeX JS must precede md.js in ' + path.relative(ROOT, file))
    assert.match(scripts[katexJs], /\bdefer\b/)
    assert.match(scripts[mdJs], /\bdefer\b/)

    for (const url of [...hrefs, ...sources].filter(url => /katex/i.test(url))) {
      assert.doesNotMatch(url, /^(?:[a-z]+:|\/\/)/i, 'KaTeX must stay local: ' + url)
    }
    const rawKatexUrls = [...tags(rawHtml, 'link'), ...tags(rawHtml, 'script')]
      .map(tag => tag.match(/\b(?:href|src)="([^"]+)"/)?.[1] || '')
      .filter(url => /katex/i.test(url))
    assert.equal(rawKatexUrls.length, 2, path.relative(ROOT, file))
    for (const url of rawKatexUrls) {
      assert.match(url, /\?dsr-build=[a-f0-9]{64}$/, 'missing build fingerprint: ' + url)
    }
  }
})

test('mobile and desktop styles handle KaTeX inline, display and readable fallbacks', () => {
  for (const relative of ['public/styles.css', 'public/desktop/desktop.css']) {
    const css = clean(read(relative))
    assert.match(css, /\.md-math-block\s*\{[^}]*overflow-x:\s*auto/, relative)
    assert.match(css, /\.md-math-block \.katex-display > \.katex\s*\{[^}]*width:\s*max-content[^}]*min-width:\s*100%[^}]*margin:\s*0 auto[^}]*text-align:\s*center/, relative)
    assert.match(css, /(?:\.msg|\.ds-msg) \.katex[^{]*\{[^}]*color:\s*inherit[^}]*line-height:\s*1\.2/, relative)
    assert.match(css, /\.md-math-fallback-inline\s*\{[^}]*display:\s*inline/, relative)
    assert.match(css, /\.md-math-toggle:checked ~ \.md-math-source\s*\{[^}]*display:\s*inline/, relative)
    assert.match(css, /\.md-math-block-fallback\s*\{[^}]*overflow:\s*visible/, relative)
    assert.match(css, /\.md-math-block-fallback > \.md-math-fallback:not\(\[open\]\) > \.md-math-source\s*\{[^}]*display:\s*none/, relative)
    assert.match(css, /\.md-math-block-fallback > \.md-math-fallback\[open\] > \.md-math-source\s*\{[^}]*display:\s*block/, relative)
    assert.match(css, /\.md-math-source\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/, relative)
    assert.doesNotMatch(css, /\.md-math-block math\b/, relative)
  }
  assert.match(clean(read('public/desktop/desktop.css')), /\.ds-msg:has\(\.katex-display\)\s*\{\s*width:\s*100%;?\s*\}/)
})

test('usage docs describe local KaTeX, copyable examples and the supported subset', () => {
  const docs = read('docs/usage.md')
  const start = docs.indexOf('### 数学公式')
  const end = docs.indexOf('### 思考过程机器翻译', start)
  assert.notEqual(start, -1)
  assert.ok(end > start)
  const section = docs.slice(start, end)

  assert.match(section, /vendor\/katex\/katex\.min\.css/)
  assert.match(section, /vendor\/katex\/katex\.min\.js/)
  assert.match(section, /不使用 CDN/)
  assert.match(section, /不会在运行时联网下载/)
  assert.match(section, /\\begin\{aligned\}/)
  assert.match(section, /\\text\{总\}/)
  assert.match(section, /不是完整 LaTeX/)
  assert.match(section, /\\usepackage/)
  assert.match(section, /harmonyos-next/)
  assert.match(section, /长公式可横滑/)
  assert.doesNotMatch(section, /原生 MathML/)
})
