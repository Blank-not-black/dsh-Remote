'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const { readFileSync } = fs
const { stripTypeScriptTypes } = require('node:module')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')
const { compileFunction } = require('node:vm')

const ets = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const source = readFileSync(join(ets, 'services/CacheUsageFormat.ets'), 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
const uuid = '8f9e7d6c-5b4a-4321-8fed-cba987654321'
const digest = 'a'.repeat(64)

test('HarmonyOS formats cache sizes with bounded binary units', async () => {
  const { formatCacheSize } = await load()
  assert.equal(formatCacheSize(0), '0 B')
  assert.equal(formatCacheSize(1), '1 B')
  assert.equal(formatCacheSize(1023), '1023 B')
  assert.equal(formatCacheSize(1024), '1.0 KB')
  assert.equal(formatCacheSize(1536), '1.5 KB')
  assert.equal(formatCacheSize(1024 * 1024), '1.0 MB')
  assert.equal(formatCacheSize(1024 * 1024 * 1024), '1.0 GB')
  assert.equal(formatCacheSize(-1), '0 B')
  assert.equal(formatCacheSize(Number.NaN), '0 B')
  assert.equal(formatCacheSize(Number.POSITIVE_INFINITY), '0 B')
})

test('HarmonyOS reports readable cleanup results', async () => {
  const { cacheClearText } = await load()
  assert.equal(cacheClearText(0, 0), '没有可清理的内容。')
  assert.equal(cacheClearText(3, 1024), '已清理 3 项，释放 1.0 KB。')
  assert.equal(cacheClearText(-2, 4096), '没有可清理的内容。')
  assert.equal(cacheClearText(1, 0), '已清理 1 项，释放 0 B。')
})

test('HarmonyOS labels cache categories', async () => {
  const { cacheCategoryLabel } = await load()
  assert.equal(cacheCategoryLabel('images'), '图片缓存')
  assert.equal(cacheCategoryLabel('history'), '历史缓存')
  assert.equal(cacheCategoryLabel('temp'), '临时文件')
})

test('HarmonyOS only claims staged transfer names as temporary cache', async () => {
  const { tempCacheEntry } = await load()
  assert.equal(tempCacheEntry('host-file-' + uuid), true)
  assert.equal(tempCacheEntry('host-upload-' + uuid), true)
  assert.equal(tempCacheEntry('session-export-' + uuid), true)
  assert.equal(tempCacheEntry('host-file-' + uuid + '.part'), false)
  assert.equal(tempCacheEntry('host-file-abc'), false)
  assert.equal(tempCacheEntry('chat-images'), false)
  assert.equal(tempCacheEntry('../host-file-' + uuid), false)
  assert.equal(tempCacheEntry('host-file-' + uuid + '/../entry'), false)
  assert.equal(tempCacheEntry('HOST-FILE-' + uuid), false)
  assert.equal(tempCacheEntry('host-file-' + uuid.toUpperCase()), false)
  assert.equal(tempCacheEntry(''), false)
})

test('HarmonyOS maps attachment IDs to safe cache file names', async () => {
  const { cacheImageFileName } = await load()
  assert.equal(cacheImageFileName(digest), digest + '.img')
  assert.equal(cacheImageFileName('sha256:' + digest), digest + '.img')
  assert.equal(cacheImageFileName('sha256:' + digest.toUpperCase()), '')
  assert.equal(cacheImageFileName(digest.slice(1)), '')
  assert.equal(cacheImageFileName(digest + 'a'), '')
  assert.equal(cacheImageFileName('../' + digest), '')
  assert.equal(cacheImageFileName('sha256:../../../etc/passwd'), '')
  assert.equal(cacheImageFileName(''), '')
})

test('HarmonyOS trims expired cache files before accounting for size', async () => {
  const { cacheTrimPlan } = await load()
  const now = 1700000000000
  const limits = { bytes: 1000, entries: 10, maxAgeMs: 60 * 1000 }
  assert.deepEqual(cacheTrimPlan([
    { name: 'old.img', bytes: 10, mtime: now - 60001 },
    { name: 'fresh.img', bytes: 10, mtime: now - 59999 }
  ], limits, now), ['old.img'])
  assert.deepEqual(cacheTrimPlan([{ name: 'fresh.img', bytes: 10, mtime: now - 59999 }], limits, now), [])
  assert.deepEqual(cacheTrimPlan([{ name: 'old.img', bytes: 10, mtime: 0 }], limits, now), ['old.img'])
  assert.deepEqual(cacheTrimPlan([
    { name: 'old.img', bytes: 10, mtime: now - 60001 }
  ], { bytes: 1000, entries: 10, maxAgeMs: 0 }, now), [])
})

test('HarmonyOS trims cache files by entry count and total bytes, oldest first', async () => {
  const { cacheTrimPlan } = await load()
  const now = 1700000000000
  const limits = { bytes: 10000, entries: 2, maxAgeMs: 0 }
  assert.deepEqual(cacheTrimPlan([
    { name: 'oldest.img', bytes: 10, mtime: 1 },
    { name: 'middle.img', bytes: 10, mtime: 2 },
    { name: 'newest.img', bytes: 10, mtime: 3 }
  ], limits, now), ['oldest.img'])
  assert.deepEqual(cacheTrimPlan([
    { name: 'a.img', bytes: 60, mtime: 3 },
    { name: 'b.img', bytes: 60, mtime: 2 },
    { name: 'c.img', bytes: 60, mtime: 1 }
  ], { bytes: 100, entries: 10, maxAgeMs: 0 }, now), ['b.img', 'c.img'])
  assert.deepEqual(cacheTrimPlan([
    { name: 'a.img', bytes: 10, mtime: 2 },
    { name: 'b.img', bytes: 10, mtime: 1 }
  ], { bytes: 100, entries: 0, maxAgeMs: 0 }, now), ['a.img', 'b.img'])
})

test('HarmonyOS sums visible cache categories without hiding history', async () => {
  const { cacheUsageTotals } = await load()
  assert.deepEqual(cacheUsageTotals([
    { kind: 'images', label: '图片缓存', bytes: 10, entries: 1, available: true },
    { kind: 'history', label: '历史缓存', bytes: 5, entries: 2, available: true }
  ]), { bytes: 15, entries: 3 })
  assert.deepEqual(cacheUsageTotals([]), { bytes: 0, entries: 0 })
})

function service(name, exports, imports) {
  const source = readFileSync(join(ets, 'services', name + '.ets'), 'utf8')
  const js = stripTypeScriptTypes(source).replace(/^import [\s\S]+?;\r?$/gm, '').replace(/^export /gm, '')
  return compileFunction(js + '\nreturn { ' + exports.join(', ') + ' }', Object.keys(imports))(...Object.values(imports))
}

async function setupCleanup(t) {
  const filesDir = fs.mkdtempSync(join(tmpdir(), 'dsh-harmonyos-history-'))
  t.after(() => fs.rmSync(filesDir, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const cacheDir = join(filesDir, 'cache')
  const historyDir = join(filesDir, 'history-cache')
  fs.mkdirSync(cacheDir)
  const fileIo = {
    accessSync: fs.existsSync,
    closeSync: ({ fd }) => fs.closeSync(fd),
    fsyncSync: fs.fsyncSync,
    listFileSync: fs.readdirSync,
    listFile: path => fs.promises.readdir(path),
    mkdirSync: fs.mkdirSync,
    openSync: path => ({ fd: fs.openSync(path, 'w') }),
    OpenMode: { CREATE: 1, WRITE_ONLY: 2, TRUNC: 4 },
    readTextSync: path => fs.readFileSync(path, 'utf8'),
    renameSync: fs.renameSync,
    statSync: fs.statSync,
    stat: path => fs.promises.stat(path),
    unlinkSync: fs.unlinkSync,
    unlink: path => fs.promises.unlink(path),
    writeSync: (fd, buffer) => fs.writeSync(fd, Buffer.from(buffer))
  }
  const historySource = readFileSync(join(ets, 'services/HistoryCache.ets'), 'utf8')
  const history = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(historySource)))
  const format = await load()
  const { HistoryCacheStore } = service('HistoryCacheStore', ['HistoryCacheStore'], {
    ...history, ...format, fileIo,
    util: { TextEncoder: class { encodeInto(text) { return new TextEncoder().encode(text) } } }
  })
  const usage = service('CacheUsage', ['clearAll', 'clearHistory', 'scanCacheUsage'], {
    ...format, fileIo,
    imageCacheUsage: async () => ({ bytes: 0, entries: 0 }),
    clearImageCache: async () => ({ bytes: 0, entries: 0 })
  })
  return { ...usage, store: new HistoryCacheStore({ filesDir }), HistoryCacheStore, filesDir, historyDir, cacheDir }
}

const hostA = { address: 'http://host-a', token: 'token-a' }
const hostB = { address: 'http://host-b', token: 'token-b' }
const hostPage = {
  events: [{ event: { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'cached' }] } } }],
  hasMore: false
}

