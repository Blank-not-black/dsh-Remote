'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/CacheUsageFormat.ets'), 'utf8')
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
