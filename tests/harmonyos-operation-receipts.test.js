'use strict'

// 操作回执（第三轮 Agent E）：纯逻辑在 Node 中执行，源码断言核对发起处、持久化、
// 恢复与「结果不明只查询、不重发」的边界。

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = file => readFileSync(join(root, file), 'utf8')
const load = async file => import('data:text/javascript,' +
  encodeURIComponent(stripTypeScriptTypes(read(file))))

const NOW = 1700000000000
const ID = '83474562-dad3-4dbd-8a50-ef05efb114e3'
const ID_B = '83474562-dad3-4dbd-8a50-ef05efb114e4'
const uuid = index => '83474562-dad3-4dbd-8a50-' + String(index).padStart(12, '0')
const intent = '0123456789abcdef'

const receipt = (over = {}) => ({
  id: ID,
  hostId: 'host-a',
  sessionId: 'session-1',
  method: 'session.prompt',
  intent: intent,
  phase: 'pending',
  createdAt: NOW - 1000,
  updatedAt: NOW - 1000,
  lastError: '',
  ...over
})

const wire = (over = {}) => JSON.stringify({
  id: ID,
  method: 'session.prompt',
  phase: 'complete',
  result: { result: { ok: true, value: {} } },
  ...over
})

test('HarmonyOS operation receipts accept only well-formed ids, methods, phases and stamps', async () => {
  const module = await load('services/OperationReceipts.ets')
  assert.equal(module.validOperationId(ID), true)
  assert.equal(module.validOperationId(ID.toUpperCase()), true, 'UUID case is not significant')
  for (const value of ['', ID + '\n', '../etc/passwd', '83474562-dad3-4dbd-8a50-ef05efb114e', 'z'.repeat(36), 42, null]) {
    assert.equal(module.validOperationId(value), false, String(value) + ' must not be an operation id')
  }
  for (const method of ['session.prompt', 'session.create', 'session.fork', 'session.continue',
    'schedule.create', 'schedule.edit', 'schedule.run', 'goal.pause', 'session.rename']) {
    assert.equal(module.validOperationMethod(method), true, method + ' is part of the mainline write set')
  }
  for (const method of ['session.delete', 'goal.unknown', '', 'session.prompt ', null]) {
    assert.equal(module.validOperationMethod(method), false, String(method) + ' must be rejected')
  }
  assert.equal(module.recordedOperationMethod('session.prompt'), true)
  assert.equal(module.recordedOperationMethod('session.create'), true)
  for (const method of ['session.fork','session.continue','session.selectModel','session.rename','session.updateQueue','schedule.run','goal.pause','workspace.create']) {
    assert.equal(module.recordedOperationMethod(method), true)
  }
  assert.equal(module.recordedOperationMethod('session.unknown'), false)
  for (const phase of ['pending', 'completed', 'failed', 'unknown']) {
    assert.equal(module.validOperationPhase(phase), true)
  }
  for (const phase of ['running', 'complete', 'rejected', '', null]) {
    assert.equal(module.validOperationPhase(phase), false, String(phase) + ' is not a local phase')
  }
  assert.equal(module.validOperationHostId('host-a'), true)
  assert.equal(module.validOperationHostId(''), false)
  assert.equal(module.validOperationHostId('host\nb'), false)
  assert.equal(module.validOperationSessionId(''), true, 'session.create has no session yet')
  assert.equal(module.validOperationSessionId('s\u0000x'), false)
})

