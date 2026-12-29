'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
require('../public/account-tree.js')
const { mergeRoutes, replacePeerRoutes, claimGroup, canApplyHost } = global.DshAccountTree

const account = 'a'.repeat(32), device = 'd'.repeat(32), home = '1'.repeat(32), peer = '2'.repeat(32)
const token = 'dt1_' + device + '.' + 'x'.repeat(43), old = 'dt1_' + device + '.' + 'y'.repeat(43)
const lan = 'http://192.168.1.22:8787', virtual = 'http://172.20.0.1:8787', relay = 'https://gateway.example.test'
function fixture() {
  const state = { servers: [], groups: ['默认'], activeGroup: '默认', autoSelect: { 默认: true }, groupActive: { 默认: '' } }
  const host = { id: peer, name: 'DESKTOP-TEST', token, seq: 5, urls: [lan, virtual] }
  const self = { id: device, role: 'manager', roleSeq: 3 }
  const tree = { account, device, host: home, hosts: [host], devices: [self] }
  let n = 0
  const next = () => 'r' + ++n
  function add(url, group = '默认', fields = {}) {
    const row = { id: next(), url, group, token, note: '', pairing: { id: peer, source: 'qr', excluded: [] }, ...fields }
    if (!state.groups.includes(group)) state.groups.push(group)
    state.autoSelect[group] ??= true
    state.groupActive[group] ||= row.id
    state.servers.push(row)
    return row
  }
  const legacy = (url = virtual, group = host.name) => add(url, group, { treeHost: peer, treeOwner: account, treeEncrypted: false,
    pairing: { id: peer, source: 'manual', excluded: [], localName: '' } })
  return { add, legacy, state, host, self, tree,
    sync: (snapshot = tree) => mergeRoutes(state, snapshot, next), next }
}

test('local computer removal survives new addresses from the signed tree until explicit re-pairing', () => {
  const { state, sync, host } = fixture()
  state.removedLocalHosts = [peer]
  sync()
  host.seq++
  host.urls = [lan, 'http://192.168.1.113:8787']
  sync()
  assert.deepEqual(state.servers, [])
  state.removedLocalHosts = []
  assert.equal(sync(), true)
  assert.deepEqual(state.servers.map(s => s.url), host.urls)
})

test('signed import reuses a scanned grant even when its existing group already has 25 routes', () => {
  const { state, host, sync, add } = fixture()
  const original = add(lan)
  for (let i = 1; i <= 24; ++i) add('http://10.1.0.' + i)
  add('http://10.2.0.1', '另一电脑', { token: old, pairing: { id: home, source: 'qr' } })
  state.autoSelect['默认'] = false
  const before = structuredClone(state.servers)
  assert.equal(sync(), true)
  assert.deepEqual(state.groups, ['默认', '另一电脑'])
  assert.deepEqual(state.servers.slice(0, 26), before)
  assert.equal(state.servers[26].group, '默认')
  assert.equal(state.groupActive['默认'], original.id)
  assert.equal(state.autoSelect['默认'], false)
  assert.equal(sync(), false)
  host.urls = [lan]
  host.seq++
  assert.equal(sync(), true)
  assert.deepEqual(state.servers, before)
})

test('legacy split group is folded into the paired group without losing the active route or reviving old addresses', () => {
  const { add, legacy, sync, host, state, tree, next } = fixture()
  const split = legacy()
  add(lan)
  state.activeGroup = split.group
  state.server = virtual
  state.token = token
  state.treeRouteState = [[account, device, peer, host.seq]]
  const oldReceipt = structuredClone(tree)
  assert.ok(sync())
  assert.deepEqual(state.groups, ['默认'])
  assert.equal(state.activeGroup, '默认')
  assert.equal(state.groupActive['默认'], split.id)
  assert.equal(state.servers.find(s => s.url === virtual).group, '默认')
  assert.equal(Object.hasOwn(state.autoSelect, host.name), false)
  assert.equal(Object.hasOwn(state.groupActive, host.name), false)
  state.server = lan
  host.seq++
  host.urls = [lan]
  assert.ok(sync())
  const restarted = JSON.parse(JSON.stringify(state))
  assert.equal(mergeRoutes(restarted, oldReceipt, next), false)
  assert.deepEqual(restarted.servers.map(s => s.url), [lan])
  assert.doesNotMatch(JSON.stringify(restarted.treeRouteState), /dt1_/)
})

