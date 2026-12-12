'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/ModelProviderSettings.ets')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(source, 'utf8'))))

const deepseek = {
  provider: 'deepseek', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [],
}
const acme = {
  provider: 'acme-gateway', displayName: 'Acme Gateway', settingsNs: 'llm-pi-ai',
  settingsPath: ['providers', 'acme-gateway'], declared: true,
}

function fixture() {
  return {
    providers: [
      deepseek,
      acme,
      { provider: 'unknown-route', displayName: 'Unknown', settingsNs: 'not-declared', settingsPath: [] },
      { provider: 'deepseek', displayName: 'Duplicate', settingsNs: 'llm-deepseek', settingsPath: [] },
      { provider: '', settingsNs: 'llm-deepseek' },
    ],
    described: {
      writable: true,
      hasDocument: true,
      namespaces: [
        {
          ns: 'llm-deepseek', revision: 3, applies: 'live',
          value: { baseURL: 'https://api.deepseek.com', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
          user: { baseURL: 'https://proxy.example/v1' },
        },
        {
          ns: 'llm-pi-ai', revision: 7, applies: 'restart',
          value: {
            providers: {
              'acme-gateway': {
                baseURL: 'https://gw.example/v1', api: 'openai-completions',
                models: [{
                  id: 'acme-1', name: 'Acme One', inputModalities: ['text', 'image'],
                  reasoning: { efforts: [{ id: 'fast', name: '快速' }, 'deep'], defaultEffort: 'fast' },
                }],
              },
            },
          },
          user: {
            providers: {
              'acme-gateway': { apiKeyEnv: 'ACME_KEY', models: [{ id: 'acme-1', name: 'Acme One', inputModalities: ['text', 'image'] }] },
            },
          },
        },
      ],
    },
    credentials: {
      ACME_KEY: { configured: true, writable: true },
      DEEPSEEK_API_KEY: { configured: false, writable: true },
    },
  }
}

function catalog(entries = fixture()) {
  return entries
}

async function readCatalog(overrides = {}) {
  const { readProviderCatalog } = await load()
  const f = fixture()
  return readProviderCatalog(overrides.providers ?? f.providers, overrides.described ?? f.described,
    overrides.credentials ?? f.credentials)
}

test('HarmonyOS reads declared providers, profiles and credential state without secrets', async () => {
  const c = await readCatalog()
  assert.equal(c.writable, true)
  assert.equal(c.hasDocument, true)
  assert.deepEqual(c.rows.map(row => row.provider), ['deepseek', 'acme-gateway', 'unknown-route'])

  const deep = c.rows[0]
  assert.equal(deep.displayName, 'DeepSeek')
  assert.equal(deep.configured, true)
  assert.equal(deep.available, true)
  assert.equal(deep.applies, 'live')
  assert.equal(deep.revision, 3)
  assert.equal(deep.keyRef, 'DEEPSEEK_API_KEY')
  assert.equal(deep.keyConfigured, false)
  assert.equal(deep.editBaseURL, 'https://proxy.example/v1')
  assert.deepEqual(deep.editModels.map(model => [model.id, model.name]), [['deepseek-chat', 'DeepSeek Chat']])

  const gw = c.rows[1]
  assert.equal(gw.displayName, 'Acme Gateway')
  assert.equal(gw.declared, true)
  assert.equal(gw.applies, 'restart')
  assert.equal(gw.revision, 7)
  assert.equal(gw.keyRef, 'ACME_KEY')
  assert.equal(gw.keyConfigured, true)
  assert.equal(gw.keyWritable, true)
  assert.equal(gw.editBaseURL, 'https://gw.example/v1')
  assert.equal(gw.editApi, 'openai-completions')
  assert.deepEqual(gw.editModels.map(model => [model.id, model.name]), [['acme-1', 'Acme One']])
  assert.equal(gw.editModels[0].efforts.length, 0)
  assert.equal('secret' in JSON.parse(JSON.stringify(gw)), false)

  const missing = c.rows[2]
  assert.equal(missing.available, false)
  assert.equal(missing.configured, false)
  assert.equal(missing.keyRef, '')
  assert.equal(missing.editModels.length, 0)
})

test('HarmonyOS derives pi-ai key references and tolerates absent credential state', async () => {
  const { readProviderCatalog, providerCredentialRefs } = await load()
  const f = fixture()
  delete f.credentials.ACME_KEY
  const c = readProviderCatalog(f.providers, f.described, f.credentials)
  const gw = c.rows[1]
  assert.equal(gw.keyRef, 'ACME_KEY')
  assert.equal(gw.keyConfigured, false)
  assert.equal(gw.keyWritable, true)
  assert.deepEqual(providerCredentialRefs(f.providers, f.described), ['DEEPSEEK_API_KEY', 'ACME_KEY'])
  assert.deepEqual(providerCredentialRefs([], f.described), [])

  const derived = readProviderCatalog([{ provider: 'open-router', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'open-router'] }],
    { writable: true, namespaces: [{ ns: 'llm-pi-ai', revision: 1, value: {}, user: {} }] }, {})
  assert.equal(derived.rows[0].keyRef, 'OPEN_ROUTER_API_KEY')

  const readonly = readProviderCatalog(f.providers, { writable: false, hasDocument: true, namespaces: f.described.namespaces }, {})
  assert.equal(readonly.writable, false)
  assert.ok(readonly.rows.every(row => row.writable === false))
})

