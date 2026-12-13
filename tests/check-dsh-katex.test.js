'use strict'

const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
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
  const source = 'const _ver="0.18.7",_tree={Span:class{}},_api={version:_ver,render:()=>{},renderToString:()=>"",ParseError:class extends Error{},SETTINGS_SCHEMA:{},__parse:()=>{},__renderToDomTree:()=>{},__renderToHTMLTree:()=>{},__setFontMetrics:()=>{},__defineSymbol:()=>{},__defineFunction:()=>{},__defineMacro:()=>{},__domTree:_tree};export default _api;'
  assert.deepEqual(extractKatexVersions(source), ['0.18.7'])
  const { dir, file } = fixture('vendor-constant.js', source)
  assert.equal((await checkKatex(file)).target, '0.18.7')
  assert.equal((await checkKatex(file.split(path.sep).join('/'))).target, '0.18.7')
  assert.equal(run([dir]).status, 1)
  assert.deepEqual(extractKatexVersions('var api={version:missing,render(){},renderToString(){},ParseError:class{},SETTINGS_SCHEMA:{},__parse(){}};'), [])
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
