'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Subagents.ets')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const child = { kind: 'child', id: 'child', label: 'Worker', mode: 'continuable', activity: 'running' }

test('HarmonyOS reads old and new catalog rows and keeps bad relationships as diagnostics', async () => {
  const { readSubagentCatalog } = await load()
  const result = readSubagentCatalog({ entries: [
    child, { id: 'old', name: 'Legacy child' },
    { ...child, label: 'Duplicate' }, { ...child, id: 'root' },
    { id: 'migrating', kind: 'diagnostic', reason: 'migration-required' },
    { id: 'external', mode: 'external' },
    { id: 'bad\u0000id', mode: 'continuable' },
  ] }, ['root', 'parent'])
  assert.deepEqual(result.entries.map(row => row.issue), [
    undefined, undefined, 'cycle', 'cycle', 'migration-required', 'external', 'unavailable',
  ])
  assert.equal(result.entries[1].label, 'Legacy child')
  assert.equal(result.entries[1].mode, 'unknown')
  assert.equal(result.entries[2].expandable, false)
  assert.equal(readSubagentCatalog({ entries: undefined }, []), undefined)
  assert.deepEqual(readSubagentCatalog({ entries: [] }, []).entries, [])
})

test('HarmonyOS interrupts only running continuable children with an available parent', async () => {
  const { readSubagentCatalog, subagentCanStop, subagentStopped } = await load()
  const catalog = (row, parentAvailable = true) => readSubagentCatalog({ entries: row ? [row] : [], parentAvailable }, ['root'])
  assert.equal(subagentCanStop(catalog(child), 'child'), true)
  assert.equal(subagentCanStop(catalog(child, false), 'child'), false)
  assert.equal(subagentCanStop(catalog({ ...child, mode: 'one-shot' }), 'child'), false)
  assert.equal(subagentCanStop(catalog({ ...child, activity: 'waiting' }), 'child'), false)
  assert.equal(subagentStopped(catalog({ ...child, activity: 'inactive' }), 'child'), true)
  assert.equal(subagentStopped(catalog({ ...child, kind: 'diagnostic', activity: 'inactive' }), 'child'), false)
  assert.equal(subagentStopped(catalog(null), 'child'), false)
})
