'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const DIR = path.join(ROOT, 'public', 'vendor', 'katex')
const VERSION = '0.19.1'
const SHA256 = {
  'katex.min.js': 'fa140498b8cfc8302cbe5e7cb1bdbc1f952bc38b3fa258ede09e73edbf9a74bc',
  'katex.min.css': '00e0b094171b07f58422075f469b4feac2b2f7bce1aeec943c08da4d697f4dcf',
  LICENSE: '766ccc1f306c885aa45542a9846bbd0a505b27a0374f146778171c2254ce18e3'
}

test('内置 KaTeX 版本、JS/CSS/字体/许可齐全且 CSS 引用全部有效', () => {
  for (const [name, expected] of Object.entries(SHA256)) {
    const file = path.join(DIR, name)
    assert.ok(fs.existsSync(file), name)
    const bytes = fs.readFileSync(file)
    // Git 可能在 Windows 检出时把文本换成 CRLF；按规范化内容校验，避免误报。
    const normalized = bytes.toString('utf8').replaceAll('\r\n', '\n')
    assert.equal(crypto.createHash('sha256').update(normalized).digest('hex'), expected, name)
  }

  const js = fs.readFileSync(path.join(DIR, 'katex.min.js'), 'utf8')
  assert.match(js, /version:"0\.19\.1"/)
  const css = fs.readFileSync(path.join(DIR, 'katex.min.css'), 'utf8')
  assert.doesNotMatch(css, /https?:\/\//, 'CSS 不得引用远程资源')

  const refs = [...css.matchAll(/url\((['"]?)([^)'"]+)\1\)/g)].map(match => match[2])
  assert.ok(refs.length > 0, 'CSS 应引用字体')
  const fontFiles = fs.readdirSync(path.join(DIR, 'fonts')).sort()
  const referenced = [...new Set(refs.map(ref => {
    assert.match(ref, /^fonts\/[A-Za-z0-9_.-]+\.(?:ttf|woff2?)$/, ref)
    return ref.slice('fonts/'.length)
  }))].sort()
  assert.deepEqual(referenced, fontFiles, '字体目录必须与 CSS 引用一一对应')
  for (const name of fontFiles) assert.ok(fs.statSync(path.join(DIR, 'fonts', name)).size > 0, name)

  const license = fs.readFileSync(path.join(DIR, 'LICENSE'), 'utf8')
  assert.match(license, /MIT License/)
  assert.match(license, /Khan Academy and other contributors/)
  const readme = fs.readFileSync(path.join(DIR, 'README.md'), 'utf8')
  assert.match(readme, new RegExp(VERSION.replaceAll('.', '\\.')))
  assert.match(readme, /registry\.npmjs\.org\/katex\/-\/katex-0\.19\.1\.tgz/)
  assert.match(readme, /sha512-jG8uKntjSEcm2EpQOh0XturpPuuC9r3Sq5HLHdsFdWZT27E672SF19QEi\+of0\/YeOy15lDgRhKvr5614uRrEfA==/)
})
