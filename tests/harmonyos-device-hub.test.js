'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { stripTypeScriptTypes } = require('node:module')
const { AccountTree } = require('../relay/account-tree.cjs')
const source = name => fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets'), 'utf8')
const services = ['DeviceHub', 'DeviceIdentity', 'DeviceAccess', 'PersonalPairing', 'AddressProof', 'CloudRelay'].map(source)
const store = source('ConnectionStore')
services.push(store.slice(store.indexOf('export interface Connection'), store.indexOf('export class ConnectionStore')))
const load = Function('cryptoFramework', 'huks', 'util', 'url', 'http',
  stripTypeScriptTypes(services.join('\n').replace(/^import .+$/gm, '').replace(/\bexport /g, '')) +
    '\nreturn {computers, computerRoutes, grantCount, RelayAccount, routeOrder, sessionPreviews, parsePairingLink, PersonalPairing, signedRequest, newHost,' +
    ' addressProof, readAccess, allowedCommand, accessRequest, signatureBytes, joinComputer, approveComputer }')

// Substitute only the platform primitives. The wire format, P1363 conversion,
// address proof and pairing loop all run from the same ArkTS shipped in the HAP.
const data = data => ({ data })
const spki = key => key.export({ type: 'spki', format: 'der' })
const ecc = () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const framework = {
  CryptoMode: { ENCRYPT_MODE: 1, DECRYPT_MODE: 2 },
  createRandom: () => ({ generateRandomSync: n => data(crypto.randomBytes(n)) }),
  createAsyKeyGenerator: () => ({
    generateKeyPair() {
      const key = ecc()
      return { pubKey: { getEncoded: () => data(spki(key.publicKey)) }, priKey: { key: key.privateKey, clearMem() {} } }
    },
    convertKeySync: wire => ({ pubKey: crypto.createPublicKey({ key: wire.data, type: 'spki', format: 'der' }) })
  }),
  createKeyAgreement: () => ({ generateSecretSync: (pri, pub) =>
    data(crypto.diffieHellman({ privateKey: pri.key, publicKey: pub })) }),
  createKdf: () => ({ generateSecretSync: spec =>
    data(new Uint8Array(crypto.hkdfSync('sha256', spec.key, spec.salt, spec.info, spec.keySize))) }),
  createSymKeyGenerator: () => ({ convertKeySync: value => ({ bytes: Buffer.from(value.data), clearMem() {} }) }),
  createMac: () => ({
    initSync(key) { this.mac = crypto.createHmac('sha256', key.bytes) },
    updateSync(input) { this.mac.update(input.data) },
    doFinalSync() { return data(this.mac.digest()) }
  }),
  createCipher: () => ({
    initSync(mode, key, spec) {
      this.encrypt = mode === 1
      this.cipher = (this.encrypt ? crypto.createCipheriv : crypto.createDecipheriv)('aes-256-gcm', key.bytes, spec.iv.data)
      this.cipher.setAAD(spec.aad.data)
      if (!this.encrypt) this.cipher.setAuthTag(spec.authTag.data)
    },
    doFinalSync(input) {
      const parts = [this.cipher.update(input.data), this.cipher.final()]
      if (this.encrypt) parts.push(this.cipher.getAuthTag())
      return data(Buffer.concat(parts))
    }
  })
}
function fixture(post) {
  let identity
  const huks = {
    HuksTag: {}, HuksKeyAlg: {}, HuksKeySize: {}, HuksKeyPurpose: {}, HuksKeyDigest: {},
    hasKeyItem: () => !!identity,
    generateKeyItem() { assert.equal(identity, undefined); identity = ecc() },
    exportKeyItem: () => ({ outData: spki(identity.publicKey) }),
    initSession: () => ({ handle: 123 }),
    finishSession: (_, { inData }) => ({ outData: crypto.sign('sha256', inData, identity.privateKey) }),
    abortSession: async () => {}
  }
  const util = {
    generateRandomUUID: crypto.randomUUID,
    TextEncoder: class { encodeInto(text) { return Buffer.from(text) } },
    TextDecoder: { create: () => ({ decodeToString: bytes => Buffer.from(bytes).toString('utf8') }) },
    Base64Helper: class {
      encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64') }
      decodeSync(text) { return Buffer.from(text, 'base64') }
    }
  }
  return load(framework, huks, util, { URL: { parseURL: input => {
    const u = new URL(input)
    u.params = u.searchParams
    return u
  } } }, { RequestMethod: { POST: 'POST' }, HttpDataType: {}, createHttp: () => ({
    async request(url, opts) {
      assert.equal(opts.maxRedirects, 0)
      assert.equal(opts.usingProxy, false)
      assert.deepEqual(opts.header, { 'Content-Type': 'application/json' })
      return { responseCode: 200, result: JSON.stringify(await post(url, JSON.parse(opts.extraData))) }
    }, destroy() {}
  }) })
}
const host = 'a'.repeat(32)
const first = 'http://192.168.2.11:8787'
const second = 'http://10.25.3.1:8787'
const codeUrl = qr => 'dshremote://pair?' + new URLSearchParams({
  device: qr.id, ticket: qr.ticket, pin: qr.pin, hostId: qr.host, server: first
}) + '&server=' + second

