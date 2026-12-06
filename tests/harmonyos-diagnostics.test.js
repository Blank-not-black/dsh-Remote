'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const DIAGNOSTICS_ETS = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Diagnostics.ets')
const CONNECTION_PAGE_ETS = join(__dirname, '../harmonyos-next/entry/src/main/ets/components/ConnectionStatusPage.ets')
const OH_PACKAGE = join(__dirname, '../harmonyos-next/oh-package.json5')

const source = readFileSync(DIAGNOSTICS_ETS, 'utf8')
const pageSource = readFileSync(CONNECTION_PAGE_ETS, 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

const T0 = Date.parse('2026-12-06T03:00:00.000Z')
const ADDRESS = 'http://192.168.1.9:8787'
const TOKEN = 'Bearer eyJhbGciOiJIUzI1NiJ9.secret-token-value'
const API_KEY = 'sk-live-0123456789abcdef'
const PATH = '/home/user/secret.txt'
const NOTE = '家庭网络主机'
const TALK = '我的数据库密码是 hunter2'
const SENSITIVE = [ADDRESS, TOKEN, API_KEY, PATH, NOTE, TALK, 'Bearer', '192.168', 'hunter2', 'secret-token-value']

function assertClean(value) {
  for (const needle of SENSITIVE) {
    assert.ok(!value.includes(needle), 'report leaked ' + needle)
  }
}

test('HarmonyOS diagnostics strip addresses, tokens, paths and conversation text from report and text', async () => {
  const diagnostics = await load()
  let now = T0
  const log = diagnostics.createDiagnosticsLog({ now: () => now })
  log.record({
    key: 'gateway.health', phase: 'failed', ok: false, durationMs: 1200,
    category: diagnostics.categorizeError({ name: 'NetworkError', message: 'connect ' + ADDRESS + ' ' + TOKEN }),
    method: ADDRESS, channel: 'mux', mode: 'socket',
    detail: PATH, args: { token: TOKEN, prompt: TALK }, conversation: TALK, note: NOTE
  })
  log.record({ key: 'gateway.credential', phase: 'complete', ok: true, method: 'session.prompt', durationMs: 42 })
  now = T0 + 2000
  const synthetic = {
    at: now, key: 'gateway.health', phase: 'failed', ok: false, category: 'network',
    method: ADDRESS, message: 'failed ' + ADDRESS + ' ' + TOKEN, address: ADDRESS, token: TOKEN,
    path: PATH, args: { token: TOKEN, prompt: TALK }, conversation: TALK, note: NOTE, durationMs: 'slow'
  }
  const result = diagnostics.buildDiagnosticsReport({
    now: now,
    clientVersion: ADDRESS,
    buildFingerprint: TOKEN,
    host: { configured: true, note: NOTE, address: ADDRESS, token: TOKEN },
    gateway: { ok: true, version: ADDRESS, upstreamReachable: true, credential: TOKEN, server: ADDRESS },
    events: { mux: ADDRESS, host: 'poll' },
    cache: { bytes: 2 * 1024 * 1024, entries: 4, available: true, path: PATH },
    notifications: { allowed: true, pushReadiness: TOKEN, token: API_KEY },
    records: log.rows().concat([synthetic]),
    dropped: log.dropped,
    address: ADDRESS, token: TOKEN, note: NOTE, conversation: TALK
  })

  assertClean(JSON.stringify(result.data))
  assertClean(result.json)
  assertClean(result.text)
  assert.equal(result.data.clientVersion, 'unknown')
  assert.equal(result.data.buildFingerprint, 'unknown')
  assert.equal(result.data.gateway.credential, 'unknown')
  assert.equal(result.data.gateway.version, undefined)
  assert.equal(result.data.events.mux, 'idle')
  assert.equal(result.data.events.host, 'poll')
  assert.equal(result.data.notifications.pushReadiness, 'unchecked')
  assert.deepEqual(result.data.host, { configured: true })
  assert.equal(result.data.records.length, 3)
  const allowed = ['at', 'key', 'phase', 'method', 'ok', 'durationMs', 'category', 'channel', 'mode']
  for (const record of result.data.records) {
    for (const key of Object.keys(record)) assert.ok(allowed.includes(key), 'unexpected record field ' + key)
  }
  assert.ok(result.data.records.some(record => record.method === 'session.prompt'))
  assert.ok(result.data.records.every(record => record.method !== ADDRESS))
  assert.ok(result.data.records.some(record => record.category === 'network'))
})

test('HarmonyOS diagnostics bound the normal ring and count dropped records', async () => {
  const diagnostics = await load()
  let now = T0
  const log = diagnostics.createDiagnosticsLog({ now: () => now })
  for (let index = 0; index < 150; index += 1) {
    now += 1000
    log.record({ key: 'gateway.health', phase: 'complete', ok: true, durationMs: index })
  }
  assert.equal(log.rows().length, diagnostics.DIAGNOSTIC_MAX_RECORDS)
  assert.equal(log.dropped, 30)
  const report = diagnostics.buildDiagnosticsReport({ now: now, records: log.rows(), dropped: log.dropped })
  assert.equal(report.data.records.length, diagnostics.DIAGNOSTIC_MAX_RECORDS)
  assert.equal(report.data.limits.dropped, 30)
  assert.ok(report.json.length <= diagnostics.DIAGNOSTIC_MAX_BYTES)

  const rows = []
  for (let index = 0; index < 200; index += 1) {
    rows.push({ at: T0 + index * 1000, key: 'cache.scan', phase: 'complete', ok: true })
  }
  const trimmed = diagnostics.buildDiagnosticsReport({ now: T0 + 200 * 1000, records: rows })
  assert.equal(trimmed.data.records.length, diagnostics.DIAGNOSTIC_MAX_RECORDS)
  assert.equal(trimmed.data.limits.dropped, 80)
})

test('HarmonyOS diagnostics keep critical errors when normal records overflow', async () => {
  const diagnostics = await load()
  let now = T0
  const log = diagnostics.createDiagnosticsLog({ now: () => now })
  const failedAt = []
  for (let index = 0; index < 5; index += 1) {
    now += 1000
    log.record({ key: 'gateway.health', phase: 'failed', ok: false, category: 'network' })
    failedAt.push(now)
  }
  for (let index = 0; index < 200; index += 1) {
    now += 1000
    log.record({ key: 'cache.scan', phase: 'complete', ok: true })
  }
  let rows = log.rows()
  assert.equal(rows.filter(record => record.phase === 'failed').length, 5)
  assert.equal(rows.filter(record => record.phase !== 'failed').length, diagnostics.DIAGNOSTIC_MAX_RECORDS)
  assert.equal(log.dropped, 80)
  for (const at of failedAt) {
    assert.ok(rows.some(record => record.at === at && record.phase === 'failed'))
  }
  for (let index = 0; index < 20; index += 1) {
    now += 1000
    log.record({ key: 'gateway.health', phase: 'failed', ok: false, category: 'timeout' })
  }
  rows = log.rows()
  assert.equal(rows.filter(record => record.phase === 'failed').length, diagnostics.DIAGNOSTIC_MAX_CRITICAL)
  assert.equal(log.dropped, 85)

  const mixed = []
  for (let index = 0; index < 30; index += 1) {
    mixed.push({ at: T0 + index, key: 'gateway.health', phase: 'failed', category: 'network' })
  }
  for (let index = 0; index < 200; index += 1) {
    mixed.push({ at: T0 + 1000 + index, key: 'cache.scan', phase: 'complete' })
  }
  const report = diagnostics.buildDiagnosticsReport({ now: T0 + 10 * 1000, records: mixed })
  assert.equal(report.data.records.filter(record => record.phase === 'failed').length,
    diagnostics.DIAGNOSTIC_MAX_CRITICAL)
  assert.equal(report.data.records.filter(record => record.phase !== 'failed').length,
    diagnostics.DIAGNOSTIC_MAX_RECORDS)
  assert.equal(report.data.limits.dropped, 90)
})

test('HarmonyOS diagnostics expire records after 24 hours', async () => {
  const diagnostics = await load()
  let now = T0
  const log = diagnostics.createDiagnosticsLog({ now: () => now })
  log.record({ key: 'gateway.health', phase: 'complete', ok: true })
  now += 25 * 60 * 60 * 1000
  log.record({ key: 'cache.scan', phase: 'complete', ok: true })
  assert.equal(log.rows().length, 1)
  assert.equal(log.dropped, 1)
  const report = diagnostics.buildDiagnosticsReport({
    now: now,
    records: [{ at: T0, key: 'gateway.health', phase: 'complete' },
      { at: now, key: 'cache.scan', phase: 'complete' }]
  })
  assert.equal(report.data.records.length, 1)
  assert.equal(report.data.limits.dropped, 1)
})

test('HarmonyOS diagnostics report keeps a stable schema and readable preview', async () => {
  const diagnostics = await load()
  const fingerprint = diagnostics.buildFingerprint(['com.dshremote.app', '0.6.27-rc.1', '6270', '20'])
  assert.match(fingerprint, /^[a-f0-9]{8}$/)
  assert.equal(fingerprint, diagnostics.buildFingerprint(['com.dshremote.app', '0.6.27-rc.1', '6270', '20']))
  assert.notEqual(fingerprint, diagnostics.buildFingerprint(['com.dshremote.app', '0.6.27-rc.1', '6271', '20']))

  const result = diagnostics.buildDiagnosticsReport({
    now: T0,
    clientVersion: '0.6.27-rc.1',
    buildFingerprint: fingerprint,
    host: { configured: true },
    gateway: { ok: true, version: '0.9.2', upstreamReachable: true, credential: 'accepted' },
    events: { mux: 'socket', host: 'poll' },
    cache: { bytes: 2048, entries: 3, available: true },
    notifications: { allowed: true, pushReadiness: 'ready' },
    records: [{ at: T0 - 1000, key: 'gateway.health', phase: 'complete', ok: true, durationMs: 120 }]
  })
  assert.deepEqual(Object.keys(result.data).sort(), ['buildFingerprint', 'cache', 'capturedAt', 'clientVersion',
    'coverage', 'events', 'gateway', 'host', 'limits', 'notifications', 'records', 'schemaVersion'])
  assert.deepEqual(Object.keys(result.data.limits).sort(), ['dropped', 'maxBytes', 'maxCritical', 'maxRecords',
    'retentionMs'])
  assert.deepEqual(Object.keys(result.data.gateway).sort(), ['credential', 'ok', 'upstreamReachable', 'version'])
  assert.deepEqual(Object.keys(result.data.coverage).sort(), ['collected', 'missing'])
  assert.equal(result.data.schemaVersion, diagnostics.DIAGNOSTIC_SCHEMA_VERSION)
  assert.equal(result.data.capturedAt, T0)
  assert.equal(result.data.limits.retentionMs, 24 * 60 * 60 * 1000)
  assert.equal(result.data.clientVersion, '0.6.27-rc.1')
  assert.equal(result.data.gateway.ok, true)
  assert.equal(result.data.gateway.version, '0.9.2')
  assert.equal(result.data.gateway.credential, 'accepted')
  assert.equal(result.data.events.mux, 'socket')
  assert.equal(result.data.cache.bytes, 2048)
  assert.equal(result.data.notifications.pushReadiness, 'ready')
  assert.deepEqual(JSON.parse(result.json), result.data)
  assert.match(result.text, /schemaVersion 1/)
  assert.match(result.text, /客户端 0\.6\.27-rc\.1/)
  assert.match(result.text, /mux=WebSocket · host=长轮询/)
  assert.match(result.text, /通知 系统已允许 · Push 已取得推送令牌/)
  assert.match(result.text, /记录 1 条/)
  assert.match(result.text, /未覆盖/)
  assert.ok(result.text.includes('不含访问令牌'))
})

test('HarmonyOS diagnostic error categories are classified without keeping the message', async () => {
  const diagnostics = await load()
  assert.equal(diagnostics.categorizeError({ status: 401 }), 'authentication')
  assert.equal(diagnostics.categorizeError({ status: 403, rejected: true }), 'authentication')
  assert.equal(diagnostics.categorizeError({ status: 408 }), 'timeout')
  assert.equal(diagnostics.categorizeError({ status: 502 }), 'network')
  assert.equal(diagnostics.categorizeError({ status: 404 }), 'protocol')
  assert.equal(diagnostics.categorizeError({ code: 'INVALID_JSON' }), 'protocol')
  assert.equal(diagnostics.categorizeError({ name: 'TimeoutError', message: 'aborted' }), 'timeout')
  assert.equal(diagnostics.categorizeError({ message: 'socket hang up' }), 'network')
  assert.equal(diagnostics.categorizeError({ message: 'boom' }), 'unknown')
  assert.equal(diagnostics.categorizeError(undefined), 'unknown')
})

test('HarmonyOS diagnostics remain dependency-free and expose preview and copy entry points', () => {
  assert.ok(!/^\s*import\b/m.test(source), 'Diagnostics.ets must stay import-free for Node tests')
  assert.ok(!/from\s+['"]@(?:kit|ohos)/.test(source))
  assert.ok(!/(?:input|settings|entry|raw|report|record)\.(?:token|address)\b/.test(source))
  assert.ok(!/\b(?:token|address|note)\??\s*:/.test(source), 'report input has no credential fields')
  assert.match(readFileSync(OH_PACKAGE, 'utf8'), /"dependencies"\s*:\s*\{\s*\}/)

  for (const marker of ["'preview_diagnostics'", "'copy_diagnostics'", "'diagnostics_preview'",
    '预览排查材料', '复制排查材料', '不含访问令牌']) {
    assert.ok(pageSource.includes(marker), 'missing UI marker ' + marker)
  }
  assert.ok(pageSource.includes('deviceDiagnostics.record'), 'page must record diagnostics')
  assert.ok(pageSource.includes("key: 'gateway.health'"))
  assert.ok(pageSource.includes("key: 'gateway.credential'"))
  assert.ok(pageSource.includes("key: 'events.mode'"))
  assert.ok(pageSource.includes("key: 'cache.scan'"))
  assert.match(pageSource, /@Prop @Watch\('onMuxMode'\) mux: ClientEventStatus/)
  assert.match(pageSource, /@Prop @Watch\('onHostMode'\) host: ClientEventStatus/)

  const start = pageSource.indexOf('private reportInput(')
  assert.ok(start > 0, 'reportInput must exist')
  const end = pageSource.indexOf('\n  private ', start + 1)
  const body = pageSource.slice(start, end > start ? end : pageSource.length)
  assert.ok(body.length > 0)
  assert.ok(!/\.token\b/.test(body), 'report input must not read connection.token')
  assert.ok(!/\.address\b/.test(body), 'report input must not read connection.address')
  assert.ok(body.includes('configured'))
})
