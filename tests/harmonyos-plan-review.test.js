'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const load = async name => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(
  readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets'), 'utf8'))))

const question = (overrides = {}) => ({
  id: 'host-plan',
  question: 'Review before work',
  detail: '# Plan\n\n- First step',
  options: [{ label: ' Confirm ' }, { label: 'Revise' }, { label: 'Change direction' }],
  intent: { kind: 'plan-review', approve: ' Confirm ', callId: 'tool-call-1' },
  ...overrides,
})

test('HarmonyOS submits the exact Host labels and keeps ordinary questions distinct', async () => {
  const { planReview, planAnswer, updatePending } = await load('Interactions')
  assert.equal(planReview(question({ intent: undefined })), undefined)
  const detail = '# Plan\r\n\r\n- Preserve indentation'
  const review = planReview(question({ detail }))
  assert.equal(review.document, detail)
  assert.deepEqual(planAnswer(review, true, 'Revise', 'only used on revisions'), {
    id: 'host-plan', selected: [' Confirm '],
  })
  assert.deepEqual(planAnswer(review, false, 'Change direction', '  Do this\r\nThen this  '), {
    id: 'host-plan', selected: ['Change direction'], custom: 'Do this\nThen this',
  })
  assert.equal(planAnswer(review, false, ' Confirm ', 'feedback'), undefined)
  assert.equal(planAnswer(review, false, 'Revise', 'u'.repeat(2001)), undefined)
  const frame = { rpcId: 'rpc-1', payload: {
    type: 'question/requested', sessionId: 'session-a', questions: [question()],
  } }
  const pending = updatePending([], [frame, frame])
  assert.equal(pending.length, 1)
  assert.equal(pending[0].title, '计划审阅')
  assert.deepEqual(updatePending(pending, [{ payload: { type: 'question/resolved', questionRpcId: 'rpc-1' } }]), [])
})

test('HarmonyOS refuses guessed approvals, handles feedback alone and validates mixed requests', async () => {
  const { planReview, planAnswer, planRevision, validPlanAnswers } = await load('Interactions')
  const missing = question({ options: [{ label: 'Revise' }] })
  assert.equal(planAnswer(planReview(missing), true), undefined)
  const noOptions = question({ options: [] })
  assert.equal(planAnswer(planReview(noOptions), false), undefined)
  assert.deepEqual(planAnswer(planReview(noOptions), false, '', 'Add tests'), {
    id: 'host-plan', selected: [], custom: 'Add tests',
  })
  const combined = [question(), { id: 'ordinary', question: 'Where?' }]
  const ordinary = { id: 'ordinary', selected: ['Local'] }
  const approval = planAnswer(planReview(combined[0]), true)
  assert.equal(validPlanAnswers(combined, [ordinary]), false)
  assert.equal(validPlanAnswers(combined, [ordinary, approval]), true)
  assert.equal(validPlanAnswers(combined, [ordinary, { ...approval, custom: 'wrong channel' }]), false)
  assert.equal(validPlanAnswers(combined, [ordinary, approval, approval]), false)
  assert.notEqual(planRevision(combined), planRevision([question({ detail: '# Changed plan' }), combined[1]]))
})

test('HarmonyOS history joins plan calls and results across pages without creating an action', async () => {
  const { PlanHistory, planOutcomeLabel } = await load('PlanHistory')
  const history = new PlanHistory()
  history.add({ type: 'tool/result', seq: 6, data: {
    message: { source: { callId: 'plan-a' }, content: [{ type: 'text', text: 'Plan approved' }] },
  } })
  history.add({ type: 'tool/call', seq: 2, data: {
    name: 'exit_plan_mode', callId: 'plan-a', arguments: JSON.stringify({ plan: '# Exact plan\n\nBody' }),
  } })
  history.add({ type: 'tool/call', seq: 1, data: { name: 'write', arguments: { plan: '# Ignore' } } })
  history.add({ type: 'tool/result', seq: 4, data: { callId: 'plan-a', output: 'keep planning' } })
  history.add({ type: 'tool/call', seq: 9, data: {
    toolName: 'exit_plan_mode', callId: 'plan-b', input: { plan: 'No heading' },
  } })
  assert.deepEqual(history.records().map(record => [record.title, planOutcomeLabel(record)]), [
    ['未命名计划', '结果未知'], ['Exact plan', '已批准'],
  ])
  assert.equal(history.records()[1].document, '# Exact plan\n\nBody')
  history.clear()
  assert.deepEqual(history.records(), [])
})

test('HarmonyOS displays the newest authoritative plan state without guessing unsupported modes', async () => {
  const { observedPlan, isObservedTarget } = await load('PlanMode')
  assert.equal(observedPlan(undefined), undefined)
  assert.equal(observedPlan({ pending: true }), undefined)
  const opening = { sessionId: 'one', seq: 15, value: { active: false, pending: true } }
  assert.deepEqual(observedPlan({ active: false }, 12, opening), { active: false, pending: true })
  assert.equal(isObservedTarget(observedPlan({ active: false }, 12, opening), false), false)
  const settled = { sessionId: 'one', seq: 16, value: { active: true, pending: false } }
  assert.equal(isObservedTarget(observedPlan({ active: false }, undefined, settled), true), true)
  assert.equal(observedPlan({ active: true }, 18, { ...settled, seq: 19, value: null }), undefined)
  assert.deepEqual(observedPlan({ active: false }, 18, settled), { active: false, pending: false })
})

test('HarmonyOS plan command status rejects reused, unrelated and unidentified receipts', async () => {
  const { samePlanCommand } = await load('PlanMode')
  const initial = { id: 'start-1', command: 'plan', startedAt: 10, active: true, phase: 'running' }
  assert.equal(samePlanCommand(initial, { ...initial, active: false, phase: 'complete' }), true)
  assert.equal(samePlanCommand(initial, { ...initial, id: 'start-2' }), false)
  assert.equal(samePlanCommand(initial, { ...initial, command: 'compact' }), false)
  assert.equal(samePlanCommand({ ...initial, id: undefined }, { ...initial, id: undefined }), true)
  assert.equal(samePlanCommand({ ...initial, id: undefined, startedAt: 0 }, { ...initial, startedAt: 0 }), false)
})
