'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/SessionQueue.ets')
const queue = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const text = value => ({ type: 'text', text: value })
const row = (id, placement = 'queued', content = [text(id)]) => ({ id, placement, message: { content } })
const first = row('one')

test('HarmonyOS treats an explicit empty queue, older frame and malformed snapshot separately', async () => {
  const { readQueue, queueIsOlder } = await queue()
  assert.equal(readQueue(undefined), undefined)
  assert.equal(readQueue([first, first]), undefined)
  assert.equal(readQueue([row('bad', 'unknown')]), undefined)
  assert.deepEqual(readQueue([], 8, false), { items: [], seq: 8, running: false })
  assert.equal(queueIsOlder(readQueue([], 8), 9), true)
  assert.equal(queueIsOlder(readQueue([], 9), 9), false)
  assert.equal(queueIsOlder(readQueue([], undefined), 9), false)
})

test('HarmonyOS queue edits include exact original blocks and cannot replace attachments or newer text', async () => {
  const { queueMutation, queueAttachments, queueEditable } = await queue()
  const part = { type: 'image', attachment: { name: 'plot.png' } }
  const withAttachment = row('one', 'queued', [text('one'), part])
  const legacy = { id: first.id, placement: first.placement, content: first.message.content }
  assert.deepEqual(queueAttachments(withAttachment), ['plot.png'])
  assert.equal(queueEditable(withAttachment), false)
  for (const actual of [withAttachment, row('one', 'queued', [text('different')]), row('one', 'context')]) {
    assert.equal(queueMutation('session-a', { items: [actual] }, first, 'edit', 'Replacement'), undefined)
  }
  assert.deepEqual(queueMutation('session-a', { items: [legacy] }, first, 'edit', 'Replacement'), {
    sessionId: 'session-a', itemId: 'one', action: { kind: 'edit', content: [text('Replacement')] },
    expectedContent: [text('one')],
  })
})

test('HarmonyOS steers only pending turns and verifies the accepted operation in the next queue', async () => {
  const { queueMutation, queueWriteVisible } = await queue()
  const paused = { items: [first], running: false }
  const running = { ...paused, running: true }
  const steering = { ...running, items: [row('one', 'steering')] }
  const context = { ...running, items: [row('one', 'context')] }
  assert.equal(queueMutation('session-a', paused, first, 'steer'), undefined)
  assert.equal(queueMutation('session-a', steering, first, 'steer'), undefined)
  assert.equal(queueMutation('session-a', context, first, 'remove'), undefined)
  const mutation = queueMutation('session-a', running, first, 'steer')
  assert.deepEqual(mutation, { sessionId: 'session-a', itemId: 'one', action: { kind: 'steer' } })
  assert.equal(queueWriteVisible(running, mutation), false)
  assert.equal(queueWriteVisible(steering, mutation), true)
  assert.equal(queueWriteVisible({ items: [] }, mutation), true)
  assert.equal(queueWriteVisible(running, queueMutation('session-a', running, first, 'remove')), false)
})
