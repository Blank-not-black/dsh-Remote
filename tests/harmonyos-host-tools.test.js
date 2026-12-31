'use strict'

// Run the same ArkTS adapters as the app with fixture-only plugin data and a
// recording transport. No system capture, host commands or network access.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const read = name => fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets', name + '.ets'), 'utf8')
const core = [read('services/HostTools'), read('services/ToolExtensions')].join('\n')
  .replace(/^import .+$/gm, '').replace(/\bexport /g, '')
const wire = read('services/Gateway')
const methods = wire.slice(wire.indexOf('  async toolCatalog('), wire.indexOf('  async workspaces('))
const direct = read('services/DeviceHub').match(/function privateAddress[^]*?\n}/)[0]
const panels = read('components/HostToolPanels')
const page = read('components/HostToolsPage')
const index = read('pages/Index')
const { toolRows, filterToolRows, skillMatches, skillDocument, doctorScopes, doctorPrompt, serviceAllowed, serviceProgress,
  cuaData, extensionItems, extensionView, checkReadReceipt, actionReceipt, editExtension, monitorButton, monitorHistory, monitorTrend, Gateway, Doctor, Service, Capture } = Function(
  'return ' + stripTypeScriptTypes('(function(){\n' + core + '\n' + direct + '\n' +
    "const http = { RequestMethod: { GET: 'GET', POST: 'POST' }, HttpDataType: {ARRAY_BUFFER: 1} };\n" +
    "const util = { generateRandomUUID: () => 'hm-test-operation-12345678' };\n" +
    wire.match(/function responseHeader[^]*?\n}/)[0] + '\n' +
    'class GatewayError extends Error {}\nfunction rejected(e){return e.status===403}\n' +
    'class Gateway {\n' + methods + '\n}\n' +
    'class Doctor {\n' + panels.slice(panels.indexOf('  private async run()'), panels.lastIndexOf('  build()')) + '}\n' +
    'class Service {\n' + panels.slice(panels.indexOf('  private valid(reader:'), panels.indexOf('  build()', panels.indexOf('struct ServiceControlPanel'))) + '}\n' +
    'class Capture {\n' + panels.slice(panels.indexOf('  private direct()'), panels.indexOf('  private async read(')) + '}\n' +
    'return { toolRows, filterToolRows, skillMatches, skillDocument, doctorScopes, doctorPrompt, serviceAllowed, serviceProgress, ' +
    'cuaData, extensionItems, extensionView, checkReadReceipt, actionReceipt, editExtension, monitorButton, monitorHistory, monitorTrend, Gateway, Doctor, Service, Capture }\n})()'))()

const workspace = { id: 'work+1', sessionIds: ['session1'] }
function recorder() {
  const api = new Gateway()
  api.connection = { address: 'http://192.168.0.3:9000' }
  api.request = async (path, method, body, timeout, authenticated, maxBytes) => {
    assert.ok(authenticated && timeout > 0 && maxBytes > 0)
    return { method, path, body }
  }
  return api
}

test('Harmony skills read immutable id only, handle a changed or incomplete list and never expose source paths', async () => {
  const { createSkillsAdapter } = await import('../packages/plugin/skills.mjs')
  const skill = { name: 'tool-1', path: '/example/SKILL.md', description: 'example', modelInvocable: true }
  const plugin = createSkillsAdapter(async url => url.includes('/read?') ? { ...skill, content: '# Test' }
    : { groups: [{ key: 'local', skills: [skill] }], complete: false })
  const api = recorder()
  assert.equal((await api.toolCatalog('skills', '', false)).path, '/remote/api/skills/list')
  const list = toolRows('skills', (await plugin.handle('GET', '/list')).body, '', false)
  assert.ok(list.truncated)
  assert.equal(filterToolRows(list.rows, 'EXAMPLE', '允许', false).length, 1)
  assert.equal(filterToolRows(list.rows, '', '停用', false).length, 0)
  assert.doesNotMatch(JSON.stringify(list), /SKILL\.md/)
  const { id } = list.rows[0]
  const request = await api.toolSkill(id)
  assert.equal(request.path, '/remote/api/skills/read?id=' + id)
  await assert.rejects(api.toolSkill('../anything'), /CHANGED/)
  const reply = (await plugin.handle('GET', '/read', new URLSearchParams({ id }))).body
  assert.equal(skillDocument(reply, id), '# Test')
  assert.throws(() => skillDocument(reply, '0'.repeat(64)), /CHANGED/)
  assert.throws(() => toolRows('skills', { ok: true, available: false }, '', false), /UNAVAILABLE/)
})

test('Harmony teams enforce workspace and archive scopes and display delivery blockers', async () => {
  const { summarizeTeams } = await import('../packages/plugin/teams.mjs')
  const api = recorder()
  const res = await api.toolCatalog('teams', workspace.id, true)
  assert.equal(res.path, '/remote/api/teams?workspaceId=work%2B1&archived=1')
  const reply = summarizeTeams({ teams: [
    { teamId: 'other', captainSessionId: 'unrelated' },
    { teamId: 'one', name: 'one', captainSessionId: 'session1', deliverable: true, delivery: { ok: false, blockers: ['tests'] },
      members: [{ name: 'Alice' }], tasks: [{ subject: 'check', dependencies: ['init'] }] }
  ] }, workspace)
  const [row] = toolRows('teams', reply, workspace.id, false).rows
  assert.equal(row.sessionId, 'session1')
  assert.match(row.detail, /交付尚未确认[^]*tests[^]*Alice[^]*check[^]*init/)
  assert.equal(toolRows('teams', reply, workspace.id, true).rows[0].sessionId, undefined)
  assert.throws(() => toolRows('teams', reply, 'unrelated', false), /RESPONSE/)
  await assert.rejects(api.toolCatalog('teams', '', true), /SCOPE/)
})

