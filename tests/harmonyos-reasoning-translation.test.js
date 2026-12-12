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
