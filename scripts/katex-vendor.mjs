#!/usr/bin/env node
/* Offline maintenance for the vendored KaTeX under public/vendor/katex.
 *
 * Read-only: no arguments verifies the built-in files/upstream.json/mirror;
 * --from <extracted dir> compares an extracted distribution with the built-in.
 * Update: only a local official npm tarball, with explicit version and SHA-512
 * SRI. The tarball bytes are hashed before fixed members are read with system
 * tar -xOf (stdout only, never extracted). Writes are staged and swapped in.
 * The plugin mirror stays on the existing npm run sync-plugin path.
 */
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(import.meta.url)
const DEFAULT_ROOT = resolve(dirname(SCRIPT), '..')
const VENDOR = ['public', 'vendor', 'katex']
const MIRROR = ['packages', 'plugin', 'public', 'vendor', 'katex']
const MANIFEST = 'upstream.json'
const README = 'README.md'
const SEMVER = /^\d+\.\d+\.\d+$/
const FONT = /^fonts\/[A-Za-z0-9_.-]+\.(?:ttf|woff2?)$/
const FONT_NAME = /^[A-Za-z0-9_.-]+\.(?:ttf|woff2?)$/
const SRI = /^sha512-([A-Za-z0-9+/]+={0,2})$/
const SHA1 = /^[a-f0-9]{40}$/
const SHA256 = /^[a-f0-9]{64}$/
const DESCRIPTION = 'KaTeX browser distribution. SHA-256 hashes cover LF-normalized text files and raw font binaries.'
const UPSTREAM = { repository: 'https://github.com/KaTeX/KaTeX', homepage: 'https://katex.org' }

const fail = message => { throw new Error(message) }
const textOf = bytes => bytes.toString('utf8').replaceAll('\r\n', '\n')
const isText = name => !name.startsWith('fonts/')
const digest = (bytes, text) => createHash('sha256').update(text ? textOf(bytes) : bytes).digest('hex')

function directory(dir, label) {
  let info
  try { info = statSync(dir) } catch { fail(`${label} not found: ${dir}`) }
  if (!info.isDirectory()) fail(`${label} is not a directory: ${dir}`)
  return realpathSync(dir)
}

function regular(file, label) {
  let info
  try { info = lstatSync(file) } catch { fail(`${label} not found: ${file}`) }
  if (info.isSymbolicLink() || !info.isFile()) fail(`${label} must be a regular file: ${file}`)
  return readFileSync(file)
}

function parseSri(value, label = '--integrity') {
  const match = SRI.exec(value)
  if (!match) fail(`invalid ${label}: expected sha512-<base64>`)
  const encoded = match[1]
  if (encoded.length !== 88 || !encoded.endsWith('==')) fail(`invalid ${label}: SHA-512 is 88 base64 characters ending in ==`)
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length !== 64 || bytes.toString('base64') !== encoded) fail(`invalid ${label}: not canonical base64 for 64 bytes`)
  return { bytes, value }
}

function usage() {
  return `Usage:
  node scripts/katex-vendor.mjs
  node scripts/katex-vendor.mjs --from <dir> [--version <x.y.z>] [--license <path>]
  node scripts/katex-vendor.mjs --tgz <katex-x.y.z.tgz> --version <x.y.z> --integrity <sha512-...> --write

  --from <dir>       extracted official package/dist (or package root); read-only comparison
  --tgz <file>       local official npm tarball; requires --write
  --version <x.y.z>  expected version, also checked against package.json and katex.min.js
  --integrity <val>  external expected SHA-512 SRI of the tarball
  --license <path>   LICENSE for --from when it is not in the directory or its parents
  --write            replace public/vendor/katex; requires --tgz

The update reads only fixed tar members with system tar -xOf; it never extracts the archive.`
}

function setOption(options, key, value) {
  if (!value) fail(`--${key} requires a value`)
  options[key] = value
}

