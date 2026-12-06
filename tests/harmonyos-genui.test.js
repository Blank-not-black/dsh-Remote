'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '..')
const ets = join(root, 'harmonyos-next/entry/src/main/ets')
const read = file => readFileSync(join(root, file), 'utf8')
const source = readFileSync(join(ets, 'services/GenUi.ets'), 'utf8')
const component = readFileSync(join(ets, 'components/GenUiView.ets'), 'utf8')
const markdownService = readFileSync(join(ets, 'services/Markdown.ets'), 'utf8')
const load = async () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
const loadMarkdown = async () =>
  import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(markdownService)))

test('HarmonyOS GenUI recognises the three dsh-ui fence languages and nothing else', async () => {
  const { isGenUiLanguage } = await load()
  for (const language of ['dsh-ui', 'json dsh-ui', 'dsh-ui json', ' DSH-UI ', 'Json DSH-UI']) {
    assert.equal(isGenUiLanguage(language), true, language)
  }
  for (const language of ['', 'dshui', 'dsh-ui2', 'html', 'htm', 'json', 'dsh-ui json extra', 'dsh-ui-json']) {
    assert.equal(isGenUiLanguage(language), false, language)
  }
})

test('HarmonyOS GenUI renders the safe subset as plain typed nodes', async () => {
  const { parseGenUi } = await load()
  const document = parseGenUi(JSON.stringify({
    title: 'Remote 状态',
    items: [
      {
        type: 'grid', cols: 2, items: [
          { type: 'stat', label: '本周完成', value: 128, delta: '+12%' },
          { type: 'progress', label: '完成率', value: 75, target: 90 },
        ],
      },
      {
        type: 'card', title: '说明', items: [
          { type: 'text', content: '<b>只读</b>' },
          { type: 'list', items: ['一', { title: '二', desc: '说明', time: '09:00' }] },
        ],
      },
      { type: 'keyvalue', pairs: [{ key: '渠道', value: '网关' }] },
      { type: 'badge', label: '在线' },
      { type: 'callout', title: '提示', content: '不执行脚本' },
      { type: 'divider' },
    ],
  }))
  assert.equal(document.ok, true)
  assert.equal(document.title, 'Remote 状态')
  assert.deepEqual(document.nodes.map(node => node.kind), ['grid', 'card', 'keyvalue', 'badge', 'callout', 'divider'])
  const grid = document.nodes[0]
  assert.equal(grid.columns, 2)
  assert.deepEqual(grid.items.map(node => node.kind), ['stat', 'progress'])
  assert.equal(grid.items[0].value, '128')
  assert.equal(grid.items[0].delta, '+12%')
  assert.equal(grid.items[1].percent, 75)
  assert.equal(grid.items[1].hasTarget, true)
  assert.equal(grid.items[1].target, 90)
  const card = document.nodes[1]
  assert.equal(card.title, '说明')
  assert.equal(card.items[0].text, '<b>只读</b>')
  assert.deepEqual(card.items[1].items.map(item => [item.label, item.text, item.subtitle]),
    [['', '一', ''], ['二', '说明', '09:00']])
  assert.deepEqual(document.nodes[2].pairs, [{ key: '渠道', value: '网关' }])
})

test('HarmonyOS GenUI honours Web aliases and clamps grid columns', async () => {
  const { parseGenUi } = await load()
  const document = parseGenUi(JSON.stringify({
    type: 'grid', columns: 9, items: [
      { type: 'card', label: '别名标题', body: [{ type: 'text', text: 'body 文本' }] },
      { type: 'text', text: 'text 别名', content: 'content 优先' },
    ],
  }))
  assert.equal(document.ok, true)
  assert.equal(document.nodes[0].columns, 4)
  assert.equal(document.nodes[0].items[0].title, '别名标题')
  assert.equal(document.nodes[0].items[0].items[0].text, 'body 文本')
  assert.equal(document.nodes[0].items[1].text, 'content 优先')
  const clamped = parseGenUi(JSON.stringify({ type: 'grid', cols: 0, items: [{ type: 'text', content: 'x' }] }))
  assert.equal(clamped.nodes[0].columns, 1)
  const fallback = parseGenUi(JSON.stringify({ type: 'grid', items: [{ type: 'text', content: 'x' }] }))
  assert.equal(fallback.nodes[0].columns, 2)
  const nullAliases = parseGenUi(JSON.stringify({
    type: 'card', title: null, label: '空标题时用标签', body: [{ type: 'text', text: '正文' }],
  }))
  assert.equal(nullAliases.nodes[0].title, '空标题时用标签')
  const nullSteps = parseGenUi(JSON.stringify({ type: 'list', items: null, steps: ['步骤一'] }))
  assert.equal(nullSteps.nodes[0].items[0].text, '步骤一')
})

