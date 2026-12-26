'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs')
const https = require('node:https')
const net = require('node:net')
const path = require('node:path')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
const { createEntryTrustRecord } = require('../lib/public-entry.cjs')
const { generateIdentity } = require('../relay/e2ee-identity.cjs')
const { DeviceStore } = require('../relay/e2ee-devices.cjs')
const { E2eeEndpoint } = require('../relay/e2ee-endpoint.cjs')
const { gatewayAddress } = require('../relay/client.cjs')
const { link } = require('../relay/wire.cjs')
const { offerPeer, readLoopback } = require('../experiments/public-direct/loopback.cjs')

const HOST = '127.0.0.1'
const profile = 'local-lab'
const cert = fs.readFileSync(path.join(__dirname, 'fixtures/relay-test-cert.pem'))
const key = fs.readFileSync(path.join(__dirname, 'fixtures/relay-test-key.pem'))
const fileData = Buffer.from('isolated-file-test\x00\x01\x02\x03'.repeat(128))

async function listen(t, server) {
  const clients = new Set()
  server.on('connection', client => {
    clients.add(client)
    client.once('close', () => clients.delete(client))
    client.on('error', () => {})
  })
  t.after(async () => {
    for (const client of clients) client.destroy()
    if (server.listening) await new Promise(resolve => server.close(resolve))
  })
  server.listen(0, HOST)
  await once(server, 'listening')
  return server
}

async function fixture(t) {
  const stack = await createRealisticStack({ gatewayEnvironment(root) {
    fs.writeFileSync(path.join(root, 'direct-lab.bin'), fileData)
    fs.writeFileSync(path.join(root, 'device-keys.json'), JSON.stringify({ enabled: true, keys: [] }))
    return {}
  } })
  t.after(() => stack.stop())
  const created = await fetch(stack.base + '/admin/api/device-keys/create', {
    method: 'POST', headers: { authorization: 'Bearer ' + stack.token, 'content-type': 'application/json' },
    body: JSON.stringify({ days: 1, hostStateReadOnly: true }),
  })
  assert.equal(created.status, 201)
  const { entry: { token } } = await created.json()
  const identity = generateIdentity()
  fs.mkdirSync(path.join(stack.tmpRoot, 'e2ee'), { mode: 0o700 })
  const devices = new DeviceStore(stack.tmpRoot, identity)
  const expiresAt = Date.now() + 60000
  const { pairing } = devices.create({ label: 'lab', expiresAt, publicUrl: 'https://alpha.relay.test' })
  const options = { target: gatewayAddress(stack.base), policy: 'standard', expiresAt, devices }
  const endpoint = new E2eeEndpoint({ ...options, identity })
  t.after(() => endpoint.close())
  const direct = await listen(t, net.createServer(socket => endpoint.accept(socket)))
  const trace = []
  let relayDials = 0
  const relay = await listen(t, net.createServer(socket => {
    relayDials++
    socket.on('data', chunk => trace.push(chunk))
    link(socket, net.connect({ host: HOST, port: direct.address().port }))
  }))
  const request = args => readLoopback({ enabled: true, profile, pairing, token,
    allowRelay: true, relay: { port: relay.address().port, userDesignatedRelay: true }, ...args })
  const offer = (args = {}) => offerPeer({ server: direct, profile, hostId: pairing.fingerprint,
    deviceId: pairing.deviceId, expiresAt: Date.now() + 10000, ...args })
  return { direct, request, offer, devices, pairing, endpoint, options, relay, relayDials: () => relayDials,
    checkTrace() {
      const bytes = Buffer.concat(trace)
      assert.ok(bytes.length > 0)
      for (const hidden of [pairing.deviceSecret, pairing.routeToken, token, '/api/host-state-access', '/fs/file', 'isolated-file-test']) {
        assert.equal(bytes.includes(hidden), false)
      }
    },
  }
}

test('loopback lab is opt-in and has no external address resolver', async () => {
  await assert.rejects(readLoopback(), { code: 'lab-disabled' })
  assert.throws(() => offerPeer({ server: { address: () => ({ address: '0.0.0.0' }) } }), { code: 'invalid-offer' })
})

test('direct peer transfers bytes using paired TLS and a real read-only gateway key', async t => {
  const f = await fixture(t)
  const offer = f.offer()
  const result = await f.request({ offer, policy: 'fixed' })
  assert.equal(result.path.isP2p, true)
  assert.equal(result.path.isRelay, false)
  assert.equal(result.tls, 'TLSv1.3')
  assert.equal(JSON.parse(result.body).writable, false)
  const file = await f.request({ offer: f.offer(), file: true })
  assert.deepEqual(file.body, fileData)
  await assert.rejects(f.request({ offer }), { code: 'stale-offer' })
  const controller = new AbortController()
  const cancelled = f.offer({ signal: controller.signal })
  controller.abort()
  await assert.rejects(f.request({ offer: cancelled }), { code: 'stale-offer' })
  await assert.rejects(f.request({ offer: f.offer({ expiresAt: Date.now() - 1 }) }), { code: 'stale-offer' })
  for (const changed of [{ profile: 'other' }, { deviceId: 'other' }, { hostId: 'other' }]) {
    await assert.rejects(f.request({ offer: f.offer(changed) }), { code: 'offer-mismatch' })
  }
  assert.equal(f.relayDials(), 0)
})

