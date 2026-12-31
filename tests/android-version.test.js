'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const modulePromise = import('../scripts/android-version.mjs')

test('Android release counter advances across rc.10, 0.10.x and 1.x without decimal slots', async () => {
  const { androidVersion, releaseAndroidVersion } = await modulePromise
  const pkg = { version: '0.8.0-rc.9', androidVersionCode: 8009 }
  for (const version of ['0.8.0-rc.10', '0.8.0-rc.1000', '0.8.0', '0.9.0', '0.10.0-rc.1', '0.10.0', '0.10.1000', '1.0.0-rc.1', '1.0.0', '21.100.1000']) {
    const value = releaseAndroidVersion(pkg, version)
    assert.equal(value.versionCode, pkg.androidVersionCode + 1)
    assert.equal(value.versionName, version.replace('-', '.'))
    Object.assign(pkg, { version, androidVersionCode: value.versionCode })
    assert.equal(releaseAndroidVersion(pkg, version).versionCode, pkg.androidVersionCode, 'same release retries must be idempotent')
  }
  assert.deepEqual(releaseAndroidVersion({version:'0.8.0-rc.9',androidVersionCode:8009},'0.8.0'), {versionName:'0.8.0',versionCode:8010})
  assert.equal(androidVersion('0.10.0', 8010).versionCode, 8010)
})

test('compound RC development builds preserve their complete version and advance once', async () => {
  const { androidVersion, releaseAndroidVersion } = await modulePromise
  const version = '0.10.1-rc.1-dev.6'
  const next = releaseAndroidVersion({version:'0.10.1-rc.5',androidVersionCode:8119},version)
  assert.deepEqual(next,{versionName:version,versionCode:8120})
  assert.deepEqual(releaseAndroidVersion({version,androidVersionCode:8120},version),next)
  for (const suffix of ['rc.1-dev.0','rc.01-dev.6','rc.1-dev.06','rc.1-dev','dev.1','rc.1-dev.6-extra']) {
    assert.throws(()=>androidVersion('0.10.1-'+suffix,8120), /Invalid Android/)
  }
})

test('invalid or exhausted counters fail before a release can generate Android metadata', async () => {
  const { androidVersion, releaseAndroidVersion } = await modulePromise
  for (const code of [undefined, null, '8009', 0, -1, 1.5, NaN, Infinity, 2100000001]) assert.throws(() => androidVersion('0.8.0', code), /androidVersionCode/)
  for (const version of ['0.8.0-rc.0', '0.8.0-beta.1', '0.8.0+build', '00.8.0', '0.8.0\n']) assert.throws(() => androidVersion(version, 8009), /Invalid Android/)
  const pkg = { version: '0.8.0-rc.9', androidVersionCode: 2100000000 }
  assert.equal(releaseAndroidVersion(pkg,pkg.version).versionCode, 2100000000)
  assert.throws(() => releaseAndroidVersion(pkg,'0.8.0'), /androidVersionCode/)
})

test('Gradle consumes the explicit version code through the tested CLI', async () => {
  const { androidVersion } = await modulePromise
  const script = path.join(__dirname, '../scripts/android-version.mjs')
  const result = spawnSync(process.execPath, [script, '0.8.0', '8010'], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), androidVersion('0.8.0',8010))
  const invalid = spawnSync(process.execPath, [script, '0.8.0', ''], { encoding: 'utf8', windowsHide: true })
  assert.notEqual(invalid.status, 0)
  assert.equal(invalid.stdout, '')
  const gradle = fs.readFileSync(path.join(__dirname, '../android/app/build.gradle'), 'utf8')
  assert.match(gradle, /commandLine 'node', 'scripts\/android-version\.mjs', dshPkg\.version, dshPkg\.androidVersionCode\.toString\(\)/)
  assert.match(gradle, /versionCode dshAndroidVersion\.versionCode/)
  assert.match(gradle, /versionName dshAndroidVersion\.versionName/)
})

