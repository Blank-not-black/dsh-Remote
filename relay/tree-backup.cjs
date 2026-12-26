'use strict'
const fs = require('node:fs')
const path = require('node:path')

const MAX_BLOB = 196608
function fault(code, status) { return Object.assign(new Error(code), { code, status }) }

function record(value, stored) {
  if (value && typeof value === 'object' && Reflect.ownKeys(value).length === 2 &&
      Object.hasOwn(value, 'revision') && Object.hasOwn(value, 'blob')) {
    const { revision, blob } = value
    if (Number.isSafeInteger(revision) && revision >= (stored ? 1 : 0) &&
        typeof blob === 'string' && blob.length >= 32 && blob.length <= MAX_BLOB &&
        /^[A-Za-z0-9_-]+$/.test(blob)) return { revision, blob }
  }
  throw stored ? fault('TREE_CORRUPT', 503) : fault('INVALID_TREE_BACKUP', 400)
}

function load(target) {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false })
  if (!stat) return { revision: 0, blob: null }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BLOB + 64) throw fault('TREE_CORRUPT', 503)
  const text = fs.readFileSync(target, 'utf8')
  let parsed
  try { parsed = JSON.parse(text) } catch { throw fault('TREE_CORRUPT', 503) }
  return record(parsed, true)
}

function save(target, input) {
  // The exclusive lock doubles as the staging file. Rename publishes and
  // releases it together. Never unlink a subsequent writer's lock.
  const lock = target + '.lock'
  let fd
  try { fd = fs.openSync(lock, 'wx', 0o600) } catch (err) {
    if (err.code === 'EEXIST') throw fault('TREE_BUSY', 503)
    throw err
  }
  try {
    let next
    try {
      const current = load(target)
      if (input.revision !== current.revision) throw fault('TREE_CONFLICT', 409)
      if (current.revision === Number.MAX_SAFE_INTEGER) throw fault('TREE_REVISION_EXHAUSTED', 503)
      next = { revision: current.revision + 1, blob: input.blob }
      fs.writeFileSync(fd, JSON.stringify(next))
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    fs.renameSync(lock, target)
    return next
  } catch (err) {
    fs.unlinkSync(lock)
    throw err
  }
}

function createTreeBackup(file) {
  const dir = path.resolve(file) + '.trees'
  function access(owner, operation) {
    if (typeof owner !== 'string' || !/^[0-9a-f]{32}$/.test(owner)) throw fault('INVALID_TREE_OWNER', 400)
    try {
      try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (err) {
        if (err.code !== 'EEXIST') throw err
      }
      const stat = fs.lstatSync(dir)
      if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077))) {
        throw fault('TREE_STORAGE', 503)
      }
      return operation(path.join(dir, owner + '.json'))
    } catch (err) {
      if (err.status) throw err
      throw fault('TREE_STORAGE', 503)
    }
  }
  return {
    read(owner) { return access(owner, load) },
    write(owner, value) {
      const input = record(value, false)
      return access(owner, target => {
        const next = save(target, input)
        if (process.platform !== 'win32') {
          const fd = fs.openSync(dir, 'r')
          try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
        }
        return next
      })
    }
  }
}

module.exports = { createTreeBackup }
