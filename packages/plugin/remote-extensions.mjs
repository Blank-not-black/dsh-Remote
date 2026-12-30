/**
 * Remote UI v1（实验）宿主运行时、HTTP 处理器与内置参考扩展。
 * Node >= 18，仅使用内置模块（node:crypto、node:os、node:buffer 等）；无 eval/Function、
 * 无第三方依赖、不读取任意文件或外部 URL。
 *
 * 导出
 * ----
 * createRemoteExtensions(options = {}) -> runtime
 *   options:
 *     owner                 归属标签（1..128 字符，默认 'plugin'）；普通注册的 source 为
 *                           'plugin'（runtime owner 恰为 'builtin' 时除外）；内置扩展始终为 'builtin'。
 *     publishBridge         默认 true：把 runtime 发布到 globalThis[Symbol.for('dsh-remote.remote-ui.v1')]
 *                           供 remote-extension-sdk.mjs 查找；dispose 时恢复先前值。
 *     randomId              页面 ID 生成器，默认 () => crypto.randomUUID()；必须返回唯一且合法 ID。
 *     now                   时钟（毫秒），默认 Date.now，用于回执 TTL、generatedAt 与内置 sampledAt。
 *     authorize             async ({action, identity:{scope,readOnly}, extensionId, ...}) => boolean
 *                           | {allow:boolean,reason?}；可选宿主策略扩展点。返回 false 拒绝（list 中隐藏
 *                           该扩展，其余操作 403 permission-denied）。不能绕过只读设备的写拒绝。
 *                           插件入口传入 createExtensionPolicy，第三方按 profile 明确授权。独立嵌入方
 *                           需自行提供策略，未传策略时只执行设备只读、归属与协议检查。
 *     pageTtlMs             空闲页面保留时长，默认 15 分钟。maxPages 默认 128，maxPagesPerScope 默认 16。
 *     requestTtlMs          幂等回执缓存 TTL，默认 10 分钟。
 *     requestCacheLimit     回执缓存数量上限，默认 500（淘汰最旧）。
 *     cacheSweepIntervalMs  回执定期清理间隔，默认 60000；0 关闭定时器（仍按需惰性清理）。
 *     eventBufferLimit      每页 state.patch 缓冲上限，默认 64（淘汰最旧；缺失区间由 gap 表达）。
 *     maxWaitMs             events 长轮询等待上限，默认 20000。
 *     maxResourceBytes      单资源大小上限，默认 262144（256 KiB）。
 *   runtime 方法（除 register/closePage/dispose 外均为 async，返回与 HTTP 成功响应同形的对象；
 *   协议/鉴权失败抛 RemoteUiError，由 HTTP 层或嵌入方映射）：
 *     register(manifest, handlers, options?) -> handle {extensionId, emit(change), dispose()}
 *       manifest 由 validateManifest 校验并绑定 runtime.source；重复 ID 抛 duplicate-extension。
 *       handlers = { render(ctx), methods|actions: { [method](ctx, params) }, resources?: { [id](ctx) }, resource? }
 *       methods 与 actions 互为别名，只能给一个；未在清单声明的方法绝不调用；声明了但未实现的
 *       方法在 action 时返回 HTTP 500 method-unavailable。extra handlers 被忽略。
 *       handle.emit(change) 同步：change 为非空普通对象，键值替换 state.remote 的顶层键；
 *       对所有存活页面各产生一次 revision+1 与 state.patch，返回 true；旧/失效句柄返回 false（no-op）。
 *       非法 change 抛 RemoteUiError 且不改任何页面；合并后超预算则整体不应用并抛 snapshot-too-large。
 *       handle.dispose() 同步幂等：移除扩展、使页面/旧句柄失效、取消 events 等待者、清理其回执。
 *     list(identity?) -> {ok:true,schema:'remote-ui',protocol:'dsh-remote-extensions',versions:[1],extensions,generatedAt}
 *       仅列已启用且运行中的扩展；不调用 render/methods；按 extensionId 排序。runtime.dispose 后返回空列表。
 *     manifest(idOrQuery, identity?) -> {ok:true,manifest}
 *     render(body, identity?) -> {ok:true,page}
 *       body={extensionId,entry?,protocolVersion?,capabilities?,context?,pageId?}。
 *       capabilities 省略时跳过必需能力检查（供内部/测试）；提供数组时缺 manifest.required 返回 400
 *       capability-unsupported（details.missing）。entry 缺省 'plugins'。
 *       新实例 revision=1；已有 pageId 仅当同设备作用域+同扩展+同注册代次时返回当前权威快照副本，
 *       不重新调用 handler（刷新不采样、不产生副作用）；未知/他人/跨扩展 pageId 404 page-not-found。
 *       context（仅 workspaceId/sessionId）固定到实例；后续 action 忽略/拒绝 context 字段，变更 context
 *       的刷新请求 400 context-mismatch。pageId 默认从 randomId 生成，不接受客户端指定新 ID。
 *     action(body, identity?) -> receipt
 *       body={extensionId,pageId,requestId,expectedRevision,method,params}。
 *       HTTP 200 回执 {ok:true,requestId,extensionId,pageId,status,revision,result?,error?}；
 *       status ∈ completed|processing|rejected|failed。handler 返回普通值→completed result=值；
 *       返回 {status?,result?,error?,remote?} 时按控制回执处理（普通对象若含 status/result/error/remote
 *       任一键即按控制回执解释，要返回同名数据的普通对象请包在 {result:...} 内）。
 *       ctx.emit 仅向同设备、入口和上下文的本扩展页面发送变更（每页各 revision+1 的 state.patch）；
 *       返回的 remote（非空）在 handler 返回后仅合并进当前页面的 state.remote（再 revision+1）。两者同时出现
 *       会产生两个连续补丁，回执 revision 为最终值。失败/拒绝/处理中不应用 remote。
 *       handler 抛出 RemoteUiError 保留其 code/message 为 failed 回执；
 *       其它异常脱敏为 {code:'handler-failed',message:'操作执行失败。'}（HTTP 200 failed，无栈）。
 *       幂等键=scope+extensionId+pageId+requestId：同 method/规范化 params 重放返回缓存完整回执且不再调用
 *       handler/emit；不同 method/params 返回 409 request-id-conflict。缓存 TTL 与数量上限见 options。
 *       expectedRevision 必须为非负安全整数且等于当前 revision，否则 409 revision-conflict（details.currentRevision）。
 *       只读设备调用 effect:'write' 返回 403 read-only-device；未知/未声明方法 404 unknown-method；
 *       参数不合 400 invalid-params。同页 action 通过 promise 队列串行，锁内再次校验缓存与修订。
 *     events(query, identity?, {signal}?) -> {ok:true,extensionId,pageId,revision,events,gap?,timeout?}
 *       sinceRevision 必填非负整数；wait 0..maxWaitMs（超过截断）。读取缓冲中 revision>sinceRevision 的补丁；
 *       sinceRevision 超前或早于仍保留的最旧补丁时返回 gap:true,events:[]（绝不返回不连续补丁），客户端应重新
 *       render。wait>0 且当前无事件时挂起，直到新补丁/超时（timeout:true）或扩展/运行时停用撤销
 *       （分别拒绝 page-not-found/runtime-disposed）；signal 中止或 HTTP 连接关闭时拒绝 request-aborted。
 *       打补丁、超时、停用/撤销、dispose 均清理 timer/listener/waiter。初版没有独立的 undo 动作或异步流式
 *       processing 队列：状态变更来自 render 快照、handle.emit / ctx.emit 与 action 返回的 remote。
 *     closePage({extensionId,pageId}, identity?) 关闭当前作用域的页面，等待已开始的操作收尾。
 *     status(query, identity?) -> {ok:true,found:true,receipt} | {ok:true,found:false,status:'unknown'}
 *       仅同设备作用域内且仍存活的页面可查；未找到/过期/他人/已停用一律 found:false，不泄露存在性。
 *     resource(query, identity?) -> {mime,data:Buffer,bytes,cacheControl:'no-store'}
 *       仅当 extensionId+pageId 归属当前设备作用域时，调用 handlers.resources[id]（否则 handlers.resource(ctx,id)）；
 *       资源 ID 仅允许 [A-Za-z0-9][A-Za-z0-9._-]{0,63} 且不含 ".."，不接受路径/URL。MIME 白名单：
 *       image/png|jpeg|webp|gif|avif、text/plain、application/json、application/octet-stream；
 *       data 支持 Buffer/TypedArray/ArrayBuffer/字符串。超 maxResourceBytes 413 resource-too-large；
 *       未声明 404 resource-not-found；MIME/数据非法 500 invalid-resource。
 *     dispose() 幂等：清空扩展/页面/回执/定时器，取消全部等待者（runtime-disposed），恢复全局桥。
 *   runtime.handle(req, res) -> Promise<void>：完整的 /api/extensions/<action> HTTP 处理器，自行读体、
 *   写 JSON/二进制响应，始终带 cache-control:no-store 与 x-content-type-options:nosniff；不向调用方抛错。
 *   路径容错任意前缀后的 /api/extensions/<action>（含 /remote/api/extensions/... 与 /api/extensions/...）。
 *   GET list|manifest|events|status|resource；POST render|action|close。错误方法 405 method-not-allowed + allow。
 *   POST 仅接受 application/json（415），body≤65536 字节（413 body-too-large），坏 JSON 400 invalid-json。
 *   身份来自网关注入的 x-dsh-remote-ext-device / x-dsh-remote-ext-readonly（'1' 只读）；缺失 device 头
 *   仅回退到嵌入式作用域 local:embedded（网关注入时不会缺失）。错误统一 {ok:false,code,message?,field?,...}。
 *   认证/授权发生在网关；本运行时假定只有网关会调用它，不校验网关令牌、不读取 Cookie。
 *
 * registerBuiltinExtensions(runtime) -> handle（同步）
 *   在 runtime 上注册内置参考扩展 example.monitor:panel（source 'builtin'、entries ['plugins']、
 *   permissions ['monitor.read']、方法 sample effect read）。真实读取 os.cpus() 时间差（首次/无差值时以
 *   开机以来平均占用率兜底并四舍五入，0..100 整数）与 os.freemem()/os.totalmem() 内存占用率。
 *   无后台定时器；仅 render/sample 时采样。重复调用抛 duplicate-extension；runtime.dispose 后注册抛
 *   runtime-disposed。返回同一 runtime.register 形态的句柄，供测试/停用。
 *
 * 说明：这是实验性宿主核心；第三方进程隔离与真实 DSH 宿主服务发现仍待接入。插件与本运行时同进程，
 * 清单权限是声明与网关策略输入，不等于系统级沙箱。SDK（remote-extension-sdk.mjs）仅经全局桥转交，
 * 不伪造插件身份或来源。
 */

import { createHash, randomUUID } from 'node:crypto'
import os from 'node:os'
import {
  REMOTE_UI_VERSION,
  REMOTE_UI_SCHEMA,
  REMOTE_EXTENSIONS_PROTOCOL,
  REMOTE_EXTENSIONS_VERSIONS,
  REMOTE_UI_BRIDGE_KEY,
  REMOTE_UI_LIMITS,
  REMOTE_UI_ENTRIES,
  REMOTE_UI_PATTERNS,
  RemoteUiError,
  isRemoteUiError,
  isPlainObject,
  validateManifest,
  validatePageDefinition,
  validateMethodParams,
  validateRequestId,
  validateRemoteChanges,
  validateJsonData,
  stableStringify,
  jsonByteLength,
  clonePlainData,
} from './remote-ui-protocol.mjs'

