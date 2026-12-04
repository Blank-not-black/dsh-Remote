'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services')
const legacy = fs.readFileSync(path.join(root, 'LegacyHosts.ets'), 'utf8')
const current = fs.readFileSync(path.join(root, 'ConnectionStore.ets'), 'utf8')
const notices = fs.readFileSync(path.join(root, 'RemoteNotices.ets'), 'utf8')
const pureLegacy = legacy.slice(legacy.indexOf('interface LegacyServer')).replace(/\bexport /g, '')
const prefsMethods = current.slice(current.indexOf('  async load()'), current.indexOf('  async loadHandoffDismissal('))
const connectionTypes = current.slice(current.indexOf('export interface Connection'), current.indexOf('export class ConnectionStore'))
  .replace(/\bexport /g, '')
const noticeMethods = notices.slice(notices.indexOf('  setEnabled('), notices.indexOf('  private cancelTask('))
const setup = Function('preferences', 'url', 'util', 'return ' + stripTypeScriptTypes('(function () {\n' +
  pureLegacy + '\n' + connectionTypes + '\nclass ConnectionStore {' + prefsMethods +
  '}\nclass Notices {' + noticeMethods + '}\nreturn { readLegacyHosts, normalizeConnectionAddress, ConnectionStore, Notices };\n})()'))

function environment(seed = {}) {
  const data = new Map(Object.entries(seed).map(([store, fields]) => [store, new Map(Object.entries(fields))]))
  const flushes = []
  let generated = 0
  const prefs = { async getPreferences(_context, name) {
    if (!data.has(name)) data.set(name, new Map())
    const db = data.get(name)
    return {
      async get(key, fallback) { return db.has(key) ? db.get(key) : fallback },
      async put(key, value) { db.set(key, value) },
      async delete(key) { db.delete(key) },
      async flush() { flushes.push(name) }
    }
  } }
  const result = setup(prefs, { URL: { parseURL: address => new URL(address) } },
    { generateRandomUUID: () => 'generated-' + (++generated) })
  return { ...result, data, flushes, store: new result.ConnectionStore() }
}

const hosts = [
  { id: 's-first', url: 'HTTP://Fixture.invalid:8787/', note: '桌面', group: '工作', token: 'fixture-token' },
  { id: 's-second', url: 'http://other.invalid:8787', note: '小主机', group: '家中', token: 'fixture-token' },
  { id: 's-empty', url: 'http://blank.invalid:8787/', note: '待补令牌', group: '家中', token: '' },
  { id: 's-invalid', url: 'http://user:key@wrong.invalid/', note: 'skip', token: 'fixture-token' }
]
const legacyData = { servers_v2: JSON.stringify(hosts), active_server_id: 's-second', peak_remind: '1',
  notify_enabled: '0', steer_sending_enabled: '1', busy_send_mode: 'steer' }

test('HarmonyOS imports each legacy endpoint and keeps active selection, tokenless rows and display metadata', () => {
  const { readLegacyHosts, normalizeConnectionAddress } = environment()
  const state = readLegacyHosts(legacyData.servers_v2, 's-second', normalizeConnectionAddress)
  assert.equal(state.activeId, 's-second')
  assert.deepEqual(state.profiles.map(row => [row.id, row.note, row.group, row.token]), [
    ['s-first', '桌面', '工作', 'fixture-token'],
    ['s-second', '小主机', '家中', 'fixture-token'],
    ['s-empty', '待补令牌', '家中', ''],
  ])
  assert.deepEqual(state.profiles[0].addresses, ['http://fixture.invalid:8787'])
  assert.deepEqual(state.profiles[1].addresses, ['http://other.invalid:8787'])
  assert.equal(state.profiles.every(row => row.relayPairing === undefined), true)
  assert.equal(readLegacyHosts(legacyData.servers_v2, '', normalizeConnectionAddress).activeId, '')
  const duplicate = readLegacyHosts(JSON.stringify([hosts[0], { ...hosts[1], id: hosts[0].id },
    { ...hosts[2], id: 'legacy-host-2' }]), hosts[0].id, normalizeConnectionAddress)
  assert.deepEqual(duplicate.profiles.map(row => row.id), ['s-first', 'legacy-host-2-1', 'legacy-host-2'])
  assert.equal(duplicate.activeId, 's-first')
})

