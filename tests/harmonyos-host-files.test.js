'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/HostFiles.ets'), 'utf8')
const page = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/components/HostFilesPage.ets'), 'utf8')
const load = async () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

function between(start, end) {
  const from = page.indexOf(start)
  const to = page.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, 'missing source range: ' + start + ' .. ' + end)
  return page.slice(from, to)
}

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

test('HarmonyOS host upload keeps the picked directory scope while the picker or target is pending', async () => {
  const { uploadLocksNavigation, uploadRefreshScope, uploadScope } = await load()
  assert.equal(uploadLocksNavigation(false, false), false, 'normal browsing stays interactive')
  assert.equal(uploadLocksNavigation(true, false), true, 'the open picker locks folder navigation')
  assert.equal(uploadLocksNavigation(false, true), true, 'a staged or uploading target locks folder navigation')
  const parents = ['/srv/data']
  const target = uploadScope('/srv/data/reports', parents)
  parents.push('/srv/elsewhere')
  assert.deepEqual(target, { path: '/srv/data/reports', parents: ['/srv/data'] })
  const refresh = uploadRefreshScope(target)
  assert.deepEqual(refresh, { path: '/srv/data/reports', parents: ['/srv/data'] })
  refresh.parents.push('/srv/data/old')
  assert.deepEqual(target.parents, ['/srv/data'], 'the refresh route owns its parents')
})

test('HarmonyOS host file page locks folder navigation and refreshes the target with its own parents', () => {
  const imports = between('import {', "} from '../services/HostFiles';")
  for (const name of ['HostFileScope', 'uploadLocksNavigation', 'uploadRefreshScope', 'uploadScope']) {
    assert.match(imports, new RegExp('\\b' + name + '\\b'), 'HostFilesPage imports ' + name)
  }
  assert.match(page, /private navigationLocked\(\): boolean \{\s*return uploadLocksNavigation\(this\.uploadPicker, this\.uploadName !== ''\);\s*\}/)
  const openDirectory = between('private async openDirectory(', 'private async openEntry(')
  const guard = openDirectory.indexOf('if (this.navigationLocked()) return;')
  assert.ok(guard >= 0, 'all directory jumps go through the navigation lock')
  assert.ok(guard < openDirectory.indexOf('this.generation'), 'the lock must run before navigation side effects')
  const scopeBar = between('private scopeBar()', '// 路径行')
  assert.equal((scopeBar.match(/!this\.navigationLocked\(\)/g) ?? []).length, 2,
    'both scope segments are disabled while an upload target is pending')
  const pathRow = between('// 路径行', 'private actionButton')
  assert.match(pathRow, /isEnabled: !!this\.parent\(\) && !this\.loading && !this\.navigationLocked\(\)/)
  assert.match(pathRow, /isEnabled: !this\.loading && !this\.navigationLocked\(\)/)
  const pick = between('private async pickUpload()', 'private async sendUpload()')
  assert.match(pick, /const target = uploadScope\(directory\.path, this\.parents\);/)
  assert.match(pick, /new FileUpload\(this\.connection, target\.path, name, uris\[0\], context\.cacheDir\)/)
  assert.match(pick, /this\.uploadScope = target;/)
  const cleanup = pick.slice(pick.lastIndexOf('finally {'))
  assert.match(cleanup, /if \(this\.active\) this\.uploadPicker = false;/)
  assert.equal(cleanup.includes('current('), false, 'picker cleanup must not depend on the generation check')
  const send = between('private async sendUpload()', 'private async discardUpload()')
  assert.match(send, /const scope = this\.uploadScope;/)
  assert.match(send, /const route = uploadRefreshScope\(scope\);/)
  assert.match(send, /this\.openDirectory\(route\.path, route\.parents\)/)
  assert.ok(send.indexOf("this.uploadName = '';") < send.indexOf('this.openDirectory(route.path, route.parents)'),
    'the completion refresh runs after the reactive upload lock is cleared')
  assert.equal(/openDirectory\([^)]*this\.parents\)/.test(send), false,
    'the completion refresh must not reuse the current page parents')
  assert.match(between('private async discardUpload()', 'private uploadPanel'),
    /this\.uploadScope = undefined;/)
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