const BUILTIN_EXTENSION_ID = 'example.monitor:panel'
// device:<id> 与 gateway.js remoteExtensionScope 的 id 语法（字母数字开头，可含 _ -）保持一致；
// 另外接受函数式主机 id 常见字符 . 与 :。内部嵌入默认作用域为 local:embedded。
const DEVICE_SCOPE_RE = /^(?:device:[A-Za-z0-9][A-Za-z0-9._:\-_]{0,127}|shared:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|admin:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|local:[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/
const RESOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const RECEIPT_ERROR_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const REQUEST_METHOD_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const ROUTE_METHODS = Object.freeze({
  list: 'GET',
  manifest: 'GET',
  render: 'POST',
  action: 'POST',
  close: 'POST',
  events: 'GET',
  status: 'GET',
  resource: 'GET',
})
const RESOURCE_MIME_TYPES = new Map([
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/webp', 'image/webp'],
  ['image/gif', 'image/gif'],
  ['image/avif', 'image/avif'],
  ['text/plain', 'text/plain; charset=utf-8'],
  ['application/json', 'application/json; charset=utf-8'],
  ['application/octet-stream', 'application/octet-stream'],
])
const BUILTIN_CAPABILITIES_REQUIRED = Object.freeze(['layout.basic', 'display.stat', 'action.call'])
const BUILTIN_CAPABILITIES_OPTIONAL = Object.freeze(['home.card', 'draw.canvas', 'motion.basic'])
const BUILTIN_MANIFEST = Object.freeze({
  extensionId: BUILTIN_EXTENSION_ID,
  name: '主机监控',
  version: '0.1.0',
  description: '读取本机 CPU 与内存占用率的只读参考面板。',
  protocols: [1],
  entries: ['plugins'],
  required: [...BUILTIN_CAPABILITIES_REQUIRED],
  optional: [...BUILTIN_CAPABILITIES_OPTIONAL],
  permissions: ['monitor.read'],
  methods: [{ id: 'sample', effect: 'read', permission: 'monitor.read', params: {} }],
})
const FORBIDDEN_DETAIL_KEYS = new Set(['ok', 'code', 'message', 'field', '__proto__', 'constructor', 'prototype'])
const runtimeInternals = new WeakMap()
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

function toIsoString(ms) {
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

function encodeErrorPayload(error) {
  const payload = { ok: false, code: error.code, message: error.message }
  if (error.field !== undefined) payload.field = String(error.field)
  if (isPlainObject(error.details)) {
    for (const key of Object.keys(error.details)) {
      if (FORBIDDEN_DETAIL_KEYS.has(key)) continue
      payload[key] = error.details[key]
    }
  }
  return payload
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined
  let value
  if (hasOwn(headers, name)) value = headers[name]
  else {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name) {
        value = headers[key]
        break
      }
    }
  }
  if (Array.isArray(value)) return value[0]
  return value
}

function normalizeScope(scope) {
  if (typeof scope !== 'string' || !DEVICE_SCOPE_RE.test(scope)) {
    throw new RemoteUiError('invalid-device-scope', '设备作用域无效。', { status: 403, field: 'scope' })
  }
  return scope
}

/** identity 可为省略（内嵌默认作用域）、作用域字符串或 {scope, readOnly}。 */
function normalizeIdentity(identity) {
  if (identity === undefined || identity === null) return Object.freeze({ scope: 'local:embedded', readOnly: false })
  if (typeof identity === 'string') return Object.freeze({ scope: normalizeScope(identity), readOnly: false })
  if (!isPlainObject(identity)) {
    throw new RemoteUiError('invalid-identity', 'identity 必须为作用域字符串或 {scope, readOnly} 对象。', { status: 400, field: 'identity' })
  }
  const rawScope = identity.scope !== undefined ? identity.scope : identity.deviceScope !== undefined ? identity.deviceScope : identity.device !== undefined ? identity.device : 'local:embedded'
  if (typeof rawScope !== 'string') throw new RemoteUiError('invalid-device-scope', '设备作用域无效。', { status: 403, field: 'scope' })
  const scope = normalizeScope(rawScope)
  let rawReadOnly = false
  if (identity.readOnly !== undefined) rawReadOnly = identity.readOnly
  else if (identity.readonly !== undefined) rawReadOnly = identity.readonly
  if (typeof rawReadOnly !== 'boolean') {
    throw new RemoteUiError('invalid-identity', 'identity.readOnly 必须为布尔值。', { status: 400, field: 'readOnly' })
  }
  return Object.freeze({ scope, readOnly: rawReadOnly })
}

function identityFromHeaders(headers) {
  const device = headerValue(headers, 'x-dsh-remote-ext-device')
  const readonly = headerValue(headers, 'x-dsh-remote-ext-readonly')
  let scope = 'local:embedded'
  if (device !== undefined && device !== null && device !== '') {
    if (typeof device !== 'string') throw new RemoteUiError('invalid-device-scope', '设备作用域无效。', { status: 403, field: 'scope' })
    scope = normalizeScope(device)
  }
  let readOnly = false
  if (readonly === '1') readOnly = true
  else if (readonly === undefined || readonly === null || readonly === '' || readonly === '0') readOnly = false
  else throw new RemoteUiError('invalid-request', 'x-dsh-remote-ext-readonly 头只能为 "1" 或 "0"。', { status: 400, field: 'headers' })
  return Object.freeze({ scope, readOnly })
}

function positiveInteger(value, fallback, name) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} 必须为正安全整数`)
  return value
}

function nonNegativeInteger(value, fallback, name) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${name} 必须为非负安全整数`)
  return value
}

function isResponseGone(res) {
  return !res || res.writableEnded === true || res.destroyed === true || res.closed === true
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (isResponseGone(res)) return false
  let body
  try {
    body = JSON.stringify(payload)
  } catch {
    status = 500
    body = JSON.stringify({ ok: false, code: 'internal-error', message: '服务器内部错误。' })
  }
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body, 'utf8')),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  }
  try {
    res.writeHead(status, headers)
    res.end(body)
    return true
  } catch {
    return false
  }
}

function sendBinary(res, result) {
  if (isResponseGone(res)) return false
  const headers = {
    'content-type': result.mime,
    'content-length': String(result.bytes),
    'cache-control': result.cacheControl || 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
  }
  try {
    res.writeHead(200, headers)
    res.end(result.data)
    return true
  } catch {
    return false
  }
}

function parseQueryString(query) {
  const search = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
  return queryFromSearchParams(search)
}

function queryFromSearchParams(searchParams) {
  const output = {}
  for (const key of searchParams.keys()) {
    if (hasOwn(output, key)) throw new RemoteUiError('invalid-query', `查询参数 "${key}" 重复。`, { status: 400, field: key })
    output[key] = searchParams.get(key)
  }
  return output
}

/** 将 URLSearchParams / 查询字符串 / 普通对象规范成无重复键的对象（保留字符串值）。 */
function normalizeQuery(query) {
  if (query === undefined || query === null) return {}
  if (typeof query === 'string') return parseQueryString(query)
  if (typeof URLSearchParams !== 'undefined' && query instanceof URLSearchParams) return queryFromSearchParams(query)
  if (isPlainObject(query)) {
    const output = {}
    for (const key of Object.keys(query)) {
      const value = query[key]
      if (Array.isArray(value)) {
        if (value.length !== 1) throw new RemoteUiError('invalid-query', `查询参数 "${key}" 重复。`, { status: 400, field: key })
        output[key] = value[0]
      } else {
        output[key] = value
      }
    }
    return output
  }
  throw new RemoteUiError('invalid-query', '查询参数格式无效。', { status: 400, field: 'query' })
}

function missingParameter(field) {
  throw new RemoteUiError('missing-parameter', `缺少 ${field} 参数。`, { status: 400, field })
}

function queryString(query, field, pattern, invalidCode, label) {
  const value = query[field]
  if (value === undefined || value === null || value === '') missingParameter(field)
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new RemoteUiError(invalidCode, `${label || field} 参数格式无效。`, { status: 400, field })
  }
  return value
}

function parseQueryNonNegativeInt(value, field, code) {
  let number
  if (typeof value === 'number') number = value
  else if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) number = Number(value)
  else number = Number.NaN
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new RemoteUiError(code, `${field} 必须为非负安全整数。`, { status: 400, field })
  }
  return number
}

function readBodyFieldString(body, field, pattern, invalidCode, label) {
  const value = body[field]
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new RemoteUiError(invalidCode, `${label || field} 缺失或格式无效。`, { status: 400, field })
  }
  return value
}

function assertRequestFields(body, allowed, label) {
  if (!isPlainObject(body)) throw new RemoteUiError('invalid-request', `${label} 请求体必须为普通对象。`, { status: 400, field: 'body' })
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw new RemoteUiError('invalid-request', `不支持的请求字段 "${key}"。`, { status: 400, field: key })
  }
}

// ---------------------------------------------------------------------------
// 内置监控采样（真实 os 数据）
// ---------------------------------------------------------------------------

function clampPercent(value) {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value)))
}

export function createCpuSampler() {
  let previous = null
  return function sampleCpu() {
    let cpus
    try {
      cpus = typeof os.cpus === 'function' ? os.cpus() : []
    } catch {
      cpus = []
    }
    let idle = 0
    let total = 0
    if (Array.isArray(cpus)) {
      for (const cpu of cpus) {
        const times = cpu && cpu.times
        if (!times) continue
        const idleTime = Number(times.idle) || 0
        idle += idleTime
        total += (Number(times.user) || 0) + (Number(times.nice) || 0) + (Number(times.sys) || 0) + idleTime + (Number(times.irq) || 0)
      }
    }
    let percent = 0
    if (total > 0) {
      if (previous && total > previous.total) {
        // 两次采样之间的 CPU 时间差：Windows 与其它平台的 ticks 都来自 os.cpus()。
        const totalDelta = total - previous.total
        const idleDelta = Math.max(0, idle - previous.idle)
        percent = ((totalDelta - idleDelta) / totalDelta) * 100
      } else {
        // 首次采样（或计数器回绕/无增量）时没有可用的时间差，以开机以来平均占用率兜底。
        percent = ((total - idle) / total) * 100
      }
      previous = { idle, total }
    }
    return clampPercent(percent)
  }
}

export function measureMemoryPercent() {
  try {
    const total = typeof os.totalmem === 'function' ? Number(os.totalmem()) : 0
    const free = typeof os.freemem === 'function' ? Number(os.freemem()) : Number.NaN
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) return 0
    return clampPercent(((total - Math.min(Math.max(free, 0), total)) / total) * 100)
  } catch {
    return 0
  }
}

