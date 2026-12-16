'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const DIR = path.join(ROOT, 'public', 'vendor', 'katex')
const MIRROR = path.join(ROOT, 'packages', 'plugin', 'public', 'vendor', 'katex')
const SCRIPT = path.join(ROOT, 'scripts', 'katex-vendor.mjs')
const modulePromise = import('../scripts/katex-vendor.mjs')
const BASE_VERSION = JSON.parse(fs.readFileSync(path.join(DIR, 'upstream.json'), 'utf8')).version
const NEXT_VERSION = '0.20.0'
const HAS_TAR = spawnSync('tar', ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0

function normalized(bytes) {
  return bytes.toString('utf8').replaceAll('\r\n', '\n')
}

function sha256(bytes, text) {
  return crypto.createHash('sha256').update(text ? normalized(bytes) : bytes).digest('hex')
}

function sriOf(file) {
  return 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64')
}

function hexOf(file, algorithm) {
  return crypto.createHash(algorithm).update(fs.readFileSync(file)).digest('hex')
}

function walkTree(dir, visit) {
  const base = dir
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name)
      const name = path.relative(base, file).split(path.sep).join('/')
      if (entry.isDirectory()) walk(file)
      else visit(name, file)
    }
  }
  walk(dir)
}

function hashTree(dir) {
  const result = {}
  walkTree(dir, (name, file) => {
    result[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  })
  return result
}

function snapshotTree(dir) {
  const result = {}
  walkTree(dir, (name, file) => {
    result[name] = {
      sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      mtimeMs: fs.statSync(file).mtimeMs,
    }
  })
  return result
}

function copyDir(from, to) {
  fs.rmSync(to, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.cpSync(from, to, { recursive: true })
}

function reorderManifest(dir) {
  const file = path.join(dir, 'upstream.json')
  const source = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({
    files: Object.fromEntries(Object.entries(source.files).reverse()),
    upstream: { ...source.upstream },
    license: source.license,
    version: source.version,
    description: source.description,
  }, null, 2) + '\n')
}

function tempDir(t, prefix = 'dsh-katex-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

function tempWorkspace(t) {
  const root = tempDir(t)
  copyDir(DIR, path.join(root, 'public', 'vendor', 'katex'))
  copyDir(DIR, path.join(root, 'packages', 'plugin', 'public', 'vendor', 'katex'))
  return root
}

function invoke(run, root, args) {
  const stdout = []
  const stderr = []
  const status = run(args, {
    root,
    out: value => stdout.push(String(value)),
    err: value => stderr.push(String(value)),
  })
  return { status, stdout: stdout.join('\n'), stderr: stderr.join('\n') }
}

function makePackage(baseDir, version, options = {}) {
  const pkg = path.join(baseDir, 'package')
  const dist = path.join(pkg, 'dist')
  fs.rmSync(pkg, { recursive: true, force: true })
  fs.mkdirSync(dist, { recursive: true })
  fs.copyFileSync(path.join(DIR, 'katex.min.js'), path.join(dist, 'katex.min.js'))
  fs.copyFileSync(path.join(DIR, 'katex.min.css'), path.join(dist, 'katex.min.css'))
  fs.cpSync(path.join(DIR, 'fonts'), path.join(dist, 'fonts'), { recursive: true })
  fs.copyFileSync(path.join(DIR, 'LICENSE'), path.join(pkg, 'LICENSE'))
  const jsFile = path.join(dist, 'katex.min.js')
  const jsVersion = options.jsVersion || version
  fs.writeFileSync(jsFile, fs.readFileSync(jsFile, 'utf8').replace(/version:"[^"]+"/, `version:"${jsVersion}"`))
  if (options.cssAppend) fs.appendFileSync(path.join(dist, 'katex.min.css'), options.cssAppend)
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: options.packageName || 'katex',
    version: options.packageVersion || version,
    license: 'MIT',
  }, null, 2))
  for (const name of options.remove || []) fs.rmSync(path.join(pkg, name), { recursive: true, force: true })
  return pkg
}

