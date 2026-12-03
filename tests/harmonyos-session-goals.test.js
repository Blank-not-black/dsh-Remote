'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/SessionGoals.ets')
const goals = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const current = { id: 'goal-1', revision: 4, objective: 'Review the results', phase: 'blocked', blockedReason: 'Needs review' }
const ref = { id: current.id, revision: current.revision }

test('HarmonyOS distinguishes a missing goal projection from an explicitly empty one', async () => {
  const { readGoal, canChangeGoal } = await goals()
  assert.deepEqual(readGoal(current), { goal: current })
  assert.deepEqual(readGoal({ goal: current }), { goal: current })
  assert.deepEqual(readGoal({ goal: null }), {})
  assert.deepEqual(readGoal({ phase: 'cleared' }), {})
  assert.equal(readGoal({ ...current, phase: 'completed' }), undefined)
  assert.equal(readGoal({ ...current, revision: -1 }), undefined)
  const create = { action: 'create', objective: 'Confirm the report' }
  assert.equal(canChangeGoal(readGoal(null), create), true)
  assert.equal(canChangeGoal(readGoal(undefined), create), false)
  assert.equal(canChangeGoal(readGoal(current), create), false)
  assert.equal(canChangeGoal(readGoal(current), { action: 'resume', ref }), true)
  assert.equal(canChangeGoal(readGoal(current), { action: 'pause', ref }), false)
  assert.equal(canChangeGoal(readGoal(current), { action: 'resume', ref: { ...ref, revision: 3 } }), false)
})

test('HarmonyOS selects the newest goal without reverting to an older revision', async () => {
  const { readGoal, newerGoal } = await goals()
  const snapshot = readGoal(current)
  const resume = readGoal({ ...current, revision: 5, phase: 'active' })
  const event = { sessionId: 'session-1', seq: 12, projection: resume }
  assert.equal(newerGoal(snapshot, 11, event), resume)
  assert.equal(newerGoal(readGoal(null), 13, event).goal, undefined)
  assert.equal(newerGoal(resume, undefined, { ...event, projection: snapshot }), resume)
})

test('HarmonyOS confirms goal mutations against the intended identity and observed state', async () => {
  const { readGoal, goalOutcomeMatches } = await goals()
  const edit = { action: 'edit', ref, objective: 'Updated report' }
  assert.equal(goalOutcomeMatches(readGoal({ ...current, objective: edit.objective }), edit), false)
  assert.equal(goalOutcomeMatches(readGoal({ ...current, revision: 5, objective: edit.objective }), edit,
    { ...ref, revision: 6 }), false)
  assert.equal(goalOutcomeMatches(readGoal({ ...current, id: 'different', revision: 5, objective: edit.objective }), edit), false)
  assert.equal(goalOutcomeMatches(readGoal({ ...current, revision: 6, objective: edit.objective }), edit,
    { ...ref, revision: 6 }), true)
  assert.equal(goalOutcomeMatches(readGoal(undefined), { action: 'clear', ref }), false)
  assert.equal(goalOutcomeMatches(readGoal(null), { action: 'clear', ref }), true)
})