test('HarmonyOS operation intent is stable per method, session and payload', async () => {
  const module = await load('services/OperationReceipts.ets')
  const first = module.operationIntent('session.prompt', 'session-1', '{"text":"hi"}')
  assert.match(first, /^[0-9a-f]{16}$/)
  assert.equal(module.operationIntent('session.prompt', 'session-1', '{"text":"hi"}'), first)
  assert.notEqual(module.operationIntent('session.create', 'session-1', '{"text":"hi"}'), first)
  assert.notEqual(module.operationIntent('session.prompt', 'session-2', '{"text":"hi"}'), first)
  assert.notEqual(module.operationIntent('session.prompt', 'session-1', '{"text":"bye"}'), first)

  const created = module.beginOperationReceipt('host-a', 'session-1', 'session.prompt', first, ID, NOW)
  assert.deepEqual(created, receipt({ intent: first, createdAt: NOW, updatedAt: NOW }))
  assert.equal(module.beginOperationReceipt('', 'session-1', 'session.prompt', first, ID, NOW), undefined)
  assert.equal(module.beginOperationReceipt('host-a', 'session-1', 'session.fork', first, ID, NOW).method, 'session.fork')
  assert.equal(module.beginOperationReceipt('host-a', 'session-1', 'unknown', first, ID, NOW), undefined)
  assert.equal(module.beginOperationReceipt('host-a', 's\n1', 'session.prompt', first, ID, NOW), undefined)
  assert.equal(module.beginOperationReceipt('host-a', 'session-1', 'session.prompt', first, 'bad', NOW), undefined)
  assert.equal(module.beginOperationReceipt('host-a', 'session-1', 'session.prompt', 'bad', ID, NOW), undefined)
  assert.equal(module.beginOperationReceipt('host-a', 'session-1', 'session.prompt', first, ID, 0), undefined)
})

test('HarmonyOS receipts drop invalid rows, expired rows and foreign hosts, and never leak A into B', async () => {
  const module = await load('services/OperationReceipts.ets')
  const valid = receipt()
  const other = receipt({ id: ID_B })
  assert.deepEqual(module.readOperationReceipts(JSON.stringify([valid, other]), 'host-a', NOW), [other, valid].sort((a, b) =>
    b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)))
  assert.deepEqual(module.readOperationReceipts(JSON.stringify([valid]), 'host-b', NOW), [],
    'a record saved for host A is not restored into host B')

  const invalid = [
    receipt({ id: 'bad' }),
    receipt({ method: 'session.fork' }),
    receipt({ phase: 'running' }),
    receipt({ intent: 'xyz' }),
    receipt({ createdAt: 0 }),
    receipt({ createdAt: NOW + 120000 }),
    receipt({ updatedAt: NOW - 5000 }),
    receipt({ updatedAt: NOW + 120000 }),
    receipt({ createdAt: NOW - module.OPERATION_RECEIPT_TTL }),
    receipt({ lastError: 'x'.repeat(module.OPERATION_LAST_ERROR_LIMIT + 1) }),
    receipt({ sessionId: 'bad\u0001id' }),
    receipt({ hostId: 'host-b' }),
  ]
  assert.deepEqual(module.readOperationReceipts(JSON.stringify([valid, ...invalid]), 'host-a', NOW), [valid])
  assert.deepEqual(module.readOperationReceipts('{not json', 'host-a', NOW), [])
  assert.deepEqual(module.readOperationReceipts('null', 'host-a', NOW), [])
  assert.deepEqual(module.readOperationReceipts('{}', 'host-a', NOW), [])
  assert.deepEqual(module.readOperationReceipts('', 'host-a', NOW), [])
  assert.deepEqual(module.readOperationReceipts(JSON.stringify([valid]), '', NOW), [])

  const duplicateOlder = receipt({ phase: 'unknown', updatedAt: NOW - 500 })
  const duplicateNewer = receipt({ phase: 'completed', updatedAt: NOW - 100 })
  assert.deepEqual(module.readOperationReceipts(JSON.stringify([duplicateOlder, duplicateNewer]), 'host-a', NOW),
    [receipt({ phase: 'completed', updatedAt: NOW - 100 })])

  const many = Array.from({ length: module.OPERATION_RECEIPT_LIMIT + 1 }, (_, index) =>
    receipt({ id: uuid(index) }))
  assert.deepEqual(module.readOperationReceipts(JSON.stringify(many), 'host-a', NOW), [],
    'more than the supported number of rows is treated as corrupt')

  assert.deepEqual(module.sessionOperationReceipts([valid, receipt({ id: ID_B, sessionId: 'session-2' })], 'session-2'),
    [receipt({ id: ID_B, sessionId: 'session-2' })])
  assert.deepEqual(module.sessionOperationReceipts([valid], ''), [])
})

