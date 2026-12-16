'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/LanDiscoveryProtocol.ets')
const protocol = () => import('data:text/javascript,' +
  encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))

const NONCE = '0123456789abcdef0123456789abcdef'
const INSTANCE = 'fedcba9876543210fedcba9876543210'

function wireReply(overrides = {}) {
  return JSON.stringify({ type: 'dsh-remote-host', version: 1, nonce: NONCE, instanceId: INSTANCE,
    name: 'workstation', port: 8787, ...overrides })
}

test('HarmonyOS LAN discovery sends the bounded v1 query to UDP 8788', async () => {
  const { LAN_DISCOVERY_PORT, discoveryQueryText, validDiscoveryNonce } = await protocol()
  assert.equal(LAN_DISCOVERY_PORT, 8788)
  const text = discoveryQueryText(NONCE)
  const bytes = Buffer.byteLength(text, 'utf8')
  assert.ok(bytes >= 256 && bytes <= 512, 'discovery request must stay within 256-512 bytes')
  const query = JSON.parse(text)
  assert.equal(query.type, 'dsh-remote-discover')
  assert.equal(query.version, 1)
  assert.equal(query.nonce, NONCE)
  assert.equal(typeof query.padding, 'string')
  assert.equal(query.padding.length, 320)
  assert.equal(query.padding.trim(), '')
  assert.equal(validDiscoveryNonce(NONCE), true)
  assert.equal(validDiscoveryNonce(NONCE.toUpperCase()), false)
  assert.equal(validDiscoveryNonce(NONCE.slice(0, 31)), false)
  assert.equal(validDiscoveryNonce('z'.repeat(32)), false)
})

test('HarmonyOS LAN discovery accepts only well-formed host replies', async () => {
  const { parseDiscoveryReply } = await protocol()
  assert.deepEqual(parseDiscoveryReply(wireReply()), {
    nonce: NONCE, instanceId: INSTANCE, name: 'workstation', port: 8787
  })
  assert.equal(parseDiscoveryReply(wireReply({ name: undefined })).name, 'DSH Remote')
  assert.equal(parseDiscoveryReply(wireReply({ name: '   ' })).name, 'DSH Remote')
  assert.equal(parseDiscoveryReply(wireReply({ name: 'x'.repeat(80) })).name.length, 40)
  assert.equal(parseDiscoveryReply(wireReply({ name: 'desk\u0000top\n' })).name, 'desk top')
  assert.equal(parseDiscoveryReply(wireReply({ name: 42 })).name, 'DSH Remote')
  const parsed = parseDiscoveryReply(wireReply({ token: 'secret', code: 'AAAA' }))
  assert.equal('token' in parsed, false)
  assert.equal('code' in parsed, false)
  for (const invalid of [
    '', 'null', '[]', '{', wireReply({ type: 'dsh-remote-discover' }),
    wireReply({ version: 2 }), wireReply({ nonce: NONCE.toUpperCase() }),
    wireReply({ nonce: NONCE.slice(0, 31) }), wireReply({ instanceId: INSTANCE.toUpperCase() }),
    wireReply({ instanceId: 'short' }), wireReply({ port: 0 }), wireReply({ port: 65536 }),
    wireReply({ port: 8787.5 }), wireReply({ port: '8787' }), wireReply({ nonce: undefined }),
    'x'.repeat(513)
  ]) {
    assert.equal(parseDiscoveryReply(invalid), undefined, 'must reject ' + String(invalid).slice(0, 48))
  }
})

test('HarmonyOS LAN discovery only considers replies from the local IPv4 subnet', async () => {
  const { sameSubnet, subnetBroadcast } = await protocol()
  assert.equal(sameSubnet('192.168.1.9', '192.168.1.5', 24), true)
  assert.equal(sameSubnet('192.168.1.9', '192.168.1.5', 28), true)
  assert.equal(sameSubnet('192.168.1.25', '192.168.1.5', 28), false)
  assert.equal(sameSubnet('192.168.2.9', '192.168.1.5', 24), false)
  assert.equal(sameSubnet('10.0.9.9', '10.0.5.5', 16), true)
  assert.equal(sameSubnet('10.1.9.9', '10.0.5.5', 16), false)
  assert.equal(sameSubnet('10.1.9.9', '10.0.5.5', 8), true)
  assert.equal(sameSubnet('::ffff:192.168.1.9', '192.168.1.5', 24), false)
  assert.equal(sameSubnet('192.168.1.9', '192.168.1.5', 40), false)
  assert.equal(subnetBroadcast('192.168.1.5', 24), '192.168.1.255')
  assert.equal(subnetBroadcast('192.168.1.5', 16), '192.168.255.255')
  assert.equal(subnetBroadcast('192.168.1.5', 32), '192.168.1.5')
  assert.equal(subnetBroadcast('10.0.5.5', 0), '255.255.255.255')
  assert.equal(subnetBroadcast('192.168.1.5', 33), undefined)
})

