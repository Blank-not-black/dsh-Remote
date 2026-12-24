'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const dns = require('node:dns').promises
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const https = require('node:https')
const crypto = require('node:crypto')
const { once } = require('node:events')
const { setTimeout: wait } = require('node:timers/promises')
const { Registry } = require('../relay/registry.cjs')
const { createBroker } = require('../relay/broker.cjs')
const { RelayClient } = require('../relay/client.cjs')
const main = 'relay-pilot.blankalwaysgoeson.site'
const a = 'relay-a.blankalwaysgoeson.site', b = 'relay-b.blankalwaysgoeson.site'
const cert = fs.readFileSync(path.join(__dirname, 'fixtures/relay-test-cert.pem'))
const key = fs.readFileSync(path.join(__dirname, 'fixtures/relay-test-key.pem'))

async function until(fn, limit = 5000) {
  const deadline = Date.now() + limit
  while (!fn()) { if (Date.now() > deadline) assert.fail('timeout waiting for relay'); await wait(15) }
}

// Route every request to an isolated broker. Check production SNI and Host
// before substituting the loopback fixture name for its real TLS certificate.
async function setup(t, host = main) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-routing-'))
  const file = path.join(root, 'registry.json')
  const registry = Registry.init(file, { origin: 'https://' + host, baseDomain: 'relay.test' })
  const issued = registry.issue({ domain: 'alpha.relay.test', expiresAt: Date.now() + 90000 })
  const keys = crypto.generateKeyPairSync('ed25519')
  const config = registry.enroll(issued.code, keys.publicKey.export({format:'pem', type:'spki'}).toString())
  const broker = createBroker({ file, cert, key, frontTls: true, heartbeatMs: 1000 })
  const client = new RelayClient({ ...config, ca: cert, reconnectMs: 20, poolSize: 2,
    privateKey: keys.privateKey.export({format:'pem', type:'pkcs8'}) })
  const edges = new Set()
  const edge = https.createServer({ cert, key }, (req, res) => { res.end('{"ok":true,"service":"not-the-relay"}') })
  const f = { client, broker, registry, config, calls: [], lookup: [], answers: {}, failures: {}, health: true }
  edge.on('upgrade', (req, socket) => {
    edges.add(socket); socket.once('close', () => edges.delete(socket))
    socket.on('error', () => {})
    socket.end('HTTP/1.1 ' + f.reject + ' Rejected\r\nLocation: https://other.invalid/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  })
  t.after(async () => {
    client.stop()
    for (const socket of edges) socket.destroy()
    edge.closeAllConnections()
    edge.close()
    await broker.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  for (const server of [broker.front, broker.tunnel, edge]) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  t.mock.method(dns, 'lookup', async name => {
    f.lookup.push(name)
    const value = f.answers[name]
    if (!value) throw Error('no DNS response')
    return [value].flat().map(address => ({ address, family: 4 }))
  })
  for (const method of ['request', 'get']) {
    const original = https[method]
    t.mock.method(https, method, (url, options, cb) => {
      assert.equal(url.hostname, host)
      assert.equal(options.headers.host, host)
      assert.equal(options.hostname ? options.servername : url.hostname, host)
      assert.notEqual(options.rejectUnauthorized, false)
      assert.equal(options.ca, cert)
      const via = options.hostname || url.hostname
      f.calls.push([url.pathname, via])
      const probe = url.pathname === '/health'
      if (probe) assert.deepEqual(Object.keys(options.headers).sort(), ['accept', 'host'])
      const failure = probe ? !f.health : f.failures[via]
      if (failure && !probe) f.reject = failure
      const dest = (failure ? edge : broker.front).address()
      return original.call(https, url, { ...options, hostname: dest.address, port: dest.port,
        servername: 'localhost', agent: false }, cb)
    })
  }
  f.ready = () => broker.stats()[0]?.pooled === 2
  return f
}

test('transport failure tries both aliases with canonical identity and one signed work pool', async t => {
  const f = await setup(t)
  f.failures = { [main]: 502, [a]: 503 }
  f.client.start()
  await until(f.ready)
  assert.deepEqual(f.calls.map(x => x[1]), [main, a, b, '127.0.0.1', '127.0.0.1'])
  assert.equal(f.client.tunnelOrigin, 'https://' + main)
  assert.equal(f.client.routeIndex, 2)
})

test('working stale entry migrates automatically to verified consensus without re-enrollment', async t => {
  const f = await setup(t)
  f.answers = { [main]: '127.0.0.1', [a]: '127.0.0.2', [b]: '127.0.0.2' }
  f.client.start()
  await until(f.ready)
  const before = f.client.context
  await until(() => f.client.context && f.client.context !== before && f.ready(), 8500)
  assert.equal(f.client.routeIndex, 1)
  assert.deepEqual(f.calls.slice(3, 5), [['/health','127.0.0.2'], ['/relay/v1/tunnel','127.0.0.2']])
  assert.equal(f.client.tunnelOrigin, 'https://' + main)
})

test('split or missing DNS, multi-answer DNS, wrong health and active work preserve control', async t => {
  const f = await setup(t)
  f.client.start()
  await until(f.ready)
  const ctx = f.client.context
  for (const value of [undefined, '127.0.0.3', ['127.0.0.2','127.0.0.3']]) {
    f.answers = { [a]: '127.0.0.2', [b]: value }
    await f.client.checkMigration(ctx)
  }
  assert.equal(f.calls.length, 3)
  f.answers[b] = f.answers[a]
  ctx.active++
  await f.client.checkMigration(ctx)
  assert.equal(f.calls.length, 3)
  ctx.active--
  f.health = false
  await f.client.checkMigration(ctx)
  assert.equal(f.calls.length, 4)
  assert.equal(ctx.socket.destroyed, false)
  assert.equal(f.client.context, ctx)
})

test('redirects, throttling and HTTP authorization errors never select another host', async t => {
  const f = await setup(t)
  for (const code of [301, 307, 401, 403, 429]) {
    f.failures[main] = code
    const done = once(f.client, 'status')
    f.client.start()
    assert.deepEqual(await done, ['reconnecting'])
    f.client.stop()
  }
  assert.deepEqual(f.calls.map(x => x[1]), Array(5).fill(main))
})

test('private relay does not consult or fall back to public DNS names', async t => {
  const f = await setup(t, 'private.example.test')
  f.failures['private.example.test'] = 502
  f.client.start()
  await until(() => f.calls.length >= 2)
  f.failures = {}
  await until(f.ready)
  await f.client.checkMigration(f.client.context)
  assert.equal(f.calls.every(x => x[1] === 'private.example.test'), true)
  assert.deepEqual(f.lookup, [])
})

test('stop during DNS check cancels migration and leaves no retry', async t => {
  const f = await setup(t)
  f.client.start()
  await until(f.ready)
  f.answers = { [a]: '127.0.0.2', [b]: '127.0.0.2' }
  const task = f.client.checkMigration(f.client.context)
  f.client.stop()
  await task
  await wait(200)
  assert.equal(f.calls.length, 3)
  assert.equal(f.client.context, null)
})

test('a verified HTTP endpoint with a broken tunnel does not cause a migration loop', async t => {
  const f = await setup(t)
  f.client.start()
  await until(f.ready)
  const first = f.client.context
  f.answers = { [main]: '127.0.0.1', [a]: '127.0.0.2', [b]: '127.0.0.2' }
  f.failures['127.0.0.2'] = 502
  await f.client.checkMigration(first)
  await until(() => f.client.context && f.client.context !== first && f.ready())
  const second = f.client.context
  assert.equal(f.client.routeIndex, 2)
  await f.client.checkMigration(second)
  assert.equal(second.socket.destroyed, false)
  assert.equal(f.calls.filter(([p]) => p === '/health').length, 1)
})

test('a revoked grant stops on the original endpoint without retries through backups', async t => {
  const f = await setup(t)
  f.registry.change(state => { state.grants[0].revokedAt = Date.now() })
  const done = once(f.client, 'status')
  f.client.start()
  assert.deepEqual(await done, ['authorization-inactive'])
  assert.equal(f.client.running, false)
  assert.deepEqual(f.calls, [['/relay/v1/tunnel', main]])
})

test('a healthy primary already matching the aliases remains in place', async t => {
  const f = await setup(t)
  f.answers = { [main]: '127.0.0.1', [a]: '127.0.0.1', [b]: '127.0.0.1' }
  f.client.start()
  await until(f.ready)
  const ctx = f.client.context
  await f.client.checkMigration(ctx)
  assert.equal(ctx.socket.destroyed, false)
  assert.equal(f.calls.length, 3)
})

test('an open user stream drains before the idle migration and is never replayed', async t => {
  const request = https.request
  const f = await setup(t)
  let response, received = 0
  const gateway = require('node:http').createServer((req, res) => {
    received++
    response = res
    res.write('first')
  })
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  t.after(() => { gateway.closeAllConnections(); gateway.close() })
  f.client.target = { host: '127.0.0.1', port: gateway.address().port }
  f.client.start()
  await until(f.ready)
  const ctx = f.client.context
  const body = new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: f.broker.front.address().port, ca: cert,
      servername: 'localhost', agent: false, path: '/health',
      headers: { host: 'alpha.relay.test', authorization: 'Bearer fixture-only' } }, res => {
      let data = ''
      res.on('data', part => { data += part })
      res.on('end', () => resolve(data))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
  await Promise.race([until(() => response), body.then(() => assert.fail('premature end'))])
  f.answers = { [a]: '127.0.0.2', [b]: '127.0.0.2' }
  await f.client.checkMigration(ctx)
  assert.equal(ctx.active, 1)
  assert.equal(ctx.socket.destroyed, false)
  assert.equal(f.calls.some(([p]) => p === '/health'), false)
  response.end('last')
  assert.equal(await body, 'firstlast')
  await until(() => f.client.context && f.client.context !== ctx && f.ready())
  assert.equal(received, 1)
  assert.equal(f.client.routeIndex, 1)
})
