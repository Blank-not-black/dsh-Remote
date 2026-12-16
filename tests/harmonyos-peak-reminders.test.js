'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const base = path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services')
const source = name => fs.readFileSync(path.join(base, name), 'utf8')
const scheduleCode = source('PeakSchedule.ets').replace(/\bexport /g, '')
const serviceCode = source('PeakReminders.ets').slice(source('PeakReminders.ets').indexOf('const REFRESH_MS'))
  .replace(/\bexport /g, '')
const compile = Function('Date', 'setTimeout', 'clearTimeout', 'return ' + stripTypeScriptTypes(
  '(function () {' + scheduleCode + serviceCode +
  'class GatewayError extends Error {} return { readPeakSchedule, peakPhaseLabel, peakNotificationId, PeakReminders, GatewayError };})()'
))

const start = Date.parse('2026-10-19T00:59:00Z')
const minute = 60000
const fixture = (now, ahead = 2, at = start + 5 * minute) => ({
  ok: true, schema: 1, source: 'dsh-cost-meter', available: true, enabled: true, target: 'both',
  generatedAt: now, validUntil: now + 7 * 24 * 60 * minute, aheadMinutes: ahead,
  phase: { intoPeak: false, transitions: [{ at, intoPeak: true }] },
  events: [{ id: at + ':peak', at, notifyAt: at - ahead * minute, intoPeak: true }],
})

function harness(agentAllowed = true) {
  let now = start
  class Clock extends Date {
    static now() { return now }
  }
  const core = compile(Clock, () => 1, () => {})
  const preferences = new Map()
  const agents = new Map()
  const attempts = []
  const writes = []
  const notifications = []
  const readers = []
  let journal
  const device = {
    readJournal() { return structuredClone(journal) },
    writeJournal(value) { journal = structuredClone(value) },
    async enabledSince(host) { return preferences.get(host) ?? 0 },
    async setEnabled(host, value) { preferences.set(host, value) },
    async permission() { return true },
    async agents() { return [...agents.values()] },
    async cancelAgent(value) { agents.delete(value.reminderId) },
    async clearNotices() { notifications.length = 0 },
    async schedule(event, id) {
      attempts.push(id)
      if (!agentAllowed) throw new Error('1700002')
      const reminderId = writes.length + 1
      writes.push({ id, event })
      agents.set(reminderId, { id, reminderId })
      return reminderId
    },
    async notify(event, id) {
      assert.ok(journal.receipts.some(row => row.id === id), 'receipt precedes delivery')
      notifications.push(event.id)
    },
  }
  const views = []
  const open = () => new core.PeakReminders(device, view => views.push(view))
  const reader = (load = () => fixture(now)) => ({ async peakReminderSchedule() {
    readers.push(now)
    return await load()
  } })
  const flush = async service => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await service.pending
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  return { ...core, open, reader, device, views, flush, attempts, writes, notifications, agents, readers,
    advance(value) { now = value } }
}

test('HarmonyOS consumes the real cost-meter projection and reads current phase independently of alert type', async () => {
  const { peakReminderSchedule } = await import('../packages/plugin/peak-reminders.mjs')
  const { readPeakSchedule, peakPhaseLabel } = harness()
  const wire = peakReminderSchedule({
    peakEnabled: true, peakAlertEnabled: true, peakAlertTarget: 'offpeak', peakAlertAhead: 15,
    peakEffectiveAt: '2026-10-12T00:00:00Z', peakWindows: [{ start: 1, end: 4 }], peakHolidays: [],
  }, start)
  const normalized = readPeakSchedule({ ...wire, privateConfig: 'host-only' }, start)
  assert.deepEqual(normalized.events, wire.events)
  assert.deepEqual(normalized.phase, wire.phase)
  assert.equal(normalized.privateConfig, undefined)
  assert.equal(peakPhaseLabel(wire, start), '当前谷时')
  assert.equal(peakPhaseLabel(wire, start + minute), '当前峰时')
  assert.ok(wire.events.every(event => !event.intoPeak))
  assert.equal(readPeakSchedule({ ...wire, validUntil: start - 1 }, start), undefined)
  assert.equal(readPeakSchedule({ ...wire, events: [{ ...wire.events[0], notifyAt: 1 }] }, start), undefined)
  assert.equal(readPeakSchedule({ ...wire, source: 'unknown' }, start), undefined)
  assert.deepEqual(readPeakSchedule({ ok: true, schema: 1, available: false, code: 'not-installed' }, start),
    { ok: true, schema: 1, available: false })
})

