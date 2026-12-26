'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const turns = require('../public/turn-results.js')
const activity = require('../public/activity.js')
const row = (seq, type, data = {}, time = 1720000000000 + seq) => ({ seq, event: { seq, type, data, time } })
const answer = (seq, text, usage, turn = 1) => row(seq, 'assistant/message', { turn, usage, message: { content: [{ type: 'reasoning', text: 'private thought' }, { type: 'text', text }] } })

function checkTurn(attempts, options = {}) {
  const events = [row(0, 'turn/start', { turn: 1 })]
  for (const { command = 'node --test title.test.cjs', workdir = 'D:\\project', output, isError = false, ...flags } of attempts) {
    const callId = 'call-' + events.length
    events.push(row(events.length, 'tool/call', { name: 'pwsh', turn: 1, callId, arguments: JSON.stringify({ command, workdir }) }))
    if (output != null) events.push(row(events.length, 'tool/result', { turn: 1, message: {
      role: 'tool', toolCallId: callId, isError, ...flags,
      content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }],
    } }))
  }
  events.push(answer(events.length, '这是简短回复。'))
  events.push(row(events.length, 'turn/end', { turn: 1 }))
  const [entry] = turns.decorate([events.at(-1)], events, { sessionId: 's', ...options })
  const checks = entry.view.turnResult.checks
  return { entry, checks, summary: turns.checkSummary(checks), html: turns.reviewHtml(entry) }
}
const passed = { output: 'stdout:\r\nℹ tests 3\r\nℹ pass 3\r\nℹ fail 0\r\nstderr:\r\n' }
const failed = { isError: true, output: { exitCode: 1, stdout: 'ℹ tests 3\nℹ pass 1\nℹ fail 2', stderr: 'not ok' } }

test('pwsh counts reported tests instead of shell invocations, even on a non-zero exit', () => {
  const run = checkTurn([passed])
  assert.deepEqual(run.summary, { status: 'reported', label: '通过', count: 3 })
  assert.match(run.html, /data-check="reported"[^>]*>[\s\S]*<span>通过<\/span><small>3<\/small>/)
  assert.doesNotMatch(run.html, /data-review-tab="summary"|这是简短回复/)
  assert.deepEqual(checkTurn([failed]).summary, { status: 'failed', label: '失败', count: 2 })
  const extra = { command: 'npm test', output: { exitCode: 0, stderr: '\x1b[32m# pass 4\x1b[0m\n# fail 0\n# skipped 1' } }
  assert.equal(checkTurn([passed, extra]).summary.count, 7)
  assert.match(checkTurn([extra]).html, /通过 4 · 跳过 1/)
  assert.equal(checkTurn([{ output: { exitCode: 5 } }]).summary.count, null)
})

test('a confirmed retest resolves only its own command and directory and preserves every attempt', () => {
  const retry = checkTurn([failed, passed, passed])
  assert.deepEqual(retry.summary, { status: 'reported', label: '复测通过', count: 3 })
  assert.deepEqual(retry.checks.map(c => c.outcome), ['failed', 'reported', 'reported'])
  assert.deepEqual([...retry.html.matchAll(/<li [^>]*data-check-seq="(\d+)"/g)].map(m => +m[1]), [6, 2, 4])
  assert.doesNotMatch(checkTurn([{}]).html, /data-check-seq/)
  assert.match(checkTurn([{ output: 'inconclusive' }]).html, /data-check-seq="2"/)
  assert.match(retry.html, /复测通过[\s\S]*通过 3[\s\S]*<details class="review-previous" data-activity-key="[^"]+"><summary>其他尝试 · 2[\s\S]*失败 2/)
  for (const other of [{ command: 'node --test other.cjs' }, { workdir: 'D:\\other' }]) {
    assert.deepEqual(checkTurn([failed, { ...passed, ...other }]).summary, { status: 'failed', label: '失败', count: 2 })
  }
  const prefix = 'node --test ' + 'a'.repeat(250)
  assert.equal(checkTurn([{ ...failed, command: prefix + '1' }, { ...passed, command: prefix + '2' }]).summary.status, 'failed')
  assert.equal(checkTurn([passed, failed]).summary.status, 'failed')
  for (const retry of [{}, { ...passed, truncated: true }, { output: { exitCode: 0 } }]) {
    assert.equal(checkTurn([failed, retry]).summary.status, 'failed')
    assert.match(checkTurn([retry]).html, /待核实/)
    assert.doesNotMatch(checkTurn([retry]).html, /复测通过|通过 3/)
  }
})

