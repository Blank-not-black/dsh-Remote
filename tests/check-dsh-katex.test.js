'use strict'

const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const SCRIPT = path.join(ROOT, 'scripts', 'check-dsh-katex.mjs')
const MODULE = import('../scripts/check-dsh-katex.mjs')
const TEMP = []

after(() => {
  for (const dir of TEMP) fs.rmSync(dir, { recursive: true, force: true })
})

function bundle(version, extra = '') {
  return `var katex={version:"${version}",render:function(){},renderToString:function(){},ParseError:function(){},SETTINGS_SCHEMA:{},__parse:function(){},__renderToDomTree:function(){},__renderToHTMLTree:function(){},__defineSymbol:function(){},__defineFunction:function(){},__setFontMetrics:function(){}};${extra}`
}

function constantBundle(version) {
  return `const _ver="${version}",_tree={Span:class{}},_api={version:_ver,render:()=>{},renderToString:()=>"",ParseError:class extends Error{},SETTINGS_SCHEMA:{},__parse:()=>{},__renderToDomTree:()=>{},__renderToHTMLTree:()=>{},__setFontMetrics:()=>{},__defineSymbol:()=>{},__defineFunction:()=>{},__defineMacro:()=>{},__domTree:_tree};export default _api;`
}

// Desktop 0.3.0-rc.1 shape: KaTeX bundled into the UI primitives client entry,
// minified to shorthand properties with the version bound via a template literal.
function clientBundle(version, cssVersion = version) {
  return 'var version=`' + version + '`;' +
    'var __domTree={Span:class{}};' +
    'var katex={version,render,renderToString,ParseError,SETTINGS_SCHEMA,' +
    '__parse:generateParseTree,__renderToDomTree:renderToDomTree,' +
    '__renderToHTMLTree:renderToHTMLTree,__setFontMetrics:setFontMetrics,' +
    '__defineSymbol,__defineFunction,__domTree};' +
    'const styles=`.katex .katex-version:after{content:"' + cssVersion + '"}`;'
}

const ASAR_PARTS = ['dsh', 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets']
const CLIENT_PARTS = ['dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-primitives', 'lib']

function asarFixture(entries, pathParts = ASAR_PARTS, extras = []) {
  const dir = tempDir()
  const data = []
  let offset = 0
  const root = { files: {} }
  for (const group of [{ entries, pathParts }, ...extras]) {
    let node = root
    for (const part of group.pathParts) {
      node.files[part] ||= { files: {} }
      node = node.files[part]
    }
    for (const { name, source, entry = {} } of group.entries) {
      const bytes = Buffer.from(source)
      const hash = crypto.createHash('sha256').update(bytes).digest('hex')
      node.files[name] = {
        size: bytes.length,
        offset: String(offset),
        integrity: { algorithm: 'SHA256', hash, blockSize: 4 * 1024 * 1024, blocks: [hash] },
        ...entry
      }
      data.push(bytes)
      offset += bytes.length
    }
  }

  const json = Buffer.from(JSON.stringify(root))
  const padding = (4 - ((8 + json.length) % 4)) % 4
  const header = Buffer.alloc(8 + json.length + padding)
  header.writeUInt32LE(header.length - 4, 0)
  header.writeUInt32LE(json.length, 4)
  json.copy(header, 8)
  const prefix = Buffer.alloc(8)
  prefix.writeUInt32LE(4, 0)
  prefix.writeUInt32LE(header.length, 4)

  const file = path.join(dir, 'app.asar')
  fs.writeFileSync(file, Buffer.concat([prefix, header, ...data]))
  return { dir, file }
}

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-katex-check-'))
  TEMP.push(dir)
  return dir
}

function fixture(name, source) {
  const dir = tempDir()
  const file = path.join(dir, name)
  fs.writeFileSync(file, source)
  return { dir, file }
}

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', windowsHide: true })
}

test('真实内置资源从 katex.min.js 读出 0.19.1 并与自身同版', async () => {
  const { checkKatex } = await MODULE
  const dir = path.join(ROOT, 'public', 'vendor', 'katex')
  const result = await checkKatex(dir)
  assert.equal(result.current.version, '0.19.1')
  assert.equal(result.target, '0.19.1')
  assert.equal(result.status, 'same')
  assert.ok(result.files.some(file => file.endsWith('katex.min.js')))

  const cli = run([dir])
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /内置 KaTeX: 0\.19\.1/)
  assert.match(cli.stdout, /结果: 相同/)
})

