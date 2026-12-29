/* 统计核心单元测试: 北京时段边界 + 四桶 × 双模型 × 双时段价格 + 幂等 */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { EventEmitter } = require('node:events')
const { Readable } = require('node:stream')

const stats = require('../gateway-stats.cjs')

/** 构造北京 local 时间的 UTC 毫秒时间戳(Asia/Shanghai = UTC+8)。 */
function bjTime(y, m, d, h, min = 0, s = 0) {
  return Date.UTC(y, m - 1, d, h, min, s) - stats.BJ_OFFSET_MS
}

test('北京时段边界: 9:00 含 / 12:00 不含 / 14:00 含 / 18:00 不含', () => {
  assert.equal(stats.beijingHour(bjTime(2026, 1, 1, 9, 0)), 9)
  assert.equal(stats.periodOfHour(9), 'peak')
  assert.equal(stats.periodOfHour(12), 'off')
  assert.equal(stats.periodOfHour(14), 'peak')
  assert.equal(stats.periodOfHour(18), 'off')
  assert.equal(stats.beijingDate(bjTime(2026, 1, 1, 23, 59)), '2026-01-01')
  // 北京时间 0 点 = UTC 前一日 16 点, 日期归属北京自然日
  assert.equal(stats.beijingDate(bjTime(2026, 1, 1, 0, 0)), '2026-01-01')
})

test('周末全天按谷时计费，工作日仍按峰谷边界', () => {
  assert.equal(stats.isWeekendDate('2026-08-22'), true) // 周六
  assert.equal(stats.isWeekendDate('2026-08-23'), true) // 周日
  assert.equal(stats.isWeekendDate('2026-08-24'), false) // 周一
  assert.equal(stats.periodOfDateHour('2026-08-22', 9), 'off')
  assert.equal(stats.periodOfDateHour('2026-08-23', 14), 'off')
  assert.equal(stats.periodOfDateHour('2026-08-24', 9), 'peak')
  assert.equal(stats.eventKey(bjTime(2026, 8, 22, 10)).period, 'off')
})

test('四桶 × 双模型 × 双时段价格断言(元/百万 tokens)', () => {
  const cases = [
    // [model, period, bucketKey, tokens, expectedCost]
    ['deepseek-v4-flash', 'peak', 'input', 1e6, 3.0],
    ['deepseek-v4-flash', 'peak', 'cacheRead', 1e6, 0.10],
    ['deepseek-v4-flash', 'peak', 'cacheWrite', 1e6, 3.0],
    ['deepseek-v4-flash', 'peak', 'output', 1e6, 9.0],
    ['deepseek-v4-flash', 'off', 'input', 1e6, 1.5],
    ['deepseek-v4-flash', 'off', 'cacheRead', 1e6, 0.05],
    ['deepseek-v4-flash', 'off', 'cacheWrite', 1e6, 1.5],
    ['deepseek-v4-flash', 'off', 'output', 1e6, 4.5],
    ['deepseek-v4-pro', 'peak', 'input', 1e6, 9.0],
    ['deepseek-v4-pro', 'peak', 'cacheRead', 1e6, 0.30],
    ['deepseek-v4-pro', 'peak', 'cacheWrite', 1e6, 9.0],
    ['deepseek-v4-pro', 'peak', 'output', 1e6, 27.0],
    ['deepseek-v4-pro', 'off', 'input', 1e6, 4.5],
    ['deepseek-v4-pro', 'off', 'cacheRead', 1e6, 0.15],
    ['deepseek-v4-pro', 'off', 'cacheWrite', 1e6, 4.5],
    ['deepseek-v4-pro', 'off', 'output', 1e6, 13.5],
  ]
  for (const [model, period, key, tokens, expected] of cases) {
    const bucket = stats.emptyBucket()
    const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
    usage[key] = tokens
    stats.addUsage(bucket, model, period, usage)
    assert.equal(bucket[key], tokens, `${model}/${period}/${key} tokens`)
    assert.ok(Math.abs(bucket.cost - expected) < 1e-9, `${model}/${period}/${key}: ${bucket.cost} != ${expected}`)
  }
})

test('addUsage 忽略非法 usage, 未知模型费用为 0 但 token 照记', () => {
  const b = stats.emptyBucket()
  stats.addUsage(b, 'unknown-model', 'peak', { input: 100, output: -5, cacheRead: NaN, cacheWrite: 20 })
  assert.equal(b.input, 100)
  assert.equal(b.cacheWrite, 20)
  assert.equal(b.output, 0)
  assert.equal(b.cost, 0)
})

