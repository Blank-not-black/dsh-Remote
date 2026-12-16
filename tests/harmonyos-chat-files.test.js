'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const ets = join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => readFileSync(join(ets, name), 'utf8')
const page = read('pages/Index.ets')
const projection = page.slice(page.indexOf('function toMessage('), page.indexOf('function sessionTitle('))
const source = [read('services/ChatImageFormat.ets'), read('services/ChatFileFormat.ets'),
  read('services/ToolBlocks.ets'), read('services/ReasoningTranslation.ets'), 'export ' + projection].join('\n')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
const id = 'a'.repeat(64)

test('HarmonyOS projects file-only messages from live events and stored history', async () => {
  const { toMessage } = await load()
  const content = [{ type: 'file', attachment: { attachmentId: 'sha256:' + id, name: '归档.txt', bytes: 0 } }]
  const live = toMessage({ seq: 7, type: 'assistant/message', data: { content } })
  const stored = toMessage({ seq: 8, type: 'user/message', data: { message: { content } } })
  assert.deepEqual(live.files, [{ attachmentId: id, name: '归档.txt', bytes: 0 }])
  assert.equal(live.text, '')
  assert.deepEqual(stored.files, live.files)
  assert.equal(stored.user, true)
})

test('HarmonyOS file cards use only an attachment reference and sanitize the suggested name', async () => {
  const { conversationFile } = await load()
  assert.deepEqual(conversationFile({ type: 'file', filename: '../报告\u202e.txt', attachment: { attachmentId: id } }),
    { attachmentId: id, name: '.._报告_.txt', bytes: undefined })
  assert.equal(conversationFile({ type: 'file', name: '..', attachment: { attachmentId: id } }).name, '文件')
  assert.equal(conversationFile({ type: 'file', path: '/private/report.txt' }), undefined)
  assert.equal(conversationFile({ type: 'file', attachment: { attachmentId: 'https://files.invalid/report.txt' } }), undefined)
  assert.equal(conversationFile({ type: 'image', attachment: { attachmentId: id } }), undefined)
})
