'use strict'

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/HistoryCache.ets')
const cache = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(source, 'utf8'))))

function event(seq, type, data) {
  return { type, seq, data }
}

function userMessage(seq, text, turn) {
  return event(seq, 'user/message', { turn, content: [{ type: 'text', text }] })
}

function assistantMessage(seq, blocks, turn, extra) {
  return event(seq, 'assistant/message', Object.assign({ turn, content: blocks }, extra))
}

test('cache namespace hash matches SHA-256 and counts UTF-8 bytes', async () => {
  const { sha256Hex, utf8Length } = await cache()
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  for (const value of ['中文密码', 'a'.repeat(1000), '混合 é 😀 text', 'x'.repeat(55)]) {
    assert.equal(sha256Hex(value), createHash('sha256').update(value, 'utf8').digest('hex'))
  }
  assert.equal(utf8Length(''), 0)
  assert.equal(utf8Length('a中😀'), 1 + 3 + 4)
})

test('cache key is a token-free identity of address + token and never leaks ids', async () => {
  const { historyCacheScope, historyCacheFile } = await cache()
  const scope = historyCacheScope('http://192.168.1.5:8787', 'secret-token')
  assert.match(scope, /^[a-f0-9]{64}$/)
  assert.equal(scope, historyCacheScope('http://192.168.1.5:8787', 'secret-token'))
  assert.notEqual(scope, historyCacheScope('http://192.168.1.5:8787', 'other-token'))
  assert.notEqual(scope, historyCacheScope('http://10.0.0.2:8787', 'secret-token'))
  assert.equal(scope.includes('secret-token'), false)
  assert.equal(historyCacheScope('', 'secret-token'), '')
  assert.equal(historyCacheScope('http://host', ''), '')
  assert.equal(historyCacheScope('   ', 'token'), '')

  const file = historyCacheFile(scope, 'session-1')
  assert.match(file, /^[a-f0-9]{40}\.json$/)
  assert.equal(file.includes('session-1'), false)
  assert.notEqual(file, historyCacheFile(scope, 'session-2'))
  assert.notEqual(file, historyCacheFile(historyCacheScope('http://10.0.0.2:8787', 'secret-token'), 'session-1'))
  assert.equal(historyCacheFile('', 'session-1'), '')
})

test('projection keeps only render events and the minimal field set', async () => {
  const { compactHistory } = await cache()
  const events = [
    userMessage(1, 'hello', 0),
    assistantMessage(2, [{ type: 'text', text: 'answer' }], 0, {
      usage: { inputTokens: 3 },
      stream: [{ type: 'text', text: 'draft' }],
      unknown: { huge: true },
    }),
    event(3, 'assistant/attempt', { turn: 0, text: 'stream noise' }),
    event(4, 'plan/update', { turn: 0 }),
    event(5, 'delivery/notice', { turn: 0 }),
    event(6, 'turn/start', { turn: 0 }),
    event(7, 'turn/end', { turn: 0 }),
    event(8, 'working-directory/change', { cwd: 'C:\\work' }),
  ]
  const compacted = compactHistory(events)
  assert.deepEqual(compacted.map(item => item.type),
    ['user/message', 'assistant/message', 'turn/start', 'turn/end', 'working-directory/change'])
  assert.deepEqual(compacted.map(item => item.seq), [1, 2, 6, 7, 8])
  const assistant = compacted[1]
  assert.equal(assistant.data.stream, undefined)
  assert.equal(assistant.data.unknown, undefined)
  assert.deepEqual(assistant.data.usage, { inputTokens: 3 })
  assert.deepEqual(compacted[0].data.content, [{ type: 'text', text: 'hello' }])
  assert.equal(compacted[3].data.turn, 0)
  assert.equal(compacted[4].data.cwd, 'C:\\work')
})

test('older turns drop traces while the two most recent turns keep them', async () => {
  const { compactHistory, traceBoundary } = await cache()
  const events = [
    event(1, 'turn/start', { turn: 0 }),
    userMessage(2, 'first', 0),
    assistantMessage(3, [{ type: 'text', text: 'one' }, { type: 'thinking', text: 'reason one' }], 0),
    event(4, 'tool/call', { turn: 0, name: 'exit_plan_mode', callId: 'c1', arguments: { plan: '# Plan A' } }),
    event(5, 'tool/result', { turn: 0, callId: 'c1', message: { text: 'plan approved' } }),
    event(6, 'turn/end', { turn: 0 }),
    event(7, 'turn/start', { turn: 1 }),
    userMessage(8, 'second', 1),
    assistantMessage(9, [{ type: 'text', text: 'two' }], 1),
    event(10, 'tool/call', { turn: 1, name: 'exit_plan_mode', callId: 'c2', arguments: { plan: '# Plan B' } }),
    event(11, 'turn/end', { turn: 1 }),
    event(12, 'turn/start', { turn: 2 }),
    userMessage(13, 'third', 2),
    assistantMessage(14, [{ type: 'text', text: 'three' }, { type: 'thinking', text: 'reason three' }], 2),
    event(15, 'turn/end', { turn: 2 }),
  ]
  assert.equal(traceBoundary(events), 6)
  const compacted = compactHistory(events)
  const bySeq = new Map(compacted.map(item => [item.seq, item]))
  assert.equal(bySeq.has(4), false, 'tool events from older turns are dropped')
  assert.equal(bySeq.has(5), false)
  assert.deepEqual(bySeq.get(3).data.content, [{ type: 'text', text: 'one' }])
  assert.equal(bySeq.has(10), true, 'recent tool events keep the plan')
  assert.deepEqual(bySeq.get(10).data.arguments, { plan: '# Plan B' })
  assert.equal(bySeq.get(14).data.content.length, 2)
  assert.equal(bySeq.get(2).data.turn, 0)
})

