'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const results = require('../public/turn-results.js')
const diff = require('../public/turn-diff.js')

const read = file => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8').replaceAll('\r\n', '\n')
const app = read('app.js')
function section(source, name) {
  const start = source.indexOf(name)
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start, name)
  return source.slice(start, end + 2)
}
const row = (seq, type, data = {}) => ({ seq, event: { type, data: { turn: 1, ...data } } })
const call = (id, command = 'node --test') => ({ name: 'shell', callId: id, arguments: { command } })

test('审批在首页、会话、待办与桌面只展示主机名和端口，转义目标、命令和完整请求', () => {
  const window = { I18N: { lang: 'zh' } }
  const context = vm.createContext({ window, URL })
  for (const file of ['approval-records.js', 'session-deck.js']) vm.runInContext(read(file), context)
  const item = { toolName: 'shell', arguments: '{"command":"npm test <bad>"}', reason: 'escalate sandbox to workspace-write: 需要写入' }
  for (const [placement, attr] of [['overview', 'overview-'], ['desktop', 'ds-overview-'], ['pending', ''], ['session', 'session-']]) {
    const html = window.DshSessionDeck.approvalHtml(item, '<detail>', {
      placement, server: 'https://joe:secret@host.test:4333/secret?key=secret#secret', note: '<one>', workspace: 'D:\\work\\project', session: '<summary>',
    })
    assert.match(html, /&lt;one&gt; · host\.test:4333 \/ project \/ &lt;summary&gt;/)
    assert.match(html, /工作区写入/)
    assert.match(html, /npm test &lt;bad&gt;/)
    assert.match(html, /允许一次/)
    assert.match(html, /&lt;detail&gt;/)
    assert.doesNotMatch(html, /joe|secret|<one>|<bad>|<detail>/)
    for (const value of ['1', '0']) assert.ok(html.includes(`data-${attr}approve="${value}"`))
  }
})

test('手机审批保留原始命令、上下文和风险提示，不复制决定按钮', () => {
  const window = { I18N: { lang: 'zh' } }
  const context = vm.createContext({ window, URL })
  for (const file of ['approval-records.js', 'session-deck.js']) vm.runInContext(read(file), context)
  const show = (command, args) => window.DshSessionDeck.approvalHtml({
    toolName: 'shell', arguments: { command, cwd: 'D:/other/<project>', ...args }, reason: '<reason>',
  }, '', { focused: true, server: 'https://joe:secret@host.test:4333/secret', workspace: 'D:/work/project', session: '<summary>' })
  const command = 'rm ' + 'x'.repeat(2600) + ' <last>'
  const focused = show(command)
  assert.match(focused, /request-heading is-danger/)
  assert.match(focused, /host\.test:4333 · project/)
  assert.match(focused, /工作目录[\s\S]*D:\/other\/&lt;project&gt;[\s\S]*会话目录[\s\S]*D:\/work\/project/)
  assert.ok(focused.includes(command.replace('<last>', '&lt;last&gt;')))
  assert.doesNotMatch(focused, /secret|<last>|<reason>|<summary>|deck-decision|data-session-approve/)
  assert.doesNotMatch(focused, /data-inline-command/)
  assert.match(show('npm run test:mobile'), /允许运行测试吗[\s\S]*data-inline-command/)
  assert.doesNotMatch(show('npm run test:mobile', { env: { key: 'extra' } }), /data-inline-command/)
  assert.doesNotMatch(show('npm run test:mobile && echo other'), /允许运行测试吗/)
})

test('审批详情只接受打开时的主机、请求与参数，重用 ID 时失效', () => {
  let connected = true
  const item = { sessionId: 's', approvalId: 'a', arguments: { command: 'npm test' } }
  const state = { approvals: [item], byId: new Map([['s', { cwd: 'D:/work' }]]) }
  const review = vm.runInNewContext(section(app, 'function reviewApproval(id)') + '\nreviewApproval', {
    state, captureConnection: () => ({ valid: () => connected }), approvalCard: () => 'approved context',
  })
  assert.equal(review('missing'), null)
  const open = review('a')
  assert.equal(open.valid(), true)
  item.arguments.command = 'npm start'
  assert.equal(open.valid(), false)
  const next = review('a')
  state.approvals = [{ ...item }]
  assert.equal(next.valid(), false)
  const current = review('a')
  connected = false
  assert.equal(current.valid(), false)
})

