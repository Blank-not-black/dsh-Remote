'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const ets = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => readFileSync(join(ets, name), 'utf8')
const page = read('pages/Index.ets')
const loadService = name =>
  import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(read('services/' + name + '.ets'))))
// 与 harmonyos-chat-files.test.js 同法：把 toMessage 及其类型擦除后的依赖拼成一个模块。
const projection = page.slice(page.indexOf('function toMessage('), page.indexOf('function sessionTitle('))
const loadProjection = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes([
  read('services/ChatImageFormat.ets'), read('services/ChatFileFormat.ets'), read('services/ToolBlocks.ets'), read('services/ReasoningTranslation.ets'),
  'export ' + projection,
].join('\n'))))

// 真实 DSH 0.2 历史的事件形状（本机会话实测）：assistant 消息内嵌 tool-call 块，
// tool/result 事件用 data.message.source.callId 关联，输出在 content 的 text 块里。
const content = [
  { type: 'text', text: '先收集状态。' },
  { type: 'tool-call', id: 'call_a', name: 'pwsh', arguments: '{"command":"git status","description":"status"}' },
  { type: 'tool-call', id: 'call_b', name: 'read_file', arguments: { path: 'a.ets' } },
]
const callEvent = (seq, callId, name, args) => ({ type: 'tool/call', seq, data: { turn: 1, step: 1, callId, name, arguments: args } })
const resultEvent = (seq, callId, text, extra = {}) => ({ type: 'tool/result', seq, data: { turn: 1, step: 1,
  message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, content: [{ type: 'text', text }] },
  ...extra } })
const assistantEvent = (seq, blocks, usage) => ({ seq, type: 'assistant/message', time: 1796809941742,
  data: { turn: 1, step: 1, usage, message: { role: 'assistant', content: blocks } } })

test('HarmonyOS reads tool-call blocks from assistant content in order', async () => {
  const { parseToolContent } = await loadService('ToolBlocks')
  const parsed = parseToolContent(content)
  assert.deepEqual(parsed.calls.map(block => block.callId), ['call_a', 'call_b'])
  assert.deepEqual(parsed.calls.map(block => block.name), ['pwsh', 'read_file'])
  assert.deepEqual(parsed.calls.map(block => block.index), [0, 1])
  // 字符串参数是 JSON：展开成两空格缩进，便于在折叠正文里阅读。
  assert.match(parsed.calls[0].args, /^\{\n {2}"command": "git status",\n {2}"description": "status"\n\}$/)
  assert.match(parsed.calls[1].args, /"path": "a\.ets"/)
  assert.deepEqual(parsed.results, [])
  assert.deepEqual(parseToolContent(undefined), { calls: [], results: [] })
})

test('HarmonyOS pairs tool/result output by callId and separates failures', async () => {
  const { ToolResults } = await loadService('ToolBlocks')
  const results = new ToolResults()
  assert.equal(results.add(resultEvent(21, 'call_a', 'first\nsecond\nthird')), true)
  assert.equal(results.add(resultEvent(22, 'call_b', 'boom', { ok: false })), true)
  assert.deepEqual(results.result('call_a').output, 'first\nsecond\nthird')
  assert.equal(results.result('call_a').failed, false)
  assert.equal(results.result('call_b').failed, true)
  // 顶层的 data.callId 也认；没有调用身份的结果丢弃。
  assert.equal(results.add({ type: 'tool/result', seq: 23, data: { callId: 'call_c', result: 'plain text' } }), true)
  assert.equal(results.result('call_c').output, 'plain text')
  assert.equal(results.add({ type: 'tool/result', seq: 24, data: { result: 'no identity' } }), false)
  assert.equal(results.add(callEvent(25, 'call_a', 'pwsh', '{}')), false)
  // error: null 是成功结果的常见写法，不能当成失败。
  assert.equal(results.add(resultEvent(26, 'call_d', 'ok', { error: null })), true)
  assert.equal(results.result('call_d').failed, false)
  // 旧结果不能覆盖新结果，但更高序号可以。
  assert.equal(results.add(resultEvent(20, 'call_a', 'stale')), false)
  assert.equal(results.result('call_a').output, 'first\nsecond\nthird')
  assert.deepEqual(results.signature('call_a'), '21')
  assert.deepEqual(results.signature('missing'), '-')
})

