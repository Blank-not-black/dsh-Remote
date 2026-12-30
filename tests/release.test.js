const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

test('standalone and npm distributions include every relative module imported by the plugin', () => {
  const source = fs.readFileSync(path.join(__dirname, '../scripts/sync-standalone.mjs'), 'utf8')
  const match = source.match(/for \(const name of (\[[^\]]+\])\) \{\s*cpSync\(join\(src, name\)/)
  assert.ok(match, 'standalone module copy list is present')
  const shipped = new Set(JSON.parse(match[1].replaceAll("'", '"')))
  assert.ok(shipped.has('README.en.md'), 'standalone README links to its English translation')
  const npmFiles = JSON.parse(fs.readFileSync(path.join(__dirname, '../packages/plugin/package.json'), 'utf8')).files
  // The shared skin parser ships inside the recursive skills copy in both distributions.
  const copiedDirs = Array.from(source.matchAll(/cpSync\(join\(src, '([^']+)'\), join\(dst, '\1'\), \{ recursive: true \}\)/g), match => match[1])
  const pending = ['index.mjs'], visited = new Set()
  while (pending.length) {
    const file = pending.pop()
    if (visited.has(file)) continue
    visited.add(file)
    assert.ok(shipped.has(file) || copiedDirs.some(dir => file.startsWith(dir + '/')), 'standalone is missing ' + file)
    assert.ok(npmFiles.some(entry => file === entry || file.startsWith(entry + '/')), 'npm files list is missing ' + file)
    const text = fs.readFileSync(path.join(__dirname, '../packages/plugin', file), 'utf8')
    for (const ref of text.matchAll(/\bfrom\s+['"](\.\/[^'"]+\.[cm]js)['"]/g)) {
      pending.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), ref[1])))
    }
  }
  assert.ok(visited.size > 1, 'the check traverses plugin module imports')
  assert.ok(visited.has('skills/dsh-remote-skin/scripts/pack.cjs'), 'the plugin uses the same parser as the portable skin skill')
})

test('the unsigned HarmonyOS preview is confined to v0.9.4 and must match the verified build', async t => {
  const { harmonyPreview } = await import('../scripts/harmonyos-preview.mjs')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-preview-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const tag of ['v0.9.4-rc.7', 'v0.9.5', 'harmonyos-v0.6.27-rc.1']) {
    assert.equal(harmonyPreview(root, tag), null)
  }
  assert.throws(() => harmonyPreview(root, 'v0.9.4'), /未签名鸿蒙预览包/)
  const file = path.join(root, 'release-assets/v0.9.4/dsh-remote-harmonyos-0.6.27-rc.2-unsigned.hap')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'other build')
  assert.throws(() => harmonyPreview(root, 'v0.9.4'), /SHA-256/)
  const repo = path.join(__dirname, '..')
  if (fs.existsSync(path.join(repo, path.relative(root, file)))) {
    const preview = harmonyPreview(repo, 'v0.9.4')
    assert.equal(preview.name, path.basename(file))
    assert.match(preview.note, /0\.6\.27-rc\.2（6271）/)
    assert.match(preview.note, /普通真机无法直接安装/)
  }
})

test('release leaves historical mirrors out of Git and rejects staged copies', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-release-index-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const root = path.join(tmp, 'repo')
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, DSH_HOME: tmp, DSH_REMOTE_FS_ROOT: tmp, TOKEN: 'release-test-token' }
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key) || /^(?:https?|all|no)_proxy$/i.test(key)) delete env[key]
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', npm_config_offline: 'true' })
  const run = (file, args) => spawnSync(file, args, { cwd: root, env, encoding: 'utf8', windowsHide: true })
  const git = (...args) => {
    const result = run('git', args)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  for (const dir of ['scripts', 'public', 'packages/plugin/public']) fs.mkdirSync(path.join(root, dir), { recursive: true })
  for (const name of ['release.mjs', 'android-version.mjs', 'harmonyos-preview.mjs']) {
    fs.copyFileSync(path.join(__dirname, '../scripts', name), path.join(root, 'scripts', name))
  }
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data)
  write('package.json', JSON.stringify({ version: '0.8.0', androidVersionCode: 8000, scripts: { 'sync-plugin': 'node -v' } }))
  write('package-lock.json', '{}')
  write('packages/plugin/package.json', '{}')
  const mirrors = ['packages/plugin/public/app.js', 'packages/plugin/public/index.html']
  for (const name of mirrors) write(name, 'original')
  git('init', '--initial-branch=main')
  git('config', 'user.name', 'Release Test')
  git('config', 'user.email', 'release-test@example.invalid')
  git('init', '--bare', '../remote.git')
  git('remote', 'add', 'origin', '../remote.git')
  git('add', '.')
  git('commit', '-m', 'fixture')
  for (const name of mirrors) write(name, 'synced')
  write('packages/plugin/public/build.json', '{}')
  const release = () => run(process.execPath, ['scripts/release.mjs', '0.8.1', '--no-build'])
  git('add', mirrors[0])
  const refused = release()
  assert.notEqual(refused.status, 0)
  assert.match(refused.stdout, /packages\/plugin\/public\/app\.js/)
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  git('restore', '--staged', '--', mirrors[0])
  const result = release()
  assert.equal(result.status, 0, result.stderr)
  for (const name of mirrors) {
    assert.equal(git('show', 'v0.8.1:' + name), 'original')
    assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), 'synced')
  }
  assert.equal(git('show', 'v0.8.1:packages/plugin/public/build.json'), '{}')
})