test('目标概览只操作当前版本，切换会话或版本变化后不执行旧操作', () => {
  const goal = { id: 'g', revision: 1, phase: 'active', objective: '标题\n说明' }
  const state = { current: 's', byId: new Map([['s', goal]]) }
  const actions = [], reviewed = []
  const buttons = ['edit', 'pause'].map(objective => ({
    dataset: { objective }, prepend() {}, addEventListener(_, fn) { this.click = fn },
  }))
  const body = { querySelectorAll: () => buttons }
  const panel = { querySelector: () => ({}), classList: { add() {}, remove() {} } }
  const show = vm.runInNewContext(section(app, 'function openGoalOverview(') + '\nopenGoalOverview', {
    $: key => key === 'goal-body' ? body : panel, state, window: { DshWorkflow: { icon() {} } },
    bcText: s => s, esc: String, t: s => s, isGoalTerminal: () => false, goalOf: s => s,
    goalAction: kind => actions.push(kind), openGoalModal: updated => reviewed.push(updated),
  })
  show({ ...goal }, { connection: { valid: () => true }, sessionId: 's' })
  assert.match(body.innerHTML, /标题<\/strong><small>说明/)
  buttons[0].click()
  goal.revision++
  buttons[1].click()
  assert.deepEqual(reviewed, [goal])
  state.current = 'other'
  buttons[0].click()
  assert.deepEqual(actions, ['edit'])
})

function notificationFixture() {
  const elements = {}
  const $ = id => elements[id] ||= { classList: { toggle() {} }, hidden: true }
  const calls = []
  const ctx = vm.createContext({
    $, window: { NativeBackground: { testNotification: kind => { calls.push(kind); return true } } },
    applyBgConfigFromNative() {}, ensureNotify: async () => true, t: key => key, I18N: { lang: 'zh' },
  })
  for (const name of ['function offerNotificationCheck(', 'function notificationFeedback(', 'async function sendTestNotification(', 'function notificationStatus(']) {
    vm.runInContext(section(app, name), ctx)
  }
  return { $, calls, ctx }
}
test('新配对只提供入口，按选中渠道投递，未经用户确认不报告已收到', async () => {
  const { $, calls, ctx } = notificationFixture()
  ctx.offerNotificationCheck()
  assert.equal($('notify-pair-check').hidden, false)
  assert.deepEqual(calls, [])
  for (const kind of ['approval', 'question', 'turn', 'goal', 'error', 'peak', 'valley']) {
    $('test-notify-kind').value = kind
    const sending = ctx.sendTestNotification()
    await ctx.sendTestNotification()
    await sending
    assert.equal($('notify-check-seen').hidden, false)
    assert.match($('notify-check-message').textContent, /已提交给 Android/)
    assert.doesNotMatch($('notify-check-message').textContent, /已确认/)
  }
  assert.deepEqual(calls, ['approval', 'question', 'turn', 'goal', 'error', 'peak', 'valley'])
  ctx.window.NativeBackground.testNotification = () => false
  await ctx.sendTestNotification()
  assert.match($('notify-check-message').textContent, /提交失败/)
  assert.equal($('notify-check-seen').hidden, true)
  ctx.ensureNotify = async () => false
  await ctx.sendTestNotification()
  assert.equal($('notify-check-message').textContent, 'settings.notifyDenied')
  assert.equal($('btn-test-notify').disabled, false)
})
test('通知状态区分轮询、手动确认、渠道关闭、登录失效与网页限制', () => {
  const { ctx } = notificationFixture()
  const cfg = { enabled: true, serviceRunning: false, attentionChannelEnabled: false, peakChannelEnabled: false, powerSave: true }
  const status = ctx.notificationStatus(cfg, false, 1735787045000)
  for (const part of ['审批渠道 关闭', '结果渠道 未知', '峰谷渠道 关闭', '后台接收 未运行', '上次成功轮询 暂无记录', '上次确认收到本机测试通知 2025', '省电模式']) assert.ok(status.includes(part), status)
  assert.match(ctx.notificationStatus({ ...cfg, loginExpired: true }, true), /login expired/)
  assert.match(ctx.notificationStatus(null, false), /关闭页面/)
  assert.match(ctx.notificationStatus(cfg, false, null, false), /审批提醒已关闭/)
})