test('Harmony task board separates execution from verification and blocks external sessions', async () => {
  const { summarizeTaskBoard } = await import('../packages/plugin/task-board.mjs')
  const api = recorder()
  assert.equal((await api.toolCatalog('tasks', workspace.id, false)).path, '/remote/api/task-board?workspaceId=work%2B1')
  const run = { result: 'succeeded', sessionId: 'session1', verification: { attempts: [{ stage: 'quality', passed: true }] } }
  const task = { id: 'a', status: 'done', workspaceId: workspace.id, executions: [run] }
  const reply = summarizeTaskBoard({ schemaVersion: 7, revision: 1, tasks: [task,
    { ...task, id: 'b', archivedAt: 10, executions: [{ ...run, external: true, verification: { inFlight: true } }] }] }, workspace)
  const rows = toolRows('tasks', reply, workspace.id, false).rows
  assert.equal(rows[0].sessionId, 'session1')
  assert.match(rows[0].detail, /独立验收通过/)
  assert.match(rows[1].detail, /正在验收/)
  assert.equal(rows[1].sessionId, undefined)
  assert.equal(filterToolRows(rows, '', '已完成', false).length, 1)
  assert.equal(filterToolRows(rows, '', '已完成', true).length, 2)
  assert.throws(() => toolRows('tasks', reply, 'wrong', true), /RESPONSE/)
  assert.throws(() => toolRows('tasks', { ...reply, tasks: [reply.tasks[0], reply.tasks[0]] }, workspace.id, false), /RESPONSE/)
})

test('Harmony Remote UI v1 renders a real plugin manifest and refreshes a read method by identity and revision', async t => {
  const { createRemoteExtensions, registerBuiltinExtensions } = await import('../packages/plugin/remote-extensions.mjs')
  const runtime = createRemoteExtensions({ publishBridge: false, cacheSweepIntervalMs: 0 })
  t.after(() => runtime.dispose())
  registerBuiltinExtensions(runtime)
  const api = recorder()
  const [info] = extensionItems(await runtime.list())
  assert.equal(info.id, 'example.monitor:panel')
  assert.equal(info.reason, '')
  const identity = { scope: 'device:fixture', readOnly: true }
  const render = await api.extensionPage(info)
  const view = extensionView(await runtime.render(render.body, identity), info)
  assert.ok(view.lines.some(line => line.read === 'sample'))
  assert.ok(monitorButton(info, view) >= 0)
  const history = monitorHistory([], info, view, 0)
  assert.equal(history.length, 1)
  const action = await api.extensionRead(info, view, 'sample', 'fixture-action')
  const result = await runtime.action(action.body, identity)
  const floor = checkReadReceipt(result, view, 'fixture-action')
  assert.throws(() => checkReadReceipt(result, view, 'other'), /RESPONSE/)
  const refreshed = await runtime.render((await api.extensionPage(info, view.pageId)).body, identity)
  const second = extensionView(refreshed, info, view.pageId, floor)
  assert.ok(second.revision >= floor && floor > view.revision)
  assert.equal(monitorHistory(history, info, second, 3000).length, 2)
  assert.throws(() => extensionView(refreshed, info, 'another', floor), /RESPONSE/)
  await assert.rejects(api.extensionRead(info, view, 'write', 'req'), /UNAVAILABLE/)
  const close = await api.extensionClose(second)
  assert.equal(close, undefined)
})

test('Harmony custom pages decline missing requirements, undeclared parameters and unlabelled writes, external embeds and recursive components', () => {
  const base = { extensionId: 'test:safe', entries: ['plugins'], available: true, required: ['display.text'], protocols: [1],
    methods: [{ id: 'sample', effect: 'read' }, { id: 'edit', effect: 'write' }, { id: 'readArgs', effect: 'read', params: { q: {} } }] }
  const manifest = { ok: true, protocol: 'dsh-remote-extensions', versions: [1], extensions: [base] }
  const [info] = extensionItems(manifest)
  assert.deepEqual(info.reads, ['sample'])
  const [missing] = extensionItems({ ...manifest, extensions: [{ ...base, required: ['external.resource'] }] })
  assert.match(missing.reason, /暂不支持/)
  const frame = { schema: 'remote-ui', version: 1, extensionId: base.extensionId, pageId: 'p1', revision: 3, meta: { entry: 'plugins' },
    actions: { write: { type: 'call', method: 'edit' }, param: { type: 'call', method: 'sample', params: { q: 'test' } } },
    state: { remote: { value: 0, constructor: 'unwanted' } },
    body: { type: 'Column', children: [{ type: 'Text', text: 'Value {{remote.value}} {{remote.constructor}}' },
      { type: 'WebView', src: 'https://example.invalid/' }, { type: 'Button', onClick: { action: 'write' } },
      { type: 'Button', onClick: { action: 'param' } }] } }
  const view = extensionView({ ok: true, page: frame }, info)
  assert.equal(view.lines.length, 1)
  assert.equal(view.lines[0].value, 'Value 0')
  assert.equal(view.skipped, 3)
  const recursive = { type: 'Loop' }
  assert.throws(() => extensionView({ ok: true, page: { ...frame, body: recursive, components: { Loop: { body: recursive } } } }, info), /RESPONSE/)
  assert.throws(() => extensionView({ ok: true, page: frame }, missing), /RESPONSE/)
})

