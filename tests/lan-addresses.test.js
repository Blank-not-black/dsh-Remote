'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { configuredAdvertisedHosts, lanCandidates, lanTreeUrls } = require('../packages/plugin/lan-addresses.cjs')
const { createLanPairing } = require('../lib/lan-pairing.cjs')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
const { pairingAddresses } = require('../public/network.js')

const nic = (address, family = 'IPv4') => ({ address, family, internal: false, netmask: '255.255.255.0' })
const desktop = {
  'vEthernet (Default Switch)': [nic('172.28.96.1')],
  'vEthernet (WSL (Hyper-V firewall))': [nic('172.23.64.1')],
  Tailscale: [nic('100.70.2.6')],
  'Wi-Fi': [nic('192.168.1.20')],
  'Ethernet 2': [nic('172.28.97.12', 4)],
  'Loopback': [{ ...nic('127.0.0.1'), internal: true }],
}
const direct = ['192.168.1.20', '172.28.97.12', '100.70.2.6']

test('exclude host-only switches and container bridges by adapter, never by private subnet', () => {
  const select = name => lanCandidates({ interfaces: () => ({ [name]: [nic('172.28.96.1')] }) }).addresses
  for (const name of ['vEthernet (Default Switch)', 'Microsoft vEthernet （默认交换机）', 'vEthernet (預設交換器)',
    'Hyper-V 虚拟以太网适配器 (Default Switch)', 'vEthernet (WSL)', 'vEthernet (DockerNAT)',
    'Oracle VirtualBox Host-Only Ethernet Adapter #2', 'VirtualBox 仅主机网络', 'VMware Network Adapter VMnet8',
    'vmnet1', 'vboxnet0', 'virbr0', 'docker0', 'docker_gwbridge', 'br-9f2a7898007e', 'veth3e9acde', 'lxdbr0',
    'cni0', 'podman0', 'flannel.1', 'awdl0', 'llw0']) assert.deepEqual(select(name), [], name)
  for (const name of ['以太网', 'Wi-Fi', 'en0', 'enp0s1', 'eth0', 'wlan0', 'br-lan', 'bridge0',
    'vEthernet (External Switch)', 'vEthernet (外部交换机)', 'Tailscale', 'ZeroTier One', 'wg0', 'tun0',
    'utun5', 'tap0', 'OpenVPN Virtual Adapter', 'Custom NIC']) assert.deepEqual(select(name), ['172.28.96.1'], name)
  const interfaces = () => desktop
  assert.deepEqual(lanCandidates({ interfaces }).addresses, direct)
  assert.deepEqual(lanCandidates({ interfaces, host: '127.0.0.1' }).addresses, [])
  assert.deepEqual(lanCandidates({ interfaces, host: '172.28.96.1' }).addresses, ['172.28.96.1'])
  assert.deepEqual(lanCandidates({ interfaces, host: direct[0] }).addresses, [direct[0]])
  const duplicate = lanCandidates({ interfaces: () => ({ ...desktop, eth1: [nic('172.28.96.1')] }) })
  assert.ok(duplicate.addresses.includes('172.28.96.1') && !duplicate.ignored.has('172.28.96.1'))
})

