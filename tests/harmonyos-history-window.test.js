'use strict'

// 长历史窗口化纯逻辑测试 + Node 基准。
//
// 被测模块 `services/HistoryWindow.ets` 不含 `@kit` 依赖，这里擦除类型后直接加载；
// 不启动 ArkUI、不测设备滑动 FPS 或真实内存。文末基准只衡量「数据管道构建/合并」的
// Node 耗时与堆增量，不能当作真机性能数据。

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const project = join(__dirname, '../harmonyos-next')
const windowSource = join(project, 'entry/src/main/ets/services/HistoryWindow.ets')
const pageSource = join(project, 'entry/src/main/ets/pages/Index.ets')

const historyWindow = () => import('data:text/javascript,' +
  encodeURIComponent(stripTypeScriptTypes(readFileSync(windowSource, 'utf8'))))
const page = () => readFileSync(pageSource, 'utf8')
const read = path => readFileSync(join(project, path), 'utf8')

// 合成历史：奇数 seq 是消息，每 10 条消息后一条回合结束（偶数 seq），另有少量交付行。
function synthetic(count) {
  const messages = []
  for (let index = 0; index < count; index++) {
    messages.push({ seq: index * 2 + 1, stamp: index % 11 === 0 ? 'tool-' + index : '' })
  }
  const endings = []
  for (let index = 9; index < count; index += 10) endings.push(index * 2 + 2)
  const deliveries = []
  for (let index = 0; index < count; index += Math.max(50, Math.floor(count / 4))) {
    deliveries.push(index * 2 + 1)
  }
  return { messages, endings, deliveries }
}

test('row keys combine a stable identity with a content revision', async () => {
  const { buildHistoryRows, historyRowIdentity, historyRowKey, ROW_KIND_MESSAGE } = await historyWindow()
  const rows = buildHistoryRows({ messages: [{ seq: 5, stamp: '' }, { seq: 3, stamp: 'x' }],
    endings: [5], deliveries: [7] })
  assert.deepEqual(rows.map(row => row.kind + ':' + row.seq),
    [ROW_KIND_MESSAGE + ':3', ROW_KIND_MESSAGE + ':5', 'ending:5', 'delivery:7'])
  const message = rows.find(row => row.kind === ROW_KIND_MESSAGE)
  const stable = historyRowKey('session-a', message)
  assert.equal(historyRowIdentity('session-a', message), 'session-a/message:3')
  assert.equal(stable, 'session-a/message:3#x')
  // 同一 stamp 键稳定（未变化的行沿用原组件）。
  assert.equal(historyRowKey('session-a', { seq: message.seq, kind: message.kind, stamp: 'x' }), stable)
  // stamp（内容版本）变化 → 键变化，只重建该行。
  assert.notEqual(historyRowKey('session-a', { seq: message.seq, kind: message.kind, stamp: 'new-content' }),
    stable)
  assert.notEqual(historyRowKey('session-b', message), stable)
  const keys = rows.map(row => historyRowKey('session-a', row))
  assert.equal(new Set(keys).size, keys.length)
  // 结束行与消息行同 seq 也不冲突（kind 参与身份）。
  assert.notEqual(historyRowKey('session-a', { seq: 5, kind: ROW_KIND_MESSAGE, stamp: '' }),
    historyRowKey('session-a', { seq: 5, kind: 'ending', stamp: '' }))
})

test('100/1000/5000 synthetic histories build an ordered, deduped spine', async () => {
  const { buildHistoryRows, historyTailSeq, isHistoryRowKind } = await historyWindow()
  for (const count of [100, 1000, 5000]) {
    const spine = synthetic(count)
    const rows = buildHistoryRows(spine)
    assert.equal(rows.length, count + spine.endings.length + spine.deliveries.length)
    for (let index = 1; index < rows.length; index++) {
      assert.ok(rows[index - 1].seq <= rows[index].seq, 'rows must stay ordered by seq')
    }
    const identities = rows.map(row => row.kind + ':' + row.seq)
    assert.equal(new Set(identities).size, identities.length)
    assert.equal(rows.filter(row => isHistoryRowKind(row.kind)).length, rows.length)
    assert.equal(historyTailSeq(rows), rows[rows.length - 1].seq)
  }
})