test('HarmonyOS clears on-disk and queued history for all hosts and preserves other data', async t => {
  const { store, HistoryCacheStore, filesDir, historyDir, cacheDir, clearHistory, scanCacheUsage } = await setupCleanup(t)
  const settings = join(filesDir, 'settings.json')
  const staged = join(cacheDir, 'host-file-' + uuid)
  fs.writeFileSync(settings, 'kept')
  fs.writeFileSync(staged, 'kept')
  store.attach(hostA, 'a')
  store.remember('persisted', hostPage.events, false)
  store.attach(hostB, 'b')
  store.remember('persisted', hostPage.events, false)
  store.flush()
  assert.ok(store.load('persisted'))
  store.remember('queued', hostPage.events, false)
  assert.ok(store.load('queued'))
  fs.writeFileSync(join(historyDir, 'interrupted.json.pending'), 'incomplete')
  const before = (await scanCacheUsage(cacheDir, store)).categories.find(row => row.kind === 'history')
  assert.equal(before.entries, 5)
  assert.deepEqual(clearHistory(store), { bytes: before.bytes, entries: before.entries })
  assert.equal(store.load('queued'), undefined)
  assert.equal(store.load('persisted'), undefined)
  t.mock.timers.tick(1200)
  store.detach()
  store.attach(hostA, 'a')
  assert.equal(store.load('persisted'), undefined)
  const reopened = new HistoryCacheStore({ filesDir })
  reopened.attach(hostB, 'b')
  assert.equal(reopened.load('persisted'), undefined)
  assert.deepEqual(fs.readdirSync(historyDir), [])
  assert.equal(fs.readFileSync(settings, 'utf8'), 'kept')
  assert.equal(fs.readFileSync(staged, 'utf8'), 'kept')
})

