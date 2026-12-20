'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
const network = require('../public/network.js')

test('an unscanned desktop QR never consumes a device slot, even after address proofs and redraw', async t => {
  const token = 'admin-pair-reservation-test'
  const stack = await createRealisticStack({ token })
  t.after(() => stack.stop())
  const headers = { authorization: 'Bearer ' + token, 'x-dsh-remote-client': 'admin', 'content-type': 'application/json' }
  const api = (path, body, auth = headers) => fetch(stack.base + '/admin/api/' + path, {
    method: body ? 'POST' : 'GET', headers: auth, body: body && JSON.stringify(body),
  })
  const state = async () => (await api('state')).json()
  const session = 'e'.repeat(32)
  assert.equal((await api('device-keys/reserve', { session })).status, 409)
  assert.equal((await api('device-keys/mode', { enabled: true })).status, 200)
  const first = await state()
  assert.equal(first.capabilities.pairingSession, 1)
  assert.equal((await api('device-keys/reserve', { session }, {})).status, 401)
  assert.equal((await api('device-keys/reserve', { session: 'bad' })).status, 400)
  const reserve = async body => (await (await api('device-keys/reserve', body)).json()).entry
  const pending = await reserve({ session })
  assert.ok(pending.remaining > 0 && pending.remaining <= 120000)
  const redraw = await reserve({ session, id: pending.id })
  assert.equal(redraw.token, pending.token)
  assert.ok(redraw.remaining <= pending.remaining)
  assert.ok(await network.pairingAddresses(stack.base, pending.token, first.pairingHostId))
  assert.deepEqual((await state()).deviceKeys.entries, first.deviceKeys.entries)
  const connect = key => fetch(stack.base + '/api/host.describe', { method: 'POST',
    headers: { ...headers, 'x-dsh-remote-client-id': 'app-test', 'x-dsh-remote-client': 'app', authorization: 'Bearer ' + key },
    body: JSON.stringify({ type: 'client-request', method: 'host.describe', rpcId: 'phone', payload: {}, deviceModel: 'Xiaomi 14', pairSession: session }) })
  assert.equal((await connect('wrong-token')).status, 401)
  assert.ok(!(await state()).devices.some(d => d.pairSession))
  await connect(pending.token)
  await connect(pending.token)
  const result = await state()
  assert.equal(result.deviceKeys.entries.length, first.deviceKeys.entries.length + 1)
  assert.equal(result.devices.find(d => d.pairSession === session).credentialId, pending.id)
  assert.equal(result.devices.find(d => d.pairSession === session).model, 'Xiaomi 14')
  assert.equal((await api('device-keys/reserve', { session, id: pending.id })).status, 409)
  const unused = await reserve({ session: 'c'.repeat(32) })
  await api('device-keys/mode', { enabled: false })
  await api('device-keys/mode', { enabled: true })
  assert.equal((await connect(unused.token)).status, 401)
  assert.equal((await api('device-keys/reserve', { session }, { ...headers, authorization: 'Bearer ' + pending.token })).status, 401)
})