test('visible window clamps to 0..total and covers the anchor at both edges', async () => {
  const { historyWindowRange } = await historyWindow()
  for (const total of [100, 1000, 5000]) {
    const first = 0
    const head = historyWindowRange(total, first, 10, 8)
    assert.equal(head.start, 0)
    assert.ok(head.count >= 10)
    assert.ok(head.start + head.count <= total)

    const middleFirst = Math.floor(total / 2)
    const middle = historyWindowRange(total, middleFirst, 10, 8)
    assert.ok(middle.start <= middleFirst)
    assert.ok(middle.start + middle.count >= middleFirst + 10)
    assert.ok(middle.start + middle.count <= total)

    const tail = historyWindowRange(total, total - 1, 10, 8)
    assert.equal(tail.start + tail.count, total)
    assert.ok(tail.count >= 10)

    // 越界输入：负 first、超大 first、空 total、非整数。
    const negative = historyWindowRange(total, -5, 10, 8)
    assert.equal(negative.start, 0)
    assert.ok(negative.count >= 10)
    const beyond = historyWindowRange(total, total + 500, 10, 8)
    assert.ok(beyond.start < total && beyond.start + beyond.count === total)
    assert.deepEqual(historyWindowRange(0, 10, 10, 8), { start: 0, count: 0 })
    assert.deepEqual(historyWindowRange(-1, 10, 10, 8), { start: 0, count: 0 })
    const integer = historyWindowRange(total, 2.9, 10, 8)
    assert.equal(integer.start, 0)
  }
})

test('upward paging inserts before the anchor and keeps the same row on top', async () => {
  const { buildHistoryRows, diffHistoryRows, insertedRowsBefore, rowIndexAfterInsert, findHistoryRowIndex,
    historyRowIdentity } = await historyWindow()
  const older = buildHistoryRows({ messages: [{ seq: 1, stamp: '' }, { seq: 3, stamp: '' }],
    endings: [2], deliveries: [] })
  const newer = buildHistoryRows({ messages: [{ seq: 5, stamp: '' }, { seq: 7, stamp: '' }],
    endings: [4, 6, 8], deliveries: [] })
  const combined = older.concat(newer)
  const changes = diffHistoryRows(newer, combined)
  assert.equal(changes.reload, false)
  assert.deepEqual(changes.removed, [])
  assert.deepEqual(changes.inserted, [{ start: 0, count: older.length }])
  assert.deepEqual(changes.changed, [])
  // 之前可视的第 0 条数据行（seq 5 消息，旧索引 1）现在位于 1 + older.length。
  const anchorSeq = 5
  const anchorIndex = findHistoryRowIndex(combined, anchorSeq, 'message')
  assert.equal(anchorIndex, older.length + 1)
  assert.equal(insertedRowsBefore(changes, anchorIndex), older.length)
  const listPrefix = 2
  assert.equal(listPrefix + rowIndexAfterInsert(1, older.length), listPrefix + anchorIndex)
  assert.equal(historyRowIdentity('s', combined[anchorIndex]), 's/message:' + anchorSeq)

  // 向后追加：只插在尾部，不影响前面的锚点。
  const appended = combined.concat(buildHistoryRows({ messages: [{ seq: 9, stamp: '' }], endings: [10],
    deliveries: [] }))
  const growth = diffHistoryRows(combined, appended)
  assert.deepEqual(growth.inserted, [{ start: combined.length, count: 2 }])
  assert.equal(insertedRowsBefore(growth, findHistoryRowIndex(combined, anchorSeq, 'message')), 0)
})

