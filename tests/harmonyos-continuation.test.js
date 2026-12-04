'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')
const branches = read('services/TurnBranches.ets')
const validation = branches.slice(branches.indexOf('export function validBranchTarget'), branches.indexOf('export function readForkReceipts'))
const service = read('services/Continuation.ets').replace(/^import .*\r?\n/gm, '')
const { continuationProjection, mergeContinuation, turnFailure, readContinuationReceipts } =
  Function('return ' + stripTypeScriptTypes(`(function () {
    ${(validation + service).replace(/\bexport /g, '')}
    return { continuationProjection, mergeContinuation, turnFailure, readContinuationReceipts };
  })()`))()

test('HarmonyOS continuation consumes only current sequenced eligibility, including an explicit clear', () => {
  assert.deepEqual(continuationProjection(0, 0), { seq: 0, ending: 0 })
  assert.equal(continuationProjection(4, 5), undefined)
  assert.equal(continuationProjection(6, '6'), undefined)
  assert.equal(continuationProjection(6.5, 6), undefined)
  const snapshot = continuationProjection(10, 9)
  const clear = continuationProjection(10, null)
  assert.equal(mergeContinuation(snapshot, clear, true), clear)
  assert.equal(mergeContinuation(clear, snapshot), clear)
  assert.equal(mergeContinuation(clear, continuationProjection(9, 9), true), clear)
  assert.deepEqual(mergeContinuation(clear, continuationProjection(12, 12)), { seq: 12, ending: 12 })
})

test('HarmonyOS failure rows are tied to valid turn endings and display a bounded plain-text reason', () => {
  assert.equal(turnFailure('assistant/attempt', 4, { kind: 'error', error: 'temporary' }), undefined)
  assert.equal(turnFailure('turn/end', 5, { kind: 'completed' }), undefined)
  assert.equal(turnFailure('turn/end', -1, { kind: 'error' }), undefined)
  assert.deepEqual(turnFailure('turn/end', 5, { kind: 'error', error: { message: ' provider unavailable ',
    code: 'TIMEOUT', status: 504 } }), { seq: 5, message: 'provider unavailable', facts: 'TIMEOUT · HTTP 504' })
  assert.equal(turnFailure('turn/end', 5, { kind: 'error', error: 'a'.repeat(5000) }).message.length, 4000)
})

test('HarmonyOS restores one valid receipt per conversation and preserves accepted suppression for the same ending', () => {
  const id = '83474562-dad3-4dbd-8a50-ef05efb114e3'
  const reference = { sessionId: 'host-session', ending: 62, receiptId: id, accepted: false }
  const settled = { ...reference, accepted: true }
  assert.deepEqual(readContinuationReceipts(JSON.stringify([
    reference, { ...reference, ending: 61 }, settled, reference, null,
    { ...reference, sessionId: '../malformed\n' }, { ...reference, ending: '63' },
    { ...reference, sessionId: 'second', receiptId: 'invalid' }, { ...reference, sessionId: 'third', accepted: null },
  ])), [settled])
  assert.deepEqual(readContinuationReceipts('invalid'), [])
})
