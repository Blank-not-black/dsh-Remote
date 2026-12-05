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
const load = async () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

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
    ],
  }))
  assert.equal(document.ok, true)
  assert.deepEqual(document.nodes.map(node => node.kind),
    ['unsupported', 'text', 'unsupported', 'unsupported', 'unsupported', 'unsupported'])
  assert.equal(document.nodes[0].reason, 'chart')
  assert.match(document.nodes[0].text, /"type":"chart"/)
  assert.match(document.nodes[0].text, /"value":1/)
  assert.equal(document.nodes[2].reason, 'button')
  assert.match(document.nodes[3].reason, /conditional visibility/)
  assert.match(document.nodes[4].reason, /数据转换/)
  assert.equal(document.nodes[5].reason, 'progress value')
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
  assert.deepEqual(imports.sort(), ['../services/Clipboard', '../services/GenUi'])
  for (const file of ['harmonyos-next/oh-package.json5', 'harmonyos-next/entry/oh-package.json5']) {
    assert.deepEqual(JSON.parse(read(file)).dependencies, {}, file)
  }
  const markdown = read('harmonyos-next/entry/src/main/ets/components/MarkdownView.ets')
  assert.match(markdown, /@Prop genUiPreview: boolean = false;/)
  assert.match(markdown, /this\.genUiPreview && isGenUiLanguage\(item\.language \?\? ''\)/)
  // 聊天流入口不传该开关：默认仍按源码显示，接入点保留在 MarkdownView 的 code 分支。
  assert.equal(read('harmonyos-next/entry/src/main/ets/pages/Index.ets').includes('genUiPreview'), false)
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