function createBuiltinHandlers(now) {
  const sampleCpu = createCpuSampler()
  function measure() {
    return { cpu: sampleCpu(), memory: measureMemoryPercent() }
  }
  function definition(metrics, entry) {
    return {
      meta: { id: 'overview', title: '主机监控', entry },
      theme: { accent: '$primary' },
      state: { remote: { cpu: metrics.cpu, memory: metrics.memory }, local: { details: false } },
      components: {
        Metric: {
          props: ['label', 'value'],
          body: {
            type: 'Card',
            children: [
              { type: 'Stat', label: '{{props.label}}', value: '{{props.value}}%' },
            ],
          },
        },
      },
      body: {
        type: 'Column',
        style: { padding: 16, gap: 12 },
        children: [
          {
            type: 'Grid',
            columns: { compact: 1, medium: 2, expanded: 2 },
            children: [
              { type: 'Metric', props: { label: 'CPU', value: { bind: 'remote.cpu' } } },
              { type: 'Metric', props: { label: '内存', value: { bind: 'remote.memory' } } },
            ],
          },
          { type: 'Button', text: '显示说明', onClick: { action: 'showDetails' } },
          { type: 'Text', visible: { bind: 'local.details' }, text: '占用率来自本次采样。' },
          { type: 'Button', text: '刷新', onClick: { action: 'refresh' } },
        ],
      },
      actions: {
        showDetails: { type: 'set', target: 'local.details', value: true },
        refresh: { type: 'call', method: 'sample', params: {} },
      },
    }
  }
  return {
    render(ctx) {
      return definition(measure(), ctx && ctx.entry === 'plugins' ? ctx.entry : 'plugins')
    },
    methods: {
      sample() {
        const metrics = measure()
        return {
          remote: { cpu: metrics.cpu, memory: metrics.memory },
          result: { sampledAt: toIsoString(now()) },
        }
      },
    },
  }
}

// ---------------------------------------------------------------------------
// 运行时
// ---------------------------------------------------------------------------

// Only the host reads grants. An unscoped grant never forwards client-supplied
// workspace/session identifiers. Scoped grants project just the approved keys.
export function createExtensionPolicy(readGrants) {
  function matching(identity, extensionId, version) {
    if (!identity.scope.startsWith('device:')) return []
    let rows
    try { rows = readGrants() } catch { return [] }
    if (!Array.isArray(rows)) return []
    return rows.filter(g => isPlainObject(g) && g.scope === identity.scope && g.extensionId === extensionId &&
      g.version === version && isPlainObject(g.context) && Object.entries(g.context).every(([key, value]) =>
        ['workspaceId','sessionId'].includes(key) && typeof value === 'string' && value.length > 0))
  }
  return {
    requirePageMethod: true,
    selectContext(identity, registration, supplied) {
      if (registration.source === 'builtin') return {}
      const grants = matching(identity, registration.extensionId, registration.manifest.version)
      const match = grants.filter(g => Object.entries(g.context).every(([key, value]) => supplied[key] === value))
        .sort((a,b) => Object.keys(b.context).length - Object.keys(a.context).length)[0]
      if (!match) throw new RemoteUiError('permission-denied', '未授权此设备或页面上下文。', { status: 403 })
      return { ...match.context }
    },
    authorize({ action, identity, extensionId, version, source, context, method, effect, resourceId }) {
      if (source === 'builtin') return extensionId === BUILTIN_EXTENSION_ID && (!method || (method === 'sample' && effect === 'read'))
      return matching(identity, extensionId, version).some(g => {
        if (action === 'list' || action === 'manifest') return true
        if (!context || stableStringify(context) !== stableStringify(g.context)) return false
        if (action === 'resource') return Array.isArray(g.resources) && g.resources.includes(resourceId)
        if (action === 'action' || (action === 'status' && method)) {
          return isPlainObject(g.methods) && hasOwn(g.methods, method) && g.methods[method] === effect &&
            !(effect === 'write' && identity.readOnly)
        }
        return ['render','events','status'].includes(action)
      })
    },
  }
}