function makeTarball(baseDir, name = 'katex.tgz') {
  const file = path.join(baseDir, name)
  const result = spawnSync('tar', ['-czf', file, '-C', baseDir, 'package'], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  return file
}

test('清单、真实资源和插件镜像一致，默认核对只读', async () => {
  const { inspectDistribution } = await modulePromise
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'upstream.json'), 'utf8'))
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.upstream.tarball, `https://registry.npmjs.org/katex/-/katex-${manifest.version}.tgz`)
  assert.match(manifest.upstream.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/)
  assert.equal(Buffer.from(manifest.upstream.integrity.slice('sha512-'.length), 'base64').length, 64)
  assert.match(manifest.upstream.shasum, /^[a-f0-9]{40}$/)
  assert.match(manifest.upstream.sha256, /^[a-f0-9]{64}$/)

  for (const [name, meta] of Object.entries(manifest.files)) {
    const file = path.join(DIR, name)
    assert.ok(fs.existsSync(file), name)
    assert.equal(sha256(fs.readFileSync(file), !name.startsWith('fonts/')), meta.sha256, name)
  }
  assert.deepEqual(
    Object.keys(hashTree(DIR)).sort(),
    [...Object.keys(manifest.files), 'README.md', 'upstream.json'].sort()
  )

  const js = fs.readFileSync(path.join(DIR, 'katex.min.js'), 'utf8')
  assert.match(js, new RegExp('version:"' + manifest.version.replaceAll('.', '\\.') + '"'))
  const css = fs.readFileSync(path.join(DIR, 'katex.min.css'), 'utf8')
  assert.doesNotMatch(css, /(?:https?:)?\/\//i)
  const refs = [...new Set([...css.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g)].map(match => match[2]))]
  assert.ok(refs.length > 0)
  for (const ref of refs) assert.match(ref, /^fonts\/[A-Za-z0-9_.-]+\.(?:ttf|woff2?)$/, ref)
  const fonts = fs.readdirSync(path.join(DIR, 'fonts')).sort()
  assert.deepEqual(refs.map(ref => ref.slice('fonts/'.length)).sort(), fonts)

  const license = fs.readFileSync(path.join(DIR, 'LICENSE'), 'utf8')
  assert.match(license, /MIT License/)
  assert.match(license, /Khan Academy and other contributors/)
  const readme = fs.readFileSync(path.join(DIR, 'README.md'), 'utf8')
  for (const value of [
    manifest.version,
    manifest.upstream.tarball,
    manifest.upstream.integrity,
    manifest.upstream.shasum,
    manifest.upstream.sha256,
    'scripts/katex-vendor.mjs',
    '--tgz',
    'tar -xOf',
    'npm run sync-plugin',
  ]) assert.ok(readme.includes(value), value)

  assert.deepEqual(hashTree(MIRROR), hashTree(DIR))

  const before = snapshotTree(DIR)
  const mirrorBefore = snapshotTree(MIRROR)
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, new RegExp('KaTeX ' + manifest.version.replaceAll('.', '\\.')))
  assert.deepEqual(snapshotTree(DIR), before)
  assert.deepEqual(snapshotTree(MIRROR), mirrorBefore)

  const inspected = inspectDistribution(DIR, { version: manifest.version, license: path.join(DIR, 'LICENSE') })
  assert.deepEqual(inspected.files, manifest.files)
})

test('Windows CRLF 与 LF 文本内容一致时只读核对通过', async (t) => {
  const { run } = await modulePromise
  const root = tempWorkspace(t)
  const vendor = path.join(root, 'public', 'vendor', 'katex')
  const mirror = path.join(root, 'packages', 'plugin', 'public', 'vendor', 'katex')
  for (const dir of [vendor, mirror]) {
    for (const name of ['katex.min.js', 'katex.min.css', 'LICENSE', 'README.md', 'upstream.json']) {
      const file = path.join(dir, name)
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n'))
    }
  }
  const checked = invoke(run, root, [])
  assert.equal(checked.status, 0, checked.stderr)
  const source = tempDir(t)
  copyDir(vendor, source)
  const compared = invoke(run, root, ['--from', source])
  assert.equal(compared.status, 0, compared.stderr)
})

