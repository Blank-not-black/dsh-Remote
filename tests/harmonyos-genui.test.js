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

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3uWQAAAABJRU5ErkJggg=='
const b64 = bytes => Buffer.from(bytes).toString('base64')

function pngBytes(width, height, total = 45) {
  const bytes = Buffer.alloc(total)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  Buffer.from('IHDR').copy(bytes, 12)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]).copy(bytes, total - 12)
  return bytes
}

function pngData(width, height, total = 45) {
  return 'data:image/png;base64,' + b64(pngBytes(width, height, total))
}

function gifBytes(width, height) {
  const bytes = Buffer.alloc(11)
  Buffer.from('GIF89a').copy(bytes, 0)
  bytes.writeUInt16LE(width, 6)
  bytes.writeUInt16LE(height, 8)
  bytes[10] = 0x3b
  return bytes
}

function jpegBytes(width, height) {
  const bytes = Buffer.alloc(41)
  bytes[0] = 0xff
  bytes[1] = 0xd8
  bytes[2] = 0xff
  bytes[3] = 0xe0
  bytes.writeUInt16BE(16, 4)
  bytes[20] = 0xff
  bytes[21] = 0xc0
  bytes.writeUInt16BE(17, 22)
  bytes[24] = 8
  bytes.writeUInt16BE(height, 25)
  bytes.writeUInt16BE(width, 27)
  bytes[39] = 0xff
  bytes[40] = 0xd9
  return bytes
}

function webpBytes(width, height) {
  const bytes = Buffer.alloc(30)
  Buffer.from('RIFF').copy(bytes, 0)
  bytes.writeUInt32LE(22, 4)
  Buffer.from('WEBP').copy(bytes, 8)
  Buffer.from('VP8X').copy(bytes, 12)
  bytes.writeUInt32LE(10, 16)
  bytes.writeUIntLE(width - 1, 24, 3)
  bytes.writeUIntLE(height - 1, 27, 3)
  return bytes
}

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

test('HarmonyOS GenUI keeps truly unsupported components, conditional nodes and transforms as source', async () => {
  const { parseGenUi } = await load()
  const document = parseGenUi(JSON.stringify({
    items: [
      { type: 'button', label: '执行', action: 'run' },
      { type: 'text', content: '仍显示' },
      { type: 'card', when: { field: 'x' }, items: [{ type: 'text', content: '隐藏分支' }] },
      { type: 'table', columns: ['A'], rows: [['1']], filter: 'x' },
      { type: 'progress', value: 'abc' },
      { type: 'compare', before: { src: '/api/session/1/image' }, after: { src: '/api/session/2/image' } },
      { type: 'diff', diffs: [{ path: 'a.txt', oldText: 'a', newText: 'b' }] },
      { type: 'file-tree', items: [{ name: 'a.txt' }] },
      { type: 'accordion', items: [{ title: 'A', items: [{ type: 'text', content: 'a' }] }] },
    ],
  }))
  assert.equal(document.ok, true)
  assert.deepEqual(document.nodes.map(node => node.kind),
    ['unsupported', 'text', 'unsupported', 'unsupported', 'unsupported', 'unsupported',
      'unsupported', 'unsupported', 'unsupported'])
  assert.equal(document.nodes[0].reason, 'button')
  assert.match(document.nodes[0].text, /"action":"run"/)
  assert.match(document.nodes[2].reason, /conditional visibility/)
  assert.match(document.nodes[3].reason, /数据转换/)
  assert.equal(document.nodes[4].reason, 'progress value')
  assert.equal(document.nodes[5].reason, 'compare')
  assert.match(document.nodes[5].text, /\/api\/session\/1\/image/)
  assert.equal(document.nodes[6].reason, 'diff')
  assert.equal(document.nodes[7].reason, 'file-tree')
  assert.equal(document.nodes[8].reason, 'accordion')
  assert.equal(document.nodes[1].text, '仍显示')
})

