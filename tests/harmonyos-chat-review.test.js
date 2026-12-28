'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = file => readFileSync(join(root, file + '.ets'), 'utf8')
const load = name => import('data:text/javascript,' +
  encodeURIComponent(stripTypeScriptTypes(read('services/' + name))))
const index = read('pages/Index')
const gateway = read('services/Gateway')
const reason = 'Auto review denied tool "shell": personal details'
const http = { RequestMethod: { GET: 'GET', POST: 'POST' } }
class GatewayError extends Error {}

// Exercise the exact transport and selection guards with controlled responses.
function instance(source, from, to, deps = {}) {
  const start = source.indexOf(from)
  const end = to ? source.indexOf(to, start) : source.lastIndexOf('}')
  assert.ok(start >= 0 && end > start, from)
  const implementation = stripTypeScriptTypes('class Fixture {\n' + source.slice(start, end) + '\n}')
  const Fixture = Function(...Object.keys(deps), 'return ' + implementation)(...Object.values(deps))
  return new Fixture()
}

test('Chat settings restore booleans and valid bounded prompts only', async () => {
  const { chatOptions } = await load('ChatReview')
  const baseline = { enterSends: false, showTools: true, prompts: [] }
  assert.deepEqual(chatOptions('{'), baseline)
  assert.deepEqual(chatOptions('{"enterSends":"true","showTools":null}'), baseline)
  const prompts = [null, { title: '', body: 'ignored' }, { title: 'large', body: 'a'.repeat(2001) },
    { title: '\u202etest', body: 'a\nb', stale: 'drop' }]
  assert.deepEqual(chatOptions(JSON.stringify({ enterSends: true, showTools: false, prompts })),
    { enterSends: true, showTools: false, prompts: [{ title: 'test', body: 'a\nb' }] })
  assert.equal(chatOptions(JSON.stringify({ prompts: Array(25).fill(prompts[3]) })).prompts.length, 20)
})

test('Approval events join wire and audit identifiers only in their own session and omit sensitive content', async () => {
  const { addReview, collectReview, readReviewRows } = await load('ChatReview')
  const request = { approvalId: 'wire', toolName: 'shell', callId: 'c', reason, arguments: 'private' }
  const audit = { id: 'audit', toolName: 'shell', callId: 'c', reason }
  let rows = addReview([], 'a', 'approval/requested', request, 10)
  rows = addReview(rows, 'b', 'approval/requested', request, 11)
  assert.equal(addReview(rows, '', 'approval/resolved', { approvalId: 'wire' }, 12), rows)
  rows = collectReview(rows, 'a', 'approval/asked', audit, 12)
  rows = collectReview(rows, 'a', 'approval/decided', { id: 'audit', outcome: 'allowed-once' }, 13)
  rows = addReview(rows, 'a', 'approval/resolved', { approvalId: 'wire' }, 15)
  rows = collectReview(rows, 'a', 'approval/asked', audit, 12)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].wireId, 'wire')
  assert.equal(rows[0].auditId, 'audit')
  assert.equal(rows[0].source, '自动审查')
  assert.deepEqual(rows.map(row => [row.sessionId, row.outcome]), [['a', 'allowed-once'], ['b', 'pending']])
  assert.doesNotMatch(JSON.stringify(rows), /private|personal|reason|arguments|summary/)
  const saved = JSON.stringify(rows.map(row => ({ ...row, summary: 'secret', reason })))
  assert.deepEqual(readReviewRows(saved), rows)
  assert.deepEqual(readReviewRows('{"unexpected":true}'), [])
})

test('Only the recognized auto-rejection message is recorded and history remains bounded', async () => {
  const { collectReview, canSummarize } = await load('ChatReview')
  const text = 'Auto review rejected tool "shell"; its body was not executed: sensitive'
  assert.equal(canSummarize(text), false)
  assert.equal(canSummarize(reason), true)
  const tool = { message: { content: [{ text }] } }
  let rows = collectReview([], 'a', 'tool/result', { result: 'unrelated' }, 10, 1)
  assert.equal(rows.length, 0)
  for (let i = 1; i <= 42; i++) rows = collectReview(rows, 'a', 'tool/result', tool, i, i)
  assert.equal(rows.length, 40)
  assert.equal(rows[0].outcome, 'rejected')
  assert.equal(rows[0].id, 'auto:42')
  assert.equal(rows[39].at, 3)
  assert.doesNotMatch(JSON.stringify(rows), /sensitive/)
})

