'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')

const source = name => readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets'), 'utf8')
const code = ['RelayPairing', 'RelayResponseReader', 'RelaySocketFrames', 'RelayTunnel', 'RelayHttp', 'DeviceHub', 'CloudRelay']
  .map(name => stripTypeScriptTypes(source(name).replace(/^import [^\n]+/gm, '').replace(/^export /gm, ''))).join('\n')
const util = {
  TextEncoder: class { encodeInto (text) { return new TextEncoder().encode(text) } },
  Base64Helper: class { encodeToStringSync (data) { return Buffer.from(data).toString('base64') } }
}
const crypto = {
  createRandom: () => ({ generateRandomSync: n => ({ data: randomBytes(n) }) }),
  createMd (name) {
    const md = createHash(name)
    return { update: ({ data }) => md.update(data), digest: () => ({ data: md.digest() }) }
  }
}
const url = { URL: { parseURL: value => new URL(value) } }
const der = Buffer.alloc(150, 9)
const pin = createHash('sha256').update(der).digest('hex')
const cert = {
  EncodingFormat: {}, GeneralNameType: {},
  createX509Cert: () => ({
    getSubjectAltNames: () => ({ data: [Buffer.from('dsh-remote-e2ee.local')] }),
    match: () => true, getEncoded: () => ({ data: der })
  })
}
const relayChannel = {}
const { RelayHttp, expandSecurePairing, reviewSecurePairing, readRelayPairing, RelayTunnel, tunnelFrame,
  parseRelayActivation, checkoutLink, issueRelay, relayPin, relayQuote, serviceView, RelayAccount } =
  Function('util', 'cryptoFramework', 'url', 'cert', 'RelayChannel', 'signedRequest', code +
    '\nreturn { RelayHttp,expandSecurePairing,reviewSecurePairing,readRelayPairing,RelayTunnel,tunnelFrame,' +
    'parseRelayActivation,checkoutLink,issueRelay,relayPin,relayQuote,serviceView,RelayAccount }')(
    util, crypto, url, cert, relayChannel, async (challenge, id, name, device, request, send) => send(request))

const origin = 'https://test.invalid'
const device = 'a'.repeat(32), host = 'b'.repeat(32), other = 'c'.repeat(32)
const route = 'R'.repeat(43), secret = 'S'.repeat(43)
const secure = [origin, der.toString('base64'), pin, route, device, secret, Date.now() + 120000]
const link = fields => 'dshremote://pair?secure=' + encodeURIComponent(JSON.stringify(fields))

test('secure QR uses the WebSocket carrier and goes through the existing certificate pin and expiry checks', async () => {
  const review = await reviewSecurePairing(link(secure))
  assert.equal(review.tunnel, true)
  assert.equal(review.fingerprint, pin)
  assert.equal(review.origin, origin)
  const pair = JSON.parse(review.pairingFile)
  assert.equal(pair.relayUrl, origin + '/dsh/v1/encrypted')
  assert.equal(pair.deviceSecret, secret)
  pair.relayUrl = origin + '/relay/v1/e2ee'
  assert.equal((await readRelayPairing(JSON.stringify(pair))).tunnel, false)
  for (const fields of [secure.slice(0, 6), [...secure, 'extra'], secure.with(0, 'http://test.invalid'),
    secure.with(0, 'https://test.invalid:443'), secure.with(2, '0'.repeat(64)), secure.with(3, 'bad'),
    secure.with(4, 'bad'), secure.with(5, 'bad'), secure.with(6, Date.now() - 1)]) {
    await assert.rejects(reviewSecurePairing(link(fields)))
  }
  assert.throws(() => expandSecurePairing(link(secure) + '&token=x'))
  assert.throws(() => expandSecurePairing(link(secure) + '#x'))
})

function unmask (frame) {
  assert.equal(frame[1] & 128, 128)
  const size = frame[1] & 127
  const index = size === 126 ? 4 : 2
  const data = frame.subarray(index + 4)
  assert.equal(data.length, size === 126 ? frame.readUInt16BE(2) : size)
  return Buffer.from(data.map((byte, i) => byte ^ frame[index + i % 4]))
}