test('deepseek-v4.1-flash(当前默认模型名)按 deepseek-v4-flash 同价计费', () => {
  const flash = stats.pricesFor('deepseek-v4-flash')
  assert.ok(flash)
  assert.equal(stats.pricesFor('deepseek-v4.1-flash'), flash)
  assert.equal(stats.pricesFor('deepseek-v4.1-flash-expires-on-0910'), flash)
  // 未定价的第三方/实验模型与原型键都不能命中价格表
  assert.equal(stats.pricesFor('deepseek-flash'), null)
  assert.equal(stats.pricesFor('kimi-k3'), null)
  assert.equal(stats.pricesFor('constructor'), null)
  assert.equal(stats.pricesFor('toString'), null)

  const usage = { input: 1e6, cacheRead: 1e6, cacheWrite: 1e6, output: 1e6 }
  const aliasBucket = stats.emptyBucket()
  stats.addUsage(aliasBucket, 'deepseek-v4.1-flash', 'peak', usage)
  const baseBucket = stats.emptyBucket()
  stats.addUsage(baseBucket, 'deepseek-v4-flash', 'peak', usage)
  assert.ok(aliasBucket.cost > 0)
  assert.equal(aliasBucket.cost, baseBucket.cost)
  // token 四桶一致, 仅费用来自同价档位
  assert.deepEqual({ ...aliasBucket, cost: 0 }, { ...baseBucket, cost: 0 })
})

