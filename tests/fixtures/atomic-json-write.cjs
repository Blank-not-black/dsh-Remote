'use strict'
// Test-only CLI writers must publish JSON the same way the manager reads it:
// a reader polling inventory() must never observe a truncated profile file.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function writeJsonAtomic(file, value) {
  const stat = fs.existsSync(file) ? fs.statSync(file) : null
  const tmp = file + '.' + process.pid + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: stat ? stat.mode & 0o777 : 0o600 })
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(tmp, file); return }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      }
    }
  } finally {
    try { fs.unlinkSync(tmp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

function runAtomicManifestCli({ dir, script, argv, name }) {
  const manifestPath = path.join(dir, 'package.json')
  const scoped = file => {
    const resolved = path.resolve(dir, file)
    if (!resolved.startsWith(dir + path.sep)) throw new Error('path escapes fixture: ' + file)
    return resolved
  }
  let observations = 0, failure = null
  const observe = () => {
    observations++
    try { JSON.parse(fs.readFileSync(manifestPath, 'utf8')) } catch (error) { failure ||= error }
  }
  const fakeFs = {
    existsSync: file => fs.existsSync(scoped(file)),
    statSync: file => fs.statSync(scoped(file)),
    readFileSync: (file, options) => fs.readFileSync(scoped(file), options),
    writeFileSync: (file, data, options) => {
      const target = scoped(file)
      if (target !== manifestPath) { fs.writeFileSync(target, data, options); observe(); return }
      // A truncating writer exposes the first half to inventory(); a tmp+rename
      // writer only ever exposes the untouched official manifest here.
      const body = String(data)
      fs.writeFileSync(target, body.slice(0, body.length >> 1), options)
      observe()
      fs.writeFileSync(target, body.slice(body.length >> 1), typeof options === 'object' && options ? { ...options, flag: 'a' } : { flag: 'a' })
    },
    renameSync: (from, to) => fs.renameSync(scoped(from), scoped(to)),
    mkdirSync: (file, options) => fs.mkdirSync(scoped(file), options),
    unlinkSync: file => fs.unlinkSync(scoped(file)),
  }
  const sandbox = {
    require: request => {
      if (request === 'node:fs') return fakeFs
      if (request === 'node:path') return { join: path.join }
      throw new Error('unsupported fixture require: ' + request)
    },
    process: { cwd: () => dir, pid: 4242, argv },
    Int32Array, SharedArrayBuffer, Atomics,
  }
  vm.runInNewContext(script, sandbox, { filename: name + '.cjs' })
  if (!observations) throw new Error(name + ' never wrote the profile manifest')
  if (failure) throw failure
  return observations
}

module.exports = { writeJsonAtomic, source: writeJsonAtomic.toString(), runAtomicManifestCli }
