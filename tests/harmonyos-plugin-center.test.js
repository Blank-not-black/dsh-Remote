'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const source = fs.readFileSync(path.join(root, 'services/Plugins.ets'), 'utf8').replace(/\bexport /g, '')
const page = fs.readFileSync(path.join(root, 'components/PluginCenterPage.ets'), 'utf8')
const methods = page.slice(page.indexOf('  private cancelReview('), page.indexOf('  private runtimeLabel('))
const { pluginIntentAllowed, validPluginPlan, matchingPluginJob, readPluginTicket, Page } =
  Function('return ' + stripTypeScriptTypes(`(function () {
    ${source}
    class GatewayError extends Error {}
    class Page { ${methods} }
    return { pluginIntentAllowed, validPluginPlan, matchingPluginJob, readPluginTicket, Page };
  })()`))()

const name = 'example-plugin'
const profile = 'web'
const id = 'harmonyos-plugin-operation'
const revision = 'a'.repeat(64)
const intent = { id, name, action: 'update', version: '2.0.0', revision }
const managed = { name, version: '1.0.0', enabled: true, bundle: true, managed: true }
const writable = { profile, writable: true, revision, items: [managed], operations: [], capabilities: { preflight: true, restore: true } }

test('HarmonyOS gates plugin writes on the current revision, management capabilities and operation type', () => {
  assert.equal(pluginIntentAllowed(writable, intent), true)
  assert.equal(pluginIntentAllowed({ ...writable, writable: false }, intent), false)
  assert.equal(pluginIntentAllowed({ ...writable, busy: true }, intent), false)
  assert.equal(pluginIntentAllowed({ ...writable, capabilities: {} }, intent), false)
  assert.equal(pluginIntentAllowed(writable, { ...intent, revision: 'b'.repeat(64) }), false)
  assert.equal(pluginIntentAllowed(writable, { ...intent, action: 'install' }), false)
  assert.equal(pluginIntentAllowed(writable, { ...intent, action: 'disable' }), true)
  assert.equal(pluginIntentAllowed(writable, { ...intent, action: 'enable' }), false)
  const remote = 'dsh-remote-plugin'
  const core = '@deepseek-ai/core'
  const state = { ...writable, items: [{ ...managed, name: remote, selfUpdate: true }, { ...managed, name: core }] }
  assert.equal(pluginIntentAllowed(state, { ...intent, name: remote }), true)
  assert.equal(pluginIntentAllowed(state, { ...intent, name: remote, action: 'remove' }), false)
  assert.equal(pluginIntentAllowed(state, { ...intent, name: core }), false)
  const restore = { ...intent, action: 'restore', restoreFrom: id }
  const operation = { id, name, phase: 'interrupted', canRestore: true }
  assert.equal(pluginIntentAllowed({ ...state, operations: [operation] }, restore), true)
  assert.equal(pluginIntentAllowed({ ...state, operations: [{ ...operation, phase: 'complete' }] }, restore), false)
})

test('HarmonyOS accepts the real host preflight and keeps the precise request after a lost receipt', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harmonyos-plugin-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, 'profiles', profile)
  const pkg = path.join(dir, 'node_modules', name)
  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './patch.yml' } } }))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' }, dsh: { profile: { bundles: [name] } } }))
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), [
    "lockfileVersion: '9.0'",
    'importers:',
    '  .:',
    '    dependencies:',
    '      example-plugin:',
    '        specifier: 1.0.0',
    '        version: 1.0.0',
    'packages:',
    '  example-plugin@1.0.0: {}',
    '',
  ].join('\n'))
  fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'minimumReleaseAge: 1440\n')
  const { createPluginCenter } = await import('../packages/plugin/plugin-center.mjs')
  const center = createPluginCenter({}, { profile: { dir, home, name: profile, cli: path.join(home, 'cli.cjs') },
    publicationTimes: async () => ({ '1.0.0': '2020-01-01T00:00:00Z', '2.0.0': new Date().toISOString() }),
    details: async () => ({ bundle: true }), launch: async () => {} })
  const state = await center.inventory()
  const ticket = { profile, intent: { ...intent, revision: state.revision } }
  const { plan } = await center.preflight(ticket.intent)
  assert.equal(validPluginPlan(plan, ticket.intent, Date.now()), true)
  assert.equal(validPluginPlan(plan, { ...ticket.intent, version: '3.0.0' }, Date.now()), false)
  assert.equal(validPluginPlan(plan, ticket.intent, plan.expiresAt), false)
  assert.equal(plan.blockers.length, 1)

  let stored
  const requests = []
  const view = new Page()
  const reader = { async submitPlugin(request) {
    assert.deepEqual(JSON.parse(stored), JSON.parse(JSON.stringify(request)))
    requests.push(request)
    await center.handle('POST', '/operations', request.intent)
    if (requests.length === 1) throw new Error('connection closed before receipt')
  } }
  Object.assign(view, { review: ticket, plan, state, fresh: true, ready: true, reader, consent: false,
    async onSaveTicket(value) { stored = JSON.stringify(value) },
    async clearTicket() { stored = undefined; this.pending = undefined },
    refresh() {} })
  await view.confirm()
  assert.equal(requests.length, 0)
  view.consent = true
  await view.confirm()
  assert.equal(requests.length, 1)
  const lost = readPluginTicket(stored)
  assert.deepEqual(lost.intent, requests[0].intent)
  assert.equal(lost.intent.confirmReleasePolicy, true)
  assert.equal(lost.intent.preflightKey, plan.key)
  const jobs = (await center.inventory()).operations
  assert.equal(jobs.length, 1)
  assert.equal(matchingPluginJob(jobs[0], lost), true)
  assert.equal(matchingPluginJob({ ...jobs[0], profile: 'other' }, lost), false)
  assert.equal(matchingPluginJob({ ...jobs[0], version: '3.0.0' }, lost), false)
  await view.submit(lost, false)
  assert.equal(requests.length, 2)
  assert.equal((await center.inventory()).operations.length, 1)
  assert.equal(stored, undefined)
})
