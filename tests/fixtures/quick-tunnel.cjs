'use strict'
// Loaded only by the isolated gateway under test. Never run an actual tunnel.
const child = require('node:child_process')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path')
const spawn = child.spawn
child.spawn = (bin, args, options) => {
  if (bin !== process.env.DSH_REMOTE_CLOUDFLARED) return spawn(bin, args, options)
  assert.equal(options.shell, false)
  assert.equal(options.env.TOKEN, undefined)
  assert.equal(options.env.DSH_UPSTREAM, undefined)
  const origin = args[args.indexOf('--url') + 1]
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  fs.writeFileSync(path.join(process.env.HOME, 'fake-origin'), origin)
  const fake = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, exitCode: null,
    kill() { setImmediate(() => fake.emit('exit', 1)) }
  })
  setImmediate(() => {
    fake.stderr.write('| https://bad.trycloudflare.com.example.org |\n| https://test-only.')
    fake.stderr.write('trycloudflare.com   |\r\nINF Registered tunnel connection connIndex=0\n')
  })
  return fake
}