test('tunnel verifies the actual WebSocket accept, masks client packets and handles fragmented binary with ping', async () => {
  const incoming = [], outgoing = []
  const tunnel = new RelayTunnel(async () => incoming.shift(), async packet => {
    const bytes = Buffer.from(packet)
    if (bytes[0] !== 71) { outgoing.push(bytes); return }
    const text = bytes.toString()
    assert.match(text, /^GET \/dsh\/v1\/encrypted HTTP\/1.1\r\n/)
    assert.ok(text.includes('Authorization: DSHRelay ' + route))
    assert.ok(!text.includes(secret))
    const key = /Sec-WebSocket-Key: (.*)\r\n/.exec(text)[1]
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    incoming.push(Uint8Array.from(Buffer.from('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n' +
      'Upgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')).buffer)
    incoming.push(Uint8Array.from([2, 2, 1, 2, 137, 1, 7, 128, 2, 3, 4, 136, 0]).buffer)
  })
  await tunnel.start('test.invalid', route)
  assert.deepEqual([...new Uint8Array(await tunnel.read())], [1, 2, 3, 4])
  assert.equal(outgoing[0][0], 138)
  assert.deepEqual([...unmask(outgoing.shift())], [7])
  const packet = Uint8Array.from(randomBytes(65540))
  await tunnel.write(packet.buffer)
  assert.equal(outgoing.length, 3)
  assert.deepEqual(Buffer.concat(outgoing.map(unmask)), Buffer.from(packet))
  assert.equal(await tunnel.read(), undefined)
  assert.throws(() => tunnelFrame(packet, randomBytes(4)))
  const bad = new RelayTunnel(async () => new TextEncoder().encode('HTTP/1.1 101 Upgrade\r\n\r\n').buffer, async () => {})
  await assert.rejects(bad.start('test.invalid', route), /INVALID_TUNNEL_UPGRADE/)
})

