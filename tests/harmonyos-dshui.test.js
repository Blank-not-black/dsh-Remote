'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const ets = name => join(__dirname, '../harmonyos-next/entry/src/main/ets', name)
const load = name => import('data:text/javascript,' + encodeURIComponent(
  stripTypeScriptTypes(readFileSync(ets(name), 'utf8'))))

const preview = async (language, source) => {
  const module = await load('services/DshUiPreview.ets')
  return module.buildDshUiPreview(language, source)
}

const flatText = previewValue => {
  let text = ''
  for (const block of previewValue.blocks) {
    for (const part of block.parts) text += part.text + '\n'
    for (const row of block.rows ?? []) {
      for (const cell of row) for (const part of cell.parts) text += part.text + '\n'
    }
    if (block.text) text += block.text + '\n'
    if (block.label) text += block.label + '\n'
  }
  return text
}

test('HarmonyOS HTML preview keeps the allowed read-only subset', async () => {
  const result = await preview('html', '<h1>Title</h1>' +
    '<p>Hello <strong>bold</strong> <em>italic</em> <u>under</u> <s>gone</s> <code>code</code></p>' +
    '<ul><li>One<ul><li>Nested</li></ul></li><li>Two</li></ul>' +
    '<table><caption>Cap</caption><tr><th>Name</th><th>Count</th></tr><tr><td>A</td><td>1</td></tr></table>' +
    '<blockquote>Note</blockquote><hr>' +
    '<pre><code>a &lt; b</code></pre>')
  assert.equal(result.source, 'html')
  assert.deepEqual(result.blocks.map(block => block.kind),
    ['heading', 'paragraph', 'list', 'list', 'list', 'table', 'quote', 'rule', 'code'])
  assert.equal(result.blocks[0].level, 1)
  assert.equal(result.blocks[0].parts[0].text, 'Title')
  const paragraph = result.blocks[1].parts
  assert.equal(paragraph.find(part => part.text === 'bold').bold, true)
  assert.equal(paragraph.find(part => part.text === 'italic').italic, true)
  assert.equal(paragraph.find(part => part.text === 'under').underline, true)
  assert.equal(paragraph.find(part => part.text === 'gone').strike, true)
  assert.equal(paragraph.find(part => part.text === 'code').code, true)
  assert.deepEqual(result.blocks.filter(block => block.kind === 'list').map(block => [block.level, block.marker,
    block.parts.map(part => part.text).join('')]), [[0, '•', 'One'], [1, '•', 'Nested'], [0, '•', 'Two']])
  assert.equal(result.blocks[5].label, 'Cap')
  assert.equal(result.blocks[5].rows[0][0].header, true)
  assert.equal(result.blocks[5].rows[0][1].parts[0].text, 'Count')
  assert.equal(result.blocks[5].rows[1][1].parts[0].text, '1')
  assert.equal(result.blocks[6].parts[0].text, 'Note')
  assert.equal(result.blocks[8].text, 'a < b')
  assert.equal(await preview('htm', '<p>x</p>').then(value => value.source), 'html')
  assert.equal(await preview('HTML', '<p>x</p>').then(value => value.source), 'html')
  const document = await preview('html',
    '<!doctype html><html><head><title>t</title><style>body{background:url(https://evil.test/x)}</style></head>' +
    '<body><h2>Doc</h2><p>Body</p></body></html>')
  assert.deepEqual(document.blocks.map(block => block.kind), ['heading', 'paragraph'])
  assert.equal(document.blocks[0].level, 2)
  assert.equal(document.blocks[1].parts[0].text, 'Body')
  assert.ok(!flatText(document).includes('evil.test'))
})

test('HarmonyOS HTML preview strips scripts, frames, events, URLs and external resources', async () => {
  const result = await preview('html',
    '<script>alert("script")</script>' +
    '<style>p{background:url(https://evil.test/style)}</style>' +
    '<iframe src="https://evil.test/frame"></iframe>' +
    '<object data="https://evil.test/object"></object>' +
    '<embed src="https://evil.test/embed">' +
    '<img src="https://evil.test/img.png" onerror="alert(\'img\')">' +
    '<link rel="stylesheet" href="https://evil.test/style.css">' +
    '<meta http-equiv="refresh" content="0;url=https://evil.test/meta">' +
    '<video poster="https://evil.test/poster"><source src="https://evil.test/video"></video>' +
    '<a href="javascript:alert(\'link\')" onclick="alert(\'click\')">link</a>' +
    '<button onclick="alert(\'button\')">button</button>' +
    '<form action="https://evil.test/form"><input value="field"></form>' +
    '<p style="background:url(https://evil.test/bg)" onmouseover="alert(\'hover\')">safe</p>')
  const text = flatText(result)
  assert.ok(text.includes('link'), text)
  assert.ok(text.includes('safe'), text)
  for (const forbidden of ['alert', 'evil.test', 'javascript', 'onerror', 'onclick', 'onmouseover',
    'background', 'url(', 'poster', 'field']) {
    assert.ok(!text.includes(forbidden), forbidden + ' leaked into ' + text)
  }
  const serialized = JSON.stringify(result)
  for (const forbidden of ['href', 'src', 'style', 'onerror', 'javascript', 'https://']) {
    assert.ok(!serialized.includes(forbidden), forbidden + ' leaked into the model')
  }
  const entities = await preview('html', '<p>&lt;script&gt; &amp; &#65; &#x42;</p>')
  assert.equal(entities.blocks[0].parts.map(part => part.text).join(''), '<script> & A B')
})