test('show every distinct interface, default to routed LAN and trusted overlays and keep per-IP choices', () => {
  const interfaces = () => ({ ...desktop, Ethernet: [nic(direct[0]), nic('198.19.5.6')],
    FlClash: [nic('198.18.0.1')], '本地连接* 10': [nic('192.168.137.1')], 'Radmin VPN': [nic('26.10.2.4')],
    Bluetooth: [nic('169.254.3.4')], Bad: [nic('224.1.2.3'), nic('0.0.0.0'), nic('1.2.3.256')] })
  const baseline = lanCandidates({ interfaces })
  assert.deepEqual(baseline.addresses, direct)
  assert.equal(baseline.options.length, 10)
  assert.deepEqual(baseline.options.filter(o => !o.enabled).map(o => o.kind),
    ['hotspot', 'vpn', 'linkLocal', 'isolated', 'isolated', 'proxy', 'proxy'])
  const choices = new Map([[direct[0],false], ['192.168.137.1',true], ['172.28.96.1',true]])
  const selected = lanCandidates({ interfaces, choices })
  assert.deepEqual(selected.addresses, [...direct.slice(1),'192.168.137.1','172.28.96.1'])
  assert.deepEqual(new Set(selected.adapters.map(n => n.address)), new Set(selected.addresses))
  assert.equal(selected.options.find(o => o.ip === '172.28.96.1').recommended, false)
  assert.deepEqual(lanCandidates({ interfaces: () => ({ 'Local Area Connection* 2': [nic('10.0.0.3')] }) }).addresses, ['10.0.0.3'])
  assert.deepEqual(configuredAdvertisedHosts('DESK.test,desk.test'), ['desk.test'])
  assert.deepEqual(lanTreeUrls([...direct,...direct], 8787), direct.map(ip => 'http://' + ip + ':8787'))
})

test('explicit addresses survive filtered NICs, missing interfaces and relay slot limits', () => {
  const advertised = configuredAdvertisedHosts('172.28.96.1, desk.tailnet.test 172.28.96.1,127.1,0x7f000001,localhost,wrong/path')
  assert.deepEqual(advertised, ['172.28.96.1', 'desk.tailnet.test'])
  const selected = lanCandidates({ advertised, interfaces: () => desktop })
  assert.deepEqual(selected.addresses, [...advertised, ...direct])
  assert.deepEqual([...selected.ignored], ['172.23.64.1'])
  assert.deepEqual(lanCandidates({ advertised, interfaces: () => { throw Error('offline') } }).addresses, advertised)
  const many = Array.from({ length: 16 }, (_, i) => '10.1.2.' + (i + 1))
  assert.deepEqual(lanTreeUrls(many, 8787), many.slice(0, 12).map(ip => 'http://' + ip + ':8787'))
  assert.deepEqual(lanTreeUrls(many, 8787, 'https://relay.test'),
    [...many.slice(0, 11).map(ip => 'http://' + ip + ':8787'), 'https://relay.test'])
})

test('initial UDP discovery and authenticated rediscovery respond only on eligible subnets', async t => {
  const socket = new EventEmitter(), sent = [], id = 'f'.repeat(32)
  Object.assign(socket, { bind(port, host, done) { done() }, close() {},
    send(data, port, ip) { sent.push([JSON.parse(data).type, ip]) } })
  t.mock.method(require('node:dgram'), 'createSocket', () => socket)
  const service = createLanPairing({ host: '0.0.0.0', port: 8787, hostId: () => id,
    deviceMode: () => true, interfaces: () => desktop, advertised: ['172.23.64.1'] })
  t.after(() => service.shutdown())
  await service.enableRoutes()
  await service.open()
  for (const address of ['172.28.96.25', '192.168.1.23', '172.23.64.11']) {
    for (const type of ['dsh-remote-discover', 'dsh-remote-rediscover']) {
      const nonce = crypto.randomBytes(16).toString('hex')
      const proof = crypto.createHmac('sha256', id).update('dsh-rediscover-v1\n' + nonce).digest('hex')
      const data = Buffer.from(JSON.stringify({ type, version: 1, nonce, proof, padding: ' '.repeat(160) }))
      socket.emit('message', data, { address, port: 20000 })
    }
  }
  assert.deepEqual(sent, ['192.168.1.23', '172.23.64.11'].flatMap(ip => [['dsh-remote-host', ip], ['dsh-remote-route', ip]]))
})

