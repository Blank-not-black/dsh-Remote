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
  parseRelayActivation, checkoutLink, issueRelay, relayPin, relayQuote, relayBytes, serviceView, RelayAccount } =
  Function('util', 'cryptoFramework', 'url', 'cert', 'RelayChannel', 'signedRequest', code +
    '\nreturn { RelayHttp,expandSecurePairing,reviewSecurePairing,readRelayPairing,RelayTunnel,tunnelFrame,' +
    'parseRelayActivation,checkoutLink,issueRelay,relayPin,relayQuote,relayBytes,serviceView,RelayAccount }')(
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

const service = '1'.repeat(16), extra = '2'.repeat(16)
const pageSource = source('../components/CloudRelayPage')
const Page = Function('RelayAccount', 'GatewayError',
  stripTypeScriptTypes(source('UiLabels').replace(/^export /gm, '') +
    '\nclass Page {\n' + pageSource.slice(pageSource.indexOf('  private label('), pageSource.indexOf('  private async openSite(')) +
    '\n}') + '\nreturn Page')(RelayAccount, class extends Error {})

test('relay page confirms exact scope, warns on disconnect and clears stale status after an uncertain change', async () => {
  const data = shared()
  let writes = 0, reads = 0
  const page = Object.assign(new Page(), {
    account: new RelayAccount(), active: true, busy: false, uiLanguage: 'en', names: new Map([[host, '书房']]),
    gateway: { connection: { computerId: host, token: 'dt1_' + device + '.' + secret },
      relayStatus: async () => { reads++; return { ownerTree: 1 } },
      deviceRequest: async command => {
        if (command.action === 'removeRelayHost') { writes++; throw Error('lost') }
        return data
      } }
  })
  await page.perform(() => page.updateServices({ action: 'refresh' }))
  assert.equal(reads, 1)
  const current = page.services.hosts[0]
  page.confirmSeat(current, current.actions[0])
  assert.match(page.confirmation, /Release slot.*书房/)
  assert.match(page.confirmation, /Plan 1/)
  assert.match(page.confirmation, /connection will close/)
  assert.equal(writes, 0)
  await page.perform(page.action)
  assert.equal(writes, 1)
  assert.equal(page.services, undefined)
  assert.equal(page.status, undefined)
  assert.equal(page.action, undefined)
  assert.match(page.label(page.feedback), /Result unknown/)
  await page.perform(() => page.load())
  assert.equal(writes, 1)
  assert.equal(reads, 2)
})

function shared () {
  const data = ledger()
  data.devices = [{ id: device, role: 'manager' }]
  data.hosts[1].cloud = false
  data.hosts[1].token = 'secret-token'
  Object.assign(data.billing, { treeReady: true, manual: true, applications: [],
    services: [service, extra].map(id => ({ id, active: true, plan: 'sponsor-basic',
      expiresAt: 2000000000000, usedBytes: 1234567890, seats: [] })) })
  data.billing.services[0].seats.push({ id: service, host, pending: false })
  return data
}

test('shared relay assigns an explicit service without showing per-PC quotes or credentials', () => {
  const data = shared()
  const view = serviceView(data, device, new Map([[host, '书房']]))
  assert.equal(view.hosts[0].name, '书房 · bbbbbb')
  assert.equal(view.groups[0].usage, '1.23 GB')
  assert.equal(view.groups[0].free, 2)
  assert.equal(view.hosts[0].current, true)
  assert.equal(view.hosts[0].actions[0].command.seat, service)
  assert.deepEqual(view.hosts[1].actions.map(row => row.command), [service, extra].map(id =>
    ({ action: 'addRelayHost', id: other, service: id })))
  assert.doesNotMatch(JSON.stringify(view), /secret-token|private-trade|SSSSSS|8\.88|31 天/)
  assert.throws(() => relayQuote(view, [{ id: other, count: 1 }]))
  assert.deepEqual([undefined, -1, 0, 999, 1000, 5000000].map(relayBytes), ['—', '—', '0 B', '999 B', '1.0 KB', '5.0 MB'])
})

test('shared service respects pending orders, older plans, full or withdrawn seats and role changes', () => {
  const data = shared()
  const groups = data.billing.services
  groups[0].plan = 'afdian-31'
  groups[1].seats = ['3', '4', '5'].map(key => ({ id: key.repeat(16), host: '' }))
  data.billing.closed = true
  let view = serviceView(data, device)
  assert.deepEqual(view.hosts[1].actions, [])
  assert.equal(view.hosts.length, 5)
  assert.deepEqual(view.hosts[2].actions[0].command, { action: 'removeRelayHost', service: extra, seat: '3'.repeat(16) })
  groups[1].seats = []
  data.billing.applications.push({ host: other, status: 'submitted' })
  view = serviceView(data, device)
  assert.equal(view.hosts[1].status, '申请审核中')
  assert.deepEqual(view.hosts[1].actions, [])
  data.billing.applications = []
  data.billing.hosts[0].linkable = service
  groups.shift()
  view = serviceView(data, device)
  assert.deepEqual(view.hosts[0].actions[0].command, { action: 'linkRelay', id: host, service })
  assert.equal(view.hosts[1].actions.length, 1)
  data.devices[0].role = 'personal'
  assert.ok(serviceView(data, device).hosts.every(row => !row.actions.length))
  data.devices[0].role = 'manager'
  data.billing.error = 'CLOUD_UNAVAILABLE'
  assert.ok(serviceView(data, device).hosts.every(row => !row.actions.length))
})

test('a retained expired seat and a new live seat on the current PC keep separate identity and warnings', () => {
  const data = shared()
  data.billing.services[0].active = false
  data.billing.services[1].seats.push({ id: extra, host, pending: false })
  const current = serviceView(data, device).hosts.filter(h => h.current)
  assert.deepEqual(current.map(h => h.number), [1, 2])
  assert.deepEqual(current.map(h => h.actions[0].command.seat), [service, extra])
  data.devices.push({ id: device, role: 'personal' })
  assert.ok(serviceView(data, device).hosts.every(h => h.actions.length === 0))
})

test('malformed or ambiguous new ledgers cannot fall back to the single-computer order form', () => {
  for (const change of [
    groups => { groups[0].id = 'bad' },
    groups => { groups[1].id = service },
    groups => { groups[1].seats.push({ id: '7'.repeat(16), host }) },
    groups => { groups[0].seats[0].host = device },
    groups => { groups[0].seats[0].id = 'bad' },
    groups => { groups[1].seats = Array(4).fill({}) }
  ]) {
    const data = shared()
    change(data.billing.services)
    assert.throws(() => serviceView(data, device))
  }
  const data = shared()
  delete data.billing.services
  assert.throws(() => serviceView(data, device))
})

test('selection changes before confirm, permission loss and missing receipts never cause fallback or replay', async () => {
  for (const event of ['full', 'account', 'role', 'lost', 'leave']) {
    const data = shared(), writes = []
    const account = new RelayAccount()
    let active = true
    const gateway = { connection: { computerId: host, token: 'dt1_' + device + '.' + secret },
      deviceRequest: async command => {
        if (command.action === 'sync' && event === 'leave') active = false
        if (!['challenge', 'refresh', 'sync'].includes(command.action)) {
          writes.push(command)
          throw Error('lost receipt')
        }
        return data
      } }
    const view = await account.update(gateway, { action: 'refresh' })
    const command = view.hosts[1].actions[1].command
    if (event === 'account') data.account = 'another'
    if (event === 'role') data.devices[0].role = 'personal'
    if (event === 'full') data.billing.services[1].seats = ['3', '4', '5'].map(key => ({ id: key.repeat(16), host: '' }))
    await assert.rejects(account.update(gateway, command, () => active))
    await assert.rejects(account.update(gateway, command))
    assert.deepEqual(writes, event === 'lost' ? [{ action: 'addRelayHost', service: extra, id: other }] : [])
  }
})