test('Harmony CUA validates frame type and active lease; live requests require a current, running LAN session', async () => {
  const api = recorder()
  const session = 'abc+def'
  assert.equal((await api.cuaFrame(session, true)).path, '/remote/api/cua-preview?sessionId=abc%2Bdef&live=1')
  api.relay = {}
  await assert.rejects(api.cuaFrame(session, true), /SCOPE/)
  api.relay = undefined
  api.connection.address = 'https://example.invalid'
  await assert.rejects(api.cuaFrame(session, true), /SCOPE/)
  await assert.rejects(api.cuaFrame('', false), /SCOPE/)
  const shot = await api.cuaFrame(session, false)
  assert.deepEqual(shot, { method: 'POST', path: '/remote/api/cua-snapshot?sessionId=abc%2Bdef', body: undefined })
  const frame = 'data:image/jpeg;base64,/9j/AAAA'
  const active = { available: true, active: true, frame }
  assert.equal(cuaData(active, true), '/9j/AAAA')
  assert.equal(cuaData({ ...active, frame: undefined }, true), '')
  assert.throws(() => cuaData({ ...active, active: false }, true), /INACTIVE/)
  assert.throws(() => cuaData({ ...active, busy: true }, true), /BUSY/)
  assert.throws(() => cuaData(active, false), /RESPONSE/)
  assert.throws(() => cuaData({ ...active, frame: frame + 'a'.repeat(450000) }, true), /RESPONSE/)
  let releases = 0
  let closes = 0
  const ui = Object.assign(new Capture(), { mounted: true, running: true, live: true, epoch: 4,
    connection: { address: 'http://10.1.2.3' }, isCurrent: () => true,
    reader: { close: () => { closes++ } }, frame: { release: async () => { releases++ } } })
  assert.equal(ui.valid(4), true)
  ui.running = false
  ui.runningChanged()
  assert.equal(ui.valid(4), false)
  assert.equal(ui.frame, undefined)
  assert.equal(releases, 1)
  assert.equal(closes, 1)
})

test('Harmony doctor uses exactly the confirmed text and a new session from the host', async () => {
  const target = { ok: true, schema: 1, plugin: { kind: 'loaded-plugin', path: '/example/plugin' },
    workspaces: [{ workspaceId: 'w', path: '/w' }, { workspaceId: 'w', path: '/duplicate' }] }
  const scopes = doctorScopes(target)
  assert.equal(scopes.length, 2)
  assert.throws(() => doctorScopes({ ...target, plugin: { ...target.plugin, kind: 'untrusted' } }), /RESPONSE/)
  assert.throws(() => doctorPrompt(' ', false, ''), /SYMPTOM/)
  const prompt = doctorPrompt('断开', true, '已脱敏')
  assert.match(prompt, /只读[^]*不要修改[^]*断开[^]*已脱敏/)
  const api = recorder()
  const writes = []
  api.write = async (method, payload, remember) => {
    remember('receipt')
    writes.push({ method, payload })
    return method === 'session.create' ? { sessionId: 'new', workspaceId: 'w' } : { accepted: true }
  }
  let opened
  const ui = Object.assign(new Doctor(), { owner: api, reader: {}, targets: scopes, selected: 1, prompt,
    isCurrent: () => true, onOpen: row => { opened = row } })
  await Promise.all([ui.run(), ui.run()])
  assert.deepEqual(writes, [{ method: 'session.create', payload: { workspaceId: 'w' } },
    { method: 'session.prompt', payload: { sessionId: 'new', mode: 'queue', content: [{ type: 'text', text: prompt }] } }])
  assert.equal(opened.sessionId, 'new')
  ui.attempted = false
  ui.selected = 0
  api.write = async (method, payload) => {
    writes.push({ method, payload })
    ui.reader = undefined
    return { sessionId: 'late' }
  }
  await ui.run()
  assert.deepEqual(writes.slice(2), [{ method: 'session.create', payload: { cwd: '/example/plugin' } }])
  assert.equal(opened.sessionId, 'new')
})

test('Harmony DSH service gates actions and recovers an ambiguous POST by querying the original operation only', async () => {
  const off = { ok: true, supported: true, running: false, canStart: true }
  const running = { ...off, running: true, canRestart: true }
  assert.equal(serviceAllowed(off, 'start'), true)
  assert.equal(serviceAllowed(off, 'restart'), false)
  assert.equal(serviceAllowed(running, 'start'), false)
  assert.equal(serviceAllowed({ ...running, canRestart: false }, 'restart'), false)
  assert.equal(serviceAllowed({ ...running, operation: { operationId: 'op', done: false } }, 'restart'), false)
  const api = recorder()
  const operationId = 'hm-test-operation-12345678'
  await assert.rejects(api.serviceAction(off, 'stop', operationId), /UNAVAILABLE/)
  assert.deepEqual(await api.serviceAction(running, 'restart', operationId), {
    path: '/admin/api/dsh', method: 'POST', body: { action: 'restart', requestId: operationId }
  })
  assert.equal((await api.serviceStatus(operationId)).path, '/admin/api/dsh?operation=' + operationId)
  assert.throws(() => serviceProgress({ operationId: 'other', done: true }, operationId), /RESPONSE/)
  const calls = []
  const reader = {
    async serviceAction(_, action, id) { calls.push([action, id]); throw Error('timeout') },
    async serviceStatus(id) { calls.push(['status', id]); return id ? { operationId, done: true, ok: true } : running }
  }
  const ui = Object.assign(new Service(), { reader, isCurrent: () => true, status: off, intent: '' })
  await ui.perform()
  assert.deepEqual(calls, [])
  ui.intent = 'start'
  await Promise.all([ui.perform(), ui.perform()])
  assert.deepEqual(calls, [['start', operationId], ['status', operationId], ['status', undefined]])
  assert.match(ui.progress, /操作已完成/)
})

