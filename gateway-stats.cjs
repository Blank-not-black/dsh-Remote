/* DSH Remote 统计核心 —— 零依赖
 *
 * 事件来源:
 *   - 插件进程实时监听 DSH 'session/event' (assistant/message + usage) -> POST /stats/ingest
 *   - 网关扫描 ~/.dsh/sessions 下的 session.jsonl.zstd 历史回填(启动全量 + 定期增量)
 *
 * 聚合:
 *   time(UTC 毫秒) -> Asia/Shanghai(固定 UTC+8, 无夏令时) -> 日 × 小时 × 模型
 *   时段: 工作日高峰 9:00-12:00 / 14:00-18:00(含起点, 不含终点), 周末全天空闲
 *   四桶: input(未缓存输入) / cacheRead(缓存命中读) / cacheWrite(缓存写) / output(输出)
 *
 * 存储:
 *   ~/.dsh-remote/stats/days/YYYY-MM-DD.json   按天一个文件, 内含 hours
 *   ~/.dsh-remote/stats/cursors.json           每个 session 已处理的最大 seq(幂等游标)
 *
 * 费用: 固定价格表(元 / 百万 tokens), v2 将改为可配置。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const readline = require('node:readline')
const zlib = require('node:zlib')

// DSH v4 的会话日志是"多个独立 zstd frame 顺序拼接"(一个 header 帧 + 每个持久批次一帧)。
// 流式解压器只解第一帧, 之后会报 ZSTD_error_prefix_unknown, 所以必须按帧魔数逐帧解压。
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function logGeneration(file) {
  const match = /^session(?:\.v([1-9]\d*))?\.jsonl(?:\.zstd)?$/.exec(path.basename(file))
  return match && Number.isSafeInteger(Number(match[1] || 0)) ? Number(match[1] || 0) : null
}

// V3 preserves message IDs, times and usage while renumbering durable seqs.
function usageIdentity(event) {
  return JSON.stringify([event.data?.message?.id || '', event.time, normalizeUsage(event)])
}

// ---------- 固定价格表(v1 硬编码; v2 将改为配置文件/环境变量) ----------
// 时段判定: 工作日北京时间 9:00-12:00 与 14:00-18:00 为高峰(含起点不含终点)，周末全天谷时
const PEAK_HOURS = [[9, 12], [14, 18]]
const PRICES = {
  'deepseek-v4-flash': {
    inputCacheHit: { peak: 0.10, off: 0.05 },
    inputMiss: { peak: 3.0, off: 1.5 },
    output: { peak: 9.0, off: 4.5 },
  },
  'deepseek-v4-pro': {
    inputCacheHit: { peak: 0.30, off: 0.15 },
    inputMiss: { peak: 9.0, off: 4.5 },
    output: { peak: 27.0, off: 13.5 },
  },
}
// 缓存写入按未命中输入价计费(DeepSeek 缓存写入以未命中输入计费)
const BUCKET_PRICE_KEY = {
  input: 'inputMiss',
  cacheRead: 'inputCacheHit',
  cacheWrite: 'inputMiss',
  output: 'output',
}
// 模型名别名 -> 价格表主键。只收录能确定与已有条目同档同价的名字:
//   - DSH 当前默认模型名是 deepseek-v4.1-flash, 价格按 deepseek-v4-flash 计;
//   - deepseek-v4.1-flash-expires-on-0910 是同一档位的日期后缀变体。
// 第三方/实验模型(deepseek-flash、deepseek-v4-flash-vision-exp、kimi-k3、glm-5.3、
// kimi-k3.1-pro 等)价格未知, 不在此猜价, 统计照记 token、费用为 0。
const MODEL_PRICE_ALIASES = {
  'deepseek-v4.1-flash': 'deepseek-v4-flash',
  'deepseek-v4.1-flash-expires-on-0910': 'deepseek-v4-flash',
}

const BJ_OFFSET_MS = 8 * 3600 * 1000
// 定价生效日(北京时间): 2026-08-17 零点更新, 此前的 token 不计入费用统计
const PRICING_START_DATE = '2026-08-17'
const DAYS_DIR = 'days'
const CURSORS_FILE = 'cursors.json'

function pad2(n) { return String(n).padStart(2, '0') }

/** UTC 毫秒 -> 北京小时(0-23)。固定 UTC+8, 不随服务器本地时区。 */
function beijingHour(timeMs) {
  return new Date(timeMs + BJ_OFFSET_MS).getUTCHours()
}