test('HarmonyOS receipt trimming keeps 24h and 100 rows, newest first', async () => {
  const module = await load('services/OperationReceipts.ets')
  const rows = Array.from({ length: 120 }, (_, index) => receipt({
    id: uuid(index), createdAt: NOW - 120000 + index * 1000, updatedAt: NOW - 120000 + index * 1000
  }))
  rows.push(receipt({ id: uuid(500), createdAt: NOW - module.OPERATION_RECEIPT_TTL - 1,
    updatedAt: NOW - module.OPERATION_RECEIPT_TTL - 1 }))
  const trimmed = module.trimOperationReceipts(rows, NOW)
  assert.equal(trimmed.length, module.OPERATION_RECEIPT_LIMIT)
  assert.equal(trimmed[0].id, uuid(119), 'the newest record comes first')
  assert.equal(trimmed[trimmed.length - 1].id, uuid(20), 'the oldest 20 rows are dropped')
  assert.equal(trimmed.some(row => row.id === uuid(500)), false, 'expired records are not persisted')
  assert.deepEqual(module.trimOperationReceipts([], NOW), [])
  assert.deepEqual(module.trimOperationReceipts(null, NOW), [])
  assert.deepEqual(module.trimOperationReceipts([receipt()], 0), [])
})

test('HarmonyOS receipt restore merges by id without mixing hosts or losing the newest phase', async () => {
  const module = await load('services/OperationReceipts.ets')
  const stored = [receipt({ phase: 'unknown', updatedAt: NOW - 900 }),
    receipt({ id: ID_B, sessionId: 'session-2', hostId: 'host-b' })]
  const current = [receipt({ phase: 'completed', updatedAt: NOW - 100 })]
  const merged = module.mergeOperationReceipts(current, stored, NOW)
  assert.deepEqual(merged, [receipt({ phase: 'completed', updatedAt: NOW - 100 }),
    receipt({ id: ID_B, sessionId: 'session-2', hostId: 'host-b' })])
  assert.equal(merged.find(row => row.id === ID_B).hostId, 'host-b',
    'host B keeps its own record in the raw merge; the page/list is filtered by host elsewhere')
  assert.deepEqual(module.mergeOperationReceipts([], [], NOW), [])
})

test('HarmonyOS receipt outcomes settle records and stop querying completed or failed ones', async () => {
  const module = await load('services/OperationReceipts.ets')
  const pending = [receipt({ phase: 'pending' }), receipt({ id: ID_B })]
  const settled = module.applyOperationOutcome(pending, ID, { phase: 'completed' }, NOW)
  assert.deepEqual(settled[0], receipt({ phase: 'completed', updatedAt: NOW, lastError: '' }))
  assert.deepEqual(settled[1], pending[1])
  assert.equal(module.operationQueryable(settled[0]), false, 'a completed operation is never queried again')
  assert.equal(module.operationQueryable(pending[0]), true)

  const uncertain = module.applyOperationOutcome(pending, ID,
    { phase: 'unknown', detail: 'network down' }, NOW)
  assert.equal(uncertain[0].phase, 'unknown')
  assert.equal(uncertain[0].lastError, 'network down')
  assert.equal(module.operationQueryable(uncertain[0]), true, 'an unknown result stays queryable')

  const failed = module.applyOperationOutcome(pending, ID, { phase: 'failed', detail: 'rejected' }, NOW)
  assert.equal(failed[0].phase, 'failed')
  assert.equal(module.operationQueryable(failed[0]), false)

  const stale = module.applyOperationOutcome([receipt({ phase: 'unknown', lastError: 'network down' })], ID,
    { phase: 'pending' }, NOW)
  assert.equal(stale[0].lastError, '', 'a host-confirmed pending answer clears the old network error')

  assert.deepEqual(module.applyOperationOutcome(pending, 'bad', { phase: 'completed' }, NOW), pending)
  assert.deepEqual(module.applyOperationOutcome(pending, ID, { phase: 'running' }, NOW), pending)
  assert.deepEqual(module.applyOperationOutcome(pending, uuid(9), { phase: 'completed' }, NOW), pending)

  assert.deepEqual(module.forgetOperationReceipt(pending, ID), [pending[1]])
  assert.deepEqual(module.forgetOperationReceipt(pending, uuid(9)), pending)
})

