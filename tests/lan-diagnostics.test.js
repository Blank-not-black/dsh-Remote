'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')

const ip = '192.168.66.122'
const cidr = '192.168.66.0/24'
const nic = (address = ip, bits = 24) => ({ address, cidr: address + '/' + bits })
const ok = out => ({ code: 0, out })
const error = code => ({ code, out: '' })
const zones = (ports = '8787/tcp', rules = '', zone = 'public') => ok(
  'home (active)\n  interfaces: eth1\n  ports: 8788/tcp\n' +
  zone + ' (active)\n  target: default\n  interfaces: wlan0\n  ports: ' + ports + '\n  rich rules:\n    ' + rules)
async function fixture({ platform = 'linux', reply = () => zones() } = {}) {
  const { createLanDiagnostics } = await import('../packages/plugin/lan-diagnostics.mjs')
  const { createPhoneSettings } = await import('../packages/plugin/phone-settings.mjs')
  const state = { ok: true, host: '0.0.0.0', port: 8788, pid: 4321, lanIPs: [ip], token: 'secret' }
  const conf = { port: state.port }, interfaces = { wlan0: [nic()] }, probes = [], calls = []
  const flags = { time: 0, reachable: true }
  const diagnoseLan = createLanDiagnostics({ platform, now: () => flags.time, interfaces: () => interfaces,
    reachable: async target => { probes.push(target); return flags.reachable },
    run: async (file, args) => {
      calls.push([file, ...args])
      if (args[0] === '--state') return reply === ufwReply ? error(252) : ok('running')
      return reply(file, args, calls)
    } })
  const service = createPhoneSettings({ portConfig: () => conf, diagnoseLan, proxyGateway: async (path, method) => {
    assert.equal(path, '/admin/api/state')
    assert.equal(method, 'GET')
    return { status: 200, json: state }
  } })
  const call = input => service(input, { local: true })
  const check = (extra = {}) => call({ action: 'lanCheck', ...extra })
  const allow = (ticket, extra = {}) => call({ action: 'lanAllow', confirm: true, ticket, ...extra })
  return { state, conf, interfaces, flags, calls, probes, call, service, check, allow }
}

test('only local confirmed settings with a current action-specific ticket can request an admin operation', async () => {
  const f = await fixture()
  for (const action of ['lanCheck', 'lanInspect', 'lanAllow']) {
    await assert.rejects(f.service({ action }), { code: 'FORBIDDEN' })
    if (action !== 'lanCheck') await assert.rejects(f.call({ action }), { code: 'CONFIRM_REQUIRED' })
  }
  await assert.rejects(f.allow('fake'), { code: 'LAN_CHANGED' })
  assert.equal(f.calls.length, 0)
  const { adapters: [item] } = await f.check()
  await assert.rejects(f.call({ action: 'lanInspect', ticket: item.ticket, confirm: true }), { code: 'LAN_CHANGED' })
  await assert.rejects(f.allow(item.ticket), { code: 'LAN_CHANGED' })
})

test('only enabled, bound, unambiguous, private OS NICs are probed, never manual hosts or external gateways', async () => {
  const f = await fixture()
  Object.assign(f.interfaces, { eth0: [nic('10.8.5.7', 22)], tun0: [nic('10.2.1.1')], docker0: [nic('172.17.0.1')],
    'vEthernet (Default Switch)': [nic('172.28.96.1')], '仅主机网络': [nic('10.1.1.3')],
    Tailscale: [nic('10.1.2.3')], 'WireGuard Tunnel': [nic('10.1.2.4')], lxdbr0: [nic('10.1.2.5')],
    wan0: [nic('203.0.113.4')], eth2: [nic('10.0.0.5', 8)], eth3: [nic('192.168.2.7', 32)] })
  f.state.lanIPs.push(...Object.values(f.interfaces).flat().map(n => n.address), '10.66.7.8')
  const result = await f.check({ excluded: [ip], manual: ['untrusted.invalid'] })
  assert.equal(result.adapters.length, 1)
  assert.equal(result.adapters[0].cidr, '10.8.4.0/22')
  assert.equal(result.adapters[0].status, 'unknown')
  f.state.host = '127.0.0.1'
  assert.equal((await f.check()).reason, 'noLan')
  f.state.host = ip
  f.interfaces.eth4 = [nic()]
  assert.equal((await f.check()).reason, 'noLan')
  f.conf.external = true
  assert.equal((await f.check()).reason, 'external')
  assert.deepEqual(f.probes.map(p => p.ip), ['10.8.5.7'])
})