test('StatsStore 用 deepseek-v4.1-flash 计入非零费用, 未知模型费用 0 且计数', () => {
  const dir = path.join(os.tmpdir(), 'dsh-remote-stats-test-' + crypto.randomBytes(6).toString('hex'))
  const store = new stats.StatsStore(dir)
  const t = bjTime(2026, 12, 11, 10, 0) // 工作日高峰
  const event = (seq, model) => ({
    type: 'assistant/message', seq, time: t,
    data: {
      usage: { inputTokens: 1e6, cacheReadTokens: 1e6, cacheWriteTokens: 1e6, outputTokens: 1e6 },
      message: { source: { model } },
    },
  })
  try {
    assert.equal(store.processEvent('s1', event(0, 'deepseek-v4.1-flash')).processed, true)
    const bucket = store._loadDay('2026-12-11').hours[10]['deepseek-v4.1-flash']
    // flash 高峰: 输入 3 + 缓存读 0.10 + 缓存写 3 + 输出 9
    assert.equal(bucket.cost, 3 + 0.1 + 3 + 9)
    assert.equal(store.unknownModels.size, 0)

    assert.equal(store.processEvent('s2', event(0, 'deepseek-flash')).processed, true)
    const unknown = store._loadDay('2026-12-11').hours[10]['deepseek-flash']
    assert.equal(unknown.cost, 0)
    assert.equal(unknown.input, 1e6)
    assert.equal(store.unknownModels.get('deepseek-flash'), 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


test('summarizeDay 按北京小时归入 peak/off', () => {
  const day = {
    date: '2026-01-01',
    hours: {
      9: { m: { input: 10, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0.001 } },
      12: { m: { input: 20, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0.002 } },
      14: { m: { input: 40, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0.004 } },
      18: { m: { input: 80, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0.008 } },
    },
  }
  const s = stats.summarizeDay(day)
  assert.equal(s.peak.input, 50)
  assert.equal(s.off.input, 100)
  assert.equal(s.total.input, 150)
})

test('StatsStore 幂等: 同 seq 重复不重复计费, 稀疏 seq 全部聚合', () => {
  const dir = path.join(os.tmpdir(), 'dsh-remote-stats-test-' + crypto.randomBytes(6).toString('hex'))
  const store = new stats.StatsStore(dir)
  const ev = (seq, time, model = 'deepseek-v4-pro') => ({
    type: 'assistant/message',
    seq,
    time,
    data: {
      usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 10, cacheWriteTokens: 5 },
      message: { source: { model } },
    },
  })
  const t = bjTime(2026, 8, 17, 10, 0) // 高峰, 且在定价生效日之后
  const r1 = store.processEvent('s1', ev(0, t))
  assert.equal(r1.processed, true)
  const r2 = store.processEvent('s1', ev(0, t))
  assert.equal(r2.skip, true)
  // usage 事件之间隔着 tool/step 等事件占用的 seq, 相邻两条 usage 的 seq 不连续, 必须全部聚合。
  const r4 = store.processEvent('s1', ev(4, t))
  assert.equal(r4.processed, true)
  assert.equal(r4.gap, false)
  const r7 = store.processEvent('s1', ev(7, t))
  assert.equal(r7.processed, true)
  assert.equal(r7.gap, false)
  // 已处理过的 seq 与游标之前的旧 seq 都只当重复。
  assert.equal(store.processEvent('s1', ev(7, t)).skip, true)
  assert.equal(store.processEvent('s1', ev(5, t)).skip, true)

  const day = store._loadDay('2026-08-17')
  const bucket = day.hours[10]['deepseek-v4-pro']
  assert.equal(bucket.input, 3000)
  assert.equal(bucket.output, 300)
  assert.equal(bucket.cacheRead, 30)
  assert.equal(bucket.cacheWrite, 15)
  // pro peak: input 3000/1e6*9 + output 300/1e6*27 + cacheRead 30/1e6*0.30 + cacheWrite 15/1e6*9
  const expectedCost = 3000 / 1e6 * 9 + 300 / 1e6 * 27 + 30 / 1e6 * 0.30 + 15 / 1e6 * 9
  assert.ok(Math.abs(bucket.cost - expectedCost) < 1e-12)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('StatsStore 周末峰时小时仍使用谷时价格并汇总到 off', () => {
  const dir = path.join(os.tmpdir(), 'dsh-remote-stats-test-' + crypto.randomBytes(6).toString('hex'))
  const store = new stats.StatsStore(dir)
  store.processEvent('weekend', {
    type: 'assistant/message', seq: 0, time: bjTime(2026, 8, 22, 10, 0),
    data: { usage: { inputTokens: 1e6, outputTokens: 1e6 }, message: { source: { model: 'deepseek-v4-flash' } } },
  })
  const day = store._loadDay('2026-08-22')
  const bucket = day.hours[10]['deepseek-v4-flash']
  assert.equal(bucket.cost, 1.5 + 4.5)
  // 模拟 rc.1 已用峰时价格落盘的周末历史记录，查询时也必须按新规则纠正。
  bucket.cost = 3.0 + 9.0
  store._saveDay(day)
  const totals = stats.summarizeDay(day)
  assert.equal(totals.peak.input, 0)
  assert.equal(totals.off.input, 1e6)
  assert.equal(totals.off.cost, 1.5 + 4.5)
  const detail = store.detail('2026-08-22')
  assert.equal(detail.hours[10].period, 'off')
  assert.equal(detail.hours[10].models['deepseek-v4-flash'].cost, 1.5 + 4.5)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('StatsStore 定价生效日前事件推进游标, 生效后首条事件正常计费', () => {
  const dir = path.join(os.tmpdir(), 'dsh-remote-stats-test-' + crypto.randomBytes(6).toString('hex'))
  const store = new stats.StatsStore(dir)
  const event = (seq, time, input) => ({
    type: 'assistant/message',
    seq,
    time,
    data: {
      usage: { inputTokens: input, outputTokens: 0 },
      message: { source: { model: 'deepseek-v4-flash' } },
    },
  })
  const beforePricing = store.processEvent('s1', event(0, bjTime(2026, 8, 16, 12), 100))
  assert.equal(beforePricing.processed, false)
  assert.equal(beforePricing.gap, false)
  const firstPriced = store.processEvent('s1', event(1, bjTime(2026, 8, 17, 10), 200))
  assert.equal(firstPriced.processed, true)
  assert.equal(store._loadDay('2026-08-17').hours[10]['deepseek-v4-flash'].input, 200)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('StatsStore 创建时固定各自的 DSH_HOME，异步重扫不跟随后续宿主', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-stats-roots-'))
  const before = process.env.DSH_HOME
  t.after(() => {
    if (before === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = before
    fs.rmSync(dir, {recursive:true,force:true})
  })
  function fixture(name) {
    process.env.DSH_HOME = path.join(dir, name)
    const sessions = path.join(process.env.DSH_HOME, 'sessions', 'same-id')
    fs.mkdirSync(sessions, {recursive:true})
    const file = path.join(sessions,'session.jsonl.zstd')
    fs.writeFileSync(file, '')
    const store = new stats.StatsStore(path.join(dir,'stats',name))
    store.scanFile = async target => { assert.equal(target,file); return {processed:1} }
    return store
  }
  const first = fixture('a'), second = fixture('b')
  for (const store of [first, second]) assert.deepEqual(await store.scanAll(), {files:1,processed:1})
})

test('StatsStore 扫描 zstd 时隐藏 Windows 控制台窗口', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-stats-zstd-'))
  const file = path.join(dir, 'project', 'session-1', 'session.jsonl.zstd')
  const calls = []
  try {
    const store = new stats.StatsStore(path.join(dir, 'store'), {
      spawn(...args) {
        calls.push(args)
        const child = new EventEmitter()
        child.stdout = Readable.from([])
        setImmediate(() => child.emit('close', 0))
        return child
      },
    })
    const result = await store.scanFile(file)
    assert.equal(result.processed, 0)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0][0], 'zstd')
    assert.deepEqual(calls[0][1], ['-dc', file])
    assert.deepEqual(calls[0][2], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('StatsStore summary/detail 日期窗口与 24 小时结构', () => {
  const dir = path.join(os.tmpdir(), 'dsh-remote-stats-test-' + crypto.randomBytes(6).toString('hex'))
  const store = new stats.StatsStore(dir)
  store.processEvent('s1', {
    type: 'assistant/message', seq: 0, time: bjTime(2026, 8, 17, 15, 0),
    data: { usage: { inputTokens: 1e6, outputTokens: 1e6 }, message: { source: { model: 'deepseek-v4-flash' } } },
  })
  const detail = store.detail('2026-08-17')
  assert.equal(detail.hours.length, 24)
  assert.equal(detail.hours[15].period, 'peak')
  assert.equal(detail.hours[15].models['deepseek-v4-flash'].cost, 3.0 + 9.0)
  const summary = store.summary(3)
  assert.ok(summary.length >= 1)
  assert.equal(summary[summary.length - 1].date, stats.beijingDate(Date.now()))
  assert.ok(summary[0].date >= stats.PRICING_START_DATE)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('StatsStore 读取多帧 zstd: 逐帧解压、跨帧行拼接、坏行只跳过',
  { skip: typeof zlib.zstdCompressSync !== 'function' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-stats-multiframe-'))
    const file = path.join(dir, 'project', 'session-multi', 'session.v4.jsonl.zstd')
    const t = bjTime(2026, 8, 17, 10, 0)
    const line = obj => JSON.stringify(obj) + '\n'
    const usage = (seq, input, output) => line({
      type: 'assistant/message', seq, time: t,
      data: { usage: { inputTokens: input, outputTokens: output } },
    })
    const splitEvent = usage(4, 1000, 100)
    const cut = Math.floor(splitEvent.length / 2)
    // DSH v4 实际形态: 首帧只有 header, 之后每个持久批次一帧; 这里再故意把一行切成两帧。
    const chunks = [
      line({ type: 'session', id: 'session-multi', version: 4 }),
      line({ type: 'request/header', seq: 0, time: t, data: { config: { model: 'deepseek-v4-flash' } } }),
      splitEvent.slice(0, cut),
      splitEvent.slice(cut),
      usage(7, 500, 50),
      '{"broken":\n',
    ]
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, Buffer.concat(chunks.map(chunk => zlib.zstdCompressSync(Buffer.from(chunk)))))
      const store = new stats.StatsStore(path.join(dir, 'store'))
      const result = await store.scanFile(file)
      assert.equal(result.error, undefined)
      assert.equal(result.processed, 2)
      assert.equal(result.parseErrors, 1)
      assert.equal(result.decodeErrors, 0)
      // 跨帧拼回来的 assistant/message 用 request/header 的模型兜底
      const bucket = store._loadDay('2026-08-17').hours[10]['deepseek-v4-flash']
      assert.equal(bucket.input, 1500)
      assert.equal(bucket.output, 150)
      assert.equal(store._cursor('session-multi').lastSeq, 7)
      // 重复扫描不重复计数
      assert.equal((await store.scanFile(file)).processed, 0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

test('StatsStore 跳过误匹配/损坏的 zstd 帧起点, 已完整帧照常读取',
  { skip: typeof zlib.zstdCompressSync !== 'function' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-stats-magic-'))
    const file = path.join(dir, 'project', 'session-magic', 'session.v4.jsonl.zstd')
    const event = JSON.stringify({
      type: 'assistant/message', seq: 3, time: bjTime(2026, 8, 17, 10, 0),
      data: { usage: { inputTokens: 42 }, message: { source: { model: 'deepseek-v4-flash' } } },
    }) + '\n'
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const good = zlib.zstdCompressSync(Buffer.from(event))
      // 第二帧帧头损坏: 该候选帧解压失败要跳过, 不能拖累前面已完整的帧, 也不能整文件失败。
      const broken = Buffer.from(good)
      broken[4] = 0xff
      fs.writeFileSync(file, Buffer.concat([good, broken]))
      const store = new stats.StatsStore(path.join(dir, 'store'))
      const result = await store.scanFile(file)
      assert.equal(result.error, undefined)
      assert.equal(result.processed, 1)
      assert.ok(result.decodeErrors >= 1)
      assert.equal(store._loadDay('2026-08-17').hours[10]['deepseek-v4-flash'].input, 42)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