test('HarmonyOS GenUI falls back to the original source when parsing or budgets fail', async () => {
  const { parseGenUi, GENUI_LIMIT } = await load()
  const cases = [
    ['', '没有规格内容'],
    ['   ', '没有规格内容'],
    ['not json', 'JSON 解析失败'],
    ['{"items":[', 'JSON 解析失败'],
    ['```dsh-ui', 'JSON 解析失败'],
    ['"text"', '规格不是对象'],
    ['123', '规格不是对象'],
    ['{"items":[]}', '没有可预览的组件'],
    ['{}', '没有可预览的组件'],
  ]
  for (const [input, reason] of cases) {
    const document = parseGenUi(input)
    assert.equal(document.ok, false, input)
    assert.equal(document.reason, reason, input)
    assert.equal(document.source, input)
    assert.deepEqual(document.nodes, [])
  }
  const oversized = parseGenUi(JSON.stringify({ type: 'text', content: 'x'.repeat(GENUI_LIMIT) }))
  assert.equal(oversized.ok, false)
  assert.match(oversized.reason, /预览上限/)
  assert.ok(oversized.source.length > GENUI_LIMIT)
})

test('HarmonyOS GenUI marks unsupported components, conditional nodes and transforms while keeping siblings', async () => {
  const { parseGenUi } = await load()
  const document = parseGenUi(JSON.stringify({
    items: [
      { type: 'chart', kind: 'bars', data: [{ label: 'A', value: 1 }] },
      { type: 'text', content: '仍显示' },
      { type: 'button', label: '执行', action: 'run' },
      { type: 'card', when: { field: 'x' }, items: [{ type: 'text', content: '隐藏分支' }] },
      { type: 'table', columns: ['A'], rows: [['1']], filter: 'x' },
      { type: 'progress', value: 'abc' },
      { type: 'tabs', tabs: [{ label: 'A', items: [{ type: 'text', content: 'a' }] }] },
      { type: 'compare', before: { src: '/api/session/1/image' }, after: { src: '/api/session/2/image' } },
      { type: 'diff', diffs: [{ path: 'a.txt', oldText: 'a', newText: 'b' }] },
    ],
  }))
  assert.equal(document.ok, true)
  assert.deepEqual(document.nodes.map(node => node.kind),
    ['unsupported', 'text', 'unsupported', 'unsupported', 'unsupported', 'unsupported',
      'unsupported', 'unsupported', 'unsupported'])
  assert.equal(document.nodes[0].reason, 'chart')
  assert.match(document.nodes[0].text, /"type":"chart"/)
  assert.match(document.nodes[0].text, /"value":1/)
  assert.equal(document.nodes[2].reason, 'button')
  assert.match(document.nodes[3].reason, /conditional visibility/)
  assert.match(document.nodes[4].reason, /数据转换/)
  assert.equal(document.nodes[5].reason, 'progress value')
  assert.equal(document.nodes[6].reason, 'tabs')
  assert.equal(document.nodes[7].reason, 'compare')
  assert.match(document.nodes[7].text, /\/api\/session\/1\/image/)
  assert.equal(document.nodes[8].reason, 'diff')
  assert.equal(document.nodes[1].text, '仍显示')
})