test('Harmony host tool routes detach at background, pairing, host change and session change', () => {
  assert.match(index, /open_host_tools[^]*?openHostTools\('home'\)/)
  assert.match(index, /open_computer_frame[^]*?openHostTools\('capture'\)/)
  assert.match(index, /onPageHide\(\): void \{\s+this\.hostToolsView = undefined;/)
  assert.match(index, /resetConnection\(\): void \{\s+this\.hostToolsView = undefined;/)
  assert.match(index, /this\.toolsGeneration !== this\.connectionGeneration/)
  assert.match(index, /scope === this\.windowScope\(\)/)
  assert.match(index, /this\.connectionGeneration, this\.active\?\.sessionId, this\.windowInfo\.turn/)
  assert.match(index, /onService: \(\) => this\.openHostTools\('service'\)/)
  assert.match(page, /session\.workspaceId !== this\.scope/)
  assert.match(page, /reader\.sessions\(\)[^]*?reader\.workspaces\(\)[^]*?this\.onOpen\(session\)/)
  assert.doesNotMatch(page + panels, /\b(WebView|eval|Function|router|fileIo)\b/)
})

test('skill source matching treats punctuation as text, keeps line numbers and bounds rendered snippets', () => {
  assert.deepEqual(skillMatches('a\r\n[Hello].\nb', '[HELLO].'), [{ line: 2, excerpt: '[Hello].' }])
  assert.equal(skillMatches('a\nb', ' ').length, 0)
  const matches = skillMatches(('X'.repeat(400) + '查找\n').repeat(900), '查找')
  assert.equal(matches.length, 101)
  assert.ok(matches.every(item => item.excerpt.length <= 68 && item.excerpt.endsWith('查找')))
})

test('member history requires a fresh matching captain, roster and workspace, and no stale reader', async () => {
  const source = { ok: true, schema: 1, workspaceId: 'w', teams: [{ teamId: 'one', name: 'T', captainSessionId: 'A',
    tasks: [], members: [{ id: 'A' }, { id: 'B', name: 'child' }, { id: 'C' }, { id: 'C' }] }] }
  const row = toolRows('teams', source, 'w', false).rows[0]
  assert.deepEqual(row.members, [{ id: 'B', label: 'child' }])
  assert.deepEqual(toolRows('teams', source, 'w', true).rows[0].members, [])
  const runs = [{sessionId:'older'}, {sessionId:'secret', external:true}, {sessionId:'latest'}]
  const task = toolRows('tasks', { ok: true, schema: 1, source: 'task-board', workspaceId:'w',
    tasks: [{ id: 'task', title: 'T', executions: runs }] }, 'w', false).rows[0]
  assert.deepEqual(task.executions.map(run => run.id), ['older'])
  let children = [{ id: 'B', mode: 'continuable' }], current = true, scope = 'w', opened = []
  class Reader {
    async sessions() { return [{ sessionId:'A', workspaceId:scope }, { sessionId: 'older', workspaceId:scope }] }
    async workspaces() { return [{ workspaceId: 'w' }] }
    async subagents(id, ancestors) {
      assert.equal(id, 'A')
      assert.deepEqual(ancestors, ['A'])
      return { parentAvailable: true, entries: children }
    }
    close() {}
  }
  const sourceFn = page.slice(page.indexOf('  private async openLinked('),page.indexOf('  private async readExtension('))
  const Panel = Function('Gateway',stripTypeScriptTypes('class Panel {\n'+sourceFn+'\n}')+';return Panel')(Reader)
  const panel = Object.assign(new Panel(), { selected:row, view:'teams', scope:'w', generation:0,
    isCurrent:()=>true,valid:()=>current, onMember:(p,c)=>opened.push([p.sessionId,c.id]), onOpen:s=>opened.push(s.sessionId) })
  await panel.openLinked('A','B')
  await panel.openLinked('A','C')
  children = [{id:'B',issue:'diagnostic'}]
  await panel.openLinked('A','B')
  children = [{id:'B'},{id:'B'}]
  await panel.openLinked('A','B')
  children = [{id:'B'}]; scope='foreign'
  await panel.openLinked('A','B')
  scope='w'; const pending = panel.openLinked('A','B')
  await Promise.resolve(); await Promise.resolve()
  current=false; await pending
  panel.busy=false;current=true;panel.view='tasks';panel.selected=task
  await panel.openLinked('secret')
  await panel.openLinked('older')
  assert.deepEqual(opened,[['A','B'],'older'])
})

test('read-only table and list support bound rows, missing data, nested item context and safe property access', () => {
  const manifest = { extensionId:'demo:rows', entries:['plugins'], available:true, required:['data.list','data.table'],protocols:[1] }
  const [info]=extensionItems({ok:true,protocol:'dsh-remote-extensions',versions:[1],extensions:[manifest]})
  assert.equal(info.reason,'')
  const remote={items:[{name:'Desk', values:[0,false]}],rows:[{name:'X',count:0, constructor:'SECRET'},['Y',false]]}
  const render=body=>extensionView({ok:true,page:{schema:'remote-ui',version:1,extensionId:info.id,pageId:'test',
    revision:1,meta:{entry:'plugins'},state:{remote},body}},info)
  const view=render({type:'Column',children:[
    {type:'List',items:{bind:'remote.items'},template:[{type:'List',items:{bind:'item.values'}},
      {type:'Text',text:'{{item.name}}'}]},
    {type:'Table',rows:{bind:'remote.rows'},columns:[{key:'name',label:'Host'},'count','constructor']},
    {type:'Table',rows:[],empty:'No data'}]})
  assert.deepEqual(view.lines.map(line=>line.value),['0','false','Desk','Host  X\ncount  0','Host  Y\ncount  false','No data'])
  assert.equal(view.skipped,1)
  assert.equal(render({type:'List',items:Array(350).fill('a')}).lines.length,200)
  assert.equal(render({type:'List',items:[{type:'Button',onClick:{action:'x'}}]}).lines.length,0)
  assert.equal(render({type:'Table',rows:{bind:'remote.constructor'}}).lines.length,0)
  assert.throws(()=>render({type:'Table',columns:['a','b'],rows:Array(150).fill({a:'a'.repeat(500),b:'b'.repeat(500)})}),/RESPONSE/)
})

test('window history uses only paired capture results in the current turn and never reads pixels automatically', () => {
  const text = [read('services/ChatImageFormat'),read('services/WindowHistory')].join('\n')
    .replace(/^import .+$/gm,'').replace(/\bexport /g,'')
  const inspect = Function(stripTypeScriptTypes(text) + '\nreturn windowHistory')()
  const e = (type, data={}) => ({event:{type,data}})
  const call = n => e('tool/call',{name:'cua_run_code',callId:'c'+n,arguments:'must never appear'})
  const reply = n => e('tool/result',{message:{source:{callId:'c'+n},content:[{type:'image',
    attachment:{attachmentId:'sha256:'+String(n).repeat(64),name:'do-not-copy.png',mediaType:'image/png',bytes:30}}]}})
  const frames = [e('turn/start'),call(8),reply(8),e('turn/end'),e('turn/start'),reply(8),
    e('tool/call',{name:'files',callId:'c9'}),reply(9)]
  assert.deepEqual(inspect(frames),{available:false,shots:[]})
  for(let n=0;n<=6;n++)frames.push(call(n),reply(n),reply(n))
  const info=inspect(frames)
  assert.equal(info.available,true)
  assert.deepEqual(info.shots.map(shot=>shot.attachmentId.slice(-1)),['6','5','4','3','2','1'])
  assert.doesNotMatch(JSON.stringify(info),/do-not-copy|must never appear/)
  assert.equal(inspect([...frames,e('turn/start')]).shots.length,0)
  assert.equal(inspect([call(1),reply(1)]).available,false)
  assert.match(panels,/reader\.attachment\(\{ sessionId: this\.sessionId \}, reference\)/)
  assert.match(panels,/if \(!this\.valid\(epoch\)\) \{\s*void pixel\.release/)
  assert.doesNotMatch(read('services/WindowHistory'),/\bfetch\(|\.attachment\(|\.cuaFrame\(/)
})

test('UI labels include tools and chat preferences and leave device and member names literal', () => {
  const source=read('services/UiLabels').replace(/\bexport /g,'')
  const label=Function(stripTypeScriptTypes(source)+';return uiLabel')()
  for (const [zh,en] of [['主机工具','Host tools'],['成员会话','Member chats'],['回车发送','Enter to send'],['技能正文','Instructions']]) {
    assert.equal(label(zh,'zh'),zh)
    assert.equal(label(zh,'en'),en)
  }
  assert.match(index,/label: pc\.name, literal: true/)
  assert.match(page,/label: link\.label, literal: true/)
  assert.match(read('components/UiKit'),/this\.literal \? this\.label : uiLabel/)
})

function interactivePage() {
  const [info] = extensionItems({ok:true,protocol:'dsh-remote-extensions',versions:[1],extensions:[{
    extensionId:'test:fields',entries:['plugins'],protocols:[1],available:true,
    required:['input.switch','input.input','input.select','input.slider','input.textarea','action.call','state.patch'],
    methods:[{id:'save',effect:'write',params:{settings:{type:'object'}}},
      {id:'filter',effect:'read',params:{type:'object',properties:{name:{type:'string'}},required:['name']}}]}]})
  const page={schema:'remote-ui',version:1,extensionId:info.id,pageId:'page:1',revision:4,meta:{entry:'plugins'},
    state:{local:{name:'old',enabled:false,selection:2,limit:0},remote:{rows:[{label:'First'}]}},
    body:{type:'Column',children:[
      {type:'Switch',bind:'local.enabled'}, {type:'Input',bind:{bind:'local.name'}},
      {type:'Select',bind:'local.selection',options:[1,2,{label:'big',value:3}]},
      {type:'Slider',value:{bind:'local.limit'},min:0,max:5}, {type:'TextArea',name:'note'},
      {type:'Button',text:'Save',onClick:{action:'save'}},{type:'Button',text:'Filter',onClick:{action:'filter'}},
      {type:'Button',text:'Enable',onClick:{action:'enable'}},{type:'Text',text:'Visible',visible:{bind:'local.enabled'}}]},
    actions:{save:{type:'call',method:'save',params:{settings:{enabled:{bind:'local.enabled'},limit:{bind:'local.limit'},
      selection:{bind:'local.selection'}}}},filter:{type:'call',method:'filter',params:{name:{bind:'local.name'}}},
      enable:{type:'set',target:'local.enabled',value:true}}}
  return {info,page,view:extensionView({ok:true,page},info)}
}

test('local form fields retain typed values, conditional layout and draft changes only on the same page', () => {
  const {view,info,page}=interactivePage()
  assert.equal(info.reason,'')
  assert.equal(info.changes,true)
  assert.deepEqual(view.lines.slice(0,5).map(l=>l.control.value),[false,'old',2,0,''])
  assert.equal(view.lines[7].command.kind,'set')
  let next=editExtension(view,info,'local.enabled',true)
  next=editExtension(next,info,'local.name','  New title  ')
  next=editExtension(next,info,'local.selection',3)
  assert.equal(page.state.local.enabled,false)
  assert.equal(next.lines.at(-1).value,'Visible')
  assert.deepEqual(next.lines[5].command.params,{settings:{enabled:true,limit:0,selection:3}})
  assert.equal(next.lines[6].command.params.name,'  New title  ')
  assert.equal(extensionView({ok:true,page:{...page,revision:6}},info,view.pageId,4,next.edits).lines[1].control.value,'  New title  ')
  assert.equal(extensionView({ok:true,page:{...page,pageId:'other'}},info).lines[1].control.value,'old')
  for(const path of ['remote.enabled','local','local.__proto__.polluted','local.bad.constructor','local.a.b.c.d.e.f.g.h']) {
    assert.throws(()=>editExtension(view,info,path,true),/INVALID_FIELD/)
  }
  assert.equal({}.polluted,undefined)
})

test('unsupported bindings, disabled controls and undeclared arguments do not become actionable', async () => {
  const {page,info}=interactivePage()
  page.body.children[0].bind='remote.invalid'
  page.body.children[5].disabled=true
  page.actions.filter.params.name={bind:'local.missing'}
  page.actions.enable.target='remote.enabled'
  const next=extensionView({ok:true,page},info)
  assert.equal(next.lines[0].control.disabled,true)
  assert.equal(next.lines[6].disabled,true)
  assert.equal(next.lines[6].command,undefined)
  assert.equal(next.skipped,2)
  await assert.rejects(recorder().extensionAction(info,next,5,'req',true),/UNAVAILABLE/)
  page.actions.save.params.settings={bind:'remote.constructor'}
  assert.equal(extensionView({ok:true,page},info).lines[5].command,undefined)
})

test('manifest method, write confirmation, revision and exact receipt identity are enforced', async () => {
  const {view,info}=interactivePage(), api=recorder()
  await assert.rejects(api.extensionAction(info,view,5,'r1',false),/UNAVAILABLE/)
  await assert.rejects(api.extensionAction({...info,id:'other:view'},view,5,'r1',true),/UNAVAILABLE/)
  const post=await api.extensionAction(info,view,5,'r1',true)
  assert.deepEqual(post.body,{extensionId:info.id,pageId:'page:1',requestId:'r1',method:'save',
    expectedRevision:4,params:{settings:{enabled:false,limit:0,selection:2}}})
  assert.equal((await api.extensionStatus(view,'r1')).path,'/remote/api/extensions/status?extensionId=test%3Afields&pageId=page%3A1&requestId=r1')
  assert.match((await api.extensionEvents(view)).path,/sinceRevision=4&wait=12000$/)
  const done={ok:true,extensionId:info.id,pageId:view.pageId,requestId:'r1',status:'completed',revision:5}
  for(const status of ['completed','processing','failed','rejected'])assert.equal(actionReceipt({...done,status},view,'r1'),status)
  for(const patch of [{pageId:'foreign'},{extensionId:'x:y'},{requestId:'r2'},{status:'unknown'},{revision:3},{ok:false}]){
    assert.throws(()=>actionReceipt({...done,...patch},view,'r1'),/RESPONSE/)
  }
})

test('the actual extension handler executes once when a response is lost and the same receipt is queried',async t=>{
  const {createRemoteExtensions}=await import('../packages/plugin/remote-extensions.mjs')
  const runtime=createRemoteExtensions({publishBridge:false,cacheSweepIntervalMs:0})
  t.after(()=>runtime.dispose())
  let writes=0
  runtime.register({extensionId:'demo:counter',name:'Counter',version:'1.0.0',protocols:[1],entries:['plugins'],required:['input.button'],
    permissions:['config.write'],methods:[{id:'save',effect:'write',permission:'config.write',params:{data:{type:'object',additionalProperties:true}}}]},{
    render(ctx){return {meta:{id:'counter',title:'Counter',entry:ctx.entry},state:{remote:{count:0},local:{n:0}},
      body:{type:'Button',text:'Save',onClick:{action:'save'}},actions:{save:{type:'call',method:'save',params:{data:{n:{bind:'local.n'}}}}}}},
    methods:{save(ctx,params){writes++;return {remote:{count:params.data.n},result:'done'}}}})
  const api=recorder(), identity={scope:'device:fixture77'}
  const [info]=extensionItems(await runtime.list(identity))
  const first=await runtime.render((await api.extensionPage(info)).body,identity)
  const view=editExtension(extensionView(first,info),info,'local.n',8)
  const {body}=await api.extensionAction(info,view,0,'test-request',true)
  await assert.rejects(runtime.action(body,{...identity,readOnly:true}),e=>e.status===403)
  await runtime.action(body,identity)
  const status=await runtime.status(Object.fromEntries(new URL((await api.extensionStatus(view,'test-request')).path,'http://127.0.0.1').searchParams),identity)
  assert.equal(actionReceipt(status.receipt,view,'test-request'),'completed')
  assert.equal(writes,1)
  const latest=await runtime.render((await api.extensionPage(info,view.pageId)).body,identity)
  assert.equal(latest.page.state.remote.count,8)
  assert.equal((await runtime.status({extensionId:info.id,pageId:view.pageId,requestId:'test-request'},{scope:'device:another'})).found,false)
})

test('floating preview stays in bounds, discloses only the selected app and resets on a new turn',()=>{
  const source=[read('services/ChatImageFormat'),read('services/WindowHistory')].join('\n').replace(/^import .+$/gm,'').replace(/\bexport /g,'')
  const {windowHistory,floatAxis}=Function(stripTypeScriptTypes(source)+';return {windowHistory,floatAxis}')()
  assert.equal(floatAxis(600,100,360,104),248)
  assert.equal(floatAxis(100,-500,360,104),8)
  assert.equal(floatAxis(90,50,320,320),0)
  const step=(seq,type,data)=>({event:{seq,type,data}})
  const history=[step(43,'turn/start',{}),step(44,'tool/call',{name:'cua_run_code',callId:'root',
    arguments:JSON.stringify({description:'Review results',code:'privateCode'})}),
    step(45,'tool/ptc-dispatch',{name:'cua',subCallId:'sub',rootCallId:'root',arguments:{method:'getApp'},
      content:[{type:'text',text:JSON.stringify({name:'Build',appHandle:'privateHandle',path:'privatePath'})}]}),step(46,'turn/end',{})]
  const info=windowHistory(history)
  assert.equal(info.app,'Build')
  assert.equal(info.description,'Review results')
  assert.equal(info.ended,true)
  assert.equal(info.turn,43)
  assert.doesNotMatch(JSON.stringify(info),/private/)
  assert.equal(windowHistory([...history,step(47,'turn/start',{})]).available,false)
  assert.match(read('components/WindowFloat'),/PanGesture[\s\S]*?onActionUpdate/)
  assert.match(panels,/scopeChanged\(\): void \{\s*this\.stop\(''\)/)
  assert.match(panels,/PinchGesture/)
})

test('charts bound their geometry and labels, reject remote URLs and only request page-scoped images', async () => {
  const {info,page}=interactivePage()
  page.state.remote={points:[-4,0,2,5],x:14}
  page.body.children=[
    {type:'BarChart',values:{bind:'remote.points'},unit:' GB',labels:['a','b','c','d']},
    {type:'LineChart',values:[0,0]},
    {type:'Canvas',width:200,height:80,draw:[{type:'circle',radius:6,x:{bind:'remote.x'},y:6,fill:'$success'}]},
    {type:'Image',resource:'cover.png',src:'https://example.invalid'},
    {type:'Image',resource:'../photo.png'}, {type:'Image',resource:'https://example.invalid/a'},
    {type:'LineChart',values:Array(65).fill(1)}, {type:'BarChart',values:[1e16]},
    {type:'Canvas',width:200,height:100,draw:[{type:'rect',x:0,y:0,width:300,height:10,fill:'url(file)'}]}]
  const view=extensionView({ok:true,page},info)
  assert.equal(view.lines.length,4)
  assert.equal(view.skipped,5)
  assert.deepEqual(view.lines[0].plot.labels,['a · -4 GB','b · 0 GB','c · 2 GB','d · 5 GB'])
  assert.equal(view.lines[0].plot.marks[2].b,0)
  assert.ok(view.lines[1].plot.marks.every(mark=>Number.isFinite(mark.y)))
  assert.equal(view.lines[2].plot.marks[0].x,14)
  assert.doesNotMatch(JSON.stringify(view.lines),/example.invalid/)
  const route='/remote/api/extensions/resource?extensionId=test%3Afields&pageId=page%3A1&resourceId=cover.png'
  const api=recorder()
  let type='image/png',bytes=30
  api.exchange=async (url,config)=>{
    assert.equal(url,route)
    assert.equal(config.maxLimit,262144)
    return {result:new ArrayBuffer(bytes),header:{'Content-Type':type}}
  }
  await assert.rejects(api.extensionImage(view,0),/SCOPE/)
  assert.equal((await api.extensionImage(view,3)).data.length,30)
  type='image/svg+xml'
  await assert.rejects(api.extensionImage(view,3),/RESPONSE/)
  type='image/webp';bytes=262145
  await assert.rejects(api.extensionImage(view,3),/RESPONSE/)
})

test('preview zoom clamps panning, expiry invalidates in-flight decode and replacement releases old pixels', () => {
  const src=panels.slice(panels.indexOf('  private scopeChanged()'),panels.indexOf('  private async history('))
  const Preview=Function(stripTypeScriptTypes('class Preview {\n'+src+'\n}')+';return Preview')()
  let releases=0
  const p=Object.assign(new Preview(),{mounted:true,epoch:4,dx:0,dy:0,previewWidth:300,frameHeight:200,
    isCurrent:()=>true,frame:{release:async()=>{releases++}}})
  p.setZoom(10);p.move(-1000,1000)
  assert.deepEqual([p.zoom,p.dx,p.dy],[5,-600,400])
  p.setZoom(0)
  assert.deepEqual([p.zoom,p.dx,p.dy],[1,0,0])
  p.selectedShot='old'; p.shots=[{attachmentId:'new'}]
  p.shotsChanged()
  assert.equal(releases,1)
  assert.equal(p.valid(4),false)
  assert.equal(p.selectedShot,'')
})

function performanceFixture() {
  const manifest = {extensionId:'example.monitor:panel', source:'builtin', available:true, entries:['plugins'],
    required:[], protocols:[1], methods:[{id:'sample',effect:'read',permission:'monitor.read',params:{}}]}
  const [info] = extensionItems({ok:true,protocol:'dsh-remote-extensions',versions:[1],extensions:[manifest]})
  const reply = {ok:true,page:{extensionId:info.id,schema:'remote-ui',version:1,pageId:'demo',revision:1,meta:{entry:'plugins'},
    body:{type:'Button',text:'Refresh',onClick:{action:'refresh'}},actions:{refresh:{type:'call',method:'sample',params:{}}},
    state:{remote:{cpu:25,memory:45}}}}
  return {info,view:extensionView(reply, info)}
}

test('Harmony host monitor only schedules explicitly permitted builtin reads with valid metrics', () => {
  const {info,view} = performanceFixture()
  assert.equal(monitorButton(info,view),0)
  for (const patch of [{builtin:false},{id:'test:lookalike'},{reason:'denied'},{reads:[]},
    {methods:[{id:'sample',effect:'read',permission:'bad'}]}, {methods:[{id:'sample',effect:'write',permission:'monitor.read'}]}]) {
    assert.deepEqual(monitorHistory([],{...info,...patch},view),[])
  }
  for (const edit of [
    v=>v.source.actions.refresh.params={id:1},v=>v.source.actions.refresh.method='else',
    v=>v.lines[0].disabled=true,v=>v.lines[0].command.kind='write',v=>v.lines[0].command.params={n:1},
    v=>v.source.state.remote.cpu=Infinity,v=>v.source.state.remote.cpu='10',v=>v.source.state.remote.memory=-1,
    v=>v.source.state.remote.memory=100.01]) {
    const changed = structuredClone(view)
    edit(changed)
    assert.deepEqual(monitorHistory([],info,changed),[])
  }
})

test('Harmony performance charts keep one minute by revision, split interruptions and isolate pages', () => {
  const {info,view} = performanceFixture()
  let rows = monitorHistory([],info,view,100)
  rows=monitorHistory(rows,info,view,1100)
  assert.equal(rows.length,1)
  view.source.state.remote.cpu=75
  view.source.state.remote.memory=0
  rows=monitorHistory(rows,info,{...view,revision:2},3100)
  rows=monitorHistory(rows,info,{...view,revision:3},15100)
  const cpu=monitorTrend(rows,false)
  assert.deepEqual([cpu.average,cpu.peak,cpu.value],[58,75,75])
  const ram=monitorTrend(rows,true)
  assert.deepEqual([ram.average,ram.peak,ram.value],[15,45,0])
  assert.deepEqual(cpu.plot.marks.map(m=>m.kind),['line','circle','circle'])
  assert.deepEqual(monitorHistory(rows,info,{...view,revision:4},63100).map(x=>x.revision),[2,3,4])
  assert.equal(monitorHistory(rows,info,{...view,pageId:'other'},16100).length,1)
  for(let revision=4;revision<200;revision++) rows=monitorHistory(rows,info,{...view,revision},16000+revision)
  assert.equal(rows.length,120)
})

test('Harmony monitor has one foreground timer, pauses and ignores old page callbacks', () => {
  const code = page.slice(page.indexOf('  private scheduleWatch('),page.indexOf('  private async watchPage('))
  const tasks = new Map()
  let id=0, calls=0
  const Panel = Function('monitorButton','setTimeout','clearTimeout',
    stripTypeScriptTypes('class Panel {\n'+code+'\n}')+';return Panel')(monitorButton,
      (f,ms)=>{assert.equal(ms,3000);tasks.set(++id,f);return id},k=>tasks.delete(k))
  const {info,view} = performanceFixture()
  const panel = Object.assign(new Panel(),{generation:1,valid:n=>n===panel.generation,extension:info,
    busy:false,locked:()=>panel.busy,snapshot:view,samples:monitorHistory([],info,view),paused:false,
    stopWatch:()=>tasks.delete(panel.watchTimer),readExtension:(ext,index)=>{assert.equal(index,0);calls++}})
  panel.scheduleWatch()
  panel.scheduleWatch()
  assert.equal(tasks.size,1)
  tasks.get(id)()
  assert.equal(calls,1)
  const late=tasks.get(id)
  panel.paused=true
  panel.scheduleWatch()
  assert.equal(tasks.size,0)
  late()
  panel.paused=false
  panel.busy=true
  panel.scheduleWatch()
  assert.equal(tasks.size,0)
  panel.busy=false
  panel.scheduleWatch()
  panel.generation++
  tasks.get(id)()
  assert.equal(calls,1)
  assert.match(index,/onPageHide\(\): void \{\s*this.hostToolsView = undefined/)
})