test('environment failures explain a safe next step without exposing tool output or implying failed tests', () => {
  for (const [output, reason] of [
    [{ stdout: 'ℹ pass 0\nℹ fail 1', stderr: 'Error: spawn EPERM\nsecret', exitCode: 1 }, '子进程'],
    ['SANDBOX_PREPARATION_FAILED secret', '沙箱'],
    ['Win32Error: SetNamedSecurityInfoW failed secret', '沙箱'],
  ]) {
    const attempt = { output, isError: true }
    const blocked = checkTurn([attempt], { showTools: false })
    assert.deepEqual(blocked.summary, { status: 'restricted', label: '环境受限', count: null })
    assert.match(blocked.html, /环境受限，尚未验证/)
    assert.ok(blocked.html.includes(reason))
    assert.match(blocked.html, /主机.*重试/)
    assert.doesNotMatch(blocked.html, /data-review-workspace/)
    assert.doesNotMatch(blocked.html, /执行失败|失败 1|secret|D:\\|node --test|管理员|提权/)
    assert.equal(checkTurn([attempt, passed]).summary.label, '复测通过')
  }
  assert.equal(checkTurn([{ isError: true, output: 'error: expected 3 but got 2' }]).summary.status, 'failed')
  assert.equal(checkTurn([{ output: '✔ handles spawn EPERM\nℹ pass 3\nℹ fail 0' }]).summary.status, 'reported')
})

test('a Windows workspace grant failure provides a scoped workspace picker, even outside checks', async () => {
  const grant = { isError: true, output: 'SANDBOX_PREPARATION_FAILED: Win32Error SetNamedSecurityInfoW (grantWrite) private-path' }
  const ordinary = checkTurn([{ ...grant, command: 'Get-ChildItem' }])
  const check = checkTurn([grant])
  for (const entry of [ordinary, check]) {
    assert.match(entry.html, /命令未执行。请检查当前 Windows 账户能否更改工作目录权限，或改用该账户新建的工作目录。/)
    assert.match(entry.html, /<button type="button" data-review-workspace="s">选择工作区<\/button>/)
    assert.doesNotMatch(entry.html, /private-path|管理员|提升权限/)
  }
  assert.deepEqual(ordinary.checks, [])
  assert.match(ordinary.html, /class="turn-workspace-warning" data-check-seq="2"/)
  assert.doesNotMatch(ordinary.html, /turn-review-controls|data-review-tab="checks"/)
  assert.equal(check.summary.status, 'restricted')
  assert.doesNotMatch(checkTurn([grant, passed]).html, /data-review-workspace/)
  assert.equal(checkTurn([{ command: 'Get-ChildItem', output: 'ok' }]).html, '')
  let click, picks = 0, valid = true
  const box = { dataset: {}, contains: () => true, addEventListener: (_, fn) => { click = fn } }
  turns.bind(box, { capture: () => ({ sessionId: 's', valid: () => valid }), chooseWorkspace: () => { picks++ } })
  const pick = session => click({ target: { closest: () => ({ dataset: { reviewWorkspace: session } }) } })
  await pick('s')
  await pick('other')
  valid = false
  await pick('s')
  assert.equal(picks, 1)
})