test('HarmonyOS draft is a copy and validates the Web model-settings fields', async () => {
  const { modelProviderDraft, providerDraftError, readProviderCatalog } = await load()
  const f = fixture()
  const row = readProviderCatalog(f.providers, f.described, f.credentials).rows[1]
  const draft = modelProviderDraft(row)
  assert.deepEqual([draft.baseURL, draft.api, draft.keyDraft, draft.clearKey],
    ['https://gw.example/v1', 'openai-completions', '', false])
  draft.models[0].name = 'Changed'
  draft.models[0].efforts.push({ id: 'fast', name: '', description: '' })
  assert.equal(row.editModels[0].name, 'Acme One')
  assert.equal(row.editModels[0].efforts.length, 0)

  const base = modelProviderDraft(row)
  assert.equal(providerDraftError(row, base), '')
  assert.equal(providerDraftError(row, { ...base, baseURL: '' }), '')
  assert.equal(providerDraftError(row, { ...base, baseURL: 'https://host.example/v1' }), '')
  assert.match(providerDraftError(row, { ...base, baseURL: 'ftp://host' }), /API 地址/)
  assert.match(providerDraftError(row, { ...base, baseURL: 'http://' }), /API 地址/)
  assert.match(providerDraftError(row, { ...base, baseURL: 'https://exa mple.com' }), /API 地址/)

  const noId = { ...base, models: [{ id: '', name: '', efforts: [], defaultEffort: '', raw: {} }] }
  assert.match(providerDraftError(row, noId), /模型 ID 不能为空/)
  const duplicate = { ...base, models: [
    { id: 'm', name: '', efforts: [], defaultEffort: '', raw: {} },
    { id: 'm', name: '', efforts: [], defaultEffort: '', raw: {} },
  ] }
  assert.match(providerDraftError(row, duplicate), /不能重复/)
  const control = { ...base, models: [{ id: 'bad\nid', name: '', efforts: [], defaultEffort: '', raw: {} }] }
  assert.match(providerDraftError(row, control), /模型 ID/)

  const efforts = Array.from({ length: 13 }, (_, index) => ({ id: 'e' + index, name: '', description: '' }))
  const tooMany = { ...base, models: [{ id: 'm', name: '', efforts, defaultEffort: '', raw: {} }] }
  assert.match(providerDraftError(row, tooMany), /最多配置 12 个思考档位/)
  const badEffort = { ...base, models: [{ id: 'm', name: '',
    efforts: [{ id: 'bad id', name: '', description: '' }], defaultEffort: '', raw: {} }] }
  assert.match(providerDraftError(row, badEffort), /点击|字母、数字/)
  const dupEffort = { ...base, models: [{ id: 'm', name: '',
    efforts: [{ id: 'fast', name: '', description: '' }, { id: 'fast', name: '', description: '' }],
    defaultEffort: '', raw: {} }] }
  assert.match(providerDraftError(row, dupEffort), /不能重复/)
  const badDefault = { ...base, models: [{ id: 'm', name: '',
    efforts: [{ id: 'fast', name: '', description: '' }], defaultEffort: 'slow', raw: {} }] }
  assert.match(providerDraftError(row, badDefault), /默认思考档位/)

  assert.match(providerDraftError({ ...row, keyRef: '' }, { ...base, keyDraft: 'typed' }), /凭据引用/)
  const readonlyRow = { ...row, writable: false }
  assert.match(providerDraftError(readonlyRow, base), /只读/)
})