test('HarmonyOS LAN discovery deduplicates hosts and keeps the selection list bounded', async () => {
  const { discoveryHost, rememberDiscoveryHost, LAN_DISCOVERY_MAX_HOSTS } = await protocol()
  const reply = { nonce: NONCE, instanceId: INSTANCE, name: 'workstation', port: 8787 }
  const first = discoveryHost(reply, '192.168.1.7', 1000, 12)
  assert.equal(first.server, 'http://192.168.1.7:8787')
  assert.equal(first.id, INSTANCE + '@http://192.168.1.7:8787')
  const second = discoveryHost(reply, '192.168.1.7', 2000, 30)
  const original = [first]
  const merged = rememberDiscoveryHost(original, second)
  assert.equal(original.length, 1)
  assert.equal(merged.length, 1)
  assert.equal(merged[0], second)
  const otherAddress = discoveryHost(reply, '192.168.1.8', 2100, 18)
  const both = rememberDiscoveryHost(merged, otherAddress)
  assert.deepEqual(both.map(host => host.server), ['http://192.168.1.7:8787', 'http://192.168.1.8:8787'])
  const moved = rememberDiscoveryHost(both, discoveryHost(reply, '192.168.1.8', 3000, 9))
  assert.deepEqual(moved.map(host => host.server), ['http://192.168.1.7:8787', 'http://192.168.1.8:8787'])
  assert.equal(moved[1].latencyMs, 9)
  assert.equal(discoveryHost(reply, 'not-an-ip', 1000, 1), undefined)
  assert.equal(discoveryHost(reply, '192.168.1.7', 1000, -5).latencyMs, 0)
  let hosts = []
  for (let index = 0; index < LAN_DISCOVERY_MAX_HOSTS + 8; index++) {
    const instance = index.toString(16).padStart(32, '0')
    hosts = rememberDiscoveryHost(hosts, discoveryHost({ nonce: NONCE, instanceId: instance, name: 'n', port: 8787 },
      '192.168.1.' + (10 + index % 200), 1000, index))
  }
  assert.equal(hosts.length, LAN_DISCOVERY_MAX_HOSTS)
})

test('HarmonyOS LAN discovery declares the system network permission it reads interfaces with', () => {
  const manifest = JSON.parse(readFileSync(join(__dirname,
    '../harmonyos-next/entry/src/main/module.json5'), 'utf8'))
  const permissions = manifest.module.requestPermissions.map(entry => entry.name)
  assert.ok(permissions.includes('ohos.permission.INTERNET'))
  assert.ok(permissions.includes('ohos.permission.GET_NETWORK_INFO'))
  const packages = JSON.parse(readFileSync(join(__dirname,
    '../harmonyos-next/entry/oh-package.json5'), 'utf8'))
  assert.deepEqual(packages.dependencies, {})
})

test('HarmonyOS LAN discovery expires stale responses and matches latency by nonce', async () => {
  const { LAN_DISCOVERY_MAX_SENDS, LAN_DISCOVERY_WINDOW_MS, discoveryWindowExpired, pruneDiscoveryHosts,
    recentDiscoveryLatency, recordDiscoverySend } = await protocol()
  let sends = []
  for (let index = 0; index < LAN_DISCOVERY_MAX_SENDS + 3; index++) {
    sends = recordDiscoverySend(sends, index.toString(16).padStart(32, '0'), 1000 + index * 1500)
  }
  assert.equal(sends.length, LAN_DISCOVERY_MAX_SENDS)
  const latest = sends[sends.length - 1]
  assert.equal(recentDiscoveryLatency(sends, latest.nonce, latest.at + 37), 37)
  assert.equal(recentDiscoveryLatency(sends, latest.nonce, latest.at - 5), 0)
  assert.equal(recentDiscoveryLatency(sends, 'f'.repeat(32), latest.at), undefined)
  assert.equal(discoveryWindowExpired(6000, 5999), false)
  assert.equal(discoveryWindowExpired(6000, 6000), true)
  const fresh = { id: 'a', instanceId: 'a', name: 'a', server: 'http://192.168.1.7:8787', lastSeenAt: 5000 }
  const stale = { id: 'b', instanceId: 'b', name: 'b', server: 'http://192.168.1.8:8787',
    lastSeenAt: 5000 - LAN_DISCOVERY_WINDOW_MS - 1 }
  assert.deepEqual(pruneDiscoveryHosts([fresh, stale], 5000).map(host => host.id), ['a'])
})
