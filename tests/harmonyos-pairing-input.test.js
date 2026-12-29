'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const page = fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets/pages/Index.ets'), 'utf8')
const diagnostics = fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Diagnostics.ets'), 'utf8')
  .replace(/\bexport /g, '')
const methods = page.slice(page.indexOf('  private reviewPairing('), page.indexOf('  private async confirmRelayPairing('))
const create = Function('scanBarcode', 'scanCore', 'parsePairingLink', 'picker', 'readRelayPairingFile',
  stripTypeScriptTypes(diagnostics) + '\nreturn ' + stripTypeScriptTypes('class PairingPage { ' + methods + ' }'))

function fixture() {
  const scan = Promise.withResolvers()
  const filePicker = Promise.withResolvers()
  const relay = Promise.withResolvers()
  let scanCount = 0
  let relayCount = 0
  const Page = create({
    startScanForResult(_context, options) {
      scanCount++
      assert.deepEqual(options, { scanTypes: ['qr'], enableAlbum: true, enableMultiMode: false })
      return scan.promise
    },
  }, { ScanType: { QR_CODE: 'qr' } }, input => {
    if (input === 'invalid') throw new Error('invalid')
    return { addresses: [input] }
  }, { DocumentSelectOptions: class {}, DocumentViewPicker: class {
    select() { return filePicker.promise }
  } }, () => { relayCount++; return relay.promise })
  const ui = new Page()
  Object.assign(ui, { pairingRevision: 0, scanning: false, selectingRelay: false, connecting: false, readingHosts: false,
    connected: false, getUIContext: () => ({ getHostContext: () => ({}) }),
    closeVoice() {}, cancelRelayPairing() { this.relayReview = undefined },
    stopLanSearch() { this.lanVisible = false; this.lanNotice = '' } })
  return { ui, scan, filePicker, relay, get scanCount() { return scanCount }, get relayCount() { return relayCount } }
}

test('HarmonyOS accepts the current QR result and prevents concurrent scanner and file picker requests', async () => {
  const { ui, scan } = fixture()
  const pending = ui.scanPairing()
  assert.equal(ui.scanning, true)
  assert.equal(ui.canImportPairing(), false)
  await ui.chooseRelayPairing()
  assert.equal(ui.selectingRelay, false)
  scan.resolve({ originalValue: 'current-scan' })
  await pending
  assert.deepEqual(ui.pairing, { addresses: ['current-scan'] })
  assert.equal(ui.scanning, false)
})

test('HarmonyOS keeps the newer pairing review when a prior scanner resolves or fails afterward', async () => {
  for (const rejected of [false, true]) {
    const { ui, scan } = fixture()
    const pending = ui.scanPairing()
    ui.reviewPairing('new-link')
    if (rejected) scan.reject({ code: 1000500001 })
    else scan.resolve({ originalValue: 'obsolete' })
    await pending
    assert.deepEqual(ui.pairing, { addresses: ['new-link'] })
    assert.equal(ui.errorText, '')
    assert.equal(ui.scanning, false)
  }
})

test('HarmonyOS cancellation and current scanner errors leave the appropriate pairing controls', async () => {
  for (const cancelled of [true, false]) {
    const { ui, scan } = fixture()
    const pending = ui.scanPairing()
    scan.reject({ code: cancelled ? 1000500002 : 1000500001 })
    await pending
    assert.equal(ui.scanning, false)
    assert.equal(ui.canImportPairing(), true)
    if (cancelled) assert.equal(ui.errorText, '')
    else {
      assert.equal(ui.showPairingInput, true)
      assert.match(ui.errorText, /请使用配对链接/)
    }
  }
})

