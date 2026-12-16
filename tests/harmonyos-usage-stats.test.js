'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
const { beijingDate, BJ_OFFSET_MS } = require('../gateway-stats.cjs')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => fs.readFileSync(path.join(root, name), 'utf8')
const source = read('services/UsageStats.ets').replace(/\bexport /g, '')
const page = read('components/UsageStatsPage.ets')
const methods = page.slice(page.indexOf('  private async load('), page.indexOf('  @Builder'))
const { readUsageSummary, readUsageDetail, usageDate, costEstimate, Page } =
  Function('return ' + stripTypeScriptTypes(`(function () {
    ${source}
    class Page { ${methods} }
    return { readUsageSummary, readUsageDetail, usageDate, costEstimate, Page };
  })()`))()

const bucket = (input, cacheRead = 0, cacheWrite = 0, output = 0, cost = 0) => ({ input, cacheRead, cacheWrite, output, cost })
const date = '2026-12-02'
const day = (date, total) => ({ date, total })

test('HarmonyOS keeps four token buckets and sorts the date window without inventing estimates', () => {
  const known = bucket(100, 20, 7, 8, 0.00005)
  const missingPrice = { ...bucket(9), cost: undefined }
  const days = [day('2026-12-01', known), { ...day(date, missingPrice),
    byModel: { unknown: { total: missingPrice }, small: { total: bucket(1) }, 'bad\nlabel': { total: bucket(200) } } }]
  const sum = readUsageSummary({ ok: true, days }, 7)
  assert.deepEqual(sum.days.map(row => row.date), [date, '2026-12-01'])
  assert.deepEqual(sum.total, { input: 109, cacheRead: 20, cacheWrite: 7, output: 8, tokens: 144, cost: undefined })
  assert.deepEqual(sum.days[0].models.map(row => row.name), ['unknown', 'small'])
  assert.equal(costEstimate(sum.total), '暂无金额')
  assert.equal(costEstimate(sum.days[1].total), '低于 ¥0.0001')
  assert.equal(readUsageSummary({ ok: true, days: [] }, 7).total.tokens, 0)
  assert.equal(readUsageSummary({ ok: true, days: [days[0], days[0]] }, 7), undefined)
  assert.equal(readUsageSummary({ ok: true, days: [day(date, bucket(-1))] }, 7), undefined)
})

test('HarmonyOS keeps the gateway’s hourly periods and rejects mismatched dates or duplicate hours', () => {
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, period: hour === 9 ? 'peak' : 'off',
    total: bucket(hour === 9 ? 42 : 0) }))
  assert.equal(usageDate('2026-02-29'), false)
  assert.equal(usageDate('2028-02-29'), true)
  assert.equal(readUsageDetail({ ok: true, date, hours }, '2026-12-03'), undefined)
  assert.equal(readUsageDetail({ ok: true, date, hours: [hours[0], ...hours.slice(0, 23)] }, date), undefined)
  assert.deepEqual(readUsageDetail({ ok: true, date, hours }, date).hours.map(({ hour, period }) => [hour, period]), [[9, 'peak']])
})

test('HarmonyOS ignores results from superseded ranges and from an exited day page', async () => {
  const page = new Page()
  const finish = new Map()
  Object.assign(page, { range: 7, generation: 0, restoreScroll() {}, reader: {
    usageSummary: days => new Promise(resolve => finish.set(days, resolve)),
    usageDetail: date => new Promise(resolve => finish.set(date, resolve)),
  } })
  const old = page.load()
  page.range = 90
  const current = page.load()
  finish.get(90)({ days: [date] })
  await current
  finish.get(7)({ days: ['old'] })
  await old
  assert.deepEqual(page.summary.days, [date])
  page.selected = { date }
  const loadingDay = page.load()
  page.back()
  finish.get(date)({ date, hours: [] })
  await loadingDay
  assert.equal(page.detail, undefined)
  assert.equal(page.loading, false)
  assert.deepEqual(page.summary.days, [date])
})

test('HarmonyOS accepts actual authenticated StatsStore summaries and details from isolated gateway events', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  const day = beijingDate(Date.now() - 86400000)
  const time = Date.parse(day + 'T10:00:00Z') - BJ_OFFSET_MS
  const authorization = 'Bearer ' + stack.token
  const response = await fetch(stack.base + '/stats/ingest', { method: 'POST', headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'harmonyos-usage-test', event: { seq: 0, type: 'assistant/message', time,
      data: { usage: { inputTokens: 150, cacheReadTokens: 19, cacheWriteTokens: 3, outputTokens: 8 },
        message: { source: { model: 'deepseek-v4-pro' } } } } }) })
  assert.equal(response.ok, true)
  let summary
  for (let attempt = 0; attempt < 30; attempt++) {
    const wire = await (await fetch(stack.base + '/stats/summary?days=7', { headers: { authorization } })).json()
    summary = readUsageSummary(wire, 7)
    if (summary?.total.tokens === 180) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(summary?.total.tokens, 180)
  assert.equal(summary.days.find(row => row.date === day)?.models[0]?.name, 'deepseek-v4-pro')
  const wire = await (await fetch(stack.base + '/stats/detail?date=' + day, { headers: { authorization } })).json()
  const detail = readUsageDetail(wire, day)
  assert.equal(detail.hours[0].hour, 10)
  assert.equal(detail.hours[0].total.tokens, 180)
  assert.equal((await fetch(stack.base + '/stats/summary?days=7')).status, 401)
})