test('HarmonyOS GenUI parses Web tables with aliases, typed cells, totals and a cell budget', async () => {
  const { parseGenUi, GENUI_MAX_TABLE_CELLS } = await load()
  const table = parseGenUi(JSON.stringify({
    type: 'table',
    title: '指标',
    columns: ['项目', '数量', '增幅', '完成度', '标签', '序号', '趋势', '占比'],
    rows: [
      ['完成', '1,200', '+12%', 75, '在线', 7, '1 3 5', 60],
      ['待办', '¥2.5k', -4, 20, '离线', 3, '2 4 6', 40],
    ],
    types: ['text', 'num', 'delta', 'bar', 'badge', 'index', 'spark', 'ring'],
    total: true,
    wrap: true,
  })).nodes[0]
  assert.equal(table.kind, 'table')
  assert.deepEqual(table.headers, ['项目', '数量', '增幅', '完成度', '标签', '序号', '趋势', '占比'])
  assert.equal(table.rows.length, 2)
  assert.equal(table.rows[0].cells[1].value, 1200)
  assert.equal(table.rows[1].cells[1].value, 2500)
  assert.equal(table.rows[0].cells[2].value, 12)
  assert.equal(table.rows[0].cells[3].percent, 75)
  assert.equal(table.rows[0].cells[5].text, '1')
  assert.equal(table.rows[1].cells[5].text, '2')
  assert.deepEqual(table.rows[0].cells[6].spark, [1, 3, 5])
  assert.equal(table.rows[0].cells[7].percent, 60)
  assert.equal(table.total, true)
  assert.equal(table.wrap, true)
  assert.equal(table.totalRow[0].text, '合计 / Total')
  assert.equal(table.totalRow[1].text, '3700')
  assert.equal(table.totalRow[2].text, '8')
  assert.equal(table.totalRow[3].text, '')
  assert.equal(table.totalRow[5].text, '')
  assert.equal(table.totalRow[6].text, '')
  assert.equal(table.totalRow[7].text, '')

  const aliased = parseGenUi(JSON.stringify({
    type: 'table', headers: ['A', 'B'], data: [['x', '2'], ['y', '3']], total: true,
  })).nodes[0]
  assert.deepEqual(aliased.headers, ['A', 'B'])
  assert.equal(aliased.totalRow[1].text, '5')
  const precedence = parseGenUi(JSON.stringify({
    type: 'table', columns: ['C'], headers: ['H'], rows: [['1']], data: [['9']],
  })).nodes[0]
  assert.equal(precedence.headers[0], 'C')
  assert.equal(precedence.rows[0].cells[0].text, '1')
  const empty = parseGenUi(JSON.stringify({ type: 'table', columns: ['A'], total: true })).nodes[0]
  assert.equal(empty.kind, 'table')
  assert.equal(empty.rows.length, 0)
  assert.equal(empty.totalRow[0].text, '合计 / Total')

  const invalidType = parseGenUi(JSON.stringify({
    type: 'table', columns: ['A'], rows: [['1']], types: ['bogus'],
  })).nodes[0]
  assert.equal(invalidType.kind, 'unsupported')
  assert.equal(invalidType.reason, 'table shape/types')
  const invalidRow = parseGenUi(JSON.stringify({
    type: 'table', columns: ['A'], rows: [{ value: 1 }],
  })).nodes[0]
  assert.equal(invalidRow.reason, 'table shape/types')
  const details = parseGenUi(JSON.stringify({
    type: 'table', columns: ['A'], rows: [['1']], details: [[{ type: 'text', content: 'more' }]],
  })).nodes[0]
  assert.equal(details.reason, 'table details')
  const tooManyRows = parseGenUi(JSON.stringify({
    type: 'table', columns: ['A'], rows: Array.from({ length: 201 }, () => ['x']),
  })).nodes[0]
  assert.equal(tooManyRows.reason, 'table size limit')
  const tooManyColumns = parseGenUi(JSON.stringify({
    type: 'table', columns: Array.from({ length: 31 }, (_, i) => 'c' + i), rows: [['x']],
  })).nodes[0]
  assert.equal(tooManyColumns.reason, 'table size limit')
  const tooManyCells = parseGenUi(JSON.stringify({
    type: 'table',
    columns: Array.from({ length: 30 }, (_, i) => 'c' + i),
    rows: Array.from({ length: Math.ceil(GENUI_MAX_TABLE_CELLS / 30) + 1 }, () => Array(30).fill('x')),
  })).nodes[0]
  assert.equal(tooManyCells.reason, 'table size limit')
})