test('HarmonyOS receipt restore only picks up unresolved records, newest first and bounded', async () => {
  const module = await load('services/OperationReceipts.ets')
  const rows = [
    receipt({ id: uuid(1), phase: 'completed' }),
    receipt({ id: uuid(2), phase: 'failed' }),
    receipt({ id: uuid(3), phase: 'unknown', createdAt: NOW - 3000, updatedAt: NOW - 3000 }),
    receipt({ id: uuid(4), phase: 'pending', createdAt: NOW - 1000, updatedAt: NOW - 1000 }),
    receipt({ id: uuid(5), phase: 'unknown', createdAt: NOW - 5000, updatedAt: NOW - 5000 }),
  ]
  assert.deepEqual(module.restorableOperationReceipts(rows).map(row => row.id), [uuid(4), uuid(3), uuid(5)])
  assert.deepEqual(module.restorableOperationReceipts(rows, 1).map(row => row.id), [uuid(4)])
  assert.deepEqual(module.restorableOperationReceipts(rows, 0).map(row => row.id), [uuid(4), uuid(3), uuid(5)])
  assert.deepEqual(module.restorableOperationReceipts([], 3), [])
  assert.deepEqual(module.restorableOperationReceipts(rows.filter(row => row.phase === 'completed')), [])
})

test('HarmonyOS maps a missing gateway receipt to unknown instead of a retryable failure', async () => {
  const module = await load('services/OperationReceipts.ets')
  const missing = module.operationOutcome(ID, 'session.prompt', 404, JSON.stringify({ error: 'operation-not-found' }))
  assert.equal(missing.phase, 'unknown')
  assert.equal(missing.receiptMissing, true)
  const bare404 = module.operationOutcome(ID, 'session.prompt', 404, 'not json')
  assert.equal(bare404.phase, 'unknown')
  assert.equal(bare404.receiptMissing, undefined)

  assert.deepEqual(module.operationOutcome(ID, 'session.prompt', 200, wire()), { phase: 'completed' })
  assert.equal(module.operationOutcome(ID, 'session.prompt', 200,
    wire({ result: { result: { ok: true, value: { accepted: true } } } })).phase, 'completed')
  const completeFailure = module.operationOutcome(ID, 'session.prompt', 200,
    wire({ result: { result: { ok: false, error: { message: 'invalid payload' } } } }))
  assert.equal(completeFailure.phase, 'failed')
  assert.match(completeFailure.detail, /invalid payload/)
  const rejected = module.operationOutcome(ID, 'session.prompt', 200,
    wire({ phase: 'rejected', result: { result: { ok: false, error: { message: 'session/busy' } } } }))
  assert.equal(rejected.phase, 'failed')
  assert.match(rejected.detail, /session\/busy/)
  assert.equal(module.operationOutcome(ID, 'session.prompt', 200, wire({ phase: 'running' })).phase, 'pending')
  assert.equal(module.operationOutcome(ID, 'session.prompt', 200, wire({ phase: 'unknown' })).phase, 'unknown')
  assert.equal(module.operationOutcome(ID, 'session.prompt', 200, wire({ id: ID_B })).phase, 'unknown',
    'a mismatched receipt id is not accepted')
  assert.equal(module.operationOutcome(ID, 'session.prompt', 200, wire({ method: 'session.create' })).phase, 'unknown')
  assert.equal(module.operationOutcome(ID, 'session.prompt', 200, wire({ phase: 'weird' })).phase, 'unknown')
  assert.equal(module.operationOutcome(ID, 'session.prompt', 200, 'not json').phase, 'unknown')
  assert.equal(module.operationOutcome(ID, 'session.prompt', 500, '').phase, 'unknown')
  const badRequest = module.operationOutcome(ID, 'session.prompt', 400, JSON.stringify({ error: 'bad request' }))
  assert.equal(badRequest.phase, 'failed')
  assert.match(badRequest.detail, /bad request/)
})

