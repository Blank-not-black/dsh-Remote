'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const services = path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services')
const source = fs.readFileSync(path.join(services, 'PushReadiness.ets'), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/\bexport /g, '')
const create = Function('pushService', 'canIUse', 'Date', 'setTimeout', 'clearTimeout',
  'return ' + stripTypeScriptTypes(`(function () {
    ${source}
    return { PushReadinessCheck, pushReadinessText };
  })()`))

function fixture(getToken, supported = true) {
  let time = 100
  let calls = 0
  const timers = new Map()
  let nextTimer = 0
  const { PushReadinessCheck, pushReadinessText } = create({
    getToken() { calls++; return getToken() },
  }, () => supported, { now: () => time }, (callback, timeout) => {
    timers.set(++nextTimer, { callback, timeout })
    return nextTimer
  }, id => timers.delete(id))
  return { probe: new PushReadinessCheck(), label: pushReadinessText, timers,
    get calls() { return calls }, elapse(ms) { time += ms } }
}

test('HarmonyOS Push Kit diagnostics coalesce requests and return only a capability state', async () => {
  const token = Promise.withResolvers()
  const env = fixture(() => token.promise)
  const first = env.probe.check()
  assert.equal(env.probe.check(), first)
  assert.equal(env.calls, 1)
  assert.equal(env.timers.size, 1)
  token.resolve('private-fixture-device-token')
  assert.equal(await first, 'ready')
  assert.doesNotMatch(env.label('ready'), /private-fixture-device-token/)
  env.elapse(59000)
  assert.equal(await env.probe.check(), 'ready')
  assert.equal(env.calls, 1)
  env.elapse(1000)
  assert.equal(await env.probe.check(), 'ready')
  assert.equal(env.calls, 2)
  assert.equal(env.timers.size, 0)
})

test('HarmonyOS Push Kit diagnostics distinguish application identity and entitlement failures', async () => {
  const unavailable = fixture(() => Promise.reject(new Error('not called')), false)
  assert.equal(await unavailable.probe.check(), 'unsupported')
  assert.equal(unavailable.calls, 0)
  for (const [code, state] of [
    [1000900010, 'identity'], [1000900011, 'network'], [1000900012, 'activation'],
    [1000900013, 'region'], [1000900014, 'unsupported'], [401, 'unavailable'],
  ]) {
    const env = fixture(() => Promise.reject({ code, message: 'private diagnostics' }))
    const received = await env.probe.check()
    assert.equal(received, state)
    assert.doesNotMatch(env.label(received), /private diagnostics/)
    assert.equal(env.timers.size, 0)
  }
  const empty = fixture(() => Promise.resolve(' '))
  assert.equal(await empty.probe.check(), 'unavailable')
})

test('HarmonyOS Push Kit diagnostics time out and ignore a late device token', async () => {
  const token = Promise.withResolvers()
  const env = fixture(() => token.promise)
  const pending = env.probe.check()
  const [timer] = env.timers.values()
  assert.equal(timer.timeout, 8000)
  timer.callback()
  assert.equal(await pending, 'timeout')
  token.resolve('private-fixture-late-token')
  assert.equal(await env.probe.check(), 'timeout')
  assert.equal(env.calls, 1)
})
