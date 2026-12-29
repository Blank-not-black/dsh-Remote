'use strict'

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '..')
const formatPath = join(root, 'harmonyos-next/entry/src/main/ets/services/CacheUsageFormat.ets')
const chatImagesPath = join(root, 'harmonyos-next/entry/src/main/ets/services/ChatImages.ets')
const cacheUsagePath = join(root, 'harmonyos-next/entry/src/main/ets/services/CacheUsage.ets')
const indexPath = join(root, 'harmonyos-next/entry/src/main/ets/pages/Index.ets')
const format = () =>
  import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(formatPath, 'utf8'))))

const digest = 'a'.repeat(64)
const uuidA = '8f9e7d6c-5b4a-4321-8fed-cba987654321'
const uuidB = '123e4567-e89b-42d3-a456-426614174000'
const cacheDir = '/data/app/el2/100/cache'

function hexName(index) {
  return 'a' + String(index).padStart(63, '0') + '.img'
}

function sliceMethod(source, signature) {
  const start = source.indexOf(signature)
  assert.ok(start >= 0, 'missing method: ' + signature)
  const end = source.indexOf('\n  private ', start + signature.length)
  return source.slice(start, end < 0 ? undefined : end)
}

test('HarmonyOS derives stable opaque host keys for the image cache', async () => {
  const { hostCacheKey } = await format()
  const key = hostCacheKey(uuidA)
  assert.match(key, /^[a-f0-9]{24}$/)
  assert.equal(hostCacheKey(uuidA), key)
  assert.equal(hostCacheKey('  ' + uuidA + '  '), key)
  assert.notEqual(key, hostCacheKey(uuidB))
  assert.equal(key.includes(uuidA), false)

  const hostile = hostCacheKey('http://192.168.1.5:8787|secret-token|note-私人')
  assert.match(hostile, /^[a-f0-9]{24}$/)
  assert.equal(hostile.includes('192.168.1.5'), false)
  assert.equal(hostile.includes('secret-token'), false)
  assert.equal(hostile.includes('私人'), false)

  assert.equal(hostCacheKey(''), '')
  assert.equal(hostCacheKey('   '), '')
  assert.equal(hostCacheKey('x'.repeat(129)), '')
  assert.match(hostCacheKey('x'.repeat(128)), /^[a-f0-9]{24}$/)
  assert.equal(hostCacheKey('bad\x00id'), '')
  assert.equal(hostCacheKey('line\nbreak'), '')
  assert.equal(hostCacheKey(undefined), '')
  assert.equal(hostCacheKey(null), '')
  assert.equal(hostCacheKey(42), '')
})

test('HarmonyOS isolates each host behind its own image cache directory', async () => {
  const { hostCacheKey, imageCacheDirectoryFor, imageCacheEntryName, imageCacheHostDirectoryName } = await format()
  const keyA = hostCacheKey(uuidA)
  const keyB = hostCacheKey(uuidB)
  assert.equal(imageCacheHostDirectoryName(keyA), true)
  assert.equal(imageCacheHostDirectoryName(keyB), true)
  const dirA = imageCacheDirectoryFor(cacheDir, keyA)
  const dirB = imageCacheDirectoryFor(cacheDir, keyB)
  assert.equal(dirA, cacheDir + '/chat-images/' + keyA)
  assert.equal(dirB, cacheDir + '/chat-images/' + keyB)
  assert.notEqual(dirA, dirB)
  assert.equal(dirA.startsWith(dirB + '/'), false)
  assert.equal(dirB.startsWith(dirA + '/'), false)

  // The path builder rejects anything that is not a produced host key, so no
  // caller can turn a stray string into a traversal out of the cache root.
  assert.equal(imageCacheDirectoryFor('', keyA), '')
  assert.equal(imageCacheDirectoryFor(cacheDir, ''), '')
  assert.equal(imageCacheDirectoryFor(cacheDir, '../escape'), '')
  assert.equal(imageCacheDirectoryFor(cacheDir, keyA + 'a'), '')
  assert.equal(imageCacheDirectoryFor(cacheDir, keyA.toUpperCase()), '')
  assert.equal(imageCacheDirectoryFor(cacheDir, 'legacy'), '')
  assert.equal(imageCacheHostDirectoryName('legacy'), false)
  assert.equal(imageCacheHostDirectoryName('..'), false)

  assert.equal(imageCacheEntryName(digest + '.img'), true)
  assert.equal(imageCacheEntryName('sha256:' + digest + '.img'), false)
  assert.equal(imageCacheEntryName(digest.toUpperCase() + '.img'), false)
  assert.equal(imageCacheEntryName(digest), false)
  assert.equal(imageCacheEntryName(digest + '.img.part'), false)
  assert.equal(imageCacheEntryName('junk.img'), false)
  assert.equal(imageCacheEntryName(''), false)
})