test('HarmonyOS plans only changed settings fields and never puts the key in settings.mutate', async () => {
  const { providerSettingsOps, planProviderSave, readProviderCatalog } = await load()
  const f = fixture()
  const row = readProviderCatalog(f.providers, f.described, f.credentials).rows[0]
  const base = { baseURL: 'https://proxy.example/v1', api: '', models: row.editModels, keyDraft: '', clearKey: false }
  assert.deepEqual(providerSettingsOps(row, base), [])

  const changed = providerSettingsOps(row, { ...base, baseURL: 'https://next.example/v1' })
  assert.deepEqual(changed, [{ op: 'set', path: ['baseURL'], value: 'https://next.example/v1' }])

  const cleared = providerSettingsOps(row, { ...base, baseURL: '' })
  assert.deepEqual(cleared, [{ op: 'unset', path: ['baseURL'] }])

  const apiRow = readProviderCatalog(f.providers, f.described, f.credentials).rows[1]
  const apiBase = { baseURL: apiRow.editBaseURL, api: apiRow.editApi, models: apiRow.editModels,
    keyDraft: '', clearKey: false }
  assert.deepEqual(providerSettingsOps(apiRow, apiBase), [])
  const apiChanged = providerSettingsOps(apiRow, { ...apiBase, api: 'anthropic-messages' })
  assert.deepEqual(apiChanged, [{ op: 'set', path: ['providers', 'acme-gateway', 'api'], value: 'anthropic-messages' }])

  const edited = apiBase.models.map(model => ({ ...model, name: 'Renamed' }))
  const modelsOps = providerSettingsOps(apiRow, { ...apiBase, models: edited })
  assert.equal(modelsOps.length, 1)
  assert.equal(modelsOps[0].op, 'set')
  assert.deepEqual(modelsOps[0].path, ['providers', 'acme-gateway', 'models'])
  assert.equal(modelsOps[0].value[0].name, 'Renamed')
  assert.deepEqual(modelsOps[0].value[0].inputModalities, ['text', 'image'])

  const withEffort = apiBase.models.map(model => ({ ...model, efforts: [
    { id: 'fast', name: '快速', description: '' }, { id: 'deep', name: '', description: '更充分' }],
    defaultEffort: 'fast' }))
  const reasoningOps = providerSettingsOps(apiRow, { ...apiBase, models: withEffort })
  assert.deepEqual(reasoningOps[0].value[0].reasoning, {
    efforts: [{ id: 'fast', name: '快速' }, { id: 'deep', description: '更充分' }], defaultEffort: 'fast',
  })

  const deriveRow = { ...apiRow, userProfile: { models: apiRow.userProfile.models } }
  const keyed = providerSettingsOps(deriveRow, { ...apiBase, keyDraft: 'secret-value' })
  const paths = keyed.map(op => op.path.join('/'))
  assert.ok(paths.includes('providers/acme-gateway/apiKeyEnv'))
  assert.equal(JSON.stringify(keyed).includes('secret-value'), false)

  const plan = planProviderSave(apiRow, { ...apiBase, baseURL: 'https://changed.example/v1', keyDraft: 'secret-value' })
  assert.equal(plan.error, '')
  assert.equal(plan.credential.action, 'set')
  assert.equal(plan.credential.ref, 'ACME_KEY')
  assert.equal(plan.credential.value, 'secret-value')
  assert.equal(JSON.stringify(plan.ops).includes('secret-value'), false)

  const before = JSON.stringify(apiBase)
  const invalid = planProviderSave(apiRow, { ...apiBase, models: [{ id: '', name: '', efforts: [], defaultEffort: '', raw: {} }] })
  assert.match(invalid.error, /模型 ID/)
  assert.deepEqual(invalid.ops, [])
  assert.equal(invalid.credential.action, 'none')
  assert.equal(JSON.stringify(apiBase), before)
})