test('vendor*.js 异版返回差异，同版返回一致，且不修改文件', async () => {
  const { checkKatex } = await MODULE
  const older = fixture('vendor-BUMdD3V7.js', bundle('0.18.7'))
  const before = fs.readFileSync(older.file)
  const result = await checkKatex(older.file)
  assert.equal(result.current.version, '0.19.1')
  assert.equal(result.target, '0.18.7')
  assert.equal(result.status, 'different')
  assert.ok(fs.readFileSync(older.file).equals(before))

  const cli = run([older.file])
  assert.equal(cli.status, 1, cli.stderr)
  assert.match(cli.stdout, /目标 KaTeX: 0\.18\.7（vendor-BUMdD3V7\.js）/)
  assert.match(cli.stdout, /结果: 不同/)
  assert.equal(cli.stderr, '')

  const same = fixture('vendor-same.js', bundle('0.19.1'))
  const sameCli = run([same.dir])
  assert.equal(sameCli.status, 0, sameCli.stderr)
  assert.match(sameCli.stdout, /结果: 相同/)
})

test('dist/assets 只采纳有完整 KaTeX 证据的 vendor 文件', async () => {
  const { checkKatex } = await MODULE
  const dir = tempDir()
  fs.writeFileSync(path.join(dir, 'vendor-other.js'), 'const lib={version:"0.18.7",render(){},renderToString(){},ParseError:class{}};')
  fs.writeFileSync(path.join(dir, 'vendor-katex.js'), bundle('0.18.7'))
  const result = await checkKatex(dir)
  assert.equal(result.target, '0.18.7')
  assert.equal(result.status, 'different')
  assert.deepEqual(result.files.map(file => path.basename(file)), ['vendor-katex.js'])
})

test('普通 version 字符串、无关库和分离的碎片均不误报', async () => {
  const { extractKatexVersions, checkKatex } = await MODULE
  const sources = [
    'const metadata={version:"0.18.7"};',
    'const lib={version:"0.18.7",render(){},renderToString(){},ParseError:class{}};',
    'const metadata={version:"0.18.7"};const renderer={renderToString(){},ParseError:class{},SETTINGS_SCHEMA:{},__parse(){}};'
  ]
  for (const source of sources) {
    assert.deepEqual(extractKatexVersions(source), [])
    const { file } = fixture('vendor-unrelated.js', source)
    const result = await checkKatex(file)
    assert.equal(result.status, 'unknown')
    assert.equal(result.target, null)
    assert.match(result.reason, /未发现 KaTeX/)
  }
})

test('同文件或不同 vendor 文件出现多版本时返回未知而不是猜一个', async () => {
  const { checkKatex } = await MODULE
  const multi = fixture('vendor-multi.js', bundle('0.18.7') + bundle('0.18.8') + 'var other={version:"9.9.9"};')
  const result = await checkKatex(multi.file)
  assert.equal(result.status, 'unknown')
  assert.equal(result.target, null)
  assert.deepEqual(result.versions.sort(), ['0.18.7', '0.18.8'])
  assert.match(result.reason, /多个 KaTeX 版本/)

  const cli = run([multi.file])
  assert.equal(cli.status, 2, cli.stderr)
  assert.match(cli.stdout, /目标 KaTeX: 未知（检出多个 KaTeX 版本: 0\.18\.7, 0\.18\.8）/)
  assert.match(cli.stdout, /结果: 未知/)

  const dir = tempDir()
  fs.writeFileSync(path.join(dir, 'vendor-a.js'), bundle('0.18.7'))
  fs.writeFileSync(path.join(dir, 'vendor-b.js'), bundle('0.18.8'))
  assert.equal((await checkKatex(dir)).status, 'unknown')
})

test('版本常量再被导出对象引用的真实形态也可识别，路径分隔符不敏感', async () => {
  const { extractKatexVersions, checkKatex } = await MODULE
  // Minimal self-authored fixture for the shape seen in the public Desktop bundle.
  const source = constantBundle('0.18.7')
  assert.deepEqual(extractKatexVersions(source), ['0.18.7'])
  const { dir, file } = fixture('vendor-constant.js', source)
  assert.equal((await checkKatex(file)).target, '0.18.7')
  assert.equal((await checkKatex(file.split(path.sep).join('/'))).target, '0.18.7')
  assert.equal(run([dir]).status, 1)
  assert.deepEqual(extractKatexVersions('var api={version:missing,render(){},renderToString(){},ParseError:class{},SETTINGS_SCHEMA:{},__parse(){}};'), [])
})

test('显式 app.asar 只在内存读取目标公开 vendor 文件，不落盘', async () => {
  const { checkKatex } = await MODULE
  const { dir, file } = asarFixture([{ name: 'vendor-BUMdD3V7.js', source: constantBundle('0.18.7') }])
  const result = await checkKatex(file)
  assert.equal(result.current.version, '0.19.1')
  assert.equal(result.target, '0.18.7')
  assert.equal(result.status, 'different')
  assert.deepEqual(result.files, ['vendor-BUMdD3V7.js'])
  assert.deepEqual(fs.readdirSync(dir), ['app.asar'])

  const cli = run([file])
  assert.equal(cli.status, 1, cli.stderr)
  assert.match(cli.stdout, /目标 KaTeX: 0\.18\.7（vendor-BUMdD3V7\.js）/)
  assert.match(cli.stdout, /结果: 不同/)
})

