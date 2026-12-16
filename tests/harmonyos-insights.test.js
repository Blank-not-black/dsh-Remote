'use strict'

// Run the production ArkTS normalization/formatting code with Node's built-in type erasure.
// This covers the wire contract and cache behavior, not ArkUI rendering or device lifecycle.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const source = fs.readFileSync(path.join(root, 'services/Insights.ets'), 'utf8')
  .split(/\r?\n/)
  .filter(line => !line.trimStart().startsWith('import '))
  .join('\n')
  .replace(/\bexport /g, '')

class GatewayError extends Error {
  constructor(message, rejected = false, status = 0, code, detail) {
    super(message)
    this.rejected = rejected
    this.status = status
    this.code = code
    this.detail = detail
  }
}

const api = Function('GatewayError', 'return ' + stripTypeScriptTypes(`(function () {
    ${source}
    return { readContextTimeline, readContextDetail, contextDetailMissing, contextDetailUnsupported,
      composeContext, readCostInsights,
      costWireStatus, insightsSessionId, insightsTokens, insightsMoney, insightsPercent, insightsShare,
      progressPercent, insightsTime, contextCategoryLabel, contextChangeLabel, Insights };
  })()`))(GatewayError)

const now = 1791334800000
const head = { ok: true, model: 'deepseek-v4.1-flash', provider: 'deepseek', contextWindow: 128000,
  current: { system: 2400, tools: 5800, user: 3600, inject: 900, skill: 1200, assistant: 12800, tool: 4600, total: 31300 },
  counts: { turns: 6, steps: 18, compactions: 2, prunes: 1, injects: 4 }, detailRev: 7 }
const changes = [
  { seq: 4, kind: 'inject', name: '项目约定', time: now - 1800000, tokens: 900 },
  { seq: 16, kind: 'compaction', time: now - 600000, tokens: 14000 },
  { seq: 18, kind: 'prune', time: now - 180000, tokens: 3200 },
]
const detail = { ok: true, value: { rev: 7, head, events: changes } }
const tokens = { input: 100, cacheRead: 200, cacheWrite: 300, output: 400 }
const amount = (extra = {}) => ({ cost: 1.45, apiCost: .72, calls: 28, tokens, totalTokens: 1000, ...extra })
const costWire = () => ({
  ok: true, schema: 1, available: true, source: 'dsh-cost-meter', currency: 'USD', generatedAt: now, day: '2026-10-07',
  today: amount(),
  session: { found: true, own: amount(), subagents: amount({ cost: .12, apiCost: .04 }), subagentCount: 2 },
  balance: { status: 'ok', currency: 'CNY', total: 83.25, fetchedAt: now },
  plans: [{ name: 'anthropic', status: 'ok', fetchedAt: now,
    windows: [{ name: 'weekly', percent: 24.5, resetsAt: '2026-10-12T00:00:00Z' }] }],
  customBalances: [{ name: '渠道 A', status: 'ok', currency: 'EUR', remaining: -2.5, fetchedAt: now }],
  gatewayQuotas: [{ name: '代理网关', status: 'partial', fetchedAt: now,
    accounts: [{ name: 'a***', provider: 'codex', status: 'ok', windows: [{ name: '5h', percent: 37 }] }] }],
  history: Array.from({ length: 10 }, (_, index) => ({ date: '2026-10-' + String(19 - index).padStart(2, '0'),
    apiCost: .1, totalTokens: 100 })),
})

test('HarmonyOS normalizes context composition without inventing missing categories', () => {
  const timeline = api.readContextTimeline(head)
  assert.equal(timeline.total, 31300)
  assert.deepEqual(timeline.categories.map(row => row.key),
    ['system', 'tools', 'user', 'inject', 'skill', 'assistant', 'tool'])
  assert.equal(timeline.partial, false)
  assert.equal(timeline.counts.compactions, 2)
  assert.equal(timeline.detailRev, 7)

  const partial = api.readContextTimeline({ current: { total: 100, system: 10 }, model: 'm' })
  assert.equal(partial.partial, true)
  assert.deepEqual(partial.categories.map(row => [row.key, row.tokens]), [['system', 10]])
  assert.equal(api.readContextTimeline({ current: { total: 100 } }), undefined)
  assert.equal(api.readContextTimeline({ current: { total: '100', system: 1 } }), undefined)
  assert.equal(api.readContextTimeline({ current: { total: 100, system: -1 } }), undefined)
  assert.equal(api.readContextTimeline({ current: { total: 100, system: 1.5 } }), undefined)
  assert.equal(api.readContextTimeline({ unsupported: true }).unsupported, true)
  assert.equal(api.readContextTimeline(undefined), undefined)

  const hostile = api.readContextTimeline({ ...head, model: 'bad\nname' })
  assert.equal(hostile.model, '')
  const long = api.readContextTimeline({ ...head, model: 'x'.repeat(200) })
  assert.equal(long.model, '')
})

