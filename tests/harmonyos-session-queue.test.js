'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => readFileSync(join(root, name), 'utf8')
const service = join(root, 'services/SessionQueue.ets')
const queue = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const text = value => ({ type: 'text', text: value })
const row = (id, placement = 'queued', content = [text(id)]) => ({ id, placement, message: { content } })
const first = row('one')

const gatewaySource = read('services/Gateway.ets')
const component = read('components/SessionQueuePage.ets')
const errorClass = gatewaySource.slice(gatewaySource.indexOf('export class GatewayError'),
  gatewaySource.indexOf('export class Gateway {')).replace('export ', '')
const rejection = component.slice(component.indexOf('function queueRejection('), component.indexOf('@Component'))
const pageMethods = component.slice(component.indexOf('  private canWrite('), component.indexOf('  @Builder'))
const { Page, GatewayError } = Function('return ' + stripTypeScriptTypes(`(function () {
  ${read('services/SessionQueue.ets').replace(/\bexport /g, '')}
  ${errorClass}
  ${rejection}
  class Page { ${pageMethods} }
  return { Page, GatewayError };
})()`))()

function queueGateway(views, options = {}) {
  let readIndex = 0
  const calls = []
  const gateway = {
    calls,
    queueState: async () => {
      return Array.isArray(views) ? views[Math.min(readIndex++, views.length - 1)] : views
    },
    hostStateWritable: async () => options.writable ?? true,
    updateQueue: async (mutation, onReceipt) => {
      calls.push(mutation)
      if (typeof options.update === 'function') return options.update(onReceipt, mutation)
      if (onReceipt) onReceipt('fixture-operation')
    },
  }
  return gateway
}

function queuePage(gateway, overrides = {}) {
  const risks = []
  const page = new Page()
  Object.assign(page, {
    gateway, sessionId: 'a', archived: false, running: true, writable: true, view: undefined,
    loading: false, saving: false, checked: false, feedback: '', pendingRemoval: undefined,
    pendingSteer: undefined, editor: undefined, draft: '', expanded: '', disposed: false,
    feedEpoch: 0, feedView: undefined, eventVersion: 0, risk: undefined, writeGeneration: 0,
    onRisk: (target, sessionId, risk) => risks.push({ sessionId, risk }), onExit() {},
  }, overrides)
  return { page, risks }
}

const queuedView = { items: [first], seq: 2, running: true }
const steeringView = { items: [row('one', 'steering')], seq: 3, running: true }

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

test('HarmonyOS derives the busy queue dimension and single-row steer eligibility from the same snapshot', async () => {
  const { queueBusy, queueCanSteer } = await queue()
  const waiting = { items: [first], seq: 1, running: false }
  const steered = { items: [row('one', 'steering')], seq: 2, running: true }
  assert.equal(queueBusy(false, waiting), true)
  assert.equal(queueBusy(false, steered), false)
  assert.equal(queueBusy(true, undefined), true)
  assert.equal(queueBusy(false, { items: [row('one', 'context')] }), false)
  assert.equal(queueCanSteer(first, true), true)
  assert.equal(queueCanSteer(first, false), false)
  assert.equal(queueCanSteer(row('one', 'steering'), true), false)
  assert.equal(queueCanSteer(row('one', 'context'), true), false)
})

test('HarmonyOS confirms a single queued steer through the same Host queue write and refreshes it', async () => {
  const gateway = queueGateway([queuedView, steeringView])
  const { page, risks } = queuePage(gateway, { view: queuedView })
  page.beginSteer(first)
  assert.equal(page.pendingSteer?.id, 'one')
  await page.submit(page.pendingSteer, 'steer')
  assert.deepEqual(gateway.calls, [{ sessionId: 'a', itemId: 'one', action: { kind: 'steer' } }])
  assert.equal(page.pendingSteer, undefined)
  assert.match(page.feedback, /已接受操作/)
  assert.equal(risks.at(-1).risk, undefined)
  assert.equal(page.saving, false)
})

test('HarmonyOS keeps a queued item untouched when a single steer is no longer available', async () => {
  const idle = { items: [first], seq: 1, running: false }
  const idleGateway = queueGateway(idle)
  const { page: idlePage } = queuePage(idleGateway, { view: idle, running: false })
  idlePage.beginSteer(first)
  assert.equal(idlePage.pendingSteer, undefined)
  await idlePage.submit(first, 'steer')
  assert.deepEqual(idleGateway.calls, [])
  assert.match(idlePage.feedback, /未提交插队/)

  const movedGateway = queueGateway(steeringView)
  const { page: movedPage } = queuePage(movedGateway, { view: steeringView })
  await movedPage.submit(first, 'steer')
  assert.deepEqual(movedGateway.calls, [])
  assert.match(movedPage.feedback, /未提交插队/)
})

test('HarmonyOS reports a rejected single steer without falling back to a normal queue write', async () => {
  const gateway = queueGateway(queuedView, {
    update: (onReceipt) => {
      onReceipt('fixture-rejected')
      throw new GatewayError('rejected', true, 0, 'session/steer-unavailable')
    },
  })
  const { page, risks } = queuePage(gateway, { view: queuedView })
  page.beginSteer(first)
  await page.submit(first, 'steer')
  assert.equal(gateway.calls.length, 1)
  assert.deepEqual(gateway.calls[0].action, { kind: 'steer' })
  assert.match(page.feedback, /无法插队/)
  assert.equal(page.pendingSteer?.id, 'one')
  assert.deepEqual(risks.at(-2).risk, { sessionId: 'a', operationId: 'fixture-rejected', accepted: false, pending: true })
  assert.equal(risks.at(-1).risk, undefined)
})

test('HarmonyOS submits one single-row steer while saving and ignores results after the session changes', async () => {
  let finish
  const gateway = queueGateway(queuedView, {
    update: (onReceipt) => new Promise(resolve => {
      onReceipt('fixture-slow')
      finish = resolve
    }),
  })
  const { page, risks } = queuePage(gateway, { view: queuedView })
  const submission = page.submit(first, 'steer')
  await new Promise(resolve => setImmediate(resolve))
  await page.submit(first, 'steer')
  assert.equal(gateway.calls.length, 1)
  page.sessionId = 'b'
  finish()
  await submission
  assert.equal(gateway.calls.length, 1)
  assert.deepEqual(risks.map(entry => entry.risk?.pending), [true, true])
  assert.equal(page.feedback, '')
})
