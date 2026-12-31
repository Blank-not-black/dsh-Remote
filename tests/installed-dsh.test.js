'use strict'

// Opt-in integration against the installed DSH, never the user's profile.
// DSH_TEST_CLI_ROOT points to the @deepseek-ai/dsh package directory.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const net = require('node:net')
const crypto = require('node:crypto')
const { createRequire, stripTypeScriptTypes } = require('node:module')
const { pathToFileURL } = require('node:url')
const { prepareInstalledHarmonyPush, verifyInstalledHarmonyPush } = require('./fixtures/installed-harmonyos-push.cjs')

function loadHarmonyService(name) {
  const source = fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets'), 'utf8')
  return import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
}

test('installed DSH: isolated Web boot and Remote RPC compatibility', { skip: !process.env.DSH_TEST_CLI_ROOT, timeout: 90000 }, async t => {
  const installedVersion = JSON.parse(fs.readFileSync(path.join(process.env.DSH_TEST_CLI_ROOT, 'package.json'))).version
  // Capability gates compare the numeric release track only: 0.2.1-rc.2 and
  // 0.3.0-rc.1 keep the fixtures of their line, while any later major/minor
  // still satisfies every boundary introduced before it. Comparing raw
  // `minor === 2` breaks on 0.3.0-rc.1 and silently drops the durable fixtures.
  const installedRelease = /^(\d+)\.(\d+)\.(\d+)/.exec(installedVersion)
  assert.ok(installedRelease, 'Unsupported installed DSH version: ' + installedVersion)
  const releaseRank = installedRelease.slice(1).map(part => Number(part))
  const releasedAtLeast = ([major, minor, patch]) => releaseRank[0] !== major ? releaseRank[0] > major
    : releaseRank[1] !== minor ? releaseRank[1] > minor : releaseRank[2] >= patch
  const hasJobRoster = releasedAtLeast([0, 2, 0])
  const hasCurrentDescriptor = releasedAtLeast([0, 2, 1])
  const hasIndependentFork = releasedAtLeast([0, 2, 2])
  // The v4 durable log verifies one-based turns and closed step boundaries
  // when the host reopens the source for session.fork.
  const firstTurn = releasedAtLeast([0, 4, 0]) ? 1 : 0
  // DSH 0.3 moved the model catalog from the session-scoped route to a global one.
  const nativeModelCatalog = releasedAtLeast([0, 3, 0])
    ? { route: '/api/models/catalog', method: 'models/catalog' }
    : { route: '/api/session/modelCatalog', method: 'session/modelCatalog' }
  t.diagnostic('Isolated installed DSH ' + installedVersion)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-installed-'))
  const cookieFile = path.join(home, 'upstream.cookie')
  const env = { ...process.env, HOME: home, USERPROFILE: home, DSH_HOME: path.join(home, '.dsh'), DSH_REMOTE_FS_ROOT: home, DSH_REMOTE_TOKEN: 'installed-dsh-test-token', DSH_REMOTE_AUTOSTART: '0', DSH_REMOTE_DSH_COOKIE_FILE: cookieFile, DSH_TELEMETRY_DISABLED: '1' }
  for (const key of Object.keys(env)) if (/proxy|api[_-]?key|secret/i.test(key)) delete env[key]
  // A DSH Desktop shell exports its real profile and session; the isolated Host must not inherit them.
  for (const key of ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_INSTALL_DIR', 'DSH_SESSION_ID', 'DSH_SHELL', 'DSH_NODE_EXECUTABLE']) delete env[key]
  const children = []
  t.after(async () => {
    for (const child of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'exit'); child.kill(); await closed }
    }
    await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const pluginPatch = path.join(home, 'remote.patch.yml')
  const liveQueueSessionId = crypto.randomUUID()
  const liveSteerSessionId = crypto.randomUUID()
  const liveContinuationSessionId = crypto.randomUUID()
  const testCombinedFeatures = process.env.DSH_TEST_HOST_STATE_ONLY === '1' && hasIndependentFork
  const diffWorkspace = path.join(home, 'reference-workspace')
  if (testCombinedFeatures) {
    fs.mkdirSync(diffWorkspace)
    execFileSync('git', ['init', '--quiet'], { cwd: diffWorkspace, env, windowsHide: true })
    fs.writeFileSync(path.join(diffWorkspace, 'fixture reference.txt'), 'before change\n')
  }
  const plugins = [{ id: 'remote-test', name: path.join(__dirname, '../packages/plugin/index.mjs').replace(/\\/g, '/') }]
  const authFixture = path.join(home, 'remote-auth-fixture.mjs')
  fs.writeFileSync(authFixture, `
import { refreshDshUpstreamCookie } from ${JSON.stringify(pathToFileURL(plugins[0].name).href)}
import { register } from ${JSON.stringify(pathToFileURL(path.join(__dirname, '../examples/remote-extensions/host-monitor/remote/actions.js')).href)}
export const inject = ['connection', 'webServer']
export function apply(ctx) {
  let monitor
  ctx.effect(() => () => monitor?.dispose())
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/remote-compat-auth', methods: ['POST'], requestBody: 'buffered',
    async fetch() {
      // Host is fully booted, including the Remote SDK bridge.
      monitor ??= register()
      return Response.json({ ok: await refreshDshUpstreamCookie(ctx) })
    },
  }))
}
`)
  plugins.push({ id: 'remote-auth-fixture', name: authFixture.replace(/\\/g, '/') })
  const harmonyPush = process.env.DSH_TEST_HARMONY_PUSH === '1' ? prepareInstalledHarmonyPush(home) : undefined
  if (harmonyPush) plugins.push(harmonyPush.plugin)
  if (process.env.DSH_TEST_CHAT_FILES_ONLY === '1') {
    const modelFixture = path.join(home, 'local-model.mjs')
    const requireHost = createRequire(path.join(process.env.DSH_TEST_CLI_ROOT, 'package.json'))
    const llmEntry = pathToFileURL(requireHost.resolve('@deepseek-ai/dsh-llm')).href
    fs.writeFileSync(modelFixture, `
import { LlmAdapter } from ${JSON.stringify(llmEntry)}
export const inject = ['llm']
class LocalModel extends LlmAdapter {
  providerInfo(provider) { return { id: provider, name: 'Local test model' } }
  async listModels(provider) { return [{ provider, id: 'local', name: 'Local test model', inputModalities: ['text'] }] }
  async *stream() {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Local attachment reply' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Local attachment reply' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
export function apply(ctx) { ctx.llm.registerAdapter(['remote-fixture'], new LocalModel()) }
`)
    plugins.push({ id: 'remote-local-model', name: modelFixture.replace(/\\/g, '/') })
  }
  if (hasCurrentDescriptor && process.env.DSH_TEST_TEAMS_ROOT) plugins.push({ id: 'teams-published', name: path.join(process.env.DSH_TEST_TEAMS_ROOT, 'lib/index.js').replace(/\\/g, '/'), config: { stateDir: '.agent-teams' } })
  for (const [id, key] of [['cost-published', 'DSH_TEST_COST_ROOT'], ['tasks-published', 'DSH_TEST_TASKBOARD_ROOT'], ['skills-published', 'DSH_TEST_SKILLS_ROOT'], ['context-published', 'DSH_TEST_CONTEXT_ROOT']]) {
    if (process.env[key]) plugins.push({ id, name: path.join(process.env[key], 'lib/index.js').replace(/\\/g, '/') })
  }
  if (hasCurrentDescriptor) {
    // The fixture creates durable history and stops continuation before model execution.
    const fixturePlugin = path.join(home, 'subagent-fixture.mjs')
    fs.writeFileSync(fixturePlugin, `
export const name = 'remote-compat-fixture'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const inject = ['sessions', 'attachments']
export async function apply(ctx) {
  const { sessionFactory } = await import(${JSON.stringify(pathToFileURL(path.join(__dirname, 'fixtures/installed-session.mjs')).href)})
  const createSession = await sessionFactory(ctx)
  const turn = ${firstTurn}, step = ${firstTurn}
  const parent = await createSession('compat-parent', { cwd: ${JSON.stringify(home)} })
  parent.append('turn/start', { turn })
  parent.append('user/message', { id: 'fixture-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Fixture question' }] }, { surfaceOp: 'append' })
  if (step) parent.append('step/start', { turn, step })
  parent.append('assistant/message', { turn, step, stream: [], usage: { inputTokens: 3, outputTokens: 5 }, message: { id: 'fixture-result', role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' }, content: [{ type: 'text', text: 'Fixture result' }] } }, { surfaceOp: 'append' })
  if (step) parent.append('step/end', { turn, step })
  parent.append('turn/end', { turn, reason: { kind: 'completed' } })
  parent.append('turn/start', { turn: turn+1 })
  parent.append('user/message', { id: 'fixture-later', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Later question excluded from fork' }] }, { surfaceOp: 'append' })
  parent.append('turn/end', { turn: turn+1, reason: { kind: 'completed' } })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
  const attachment = await ctx.get('attachments').saveImage({ data: png, mediaType: 'image/png' })
  parent.append('user/message', { id: 'fixture-image', role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment }] }, { surfaceOp: 'append' })
  if (${releasedAtLeast([0, 3, 0])}) {
    const cua = await createSession('compat-cua', { cwd: ${JSON.stringify(home)} })
    cua.append('turn/start', { turn })
    const tool = { name: 'cua_run_code', arguments: JSON.stringify({ description: 'Fixture window' }) }
    if (step) {
      cua.append('step/start', { turn, step })
      cua.append('assistant/message', { turn, step, stream: [], message: { id:'fixture-call',role:'assistant',
        source:{kind:'model',provider:'fixture',model:'fixture'}, content:[{type:'tool-call',id:'fixture-cua',...tool}] } }, { surfaceOp:'append' })
    }
    cua.append('tool/call', { turn, step, callId: 'fixture-cua', ...tool })
    cua.append('tool/result', { turn, step, message: {
      id: 'cua-image', role: 'tool', source: { kind: 'tool', callId: 'fixture-cua' },
      toolCallId: 'fixture-cua', content: [{ type: 'image', attachment }], isError: false,
    } }, { surfaceOp: 'append' })
    if (step) cua.append('step/end', { turn, step })
    cua.append('turn/end', { turn, reason: { kind: 'completed' } })
    await ctx.sessions.flush(cua)
  }
  const child = await createSession('compat-child', { cwd: ${JSON.stringify(home)}, parentSession: parent.id, origin: 'subagent' })
  child.append('subagent/descriptor', { version: 3, mode: 'one-shot', provider: 'compat-fixture', label: 'Fixture child' })
  parent.append('subagent/catalog', { version: 0, childId: child.id, childCreatedAt: child.header.createdAt, mode: 'one-shot', label: 'Fixture child' })
  const grandchild = await createSession('compat-grandchild', { cwd: ${JSON.stringify(home)}, parentSession: child.id, origin: 'subagent' })
  grandchild.append('subagent/descriptor', { version: 3, mode: 'one-shot', provider: 'compat-fixture', label: 'Fixture grandchild' })
  child.append('subagent/catalog', { version: 0, childId: grandchild.id, childCreatedAt: grandchild.header.createdAt, mode: 'one-shot', label: 'Fixture grandchild' })
  if (${hasIndependentFork}) {
    parent.append('team/mode', { enabled: true })
    parent.append('team/task', { version: 2, teamId: parent.id, task: { id: 'task-1', revision: 1, subject: 'Fixture team work', description: '', status: 'in_progress', ownerId: child.id, ownerName: 'worker', blockedBy: [], writeScopes: [] } })
  }
  function appendFailure(session) {
    session.append('turn/start', { turn })
    session.append('user/message', { id: 'fixture-admitted', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Fixture admitted work' }] }, { surfaceOp: 'append' })
    if (step) session.append('step/start', { turn, step })
    session.append('assistant/attempt', { turn, step, stream: [{ type: 'reasoning-chunks', time0: Date.now(), index: 0, dt: [0], texts: ['Fixture preserved reasoning'] }, { type: 'chunk', time: Date.now(), chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT', message: 'Fixture provider timeout', status: 504 } } } }] })
    if (step) session.append('step/end', { turn, step })
    session.append('turn/end', { turn, reason: { kind: 'error', error: { code: 'TIMEOUT', message: 'Fixture provider timeout', status: 504 } } })
  }
  appendFailure(await createSession('compat-provider-failure', { cwd: ${JSON.stringify(home)} }))
  let releaseSteer
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (agent.session.id === ${JSON.stringify(liveContinuationSessionId)}) throw new Error('Compatibility fixture stops before model execution')
    if (${testCombinedFeatures} && agent.session.id === ${JSON.stringify(liveSteerSessionId)}) {
      await new Promise(resolve => {
        const timeout = setTimeout(resolve, 20000)
        releaseSteer = () => { clearTimeout(timeout); resolve() }
      })
      throw new Error('Steering fixture stops before model execution')
    }
    return next()
  })
  const queued = await createSession('compat-queue-state', { cwd: ${JSON.stringify(home)} })
  const message = (id, source, content) => ({ id, role: 'user', source, content })
  queued.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message('fixture-queued', { kind: 'user' }, [{ type: 'text', text: 'Queued fixture' }])] })
  queued.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message('fixture-steered', { kind: 'user' }, [{ type: 'text', text: 'Steered fixture' }]), message('fixture-context', { kind: 'system' }, [{ type: 'text', text: 'Context fixture' }])] })
  await ctx.sessions.flush(queued)
  ctx.on('agent/created', ({ agent }) => {
    if (agent.session.id === ${JSON.stringify(liveContinuationSessionId)}) appendFailure(agent.session)
    if (agent.session.id === ${JSON.stringify(liveQueueSessionId)}) {
      agent.inject(message('fixture-editable', { kind: 'user' }, [{ type: 'text', text: 'Editable fixture' }]))
    }
  })
  if (${testCombinedFeatures}) ctx.inject(['connection', 'agents', 'tools', 'workspaceChanges'], (fixture) => {
    fixture.connection.fetch.register({
      path: '/api/remote-compat-fixture', methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        try {
          const { sessionId, task } = await request.json()
          const agent = fixture.agents.get(sessionId)
          if (!agent) return new Response('Fixture agent unavailable', { status: 404 })
          if (task === 'release-steer' && sessionId === ${JSON.stringify(liveSteerSessionId)}) {
            releaseSteer?.()
            return Response.json({ ok: true })
          }
          if (task === 'review') {
            const tool = fixture.tools.get('exit_plan_mode', agent)
            if (!tool) return new Response('Plan tool unavailable', { status: 404 })
            const result = await tool.execute({ plan: '# Fixture plan\\nCheck the integrated controls.' }, {
              agent, callId: 'fixture-plan-review', signal: AbortSignal.timeout(12000),
            })
            return Response.json(result)
          }
          const { session } = agent
          session.append('turn/start', { turn: 1 })
          // Await the real workspace recorder's initial snapshot before editing.
          await fixture.parallel('agent/turn-stopping', { agent, turn: 1 })
          await writeFile(join(${JSON.stringify(diffWorkspace)}, 'fixture reference.txt'), 'after change\\n')
          session.append('deliverables/presented', { turn: 1, callId: 'fixture-delivered-reference',
            files: [{ path: 'fixture reference.txt', description: 'Output included in the session' }] })
          session.append('tool/result', { turn: 1, step: 0, message: {
            id: 'fixture-change-result', role: 'tool', source: { kind: 'tool', callId: 'fixture-file-update' },
            toolCallId: 'fixture-file-update', content: [{ type: 'text', text: 'Updated fixture file' }], isError: false,
          } }, { surfaceOp: 'append' })
          await fixture.parallel('agent/turn-stopping', { agent, turn: 1 })
          session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
          await fixture.sessions.flush(session)
          return Response.json({ ok: true })
        } catch (error) {
          return new Response(String(error), { status: 500 })
        }
      },
    })
  })
}
`)
    plugins.push({ id: 'subagent-fixture', name: fixturePlugin.replace(/\\/g, '/') })
  }
  const startupPatch = [{ insert: plugins }]
  if (testCombinedFeatures) startupPatch.push({ id: 'session-query-sqlite', config: { path: ':memory:', openAt: 'first-search' } })
  fs.writeFileSync(pluginPatch, JSON.stringify(startupPatch))
  const reserve = net.createServer()
  reserve.listen(0, '127.0.0.1')
  await once(reserve, 'listening')
  const port = reserve.address().port
  await new Promise(resolve => reserve.close(resolve))
  const base = `http://127.0.0.1:${port}`
  env.DSH_REMOTE_GATEWAY = base
  const dsh = spawn(process.execPath, [path.join(process.env.DSH_TEST_CLI_ROOT, 'lib/bin.js'), '--profile', 'web', '--patch', pluginPatch, '--host', '127.0.0.1', '--port', '0', '--no-open'], { cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(dsh)
  let logs = ''
  for (const output of [dsh.stdout, dsh.stderr]) output.on('data', chunk => { logs += chunk })
  const deadline = Date.now() + 60000
  let url
  while (Date.now() < deadline && dsh.exitCode === null) {
    url = logs.match(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/)?.[0]
    if (url) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(url, logs.replace(/(token[=:])[^\s&]+/gi, '$1[redacted]'))
  t.diagnostic('DSH startup URL found')
  const response = await fetch(url, { redirect: 'manual' })
  assert.equal(response.status, 303)
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const pluginPage = await fetch(new URL('/remote/', url), { headers: { cookie } })
  assert.equal(pluginPage.status, 200, 'Remote plugin mounted on the real DSH Web server')
  if (releasedAtLeast([0, 2, 3])) {
    const launch = new URL('/remote/admin/api/browser-launch', url)
    const headers = { 'x-dsh-remote-client': 'entry' }
    assert.equal((await fetch(launch, { method: 'POST', headers })).status, 401)
    assert.equal((await fetch(launch, { method: 'POST', headers: { ...headers, cookie, origin: 'https://untrusted.invalid' } })).status, 403)
    const authenticated = await fetch(launch, { method: 'POST', headers: { ...headers, cookie } })
    assert.equal(authenticated.status, 200)
    const landing = new URL((await authenticated.json()).url)
    assert.equal(landing.origin, new URL(url).origin)
    assert.equal(landing.hash, '#dsh-remote-connect')
    assert.ok(landing.searchParams.get('token'))
    const phoneSettings = new URL('/remote/admin/api/phone-settings', url)
    const phoneHeaders = { 'x-dsh-remote-client': 'settings', 'content-type': 'application/json' }
    // Exercise actual Host authentication without touching any gateway.
    const settings = headers => fetch(phoneSettings, { method: 'POST', headers, body: '{"action":"unknown"}' })
    assert.equal((await settings(phoneHeaders)).status, 401)
    assert.equal((await settings({ ...phoneHeaders, cookie, origin: 'https://untrusted.invalid' })).status, 403)
    assert.equal((await settings({ ...phoneHeaders, cookie })).status, 400)
    // This test uses an explicit external gateway override. Never inspect
    // host firewall rules, including when the owner is authenticated.
    const diagnose = headers => fetch(phoneSettings, { method: 'POST', headers, body: '{"action":"lanCheck"}' })
    assert.equal((await diagnose(phoneHeaders)).status, 401)
    assert.equal((await diagnose({ ...phoneHeaders, cookie, 'x-forwarded-host': 'proxy.invalid' })).status, 403)
    assert.deepEqual(await (await diagnose({ ...phoneHeaders, cookie })).json(), { ok: true, reason: 'external', adapters: [] })
  }
  for (const asset of ['account-tree.js', 'skins/custom/skill.json', 'skins/custom/pack.js', 'skins/custom/library.js', 'skins/custom/skin.css', 'remote-extensions.js', 'remote-extensions.css', 'genui.js', 'genui.css', 'md.js', 'subagents.js', 'subagents.css', 'turn-results.js', 'teams.js', 'announcement-forms.js', 'host-queue.js', 'host-schedule.js', 'host-state.css']) {
    const served = await fetch(new URL('/remote/' + asset, url), { headers: { cookie } })
    assert.equal(served.status, 200)
    assert.equal(await served.text(), fs.readFileSync(path.join(__dirname, '../public', asset), 'utf8'), 'DSH serves current ' + asset)
  }
  for (const asset of ['icon.svg', 'plugin-icon.svg']) {
    const served = await fetch(new URL('/remote/' + asset, url), { headers: { cookie } })
    assert.equal(served.status, 200)
    assert.match(served.headers.get('content-type'), /^image\/svg\+xml\b/)
    assert.equal(await served.text(), fs.readFileSync(path.join(__dirname, '../public', asset), 'utf8'))
  }
  assert.equal(fs.existsSync(cookieFile), false, 'fixture starts without a gateway credential')
  const exchanged = await fetch(new URL('/api/remote-compat-auth', url), { method: 'POST', headers: { cookie } })
  assert.equal(exchanged.status, 200)
  assert.deepEqual(await exchanged.json(), { ok: true }, 'Remote obtains the Host cookie from its signed entry')
  assert.ok(fs.statSync(cookieFile).size > 0)
  const gateway = spawn(process.execPath, [...(harmonyPush?.args ?? []), path.join(__dirname, '../gateway.js')], {
    cwd: home,
    env: { ...env, HOST: '127.0.0.1', PORT: String(port), TOKEN: env.DSH_REMOTE_TOKEN,
      DSH_UPSTREAM: new URL(url).origin, DSH_REMOTE_DSH_COOKIE_FILE: cookieFile, UPDATE_CHECK_URL: 'http://127.0.0.1:1/update.json',
      DSH_REMOTE_HARMONY_PUSH_CONFIG: '', ...harmonyPush?.env },
    windowsHide: true, stdio: 'ignore',
  })
  children.push(gateway)
  let ready = false
  for (let i = 0; i < 100; i++) {
    try { ready = (await fetch(base + '/health')).ok } catch {}
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(ready)
  if (releasedAtLeast([0, 2, 3])) await t.test('owner tree is managed through the authenticated local Host panel only', async () => {
    const endpoint = new URL('/remote/admin/api/tree', url)
    const options = {method:'POST',headers:{origin:endpoint.origin,'content-type':'application/json','x-dsh-remote-client':'admin'},
      body:JSON.stringify({action:'create',name:'local fixture',cloud:false})}
    assert.equal((await fetch(endpoint,options)).status,401)
    const request = headers => fetch(endpoint,{...options,headers:{...options.headers,cookie,...headers}})
    assert.equal((await request({'x-forwarded-for':'192.0.2.1'})).status,403)
    const created = await request({})
    assert.equal(created.status,200)
    const view = await created.json()
    assert.equal(view.hosts.length,1)
    assert.equal(view.cloud,false)
    assert.equal(view.wallet,undefined)
    for (const extra of [{origin:base},{}]) {
      const viaGateway = await fetch(base + endpoint.pathname,{...options,headers:{...extra,'x-dsh-remote-client':'admin',
        'content-type':'application/json',authorization:'Bearer '+env.DSH_REMOTE_TOKEN},body:JSON.stringify({action:'backup'})})
      assert.equal(viaGateway.status,403)
      assert.equal((await viaGateway.json()).error,'LOCAL_MANAGEMENT_REQUIRED')
    }
  })
  const pluginStateResponse = await fetch(base + '/remote/api/plugins/state', { headers: { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}` } })
  assert.equal(pluginStateResponse.status, 200)
  const pluginState = await pluginStateResponse.json()
  assert.equal(pluginState.profile, 'web', 'plugin manager detects the actual isolated boot profile')
  assert.equal(pluginState.writable, true, 'DSH CLI path is resolved from this running installation')
  assert.equal(pluginState.runtimeAvailable, true)
  assert.ok(pluginState.runtime.length > 0)
  for (const [id, key] of [['cost-published', 'DSH_TEST_COST_ROOT'], ['tasks-published', 'DSH_TEST_TASKBOARD_ROOT'], ['skills-published', 'DSH_TEST_SKILLS_ROOT'], ['context-published', 'DSH_TEST_CONTEXT_ROOT']]) {
    if (process.env[key]) assert.ok(pluginState.runtime.some(row => row.id.endsWith(':' + id) && row.phase === 'active'), id + ' runtime is active')
  }
  assert.equal((await fetch(base + '/remote/api/plugins/state')).status, 401)
  const remoteHeaders = { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}`, 'content-type': 'application/json' }
  if (releasedAtLeast([0,2,3])) await t.test('skin profile uses authenticated same-origin loopback requests only', async () => {
    const origin = new URL(url).origin
    const route = '/remote/admin/api/skin-packages'
    const headers = {cookie, origin, 'content-type':'application/json','x-dsh-remote-client':'admin'}
    const request = (body, extra = {}, host = origin) => fetch(host + route, {
      method:'POST', headers:{ ...headers, ...extra }, body:JSON.stringify(body)
    })
    const list = {action:'list'}
    assert.equal((await request(list,{cookie:''})).status,401)
    for (const extra of [{origin:'https://example.invalid'},{'x-forwarded-for':'127.0.0.1'},
      {'x-dsh-remote-client':'extension-owner'}, {'sec-fetch-site':'cross-site'}]) {
      assert.equal((await request(list,extra)).status,403)
    }
    const initial = await (await request(list)).json()
    assert.deepEqual(initial.rows,[])
    const text = fs.readFileSync(path.join(__dirname,'../packages/plugin/skills/dsh-remote-skin/assets/tide.dshskin.json'),'utf8')
    const install = {action:'install',id:'custom:jade-tide',text,revision:initial.revision}
    assert.equal((await request(install)).status,200)
    const native = {'x-dsh-remote-client':'settings'}
    assert.equal((await (await request(list,native)).json()).active,install.id)
    assert.equal((await request(list,{...native,cookie:''})).status,401)
    assert.equal((await request(list,{...native,'x-forwarded-for':'127.0.0.1'})).status,403)
    assert.equal((await request(list,{...native,origin:'https://untrusted.invalid'})).status,403)
    assert.equal((await request(install)).status,409)
    assert.equal((await (await request({action:'current'})).json()).current,text)
    const forwarded = await fetch(base + route, {method:'POST',headers:{...remoteHeaders,origin:base,
      'x-dsh-remote-client':'admin'},body:JSON.stringify(list)})
    assert.ok([401,403,404].includes(forwarded.status), 'gateway must never provide access to the profile library')
  })
  await t.test('Remote UI SDK on installed Host: device grant, render, sample, revoke, close', async () => {
    const extensionId = 'example.host-monitor:panel'
    const grants = path.join(env.DSH_HOME, 'profiles', 'web', 'remote-extension-grants.json')
    const admin = (action, body) => fetch(base + '/admin/api/device-keys/' + action, {
      method:'POST', headers:remoteHeaders, body:JSON.stringify(body),
    })
    const created = await admin('create', { note:'SDK test', hostStateReadOnly:true })
    assert.equal(created.status,201)
    const {entry} = await created.json()
    const headers = { ...remoteHeaders, authorization:'Bearer ' + entry.token }
    const request = (route, body) => fetch(base + '/remote/api/extensions/' + route, {
      headers, ...(body ? {method:'POST',body:JSON.stringify(body)} : {}),
    })
    assert.equal((await admin('mode',{enabled:true})).status,200)
    try {
      assert.equal((await request('render',{extensionId})).status,403)
      const route = '/remote/admin/api/extension-grants'
      const manage = async (data, origin = base, auth = remoteHeaders) => {
        const res = await fetch(origin + route, {method:'POST',headers:{...auth,origin,'x-dsh-remote-client':'admin'},
          body:JSON.stringify({deviceId:entry.id,...data})})
        assert.equal(res.status,200)
        return res.json()
      }
      const initial = await manage({action:'list'})
      assert.deepEqual(initial.grants,[])
      if (releasedAtLeast([0,2,3])) {
        const direct = await manage({action:'list'}, new URL(url).origin, {cookie,'content-type':'application/json'})
        assert.equal(direct.revision,initial.revision)
      }
      const saved = await manage({action:'save',revision:initial.revision,extensionId,
        version:'0.1.0',context:{},methods:['sample'],resources:[]})
      const listing = await (await request('list')).json()
      assert.ok(listing.extensions.some(ext => ext.extensionId === extensionId))
      const { page } = await (await request('render',{extensionId})).json()
      assert.equal(page.revision,1)
      const key = {extensionId,pageId:page.pageId}
      const sample = await request('action',{...key,method:'sample',expectedRevision:1,requestId:'installed-sample'})
      assert.equal((await sample.json()).status,'completed')
      const other = await (await request('render',{extensionId})).json()
      assert.equal((await request('close',{extensionId,pageId:other.page.pageId})).status,200)
      await manage({action:'revoke',revision:saved.revision,rule:saved.grants[0].rule})
      assert.equal((await request('render',key)).status,404, 'revocation closes the existing page')
      assert.equal((await request('render',{extensionId})).status,403, 'opening another page is denied')
      assert.equal((await request('close',key)).status,404, 'the invalidated handle is gone')
    } finally {
      fs.rmSync(grants,{force:true})
      assert.equal((await admin('mode',{enabled:false})).status,200)
    }
  })
  const rawRpc = async (method, payload = {}) => {
    const res = await fetch(base + '/api/' + method, { method: 'POST', headers: remoteHeaders, body: JSON.stringify({ type: 'client-request', rpcId: 'smoke-' + method, method, payload }) })
    try { return await res.json() }
    catch { throw Error(`${method} returned HTTP ${res.status} without a JSON envelope`) }
  }
  const rpc = async (method, payload) => {
    const body = await rawRpc(method, payload)
    assert.equal(body.result?.ok, true, `${method}: ${JSON.stringify(body)}`)
    return body.result.value
  }
  assert.ok(Array.isArray((await rpc('session.list')).items))
  const created = await rpc('session.create', { cwd: home })
  assert.ok(created.sessionId)
  if (process.env.DSH_TEST_CHAT_FILES_ONLY === '1') {
    const bytes = Buffer.from('isolated conversation attachment')
    const name = '对话文件.txt'
    const sessionId = created.sessionId
    assert.deepEqual((await rpc('session.selectModel', { sessionId, provider: 'remote-fixture', model: 'local' })).selected,
      { provider: 'remote-fixture', model: 'local' })
    const params = new URLSearchParams({ chatSessionId: sessionId, fileName: name, uploadId: crypto.randomBytes(16).toString('hex'), size: bytes.length, offset: 0 })
    const upload = await fetch(base + '/fs/upload?' + params, {
      method: 'POST', headers: { ...remoteHeaders, 'content-type': 'application/octet-stream' }, body: bytes,
    })
    const result = await upload.json()
    assert.equal(upload.status, 200, JSON.stringify(result))
    assert.equal(result.ok, true, JSON.stringify(result))
    const { receiptId, file } = result.value
    assert.equal(file.bytes, bytes.length)
    assert.equal(file.name, name)
    const content = [{ type: 'file', receiptId }]
    const foreign = await rpc('session.create', { cwd: home })
    const denied = await rawRpc('session.prompt', { sessionId: foreign.sessionId, mode: 'queue', content })
    assert.equal(denied.result?.error?.details?.reason, 'FILE_NOT_STAGED')

    const requestId = crypto.randomBytes(16).toString('hex')
    const operation = base + '/api/operations?id=' + requestId
    assert.equal((await fetch(operation, { method: 'POST', headers: remoteHeaders,
      body: JSON.stringify({ method: 'session.prompt', payload: { sessionId, mode: 'queue', content } }),
    })).status, 202)
    let receipt
    for (let attempt = 0; attempt < 50; attempt++) {
      receipt = await (await fetch(operation, { headers: remoteHeaders })).json()
      if (receipt.phase !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(receipt.result?.result?.value?.accepted, true, JSON.stringify(receipt))
    assert.equal(receipt.result.result.value.requestId, requestId)
    let ending, events
    for (let attempt = 0; attempt < 50; attempt++) {
      const history = await rpc('session.history', { sessionId, maxMessages: 60 })
      events = history.events.map(({ event }) => event)
      ending = events.find(event => event.type === 'turn/end')
      if (ending) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(ending?.data?.reason?.kind, 'completed',
      'Local test model must complete the turn: ' + JSON.stringify(ending?.data?.reason))
    const attachmentId = file.attachmentId.replace(/^sha256:/, '')
    assert.ok(events.some(event => event.type === 'user/message' && event.data?.source?.rpcId === requestId
      && event.data.content?.some(block => block.type === 'file' && block.attachment?.attachmentId?.replace(/^sha256:/, '') === attachmentId)),
      'The Host history contains a file block with the same prompt receipt identity')
    const download = id => fetch(base + '/remote/api/session-file?' + new URLSearchParams({ sessionId: id, attachmentId }), { headers: remoteHeaders })
    let response
    for (let attempt = 0; attempt < 50; attempt++) {
      response = await download(sessionId)
      if (response.ok) break
      await response.arrayBuffer()
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    assert.equal((await download(foreign.sessionId)).status, 404)

    const source = await rpc('session.history', { sessionId: 'compat-parent', maxMessages: 60 })
    const image = source.events.find(({ event }) => event.data?.id === 'fixture-image').event.data.content[0].attachment
    const query = new URLSearchParams({ sessionId: 'compat-parent', attachmentId: image.attachmentId.replace(/^sha256:/, '') })
    const imageDownload = await fetch(base + '/remote/api/session-file?' + query, { headers: remoteHeaders })
    assert.equal(imageDownload.status, 200)
    assert.equal((await imageDownload.arrayBuffer()).byteLength, image.bytes)
    const emptyParams = new URLSearchParams({ chatSessionId: sessionId, fileName: '空附件.txt',
      uploadId: crypto.randomBytes(16).toString('hex'), size: '0', offset: '0' })
    const emptyUpload = await fetch(base + '/fs/upload?' + emptyParams, { method: 'POST',
      headers: { ...remoteHeaders, 'content-type': 'application/octet-stream' } })
    assert.equal(emptyUpload.status, 200, await emptyUpload.text())
    t.diagnostic('Verified raw upload, completed local model turn, byte-identical session-scoped file download and prefixed image download')
    return
  }
  if (process.env.DSH_TEST_HOST_STATE_ONLY && !hasIndependentFork) {
    const response = await fetch(base + '/api/schedule.list', { method: 'POST', headers: { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'old-schedule-list', method: 'schedule.list', payload: {} }) })
    assert.equal((await response.json()).result?.error?.code, 'schedule/unsupported')
    assert.deepEqual((await rpc('session.queueState', { sessionId: created.sessionId })).items, [])
    return
  }
  if (testCombinedFeatures) {
    await t.test('real Host search, workspace pinning and reference catalogs', async () => {
      const { sessionId } = await rpc('session.create', { cwd: diffWorkspace })
      const files = await rpc('fileReferences.list', { sessionId, query: 'fixture' })
      assert.ok(files.some(file => file.path === 'fixture reference.txt'))
      const references = await rpc('sessionReferenceResolver.candidates', { sessionId, query: '' })
      assert.ok(references.some(row => row.sessionId === 'compat-parent' && row.mention.startsWith('@')))
      const { fileReferenceRows, sessionReferenceRows, insertReference, openReference } = await loadHarmonyService('ComposerReferences')
      const file = fileReferenceRows(files).find(row => row.value === 'fixture reference.txt')
      assert.ok(file, 'The HarmonyOS catalog recognizes the real Host file')
      assert.equal(insertReference(openReference('Inspect '), file).text, 'Inspect @"fixture reference.txt" ')
      const source = references.find(row => row.sessionId === 'compat-parent')
      const session = sessionReferenceRows(references, id => Buffer.from(JSON.stringify(id)).toString('base64url'))
        .find(row => row.value === source.mention)
      assert.ok(session, 'The HarmonyOS catalog recognizes the real canonical Host mention')
      assert.equal(insertReference(openReference('Recall '), session).text, 'Recall ' + source.mention + ' ')
      const search = await rpc('session.search', { query: 'Fixture question' })
      assert.ok(search.items.some(item => item.sessionId === 'compat-parent'))
      assert.ok((await rpc('workspace.pinSession', { sessionId })).pinnedSessionIds.includes(sessionId))
      assert.ok((await rpc('workspace.list')).pinnedSessionIds.includes(sessionId))
      assert.ok(!(await rpc('workspace.unpinSession', { sessionId })).pinnedSessionIds.includes(sessionId))
    })

    await t.test('real Plan tool review uses the Host question and response channel', async () => {
      const { sessionId } = created
      const command = await fetch(base + '/remote/api/command', { method: 'POST', headers: remoteHeaders,
        body: JSON.stringify({ sessionId, line: '/plan' }) })
      assert.equal(command.status, 202)
      let operation
      for (let attempt = 0; attempt < 60; attempt++) {
        const status = await fetch(base + '/remote/api/command-status?' + new URLSearchParams({ sessionId }), { headers: remoteHeaders })
        operation = (await status.json()).operation
        if (operation && !operation.active) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      assert.equal(operation?.phase, 'complete')
      const poll = async () => (await (await fetch(base + '/api/events.poll?kind=mux&since=0', { headers: remoteHeaders })).json())
      await poll()
      const review = fetch(new URL('/api/remote-compat-fixture', url), { method: 'POST',
        headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ task: 'review', sessionId }) })
      let frame
      for (let attempt = 0; attempt < 60 && !frame; attempt++) {
        const result = await poll()
        frame = [...result.baseline, ...result.events.map(row => row.event)].find(item =>
          item.payload?.type === 'question/requested' && item.payload.sessionId === sessionId)
        if (!frame) await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (!frame) assert.fail('Plan question was not broadcast: ' + await (await review).text())
      const [question] = frame.payload.questions
      assert.equal(question.intent?.kind, 'plan-review')
      assert.match(question.detail, /^# Fixture plan/)
      const response = await fetch(base + '/api/respond', { method: 'POST', headers: remoteHeaders,
        body: JSON.stringify({ type: 'client-response', rpcId: frame.rpcId, result: { ok: true, value: {
          sessionId, answer: { answers: [{ id: question.id, selected: [question.intent.approve] }] },
        } } }) })
      assert.deepEqual(await response.json(), { accepted: true })
      const reviewed = await review
      assert.equal(reviewed.status, 200, await reviewed.clone().text())
      assert.deepEqual(await reviewed.json(), { approved: true })
    })

    await t.test('real Host serves the authenticated change summary and file comparison through the gateway', async () => {
      const { sessionId } = await rpc('session.create', { cwd: diffWorkspace })
      await fetch(base + '/remote/api/command?' + new URLSearchParams({ sessionId }), { headers: remoteHeaders })
      const changed = await fetch(new URL('/api/remote-compat-fixture', url), { method: 'POST',
        headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ task: 'diff', sessionId }) })
      assert.equal(changed.status, 200, await changed.text())
      const history = await rpc('session.history', { sessionId, maxMessages: 30 })
      const notice = history.events.map(entry => entry.event || entry).find(event => event.type === 'workspace/changes')
      assert.ok(notice, 'Host recorded the change event')
      const query = new URLSearchParams({ sessionId, seq: notice.seq })
      const summaryResponse = await fetch(base + '/api/changes.summary?' + query, { headers: remoteHeaders })
      assert.equal(summaryResponse.status, 200, await summaryResponse.clone().text())
      const summary = await summaryResponse.json()
      const index = summary.files.findIndex(file => file.path === 'fixture reference.txt')
      assert.ok(index >= 0)
      const nativeChanges = await loadHarmonyService('TurnChanges')
      const nativeSummary = nativeChanges.readChangeSummary(summary, notice.data.turn)
      assert.equal(nativeSummary?.files.find(file => file.index === index)?.path, 'fixture reference.txt')
      query.set('index', String(index))
      const diffResponse = await fetch(base + '/api/changes.diff?' + query, { headers: remoteHeaders })
      assert.equal(diffResponse.status, 200, await diffResponse.clone().text())
      const rawDiff = await diffResponse.json()
      const nativeDiff = nativeChanges.readChangeDiff(rawDiff, 'fixture reference.txt')
      assert.equal(nativeDiff?.kind, 'modified')
      assert.ok(nativeDiff.rows.some(row => row.kind === 'remove' && row.text.includes('before change')))
      assert.ok(nativeDiff.rows.some(row => row.kind === 'add' && row.text.includes('after change')))
      const deliveryEvent = history.events.map(entry => entry.event || entry).find(event => event.type === 'deliverables/presented')
      assert.ok(deliveryEvent, 'The real Host history retained the delivery record')
      const { deliveryNotice, deliveryTarget } = await loadHarmonyService('Deliverables')
      const delivery = deliveryNotice(deliveryEvent.type, deliveryEvent.seq, deliveryEvent.data.turn,
        deliveryEvent.data.callId, deliveryEvent.data.files)
      const deliveryPath = deliveryTarget(delivery.files[0].path, diffWorkspace)
      const preview = await fetch(base + '/fs/preview?' + new URLSearchParams({ path: deliveryPath.path }), { headers: remoteHeaders })
      assert.equal(preview.status, 200, await preview.clone().text())
      assert.equal((await preview.json()).content, 'after change\n')
    })
  }
  if (testCombinedFeatures) await t.test('real Host receives a composer steer prompt in the running session inbox', async () => {
    const { sessionId } = await rpc('session.create', { cwd: home, sessionId: liveSteerSessionId })
    assert.equal(sessionId, liveSteerSessionId)
    async function prompt(mode, text) {
      const id = crypto.randomUUID()
      const operationUrl = base + '/api/operations?id=' + id
      const start = await fetch(operationUrl, { method: 'POST', headers: remoteHeaders,
        body: JSON.stringify({ method: 'session.prompt', payload: { sessionId, mode, content: [{ type: 'text', text }] } }) })
      assert.equal(start.status, 202)
      await start.json()
      let receipt
      for (let attempt = 0; attempt < 40; attempt++) {
        receipt = await (await fetch(operationUrl, { headers: remoteHeaders })).json()
        if (receipt.phase !== 'running') break
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.equal(receipt.phase, 'complete', JSON.stringify(receipt))
      assert.equal(receipt.result?.result?.value?.accepted, true)
    }
    try {
      await prompt('queue', 'Start isolated turn')
      const before = await rpc('session.queueState', { sessionId })
      assert.equal(before.running, true)
      const text = 'Isolated steer input'
      await prompt('steer', text)
      const after = await rpc('session.queueState', { sessionId })
      const row = after.items.find(item => (item.content ?? item.message?.content)?.[0]?.text === text)
      assert.equal(row?.placement, 'steering')
    } finally {
      const release = await fetch(new URL('/api/remote-compat-fixture', url), { method: 'POST',
        headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, task: 'release-steer' }) })
      assert.equal(release.status, 200)
    }
  })
  await t.test('Host queue snapshot and cross-client Schedule CRUD', { skip: !hasIndependentFork }, async () => {
    const native = async (method, args) => {
      const response = await fetch(new URL('/api/' + method, url), { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'native-' + method, method, payload: { args } }) })
      const body = await response.json()
      assert.equal(body.result?.ok, true, `${method}: ${JSON.stringify(body)}`)
      return body.result.value
    }
    const freshQueue = await rpc('session.queueState', { sessionId: created.sessionId })
    const { readQueue, queueEditable } = await loadHarmonyService('SessionQueue')
    const projected = readQueue(freshQueue.items, freshQueue.seq, freshQueue.running)
    assert.ok(projected, 'HarmonyOS accepts the actual initial Host queue')
    assert.ok(projected.items.every(row => row.placement === 'context' && !queueEditable(row)),
      'A new session has no queued user messages; Host context is read-only')
    const queue = await rpc('session.queueState', { sessionId: 'compat-queue-state' })
    assert.deepEqual(queue.items.map(({ id, placement }) => [id, placement]), [['fixture-queued', 'queued'], ['fixture-steered', 'steering'], ['fixture-context', 'context']])
    assert.equal((await rpc('session.deliveryStatus', { sessionId: 'compat-queue-state', messageId: 'fixture-queued' })).status, 'pending')
    assert.equal((await rpc('session.deliveryStatus', { sessionId: 'compat-parent', messageId: 'fixture-user' })).status, 'completed')
    const liveQueue = await rpc('session.create', { cwd: home, sessionId: liveQueueSessionId })
    assert.equal(liveQueue.sessionId, liveQueueSessionId)
    const editTarget = { sessionId: liveQueueSessionId, itemId: 'fixture-editable' }
    const updated = [{ type: 'text', text: 'Updated fixture' }]
    assert.equal((await rpc('session.updateQueue', { ...editTarget, action: { kind: 'edit', content: updated }, expectedContent: [{ type: 'text', text: 'Editable fixture' }] })).accepted, true)
    const edited = (await rpc('session.queueState', { sessionId: editTarget.sessionId })).items.find(item => item.id === editTarget.itemId)
    assert.deepEqual(edited.content ?? edited.message?.content, updated)
    const rejectedSteer = await rawRpc('session.updateQueue', { ...editTarget, action: { kind: 'steer' } })
    assert.equal(rejectedSteer.result?.error?.code, 'session/steer-unavailable')
    assert.equal((await rpc('session.updateQueue', { ...editTarget, action: { kind: 'remove' } })).accepted, true)
    assert.ok((await rpc('session.queueState', { sessionId: editTarget.sessionId })).items.every(item => item.id !== editTarget.itemId))
    const fixture = { title: 'Isolated Schedule', prompt: 'Do not run this scheduled fixture', timing: { kind: 'after', after_seconds: 172800 }, target: { kind: 'session', sessionId: created.sessionId } }
    const fromRemote = await rpc('schedule.create', fixture)
    assert.ok(fromRemote.id)
    assert.ok((await native('schedule/list', { request: {} })).items.some(item => item.id === fromRemote.id))
    assert.deepEqual((await rpc('schedule.history', { id: fromRemote.id, limit: 5 })).records, [])
    const fromHost = await native('schedule/create', { request: { ...fixture, title: 'Created by native caller' } })
    assert.ok((await rpc('schedule.list', { limit: 20, offset: 0 })).items.some(item => item.id === fromHost.id))
    const saved = await rpc('schedule.view', { id: fromHost.id })
    assert.equal(saved.id, fromHost.id)
    const paused = await rpc('schedule.edit', { id: saved.id, action: 'update', patch: { active: false }, expectedUpdatedAt: saved.updatedAt ?? null })
    assert.equal(paused.id, saved.id)
    assert.equal((await native('schedule/view', { request: { id: saved.id } })).status, 'paused')
    const resumed = await rpc('schedule.edit', { id: saved.id, action: 'update', patch: { active: true }, expectedUpdatedAt: paused.updatedAt ?? null })
    assert.equal(resumed.status, 'active')
    assert.equal((await rpc('schedule.edit', { id: saved.id, action: 'delete', expectedUpdatedAt: resumed.updatedAt ?? null })).deleted, true)
    const authenticated = (route, token, method = 'GET', payload) => fetch(base + route, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(payload ? { body: JSON.stringify(payload) } : {}),
    })
    const operation = { method: 'schedule.run', payload: { id: fromRemote.id } }
    const receiptRoute = '/api/operations?id=' + crypto.randomUUID()
    const admitted = await authenticated(receiptRoute, env.DSH_REMOTE_TOKEN, 'POST', operation)
    assert.equal(admitted.status, 202)
    let receipt = await admitted.json()
    for (let attempt = 0; receipt.phase === 'running' && attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50))
      receipt = await (await authenticated(receiptRoute, env.DSH_REMOTE_TOKEN)).json()
    }
    assert.equal(receipt.phase, 'complete')
    assert.deepEqual(receipt.result.result.value, { id: fromRemote.id })
    const repeated = await authenticated(receiptRoute, env.DSH_REMOTE_TOKEN, 'POST', operation)
    assert.deepEqual((await repeated.json()).result, receipt.result)
    const { records } = await native('schedule/history', { request: { id: fromRemote.id, limit: 5 } })
    assert.equal(records.length, 1)
    const [delivered] = records
    assert.equal(delivered.targetSessionId, created.sessionId)
    assert.ok(delivered.messageId && delivered.deliveredAt)
    const execution = await rpc('session.deliveryStatus', { sessionId: delivered.targetSessionId, messageId: delivered.messageId })
    assert.ok(['pending', 'running', 'failed', 'unverified'].includes(execution.status))
    if (!process.env.DSH_TEST_HOST_STATE_ONLY) return
    const owner = env.DSH_REMOTE_TOKEN
    assert.equal((await authenticated('/admin/api/device-keys/mode', owner, 'POST', { enabled: true })).status, 200)
    const { entry: device } = await (await authenticated('/admin/api/device-keys/create', owner, 'POST', { note: 'Read-only fixture', hostStateReadOnly: true })).json()
    assert.deepEqual(await (await authenticated('/api/host-state-access', device.token)).json(), { writable: false })
    const list = await authenticated('/api/schedule.list', device.token, 'POST', { type: 'client-request', method: 'schedule.list', rpcId: 'read-only-list', payload: {} })
    assert.ok((await list.json()).result?.value?.items.some(item => item.id === fromRemote.id))
    for (const [method, payload] of [['schedule.edit', { id: fromRemote.id, action: 'delete' }], ['session.updateQueue', { sessionId: created.sessionId, itemId: 'fixture', action: { kind: 'remove' } }]]) {
      const response = await authenticated('/api/operations?id=' + crypto.randomUUID(), device.token, 'POST', { method, payload })
      assert.equal(response.status, 403)
      assert.equal((await authenticated('/api/' + method, device.token, 'POST', { type: 'client-request', method, rpcId: 'read-only-write', payload })).status, 403)
    }
    assert.equal((await authenticated('/admin/api/device-keys/host-state-access', owner, 'POST', { id: device.id, readOnly: false })).status, 200)
    assert.deepEqual(await (await authenticated('/api/host-state-access', device.token)).json(), { writable: true })
    const standaloneTarget = await native('session/create', { request: { cwd: home } })
    const standalone = await native('schedule/create', { request: { ...fixture, timing: { kind: 'after', after_seconds: 3 }, target: { kind: 'session', sessionId: standaloneTarget.sessionId } } })
    const gatewayClosed = once(gateway, 'exit')
    gateway.kill()
    await gatewayClosed
    let standaloneHistory
    for (let attempt = 0; attempt < 48; attempt++) {
      standaloneHistory = await native('schedule/history', { request: { id: standalone.id, limit: 5 } })
      if (standaloneHistory.records.length) break
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    assert.equal(standaloneHistory.records[0]?.targetSessionId, standaloneTarget.sessionId, 'The Host delivered with the Remote gateway stopped')
  })
  if (process.env.DSH_TEST_HOST_STATE_ONLY) return
  for (const client of ['public/app.js', 'public/desktop/desktop.js']) {
    const disposable = await rpc('session.create', { cwd: home })
    const clientSource = fs.readFileSync(path.join(__dirname, '..', client), 'utf8')
    const code = clientSource.slice(clientSource.indexOf('const emptySessionCleanup'), clientSource.indexOf('async function openSession'))
    const context = { rpc, state: { current: disposable.sessionId, server: base, byId: new Map([[disposable.sessionId, disposable]]), queues: {} }, $: () => ({ value: '' }), captureConnection: () => ({ valid: () => true }), refreshSessions: async () => { await rpc('workspace.list') } }
    require('node:vm').createContext(context)
    require('node:vm').runInContext(code, context)
    assert.equal(await context.archiveEmptySessionOnLeave(disposable.sessionId), true, client + ' archives actual DSH empty history')
    const refreshedWorkspaces = await rpc('workspace.list')
    assert.ok(refreshedWorkspaces.archivedSessionIds.includes(disposable.sessionId), 'cleanup persists after fresh upstream read')
  }
  const command = await fetch(new URL('/remote/api/command', url), { method: 'POST', headers: { cookie, authorization: `Bearer ${env.DSH_REMOTE_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: created.sessionId, line: '/remote-compat-unknown' }) })
  const commandResult = await command.json()
  assert.equal(commandResult.ok, true, JSON.stringify(commandResult))
  assert.equal(commandResult.executed, false)
  assert.ok(commandResult.debug.commandNames.length, 'real agents/commands service is available')
  const catalog = await fetch(base + '/remote/api/command?' + new URLSearchParams({ sessionId: created.sessionId }),
    { headers: { authorization: 'Bearer ' + env.DSH_REMOTE_TOKEN } })
  assert.equal(catalog.status, 200)
  assert.deepEqual((await catalog.json()).commands.map(row => row.name), commandResult.debug.commandNames)
  if (hasCurrentDescriptor) {
    const skills = await rpc('skills.list', { sessionId: created.sessionId })
    assert.ok(skills.skills.some(row => row.name === 'dsh-remote-doctor'))
    assert.ok(skills.skills.some(row => row.name === 'dsh-remote-skin'))
    assert.ok(skills.skills.every(row => !('path' in row)))
  }
  await rpc('session.rename', { sessionId: created.sessionId, title: 'Remote compatibility smoke' })
  const history = await rpc('session.history', { sessionId: created.sessionId, maxMessages: 60 })
  assert.ok(Array.isArray(history.events))
  const models = await rpc('session.models', { sessionId: created.sessionId })
  const nativeCatalogResponse = await fetch(new URL(nativeModelCatalog.route, url), { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'native-model-catalog', method: nativeModelCatalog.method, payload: { args: {} } }) })
  const nativeCatalog = await nativeCatalogResponse.json()
  assert.equal(nativeCatalog.result?.ok, true)
  assert.ok(Array.isArray(models.groups))
  assert.deepEqual(models.groups, nativeCatalog.result.value.groups, 'Remote preserves the native catalog, including an unconfigured empty profile')
  if (releasedAtLeast([0, 3, 0])) {
    // RC3 limits tools in the chat preset. Carry the host's choices and
    // descriptions through without inferring them from the installed plugins.
    const presets = await rpc('agentPresets.list')
    const native = await fetch(new URL('/api/agentPresets/list', url), { method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'native-presets', method: 'agentPresets/list', payload: { args: {} } }) })
    const response = await native.json()
    assert.equal(response.result?.ok, true)
    assert.ok(Array.isArray(presets.presets))
    assert.deepEqual(presets.presets, response.result.value.presets)
    const available = presets.presets.filter(row => !row.broken)
    const chat = available.find(row => row.id === 'chat')
    if (chat) {
      const session = await rpc('session.create', { cwd: home, agentPreset: chat.id })
      assert.ok(session.sessionId)
      const history = await rpc('session.history', { sessionId: session.sessionId, maxMessages: 5 })
      assert.ok(Array.isArray(history.events))
      t.diagnostic('Verified explicit chat creation and history without invoking tools or a model')
    }
    const permissions = await rpc('permissionPresets.catalog')
    assert.ok(Array.isArray(permissions.options) && Array.isArray(permissions.defaultOptions))
    t.diagnostic('Host agent preset catalog matches Remote (' + available.length + ' available), permission catalog readable')
  }
  const teamsWorkspace = (await rpc('workspace.create', { path: home })).workspace
  assert.ok(teamsWorkspace.workspaceId)
  for (const [key, route] of [['DSH_TEST_COST_ROOT', '/remote/api/insights/cost'], ['DSH_TEST_COST_ROOT', '/remote/api/insights/peak-reminders'], ['DSH_TEST_SKILLS_ROOT', '/remote/api/skills/list'], ['DSH_TEST_TASKBOARD_ROOT', '/remote/api/task-board?workspaceId=' + encodeURIComponent(teamsWorkspace.workspaceId)]]) {
    if (!process.env[key]) continue
    const response = await fetch(base + route, { headers: { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}` } })
    assert.equal(response.status, 200, route)
    const data = await response.json()
    assert.equal(data.available, true, route + ': ' + JSON.stringify(data) + '\n' + logs.slice(-10000).replace(/(token[=:])[^\s&]+/gi, '$1[redacted]'))
    assert.equal(data.schema, 1)
    t.diagnostic('Verified published adapter ' + route.split('?')[0] + ' without model execution')
  }
  if (process.env.DSH_TEST_TASKBOARD_ROOT) {
    const native = await fetch(new URL('/api/task-board/state', url), { headers: { cookie } })
    assert.equal(native.status, 200)
    assert.ok([6, 7].includes((await native.json()).schemaVersion))
  }
  if (hasCurrentDescriptor && process.env.DSH_TEST_CONTEXT_ROOT) {
    const response = await fetch(base + '/api/dsh-context/detail', { method: 'POST', headers: { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'compat-parent' }) })
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.ok, true)
    assert.ok(require('../public/insights.js').contextOf(data.value?.head), 'published context detail remains displayable')
    t.diagnostic('Verified published context detail through Remote on a durable fixture session')
  }
  if (hasCurrentDescriptor && process.env.DSH_TEST_TEAMS_ROOT) {
    const { pathToFileURL } = require('node:url')
    const { createTeamDir } = await import(pathToFileURL(path.join(process.env.DSH_TEST_TEAMS_ROOT, 'lib/state.js')).href)
    const now = Date.now()
    const captain = await rpc('session.create', { workspaceId: teamsWorkspace.workspaceId })
    await createTeamDir(path.join(home, '.agent-teams'), { id: 'remote-published-team', name: '真实团队桥接', captainSessionId: captain.sessionId, phase: 'staged', createdAt: now, taskSeq: 0, members: [], tasks: [] })
    const rawTeams = await fetch(new URL('/plugins/dsh-agent-teams/state', url), { headers: { cookie } })
    assert.equal(rawTeams.status, 200)
    assert.ok((await rawTeams.json()).teams.some(team => team.teamId === 'remote-published-team'))
    // Emulate the same connection-cookie file used by the deployed plugin.
    fs.mkdirSync(path.join(home, '.dsh-remote'), { recursive: true })
    fs.writeFileSync(path.join(home, '.dsh-remote/dsh-upstream.cookie'), cookie, { mode: 0o600 })
    const remoteTeams = await fetch(base + '/remote/api/teams?workspaceId=' + encodeURIComponent(teamsWorkspace.workspaceId), { headers: { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}` } })
    assert.equal(remoteTeams.status, 200)
    const snapshot = await remoteTeams.json()
    assert.equal(snapshot.available, true); assert.ok(snapshot.teams.some(team => team.teamId === 'remote-published-team'))
    assert.ok(snapshot.teams.every(team => team.captainSessionId === captain.sessionId))
    t.diagnostic('Verified published AgentTeams mounted in real DSH through the authenticated Remote gateway, without model execution')
  }
  await rpc('settings.describe')
  await rpc('llm.providers')
  assert.deepEqual((await rpc('subagent.list', { parentSessionId: created.sessionId })).entries, [], 'removed subagents/list is bridged through the real durable catalog')
  if (hasCurrentDescriptor) {
    const failedHistory = await rpc('session.history', { sessionId: 'compat-provider-failure', maxMessages: 60 })
    const activity = require('../public/activity.js')
    const attempt = failedHistory.events.find(entry => entry.event.type === 'assistant/attempt')?.event
    const failure = failedHistory.events.find(entry => entry.event.type === 'turn/end')?.event
    if (hasIndependentFork) assert.equal(failedHistory.projections.values.conversationContinuation, failure.seq)
    assert.match(activity.attemptHtml(attempt), /Fixture preserved reasoning/)
    assert.match(activity.failureHtml(activity.failure(failure)), /TIMEOUT[\s\S]*504/)
    assert.match(activity.attemptHtml(attempt), /Fixture provider timeout/)
    t.diagnostic('Verified real DSH durable provider failure and failed-attempt reasoning through the authenticated Remote history API; no model request')
    assert.ok((await rpc('session.list')).items.some(item => item.sessionId === 'compat-parent'), 'Durable fixture loaded: ' + logs.slice(-12000).replace(/(token[=:])[^\s&]+/gi, '$1[redacted]'))
    const source = await rpc('session.history', { sessionId: 'compat-parent', maxMessages: 60 })
    const boundary = source.events.find(entry => entry.event?.type === 'turn/end' && entry.event.data.turn === firstTurn)?.event.seq
    assert.ok(Number.isSafeInteger(boundary))
    const result = await rpc('session.fork', { sessionId: 'compat-parent', atSeq: boundary })
    assert.ok(result.sessionId)
    const summaries = (await rpc('session.list')).items
    const branchSummary = summaries.find(item => item.sessionId === result.sessionId)
    assert.ok(branchSummary)
    assert.equal(branchSummary.parentSessionId, hasIndependentFork ? undefined : 'compat-parent')
    assert.notEqual(branchSummary.origin, 'subagent')
    for (const client of ['public/app.js', 'public/desktop/desktop.js']) {
      const source = fs.readFileSync(path.join(__dirname, '..', client), 'utf8')
      const code = source.slice(source.indexOf('function isTopLevelSession'), source.indexOf('const GOAL_TERMINAL_PHASES'))
      const context = require('node:vm').createContext({ state: { sessions: summaries } })
      require('node:vm').runInContext(code, context)
      assert.ok(context.topLevelSessions().some(item => item.sessionId === result.sessionId), client + ' lists the real DSH fork')
      assert.ok(!context.topLevelSessions().some(item => item.sessionId === 'compat-child'), client + ' keeps real subagents out of the main list')
    }
    const fork = await rpc('session.history', { sessionId: result.sessionId, maxMessages: 60 })
    assert.ok(JSON.stringify(fork.events).includes('Fixture result'))
    assert.ok(!JSON.stringify(fork.events).includes('Later question excluded from fork'))
    const footer = require('../public/turn-results.js').summarize(source.events.map(entry => ({ ...entry, seq: entry.event.seq })), 'compat-parent').get(boundary)
    assert.equal(footer.text, 'Fixture result')
    assert.equal(footer.total, 8)
    assert.equal(footer.partial, false)
    assert.equal(footer.time, source.events.find(entry => entry.event.seq === boundary).event.time)
    const { TurnBranches } = await loadHarmonyService('TurnBranches')
    const nativeHistory = new TurnBranches()
    const markers = source.events.map(({ event }) => {
      const assistant = event.type === 'assistant/message'
      const blocks = event.data?.message?.content ?? event.data?.content
      return { seq: event.seq, type: event.type, turn: event.data?.turn, usage: event.data?.usage, time: event.time,
        visibleAssistant: assistant && Array.isArray(blocks) && blocks.length > 0,
        hasText: assistant && Array.isArray(blocks) && blocks.some(block => block.type === 'text' && block.text?.trim()) }
    })
    nativeHistory.add(markers, markers[0].seq, markers.at(-1).seq)
    const nativeResult = nativeHistory.results().find(item => item.atSeq === boundary)
    assert.equal(nativeResult?.copySeq, markers.find(item => item.hasText).seq)
    assert.deepEqual(nativeResult.usage, { inputTokens: 3, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 8 })
    assert.equal(nativeResult.partial, false)
    assert.equal(nativeResult.endedAt, footer.time)
    t.diagnostic('Verified real DSH exact completed-turn fork, final answer, usage and timestamp without a model call')
    for (const [parentSessionId, childSessionId, hasChildren] of [['compat-parent', 'compat-child', true], ['compat-child', 'compat-grandchild', false]]) {
      const catalog = await rpc('subagent.list', { parentSessionId })
      assert.equal(catalog.entries.length, 1)
      assert.equal(catalog.entries[0].kind, 'child')
      assert.equal(catalog.entries[0].id, childSessionId)
      assert.equal(catalog.entries[0].mode, 'one-shot')
      assert.equal(catalog.entries[0].hasChildren, hasChildren)
      if (hasIndependentFork && parentSessionId === 'compat-parent') {
        assert.equal(catalog.agentTeam?.enabled, true)
        assert.equal(catalog.agentTeam.tasks[0].ownerId, childSessionId)
        assert.equal(catalog.agentTeam.tasks[0].ownerName, 'worker')
        assert.ok(Number.isSafeInteger(catalog.teamSeq))
      }
      const childHistory = await rpc('session.history', { sessionId: childSessionId, parentSessionId, subagentMode: 'one-shot' })
      assert.ok(Array.isArray(childHistory.events))
    }
    t.diagnostic('Verified real durable subagent and grandchild catalogs/history without running a model')
  }
  const health = await (await fetch(base + '/health')).json()
  t.diagnostic('Verified real DSH: session list/create/rename/history/models, workspace create, settings, providers')
  assert.ok(health.events)
  let polled
  for (let i = 0; i < 100; i++) {
    polled = await (await fetch(base + '/api/events.poll?kind=mux&since=0', { headers: { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}` } })).json()
    if (polled.events.some(entry => entry.event.payload.type === 'session/queue' && entry.event.payload.sessionId === created.sessionId)
      && (!hasJobRoster || polled.events.some(entry => entry.event.payload.type === 'session/jobs' && entry.event.payload.sessionId === created.sessionId))) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(polled.events.some(entry => entry.event.payload.type === 'session/subscribed'), 'real remote.mux session snapshot reached Remote')
  assert.ok(polled.events.some(entry => entry.event.payload.type === 'session/reasoning'), 'new assistant-stream baseline reached Remote')
  assert.ok(polled.events.some(entry => entry.event.payload.type === 'session/queue' && entry.event.payload.sessionId === created.sessionId), 'real Inbox projection reached the Remote queue contract')
  if (hasJobRoster) assert.ok(polled.events.some(entry => entry.event.payload.type === 'session/jobs' && entry.event.payload.sessionId === created.sessionId), 'real job/list roster reached Remote')
  assert.ok(!polled.events.some(entry => entry.event.payload.type === 'stream/error'), 'generated streams opened without protocol errors')
  const ticketResponse = await fetch(base + '/api/ws-ticket', { method: 'POST', headers: { authorization: `Bearer ${env.DSH_REMOTE_TOKEN}` } })
  assert.equal(ticketResponse.status, 200)
  const { ticket } = await ticketResponse.json()
  const lateFrames = []
  const replayTypes = hasJobRoster ? ['session/queue', 'session/jobs'] : ['session/queue']
  const lateClient = new WebSocket(base.replace(/^http/, 'ws') + '/api/events.mux?ticket=' + encodeURIComponent(ticket))
  lateClient.addEventListener('message', event => lateFrames.push(JSON.parse(event.data)))
  t.after(() => lateClient.close())
  for (let i = 0; i < 100; i++) {
    if (replayTypes.every(type => lateFrames.some(frame => frame.payload?.type === type && frame.payload.sessionId === created.sessionId))) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  for (const type of replayTypes) {
    assert.ok(lateFrames.some(frame => frame.payload?.type === type && frame.payload.sessionId === created.sessionId), 'late authenticated client receives ' + type)
  }
  lateClient.close()
  if (hasIndependentFork) {
    const { sessionId } = await rpc('session.create', { cwd: home, sessionId: liveContinuationSessionId })
    assert.equal(sessionId, liveContinuationSessionId)
    const failure = await rpc('session.history', { sessionId, maxMessages: 60 })
    const ending = failure.projections.values.conversationContinuation
    const id = crypto.randomUUID(), operationUrl = base + '/api/operations?id=' + id
    const start = await fetch(operationUrl, { method: 'POST', headers: remoteHeaders,
      body: JSON.stringify({ method: 'session.continue', payload: { sessionId, ending } }),
    })
    assert.equal(start.status, 202)
    let receipt
    for (let attempt = 0; attempt < 40; attempt++) {
      receipt = await (await fetch(operationUrl, { headers: remoteHeaders })).json()
      if (receipt.phase !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(receipt.result?.result?.value?.accepted, true, JSON.stringify(receipt.result))
    t.diagnostic('Verified real DSH accepts an empty continuation prompt via a durable receipt without running a model')
  }
  // A clean checkout has only the plugin APK. Exercise the actual update URLs
  // even when no Android build has run in this worktree.
  const update = await (await fetch(base + '/update.json?local=0.9.5', { headers: { origin: 'http://localhost' } })).json()
  const apk = new URL(update.apkUrl, base + '/')
  assert.equal(apk.origin, base)
  assert.equal(apk.pathname, '/dsh-remote.apk')
  const downloaded = await fetch(apk)
  assert.equal(downloaded.status, 200)
  const digest = crypto.createHash('sha256').update(Buffer.from(await downloaded.arrayBuffer())).digest('hex')
  assert.equal(digest, update.sha256, 'APK served by the real gateway matches update.json')
  t.diagnostic('Verified APK download SHA-256 against the published local update manifest')
  if (hasCurrentDescriptor) {
    const source = await rpc('session.history', { sessionId: 'compat-parent', maxMessages: 60 })
    const attachment = source.events.find(({ event }) => event.data?.id === 'fixture-image').event.data.content[0].attachment
    const imageRequest = (headers, sessionId, route = '/api/session.attachment') => fetch(base + route, {
      method: 'POST', headers, body: JSON.stringify({ type: 'client-request', rpcId: 'fixture-image-rpc', method: 'session.attachment', payload: { sessionId, attachment } }),
    })
    const verifyImages = async headers => {
      const allowed = await (await imageRequest(headers, 'compat-parent')).json()
      assert.equal(allowed.result?.ok, true, JSON.stringify(allowed.result?.error))
      assert.equal(allowed.result.value.attachment.attachmentId, attachment.attachmentId)
      assert.ok(allowed.result.value.data)
      const wrongSession = await (await imageRequest(headers, created.sessionId)).json()
      assert.equal(wrongSession.result?.error?.code, 'session/attachment-not-in-history')
      assert.equal((await imageRequest(headers, 'compat-parent', '/api/session/attachment')).status, 404)
    }
    if (releasedAtLeast([0,3,0])) await t.test('CUA fixture: actual Host history and scoped screenshot through Remote', async () => {
      const history = await rpc('session.history',{sessionId:'compat-cua', maxMessages:60})
      const card = require('../public/cua.js').latest(history.events)
      assert.equal(card?.description, 'Fixture window')
      assert.equal(card?.image?.attachmentId, attachment.attachmentId)
      assert.equal(card.ended,true)
      assert.ok((await (await imageRequest(remoteHeaders,'compat-cua')).json()).result?.value?.data)
      const preview = await fetch(base+'/remote/api/cua-preview?sessionId=compat-cua&live=1',{headers:remoteHeaders})
      assert.equal(preview.status,200)
      assert.deepEqual(await preview.json(),{available:false,active:false})
    })
    await verifyImages(remoteHeaders)
    assert.equal((await imageRequest({ 'content-type': 'application/json' }, 'compat-parent')).status, 401)
    const admin = (action, body) => fetch(base + '/admin/api/device-keys/' + action, {
      method: 'POST', headers: { ...remoteHeaders, 'x-dsh-remote-client': 'admin' }, body: JSON.stringify(body),
    })
    const device = await (await admin('create', { note: 'isolated preview', hostStateReadOnly: true })).json()
    assert.ok(device.entry?.token)
    assert.equal((await admin('mode', { enabled: true })).status, 200)
    await verifyImages({ ...remoteHeaders, authorization: 'Bearer ' + device.entry.token })
    const readOnly = await fetch(base + '/remote/api/cua-preview?sessionId=compat-cua&live=1',
      {headers:{ ...remoteHeaders, authorization: 'Bearer ' + device.entry.token }})
    assert.equal(readOnly.status,403)
    const single = base+'/remote/api/cua-snapshot?sessionId=compat-cua'
    assert.equal((await fetch(single,{method:'POST',headers:{...remoteHeaders,authorization:'Bearer '+device.entry.token}})).status,403)
    const idle = await fetch(single,{method:'POST',headers:{...remoteHeaders,'x-forwarded-for':'203.0.113.11'}})
    assert.equal(idle.status,200)
    assert.deepEqual(await idle.json(),{code:'unavailable'})
    t.diagnostic('Verified session-scoped historical images in real DSH with master and device credentials')
  }
  if (harmonyPush) await t.test('real DSH approval and question produce generic mock pushes and accept responses through Remote', async () => {
    await verifyInstalledHarmonyPush({ fixture: harmonyPush, base, url, cookie, adminToken: env.DSH_REMOTE_TOKEN,
      sessionId: created.sessionId })
  })
})