test('RC dry run synchronizes versions while CI-only release preserves existing APK metadata', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-release-'))
  try {
    for (const dir of ['scripts', 'public', 'packages/plugin']) fs.mkdirSync(path.join(root, dir), { recursive: true })
    fs.copyFileSync(path.join(__dirname, '../scripts/release.mjs'), path.join(root, 'scripts/release.mjs'))
    fs.copyFileSync(path.join(__dirname, '../scripts/android-version.mjs'), path.join(root, 'scripts/android-version.mjs'))
    const write = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value))
    write('package.json', { version: '0.6.26', androidVersionCode: 6269, updateNotes: 'plugin center' })
    write('packages/plugin/package.json', { version: '0.6.26' })
    write('package-lock.json', { version: '0.6.26', packages: { '': { version: '0.6.26' } } })
    const old = { version: '0.6.26', sha256: 'old-apk-hash', history: [] }
    write('public/update.json', old)
    const result = spawnSync(process.execPath, ['scripts/release.mjs', '0.7.0-rc.1', '--dry-run', '--no-build'], { cwd: root, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr)
    for (const file of ['package.json', 'packages/plugin/package.json', 'package-lock.json', 'public/version.json']) {
      assert.equal(JSON.parse(fs.readFileSync(path.join(root, file))).version, '0.7.0-rc.1')
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'public/update.json'))), old)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).androidVersionCode, 6270)
    const retry = spawnSync(process.execPath, ['scripts/release.mjs', '0.7.0-rc.1', '--dry-run', '--no-build'], { cwd: root, encoding: 'utf8', windowsHide: true })
    assert.equal(retry.status, 0, retry.stderr)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).androidVersionCode, 6270)
    const invalid = spawnSync(process.execPath, ['scripts/release.mjs', '0.7.0-rc.0', '--dry-run'], { cwd: root, encoding: 'utf8', windowsHide: true })
    assert.notEqual(invalid.status, 0)
    const compound = spawnSync(process.execPath, ['scripts/release.mjs','0.7.0-rc.1-dev.6','--dry-run','--no-build'], {cwd:root,encoding:'utf8',windowsHide:true})
    assert.equal(compound.status,0,compound.stderr)
    for (const name of ['package.json','packages/plugin/package.json','package-lock.json','public/version.json']) {
      assert.equal(JSON.parse(fs.readFileSync(path.join(root,name))).version,'0.7.0-rc.1-dev.6')
    }
    const exhausted = JSON.parse(fs.readFileSync(path.join(root, 'package.json')))
    exhausted.androidVersionCode = 2100000000
    write('package.json', exhausted)
    const files = ['package.json', 'packages/plugin/package.json', 'package-lock.json', 'public/version.json', 'public/update.json']
    const before = files.map(file => fs.readFileSync(path.join(root, file), 'utf8'))
    const overflow = spawnSync(process.execPath, ['scripts/release.mjs', '0.7.0', '--dry-run', '--no-build'], { cwd: root, encoding: 'utf8', windowsHide: true })
    assert.notEqual(overflow.status, 0)
    assert.deepEqual(files.map(file => fs.readFileSync(path.join(root, file), 'utf8')), before, 'an exhausted Android counter cannot partially bump release files')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('repository release metadata can upgrade local 0.8.4 RC11 without relabeling its existing APK', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-release-rc-floor-'))
  const source = path.join(__dirname, '..')
  const env = { ...process.env, HOME: root, USERPROFILE: root, DSH_HOME: root, DSH_REMOTE_FS_ROOT: root, TOKEN: 'release-floor-test-token' }
  for (const key of Object.keys(env)) if (/^(?:https?|all|no)_proxy$/i.test(key)) delete env[key]
  try {
    for (const dir of ['scripts', 'public', 'packages/plugin']) fs.mkdirSync(path.join(root, dir), { recursive: true })
    for (const file of ['release.mjs', 'android-version.mjs', 'harmonyos-preview.mjs']) fs.copyFileSync(path.join(source, 'scripts', file), path.join(root, 'scripts', file))
    for (const file of ['package.json', 'package-lock.json', 'packages/plugin/package.json', 'public/update.json']) fs.copyFileSync(path.join(source, file), path.join(root, file))
    const update = fs.readFileSync(path.join(root, 'public/update.json'), 'utf8')
    const result = spawnSync(process.execPath, ['scripts/release.mjs', '0.8.4', '--dry-run', '--no-build'], { cwd: root, env, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr)
    const released = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    assert.equal(released.version, '0.8.4')
    assert.ok(released.androidVersionCode > 8027, 'formal APK must upgrade the locally distributed RC11 (versionCode 8027)')
    assert.equal(fs.readFileSync(path.join(root, 'public/update.json'), 'utf8'), update, 'existing APK metadata is preserved until the new APK is built')
    const retry = spawnSync(process.execPath, ['scripts/release.mjs', '0.8.4', '--dry-run', '--no-build'], { cwd: root, env, encoding: 'utf8', windowsHide: true })
    assert.equal(retry.status, 0, retry.stderr)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).androidVersionCode, released.androidVersionCode)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('release rejects development branches and detached HEAD before changing files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-release-branch-'))
  const env = { ...process.env, HOME: root, USERPROFILE: root, DSH_HOME: root, DSH_REMOTE_FS_ROOT: root, TOKEN: 'release-test-token' }
  // This fixture owns its throwaway repo: never let inherited GIT_* vars retarget
  // Git at the real checkout or inject host config. System config is not needed.
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key) || /^(?:https?|all|no)_proxy$/i.test(key)) delete env[key]
  env.GIT_CONFIG_NOSYSTEM = '1'
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr)
  }
  try {
    fs.mkdirSync(path.join(root, 'scripts'))
    for (const file of ['release.mjs', 'android-version.mjs', 'harmonyos-preview.mjs']) {
      fs.copyFileSync(path.join(__dirname, '../scripts', file), path.join(root, 'scripts', file))
    }
    // Exhaustion stops an accepted main release before it can write or build.
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '0.8.0', androidVersionCode: 2100000000 }))
    const before = fs.readFileSync(path.join(root, 'package.json'), 'utf8')
    git('init', '--initial-branch=main')
    git('-c', 'user.name=Release Test', '-c', 'user.email=release-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture')
    for (const branch of ['dev', 'codex/feature']) {
      git('switch', '-c', branch)
      const result = spawnSync(process.execPath, ['scripts/release.mjs', '0.8.1', '--no-build'], { cwd: root, env, encoding: 'utf8', windowsHide: true })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /发布只能从 main/)
      assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before)
      assert.equal(fs.existsSync(path.join(root, 'public')), false)
    }
    git('switch', '--detach', 'HEAD')
    const detached = spawnSync(process.execPath, ['scripts/release.mjs', '0.8.1'], { cwd: root, env, encoding: 'utf8', windowsHide: true })
    assert.notEqual(detached.status, 0)
    assert.match(detached.stderr, /发布只能从 main/)
    git('switch', 'main')
    const missing = spawnSync(process.execPath, ['scripts/release.mjs', '0.9.4', '--no-build'], { cwd: root, env, encoding: 'utf8', windowsHide: true })
    assert.notEqual(missing.status, 0)
    assert.match(missing.stderr, /未签名鸿蒙预览包/)
    assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before)
    const main = spawnSync(process.execPath, ['scripts/release.mjs', '0.8.1', '--no-build'], { cwd: root, env, encoding: 'utf8', windowsHide: true })
    assert.notEqual(main.status, 0)
    assert.match(main.stderr, /androidVersionCode/)
    assert.doesNotMatch(main.stderr, /发布只能从 main/)
    assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
