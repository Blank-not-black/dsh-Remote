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
const methods = page.slice(page.indexOf('  private canManage('), page.indexOf('  private runtimeLabel('))
const { pluginIntentAllowed, validPluginPlan, matchingPluginJob, readPluginTicket, comparePluginVersions,
  legacyPluginLockAllowed, Page } =
  Function('return ' + stripTypeScriptTypes(`(function () {
    ${source}
    class GatewayError extends Error {}
    class Page { ${methods} }
    return { pluginIntentAllowed, validPluginPlan, matchingPluginJob, readPluginTicket, comparePluginVersions,
      legacyPluginLockAllowed, Page };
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

async function pluginHost(t, names) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harmonyos-plugin-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, 'profiles', profile)
  const dependencies = Object.fromEntries(names.map(name => [name, '1.0.0']))
  for (const name of names) {
    const pkg = path.join(dir, 'node_modules', name)
    fs.mkdirSync(pkg, { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './patch.yml' } } }))
  }
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies, dsh: { profile: { bundles: names } } }))
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), [
    "lockfileVersion: '9.0'",
    'importers:',
    '  .:',
    '    dependencies:',
    ...names.flatMap(name => ['      ' + name + ':', '        specifier: 1.0.0', '        version: 1.0.0']),
    'packages:',
    ...names.map(name => '  ' + name + '@1.0.0: {}'),
    '',
  ].join('\n'))
  fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'minimumReleaseAge: 1440\n')
  const { createPluginCenter } = await import('../packages/plugin/plugin-center.mjs')
  return createPluginCenter({}, { profile: { dir, home, name: profile, cli: path.join(home, 'cli.cjs') },
    publicationTimes: async () => ({ '1.0.0': '2020-01-01T00:00:00Z', '2.0.0': new Date().toISOString() }),
    details: async () => ({ bundle: true }), launch: async () => {} })
}

test('HarmonyOS accepts the real host preflight and keeps the precise request after a lost receipt', async t => {
  const center = await pluginHost(t, [name])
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

test('HarmonyOS checks current registry plugins, rejects stale inventory and compares complete numeric versions', async () => {
  assert.equal(comparePluginVersions('9007199254740993.0.0', '9007199254740992.0.0'), 1)
  assert.equal(comparePluginVersions('1.0.0-rc.10', '1.0.0-rc.2'), 1)
  assert.equal(comparePluginVersions('1.0.0', '1.0.0-rc.0'), 1)
  assert.equal(comparePluginVersions('1.0.0+new', '1.0.0+old'), 0)
  assert.equal(comparePluginVersions('1.0.0-rc.01', '1.0.0'), null)
  const items = [
    { ...managed, requested: '^1.0.0' },
    { ...managed, name: 'linked-plugin', requested: 'file:../linked' },
    { ...managed, name: 'dsh-remote-plugin', requested: '1.0.0', managed: false, selfUpdate: true },
    { ...managed, name: 'higher-plugin', requested: '4.0.0', version: '4.0.0' },
    { ...managed, name: 'unreachable-plugin', requested: '1.0.0' },
  ]
  const state = { ...writable, items, capabilities: { ...writable.capabilities, updateAll: true } }
  const page = new Page()
  let stateReads = 0
  let changed = false
  const queries = []
  Object.assign(page, { state, batchGeneration: 0, ready: true, fresh: true, reader: {
    async pluginState() {
      stateReads++
      return changed && stateReads === 2 ? { ...state, revision: 'b'.repeat(64) } : state
    },
    async pluginDetails(name, tag) {
      queries.push([name, tag])
      if (name === 'unreachable-plugin') throw new Error('unavailable')
      return { name, version: '2.0.0', bundle: true }
    },
  }, error(error) { return error.message } })
  await page.checkBatch()
  assert.deepEqual(page.batchOffers.map(row => row.name), [name, 'dsh-remote-plugin'])
  assert.equal(page.batchSkipped.length, 3)
  assert.equal(queries.some(([name]) => name === 'linked-plugin'), false)
  assert.ok(queries.every(([, tag]) => tag === 'latest'))
  page.setBatchSelected('dsh-remote-plugin', false)
  assert.deepEqual(page.batchSelected, [name])
  assert.equal(page.canReviewBatch(), true)
  stateReads = 0
  changed = true
  await page.checkBatch()
  assert.equal(page.canReviewBatch(), false)
  assert.match(page.batchError, /主机配置或权限已变化/)
})

test('HarmonyOS binds a real batch plan and durable receipt to the exact selected versions', async t => {
  const remote = 'dsh-remote-plugin'
  const center = await pluginHost(t, [name, remote])
  const state = await center.inventory()
  const targets = [remote, name].map(name => ({ name, version: '2.0.0' }))
  const batch = { id, action: 'update-all', name: 'all-plugins', revision: state.revision, targets }
  assert.equal(pluginIntentAllowed(state, batch), true)
  assert.equal(pluginIntentAllowed(state, { ...batch, targets: [targets[0], targets[0]] }), false)
  assert.equal(pluginIntentAllowed({ ...state, capabilities: { preflight: true } }, batch), false)
  const { plan } = await center.preflight(batch)
  assert.deepEqual(plan.targets.map(row => row.name), [name, remote])
  assert.equal(validPluginPlan(plan, batch, Date.now()), true)
  assert.equal(validPluginPlan({ ...plan, targets: plan.targets.slice(0, 1) }, batch, Date.now()), false)
  assert.equal(validPluginPlan({ ...plan, targets: [plan.targets[0], { ...plan.targets[1], version: '3.0.0' }] }, batch, Date.now()), false)
  const ticket = { profile, intent: batch }
  const page = new Page()
  let saved
  let sends = 0
  Object.assign(page, { state, review: ticket, plan, ready: true, fresh: true, consent: false,
    async onSaveTicket(value) { saved = JSON.stringify(value) }, refresh() {},
    reader: { async submitPlugin(request) {
      sends++
      assert.equal(request.intent.confirmSelfUpdate, true)
      assert.deepEqual(request.intent.targets, targets)
      await center.handle('POST', '/operations', request.intent)
      throw new Error('receipt missing')
    } },
  })
  await page.confirm()
  assert.equal(sends, 0)
  page.consent = true
  await page.confirm()
  const pending = readPluginTicket(saved)
  assert.deepEqual(pending.intent.targets, targets)
  assert.equal(matchingPluginJob((await center.inventory()).operations[0], pending), true)
  const receipt = (await center.inventory()).operations[0]
  assert.equal(matchingPluginJob({ ...receipt, targets: receipt.targets.slice(1) }, pending), false)
  assert.equal(matchingPluginJob({ ...receipt, targets: [receipt.targets[0], receipt.targets[0]] }, pending), false)

  const longTargets = Array.from({ length: 100 }, (_, index) => ({ name: 'example-' + 'x'.repeat(100) + index, version: '2.0.0' }))
  const large = { profile, intent: { ...pending.intent, targets: longTargets } }
  assert.ok(JSON.stringify(large).length > 8192)
  assert.deepEqual(readPluginTicket(JSON.stringify(large)).intent.targets, longTargets)
})

test('HarmonyOS requires a fresh matching legacy lock before removing it', async () => {
  const review = { id, profile, revision }
  const state = { ...writable, busy: true, recovery: { id } }
  assert.equal(legacyPluginLockAllowed(state, review), true)
  assert.equal(legacyPluginLockAllowed({ ...state, recovery: { id: 'new-legacy-lock-0000' } }, review), false)
  assert.equal(legacyPluginLockAllowed({ ...state, writable: false }, review), false)
  const page = new Page()
  let writes = 0
  Object.assign(page, { state, ready: true, fresh: true, reader: { async recoverPluginLock() { writes++ } }, refresh() {} })
  await page.recoverLock()
  assert.equal(writes, 0)
  page.openLockReview()
  page.state = { ...state, revision: 'b'.repeat(64) }
  await page.recoverLock()
  assert.equal(writes, 0)
  page.state = state
  await page.recoverLock()
  assert.equal(writes, 1)
})

// 外观换成 UiChip / UiPrimaryButton / 分段 Tab 与 v8 面板；id、文案、可用性判据与回调保持不变
// （docs/harmonyos-ui-parity.md §2 / §2.1）。
test('HarmonyOS plugin center keeps every control id on the v8 chips and panels', () => {
  for (const id of ['plugin_back', 'plugin_refresh', 'plugin_filter', 'plugin_batch_open', 'plugin_runtime',
    'plugin_lock_open', 'plugin_lock_cancel', 'plugin_lock_confirm', 'plugin_batch_cancel', 'plugin_batch_rescan',
    'plugin_batch_preview', 'plugin_batch_skipped', 'plugin_batch_progress', 'plugin_batch_error',
    'plugin_batch_selection', 'plugin_policy_consent', 'plugin_market_search', 'plugin_market_more',
    'plugin_market_status', 'plugin_market_query', 'plugin_exact_name', 'plugin_exact_version',
    'plugin_exact_lookup', 'plugin_retry_ticket', 'plugin_begin_version', 'plugin_readme', 'plugin_readme_body',
    'plugin_detail_version', 'plugin_cancel', 'plugin_confirm', 'plugin_preflighting',
    'plugin_pending', 'plugin_status', 'plugin_profile', 'plugin_center_page', 'plugin_installed_group',
    'plugin_jobs_group', 'plugin_market_group']) {
    assert.ok(page.includes("'" + id + "'"), `plugin center must keep ${id}`)
  }
  for (const prefix of ['plugin_details_', 'plugin_toggle_', 'plugin_remove_', 'plugin_market_item_',
    'plugin_restore_', 'plugin_job_log_', 'plugin_batch_pick_', 'plugin_batch_plan_', 'plugin_batch_result_',
    'plugin_job_', 'plugin_tab_']) {
    assert.ok(page.includes("'" + prefix + "' +"), `plugin center must keep ${prefix}<key>`)
  }
  // 次级操作是 UiChip、唯一强调动作是 UiPrimaryButton；Tab 是分段 chip 组（选中 accentSoft + 700）。
  assert.match(page, /UiChip\(\{ label: '详情'/)
  assert.match(page, /UiPrimaryButton\(\{ label: '确认提交'/)
  assert.match(page, /UiPrimaryButton\(\{ label: '预检所选'/)
  assert.match(page, /fontWeight\(this\.tab === tab \? FontWeight\.Bold : FontWeight\.Normal\)/)
  assert.match(page, /backgroundColor\(this\.tab === tab \? palette\(this\.paletteId\)\.accentSoft : Color\.Transparent\)/)
  assert.match(page, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)[\s\S]{0,200}?\.borderRadius\(10\)/,
    'the tab group is a bg2 segmented container with radius 10')
  // 危险操作（卸载）是 errorSoft 底 + errorLine 描边 + error 字，不是系统默认按钮。
  assert.match(page, /private dangerChip\(label: string, controlId: string, enabled: \(\) => boolean, action: \(\) => void\)/)
  assert.match(page, /\.backgroundColor\(palette\(this\.paletteId\)\.errorSoft\)/)
  assert.match(page, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.errorLine \}\)/)
  // 面板统一 bg2/surface + 1px line + 圆角 18 + 16 内边距。
  assert.ok((page.match(/\.borderRadius\(18\)/g) ?? []).length >= 4, 'every panel keeps radius 18')
  assert.ok((page.match(/\.padding\(SPACE\.xl\)/g) ?? []).length >= 4, 'every panel keeps 16 inner padding')
  // 页面里不再有系统默认样式的裸按钮：Button( 只剩自绘 chip / 分段外壳（卸载、Tab、市场索引）。
  assert.equal((page.match(/\bButton\(/g) ?? []).length, 3, 'only the three v8 shells draw a bare Button')
})