test('官方 tgz 更新成功，摘要自动计算，重跑无变化', async (t) => {
  if (!HAS_TAR) return t.skip('system tar unavailable')
  const { run } = await modulePromise
  const root = tempWorkspace(t)
  const vendor = path.join(root, 'public', 'vendor', 'katex')
  const mirror = path.join(root, 'packages', 'plugin', 'public', 'vendor', 'katex')

  const sameBase = tempDir(t)
  const samePackage = makePackage(sameBase, BASE_VERSION)
  const same = invoke(run, root, ['--from', path.join(samePackage, 'dist')])
  assert.equal(same.status, 0, same.stderr)
  assert.match(same.stdout, /No differences/)
  const sameRoot = invoke(run, root, ['--from', samePackage])
  assert.equal(sameRoot.status, 0, sameRoot.stderr)

  const noLicenseBase = tempDir(t)
  const noLicense = makePackage(noLicenseBase, BASE_VERSION, { remove: ['LICENSE'] })
  const missingLicense = invoke(run, root, ['--from', path.join(noLicense, 'dist')])
  assert.equal(missingLicense.status, 1)
  assert.match(missingLicense.stderr, /LICENSE/)
  const explicitLicense = invoke(run, root, ['--from', path.join(noLicense, 'dist'), '--license', path.join(DIR, 'LICENSE')])
  assert.equal(explicitLicense.status, 0, explicitLicense.stderr)

  const packageBase = tempDir(t)
  const pkg = makePackage(packageBase, NEXT_VERSION)
  const tgz = makeTarball(packageBase)
  const integrity = sriOf(tgz)
  const before = snapshotTree(vendor)
  const check = invoke(run, root, ['--from', path.join(pkg, 'dist'), '--version', NEXT_VERSION])
  assert.equal(check.status, 1)
  assert.match(check.stdout, new RegExp(`version ${BASE_VERSION.replaceAll('.', '\\.')} -> ${NEXT_VERSION.replaceAll('.', '\\.')}`))
  assert.deepEqual(snapshotTree(vendor), before)

  const missing = invoke(run, root, ['--tgz', tgz, '--version', NEXT_VERSION, '--write'])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /requires --integrity/)
  assert.deepEqual(snapshotTree(vendor), before)

  const fake = invoke(run, root, ['--tgz', tgz, '--version', NEXT_VERSION, '--integrity', 'sha512-AAAA', '--write'])
  assert.equal(fake.status, 1)
  assert.match(fake.stderr, /invalid --integrity/)
  assert.deepEqual(snapshotTree(vendor), before)

  const wrongSri = 'sha512-' + Buffer.alloc(64, 0).toString('base64')
  const wrong = invoke(run, root, ['--tgz', tgz, '--version', NEXT_VERSION, '--integrity', wrongSri, '--write'])
  assert.equal(wrong.status, 1)
  assert.match(wrong.stderr, /does not match --integrity/)
  assert.deepEqual(snapshotTree(vendor), before)

  const args = ['--tgz', tgz, '--version', NEXT_VERSION, '--integrity', integrity, '--write']
  const updated = invoke(run, root, args)
  assert.equal(updated.status, 0, updated.stderr)
  assert.match(updated.stdout, /Tarball SHA-512, package.json, JS, CSS, fonts and LICENSE verified/)
  assert.match(updated.stdout + updated.stderr, /sync-plugin/)

  const manifest = JSON.parse(fs.readFileSync(path.join(vendor, 'upstream.json'), 'utf8'))
  assert.equal(manifest.version, NEXT_VERSION)
  assert.equal(manifest.upstream.integrity, integrity)
  assert.equal(manifest.upstream.shasum, hexOf(tgz, 'sha1'))
  assert.equal(manifest.upstream.sha256, hexOf(tgz, 'sha256'))
  assert.match(fs.readFileSync(path.join(vendor, 'README.md'), 'utf8'), new RegExp(NEXT_VERSION.replaceAll('.', '\\.')))
  assert.equal(
    fs.readFileSync(path.join(vendor, 'katex.min.js'), 'utf8'),
    fs.readFileSync(path.join(packageBase, 'package', 'dist', 'katex.min.js'), 'utf8')
  )
  assert.match(fs.readFileSync(path.join(vendor, 'katex.min.js'), 'utf8'), new RegExp(`version:"${NEXT_VERSION.replaceAll('.', '\\.')}"`))
  assert.equal(
    fs.readFileSync(path.join(vendor, 'LICENSE'), 'utf8'),
    fs.readFileSync(path.join(packageBase, 'package', 'LICENSE'), 'utf8')
  )
  assert.deepEqual(
    fs.readFileSync(path.join(vendor, 'fonts', 'KaTeX_Main-Regular.woff2')),
    fs.readFileSync(path.join(packageBase, 'package', 'dist', 'fonts', 'KaTeX_Main-Regular.woff2'))
  )
  assert.deepEqual(fs.readdirSync(path.dirname(vendor)).filter(name => name.includes('.bak-')), [])

  const stale = invoke(run, root, [])
  assert.equal(stale.status, 1)
  assert.match(stale.stderr, /mirror|sync-plugin/i)

  copyDir(vendor, mirror)
  const synced = invoke(run, root, [])
  assert.equal(synced.status, 0, synced.stderr)

  // Manifest key order must not turn an identical same-version package into a write.
  reorderManifest(vendor)
  reorderManifest(mirror)
  const reordered = invoke(run, root, [])
  assert.equal(reordered.status, 0, reordered.stderr)

  const rootBefore = snapshotTree(vendor)
  const mirrorBefore = snapshotTree(mirror)
  const again = invoke(run, root, args)
  assert.equal(again.status, 0, again.stderr)
  assert.match(again.stdout, /No changes/)
  assert.deepEqual(snapshotTree(vendor), rootBefore)
  assert.deepEqual(snapshotTree(mirror), mirrorBefore)
})

