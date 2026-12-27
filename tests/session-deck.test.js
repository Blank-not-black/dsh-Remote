'use strict'
const { test } = require('node:test'), assert = require('node:assert/strict')
const { createSelection } = require('../public/session-deck.js')
const row = (kind, id = kind) => ({ kind, key: kind + ':' + id })
function reviewFixture(lang = 'zh', options = {}) {
  const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
  const ctx = vm.createContext({ window: { I18N: { lang }, ...options }, URL })
  for (const file of ['approval-records.js', 'session-deck.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', file), 'utf8'), ctx)
  return ctx.window.DshSessionDeck
}
test('定位审批只选中精确 ID 并滚动，不触发操作或跳到同名问题', () => {
  const scrolled = []
  const node = (dataset = {}) => ({
    dataset, classList: { contains: () => false }, style: { removeProperty() {} },
    prepend() {}, append() {}, replaceChildren() {}, addEventListener() {}, setAttribute() {},
    contains: () => false, querySelectorAll: () => [], toggleAttribute(name, value) { this[name] = value },
    scrollIntoView() { scrolled.push(dataset.sessionApproval) }, click() { assert.fail('must not approve') },
  })
  const stage = node(), wrapper = node(), list = node()
  const target = 'id"[]'
  const cards = [node({sessionApproval:'id'}), node({sessionQuestion:target}), node({sessionApproval:target})]
  wrapper.querySelector = () => stage
  list.querySelectorAll = () => cards
  const document = { createElement: () => node(), getElementById: id => ({ 'session-deck': wrapper, 'session-pending': list })[id] }
  const deck = reviewFixture('zh', {document, MutationObserver: class { observe() {} }})
  const context = { inChat:true, sessionId:'x' }
  deck.mount({context: () => context})
  assert.equal(deck.focusApproval(target), true)
  assert.equal(cards[2]['data-deck-active'], true)
  assert.equal(deck.focusApproval('id"'), false)
  assert.equal(cards[2]['data-deck-active'], true)
  context.inChat = false
  assert.equal(deck.focusApproval('id'), false)
  assert.deepEqual(scrolled, [target])
})
test('手机按类别切换审批，折叠显示请求总数和任务进度', () => {
  const node = (dataset = {}) => ({
    dataset, children: [], classList: { contains: () => false }, style: { removeProperty() {} },
    append(...nodes) { this.children.push(...nodes) }, prepend(...nodes) { this.children.unshift(...nodes) },
    replaceChildren() { this.children = [] }, addEventListener(name, fn) { this[name] = fn },
    setAttribute(name, value) { this[name] = value }, toggleAttribute(name, value) { this[name] = value },
    contains: () => false, querySelectorAll: () => [], querySelector: () => null,
  })
  const wrapper = node(), stage = node(), cards = node(), list = node(), tasks = node({deckKind:'todos'})
  const input = node(), compact = node()
  tasks.querySelector = () => ({value:2,max:5})
  cards.append(tasks, node({deckKind:'goal'}))
  const pending = [node({sessionApproval:'a'}), node({sessionQuestion:'q'}), node({sessionApproval:'b'})]
  wrapper.querySelector = () => stage
  list.querySelectorAll = () => pending
  const document = { createElement: () => node(), getElementById: id => ({
    'session-deck': wrapper, 'session-pending': list, 'session-cards': cards, 'composer-input': input,
  })[id] }
  const deck = reviewFixture('zh', {document, matchMedia: () => compact, MutationObserver: class { observe() {} }})
  const layouts = []
  deck.mount({mobile:true, context: () => ({ inChat:true, sessionId:'chat' }), onViewportChange: () => layouts.push(stage.hidden)})
  const [tabs,controls] = wrapper.children[0].children
  const [prev,,next,fold] = controls.children
  const tab = kind => tabs.children.find(el => el.dataset.deckTab === kind)
  assert.equal(tab('approval')['aria-label'], '审批 1/2')
  assert.equal(prev.disabled,true)
  next.click()
  assert.equal(pending[2].inert,false)
  assert.equal(next.disabled,true)
  assert.equal(tab('approval')['aria-label'], '审批 2/2')
  fold.click()
  assert.equal(tab('approval')['aria-label'], '审批 2')
  assert.equal(tab('todos')['aria-label'], '任务 2/5')
  assert.ok(next.hidden && prev.hidden && stage.hidden)
  tab('approval').click()
  assert.equal(pending[2].inert,false)
  tab('question').click()
  assert.ok(next.hidden && prev.hidden && !stage.hidden)
  assert.equal(pending[1].inert,false)
  document.activeElement = input
  compact.matches = true; compact.change()
  assert.equal(stage.hidden,true)
  compact.matches = false; compact.change()
  assert.equal(stage.hidden,false)
  assert.equal(pending[1].inert,false)
  fold.click()
  compact.matches = true; compact.change()
  compact.matches = false; compact.change()
  assert.equal(stage.hidden,true,'手动折叠不应被键盘关闭撤销')
  assert.deepEqual(layouts,[false,true,true,false])
  wrapper.dataset.inspector = ''
  deck.refresh()
  assert.equal(stage.hidden,false)
  assert.ok(pending.every(card => !card.inert && card['aria-hidden'] === 'false'))
  delete wrapper.dataset.inspector
  deck.refresh()
  assert.equal(stage.hidden,true)
  assert.ok(pending.every(card => card.inert))
})
test('命令去重保留工作目录、升权范围、原因和可展开的完整原请求', () => {
  const deck = reviewFixture(), command = 'node --test --test-isolation=none title.test.cjs'
  const justification = '需要执行 ' + command + '，以便测试。'
  const item = { toolName: 'pwsh', reason: 'escalate sandbox to workspace-write: ' + justification,
    arguments: JSON.stringify({ command, workdir: 'D:\\work', justification }), callId: 'fixture' }
  const original = JSON.stringify(item)
  const [visible, details] = deck.approvalHtml(item).split('<details')
  assert.equal(visible.split(command).length, 2)
  for (const value of ['以便测试。', '工作目录: D:\\work', '工作区写入']) assert.ok(visible.includes(value))
  for (const value of [item.reason, 'callId: fixture', 'justification']) assert.ok(details.includes(value))
  assert.equal(original, JSON.stringify(item))
  const warning = '该操作会删除文件，' + command
  assert.ok(deck.approvalHtml({ ...item, reason: warning }).split('<details')[0].includes(warning))
  const long = command.repeat(50)
  const longView = deck.approvalHtml({ ...item, reason: '需要执行 ' + long + '，以便保留最终目的。', arguments: { command: long } })
  assert.match(longView.split('<details')[0], /以便保留最终目的。/)
  assert.equal(deck.focusApproval('fixture'), false)
})
test('编辑卡显示替换片段和全部替换标记，长写入有界且保留原文', () => {
  const deck = reviewFixture()
  const unchanged = 'common line\n'.repeat(50)
  const item = { toolName: 'edit', arguments: { file_path: 'src/<x>.js', old_string: unchanged + 'const x = "<a>"\ntail', new_string: unchanged + 'const x = "<b>"\ntail', replace_all: true } }
  const [visible, details] = deck.approvalHtml(item).split('<details')
  assert.match(visible, /路径: src\/&lt;x&gt;.js/)
  assert.match(visible, /拟替换全部匹配项.*deck-diff-remove">- const x = &quot;&lt;a&gt;&quot;.*deck-diff-add">\+ const x = &quot;&lt;b&gt;&quot;/)
  assert.doesNotMatch(visible, /common line|tail|<x>|<a>|<b>/)
  assert.match(details, /old_string.*common line/)
  const addition = deck.approvalHtml({toolName:'edit',arguments:{path:'a',old_string:'',new_string:'<img>'}}).split('<details')[0]
  assert.match(addition, /\+ &lt;img&gt;/)
  assert.doesNotMatch(addition, /deck-diff-remove|<img>/)
  const inserted = deck.approvalHtml({toolName:'edit',arguments:{path:'a',old_string:'unchanged',new_string:'inserted\nunchanged'}}).split('<details')[0]
  assert.match(inserted, /\+ inserted/)
  assert.doesNotMatch(inserted, /unchanged|deck-diff-remove/)
  const long = 'a'.repeat(5000)
  const inline = deck.approvalHtml({toolName:'edit',arguments:{path:'a',old_string:long+'before',new_string:long+'after'}}).split('<details')[0]
  assert.match(inline, /before.*after/)
  const content = '<script>\n' + 'long'.repeat(4000) + '末尾'
  const [write, full] = deck.approvalHtml({toolName:'write', arguments:{file_path:'report.md',content}}).split('<details')
  assert.match(write, /report.md.*拟写入内容.*&lt;script&gt;/)
  assert.doesNotMatch(write, /<script>|末尾/)
  assert.match(full, /末尾/)
})
test('删除目标有明确警示，网络预览只给出方法和主机，缺失信息不猜测', () => {
  const deck = reviewFixture()
  const remove = deck.approvalHtml({toolName:'delete_file',arguments:{path:'tmp/<bad>'}})
  assert.match(remove, /deck-review-head is-danger/)
  assert.match(remove, /删除目标: tmp\/&lt;bad&gt;/)
  assert.doesNotMatch(remove, /<bad>/)
  assert.match(deck.approvalHtml({toolName:'pwsh',arguments:{command:'Remove-Item old'}}), /is-danger/)
  assert.doesNotMatch(deck.approvalHtml({toolName:'bash',arguments:{command:'echo rm old'}}), /is-danger/)
  const url = 'https://joe:secret@example.test:8443/private?key=abcd'
  const [network, full] = deck.approvalHtml({toolName:'http_request',reason:'发送报告至 ' + url,arguments:{url,method:'POST'}}).split('<details')
  assert.match(network, /域名: example.test:8443.*方法: POST/)
  assert.doesNotMatch(network, /secret|private|abcd|joe/)
  assert.match(full, /private\?key=abcd/)
  const en = reviewFixture('en')
  assert.match(en.approvalHtml({toolName:'fetch',arguments:{url:'https://example.test'}}), /Method: Unspecified/)
  assert.match(en.approvalHtml({toolName:'fetch',arguments:{url:'bad',method:'DELETE'}}), /is-danger[\s\S]*Unknown, check full request/)
})
test('a new conversation surfaces consent before context; later notifications preserve the selected card', () => {
  const c = createSelection(), goal = row('goal'), tasks = row('todos'), file = row('file', 'a'), approval = row('approval', 'b')
  assert.equal(c.sync([goal, tasks, file], 's1'), 2)
  c.select(0)
  c.sync([goal, tasks, file, approval], 's1')
  assert.equal(c.rows[c.index].key, goal.key, 'never interrupt an in-progress card interaction')
  c.sync([goal, tasks, file, approval], 's2')
  assert.equal(c.rows[c.index].key, approval.key)
})
test('source redraws and insertions retain the stable request; completing one selects its next sibling', () => {
  const c = createSelection(), a = row('file', 'a'), b = row('file', 'b'), goal = row('goal')
  c.sync([goal, a, b], 's'); c.select(2)
  c.sync([row('file', 'new'), { ...goal }, { ...a }, { ...b }], 's')
  assert.equal(c.rows[c.index].key, b.key)
  c.sync([goal, a], 's'); assert.equal(c.rows[c.index].key, a.key)
  c.sync([goal], 's'); assert.equal(c.index, 0)
  c.sync([], 's'); assert.equal(c.index, -1)
  c.sync([a], 's'); assert.equal(c.index, 0)
})
test('switching conversations restores the chosen card; host identity reset clears remembered selections', () => {
  const c = createSelection(), rows = [row('goal'), row('file')]
  c.sync(rows, 'a'); c.select(0); c.sync(rows, 'b'); assert.equal(c.index, 1)
  c.sync(rows, 'a'); assert.equal(c.index, 0)
  c.reset(); c.sync(rows, 'a'); assert.equal(c.index, 1)
})
test('navigation has finite edges and remembers only a bounded number of conversations', () => {
  const c = createSelection(), rows = [row('goal'), row('file')]
  c.sync(rows, 'first'); c.select(-5); assert.equal(c.index, 0)
  c.select(99); assert.equal(c.index, 1); c.select(0)
  for (let i = 0; i < 15; i++) c.sync(rows, 'other-' + i)
  c.sync(rows, 'first'); assert.equal(c.index, 1)
})