/** 创建宿主运行时。嵌入测试可注入时钟和授权策略，插件入口必须传入主机策略。 */
export function createRemoteExtensions(options = {}) {
  if (options === null || options === undefined) options = {}
  if (typeof options !== 'object' || Array.isArray(options)) throw new TypeError('createRemoteExtensions options 必须为对象')
  const owner = options.owner === undefined ? 'plugin' : options.owner
  if (typeof owner !== 'string' || !owner.trim() || owner.length > REMOTE_UI_LIMITS.maxNameLength || /[\u0000-\u001f\u007f]/.test(owner)) {
    throw new TypeError(`owner 必须为 1..${REMOTE_UI_LIMITS.maxNameLength} 字符且不含控制字符的字符串`)
  }
  const randomId = options.randomId === undefined ? () => randomUUID() : options.randomId
  if (typeof randomId !== 'function') throw new TypeError('randomId 必须为函数')
  const now = options.now === undefined ? () => Date.now() : options.now
  if (typeof now !== 'function') throw new TypeError('now 必须为函数')
  const authorize = options.authorize
  if (authorize !== undefined && typeof authorize !== 'function') throw new TypeError('authorize 必须为函数')
  const publishBridge = options.publishBridge !== false
  const pageTtlMs = positiveInteger(options.pageTtlMs, 15 * 60 * 1000, 'pageTtlMs')
  const maxPages = positiveInteger(options.maxPages, 128, 'maxPages')
  const maxPagesPerScope = positiveInteger(options.maxPagesPerScope, 16, 'maxPagesPerScope')
  const requestTtlMs = positiveInteger(options.requestTtlMs, 10 * 60 * 1000, 'requestTtlMs')
  const requestCacheLimit = positiveInteger(options.requestCacheLimit, 500, 'requestCacheLimit')
  const eventBufferLimit = positiveInteger(options.eventBufferLimit, 64, 'eventBufferLimit')
  const maxWaitMs = positiveInteger(options.maxWaitMs, 20000, 'maxWaitMs')
  const maxResourceBytes = positiveInteger(options.maxResourceBytes, REMOTE_UI_LIMITS.maxResourceBytes, 'maxResourceBytes')
  const cacheSweepIntervalMs = nonNegativeInteger(options.cacheSweepIntervalMs, 60000, 'cacheSweepIntervalMs')

  /** @type {Map<string, any>} */
  const extensions = new Map()
  /** @type {Map<string, any>} */
  const pagesById = new Map()
  /** @type {Map<string, {fingerprint:string,receipt:any,expiresAt:number,extensionId:string}>} */
  const receipts = new Map()
  const pendingPageIds = new Map()
  const defaultSource = owner === 'builtin' ? 'builtin' : 'plugin'
  let disposed = false
  let generation = 0
  let sweepTimer = null
  let previousBridge
  let runtime

  function ensureActive() {
    if (disposed) throw new RemoteUiError('runtime-disposed', 'Remote UI 运行时已关闭。', { status: 410 })
  }

  // ---- 回执缓存 ----
  function sweepReceipts() {
    const current = now()
    for (const [key, entry] of receipts) {
      if (entry.expiresAt <= current) receipts.delete(key)
    }
  }
  function receiptKey(scope, extensionId, pageId, requestId) {
    return `${scope}\u0000${extensionId}\u0000${pageId}\u0000${requestId}`
  }
  function requestFingerprint(method, params) {
    return createHash('sha256').update(stableStringify({ method, params })).digest('hex')
  }
  function lookupReceipt(key) {
    const entry = receipts.get(key)
    if (!entry) return null
    if (entry.expiresAt <= now()) {
      receipts.delete(key)
      return null
    }
    return entry
  }
  function storeReceipt(key, entry) {
    sweepReceipts()
    receipts.delete(key)
    while (receipts.size >= requestCacheLimit) {
      const oldest = receipts.keys().next().value
      if (oldest === undefined) break
      receipts.delete(oldest)
    }
    receipts.set(key, entry)
  }
  if (cacheSweepIntervalMs > 0) {
    sweepTimer = setInterval(() => {
      try {
        sweepReceipts()
        sweepPages()
      } catch {
        /* 清理失败不影响请求路径，下次惰性清理会重试 */
      }
    }, cacheSweepIntervalMs)
    if (typeof sweepTimer.unref === 'function') sweepTimer.unref()
  }

  // ---- 授权扩展点 ----
  async function isAllowed(action, identity, extra = {}) {
    if (!authorize) return true
    let decision
    try {
      decision = await authorize(Object.freeze({
        action,
        identity: Object.freeze({ scope: identity.scope, readOnly: identity.readOnly }),
        ...extra,
        source: extensions.get(extra.extensionId)?.source,
        version: extensions.get(extra.extensionId)?.manifest.version,
      }))
    } catch (error) {
      if (isRemoteUiError(error)) {
        if (error.status >= 400 && error.status <= 599) throw error
        throw new RemoteUiError(error.code, error.message, { status: 403, field: error.field })
      }
      throw new RemoteUiError('authorize-failed', '扩展访问授权检查失败。', { status: 500 })
    }
    if (decision === true) return true
    if (isPlainObject(decision) && decision.allow === true) return true
    return false
  }
  function permissionDenied() {
    return new RemoteUiError('permission-denied', '当前设备无权访问该扩展操作。', { status: 403 })
  }

  // ---- 页面查找/生命周期 ----
  function pageGone() {
    return new RemoteUiError('page-not-found', '页面实例不存在或已失效。', { status: 404, field: 'pageId' })
  }
  function sweepPages() {
    const cutoff = now() - pageTtlMs
    for (const page of pagesById.values()) {
      // Preserve active work through normal idle expiry, but do not retain a stuck
      // handler forever after its client disappears. Abort is cooperative.
      const grace = page.pending.size ? Math.max(pageTtlMs, 30 * 60 * 1000) : 0
      if (page.lastUsed <= cutoff - grace) shutdownPage(page, pageGone())
    }
  }
  function reservePage(scope) {
    sweepPages()
    let count = 0
    for (const page of pagesById.values()) if (page.scope === scope) count++
    for (const owner of pendingPageIds.values()) if (owner === scope) count++
    if (count >= maxPagesPerScope || pagesById.size + pendingPageIds.size >= maxPages) {
      throw new RemoteUiError('page-limit', '打开的扩展页面过多，请先关闭旧页面。', { status: 429 })
    }
    const id = allocatePageId()
    pendingPageIds.set(id, scope)
    return id
  }
  function closePage(body, identity) {
    ensureActive()
    assertRequestFields(body, new Set(['extensionId','pageId']), 'close')
    const id = readBodyFieldString(body, 'extensionId', REMOTE_UI_PATTERNS.extensionId, 'invalid-request')
    const pageId = readBodyFieldString(body, 'pageId', REMOTE_UI_PATTERNS.pageId, 'invalid-page-id')
    const page = getOwnedPage(requireRegistration(id), pageId, normalizeIdentity(identity))
    page.closing = true
    cancelWaitersForPage(page, pageGone())
    if (!page.pending.size) shutdownPage(page, pageGone())
    return { ok:true }
  }
  function requireRegistration(extensionId) {
    const registration = extensions.get(extensionId)
    if (!registration || !registration.active) {
      throw new RemoteUiError('extension-not-found', '扩展不存在或未启用。', { status: 404, field: 'extensionId' })
    }
    return registration
  }
  function getOwnedPage(registration, pageId, identity) {
    sweepPages()
    if (extensions.get(registration.extensionId) !== registration || !registration.active) {
      throw new RemoteUiError('extension-not-found', '扩展不存在或未启用。', { status: 404, field: 'extensionId' })
    }
    const page = pagesById.get(pageId)
    if (!page || !page.alive || page.closing || page.extensionId !== registration.extensionId || page.registration !== registration || page.scope !== identity.scope) {
      throw new RemoteUiError('page-not-found', '页面实例不存在或已失效。', { status: 404, field: 'pageId' })
    }
    page.lastUsed = now()
    return page
  }

  function wakeWaiters(page) {
    for (const waiter of [...page.waiters]) {
      if (page.waiters.has(waiter)) waiter.onPatch()
    }
  }

  function computeEvents(page, sinceRevision) {
    const current = page.revision
    if (sinceRevision === current) return { events: [], revision: current }
    if (sinceRevision > current) return { events: [], revision: current, gap: true }
    if (page.events.length === 0) return { events: [], revision: current, gap: true }
    const earliestBase = page.events[0].baseRevision
    if (sinceRevision < earliestBase) return { events: [], revision: current, gap: true }
    const events = []
    for (const patch of page.events) {
      if (patch.revision > sinceRevision) events.push(clonePlainData(patch))
    }
    if (events.length === 0 || events[0].baseRevision !== sinceRevision) {
      return { events: [], revision: current, gap: true }
    }
    return { events, revision: current }
  }

  function eventsEnvelope(page, result) {
    const response = {
      ok: true,
      extensionId: page.extensionId,
      pageId: page.pageId,
      revision: result.revision,
      events: result.events || [],
    }
    if (result.gap) response.gap = true
    if (result.timeout) response.timeout = true
    return response
  }

  function eventsImmediate(page, sinceRevision) {
    return eventsEnvelope(page, computeEvents(page, sinceRevision))
  }

  function waitForEvents(page, sinceRevision, waitMs, signal) {
    if (signal && signal.aborted) {
      return Promise.reject(new RemoteUiError('request-aborted', '请求已取消。', { status: 499 }))
    }
    return new Promise((resolve, reject) => {
      let settled = false
      let timer = null
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        page.waiters.delete(waiter)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      const finish = result => {
        if (settled) return
        settled = true
        cleanup()
        resolve(eventsEnvelope(page, result))
      }
      const fail = error => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const onAbort = () => fail(new RemoteUiError('request-aborted', '请求已取消。', { status: 499 }))
      const waiter = {
        onPatch() {
          finish(computeEvents(page, sinceRevision))
        },
        onCancel(error) {
          fail(error)
        },
      }
      page.waiters.add(waiter)
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        finish({ events: [], revision: page.revision, timeout: true })
      }, waitMs)
    })
  }

  function buildNextSnapshot(page, revision, remote) {
    return {
      ...page.snapshot,
      revision,
      state: { remote, local: page.state.local },
    }
  }

  function mergeRemote(current, changes) {
    const merged = {}
    for (const key of Object.keys(current)) merged[key] = current[key]
    for (const key of Object.keys(changes)) merged[key] = changes[key]
    return merged
  }

  function commitRemoteChange(page, changes, mergedRemote) {
    const baseRevision = page.revision
    const nextRevision = baseRevision + 1
    const nextSnapshot = deepFreeze(buildNextSnapshot(page, nextRevision, mergedRemote))
    page.revision = nextRevision
    page.snapshot = nextSnapshot
    page.state = nextSnapshot.state
    const patch = deepFreeze({
      type: 'state.patch',
      extensionId: page.extensionId,
      pageId: page.pageId,
      baseRevision,
      revision: nextRevision,
      changes: clonePlainData(changes),
    })
    page.events.push(patch)
    while (page.events.length > eventBufferLimit) page.events.shift()
    wakeWaiters(page)
  }

  /**
   * 向当前注册的所有存活页面应用一次 remote 顶层键替换。
   * 先整体校验/合并/预算检查，再应用；任何一项失败都不会留下部分页面已更新的状态。
   */
  function emitChange(registration, change, origin) {
    sweepPages()
    if (origin && !origin.alive) return false
    if (disposed || !registration || !registration.active || extensions.get(registration.extensionId) !== registration) return false
    const changes = validateRemoteChanges(change)
    const livePages = [...registration.pages.values()].filter(page => page.alive && !page.closing &&
      (!origin || (origin.scope === page.scope && origin.contextKey === page.contextKey && origin.entry === page.entry)))
    if (livePages.length === 0) return true
    const prepared = []
    for (const page of livePages) {
      const merged = mergeRemote(page.state.remote, changes)
      const candidate = buildNextSnapshot(page, page.revision + 1, merged)
      if (jsonByteLength(candidate) > REMOTE_UI_LIMITS.maxSnapshotBytes) {
        throw new RemoteUiError('snapshot-too-large', `合并后的页面数据超过 ${REMOTE_UI_LIMITS.maxSnapshotBytes} 字节上限。`, {
          status: 413,
          field: 'change',
          details: { maxBytes: REMOTE_UI_LIMITS.maxSnapshotBytes },
        })
      }
      prepared.push({ page, merged })
    }
    for (const { page, merged } of prepared) commitRemoteChange(page, changes, merged)
    return true
  }

  function cancelWaitersForPage(page, error) {
    for (const waiter of [...page.waiters]) waiter.onCancel(error)
    page.waiters.clear()
  }

  function shutdownPage(page, error) {
    if (!page.alive) return
    page.alive = false
    pagesById.delete(page.pageId)
    page.registration.pages.delete(page.pageId)
    for (const [key, value] of receipts) if (value.receipt.pageId === page.pageId) receipts.delete(key)
    try {
      page.abort.abort()
    } catch {
      /* AbortController.abort 不应抛出；忽略 handler 注册的 abort 监听异常 */
    }
    cancelWaitersForPage(page, error)
    page.events = []
  }

  function disposeRegistration(registration, waiterError) {
    if (!registration.active) return
    registration.active = false
    if (extensions.get(registration.extensionId) === registration) extensions.delete(registration.extensionId)
    for (const page of [...registration.pages.values()]) shutdownPage(page, waiterError)
    registration.pages.clear()
    for (const [key, entry] of receipts) {
      if (entry.extensionId === registration.extensionId) receipts.delete(key)
    }
  }

  // ---- 注册 ----
  function registerInternal(manifest, handlers, registerOptions, trustedBuiltin, fromPackage = false) {
    ensureActive()
    if (registerOptions !== undefined && registerOptions !== null && (typeof registerOptions !== 'object' || Array.isArray(registerOptions))) {
      throw new TypeError('register options 必须为对象')
    }
    const normalized = validateManifest(manifest)
    if (normalized.extensionId.startsWith('dshui:') !== fromPackage) {
      throw new RemoteUiError('invalid-source', 'dshui 命名空间由本机页面包管理器保留。', {status:403})
    }
    let source = trustedBuiltin ? 'builtin' : defaultSource
    if (!trustedBuiltin && registerOptions && registerOptions.source !== undefined) {
      if (registerOptions.source === defaultSource) source = defaultSource
      else if (registerOptions.source === 'builtin') {
        throw new RemoteUiError('invalid-source', '扩展来源由宿主绑定，不能自报为 builtin。', { status: 403, field: 'source' })
      } else throw new RemoteUiError('invalid-source', '扩展来源无效。', { status: 400, field: 'source' })
    }
    if (extensions.has(normalized.extensionId)) {
      throw new RemoteUiError('duplicate-extension', `扩展 "${normalized.extensionId}" 已注册。`, { status: 409, field: 'extensionId' })
    }
    if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
      throw new RemoteUiError('invalid-handlers', 'handlers 必须为对象。', { status: 400, field: 'handlers' })
    }
    if (typeof handlers.render !== 'function') {
      throw new RemoteUiError('invalid-handlers', 'handlers.render 必须为函数。', { status: 400, field: 'handlers.render' })
    }
    if (handlers.methods !== undefined && handlers.actions !== undefined) {
      throw new RemoteUiError('invalid-handlers', 'handlers.methods 与 handlers.actions 只能提供一个。', { status: 400, field: 'handlers' })
    }
    const methodSource = handlers.methods !== undefined ? handlers.methods : handlers.actions
    const methodHandlers = Object.create(null)
    if (methodSource !== undefined) {
      if (!methodSource || typeof methodSource !== 'object' || Array.isArray(methodSource)) {
        throw new RemoteUiError('invalid-handlers', 'handlers.methods/actions 必须为方法表对象。', { status: 400, field: 'handlers.methods' })
      }
      for (const [name, fn] of Object.entries(methodSource)) {
        if (typeof fn !== 'function') throw new RemoteUiError('invalid-handlers', `处理函数 "${name}" 必须为函数。`, { status: 400, field: `handlers.methods.${name}` })
        if (!REQUEST_METHOD_RE.test(name)) throw new RemoteUiError('invalid-handlers', `处理方法名 "${name}" 无效。`, { status: 400, field: `handlers.methods.${name}` })
        methodHandlers[name] = fn
      }
    }
    const resources = Object.create(null)
    if (handlers.resources !== undefined) {
      if (!handlers.resources || typeof handlers.resources !== 'object' || Array.isArray(handlers.resources)) {
        throw new RemoteUiError('invalid-handlers', 'handlers.resources 必须为资源表对象。', { status: 400, field: 'handlers.resources' })
      }
      for (const [id, fn] of Object.entries(handlers.resources)) {
        if (!RESOURCE_ID_RE.test(id) || id.includes('..')) {
          throw new RemoteUiError('invalid-handlers', `资源 ID "${id}" 无效（不允许路径或 URL）。`, { status: 400, field: `handlers.resources.${id}` })
        }
        if (typeof fn !== 'function') throw new RemoteUiError('invalid-handlers', `资源处理函数 "${id}" 必须为函数。`, { status: 400, field: `handlers.resources.${id}` })
        resources[id] = fn
      }
    }
    if (handlers.resource !== undefined && typeof handlers.resource !== 'function') {
      throw new RemoteUiError('invalid-handlers', 'handlers.resource 必须为函数。', { status: 400, field: 'handlers.resource' })
    }
    const frozenManifest = deepFreeze(clonePlainData(normalized))
    const registration = {
      extensionId: normalized.extensionId,
      manifest: frozenManifest,
      source,
      companion:fromPackage ? handlers.companion : undefined,
      pageTitles:fromPackage ? handlers.pageTitles : undefined,
      handlers: Object.freeze({
        render: handlers.render,
        methods: methodHandlers,
        resources,
        resource: handlers.resource,
      }),
      pages: new Map(),
      active: true,
      generation: ++generation,
    }
    extensions.set(registration.extensionId, registration)
    return Object.freeze({
      extensionId: registration.extensionId,
      emit(change) {
        return emitChange(registration, change)
      },
      dispose() {
        if (!registration.active) return
        disposeRegistration(registration, new RemoteUiError('page-not-found', '页面实例不存在或已失效。', { status: 404, field: 'pageId' }))
      },
    })
  }

  function register(manifest, handlers, registerOptions) {
    return registerInternal(manifest, handlers, registerOptions, false)
  }

  function registerBuiltin() {
    return registerInternal(BUILTIN_MANIFEST, createBuiltinHandlers(now), { source: 'builtin' }, true)
  }

  // ---- 发现 ----
  function emptyList() {
    return {
      ok: true,
      schema: REMOTE_UI_SCHEMA,
      protocol: REMOTE_EXTENSIONS_PROTOCOL,
      versions: [...REMOTE_EXTENSIONS_VERSIONS],
      extensions: [],
      generatedAt: toIsoString(now()),
    }
  }

  function listEntry(registration) {
    const manifest = registration.manifest
    return {
      extensionId: manifest.extensionId,
      name: manifest.name,
      version: manifest.version,
      ...(manifest.description !== undefined ? { description: manifest.description } : {}),
      source: registration.source,
      entries: [...manifest.entries],
      protocols: [...manifest.protocols],
      required: [...manifest.required],
      optional: [...manifest.optional],
      permissions: [...manifest.permissions],
      methods: clonePlainData(manifest.methods),
      available: true,
    }
  }

  async function list(identity) {
    if (disposed) return emptyList()
    const actor = normalizeIdentity(identity)
    const active = [...extensions.values()].filter(registration => registration.active)
    active.sort((a, b) => (a.extensionId < b.extensionId ? -1 : a.extensionId > b.extensionId ? 1 : 0))
    const visible = []
    for (const registration of active) {
      const manifest = registration.manifest
      let allowed = false
      try {
        allowed = await isAllowed('list', actor, {
          extensionId: manifest.extensionId,
          source: registration.source,
          permissions: [...manifest.permissions],
        })
      } catch (error) {
        if (isRemoteUiError(error) && error.code === 'authorize-failed') throw error
        throw error
      }
      if (!allowed) continue
      if (disposed) throw new RemoteUiError('runtime-disposed', 'Remote UI 运行时已关闭。', { status: 410 })
      if (!registration.active || extensions.get(registration.extensionId) !== registration) continue
      visible.push(listEntry(registration))
    }
    return {
      ok: true,
      schema: REMOTE_UI_SCHEMA,
      protocol: REMOTE_EXTENSIONS_PROTOCOL,
      versions: [...REMOTE_EXTENSIONS_VERSIONS],
      extensions: visible,
      generatedAt: toIsoString(now()),
    }
  }

  function manifestIdFromInput(input) {
    let id
    if (typeof input === 'string') id = input
    else if (isPlainObject(input)) id = input.extensionId
    else if (input === undefined || input === null) id = undefined
    else id = input
    if (id === undefined || id === null || id === '') missingParameter('extensionId')
    if (typeof id !== 'string' || !REMOTE_UI_PATTERNS.extensionId.test(id)) {
      throw new RemoteUiError('invalid-extension-id', 'extensionId 格式无效。', { status: 400, field: 'extensionId' })
    }
    return id
  }

  async function manifest(idOrQuery, identity) {
    ensureActive()
    const extensionId = manifestIdFromInput(idOrQuery)
    const actor = normalizeIdentity(identity)
    let registration = requireRegistration(extensionId)
    if (!(await isAllowed('manifest', actor, { extensionId }))) throw permissionDenied()
    ensureActive()
    registration = requireRegistration(extensionId)
    return { ok: true, manifest: clonePlainData(registration.manifest) }
  }

  // ---- 页面创建/刷新 ----
  function normalizeContext(raw) {
    if (!isPlainObject(raw)) throw new RemoteUiError('invalid-context', 'context 必须为普通对象。', { status: 400, field: 'context' })
    for (const key of Object.keys(raw)) {
      if (key !== 'workspaceId' && key !== 'sessionId') {
        throw new RemoteUiError('invalid-context', `context 不支持字段 "${key}"。`, { status: 400, field: `context.${key}` })
      }
    }
    const output = {}
    for (const key of ['workspaceId', 'sessionId']) {
      if (raw[key] === undefined) continue
      if (typeof raw[key] !== 'string' || raw[key].length < 1 || raw[key].length > 128 || /[\u0000-\u001f\u007f]/.test(raw[key])) {
        throw new RemoteUiError('invalid-context', `context.${key} 必须为 1..128 字符且不含控制字符的字符串。`, { status: 400, field: `context.${key}` })
      }
      output[key] = raw[key]
    }
    return output
  }

  function normalizeCapabilities(raw) {
    if (raw === undefined) return { provided: false, list: [] }
    if (!Array.isArray(raw) || raw.length > REMOTE_UI_LIMITS.maxCapabilities) {
      throw new RemoteUiError('invalid-capabilities', `capabilities 必须为至多 ${REMOTE_UI_LIMITS.maxCapabilities} 项的字符串数组。`, { status: 400, field: 'capabilities' })
    }
    const seen = new Set()
    const output = []
    raw.forEach((item, index) => {
      if (typeof item !== 'string' || item.length > 64 || !REMOTE_UI_PATTERNS.capability.test(item)) {
        throw new RemoteUiError('invalid-capabilities', `capabilities[${index}] 不是合法能力名。`, { status: 400, field: `capabilities[${index}]` })
      }
      if (seen.has(item)) return
      seen.add(item)
      output.push(item)
    })
    return { provided: true, list: output }
  }

  function allocatePageId() {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const candidate = randomId()
      if (typeof candidate !== 'string' || !REMOTE_UI_PATTERNS.pageId.test(candidate)) {
        throw new RemoteUiError('invalid-page-id', 'randomId 未返回合法页面 ID。', { status: 500, field: 'pageId' })
      }
      if (!pagesById.has(candidate) && !pendingPageIds.has(candidate)) return candidate
    }
    throw new RemoteUiError('page-id-exhausted', '无法分配唯一页面 ID，请检查 randomId 实现。', { status: 500, field: 'pageId' })
  }

  async function render(body, identity) {
    ensureActive()
    const actor = normalizeIdentity(identity)
    assertRequestFields(body, new Set(['extensionId', 'entry', 'protocolVersion', 'capabilities', 'context', 'pageId','companion']), 'render')
    if (body.companion !== undefined && (body.companion !== true || !body.pageId))
      throw new RemoteUiError('invalid-request','配套皮肤需要已打开的页面。',{status:400})
    const extensionId = readBodyFieldString(body, 'extensionId', REMOTE_UI_PATTERNS.extensionId, 'invalid-request')
    if (body.protocolVersion !== undefined && body.protocolVersion !== REMOTE_UI_VERSION) {
      throw new RemoteUiError('protocol-unsupported', `仅支持 Remote UI 协议版本 ${REMOTE_UI_VERSION}。`, {
        status: 426,
        field: 'protocolVersion',
        details: { supported: [...REMOTE_EXTENSIONS_VERSIONS] },
      })
    }
    const capabilities = normalizeCapabilities(body.capabilities)
    if (body.context !== undefined && !isPlainObject(body.context)) {
      throw new RemoteUiError('invalid-context', 'context 必须为普通对象。', { status: 400, field: 'context' })
    }
    let suppliedContext = body.context === undefined ? undefined : normalizeContext(body.context)
    if (body.entry !== undefined && (typeof body.entry !== 'string' || !REMOTE_UI_ENTRIES.includes(body.entry))) {
      throw new RemoteUiError('entry-not-allowed', 'entry 不是协议允许的入口。', { status: 400, field: 'entry' })
    }
    let explicitPageId
    if (body.pageId !== undefined) {
      if (typeof body.pageId !== 'string' || !REMOTE_UI_PATTERNS.pageId.test(body.pageId)) {
        throw new RemoteUiError('invalid-page-id', 'pageId 格式无效。', { status: 400, field: 'pageId' })
      }
      explicitPageId = body.pageId
    }
    const registration = requireRegistration(extensionId)
    if (capabilities.provided) {
      const missing = registration.manifest.required.filter(capability => !capabilities.list.includes(capability))
      if (missing.length > 0) {
        throw new RemoteUiError('capability-unsupported', '设备缺少扩展要求的必需能力。', { status: 400, field: 'capabilities', details: { missing } })
      }
    }

    sweepPages()
    if (options.selectContext && (suppliedContext || !explicitPageId)) {
      suppliedContext = options.selectContext(actor, registration, suppliedContext || {})
    }
    // 已有 pageId：只允许同设备作用域 + 同扩展 + 同注册代次；否则与未知一样返回 404，不泄露。
    let existing = null
    if (explicitPageId !== undefined) {
      const candidate = pagesById.get(explicitPageId)
      if (!candidate || !candidate.alive || candidate.closing || candidate.extensionId !== extensionId || candidate.registration !== registration || candidate.scope !== actor.scope) {
        throw new RemoteUiError('page-not-found', '页面实例不存在或已失效。', { status: 404, field: 'pageId' })
      }
      existing = candidate
    }

    let entry
    let context
    let contextKey
    if (existing) {
      entry = existing.entry
      if (body.entry !== undefined && body.entry !== existing.entry) {
        throw new RemoteUiError('page-mismatch', '页面实例已绑定其它入口。', { status: 400, field: 'entry' })
      }
      if (suppliedContext !== undefined) {
        const suppliedKey = stableStringify(suppliedContext)
        if (suppliedKey !== existing.contextKey) {
          throw new RemoteUiError('context-mismatch', '页面实例的上下文已固定，刷新时不能更换。', { status: 400, field: 'context' })
        }
      }
      context = existing.context
    } else {
      // 新实例只在省略 pageId 时创建；客户端不能用 render 指定或猜测新页面 ID。
      entry = body.entry !== undefined ? body.entry : 'plugins'
      if (!registration.manifest.entries.includes(entry)) {
        throw new RemoteUiError('entry-not-allowed', `入口 "${entry}" 未在扩展清单中声明。`, { status: 400, field: 'entry' })
      }
      context = suppliedContext === undefined ? {} : suppliedContext
      contextKey = stableStringify(context)
    }

    const access = { extensionId, entry, context: clonePlainData(context), ...(existing ? { pageId: existing.pageId } : {}) }
    if (!(await isAllowed('render', actor, access))) {
      throw permissionDenied()
    }
    ensureActive()

    if (existing) {
      if (disposed) throw new RemoteUiError('runtime-disposed', 'Remote UI 运行时已关闭。', { status: 410 })
      if (!existing.alive || existing.registration !== registration || pagesById.get(existing.pageId) !== existing) {
        throw new RemoteUiError('page-not-found', '页面实例不存在或已失效。', { status: 404, field: 'pageId' })
      }
      existing.lastUsed = now()
      if (body.companion) {
        if (!registration.companion) throw new RemoteUiError('skin-not-found','没有配套皮肤。',{status:404})
        return {ok:true, skin:clonePlainData(registration.companion)}
      }
      return { ok: true, page: clonePlainData(existing.snapshot) }
    }

    const pageId = reservePage(actor.scope)
    try {
      const ctx = deepFreeze({
        extensionId,
        pageId,
        entry,
        protocolVersion: REMOTE_UI_VERSION,
        capabilities: capabilities.list.slice(),
        context: clonePlainData(context),
      })
      let rawDefinition
      try {
        rawDefinition = await registration.handlers.render.call(registration.handlers, ctx)
      } catch (error) {
        if (isRemoteUiError(error)) {
          if (error.status >= 400 && error.status <= 599) throw error
          throw new RemoteUiError('handler-failed', '扩展渲染失败。', { status: 500 })
        }
        throw new RemoteUiError('handler-failed', '扩展渲染失败。', { status: 500 })
      }
      if (!(await isAllowed('render', actor, access))) throw permissionDenied()
      ensureActive()
      if (disposed) throw new RemoteUiError('runtime-disposed', 'Remote UI 运行时已关闭。', { status: 410 })
      if (extensions.get(extensionId) !== registration || !registration.active) {
        throw new RemoteUiError('extension-not-found', '扩展在渲染期间已停用。', { status: 404, field: 'extensionId' })
      }
      let definition
      try {
        definition = validatePageDefinition(rawDefinition, registration.manifest)
      } catch (error) {
        if (isRemoteUiError(error)) {
          if (error.code === 'snapshot-too-large') {
            throw new RemoteUiError('snapshot-too-large', '页面数据超出大小限制。', { status: 500, field: error.field, details: error.details })
          }
          throw new RemoteUiError('handler-invalid-output', '扩展返回的页面定义无效。', { status: 500, field: error.field, details: { reason: error.code } })
        }
        throw error
      }
      let metaEntry = definition.meta.entry
      if (metaEntry === undefined) metaEntry = entry
      else if (metaEntry !== entry) {
        throw new RemoteUiError('handler-invalid-output', '扩展返回的 meta.entry 与打开入口不一致。', { status: 500, field: 'meta.entry', details: { reason: 'entry-mismatch' } })
      }
      const snapshot = {
        schema: REMOTE_UI_SCHEMA,
        version: REMOTE_UI_VERSION,
        extensionId,
        pageId,
        revision: 1,
        meta: { ...definition.meta, entry: metaEntry },
        ...(definition.theme !== undefined ? { theme: definition.theme } : {}),
        state: definition.state,
        ...(Object.keys(definition.components).length > 0 ? { components: definition.components } : {}),
        body: definition.body,
        ...(Object.keys(definition.actions).length > 0 ? { actions: definition.actions } : {}),
      }
      if (jsonByteLength(snapshot) > REMOTE_UI_LIMITS.maxSnapshotBytes) {
        throw new RemoteUiError('snapshot-too-large', '页面快照超出大小限制。', { status: 500, field: 'page', details: { maxBytes: REMOTE_UI_LIMITS.maxSnapshotBytes } })
      }
      if (disposed) throw new RemoteUiError('runtime-disposed', 'Remote UI 运行时已关闭。', { status: 410 })
      if (extensions.get(extensionId) !== registration || !registration.active) {
        throw new RemoteUiError('extension-not-found', '扩展在渲染期间已停用。', { status: 404, field: 'extensionId' })
      }
      deepFreeze(snapshot)
      const page = {
        pageId,
        extensionId,
        scope: actor.scope,
        entry,
        context: deepFreeze(clonePlainData(context)),
        contextKey: contextKey === undefined ? stableStringify(context) : contextKey,
        capabilities: capabilities.list.slice(),
        registration,
        revision: 1,
        snapshot,
        state: snapshot.state,
        events: [],
        waiters: new Set(),
        alive: true,
        closing: false,
        lastUsed: now(),
        pending: new Map(),
        writeIds: new Map(),
        lock: Promise.resolve(),
        abort: new AbortController(),
      }
      pagesById.set(pageId, page)
      registration.pages.set(pageId, page)
      return { ok: true, page: clonePlainData(snapshot) }
    } finally {
      pendingPageIds.delete(pageId)
    }
  }

  // ---- 操作 ----
  function enqueuePage(page, task) {
    const run = page.lock.then(() => task())
    page.lock = run.then(() => undefined, () => undefined)
    return run
  }

  function actionErrorReceipt(error) {
    if (isRemoteUiError(error)) {
      const code = typeof error.code === 'string' && RECEIPT_ERROR_CODE_RE.test(error.code) ? error.code : 'handler-failed'
      let message = typeof error.message === 'string' && error.message.trim() ? error.message.trim() : '操作执行失败。'
      if (message.length > 300) message = `${message.slice(0, 300)}…`
      return { code, message }
    }
    // 未预期异常（含 TypeError、带内部路径的 Error）不泄露 message/stack。
    return { code: 'handler-failed', message: '操作执行失败。' }
  }

  function invalidResult(message = '扩展返回了无效结果。') {
    return new RemoteUiError('invalid-result', message, { status: 500 })
  }

  /**
   * 解释 handler 返回值：普通值→completed+result；含 status/result/error/remote 任一键的普通对象
   * 视为控制回执。任何非 JSON 值、非法状态/错误或超限数据都转为 invalid-result。
   */
  function interpretActionResult(raw) {
    if (raw === undefined) return { status: 'completed' }
    const wrapper = isPlainObject(raw) && ['status', 'result', 'error', 'remote'].some(key => hasOwn(raw, key))
    if (!wrapper) {
      let result
      try {
        result = validateJsonData(raw, { field: 'result', maxDepth: 16, maxArrayLength: REMOTE_UI_LIMITS.maxArrayLength })
      } catch {
        throw invalidResult()
      }
      if (jsonByteLength(result) > REMOTE_UI_LIMITS.maxResultBytes) throw invalidResult('操作结果超出大小限制。')
      return { status: 'completed', result }
    }
    for (const key of Object.keys(raw)) {
      if (!['status', 'result', 'error', 'remote'].includes(key)) throw invalidResult()
    }
    if (raw.status !== undefined && !['completed', 'processing', 'rejected', 'failed'].includes(raw.status)) throw invalidResult()
    const hasError = raw.error !== undefined && raw.error !== null
    const status = raw.status !== undefined ? raw.status : hasError ? 'failed' : 'completed'
    let error
    if (hasError) {
      if (!isPlainObject(raw.error)) throw invalidResult()
      for (const key of Object.keys(raw.error)) {
        if (key !== 'code' && key !== 'message') throw invalidResult()
      }
      const code = raw.error.code === undefined ? (status === 'rejected' ? 'rejected' : 'failed') : raw.error.code
      const message = raw.error.message === undefined ? (status === 'rejected' ? '操作被拒绝。' : '操作失败。') : raw.error.message
      if (typeof code !== 'string' || !RECEIPT_ERROR_CODE_RE.test(code) || typeof message !== 'string' || message.length > 512) throw invalidResult()
      error = { code, message }
    }
    if ((status === 'completed' || status === 'processing') && error) throw invalidResult()
    let result
    if (hasOwn(raw, 'result') && raw.result !== undefined) {
      try {
        result = validateJsonData(raw.result, { field: 'result', maxDepth: 16, maxArrayLength: REMOTE_UI_LIMITS.maxArrayLength })
      } catch {
        throw invalidResult()
      }
      if (jsonByteLength(result) > REMOTE_UI_LIMITS.maxResultBytes) throw invalidResult('操作结果超出大小限制。')
    }
    let remote
    if (raw.remote !== undefined && raw.remote !== null) {
      if (!isPlainObject(raw.remote)) throw invalidResult()
      if (Object.keys(raw.remote).length > 0) {
        if (status !== 'completed') throw invalidResult()
        try {
          remote = validateRemoteChanges(raw.remote)
        } catch {
          throw invalidResult()
        }
      }
    }
    if (status === 'rejected' || status === 'failed') {
      if (!error) error = { code: status === 'rejected' ? 'rejected' : 'failed', message: status === 'rejected' ? '操作被拒绝。' : '操作失败。' }
      return { status, result, error }
    }
    return { status, result, remote }
  }

  function finishAction(registration, page, { requestId, cacheKey, fingerprint, status, result, error, remote }) {
    // 页面/扩展在处理期间被停用：已执行的副作用不谎报成功，也不写入已失效实例，不缓存回执。
    if (disposed || !page.alive || !registration.active || pagesById.get(page.pageId) !== page || extensions.get(registration.extensionId) !== registration) {
      const receipt = {
        ok: true,
        requestId,
        extensionId: page.extensionId,
        pageId: page.pageId,
        status: 'failed',
        revision: page.revision,
        error: { code: 'page-disposed', message: '页面实例已关闭，操作结果未写入页面。' },
      }
      return receipt
    }
    if (remote !== undefined) {
      const baseRevision = page.revision
      const merged = mergeRemote(page.state.remote, remote)
      const candidate = buildNextSnapshot(page, baseRevision + 1, merged)
      if (jsonByteLength(candidate) > REMOTE_UI_LIMITS.maxSnapshotBytes) {
        status = 'failed'
        error = { code: 'snapshot-too-large', message: '页面数据超出大小限制。' }
        result = undefined
      } else {
        commitRemoteChange(page, remote, merged)
      }
    }
    const receipt = {
      ok: true,
      requestId,
      extensionId: page.extensionId,
      pageId: page.pageId,
      status,
      revision: page.revision,
    }
    if (result !== undefined) receipt.result = result
    if (error !== undefined) receipt.error = error
    const frozen = deepFreeze(receipt)
    storeReceipt(cacheKey, {
      fingerprint,
      receipt: frozen,
      method: page.pending.get(requestId)?.method,
      effect: page.pending.get(requestId)?.effect,
      expiresAt: now() + requestTtlMs,
      extensionId: page.extensionId,
    })
    return clonePlainData(frozen)
  }

  function requestIdConflict() {
    return new RemoteUiError('request-id-conflict', '相同 requestId 已用于不同的方法或参数。', { status: 409, field: 'requestId' })
  }
  function revisionConflict(page) {
    return new RemoteUiError('revision-conflict', '页面修订已变化，请刷新快照后再试。', {
      status: 409,
      field: 'expectedRevision',
      details: { currentRevision: page.revision },
    })
  }

  async function action(body, identity) {
    ensureActive()
    const actor = normalizeIdentity(identity)
    assertRequestFields(body, new Set(['extensionId', 'pageId', 'requestId', 'expectedRevision', 'method', 'params']), 'action')
    const extensionId = readBodyFieldString(body, 'extensionId', REMOTE_UI_PATTERNS.extensionId, 'invalid-request')
    if (body.pageId === undefined || body.pageId === null || body.pageId === '') missingParameter('pageId')
    const pageId = readBodyFieldString(body, 'pageId', REMOTE_UI_PATTERNS.pageId, 'invalid-page-id')
    let requestId
    try {
      requestId = validateRequestId(body.requestId)
    } catch (error) {
      if (isRemoteUiError(error)) throw new RemoteUiError('invalid-request', error.message, { status: 400, field: 'requestId' })
      throw error
    }
    if (!hasOwn(body, 'expectedRevision')) throw new RemoteUiError('invalid-request', '缺少 expectedRevision。', { status: 400, field: 'expectedRevision' })
    const expectedRevision = body.expectedRevision
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new RemoteUiError('invalid-request', 'expectedRevision 必须为非负安全整数。', { status: 400, field: 'expectedRevision' })
    }
    if (typeof body.method !== 'string' || !REMOTE_UI_PATTERNS.methodId.test(body.method)) {
      throw new RemoteUiError('invalid-request', 'method 缺失或格式无效。', { status: 400, field: 'method' })
    }
    const rawParams = hasOwn(body, 'params') ? body.params : {}
    if (!isPlainObject(rawParams)) throw new RemoteUiError('invalid-params', 'params 必须为普通对象。', { status: 400, field: 'params' })

    const registration = requireRegistration(extensionId)
    let page = getOwnedPage(registration, pageId, actor)
    const methodDef = registration.manifest.methods.find(method => method.id === body.method)
    if (!methodDef) throw new RemoteUiError('unknown-method', `方法 "${body.method}" 未在清单中声明。`, { status: 404, field: 'method' })
    if (methodDef.effect === 'write' && actor.readOnly) {
      throw new RemoteUiError('read-only-device', '只读设备不能调用写入方法。', { status: 403, field: 'method' })
    }
    if (options.requirePageMethod && !Object.values(page.snapshot.actions || {}).some(
      action => action.type === 'call' && action.method === methodDef.id)) throw permissionDenied()
    const normalizedParams = validateMethodParams(methodDef.params, rawParams)
    const access = {
      extensionId,
      pageId,
      entry: page.entry,
      context: clonePlainData(page.context),
      method: methodDef.id,
      effect: methodDef.effect,
    }
    if (!(await isAllowed('action', actor, access))) {
      throw permissionDenied()
    }
    ensureActive()
    page = getOwnedPage(registration, pageId, actor)

    const cacheKey = receiptKey(actor.scope, extensionId, pageId, requestId)
    const fingerprint = requestFingerprint(methodDef.id, normalizedParams)
    const early = lookupReceipt(cacheKey)
    if (early) {
      if (early.fingerprint !== fingerprint) throw requestIdConflict()
      return clonePlainData(early.receipt)
    }

    const running = page.pending.get(requestId)
    if (running) {
      if (running.fingerprint !== fingerprint) throw requestIdConflict()
      const receipt = await running.promise
      if (page.alive && !(await isAllowed('action', actor, access))) throw permissionDenied()
      return clonePlainData(receipt)
    }
    if (page.pending.size >= 32) throw new RemoteUiError('queue-full', '页面操作队列已满。', { status: 429 })
    const promise = enqueuePage(page, async () => {
      if (disposed) throw new RemoteUiError('runtime-disposed', 'Remote UI 运行时已关闭。', { status: 410 })
      page = getOwnedPage(registration, pageId, actor)
      const cached = lookupReceipt(cacheKey)
      if (cached) {
        if (cached.fingerprint !== fingerprint) throw requestIdConflict()
        return clonePlainData(cached.receipt)
      }
      // A grant can be revoked while this request waits behind another action.
      if (!(await isAllowed('action', actor, access))) throw permissionDenied()
      page = getOwnedPage(registration, pageId, actor)
      const fn = registration.handlers.methods[methodDef.id]
      if (typeof fn !== 'function') {
        throw new RemoteUiError('method-unavailable', `方法 "${methodDef.id}" 尚未提供处理函数。`, { status: 500, field: 'method' })
      }
      // A receipt may age out before its page. A write ID must never become reusable.
      const previous = page.writeIds.get(requestId)
      if (previous) {
        if (previous !== fingerprint) throw requestIdConflict()
        throw new RemoteUiError('receipt-expired', '该操作已提交过，回执已过期，请核对主机状态。', { status: 409 })
      }
      if (page.revision !== expectedRevision) throw revisionConflict(page)
      if (methodDef.effect === 'write') {
        if (page.writeIds.size >= 1024) throw new RemoteUiError('page-write-limit', '请重新打开页面后继续。', { status: 400 })
        page.writeIds.set(requestId, fingerprint)
      }
      const ctx = Object.freeze({
        extensionId: page.extensionId,
        pageId: page.pageId,
        entry: page.entry,
        context: deepFreeze(clonePlainData(page.context)),
        capabilities: Object.freeze(page.capabilities.slice()),
        method: methodDef.id,
        requestId,
        signal: page.abort.signal,
        emit(change) {
          return emitChange(registration, change, page)
        },
      })
      let raw
      try {
        raw = await fn.call(registration.handlers, ctx, clonePlainData(normalizedParams))
      } catch (error) {
        return finishAction(registration, page, {
          requestId,
          cacheKey,
          fingerprint,
          status: 'failed',
          error: actionErrorReceipt(error),
        })
      }
      let interpreted
      try {
        interpreted = interpretActionResult(raw)
      } catch (error) {
        return finishAction(registration, page, {
          requestId,
          cacheKey,
          fingerprint,
          status: 'failed',
          error: { code: 'invalid-result', message: '扩展返回了无效结果。' },
        })
      }
      return finishAction(registration, page, {
        requestId,
        cacheKey,
        fingerprint,
        status: interpreted.status,
        result: interpreted.result,
        error: interpreted.error,
        remote: interpreted.remote,
      })
    })
    page.pending.set(requestId, { fingerprint, promise, method:methodDef.id, effect:methodDef.effect })
    try {
      const receipt = await promise
      if (page.alive && !(await isAllowed('action', actor, access))) throw permissionDenied()
      return receipt
    } finally {
      page.pending.delete(requestId)
      page.lastUsed = now()
      if (page.closing && !page.pending.size) shutdownPage(page, pageGone())
    }
  }

  // ---- 事件 ----
  async function events(query, identity, waitOptions = {}) {
    ensureActive()
    const actor = normalizeIdentity(identity)
    const q = normalizeQuery(query)
    const extensionId = queryString(q, 'extensionId', REMOTE_UI_PATTERNS.extensionId, 'invalid-extension-id')
    const pageId = queryString(q, 'pageId', REMOTE_UI_PATTERNS.pageId, 'invalid-page-id')
    if (q.sinceRevision === undefined || q.sinceRevision === null || q.sinceRevision === '') missingParameter('sinceRevision')
    const sinceRevision = parseQueryNonNegativeInt(q.sinceRevision, 'sinceRevision', 'invalid-since-revision')
    let waitMs = 0
    if (q.wait !== undefined && q.wait !== null && q.wait !== '') {
      waitMs = parseQueryNonNegativeInt(q.wait, 'wait', 'invalid-wait')
      if (waitMs > maxWaitMs) waitMs = maxWaitMs
    }
    const signal = waitOptions && typeof waitOptions === 'object' ? waitOptions.signal : undefined
    if (signal !== undefined && (typeof signal !== 'object' || typeof signal.aborted !== 'boolean')) {
      throw new RemoteUiError('invalid-request', 'events 的 signal 选项无效。', { status: 400, field: 'signal' })
    }
    let registration = requireRegistration(extensionId)
    let page = getOwnedPage(registration, pageId, actor)
    if (!(await isAllowed('events', actor, { extensionId, pageId, entry: page.entry, context: clonePlainData(page.context) }))) throw permissionDenied()
    ensureActive()
    registration = requireRegistration(extensionId)
    page = getOwnedPage(registration, pageId, actor)
    if (signal && signal.aborted) throw new RemoteUiError('request-aborted', '请求已取消。', { status: 499 })

    const immediate = computeEvents(page, sinceRevision)
    if (immediate.gap || immediate.events.length > 0 || waitMs === 0) return eventsEnvelope(page, immediate)
    // 只有 sinceRevision 等于当前 revision 且没有任何可返回事件时才挂起。
    if (sinceRevision !== page.revision) return eventsEnvelope(page, immediate)
    const result = await waitForEvents(page, sinceRevision, waitMs, signal)
    if (!(await isAllowed('events', actor, { extensionId, pageId, entry:page.entry, context:page.context }))) throw permissionDenied()
    getOwnedPage(registration, pageId, actor)
    return result
  }

  // ---- 回执状态 ----
  async function status(query, identity) {
    ensureActive()
    const actor = normalizeIdentity(identity)
    const q = normalizeQuery(query)
    const extensionId = queryString(q, 'extensionId', REMOTE_UI_PATTERNS.extensionId, 'invalid-extension-id')
    const pageId = queryString(q, 'pageId', REMOTE_UI_PATTERNS.pageId, 'invalid-page-id')
    const requestId = queryString(q, 'requestId', REMOTE_UI_PATTERNS.requestId, 'invalid-request-id')
    sweepPages()
    const registration = extensions.get(extensionId)
    if (!registration || !registration.active) return { ok: true, found: false, status: 'unknown' }
    const page = pagesById.get(pageId)
    if (!page || !page.alive || page.extensionId !== extensionId || page.registration !== registration || page.scope !== actor.scope) {
      return { ok: true, found: false, status: 'unknown' }
    }
    const key = receiptKey(actor.scope, extensionId, pageId, requestId)
    const pending = page.pending.get(requestId)
    const operation = pending || lookupReceipt(key)
    if (!(await isAllowed('status', actor, { extensionId, pageId, context:page.context,
      method:operation?.method, effect:operation?.effect }))) throw permissionDenied()
    ensureActive()
    if (!page.alive || pagesById.get(pageId) !== page || !operation) return { ok: true, found: false, status: 'unknown' }
    page.lastUsed = now()
    if (pending && page.pending.get(requestId) === pending) {
      return { ok:true, found:true, receipt:{ok:true, extensionId, pageId, requestId, status:'processing', revision:page.revision} }
    }
    const entry = lookupReceipt(key)
    if (entry && entry.fingerprint !== operation.fingerprint) return { ok:true, found:false, status:'unknown' }
    if (!entry) return { ok: true, found: false, status: 'unknown' }
    return { ok: true, found: true, receipt: clonePlainData(entry.receipt) }
  }

  // ---- 受控资源 ----
  function normalizeResourceData(data) {
    if (Buffer.isBuffer(data)) return data
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    if (data instanceof ArrayBuffer) return Buffer.from(data)
    if (typeof data === 'string') return Buffer.from(data, 'utf8')
    return null
  }

  async function resource(query, identity) {
    ensureActive()
    const actor = normalizeIdentity(identity)
    const q = normalizeQuery(query)
    const extensionId = queryString(q, 'extensionId', REMOTE_UI_PATTERNS.extensionId, 'invalid-extension-id')
    const pageId = queryString(q, 'pageId', REMOTE_UI_PATTERNS.pageId, 'invalid-page-id')
    const resourceId = queryString(q, 'resourceId', RESOURCE_ID_RE, 'invalid-resource-id')
    if (resourceId.includes('..')) throw new RemoteUiError('invalid-resource-id', 'resourceId 不能包含 ".."。', { status: 400, field: 'resourceId' })
    let registration = requireRegistration(extensionId)
    let page = getOwnedPage(registration, pageId, actor)
    if (!(await isAllowed('resource', actor, {
      extensionId,
      pageId,
      resourceId,
      entry: page.entry,
      context: clonePlainData(page.context),
    }))) throw permissionDenied()
    ensureActive()
    registration = requireRegistration(extensionId)
    page = getOwnedPage(registration, pageId, actor)

    const resources = registration.handlers.resources
    let handler = null
    if (resources && hasOwn(resources, resourceId) && typeof resources[resourceId] === 'function') handler = resources[resourceId]
    else if (typeof registration.handlers.resource === 'function') handler = registration.handlers.resource
    if (!handler) throw new RemoteUiError('resource-not-found', '资源不存在。', { status: 404, field: 'resourceId' })
    const ctx = Object.freeze({
      extensionId,
      pageId,
      resourceId,
      entry: page.entry,
      context: deepFreeze(clonePlainData(page.context)),
      signal: page.abort.signal,
    })
    let raw
    try {
      raw = await handler.call(registration.handlers, ctx, resourceId)
    } catch (error) {
      if (isRemoteUiError(error)) {
        if (error.status >= 400 && error.status <= 599) throw error
        throw new RemoteUiError('resource-failed', '资源读取失败。', { status: 500 })
      }
      throw new RemoteUiError('resource-failed', '资源读取失败。', { status: 500 })
    }
    ensureActive()
    if (!page.alive || pagesById.get(pageId) !== page) throw new RemoteUiError('page-not-found', '页面实例不存在或已失效。', { status: 404, field: 'pageId' })
    if (!(await isAllowed('resource', actor, {extensionId,pageId,resourceId,entry:page.entry,context:page.context}))) throw permissionDenied()
    if (!isPlainObject(raw)) throw new RemoteUiError('invalid-resource', '资源处理函数必须返回 {mime,data}。', { status: 500 })
    if (typeof raw.mime !== 'string' || raw.mime.length > 128) throw new RemoteUiError('invalid-resource', '资源 MIME 类型无效。', { status: 500, field: 'mime' })
    const baseMime = raw.mime.split(';')[0].trim().toLowerCase()
    const mime = RESOURCE_MIME_TYPES.get(baseMime)
    if (!mime) throw new RemoteUiError('invalid-resource', `不支持的资源 MIME 类型 "${baseMime.slice(0, 64)}"。`, { status: 500, field: 'mime' })
    const data = normalizeResourceData(raw.data)
    if (data === null) throw new RemoteUiError('invalid-resource', '资源 data 必须为 Buffer、TypedArray、ArrayBuffer 或字符串。', { status: 500, field: 'data' })
    if (data.length > maxResourceBytes) {
      throw new RemoteUiError('resource-too-large', `资源超过 ${maxResourceBytes} 字节上限。`, { status: 413, field: 'resourceId', details: { maxBytes: maxResourceBytes } })
    }
    return { mime, data, bytes: data.length, cacheControl: 'no-store' }
  }

  // ---- HTTP 请求体 ----
  function readJsonBody(req, limit) {
    return new Promise((resolve, reject) => {
      let settled = false
      const chunks = []
      let total = 0
      const cleanup = () => {
        if (typeof req.removeListener === 'function') {
          req.removeListener('data', onData)
          req.removeListener('end', onEnd)
          req.removeListener('error', onError)
          req.removeListener('aborted', onAborted)
        }
      }
      const fail = error => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const succeed = value => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }
      const declaredHeader = headerValue(req.headers, 'content-length')
      if (declaredHeader !== undefined && declaredHeader !== null && declaredHeader !== '') {
        const text = String(declaredHeader)
        if (!/^(?:0|[1-9][0-9]*)$/.test(text)) {
          fail(new RemoteUiError('invalid-request', 'Content-Length 无效。', { status: 400 }))
          return
        }
        const length = Number(text)
        if (!Number.isSafeInteger(length) || length > limit) {
          try {
            if (typeof req.resume === 'function') req.resume()
          } catch {
            /* 忽略排空失败 */
          }
          fail(new RemoteUiError('body-too-large', `请求体不能超过 ${limit} 字节。`, { status: 413, details: { maxBytes: limit } }))
          return
        }
      }
      function onData(chunk) {
        if (settled) return
        let buffer
        try {
          buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        } catch {
          fail(new RemoteUiError('invalid-request', '请求体读取失败。', { status: 400 }))
          return
        }
        total += buffer.length
        if (total > limit) {
          try {
            if (typeof req.resume === 'function') req.resume()
          } catch {
            /* 忽略排空失败 */
          }
          fail(new RemoteUiError('body-too-large', `请求体不能超过 ${limit} 字节。`, { status: 413, details: { maxBytes: limit } }))
          return
        }
        chunks.push(buffer)
      }
      function onEnd() {
        if (settled) return
        let parsed
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          fail(new RemoteUiError('invalid-json', '请求体不是合法 JSON。', { status: 400 }))
          return
        }
        succeed(parsed)
      }
      function onError() {
        fail(new RemoteUiError('request-aborted', '请求读取中断。', { status: 400 }))
      }
      function onAborted() {
        fail(new RemoteUiError('request-aborted', '请求已取消。', { status: 499 }))
      }
      if (typeof req.on !== 'function') {
        fail(new RemoteUiError('invalid-request', '请求对象不可读。', { status: 400 }))
        return
      }
      req.on('data', onData)
      req.on('end', onEnd)
      req.on('error', onError)
      req.on('aborted', onAborted)
    })
  }

  // ---- HTTP 分派 ----
  async function handle(req, res) {
    try {
      if (!req || typeof req !== 'object' || !res || typeof res.writeHead !== 'function' || typeof res.end !== 'function') {
        throw new TypeError('runtime.handle(req, res) 需要 HTTP 请求/响应对象')
      }
      let url
      try {
        url = new URL(typeof req.url === 'string' ? req.url : '/', 'http://127.0.0.1')
      } catch {
        throw new RemoteUiError('invalid-request', '请求地址无效。', { status: 400 })
      }
      const match = /\/api\/extensions\/([a-z][a-z0-9-]*)\/?$/.exec(url.pathname || '')
      if (!match || !hasOwn(ROUTE_METHODS, match[1])) {
        throw new RemoteUiError('not-found', '未知的扩展端点。', { status: 404 })
      }
      const actionName = match[1]
      const expectedMethod = ROUTE_METHODS[actionName]
      const method = typeof req.method === 'string' ? req.method.toUpperCase() : ''
      if (method !== expectedMethod) {
        throw new RemoteUiError('method-not-allowed', `端点 ${actionName} 只接受 ${expectedMethod} 请求。`, { status: 405, details: { allow: expectedMethod } })
      }
      const actor = identityFromHeaders(req.headers)

      if (actionName === 'list') {
        const result = await runtime.list(actor)
        sendJson(res, 200, result)
        return
      }

      if (expectedMethod === 'GET') {
        const searchParams = url.searchParams
        if (actionName === 'manifest') {
          for (const key of searchParams.keys()) {
            if (key !== 'extensionId') {
              throw new RemoteUiError('invalid-query', 'manifest 只接受一个 extensionId 查询参数。', { status: 400, field: 'query' })
            }
          }
          const values = searchParams.getAll('extensionId')
          if (values.length === 0 || values[0] === '') missingParameter('extensionId')
          if (values.length > 1) throw new RemoteUiError('invalid-query', 'manifest 只接受一个 extensionId 查询参数。', { status: 400, field: 'extensionId' })
          const result = await runtime.manifest(values[0], actor)
          sendJson(res, 200, result)
          return
        }
        const query = queryFromSearchParams(searchParams)
        if (actionName === 'events') {
          const controller = new AbortController()
          let listenerAttached = false
          const onClose = () => {
            if (!controller.signal.aborted) controller.abort()
          }
          if (typeof res.once === 'function' && typeof res.removeListener === 'function') {
            res.once('close', onClose)
            listenerAttached = true
          }
          try {
            const result = await runtime.events(query, actor, { signal: controller.signal })
            if (!controller.signal.aborted && !isResponseGone(res)) sendJson(res, 200, result)
          } finally {
            if (listenerAttached) res.removeListener('close', onClose)
          }
          return
        }
        if (actionName === 'status') {
          const result = await runtime.status(query, actor)
          sendJson(res, 200, result)
          return
        }
        if (actionName === 'resource') {
          const result = await runtime.resource(query, actor)
          sendBinary(res, result)
          return
        }
        throw new RemoteUiError('not-found', '未知的扩展端点。', { status: 404 })
      }

      // POST /render /action /close
      const contentType = String(headerValue(req.headers, 'content-type') ?? '')
      const mediaType = contentType.split(';')[0].trim().toLowerCase()
      if (mediaType !== 'application/json') {
        try {
          if (typeof req.resume === 'function') req.resume()
        } catch {
          /* 忽略排空失败 */
        }
        throw new RemoteUiError('unsupported-media-type', 'POST 请求必须使用 Content-Type: application/json。', { status: 415 })
      }
      const body = await readJsonBody(req, REMOTE_UI_LIMITS.maxRequestBytes)
      if (actionName === 'close') {
        sendJson(res, 200, runtime.closePage(body, actor))
        return
      }
      if (actionName === 'render') {
        const result = await runtime.render(body, actor)
        sendJson(res, 200, result)
        return
      }
      if (actionName === 'action') {
        const result = await runtime.action(body, actor)
        sendJson(res, 200, result)
        return
      }
      throw new RemoteUiError('not-found', '未知的扩展端点。', { status: 404 })
    } catch (error) {
      if (isRemoteUiError(error) && error.code === 'request-aborted') return
      if (isResponseGone(res)) return
      if (isRemoteUiError(error)) {
        const headers = {}
        if (error.status === 405 && isPlainObject(error.details) && typeof error.details.allow === 'string') headers.allow = error.details.allow
        sendJson(res, error.status, encodeErrorPayload(error), headers)
        return
      }
      sendJson(res, 500, { ok: false, code: 'internal-error', message: '服务器内部错误。' })
    }
  }

  // ---- 清理 ----
  function dispose() {
    if (disposed) return
    disposed = true
    if (sweepTimer) {
      clearInterval(sweepTimer)
      sweepTimer = null
    }
    const waiterError = new RemoteUiError('runtime-disposed', 'Remote UI 运行时已关闭。', { status: 410 })
    for (const registration of [...extensions.values()]) disposeRegistration(registration, waiterError)
    extensions.clear()
    for (const page of [...pagesById.values()]) shutdownPage(page, waiterError)
    pagesById.clear()
    pendingPageIds.clear()
    receipts.clear()
    if (publishBridge) {
      try {
        if (globalThis[REMOTE_UI_BRIDGE_KEY] === runtime) {
          if (previousBridge === undefined) delete globalThis[REMOTE_UI_BRIDGE_KEY]
          else globalThis[REMOTE_UI_BRIDGE_KEY] = previousBridge
        }
      } catch {
        /* 恢复全局桥失败不影响清理 */
      }
    }
  }

  runtime = Object.freeze({
    owner,
    get disposed() {
      return disposed
    },
    register,
    publishPageData(id, data) {
      return !disposed && typeof options.publishPageData === 'function' && options.publishPageData(id, data)
    },
    list,
    manifest,
    render,
    closePage,
    action,
    events,
    status,
    resource,
    dispose,
    handle,
  })
  runtimeInternals.set(runtime, {
    registerBuiltin,
    registerPackage(manifest, render, companion, pageTitles) {
      return registerInternal(manifest, {render,companion,pageTitles}, undefined, false, true)
    },
    hasPages: id => !!extensions.get(id)?.pages.size,
    catalog: () => [...extensions.values()].filter(r => r.active && r.source === 'plugin').map(r => ({
      extensionId:r.extensionId, name:r.manifest.name, version:r.manifest.version,
      ...(r.pageTitles?.length > 1 ? {pageTitles:[...r.pageTitles]} : {}),
      ...(r.companion ? {skinName:r.companion.name} : {}),
      permissions:[...r.manifest.permissions], entries:[...r.manifest.entries],
      methods:r.manifest.methods.map(({id,effect,permission}) => ({id,effect,permission})),
      resources:Object.keys(r.handlers.resources), dynamicResources:!!r.handlers.resource,
    })),
    invalidate(scope, extensionId) {
      for (const page of pagesById.values()) {
        if (page.scope === scope && page.extensionId === extensionId) shutdownPage(page, permissionDenied())
      }
    },
  })
  if (publishBridge) {
    try {
      previousBridge = globalThis[REMOTE_UI_BRIDGE_KEY]
      globalThis[REMOTE_UI_BRIDGE_KEY] = runtime
    } catch {
      previousBridge = undefined
    }
  }
  return runtime
}

/**
 * 在由 createRemoteExtensions 创建的 runtime 上注册内置参考扩展（example.monitor:panel）。
 * 同步函数，返回注册句柄 {extensionId, emit(change), dispose()}。仅接受本模块创建的运行时。
 */
export function extensionAdministration(runtime) {
  const { catalog, invalidate, registerPackage, hasPages } = runtimeInternals.get(runtime)
  return { catalog, invalidate, registerPackage, hasPages }
}

export function registerBuiltinExtensions(runtime) {
  if (!runtime || typeof runtime !== 'object') throw new TypeError('registerBuiltinExtensions(runtime) 需要一个运行时对象')
  const internals = runtimeInternals.get(runtime)
  if (!internals) throw new TypeError('registerBuiltinExtensions(runtime) 只接受 createRemoteExtensions() 返回的运行时')
  return internals.registerBuiltin()
}

export const REMOTE_UI_BUILTIN_EXTENSION_ID = BUILTIN_EXTENSION_ID
export const REMOTE_UI_DEVICE_SCOPE_HEADER = 'x-dsh-remote-ext-device'
export const REMOTE_UI_READONLY_HEADER = 'x-dsh-remote-ext-readonly'
