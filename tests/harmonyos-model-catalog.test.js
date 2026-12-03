'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/ModelCatalog.ets')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(source, 'utf8'))))

test('HarmonyOS normalizes modern and legacy Host effort lists without adding unknown choices', async () => {
  const { readModelCatalog, findModel } = await load()
  const catalog = readModelCatalog({
    current: { provider: 'host', model: 'modern' },
    groups: [{ id: 'host', models: [
      { id: 'modern', reasoning: { defaultEffort: 'off', efforts: [{ id: 'off', name: 'No reasoning' }, 'max', null, 'max'] },
        reasoningEfforts: ['legacy-only'] },
      { id: 'old', reasoningEfforts: ['low', 'high'] },
      { id: 'none', reasoning: { defaultEffort: 'unknown' } },
    ] }, null],
  })
  const modern = findModel(catalog, 'host', 'modern')
  assert.deepEqual(modern.efforts.map(({ id, name }) => [id, name]), [['off', 'No reasoning'], ['max', '最高']])
  assert.equal(modern.defaultEffort, 'off')
  assert.deepEqual(findModel(catalog, 'host', 'old').efforts.map(({ id }) => id), ['low', 'high'])
  assert.deepEqual(findModel(catalog, 'host', 'none').efforts, [])
  assert.equal(findModel(catalog, 'host', 'none').defaultEffort, undefined)
  assert.equal(readModelCatalog({ current: { provider: '', model: 'none' } }).current, undefined)
})

test('HarmonyOS confirms the exact provider, model and explicit effort against a Host reply', async () => {
  const { matchesModel } = await load()
  const expected = { provider: 'p', model: 'm', reasoningEffort: 'high' }
  assert.equal(matchesModel(undefined, expected), false)
  assert.equal(matchesModel({ ...expected, provider: 'another' }, expected), false)
  assert.equal(matchesModel({ ...expected, reasoningEffort: 'low' }, expected, 'high'), false)
  assert.equal(matchesModel({ provider: 'p', model: 'm' }, expected, 'low'), false)
  assert.equal(matchesModel({ provider: 'p', model: 'm' }, expected, 'high'), true)
  assert.equal(matchesModel({ ...expected, reasoningEffort: undefined }, expected), false)
})
