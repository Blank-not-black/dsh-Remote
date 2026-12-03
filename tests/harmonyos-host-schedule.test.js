'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/HostSchedule.ets'), 'utf8')
const loadSchedule = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

test('HarmonyOS forwards all Schedule rule types with local wall times or explicit offsets', async () => {
  const { scheduleDraft, scheduleTiming } = await loadSchedule()
  const draft = scheduleDraft('America/New_York')
  const time = (kind, value, days = '') => scheduleTiming({ ...draft, kind, time: value, days })
  assert.deepEqual(time('after', '1'), { kind: 'after', after_seconds: 1 })
  assert.deepEqual(time('every', '60'), { kind: 'every', every_seconds: 60 })
  assert.deepEqual(time('at', '2030-03-10 02:30'),
    { kind: 'at', at: { date: '2030-03-10', time: '02:30:00', time_zone: 'America/New_York' } })
  assert.deepEqual(time('at', '2030-11-03T01:30:00-05:00'), { kind: 'at', at: '2030-11-03T01:30:00-05:00' })
  assert.deepEqual(time('daily', '09:20:32.100'), { kind: 'daily', daily: { time: '09:20:32.100', time_zone: 'America/New_York' } })
  assert.deepEqual(time('weekly', '09:20', '7, 2'),
    { kind: 'weekly', weekly: { time: '09:20:00', time_zone: 'America/New_York', weekdays: [2, 7] } })
  assert.deepEqual(time('cron', '* * * * *'), { kind: 'cron', cron: { expression: '* * * * *', time_zone: 'America/New_York' } })
  assert.deepEqual(time('rrule', 'DTSTART:20300101T120000Z\r\nRRULE:FREQ=MONTHLY'),
    { kind: 'rrule', rrule: 'DTSTART:20300101T120000Z\nRRULE:FREQ=MONTHLY' })
  assert.throws(() => time('every', '59'))
  assert.throws(() => time('after', '9007199254740992'))
  assert.throws(() => time('weekly', '09:20', '1,1'))
  assert.throws(() => time('daily', '24:10'))
  assert.throws(() => time('cron', '* * * * * *'))
})

test('HarmonyOS edits preserve untouched rules and target and transmit only changed fields', async () => {
  const { scheduleDraft, schedulePatch } = await loadSchedule()
  const task = { id: 'sample', title: 'Existing', prompt: 'Original instructions', kind: 'future-host-kind',
    target: { kind: 'new_once', create: { cwd: '/old', agentPreset: 'custom' } } }
  const before = scheduleDraft('UTC', task)
  assert.deepEqual(schedulePatch({ ...before, title: ' New name ' }, before, task), { title: 'New name' })
  assert.deepEqual(schedulePatch({ ...before, cwd: '/replacement' }, before, task),
    { target: { kind: 'new_once', create: { cwd: '/replacement', agentPreset: 'custom' } } })
  assert.deepEqual(schedulePatch({ ...before, destination: 'session', sessionId: 'existing' }, before, task),
    { target: { kind: 'session', sessionId: 'existing' } })
  assert.deepEqual(schedulePatch(before, before, task), {})
  assert.throws(() => schedulePatch({ ...before, sessionId: '', destination: 'session' }, before, task))
  assert.throws(() => schedulePatch({ ...before, prompt: '   ' }, before, task))
  const newTask = scheduleDraft('UTC')
  assert.deepEqual(schedulePatch({ ...newTask, title: 'New', prompt: 'One run', time: '3600' }, newTask), {
    title: 'New', prompt: 'One run', target: { kind: 'new_once', create: {} }, timing: { kind: 'after', after_seconds: 3600 },
  })
})

test('HarmonyOS resumes schedule receipt references without storing editable content or implying execution', async () => {
  const { scheduleReference, deliveryStatus } = await loadSchedule()
  const receiptId = '12345678-acdc-1234-1234-123456789abc'
  assert.deepEqual(scheduleReference(JSON.stringify({ method: 'schedule.run', taskId: 'task', receiptId,
    deleting: true, title: 'sample', prompt: 'private' })),
  { method: 'schedule.run', taskId: 'task', receiptId, deleting: false })
  assert.equal(scheduleReference(JSON.stringify({ method: 'schedule.run', receiptId })), undefined)
  assert.equal(scheduleReference(JSON.stringify({ method: 'session.prompt', taskId: 'task', receiptId })), undefined)
  assert.equal(scheduleReference(JSON.stringify({ method: 'schedule.create', receiptId: '/incorrect' })), undefined)
  assert.equal(deliveryStatus('pending'), '仍在会话收件箱')
  assert.equal(deliveryStatus('completed'), '执行完成')
  assert.equal(deliveryStatus('delivered'), '执行状态未证实')
})