test('只认同一轮匹配的检查命令，失败优先，缺失和截断不算通过', () => {
  const entries = [
    row(1, 'turn/start'),
    row(2, 'tool/call', call('zero')), row(3, 'tool/result', { callId: 'zero', result: { exitCode: 0 } }),
    row(4, 'tool/call', call('tap', 'npm run check')), row(5, 'tool/result', { message: { source: { callId: 'tap' }, content: [{ type: 'text', text: '# pass 13\n# fail 0' }] } }),
    row(6, 'tool/call', call('bad')), row(7, 'tool/result', { callId: 'bad', output: 'ℹ pass 3\nℹ fail 0\nℹ fail 2', exitCode: 0 }),
    row(8, 'tool/call', call('partial')), row(9, 'tool/result', { callId: 'partial', result: { truncated: true, exitCode: 0 } }),
    row(10, 'tool/call', call('other')), row(11, 'tool/result', { turn: 2, callId: 'other', exitCode: 0 }),
    row(12, 'tool/call', call('compound', 'npm test || echo ok')),
    row(13, 'tool/call', { ...call('non-shell'), name: 'write_file' }),
    row(14, 'assistant/message', { text: '测试全部通过 <foo>' }), row(15, 'turn/end'),
    row(16, 'turn/start', { turn: 2 }), row(17, 'assistant/message', { turn: 2, text: '# pass 33\n# fail 0' }), row(18, 'turn/end', { turn: 2 }),
  ]
  const [a, b] = results.decorate([entries[14], entries[17]], entries, { showTools: false })
  assert.deepEqual(a.view.turnResult.checks.map(c => c.outcome), ['exit-zero', 'reported', 'failed', 'unknown', 'unknown'])
  const html = results.reviewHtml(a)
  assert.match(html, /data-review-tab="checks"[^>]+data-check="failed"/)
  assert.match(html, /结果待核实/)
  assert.doesNotMatch(html, /<foo>|node --test|npm run check/)
  assert.equal(results.reviewHtml(b), '')
})

test('历史回复内嵌的工具块与独立事件去重，普通文字不构成执行证明', () => {
  const entries = [
    row(1, 'turn/start'),
    row(2, 'assistant/message', { content: [{ type: 'tool-call', id: 't', name: 'shell', arguments: '{"command":"npm test"}' }] }),
    row(3, 'tool/call', call('t', 'npm test')),
    row(4, 'tool/result', { message: { toolCallId: 't', isError: true } }),
    row(5, 'assistant/message', { content: [{ type: 'tool-result', id: 't', exitCode: 0 }] }),
    row(6, 'turn/end'),
  ]
  assert.deepEqual(results.summarize(entries, 's').get(6).checks, [{ command: 'npm test', outcome: 'failed', resultSeq: 4 }])
})

const files = { callId: 'out', files: [{ path: 'private.txt' }] }
const history = [
  row(1, 'turn/start'), row(2, 'deliverables/presented', files), row(3, 'assistant/message', { text: '报告已生成。\n请核对文件中的汇总数据。' }),
  row(4, 'turn/end'), row(5, 'workspace/changes'), row(6, 'deliverables/presented', { ...files, turn: 2 }),
  row(7, 'tool/result', { ...files, turn: 3 }),
]
test('晚到的改动和重复文件按回合归属，关闭时隐藏文件名且不会请求主机', async () => {
  const calls = []
  const controller = diff.create({ enabled: false, state: { entries: () => history }, fetchJson: async (...args) => calls.push(args) })
  controller.setSession('s')
  await controller.refresh()
  const view = controller.view()
  assert.deepEqual(view.turns.map(t => t.deliveries.length), [1, 1])
  const parts = diff.transcript(view)(history[3])
  assert.equal(parts.deliveryCount, 1)
  assert.match(parts.changeHtml, /data-dr-diff-action="enable"/)
  assert.match(parts.deliveryHtml, /data-dr-diff-action="enable"/)
  assert.doesNotMatch(JSON.stringify(parts), /private.txt/)
  assert.deepEqual(calls, [])
})
for (const file of ['app.js', 'desktop/desktop.js']) {
  test(file + ' 结束事件保留失败原因、回复操作、交付、改动与无测试提示', () => {
    const window = { DshTurnResults: results, DshActivity: { failure: () => true, failureHtml: () => 'failure-detail' } }
    const ctx = vm.createContext({ window })
    vm.runInContext(section(read(file), 'function eventHtml('), ctx)
    const [end] = results.decorate([history[3]], history, { sessionId: 'test' })
    end.view.turnFiles = diff.transcript({ enabled: true, turns: diff.turnsFromEntries(history) })(end)
    const html = ctx.eventHtml(end)
    for (const part of ['failure-detail', '最后回复摘录', 'private.txt', 'dr-diff-turn-slot', '未识别到本轮测试记录', 'turn-result-usage']) assert.ok(html.includes(part), part)
  })
}