test('only a failed peer dial plus explicit consent and a designated relay permits fallback', async t => {
  const f = await fixture(t)
  const closed = await listen(t, net.createServer(socket => socket.destroy()))
  const offers = Array.from({ length: 6 }, () => f.offer({ server: closed }))
  await new Promise(resolve => closed.close(resolve))
  for (const blocked of [{ policy: 'fixed' }, { policy: 'no-relay' }, { allowRelay: false },
    { allowRelay: undefined }, { relay: { port: f.relay.address().port } }]) {
    await assert.rejects(f.request({ offer: offers.pop(), ...blocked }), { code: 'ECONNREFUSED' })
  }
  assert.equal(f.relayDials(), 0)
  const result = await f.request({ offer: offers.pop(), file: true })
  assert.equal(result.path.type, 'self-relay')
  assert.equal(result.path.isP2p, false)
  assert.equal(result.path.e2ee, true)
  assert.deepEqual(result.body, fileData)
  assert.equal(f.relayDials(), 2) // read-only probe, then file transfer
  f.checkTrace()
})

test('identity, gateway or device authentication failures never switch paths', async t => {
  const f = await fixture(t)
  const other = new E2eeEndpoint({ ...f.options, identity: generateIdentity() })
  t.after(() => other.close())
  const wrong = await listen(t, net.createServer(socket => other.accept(socket)))
  await assert.rejects(f.request({ offer: f.offer({ server: wrong }) }), /self-signed|certificate|E2EE_PIN_MISMATCH/i)
  await assert.rejects(f.request({ offer: f.offer(), token: 'wrong-test-token' }), { code: 'read-401' })
  await assert.rejects(f.request({ offer: f.offer(), pairing: { ...f.pairing, expiresAt: 1 } }), { code: 'INVALID_E2EE_DEVICE_PAIRING' })
  f.devices.revoke(f.pairing.deviceId)
  await assert.rejects(f.request({ offer: f.offer() }), { code: 'read-403' })
  assert.equal(f.relayDials(), 0)
})

test('revocation between probe and file transfer is enforced on the second connection', async t => {
  const f = await fixture(t)
  let attempts = 0
  f.direct.on('connection', () => {
    if (++attempts === 2) f.devices.revoke(f.pairing.deviceId)
  })
  await assert.rejects(f.request({ offer: f.offer(), file: true }), { code: 'read-403' })
  assert.equal(attempts, 2)
  assert.equal(f.relayDials(), 0)
})

test('self-hosted HTTPS verifies the entry before inner TLS and rechecks after an explicit change', async t => {
  const f = await fixture(t)
  const substituted = new E2eeEndpoint({ ...f.options, identity: generateIdentity() })
  t.after(() => substituted.close())
  let target = f.endpoint
  const outer = https.createServer({ cert, key, minVersion: 'TLSv1.3' })
  const requests = []
  outer.on('upgrade', (req, socket, head) => {
    requests.push({ path: req.url, host: req.headers.host, headers: Object.keys(req.headers).sort() })
    if (head.length || req.headers.upgrade !== 'dsh-direct-lab') return socket.destroy()
    if (req.url === '/redirect/tunnel') return socket.end('HTTP/1.1 302 Found\r\nLocation: https://beta.relay.test/\r\n\r\n')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: dsh-direct-lab\r\n\r\n')
    target.accept(socket)
  })
  await listen(t, outer)
  const port = outer.address().port
  const entry = 'https://alpha.relay.test:' + port + '/user/'
  const changed = entry.replace('alpha', 'beta')
  const approve = url => createEntryTrustRecord({ hostId: f.pairing.fingerprint, profileId: profile, entry: url })
  const trust = approve(entry)
  const connect = args => f.request({ entry, trust, ca: cert, ...args })
  const first = await connect()
  assert.equal(first.path.type, 'self-hosted')
  assert.equal(first.path.isP2p, false)
  assert.equal(first.evidence.state, 'local-only')
  assert.equal(first.evidence.usable.http, true)
  assert.equal(first.evidence.externalVerified, false)
  assert.equal(JSON.parse(first.body).writable, false)
  await assert.rejects(connect({ entry: changed }), { code: 'certificate-changed' })
  await assert.rejects(connect({ entry: entry.replace('user/', 'other/') }), { code: 'address-changed' })
  await assert.rejects(connect({ entry: entry.replace(':' + port, ':443') }), { code: 'address-changed' })
  await assert.rejects(connect({ profile: 'other' }), { code: 'profile-mismatch' })
  await assert.rejects(connect({ trust: { ...trust, entryOwnerId: 'other' } }), { code: 'owner-changed' })
  await assert.rejects(connect({ trust: { ...trust, revoked: true } }), { code: 'revoked' })
  await assert.rejects(connect({ ca: [] }), /self-signed|certificate/i)
  const external = 'https://unconfigured.test:' + port
  await assert.rejects(connect({ entry: external, trust: approve(external) }), { code: 'invalid-lab-entry' })
  assert.equal(requests.length, 1)
  // A valid outer certificate and an explicitly approved new URL cannot replace the paired host.
  target = substituted
  await assert.rejects(connect({ entry: changed, trust: approve(changed) }), /self-signed|certificate|E2EE_PIN_MISMATCH/i)
  target = f.endpoint
  const second = await connect({ entry: changed, trust: approve(changed), file: true })
  assert.deepEqual(second.body, fileData)
  const redirect = entry.replace('user/', 'redirect/')
  await assert.rejects(connect({ entry: redirect, trust: approve(redirect) }), { code: 'upgrade-rejected' })
  assert.deepEqual(requests.map(r => r.path), [...Array(4).fill('/user/tunnel'), '/redirect/tunnel'])
  for (const req of requests.slice(1, 4)) assert.equal(req.host, 'beta.relay.test:' + port)
  for (const req of requests) assert.deepEqual(req.headers, ['connection', 'host', 'upgrade'])
  assert.equal(f.relayDials(), 0)
})