test('Catalog handles legacy unsupported hosts but rejects permission errors and command injection', async () => {
  const { permissionOptions } = await load('ChatReview')
  const host = instance(gateway, '  async permissions()', '  async listSlashCommands(', { permissionOptions, http, GatewayError })
  host.rpc = async method => {
    assert.equal(method, 'permissionPresets.catalog')
    return { options: ['custom', 'auto', 'safe', 'safe', 'bad arg', 'x\n/send', '/foo', null].map(value => ({ value })) }
  }
  assert.deepEqual((await host.permissions()).map(row => row.value), ['auto', 'safe'])
  host.rpc = async () => { throw Object.assign(new GatewayError('blocked'), { status: 403, code: 'method_not_found' }) }
  await assert.rejects(host.permissions(), /blocked/)
  host.rpc = async () => { throw Object.assign(new GatewayError('legacy'), { status: 404 }) }
  assert.deepEqual((await host.permissions()).map(row => row.value), ['read-only', 'workspace-write', 'danger-full-access'])
  const ui = instance(index, '  private changePermission(', '  private changeDraft(')
  const sent = []
  Object.assign(ui, { active: { sessionId: 'a' }, permissionSession: 'a', gateway: host,
    isActiveReadOnly: () => false, activeSlash: () => false, sendSlash: (...args) => sent.push(args) })
  for (const value of ['custom', 'foo\n/send', '/x', 'a b']) ui.changePermission(value)
  ui.permissionSession = 'other'
  ui.changePermission('auto')
  assert.equal(sent.length, 0)
  ui.permissionSession = 'a'
  ui.changePermission('auto')
  ui.changePermission('auto')
  assert.deepEqual(sent, [[host, ui.active, 'permission', '/permission auto', true]])
})

test('Summary is opt-in, sends only identifiers once, and discards a stale host result', async () => {
  const { canSummarize, permissionOptions } = await load('ChatReview')
  const host = instance(gateway, '  async permissions()', '  async listSlashCommands(', { http, GatewayError, permissionOptions })
  const ui = instance(index, '  private summaryKey(', '  private openPending(', { canSummarize })
  const request = { sessionId: 's', approvalId: 'a', callId: 'c', rpcId: 'r', key: 'k', reviewReason: reason }
  const calls = []
  let settle
  host.request = (...args) => {
    calls.push(args.slice(0, 3))
    return new Promise(resolve => { settle = resolve })
  }
  Object.assign(ui, { gateway: host, selectedPending: 'k', pendingRequests: [request], showPending: true,
    summaries: new Map(), summaryRevision: 0 })
  await ui.generateSummary(request)
  assert.equal(calls.length, 0)
  ui.summaryConfirm = ui.summaryKey(request)
  const inflight = ui.generateSummary(request)
  await ui.generateSummary(request)
  assert.deepEqual(calls, [['/remote/api/approval-summary', 'POST',
    { sessionId: 's', approvalId: 'a', callId: 'c', consent: true }]])
  ui.gateway = {}
  ui.summaries.clear()
  settle({ ok: true, summary: 'private explanation' })
  await inflight
  assert.equal(ui.summaries.size, 0)
  host.request = async () => ({ ok: true, summary: 'x'.repeat(241) })
  await assert.rejects(host.reviewSummary('s', 'a'), /未收到完整摘要/)
})

