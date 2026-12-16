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

const pageSource = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/components/SessionModelsPage.ets'), 'utf8')
class GatewayError extends Error {}
async function modelPage(gateway) {
  const { findModel, matchesModel } = await load()
  const methods = pageSource.slice(pageSource.indexOf('  private selected('), pageSource.indexOf('  build()'))
  const Page = Function('GatewayError', 'findModel', 'matchesModel',
    'return ' + stripTypeScriptTypes('class ModelPage { ' + methods + ' }'))(GatewayError, findModel, matchesModel)
  return Object.assign(new Page(), { gateway, sessionId: 'fixture', catalog: { groups: [] } })
}

test('failed model reads suppress empty and current labels and allow manual recovery with the same session RPC', async () => {
  const gateway = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Gateway.ets'), 'utf8')
  const method = gateway.slice(gateway.indexOf('  async models('), gateway.indexOf('  async selectModel('))
  const { readModelCatalog } = await load()
  const Reader = Function('GatewayError', 'readModelCatalog',
    'return ' + stripTypeScriptTypes('class Reader { ' + method + ' }'))(GatewayError, readModelCatalog)
  let calls = 0
  const reader = new Reader()
  reader.rpc = async (method, payload) => {
    calls++
    assert.equal(method, 'session.models')
    assert.deepEqual(payload, { sessionId: 'fixture' })
    if (calls === 1) throw Object.assign(new GatewayError('HTTP 404'), { status: 404 })
    return { groups: [] }
  }
  const page = await modelPage(reader)
  await page.reload()
  assert.equal(calls, 1)
  assert.equal(page.catalogReady, false)
  assert.match(page.message, /HTTP 404.*会话.*网关/)
  assert.equal(page.canSave(), false)
  const guarded = pageSource.slice(pageSource.indexOf('else if (this.catalogReady)'), pageSource.indexOf('if (this.readOnly) {'))
  assert.match(guarded, /this\.currentLabel\(\)/)
  assert.match(guarded, /this\.catalog\.failedProviders[\s\S]*else if \(!this\.catalog\.groups\.length\)[\s\S]*主机暂无可选模型/)
  await page.reload()
  assert.equal(calls, 2)
  assert.equal(page.catalogReady, true)
  assert.equal(page.message, '')
})

test('permission and business rejections do not reuse a stale model catalog or unlock an unconfirmed write', async () => {
  for (const status of [401, 403, 0]) {
    let calls = 0
    const page = await modelPage({ models: async () => {
      calls++
      throw Object.assign(new GatewayError('主机拒绝了本次操作。'), { status, rejected: true })
    } })
    Object.assign(page, { catalogReady: true, checked: true, receipt: 'existing',
      catalog: { groups: [{ id: 'old', models: [{ id: 'stale' }] }] },
      unresolved: { provider: 'pending', model: 'selection' } })
    await page.reload()
    assert.equal(calls, 1)
    assert.equal(page.message, '主机拒绝了本次操作。')
    assert.equal(page.catalogReady, false)
    assert.deepEqual(page.catalog.groups, [])
    assert.equal(page.receipt, 'existing')
    assert.equal(page.unresolved.model, 'selection')
    assert.equal(page.checked, false)
    assert.equal(page.canSave(), false)
  }
})

test('provider failures retain only the count and do not replace usable models', async () => {
  const { readModelCatalog } = await load()
  for (const groups of [[], [{ id: 'ok', models: [{ id: 'usable' }] }]]) {
    const catalog = readModelCatalog({ groups, failures: [{ name: 'private', message: 'secret' }] })
    assert.equal(catalog.failedProviders, 1)
    assert.equal(catalog.groups.length, groups.length)
    assert.doesNotMatch(JSON.stringify(catalog), /secret|private/)
  }
})
