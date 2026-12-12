'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8')
const start = app.indexOf('let historyRenderTimer = 0')
const end = app.indexOf('function isToolEvent(', start)
assert.notEqual(start, -1, 'missing historyRenderTimer')
assert.notEqual(end, -1, 'missing isToolEvent')
const source = app.slice(start, end)

function harness() {
  const renders = []
  const context = {
    state: { current: 'session-1', history: { seqs: new Set(), visible: [] } },
    window: { DshHistory: { insertSorted: (list, entry) => { list.push(entry) } } },
    collectApprovalEvent: () => false,
    renderApprovalRecords: () => {},
    applyReasoningStreamEvent: () => false,
    shouldShowEvent: () => true,
    trimVisible: () => {},
    renderHistory: (...args) => renders.push(args),
    scheduleHistoryCacheSave: () => {},
    scheduleReasoningRender: () => {},
    setTimeout,
    clearTimeout,
  }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.insert = insertLiveEvent`, context)
  return { context, renders }
}

test('回放/流式事件合并为一次尾随渲染', async () => {
  const { context, renders } = harness()
  for (let seq = 1; seq <= 5; seq++) {
    context.insert({ seq, type: 'tool/result', data: { callId: 'c' + seq } })
  }
  assert.equal(context.state.history.visible.length, 5)
  assert.equal(renders.length, 0, '插入事件时不应同步整段重绘')
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(renders.length, 1, '一批事件只触发一次渲染')
  assert.deepEqual(renders[0], [false, 'fixed'])
})

test('流式增量事件不会排入整段渲染', async () => {
  const { context, renders } = harness()
  context.insert({ seq: 1, type: 'assistant/chunk' })
  context.insert({ seq: 2, type: 'reasoning-chunks' })
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(renders.length, 0)
})

test('没有当前会话时尾随渲染直接跳过', async () => {
  const { context, renders } = harness()
  context.insert({ seq: 1, type: 'tool/call' })
  context.state.current = ''
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(renders.length, 0)
})