test('app.asar 的非法目标结构保守返回未知', async () => {
  const { checkKatex } = await MODULE
  const source = bundle('0.18.7')
  const bad = [
    { name: 'vendor-offset.js', source, entry: { offset: '999999999' } },
    { name: 'vendor-link.js', source, entry: { link: '../other.js' } },
    { name: 'vendor-unpacked.js', source, entry: { unpacked: true } },
    { name: 'vendor-oversize.js', source, entry: { size: 9 * 1024 * 1024 } },
    { name: 'vendor-directory.js', source, entry: { files: {} } },
    { name: 'vendor-hash.js', source, entry: { integrity: { algorithm: 'SHA256', hash: '0'.repeat(64) } } }
  ]
  for (const item of bad) {
    const result = await checkKatex(asarFixture([item]).file)
    assert.equal(result.status, 'unknown')
    assert.equal(result.target, null)
    assert.match(result.reason, /偏移|链接|unpacked|大小|结构|完整性/)
  }
  const nonTarget = asarFixture([{ name: 'vendor-other.js', source }], ['dsh', 'node_modules', '@deepseek-ai', 'other', 'dist', 'assets'])
  const result = await checkKatex(nonTarget.file)
  assert.equal(result.status, 'unknown')
  assert.match(result.reason, /目标路径/)
  const cli = run([nonTarget.file])
  assert.equal(cli.status, 2, cli.stderr)
  assert.match(cli.stdout, /目标 KaTeX: 未知/)
})

test('只读扫描，不执行目标 JavaScript', async () => {
  const { checkKatex } = await MODULE
  delete globalThis.__dsh_katex_check_executed
  const { file } = fixture('vendor-side-effect.js', 'globalThis.__dsh_katex_check_executed=true;' + bundle('0.18.7'))
  const result = await checkKatex(file)
  assert.equal(result.target, '0.18.7')
  assert.equal(globalThis.__dsh_katex_check_executed, undefined)
  assert.equal(run([file]).status, 1)
  assert.equal(globalThis.__dsh_katex_check_executed, undefined)
  delete globalThis.__dsh_katex_check_executed
})

test('缺失路径、非 vendor 文件、空目录和缺参均报错退出', async () => {
  const { checkKatex } = await MODULE
  const dir = tempDir()
  await assert.rejects(checkKatex(path.join(dir, 'missing')), /ENOENT/)
  const bundleFile = path.join(dir, 'bundle.js')
  fs.writeFileSync(bundleFile, bundle('0.18.7'))
  await assert.rejects(checkKatex(bundleFile), /只接受/)
  const empty = path.join(dir, 'empty')
  fs.mkdirSync(empty)
  await assert.rejects(checkKatex(empty), /未找到/)
  await assert.rejects(checkKatex(path.join(dir, 'app.asar', 'dist', 'assets')), /asar/)

  const noArg = run([])
  assert.equal(noArg.status, 2)
  assert.match(noArg.stderr, /用法:/)
  const wrong = run([bundleFile])
  assert.equal(wrong.status, 2)
  assert.match(wrong.stderr, /只接受/)
})

test('Desktop 0.3 新布局从 client.js 的 JS 导出对象读出唯一版本', async () => {
  const { extractKatexVersions, checkKatex } = await MODULE
  const source = clientBundle('0.18.7')
  assert.deepEqual(extractKatexVersions(source), ['0.18.7'])
  assert.deepEqual(
    extractKatexVersions('var version="0.18.7";var katex={version,render,renderToString,ParseError,SETTINGS_SCHEMA,__parse:parse};'),
    ['0.18.7']
  )
  assert.deepEqual(extractKatexVersions('var katex={version,render,renderToString,ParseError,SETTINGS_SCHEMA,__parse:parse};'), [])

  const { dir, file } = asarFixture([{ name: 'client.js', source }], CLIENT_PARTS)
  const result = await checkKatex(file)
  assert.equal(result.current.version, '0.19.1')
  assert.equal(result.target, '0.18.7')
  assert.equal(result.status, 'different')
  assert.deepEqual(result.files, ['client.js'])
  assert.deepEqual(fs.readdirSync(dir), ['app.asar'])

  const cli = run([file])
  assert.equal(cli.status, 1, cli.stderr)
  assert.match(cli.stdout, /目标 KaTeX: 0\.18\.7（client\.js）/)
  assert.match(cli.stdout, /结果: 不同/)
  assert.equal(cli.stderr, '')
})