test('HarmonyOS bounds context changes and keeps only supported change kinds', () => {
  const events = []
  for (let index = 0; index < 700; index++) {
    events.push({ kind: index % 2 === 0 ? 'inject' : 'prune', time: now - index, tokens: index })
  }
  const timeline = api.readContextTimeline({ ...head, events })
  assert.equal(timeline.events.length, 500)
  assert.ok(timeline.events.every(row => row.kind === 'inject' || row.kind === 'prune'))
  assert.equal(api.contextChangeLabel('compaction'), '压缩')
  assert.equal(api.contextCategoryLabel('tool'), '工具结果')
})

test('HarmonyOS occupies the context with the official projection and matches detail revisions', () => {
  const inline = { ...head, events: changes }
  delete inline.detailRev
  const insight = api.composeContext(api.readContextTimeline(inline), undefined,
    { pressureTokens: 38000, contextWindow: 128000 })
  assert.equal(insight.occupied, 38000)
  assert.equal(insight.window, 128000)
  assert.ok(Math.abs(insight.percent - 29.6875) < 1e-9)
  assert.equal(insight.events.length, 3)
  assert.equal(insight.eventsComplete, true)

  const headOnly = api.composeContext(api.readContextTimeline(head), undefined)
  assert.equal(headOnly.eventsComplete, false)
  assert.equal(headOnly.events.length, 0)

  const merged = api.composeContext(api.readContextTimeline(head), api.readContextDetail(detail))
  assert.equal(merged.events.length, 3)
  assert.equal(merged.eventsComplete, true)
  assert.equal(merged.source, 'dsh-context / DSH')

  const staleRevision = { ok: true, value: { ...detail.value, rev: 6 } }
  const mismatched = api.composeContext(api.readContextTimeline(head), api.readContextDetail(staleRevision))
  assert.equal(mismatched.eventsComplete, false)
  assert.equal(mismatched.events.length, 0)

  const detailOnly = api.composeContext(undefined, api.readContextDetail(detail))
  assert.equal(detailOnly.timeline.total, 31300)
  assert.equal(detailOnly.events.length, 3)
  assert.equal(api.contextDetailMissing({ ok: true, value: null }), true)
  assert.equal(api.contextDetailMissing(detail), false)
  assert.equal(api.contextDetailUnsupported({ ok: true, value: { rev: 1, head: { unsupported: true }, events: [] } }), true)
  assert.equal(api.contextDetailUnsupported(detail), false)
  assert.equal(api.readContextDetail({ ok: true, value: { rev: 7, events: [] } }), undefined)
  assert.equal(api.readContextDetail({ ok: false, value: detail.value }), undefined)
})