test('HarmonyOS receipt labels and warnings stay explicit about checking before resending', async () => {
  const module = await load('services/OperationReceipts.ets')
  assert.equal(module.operationPhaseLabel('pending'), '处理中')
  assert.equal(module.operationPhaseLabel('completed'), '已完成')
  assert.equal(module.operationPhaseLabel('failed'), '失败/已拒绝')
  assert.equal(module.operationPhaseLabel('unknown'), '结果不明')
  assert.equal(module.operationMethodLabel('session.prompt'), '发送消息')
  assert.equal(module.operationMethodLabel('session.create'), '新建会话')
  assert.equal(module.operationMethodLabel('session.fork'), '创建分支')
  assert.equal(module.operationMethodLabel('schedule.run'), '主机自动化')
  assert.equal(module.operationAgeLabel(NOW - 30000, NOW), '刚刚')
  assert.equal(module.operationAgeLabel(NOW - 5 * 60000, NOW), '5 分钟前')
  assert.equal(module.operationAgeLabel(NOW - 2 * 3600000, NOW), '2 小时前')
  assert.equal(module.operationAgeLabel(NOW - 3 * 86400000, NOW), '3 天前')
  assert.equal(module.operationAgeLabel(0, NOW), '时间未知')
  assert.match(module.OPERATION_UNCERTAIN_TEXT, /操作可能已生效/)
  assert.match(module.OPERATION_UNCERTAIN_TEXT, /核对会话/)
  assert.match(module.OPERATION_NO_RESEND_TEXT, /不会自动重发/)
  assert.match(module.OPERATION_STORAGE_TEXT, /100 条/)
  assert.match(module.OPERATION_STORAGE_TEXT, /24 小时/)
  assert.match(module.OPERATION_STORAGE_TEXT, /切换主机不会串用/)
  assert.match(module.OPERATION_UNSUPPORTED_TEXT, /不支持操作回执查询/)
})