test('listener failure is separate from inbound policy and never prompts', async () => {
  const f = await fixture()
  f.flags.reachable = false
  const result = await f.check()
  assert.equal(result.adapters[0].status, 'listener')
  assert.equal(result.adapters[0].ticket, undefined)
  assert.equal(f.calls.length, 0)
  assert.doesNotMatch(JSON.stringify(result), /secret|4321/)
})

test('expired ticket, changed gateway, subnet, enabled addresses, zone or listener stop before elevation', async () => {
  for (const change of [f => { f.flags.time = 120001 }, f => { f.state.pid++ },
    f => { f.state.port = f.conf.port = 9000 }, f => { f.interfaces.wlan0 = [nic(ip, 25)] },
    f => { f.flags.reachable = false }, f => { f.state.lanIPs = [] }, (_, setZone) => setZone('work')]) {
    let zone = 'public'
    const f = await fixture({ reply: () => zones('', '', zone) })
    const { adapters: [item] } = await f.check()
    change(f, value => { zone = value })
    await assert.rejects(f.allow(item.ticket), { code: 'LAN_CHANGED' })
    assert.ok(f.calls.every(([file]) => !file.includes('pkexec')))
  }
})

test('firewalld distinguishes the current zone and port, detects scoped existing allows and possible conflicts', async () => {
  for (const [ports, rule, status] of [
    ['8787/tcp', '', 'missing'], ['8787-8790/tcp', '', 'allowed'], ['8788/udp', '', 'missing'],
    ['', 'rule family="ipv4" priority="1" source address="192.168.66.0/24" port port="8788" protocol="tcp" accept', 'allowed'],
    ['', 'rule family="ipv4" source address="192.168.67.0/24" port port="8788" protocol="tcp" accept', 'missing'],
    ['', 'rule family="ipv4" port port="8788" protocol="tcp" reject', 'conflict']
  ]) {
    const f = await fixture({ reply: () => zones(ports, rule) })
    const { adapters: [item] } = await f.check()
    assert.equal(item.profile, 'public')
    assert.equal(item.status, status)
    assert.equal(!!item.ticket, status === 'missing')
    assert.ok(f.calls.every(([file]) => !file.includes('pkexec')))
  }
})

test('firewalld D-Bus checks the active interface zone without asking for authentication', async () => {
  const f = await fixture({ reply: (file, args) => {
    assert.equal(file, '/usr/bin/busctl')
    assert.ok(args.includes('--allow-interactive-authorization=no'))
    assert.ok(args.includes('--auto-start=no'))
    if (args.at(-3) === 'getZoneOfInterface') {
      assert.equal(args.at(-1), 'wlan0')
      return ok(JSON.stringify({ type: 's', data: ['public'] }))
    }
    assert.equal(args.at(-1), 'public')
    const settings = { target: { type: 's', data: 'default' }, ports: { type: 'a(ss)', data: [['8787', 'tcp']] }, rules_str: { type: 'as',
      data: ['rule family="ipv4" priority="1" source address="192.168.66.0/24" port port="8788" protocol="tcp" accept'] } }
    return ok(JSON.stringify({ type: 'a{sv}', data: [settings] }))
  } })
  const item = (await f.check()).adapters[0]
  assert.equal(item.profile, 'public')
  assert.equal(item.status, 'allowed')
  assert.equal(item.ticket, undefined)
})

test('firewalld adds and verifies a single precise rule in both stores without reload; ignores injected input', async () => {
  const f = await fixture({ reply: (file, args) => file.endsWith('pkexec') ? ok('success') :
    args.at(-1).startsWith('--query-rich') ? ok('yes') : zones() })
  const { adapters: [item] } = await f.check()
  const result = await f.allow(item.ticket, { ip: '1.1.1.1', port: 22, command: 'bad', cidr: '0.0.0.0/0', zone: 'bad' })
  assert.equal(result.adapters[0].applied, true)
  const rule = 'rule family="ipv4" source address="' + cidr + '" destination address="' + ip + '" port port="8788" protocol="tcp" accept'
  assert.deepEqual(f.calls.slice(-4), [[], ['--permanent']].flatMap(extra => [
    ['/usr/bin/pkexec', '--disable-internal-agent', '/usr/bin/firewall-cmd', '--zone=public', ...extra, '--add-rich-rule=' + rule],
    ['/usr/bin/firewall-cmd', '--zone=public', ...extra, '--query-rich-rule=' + rule]
  ]))
  await assert.rejects(f.allow(item.ticket), { code: 'LAN_CHANGED' })
})