test('projection falls back to the second user prompt when turns are absent', async () => {
  const { traceBoundary } = await cache()
  const events = [
    userMessage(1, 'first', undefined),
    event(2, 'tool/call', { name: 'exit_plan_mode', arguments: { plan: 'old' } }),
    userMessage(3, 'second', undefined),
    assistantMessage(4, [{ type: 'text', text: 'reply' }], undefined),
    userMessage(5, 'third', undefined),
    assistantMessage(6, [{ type: 'text', text: 'reply again' }], undefined),
  ]
  assert.equal(traceBoundary(events), 2)
  assert.equal(traceBoundary([userMessage(1, 'only', undefined), assistantMessage(2, [], undefined)]), 0)
})

test('oversized single events are not cached', async () => {
  const { compactHistory, HISTORY_CACHE_MAX_EVENT_BYTES } = await cache()
  const huge = 'x'.repeat(HISTORY_CACHE_MAX_EVENT_BYTES + 1)
  const compacted = compactHistory([
    userMessage(1, huge, 0),
    userMessage(2, 'small', 0),
  ])
  assert.deepEqual(compacted.map(item => item.seq), [2])
})

test('merge dedupes by seq, prefers the host entry and never shrinks to older data', async () => {
  const { compactHistory, mergeHistory } = await cache()
  const cached = compactHistory([userMessage(100, 'old at 100', 0), userMessage(101, 'at 101', 0),
    userMessage(102, 'at 102', 0), userMessage(103, 'at 103', 0)])
  const stale = compactHistory([userMessage(90, 'at 90', 0), userMessage(99, 'at 99', 0),
    userMessage(100, 'fresh at 100', 0)])
  const merged = mergeHistory(cached, stale)
  assert.equal(merged.retainedNewer, true)
  assert.equal(merged.changed, true)
  assert.deepEqual(merged.events.map(item => item.seq), [90, 99, 100, 101, 102, 103])
  assert.equal(merged.events.find(item => item.seq === 100).data.content[0].text, 'fresh at 100')

  const duplicate = mergeHistory(cached, cached)
  assert.equal(duplicate.changed, false)
  assert.equal(duplicate.retainedNewer, false)
  assert.deepEqual(duplicate.events.map(item => item.seq), [100, 101, 102, 103])

  const deduped = mergeHistory([], compactHistory([userMessage(5, 'a', 0), userMessage(5, 'b', 0)]))
  assert.equal(deduped.events.length, 1)
  assert.equal(deduped.events[0].data.content[0].text, 'b')
})

test('trim keeps the newest events within the per-session budget', async () => {
  const { compactHistory, trimHistory } = await cache()
  const events = []
  for (let index = 1; index <= 12; index++) events.push(userMessage(index, 'x'.repeat(400), 0))
  const compacted = compactHistory(events)
  const trimmed = trimHistory(compacted, 1400, 160)
  assert.ok(trimmed.events.length >= 1 && trimmed.events.length < compacted.length)
  assert.equal(trimmed.maxSeq, 12)
  assert.ok(trimmed.minSeq > 1)
  assert.equal(trimmed.dropped, compacted.length - trimmed.events.length)

  const byCount = trimHistory(compacted, 10 * 1024 * 1024, 3)
  assert.deepEqual(byCount.events.map(item => item.seq), [10, 11, 12])

  const single = trimHistory(compactHistory([userMessage(1, 'y'.repeat(2000), 0)]), 10, 160)
  assert.deepEqual(single.events.map(item => item.seq), [1], 'a single event is never dropped by the byte cap')
  assert.equal(single.dropped, 0)
})