test('a filtered legacy adapter leaves no empty auto group but handcrafted names and manual policies survive', () => {
  for (const mode of ['auto', 'renamed', 'manual', 'note', 'claimed']) {
    const { state, add, legacy, sync, host } = fixture()
    add(lan)
    const group = mode === 'renamed' ? '书房' : host.name
    const row = legacy(virtual, group)
    state.treeRouteState = [[account, device, peer, host.seq]]
    if (mode === 'manual') state.autoSelect[group] = false
    if (mode === 'note') row.note = '保留我的设置'
    if (mode === 'claimed') assert.equal(claimGroup(state, group), true)
    host.seq++
    host.urls = [lan]
    assert.ok(sync())
    assert.equal(state.groups.includes(group), mode !== 'auto', mode)
    assert.equal(state.groups.includes('默认'), true)
    assert.equal(sync(), false)
  }
})

test('provenance survives restart, independent renames and retirement; user ownership cancels cleanup', () => {
  for (const claimed of [true, false]) {
    const { state, sync, next, tree, host } = fixture()
    sync()
    const autoGroup = host.name
    assert.equal(state.treeRouteState.find(r => r[2] === peer)[4].autoGroup, autoGroup)
    const saved = JSON.parse(JSON.stringify(state))
    if (claimed) assert.equal(claimGroup(saved, autoGroup), true)
    host.name = '新电脑名'
    host.seq++
    mergeRoutes(saved, tree, next)
    assert.ok(mergeRoutes(saved, { ...tree, hosts: [], retiredHosts: [peer] }, next))
    assert.equal(saved.groups.includes(autoGroup), claimed)
    assert.equal(saved.servers.length, 0)
    assert.equal(mergeRoutes(saved, tree, next), false)
  }
})

test('same address cannot transfer identity, grant, pin or ownership even with reversed snapshot order', () => {
  for (const fields of [{ token: old }, { pairing: { id: home } }, { pairing: undefined },
    { treeOwner: account, treeHost: peer, treeManual: true, token: old },
    { treeOwner: account, treeHost: peer, token: old, cacheRelayOrigin: relay, cacheRelayPin: 'a'.repeat(64) },
    { treeOwner: account, treeHost: peer, token: old }, { treeOwner: account, treeHost: peer, pairing: { id: home } }]) {
    const { add, state, sync } = fixture()
    const original = structuredClone(add(lan, '原组', fields))
    sync()
    assert.deepEqual(state.servers.filter(s => s.url === lan), [original])
    assert.equal(state.servers.find(s => s.url === virtual).group, 'DESKTOP-TEST')
    assert.equal(sync(), false)
  }
  for (const reverse of [true, false]) {
    const { state, tree, host, sync } = fixture()
    tree.hosts.push({ ...host, id: '3'.repeat(32), token: old, urls: [lan] })
    if (reverse) tree.hosts.reverse()
    sync()
    assert.deepEqual(state.servers.map(s => s.url), [virtual])
    assert.equal(sync(), false)
  }
})

test('explicit upgrades keep pinned, manually edited, active and unadvertised addresses untouched', () => {
  for (const viaMerge of [true, false]) {
    const { add, state, sync, host, tree } = fixture()
    const primary = add(lan, '原组', { token: old })
    const keep = [
      add(virtual, '原组', { token: old, treeManual: true }),
      add(relay, '原组', { token: old, pairing: { id: peer, source: 'relay' } }),
      add('http://192.168.2.2', '原组', { token: old, cacheRelayOrigin: relay, cacheRelayPin: 'a'.repeat(64) }),
      add('http://192.168.2.3', '原组', { token: old }),
      add('http://192.168.2.4', '原组', { token: old }),
    ]
    state.server = keep.at(-1).url
    state.token = old
    host.urls = [lan, virtual, relay, keep[2].url, state.server]
    const before = structuredClone(keep)
    if (viaMerge) tree.upgradedHost = peer
    assert.ok(viaMerge ? sync() : replacePeerRoutes(state, tree, peer, old))
    assert.equal(primary.token, token)
    assert.deepEqual(keep, before)
    assert.equal(state.servers.length, 6)
    assert.equal(viaMerge ? sync() : replacePeerRoutes(state, tree, peer, old), false)
  }
})

