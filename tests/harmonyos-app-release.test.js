'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { stripTypeScriptTypes } = require('node:module')
const { createHash, randomUUID } = require('node:crypto')

const repo = path.join(__dirname, '..')
const servicePath = path.join(repo, 'harmonyos-next/entry/src/main/ets/services')
const source = fs.readFileSync(path.join(servicePath, 'AppRelease.ets'), 'utf8')
const { harmonyReleaseStatus, releaseStatusText, downloadableHarmonyRelease, harmonyDownloadUrl, PROJECT_RELEASES } =
  Function('return ' + stripTypeScriptTypes(`(function () {
  ${source.replace(/\bexport /g, '')}
  return { harmonyReleaseStatus, releaseStatusText, downloadableHarmonyRelease, harmonyDownloadUrl, PROJECT_RELEASES };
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
  assert.equal(result.release.downloadUrl, entry.hapUrl)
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
    '/download/harmonyos-v0.6.27/dsh-remote-harmonyos-0.6.27-rc.1-unsigned.hap',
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

test('HarmonyOS derives a release download address only from a matching tag and safe asset', () => {
  assert.equal(harmonyDownloadUrl(PROJECT_RELEASES + '/tag/v0.6.27', '0.6.27', 'dsh-remote.hap'),
    PROJECT_RELEASES + '/download/v0.6.27/dsh-remote.hap')
  assert.equal(harmonyDownloadUrl(PROJECT_RELEASES + '/tag/harmonyos-v0.6.27', '0.6.27', 'dsh-remote-harmonyos.hap'),
    entry.hapUrl)
  assert.equal(harmonyDownloadUrl(PROJECT_RELEASES + '/tag/v0.6.28', '0.6.27', 'dsh-remote.hap'), undefined)
  assert.equal(harmonyDownloadUrl(PROJECT_RELEASES + '/tag/v0.6.27', '0.6.27', 'entry-default-unsigned.hap'), undefined)
  assert.equal(harmonyDownloadUrl('https://example.test/tag/v0.6.27', '0.6.27', 'dsh-remote.hap'), undefined)
  assert.equal(harmonyDownloadUrl(PROJECT_RELEASES + '/tag/v0.6.27', '0.6.27', '../dsh-remote.hap'), undefined)
})

test('HarmonyOS only offers in-app download for an applicable release with a checksum', () => {
  const available = harmonyReleaseStatus({ harmonyos: entry }, app)
  assert.equal(downloadableHarmonyRelease(available).version, '0.6.27')
  assert.equal(downloadableHarmonyRelease(harmonyReleaseStatus({}, app)), undefined)
  assert.equal(downloadableHarmonyRelease(harmonyReleaseStatus({ harmonyos: { ...entry, minApi: 27 } }, app)), undefined)
  assert.equal(downloadableHarmonyRelease(harmonyReleaseStatus({ harmonyos: { ...entry, bundleName: 'com.example.x' } }, app)),
    undefined)
  assert.equal(downloadableHarmonyRelease(harmonyReleaseStatus({ harmonyos: entry }, { ...app, versionCode: 6271 })), undefined)
  const preview = { ...entry, version: '0.6.28-rc.2', versionCode: 6282,
    hapUrl: PROJECT_RELEASES + '/download/v0.6.28-rc.2/dsh-remote-harmonyos.hap' }
  assert.equal(downloadableHarmonyRelease(harmonyReleaseStatus({ harmonyos: preview }, app)), undefined)
  const unsigned = harmonyReleaseStatus({ harmonyos: { ...entry, sha256: '' } }, app)
  assert.equal(unsigned.state, 'available')
  assert.equal(downloadableHarmonyRelease(unsigned), undefined)
  assert.match(releaseStatusText(unsigned), /未提供校验值/)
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

function updateDownloadFixture(replies) {
  const downloadSource = fs.readFileSync(path.join(servicePath, 'AppUpdateDownload.ets'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/\bexport /g, '')
  const requests = []
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let destroyed = 0
  const http = {
    RequestMethod: { GET: 'GET' },
    createHttp() {
      const callbacks = new Map()
      return {
        on: (name, callback) => callbacks.set(name, callback),
        off: name => callbacks.delete(name),
        destroy: () => { destroyed += 1 },
        async requestInStream(url, options) {
          requests.push({ url, options })
          if (startedResolve) { startedResolve(); startedResolve = undefined }
          const reply = replies.shift()
          assert.ok(reply, 'Unexpected HTTP request')
          callbacks.get('headersReceive')(reply.headers ?? {})
          for (const chunk of reply.chunks ?? []) callbacks.get('dataReceive')(Uint8Array.from(chunk).buffer)
          if (reply.errorCode) throw Object.assign(new Error('Native HTTP error'), { code: reply.errorCode })
          if (reply.hang) return new Promise(() => {})
          callbacks.get('dataEnd')()
          return reply.status
        }
      }
    }
  }
  const fileIo = {
    OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4 },
    open: location => ({ fd: fs.openSync(location, 'w') }),
    writeSync: (fd, bytes) => fs.writeSync(fd, Buffer.from(bytes).subarray(0, Math.min(bytes.byteLength, 3))),
    fsync: fs.fsyncSync,
    stat: fs.fstatSync,
    close: file => fs.closeSync(file.fd)
  }
  const cryptoFramework = {
    createMd() {
      const hash = createHash('sha256')
      return { updateSync: ({ data }) => hash.update(data), digestSync: () => ({ data: hash.digest() }) }
    }
  }
  const AppUpdateDownload = Function('util', 'fileIo', 'cryptoFramework', 'http', 'PROJECT_RELEASES', 'removeStaged',
    stripTypeScriptTypes(downloadSource) + '\nreturn AppUpdateDownload;')(
    { generateRandomUUID: randomUUID }, fileIo, cryptoFramework, http, PROJECT_RELEASES, fs.promises.unlink)
  return { download: new AppUpdateDownload(), requests, started, destroyed: () => destroyed }
}

function releaseFor(data, patch = {}) {
  return harmonyReleaseStatus({ harmonyos: { ...entry, sha256: createHash('sha256').update(data).digest('hex'), ...patch } },
    app).release
}

function tempCache(t) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-update-download-'))
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }))
  return cache
}

test('HarmonyOS verifies update bytes after an approved GitHub asset redirect', async t => {
  const cache = tempCache(t)
  const data = Buffer.from('fixture HAP bytes across packets')
  const asset = 'https://release-assets.githubusercontent.com/fixture/download?opaque=ok'
  const reply = { status: 200, headers: { 'Content-Length': data.length }, chunks: [data.subarray(0, 6), data.subarray(6)] }
  const fixture = updateDownloadFixture([{ errorCode: 2300047, headers: { Location: asset } }, reply])
  const progress = []
  const staged = await fixture.download.stage(releaseFor(data), cache, (received, total) => progress.push([received, total]))
  assert.deepEqual(fixture.requests.map(request => request.url), [entry.hapUrl, asset])
  for (const request of fixture.requests) {
    assert.equal(request.options.maxRedirects, 0)
    assert.equal(request.options.usingCache, false)
    assert.equal(request.options.connectTimeout, 8000)
    assert.ok(request.options.readTimeout > 0)
    assert.equal(request.options.header.Authorization, undefined)
    assert.equal(request.options.header.Cookie, undefined)
    assert.equal(request.options.header['Accept-Encoding'], 'identity')
  }
  assert.equal(staged.size, data.length)
  assert.deepEqual(fs.readFileSync(staged.path), data)
  assert.deepEqual(progress.at(-1), [data.length, data.length])
})

test('HarmonyOS reports received bytes when the update has no declared length', async t => {
  const cache = tempCache(t)
  const data = Buffer.from('fixture HAP without content length')
  const progress = []
  const fixture = updateDownloadFixture([{ status: 200, chunks: [data.subarray(0, 4), data.subarray(4)] }])
  const staged = await fixture.download.stage(releaseFor(data), cache, (received, total) => progress.push([received, total]))
  assert.equal(staged.size, data.length)
  assert.deepEqual(fs.readFileSync(staged.path), data)
  assert.deepEqual(progress[0], [0, -1])
  assert.deepEqual(progress.at(-1), [data.length, -1])
})

test('HarmonyOS refuses interrupted, failed, timed out and incomplete update downloads', async t => {
  const cache = tempCache(t)
  const data = Buffer.from('fixture HAP payload')
  const release = releaseFor(data)
  const cases = [
    [{ errorCode: 2300007 }, /无法从项目发布页下载安装包/],
    [{ errorCode: 2300028 }, /更新下载超时/],
    [{ status: 500, headers: { 'Content-Length': 0 } }, /暂时无法提供/],
    [{ status: 200, headers: { 'Content-Length': 0 } }, /下载不完整/],
    [{ status: 200, headers: { 'Content-Length': 10 }, chunks: [data.subarray(0, 4)] }, /下载不完整/],
    [{ status: 200, headers: { 'Content-Length': 128 * 1024 * 1024 + 1 } }, /超过 128 MiB/],
  ]
  for (const [reply, expected] of cases) {
    const fixture = updateDownloadFixture([reply])
    await assert.rejects(fixture.download.stage(release, cache), expected)
    assert.deepEqual(fs.readdirSync(cache), [])
  }
  const timedOut = updateDownloadFixture([{ hang: true }])
  await assert.rejects(timedOut.download.stage(release, cache, undefined, 60), /更新下载超时/)
  assert.deepEqual(fs.readdirSync(cache), [])
})

test('HarmonyOS refuses an update whose checksum does not match and cleans its cache', async t => {
  const cache = tempCache(t)
  const release = releaseFor(Buffer.from('expected HAP bytes'))
  const invalid = updateDownloadFixture([{ status: 200, headers: { 'Content-Length': '4' }, chunks: [Buffer.from('fake')] }])
  await assert.rejects(invalid.download.stage(release, cache), /SHA-256 校验失败/)
  assert.deepEqual(fs.readdirSync(cache), [])
})

test('HarmonyOS enforces the redirect allow-list and request budget', async t => {
  const cache = tempCache(t)
  const data = Buffer.from('fixture HAP payload')
  const release = releaseFor(data)
  for (const location of [
    'https://unrelated.example.test/payload.hap',
    'http://release-assets.githubusercontent.com/payload.hap',
    'https://user:pass@release-assets.githubusercontent.com/payload.hap',
    'https://github.com/Blank-not-black/dsh-Remote/releases/download/v0.6.27/x.hap',
  ]) {
    const fixture = updateDownloadFixture([{ status: 302, headers: { Location: location } }])
    await assert.rejects(fixture.download.stage(release, cache), /跳转地址不受信任/)
    assert.equal(fixture.requests.length, 1)
    assert.deepEqual(fs.readdirSync(cache), [])
  }
  const redirects = Array.from({ length: 4 }, (_, index) => ({ status: 302,
    headers: { Location: 'https://objects.githubusercontent.com/fixture/' + index } }))
  const tooMany = updateDownloadFixture(redirects)
  await assert.rejects(tooMany.download.stage(release, cache), /跳转次数过多/)
  assert.equal(tooMany.requests.length, 4)
  assert.deepEqual(fs.readdirSync(cache), [])
})

test('HarmonyOS refuses a release without a checksum before any request', async t => {
  const cache = tempCache(t)
  const release = harmonyReleaseStatus({ harmonyos: { ...entry, sha256: '' } }, app).release
  assert.equal(downloadableHarmonyRelease(harmonyReleaseStatus({ harmonyos: { ...entry, sha256: '' } }, app)), undefined)
  const fixture = updateDownloadFixture([])
  await assert.rejects(fixture.download.stage(release, cache), /未提供校验值/)
  assert.equal(fixture.requests.length, 0)
  assert.deepEqual(fs.readdirSync(cache), [])
})

test('HarmonyOS refuses a forged release download address before any request', async t => {
  const cache = tempCache(t)
  const release = releaseFor(Buffer.from('fixture HAP payload'))
  for (const downloadUrl of [
    'https://evil.example.test/dsh-remote.hap',
    PROJECT_RELEASES + '/download/v9.9.9/dsh-remote.hap',
    PROJECT_RELEASES + '/download/harmonyos-v0.6.27/dsh-remote.apk',
    PROJECT_RELEASES + '/download/harmonyos-v0.6.27/entry-default-unsigned.hap',
  ]) {
    const fixture = updateDownloadFixture([])
    await assert.rejects(fixture.download.stage({ ...release, downloadUrl }, cache), /安装包地址无效/)
    assert.equal(fixture.requests.length, 0)
    assert.deepEqual(fs.readdirSync(cache), [])
  }
})

test('HarmonyOS cancels an in-flight update, aborts the request and removes the staged file', async t => {
  const cache = tempCache(t)
  const fixture = updateDownloadFixture([{ hang: true }])
  const pending = fixture.download.stage(releaseFor(Buffer.from('fixture HAP payload')), cache, undefined, 5000)
  await fixture.started
  fixture.download.cancel()
  await assert.rejects(pending, /已取消更新下载/)
  assert.ok(fixture.destroyed() >= 1)
  assert.deepEqual(fs.readdirSync(cache), [])
})

test('HarmonyOS about page keeps stable update controls and never installs a HAP silently', () => {
  const about = fs.readFileSync(path.join(repo, 'harmonyos-next/entry/src/main/ets/components/AppAboutPage.ets'), 'utf8')
  for (const id of ['download_harmonyos_update', 'cancel_harmonyos_download', 'retry_harmonyos_download',
    'harmonyos_download_progress', 'harmonyos_update_status', 'check_harmonyos_update']) {
    assert.match(about, new RegExp(`\\.id\\('${id}'\\)`), id)
  }
  assert.match(about, /saveToDevice\(/)
  assert.doesNotMatch(about, /installBundle|bundleManager\.install|installer\./)
  const profile = fs.readFileSync(path.join(repo, 'harmonyos-next/build-profile.json5'), 'utf8')
  assert.match(profile, /"signingConfigs":\s*\[\s*\]/)
  const ohPackage = fs.readFileSync(path.join(repo, 'harmonyos-next/entry/oh-package.json5'), 'utf8')
  assert.match(ohPackage, /"dependencies":\s*\{\s*\}/)
})

test('HarmonyOS uses the Android launcher mark in the app and launch window', () => {
  const root = path.join(repo, 'harmonyos-next')
  const appIcon = fs.readFileSync(path.join(root, 'AppScope/resources/base/media/remote_icon.svg'), 'utf8')
  const entryIcon = fs.readFileSync(path.join(root, 'entry/src/main/resources/base/media/remote_icon.svg'), 'utf8')
  assert.equal(entryIcon, appIcon)
  const mark = svg => Array.from(svg.matchAll(/<path d="([^"]+)"/g), m => m[1])
  const brand = mark(fs.readFileSync(path.join(repo, 'public/plugin-icon.svg'), 'utf8'))
  assert.equal(brand.length, 2)
  for (const stroke of brand) assert.ok(mark(appIcon).includes(stroke))
  assert.match(appIcon, /<rect width="24" height="24" fill=/)
  assert.match(fs.readFileSync(path.join(root, 'AppScope/app.json5'), 'utf8'), /"icon":\s*"\$media:remote_icon"/)
  const entry = fs.readFileSync(path.join(root, 'entry/src/main/module.json5'), 'utf8')
  for (const name of ['icon', 'startWindowIcon']) assert.ok(entry.includes('"' + name + '": "$media:remote_icon"'))
})

test('HarmonyOS AppGallery builds keep sideload updates exclusive to the default product', () => {
  const profile = JSON.parse(fs.readFileSync(path.join(repo, 'harmonyos-next/build-profile.json5'), 'utf8'))
  const store = profile.app.products.find(p => p.name === 'appgallery')
  assert.equal(store.compatibleSdkVersion, '6.1.0(23)')
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'harmonyos-next/AppScope/app.json5'), 'utf8')).app
  assert.equal(profile.app.products.find(p => p.name === 'default').versionName, undefined)
  assert.match(store.versionName, /^\d+(?:\.\d+){2,3}$/)
  assert.equal(store.versionName, manifest.versionName.replace(/-rc\.(\d+)$/, '.$1'))
  assert.equal(store.versionCode ?? manifest.versionCode, manifest.versionCode)
  assert.deepEqual(profile.app.signingConfigs, [])
  const target = profile.modules.find(m => m.name === 'entry').targets.find(t => t.name === 'default')
  assert.ok(['default', 'appgallery'].every(name => target.applyToProducts.includes(name)))
  const about = fs.readFileSync(path.join(servicePath, '../components/AppAboutPage.ets'), 'utf8')
  const fn = about.match(/function usesGatewayUpdates\(product: string\): boolean \{[^}]+\}/)[0]
  const enabled = Function(stripTypeScriptTypes(fn) + '\nreturn usesGatewayUpdates')()
  assert.equal(enabled('default'), true)
  assert.equal(enabled('appgallery'), false)
  assert.equal(enabled('unknown'), false)
  assert.match(about, /if \(usesGatewayUpdates\(PRODUCT_NAME\)\) \{\s*this\.updateGroup\(\)\s*\} else \{[^]*harmonyos_store_update_notice/)
  for (const name of ['checkUpdates', 'downloadUpdate']) {
    const start = about.indexOf('private async ' + name + '(')
    const method = about.slice(start, about.indexOf('\n  }', start))
    assert.match(method, /if \(!usesGatewayUpdates\(PRODUCT_NAME\).*\) return;/)
  }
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
  write('android/app/build/outputs/apk/debug/output-metadata.json', {
    applicationId: 'com.dshremote.app', elements: [{ outputFile: 'app-debug.apk', versionName: '0.9.2', versionCode: 9211 }]
  })
  for (const args of [['scripts/release.mjs', '0.9.2', '--dry-run'], ['scripts/prepare-version.mjs'], ['scripts/publish.js']]) {
    run(...args)
    const catalog = read('public/update.json')
    assert.equal(catalog.version, '0.9.2')
    assert.equal(catalog.apkUrl, 'dsh-remote.apk')
    assert.deepEqual(catalog.harmonyos, entry)
  }
})

test('gateway releases and Android-only manifests never prompt HarmonyOS on launch or reconnect', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'harmonyos-next/AppScope/app.json5'), 'utf8')).app
  const about = fs.readFileSync(path.join(servicePath, '../components/AppAboutPage.ets'), 'utf8')
  const index = fs.readFileSync(path.join(servicePath, '../pages/Index.ets'), 'utf8')
  const setup = about.slice(about.indexOf('  aboutToAppear()'), about.indexOf('  aboutToDisappear()'))
  const check = about.slice(about.indexOf('  private async checkUpdates()'), about.indexOf('\n  }', about.indexOf('  private async checkUpdates()')) + 4)
  const gate = about.match(/function usesGatewayUpdates\(product: string\): boolean \{[^}]+\}/)[0]
  const code = stripTypeScriptTypes(gate + '\nclass About {\n' + setup + '\n' + check + '\n}')
  const make = Function('PRODUCT_NAME', 'bundleManager', 'deviceInfo', 'Gateway', 'harmonyReleaseStatus',
    'releaseStatusText', code + '\nreturn new About()')
  const bundle = { BundleFlag: {}, getBundleInfoForSelfSync: () => ({ name: manifest.bundleName,
    versionCode: manifest.versionCode, versionName: manifest.versionName }) }
  assert.doesNotMatch(index, /appReleaseCatalog\(|harmonyReleaseStatus\(|\.checkUpdates\(/)
  assert.equal((about.match(/this\.checkUpdates\(\)/g) || []).length, 1)
  assert.match(about, /onTap: \(\) => \{ void this\.checkUpdates\(\); \}/)
  for (const product of ['default', 'appgallery']) {
    for (const version of ['0.9.3', '0.9.4-rc.8', '0.9.4', '0.9.4']) {
      let reads = 0
      class Reader {
        async appReleaseCatalog() { reads++; return { version, apkUrl: 'dsh-remote.apk', versionCode: 8099 } }
        close() {}
      }
      const page = make(product, bundle, { sdkApiVersion: 26 }, Reader, harmonyReleaseStatus, releaseStatusText)
      page.connection = { version }
      page.aboutToAppear()
      page.aboutToAppear()
      assert.equal(reads, 0)
      assert.equal(page.result, undefined)
      await page.checkUpdates()
      assert.equal(reads, product === 'default' ? 1 : 0)
      assert.equal(page.result?.state, product === 'default' ? 'unlisted' : undefined)
    }
  }
})