/** UTC 毫秒 -> 北京自然日 'YYYY-MM-DD'。 */
function beijingDate(timeMs) {
  const d = new Date(timeMs + BJ_OFFSET_MS)
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}

/** 北京小时 -> 时段。 */
function periodOfHour(hour) {
  for (const [start, end] of PEAK_HOURS) {
    if (hour >= start && hour < end) return 'peak'
  }
  return 'off'
}

/** 北京自然日是否为周六/周日。 */
function isWeekendDate(date) {
  const parts = String(date || '').split('-').map(Number)
  if (parts.length !== 3 || parts.some(n => !Number.isInteger(n))) return false
  const day = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay()
  return day === 0 || day === 6
}

/** 北京日期 + 小时 -> 计费时段；周末全天谷时。 */
function periodOfDateHour(date, hour) {
  return isWeekendDate(date) ? 'off' : periodOfHour(hour)
}

/** 时段单价; 未定价/未知模型返回 null(统计照记 token, 费用为 0)。 */
function pricesFor(model) {
  if (typeof model !== 'string' || !model) return null
  // hasOwn 同时防住 constructor/toString 之类原型键被当模型名。
  const key = Object.hasOwn(MODEL_PRICE_ALIASES, model) ? MODEL_PRICE_ALIASES[model] : model
  return Object.hasOwn(PRICES, key) ? PRICES[key] : null
}

function emptyBucket() {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0 }
}

function addTokens(bucket, key, tokens) {
  if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0) {
    bucket[key] += tokens
  }
  return bucket
}

/** 把一个 usage 事件累计进 bucket(含费用)。 */
function addUsage(bucket, model, period, usage) {
  const prices = pricesFor(model)
  const usageObj = usage || {}
  for (const key of ['input', 'cacheRead', 'cacheWrite', 'output']) {
    const tokens = usageObj[key]
    if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) continue
    bucket[key] += tokens
    if (prices) {
      const priceKey = BUCKET_PRICE_KEY[key]
      bucket.cost += tokens / 1e6 * prices[priceKey][period]
    }
  }
  return bucket
}

/** 按当前日期规则重算 bucket 费用，兼容升级前已按工作日价格写入的周末历史数据。 */
function pricedBucket(model, period, bucket) {
  return addUsage(emptyBucket(), model, period, bucket)
}

function mergeBucket(dst, src) {
  for (const key of ['input', 'cacheRead', 'cacheWrite', 'output', 'cost']) {
    dst[key] += src[key]
  }
  return dst
}

/** 时段事件 -> 日/小时/模型聚合的 key。 */
function eventKey(timeMs) {
  const date = beijingDate(timeMs)
  const hour = beijingHour(timeMs)
  return { date, hour, period: periodOfDateHour(date, hour) }
}

/** 事件里的模型: 优先 message.source.model。 */
function eventModel(event) {
  try {
    const m = event?.data?.message?.source?.model
    if (typeof m === 'string' && m) return m
  } catch {}
  return ''
}

function normalizeUsage(event) {
  const u = event?.data?.usage
  if (!u || typeof u !== 'object') return null
  return {
    input: typeof u.inputTokens === 'number' && Number.isFinite(u.inputTokens) ? u.inputTokens : 0,
    cacheRead: typeof u.cacheReadTokens === 'number' && Number.isFinite(u.cacheReadTokens) ? u.cacheReadTokens : 0,
    cacheWrite: typeof u.cacheWriteTokens === 'number' && Number.isFinite(u.cacheWriteTokens) ? u.cacheWriteTokens : 0,
    output: typeof u.outputTokens === 'number' && Number.isFinite(u.outputTokens) ? u.outputTokens : 0,
  }
}

/** 汇总一天(hours) -> peak/off/total。 */
function summarizeDay(day) {
  const peak = emptyBucket()
  const off = emptyBucket()
  for (const hourStr of Object.keys(day?.hours || {})) {
    const hour = Number(hourStr)
    const period = periodOfDateHour(day?.date, hour)
    const target = period === 'peak' ? peak : off
    for (const model of Object.keys(day.hours[hourStr] || {})) {
      mergeBucket(target, pricedBucket(model, period, day.hours[hourStr][model]))
    }
  }
  const total = emptyBucket()
  mergeBucket(total, peak)
  mergeBucket(total, off)
  return { peak, off, total }
}

function dayTotals(day) {
  const s = summarizeDay(day)
  return s
}