test('新版内嵌 CSS 版本不作为 JS 版本，JS 证据优先', async () => {
  const { extractKatexVersions, checkKatex } = await MODULE
  const cssOnly = 'const styles=`.katex .katex-version:after{content:"0.18.7"}`;'
  assert.deepEqual(extractKatexVersions(cssOnly), [])

  const cssFixture = asarFixture([{ name: 'client.js', source: cssOnly }], CLIENT_PARTS)
  const cssResult = await checkKatex(cssFixture.file)
  assert.equal(cssResult.status, 'unknown')
  assert.equal(cssResult.target, null)
  assert.match(cssResult.reason, /未发现 KaTeX/)
  const cssCli = run([cssFixture.file])
  assert.equal(cssCli.status, 2, cssCli.stderr)
  assert.match(cssCli.stdout, /目标 KaTeX: 未知/)

  // 同一 client.js 中 CSS 写着另一个版本时，只采纳 JS 导出对象的版本。
  const mixed = asarFixture([{ name: 'client.js', source: clientBundle('0.18.7', '0.19.1') }], CLIENT_PARTS)
  const mixedResult = await checkKatex(mixed.file)
  assert.equal(mixedResult.target, '0.18.7')
  assert.deepEqual(mixedResult.versions, ['0.18.7'])
})

test('新版 app.asar 目标结构非法、缺失或名称不符时保守返回未知', async () => {
  const { checkKatex } = await MODULE
  const source = clientBundle('0.18.7')
  const bad = [
    { entry: { offset: '999999999' }, reason: /偏移/ },
    { entry: { link: '../client.js' }, reason: /链接/ },
    { entry: { unpacked: true }, reason: /unpacked/ },
    { entry: { size: 9 * 1024 * 1024 }, reason: /大小/ },
    { entry: { files: {} }, reason: /结构/ },
    { entry: { integrity: { algorithm: 'SHA256', hash: '0'.repeat(64) } }, reason: /完整性/ }
  ]
  for (const item of bad) {
    const result = await checkKatex(asarFixture([{ name: 'client.js', source, entry: item.entry }], CLIENT_PARTS).file)
    assert.equal(result.status, 'unknown')
    assert.equal(result.target, null)
    assert.match(result.reason, item.reason)
  }

  const empty = asarFixture([], CLIENT_PARTS)
  const emptyResult = await checkKatex(empty.file)
  assert.equal(emptyResult.status, 'unknown')
  assert.equal(emptyResult.target, null)
  assert.match(emptyResult.reason, /目标路径/)
  const emptyCli = run([empty.file])
  assert.equal(emptyCli.status, 2, emptyCli.stderr)
  assert.match(emptyCli.stdout, /目标 KaTeX: 未知/)

  const other = asarFixture([{ name: 'client.other.js', source }], CLIENT_PARTS)
  assert.equal((await checkKatex(other.file)).status, 'unknown')
})

test('新旧布局并存时合并 JS 证据，版本冲突返回未知', async () => {
  const { checkKatex } = await MODULE
  const same = asarFixture(
    [{ name: 'vendor-legacy.js', source: bundle('0.18.7') }],
    ASAR_PARTS,
    [{ pathParts: CLIENT_PARTS, entries: [{ name: 'client.js', source: clientBundle('0.18.7') }] }]
  )
  const sameResult = await checkKatex(same.file)
  assert.equal(sameResult.target, '0.18.7')
  assert.equal(sameResult.status, 'different')
  assert.deepEqual(sameResult.files.sort(), ['client.js', 'vendor-legacy.js'])

  const conflict = asarFixture(
    [{ name: 'vendor-legacy.js', source: bundle('0.18.7') }],
    ASAR_PARTS,
    [{ pathParts: CLIENT_PARTS, entries: [{ name: 'client.js', source: clientBundle('0.18.8') }] }]
  )
  const conflictResult = await checkKatex(conflict.file)
  assert.equal(conflictResult.status, 'unknown')
  assert.equal(conflictResult.target, null)
  assert.match(conflictResult.reason, /多个 KaTeX 版本/)
})

test('新版解包的 lib 目录、包根目录和 client.js 文件均可直接检查', async () => {
  const { checkKatex } = await MODULE
  const lib = tempDir()
  fs.writeFileSync(path.join(lib, 'client.js'), clientBundle('0.18.7'))
  assert.equal((await checkKatex(lib)).target, '0.18.7')
  assert.equal((await checkKatex(path.join(lib, 'client.js'))).target, '0.18.7')

  const pkg = tempDir()
  fs.mkdirSync(path.join(pkg, 'lib'))
  fs.writeFileSync(path.join(pkg, 'lib', 'client.js'), clientBundle('0.18.7'))
  assert.equal((await checkKatex(pkg)).target, '0.18.7')
  assert.equal(run([lib]).status, 1)
})