test('HarmonyOS ignores a late encrypted pairing file and keeps the latest link after it is cancelled', async () => {
  const env = fixture()
  const { ui, filePicker, relay } = env
  const pending = ui.chooseRelayPairing()
  await ui.scanPairing()
  assert.equal(env.scanCount, 0)
  filePicker.resolve(['file://fixture'])
  await Promise.resolve()
  assert.equal(env.relayCount, 1)
  ui.reviewPairing('new-link')
  ui.cancelPairing()
  relay.resolve({ origin: 'https://fixture.invalid' })
  await pending
  assert.equal(ui.relayReview, undefined)
  assert.equal(ui.pairing, undefined)
  assert.equal(ui.canImportPairing(), true)
})

function removalFixture({ offline = false, alias = false } = {}) {
  const steps = []
  class Gateway {
    constructor(connection) { steps.push(['gateway', connection.address]) }
    async check() {
      steps.push('check')
      if (offline) throw new Error('fixture offline')
    }
    async harmonyPush(method = 'GET') {
      steps.push(method)
      return { configured: true, expiresAt: method === 'GET' ? Date.now() + 10000 : 0 }
    }
    close() { steps.push('close') }
  }
  const start = page.indexOf('  private async removeHost(')
  const cleanup = page.indexOf('  private async revokeSavedHostPush(')
  const code = page.slice(cleanup >= 0 ? cleanup : start, page.indexOf('  private receivePairing(', start))
  const create = Function('Gateway', 'http', 'connectionOrigin', 'sameGrant',
    'return ' + stripTypeScriptTypes('class RemovalPage { ' + code + ' }'))
  const Page = create(Gateway, { RequestMethod: { DELETE: 'DELETE' } }, address => new URL(address).origin,
    (left, right) => !!left.computerId && left.computerId === right.computerId && left.token === right.token)
  const view = new Page()
  const host = { id: 'saved', addresses: ['http://fixture.test', 'https://fixture.test'], token: 'fixture-credential',
    lastAddress: 'http://fixture.test' }
  Object.assign(view, {
    hostFilters: new Map(), catalogOffsets: new Map(), hostWrites: Promise.resolve(),
    profiles: alias ? [host, { ...host, id: 'alias' }] : [host],
    relayOrigins: new Set(), activeHostId: '', connecting: false,
    store: {
      async save(value) { steps.push(['save', value.profiles.map(row => row.id)]) },
      async saveForkReceipts() {}, async saveContinuationReceipts() {}, async savePluginTicket() {},
      async saveOperationReceipts() {}, async savePendingNoticeCheckpoint() {}, async saveScheduleReference() {},
      async saveReviews(id, rows) { assert.equal(id, 'saved'); assert.deepEqual(rows, []) },
      async saveChatOptions(id, value) { assert.equal(id, 'saved'); assert.equal(value, undefined) },
      async saveHandoffDismissal() {},
    },
    forkSave: Promise.resolve(), getUIContext: () => ({ getHostContext: () => undefined }),
  })
  return { view, steps }
}

test('HarmonyOS forgets the saved host and unregisters its offline push through the secure address', async () => {
  const { view, steps } = removalFixture()
  await view.removeHost('saved')
  assert.deepEqual(view.profiles, [])
  assert.deepEqual(steps, [['save', []], ['gateway', 'https://fixture.test'], 'check', 'GET', 'DELETE', 'close'])
  assert.equal(view.errorText, '')
})

test('HarmonyOS can forget an offline host and reports an unconfirmed push removal', async () => {
  const { view, steps } = removalFixture({ offline: true })
  await view.removeHost('saved')
  assert.deepEqual(view.profiles, [])
  assert.deepEqual(steps, [['save', []], ['gateway', 'https://fixture.test'], 'check', 'close'])
  assert.match(view.errorText, /未确认撤销离线推送/)
})

test('HarmonyOS keeps the push registration used by another saved entry for the same host', async () => {
  const { view, steps } = removalFixture({ alias: true })
  await view.removeHost('saved')
  assert.deepEqual(view.profiles.map(row => row.id), ['alias'])
  assert.deepEqual(steps, [['save', ['alias']]])
  assert.equal(view.errorText, '')
})
