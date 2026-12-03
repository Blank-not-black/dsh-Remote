'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/TurnChanges.ets'), 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

test('HarmonyOS folds only Host change notices and keeps the newest snapshot per turn across pages', async () => {
  const { changesRoute, mergeTurnChanges, turnChange } = await load()
  assert.equal(turnChange('turn/end', 22, 2), undefined)
  assert.equal(turnChange('workspace/changes', 22, 0), undefined)
  assert.equal(turnChange('workspace/changes', -1, 1), undefined)
  const live = [turnChange('workspace/changes', 23, 2)]
  const older = [turnChange('workspace/changes', 4, 1), turnChange('workspace/changes', 21, 2)]
  const folded = mergeTurnChanges(live, older)
  assert.deepEqual(folded, [{ turn: 2, seq: 23 }, { turn: 1, seq: 4 }])
  assert.deepEqual(mergeTurnChanges(folded, [turnChange('workspace/changes', 26, 2)])[0], { turn: 2, seq: 26 })
  assert.equal(changesRoute('session&a=1', 26), '/api/changes.summary?sessionId=session%26a%3D1&seq=26')
  assert.equal(changesRoute('session', 26, 0), '/api/changes.diff?sessionId=session&seq=26&index=0')
  assert.equal(changesRoute('session', 26, -1), undefined)
})

test('HarmonyOS preserves exact file paths and Host indexes while bounding its display', async () => {
  const { readChangeSummary, readChangeDiff } = await load()
  const summary = { turn: 4, total: 5, added: 20, deleted: 10, files: [
    null, { path: ' a.ts ', display: 'src/a.ts', added: 3, deleted: 2 },
    { path: 'a.png', binary: true }, { path: 'large.txt', oversized: true },
  ] }
  assert.equal(readChangeSummary(summary, 2), undefined)
  const normalized = readChangeSummary(summary, 4)
  assert.deepEqual(normalized.files.map(item => [item.index, item.path]), [[1, ' a.ts '], [2, 'a.png'], [3, 'large.txt']])
  assert.equal(normalized.total, 5)
  assert.ok(normalized.files[1].binary)
  assert.ok(normalized.files[2].oversized)
  assert.equal(readChangeDiff({ kind: 'binary', path: 'other.png' }, 'a.png'), undefined)
  assert.equal(readChangeDiff({ kind: 'binary', path: 'a.png' }, 'a.png').kind, 'binary')
  assert.equal(readChangeDiff({ kind: 'oversized', path: 'large.txt' }, 'large.txt').kind, 'oversized')
})

test('HarmonyOS computes independent line numbers, rejects inconsistent hunks, and marks clipped rows', async () => {
  const { readChangeDiff } = await load()
  const diff = { kind: 'text', path: 'a.ts', before: true, after: true, coarse: true, hunks: [
    { oldStart: 4, newStart: 7, oldLines: 2, newLines: 3, lines: ['-old', '+new', '+another', '       indent'] },
  ] }
  const parsed = readChangeDiff(diff, 'a.ts')
  assert.deepEqual(parsed.rows.map(line => [line.kind, line.oldNo, line.newNo, line.text]), [
    ['hunk', undefined, undefined, '@@ -4,2 +7,3 @@'],
    ['remove', 4, undefined, '-old'], ['add', undefined, 7, '+new'], ['add', undefined, 8, '+another'],
    ['context', 5, 9, '       indent'],
  ])
  assert.equal(parsed.coarse, true)
  assert.equal(readChangeDiff({ ...diff, after: false, hunks: [] }, 'a.ts').kind, 'deleted')
  assert.equal(readChangeDiff({ ...diff, before: false, hunks: [] }, 'a.ts').kind, 'added')
  assert.equal(readChangeDiff({ ...diff, hunks: [{ ...diff.hunks[0], newLines: 4 }] }, 'a.ts'), undefined)
  const big = { oldStart: 1, newStart: 1, oldLines: 2500, newLines: 2500,
    lines: [' ' + 'x'.repeat(5000), ...Array(2499).fill(' same')] }
  const limited = readChangeDiff({ ...diff, hunks: [big] }, 'a.ts')
  assert.equal(limited.rows.length, 2000)
  assert.equal(limited.limited, true)
  assert.ok(limited.rows[1].text.endsWith('…'))
})