test('a claim before the first versioned sync protects a legacy group, including through an address edit', () => {
  const { state, host, add, legacy, sync } = fixture()
  const local = legacy()
  add(lan)
  assert.equal(claimGroup(state, host.name), true)
  assert.equal(claimGroup(state, host.name), false)
  local.treeManual = true
  host.urls = [lan]
  sync()
  assert.equal(local.group, host.name)
  assert.equal(state.groups.includes(host.name), true)
  assert.equal(sync(), false)
})

test('late upgrade receipts cannot replace a grant after a newer host, stricter scope, or retirement', () => {
  for (const kind of ['newer', 'limited', 'retired']) {
    const { state, add, host, self, tree, sync } = fixture()
    const snapshot = structuredClone({ ...tree, upgradedHost: peer })
    const saved = add(lan, '原组', { token: old })
    if (kind === 'newer') { host.seq++; host.urls = [lan] }
    if (kind === 'limited') { self.role = 'limited'; self.scope = home; self.roleSeq++ }
    if (kind === 'retired') { tree.hosts = []; tree.retiredHosts = [peer] }
    sync()
    const before = structuredClone(state)
    assert.equal(replacePeerRoutes(state, snapshot, peer, old), false)
    assert.equal(sync(snapshot), false)
    assert.equal(saved.token, old)
    assert.deepEqual(state, before)
  }
})

test('an encrypted pairing remains pinned and cannot authorize an unpinned relay or resurrect an excluded LAN IP', () => {
  const { state, host, add, sync } = fixture()
  const original = add(relay, '安全组', { cacheRelayOrigin: relay, cacheRelayPin: 'a'.repeat(64),
    pairing: { id: peer, source: 'relay', excluded: ['172.20.0.1'] } })
  const before = structuredClone(original)
  host.urls.push('https://other.example.test')
  sync()
  assert.deepEqual(state.servers.map(s => s.url), [relay, lan])
  assert.deepEqual(state.servers[0], before)
  assert.equal(state.servers[1].group, '安全组')
  assert.equal(state.servers[1].cacheRelayPin, undefined)
  assert.equal(state.servers[1].treeEncrypted, true)
  assert.equal(sync(), false)
})

test('an active host can fold prior auto imports but cannot supply the missing token for a new address', () => {
  const { state, tree, host, legacy, add, sync } = fixture()
  legacy()
  add(lan)
  state.server = lan
  state.token = token
  tree.host = peer
  delete host.token
  host.urls = [lan, 'http://192.168.1.99']
  assert.equal(sync(), true)
  assert.deepEqual(state.servers.map(s => s.url), [lan])
  assert.deepEqual(state.groups, ['默认'])
  assert.equal(sync(), false)
})

test('auto import deduplicates exact generated copies and keeps selected ids on manual and discovered groups', () => {
  const { state, sync, host, legacy, add } = fixture()
  const first = legacy(lan), pinned = add(lan)
  legacy(virtual)
  legacy(virtual)
  state.autoSelect['默认'] = false
  assert.ok(sync())
  assert.equal(state.servers.includes(first), false)
  assert.equal(state.servers.includes(pinned), true)
  assert.equal(state.groupActive['默认'], pinned.id)
  assert.deepEqual(state.groups, ['默认'])
  assert.deepEqual(state.servers.map(s => s.url), [lan, virtual])
  assert.equal(sync(), false)
  const separate = fixture()
  separate.host.auto = false
  assert.equal(separate.sync(), true)
  assert.equal(separate.sync(), false)
  assert.equal(separate.state.autoSelect[host.name], false)
  separate.host.urls = [relay]
  separate.host.encrypted = true
  separate.host.seq++
  assert.equal(separate.sync(), true)
  assert.deepEqual(separate.state.groups, ['默认'])
})