test('index parsing rejects corrupt rows and drops expired sessions', async () => {
  const { readHistoryCacheIndex, HISTORY_CACHE_TTL_MS } = await cache()
  const now = Date.now()
  const scope = 'a'.repeat(64)
  const file = 'b'.repeat(40) + '.json'
  const entry = {
    scope, sessionId: 'session-1', hostId: 'host-1', file,
    bytes: 1024, updatedAt: now, usedAt: now, minSeq: 1, maxSeq: 40, hasMore: true,
  }
  const parsed = readHistoryCacheIndex(JSON.stringify({ schema: 1, entries: [
    entry,
    entry,
    Object.assign({}, entry, { sessionId: 'expired', usedAt: now - HISTORY_CACHE_TTL_MS - 1 }),
    Object.assign({}, entry, { sessionId: 'bad-file', file: '../../escape.json' }),
    Object.assign({}, entry, { sessionId: 'bad-bytes', bytes: Number.NaN }),
    { sessionId: 'no-scope' },
  ] }), now)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].sessionId, 'session-1')
  assert.equal(parsed[0].hasMore, true)
  assert.deepEqual(readHistoryCacheIndex('not json', now), [])
  assert.deepEqual(readHistoryCacheIndex(JSON.stringify({ schema: 2, entries: [entry] }), now), [])
  assert.deepEqual(readHistoryCacheIndex('', now), [])
})

test('index pruning keeps the newest sessions and protects the record being written', async () => {
  const { pruneHistoryIndex, HISTORY_CACHE_MAX_SESSIONS } = await cache()
  const now = Date.now()
  const entries = []
  for (let index = 0; index < 20; index++) {
    entries.push({
      scope: 'a'.repeat(64), sessionId: 'session-' + index, hostId: 'host', file: String(index).padStart(40, '0') + '.json',
      bytes: 100, updatedAt: now, usedAt: now - 1000 + index, minSeq: 1, maxSeq: 2, hasMore: false,
    })
  }
  const protectedFile = entries[0].file
  const pruned = pruneHistoryIndex(entries, protectedFile, now)
  assert.equal(pruned.keep.length, HISTORY_CACHE_MAX_SESSIONS)
  assert.ok(pruned.keep.some(entry => entry.file === protectedFile), 'the just-written record survives LRU')
  assert.equal(pruned.drop.length, 20 - HISTORY_CACHE_MAX_SESSIONS)
  assert.ok(pruned.keep.some(entry => entry.sessionId === 'session-19'), 'newest session survives')
  assert.ok(pruned.drop.every(entry => entry.sessionId !== 'session-0'))

  const heavy = entries.map(entry => Object.assign({}, entry, { bytes: 1024 * 1024 }))
  const budget = pruneHistoryIndex(heavy, heavy[0].file, now)
  assert.ok(budget.keep.length <= 4)
  assert.ok(budget.keep.some(entry => entry.file === heavy[0].file))
  const total = budget.keep.reduce((sum, entry) => sum + entry.bytes, 0)
  assert.ok(total <= 4 * 1024 * 1024)

  const expired = pruneHistoryIndex([Object.assign({}, heavy[1], { usedAt: 0 })], '', now)
  assert.equal(expired.drop.length, 1)
})

test('record parsing enforces schema and identity and repairs event order', async () => {
  const { readHistoryCacheRecord, compactHistory, HISTORY_CACHE_SCHEMA } = await cache()
  const scope = 'c'.repeat(64)
  const events = compactHistory([userMessage(3, 'three', 0), userMessage(1, 'one', 0), userMessage(2, 'two', 0)])
  const record = {
    schema: HISTORY_CACHE_SCHEMA, scope, sessionId: 'session-1', hostId: 'host-1', updatedAt: 5,
    minSeq: 1, maxSeq: 3, hasMore: true, events,
  }
  const parsed = readHistoryCacheRecord(JSON.stringify(record), scope, 'session-1')
  assert.ok(parsed)
  assert.deepEqual(parsed.events.map(item => item.seq), [1, 2, 3])
  assert.equal(parsed.minSeq, 1)
  assert.equal(parsed.maxSeq, 3)
  assert.equal(parsed.hasMore, true)

  assert.equal(readHistoryCacheRecord(JSON.stringify(record), 'd'.repeat(64), 'session-1'), undefined)
  assert.equal(readHistoryCacheRecord(JSON.stringify(record), scope, 'session-2'), undefined)
  assert.equal(readHistoryCacheRecord(JSON.stringify(Object.assign({}, record, { schema: 9 })), scope, 'session-1'), undefined)
  assert.equal(readHistoryCacheRecord(JSON.stringify(Object.assign({}, record, { events: [] })), scope, 'session-1'), undefined)
  assert.equal(readHistoryCacheRecord('broken', scope, 'session-1'), undefined)

  const repaired = readHistoryCacheRecord(JSON.stringify(Object.assign({}, record, {
    events: [{ type: 'user/message', seq: -1 }, { type: 'user/message', seq: 1.5 },
      events.find(item => item.seq === 3)],
  })), scope, 'session-1')
  assert.deepEqual(repaired.events.map(item => item.seq), [3])
})