test('摘要错误、版本不符、包内容缺失和路径穿越都不改写旧文件', async (t) => {
  if (!HAS_TAR) return t.skip('system tar unavailable')
  const { run } = await modulePromise
  const root = tempWorkspace(t)
  const vendor = path.join(root, 'public', 'vendor', 'katex')
  const before = snapshotTree(vendor)
  let index = 0
  const failure = (options, expected, requestVersion = NEXT_VERSION) => {
    const base = tempDir(t)
    makePackage(base, options.version || NEXT_VERSION, options)
    const tgz = makeTarball(base, `case-${index++}.tgz`)
    const result = invoke(run, root, [
      '--tgz', tgz,
      '--version', options.requestVersion || requestVersion,
      '--integrity', sriOf(tgz),
      '--write',
    ])
    assert.equal(result.status, 1, expected + '\n' + result.stdout + result.stderr)
    assert.match(result.stderr, expected)
    assert.deepEqual(snapshotTree(vendor), before)
  }

  failure({ version: BASE_VERSION }, /package\.json version/)
  failure({ jsVersion: BASE_VERSION }, /does not match katex\.min\.js/)
  failure({ packageName: 'not-katex' }, /not the katex package/)
  failure({ remove: ['LICENSE'] }, /package\/LICENSE/)
  failure({ remove: ['dist/katex.min.css'] }, /package\/dist\/katex\.min\.css/)
  failure({ remove: ['dist/fonts/KaTeX_Main-Regular.woff2'] }, /KaTeX_Main-Regular\.woff2/)
  failure({ cssAppend: '\n@font-face{font-family:X;src:url(../../outside.woff2)}\n' }, /invalid font reference/)
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('.katex-')), [])
  assert.deepEqual(fs.readdirSync(path.dirname(vendor)).filter(name => name.includes('.bak-')), [])
})

test('写目标父路径为仓库外链接或 junction 时拒绝更新', async (t) => {
  if (!HAS_TAR) return t.skip('system tar unavailable')
  const { run } = await modulePromise
  const root = tempDir(t)
  const outside = tempDir(t)
  const outsideVendor = path.join(outside, 'vendor')
  copyDir(DIR, outsideVendor)
  fs.mkdirSync(path.join(root, 'public'), { recursive: true })
  const link = path.join(root, 'public', 'vendor')
  try {
    fs.symlinkSync(outsideVendor, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return t.skip('directory links unavailable')
  }
  t.after(() => {
    try {
      fs.unlinkSync(link)
    } catch {}
  })

  const packageBase = tempDir(t)
  makePackage(packageBase, NEXT_VERSION)
  const tgz = makeTarball(packageBase)
  const before = snapshotTree(outsideVendor)
  const result = invoke(run, root, [
    '--tgz', tgz,
    '--version', NEXT_VERSION,
    '--integrity', sriOf(tgz),
    '--write',
  ])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /symlink|junction|null/)
  assert.deepEqual(snapshotTree(outsideVendor), before)
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('.katex-')), [])
})

test('镜像不一致和同版本内容漂移会被拒绝，--from 不可写入', async (t) => {
  const { run } = await modulePromise
  const root = tempWorkspace(t)
  const vendor = path.join(root, 'public', 'vendor', 'katex')
  const mirror = path.join(root, 'packages', 'plugin', 'public', 'vendor', 'katex')
  const before = snapshotTree(vendor)

  fs.appendFileSync(path.join(mirror, 'katex.min.css'), '\n/* stale */\n')
  const badMirror = invoke(run, root, [])
  assert.equal(badMirror.status, 1)
  assert.match(badMirror.stderr, /mirror|sync-plugin/i)
  assert.deepEqual(snapshotTree(vendor), before)

  copyDir(vendor, mirror)
  fs.writeFileSync(path.join(mirror, 'stale-font.woff2'), 'stale')
  const extraMirror = invoke(run, root, [])
  assert.equal(extraMirror.status, 1)
  assert.match(extraMirror.stderr, /stale-font\.woff2/)
  assert.deepEqual(snapshotTree(vendor), before)

  copyDir(vendor, mirror)
  const sourceBase = tempDir(t)
  const source = makePackage(sourceBase, BASE_VERSION, { cssAppend: '\n/* drift */\n' })
  const check = invoke(run, root, ['--from', path.join(source, 'dist')])
  assert.equal(check.status, 1)
  assert.match(check.stdout + check.stderr, /katex\.min\.css/)
  assert.deepEqual(snapshotTree(vendor), before)

  const write = invoke(run, root, ['--from', path.join(source, 'dist'), '--write'])
  assert.equal(write.status, 1)
  assert.match(write.stderr, /--write requires --tgz/)
  assert.deepEqual(snapshotTree(vendor), before)
})