test('HarmonyOS separates credential set/unset from settings changes', async () => {
  const { providerCredentialChange, readProviderCatalog } = await load()
  const f = fixture()
  const row = readProviderCatalog(f.providers, f.described, f.credentials).rows[1]
  assert.deepEqual(providerCredentialChange(row, { baseURL: '', api: '', models: [], keyDraft: '', clearKey: false }),
    { action: 'none', ref: '' })
  assert.deepEqual(providerCredentialChange(row, { baseURL: '', api: '', models: [], keyDraft: '  k  ', clearKey: false }),
    { action: 'set', ref: 'ACME_KEY', value: 'k' })
  assert.deepEqual(providerCredentialChange(row, { baseURL: '', api: '', models: [], keyDraft: '', clearKey: true }),
    { action: 'unset', ref: 'ACME_KEY' })
  assert.deepEqual(providerCredentialChange(row, { baseURL: '', api: '', models: [], keyDraft: 'k', clearKey: true }),
    { action: 'set', ref: 'ACME_KEY', value: 'k' })
  const missing = { ...row, keyConfigured: false }
  assert.deepEqual(providerCredentialChange(missing, { baseURL: '', api: '', models: [], keyDraft: '', clearKey: true }),
    { action: 'none', ref: '' })
})

test('HarmonyOS keeps a saved snapshot so a failed key write can be retried once', async () => {
  const { planProviderSave, providerSettingsOps, withSavedDraft, readProviderCatalog } = await load()
  const f = fixture()
  const row = readProviderCatalog(f.providers, f.described, f.credentials).rows[1]
  const draft = { baseURL: 'https://new.example/v1', api: 'openai-completions', models: row.editModels,
    keyDraft: 'new-key', clearKey: false }
  const first = planProviderSave(row, draft)
  assert.equal(first.ops.length, 1)
  assert.deepEqual(first.ops.map(op => op.path.join('/')), ['providers/acme-gateway/baseURL'])

  const saved = withSavedDraft(row, draft, 8)
  assert.equal(saved.revision, 8)
  assert.equal(saved.editBaseURL, 'https://new.example/v1')
  const retry = planProviderSave(saved, draft)
  assert.deepEqual(retry.ops, [])
  assert.equal(retry.credential.action, 'set')
  assert.deepEqual(providerSettingsOps(saved, { ...draft, keyDraft: '' }), [])
  assert.equal(saved.keyConfigured, true)
})