test('交付记录使用当前会话文件处理器，文本提供预览和下载，二进制只提供下载', () => {
  const controller = diff.create({ enabled: true, chatFiles: true, state: { entries: () => [
    row(1, 'deliverables/presented', { callId: 'out', files: [{ path: 'out/report.md' }, { path: 'data.zip' }] }),
  ] } })
  const html = diff.transcript(controller.view())(row(2, 'turn/end')).deliveryHtml
  assert.equal((html.match(/data-dsh-preview/g) || []).length, 1)
  assert.equal((html.match(/data-dsh-file-path="out\/report.md"/g) || []).length, 2)
  assert.equal((html.match(/data-dsh-file-path="data.zip"/g) || []).length, 1)
  assert.doesNotMatch(html, /data-dr-diff-action="delivery"/)
})

test('验收入口默认收起，切换和重绘只保留当前项，同序号的新主机不继承展开状态', async () => {
  const [end] = results.decorate([history[3]], history, { sessionId: 's' })
  end.view.turnFiles = diff.transcript({ enabled: false, turns: diff.turnsFromEntries(history) })(end)
  const markup = results.reviewHtml(end)
  assert.equal((markup.match(/role="region"[^>]* hidden/g) || []).length, 3)
  assert.doesNotMatch(markup, /data-review-tab="checks"|dr-diff-turn-head|private.txt/)
  const keys = ['summary', 'delivery', 'changes']
  const panels = keys.map(key => ({ dataset: { reviewPanel: key }, hidden: true }))
  const row = {
    dataset: { reviewSeq: '4' }, closest: () => null, getBoundingClientRect: () => ({}),
    querySelectorAll: sel => sel === '[data-review-tab]' ? tabs : panels,
  }
  const tabs = keys.map(key => ({
    dataset: { reviewTab: key }, expanded: 'false',
    closest: selector => selector === '[data-review-tab]' ? tabs[keys.indexOf(key)] : row,
    getAttribute() { return this.expanded }, setAttribute(name, value) { this.expanded = value },
  }))
  let click
  const box = { dataset: {}, contains: () => true, addEventListener(name, fn) { click = fn } }
  results.bind(box, { capture: () => ({ valid: () => true, entries: history }) })
  await click({ target: tabs[0] })
  assert.deepEqual(panels.map(p => p.hidden), [false, true, true])
  await click({ target: tabs[2] })
  assert.deepEqual(panels.map(p => p.hidden), [true, true, false])
  assert.match(results.reviewHtml(end), /data-review-tab="changes"[^>]*aria-expanded="true"/)
  assert.doesNotMatch(results.reviewHtml({ ...end, event: { ...end.event } }), /aria-expanded="true"/)
  await click({ target: tabs[2] })
  assert.ok(panels.every(p => p.hidden))
})

