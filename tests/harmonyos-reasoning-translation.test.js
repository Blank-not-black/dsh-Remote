'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = path => readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/', path + '.ets'), 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source('services/ReasoningTranslation'))))
const snapshot = async () => ({ preferences: { provider: 'demo', targetLanguage: 'zh-CN' }, maxTextChars: 8 })
const noop = () => {}
async function session(translate, limits = snapshot) {
  const { ReasoningTranslation } = await load()
  const instance = new ReasoningTranslation(limits, translate, () => 'zh', noop)
  instance.setSession('one')
  return instance
}

test('reasoning translation preserves whitespace, surrogate pairs, and the active paragraph', async () => {
  const { splitReasoning, composeFragments } = await load()
  const text = '123😀   456\r\n\r\nunfinished'
  const fragments = splitReasoning(text, true, 4)
  assert.equal(composeFragments(fragments, noop).text, text)
  assert.equal(fragments.at(-1).complete, false)
  assert.ok(fragments.every(f => f.text.length <= 4 && !/[\uD800-\uDBFF]$/.test(f.text)))
})

test('missing optional bundle only shows original and caches negative capability', async () => {
  let probes = 0
  let sent = 0
  const t = await session(() => { sent++ }, async () => { probes++; throw new Error('missing') })
  await t.expand('one', '1', 'abc')
  await t.expand('one', '1', 'abc')
  assert.equal(t.viewFor('one', '1', 'abc'), undefined)
  assert.deepEqual([probes, sent], [1, 0])
})

test('history replay pairs out-of-order translator events with exact source and language', async () => {
  const calls = []
  const t = await session(async request => { calls.push(request); return '乙' })
  t.observe('one', [
    { type: 'plugin:translator/result', seq: 4, data: { requestSeq: 3, text: '甲' } },
    { type: 'plugin:translator/request', seq: 3, data: { text: 'A', targetLanguage: 'zh' } }
  ])
  const text = 'A\n\nB\n\nB'
  await t.expand('one', '1', text)
  assert.equal(t.viewFor('one', '1', text).text, '甲\n\n乙\n\n乙')
  assert.deepEqual(calls, [{ sessionId: 'one', text: 'B', targetLanguage: 'zh-CN', provider: 'demo' }])
  t.toggle('1')
  assert.equal(t.viewFor('one', '1', text).view, 'original')
  t.toggle('1')
  await t.expand('one', '1', text)
  assert.equal(calls.length, 1)
})

test('partial failure preserves completed paragraphs, no automatic re-billing, retry only missing', async () => {
  const calls = []
  const t = await session(async ({ text }) => {
    calls.push(text)
    if (calls.length === 2) throw new Error('offline')
    return text.toUpperCase()
  })
  const original = 'a\n\nb'
  await t.expand('one', 'x', original)
  assert.equal(t.viewFor('one', 'x', original).failed, true)
  assert.equal(t.viewFor('one', 'x', original).text, 'A\n\nb')
  await t.expand('one', 'x', original)
  assert.deepEqual(calls, ['a', 'b'])
  await t.retry('one', 'x', original)
  assert.deepEqual(calls, ['a', 'b', 'b'])
  assert.equal(t.viewFor('one', 'x', original).text, 'A\n\nB')
})

test('concurrent expansions share the capability probe and the translation request', async () => {
  let probes = 0
  let requests = 0
  const t = await session(async () => { requests++; return 'done' }, async () => { probes++; return snapshot() })
  await Promise.all([t.expand('one', '7', 'abc'), t.expand('one', '7', 'abc')])
  assert.equal(t.viewFor('one', '7', 'abc').text, 'done')
  assert.deepEqual([probes, requests], [1, 1])
})

test('session and host changes discard late results and optional plugin state', async () => {
  let release
  const t = await session(() => new Promise(resolve => { release = resolve }))
  const pending = t.expand('one', 'x', 'hello')
  await new Promise(resolve => setImmediate(resolve))
  t.setSession('two')
  release('late')
  await pending
  assert.equal(t.recordCount, 0)
  assert.equal(t.viewFor('one', 'x', 'hello'), undefined)
  assert.equal(t.viewFor('two', 'x', 'hello').text, 'hello')
  t.reset()
  assert.equal(t.rowCount, 0)
  assert.equal(t.enabledNow, false)
})