test('HarmonyOS GenUI parses switchable tabs locally and counts their content toward the node budget', async () => {
  const { parseGenUi, GENUI_MAX_TABS } = await load()
  const tabs = parseGenUi(JSON.stringify({
    type: 'tabs',
    title: '详情',
    tabs: [
      { label: '概览', items: [{ type: 'text', content: 'A' }] },
      { label: '数据', content: [{ type: 'stat', label: 'x', value: 1 }] },
    ],
  })).nodes[0]
  assert.equal(tabs.kind, 'tabs')
  assert.equal(tabs.title, '详情')
  assert.deepEqual(tabs.items.map(tab => [tab.kind, tab.label, tab.items.length]),
    [['tab', '概览', 1], ['tab', '数据', 1]])
  assert.equal(tabs.items[1].items[0].kind, 'stat')
  assert.equal(parseGenUi(JSON.stringify({ type: 'tabs', tabs: [] })).nodes[0].reason, 'tabs 没有标签页')
  const tooMany = parseGenUi(JSON.stringify({
    type: 'tabs', tabs: Array.from({ length: GENUI_MAX_TABS + 1 }, (_, i) => ({
      label: 't' + i, items: [{ type: 'text', content: 'x' }],
    })),
  })).nodes[0]
  assert.equal(tooMany.reason, 'tabs size limit')
  const many = parseGenUi(JSON.stringify({
    type: 'tabs', tabs: [{ label: 'a', items: Array.from({ length: 240 }, () => ({ type: 'text', content: 'x' })) }],
  }))
  assert.equal(many.ok, false)
  assert.match(many.reason, /上限/)
  assert.match(component, /@State private activeTab: number = 0;/)
  assert.match(component, /Button\(this\.tabLabel\(index\)\)/)
  assert.match(component, /this\.activeTab = index;/)
})

test('HarmonyOS GenUI parses Web chart bars, lines and donuts with strict data validation', async () => {
  const { parseGenUi, GENUI_MAX_CHART_POINTS, GENUI_MAX_CHART_SERIES } = await load()
  const bars = parseGenUi(JSON.stringify({
    type: 'chart', kind: 'bars', title: '周',
    data: [{ label: '一', value: 12 }, { label: '二', value: -6 }],
  })).nodes[0]
  assert.equal(bars.kind, 'chart')
  assert.equal(bars.chartKind, 'bars')
  assert.equal(bars.series.length, 1)
  assert.deepEqual(bars.series[0].points.map(point => [point.label, point.value]),
    [['一', 12], ['二', -6]])

  const stacked = parseGenUi(JSON.stringify({
    type: 'chart', kind: 'bars', stacked: true, horizontal: true,
    series: [
      { label: '计划', color: '#2563eb', data: [{ label: 'A', value: 10 }, { label: 'B', value: 20 }] },
      { label: '实际', color: '#059669', data: [{ label: 'A', value: 5 }, { label: 'B', value: -8 }] },
    ],
  })).nodes[0]
  assert.equal(stacked.stacked, true)
  assert.equal(stacked.horizontal, true)
  assert.equal(stacked.series.length, 2)
  assert.equal(stacked.series[0].color, '#2563eb')

  const line = parseGenUi(JSON.stringify({
    type: 'chart', kind: 'line', palette: ['#123'],
    series: [
      { label: '计划', data: [{ label: '一月', value: 20 }, { label: '二月', value: 40 }] },
      { label: '实际', data: [{ label: '一月', value: 25 }, { label: '二月', value: 35 }] },
    ],
  })).nodes[0]
  assert.equal(line.chartKind, 'line')
  assert.equal(line.series[0].points[0].color, '#123')
  assert.equal(line.series[1].color, '')

  const donut = parseGenUi(JSON.stringify({
    type: 'chart', kind: 'donut', palette: ['#111', '#222'],
    data: [{ label: '完成', value: 75 }, { label: '待办', value: 25 }],
  })).nodes[0]
  assert.equal(donut.chartKind, 'donut')
  assert.deepEqual(donut.series[0].points.map(point => point.value), [75, 25])
  assert.deepEqual(donut.series[0].points.map(point => point.color), ['#111', '#222'])

  const cases = [
    [{ type: 'chart', kind: 'pie', data: [] }, 'chart options'],
    [{ type: 'chart', kind: 'line', stacked: true, data: [{ label: 'A', value: 1 }] }, 'chart options'],
    [{ type: 'chart', kind: 'donut', series: [
      { data: [{ label: 'A', value: 1 }] }, { data: [{ label: 'A', value: 1 }] },
    ] }, 'chart series'],
    [{ type: 'chart', kind: 'donut', data: [{ label: 'A', value: 0 }] },
      'donut requires non-negative values and positive total'],
    [{ type: 'chart', kind: 'donut', data: [{ label: 'A', value: -1 }, { label: 'B', value: 2 }] },
      'donut requires non-negative values and positive total'],
    [{ type: 'chart', data: [] }, 'chart data'],
    [{ type: 'chart', data: [{ label: 'A', value: '1' }] }, 'chart data'],
    [{ type: 'chart', data: [{ label: 'A', value: '1e309' }] }, 'chart data'],
    [{ type: 'chart', data: [{ label: 'A', value: 1e13 }] }, 'chart data'],
    [{ type: 'chart', data: [{ label: 'A', value: 1 }, null] }, 'chart data'],
    [{ type: 'chart', series: [
      { data: [{ label: 'A', value: 1 }] }, { data: [{ label: 'B', value: 1 }] },
    ] }, 'unaligned series'],
    [{ type: 'chart', data: Array.from({ length: GENUI_MAX_CHART_POINTS + 1 }, (_, i) => ({
      label: 'p' + i, value: i,
    })) }, 'chart data'],
    [{ type: 'chart', series: Array.from({ length: GENUI_MAX_CHART_SERIES + 1 }, () => ({
      data: [{ label: 'A', value: 1 }],
    })) }, 'chart series'],
    [{ type: 'chart', data: [{ label: 'A', value: 1 }], filter: 'x' }, 'chart 数据转换'],
    [{ type: 'chart', data: [{ label: 'A', value: 1 }], when: {} },
      '条件显示 / conditional visibility'],
  ]
  for (const [spec, reason] of cases) {
    const node = parseGenUi(JSON.stringify({ items: [spec] })).nodes[0]
    assert.equal(node.kind, 'unsupported', JSON.stringify(spec))
    assert.equal(node.reason, reason, JSON.stringify(spec))
  }
})