test('HarmonyOS keeps cost amounts, quota windows and ledger days separate and bounded', () => {
  const data = api.readCostInsights(costWire())
  assert.equal(data.currency, 'USD')
  assert.equal(data.day, '2026-10-07')
  assert.equal(data.today.apiCost, .72)
  assert.equal(data.today.planEquivalent, .73)
  assert.equal(data.today.totalTokens, 1000)
  assert.equal(data.session.found, true)
  assert.equal(data.session.own.apiCost, .72)
  assert.equal(data.session.subagentCount, 2)
  assert.equal(data.session.subagents.apiCost, .04)
  assert.equal(data.balance.currency, 'CNY')
  assert.equal(data.balance.total, 83.25)
  assert.equal(data.plans[0].windows[0].percent, 24.5)
  assert.equal(data.customBalances[0].remaining, -2.5)
  assert.equal(data.gatewayQuotas[0].status, 'partial')
  assert.equal(data.gatewayQuotas[0].accounts[0].windows[0].percent, 37)
  assert.equal(data.history.length, 7)
  assert.equal(data.history[0].date, '2026-10-13')
  assert.equal(data.history[6].date, '2026-10-19')

  const many = costWire()
  many.plans = Array.from({ length: 30 }, (_, index) => ({ name: 'plan-' + index, status: 'ok',
    windows: Array.from({ length: 12 }, (_, row) => ({ name: 'w-' + row, percent: 10 })) }))
  many.customBalances = Array.from({ length: 60 }, (_, index) => ({ name: 'balance-' + index, status: 'ok', remaining: index }))
  many.gatewayQuotas = Array.from({ length: 25 }, (_, index) => ({ name: 'source-' + index, status: 'ok',
    accounts: Array.from({ length: 20 }, (_, row) => ({ name: 'account-' + row, provider: 'p', status: 'ok', windows: [] })) }))
  many.history = Array.from({ length: 20 }, (_, index) => ({ date: '2026-09-' + String(10 + index).padStart(2, '0'),
    apiCost: .01, totalTokens: 1 }))
  const bounded = api.readCostInsights(many)
  assert.equal(bounded.plans.length, 20)
  assert.equal(bounded.plans[0].windows.length, 8)
  assert.equal(bounded.customBalances.length, 40)
  assert.equal(bounded.gatewayQuotas.length, 20)
  assert.equal(bounded.gatewayQuotas[0].accounts.length, 16)
  assert.equal(bounded.history.length, 7)
  assert.equal(bounded.history[6].date, '2026-09-29')
})

test('HarmonyOS reports invalid cost fields as unknown instead of fabricating zero', () => {
  const raw = costWire()
  raw.today.cost = NaN
  raw.today.apiCost = '12'
  raw.today.tokens = { input: 1, cacheRead: 2 }
  raw.today.totalTokens = 3
  delete raw.session
  raw.balance.status = 'error'
  raw.balance.total = 999
  raw.plans[0].windows[0].percent = 200
  raw.customBalances[0].remaining = Number.POSITIVE_INFINITY
  const data = api.readCostInsights(raw)
  assert.equal(data.today.cost, undefined)
  assert.equal(data.today.apiCost, undefined)
  assert.equal(data.today.planEquivalent, undefined)
  assert.equal(data.today.tokens, undefined)
  assert.equal(data.today.totalTokens, 3)
  assert.equal(data.session, undefined)
  assert.equal(data.balance.total, undefined)
  assert.equal(data.balance.status, 'error')
  assert.equal(data.plans[0].windows[0].percent, undefined)
  assert.equal(data.customBalances[0].remaining, undefined)

  raw.plans[0].status = 'weird'
  raw.customBalances[0].currency = 'usd'
  const statuses = api.readCostInsights(raw)
  assert.equal(statuses.plans[0].status, 'unknown')
  assert.equal(statuses.customBalances[0].currency, '')
})

test('HarmonyOS distinguishes unavailable, not installed, unsupported and invalid cost replies', () => {
  assert.equal(api.costWireStatus(undefined), 'unavailable')
  assert.equal(api.costWireStatus({ ok: false }), 'unavailable')
  assert.equal(api.costWireStatus({ ok: true, schema: 1, available: false, code: 'not-installed' }), 'not-installed')
  assert.equal(api.costWireStatus({ ok: true, schema: 1, available: false, code: 'unsupported' }), 'unsupported')
  assert.equal(api.costWireStatus({ ok: true, schema: 1, available: false, code: 'other' }), 'unavailable')
  assert.equal(api.costWireStatus({ ok: true, schema: 2, available: true, source: 'dsh-cost-meter', currency: 'USD' }), 'unsupported')
  assert.equal(api.costWireStatus({ ok: true, schema: 1, available: true, source: 'other', currency: 'USD' }), 'unsupported')
  assert.equal(api.costWireStatus({ ok: true, schema: 1, available: true, source: 'dsh-cost-meter', currency: 'CNY' }), 'unsupported')
  assert.equal(api.costWireStatus(costWire()), 'ok')
  assert.equal(api.readCostInsights({ ok: true, schema: 1, available: false, code: 'not-installed' }), undefined)

  assert.equal(api.insightsSessionId('session-1'), true)
  assert.equal(api.insightsSessionId(''), false)
  assert.equal(api.insightsSessionId('bad id'), false)
  assert.equal(api.insightsSessionId('bad\nid'), false)
  assert.equal(api.insightsSessionId('x'.repeat(201)), false)
  assert.equal(api.insightsSessionId('x'.repeat(200)), true)
})