test('HarmonyOS GenUI budgets nodes, depth, lists and long text instead of rendering unbounded data', async () => {
  const { parseGenUi, GENUI_MAX_LIST, GENUI_MAX_PAIRS, GENUI_MAX_TEXT } = await load()
  const tooMany = parseGenUi(JSON.stringify({
    items: Array.from({ length: 241 }, () => ({ type: 'text', content: 'x' })),
  }))
  assert.equal(tooMany.ok, false)
  assert.match(tooMany.reason, /上限/)
  let nested = { type: 'text', content: 'leaf' }
  for (let index = 0; index < 14; index++) nested = { type: 'col', items: [nested] }
  const tooDeep = parseGenUi(JSON.stringify(nested))
  assert.equal(tooDeep.ok, false)
  assert.match(tooDeep.reason, /上限/)
  const list = parseGenUi(JSON.stringify({ type: 'list', items: Array.from({ length: 150 }, (_, i) => 'item' + i) }))
  assert.equal(list.nodes[0].items.length, GENUI_MAX_LIST)
  const pairs = parseGenUi(JSON.stringify({
    type: 'keyvalue', pairs: Array.from({ length: 80 }, (_, i) => ({ key: 'k' + i, value: 'v' + i })),
  }))
  assert.equal(pairs.nodes[0].pairs.length, GENUI_MAX_PAIRS)
  const long = parseGenUi(JSON.stringify({ type: 'text', content: 'x'.repeat(5000) }))
  assert.equal(long.nodes[0].text.length, GENUI_MAX_TEXT + 1)
  assert.ok(long.nodes[0].text.endsWith('…'))
})

test('HarmonyOS GenUI keeps hostile model strings as inert text and never normalises them into markup', async () => {
  const { parseGenUi } = await load()
  const injected = '"><img src=x onerror=alert(1)>'
  const document = parseGenUi(JSON.stringify({
    title: injected,
    items: [
      { type: 'text', content: '<script>alert(1)</script>' },
      { type: 'stat', label: injected, value: 1 },
      { type: 'image', src: 'https://untrusted.test/a.png' },
      { type: 'image', src: 'javascript:alert(1)' },
    ],
  }))
  assert.equal(document.ok, true)
  assert.equal(document.title, injected)
  assert.equal(document.nodes[0].text, '<script>alert(1)</script>')
  assert.equal(document.nodes[1].label, injected)
  assert.equal(document.nodes[1].value, '1')
  assert.equal(document.nodes[2].kind, 'unsupported')
  assert.match(document.nodes[2].text, /untrusted\.test/)
  assert.equal(document.nodes[3].kind, 'unsupported')
  for (const banned of ['eval(', 'new Function', 'fetch(', 'XMLHttpRequest', 'http.createHttp',
    'Web({', '@ohos.web', 'WebviewController']) {
    assert.equal(source.includes(banned), false, banned)
    assert.equal(component.includes(banned), false, banned)
  }
  for (const domAccess of [/\bwindow\./, /\bdocument\.(?:getElementById|querySelector|createElement|body)\b/]) {
    assert.doesNotMatch(component, domAccess)
    assert.doesNotMatch(source, domAccess)
  }
})

test('HarmonyOS GenUI component stays on system ArkUI and adds no third-party dependency', () => {
  const imports = [...component.matchAll(/^import .* from '([^']+)'/gm)].map(match => match[1])
  // 皮肤/配色改造后 GenUiView 通过本工程 Appearance 服务取色；仍是本地模块，不是第三方依赖。
  assert.deepEqual(imports.sort(), ['../services/Appearance', '../services/Clipboard', '../services/GenUi'])
  for (const file of ['harmonyos-next/oh-package.json5', 'harmonyos-next/entry/oh-package.json5']) {
    assert.deepEqual(JSON.parse(read(file)).dependencies, {}, file)
  }
  const markdown = read('harmonyos-next/entry/src/main/ets/components/MarkdownView.ets')
  assert.match(markdown, /@Prop genUiPreview: boolean = true;/)
})