test('HarmonyOS refuses ambiguous credentials, public targets and deceptive QR origins', () => {
  const { parsePairingLink } = fixture()
  const link = codeUrl({ id: 'i'.repeat(22), pin: 'p'.repeat(87), host, ticket: 't'.repeat(43) })
  assert.deepEqual(parsePairingLink(link).addresses, [first, second])
  for (const extra of ['token=a', 'ticket=another', 'device=x', 'secure=a', 'hostId=' + host,
    'server=http://8.8.8.8', 'server=http://192.168.3.1@evil', 'server=http://10.0.0.999', 'server=http://10.0.0.1/abc',
    'server=http://127.0.0.1', 'server=http://10.0.0.1:65536']) {
    assert.throws(() => parsePairingLink(link + '&' + extra))
  }
  const legacy = 'dshremote://pair?token=legacy&server=' + first
  assert.equal(parsePairingLink(legacy).computerId, undefined)
  assert.equal(parsePairingLink(legacy + '&hostId=' + host).computerId, host)
  assert.throws(() => parsePairingLink(legacy + '&hostId=bad'))
})

test('HarmonyOS signs a real AccountTree enrollment on the pinned adapter, reuses its identity and reads permissions', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-account-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const pc = new AccountTree({ root, identity: () => host, describe: () => ({
    name: '我的电脑', urls: [second], fingerprint: '1'.repeat(64) }), relay: {}, post: async () => { throw Error('offline') } })
  const qr = pc.beginPair()
  const calls = []
  let other
  const api = fixture((url, input) => {
    if (other) return other.pairRequest(input)
    calls.push([url, input.action])
    assert.ok(!JSON.stringify(input).includes(qr.ticket))
    if (url === first + '/device-tree/pair') return { ...pc.challenge(), host }
    assert.equal(url, second + '/device-tree/pair')
    return pc.pairRequest(input)
  })
  const pairing = api.parsePairingLink(codeUrl(qr))
  const grant = await new api.PersonalPairing().enroll(pairing, suffix => {
    const pending = pc.pairStatus(qr.id)
    assert.equal(pending.status, 'waiting')
    assert.equal(suffix, pending.device.slice(-6).toUpperCase())
    pc.decidePair({ id: qr.id, device: pending.device, role: 'manager' })
  })
  assert.equal(grant.addresses[0], second)
  assert.equal(grant.computerName, '我的电脑')
  assert.equal(grant.computerId, host)
  assert.equal(pc.authorize(grant.token), pc.pairStatus(qr.id).device)
  assert.equal(calls.filter(([base, action]) => base.startsWith(first) && action !== 'challenge').length, 0)
  assert.ok(!JSON.stringify(api.newHost(grant)).includes(qr.ticket))
  const gateway = { connection: grant, async deviceRequest(input) {
    if (input.action === 'challenge') return pc.challenge()
    const auth = pc.authenticate(input)
    return auth.reply(await pc.action(auth.input, auth.id))
  } }
  const view = await api.accessRequest(gateway, { action: 'sync' })
  assert.equal(view.manager, true)
  assert.deepEqual(Object.keys(view).sort(), ['device', 'devices', 'host', 'manager', 'pending'])
  assert.equal(view.host, gateway.connection.computerId)
  assert.ok(!JSON.stringify(view).includes(grant.token))
  assert.ok(!api.allowedCommand(view, { action: 'revoke', id: view.device }))
  const repeat = pc.beginPair()
  const secondGrant = await new api.PersonalPairing().enroll(api.parsePairingLink(codeUrl(repeat)), () => {
    const pending = pc.pairStatus(repeat.id)
    assert.equal(pending.known, true)
    pc.decidePair({ id: repeat.id, device: pending.device, role: 'personal' })
  })
  assert.equal(secondGrant.token, grant.token)
  const nextId = 'c'.repeat(32)
  other = new AccountTree({ root: path.join(root, 'other'), identity: () => nextId, describe: () => ({
    name: '新电脑', urls: [first], fingerprint: 'c'.repeat(64) }), relay: {}, post: async () => { throw Error('offline') } })
  const add = other.beginPair()
  const nextGrant = await new api.PersonalPairing().enroll(api.parsePairingLink(codeUrl(add)), () => {
    const pending = other.pairStatus(add.id)
    assert.equal(pending.join, true)
    other.decidePair(pending)
  }, async request => {
    assert.equal(api.joinComputer(request, nextId), '新电脑')
    assert.throws(() => api.joinComputer(request, host))
    await assert.rejects(api.approveComputer(gateway, request, nextId, () => false))
    return api.approveComputer(gateway, request, nextId, () => true)
  })
  assert.equal(other.authorize(nextGrant.token), view.device)
  assert.equal(other.tree.account, pc.tree.account)
  assert.equal(pc.tree.hosts.length, 1)
  const newGateway = { connection: nextGrant, async deviceRequest(input) {
    if (input.action === 'challenge') return other.challenge()
    const auth = other.authenticate(input)
    return auth.reply(await other.action(auth.input, auth.id))
  } }
  const synced = await api.accessRequest(newGateway, { action: 'sync' }, async (ids, blob) => {
    assert.deepEqual(ids, [host])
    pc.merge(blob)
    return [pc.packet()]
  })
  assert.equal(synced.manager, true)
  assert.equal(pc.tree.hosts.length, 2)
  // Use the real signed gateway commands and TreeBilling. Only replace the
  // broker, with a single existing entitlement and no sales methods.
  const service = 'd'.repeat(16), seat = 'e'.repeat(16), fingerprint = 'c'.repeat(64)
  const seats = []
  pc.billing.access = async (action, body) => {
    if (action === 'list') return { manual: true, priceCents: 500, orders: [], maxHosts: 3,
      services: [{ id: service, plan: 'standard', expiresAt: Date.now() + 86400000, active: true, seats }] }
    if (action === 'add') {
      assert.deepEqual(body, { id: service, target: fingerprint })
      seats.push({ id: seat, fingerprint, pending: true })
    } else if (action === 'remove') {
      assert.deepEqual(body, { id: service, target: fingerprint, seat })
      seats.pop()
    } else assert.fail('Unexpected relay action ' + action)
  }
  const account = new api.RelayAccount()
  const available = await account.update(gateway, { action: 'refresh' })
  assert.equal(available.groups[0].free, 3)
  const addSeat = available.hosts.find(row => row.id === nextId).actions[0].command
  const assigned = await account.update(gateway, addSeat)
  assert.equal(assigned.groups[0].free, 2)
  const member = assigned.hosts.find(row => row.id === nextId)
  assert.equal(member.status, '待电脑刷新激活')
  const released = await account.update(gateway, member.actions[0].command)
  assert.equal(released.groups[0].free, 3)
  assert.equal(seats.length, 0)
  pc.revoke(view.device)
  await assert.rejects(api.accessRequest(gateway, { action: 'sync' }), /OWNER_REQUIRED/)
})