function tokenKeyName(key) {
  return { input: 'input', cacheRead: 'cacheRead', cacheWrite: 'cacheWrite', output: 'output' }[key] || key
}

/** 统计存储: 单文件按天 + 游标。写操作由网关单进程调用, 内部用同步队列串行化。 */
class StatsStore {
  constructor(dir, options = {}) {
    this.dir = dir || path.join(os.homedir(), '.dsh-remote', 'stats')
    // Keep the scanner bound to the same data root for the life of this store.
    this.sessionsRoot = path.resolve(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'sessions')
    this.daysDir = path.join(this.dir, DAYS_DIR)
    this.cursorsFile = path.join(this.dir, CURSORS_FILE)
    this.spawn = typeof options.spawn === 'function' ? options.spawn : spawn
    this.cursors = null
    // 未定价模型 -> usage 事件数。便于发现价格表缺项; 进程内累计, 不落盘。
    this.unknownModels = new Map()
    this.queue = Promise.resolve()
    fs.mkdirSync(this.daysDir, { recursive: true })
  }

  /** 记录未定价模型(统计照记 token, 费用为 0)。 */
  _noteUnknownModel(model) {
    if (!pricesFor(model)) this.unknownModels.set(model, (this.unknownModels.get(model) || 0) + 1)
  }

  _dayFile(date) { return path.join(this.daysDir, `${date}.json`) }

  _loadDay(date) {
    try {
      return JSON.parse(fs.readFileSync(this._dayFile(date), 'utf8'))
    } catch {
      return { date, hours: {} }
    }
  }