test('HarmonyOS GenUI only accepts strictly validated inline PNG/JPEG/GIF/WebP bitmaps', async () => {
  const { parseGenUi, GENUI_MAX_IMAGE_BYTES } = await load()
  const valid = parseGenUi(JSON.stringify({
    items: [{ type: 'image', src: 'data:image/png;base64,' + PNG_1X1, alt: '图', caption: '说明' }],
  })).nodes[0]
  assert.equal(valid.kind, 'image')
  assert.equal(valid.image.mediaType, 'image/png')
  assert.equal(valid.image.width, 1)
  assert.equal(valid.image.height, 1)
  assert.equal(valid.image.bytes, 70)
  assert.match(valid.image.fingerprint, /^-?\d+:\d+$/)
  assert.equal(valid.label, '图')
  assert.equal(valid.subtitle, '说明')

  const formats = [
    ['image/png', pngBytes(2, 3), 2, 3],
    ['image/jpeg', jpegBytes(20, 10), 20, 10],
    ['image/gif', gifBytes(4, 5), 4, 5],
    ['image/webp', webpBytes(6, 7), 6, 7],
  ]
  for (const [mime, bytes, width, height] of formats) {
    const node = parseGenUi(JSON.stringify({
      items: [{ type: 'image', src: 'data:' + mime + ';base64,' + b64(bytes) }],
    })).nodes[0]
    assert.equal(node.kind, 'image', mime)
    assert.equal(node.image.mediaType, mime)
    assert.equal(node.image.width, width)
    assert.equal(node.image.height, height)
  }

  const rejected = [
    ['https://untrusted.test/a.png', 'image src'],
    ['file:///data/a.png', 'image src'],
    ['javascript:alert(1)', 'image src'],
    ['/api/session/1/image', 'image src'],
    ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'image src'],
    ['data:text/html;base64,PGgxPng8L2gxPg==', 'image src'],
    ['data:image/png;base64,!!!!', 'image data'],
    ['data:image/jpeg;base64,' + b64(pngBytes(1, 1)), 'image data'],
    ['data:image/png;base64,' + b64(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'image dimensions'],
    ['data:image/png;base64,' + b64(pngBytes(1025, 1)), 'image dimensions'],
    ['data:image/png;base64,' + b64(pngBytes(1024, 1025)), 'image dimensions'],
    ['data:image/png;base64,' + b64(pngBytes(1, 1, GENUI_MAX_IMAGE_BYTES + 1024)), 'image size'],
  ]
  for (const [src, reason] of rejected) {
    const node = parseGenUi(JSON.stringify({ items: [{ type: 'image', src: src }] })).nodes[0]
    assert.equal(node.kind, 'unsupported', src)
    assert.equal(node.reason, reason, src)
  }
  const largest = parseGenUi(JSON.stringify({
    items: [{ type: 'image', src: pngData(1024, 1024) }],
  })).nodes[0]
  assert.equal(largest.kind, 'image')
  assert.equal(largest.image.width, 1024)
  assert.equal(largest.image.height, 1024)
})