test('HarmonyOS filters discovery results and only adds selected unknown models', async () => {
  const { readDiscoveredModels, mergeDiscoveredModels, discoverRequest, readProviderCatalog } = await load()
  const f = fixture()
  const row = readProviderCatalog(f.providers, f.described, f.credentials).rows[1]
  const found = readDiscoveredModels({ models: [
    { id: 'new-1', name: ' New One ', contextWindow: 128000, maxTokens: 8192 },
    { id: 'new-1', name: 'duplicate' },
    { id: 'bad\nid' },
    { id: '' },
    { id: 'new-2', contextWindow: -1, maxTokens: 1.5 },
    'not-an-object',
  ] })
  assert.deepEqual(found.map(item => item.id), ['new-1', 'new-2'])
  assert.equal(found[0].name, 'New One')
  assert.equal(found[0].contextWindow, 128000)
  assert.equal(found[1].contextWindow, undefined)
  assert.equal(found[1].maxTokens, undefined)

  const merged = mergeDiscoveredModels(row.editModels, ['new-1', 'new-2'], found)
  assert.deepEqual(merged.map(model => model.id), ['acme-1', 'new-1', 'new-2'])
  assert.equal(merged[1].contextWindow, 128000)
  assert.equal(merged[1].name, 'New One')
  const again = mergeDiscoveredModels(merged, ['new-1'], found)
  assert.deepEqual(again.map(model => model.id), ['acme-1', 'new-1', 'new-2'])
  const none = mergeDiscoveredModels(row.editModels, [], found)
  assert.deepEqual(none.map(model => model.id), ['acme-1'])

  const request = discoverRequest(row, { baseURL: ' https://probe.example/v1 ', api: ' openai-completions ',
    models: [], keyDraft: ' draft-key ', clearKey: false })
  assert.deepEqual(request, { settingsNs: 'llm-pi-ai', provider: 'acme-gateway',
    baseURL: 'https://probe.example/v1', api: 'openai-completions', apiKey: 'draft-key' })
  const bare = discoverRequest(row, { baseURL: ' ', api: '', models: [], keyDraft: '', clearKey: false })
  assert.deepEqual(bare, { settingsNs: 'llm-pi-ai', provider: 'acme-gateway' })
})

test('HarmonyOS opens the host settings document only on request and checks the reply', async () => {
  const root = join(__dirname, '../harmonyos-next/entry/src/main/ets')
  const page = readFileSync(join(root, 'components/ModelProvidersPage.ets'), 'utf8')
  const gateway = readFileSync(join(root, 'services/Gateway.ets'), 'utf8')
  const method = (source, start) => {
    const at = source.indexOf(start)
    assert.ok(at >= 0)
    return source.slice(at, source.indexOf('\n  }', at) + 4)
  }
  const Reader = Function('return ' + stripTypeScriptTypes('class Reader {' +
    method(gateway, 'async openSettingsDocument(') + '}'))()
  const Page = Function('return ' + stripTypeScriptTypes('class Page {' +
    method(page, 'private current(') + method(page, 'private say(') +
    method(page, 'private async openSettingsDocument(') + '}'))()
  const reader = new Reader()
  const ui = Object.assign(new Page(), { reader, generation: 1, writable: true, hasDocument: true })
  let calls = 0
  let resolve
  reader.rpc = async (name, body) => {
    assert.equal(name, 'settings.openDocument')
    assert.deepEqual(body, {})
    calls++
    return new Promise(done => { resolve = done })
  }
  for (const [key, disabled] of [['hasDocument', false], ['writable', false], ['loading', true],
    ['saving', true], ['editorProvider', 'active'], ['disposed', true]]) {
    const before = ui[key]
    ui[key] = disabled
    await ui.openSettingsDocument()
    ui[key] = before
  }
  assert.equal(calls, 0)
  const first = ui.openSettingsDocument()
  await ui.openSettingsDocument()
  assert.equal(calls, 1)
  resolve({ opened: true })
  await first
  assert.equal(ui.messageOk, true)
  const failed = ui.openSettingsDocument()
  resolve({ opened: 'yes' })
  await failed
  assert.equal(ui.messageOk, false)
  const stale = ui.openSettingsDocument()
  ui.generation++
  ui.message = 'other host'
  resolve({ opened: true })
  await stale
  assert.equal(ui.message, 'other host')
})