function parseArgs(argv) {
  const options = { write: false }
  const values = new Set(['from', 'tgz', 'version', 'license', 'integrity'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--write') options.write = true
    else {
      const inline = /^--([a-z]+)=(.*)$/.exec(arg)
      const key = inline ? inline[1] : arg.slice(2)
      if (inline && values.has(key)) setOption(options, key, inline[2])
      else if (!inline && arg.startsWith('--') && values.has(key)) {
        const value = argv[++i]
        if (value == null || value.startsWith('--')) fail(`missing value for ${arg}`)
        setOption(options, key, value)
      } else fail(`unknown argument: ${arg}`)
    }
  }
  return options
}

function validateManifest(manifest, file) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail(`invalid ${file}`)
  if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) fail(`invalid version in ${file}`)
  if (manifest.license !== 'MIT') fail(`invalid license in ${file}`)
  const upstream = manifest.upstream
  if (!upstream || typeof upstream !== 'object') fail(`missing upstream in ${file}`)
  if (upstream.repository !== UPSTREAM.repository || upstream.homepage !== UPSTREAM.homepage) fail(`invalid upstream in ${file}`)
  if (upstream.tarball !== `https://registry.npmjs.org/katex/-/katex-${manifest.version}.tgz`) fail(`invalid upstream.tarball in ${file}`)
  parseSri(upstream.integrity, `upstream.integrity in ${file}`)
  if (!SHA1.test(upstream.shasum) || !SHA256.test(upstream.sha256)) fail(`invalid upstream hashes in ${file}`)
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) fail(`missing files in ${file}`)
  for (const name of ['katex.min.js', 'katex.min.css', 'LICENSE']) if (!manifest.files[name]) fail(`missing ${name} in ${file}`)
  for (const [name, meta] of Object.entries(manifest.files)) {
    if (name !== 'katex.min.js' && name !== 'katex.min.css' && name !== 'LICENSE' && !FONT.test(name)) fail(`unexpected file in ${file}: ${name}`)
    if (!meta || typeof meta.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(meta.sha256)) fail(`invalid hash for ${name} in ${file}`)
  }
}

