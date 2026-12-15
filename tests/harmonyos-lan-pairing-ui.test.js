'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const page = fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets/pages/Index.ets'), 'utf8')
const diagnostics = fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Diagnostics.ets'), 'utf8')
  .replace(/\bexport /g, '')
const methods = page.slice(page.indexOf('  private applyLanDiscovery('), page.indexOf('  private async confirmRelayPairing('))
const create = Function('LanPairing', 'LanPairingError', 'parsePairingLink',
  stripTypeScriptTypes(diagnostics) + '\nreturn ' + stripTypeScriptTypes('class LanPairingPage { ' + methods + ' }'))

const desk = { id: 'desk', instanceId: '4'.repeat(32), name: 'Desk', server: 'http://192.168.0.2:8787' }
const laptop = { id: 'laptop', instanceId: 'a'.repeat(32), name: 'Laptop', server: 'http://192.168.0.3:8787' }
const code = '1234-5678-ABCD-EF00-ABCD'
const credential = host => ({ addresses: [host.server], token: 'fixture-device-token' })

function fixture({ connectSucceeds = true } = {}) {
  class LanPairingError extends Error {}
  const requests = []
  const connections = []
  class LanPairing {
    pair(host, value) {
      const attempt = Promise.withResolvers()
      requests.push({ ...attempt, host, value, transport: this })
      return attempt.promise
    }
    cancel() { this.cancelled = true }
  }
  const Page = create(LanPairing, LanPairingError, link => ({ addresses: [link], token: 'fixture-link-token' }))
  const ui = new Page()
  const idle = { phase: 'idle', error: '', hosts: [] }
  Object.assign(ui, {
    address: 'http://other.invalid',
    token: 'manual-token',
    errorText: '',
    visible: true,
    pairingRevision: 0,
    lanView: idle,
    lanCode: '',
    lanDiscovery: {
      start() { ui.applyLanDiscovery({ phase: 'done', error: '', hosts: [desk, laptop] }) },
      stop() { ui.applyLanDiscovery(idle) },
    },
    closeVoice() {},
    profileFor(pairing, replaceAddresses) {
      assert.equal(replaceAddresses, true)
      return pairing
    },
    async connectHost(host, address) {
      connections.push({ host, address })
      ui.connected = connectSucceeds
    },
    cancelRelayPairing() { this.relayReview = undefined },
  })
  return { ui, requests, connections, LanPairingError }
}

test('HarmonyOS verifies the chosen LAN host and only connects following address review', async () => {
  const { ui, requests, connections } = fixture()
  ui.startLanSearch()
  ui.pickLanHost('unknown')
  assert.equal(ui.lanHost, undefined)
  ui.pickLanHost(desk.id)
  assert.equal(ui.lanHost, desk)
  assert.equal(ui.lanVisible, false)
  assert.equal(ui.address, 'http://other.invalid')
  ui.lanCode = code
  const verify = ui.pairLanHost()
  assert.equal(ui.lanCode, '')
  assert.equal(ui.lanPairingBusy, true)
  assert.equal(requests[0].host, desk)
  assert.equal(requests[0].value, code)
  await ui.pairLanHost()
  assert.equal(requests.length, 1)
  assert.equal(ui.pairing, undefined)

  requests[0].resolve(credential(desk))
  await verify
  assert.equal(ui.lanHost, undefined)
  assert.equal(ui.lanReviewHost, desk)
  assert.deepEqual(ui.pairing, credential(desk))
  assert.equal(ui.token, 'manual-token')
  assert.deepEqual(connections, [])
  await ui.confirmPairing()
  assert.deepEqual(connections, [{ host: credential(desk), address: desk.server }])
  assert.equal(ui.lanReviewHost, undefined)
  assert.equal(ui.pairing, undefined)
})

test('HarmonyOS ignores earlier LAN requests after search, pairing link or cancellation', async () => {
  const { ui, requests } = fixture()
  ui.startLanSearch()
  ui.pickLanHost(desk.id)
  ui.lanCode = code
  const first = ui.pairLanHost()
  ui.startLanSearch()
  assert.equal(requests[0].transport.cancelled, true)
  ui.pickLanHost(laptop.id)
  ui.lanCode = code
  const second = ui.pairLanHost()
  requests[0].resolve(credential(desk))
  await first
  assert.equal(ui.lanPairingBusy, true)
  assert.equal(ui.lanHost, laptop)
  assert.equal(ui.pairing, undefined)

  ui.reviewPairing('http://fixture.invalid')
  assert.equal(requests[1].transport.cancelled, true)
  requests[1].reject(new Error('obsolete response'))
  await second
  assert.equal(ui.lanPairingError, '')
  assert.equal(ui.lanReviewHost, undefined)
  assert.deepEqual(ui.pairing.addresses, ['http://fixture.invalid'])
})

test('HarmonyOS shows controlled LAN errors and keeps manual address entry available', async () => {
  const { ui, requests, LanPairingError } = fixture()
  ui.startLanSearch()
  ui.pickLanHost(desk.id)
  for (const [failure, expected] of [
    [new LanPairingError('配对已过期或关闭'), /已过期/],
    [new Error('server echo with fixture-device-token'), /检查网络/],
  ]) {
    ui.lanCode = code
    const action = ui.pairLanHost()
    requests.at(-1).reject(failure)
    await action
    assert.match(ui.lanPairingError, expected)
    assert.doesNotMatch(ui.lanPairingError, /fixture-device-token/)
    assert.equal(ui.lanCode, '')
    assert.equal(ui.lanHost, desk)
  }
  ui.fillLanAddress()
  assert.equal(ui.address, desk.server)
  assert.equal(ui.token, '')
  assert.equal(ui.lanPairingError, '')
  assert.equal(ui.lanHost, undefined)
  assert.equal(ui.pairing, undefined)
})

test('HarmonyOS retains the verified LAN review on connection failure until dismissal', async () => {
  const { ui, requests, connections } = fixture({ connectSucceeds: false })
  ui.startLanSearch()
  ui.pickLanHost(desk.id)
  ui.lanCode = code
  const verify = ui.pairLanHost()
  requests[0].resolve(credential(desk))
  await verify
  await ui.confirmPairing()
  assert.equal(connections.length, 1)
  assert.deepEqual(ui.pairing, credential(desk))
  ui.cancelPairing()
  assert.equal(ui.pairing, undefined)
  assert.equal(ui.lanReviewHost, undefined)
})
