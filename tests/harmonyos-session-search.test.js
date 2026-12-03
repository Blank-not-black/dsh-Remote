'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const moduleFor = name => {
  const file = join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets')
  return import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(file, 'utf8'))))
}
const filter = { workspace: '', includeArchived: false }
const catalog = [
  { sessionId: 'first', title: 'First conversation', cwd: 'C:\\Work\\Alpha\\Source' },
  { sessionId: 'archived', title: 'Archived plan', workspaceId: 'alpha' },
  { sessionId: 'plan-title', title: 'Local plan', cwd: '/beta' },
  { sessionId: 'plan-hidden', title: 'Hidden plan', blank: true },
]
const spaces = [{ workspaceId: 'alpha', title: 'Alpha', path: 'c:/work/alpha' }, { workspaceId: 'beta', title: 'Beta', path: '/beta' }]

test('HarmonyOS search keeps Host order, merges metadata and applies archive and workspace filters', async () => {
  const { mergeSearch } = await moduleFor('SessionSearch')
  const { catalogWorkspace } = await moduleFor('SessionCatalog')
  const finder = catalogWorkspace(spaces)
  const reply = { items: [
    { sessionId: 'first', snippet: 'The plan <script> is here' },
    { sessionId: 'archived', snippet: 'Archived plan' },
    { sessionId: 'unknown', snippet: 'Another plan' },
    { sessionId: 'first', snippet: 'repeated' },
  ], hasMore: true }
  const record = { query: 'plan', status: 'ready', reply }
  const results = mergeSearch(record, catalog, ['archived'], filter, finder)
  assert.deepEqual(results.map(row => row.sessionId), ['first', 'unknown', 'plan-title'])
  assert.equal(results[0].snippet, 'The plan <script> is here')
  assert.equal(results[0].workspaceName, 'Alpha')
  assert.equal(results[2].titleHit, true)
  assert.equal(results[2].contentHit, false)
  assert.deepEqual(mergeSearch(record, catalog, ['archived'], { workspace: 'workspace:alpha', includeArchived: true },
    finder).map(row => row.sessionId), ['first', 'archived'])
})

test('HarmonyOS distinguishes disabled search, read denial, malformed responses and genuine empty results', async () => {
  const { mergeSearch, readSearchReply, searchFailure, searchQueryError } = await moduleFor('SessionSearch')
  const disabled = searchFailure('plan', 'gateway/internal', 0, 'session search is disabled: openAt never')
  assert.equal(disabled.status, 'unavailable')
  assert.deepEqual(mergeSearch(disabled, catalog, ['archived'], filter, () => undefined)
    .map(row => [row.sessionId, row.contentHit]), [['plan-title', false]])
  const denied = searchFailure('plan', undefined, 403)
  assert.equal(denied.status, 'denied')
  assert.deepEqual(mergeSearch(denied, catalog, [], filter, () => undefined), [])
  assert.equal(readSearchReply({ items: [{ sessionId: '' }] }), undefined)
  assert.deepEqual(readSearchReply({ items: [] }), { items: [], hasMore: false })
  assert.equal(searchQueryError('  计划  '), '')
  assert.ok(searchQueryError('a\0b'))
  assert.ok(searchQueryError('a'.repeat(501)))
  const normalized = readSearchReply({ items: [{ sessionId: 'valid', snippet: '🚲'.repeat(241) }] })
  assert.equal(Array.from(normalized.items[0].snippet).length, 241)
  assert.equal(normalized.items[0].snippet.endsWith('…'), true)
})

test('HarmonyOS locates the Host snippet by normalized text without falling back to an unrelated keyword', async () => {
  const { searchSnippetSeq } = await moduleFor('SessionSearch')
  const rows = [
    { seq: 8, text: 'Earlier message with a \n matching plan in history.' },
    { seq: 33, text: 'This recent message also says plan.' },
  ]
  assert.equal(searchSnippetSeq(rows, '…a matching PLAN in history…'), 8)
  assert.equal(searchSnippetSeq(rows, 'earlier message with its own plan'), undefined)
  assert.equal(searchSnippetSeq(rows, '…'), undefined)
})
