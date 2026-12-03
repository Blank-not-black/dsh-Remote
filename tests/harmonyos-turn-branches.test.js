'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/TurnBranches.ets')
const branches = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const marker = (seq, type, turn, visibleAssistant) => ({ seq, type, turn, visibleAssistant })
const points = history => history.results().map(({ assistantSeq, atSeq }) => ({ assistantSeq, atSeq }))

test('HarmonyOS offers the inclusive turn end on the last visible assistant record only', async () => {
  const { TurnBranches } = await branches()
  const history = new TurnBranches()
  history.add([
    marker(2, 'turn/start', 1), marker(4, 'assistant/message', 1, true), marker(6, 'assistant/message', 1, true),
    marker(8, 'assistant/message', 1, false), marker(12, 'turn/end', 1),
    marker(20, 'turn/start', 2), marker(24, 'assistant/message', 2, true),
  ], 2, 24)
  assert.deepEqual(points(history), [{ assistantSeq: 6, atSeq: 12 }])
  history.add([marker(24, 'assistant/message', 2, true), marker(27, 'turn/end', 2)], 24, 27)
  assert.deepEqual(points(history), [{ assistantSeq: 6, atSeq: 12 }, { assistantSeq: 24, atSeq: 27 }])
  history.clear()
  assert.deepEqual(history.results(), [])
})

test('HarmonyOS joins older pages at their cursor and leaves separately loaded history windows independent', async () => {
  const { TurnBranches } = await branches()
  const history = new TurnBranches()
  history.add([marker(4, 'assistant/message', undefined, true)], 4, 5)
  history.add([marker(20, 'turn/end')], 19, 20)
  assert.deepEqual(history.results(), [])
  history.add([marker(15, 'assistant/message', undefined, true)], 10, 17, 19)
  assert.deepEqual(points(history), [{ assistantSeq: 15, atSeq: 20 }])
  history.add([marker(28, 'assistant/message', 2, true), marker(31, 'turn/end', 3)], 28, 31)
  assert.deepEqual(points(history), [{ assistantSeq: 15, atSeq: 20 }])
})

test('HarmonyOS copies the last text reply and counts each durable model call once', async () => {
  const { TurnBranches } = await branches()
  const history = new TurnBranches()
  const first = { ...marker(4, 'assistant/message', 0, true), hasText: true,
    usage: { inputTokens: 5, outputTokens: 8, cacheReadTokens: 14, cacheWriteTokens: 2, reasoningTokens: 7 } }
  const last = { ...marker(9, 'assistant/message', 0, true), hasText: true,
    usage: { inputTokens: 2, outputTokens: 4, totalTokens: 20 } }
  const image = { ...marker(10, 'assistant/message', 0, true), usage: { totalTokens: 3 } }
  history.add([marker(2, 'turn/start', 0), first, last], 2, 9)
  assert.deepEqual(history.results(), [])
  history.add([last, image, { ...marker(12, 'turn/end', 0), time: '2026-12-03T08:00:00+08:00' }], 9, 12)
  const [result] = history.results()
  assert.deepEqual({ at: result.atSeq, visible: result.assistantSeq, copy: result.copySeq }, { at: 12, visible: 10, copy: 9 })
  assert.deepEqual(result.usage, { inputTokens: 7, outputTokens: 12, cacheReadTokens: 14, cacheWriteTokens: 2, totalTokens: 52 })
  assert.equal(result.endedAt, Date.parse('2026-12-03T00:00:00Z'))
  assert.equal(result.partial, false)
  assert.equal(result.breakdownPartial, true)
})

test('HarmonyOS distinguishes older partial usage, absent usage, and actual zero', async () => {
  const { TurnBranches } = await branches()
  const history = new TurnBranches()
  const call = { ...marker(10, 'assistant/message', 1, true), hasText: true, usage: { inputTokens: 0, outputTokens: 0 } }
  history.add([call, marker(12, 'turn/end', 1), marker(15, 'turn/start', 2),
    marker(16, 'assistant/message', 2, false), { ...marker(18, 'turn/end', 2), time: 'yesterday' }], 10, 18)
  const [partial, absent] = history.results()
  assert.equal(partial.usage.totalTokens, 0)
  assert.equal(partial.partial, true)
  assert.deepEqual(absent.usage, {})
  assert.equal(absent.copySeq, undefined)
  assert.equal(absent.assistantSeq, undefined)
  assert.equal(absent.endedAt, undefined)

  history.add([marker(5, 'turn/start', 1), { ...marker(8, 'assistant/message', 1, false),
    usage: { inputTokens: 3, outputTokens: 2 } }], 5, 8, 10)
  assert.equal(history.results()[0].usage.totalTokens, 5)
  assert.equal(history.results()[0].partial, false)
  history.add([marker(22, 'turn/start', 3), { ...marker(24, 'assistant/message', 3), usage: { totalTokens: 7 } },
    marker(25, 'assistant/message', 3, true), marker(26, 'turn/end', 3)], 22, 26)
  assert.equal(history.results().at(-1).usage.totalTokens, 7)
  assert.equal(history.results().at(-1).partial, true)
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
