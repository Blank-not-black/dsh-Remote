'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

const origin = 'http://localhost'
const headers = { origin, 'x-forwarded-for': '192.0.2.10' }
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

test('Android 0.9.5 can discover the upgrade before login without exposing private health', async t => {
  const stack = await createRealisticStack({ gatewayEnvironment: () => ({ DSH_REMOTE_WEB_ENTRY: 'q'.repeat(32) }) })
  t.after(() => stack.stop())
  const get = route => fetch(stack.base + route, { headers })
  const version = (await (await get('/version.json')).json()).version
  const preflight = await fetch(stack.base + '/health?probe=live', {
    method: 'OPTIONS', headers: { ...headers, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
  })
  assert.ok(preflight.ok)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/)
  // The released app caches both anonymous responses, then compares health.version.
  for (const probe of ['live&t=123', 'live', 'fresh']) {
    const res = await get('/health?probe=' + probe)
    assert.equal(res.headers.get('access-control-allow-origin'), origin)
    assert.deepEqual(await res.json(), { ok: true, service: 'dsh-remote', protocol: { version: 1 }, version })
  }
  const other = await fetch(stack.base + '/health?probe=live', { headers: { ...headers, origin: 'https://other.invalid' } })
  assert.equal(other.headers.get('access-control-allow-origin'), null)
  assert.deepEqual(await other.json(), { ok: true, service: 'dsh-remote', protocol: { version: 1 } })
  assert.equal((await get('/health?probe=addresses')).status, 401)
  assert.equal((await get('/api/events.poll?kind=host&wait=0&check=1')).status, 401)
  assert.equal((await get('/app.js')).status, 404)
  const metadata = await get('/update.json?t=123&local=0.9.5')
  assert.equal(metadata.headers.get('access-control-allow-origin'), origin)
  const info = await metadata.json()
  assert.match(info.sha256, /^[a-f0-9]{64}$/)
  const url = new URL(info.apkUrl, stack.base + '/')
  assert.equal(url.origin, stack.base)
  assert.equal(url.pathname, '/dsh-remote.apk')
  const apk = await fetch(url, { headers: { accept: 'application/vnd.android.package-archive' } })
  assert.equal(apk.status, 200)
  assert.equal(apk.headers.get('content-type'), 'application/vnd.android.package-archive')
  assert.equal(apk.headers.get('cache-control'), 'no-store')
  const bytes = Buffer.from(await apk.arrayBuffer())
  assert.equal(bytes.length, Number(apk.headers.get('content-length')))
  assert.equal(digest(bytes), info.sha256)
})

test('Android download skips stale root APKs and refuses mismatched replacements', async t => {
  const good = Buffer.from('current-build')
  const old = Buffer.from('earlier-build')
  const stack = await createRealisticStack({
    gatewayNodeArgs: ['-e', "require(process.env.HOME + '/gateway.cjs')"],
    gatewayEnvironment(dir) {
      fs.copyFileSync(path.join(__dirname, '../gateway.js'), path.join(dir, 'gateway.cjs'))
      for (const folder of ['public', 'apk', 'packages/plugin/apk']) fs.mkdirSync(path.join(dir, folder), { recursive: true })
      fs.writeFileSync(path.join(dir, 'public/update.json'), JSON.stringify({ version: '0.10.1', apkUrl: 'dsh-remote.apk', sha256: digest(good) }))
      fs.writeFileSync(path.join(dir, 'apk/dsh-remote.apk'), old)
      fs.writeFileSync(path.join(dir, 'packages/plugin/apk/dsh-remote.apk'), good)
    },
  })
  t.after(() => stack.stop())
  const url = stack.base + '/dsh-remote.apk'
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(Number(head.headers.get('content-length')), good.length)
  assert.deepEqual(Buffer.from(await (await fetch(url + '?dshPatch=retry')).arrayBuffer()), good)
  fs.writeFileSync(path.join(stack.tmpRoot, 'packages/plugin/apk/dsh-remote.apk'), old)
  const missing = await fetch(url, { headers })
  assert.equal(missing.status, 404)
  assert.equal(missing.headers.get('cache-control'), 'no-store')
  assert.equal(missing.headers.get('access-control-allow-origin'), origin)
  fs.writeFileSync(path.join(stack.tmpRoot, 'apk/dsh-remote.apk'), good)
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), good)
  fs.writeFileSync(path.join(stack.tmpRoot, 'public/update.json'), JSON.stringify({ sha256: digest(old) }))
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), old)
  fs.writeFileSync(path.join(stack.tmpRoot, 'public/update.json'), '{}')
  assert.equal((await fetch(url)).status, 404)
  assert.equal((await fetch(stack.base + '/packages/plugin/apk/dsh-remote.apk')).status, 404)
})