test('ordinary replies hide review controls and compact actions retain labels, time and exact usage', () => {
  const { entry } = checkTurn([])
  assert.equal(turns.reviewHtml(entry), '')
  entry.view.turnFiles = { deliveryHtml: 'files', deliveryCount: 1 }
  assert.match(turns.reviewHtml(entry), /data-review-tab="delivery"/)
  assert.doesNotMatch(turns.reviewHtml(entry), /data-review-tab="summary"/)
  const html = turns.html({ ...turns.summarize(history(), 's').get(6), canFork: true })
  assert.match(html, /aria-label="复制结果"/)
  assert.match(html, /aria-label="从此处分支"/)
  assert.match(html, /<summary[^>]+aria-label="[^"]+用量[^"]*"><time datetime="[^"]+">\d\d:\d\d<\/time><\/summary>/)
  assert.match(html, /<dd>400 tok<\/dd>/)
  assert.doesNotMatch(html, /<span>复制结果|<span>从此处分支|<summary[^>]*>[^<]*tok/)
})
const history = () => [row(0, 'turn/start', { turn: 1 }), row(1, 'user/message'), answer(2, 'Checking', { inputTokens: 10, outputTokens: 20, cacheReadTokens: 100 }), row(3, 'tool/call', { callId: 'a' }), row(4, 'tool/result', { callId: 'a' }), answer(5, '**Final answer**', { inputTokens: 30, outputTokens: 40, cacheWriteTokens: 200, reasoningTokens: 25 }), row(6, 'turn/end', { turn: 1 })]

test('a completed turn copies the last answer and counts disjoint usage without mutating events', () => {
  const raw = history(), saved = JSON.stringify(raw)
  const result = turns.summarize(raw, 'parent').get(6)
  assert.equal(result.text, '**Final answer**')
  assert.equal(result.total, 400)
  assert.equal(result.partial, false)
  assert.equal(result.time, raw.at(-1).event.time)
  assert.deepEqual(result.usage, { inputTokens: 40, outputTokens: 60, cacheReadTokens: 100, cacheWriteTokens: 200 })
  const decorated = turns.decorate(activity.group(activity.prepare(raw)), raw, { sessionId: 'parent', canFork: true })
  assert.equal(decorated.filter(e => e.view?.turnResult).length, 1)
  assert.equal(decorated.find(e => e.view?.turnResult).seq, 6)
  assert.equal(JSON.stringify(raw), saved)
  assert.doesNotMatch(JSON.stringify(result), /private thought/)
})

test('running turns have no toolbar; completed earlier turns remain at their exact boundaries', () => {
  const raw = history()
  assert.equal(turns.summarize(raw.slice(0, -1), 's').size, 0)
  raw.push(row(7, 'turn/start', { turn: 2 }), row(8, 'user/message'), answer(9, 'Second', { inputTokens: 2, outputTokens: 3 }, 2))
  assert.deepEqual([...turns.summarize(raw, 's').keys()], [6])
  raw.push(row(10, 'turn/end', { turn: 2 }))
  const results = turns.summarize(raw, 's')
  assert.equal(results.get(6).text, '**Final answer**')
  assert.equal(results.get(10).text, 'Second')
  assert.equal(results.get(10).total, 5)
})

test('partial pages, missing usage and absent timestamps never look like complete zero totals', () => {
  const tail = history().slice(5), result = turns.summarize(tail, 's').get(6)
  assert.equal(result.partial, true)
  assert.match(turns.html(result), /已知用量/)
  const raw = [row(0, 'turn/start', { turn: 1 }), answer(1, 'No usage'), row(2, 'turn/end', { turn: 1 }, 'bad-date')]
  const absent = turns.summarize(raw, 's').get(2)
  assert.equal(absent.total, null)
  assert.equal(absent.time, null)
  assert.match(turns.html(absent), /时间未知/)
  raw[1].event.data.usage = { inputTokens: 0, outputTokens: 0 }
  assert.equal(turns.summarize(raw, 's').get(2).total, 0)
  raw[1].event.data.usage = { inputTokens: -1, outputTokens: '30' }
  assert.equal(turns.summarize(raw, 's').get(2).total, null)
})

