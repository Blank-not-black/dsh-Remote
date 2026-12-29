'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { stripTypeScriptTypes } = require('node:module')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const source = file => readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets', file + '.ets'), 'utf8')
  .replaceAll('\r\n', '\n')
const index = source('pages/Index'), page = source('components/DeviceHubPage')
function section(file, from, to) {
  const begin = file.indexOf(from), end = file.indexOf(to, begin)
  assert.ok(begin >= 0 && end > begin, from)
  return file.slice(begin, end)
}

// Exercise real ArkTS reducers, page handlers and the serialized save queue.
// Only the device storage, SDK and account request are replaced.
const code = [
  source('services/DeviceHub'), source('services/DeviceRoutes'),
  'class Home {',
  section(index, '  private computerList():', '  private openCloudRelay()'),
  section(index, '  private saveHosts()', '  private pinAddress('),
  section(index, '  private brandSubtitle()', '\n  }') + '\n  }',
  section(index, '  private async removeHost(', '\n  }') + '\n  }',
  '}',
  'class Hub {', section(page, '  private async manage(', '  private summary('), '}',
].join('\n').replace(/^import .+$/gm, '').replace(/\bexport /g, '')
const { Home, Hub, computers, computerName, importRoutes, savedComputerAliases } = Function('accessRequest',
  stripTypeScriptTypes(code) + '\nreturn { Home, Hub, computers, computerName, importRoutes, savedComputerAliases }')(
  async (_source, _command, _exchange, accept) => { accept({}, {}); return {} })

const id = n => n.toString(16).padStart(32, '0')
const device = id(90), account = id(80)
const host = n => ({ id: 'profile-' + n, computerId: id(n), token: 'dt1_' + device + '.' + String(n).repeat(43),
  addresses: ['http://192.168.1.' + n] })
const a = host(1), b = host(2)
const relay = { ...a, id: 'relay', relayPairing: 'fixture', addresses: ['https://relay.invalid'] }
const other = { ...a, id: 'another-grant', token: 'legacy', note: 'Private note' }

function fixture(profiles = [a, b, relay, other]) {
  const saves = []
  const store = { save: async state => saves.push(structuredClone(state)) }
  return Object.assign(new Home(), {
    profiles, connected: true, connecting: false, activeHostId: a.id, computerAliases: [], showDeviceHub: true,
    gateway: {}, hostWrites: Promise.resolve(), relayOrigins: new Set(relay.addresses), routeStates: [],
    saves, store, revokeSavedHostPush: async () => true, forgetProfileData: async () => {}
  })
}

test('explicit names follow computer ID across LAN, relay and grant switches without copying a private note', async () => {
  const view = fixture()
  const original = structuredClone(view.profiles)
  const rename = (id, value) => view.renameComputer(view.gateway, view.computerList().find(pc => pc.id === id), value)
  await rename(a.computerId, '  书房\u202e ')
  await rename(b.computerId, '书房')
  assert.deepEqual(view.computerList().map(pc => pc.name), ['书房', '书房 (2)'])
  assert.deepEqual(view.profiles, original)
  assert.deepEqual(view.saves.at(-1).computerAliases, [{ id: a.computerId, name: '书房' }, { id: b.computerId, name: '书房' }])
  view.activeHostId = b.id
  assert.equal(view.brandSubtitle(), '书房 (2)')
  assert.equal(view.computerNames().get(b.computerId), '书房 (2)')
  view.activeHostId = relay.id
  assert.equal(view.brandSubtitle(), '书房')
  assert.equal(view.computerList()[0].selected.id, relay.id)
  view.activeHostId = other.id
  assert.equal(view.brandSubtitle(), '书房')
  assert.equal(view.computerList()[0].selected.token, other.token)
  await rename(a.computerId, '')
  assert.equal(view.brandSubtitle(), 'Private note')
  view.activeHostId = a.id
  assert.ok(!view.brandSubtitle().includes('Private'))
  assert.equal(view.computerList().find(pc => pc.id === b.computerId).name, '书房')
})