test('HarmonyOS merges calls and results into one folded row view', async () => {
  const { ToolResults, parseToolContent, toolStamp, toolViews, toolStatusText } = await loadService('ToolBlocks')
  const results = new ToolResults()
  assert.equal(toolStamp(parseToolContent(content).calls, results), '-.-')
  results.add(resultEvent(21, 'call_a', 'line 1\nline 2'))
  results.add(resultEvent(22, 'call_b', 'failed', { error: { message: 'denied' } }))
  assert.equal(toolStamp(parseToolContent(content).calls, results), '21.22')
  const views = toolViews(parseToolContent(content).calls, results)
  assert.deepEqual(views.map(view => view.callId), ['call_a', 'call_b'])
  assert.deepEqual(views.map(view => view.status), ['done', 'failed'])
  assert.deepEqual(views.map(view => view.lines), [2, 1])
  assert.deepEqual(views.map(view => view.resultSeq), [21, 22])
  assert.deepEqual(views.map(view => view.input.length > 0), [true, true])
  assert.equal(toolStatusText(views[0]), '2 行')
  assert.equal(toolStatusText(views[1]), '失败')
  // 结果还没到时保持中性状态，不冒充「运行中」。
  const pending = toolViews(parseToolContent(content).calls, new ToolResults())
  assert.deepEqual(pending.map(view => view.status), ['unknown', 'unknown'])
  assert.equal(toolStatusText(pending[0]), '未返回')
  assert.equal(toolStatusText({ status: 'done', lines: 0 }), '完成')
})

test('HarmonyOS caps oversized tool text without breaking the line count', async () => {
  const { TOOL_VIEW_TEXT_LIMIT, prettyToolText, readToolResultBlock } = await loadService('ToolBlocks')
  const long = 'x'.repeat(TOOL_VIEW_TEXT_LIMIT + 10)
  const block = readToolResultBlock({ type: 'tool-result', id: 'call_long', content: [{ type: 'text', text: long }] })
  assert.ok(block.output.length <= TOOL_VIEW_TEXT_LIMIT + 40)
  assert.ok(block.output.endsWith('（内容较长，已截断）'))
  assert.equal(prettyToolText('plain text'), 'plain text')
  assert.deepEqual(JSON.parse(prettyToolText({ a: 1 })), { a: 1 })
})

test('HarmonyOS projects tool-only assistant messages and keeps block order', async () => {
  const { ToolResults } = await loadService('ToolBlocks')
  const { toMessage } = await loadProjection()
  const results = new ToolResults()
  results.add(resultEvent(21, 'call_a', 'a1\na2'))
  const message = toMessage(assistantEvent(17, content, { totalTokens: 48363 }), results)
  assert.equal(message.text, '先收集状态。')
  assert.deepEqual(message.toolCalls.map(block => block.callId), ['call_a', 'call_b'])
  assert.deepEqual(message.tools.map(view => view.status), ['done', 'unknown'])
  assert.equal(message.tools[0].output, 'a1\na2')
  assert.equal(message.usage.totalTokens, 48363)
  assert.equal(message.time, 1796809941742)
  // 只有工具调用、没有正文的助手消息以前会被丢弃，现在保留给折叠行。
  const toolOnly = toMessage(assistantEvent(28, [{ type: 'reasoning', text: '想一下' },
    { type: 'tool-call', id: 'call_c', name: 'pwsh', arguments: '{}' }]), results)
  assert.equal(toolOnly.text, '')
  assert.equal(toolOnly.toolCalls.length, 1)
  // 只有思考的消息有独立折叠行，仍不把思考当正文或工具调用。
  assert.equal(toolOnly.reasoning, '想一下')
  const thought = toMessage(assistantEvent(30, [{ type: 'reasoning', text: '只有思考' }]), results)
  assert.equal(thought.reasoning, '只有思考')
  assert.equal(thought.text, '')
  assert.deepEqual(thought.toolCalls, [])
  const user = toMessage({ seq: 3, type: 'user/message', data: { message: { content } } })
  assert.deepEqual(user.tools, [])
  assert.equal(user.toolCalls.length, 0)
})

test('HarmonyOS per-message meta only formats host-reported time and usage', async () => {
  const { messageClock, messageUsageLabel } = await loadService('MessageMeta')
  const stamp = Date.UTC(2026, 11, 3, 0, 5, 0)
  const pad = part => part < 10 ? '0' + part : String(part)
  const clockOf = ms => {
    const date = new Date(ms)
    return pad(date.getHours()) + ':' + pad(date.getMinutes())
  }
  assert.equal(messageClock(stamp), clockOf(stamp))
  assert.equal(messageClock(new Date(stamp).toISOString()), clockOf(stamp))
  const iso = '2026-12-03T08:00:00+08:00'
  assert.equal(messageClock(iso), clockOf(Date.parse(iso)))
  // 没有时间/解析不了就不显示，绝不补造。
  assert.equal(messageClock(undefined), '')
  assert.equal(messageClock('yesterday'), '')
  assert.equal(messageClock(0), '')
  assert.equal(messageUsageLabel({ totalTokens: 48363 }), '~48.4k tok')
  assert.equal(messageUsageLabel({ inputTokens: 100, outputTokens: 23, cacheReadTokens: 400, cacheWriteTokens: 7 }), '~530 tok')
  assert.equal(messageUsageLabel({ totalTokens: 0 }), '~0 tok')
  assert.equal(messageUsageLabel({ inputTokens: 3 }), '')
  assert.equal(messageUsageLabel(undefined), '')
})