test('an offline upgrade never guesses which old token is eligible or replaces a manual route', () => {
  const { state, sync, tree, host, add } = fixture()
  tree.upgradedHost = peer
  const other = 'dt1_' + device + '.' + 'k'.repeat(43)
  add(lan, 'A', { token: old })
  add(virtual, 'B', { token: other })
  const before = structuredClone(state.servers)
  sync()
  assert.deepEqual(state.servers, before)
  assert.equal(replacePeerRoutes(state, tree, peer, old), true)
  assert.equal(state.servers[0].token, token)
  assert.equal(state.servers[1].token, other)
  assert.equal(sync(), false)
  const manual = 'http://192.168.1.15:8787'
  host.urls.push(manual)
  host.seq++
  const item = add(manual, 'A', { token: old, pairing: { id: peer, source: 'manual' } })
  sync()
  assert.equal(item.token, old)
  assert.equal(replacePeerRoutes(state, tree, peer, old), false)
})

test('repeat legacy imports collapse only generated groups, never a manual namesake', () => {
  const { state, host, add, legacy, sync } = fixture()
  const custom = add('http://10.1.0.2', host.name, { pairing: { id: home }, token: old })
  const primary = add(lan)
  legacy(virtual, host.name + ' (2)')
  legacy(virtual, host.name + ' (3)')
  legacy('http://10.1.0.9', host.name + ' (10)')
  const saved = structuredClone([custom, primary])
  assert.ok(sync())
  assert.deepEqual(state.groups, ['默认', host.name])
  assert.deepEqual(state.servers.slice(0, 2), saved)
  assert.deepEqual(state.servers.slice(2).map(s => [s.group, s.url]), [['默认', virtual]])
  assert.equal(sync(), false)
})

test('a signed route learned by address discovery participates in pruning and revocation', () => {
  for (const cause of ['refresh', 'scope', 'retirement']) {
    const { state, host, self, tree, sync } = fixture()
    host.urls = [lan]
    sync()
    const first = state.servers[0]
    const learned = { ...first, id: 'child', url: virtual, pairing: { ...first.pairing, source: 'auto' } }
    state.servers.push(learned)
    if (cause === 'scope') { self.role = 'limited'; self.scope = home; self.roleSeq++ }
    if (cause === 'retirement') { tree.retiredHosts = [peer]; tree.hosts = [] }
    host.seq++
    assert.ok(sync())
    assert.deepEqual(state.servers, cause === 'refresh' ? [first] : [])
    assert.deepEqual(state.groups, cause === 'refresh' ? ['默认', host.name] : ['默认'])
  }
})

test('host labels use the same stored host and role versions as signed routes', () => {
  const { state, host, self, tree, sync } = fixture()
  const valid = () => canApplyHost(state, tree, host)
  const original = structuredClone(tree)
  delete self.roleSeq
  delete host.seq
  assert.equal(valid(), true)
  sync()
  assert.equal(valid(), true)
  self.roleSeq = 4
  host.seq = 6
  sync()
  assert.equal(valid(), true)
  assert.equal(canApplyHost(state, original, original.hosts[0]), false)
  delete host.seq
  assert.equal(valid(), false)
  host.seq = 6
  delete self.roleSeq
  assert.equal(valid(), false)
  self.roleSeq = 5
  self.role = 'limited'
  self.scope = home
  sync()
  assert.equal(valid(), false)
  self.role = 'manager'
  assert.equal(valid(), false)
  self.roleSeq++
  self.role = 'limited'
  self.scope = tree.host = peer
  assert.equal(valid(), true)
  self.roleSuspended = true
  assert.equal(valid(), false)
  self.roleSuspended = false
  self.role = 'manager'
  tree.host = home
  tree.retiredHosts = [peer]
  assert.equal(valid(), false)
  sync()
  delete tree.retiredHosts
  assert.equal(canApplyHost(JSON.parse(JSON.stringify(state)), tree, host), false)
})