test('change sets cover insert / update / delete and fall back to reload when mixed', async () => {
  const { buildHistoryRows, diffHistoryRows, HISTORY_WINDOW_RELOAD_ROWS } = await historyWindow()
  const base = buildHistoryRows({ messages: [{ seq: 1, stamp: '' }, { seq: 3, stamp: '' }],
    endings: [2], deliveries: [] })

  assert.deepEqual(diffHistoryRows(base, base.map(row => Object.assign({}, row))),
    { inserted: [], removed: [], changed: [], reload: false })

  const stored = base.map(row => Object.assign({}, row))
  const updated = base.map(row => Object.assign({}, row))
  updated[2].stamp = 'tools-result'
  const changes = diffHistoryRows(stored, updated)
  assert.deepEqual(changes.changed, [2])
  assert.deepEqual(changes.inserted, [])
  assert.deepEqual(changes.removed, [])
  assert.equal(changes.reload, false)

  const deleted = stored.slice(0, -1)
  assert.deepEqual(diffHistoryRows(stored, deleted).removed, [{ start: 2, count: 1 }])

  // 同位置既有删除又有新增（键变化）→ 混合同索引增删，要求 reload，避免 ArkUI 批量操作语义歧义。
  const mixed = diffHistoryRows([{ seq: 1, kind: 'message', stamp: '' }, { seq: 2, kind: 'ending', stamp: '' },
    { seq: 3, kind: 'message', stamp: '' }],
    [{ seq: 1, kind: 'message', stamp: '' }, { seq: 4, kind: 'message', stamp: '' },
      { seq: 3, kind: 'message', stamp: '' }])
  assert.equal(mixed.reload, true)
  assert.deepEqual(mixed.removed, [{ start: 1, count: 1 }])
  assert.deepEqual(mixed.inserted, [{ start: 1, count: 1 }])

  const huge = []
  for (let index = 0; index < HISTORY_WINDOW_RELOAD_ROWS + 1; index++) {
    huge.push({ seq: 1000 + index, kind: 'message', stamp: '' })
  }
  assert.equal(diffHistoryRows([], huge).reload, true)
})