test('HarmonyOS commits imported hosts before connecting and never resurrects deleted or disconnected legacy data', async () => {
  const env = environment({ dsh_remote: legacyData })
  const state = await env.store.load()
  assert.equal(state.profiles.length, 3)
  assert.equal(state.activeId, 's-second')
  assert.ok(env.data.get('remote_peak_reminders').get('s-second') > 0)
  assert.equal(env.data.get('remote_peak_reminders').size, 1)
  assert.ok(env.flushes.includes('remote_connection'))
  assert.deepEqual(JSON.parse(env.data.get('remote_connection').get('hosts')), JSON.parse(JSON.stringify(state)))
  await env.store.save({ profiles: [], activeId: '' })
  assert.deepEqual(await env.store.load(), { profiles: [], activeId: '' })
  assert.equal(env.data.get('dsh_remote').get('servers_v2'), legacyData.servers_v2)
  const emptyActive = environment({ dsh_remote: { ...legacyData, active_server_id: 's-empty' } })
  assert.equal((await emptyActive.store.load()).activeId, 's-empty')
  assert.equal(emptyActive.data.has('remote_peak_reminders'), false)
  const broken = environment({ dsh_remote: { servers_v2: '{invalid' } })
  await assert.rejects(broken.store.load())
  assert.equal(broken.data.get('remote_connection').has('hosts'), false)
})

test('HarmonyOS preserves existing rewrite connections and local preferences ahead of legacy settings', async () => {
  const modern = { profiles: [{ id: 'current', addresses: ['https://current.invalid'], token: 'fixture-modern',
    relayPairing: 'fixture-retained' }], activeId: 'current', relayOrigins: ['https://current.invalid'] }
  const env = environment({ dsh_remote: legacyData,
    remote_connection: { hosts: JSON.stringify(modern), send_preference: 'off', message_notices: true } })
  assert.deepEqual(await env.store.load(), modern)
  assert.equal(await env.store.loadMessageNotices(), true)
  assert.equal(await env.store.loadSendPreference(), 'off')
  assert.equal(env.data.has('remote_peak_reminders'), false)
  const former = environment({ dsh_remote: legacyData, remote_connection: {
    connection: JSON.stringify({ address: 'https://direct.invalid', token: 'fixture-modern', relayPairing: 'fixture-retained' }),
  } })
  const first = await former.store.load()
  assert.equal(first.profiles[0].relayPairing, 'fixture-retained')
  assert.deepEqual(await former.store.load(), JSON.parse(JSON.stringify(first)))
  const legacy = environment({ dsh_remote: legacyData })
  assert.equal(await legacy.store.loadMessageNotices(), false)
  assert.equal(await legacy.store.loadSendPreference(), 'steer')
  await legacy.store.saveMessageNotices(true)
  await legacy.store.saveSendPreference('queue')
  assert.equal(await legacy.store.loadMessageNotices(), true)
  assert.equal(await legacy.store.loadSendPreference(), 'queue')
})

test('HarmonyOS disables active message notices and suppresses live notices while the migrated setting is off', async () => {
  const { Notices } = environment()
  const notices = new Notices()
  const cleared = [], posts = []
  Object.assign(notices, { enabled: true, active: new Map(), tasks: new Map(),
    publishRequest(...args) { posts.push(args); return Promise.resolve(1) },
    cancel(identity) { cleared.push(identity) },
  })
  notices.active.set('old', Promise.resolve(1))
  notices.setEnabled(false)
  notices.update('host-a', [], [{ id: 'new' }], [{ id: 'new' }])
  await notices.postTask('host-a', { run: 1 })
  assert.deepEqual(cleared, ['old'])
  assert.equal(posts.length, 0)
})