test('多文件差异只在选中的文件下方显示一次，特殊文件不显示虚假的行数', () => {
  const model = diff.summaryModel({ turn: 1, files: [
    { path: '<one>.js', added: 1, deleted: 1 }, { path: 'two.bin', binary: true },
  ] })
  const turn = { turn: 1, changes: { seq: 5 }, deliveries: [], summary: { status: 'ready', model }, expanded: true, selected: 0,
    diffs: { 0: { status: 'ready', data: { kind: 'text', hunks: [
      { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+after'] },
    ] } } } }
  const parts = diff.transcript({ enabled: true, layout: 'mobile', turns: [turn] })(history[3])
  assert.equal(parts.changeCount, 2)
  assert.equal(parts.deliveryHtml, '')
  assert.match(parts.changeHtml, /review-totals"><span>2 [^<]+<\/span>[\s\S]*<span>\+1<\/span><span>−1<\/span>/)
  assert.equal((parts.changeHtml.match(/class="review-path"/g) || []).length, 2)
  assert.equal((parts.changeHtml.match(/class="review-delta"/g) || []).length, 1)
  assert.match(parts.changeHtml, /&lt;one&gt;\.js[\s\S]*dr-diff-code--unified[\s\S]*two\.bin/)
  assert.doesNotMatch(parts.changeHtml, /<one>|dr-diff-pane-head|dr-diff-turn-head/)
})

test('没有检查证据时不生成空入口，检查未核实时在收起状态给出提示', () => {
  const end = row(3, 'turn/end')
  const [entry] = results.decorate([end], [row(1, 'turn/start'), row(2, 'tool/call', call('test')), end])
  const html = results.reviewHtml(entry)
  assert.match(html, /data-review-tab="checks"[^>]+data-check="unknown"/)
  assert.match(html, /待核实/)
  assert.doesNotMatch(html, /data-review-tab="(?:summary|changes|delivery)"/)
})

test('切换主机后相同会话、回合与序号不能复用旧摘要，也不会继续请求旧文件', async () => {
  const calls = []
  let finish
  const answer = name => ({ ok: true, data: { turn: 1, files: [{ path: name, display: name, added: 1, deleted: 1 }], total: 1, added: 1, deleted: 1 } })
  const controller = diff.create({
    enabled: true, state: { entries: () => history },
    fetchJson: async path => {
      calls.push(path)
      if (calls.length === 1) return new Promise(resolve => { finish = resolve })
      return answer('current.txt')
    },
  })
  controller.setSession('same')
  const pending = controller.selectFile(1, 0)
  controller.reset()
  controller.setSession('same')
  await controller.refresh()
  finish(answer('old.txt'))
  assert.equal((await pending).ok, false)
  assert.deepEqual(calls, [diff.SUMMARY_PATH, diff.SUMMARY_PATH])
  const view = controller.view()
  assert.equal(view.turns[0].expanded, false)
  assert.equal(view.turns[0].summary.model.files[0].path, 'current.txt')
})

function reviewApi() {
  const window = { I18N: { lang: 'zh' } }
  const context = vm.createContext({ window, URL, Map })
  for (const file of ['approval-records.js', 'session-deck.js']) vm.runInContext(read(file), context)
  return window
}

test('真实 DSH 的审批只给 callId 时，从同一会话匹配工具和参数，拒绝错配与过期回包', async () => {
  const { DshApprovalRecords: api, DshSessionDeck: deck } = reviewApi()
  const request = () => ({ sessionId: 'test-s', approvalId: 'live', toolName: 'pwsh', callId: 'test-call' })
  const item = request()
  const args = { command: 'node --test title.test.cjs <x>', workdir: 'D:\\work' }
  const entry = row(2, 'tool/call', { name: 'pwsh', callId: item.callId, arguments: JSON.stringify(args) })
  const link = { valid: () => true }
  const state = { current: 'other', history: { visible: [entry] }, approvals: [item] }
  let draws = 0
  const repaint = () => { draws++ }
  await api.hydrate(item, state, link, async (method, payload) => {
    assert.equal(method, 'session.history')
    assert.equal(payload.sessionId, 'test-s')
    assert.ok(payload.maxMessages > 0 && payload.maxMessages <= 64)
    return { events: [entry] }
  }, repaint)
  assert.equal(draws, 1)
  assert.equal(item.arguments.command, args.command)
  const html = deck.approvalHtml(item, JSON.stringify(item.arguments))
  assert.match(html, /命令: node --test title\.test\.cjs &lt;x&gt;/)
  assert.doesNotMatch(html, /<x>/)
  const late = request()
  assert.equal(api.observeCall([late], 'other-session', entry.event), false)
  assert.equal(api.observeCall([late], 'test-s', entry.event), true)
  assert.equal(late.arguments.workdir, args.workdir)
  assert.equal(api.observeCall([late], 'test-s', entry.event), false)
  const rec = api.create()
  api.fromFrame(rec, { ...item, type: 'approval/requested' })
  assert.doesNotMatch(api.serialize(rec), /title\.test|workdir/)
  for (const wrong of [{ name: 'bash' }, { callId: 'other' }, { arguments: '{broken' }]) {
    const req = request()
    state.approvals = [req]
    const mismatch = row(3, 'tool/call', { ...entry.event.data, ...wrong })
    await api.hydrate(req, state, link, async () => ({ events: [mismatch] }), repaint)
    assert.equal(req.arguments, undefined)
  }
  for (const stale of [true, false]) {
    const req = request()
    state.approvals = [req]
    await api.hydrate(req, state, { valid: () => !stale }, async () => {
      if (!stale) state.approvals = [request()]
      return { events: [entry] }
    }, repaint)
    assert.equal(req.arguments, undefined)
  }
  state.current = item.sessionId
  const req = request()
  state.approvals = [req]
  let reads = 0
  await api.hydrate(req, state, link, () => { reads++ }, repaint)
  assert.equal(req.arguments.command, args.command)
  req.arguments = { command: 'original' }
  await api.hydrate(req, state, link, () => { reads++ }, repaint)
  assert.equal(req.arguments.command, 'original')
  assert.equal(reads, 0)
  assert.match(deck.approvalHtml({ ...request(), toolName: 'edit', arguments: { file_path: 'title.cjs' } }, ''), /路径: title\.cjs/)
  assert.match(deck.approvalHtml(request(), ''), /未获取到工具参数/)
})

test('真实审批的推送 ID 与审计 ID 不同，决策改变历史行签名但不改动源事件', () => {
  const api = reviewApi().DshApprovalRecords
  const records = api.create()
  const ask = row(10, 'approval/asked', { id: 'audit', toolName: 'write', callId: 'c' })
  const unrelated = row(8, 'turn/start')
  api.fromEvent(records, 's', ask.event)
  api.fromFrame(records, { type: 'approval/requested', sessionId: 's', approvalId: 'live', callId: 'c', toolName: 'write' })
  const view = () => api.decorate([unrelated, ask], records, 's')
  const before = view()
  assert.equal(before[1].view.approvalOutcome, 'pending')
  api.fromFrame(records, { type: 'approval/resolved', sessionId: 's', approvalId: 'live', outcome: 'allowed-once' })
  assert.equal(view()[1].view.approvalOutcome, 'allowed-once')
  assert.notEqual(JSON.stringify(before[1]), JSON.stringify(view()[1]))
  assert.equal(view()[0], unrelated)
  assert.equal(ask.view, undefined)
  assert.equal(api.decorate([ask], records, 'other')[0], ask)
  api.fromEvent(records, 's', { type: 'approval/decided', data: { id: 'audit', outcome: 'rejected' }, seq: 12 })
  assert.equal(view()[1].view.approvalOutcome, 'rejected')
  assert.equal(api.list(records).length, 1)
})

test('真机摘要保留正文、命令和文件短名，不展示 Markdown 标记和绝对路径，原回复不变', () => {
  const text = '## **复测**\n`node --test a_b.cjs` 已通过 [Mi14.md](</D:/临时 文件/Mi14.md>)，[说明](https://example.com/a(b))，`C:\\work\\dir\\report.txt`，<img src=x>'
  const input = [row(1, 'turn/start'), row(2, 'assistant/message', { text }), row(3, 'turn/end')]
  const [end] = results.decorate([input[2]], input, { sessionId: 's' })
  end.view.turnFiles = { deliveryHtml: 'files', deliveryCount: 1 }
  const html = results.reviewHtml(end)
  assert.match(html, /复测 node --test a_b\.cjs 已通过 Mi14\.md，说明，report\.txt，&lt;img src=x&gt;/)
  assert.doesNotMatch(html, /##|`|\*\*|\/D:|临时|https:\/\/|C:\\|<img/)
  assert.equal(end.view.turnResult.text, text)
})