test('HarmonyOS tool row is a collapsed summary with a bounded, scrollable detail', () => {
  const source = read('components/ToolCallRow.ets')
  // 稳定 uitest id：tool_row_<消息 seq>_<块序号> 与 tool_row_body_...。
  assert.match(source, /\.id\('tool_row_' \+ this\.viewKey\)/)
  assert.match(source, /\.id\('tool_row_body_' \+ this\.viewKey\)/)
  // 默认折叠，点击才展开；本地镜像 + 回调与 TurnResultBar 同一套路。
  assert.match(source, /@State private open: boolean = false;/)
  assert.match(source, /@Prop @Watch\('syncExpanded'\) expanded: boolean = false;/)
  assert.match(source, /private toggle\(\): void \{\s*this\.open = !this\.open;\s*this\.onToggle\(\);/)
  assert.match(source, /this\.open = this\.expanded;/)
  // 摘要一行：› / ✦、工具名 13/600 ink、右侧 11sp 状态；与「思考过程」同用 codeBg + radius 10。
  assert.match(source, /this\.open \? '⌄' : '›'/)
  assert.match(source, /Text\('✦'\)/)
  assert.match(source, /\.fontSize\(13\)\.fontWeight\(600\)/)
  assert.match(source, /\.backgroundColor\(palette\(this\.paletteId\)\.codeBg\)/)
  assert.match(source, /\.height\(40\)/)
  // 展开正文：bg2 + 1px line + radius 10、12sp 等宽、最高 260 内部滚动。
  assert.match(source, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.match(source, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(source, /\.borderRadius\(10\)/)
  assert.match(source, /\.fontSize\(12\)\.fontFamily\('monospace'\)/)
  assert.match(source, /constraintSize\(\{ maxHeight: 260 \}\)/)
  assert.match(source, /scrollBar\(BarState\.Auto\)/)
  // 1px 描边+圆角只在容器上，没有把 Button 同时设 border 与 borderRadius（docs/harmonyos-ui-parity.md §4.5）。
  assert.doesNotMatch(source, /Button[\s\S]{0,200}?\.border\(/)
})

test('HarmonyOS per-message meta bar mirrors the turn result bar and copies one message', () => {
  const source = read('components/MessageMetaBar.ets')
  assert.match(source, /import \{ messageClock, messageUsageLabel \} from '\.\.\/services\/MessageMeta'/)
  assert.match(source, /copyDeviceText\(this\.text\)/)
  assert.match(source, /setTimeout\(\(\) => this\.feedback = '', 1500\)/)
  // 稳定 id：copy_message_<消息 seq>，反馈/用量/时间各带一个可断言 id。
  assert.match(source, /\.id\('copy_message_' \+ this\.viewKey\)/)
  assert.match(source, /\.id\('message_copied_' \+ this\.viewKey\)/)
  assert.match(source, /\.id\('message_usage_' \+ this\.viewKey\)/)
  assert.match(source, /\.id\('message_time_' \+ this\.viewKey\)/)
  // 紧凑 icon-only 按钮：28 高、透明底、无边框、accentText 图标、11sp 小字。
  assert.match(source, /\.width\(28\)\.height\(28\)/)
  assert.match(source, /\.backgroundColor\(Color\.Transparent\)/)
  assert.match(source, /\.fontColor\(\[palette\(this\.paletteId\)\.accentText\]\)/)
  assert.match(source, /\.fontSize\(11\)\.fontColor\(palette\(this\.paletteId\)\.muted\)/)
  assert.match(source, /\.fontSize\(11\)\.fontColor\(palette\(this\.paletteId\)\.textDisabled\)/)
  assert.doesNotMatch(source, /\.border\(/)
  assert.doesNotMatch(source, /backgroundColor\(palette\(this\.paletteId\)\.surface\)/)
})

test('Index.ets projects history tool rows and keeps streaming reasoning untouched', () => {
  assert.match(page, /import \{ MessageMetaBar \} from '\.\.\/components\/MessageMetaBar';/)
  assert.match(page, /import \{ ToolCallRow \} from '\.\.\/components\/ToolCallRow';/)
  // 数据来源：assistant/message.content（toMessage）+ tool/result 事件（applyHistory 预扫描）。
  assert.match(page, /toMessage\(event, this\.toolResults\)/)
  assert.match(page, /if \(event\?\.type === 'tool\/result'\) this\.toolResults\.add\(event\);/)
  assert.match(page, /toolViews\(message\.toolCalls, this\.toolResults\)/)
  assert.match(page, /parseToolContent\(blocks\)/)
  // 渲染：工具行只出现在助手卡片里，meta 也在同一张卡片内（内容 Column 末尾）。
  assert.match(page, /if \(this\.chatPrefs\.showTools && !message\.user && message\.tools\.length > 0\) \{/)
  assert.match(page, /ToolCallRow\(\{ tool: tool, viewKey: message\.seq \+ '_' \+ index,/)
  const chat = page.slice(page.indexOf('private chatMessage('), page.indexOf('private failureCard('))
  const cardStart = chat.indexOf('Column({ space: 6 }) {')
  const cardEnd = chat.indexOf(".width(message.user ? 'auto' : '100%')")
  const metaAt = chat.indexOf('MessageMetaBar({')
  assert.ok(cardStart >= 0 && cardEnd > cardStart && metaAt > cardStart && metaAt < cardEnd,
    'MessageMetaBar must live inside the assistant card content Column')
  assert.match(chat, /if \(!message\.user\) \{\s*MessageMetaBar\(\{ viewKey: String\(message\.seq\)/)
  // 不再有卡片外那层 width('100%') 的 meta 包装：meta 直接在卡片内容里。
  assert.doesNotMatch(chat, /Column\(\) \{\s*MessageMetaBar/)
  // 布局：确定宽度只在最外层 Column 给一次——助手 96%、用户 auto；卡片 100%，
  // 卡内 meta 也取 100%（卡内容宽），不再出现卡片/meta 各自按不同基准解析而溢出卡片。
  assert.match(page, /\.width\(message\.user \? 'auto' : '96%'\)/)
  assert.match(page, /\.width\(message\.user \? 'auto' : '100%'\)/)
  assert.match(page, /\.constraintSize\(\{ maxWidth: message\.user \? '90%' : '100%' \}\)/)
  assert.equal((page.match(/\.width\(message\.user \? 'auto' : '96%'\)/g) || []).length, 1,
    'assistant definite width must be set once, on the outer Column')
  assert.equal((page.match(/\.width\(message\.user \? 'auto' : '100%'\)/g) || []).length, 1,
    'the assistant card must fill the outer Column')
  assert.equal((page.match(/\.width\('96%'\)/g) || []).length, 0,
    'no card/meta width may use its own 96% base')
  assert.equal((page.match(/\.constraintSize\(\{ maxWidth: '96%' \}\)/g) || []).length, 1,
    'only the outer Column keeps a maxWidth constraint')
  // 展开状态：string[]，键 = 消息 seq + 块序号；切换会话清空，避免串会话。
  assert.match(page, /@State private toolRowsOpen: string\[\] = \[\];/)
  assert.match(page, /private toolRowKey\(seq: number, index: number\): string \{\s*return seq \+ ':' \+ index;/)
  assert.match(page, /this\.toolRowsOpen\.includes\(key\) \? this\.toolRowsOpen\.filter\(item => item !== key\) :/)
  assert.match(page, /this\.toolResults\.clear\(\);\s*this\.toolRowsOpen = \[\];/)
  // 工具结果签名进入行内容签名（stamp）：结果晚到只发该行的 CHANGE，键保持稳定。
  assert.match(page, /private messageRowStamp\(message: Message\): string \{/)
  assert.match(page, /const tool = this\.toolSignature\(message\) \+ '\|tools:' \+ this\.chatPrefs\.showTools \+ '\|reasoning:' \+ message\.reasoning\.length;/)
  assert.match(page, /private toolSignature\(message: Message\): string \{/)
  // 分支/复制回轮语义不因工具行改变；流式思考仍走原实时展示。
  assert.match(page, /visibleAssistant: event\.type === 'assistant\/message' && visibleAssistantMessage\(message\)/)
  assert.match(page, /function visibleAssistantMessage\(message\?: Message\): boolean \{/)
  // 「查看改动」的落点不因新增工具消息行而漂移。
  assert.match(page, /visibleAssistantMessage\(message\) && message\.turn !== undefined/)
  assert.match(page, /if \(this\.liveReasoning\) \{/)
  assert.match(page, /this\.reasoningExpanded = !this\.reasoningExpanded;/)
})