test('translation index caps unpaired requests/results and still pairs out of order', async () => {
  const { ReasoningTranslationIndex, REASONING_PENDING_LIMIT } = await load()
  const requests = new ReasoningTranslationIndex()
  for (let i = 0; i < REASONING_PENDING_LIMIT + 4; i++) {
    requests.apply({ type: 'plugin:translator/request', seq: i, data: { text: 'r' + i, targetLanguage: 'zh' } })
  }
  assert.equal(requests.requestCount, REASONING_PENDING_LIMIT)
  // 最早四条请求已被淘汰，迟到的结果不能再把它们写回索引。
  requests.apply({ type: 'plugin:translator/result', seq: 9000, data: { requestSeq: 0, text: 'old' } })
  assert.equal(requests.lookup('r0', 'zh'), undefined)
  // 窗口内仍可按“结果先到、请求后到”配对。
  requests.apply({ type: 'plugin:translator/result', seq: 9001, data: { requestSeq: 8, text: '译文八' } })
  assert.equal(requests.lookup('r8', 'zh'), '译文八')
  assert.equal(requests.requestCount, REASONING_PENDING_LIMIT - 1)
  assert.equal(requests.resultCount, 1, 'paired result is removed, only the stale orphan remains')

  const results = new ReasoningTranslationIndex()
  for (let i = 0; i < REASONING_PENDING_LIMIT + 4; i++) {
    results.apply({ type: 'plugin:translator/result', seq: 10000 + i, data: { requestSeq: 10000 + i, text: 't' + i } })
  }
  assert.equal(results.resultCount, REASONING_PENDING_LIMIT)
  results.apply({ type: 'plugin:translator/request', seq: 10000, data: { text: 'late0', targetLanguage: 'zh' } })
  assert.equal(results.lookup('late0', 'zh'), undefined)
  results.apply({ type: 'plugin:translator/request', seq: 10000 + REASONING_PENDING_LIMIT + 3,
    data: { text: 'lateLast', targetLanguage: 'zh' } })
  assert.equal(results.lookup('lateLast', 'zh'), 't' + (REASONING_PENDING_LIMIT + 3))
})

test('translation index keeps source/language caches at their boundaries and evicts oldest', async () => {
  const { ReasoningTranslationIndex, REASONING_SOURCE_RECORD_LIMIT, REASONING_LANGUAGE_RECORD_LIMIT } = await load()
  const index = new ReasoningTranslationIndex()
  for (let i = 0; i < REASONING_SOURCE_RECORD_LIMIT; i++) {
    index.apply({ type: 'plugin:translator/request', seq: 2 * i, data: { text: 'p' + i, targetLanguage: 'zh' } })
    index.apply({ type: 'plugin:translator/result', seq: 2 * i + 1, data: { requestSeq: 2 * i, text: 't' + i } })
  }
  assert.equal(index.size, REASONING_SOURCE_RECORD_LIMIT)
  assert.equal(index.languageCount, REASONING_SOURCE_RECORD_LIMIT)
  assert.equal(index.requestCount, 0)
  assert.equal(index.resultCount, 0)
  assert.equal(index.lookup('p0', 'zh'), 't0')
  assert.equal(index.lookup('p' + (REASONING_SOURCE_RECORD_LIMIT - 1), 'zh'), 't' + (REASONING_SOURCE_RECORD_LIMIT - 1))

  index.apply({ type: 'plugin:translator/request', seq: 5000, data: { text: 'pNew', targetLanguage: 'zh' } })
  index.apply({ type: 'plugin:translator/result', seq: 5001, data: { requestSeq: 5000, text: 'tNew' } })
  assert.equal(index.size, REASONING_SOURCE_RECORD_LIMIT)
  assert.equal(index.lookup('p0', 'zh'), undefined, 'oldest source is evicted')
  assert.equal(index.lookup('p1', 'zh'), 't1')
  assert.equal(index.lookup('pNew', 'zh'), 'tNew')

  const multi = new ReasoningTranslationIndex()
  const sources = Math.ceil(REASONING_LANGUAGE_RECORD_LIMIT / 2) + 1
  for (let i = 0; i < sources; i++) {
    multi.remember('q' + i, 'zh-' + i, 'zh')
    multi.remember('q' + i, 'en-' + i, 'en')
  }
  assert.equal(multi.languageCount, REASONING_LANGUAGE_RECORD_LIMIT)
  assert.ok(multi.size < REASONING_SOURCE_RECORD_LIMIT)
  assert.equal(multi.lookup('q0', 'zh'), undefined, 'oldest language keys are evicted')
  assert.equal(multi.lookup('q0', 'en'), undefined)
  assert.equal(multi.lookup('q' + (sources - 1), 'en'), 'en-' + (sources - 1))
  assert.equal(multi.lookup('q0', ''), 'en-0', 'the language-independent view can still use the source cache')

  const latest = new ReasoningTranslationIndex()
  latest.remember('same', '甲', 'zh')
  latest.remember('same', 'A', 'en')
  assert.equal(latest.lookup('same', 'zh'), '甲')
  assert.equal(latest.lookup('same', 'en'), 'A')
  assert.equal(latest.lookup('same', ''), 'A', 'the newest record wins for the language-independent view')
})