test('HarmonyOS formats tokens, money, percentages and time without fake numbers', () => {
  assert.equal(api.insightsTokens(31300), '31,300')
  assert.equal(api.insightsTokens(0), '0')
  assert.equal(api.insightsTokens(undefined), '—')
  assert.equal(api.insightsTokens(-1), '—')
  assert.equal(api.insightsTokens(1.5), '—')
  assert.equal(api.insightsMoney(.5), 'USD 0.5000')
  assert.equal(api.insightsMoney(1, 'EUR', 2), 'EUR 1.00')
  assert.equal(api.insightsMoney(undefined), '—')
  assert.equal(api.insightsMoney(1, 'EU'), '—')
  assert.equal(api.insightsPercent(24.55), '24.6%')
  assert.equal(api.insightsPercent(200), '—')
  assert.equal(api.insightsShare(50, 200), 25)
  assert.equal(api.insightsShare(300, 200), 100)
  assert.equal(api.insightsShare(10, 0), 0)
  assert.equal(api.progressPercent(-3), 0)
  assert.equal(api.progressPercent(175), 100)
  assert.equal(api.insightsTime(0), '—')
  assert.equal(api.insightsTime(undefined), '—')
  assert.notEqual(api.insightsTime(now), '—')
})

function fakeGateway(context = () => detail, cost = () => costWire()) {
  return {
    contextCalls: [],
    costCalls: [],
    async insightsContext(sessionId) {
      this.contextCalls.push(sessionId)
      return context(sessionId)
    },
    async insightsCost(sessionId) {
      this.costCalls.push(sessionId)
      return cost(sessionId)
    },
  }
}

test('HarmonyOS keeps the previous context snapshot when a later read fails', async () => {
  let ctx = () => detail
  let cost = () => costWire()
  const gateway = fakeGateway(() => ctx(), () => cost())
  const service = new api.Insights(gateway)
  const first = await service.readContext('session-1')
  assert.equal(first.status, 'ok')
  assert.equal(first.insight.events.length, 3)
  assert.equal(first.stale, false)

  ctx = () => { throw new GatewayError('上下文读取失败', false, 502) }
  const failed = await service.readContext('session-1')
  assert.equal(failed.status, 'unavailable')
  assert.equal(failed.stale, true)
  assert.equal(failed.insight.events.length, 3)
  assert.match(failed.error, /上下文读取失败/)

  const loaded = await service.readCost('session-1')
  assert.equal(loaded.status, 'ok')
  assert.equal(loaded.data.today.apiCost, .72)

  cost = () => { throw new GatewayError('费用读取失败', false, 502) }
  const broken = await service.readCost('session-1')
  assert.equal(broken.status, 'unavailable')
  assert.equal(broken.stale, true)
  assert.equal(broken.data.today.apiCost, .72)
})

test('HarmonyOS maps denied, missing and invalid reads without issuing writes', async () => {
  const gateway = fakeGateway(() => { throw new GatewayError('网关拒绝了访问，请核对令牌或设备权限。', true, 403) },
    () => { throw new GatewayError('网关返回 HTTP 404。', true, 404) })
  const service = new api.Insights(gateway)
  const denied = await service.readContext('session-1')
  assert.equal(denied.status, 'denied')
  assert.equal(gateway.contextCalls.length, 1)

  const missingCost = await service.readCost('session-1')
  assert.equal(missingCost.status, 'not-installed')

  const invalid = await service.readContext('bad id')
  assert.equal(invalid.status, 'invalid')
  assert.equal(gateway.contextCalls.length, 1)
})

