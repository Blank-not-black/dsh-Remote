'use strict'
// Regression for the fs-path alias fixture teardown: a child that has already
// emitted `exit` via a signal keeps exitCode === null, so cleanup that only
// checks exitCode waits forever for a second exit event. These fake children
// make that state deterministic without touching any real service.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { terminateChild } = require('./fixtures/child-lifecycle.cjs')

function fakeChild({ pid = 1234, exitCode = null, signalCode = null, onKill } = {}) {
  const child = new EventEmitter()
  child.pid = pid
  child.exitCode = exitCode
  child.signalCode = signalCode
  child.stdout = null
  child.stderr = null
  child.killCalls = []
  child.kill = signal => {
    child.killCalls.push(signal)
    return onKill ? onKill(child, signal) : false
  }
  return child
}

function assertNoChildListeners(child) {
  for (const event of ['exit', 'close', 'error']) {
    assert.equal(child.listenerCount(event), 0, `${event} listener must be cleaned up`)
  }
}

test('an already signalled child is not waited on for another exit', { timeout: 5000 }, async () => {
  const child = fakeChild({ signalCode: 'SIGKILL' })
  await terminateChild(child)
  assert.deepEqual(child.killCalls, [], 'an already exited child must not be signalled again')
  assertNoChildListeners(child)
})

test('a normally exited child is not signalled again', { timeout: 5000 }, async () => {
  const child = fakeChild({ exitCode: 0 })
  await terminateChild(child)
  assert.deepEqual(child.killCalls, [])
  assertNoChildListeners(child)
})

test('a child that does not report exit is escalated to SIGKILL', { timeout: 5000 }, async () => {
  const child = fakeChild({
    onKill(child, signal) {
      if (signal !== 'SIGKILL') return false
      setImmediate(() => {
        child.signalCode = 'SIGKILL'
        child.emit('exit', 'SIGKILL')
        child.emit('close', 'SIGKILL')
      })
      return true
    },
  })
  await terminateChild(child, 50)
  assert.deepEqual(child.killCalls, ['SIGTERM', 'SIGKILL'])
  assert.equal(child.signalCode, 'SIGKILL')
  assertNoChildListeners(child)
})

test('an error from a still-running child does not suppress SIGKILL', { timeout: 5000 }, async () => {
  const errors = []
  const child = fakeChild({
    onKill(child, signal) {
      if (signal === 'SIGTERM') {
        setImmediate(() => child.emit('error', new Error('injected kill error')))
        return true
      }
      setImmediate(() => {
        child.signalCode = 'SIGKILL'
        child.emit('exit', 'SIGKILL')
        child.emit('close', 'SIGKILL')
      })
      return true
    },
  })
  child.once('error', error => errors.push(error))
  await terminateChild(child, 50)
  assert.deepEqual(child.killCalls, ['SIGTERM', 'SIGKILL'], 'an error event must not be treated as exit')
  assert.equal(errors.length, 1, 'the injected error should still reach a listener')
  assert.equal(child.signalCode, 'SIGKILL')
  assertNoChildListeners(child)
})

test('a spawn failure without a pid is torn down without a kill or exit wait', { timeout: 5000 }, async () => {
  const child = fakeChild({ pid: null })
  await terminateChild(child, 50)
  assert.deepEqual(child.killCalls, [])
  assertNoChildListeners(child)
})