test('HarmonyOS cancels in-flight pairing before device identity disclosure and rejects invalid signatures', async () => {
  const deferred = Promise.withResolvers()
  const api = fixture(async (_, input) => {
    assert.equal(input.action, 'challenge')
    return deferred.promise
  })
  const qr = { host, pin: 'p'.repeat(87), ticket: 't'.repeat(43), id: 'i'.repeat(22) }
  const pairing = new api.PersonalPairing()
  const result = pairing.enroll(api.parsePairingLink(codeUrl(qr)), () => assert.fail())
  pairing.cancel()
  deferred.resolve({ host, pub: qr.pin, nonce: 'n'.repeat(32) })
  await assert.rejects(result)
  assert.throws(() => api.signatureBytes(Uint8Array.of(48, 2, 0, 0)))
})

test('HarmonyOS checks the exact gateway proof and never trusts an old IP, stale nonce or filtered adapter', async () => {
  const { addressProof } = fixture()
  const token = 'isolated-test-credential'
  const mac = value => crypto.createHmac('sha256', token).update(JSON.stringify(value)).digest('hex')
  let replay
  const proof = async header => {
    const [, nonce, signature] = /^DSH-Addresses ([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(header)
    assert.equal(signature, mac(['dsh-addresses-v1', 'request', nonce]))
    const result = [host, 8787, ['10.25.3.1', '10.25.3.1', '8.8.8.8', '192.168.2.11'], 'desk.local', '10.25.3.1']
    replay = JSON.stringify({ result, proof: mac(['dsh-addresses-v1', 'reply', nonce, result]) })
    return replay
  }
  const book = await addressProof(token, host, ['192.168.2.11'], proof)
  assert.deepEqual(book, { addresses: [second], localName: 'desk.local' })
  await assert.rejects(addressProof(token, host, [], async () => replay))
  await assert.rejects(addressProof(token, 'b'.repeat(32), [], proof))
  await assert.rejects(addressProof(token, host, ['10.25.3.1'], proof))
})

test('HarmonyOS groups by verified computer only, confines credentials and sorts non-archived conversations by attention', () => {
  const { computers, routeOrder, sessionPreviews } = fixture()
  const profile = { id: 'lan', token: 'a', addresses: ['https://relay.example', first], computerId: host, note: '工作' }
  const profiles = [profile, { ...profile, id: 'legacy', computerId: undefined }, { ...profile, id: 'other', token: 'b' },
    { ...profile, id: 'second', computerId: 'b'.repeat(32) }]
  const items = computers(profiles, 'other')
  assert.deepEqual(items.map(i => i.name), ['工作', '工作 (2)'])
  assert.equal(items[0].selected.token, 'b')
  assert.deepEqual(items[0].profiles.map(p => p.id), ['lan', 'other'])
  assert.deepEqual(routeOrder(profile, profile.addresses[0]), [first, 'https://relay.example'])
  assert.deepEqual(routeOrder({ ...profile, localName: 'desk.local' }), [first, 'http://desk.local:8787', 'https://relay.example'])
  const rows = [{ sessionId: 'p' }, { sessionId: 'a', running: true }, { sessionId: 'r', running: true },
    { sessionId: 'child', parentSessionId: 'r' }, { sessionId: 'old' }, { sessionId: 'time', updatedAt: 30 }]
  assert.deepEqual(sessionPreviews('other', rows, ['old'], ['p'], ['a']).map(row => row.id), ['a', 'r', 'p', 'time'])
  assert.equal(sessionPreviews('second', rows, [], [], [])[0].profileId, 'second')
})

test('HarmonyOS names the selected grant and counts the same grant only once across LAN and relay', () => {
  const { computers, computerRoutes, grantCount } = fixture()
  const old = { id: 'old', computerId: host, addresses: [first], note: '旧授权', token: 'legacy' }
  const lan = { ...old, id: 'lan', note: '', computerName: '书房', token: 'dt1_' + host + '.' + 'z'.repeat(43) }
  const relay = { ...lan, id: 'relay', addresses: ['https://example.invalid'], relayPairing: 'file' }
  const pc = computers([old, relay, lan], '')[0]
  assert.equal(pc.name, '书房')
  assert.equal(grantCount(pc), 2)
  assert.equal(computerRoutes(pc), '局域网 1 · 加密中转')
  assert.equal(computerRoutes(computers([old, relay, lan], 'old')[0]), '局域网 1')
  assert.equal(grantCount(computers([lan, relay], '')[0]), 1)
  const rows = ['b', 'c', 'd'].map(id => ({ ...lan, id, computerId: id.repeat(32), computerName: id === 'd' ? '电脑 1' : '' }))
  assert.deepEqual(computers(rows, 'c').map(row => row.name), ['电脑 3', '电脑 2', '电脑 1'])
  assert.deepEqual(computers(rows, 'b').map(row => row.name), ['电脑 2', '电脑 3', '电脑 1'])
})

test('HarmonyOS only allows a manager to act on another visible device or the current application', () => {
  const { readAccess, allowedCommand } = fixture()
  const member = 'b'.repeat(32)
  const devices = [{ id: host, name: 'a', role: 'manager' }, { id: member, name: 'b', role: 'personal' }]
  const pending = { name: 'p', device: 'c'.repeat(32), status: 'waiting', role: 'personal', id: 'p'.repeat(22) }
  const view = readAccess({ device: host, devices, pending }, host)
  const allow = { action: 'decidePair', device: pending.device, role: pending.role, id: pending.id }
  assert.ok(allowedCommand(view, allow))
  assert.ok(!allowedCommand(view, { ...allow, role: 'manager' }))
  assert.ok(!allowedCommand(view, { ...allow, device: member }))
  assert.ok(allowedCommand(view, { action: 'setRole', id: member, role: 'limited' }))
  assert.ok(!allowedCommand(view, { action: 'setRole', id: host, role: 'personal' }))
  const ordinary = readAccess({ device: member, devices, pending }, member)
  assert.equal(ordinary.pending, undefined)
  assert.ok(!allowedCommand(ordinary, { action: 'revoke', id: host }))
  assert.throws(() => readAccess({ device: member, devices }, host))
})

test('a network change invalidates the address lease and a late proof never authorizes the new route', async () => {
  const src = source('Gateway')
  const fragment = src.slice(src.indexOf('  private verifiedUntil:'), src.indexOf('  async exchangeDevices('))
  const net = { id: 3, getDefaultNetSync() { return { netId: this.id } } }
  let reads = 0
  let pending
  const Reader = Function('networkConnection', 'GatewayError', 'addressProof',
    'return ' + stripTypeScriptTypes('class TestGateway {' + fragment + '}'))(net, Error, async () => {
      reads++
      if (pending) await pending.promise
      return { addresses: [], localName: 'test.local' }
    })
  const reader = new Reader()
  reader.connection = { computerId: host, token: 'isolated' }
  await Promise.all([reader.verifyAddress(), reader.verifyAddress()])
  await reader.verifyAddress()
  assert.equal(reads, 1)
  net.id = 4
  pending = Promise.withResolvers()
  const late = reader.verifyAddress()
  net.id = 5
  pending.resolve()
  await assert.rejects(late)
  await reader.verifyAddress()
  assert.equal(reads, 3)
  reader.closed = true
  await assert.rejects(reader.verifyAddress())
  assert.equal((src.match(/usingProxy: !this\.connection\.computerId/g) || []).length, 2,
    'downloads and SSE follow the same verified direct route as the proof')
  assert.match(source('EventFeed'), /proxy: this\.origin\.connection\.computerId \? 'no-proxy' : 'system'/)
  assert.ok(src.includes('if (this.connection.computerId) await this.verifyAddress();'))
  assert.ok(src.indexOf('if (this.connection.computerId) await this.verifyAddress();') <
    src.indexOf("headers.Authorization = 'Bearer '"))
})