test('HarmonyOS GenUI is the default renderer for closed dsh-ui fences and keeps a per-block source toggle', () => {
  const markdown = read('harmonyos-next/entry/src/main/ets/components/MarkdownView.ets')
  // 默认渲染器：富内容开启时，已闭合的三种 dsh-ui 围栏走 GenUiView，其余围栏仍走 MarkdownCode。
  assert.match(markdown,
    /private showsGenUi\(item: MarkdownBlock\): boolean \{\s*\r?\n\s*return this\.richContent && this\.genUiPreview && item\.closed === true &&\s*\r?\n\s*isGenUiFence\(item\.language \?\? '', item\.info \?\? ''\);/)
  assert.match(markdown, /if \(this\.showsGenUi\(item\)\) \{\s*\r?\n\s*GenUiView\(/)
  // 只看 language 会漏掉首词为 json 的 `json dsh-ui`；门控必须看完整 info。
  assert.doesNotMatch(markdown, /isGenUiLanguage\(item\.language/)
  // 与 Web richContent 一致：流式输出不是额外门控，已闭合围栏在流式期间也渲染。
  assert.doesNotMatch(markdown, /showsGenUi\(item: MarkdownBlock\): boolean \{\s*\r?\n\s*return [^;]*this\.streaming/)
  // 剪贴板与渲染分开：流式期间预览照常渲染，但复制按钮仍随 streaming 关闭。
  assert.match(markdown, /copyEnabled: !this\.streaming/)
  // 预览器保留「源码/预览」切换与「复制原文」，重新解析时重置为预览。
  assert.match(component, /Button\(this\.showSource \? '预览' : '源码'\)/)
  assert.match(component, /this\.showSource = !this\.showSource;/)
  assert.match(component, /if \(this\.showSource\) \{/)
  assert.match(component,
    /private reparse\(\): void \{\s*\r?\n\s*this\.document = parseGenUi\(this\.source\);\s*\r?\n\s*this\.showSource = false;/)
  assert.match(component, /复制原文/)
  // 切换、复制与 MarkdownCode 的复制/切换 id 分属不同后缀，不会互相覆盖。
  assert.match(component, /\.id\(this\.viewId \+ '_genui_view'\)/)
  assert.match(component, /\.id\(this\.viewId \+ '_genui_copy'\)/)
  assert.match(markdown, /viewId: this\.viewId \+ '_genui_' \+ index/)
  assert.match(markdown, /copyId: this\.viewId \+ '_copy_' \+ index/)
  // 未知组件走 unsupported 原文块；整段非法时整段回退 source。
  assert.match(source, /unsupportedNode\(raw, type \? type : '未知组件'\)/)
  assert.match(component, /this\.document\.ok/)
  assert.match(component, /Text\(this\.source\)/)
})

test('HarmonyOS GenUI routes all three fence languages when Markdown only keeps the first info token', async () => {
  const { parseMarkdown } = await loadMarkdown()
  const { isGenUiFence } = await load()
  const message = [
    '```dsh-ui', '{"items":[{"type":"text","content":"A"}]}', '```',
    '```json dsh-ui', '{"items":[{"type":"text","content":"B"}]}', '```',
    '```dsh-ui json', '{"items":[{"type":"text","content":"C"}]}', '```',
    '```JSON DSH-UI', '{"items":[]}', '```',
    '```dsh-ui extra', '{"items":[]}', '```',
    '```html', '<b>x</b>', '```',
    '```json', '{"items":[]}', '```',
  ].join('\n')
  const fences = parseMarkdown(message).filter(block => block.kind === 'code')
  assert.deepEqual(fences.map(block => [block.language, block.info, block.closed]), [
    ['dsh-ui', 'dsh-ui', true],
    ['json', 'json dsh-ui', true],
    ['dsh-ui', 'dsh-ui json', true],
    ['JSON', 'JSON DSH-UI', true],
    ['dsh-ui', 'dsh-ui extra', true],
    ['html', 'html', true],
    ['json', 'json', true],
  ])
  assert.deepEqual(fences.map(block => isGenUiFence(block.language, block.info)),
    [true, true, true, true, false, false, false])
  // 未闭合围栏即使内容恰好是完整 JSON 也不进 GenUI（与 Web md.js 的 part.closed 一致）。
  const unclosed = parseMarkdown('```dsh-ui\n{"items":[{"type":"text","content":"半截"}]}')
    .filter(block => block.kind === 'code')
  assert.equal(unclosed.length, 1)
  assert.equal(unclosed[0].closed, false)
})

test('HarmonyOS GenUI follows Web rich-content policy at every MarkdownView call site', () => {
  const index = read('harmonyos-next/entry/src/main/ets/pages/Index.ets')
  const defaultSites = {
    'pages/Index.ets': index,
    'components/PlanQuestion.ets': read('harmonyos-next/entry/src/main/ets/components/PlanQuestion.ets'),
    'components/HostFilesPage.ets': read('harmonyos-next/entry/src/main/ets/components/HostFilesPage.ets'),
  }
  // 对应 Web 默认 richContent 的调用点全部不传开关，继承默认开启；聊天消息入口由用户本人合并。
  for (const [file, text] of Object.entries(defaultSites)) {
    assert.equal(text.includes('genUiPreview'), false, file)
    assert.equal(text.includes('richContent'), false, file)
    assert.match(text, /MarkdownView\(\{ source: /, file)
  }
  assert.match(index, /if \(message\.text\) MarkdownView\(\{ source: message\.text, viewId: 'message_' \+ message\.seq \}\)/)
  // 流式回复显式 streaming: true，但已闭合围栏仍渲染预览（Web 的 richContent 不看流式）。
  assert.match(index, /MarkdownView\(\{ source: this\.liveAnswer, streaming: true, viewId: 'live_answer_text' \}\)/)
  // 第三方 README 与 Web 插件中心一致（richContent: false）：GenUI 与旧只读预览一起关闭。
  const pluginCenter = read('harmonyos-next/entry/src/main/ets/components/PluginCenterPage.ets')
  assert.match(pluginCenter,
    /MarkdownView\(\{ source: this\.readme\.content\.slice\(0, 100000\), viewId: 'plugin_readme_body',\s*\r?\n\s*richContent: false \}\)/)
  assert.equal(pluginCenter.includes('genUiPreview'), false)
})

test('HarmonyOS GenUI richContent false also disables the legacy dsh-ui/HTML preview', () => {
  const markdown = read('harmonyos-next/entry/src/main/ets/components/MarkdownView.ets')
  // 总开关与 GenUI 专用开关分开；README 传总开关即可同时关两套预览。
  assert.match(markdown, /@Prop genUiPreview: boolean = true;/)
  assert.match(markdown, /@Prop richContent: boolean = true;/)
  assert.match(markdown, /return this\.richContent && this\.genUiPreview && item\.closed === true &&/)
  assert.match(markdown, /previewEnabled: this\.richContent/)
  // MarkdownCode 的旧预览只依赖 closed 与 previewEnabled，关闭时 html/htm 和 dsh-ui 都回源码块。
  assert.match(markdown, /@Prop @Watch\('refreshPreview'\) previewEnabled: boolean = true;/)
  assert.match(markdown,
    /private refreshPreview\(\): void \{\s*\r?\n\s*this\.showSource = false;\s*\r?\n\s*this\.preview = this\.closed && this\.previewEnabled\s*\r?\n\s*\? buildDshUiPreview\(this\.previewLanguage\(\), this\.source\)\s*\r?\n\s*: undefined;/)
  assert.match(markdown, /closed: item\.closed === true, previewEnabled: this\.richContent/)
})

test('HarmonyOS GenUI parses the documented Web sample into previews plus explicit unsupported blocks', () => {
  const sample = read('docs/genui-sample.md')
  const fenced = sample.match(/```dsh-ui\r?\n([\s\S]*?)```/)
  assert.ok(fenced, 'docs/genui-sample.md should keep its dsh-ui fence')
  return load().then(({ parseGenUi }) => {
    const document = parseGenUi(fenced[1])
    assert.equal(document.ok, true)
    assert.equal(document.title, 'Remote 图表验收')
    assert.deepEqual(document.nodes.map(node => node.kind),
      ['grid', 'unsupported', 'unsupported', 'unsupported', 'unsupported', 'unsupported'])
    assert.deepEqual(document.nodes[0].items.map(node => node.kind), ['stat', 'progress'])
    assert.equal(document.nodes[1].reason, 'chart')
  })
})