test('background polling works on both carriers and only regular relay permits push registration methods', async () => {
  const sent = []
  relayChannel.open = async (file, attach) => {
    const transport = { origin, deviceCredential: device + '.' + secret, close () {},
      send: async bytes => sent.push(Buffer.from(bytes).toString()),
      read: async () => new TextEncoder().encode('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}').buffer }
    attach(transport)
    return transport
  }
  const quick = new RelayHttp(origin, expandSecurePairing(link(secure)))
  const normal = new RelayHttp(origin, JSON.stringify({ relayUrl: origin + '/relay/v1/e2ee' }))
  assert.equal(quick.quickTunnel, true)
  assert.equal(normal.quickTunnel, false)
  const push = { route: '/api/harmony-push', headers: {}, timeout: 1200 }
  for (const relay of [quick, normal]) {
    for (const kind of ['mux', 'host']) {
      const response = await relay.request({ ...push, method: 'GET', route: '/api/events.poll?kind=' + kind + '&pending=1' })
      assert.equal(response.status, 200)
      assert.ok(sent.at(-1).includes('X-DSH-Relay-Device: ' + device + '.' + secret))
    }
    for (const method of ['PUT', 'DELETE']) {
      await assert.rejects(relay.request({ ...push, method, route: '/admin/api/tree' }))
      await assert.rejects(quick.request({ ...push, method }))
    }
  }
  const body = JSON.stringify({ token: 'test' })
  await normal.request({ ...push, method: 'PUT', body })
  assert.ok(sent.at(-2).includes('Content-Length: ' + Buffer.byteLength(body) + '\r\n'))
  assert.equal(sent.at(-1), body)
  await normal.request({ ...push, method: 'DELETE' })
  assert.match(sent.at(-1), /^DELETE \/api\/harmony-push HTTP\/1.1/)
  await assert.rejects(normal.request({ ...push, method: 'DELETE', body }))
  const gateway = source('Gateway')
  assert.match(gateway, /return !this\.quickTunnel && \(\!\!this\.relay/)
  const background = source('BackgroundPolling')
  assert.match(background, /relayPairing: host\.relayPairing/)
  assert.match(background, /if \(!reader\.securePushTransport\) return false/)
})

test('relay activation accepts only the versioned, unexpired local file shape', () => {
  const activation = { type: 'dsh-remote-relay-activation', version: 1, expiresAt: 100, code: 'dsra_' + 'a'.repeat(16) + '.' + secret }
  assert.deepEqual(parseRelayActivation(JSON.stringify(activation), 99), activation)
  assert.throws(() => parseRelayActivation(JSON.stringify(activation), 100))
  for (const extra of [{ key: secret }, { code: secret }, { version: 2 }, { expiresAt: '100' }]) {
    assert.throws(() => parseRelayActivation(JSON.stringify({ ...activation, ...extra }), 99))
  }
})

test('provision only after local admin gate, fresh origin and pin checks, then match the returned pairing', async () => {
  const status = { enabled: true, configured: true, canPairLocally: true, publicUrl: origin,
    e2ee: { enabled: true, configured: true, fingerprint: pin } }
  assert.equal(relayPin(status), pin)
  let writes = 0
  const pairing = JSON.parse(expandSecurePairing(link(secure)))
  const gateway = { connection: { address: 'http://192.168.1.23:8000' },
    relayStatus: async () => status, provisionRelay: async request => {
      assert.equal(request.fingerprint, pin)
      writes++; return { pairing }
    } }
  await assert.rejects(issueRelay({ ...gateway, connection: { address: origin } }, status))
  await assert.rejects(issueRelay(gateway, { ...status, canPairLocally: false }))
  await assert.rejects(issueRelay(gateway, { ...status, publicUrl: 'https://changed.invalid' }))
  await assert.rejects(issueRelay(gateway, { ...status, e2ee: { ...status.e2ee, fingerprint: 'f'.repeat(64) } }))
  let active = true
  await assert.rejects(issueRelay({ ...gateway, relayStatus: async () => { active = false; return status } },
    status, () => active))
  assert.equal(writes, 0)
  await assert.rejects(issueRelay(gateway, status), /INVALID_PAIR/)
  pairing.relayUrl = origin + '/relay/v1/e2ee'
  assert.equal((await issueRelay(gateway, status)).pin, pin)
  pairing.relayUrl = 'https://changed.invalid/relay/v1/e2ee'
  await assert.rejects(issueRelay(gateway, status), /INVALID_PAIR/)
})

const urlString = 'https://ifdian.net/order/create?plan_id=' + device + '&product_type=0&remark=DSH-' +
  host + '-' + other.slice(0, 16) + '&month=1'
const ledger = () => ({
  device, host, canManageServices: true, account: secret, hosts: [{ id: host, name: 'A' }, { id: other, name: 'B' }],
  billing: { known: true, available: 1, hosts: [{ id: host, capacity: 3 }, { id: other, capacity: 2 }],
    orders: [{ trade: 'private-trade-123456', units: 1 }] }
})

test('ledger is bound to the current manager, hides secrets and keeps server quote guards', () => {
  const data = ledger()
  assert.throws(() => serviceView(data, other))
  assert.throws(() => serviceView({ ...data, canManageServices: false }, device))
  const view = serviceView(data, device)
  assert.ok(!JSON.stringify(view).includes(secret))
  assert.ok(!JSON.stringify(view).includes('private-trade'))
  const targets = [{ id: host, count: 1 }, { id: other, count: 2 }]
  const quote = relayQuote(view, targets)
  assert.equal(quote.command.need, 2)
  assert.match(quote.message, /17\.76/)
  assert.equal(relayQuote(view, targets.slice(0, 1)).command.need, 0)
  for (const changed of [{ known: false }, { closed: true }, { waiting: 'order' }]) {
    assert.throws(() => relayQuote({ ...view, ...changed }, targets))
  }
  for (const items of [[], [...targets, targets[0]], [{ id: host, count: 0 }],
    [{ id: other, count: 3 }], [{ id: host, count: 3 }, targets[1]]]) assert.throws(() => relayQuote(view, items))
  data.hosts[1].cloud = false
  assert.throws(() => relayQuote(serviceView(data, device), targets))
})

test('only the current signed account can expose the exact checkout intent, no implicit browser or payment', async () => {
  const account = new RelayAccount()
  const result = ledger()
  result.billing.waiting = { paid: false, count: 1, ids: [host], url: urlString }
  const gateway = { connection: { computerId: host, token: 'dt1_' + device + '.' + secret },
    deviceRequest: async () => result }
  const view = await account.update(gateway, { action: 'refresh' })
  assert.equal(view.unpaid, true)
  assert.ok(!JSON.stringify(view).includes('ifdian'))
  assert.equal(account.paymentUrl, urlString)
  for (const invalid of [urlString.replace('ifdian.net', 'ifdian.net.invalid'), urlString + '&next=x',
    urlString.replace('https:', 'http:'), urlString.replace('month=1', 'month=2')]) assert.equal(checkoutLink(invalid, 1), '')
  let active = true, sent = 0
  await assert.rejects(account.update({ ...gateway, deviceRequest: async () => {
    sent++; active = false; return result
  } }, { action: 'cancel' }, () => active), /CANCELLED/)
  assert.equal(sent, 1, 'leaving the page after challenge cannot submit an order change')
  result.account = 'changed'
  await assert.rejects(account.update(gateway, { action: 'refresh' }), /ACCOUNT_CHANGED/)
  assert.equal(account.paymentUrl, '')
})