test('standalone gateway signs and publishes the same filtered routes to admin QR, account tree and address refresh', async t => {
  // Simulate wildcard configuration while forcing every actual listener to loopback.
  // No plugin, root libraries or packaged public assets are present next to this gateway.
  const launch = `
    const fs = require('node:fs'), path = require('node:path')
    const file = path.join(process.env.HOME, 'standalone.cjs')
    fs.copyFileSync(process.argv[1], file)
    require(file)`
  const stack = await createRealisticStack({ gatewayNodeArgs: ['--require', path.join(__dirname, 'fixtures/lan-loopback.cjs'), '-e', launch],
    gatewayEnvironment: () => ({ HOST: '0.0.0.0', DSH_TEST_LAN_INTERFACES: JSON.stringify(desktop),
      DSH_REMOTE_REDISCOVERY: '0', DSH_REMOTE_ADVERTISE_HOSTS: 'desk.tailnet.test',
      DSH_REMOTE_RELAY_ORIGIN: 'https://127.0.0.1:1' }) })
  t.after(() => stack.stop())
  const headers = { authorization: 'Bearer ' + stack.token, 'content-type': 'application/json', 'x-dsh-remote-client': 'admin' }
  const state = await (await fetch(stack.base + '/admin/api/state', { headers })).json()
  const expected = ['desk.tailnet.test', ...direct]
  assert.deepEqual(state.lanIPs, expected)
  assert.equal(state.lanAddressPolicy, 1)
  assert.doesNotMatch(stack.logs(), /172\.28\.96\.1:|172\.23\.64\.1:/)
  const window = { localStorage: { getItem: () => null } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/setup.js'), 'utf8'), { window, URLSearchParams, URL })
  const { pairingBases, enabledHostIPs, pairingUrl } = window.DshSetup
  const qr = new URL(pairingUrl(stack.token, pairingBases(state, enabledHostIPs(state)), state))
  const urlFor = ip => 'http://' + ip + ':' + state.port
  assert.deepEqual(qr.searchParams.getAll('server'), expected.map(urlFor))
  const book = await pairingAddresses(stack.base, stack.token, state.pairingHostId)
  assert.deepEqual(book.ips, direct)
  assert.equal(book.peer, '127.0.0.1')
  const response = await fetch(stack.base + '/admin/api/tree', { headers, method: 'POST',
    body: JSON.stringify({ action: 'create', cloud: false }) })
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).hosts[0].urls, direct.map(urlFor))
  assert.equal(state.lanOptions.length, 6)
  const select = (changes, extra) => fetch(stack.base + '/admin/api/lan-choices', { headers:{ ...headers, ...extra }, method:'POST',
    body: JSON.stringify({ changes, host:state.host, instance:state.instance }) })
  const changes = [{ ip: '172.28.96.1', enabled:true }, { ip:direct[0], enabled:false }]
  assert.equal((await select(changes, {authorization:'Bearer wrong'})).status, 403)
  assert.equal((await select(changes, {'x-forwarded-for':'203.0.113.1'})).status, 403)
  assert.equal((await select([...changes, { ip:'10.2.3.7', enabled:true }])).status, 400)
  assert.deepEqual((await pairingAddresses(stack.base, stack.token, state.pairingHostId)).ips, direct)
  const saved = await select(changes)
  assert.equal(saved.status, 200)
  const toggled = [...direct.slice(1), '172.28.96.1']
  assert.deepEqual((await saved.json()).lanIPs, ['desk.tailnet.test', ...toggled])
  assert.deepEqual((await pairingAddresses(stack.base, stack.token, state.pairingHostId)).ips, toggled)
  await stack.restartGateway()
  const restored = await (await fetch(stack.base + '/admin/api/state', { headers })).json()
  assert.deepEqual(restored.lanIPs, ['desk.tailnet.test', ...toggled])
  assert.deepEqual(restored.lanOptions.filter(o=>o.custom).map(o=>o.ip), [direct[0],'172.28.96.1'])
  assert.equal((await select(changes.map(({ip}) => ({ip, enabled:null})))).status, 200)
  assert.deepEqual((await pairingAddresses(stack.base, stack.token, state.pairingHostId)).ips, direct)
})