function readManifest(root, optional = false) {
  const file = join(root, ...VENDOR, MANIFEST)
  if (!existsSync(file)) {
    if (optional) return null
    fail(`missing ${relative(root, file).split(sep).join('/')}; bootstrap with --tgz <file> --version <x.y.z> --integrity <sha512-...> --write`)
  }
  let manifest
  try { manifest = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { fail(`invalid ${MANIFEST}: ${error.message}`) }
  validateManifest(manifest, MANIFEST)
  return manifest
}

function licensePathFor(assets, source, explicit) {
  if (explicit) {
    const file = resolve(explicit)
    if (!existsSync(file)) fail(`LICENSE not found: ${file}`)
    return file
  }
  const found = [join(assets, 'LICENSE'), join(source, 'LICENSE'), join(dirname(assets), 'LICENSE')].find(existsSync)
  if (!found) fail('upstream LICENSE not found; pass --license <path>')
  return found
}

function fontRefs(css) {
  if (/(?:https?:)?\/\//i.test(css)) fail('katex.min.css references a remote resource')
  const refs = [...css.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g)].map(match => match[2].trim())
  if (!refs.length) fail('katex.min.css references no local fonts')
  const names = new Set()
  for (const ref of refs) {
    if (!FONT.test(ref)) fail(`invalid font reference in katex.min.css: ${ref}`)
    names.add(ref.slice('fonts/'.length))
  }
  return [...names].sort()
}

function validateFont(name, bytes) {
  const signature = bytes.subarray(0, 4).toString('latin1')
  if (name.endsWith('.woff2') && signature !== 'wOF2') fail(`invalid WOFF2 font: ${name}`)
  if (name.endsWith('.woff') && signature !== 'wOFF') fail(`invalid WOFF font: ${name}`)
  if (name.endsWith('.ttf') && bytes.subarray(0, 4).toString('hex') !== '00010000' && signature !== 'true' && signature !== 'ttcf') fail(`invalid TTF font: ${name}`)
}

function validateAssets({ version, js, css, license, fonts }) {
  // Never execute the distribution. The version is read as text and must be
  // unambiguous and equal to any requested version.
  const versions = [...new Set([...js.matchAll(/version:"([^"]+)"/g)].map(match => match[1]))]
  if (!versions.length) fail('cannot verify KaTeX version: katex.min.js has no version:"x.y.z"')
  if (versions.length > 1) fail(`ambiguous KaTeX version in katex.min.js: ${versions.join(', ')}`)
  const detected = versions[0]
  if (!SEMVER.test(detected)) fail(`unsupported KaTeX version: ${detected}`)
  if (version && version !== detected) fail(`requested version ${version} does not match katex.min.js ${detected}`)
  if (!js.includes('renderToString')) fail('katex.min.js does not look like KaTeX (renderToString missing)')
  const referenced = fontRefs(css)
  const names = [...fonts.keys()].sort()
  const missing = referenced.filter(name => !fonts.has(name))
  const extra = names.filter(name => !referenced.includes(name))
  if (missing.length) fail(`katex.min.css references missing fonts: ${missing.join(', ')}`)
  if (extra.length) fail(`fonts/ has files not referenced by katex.min.css: ${extra.join(', ')}`)
  for (const name of names) validateFont(name, fonts.get(name))
  if (!license.includes('MIT License') || !license.includes('Khan Academy and other contributors')) fail('LICENSE is not the upstream KaTeX MIT license')
  const files = Object.fromEntries([
    ['katex.min.js', Buffer.from(js)],
    ['katex.min.css', Buffer.from(css)],
    ['LICENSE', Buffer.from(license)],
    ...names.map(name => [`fonts/${name}`, fonts.get(name)])
  ].map(([name, bytes]) => [name, { sha256: digest(bytes, isText(name)) }]))
  return { version: detected, files }
}

export function inspectDistribution(input, options = {}) {
  const source = directory(resolve(input), 'KaTeX source')
  let assets = source
  if (!existsSync(join(assets, 'katex.min.js')) && existsSync(join(assets, 'dist', 'katex.min.js'))) assets = directory(join(source, 'dist'), 'KaTeX dist')
  const js = regular(join(assets, 'katex.min.js'), 'katex.min.js').toString('utf8')
  const css = regular(join(assets, 'katex.min.css'), 'katex.min.css').toString('utf8')
  const fonts = new Map()
  let entries
  try { entries = readdirSync(join(assets, 'fonts'), { withFileTypes: true }) } catch { fail(`fonts/ not found: ${join(assets, 'fonts')}`) }
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) fail(`unexpected entry in fonts/: ${entry.name}`)
    if (!FONT_NAME.test(entry.name)) fail(`unexpected font file: fonts/${entry.name}`)
    fonts.set(entry.name, regular(join(assets, 'fonts', entry.name), `fonts/${entry.name}`))
  }
  const license = regular(licensePathFor(assets, source, options.license), 'LICENSE').toString('utf8')
  return validateAssets({ version: options.version, js, css, license, fonts })
}

function tar(args) {
  const result = spawnSync('tar', args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true })
  if (result.error) fail(`tar failed: ${result.error.message}`)
  if (result.status !== 0) {
    const stderr = result.stderr ? result.stderr.toString('utf8').trim() : ''
    fail(`tar failed (${result.status})${stderr ? ': ' + stderr : ''}`)
  }
  return result.stdout
}

function readTarball(file, version, integrity) {
  const path = resolve(file)
  const bytes = regular(path, 'tarball')
  const expected = parseSri(integrity)
  if (!createHash('sha512').update(bytes).digest().equals(expected.bytes)) fail('tarball SHA-512 does not match --integrity')
  const shasum = createHash('sha1').update(bytes).digest('hex')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const read = entry => {
    try { return tar(['-xOf', path, entry]) } catch (error) { fail(`${entry}: ${error.message}`) }
  }
  let pkg
  try { pkg = JSON.parse(read('package/package.json').toString('utf8')) } catch (error) { fail(`invalid package/package.json in tarball: ${error.message}`) }
  if (!pkg || pkg.name !== 'katex') fail('tarball package.json is not the katex package')
  if (pkg.version !== version) fail(`package.json version ${pkg.version} does not match --version ${version}`)
  const js = read('package/dist/katex.min.js').toString('utf8')
  const css = read('package/dist/katex.min.css').toString('utf8')
  const license = read('package/LICENSE').toString('utf8')
  const fonts = new Map()
  for (const name of fontRefs(css)) fonts.set(name, read(`package/dist/fonts/${name}`))
  const validated = validateAssets({ version, js, css, license, fonts })
  const assets = [
    ['katex.min.js', Buffer.from(js)],
    ['katex.min.css', Buffer.from(css)],
    ['LICENSE', Buffer.from(license)],
    ...[...fonts].map(([name, bytes]) => [`fonts/${name}`, bytes])
  ]
  return { version: validated.version, files: validated.files, assets, integrity: expected.value, shasum, sha256 }
}