test('HarmonyOS trims each host image cache with the shared image limits', async () => {
  const { cacheTrimPlan, imageCacheTrimPlan, IMAGE_CACHE_MAX_AGE_MS, IMAGE_CACHE_MAX_BYTES,
    IMAGE_CACHE_MAX_ENTRIES } = await format()
  const now = 1700000000000
  const limits = { bytes: IMAGE_CACHE_MAX_BYTES, entries: IMAGE_CACHE_MAX_ENTRIES, maxAgeMs: IMAGE_CACHE_MAX_AGE_MS }

  const many = []
  for (let index = 0; index <= IMAGE_CACHE_MAX_ENTRIES; index++) {
    many.push({ name: 'f' + index + '.img', bytes: 10, mtime: now - index })
  }
  assert.deepEqual(imageCacheTrimPlan(many, now), ['f' + IMAGE_CACHE_MAX_ENTRIES + '.img'])
  assert.deepEqual(imageCacheTrimPlan(many, now),
    cacheTrimPlan(many, limits, now))

  assert.deepEqual(imageCacheTrimPlan([{ name: 'expired.img', bytes: 10, mtime: now - IMAGE_CACHE_MAX_AGE_MS - 1 }], now),
    ['expired.img'])
  assert.deepEqual(imageCacheTrimPlan([{ name: 'fresh.img', bytes: 10, mtime: now - IMAGE_CACHE_MAX_AGE_MS }], now), [])

  const big = []
  for (let index = 0; index < 5; index++) {
    big.push({ name: 'b' + index + '.img', bytes: IMAGE_CACHE_MAX_BYTES / 2 + 1, mtime: now - (5 - index) })
  }
  assert.deepEqual(imageCacheTrimPlan(big, now), ['b3.img', 'b2.img', 'b1.img', 'b0.img'])
})

test('HarmonyOS plans legacy image migration with conflicts, junk and caps', async () => {
  const { hostCacheKey, imageCacheDirectoryFor, imageCacheMigrationPlan,
    IMAGE_CACHE_MIGRATION_MAX_STEPS } = await format()
  const hostKey = hostCacheKey(uuidA)
  const hostDir = imageCacheDirectoryFor(cacheDir, hostKey)
  assert.ok(hostDir)

  const empty = { steps: [], pending: 0, ignored: 0 }

  let plan = imageCacheMigrationPlan(cacheDir, hostKey, [digest + '.img'], [])
  assert.deepEqual(plan, {
    steps: [{ name: digest + '.img', target: hostDir + '/' + digest + '.img', action: 'move' }],
    pending: 0, ignored: 0
  })
  assert.deepEqual(imageCacheMigrationPlan(cacheDir, hostKey, [digest + '.img'], [digest + '.img']), {
    steps: [{ name: digest + '.img', target: hostDir + '/' + digest + '.img', action: 'drop' }],
    pending: 0, ignored: 0
  })

  plan = imageCacheMigrationPlan(cacheDir, hostKey,
    ['junk.img', digest.toUpperCase() + '.img', '../' + digest + '.img', digest + '.img', digest + '.img'], [])
  assert.equal(plan.steps.length, 1)
  assert.deepEqual(plan.steps[0], { name: digest + '.img', target: hostDir + '/' + digest + '.img', action: 'move' })
  assert.equal(plan.ignored, 3)
  assert.equal(plan.pending, 0)

  const many = []
  for (let index = 0; index < IMAGE_CACHE_MIGRATION_MAX_STEPS + 2; index++) many.push(hexName(index))
  many.push('junk.img', digest + '.img')
  plan = imageCacheMigrationPlan(cacheDir, hostKey, many, [])
  assert.equal(plan.steps.length, IMAGE_CACHE_MIGRATION_MAX_STEPS)
  assert.equal(plan.pending, 3)
  assert.equal(plan.ignored, 1)
  assert.equal(plan.steps[0].name, many[0])
  assert.equal(plan.steps[IMAGE_CACHE_MIGRATION_MAX_STEPS - 1].name, many[IMAGE_CACHE_MIGRATION_MAX_STEPS - 1])
  assert.equal(plan.steps.every(step => step.action === 'move'), true)
  assert.deepEqual(plan, imageCacheMigrationPlan(cacheDir, hostKey, many, []))

  assert.deepEqual(imageCacheMigrationPlan(cacheDir, hostKey, [], [digest + '.img']), empty)
  assert.deepEqual(imageCacheMigrationPlan('', hostKey, [digest + '.img'], []), empty)
  assert.deepEqual(imageCacheMigrationPlan(cacheDir, '', [digest + '.img'], []), empty)
  assert.deepEqual(imageCacheMigrationPlan(cacheDir, '../evil', [digest + '.img'], []), empty)
})