test('HarmonyOS clear-all drops history before awaiting disk cleanup and accepts new pages afterwards', async t => {
  const { store, historyDir, cacheDir, clearAll, scanCacheUsage } = await setupCleanup(t)
  store.attach(hostA, 'a')
  store.remember('queued', hostPage.events, false)
  const staged = join(cacheDir, 'session-export-' + uuid)
  fs.writeFileSync(staged, 'temp')
  const before = (await scanCacheUsage(cacheDir, store)).categories.find(row => row.kind === 'history')
  assert.equal(before.entries, 1)
  assert.equal(before.bytes, 0)

  const index = readFileSync(join(ets, 'pages/Index.ets'), 'utf8')
  const method = index.slice(index.indexOf('  private async refreshHistory('),
    index.indexOf('  private async locateSearchMessage(')).trimStart().replace(/^private /, '')
  const js = stripTypeScriptTypes('class Index { ' + method + ' }')
  const refresh = compileFunction(js + '\nreturn Index.prototype.refreshHistory', ['GatewayError'])(Error)
  let respond
  const gateway = { history: () => new Promise(resolve => { respond = resolve }) }
  const applied = []
  const page = { gateway, historyCache: store, historyGeneration: 0, active: { sessionId: 'session' },
    applyHistory: value => applied.push(value), preview: { replace: () => false } }
  const inFlight = refresh.call(page, false)
  const clearing = clearAll(cacheDir, store)
  assert.equal(store.load('queued'), undefined)
  respond(hostPage)
  await inFlight
  assert.deepEqual(await clearing, { bytes: 4, entries: 2 })
  assert.equal(fs.existsSync(staged), false)
  assert.deepEqual(applied, [hostPage])
  assert.equal(store.load('session'), undefined)
  assert.deepEqual(fs.readdirSync(historyDir), [])
  const fresh = refresh.call(page, false)
  respond(hostPage)
  await fresh
  store.flush()
  assert.ok(store.load('session'))
})