test('authoritative total includes caches once, duplicate seqs do not inflate it, empty turns stay hidden', () => {
  const raw = [row(0, 'turn/start', { turn: 1 }), answer(1, 'ok', { inputTokens: 10, outputTokens: 20, cacheReadTokens: 50, totalTokens: 80 }), row(2, 'turn/end', { turn: 1 })]
  assert.equal(turns.summarize([raw[0], raw[1], raw[1], raw[2]], 's').get(2).total, 80)
  assert.equal(turns.summarize([raw[0], raw[2]], 's').size, 0)
  assert.equal(turns.summarize([raw[0], raw[1], row(2, 'turn/end', { turn: 9 })], 's').size, 0)
})

test('toolbar escapes attributes, preserves exact timestamp and hides fork on read-only records', () => {
  const result = turns.summarize(history(), '\"><img onerror=x>').get(6)
  const html = turns.html(result)
  assert.doesNotMatch(html, /<img|data-turn-action="fork"/)
  assert.match(html, /aria-label="复制结果"/)
  assert.match(html, /datetime="2024-/)
  assert.match(turns.html({ ...result, canFork: true }), /data-turn-action="fork"/)
})

function actions() {
  let click, valid = true, copies = [], forks = [], opens = [], status = { textContent: '' }
  let source = history()
  const box = { dataset: {}, contains: () => true, addEventListener: (name, fn) => { click = fn } }
  const context = () => ({ entries: source, sessionId: 's', key: 'connection', canFork: true, valid: () => valid })
  const host = { capture: context, copy: async value => { copies.push(value); return true }, fork: async payload => { forks.push(payload); return { sessionId: 'child' } }, open: async id => { opens.push(id) } }
  turns.bind(box, host)
  const fire = action => {
    const row = { dataset: { turnSeq: '6', turnSession: 's' }, querySelector: () => status }
    const button = { dataset: { turnAction: action }, closest: () => row }
    return click({ target: { closest: () => button } })
  }
  return { host, copies, forks, opens, status, fire, invalidate: () => { valid = false }, changeSource: value => { source = value } }
}

test('delegated copy uses raw final Markdown and branch sends only sessionId plus inclusive atSeq', async () => {
  const ui = actions()
  await ui.fire('copy')
  assert.deepEqual(ui.copies, ['**Final answer**'])
  assert.equal(ui.status.textContent, '已复制')
  await ui.fire('fork')
  assert.deepEqual(ui.forks, [{ sessionId: 's', atSeq: 6 }])
  assert.deepEqual(ui.opens, ['child'])
})

test('duplicate branch clicks execute once; a late reply cannot open a child after switching sessions', async () => {
  const ui = actions()
  let resolve
  ui.host.fork = payload => { ui.forks.push(payload); return new Promise(done => { resolve = done }) }
  const pending = ui.fire('fork')
  await ui.fire('fork')
  assert.equal(ui.forks.length, 1)
  ui.invalidate(); resolve({ sessionId: 'child' }); await pending
  assert.deepEqual(ui.opens, [])
  await ui.fire('copy'); assert.deepEqual(ui.copies, [])
})

test('failure reports an error without opening anything; stale history cannot invoke actions', async () => {
  const ui = actions()
  ui.host.fork = async () => { throw Error('Result unconfirmed') }
  await ui.fire('fork')
  assert.match(ui.status.textContent, /unconfirmed/)
  assert.deepEqual(ui.opens, [])
  ui.changeSource([]); await ui.fire('copy'); assert.deepEqual(ui.copies, [])
})

test('both actual render pipelines retain boundary events and put the toolbar after the completed answer', () => {
  for (const file of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    const entries = history(), state = { current: 's', history: { visible: entries, partialReasoning: new Map() }, byId: new Map([['s', { running: false }]]) }
    let rendered
    const runtime = vm.createContext({ window: { DshActivity: activity, DshTurnResults: turns }, state,
      filteredEntries: () => entries, weakStreamTrim: () => false, LS: { get: () => '1' }, canForkTurnResult: () => true, bindTurnResultActions() {}, activeGatewayCapability: () => false,
      $: () => ({}), t: key => key, getConversationView: () => ({ set: value => { rendered = value } }), partialReasoningHtml: () => '' })
    const start = source.indexOf('function renderHistory('), end = source.indexOf('\nwindow.applyStreamPreference', start)
    vm.runInContext(source.slice(start, end), runtime)
    runtime.renderHistory()
    assert.equal(rendered.at(-1).view.turnResult.atSeq, 6, file)
    const eventsStart = source.indexOf('const INTERESTING_EVENTS'), eventsEnd = source.indexOf('function messageSource(', eventsStart)
    vm.runInContext(source.slice(eventsStart, eventsEnd) + '\nglobalThis.interesting = INTERESTING_EVENTS', runtime)
    assert.ok(runtime.interesting.has('turn/start'))
    assert.ok(runtime.interesting.has('turn/end'))
  }
})

test('both hosts put a confirmed branch in the list even when roster refresh has not caught up', async () => {
  for (const file of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    for (const scenario of ['late-roster', 'offline-roster', 'listed', 'changed']) {
      let host, valid = true, opened = [], renders = 0
      const parent = { sessionId: 'parent', blank: false }
      const state = { current: 'parent', sessions: [parent], byId: new Map([['parent', parent]]), history: { visible: history() } }
      if(scenario==='listed'){const child={sessionId:'child',parentSessionId:'parent'};state.sessions.push(child);state.byId.set('child',child)}
      const context = vm.createContext({ window: { DshTurnResults: { bind: (_, value) => { host = value } } }, state, $: () => ({}),
        activeGatewayCapability: () => true, captureConnection: () => ({ valid: () => valid }), copyText() {}, rpc() {},
        refreshSessions: async () => {
          if (scenario === 'offline-roster') throw Error('offline')
          if (scenario === 'changed') valid = false
          if (scenario === 'listed') { const child = { sessionId: 'child', parentSessionId: 'parent' }; state.sessions.push(child); state.byId.set('child', child) }
        }, renderSessions: () => { renders++ }, openSession: async id => { opened.push(id) } })
      vm.runInContext(source.slice(source.indexOf('function canForkTurnResult'), source.indexOf('function renderHistory(')), context)
      context.bindTurnResultActions()
      const capture = host.capture()
      if(scenario==='changed')valid=false
      await host.open('child', capture)
      assert.equal(state.sessions.filter(item => item.sessionId === 'child').length, scenario === 'changed' ? 0 : 1, file + scenario)
      assert.deepEqual(opened, scenario === 'changed' ? [] : ['child'])
      assert.equal(renders, ['late-roster', 'offline-roster'].includes(scenario) ? 1 : 0)
    }
  }
})

test('a confirmed fork opens immediately even if the session catalog read never completes',async()=>{
 for(const file of ['public/app.js','public/desktop/desktop.js']){
  const source=fs.readFileSync(path.join(__dirname,'..',file),'utf8');let host
  const parent={sessionId:'parent',blank:false,projections:{values:{title:'Parent',goal:{phase:'active'}}}},opened=[],state={current:'parent',sessions:[parent],byId:new Map([['parent',parent]]),history:{visible:history()}}
  const c=vm.createContext({window:{DshTurnResults:{bind:(_,value)=>{host=value}}},state,$:()=>({}),activeGatewayCapability:()=>true,captureConnection:()=>({valid:()=>true}),copyText(){},rpc(){},refreshSessions:()=>new Promise(()=>{}),renderSessions(){},openSession:async id=>{opened.push(id)}})
  vm.runInContext(source.slice(source.indexOf('function canForkTurnResult'),source.indexOf('function renderHistory(')),c)
  c.bindTurnResultActions();const pending=host.open('child',host.capture())
  await new Promise(setImmediate);assert.deepEqual(opened,['child'],file)
  await pending;assert.equal(state.byId.get('child').parentSessionId,'parent')
  state.byId.get('child').projections.values.title='Child'
  state.byId.get('child').projections.values.goal.phase='paused'
  assert.equal(parent.projections.values.title,'Parent');assert.equal(parent.projections.values.goal.phase,'active')
 }
})