test('Android counter covers the last 8136 internal install and is stable when rebuilding rc.3', async () => {
  const { releaseAndroidVersion } = await modulePromise
  const pkg = require('../package.json')
  const rc = '0.10.1-rc.3'
  const next = releaseAndroidVersion({ version: '0.10.1-rc.4-dev.13', androidVersionCode: 8136 }, rc)
  assert.deepEqual(next, { versionName: '0.10.1.rc.3', versionCode: 8137 })
  assert.ok(pkg.androidVersionCode >= next.versionCode)
  assert.equal(releaseAndroidVersion(pkg, pkg.version).versionCode, pkg.androidVersionCode)
  assert.equal(require('../package-lock.json').packages[''].version, pkg.version)
  assert.equal(require('../packages/plugin/package.json').version, pkg.version)
})

test('local publish rejects stale Gradle outputs before replacing the existing APK and catalog', t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dsh-apk-check-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const env = { ...process.env, HOME: root, USERPROFILE: root, DSH_HOME: root, DSH_REMOTE_FS_ROOT: root, TOKEN: 'test-version-output' }
  for (const key of Object.keys(env)) if (/proxy/i.test(key)) delete env[key]
  const output = 'android/app/build/outputs/apk/release/'
  const debug = 'android/app/build/outputs/apk/debug/'
  for (const dir of ['scripts', 'apk', 'public', output, debug]) fs.mkdirSync(path.join(root, dir), { recursive: true })
  for (const script of ['publish.js', 'android-version.mjs']) fs.copyFileSync(path.join(__dirname, '../scripts', script), path.join(root, 'scripts', script))
  const write = (file, data) => fs.writeFileSync(path.join(root, file), JSON.stringify(data))
  write('package.json', { version: '0.10.1-rc.3', androidVersionCode: 8137 })
  write('public/update.json', { version: '0.10.1-rc.2' })
  write('apk/dsh-remote.apk', 'previous')
  const run = () => spawnSync(process.execPath, ['scripts/publish.js'], { cwd: root, env, encoding: 'utf8', windowsHide: true })
  const valid = { outputFile: 'app-release.apk', versionName: '0.10.1.rc.3', versionCode: 8137 }
  write(debug + 'app-debug.apk', 'debug')
  write(debug + 'output-metadata.json', { variantName: 'debug', applicationId: 'com.dshremote.app', elements: [{ ...valid, outputFile: 'app-debug.apk' }] })
  assert.notEqual(run().status, 0, 'a matching debug build alone cannot be published')
  write(output + 'app-release.apk', 'candidate')
  for (const [applicationId, diff, variantName = 'release'] of [['other.app', {}], ['com.dshremote.app', { versionName: '0.10.1.rc.2' }], ['com.dshremote.app', { versionCode: 8136 }], ['com.dshremote.app', {}, 'debug']]) {
    write(output + 'output-metadata.json', { applicationId, variantName, elements: [{ ...valid, ...diff }] })
    const result = run()
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /npm run build-app/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'public/update.json'))).version, '0.10.1-rc.2')
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'apk/dsh-remote.apk'))), 'previous')
  }
  write(output + 'output-metadata.json', { applicationId: 'com.dshremote.app', variantName: 'release', elements: [valid] })
  assert.equal(run().status, 0)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'apk/dsh-remote.apk'))), 'candidate')
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'public/update.json'))).version, '0.10.1-rc.3')
})

test('rc.4 upgrades public rc.3 once and both gateway sources report the package version', async () => {
  const { releaseAndroidVersion } = await modulePromise
  const pkg = require('../package.json')
  assert.equal(releaseAndroidVersion({version:'0.10.1-rc.3',androidVersionCode:8137},'0.10.1-rc.4').versionCode,8138)
  assert.ok(pkg.androidVersionCode >= 8138)
  assert.equal(require('../public/version.json').version,pkg.version)
  assert.equal(require('../packages/plugin/public/version.json').version,pkg.version)
})