test('HarmonyOS dsh-ui preview renders the text, list, table, tone and progress subset', async () => {
  const spec = {
    title: 'Report',
    items: [
      { type: 'text', size: 'h2', content: 'Heading' },
      { type: 'text', content: 'Body <script>alert(1)</script>' },
      { type: 'list', items: ['Alpha', { title: 'Gamma', desc: 'details', time: 'now' }] },
      { type: 'table', columns: ['Item', 'Count', 'Delta'], types: ['text', 'num', 'delta'],
        rows: [['A', 3, '+2'], ['B', '1.2k', '-1']] },
      { type: 'badge', label: 'Ready' },
      { type: 'progress', label: 'Done', value: 75, target: 90 },
      { type: 'callout', title: 'Note', content: 'Careful' },
      { type: 'stat', label: 'Total', value: '128', delta: '-4%' },
      { type: 'button', label: 'Submit' },
    ],
  }
  const result = await preview('dsh-ui', JSON.stringify(spec))
  assert.equal(result.source, 'dsh-ui')
  assert.deepEqual(result.blocks.map(block => block.kind),
    ['heading', 'heading', 'paragraph', 'list', 'list', 'table', 'badge', 'progress', 'callout', 'stat', 'note'])
  assert.equal(result.blocks[0].parts[0].text, 'Report')
  assert.equal(result.blocks[1].level, 2)
  assert.equal(result.blocks[2].parts.map(part => part.text).join(''),
    'Body <script>alert(1)</script>')
  assert.deepEqual(result.blocks.filter(block => block.kind === 'list').map(block => block.parts
    .map(part => part.text).join('')), ['Alpha', 'Gamma details · now'])
  const table = result.blocks[5]
  assert.equal(table.rows.length, 3)
  assert.equal(table.rows[1][1].parts[0].text, '3')
  assert.equal(table.rows[1][2].parts[0].tone, 'positive')
  assert.equal(table.rows[2][2].parts[0].tone, 'negative')
  assert.equal(result.blocks[6].text, 'Ready')
  assert.equal(result.blocks[7].value, 75)
  assert.equal(result.blocks[7].target, 90)
  assert.equal(result.blocks[8].label, 'Note')
  assert.equal(result.blocks[9].tone, 'negative')
  assert.equal(result.blocks[10].kind, 'note')
  assert.ok(result.blocks[10].text.includes('button'), result.blocks[10].text)

  const conditional = await preview('dsh-ui', JSON.stringify({
    type: 'card', when: { field: 'choice', op: 'eq', value: 'x' },
    items: [{ type: 'text', content: 'hidden branch' }],
  }))
  assert.deepEqual(conditional.blocks.map(block => block.kind), ['note'])
  assert.ok(!flatText(conditional).includes('hidden branch'))
})

test('HarmonyOS preview exceeds its budgets and falls back to source', async () => {
  assert.equal(await preview('html', '<p>' + 'x'.repeat(200000) + '</p>'), undefined)
  assert.equal(await preview('html', '<p>x</p>'.repeat(20000)), undefined)
  assert.equal(await preview('html', '<span>x</span>'.repeat(6000)), undefined)
  assert.equal(await preview('html', '<table><tr>' + '<td>x</td>'.repeat(61) + '</tr></table>'), undefined)
  assert.equal(await preview('html', '<table>' + '<tr><td>x</td></tr>'.repeat(61) + '</table>'), undefined)
  assert.equal(await preview('html', '<script>alert(1)</script>'), undefined)
  assert.equal(await preview('markdown', '<p>x</p>'), undefined)
  assert.equal(await preview('dsh-ui', 'not JSON'), undefined)
  assert.equal(await preview('dsh-ui', JSON.stringify({ items: Array.from({ length: 241 },
    () => ({ type: 'text', content: 'x' })) })), undefined)
  assert.equal(await preview('dsh-ui', JSON.stringify({ type: 'table', columns: ['A'],
    rows: Array.from({ length: 61 }, () => ['x']) })), undefined)
  assert.equal(await preview('dsh-ui', 'x'.repeat(200001)), undefined)
})

test('HarmonyOS Markdown exposes the fence state and wires the preview with source fallback', async () => {
  const markdown = await load('services/Markdown.ets')
  const open = markdown.parseMarkdown('```html\n<p>partial</p>')
  assert.equal(open[0].kind, 'code')
  assert.equal(open[0].closed, false)
  const closed = markdown.parseMarkdown('```dsh-ui\n{"type":"text","content":"ok"}\n```\n\nafter')
  assert.equal(closed[0].kind, 'code')
  assert.equal(closed[0].closed, true)
  assert.equal(closed[1].kind, 'paragraph')
  const alias = markdown.parseMarkdown('```json dsh-ui\n{"type":"text","content":"ok"}\n```')
  assert.equal(alias[0].language, 'json')
  assert.equal(alias[0].info, 'json dsh-ui')

  const view = readFileSync(ets('components/MarkdownView.ets'), 'utf8')
  assert.match(view, /buildDshUiPreview/)
  assert.match(view, /DshUiPreviewView/)
  assert.match(view, /json dsh-ui/)
  assert.match(view, /closed: item\.closed === true/)
  assert.match(view, /copyDeviceText\(this\.source\)/)
  assert.match(view, /'源码'/)
  assert.match(view, /'预览'/)

  const service = readFileSync(ets('services/DshUiPreview.ets'), 'utf8')
  assert.doesNotMatch(service, /Web\(|fetch\(|XMLHttpRequest|https?:\/\//)
})