test('HarmonyOS image cache hashing matches SHA-256 vectors', async () => {
  const { cacheSha256Hex } = await format()
  assert.equal(cacheSha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(cacheSha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  for (const value of ['dsh-remote', '中文主机标识', 'mixed é 😀 id', 'x'.repeat(55), 'a'.repeat(1000)]) {
    assert.equal(cacheSha256Hex(value), createHash('sha256').update(value, 'utf8').digest('hex'))
  }
})

test('HarmonyOS image cache stays host-scoped and dependency-free at the source level', async () => {
  const index = readFileSync(indexPath, 'utf8')
  const chatImages = readFileSync(chatImagesPath, 'utf8')
  const formatSource = readFileSync(formatPath, 'utf8')

  const removeHost = sliceMethod(index, 'private async removeHost(id: string): Promise<void> {')
  assert.ok(removeHost.includes('this.forgetProfileData(host)'))
  const forget = sliceMethod(index, 'private async forgetProfileData(host: HostProfile): Promise<void> {')
  assert.ok(forget.includes('hostCacheKey(id)'))
  assert.ok(forget.includes('clearHostImageCache(context.cacheDir, imageHostKey)'))

  const openImage = sliceMethod(index, 'private async openImage(item: ConversationImage): Promise<void> {')
  assert.ok(openImage.includes('hostCacheKey(this.activeHostId)'))
  assert.ok(openImage.includes('readHostCachedImage(cacheDir, hostKey, item.attachment)'))
  assert.ok(openImage.includes('rememberHostChatImage(cacheDir, hostKey, item.attachment, data)'))
  assert.ok(openImage.includes('const generation = ++this.imageGeneration'))
  assert.ok(openImage.includes('generation !== this.imageGeneration'))

  assert.equal(index.includes('readCachedImage'), false)
  assert.equal(index.includes('rememberChatImage'), false)

  // New files only ever land in a host directory; the flat root is listed,
  // unlinked and used as a rename source, never opened for writing.
  assert.ok(chatImages.includes('fileIo.open(hostPath'))
  assert.equal(/fileIo\.open\(imageCacheDirectory\(/.test(chatImages), false)
  assert.ok(chatImages.includes('await fileIo.rename(source, step.target)'))
  assert.ok(chatImages.includes('imageCacheDirectoryFor('))
  assert.ok(/export async function readHostCachedImage\(/.test(chatImages))
  assert.ok(/export async function rememberHostChatImage\(/.test(chatImages))
  assert.ok(/export async function clearHostImageCache\(/.test(chatImages))
  assert.equal(/export async function rememberChatImage\(/.test(chatImages), false)
  assert.equal(/export async function readCachedImage\(/.test(chatImages), false)

  // Only system kits and local modules are imported.
  const imported = [...chatImages.matchAll(/from '([^']+)'/g)].map(match => match[1])
  assert.ok(imported.length >= 5)
  for (const from of imported) {
    assert.ok(from.startsWith('@kit.') || from.startsWith('./'), from)
  }

  // The pure path module must stay import-free so Node can execute it.
  assert.equal(/^import[\s(]/m.test(formatSource), false)
  assert.equal(formatSource.includes('@kit.'), false)

  // The cleanup page keeps aggregating every host under one "图片缓存" label.
  const cacheUsage = readFileSync(cacheUsagePath, 'utf8')
  assert.ok(cacheUsage.includes('imageCacheUsage(cacheDir)'))
  assert.ok(cacheUsage.includes('clearImageCache(cacheDir)'))
  assert.equal(cacheUsage.includes('readHostCachedImage'), false)

  // Zero third-party runtime dependencies.
  for (const manifest of ['harmonyos-next/oh-package.json5', 'harmonyos-next/entry/oh-package.json5']) {
    const text = readFileSync(join(root, manifest), 'utf8')
    assert.match(text, /"dependencies"\s*:\s*\{\s*\}/, manifest)
  }
})
