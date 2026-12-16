'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const test = require('node:test')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/HostEventResume.ets')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))

test('HarmonyOS resumes task events once and discards malformed or discontinuous ranges', async () => {
  const { HostEventResume, hostEventPosition } = await load()
  const resume = new HostEventResume()
  const point = seq => hostEventPosition('p1', seq)
  const failure = { remoteEventId: 'p1:host:5', payload: { type: 'host/agent-error', sessionId: 'a' } }
  assert.equal(resume.recover(point(0)), undefined)
  resume.observe([{ remoteEventId: 'other:host:90' }, { remoteEventId: 'p1:host:2' }])
  assert.deepEqual(resume.position, point(2))
  assert.deepEqual(resume.recover(point(6), { since: 2, events: [{ seq: 5, event: failure }] }),
    { reset: false, frames: [failure] })
  assert.equal(resume.recover(point(6), { since: 2, events: [{ seq: 5, event: failure }] }), undefined)
  assert.deepEqual(resume.recover(point(7), { since: 2, events: [] }), { reset: true, frames: [] })
  assert.deepEqual(resume.recover(point(7), { since: 7, events: [] }, true), { reset: true, frames: [] })
  assert.deepEqual(resume.recover(point(8), { since: 7, events: [{ seq: 8, event: failure }] }),
    { reset: true, frames: [] })
  assert.deepEqual(resume.recover(hostEventPosition('p2', 1)), { reset: true, frames: [] })
  assert.deepEqual(resume.recover(undefined), { reset: true, frames: [] })
})

test('HarmonyOS restores a bounded recent checkpoint only for the same saved host', async () => {
  const { decodeTaskCheckpoint, encodeTaskCheckpoint } = await load()
  const checkpoint = { hostId: 'saved-a', position: { epoch: 'gateway-epoch', seq: 19 },
    runs: [{ sessionId: 'active-task', run: 1, running: true, outcome: 0, muxSeq: -1 }] }
  const now = 3600_000
  const stored = encodeTaskCheckpoint(checkpoint, now)
  assert.deepEqual(decodeTaskCheckpoint(stored, 'saved-a', now + 1), checkpoint)
  assert.equal(decodeTaskCheckpoint(stored, 'saved-b', now + 1), undefined)
  assert.equal(decodeTaskCheckpoint(stored, 'saved-a', now + 3600_000), undefined)
  assert.equal(decodeTaskCheckpoint(stored, 'saved-a', now - 1), undefined)
  assert.equal(decodeTaskCheckpoint(stored.slice(1), 'saved-a', now), undefined)
  assert.equal(decodeTaskCheckpoint(encodeTaskCheckpoint({ ...checkpoint, position: { epoch: 'ignored:host', seq: 19 } }, now),
    'saved-a', now), undefined)
})

test('the real gateway sends a sealed host resume range with task state only', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  const headers = { authorization: 'Bearer ' + stack.token }
  async function open(query = '') {
    const ticketReply = await fetch(stack.base + '/api/ws-ticket', { method: 'POST', headers })
    assert.equal(ticketReply.status, 200)
    const { ticket } = await ticketReply.json()
    const ws = new WebSocket(stack.base.replace(/^http/, 'ws') + '/api/events.host?replayReady=1&ticket=' +
      encodeURIComponent(ticket) + query)
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('No host ready marker')), 5000)
        ws.addEventListener('message', message => {
          const frame = JSON.parse(String(message.data))
          if (frame.type === 'remote/events-ready') { clearTimeout(timer); resolve(frame) }
        })
        ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Host WebSocket failed')) }, { once: true })
      })
    } finally { ws.close() }
  }
  const first = await open()
  assert.match(first.epoch, /^[0-9a-f-]+$/)
  assert.ok(Number.isSafeInteger(first.latestSeq))
  assert.equal(first.taskResume, undefined)
  stack.dsh.broadcast('host', { type: 'host/session-status', sessionId: 'resumed', running: true })
  stack.dsh.broadcast('host', { type: 'host/session-added', sessionId: 'resumed' })
  stack.dsh.broadcast('host', { type: 'host/agent-error', sessionId: 'replayed', replay: true })
  stack.dsh.broadcast('host', { type: 'host/agent-error', sessionId: 'resumed', message: 'private details' })
  for (let n = 0; n < 30; n++) {
    const page = await (await fetch(stack.base + '/api/events.poll?kind=host&since=' + first.latestSeq, { headers })).json()
    if (page.events.some(row => row.event.payload.message === 'private details')) break
    await delay(50)
  }
  const resumed = await open('&taskEpoch=' + first.epoch + '&taskSince=' + first.latestSeq)
  assert.equal(resumed.epoch, first.epoch)
  assert.equal(resumed.taskResume.since, first.latestSeq)
  assert.deepEqual(resumed.taskResume.events.map(item => item.event.payload), [
    { type: 'host/session-status', sessionId: 'resumed', running: true },
    { type: 'host/agent-error', sessionId: 'resumed' },
  ])
  for (const row of resumed.taskResume.events) {
    assert.ok(row.seq > first.latestSeq && row.seq <= resumed.latestSeq)
    assert.equal(row.event.remoteEventId, first.epoch + ':host:' + row.seq)
  }
  assert.equal((await open('&taskEpoch=wrong&taskSince=' + first.latestSeq)).taskResume, undefined)
})