test('a signed automatic host name fills a blank pairing, stays behind local names and never changes a different token', () => {
  const tree = { account, device, host: a.computerId, hosts: [
    { id: a.computerId, name: 'Desktop', autoName: true },
    { id: b.computerId, token: b.token, name: 'Desktop', autoName: true, urls: b.addresses }
  ] }
  const view = { device, devices: [{ id: device, role: 'manager' }] }
  const update = profiles => importRoutes(profiles, a.id, tree, view, new Set(relay.addresses), () => 'auto')
  const next = update([a, relay, other])
  assert.equal(next.length, 4)
  assert.equal(next[0].computerName, 'Desktop')
  assert.equal(next[1].computerName, 'Desktop')
  assert.equal(next[2], other)
  assert.deepEqual(computers(next, a.id).map(pc => pc.name), ['Desktop', 'Desktop (2)'])
  assert.equal(update(next), next)
  const aliases = savedComputerAliases(next, [{ id: b.computerId, name: '书房' }])
  tree.hosts[1].name = 'Synced'
  const changed = update(next)
  assert.equal(computers(changed, a.id, aliases)[1].name, '书房')
  assert.equal(computers(changed, a.id)[1].name, 'Synced')
  assert.deepEqual(changed[3].addresses, b.addresses)
  assert.equal(changed[3].token, b.token)
})

test('name editor handles Unicode limits, stale grants and storage failure without mutating credentials', async () => {
  const view = fixture(), pc = view.computerList()[0]
  const panel = Object.assign(new Hub(), { mounted: true, gateway: view.gateway, shown: view.computerList(),
    editingProfile: pc.selected.id, onRename: view.renameComputer.bind(view) })
  for (const value of ['\u200b\u202e', '🙂'.repeat(27)]) {
    panel.aliasDraft = value
    await panel.saveAlias(pc)
    assert.ok(panel.aliasError)
    assert.equal(view.saves.length, 0)
  }
  panel.aliasDraft = '🙂'.repeat(26)
  await panel.saveAlias(pc)
  assert.equal(panel.editingProfile, '')
  assert.equal(panel.shown[0].name, panel.shown[0].alias)
  assert.equal(view.brandSubtitle(), '🙂'.repeat(26))
  assert.equal(computerName('🙂'.repeat(49)), '🙂'.repeat(48))
  assert.deepEqual(savedComputerAliases(view.profiles, [
    { id: id(9), name: 'Missing' }, { id: a.computerId, name: '\u200b' },
    { id: a.computerId, name: 'Name' }, { id: a.computerId, name: 'Duplicate' }]), [{ id: a.computerId, name: 'Name' }])
  view.store.save = async () => { throw Error('storage failure') }
  await assert.rejects(view.renameComputer(view.gateway, pc, 'New'), /SAVE_COMPUTER_NAME/)
  assert.equal(view.brandSubtitle(), '🙂'.repeat(26))
  view.activeHostId = other.id
  await assert.rejects(view.renameComputer(view.gateway, pc, 'Stale'), /INVALID_COMPUTER_NAME/)
  await assert.rejects(view.renameComputer({}, pc, 'Stale'), /INVALID_COMPUTER_NAME/)
  assert.equal(view.saves.length, 1)
})

test('forgetting one path retains its local name until the last route for that computer is removed', async () => {
  const view = fixture([a, b, relay])
  await view.renameComputer(view.gateway, view.computerList()[0], 'Work')
  await view.removeHost(a.id)
  assert.equal(view.saves.at(-1).computerAliases[0].name, 'Work')
  assert.equal(view.computerNames().get(a.computerId), 'Work')
  await view.removeHost(relay.id)
  assert.deepEqual(view.saves.at(-1).computerAliases, [])
  assert.deepEqual(view.computerAliases, [])
})

test('a replaced credential cannot retain the old session preview or the open rename draft', async () => {
  const next = computers([{ ...a, token: 'replaced' }], a.id)
  const fetched = []
  const panel = Object.assign(new Hub(), { mounted: true, foreground: true, gateway: {}, shown: computers([a], a.id),
    editingProfile: a.id, aliasDraft: 'Uncommitted', onRoutes: () => next,
    previews: [{ id: a.computerId, rows: [{ title: 'Private' }] }], worker: async rows => { fetched.push(...rows) } })
  await panel.manage({ action: 'sync' }, true)
  assert.deepEqual(panel.previews, [])
  assert.equal(panel.editingProfile, '')
  assert.equal(panel.aliasDraft, '')
  assert.deepEqual(fetched, next)
})
