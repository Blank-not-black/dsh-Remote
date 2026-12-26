'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createTreeBackup } = require('../relay/tree-backup.cjs')

const owner = '0123456789abcdef'.repeat(2)
const other = 'b'.repeat(32)
const blob = 'Az0_9-xY'.repeat(4)
const initial = { revision: 0, blob }

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-backup-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'registry.json')
  fs.writeFileSync(file, '{}')
  const dir = file + '.trees'
  return { root, file, dir, target: path.join(dir, owner + '.json'), store: createTreeBackup(file) }
}

test('private per-owner snapshots persist and stale writes leave the winner intact', t => {
  const { store, file, dir, target } = fixture(t)
  const second = createTreeBackup(file)
  assert.deepEqual(store.read(owner), { revision: 0, blob: null })
  assert.deepEqual(store.write(owner, initial), { revision: 1, blob })
  assert.deepEqual(second.read(other), { revision: 0, blob: null })
  second.write(other, initial)
  const large = '-'.repeat(196608)
  assert.deepEqual(second.write(owner, { revision: 1, blob: large }), { revision: 2, blob: large })
  for (const revision of [0, 1, 3]) {
    assert.throws(() => store.write(owner, { revision, blob }), { status: 409, code: 'TREE_CONFLICT' })
  }
  assert.deepEqual(createTreeBackup(file).read(owner), { revision: 2, blob: large })
  assert.deepEqual(store.read(other), { revision: 1, blob })
  assert.equal(fs.readFileSync(file, 'utf8'), '{}')
  assert.equal(fs.readdirSync(dir).length, 2)
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
    assert.equal(fs.statSync(target).mode & 0o777, 0o600)
  }
})

test('rejects path tricks, coercion, unknown fields and invalid revisions or ciphertext', t => {
  const { store } = fixture(t)
  for (const id of [null, [owner], '../' + owner, owner.toUpperCase(), owner.slice(1), owner + '0', owner + '\n']) {
    assert.throws(() => store.read(id), { status: 400, code: 'INVALID_TREE_OWNER' })
    assert.throws(() => store.write(id, initial), { status: 400, code: 'INVALID_TREE_OWNER' })
  }
  for (const value of [null, [], {}, { blob }, { revision: 0 }, { ...initial, extra: true },
    ...[-1, 0.5, '0', null, NaN, Infinity, 2 ** 53].map(revision => ({ revision, blob })),
    ...[null, [blob], blob.slice(1), blob + '=', blob + '/', blob + '+', blob + '\n',
      'a'.repeat(196609)].map(blob => ({ revision: 0, blob }))]) {
    assert.throws(() => store.write(owner, value), { status: 400, code: 'INVALID_TREE_BACKUP' })
  }
  assert.deepEqual(store.read(owner), { revision: 0, blob: null })
})

test('corrupt snapshots cannot be read or replaced, even with revision zero', t => {
  const { store, target } = fixture(t)
  store.write(owner, initial)
  for (const text of ['{', 'null', JSON.stringify(initial), JSON.stringify({ revision: 1, blob: null }),
    JSON.stringify({ revision: 1, blob, extra: true }), ' '.repeat(200000)]) {
    fs.writeFileSync(target, text)
    const error = { status: 503, code: 'TREE_CORRUPT' }
    assert.throws(() => store.read(owner), error)
    assert.throws(() => store.write(owner, initial), error)
    assert.equal(fs.readFileSync(target, 'utf8'), text)
    assert.equal(fs.existsSync(target + '.lock'), false)
  }
})

test('an existing lock blocks only that owner and never exposes staged bytes', t => {
  const { store, target } = fixture(t)
  store.write(owner, initial)
  fs.writeFileSync(target + '.lock', 'partial')
  assert.throws(() => store.write(owner, { revision: 1, blob }), { status: 503, code: 'TREE_BUSY' })
  assert.deepEqual(store.read(owner), { revision: 1, blob })
  assert.equal(fs.readFileSync(target + '.lock', 'utf8'), 'partial')
  assert.deepEqual(store.write(other, initial), { revision: 1, blob })
})

test('competing processes publish exactly one revision', async t => {
  const { root, file, store } = fixture(t)
  const script = `
    const [modulePath, file, owner, blob] = process.argv.slice(1)
    const store = require(modulePath).createTreeBackup(file)
    try {
      store.write(owner, { revision: 0, blob })
      require('node:fs').writeFileSync('winner-' + blob, '')
    } catch (err) {
      if (!['TREE_BUSY', 'TREE_CONFLICT'].includes(err.code)) throw err
    }
  `
  const env = { HOME: root, USERPROFILE: root, DSH_HOME: root, DSH_REMOTE_FS_ROOT: root, TOKEN: 'test-only' }
  const results = await Promise.allSettled(['a', 'b', 'c', 'd'].map(char =>
    promisify(execFile)(process.execPath, ['-e', script, require.resolve('../relay/tree-backup.cjs'),
      file, owner, char.repeat(32)], { env, cwd: root, timeout: 10000 })))
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const winners = fs.readdirSync(root).filter(name => name.startsWith('winner-')).map(name => name.slice(7))
  assert.equal(winners.length, 1)
  assert.deepEqual(store.read(owner), { revision: 1, blob: winners[0] })
})

test('directory and snapshot symlinks are rejected', { skip: process.platform === 'win32' }, t => {
  const { store, root, dir, target, file } = fixture(t)
  fs.symlinkSync(root, dir)
  assert.throws(() => store.write(owner, initial), { status: 503, code: 'TREE_STORAGE' })
  fs.unlinkSync(dir)
  fs.mkdirSync(dir, { mode: 0o700 })
  fs.symlinkSync(file, target)
  assert.throws(() => store.read(owner), { status: 503, code: 'TREE_CORRUPT' })
  assert.throws(() => store.write(owner, initial), { status: 503, code: 'TREE_CORRUPT' })
  assert.ok(fs.lstatSync(target).isSymbolicLink())
  assert.equal(fs.readFileSync(file, 'utf8'), '{}')
})