test('HarmonyOS coalesces concurrent reads per channel and supports the host overview', async () => {
  let finishContext
  const gateway = fakeGateway(() => new Promise(resolve => { finishContext = resolve }))
  const service = new api.Insights(gateway)
  const pending = service.readContext('session-1')
  const busy = await service.readContext('session-1')
  assert.equal(busy.status, 'busy')
  finishContext(detail)
  const done = await pending
  assert.equal(done.status, 'ok')

  const overview = await service.readCost('')
  assert.equal(overview.status, 'ok')
  assert.deepEqual(gateway.costCalls, [''])
})

test('HarmonyOS uses an inline projection without a follow-up detail request', async () => {
  const gateway = fakeGateway()
  const service = new api.Insights(gateway)
  const inline = { ...head, events: changes }
  delete inline.detailRev
  const read = await service.readContext('session-1', { values: { contextTimeline: inline,
    contextPressure: { pressureTokens: 30000, contextWindow: 128000 } } })
  assert.equal(read.status, 'ok')
  assert.equal(read.insight.occupied, 30000)
  assert.equal(read.insight.events.length, 3)
  assert.equal(gateway.contextCalls.length, 0)
})

test('HarmonyOS reports changed projections instead of mixing old changes into a new revision', async () => {
  const gateway = fakeGateway(() => ({ ok: true, value: { ...detail.value, rev: 8 } }))
  const service = new api.Insights(gateway)
  const read = await service.readContext('session-1', { values: { contextTimeline: head } })
  assert.equal(read.status, 'changed')
  assert.equal(read.insight.events.length, 0)
  assert.equal(read.insight.total ?? read.insight.timeline.total, 31300)
  assert.equal(gateway.contextCalls.length, 1)
})

test('HarmonyOS reports an unsupported context detail instead of a generic failure', async () => {
  const gateway = fakeGateway(() => ({ ok: true, value: { rev: 1, head: { unsupported: true }, events: [] } }))
  const service = new api.Insights(gateway)
  const read = await service.readContext('session-1')
  assert.equal(read.status, 'unsupported')
  assert.equal(read.insight, undefined)
})

test('HarmonyOS leaves the page closed state and cached reads deterministic', async () => {
  const gateway = fakeGateway()
  const service = new api.Insights(gateway)
  await service.readCost('')
  service.close()
  const closed = await service.readCost('')
  assert.equal(closed.status, 'unavailable')
  assert.equal(closed.stale, true)
  assert.ok(closed.data)
  assert.equal(gateway.costCalls.length, 1)
})

test('HarmonyOS reuses the existing read-only gateway routes with bounded responses', () => {
  const gateway = fs.readFileSync(path.join(root, 'services/Gateway.ets'), 'utf8')
  const context = gateway.slice(gateway.indexOf('async insightsContext('), gateway.indexOf('async insightsCost('))
  const cost = gateway.slice(gateway.indexOf('async insightsCost('), gateway.indexOf('async pluginState('))
  assert.match(context, /'\/api\/dsh-context\/detail'/)
  assert.match(context, /http\.RequestMethod\.POST/)
  assert.match(context, /25000/)
  assert.match(context, /512 \* 1024/)
  assert.match(cost, /'\/remote\/api\/insights\/cost'/)
  assert.match(cost, /http\.RequestMethod\.GET/)
  assert.match(cost, /25000/)
  assert.match(cost, /512 \* 1024/)
  assert.doesNotMatch(cost, /http\.RequestMethod\.POST/)
})

test('HarmonyOS exposes host and session insights entries and mounts the page', () => {
  const index = fs.readFileSync(path.join(root, 'pages/Index.ets'), 'utf8')
  const nav = fs.readFileSync(path.join(root, 'services/PrimaryNav.ets'), 'utf8')
  // 主机洞察入口收进会话页侧栏：id 仍由 PrimaryNav 的 SIDEBAR_GROUPS 提供，页面按 entry.controlId 渲染。
  assert.match(nav, /controlId: 'open_insights'/)
  assert.match(index, /ForEach\(SIDEBAR_GROUPS, \(group: SidebarGroupDef\) =>/)
  assert.match(index, /controlId: entry\.controlId/)
  assert.doesNotMatch(index, /id\('open_insights'\)/, 'the host insights id must not be duplicated on the page')
  assert.match(index, /id\('open_session_insights'\)/)
  assert.match(index, /InsightsPage\(\{ connection: this\.gateway\.connection/)
  assert.match(index, /sessionId: this\.insightsSessionId/)
})