test('preference switch drops the in-flight old-language result and reuses only the same target language', async () => {
  let snapshotValue = { preferences: { provider: 'demo', targetLanguage: 'zh-CN' }, maxTextChars: 8 }
  let release
  let deferred = true
  const calls = []
  const translate = (request) => {
    calls.push(request)
    if (!deferred) return Promise.resolve('译:' + request.text)
    return new Promise(resolve => { release = resolve })
  }
  const t = new (await load()).ReasoningTranslation(
    async () => snapshotValue, translate, () => 'zh', noop)
  t.setSession('one')

  const pending = t.expand('one', 'a', 'Alpha')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].targetLanguage, 'zh-CN')
  snapshotValue = { preferences: { provider: 'demo', targetLanguage: 'ja-JP' }, maxTextChars: 8 }
  assert.equal(await t.refresh(), true)
  release('阿尔法')
  await pending
  assert.equal(t.viewFor('one', 'a', 'Alpha').text, 'Alpha')
  assert.equal(t.viewFor('one', 'a', 'Alpha').pending, false)
  assert.equal(t.recordCount, 0, 'stale result is not remembered')

  deferred = false
  await t.expand('one', 'b', 'Alpha')
  assert.equal(calls.at(-1).targetLanguage, 'ja-JP')
  assert.equal(t.viewFor('one', 'b', 'Alpha').text, '译:Alpha')

  // auto follows the UI language (zh); the cached ja translation must not be reused.
  snapshotValue = { preferences: { provider: 'demo', targetLanguage: 'auto' }, maxTextChars: 8 }
  assert.equal(await t.refresh(), true)
  await t.expand('one', 'c', 'Alpha')
  assert.equal(calls.at(-1).targetLanguage, 'zh')
  assert.equal(t.viewFor('one', 'c', 'Alpha').text, '译:Alpha')
  const before = calls.length
  await t.expand('one', 'd', 'Alpha')
  assert.equal(calls.length, before, 'same source and target language is reused')
  assert.equal(t.viewFor('one', 'd', 'Alpha').text, '译:Alpha')
})

test('UI language changes under auto invalidate row translations and in-flight results', async () => {
  let ui = 'zh'
  const snapshotValue = { preferences: { provider: 'demo', targetLanguage: 'auto' }, maxTextChars: 8 }
  let release
  let deferred = false
  const calls = []
  const translate = (request) => {
    calls.push(request)
    if (!deferred) return Promise.resolve('译:' + request.text)
    return new Promise(resolve => { release = resolve })
  }
  const t = new (await load()).ReasoningTranslation(
    async () => snapshotValue, translate, () => ui, noop)
  t.setSession('one')

  await t.expand('one', 'a', 'Alpha')
  assert.equal(calls.at(-1).targetLanguage, 'zh')
  assert.equal(t.viewFor('one', 'a', 'Alpha').text, '译:Alpha')

  ui = 'en'
  const stale = t.viewFor('one', 'a', 'Alpha')
  assert.equal(stale.text, 'Alpha')
  assert.equal(stale.translated, 0)

  deferred = true
  const pending = t.expand('one', 'a', 'Alpha')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.at(-1).targetLanguage, 'en')
  ui = 'ja'
  assert.equal(t.viewFor('one', 'a', 'Alpha').pending, false)
  release('旧英文')
  await pending
  assert.equal(t.viewFor('one', 'a', 'Alpha').text, 'Alpha')
  // 旧英文结果没有写回：切回英文时仍应显示原文，而不是迟到的译文。
  ui = 'en'
  const after = t.viewFor('one', 'a', 'Alpha')
  assert.equal(after.text, 'Alpha')
  assert.equal(after.translated, 0)
})

test('host reset rejects a late translation result and clears all cached state', async () => {
  let release
  const t = await session(() => new Promise(resolve => { release = resolve }))
  const pending = t.expand('one', 'x', 'hello')
  await new Promise(resolve => setImmediate(resolve))
  t.reset()
  release('late')
  await pending
  assert.equal(t.recordCount, 0)
  assert.equal(t.rowCount, 0)
  assert.equal(t.currentSession, '')
  assert.equal(t.enabledNow, false)
  assert.equal(t.viewFor('one', 'x', 'hello'), undefined)
})

test('ArkUI uses the host plugin only for expanded historical thoughts', () => {
  const page = source('pages/Index')
  const gateway = source('services/Gateway')
  assert.match(page, /this\.historyReasoning\(String\(message.seq\), message.reasoning\)/)
  assert.match(page, /Text\(this.liveReasoning\)\.id\('live_reasoning_text'\)/)
  assert.doesNotMatch(page, /expandReasoning\('live'|reasoningBody\('live'/)
  assert.match(page, /this\.reasoningTranslation\?\.observe/)
  assert.match(gateway, /'cotTranslation.limits', new Object\(\)/)
  assert.match(gateway, /'cotTranslation.translate', request/)
})