test('HarmonyOS gateway queries a receipt with GET only and maps a 404 to unknown', () => {
  const gateway = read('services/Gateway.ets')
  assert.doesNotMatch(read('services/OperationReceipts.ets'), /from '@kit/, 'the pure logic must stay Node-loadable')
  assert.match(gateway, /import \{ OperationOutcome, operationOutcome, validOperationId, validOperationMethod \}/)
  const query = gateway.slice(gateway.indexOf('async operationResult('), gateway.indexOf('async workspaceRegistry('))
  assert.match(query, /\/api\/operations\?id=/)
  assert.match(query, /http\.RequestMethod\.GET/)
  assert.doesNotMatch(query, /http\.RequestMethod\.POST/, 'receipt recovery must never POST the operation again')
  assert.match(query, /operationOutcome\(id, method, status/)
  assert.match(query, /validOperationId\(id\)/)
  assert.match(query, /this\.receipts/)

  const write = gateway.slice(gateway.indexOf('private async write<T>'))
  assert.equal((write.match(/http\.RequestMethod\.POST/g) || []).length, 1, 'Gateway.write POSTs exactly once')
  assert.equal((write.match(/await onReceipt\(id\)/g) || []).length, 1,
    'the operation id is handed over before the single POST')
})

test('HarmonyOS persists session.prompt and session.create receipts before the single submit', () => {
  const store = read('services/ConnectionStore.ets')
  assert.match(store, /remote_operation_receipts/)
  assert.match(store, /async loadOperationReceipts\(hostId: string\)/)
  assert.match(store, /async saveOperationReceipts\(hostId: string, rows: OperationReceipt\[\]\)/)
  assert.match(store, /readOperationReceipts\(value, hostId\)/)
  assert.match(store, /trimOperationReceipts\(rows\)/)

  const index = read('pages/Index.ets')
  assert.match(index, /import \{ OperationReceiptsPage \}/)
  const send = index.slice(index.indexOf('private async send('), index.indexOf('private activeSlash()'))
  assert.equal((send.match(/gateway\.send\(/g) || []).length, 1, 'a prompt is submitted exactly once')
  assert.match(send, /recordOperationStart\(hostId, session\.sessionId, 'session\.prompt'/)
  assert.match(send, /settleOperationReceipt\(hostId, operationId/)
  assert.match(send, /phase: 'unknown'/)
  const create = index.slice(index.indexOf('private async createSession('), index.indexOf('private openPending('))
  assert.equal((create.match(/gateway\.create\(/g) || []).length, 1, 'a session is created exactly once')
  assert.match(create, /recordOperationStart\(hostId, '', 'session\.create'/)
  assert.match(create, /settleOperationReceipt\(hostId, operationId/)
  assert.match(create, /不会自动重发/)

  // 恢复：连接成功与回到前台都只查询，主机移除时清理对应桶。
  assert.match(index, /loadOperationReceipts\(saved\.id\)/)
  assert.match(index, /restoreOperationReceipts\(gateway, saved\.id\)/)
  assert.match(index, /restoreOperationReceipts\(this\.gateway, this\.activeHostId\)/)
  assert.match(index, /saveOperationReceipts\(id, \[\]\)/)
  assert.match(index, /settleOperationReceipt\(hostId, row\.id, \{ phase: row\.phase,/)
  // 入口与页面：结果不明时可查看回执，但页面只查询。
  assert.match(index, /OperationReceiptsPage\(\{ gateway: this\.gateway, hostId: this\.activeHostId/)
  assert.match(index, /open_operation_receipts|OPERATION_RECEIPTS_ENTRY/)
  assert.match(index, /prompt_view_receipt/)
  assert.match(index, /create_view_receipt/)
  assert.match(index, /openOperationReceipts\(this\.receiptId\)/)
  assert.match(index, /不会自动重发/)

  const page = read('components/OperationReceiptsPage.ets')
  assert.doesNotMatch(page, /\.send\(|\.create\(/, 'the receipts page has no resubmit path')
  assert.match(page, /operationQueryable/)
  assert.match(page, /OPERATION_NO_RESEND_TEXT/)
  assert.match(page, /gateway\.supportsOperations/)
  assert.match(page, /query_operation_receipt/)
  assert.match(page, /dismiss_operation_receipt/)
  assert.match(page, /onQuery: \(row: OperationReceipt\) => Promise<OperationOutcome>/)

  const nav = read('services/PrimaryNav.ets')
  assert.match(nav, /export const OPERATION_RECEIPTS_ENTRY/)
  assert.match(nav, /controlId: 'open_operation_receipts'/)
})

test('HarmonyOS keeps fork, continuation and schedule receipts on their existing stored formats', async () => {
  const nav = await load('services/PrimaryNav.ets')
  assert.ok(nav.moreControlIds().includes('open_operation_receipts'))
  assert.equal(nav.moreEntryByKey('operations').needsHost, true)
  assert.equal(nav.moreEntryByKey('operations').allowBusy, true)
  assert.deepEqual(nav.MORE_GROUPS.map(group => group.key), ['host', 'extend', 'settings'],
    'the new entry stays outside MORE_GROUPS like APPEARANCE_ENTRY')
  assert.equal(nav.moreEntryEnabled(nav.moreEntryByKey('operations'),
    { connected: true, hostReady: true, sending: true }), true, 'receipts stay readable while sending')
  assert.equal(nav.moreEntryEnabled(nav.moreEntryByKey('operations'),
    { connected: true, hostReady: false, sending: false }), false)

  // 既有三种回执实现没有被复制成第二套协议或第二份存储。
  const continuation = read('services/Continuation.ets')
  assert.match(continuation, /ContinuationReceipt/)
  assert.match(read('services/TurnBranches.ets'), /ForkReceiptReference/)
  assert.match(read('services/HostSchedule.ets'), /ScheduleReference/)
  const store = read('services/ConnectionStore.ets')
  for (const key of ['remote_fork_receipts', 'remote_continuation_receipts', 'remote_schedule_receipts',
    'remote_operation_receipts']) {
    assert.ok(store.includes(key), key + ' keeps its own per-host bucket')
  }
  assert.doesNotMatch(read('services/OperationReceipts.ets'), /session\.fork.*receiptId|schedule\.run.*receiptId/,
    'the new module does not reimplement fork/schedule receipt protocols')
})