test('HarmonyOS GenUI shares cell, chart and decoded pixel budgets across tabs', async () => {
  const { parseGenUi } = await load()
  const table = { type: 'table', columns: Array(10).fill('A'), rows: Array(200).fill([]) }
  const image = { type: 'image', src: pngData(1024, 1024) }
  const chart = { type: 'chart', kind: 'bars', data: Array(100).fill({ label: 'X', value: 1 }) }
  for (const [node, count] of [[table, 1], [image, 4], [chart, 24]]) {
    const items = Array(count).fill(node)
    assert.equal(parseGenUi(JSON.stringify({ items })).ok, true)
    items.push({ type: 'tabs', tabs: [{ label: 'More', items: [node] }] })
    assert.equal(parseGenUi(JSON.stringify({ items })).ok, false)
  }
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

test('HarmonyOS GenUI renderer draws table/tabs/charts with system ArkUI and decodes only validated inline bitmaps', () => {
  assert.match(component, /import \{ image \} from '@kit\.ImageKit';/)
  assert.match(component, /import \{ util \} from '@kit\.ArkTS';/)
  assert.match(component, /new util\.Base64Helper\(\)\.decodeSync\(info\.data\)/)
  assert.match(component, /image\.createImageSource\(bytes\.buffer as ArrayBuffer\)/)
  assert.match(component, /Image\(this\.imagePixel\)/)
  assert.match(component, /safeImageSize\(width, height\)/)
  assert.match(component, /GENUI_MAX_IMAGE_SIDE/)
  assert.match(component, /GENUI_MAX_IMAGE_PIXELS/)
  assert.doesNotMatch(component, /Image\(this\.node/)
  assert.doesNotMatch(component, /Image\(this\.source/)
  assert.match(component, /tableCellView/)
  assert.match(component, /Button\(this\.tabLabel\(index\)\)/)
  assert.match(component, /Line\(\)\.startPoint/)
  assert.match(component, /Path\(\)\.commands/)
  assert.match(component, /@State private imagePixel\?: image\.PixelMap = undefined;/)
  assert.match(component, /private releaseImage\(\): void/)
  assert.match(component, /aboutToDisappear\(\): void \{[\s\S]*this\.releaseImage\(\);/)
})

test('HarmonyOS GenUI component stays on system ArkUI and adds no third-party dependency', () => {
  const imports = [...component.matchAll(/^import [^;]*?from '([^']+)'/gm)].map(match => match[1])
  // 皮肤/配色改造后 GenUiView 通过本工程 Appearance 服务取色；仍是本地模块，不是第三方依赖。
  assert.deepEqual(imports.sort(), [
    '../services/Appearance', '../services/Clipboard', '../services/GenUi',
    '@kit.ArkTS', '@kit.ImageKit',
  ])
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

test('HarmonyOS GenUI parses the documented Web sample into charts, a table and an explicit unsupported action', () => {
  const sample = read('docs/genui-sample.md')
  const fenced = sample.match(/```dsh-ui\r?\n([\s\S]*?)```/)
  assert.ok(fenced, 'docs/genui-sample.md should keep its dsh-ui fence')
  return load().then(({ parseGenUi }) => {
    const document = parseGenUi(fenced[1])
    assert.equal(document.ok, true)
    assert.equal(document.title, 'Remote 图表验收')
    assert.deepEqual(document.nodes.map(node => node.kind),
      ['grid', 'chart', 'chart', 'chart', 'table', 'unsupported'])
    assert.deepEqual(document.nodes[0].items.map(node => node.kind), ['stat', 'progress'])
    assert.deepEqual(document.nodes.slice(1, 4).map(node => node.chartKind), ['bars', 'line', 'donut'])
    assert.deepEqual(document.nodes[1].series[0].points.map(point => [point.label, point.value]),
      [['周一', 12], ['周二', 24], ['周三', -6]])
    assert.deepEqual(document.nodes[4].headers, ['项目', '数量'])
    assert.deepEqual(document.nodes[4].rows.map(row => row.cells.map(cell => cell.text)), [['完成', '75'], ['待办', '25']])
    assert.equal(document.nodes[5].reason, 'button')
  })
})