test('retiring one host cannot reallocate an active URL in the same snapshot', () => {
  const { state, tree, host, sync } = fixture()
  sync()
  state.activeGroup = host.name
  state.server = lan
  state.token = token
  tree.retiredHosts = [peer]
  tree.hosts = [{ ...host, id: '3'.repeat(32), token: old, urls: [lan] }]
  assert.ok(sync())
  assert.deepEqual(state.servers, [])
  assert.equal(state.activeGroup, '默认')
  assert.equal(Object.hasOwn(state.groupActive, host.name), false)
  assert.equal(sync(), false)
})

test('a token-free view of the current computer still protects its name against older revisions', () => {
  for (const role of ['manager', 'limited']) {
    const { state, host, self, tree, sync } = fixture()
    self.role = role
    self.scope = tree.host = peer
    delete host.token
    const previous = structuredClone(tree)
    host.seq++
    assert.ok(sync())
    assert.equal(canApplyHost(state, previous, previous.hosts[0]), false)
    assert.equal(canApplyHost(state, tree, host), true)
    assert.equal(sync(), false)
    assert.deepEqual(state.servers, [])
  }
})

test('manual origins with default ports or trailing slashes are still reserved', () => {
  const { add, state, host, sync } = fixture()
  host.urls = [lan, relay]
  add(lan + '/', 'A', { token: old })
  add(relay + ':443/', 'A', { token: old })
  const before = structuredClone(state.servers)
  sync()
  assert.deepEqual(state.servers, before)
  assert.equal(sync(), false)
})

test('requiring encryption removes active managed relays and marks unpinned manual entries without borrowing a pin', () => {
  const { add, state, host, sync } = fixture()
  host.urls = [lan, relay]
  sync()
  const automatic = state.servers.find(s => s.url === relay)
  const manual = add('https://saved.example.test', '手工', { ...automatic, id: 'manual',
    url: 'https://saved.example.test', group: '手工', treeManual: true })
  const pinned = add('https://secure.example.test', '安全组', { ...automatic, id: 'secure',
    url: 'https://secure.example.test', group: '安全组', cacheRelayPin: 'a'.repeat(64) })
  const scanned = add('https://scanned.example.test', '独立', { pairing: { id: peer, source: 'relay' } })
  const before = structuredClone([pinned, scanned])
  state.server = relay
  state.token = token
  host.encrypted = true
  host.seq++
  assert.ok(sync())
  assert.equal(state.servers.includes(automatic), false)
  assert.equal(state.servers.includes(manual), true)
  assert.equal(manual.treeEncrypted, true)
  assert.equal(manual.cacheRelayPin, undefined)
  assert.deepEqual([pinned, scanned], before)
  assert.equal(sync(), false)
})

test('an active old duplicate of a manually selected address is not silently rebound across groups', () => {
  const { add, state, legacy, host, sync } = fixture()
  const automatic = legacy()
  const primary = add(lan, '手工')
  add(virtual, '手工')
  state.autoSelect['手工'] = false
  state.activeGroup = host.name
  state.server = virtual
  state.token = token
  sync()
  assert.ok(state.servers.includes(automatic))
  assert.equal(state.activeGroup, host.name)
  assert.equal(state.groupActive['手工'], primary.id)
  state.activeGroup = '手工'
  state.server = lan
  sync()
  assert.equal(state.servers.includes(automatic), false)
  assert.deepEqual(state.groups, ['默认', '手工'])
})

test('sync never selects a newly learned adapter for an existing group with no explicit selection', () => {
  for (const automatic of [false, true]) {
    const { add, state, sync } = fixture()
    add(lan)
    state.autoSelect['默认'] = automatic
    state.groupActive['默认'] = ''
    state.server = lan
    state.token = token
    assert.ok(sync())
    assert.equal(state.groupActive['默认'], '')
    assert.equal(state.server, lan)
    assert.equal(sync(), false)
  }
})