function compareFiles(left, right) {
  const names = new Set([...Object.keys(left), ...Object.keys(right)])
  const differences = []
  for (const name of [...names].sort()) {
    if (!(name in right)) differences.push(`+ ${name}`)
    else if (!(name in left)) differences.push(`- ${name}`)
    else if (left[name].sha256 !== right[name].sha256) differences.push(`~ ${name}`)
  }
  return differences
}

function renderReadme(manifest) {
  const fontCount = Object.keys(manifest.files).filter(name => name.startsWith('fonts/')).length
  return `# KaTeX ${manifest.version}（内置静态资源）

- 来源：官方 npm registry <https://registry.npmjs.org/katex>（版本 ${manifest.version}）
- 下载：<${manifest.upstream.tarball}>
- 上游：<${manifest.upstream.repository}>、<${manifest.upstream.homepage}>
- 校验值：dist.integrity = \`${manifest.upstream.integrity}\`；SHA-1 \`${manifest.upstream.shasum}\`；SHA-256 \`${manifest.upstream.sha256}\`
- 许可证：MIT，Copyright (c) 2013-2020 Khan Academy and other contributors；全文见同目录 \`LICENSE\`。
- 内容：原样取自包内 \`package/LICENSE\`、\`package/dist/katex.min.js\`、\`package/dist/katex.min.css\`、\`package/dist/fonts/\`（${fontCount} 个 ttf/woff/woff2，覆盖 CSS 引用的全部字体），未改动。
- 更新：下载官方 \`katex-${manifest.version}.tgz\` 后运行 \`node scripts/katex-vendor.mjs --tgz <tgz> --version ${manifest.version} --integrity <sha512> --write\`；脚本用系统 \`tar -xOf\` 只读指定条目，先核对 SHA-512、package.json、JS、字体和许可，失败不替换旧文件；完成后运行 \`npm run sync-plugin\`。\`--from <目录>\` 仅用于只读比较。
`
}

export { renderReadme }

function verifyLayout(vendor, manifest) {
  const allowed = new Set([MANIFEST, README, 'fonts'])
  for (const name of Object.keys(manifest.files)) if (!name.startsWith('fonts/')) allowed.add(name)
  for (const entry of readdirSync(vendor, { withFileTypes: true })) {
    if (!allowed.has(entry.name)) fail(`unexpected file in ${vendor}: ${entry.name}`)
    if (entry.name === 'fonts' && !entry.isDirectory()) fail(`fonts is not a directory: ${vendor}`)
  }
}

function checkBuiltIn(root, manifest = readManifest(root)) {
  const vendor = join(root, ...VENDOR)
  const builtIn = inspectDistribution(vendor, { version: manifest.version, license: join(vendor, 'LICENSE') })
  const differences = compareFiles(builtIn.files, manifest.files)
  if (differences.length) fail(`built-in files differ from ${MANIFEST}:\n${differences.join('\n')}`)
  verifyLayout(vendor, manifest)
  const readmeFile = join(vendor, README)
  if (!existsSync(readmeFile)) fail(`${README} not found; run this script with --tgz ... --write`)
  if (textOf(readFileSync(readmeFile)) !== renderReadme(manifest)) fail(`${README} is stale; run this script with --tgz ... --write`)
  return { manifest, files: builtIn.files, vendor }
}

function listFiles(dir, base = dir, result = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) listFiles(file, base, result)
    else if (entry.isFile()) result.push(relative(base, file).split(sep).join('/'))
    else fail(`unexpected entry: ${file}`)
  }
  return result.sort()
}

function checkMirror(root, vendor) {
  const mirror = join(root, ...MIRROR)
  if (!existsSync(mirror)) return [`missing ${relative(root, mirror).split(sep).join('/')}`]
  const info = lstatSync(mirror)
  if (info.isSymbolicLink() || !info.isDirectory()) return [`not a directory: ${relative(root, mirror).split(sep).join('/')}`]
  const expected = listFiles(vendor)
  const actual = new Set(listFiles(mirror))
  const differences = []
  for (const name of expected) {
    if (!actual.has(name)) differences.push(`- ${name}`)
    else if (!readFileSync(join(vendor, name)).equals(readFileSync(join(mirror, name)))) differences.push(`~ ${name}`)
  }
  for (const name of actual) if (!expected.includes(name)) differences.push(`+ ${name}`)
  return differences.sort()
}

