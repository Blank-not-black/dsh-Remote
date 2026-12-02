'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Markdown.ets'), 'utf8')
const load = async () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

test('HarmonyOS fence leaves nested Markdown and body whitespace available for copying', async () => {
  const { parseMarkdown } = await load()
  const nested = '# 内层正文\r\n\r\n```ts\r\n  const marker = "<tag>"  \r\n```\r\n'
  const source = '前文\r\n\r\n````md\r\n' + nested + '\r\n````\r\n\r\n~~~sh\n  echo "ok"\t\n~~~\n\n后文'
  const blocks = parseMarkdown(source)
  assert.deepEqual(blocks.map(block => block.kind), ['paragraph', 'code', 'code', 'paragraph'])
  assert.deepEqual(blocks.filter(block => block.kind === 'code').map(block => [block.language, block.text]), [
    ['md', nested], ['sh', '  echo "ok"\t'],
  ])
  assert.equal(parseMarkdown('```ts\nlet part =')[0].text, 'let part =')
  assert.equal(parseMarkdown('  ~~~sh\n  hi\n    bye\n  ~~~')[0].text, 'hi\n  bye')
})

test('HarmonyOS Markdown recognizes headings, quotes, rules, nested and task list entries', async () => {
  const { parseMarkdown } = await load()
  const blocks = parseMarkdown('## Heading ###\n> first\n> second\n---\n2) item\n  - [x] child\n\nplain')
  assert.deepEqual(blocks.map(block => block.kind), ['heading', 'quote', 'rule', 'list', 'list', 'paragraph'])
  assert.equal(blocks[0].level, 2)
  assert.equal(blocks[0].text, 'Heading')
  assert.equal(blocks[1].text, 'first\nsecond')
  assert.equal(blocks[3].marker, '2)')
  assert.equal(blocks[4].marker, '☑')
  assert.equal(blocks[4].level, 1)
  assert.equal(parseMarkdown('# keep\u2028<script>source</script>')[0].text, 'keep\u2028<script>source</script>')
})

test('HarmonyOS Markdown tables preserve alignment, escaped and code pipes, and following content', async () => {
  const { parseMarkdown } = await load()
  const blocks = parseMarkdown('| Name | Result |\n| :--- | ---: |\n| `a|b` | yes\\|no |\n# After')
  assert.deepEqual(blocks.map(block => block.kind), ['table', 'heading'])
  assert.deepEqual(blocks[0].rows[0].map(cell => cell.align), ['left', 'right'])
  assert.deepEqual(blocks[0].rows[1].map(cell => cell.parts.map(part => part.text).join('')), ['a|b', 'yes|no'])
  assert.equal(blocks[0].rows[1][0].parts[0].code, true)
  assert.equal(blocks[1].text, 'After')
})

test('HarmonyOS Markdown enables ordinary web links and keeps markup and unsupported links inert', async () => {
  const { inlineParts, isWebLink } = await load()
  for (const target of ['javascript:alert', 'data:text/plain;base64,foo', 'file:///tmp/test',
    'https://name:secret@example.test/', 'https://example.test\\unsafe', 'https://example.test/\nup']) {
    assert.equal(isWebLink(target), false, target)
  }
  const parts = inlineParts('**bold** *italic* ~~removed~~ ***both*** `a_b` var_a_b [site](https://example.test/) ' +
    '[bad](javascript:alert) ![pixel](https://example.test/) <script>raw</script>')
  assert.deepEqual(parts.filter(part => part.href).map(part => part.href), ['https://example.test/'])
  assert.equal(parts.find(part => part.text === 'bold').bold, true)
  assert.equal(parts.find(part => part.text === 'italic').italic, true)
  assert.equal(parts.find(part => part.text === 'removed').strike, true)
  assert.equal(parts.find(part => part.text === 'both').bold && parts.find(part => part.text === 'both').italic, true)
  const displayed = parts.map(part => part.text).join('')
  for (const literal of ['var_a_b', '[bad](javascript:alert)', '![pixel](https://example.test/)', '<script>raw</script>']) {
    assert.ok(displayed.includes(literal), literal)
  }
})

test('HarmonyOS Markdown rich rendering budgets retain the entire source', async () => {
  const { MARKDOWN_LIMIT, parseMarkdown } = await load()
  for (const source of ['x'.repeat(MARKDOWN_LIMIT + 1), '# row\n'.repeat(400), 'x'.repeat(9000) + '**tail**',
    ('**styled** '.repeat(100) + '\n\n').repeat(25)]) {
    const blocks = parseMarkdown(source)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].text, source)
  }
})