test('Additional writes persist first and reject mismatched POST receipts using GET only', async () => {
  const { validOperationMethod } = await load('OperationReceipts')
  const id = '83474562-dad3-4dbd-8a50-ef05efb114e3'
  const method = 'session.updateQueue'
  const host = instance(gateway, '  private async write<T>', '', {
    util: { generateRandomUUID: () => id }, http, GatewayError, validOperationMethod, setTimeout: callback => callback()
  })
  host.receipts = true
  const events = []
  host.onWriteStart = async (...args) => events.push(args.slice(0, 3))
  host.onWriteFinish = (key, outcome) => events.push([key, outcome.phase])
  host.unwrap = result => result
  host.request = async (route, verb) => {
    assert.equal(route, '/api/operations?id=' + id)
    events.push(verb)
    return { id, phase: 'complete', method: verb === 'POST' ? 'session.cancel' : method, result: verb }
  }
  assert.equal(await host.write(method, { sessionId: 's' }, () => {}), 'GET')
  assert.deepEqual(events, [[id, method, 's'], 'POST', 'GET', [id, 'completed']])
  events.length = 0
  host.request = async (_, verb) => { events.push(verb); return { id, method, phase: 'unknown' } }
  await assert.rejects(host.write(method, { sessionId: 's' }, () => {}), /待确认/)
  assert.deepEqual(events, [[id, method, 's'], 'POST', [id, 'unknown']])
  host.onWriteStart = async () => { throw Error('cannot persist') }
  events.length = 0
  await assert.rejects(host.write(method, {}, () => {}), /cannot persist/)
  assert.deepEqual(events, [])
})

test('Task notice uses an observed terminal sequence only and validates it at launch', async () => {
  const { parseTaskNotice } = await load('PendingNoticeTarget')
  const { TaskReminders } = await load('TaskReminders')
  const tracker = new TaskReminders()
  tracker.seed('s', true)
  tracker.mux('s', 'turn/end', 17, 'normal')
  assert.equal(tracker.host('s', 'host/session-status', false).eventSeq, 17)
  tracker.seed('another', true)
  assert.equal(tracker.host('another', 'host/session-status', false).eventSeq, undefined)
  const parse = eventSeq => parseTaskNotice(JSON.stringify({
    hostId: 'h', sessionId: 's', kind: 'task', eventSeq, expiresAt: 102
  }), 100)
  assert.equal(parse(17).eventSeq, 17)
  assert.equal(parse(undefined).kind, 'task')
  for (const seq of ['17', 0, -1, 1.5, 2 ** 53]) assert.equal(parse(seq), undefined)
})

test('Task focus follows an exact older event and drops stale history after host switch', async () => {
  const ui = instance(index, '  private async locateTaskEvent(', '  private async refreshHistory(',
    { setTimeout: handler => handler(), ROW_KIND_ENDING: 'ending', ScrollAlign: { CENTER: 'center' } })
  const selected = []
  const first = { events: [{ event: { seq: 99, type: 'turn/end' } }], hasMore: true }
  const earlier = { events: [{ event: { seq: 17, type: 'goal/completed' } }] }
  const host = { history: async (session, before) => { assert.equal(before, 99); return earlier } }
  Object.assign(ui, { gateway: host, active: {}, historyGeneration: 1, taskAnchorRequest: 17,
    refreshChatSpine() {}, queueChatRows() {}, applyHistory() {}, chatListPrefix: () => 2,
    chatSource: { indexOfRow: (seq, type) => seq === 17 && type === 'ending' ? 3 : -1 },
    scroller: { scrollToIndex: (...args) => selected.push(args) } })
  await ui.locateTaskEvent(host, ui.active, 1, first)
  assert.deepEqual(selected, [[5, false, 'center']])
  assert.match(ui.taskAnchorLabel, /目标完成/)
  ui.taskAnchorRequest = 17
  ui.taskAnchorSeq = -1
  host.history = async () => { ui.gateway = {}; return earlier }
  await ui.locateTaskEvent(host, ui.active, 1, first)
  assert.equal(ui.taskAnchorSeq, -1)
  assert.equal(selected.length, 1)
  ui.gateway = host
  await ui.locateTaskEvent(host, ui.active, 1, { events: [{ event: { seq: 17, type: 'turn/start' } }] })
  assert.match(ui.searchHistoryStatus, /未找到/)
})