  _saveDay(day) {
    const file = this._dayFile(day.date)
    const tmp = file + '.tmp'
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(day))
    fs.renameSync(tmp, file)
  }

  _loadCursors() {
    if (this.cursors) return this.cursors
    try {
      this.cursors = JSON.parse(fs.readFileSync(this.cursorsFile, 'utf8'))
    } catch {
      this.cursors = {}
    }
    return this.cursors
  }

  _saveCursors() {
    const tmp = this.cursorsFile + '.tmp'
    fs.mkdirSync(path.dirname(this.cursorsFile), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(this.cursors))
    fs.renameSync(tmp, this.cursorsFile)
  }

  _cursor(sessionId) {
    const c = this._loadCursors()
    const cur = c[sessionId]
    if (cur && typeof cur.lastSeq === 'number') return cur
    return null
  }

  _setCursor(sessionId, lastSeq, generation) {
    const c = this._loadCursors()
    c[sessionId] = { ...c[sessionId], lastSeq, updatedAt: Date.now(), ...(generation == null ? {} : { generation }) }
    this._saveCursors()
  }

  /** 在串行队列里执行统计写操作。 */
  _enqueue(fn) {
    const run = this.queue.then(fn)
    this.queue = run.catch(() => {})
    return run
  }

  /**
   * 处理单个 session 事件(已过滤为 assistant/message 且 usage 有效)。
   * DSH v4 的 seq 是整场会话事件的全局计数器: 实时投递只发 assistant/message,
   * 它前后还有 tool/call、step/*、job/* 等事件占号, 所以相邻两条 usage 的 seq 通常不连续
   * (冷启动游标为空时, 首条 usage 的 seq 往往已经很大)。
   * 因此 seq > 游标一律接受, 只有 seq <= 游标才代表重复; 连续 seq 的 gap 判定只适用于
   * 旧格式(v0-v3)日志, 不再用于实时事件。
   * - seq <= cursor: 重复, 跳过
   * - seq > cursor: 正常聚合并推进游标
   */
  processEvent(sessionId, event, fallbackModel) {
    const seq = typeof event.seq === 'number' ? event.seq : -1
    const time = typeof event.time === 'number' ? event.time : Date.now()
    const usage = normalizeUsage(event)
    if (!usage || seq < 0) return { processed: false, gap: false, skip: true }
    const cur = this._cursor(sessionId)
    const lastSeq = cur ? cur.lastSeq : -1
    if (seq <= lastSeq) return { processed: false, gap: false, skip: true }

    const model = eventModel(event) || fallbackModel || 'unknown'
    this._noteUnknownModel(model)
    const { date, hour, period } = eventKey(time)
    if (date < PRICING_START_DATE) {
      // 定价生效日前的事件不计费，但必须推进游标；否则生效日后的第一条事件会被误判为 gap。
      this._setCursor(sessionId, seq)
      return { processed: false, gap: false, skip: true }
    }
    const day = this._loadDay(date)
    const hourBucket = day.hours[hour] || (day.hours[hour] = {})
    const modelBucket = hourBucket[model] || (hourBucket[model] = emptyBucket())
    addUsage(modelBucket, model, period, usage)
    this._saveDay(day)
    this._setCursor(sessionId, seq)
    return { processed: true, gap: false, skip: false }
  }

  /** 串行化版本(HTTP ingest 用)。 */
  ingestEvent(sessionId, event, fallbackModel) {
    return this._enqueue(() => this.processEvent(sessionId, event, fallbackModel))
  }

  /**
   * 扫描一个会话文件, 从游标后顺序处理。返回处理的事件数。
   * .zstd 优先用 Node 内置 zstd 逐帧解压(兼容 DSH v4 多帧拼接), 无原生 zstd 时回退系统 zstd -dc;
   * 非 zstd 文件直接按行读(项目约束: 不新增 npm 运行时依赖)。
   */
  scanFile(file, onProgress) {
    return this._enqueue(() => this._scanFile(file, onProgress))
  }

  /** 返回 buffer 中全部 zstd 帧魔数候选起点(压缩数据里也可能偶然命中, 由解码失败+合并下一候选排除)。 */
  _frameStarts(buf) {
    const starts = []
    let index = buf.indexOf(ZSTD_MAGIC)
    while (index !== -1) {
      starts.push(index)
      index = buf.indexOf(ZSTD_MAGIC, index + 1)
    }
    return starts
  }

  /**
   * 解析一行 JSONL 并交给 visit; JSON 坏行只计数并跳过, 不让整个文件失败。
   * 每处理 500 行让出一次事件循环, 避免大文件长时间阻塞网关。
   */
  async _visitLine(line, visit, stats) {
    if (!line.trim()) return
    let event
    try {
      event = JSON.parse(line)
    } catch {
      stats.parseErrors += 1
      return
    }
    if (Number.isSafeInteger(event.seq)) visit(event)
    if (++stats.lines % 500 === 0) await new Promise(resolve => setImmediate(resolve))
  }

  /** 逐行消费一个可读流(非 zstd 文件与 zstd CLI 回退路径共用)。 */
  async _readLines(input, visit, stats) {
    const rl = readline.createInterface({ input })
    try {
      for await (const line of rl) await this._visitLine(line, visit, stats)
    } finally {
      rl.close()
      input.destroy()
    }
  }

  /**
   * 消费一段已解压字节, 返回未完成的尾行 Buffer。
   * 帧边界可能切在行中间(甚至 UTF-8 多字节字符中间), 所以按字节保留尾行, 与下一帧拼接后再解析。
   */
  async _consumeDecoded(chunk, carry, visit, stats) {
    const data = carry.length ? Buffer.concat([carry, chunk]) : chunk
    const lastBreak = data.lastIndexOf(0x0a)
    if (lastBreak === -1) return data
    for (const line of data.subarray(0, lastBreak + 1).toString('utf8').split('\n')) {
      await this._visitLine(line, visit, stats)
    }
    return data.subarray(lastBreak + 1)
  }

  /**
   * 原生多帧 zstd 读取: 读入压缩文件后按魔数扫描帧起点, 对每个候选帧区间解压。
   * 区间边界若是压缩数据里偶然出现的魔数, 解压会失败, 此时把边界合并到再下一个候选重试。
   * 一次只持有一帧的解压结果, 不把整份解压文本堆进内存。
   */
  async _readZstdFrames(file, visit, stats) {
    const buf = await fs.promises.readFile(file)
    const starts = this._frameStarts(buf)
    if (!starts.length) throw new Error('zstd-frame-not-found')
    let carry = Buffer.alloc(0)
    let cursor = 0
    while (cursor < starts.length) {
      let decoded = null
      let consumedTo = starts.length
      for (let next = cursor + 1; next <= starts.length; next++) {
        const end = next < starts.length ? starts[next] : buf.length
        try {
          const out = zlib.zstdDecompressSync(buf.subarray(starts[cursor], end))
          // DSH 不会写空帧; 解出 0 字节说明是从误匹配的魔数起解的假帧。
          if (!out.length) continue
          decoded = out
          consumedTo = next
          break
        } catch {}
      }
      if (decoded === null) {
        // 无法从该候选解出帧: 大概率是压缩数据里误匹配的魔数/损坏的尾部, 跳过继续。
        stats.decodeErrors += 1
        cursor += 1
        continue
      }
      carry = await this._consumeDecoded(decoded, carry, visit, stats)
      cursor = consumedTo
      if (cursor % 64 === 0) await new Promise(resolve => setImmediate(resolve))
    }
    // 文件末尾没有换行时, 最后一行仍要参与解析。
    if (carry.length) await this._visitLine(carry.toString('utf8'), visit, stats)
  }

  /**
   * 逐行读取会话日志, 返回 { lines, parseErrors, decodeErrors }。
   * - .zstd: 优先原生逐帧解压(DSH v4 多帧拼接); 无原生 zstd 时回退 zstd -dc。
   * - 非 zstd: 直接按行读。
   */
  async _readLog(file, visit) {
    const stats = { lines: 0, parseErrors: 0, decodeErrors: 0 }
    if (!file.endsWith('.zstd')) {
      await this._readLines(fs.createReadStream(file), visit, stats)
      return stats
    }
    // 注入的 spawn 走 CLI 路径(便于测试); 真实运行时优先原生 zstd。
    if (this.spawn === spawn && typeof zlib.zstdDecompressSync === 'function') {
      await this._readZstdFrames(file, visit, stats)
      return stats
    }
    const child = this.spawn('zstd', ['-dc', file], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const childResult = new Promise(resolve => {
      child.once('close', code => resolve({ code }))
      child.once('error', error => resolve({ error }))
    })
    child.on('error', error => child.stdout.destroy(error))
    try {
      await this._readLines(child.stdout, visit, stats)
      const result = await childResult
      if (result.error) throw result.error
      if (result.code !== 0) throw new Error('zstd-decompression-failed')
    } finally {
      child.stdout.destroy()
      child.kill?.()
    }
    return stats
  }

  async _scanFile(file, onProgress) {
    const sessionId = path.basename(path.dirname(file))
    const cur = this._cursor(sessionId)
    const generation = logGeneration(file) ?? 0
    const migrated = cur && generation !== (cur.generation ?? 0)
    let lastSeq = migrated ? -1 : (cur?.lastSeq ?? -1)
    let processed = 0
    let currentModel = ''
    const dirtyDays = new Map()
    const counted = new Map()
    const readStats = { lines: 0, parseErrors: 0, decodeErrors: 0 }
    const mergeReadStats = stats => {
      readStats.lines += stats.lines
      readStats.parseErrors += stats.parseErrors
      readStats.decodeErrors += stats.decodeErrors
    }
    try {
      if (migrated) {
        // Read the preserved predecessor before advancing to a renumbered log.
        // Missing predecessor is an explicit error, never a blind double count.
        const names = await fs.promises.readdir(path.dirname(file))
        const previous = names.find(name => logGeneration(name) === (cur.generation ?? 0))
        if (!previous) throw new Error('stats-migration-source-missing')
        mergeReadStats(await this._readLog(path.join(path.dirname(file), previous), event => {
          if (event.seq <= cur.lastSeq && event.type === 'assistant/message' && normalizeUsage(event)) {
            const key = usageIdentity(event)
            counted.set(key, (counted.get(key) || 0) + 1)
          }
        }))
      }
      mergeReadStats(await this._readLog(file, event => {
        if (event.type === 'request/header' && event.data?.config?.model) currentModel = event.data.config.model
        if (event.type === 'request/context' && event.data?.model) currentModel = event.data.model
        // DSH v4 的 seq 是整场会话事件的全局计数器, usage 事件只占其中稀疏的一部分;
        // 游标只表示"已处理到哪个 seq", 不能依赖 seq 连续, 因此只跳过 <= 游标的重复事件。
        if (event.seq <= lastSeq) return
        lastSeq = event.seq
        if (event.type !== 'assistant/message') return
        const usage = normalizeUsage(event)
        if (!usage) return
        const key = usageIdentity(event)
        if (counted.get(key)) { counted.set(key, counted.get(key) - 1); return }
        const model = eventModel(event) || currentModel || 'unknown'
        this._noteUnknownModel(model)
        const { date, hour, period } = eventKey(event.time)
        if (date < PRICING_START_DATE) return
        // Stage detached buckets: a failed read must not mutate cached totals.
        const day = dirtyDays.get(date) || JSON.parse(JSON.stringify(this._loadDay(date)))
        dirtyDays.set(date, day)
        const hourBucket = day.hours[hour] || (day.hours[hour] = {})
        addUsage(hourBucket[model] || (hourBucket[model] = emptyBucket()), model, period, usage)
        processed++
      }))
      if ([...counted.values()].some(count => count > 0)) throw new Error('stats-migration-usage-mismatch')
      for (const day of dirtyDays.values()) this._saveDay(day)
      if (lastSeq >= 0) this._setCursor(sessionId, lastSeq, generation)
      if (onProgress) onProgress({ sessionId, processed })
      return { sessionId, processed, parseErrors: readStats.parseErrors, decodeErrors: readStats.decodeErrors }
    } catch (error) {
      return { sessionId, processed: 0, error: error.code || error.message }
    }
  }

  /** 扫描 ~/.dsh/sessions 下全部 session.jsonl.zstd。 */
  async scanAll(sessionsRoot, onProgress) {
    const root = sessionsRoot || this.sessionsRoot
    let files = []
    try {
      const walk = async (dir) => {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true })
        const logs = entries.filter(ent => ent.isFile() && logGeneration(ent.name) !== null)
          .sort((a, b) => logGeneration(b.name) - logGeneration(a.name) || a.name.localeCompare(b.name))
        if (logs.length) files.push(path.join(dir, logs[0].name))
        for (const ent of entries) {
          if (ent.isDirectory()) await walk(path.join(dir, ent.name))
        }
      }
      await walk(root)
    } catch (err) {
      console.warn('[stats] 扫描会话目录失败: ' + (err.message || err))
      return { files: 0, processed: 0 }
    }
    let processed = 0
    const errors = []
    // 串行扫描, 避免大量并发 zstd 子进程
    for (const file of files) {
      const out = await this.scanFile(file, onProgress)
      processed += out.processed || 0
      if (out.error) errors.push({ sessionId: out.sessionId, error: out.error })
    }
    return { files: files.length, processed, ...(errors.length ? { errors } : {}) }
  }

  summary(days) {
    const n = Math.max(1, Math.min(Number(days) || 7, 90))
    const out = []
    // 查询窗口起点: 不早于定价生效日(生效日之前不统计)
    const today = beijingDate(Date.now())
    const startD = new Date(Date.now() + BJ_OFFSET_MS)
    startD.setUTCDate(startD.getUTCDate() - (n - 1))
    const windowStart = `${startD.getUTCFullYear()}-${pad2(startD.getUTCMonth() + 1)}-${pad2(startD.getUTCDate())}`
    const first = windowStart > PRICING_START_DATE ? windowStart : PRICING_START_DATE
    const [fy, fm, fd] = first.split('-').map(Number)
    for (let cur = Date.UTC(fy, fm - 1, fd); ; cur += 86400_000) {
      const date = beijingDate(cur)
      if (date > today) break
      const day = this._loadDay(date)
      const s = dayTotals(day)
      const byModel = {}
      for (const hourStr of Object.keys(day.hours || {})) {
        const period = periodOfDateHour(date, Number(hourStr))
        for (const [model, bucket] of Object.entries(day.hours[hourStr])) {
          const m = byModel[model] || (byModel[model] = { peak: emptyBucket(), off: emptyBucket(), total: emptyBucket() })
          const priced = pricedBucket(model, period, bucket)
          mergeBucket(m[period], priced)
          mergeBucket(m.total, priced)
        }
      }
      out.push({ date, ...s, byModel })
    }
    return out
  }

  detail(date) {
    // 生效日前不返回统计(页面会展示空态与生效日提示)
    const effective = date >= PRICING_START_DATE ? date : PRICING_START_DATE
    const day = this._loadDay(effective)
    const hours = []
    for (let hour = 0; hour < 24; hour++) {
      const period = periodOfDateHour(effective, hour)
      const models = {}
      const total = emptyBucket()
      for (const [model, bucket] of Object.entries(day.hours[hour] || {})) {
        models[model] = pricedBucket(model, period, bucket)
        mergeBucket(total, models[model])
      }
      hours.push({ hour, period, models, total })
    }
    return { date: effective, pricingStart: PRICING_START_DATE, hours }
  }
}

module.exports = {
  BJ_OFFSET_MS,
  PRICING_START_DATE,
  PEAK_HOURS,
  PRICES,
  MODEL_PRICE_ALIASES,
  pricesFor,
  beijingHour,
  beijingDate,
  periodOfHour,
  isWeekendDate,
  periodOfDateHour,
  emptyBucket,
  addUsage,
  pricedBucket,
  summarizeDay,
  dayTotals,
  eventKey,
  eventModel,
  normalizeUsage,
  StatsStore,
}
