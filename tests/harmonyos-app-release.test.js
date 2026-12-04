'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { stripTypeScriptTypes } = require('node:module')

const repo = path.join(__dirname, '..')
const servicePath = path.join(repo, 'harmonyos-next/entry/src/main/ets/services')
const source = fs.readFileSync(path.join(servicePath, 'AppRelease.ets'), 'utf8')
const { harmonyReleaseStatus, PROJECT_RELEASES } = Function('return ' + stripTypeScriptTypes(`(function () {
  ${source.replace(/\bexport /g, '')}
  return { harmonyReleaseStatus, PROJECT_RELEASES };
})()`))()
const app = { bundleName: 'com.dshremote.app', version: '0.6.26', versionCode: 6269, apiLevel: 26 }
const entry = { version: '0.6.27', versionCode: 6271, bundleName: app.bundleName, minApi: 23,
  hapUrl: PROJECT_RELEASES + '/download/harmonyos-v0.6.27/dsh-remote-harmonyos.hap',
  sha256: 'A'.repeat(64), notes: '鸿蒙更新' }

test('HarmonyOS update requires independent metadata and compares the installed version code', () => {
  const android = { version: '99.4.2', apkUrl: 'dsh-remote.apk', sha256: 'b'.repeat(64), notes: 'Android notes' }
  assert.equal(harmonyReleaseStatus(android, app).state, 'unlisted')
  assert.equal(harmonyReleaseStatus({ ...android, hapUrl: entry.hapUrl }, app).state, 'unlisted')
  const result = harmonyReleaseStatus({ ...android, harmonyos: entry }, app)
  assert.equal(result.state, 'available')
  assert.equal(result.release.version, entry.version)
  assert.equal(result.release.notes, entry.notes)
  assert.equal(result.release.releaseUrl, PROJECT_RELEASES + '/tag/harmonyos-v0.6.27')
  assert.equal(result.release.sha256, 'a'.repeat(64))
  assert.equal(harmonyReleaseStatus({ harmonyos: entry }, { ...app, versionCode: 6271 }).state, 'current')
  assert.equal(harmonyReleaseStatus({ harmonyos: entry }, { ...app, versionCode: 6280 }).state, 'current')
})

test('HarmonyOS rejects incompatible, wrong-bundle and unverified release offers', () => {
  const check = patch => harmonyReleaseStatus({ harmonyos: { ...entry, ...patch } }, app).state
  assert.equal(check({ minApi: 27 }), 'incompatible')
  assert.equal(check({ bundleName: 'com.example.unrelated' }), 'wrong-bundle')
  assert.equal(check({ minApi: -1 }), 'invalid')
  assert.equal(check({ sha256: 'bad' }), 'invalid')
  assert.equal(check({ versionCode: 1.5 }), 'invalid')
  assert.equal(check({ version: 'release next' }), 'invalid')
  assert.equal(check({ hapUrl: 'https://example.test/update.hap' }), 'invalid')
  for (const assetPath of [
    '/download/harmonyos-v0.6.27/dsh-remote.apk',
    '/download/harmonyos-v0.6.27/entry-default-unsigned.hap',
    '/download/harmonyos-v0.6.28/dsh-remote.hap',
    '/download/harmonyos-v0.6.27/%2e%2e.hap',
    '/download/harmonyos-v0.6.27/dsh-remote.hap?redirect=elsewhere',
  ]) assert.equal(check({ hapUrl: PROJECT_RELEASES + assetPath }), 'invalid')
  const preview = { ...entry, version: '0.6.28-rc.2', versionCode: 6282,
    hapUrl: PROJECT_RELEASES + '/download/v0.6.28-rc.2/dsh-remote-harmonyos.hap' }
  assert.equal(harmonyReleaseStatus({ harmonyos: preview }, app).state, 'preview')
  assert.equal(harmonyReleaseStatus({ harmonyos: preview }, { ...app, version: '0.6.28-rc.1', versionCode: 6281 }).state,
    'available')
})

test('HarmonyOS release reads use the existing public endpoint and reject malformed top-level responses', async () => {
  const gateway = fs.readFileSync(path.join(servicePath, 'Gateway.ets'), 'utf8')
  const method = gateway.slice(gateway.indexOf('  async appReleaseCatalog('), gateway.indexOf('  async submitCommunity('))
  const load = Function('http', 'GatewayError', 'return ' + stripTypeScriptTypes('class Client { ' + method + ' }'))
  const Client = load({ RequestMethod: { GET: 'GET' } }, Error)
  const client = new Client()
  client.request = async (...params) => {
    assert.deepEqual(params, ['/update.json?local=0.6.27-rc.1', 'GET', undefined, 8000, false, 256 * 1024])
    return { harmonyos: entry }
  }
  assert.deepEqual(await client.appReleaseCatalog('0.6.27-rc.1'), { harmonyos: entry })
  client.request = async () => []
  await assert.rejects(client.appReleaseCatalog('0.6.27-rc.1'), /无法读取的发布信息/)
})

test('Android release producers preserve separately published HarmonyOS metadata', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-harmony-release-catalog-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, value) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(value))
  }
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
  const run = (...args) => {
    const env = { ...process.env, HOME: root, USERPROFILE: root, DSH_HOME: root, DSH_REMOTE_FS_ROOT: root,
      TOKEN: 'isolated-harmony-release-catalog' }
    for (const key of Object.keys(env)) if (/^(?:https?|all|no)_proxy$/i.test(key)) delete env[key]
    const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr || result.stdout)
  }
  fs.mkdirSync(path.join(root, 'scripts'))
  for (const name of ['release.mjs', 'android-version.mjs', 'prepare-version.mjs', 'prepare-diagnostics-build.mjs', 'publish.js']) {
    fs.copyFileSync(path.join(repo, 'scripts', name), path.join(root, 'scripts', name))
  }
  fs.mkdirSync(path.join(root, 'android/app/src/main/java'), { recursive: true })
  write('package.json', { version: '0.9.1', androidVersionCode: 9210, updateNotes: 'Synthetic Android update' })
  write('package-lock.json', { version: '0.9.1', packages: { '': { version: '0.9.1' } } })
  write('packages/plugin/package.json', { version: '0.9.1' })
  write('public/update.json', { version: '0.9.1', harmonyos: entry })
  write('android/app/build/outputs/apk/debug/app-debug.apk', 'synthetic file')
  for (const args of [['scripts/release.mjs', '0.9.2', '--dry-run'], ['scripts/prepare-version.mjs'], ['scripts/publish.js']]) {
    run(...args)
    const catalog = read('public/update.json')
    assert.equal(catalog.version, '0.9.2')
    assert.equal(catalog.apkUrl, 'dsh-remote.apk')
    assert.deepEqual(catalog.harmonyos, entry)
  }
})