test('firewalld reports cancellation, partial success and failed readback separately', async () => {
  for (const [code, status] of [[126, 'cancelled'], [127, 'noAgent'], [1, 'runtimeOnly'], [0, 'unverified']]) {
    const f = await fixture({ reply: (file, args) => file.endsWith('pkexec') ?
      (code === 1 && !args.includes('--permanent') || !code ? ok('success') : error(code)) :
      args.at(-1).startsWith('--query-rich') ? (code ? ok('yes') : error(1)) : zones() })
    const item = (await f.check()).adapters[0]
    const result = (await f.allow(item.ticket)).adapters[0]
    assert.equal(result.status, status)
    assert.equal(result.applied, undefined)
  }
})

const ufwReply = (file, args, calls) => {
  if (!file.endsWith('pkexec')) return error(1)
  const applied = calls.some(c => c.includes('allow'))
  return ok('Status: active\nDefault: deny (incoming), allow (outgoing)\n' +
    (applied ? '192.168.66.122 8788/tcp on wlan0  ALLOW IN  192.168.66.0/24  # DSH Remote' : '8787/tcp  ALLOW IN  Anywhere'))
}
test('UFW separates privileged read from allow, binds interface, source, destination and port, then verifies', async () => {
  const f = await fixture({ reply: ufwReply })
  const item = (await f.check()).adapters[0]
  assert.equal(item.status, 'permission')
  assert.equal(f.calls.some(c => c.includes('/usr/bin/pkexec')), false)
  const checked = await f.call({ action: 'lanInspect', ticket: item.ticket, confirm: true })
  assert.equal(checked.adapters[0].status, 'missing')
  assert.equal(f.calls.some(c => c.includes('allow')), false)
  const result = await f.allow(checked.adapters[0].ticket)
  assert.equal(result.adapters[0].applied, true)
  assert.deepEqual(f.calls.filter(c => c.includes('allow')), [['/usr/bin/pkexec', '--disable-internal-agent', '/usr/sbin/ufw',
    'allow', 'in', 'on', 'wlan0', 'proto', 'tcp', 'from', cidr, 'to', ip, 'port', '8788', 'comment', 'DSH Remote']])
})

test('Windows UAC is absent on read and scoped to validated listener, current profile, program and subnet on confirm', async () => {
  let writes = 0
  const f = await fixture({ platform: 'win32', reply: (_, args) => {
    if (!args.at(-1).includes('RunAs')) return ok(writes ? '4 allowed' : '4 missing')
    writes++
    const script = Buffer.from(/-EncodedCommand ([\w+/=]+)/.exec(args.at(-1))[1], 'base64').toString('utf16le')
    assert.match(script, /\$ip='192\.168\.66\.122'; \$cidr='192\.168\.66\.0\/24'/)
    assert.match(script, /\$port=8788; \$owner=4321; \$expected=4/)
    assert.match(script, /-LocalAddress \$ip -RemoteAddress \$cidr -Profile \$category -Program \$program/)
    assert.doesNotMatch(script, /injected|ExecutionPolicy|Set-NetFirewallProfile/)
    return ok('')
  } })
  const item = (await f.check()).adapters[0]
  assert.equal(writes, 0)
  const report = await f.allow(item.ticket, { port: 'injected', name: 'injected', profile: 'Any' })
  assert.equal(writes, 1)
  assert.equal(report.adapters[0].applied, true)
  assert.equal(report.adapters[0].profile, 'Public')
})

test('Windows respects protected profiles, explicit blocks, UAC refusal and policy changes', async () => {
  for (const status of ['blocked', 'conflict', 'managed', 'allowed', 'off', 'unknown']) {
    const f = await fixture({ platform: 'win32', reply: () => ok('1 ' + status) })
    const { adapters: [item] } = await f.check()
    assert.equal(item.status, status)
    assert.equal(item.ticket, undefined)
  }
  let profile = '2'
  const f = await fixture({ platform: 'win32', reply: (_, args) =>
    args.at(-1).includes('RunAs') ? error(126) : ok(profile + ' missing') })
  const item = (await f.check()).adapters[0]
  assert.equal((await f.allow(item.ticket)).adapters[0].status, 'cancelled')
  const next = (await f.check()).adapters[0]
  profile = '4'
  await assert.rejects(f.allow(next.ticket), { code: 'LAN_CHANGED' })
})