test('task summaries prioritize actual work and report completed progress without changing the task order',()=>{
  const {taskView,taskHtml,goalState}=require('../public/session-deck.js')
  const items=[{status:'completed',content:'已完成步骤'},{status:'pending',content:'下个步骤'},{status:'in_progress',content:'<当前工作>'}]
  const info=taskView(items);assert.equal(info.done,1);assert.equal(info.total,3);assert.equal(info.current,items[2])
  const html=taskHtml(items);assert.match(html,/正在：&lt;当前工作&gt;/);assert.match(html,/1\/3 已完成/)
  assert.match(html,/<progress class="deck-progress" value="1" max="3"/)
  assert.match(html,/data-task-state="done".*data-task-state="waiting".*data-task-state="active"/)
  assert.ok(html.indexOf('已完成步骤')>html.indexOf('<details'),'full list stays available behind disclosure')
  assert.equal(items[0].status,'completed');assert.equal(taskView([{status:'completed'}]).current,undefined)
  assert.match(taskHtml([{status:'completed',content:'done'}]),/全部任务已完成/)
  assert.equal(goalState('blocked'),'等待处理');assert.equal(goalState('paused'),'已暂停')
})

test('approval summaries retain denial and permission scope, escape host text, and keep full original arguments',()=>{
  const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
  const c=vm.createContext({window:{I18N:{lang:'zh'}},Date,JSON})
  for(const file of ['approval-records.js','session-deck.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../public',file),'utf8'),c)
  const api=c.window.DshSessionDeck
  const raw='Auto review denied tool "pwsh": This command would delete files outside the workspace.'
  const html=api.approvalHtml({toolName:'<pwsh>',reason:raw,arguments:{command:'Remove-Item C:\\outside\\report.txt'}},raw+'\ncallId: original-call\n'+('x'.repeat(3000)))
  assert.match(html,/审查未通过/);assert.match(html,/此操作将删除工作区之外的文件/);assert.match(html,/允许一次/)
  assert.match(html,/命令: Remove-Item/);assert.match(html,/&lt;pwsh&gt;/);assert.doesNotMatch(html,/<pwsh>/)
  assert.ok(html.indexOf('callId: original-call')>html.indexOf('<details'))
  assert.ok(html.includes('x'.repeat(3000)))
  assert.match(api.approvalHtml({toolName:'pwsh',reason:'escalate sandbox to danger-full-access: 读取目标目录'},'full'),/申请：完整访问/)
  assert.match(api.approvalHtml({toolName:'unknown'},'full'),/主机未提供申请原因/)
  c.window.I18N.lang='en';assert.match(api.approvalHtml({toolName:'bash',reason:raw},'full'),/Allow once/)
  assert.equal(api.goalState('active'),'In progress')
})
