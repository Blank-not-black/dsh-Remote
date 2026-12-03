'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/TurnBranches.ets')
const branches = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const marker = (seq, type, turn, visibleAssistant) => ({ seq, type, turn, visibleAssistant })

test('HarmonyOS offers the inclusive turn end on the last visible assistant record only', async () => {
  const { TurnBranches } = await branches()
  const history = new TurnBranches()
  history.add([
    marker(2, 'turn/start', 1), marker(4, 'assistant/message', 1, true), marker(6, 'assistant/message', 1, true),
    marker(8, 'assistant/message', 1, false), marker(12, 'turn/end', 1),
    marker(20, 'turn/start', 2), marker(24, 'assistant/message', 2, true),
  ], 2, 24)
  assert.deepEqual(history.points(), [{ assistantSeq: 6, atSeq: 12 }])
  history.add([marker(24, 'assistant/message', 2, true), marker(27, 'turn/end', 2)], 24, 27)
  assert.deepEqual(history.points(), [{ assistantSeq: 6, atSeq: 12 }, { assistantSeq: 24, atSeq: 27 }])
  history.clear()
  assert.deepEqual(history.points(), [])
})

test('HarmonyOS joins older pages at their cursor and leaves separately loaded history windows independent', async () => {
  const { TurnBranches } = await branches()
  const history = new TurnBranches()
  history.add([marker(4, 'assistant/message', undefined, true)], 4, 5)
  history.add([marker(20, 'turn/end')], 19, 20)
  assert.deepEqual(history.points(), [])
  history.add([marker(15, 'assistant/message', undefined, true)], 10, 17, 19)
  assert.deepEqual(history.points(), [{ assistantSeq: 15, atSeq: 20 }])
  history.add([marker(28, 'assistant/message', 2, true), marker(31, 'turn/end', 3)], 28, 31)
  assert.deepEqual(history.points(), [{ assistantSeq: 15, atSeq: 20 }])
})

test('HarmonyOS restores only validated branch receipt references', async () => {
  const { readForkReceipts, validBranchTarget } = await branches()
  const receipt = { sourceId: 'parent-1', atSeq: 12, receiptId: '12345678-1234-4321-8765-0123456789ab' }
  assert.deepEqual(readForkReceipts(JSON.stringify([receipt, { ...receipt, atSeq: -1 }, { ...receipt, receiptId: 'unknown' }])), [receipt])
  assert.deepEqual(readForkReceipts('malformed'), [])
  assert.equal(validBranchTarget('parent-1', 0), true)
  assert.equal(validBranchTarget(' parent-1', 0), false)
  assert.equal(validBranchTarget('parent-1', 1.5), false)
})