test('streaming preview refreshes only the tail and leaves the history spine untouched', async () => {
  const { buildHistoryRows, diffHistoryRows } = await historyWindow()
  const rows = buildHistoryRows(synthetic(1000))
  const snapshot = rows.map(row => Object.assign({}, row))
  // 流式 token 只写 liveAnswer/liveReasoning（列表尾部的两条独立 ListItem），
  // 历史行索引完全不变 → 数据源收不到任何行通知。
  assert.deepEqual(diffHistoryRows(snapshot, rows),
    { inserted: [], removed: [], changed: [], reload: false })
  // 页面侧的实时预览仍由 @State 驱动，且没有把 token 送进数据源通知队列。
  const source = page()
  const previewStart = source.indexOf('  private updatePreview(): void {')
  const previewEnd = source.indexOf('  private applyPreview(', previewStart)
  assert.ok(previewStart >= 0 && previewEnd > previewStart)
  const preview = source.slice(previewStart, previewEnd)
  assert.match(preview, /this\.liveAnswer = this\.preview\.answer\(\);/)
  assert.match(preview, /this\.liveReasoning = this\.preview\.reasoning\(\);/)
  assert.doesNotMatch(preview, /queueChatRows|chatRowSync|chatSource/)
  // 两条尾部 ListItem 在 LazyForEach 之后：历史行虚拟化，尾部仍是小的固定区域。
  const listStart = source.indexOf('LazyForEach(this.chatSource')
  const reasoningAt = source.indexOf('if (this.liveReasoning) {', listStart)
  const answerAt = source.indexOf('if (this.liveAnswer) {', listStart)
  assert.ok(listStart >= 0 && reasoningAt > listStart && answerAt > reasoningAt)
  assert.match(source, /if \(this\.reasoningExpanded\) \{/)
  assert.match(source, /MarkdownView\(\{ source: this\.liveAnswer, streaming: true, viewId: 'live_answer_text' \}\)/)
})

test('materialized row cache is bounded, LRU, and releases old windows', async () => {
  const { HistoryRowCache, retainedRowLimit, HISTORY_WINDOW_MIN_ROWS, HISTORY_WINDOW_MAX_ROWS } = await historyWindow()
  assert.ok(retainedRowLimit(0) >= HISTORY_WINDOW_MIN_ROWS)
  assert.ok(retainedRowLimit(0) <= HISTORY_WINDOW_MAX_ROWS)
  assert.ok(retainedRowLimit(1) >= HISTORY_WINDOW_MIN_ROWS)
  assert.ok(retainedRowLimit(10) < retainedRowLimit(60))
  assert.equal(retainedRowLimit(100000), HISTORY_WINDOW_MAX_ROWS)
  assert.equal(retainedRowLimit(10, 0, 5), 5)

  const cache = new HistoryRowCache(4)
  assert.equal(cache.limitValue, 4)
  for (let index = 0; index < 4; index++) cache.set('k' + index, index)
  assert.equal(cache.size, 4)
  cache.get('k0') // touch k0 → k1 becomes the oldest
  cache.set('k4', 4)
  assert.equal(cache.size, 4)
  assert.equal(cache.has('k1'), false)
  assert.equal(cache.has('k0'), true)
  cache.setLimit(2)
  assert.equal(cache.size, 2)
  cache.retain(['k0'])
  assert.equal(cache.size, 1)
  cache.clear()
  assert.equal(cache.size, 0)
})

test('duplicate, missing and malformed seqs are ignored instead of corrupting the spine', async () => {
  const { buildHistoryRows, findHistoryRowIndex, historyTailSeq } = await historyWindow()
  const rows = buildHistoryRows({
    messages: [{ seq: 3, stamp: 'old' }, { seq: 3, stamp: 'new' }, { seq: -1, stamp: '' },
      { seq: 1.5, stamp: '' }, { seq: Number.NaN, stamp: '' }, { seq: 7, stamp: '' }],
    endings: [3, 3, 0, -2, undefined, 9],
    deliveries: [7, 7, Infinity],
  })
  assert.deepEqual(rows.map(row => row.seq + ':' + row.kind).sort(),
    ['0:ending', '3:ending', '3:message', '7:delivery', '7:message', '9:ending'].sort())
  // 同 seq 重复 seed 以最后一次为准（新的工具结果视图）。
  assert.equal(rows.find(row => row.kind === 'message' && row.seq === 3).stamp, 'new')
  assert.equal(findHistoryRowIndex(rows, 3, 'message') >= 0, true)
  assert.equal(findHistoryRowIndex(rows, 4, 'message'), -1)
  assert.equal(findHistoryRowIndex(rows, -1, 'message'), -1)
  assert.equal(historyTailSeq(rows), 9)

  const flooded = []
  for (let index = 0; index < 5000; index++) flooded.push({ seq: 1, stamp: 'v' + index })
  const collapsed = buildHistoryRows({ messages: flooded, endings: [], deliveries: [] })
  assert.equal(collapsed.length, 1)
  assert.equal(collapsed[0].stamp, 'v4999')
  assert.deepEqual(buildHistoryRows({ messages: [], endings: [], deliveries: [] }), [])
  assert.equal(historyTailSeq([]), -1)
})

test('initial history and each older page publish without a prior deferred request', async () => {
  const { HistoryNotifyScheduler } = await historyWindow()
  let notifications = 0
  const scheduler = new HistoryNotifyScheduler(() => { notifications++ })
  scheduler.flushNow()
  assert.equal(notifications, 1)
  scheduler.flushNow()
  assert.equal(notifications, 2)
  assert.equal(scheduler.waiting, false)
})

test('one coalesced notification per frame across refresh bursts', async () => {
  const { HistoryNotifyScheduler } = await historyWindow()
  let notifications = 0
  const scheduler = new HistoryNotifyScheduler(() => { notifications++ }, 5)
  for (let index = 0; index < 5; index++) scheduler.request()
  assert.equal(scheduler.waiting, true)
  assert.equal(notifications, 0)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(notifications, 1)
  assert.equal(scheduler.waiting, false)

  // 立即提交（首屏/向上翻页）只触发一次，且不会再有延迟的第二次。
  scheduler.request()
  scheduler.flushNow()
  assert.equal(notifications, 2)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(notifications, 2)

  // 取消后不再回调。
  scheduler.request()
  scheduler.cancel()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(notifications, 2)
})

test('Index.ets virtualizes the history list with a self-implemented IDataSource', () => {
  const source = page()
  // ArkUI 系统虚拟化：LazyForEach + 自研 IDataSource，键为稳定行键。
  assert.match(source, /LazyForEach\(this\.chatSource, \(row: ChatRow\) => \{/)
  assert.match(source, /\(row: ChatRow\) => row\.key/)
  assert.match(source, /class ChatRowDataSource implements IDataSource \{/)
  assert.match(source, /totalCount\(\): number \{/)
  assert.match(source, /getData\(index: number\): ChatRow \{/)
  assert.match(source, /registerDataChangeListener\(listener: DataChangeListener\): void \{/)
  assert.match(source, /unregisterDataChangeListener\(listener: DataChangeListener\): void \{/)
  assert.match(source, /onDatasetChange\(operations\)/)
  // CHANGE 携带新键：stamp 变化的行才重建，其余行沿用原组件。
  assert.match(source, /key: historyRowKey\(this\.sessionId, rows\[index\]\)/)
  // 不再整表 ForEach，也没有全量 chatRows 状态。
  assert.doesNotMatch(source, /ForEach\(this\.chatRows/)
  assert.doesNotMatch(source, /@State private chatRows/)
  assert.doesNotMatch(source, /ForEach\(this\.chatRows/)
  // 缓存/分页并行与高频合并仍在正常路径上。
  assert.match(source, /historyCache\?\.load\(session\.sessionId\)/)
  assert.match(source, /historyCache\.remember\(session\.sessionId, page\.events, page\.hasMore === true\)/)
  assert.match(source, /this\.chatRowSync\.request\(\)/)
  assert.match(source, /this\.chatRowSync\.flushNow\(\)/)
  assert.match(source, /retainWindow\(first - this\.chatListPrefix\(\), last - first \+ 1\)/)
  // 流式预览仍由尾部 ListItem 承载，历史行不会因 token 重建。
  assert.match(source, /if \(this\.liveReasoning\) \{/)
  assert.match(source, /MarkdownView\(\{ source: this\.liveAnswer, streaming: true, viewId: 'live_answer_text' \}\)/)
  // 行键/内容签名与窗口换算来自纯逻辑模块。
  assert.match(source, /historyRowKey, historyTailSeq, historyWindowRange, insertedRowsBefore/)
  assert.match(source, /from '\.\.\/services\/HistoryWindow'/)
})

test('no third-party dependency and the cache scope rules stay untouched', () => {
  const root = JSON.parse(read('oh-package.json5').replace(/\/\/.*$/gm, ''))
  assert.deepEqual(root.dependencies, {})
  const cache = read('entry/src/main/ets/services/HistoryCache.ets')
  assert.match(cache, /export const HISTORY_CACHE_SCHEMA: number = 1;/)
  assert.match(cache, /export function historyCacheScope\(address: string, token: string\): string \{/)
  const store = read('entry/src/main/ets/services/HistoryCacheStore.ets')
  assert.match(store, /historyCacheScope\(connection\.address, connection\.token\)/)
  assert.match(store, /mergeHistory\(existing === undefined \? \[\] : existing\.events, fresh\)/)
})

/* ------------------------------------------------------------------------- */
/* Node 基准（纯逻辑，不是设备滑动 FPS / 真实内存）                            */
/* ------------------------------------------------------------------------- */

test('Node benchmark: spine build, merge and memory footprint (not device FPS)', async () => {
  const { buildHistoryRows, diffHistoryRows } = await historyWindow()
  const report = []
  const measured = []
  for (const count of [100, 1000, 5000]) {
    const spine = synthetic(count)
    const input = { messages: spine.messages, endings: spine.endings, deliveries: spine.deliveries }
    // 预热一次，避免首次 JIT/类型反馈影响读数。
    let rows = buildHistoryRows(input)
    const iterations = count >= 5000 ? 40 : 200
    const buildStart = process.hrtime.bigint()
    for (let index = 0; index < iterations; index++) {
      rows = buildHistoryRows(input)
    }
    const buildMs = Number(process.hrtime.bigint() - buildStart) / 1e6 / iterations
    // 流式预览不进历史数据源：一帧里历史行索引不变，diff 应当为空且很便宜。
    const previous = rows.map(row => Object.assign({}, row))
    const noopStart = process.hrtime.bigint()
    for (let index = 0; index < iterations; index++) diffHistoryRows(previous, rows)
    const noopMs = Number(process.hrtime.bigint() - noopStart) / 1e6 / iterations
    // 单次工具结果/搜索命中只改一个 stamp：diff 仍只报一个 changed 行。
    const updated = rows.map(row => Object.assign({}, row))
    updated[Math.floor(updated.length / 2)].stamp = 'tool-result'
    const changeStart = process.hrtime.bigint()
    for (let index = 0; index < iterations; index++) diffHistoryRows(previous, updated)
    const changeMs = Number(process.hrtime.bigint() - changeStart) / 1e6 / iterations

    // 行索引内存：保留多份 spine，测每份的堆增量均值。没有 --expose-gc 时 GC 可能
    // 在采样间回收，数字只能当近似值；测试不据此下性能结论。
    const copies = Math.max(20, Math.ceil(100000 / Math.max(1, rows.length)));
    const canGc = typeof global.gc === 'function';
    let bytesPerSpine = 0;
    for (let trial = 0; trial < 3; trial++) {
      if (canGc) global.gc();
      const kept = [];
      const heapBefore = process.memoryUsage().heapUsed;
      for (let index = 0; index < copies; index++) kept.push(buildHistoryRows(input));
      const heapAfter = process.memoryUsage().heapUsed;
      const delta = (heapAfter - heapBefore) / copies;
      if (canGc) bytesPerSpine += delta / 3;
      else if (delta > bytesPerSpine) bytesPerSpine = delta;
      kept.length = 0;
    }
    if (!canGc && bytesPerSpine < 0) bytesPerSpine = 0;

    assert.ok(rows.length >= count)
    assert.ok(buildMs < 5000, 'build must stay in a sane range')
    measured.push({ count, rows: rows.length, buildMs, noopMs, changeMs, bytesPerSpine })
    const heapText = canGc || bytesPerSpine > 0 ?
      Math.round(bytesPerSpine) + 'B (' + Math.round(bytesPerSpine / rows.length) + 'B/row, ' +
        (canGc ? 'gc-forced' : 'approximate') + ')' : 'n/a (no --expose-gc)';
    report.push('[history-window-benchmark] messages=' + count + ' rows=' + rows.length + ' build=' +
      buildMs.toFixed(2) + 'ms noop-diff=' + noopMs.toFixed(3) + 'ms row-change-diff=' + changeMs.toFixed(3) +
      'ms spine-heap=' + heapText)
  }
  // 只在报告里输出；不把 Node 数字当设备收益。
  for (const line of report) console.log(line)
  console.log('[history-window-benchmark] Node pure-logic only; device scrolling FPS and real heap are not measured.')
  if (!('gc' in global)) console.log('[history-window-benchmark] run with --expose-gc for stable heap samples.')
  assert.equal(measured.length, 3)
  assert.ok(measured[2].rows > measured[1].rows && measured[1].rows > measured[0].rows)
  assert.ok(measured[2].buildMs < 5000)
})
