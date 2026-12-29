'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const md = require('../public/md.js')
const bounded = require('./fixtures/bounded-markdown.cjs')
const file = { filePreview: true }
const fence = (lang, code) => '~~~' + lang + '\n' + code + '\n~~~'
const render = (source, lang = 'mermaid') => md(fence(lang, source), file)
const contents = html => html.match(/<code>([\s\S]*?)<\/code>/)[1].replace(/<\/?span[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

test('file preview renders a whole flowchart including branches, labels, chains and loops', () => {
  const flow = '%% comment\nflowchart TD\n A([入口]) --> B{"能否通过?"}\n B -->|是| C[结束]\n B -- 否 --> D(重试) -.-> A'
  const html = render(flow, 'Mermaid')
  assert.match(html, /<svg role="img" aria-label="流程图"/)
  assert.match(html, /<polygon /)
  assert.match(html, /<details><summary>Mermaid · 源码/)
  assert.match(html, /mdp-dashed/)
  assert.equal((html.match(/<polyline /g) || []).length, 4)
  for (const label of ['入口','能否通过?','是','否','重试','结束']) assert.ok(html.includes('>' + label + '</text>'))
  assert.equal(contents(html), flow)
  const grouped = render('graph LR; A --> B & C --> D; A -->|other| B')
  assert.equal((grouped.match(/<polyline /g) || []).length, 5)
  assert.equal(new Set([...grouped.matchAll(/<polyline [^>]*points="([^"]+)"/g)].map(m => m[1])).size, 5)
  for (const dir of ['LR','RL','TB','TD','BT']) {
    const chart = render('graph ' + dir + '; A((A))-->B==>C; C-->C')
    assert.match(chart, /mdp-thick/)
    assert.doesNotMatch(chart, /NaN|Infinity/)
    const [,x,y,u,v] = chart.match(/points="([\d.]+),([\d.]+) ([\d.]+),([\d.]+)"/).map(Number)
    assert.equal(Math.sign(u-x), dir === 'LR' ? 1 : dir === 'RL' ? -1 : 0)
    assert.equal(Math.sign(v-y), dir === 'BT' ? -1 : /T[BD]/.test(dir) ? 1 : 0)
  }
})

test('sequence aliases, self messages, return arrows, notes, state terminals and pie values', () => {
  const sequence = render('sequenceDiagram\n autonumber\n participant C as 客户端\n C->>S: 请求\n S->>S: 处理\n Note over C,S: 等待\n S-->>C: 结果')
  assert.match(sequence, /客户端<\/text>/)
  assert.match(sequence, /3\. 结果<\/text>/)
  assert.match(sequence, /mdp-dashed/)
  assert.match(sequence, /等待<\/text>/)
  const state = render('stateDiagram-v2\ndirection LR\nstate "运行中" as Run\n[*] --> Run\nRun --> End : 停止\nEnd --> [*]')
  assert.match(state, /运行中<\/text>/)
  assert.match(state, /停止<\/text>/)
  assert.equal((state.match(/<circle /g) || []).length, 2)
  const pie = render('pie showData title 进度\n"完成": 7.5\n"剩余": 2.5')
  assert.match(pie, /进度<\/strong>/)
  assert.match(pie, /75\.0%/)
  assert.match(pie, /25\.0%/)
})

test('unsupported or malformed diagrams fall back as one escaped block, even after a valid prefix', () => {
  for (const source of ['graph LR\nA --> B\nclick B "javascript:alert(1)"', 'flowchart TD\nA --><img src=x>',
    'flowchart LR\nA --> B\nstyle B fill:red', 'graph TD\nA-->', 'graph TD\nA["invalid]',
    '%%{init: {}}%%\ngraph TD\nA --> B', 'pie\n"X":0', 'pie\n"X":-1',
    'sequenceDiagram\nA->>B: text\nalt no', 'classDiagram\nA <|-- B', 'stateDiagram-v2\nA --> B\nstate C {',
    'graph TD\n' + 'A-->B\n'.repeat(70), 'graph TD\nA[' + '长'.repeat(9000) + ']']) {
    const html = render(source)
    assert.doesNotMatch(html, /<svg|<img|<script/)
    assert.equal(contents(html), source)
  }
})

test('diagram text cannot create tags, URLs, events, styles or SVG identifiers', () => {
  const payload = '</text><script>alert(1)</script><image href=x onload=alert(1)>'
  for (const source of ['graph TD\nA["' + payload + '"] --> B', 'sequenceDiagram\nA->>B: ' + payload,
    'pie title ' + payload + '\n"'+ payload +'": 1', 'stateDiagram-v2\nA --> B: ' + payload]) {
    const html = render(source)
    assert.match(html, /<svg /)
    assert.doesNotMatch(html, /<(?:script|image|foreignObject|a\b)|<[^>]+ (?:href|onload|id|style)=/i)
    assert.match(html, /&lt;script&gt;/)
  }
})

test('highlights common aliases without changing source or trusting language strings', () => {
  for (const [lang, sample] of Object.entries({
    js:'const x = "</code><script>"; // hi', ts:'interface Test { id: number }', python:'def calc(x):\n    return x + 1 # text',
    json:'{"x": true}', yaml:'name: "app"', sh:'echo "$HOME"', java:'class A {}', sql:'SELECT * FROM users',
    go:'func main() {}', cpp:'int main() {}', rust:'fn main() {}', css:'a { color: "red" }', xml:'<img src="x" />'
  })) {
    const html = render(sample,lang)
    assert.match(html, /<span class="mdp-/)
    assert.equal(contents(html), sample)
    assert.doesNotMatch(html, /<script|<img/)
  }
  const source = 'const x = 1.2 /* test */; return "雪 & < >"'
  const html = render(source, 'JS title=demo')
  for (const kind of ['keyword','number','comment','string']) assert.ok(html.includes('mdp-' + kind))
  assert.equal(contents(html), source)
  for (const name of ['unknown', '"><svg/onload=alert(1)>','__proto__','constructor','']) {
    assert.equal(render(source, name), md(fence(name,source)))
  }
})

test('enhancement is opt-in, respects closed fences, plain mode, GenUI and chat copy', () => {
  const sample = fence('mermaid','graph LR;A-->B') + '\n' + fence('js','const x=2')
  for (const opts of [undefined, { ...file,richContent:false }, { ...file,copyCode:true }]) {
    assert.doesNotMatch(md(sample,opts),/mdp-|<svg role="img"/)
  }
  assert.match(md(sample,{copyCode:true}), /data-chat-copy-code/)
  assert.doesNotMatch(md('~~~mermaid\ngraph LR;A-->B',file),/<svg/)
  assert.doesNotMatch(md('~~~js\nconst x = 1',file), /mdp-/)
  assert.match(render('<b>test</b>', 'html'), /<summary>HTML/)
  assert.match(render('{"type":"text","text":"test"}','dsh-ui'), /class="genui"/)
})

test('work is bounded per block and per document, with matching browser output', () => {
  const render = bounded()
  const huge = fence('js','const '.repeat(12000))
  assert.equal(render(huge,file),render(huge))
  const blocks = (fence('mermaid','graph LR;A-->B') + '\n').repeat(50)
  assert.equal((render(blocks,file).match(/<figure/g) || []).length,16)
  const repeated = (fence('js','1 '.repeat(3000)) + '\n').repeat(10)
  const result = render(repeated,file)
  assert.equal((result.match(/<span /g) || []).length,12000)
  assert.equal((result.match(/<code>/g) || []).length,10)
  const browser = bounded({browser:true})
  assert.equal(browser(blocks,file),render(blocks,file))
})

test('both file preview callers opt in and both shells reuse the existing assets', () => {
  const read = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8')
  for (const name of ['app.js','workflow.js']) assert.match(read('public/'+name), /mdToHtml\([^\n]+filePreview: true/)
  for (const name of ['index.html','desktop/desktop.html']) {
    const page = read('public/'+name)
    assert.ok(page.includes('workflow.css') && page.includes('md.js'))
  }
  for (const name of ['md.js','workflow.css']) {
    assert.equal(read('public/'+name),read('packages/plugin/public/'+name))
    assert.ok(read('relay/basic-http.cjs').includes(name))
  }
})
