'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/HostFiles.ets'), 'utf8')
const load = async () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

test('HarmonyOS file navigation stays inside POSIX roots and preserves names containing a backslash', async () => {
  const { boundedParent } = await load()
  const parent = (path, roots) => boundedParent({ path, roots, platform: 'linux', separator: '/' })
  assert.equal(parent('/srv/data/sub/inner/', ['/srv/data']), '/srv/data/sub')
  assert.equal(parent('/srv/data/back\\slash', ['/srv/data']), '/srv/data')
  assert.equal(parent('/srv/data', ['/srv/data']), undefined)
  assert.equal(parent('/srv/data-neighbor/sub', ['/srv/data']), undefined)
  assert.equal(parent('/srv/data/../different', ['/srv/data']), undefined)
  assert.equal(parent('/child', ['/']), '/')
})

test('HarmonyOS file navigation preserves Windows drive and UNC share boundaries', async () => {
  const { boundedParent } = await load()
  const parent = (path, roots) => boundedParent({ path, roots, platform: 'win32', separator: '\\' })
  assert.equal(parent('c:\\Users\\Fixture\\child', ['C:\\USERS\\fixture']), 'c:\\Users\\Fixture')
  assert.equal(parent('D:/work', ['d:/']), 'D:\\')
  assert.equal(parent('D:\\', ['D:\\']), undefined)
  assert.equal(parent('D:/work/projects', ['D:/work/project']), undefined)
  assert.equal(parent('\\\\NAS\\share\\child', ['\\\\nas\\share\\']), '\\\\NAS\\share')
  assert.equal(parent('\\\\NAS\\share', ['\\\\NAS\\share']), undefined)
  assert.equal(parent('\\\\NAS\\other\\child', ['\\\\NAS\\share']), undefined)
  assert.equal(parent('D:\\work\\child', ['C:\\work']), undefined)
})

test('HarmonyOS validates the exact response span, length and file version before appending bytes', async () => {
  const { rangeMatches } = await load()
  const snapshot = { size: 1025, etag: '"fixture-version"' }
  assert.equal(rangeMatches(snapshot, 0, 1023, 'bytes 0-1023/1025', '"fixture-version"', 1024), true)
  assert.equal(rangeMatches(snapshot, 1024, 1024, 'bytes 1024-1024/1025', '"fixture-version"', 1), true)
  assert.equal(rangeMatches(snapshot, 0, 1023, 'bytes 0-1023/1025', '"other-version"', 1024), false)
  assert.equal(rangeMatches(snapshot, 0, 1023, 'bytes 0-1023/1026', '"fixture-version"', 1024), false)
  assert.equal(rangeMatches(snapshot, 0, 1023, 'bytes 0-1023/1025', '"fixture-version"', 1023), false)
  assert.equal(rangeMatches(snapshot, 0, 1023, '', '"fixture-version"', 1024), false)
  assert.equal(rangeMatches(snapshot, 1025, 1025, 'bytes 1025-1025/1025', '"fixture-version"', 1), false)
})