function assertSafeTarget(root, vendor) {
  const rootReal = realpathSync(root)
  let current = root
  for (const part of relative(root, vendor).split(sep).filter(Boolean)) {
    current = join(current, part)
    let info
    try { info = lstatSync(current) } catch { return }
    const label = relative(root, current).split(sep).join('/')
    if (info.isSymbolicLink()) fail(`refusing to write through symlink/junction: ${label}`)
    if (!info.isDirectory()) fail(`not a directory: ${label}`)
    const rel = relative(rootReal, realpathSync(current))
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) fail(`path escapes workspace: ${label}`)
  }
}

function uniqueBackup(vendor) {
  let file
  do { file = `${vendor}.bak-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}` } while (existsSync(file))
  return file
}

function writeVendor(root, dist, manifest) {
  const vendor = join(root, ...VENDOR)
  assertSafeTarget(root, vendor)
  mkdirSync(dirname(vendor), { recursive: true })
  assertSafeTarget(root, vendor)
  const staging = mkdtempSync(join(root, '.katex-staging-'))
  let backup = null
  try {
    for (const [name, bytes] of dist.assets) {
      const file = join(staging, name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes)
    }
    writeFileSync(join(staging, MANIFEST), JSON.stringify(manifest, null, 2) + '\n')
    writeFileSync(join(staging, README), renderReadme(manifest))
    const staged = inspectDistribution(staging, { version: manifest.version, license: join(staging, 'LICENSE') })
    const differences = compareFiles(staged.files, manifest.files)
    if (differences.length) fail(`staged files do not match upstream.json:\n${differences.join('\n')}`)
    if (textOf(readFileSync(join(staging, README))) !== renderReadme(manifest)) fail('staged README.md does not match upstream.json')
    if (existsSync(vendor)) {
      backup = uniqueBackup(vendor)
      renameSync(vendor, backup)
    }
    try {
      renameSync(staging, vendor)
    } catch (error) {
      if (backup && !existsSync(vendor)) {
        try {
          renameSync(backup, vendor)
          backup = null
        } catch {
          fail(`${error.message}; old files kept at ${backup}`)
        }
      }
      throw error
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return { backup, vendor }
}

function finalizeVendor(backup) {
  if (!backup || !existsSync(backup)) return
  try { rmSync(backup, { recursive: true, force: true }) } catch {}
}

function sameManifest(left, right) {
  if (left.description !== right.description || left.version !== right.version || left.license !== right.license) return false
  for (const key of ['repository', 'homepage', 'tarball', 'integrity', 'shasum', 'sha256']) {
    if (left.upstream[key] !== right.upstream[key]) return false
  }
  const leftFiles = Object.keys(left.files).sort()
  const rightFiles = Object.keys(right.files).sort()
  if (leftFiles.length !== rightFiles.length) return false
  for (let i = 0; i < leftFiles.length; i++) {
    if (leftFiles[i] !== rightFiles[i] || left.files[leftFiles[i]].sha256 !== right.files[rightFiles[i]].sha256) return false
  }
  return true
}

function restoreVendor(vendor, backup) {
  rmSync(vendor, { recursive: true, force: true })
  if (backup && existsSync(backup)) renameSync(backup, vendor)
}

function buildManifest(dist) {
  const manifest = {
    description: DESCRIPTION,
    version: dist.version,
    license: 'MIT',
    upstream: {
      ...UPSTREAM,
      tarball: `https://registry.npmjs.org/katex/-/katex-${dist.version}.tgz`,
      integrity: dist.integrity,
      shasum: dist.shasum,
      sha256: dist.sha256
    },
    files: dist.files
  }
  validateManifest(manifest, MANIFEST)
  return manifest
}

function validateOptions(options) {
  if (options.version && !SEMVER.test(options.version)) fail(`invalid --version: ${options.version}`)
  if (options.integrity) parseSri(options.integrity)
}

function mirrorMessage(root, vendor, out, err, failOnMismatch) {
  const differences = checkMirror(root, vendor)
  if (!differences.length) {
    out('Plugin mirror OK.')
    return 0
  }
  err(`Plugin mirror differs from public/vendor/katex:\n${differences.join('\n')}`)
  err('Run npm run sync-plugin.')
  return failOnMismatch ? 1 : 0
}

function compareFromDirectory(root, options, out, err) {
  const existing = readManifest(root)
  const builtIn = checkBuiltIn(root, existing)
  const source = inspectDistribution(options.from, { version: options.version, license: options.license })
  const differences = compareFiles(source.files, builtIn.files)
  const versionDifference = existing.version !== source.version
  if (differences.length || versionDifference) {
    out(`Source: ${options.from} (KaTeX ${source.version}, ${Object.keys(source.files).length} files)`)
    out(`Built-in: ${existing.version}`)
    if (versionDifference) out(`version ${existing.version} -> ${source.version}`)
    if (differences.length) out(`Differences:\n${differences.join('\n')}`)
  } else out(`No differences: source matches KaTeX ${existing.version}.`)
  if (!versionDifference && differences.length) fail(`same version (${source.version}) but files differ; bump the version instead:\n${differences.join('\n')}`)
  if (versionDifference || differences.length) {
    out('Run with --tgz <official .tgz> --version <x.y.z> --integrity <sha512-...> --write to update.')
    mirrorMessage(root, builtIn.vendor, out, err, false)
    return 1
  }
  return mirrorMessage(root, builtIn.vendor, out, err, true)
}

function updateFromTarball(root, options, out, err) {
  const existing = readManifest(root, true)
  const builtIn = existing ? checkBuiltIn(root, existing) : null
  const dist = readTarball(options.tgz, options.version, options.integrity)
  out('Tarball SHA-512, package.json, JS, CSS, fonts and LICENSE verified.')
  if (existing) {
    const differences = compareFiles(dist.files, builtIn.files)
    const versionDifference = existing.version !== dist.version
    if (differences.length || versionDifference) {
      out(`Tarball: ${options.tgz} (KaTeX ${dist.version}, ${Object.keys(dist.files).length} files)`)
      out(`Built-in: ${existing.version}`)
      if (versionDifference) out(`version ${existing.version} -> ${dist.version}`)
      if (differences.length) out(`Differences:\n${differences.join('\n')}`)
    }
    if (!versionDifference && differences.length) fail(`same version (${dist.version}) but files differ; bump the version instead:\n${differences.join('\n')}`)
  }
  const manifest = buildManifest(dist)
  if (existing && sameManifest(existing, manifest)) {
    out(`No changes: public/vendor/katex already matches KaTeX ${existing.version}.`)
    return mirrorMessage(root, builtIn.vendor, out, err, false)
  }
  const written = writeVendor(root, dist, manifest)
  let installed
  try { installed = checkBuiltIn(root) } catch (error) {
    restoreVendor(written.vendor, written.backup)
    throw error
  }
  finalizeVendor(written.backup)
  out(`Updated public/vendor/katex to KaTeX ${installed.manifest.version} (${Object.keys(installed.manifest.files).length} files).`)
  return mirrorMessage(root, installed.vendor, out, err, false)
}

export function run(argv, io = {}) {
  const out = io.out || console.log
  const err = io.err || console.error
  try {
    const options = parseArgs(argv)
    if (options.help) {
      out(usage())
      return 0
    }
    const root = directory(resolve(io.root || DEFAULT_ROOT), 'workspace')
    validateOptions(options)
    if (options.tgz) {
      if (options.from) fail('--from and --tgz are mutually exclusive')
      if (options.license) fail('--license is only valid with --from')
      if (!options.write) fail('--tgz requires --write')
      if (!options.version) fail('--tgz requires --version <x.y.z>')
      if (!options.integrity) fail('--tgz requires --integrity <sha512-...>')
      return updateFromTarball(root, options, out, err)
    }
    if (options.write) fail('--write requires --tgz <official .tgz>')
    if (options.from) {
      if (options.integrity) fail('--integrity requires --tgz and --write')
      return compareFromDirectory(root, options, out, err)
    }
    for (const key of ['version', 'license', 'integrity']) if (options[key]) fail(`--${key} requires --from or --tgz`)
    const { manifest, vendor } = checkBuiltIn(root)
    const code = mirrorMessage(root, vendor, out, err, true)
    if (code) return code
    out(`KaTeX ${manifest.version}: built-in files and plugin mirror OK`)
    return 0
  } catch (error) {
    err(`katex-vendor: ${error.message}`)
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT) process.exitCode = run(process.argv.slice(2))