test('HarmonyOS preserves imminent system reminders on refresh and removes obsolete host rules', async () => {
  const env = harness()
  const service = env.open()
  let ahead = 2
  const reader = env.reader(() => fixture(start, ahead))
  service.selectHost('alpha', reader)
  await env.flush(service)
  assert.equal(env.readers.length, 0)
  service.setEnabled(true)
  await env.flush(service)
  assert.equal(env.writes.length, 1)
  assert.match(env.views.at(-1).status, /已交给系统定时提醒/)
  env.advance(start + 3 * minute - 2500)
  service.refresh()
  await env.flush(service)
  assert.equal(env.agents.size, 1)
  assert.equal(env.writes.length, 1)
  ahead = 1
  service.refresh()
  await env.flush(service)
  assert.equal(env.agents.size, 1)
  assert.equal(env.writes.length, 2)
  assert.notEqual(env.writes[1].id, env.writes[0].id)

  service.selectHost('beta', env.reader())
  await env.flush(service)
  assert.equal(env.agents.size, 0)
  assert.equal(env.views.at(-1).enabled, false)
  await service.forget('alpha')
  service.selectHost('alpha', reader)
  await env.flush(service)
  assert.equal(env.views.at(-1).enabled, false)
})

test('HarmonyOS delivers one foreground fallback after quota denial and remembers it during restart', async () => {
  const env = harness(false)
  const installed = env.open()
  installed.selectHost('alpha', env.reader())
  await env.flush(installed)
  installed.setEnabled(true)
  await env.flush(installed)
  assert.equal(env.attempts.length, 1)
  assert.match(env.views.at(-1).status, /仅应用在前台时提醒/)
  installed.setForeground(false)
  env.advance(start + 3 * minute)
  await installed.deliver(installed.epoch)
  assert.equal(env.notifications.length, 0)
  installed.setForeground(true)
  await env.flush(installed)
  assert.equal(env.notifications.length, 1)
  installed.release()
  const reopened = env.open()
  reopened.selectHost('alpha', env.reader())
  await env.flush(reopened)
  await reopened.deliver(reopened.epoch)
  assert.equal(env.notifications.length, 1)
  reopened.setEnabled(false)
  await env.flush(reopened)
  assert.equal(env.notifications.length, 0)
  assert.equal(env.device.readJournal(), undefined)
})

test('HarmonyOS ignores old host replies and drops active reminders after authenticated policy withdrawal', async () => {
  const env = harness()
  const service = env.open()
  let complete
  service.selectHost('alpha', env.reader(() => new Promise(resolve => { complete = resolve })))
  await env.flush(service)
  service.setEnabled(true)
  await env.flush(service)
  let available = true
  service.selectHost('beta', env.reader(() => available ? fixture(start) : { ok: true, schema: 1, available: false }))
  await env.flush(service)
  complete(fixture(start))
  await env.flush(service)
  assert.equal(env.writes.length, 0)
  service.setEnabled(true)
  await env.flush(service)
  assert.equal(env.agents.size, 1)
  available = false
  service.refresh()
  await env.flush(service)
  assert.equal(env.agents.size, 0)
  assert.equal(env.views.at(-1).status, '主机未提供峰谷规则')
})
