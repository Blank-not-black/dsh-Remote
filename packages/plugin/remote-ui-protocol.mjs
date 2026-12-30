/**
 * Remote UI v1（实验）协议常量、错误类型与纯校验函数。
 *
 * 本模块只依赖 Node 内置能力（无网络、无文件、无 eval/Function），可被宿主运行时、
 * 离线校验/预览工具和测试直接复用。协议字段以 docs/plans/0.10.1/remote-ui-v1.md
 * 为设计来源；实现约定以本文件与 remote-extensions.mjs 头部说明为准。
 *
 * 导出 API
 * --------
 * 常量：
 *   REMOTE_UI_VERSION (=1)、REMOTE_UI_SCHEMA ('remote-ui')、
 *   REMOTE_EXTENSIONS_PROTOCOL ('dsh-remote-extensions')、
 *   REMOTE_EXTENSIONS_VERSIONS ([1])、
 *   REMOTE_UI_ENTRIES（允许的入口 ID 列表）、
 *   REMOTE_UI_COMPONENTS（内置组件名列表；别名 REMOTE_UI_BUILTIN_COMPONENTS）、
 *   REMOTE_UI_KNOWN_CAPABILITIES（v1 已知/推荐的能力名列表，别名 REMOTE_UI_CAPABILITIES；
 *     校验器只检查能力名语法，不拒绝未来/其它端新增的合法能力名）、
 *   REMOTE_UI_ACTION_TYPES（['set','call']）、REMOTE_UI_METHOD_EFFECTS（['read','write']）、
 *   REMOTE_UI_LIMITS（清单/页面/请求参数/资源的大小、深度、数量预算）、
 *   REMOTE_UI_ERROR_CODES（稳定错误码表）、
 *   REMOTE_UI_BRIDGE_KEY（Symbol.for('dsh-remote.remote-ui.v1')）。
 * 错误：
 *   RemoteUiError（带 code、status、可选 field、details；details 会平铺进 HTTP 错误响应的
 *   顶层字段，如 missing/currentRevision/supported）、isRemoteUiError(error)。
 * 校验：
 *   validateManifest(manifest, { owner? } = {}) -> 规范化清单副本（纯函数，不修改输入）。
 *     缺省 required/optional/permissions/methods 为 []；方法缺省 params 为 {}。
 *     owner 是可选的可信归属标签（1..128 字符）；提供时写入规范化结果的 owner，
 *     清单元数据中自报的未知字段不会进入结果。未知顶层字段被忽略，但任何位置出现
 *     __proto__/constructor/prototype、访问器、函数、非有限数字、undefined 等非普通 JSON 值
 *     都会报错。失败抛 RemoteUiError（code 多为 invalid-manifest，字段定位在 field）。
 *   validatePageDefinition(definition, manifest?) -> 规范化页面定义
 *     { meta, theme?, state:{remote,local}, components, body, actions }。
 *     definition 即 handlers.render(ctx) 的返回值；会完整深拷贝并拒绝非普通 JSON 值、
 *     原型污染键、超深/超长/超量数据、未知组件、递归复合组件、非法绑定/表达式、
 *     未声明动作/方法、非法/越界动作参数、超过展开预算的组件树。
 *     传入 manifest（通常为 validateManifest 的结果）时校验 call 动作的方法声明与参数。
 *     只允许 action.type = 'set'（target 必须是 local.*）或 'call'（method + params）。
 *     绑定仅支持字符串内 {{path}} 插值与精确的 {bind:'path'} 对象；路径根限于
 *     remote/local/device/item/props，不执行任何表达式。
 *   validateMethodParams(schema, params) -> 规范化参数对象（仅保留已声明字段）。
 *     参数 schema 两种写法均支持：
 *       a) 参数描述表：{ limit: { type:'integer', required:false, min:1, max:100 },
 *                         text: { type:'string', required:true, maxLength:200 } }
 *          描述可用字符串简写（"number"）。类型：string|number|integer|boolean|array|object；
 *          选项：required、min/max、minLength/maxLength、enum、nullable、items、minItems/maxItems、
 *          properties、required（对象内）、additionalProperties（仅布尔，缺省 false）。
 *       b) JSON Schema 风格：{ type:'object', properties:{...}, required:['text'],
 *                             additionalProperties:false }（缺省 false）。
 *     {} 表示不接受任何参数；未声明字段一律拒绝。params 省略/null 视为 {}；非对象拒绝。
 *     schema 无效抛 invalid-manifest（schema 来自清单）；参数值错误抛 invalid-params。
 *   validateRequestId(requestId) -> requestId（格式 ^[A-Za-z0-9._:-]{1,128}$，否则报错）。
 *   validateRemoteChanges(change) -> 非空普通对象副本，用于 emit() 与 action 返回的 remote；
 *     仅允许普通 JSON 值、安全对象键、大小/深度预算；空对象或非对象报 invalid-change。
 *   validateJsonData(value, options?) -> 任意普通 JSON 值副本（供宿主校验 action 返回的 result
 *     等动态数据）；options 可覆盖 field/maxDepth/maxStringLength/maxArrayLength/maxObjectKeys。
 *   parseBindingPath(path) -> 规范化路径字符串或 null（纯语法检查）。
 * 其他：
 *   stableStringify(value)（按键排序的规范 JSON，用于幂等参数哈希）、
 *   jsonByteLength(value)（UTF-8 字节数）、clonePlainData(value)（对已校验 JSON 的深拷贝）。
 *
 * 所有校验失败使用稳定 code；协议层错误默认 HTTP status 400，由运行时/网关按 status 映射。
 */

import { Buffer } from 'node:buffer'

export const REMOTE_UI_VERSION = 1
export const REMOTE_UI_SCHEMA = 'remote-ui'
export const REMOTE_EXTENSIONS_PROTOCOL = 'dsh-remote-extensions'
export const REMOTE_EXTENSIONS_VERSIONS = Object.freeze([REMOTE_UI_VERSION])
export const REMOTE_UI_BRIDGE_KEY = Symbol.for('dsh-remote.remote-ui.v1')

/** 入口 ID（设计文档第 3 节）。清单 entries 必须是非空、无重复的子集。 */
export const REMOTE_UI_ENTRIES = Object.freeze([
  'plugins',
  'home.card',
  'session.toolbar',
  'message.menu',
  'composer.tools',
  'file.menu',
  'settings',
])

/** 内置声明式组件名。未知组件不会被运行时接受；Canvas 等可选节点由客户端按能力降级。 */
export const REMOTE_UI_COMPONENTS = Object.freeze([
  'Column',
  'Row',
  'Stack',
  'Grid',
  'Card',
  'Container',
  'SafeArea',
  'Scroll',
  'Spacer',
  'Divider',
  'List',
  'Text',
  'Empty',
  'Loading',
  'Alert',
  'Button',
  'Input',
  'TextArea',
  'Switch',
  'Select',
  'Slider',
  'Progress',
  'Stat',
  'Table',
  'LineChart',
  'BarChart',
  'Badge',
  'Icon',
  'Image',
  'Canvas',
])
export const REMOTE_UI_BUILTIN_COMPONENTS = REMOTE_UI_COMPONENTS

/**
 * v1 文档与 WebUI 渲染器约定的已知能力名（能力协商时客户端在 capabilities 中声明）。
 * 校验只检查能力名语法（小写字母/数字/_.-，点分），因此未来新增能力不会破坏兼容性。
 */
export const REMOTE_UI_KNOWN_CAPABILITIES = Object.freeze([
  'layout.basic',
  'layout.grid',
  'display.text',
  'display.stat',
  'display.badge',
  'display.progress',
  'display.icon',
  'display.image',
  'input.button',
  'input.input',
  'input.textarea',
  'input.switch',
  'input.select',
  'input.slider',
  'data.table',
  'data.list',
  'data.empty',
  'data.alert',
  'action.set',
  'action.call',
  'action.refresh',
  'state.patch',
  'package.pages',
  'resource.image',
  'theme.tokens',
  'theme.dark',
  'a11y.keyboard',
  'home.card',
  'draw.canvas',
  'data.chart',
  'motion.basic',
])
export const REMOTE_UI_CAPABILITIES = REMOTE_UI_KNOWN_CAPABILITIES
export const REMOTE_UI_ACTION_TYPES = Object.freeze(['set', 'call'])
export const REMOTE_UI_METHOD_EFFECTS = Object.freeze(['read', 'write'])

export const REMOTE_UI_LIMITS = Object.freeze({
  maxRequestBytes: 65536,
  maxManifestBytes: 65536,
  maxPageBytes: 512 * 1024,
  maxSnapshotBytes: 512 * 1024,
  maxResultBytes: 512 * 1024,
  maxResourceBytes: 256 * 1024,
  maxDepth: 32,
  maxParamsDepth: 8,
  maxNodes: 500,
  maxGraphicMarks: 64,
  maxExpandedNodes: 2000,
  maxComponents: 64,
  maxComponentProps: 32,
  maxActions: 64,
  maxMethods: 64,
  maxEntries: 16,
  maxProtocols: 8,
  maxCapabilities: 64,
  maxPermissions: 32,
  maxParamProperties: 32,
  maxArrayLength: 512,
  maxObjectKeys: 256,
  maxStringLength: 32768,
  maxKeyLength: 128,
  maxNameLength: 128,
  maxDescriptionLength: 1024,
  maxVersionLength: 64,
  maxIdLength: 128,
  maxParamsBytes: 16384,
  maxParamsArrayItems: 128,
  maxRequestIdLength: 128,
})

export const REMOTE_UI_ERROR_CODES = Object.freeze({
  invalidManifest: 'invalid-manifest',
  invalidPage: 'invalid-page',
  invalidComponent: 'invalid-component',
  invalidAction: 'invalid-action',
  invalidBinding: 'invalid-binding',
  invalidJsonValue: 'invalid-json-value',
  forbiddenKey: 'forbidden-key',
  maxDepth: 'max-depth',
  maxStringLength: 'max-string-length',
  maxArrayLength: 'max-array-length',
  maxObjectKeys: 'max-object-keys',
  nodeLimit: 'node-limit',
  componentLimit: 'component-limit',
  actionLimit: 'action-limit',
  componentCycle: 'component-cycle',
  snapshotTooLarge: 'snapshot-too-large',
  invalidParams: 'invalid-params',
  invalidChange: 'invalid-change',
  invalidRequest: 'invalid-request',
})

const EXTENSION_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}:[a-z0-9][a-z0-9._-]{0,63}$/
const METHOD_ID_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const ACTION_ID_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const COMPONENT_NAME_RE = /^[A-Z][A-Za-z0-9]{0,31}$/
const PROP_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/
const CAPABILITY_RE = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/
const PERMISSION_RE = /^[a-z][a-z0-9._:\-]{0,95}$/
const META_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const EVENT_PROP_RE = /^on[A-Z][A-Za-z0-9]{0,31}$/
const PATH_SEGMENT_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*|0|[1-9][0-9]*)$/
const TRIAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const PATH_ROOTS = new Set(['remote', 'local', 'device', 'item', 'props'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ENTRY_SET = new Set(REMOTE_UI_ENTRIES)
const BUILTIN_COMPONENT_SET = new Set(REMOTE_UI_COMPONENTS)
const PAGE_KEYS = new Set(['meta', 'theme', 'state', 'components', 'body', 'actions'])
const MANIFEST_KEYS = new Set(['extensionId', 'name', 'version', 'description', 'protocols', 'entries', 'required', 'optional', 'permissions', 'methods'])
const PARAM_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'any'])

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/** 运行时/离线工具使用的稳定协议错误。details 为可安全序列化的附加信息。 */
export class RemoteUiError extends Error {
  constructor(code, message, options = {}) {
    super(typeof message === 'string' && message ? message : String(code || 'Remote UI error'))
    this.name = 'RemoteUiError'
    this.code = typeof code === 'string' && code ? code : 'invalid-request'
    this.status = Number.isInteger(options.status) && options.status >= 400 && options.status <= 599 ? options.status : 400
    if (options.field !== undefined) this.field = String(options.field)
    if (options.details !== undefined) this.details = options.details
    if (options.cause !== undefined) this.cause = options.cause
  }
}

export function isRemoteUiError(error) {
  return error instanceof RemoteUiError || (!!error && typeof error === 'object' && error.name === 'RemoteUiError' && typeof error.code === 'string')
}

function fail(code, message, options = {}) {
  throw new RemoteUiError(code, message, options)
}

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** 按键排序的规范 JSON；输入必须是已校验的普通 JSON 值。 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null'
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    const items = value.map(item => stableStringify(item))
    return `[${items.join(',')}]`
  }
  const keys = Object.keys(value).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

export function jsonByteLength(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return Buffer.byteLength(text ?? '', 'utf8')
}

/** 对已校验的普通 JSON 数据做深拷贝（不用于不可信输入的首轮校验）。 */
export function clonePlainData(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

function pushPath(path, key) {
  if (typeof key === 'number') return `${path}[${key}]`
  return path ? `${path}.${key}` : String(key)
}

/**
 * 将任意值复制为纯 JSON 值，同时执行普通对象/数组、原型污染键、访问器、空位、
 * 非有限数字、字符串长度、容器深度/数量/键数等预算检查。错误码稳定。
 */
function cloneJsonValue(value, path, depth, options = {}) {
  const maxDepth = options.maxDepth ?? REMOTE_UI_LIMITS.maxDepth
  const maxStringLength = options.maxStringLength ?? REMOTE_UI_LIMITS.maxStringLength
  const maxArrayLength = options.maxArrayLength ?? REMOTE_UI_LIMITS.maxArrayLength
  const maxObjectKeys = options.maxObjectKeys ?? REMOTE_UI_LIMITS.maxObjectKeys
  const maxKeyLength = options.maxKeyLength ?? REMOTE_UI_LIMITS.maxKeyLength
  if (depth > maxDepth) {
    fail('max-depth', `数据嵌套深度超过上限 ${maxDepth}。`, { field: path, details: { maxDepth } })
  }
  if (value === null) return null
  const type = typeof value
  if (type === 'string') {
    if (value.length > maxStringLength) {
      fail('max-string-length', `字符串长度超过上限 ${maxStringLength}。`, { field: path, details: { maxStringLength } })
    }
    return value
  }
  if (type === 'number') {
    if (!Number.isFinite(value)) fail('invalid-json-value', '只允许有限数字。', { field: path })
    return value
  }
  if (type === 'boolean') return value
  if (type !== 'object') {
    fail('invalid-json-value', '只允许普通 JSON 值（对象、数组、字符串、有限数字、布尔值、null）。', { field: path })
  }
  if (Array.isArray(value)) {
    if (Object.getOwnPropertySymbols(value).length > 0) {
      fail('invalid-json-value', '数组不能带 Symbol 属性。', { field: path })
    }
    if (value.length > maxArrayLength) {
      fail('max-array-length', `数组长度超过上限 ${maxArrayLength}。`, { field: path, details: { maxArrayLength } })
    }
    const names = Object.getOwnPropertyNames(value)
    for (const name of names) {
      if (name === 'length') continue
      if (!/^(?:0|[1-9][0-9]*)$/.test(name) || Number(name) >= value.length) {
        fail('invalid-json-value', '数组只允许连续的数字下标元素。', { field: pushPath(path, name) })
      }
    }
    const copy = []
    for (let index = 0; index < value.length; index += 1) {
      const childPath = pushPath(path, index)
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor) fail('invalid-json-value', '数组不能包含空位。', { field: childPath })
      if (descriptor.get || descriptor.set) fail('invalid-json-value', '不允许访问器属性。', { field: childPath })
      if (!descriptor.enumerable) fail('invalid-json-value', '只允许可枚举的普通数据属性。', { field: childPath })
      copy.push(cloneJsonValue(descriptor.value, childPath, depth + 1, options))
    }
    return copy
  }
  if (!isPlainObject(value)) {
    fail('invalid-json-value', '只允许普通对象（不接收类实例、Date、Map、函数等）。', { field: path })
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    fail('invalid-json-value', '对象不能带 Symbol 键。', { field: path })
  }
  const ownNames = Object.getOwnPropertyNames(value)
  if (ownNames.length > maxObjectKeys) {
    fail('max-object-keys', `对象键数量超过上限 ${maxObjectKeys}。`, { field: path, details: { maxObjectKeys } })
  }
  const copy = {}
  for (const key of ownNames) {
    const childPath = path ? `${path}.${key}` : key
    if (FORBIDDEN_KEYS.has(key)) {
      fail('forbidden-key', `不允许使用保留键 "${key}"。`, { field: childPath })
    }
    if (key.length > maxKeyLength) {
      fail('max-string-length', `对象键长度超过上限 ${maxKeyLength}。`, { field: childPath, details: { maxKeyLength } })
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || descriptor.get || descriptor.set) fail('invalid-json-value', '不允许访问器属性。', { field: childPath })
    if (!descriptor.enumerable) fail('invalid-json-value', '只允许可枚举的普通数据属性。', { field: childPath })
    // 清单等 JS 调用点可能把可选字段显式写成 undefined；仅清单校验启用“省略 undefined 键”，
    // 页面数据、参数与数组元素仍严格拒绝 undefined。
    if (options.omitUndefinedKeys === true && descriptor.value === undefined) continue
    copy[key] = cloneJsonValue(descriptor.value, childPath, depth + 1, options)
  }
  return copy
}

function assertStringArray(value, path, { maxItems, code, message }) {
  if (!Array.isArray(value)) fail(code, message || '必须为字符串数组。', { field: path })
  if (value.length > maxItems) fail(code, `数量超过上限 ${maxItems}。`, { field: path, details: { max: maxItems } })
  value.forEach((item, index) => {
    if (typeof item !== 'string') fail(code, '数组元素必须为字符串。', { field: pushPath(path, index) })
  })
}

function assertOnlyKeys(object, allowed, code, path, what) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) fail(code, `${what || '对象'}不支持字段 "${key}"。`, { field: pushPath(path, key) })
  }
}

function validatePathSyntax(rawPath) {
  if (typeof rawPath !== 'string') return null
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.length > 256) return null
  const parts = trimmed.split('.')
  // 至少包含一个数据根与一个字段（如 remote.cpu / local.details）；单独的根不构成绑定路径。
  if (parts.length < 2 || parts.length > 12) return null
  if (!PATH_ROOTS.has(parts[0])) return null
  for (let index = 1; index < parts.length; index += 1) {
    const segment = parts[index]
    if (!PATH_SEGMENT_RE.test(segment) || FORBIDDEN_KEYS.has(segment)) return null
  }
  return parts.join('.')
}

/** 解析 {{path}} / {bind:'path'} 使用的字段路径；只接受文档约定的数据根。 */
export function parseBindingPath(path) {
  return validatePathSyntax(path)
}

function validateTemplateString(value, path) {
  let cursor = 0
  for (;;) {
    const open = value.indexOf('{{', cursor)
    if (open === -1) return
    const close = value.indexOf('}}', open + 2)
    if (close === -1) {
      fail('invalid-binding', '插值表达式缺少结束的 }}。', { field: path })
    }
    const expression = value.slice(open + 2, close).trim()
    if (!validatePathSyntax(expression)) {
      const shown = expression.length > 60 ? `${expression.slice(0, 60)}…` : expression
      fail('invalid-binding', `只允许 {{path}} 形式的简单字段绑定，不允许表达式 "${shown}"。`, { field: path })
    }
    cursor = close + 2
  }
}

function validateUiValue(value, path) {
  if (typeof value === 'string') {
    validateTemplateString(value, path)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateUiValue(item, pushPath(path, index)))
    return
  }
  if (isPlainObject(value)) {
    if (hasOwn(value, 'bind')) {
      const keys = Object.keys(value)
      if (keys.length !== 1 || typeof value.bind !== 'string') {
        fail('invalid-binding', '绑定对象必须且只能为 { bind: "path" }。', { field: path })
      }
      const normalized = validatePathSyntax(value.bind)
      if (!normalized) fail('invalid-binding', `绑定路径 "${String(value.bind).slice(0, 80)}" 无效。`, { field: pushPath(path, 'bind') })
      return
    }
    for (const key of Object.keys(value)) validateUiValue(value[key], pushPath(path, key))
  }
}

// 绑定值只能在渲染时校验。此处提前拒绝越界的静态数据和非白名单绘图指令。
function validateGraphic(node, path) {
  const invalid = field => fail('invalid-component', '无效的图形数据或绘图指令。', { field: pushPath(path, field) })
  const binding = value => isPlainObject(value) && hasOwn(value, 'bind')
  const paint = value => typeof value === 'string' && value.length <= 80 &&
    /^(?:\$[A-Za-z][A-Za-z0-9]{0,30}|#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})|transparent|black|white|red|green|blue|orange|purple|gr[ae]y|yellow|teal|rgba?\([\d.%, ]+\))$/i.test(value)
  const canvas = node.type === 'Canvas'
  const key = canvas ? 'draw' : 'values'
  const marks = node[key]
  const max = REMOTE_UI_LIMITS.maxGraphicMarks
  if (!binding(marks) && (!Array.isArray(marks) || marks.length > max)) invalid(key)
  if (canvas) {
    if (!Number.isInteger(node.width) || node.width < 16 || node.width > 640) invalid('width')
    if (!Number.isInteger(node.height) || node.height < 16 || node.height > 320) invalid('height')
    if (Array.isArray(marks)) marks.forEach((mark, i) => {
      const field = 'draw[' + i + ']'
      if (!isPlainObject(mark) || !['rect', 'circle', 'line'].includes(mark.type)) invalid(field + '.type')
      const line = mark.type === 'line'
      const color = line ? 'stroke' : 'fill'
      const dims = line ? { x1: node.width, x2: node.width, y1: node.height, y2: node.height }
        : mark.type === 'circle' ? { x: node.width, y: node.height, radius: Math.max(node.width, node.height) }
        : { x: node.width, y: node.height, width: node.width, height: node.height }
      for (const name of Object.keys(mark)) {
        if (name !== 'type' && name !== color && !(line && name === 'lineWidth') && !hasOwn(dims, name)) invalid(field + '.' + name)
      }
      for (const [name, limit] of Object.entries(dims)) {
        const v = mark[name]
        if (!binding(v) && (!Number.isFinite(v) || v < 0 || v > limit)) invalid(field + '.' + name)
      }
      if (!paint(mark[color])) invalid(field + '.' + color)
      if (line && hasOwn(mark, 'lineWidth') && (!Number.isFinite(mark.lineWidth) || mark.lineWidth < 1 || mark.lineWidth > 16)) invalid(field + '.lineWidth')
    })
  } else {
    if (Array.isArray(marks) && !marks.every(v => Number.isFinite(v) && Math.abs(v) <= 1e9)) invalid(key)
    if (hasOwn(node, 'labels') && !binding(node.labels) && (!Array.isArray(node.labels) || node.labels.length > max ||
        !node.labels.every(v => typeof v === 'string') || (Array.isArray(marks) && marks.length !== node.labels.length))) invalid('labels')
    if (hasOwn(node, 'color') && !paint(node.color)) invalid('color')
  }
  if (hasOwn(node, 'animation')) {
    const a = node.animation
    if (!isPlainObject(a) || a.type !== 'tween' || a.property !== 'opacity' || a.to !== 1 ||
        !Number.isFinite(a.from) || a.from < 0.25 || a.from >= 1 || !Number.isInteger(a.duration) ||
        a.duration < 100 || a.duration > 800 || Object.keys(a).some(k => !['type', 'property', 'from', 'to', 'duration'].includes(k))) invalid('animation')
  }
}

function validateNode(node, path, context) {
  if (!isPlainObject(node)) fail('invalid-component', '组件节点必须为普通对象。', { field: path })
  context.rawNodes += 1
  if (context.rawNodes > REMOTE_UI_LIMITS.maxNodes) {
    fail('node-limit', `组件节点数超过上限 ${REMOTE_UI_LIMITS.maxNodes}（含复合组件定义）。`, {
      field: path,
      details: { kind: 'raw', max: REMOTE_UI_LIMITS.maxNodes },
    })
  }
  const type = node.type
  if (typeof type !== 'string' || !COMPONENT_NAME_RE.test(type)) {
    fail('invalid-component', '组件 type 必须为 PascalCase 名称。', { field: pushPath(path, 'type') })
  }
  if (!BUILTIN_COMPONENT_SET.has(type) && !hasOwn(context.components, type)) {
    fail('invalid-component', `未知组件 "${type}"（不在内置组件集，也未在 components 中定义）。`, { field: pushPath(path, 'type') })
  }
  for (const key of Object.keys(node)) {
    if (key === 'type') continue
    const childPath = pushPath(path, key)
    if (key === 'children') {
      if (!Array.isArray(node.children)) fail('invalid-component', 'children 必须为节点数组。', { field: childPath })
      node.children.forEach((child, index) => validateNode(child, pushPath(childPath, index), context))
    } else if (key === 'fallback') {
      validateNode(node.fallback, childPath, context)
    } else if (key === 'props') {
      if (!isPlainObject(node.props)) fail('invalid-component', 'props 必须为普通对象。', { field: childPath })
      validateUiValue(node.props, childPath)
    } else if (EVENT_PROP_RE.test(key)) {
      const handler = node[key]
      if (!isPlainObject(handler) || Object.keys(handler).length !== 1 || !hasOwn(handler, 'action') || typeof handler.action !== 'string' || !ACTION_ID_RE.test(handler.action)) {
        fail('invalid-action', '事件属性必须为 { action: "已声明的动作 ID" }。', { field: childPath })
      }
      if (!hasOwn(context.actions, handler.action)) {
        fail('unknown-action', `动作 "${handler.action}" 未在 actions 中声明。`, { field: pushPath(childPath, 'action') })
      }
    } else if (key === 'requires') {
      if (!Array.isArray(node.requires) || node.requires.length > 16) {
        fail('invalid-component', 'requires 必须为至多 16 项的能力名数组。', { field: childPath })
      }
      node.requires.forEach((item, index) => {
        if (typeof item !== 'string' || item.length > 64 || !CAPABILITY_RE.test(item)) {
          fail('invalid-component', 'requires 只能包含合法能力名。', { field: pushPath(childPath, index) })
        }
      })
    } else {
      validateUiValue(node[key], childPath)
    }
  }
  if (['Canvas', 'LineChart', 'BarChart'].includes(type)) validateGraphic(node, path)
}

function collectCompositeRefs(node, components, out) {
  if (!isPlainObject(node)) return
  if (typeof node.type === 'string' && hasOwn(components, node.type)) out.add(node.type)
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectCompositeRefs(child, components, out)
  }
  if (node.fallback !== undefined) collectCompositeRefs(node.fallback, components, out)
}

function validateComponentsAndExpansion(rawComponents, actions, pageBody) {
  const components = {}
  const names = Object.keys(rawComponents)
  if (names.length > REMOTE_UI_LIMITS.maxComponents) {
    fail('component-limit', `自定义组件数量超过上限 ${REMOTE_UI_LIMITS.maxComponents}。`, { field: 'page.components', details: { max: REMOTE_UI_LIMITS.maxComponents } })
  }
  for (const name of names) {
    const path = `page.components.${name}`
    if (!COMPONENT_NAME_RE.test(name)) fail('invalid-component', '自定义组件名必须为 PascalCase（首字母大写，仅字母数字）。', { field: path })
    if (BUILTIN_COMPONENT_SET.has(name)) fail('invalid-component', `自定义组件不能覆盖内置组件 "${name}"。`, { field: path })
    const definition = rawComponents[name]
    if (!isPlainObject(definition)) fail('invalid-component', '自定义组件定义必须为普通对象。', { field: path })
    assertOnlyKeys(definition, new Set(['props', 'body']), 'invalid-component', path, '自定义组件')
    if (!hasOwn(definition, 'body')) fail('invalid-component', '自定义组件缺少 body。', { field: `${path}.body` })
    let props
    if (definition.props !== undefined) {
      if (!Array.isArray(definition.props)) fail('invalid-component', '自定义组件 props 必须为字符串数组。', { field: `${path}.props` })
      if (definition.props.length > REMOTE_UI_LIMITS.maxComponentProps) {
        fail('invalid-component', `自定义组件 props 数量超过上限 ${REMOTE_UI_LIMITS.maxComponentProps}。`, { field: `${path}.props` })
      }
      const seen = new Set()
      for (let index = 0; index < definition.props.length; index += 1) {
        const prop = definition.props[index]
        if (typeof prop !== 'string' || !PROP_NAME_RE.test(prop)) fail('invalid-component', 'props 名称无效。', { field: `${path}.props[${index}]` })
        if (seen.has(prop)) fail('invalid-component', `props 名称 "${prop}" 重复。`, { field: `${path}.props[${index}]` })
        seen.add(prop)
      }
      props = definition.props.slice()
    }
    components[name] = props ? { props, body: definition.body } : { body: definition.body }
  }

  const context = { components, actions, rawNodes: 0 }
  for (const name of names) validateNode(components[name].body, `page.components.${name}.body`, context)
  validateNode(pageBody, 'page.body', context)

  // 复合组件环检测（含未使用定义）。
  const dependencies = new Map()
  for (const name of names) {
    const refs = new Set()
    collectCompositeRefs(components[name].body, components, refs)
    dependencies.set(name, refs)
  }
  const marks = new Map()
  const trail = []
  function visit(name) {
    const mark = marks.get(name)
    if (mark === 2) return
    if (mark === 1) {
      const start = trail.indexOf(name)
      const cycle = [...trail.slice(start), name]
      fail('component-cycle', `自定义组件存在递归引用：${cycle.join(' -> ')}。`, {
        field: `page.components.${name}.body`,
        details: { cycle },
      })
    }
    marks.set(name, 1)
    trail.push(name)
    for (const dependency of dependencies.get(name)) visit(dependency)
    trail.pop()
    marks.set(name, 2)
  }
  for (const name of names) visit(name)

  // 展开后节点数（带记忆化与封顶，避免复合组件指数展开）。
  const cap = REMOTE_UI_LIMITS.maxExpandedNodes + 1
  const expandedMemo = new Map()
  function expandedNode(node) {
    let total = 1
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        total += expandedNode(child)
        if (total >= cap) return cap
      }
    }
    if (node.fallback !== undefined) {
      total += expandedNode(node.fallback)
      if (total >= cap) return cap
    }
    if (typeof node.type === 'string' && hasOwn(components, node.type)) {
      total += expandedComposite(node.type)
      if (total >= cap) return cap
    }
    return total
  }
  function expandedComposite(name) {
    if (expandedMemo.has(name)) return expandedMemo.get(name)
    const total = Math.min(cap, expandedNode(components[name].body))
    expandedMemo.set(name, total)
    return total
  }
  for (const name of names) {
    if (expandedComposite(name) > REMOTE_UI_LIMITS.maxExpandedNodes) {
      fail('node-limit', `复合组件 "${name}" 展开后的节点数超过上限 ${REMOTE_UI_LIMITS.maxExpandedNodes}。`, {
        field: `page.components.${name}.body`,
        details: { kind: 'expanded', max: REMOTE_UI_LIMITS.maxExpandedNodes },
      })
    }
  }
  const bodyExpanded = expandedNode(pageBody)
  if (bodyExpanded > REMOTE_UI_LIMITS.maxExpandedNodes) {
    fail('node-limit', `页面展开后的节点数超过上限 ${REMOTE_UI_LIMITS.maxExpandedNodes}。`, {
      field: 'page.body',
      details: { kind: 'expanded', max: REMOTE_UI_LIMITS.maxExpandedNodes },
    })
  }
  return components
}

function normalizeActions(rawActions, hasManifest, manifest) {
  if (rawActions === undefined) return {}
  if (!isPlainObject(rawActions)) fail('invalid-action', 'actions 必须为普通对象。', { field: 'page.actions' })
  const ids = Object.keys(rawActions)
  if (ids.length > REMOTE_UI_LIMITS.maxActions) {
    fail('action-limit', `actions 数量超过上限 ${REMOTE_UI_LIMITS.maxActions}。`, { field: 'page.actions', details: { max: REMOTE_UI_LIMITS.maxActions } })
  }
  const methodMap = new Map()
  if (hasManifest) {
    if (!Array.isArray(manifest.methods)) fail('invalid-manifest', 'manifest.methods 必须为数组。', { field: 'manifest.methods' })
    for (const method of manifest.methods) {
      if (isPlainObject(method) && typeof method.id === 'string') methodMap.set(method.id, method)
    }
  }
  const actions = {}
  for (const id of ids) {
    const path = `page.actions.${id}`
    if (!ACTION_ID_RE.test(id)) fail('invalid-action', '动作 ID 无效。', { field: path })
    const action = rawActions[id]
    if (!isPlainObject(action)) fail('invalid-action', '动作定义必须为普通对象。', { field: path })
    if (action.type === 'set') {
      assertOnlyKeys(action, new Set(['type', 'target', 'value']), 'invalid-action', path, 'set 动作')
      const target = typeof action.target === 'string' ? validatePathSyntax(action.target) : null
      if (!target || !target.startsWith('local.')) {
        fail('invalid-action', 'set.target 必须为 local 下的字段路径。', { field: `${path}.target` })
      }
      if (!hasOwn(action, 'value')) fail('invalid-action', 'set 动作必须提供 value（可为 null）。', { field: `${path}.value` })
      actions[id] = { type: 'set', target, value: action.value }
    } else if (action.type === 'call') {
      assertOnlyKeys(action, new Set(['type', 'method', 'params']), 'invalid-action', path, 'call 动作')
      if (typeof action.method !== 'string' || !METHOD_ID_RE.test(action.method)) {
        fail('invalid-action', 'call.method 必须为合法方法 ID。', { field: `${path}.method` })
      }
      const rawParams = action.params === undefined ? {} : action.params
      if (!isPlainObject(rawParams)) fail('invalid-action', 'call.params 必须为普通对象。', { field: `${path}.params` })
      let params = rawParams
      if (hasManifest) {
        const method = methodMap.get(action.method)
        if (!method) fail('unknown-method', `动作 "${id}" 调用的方法 "${action.method}" 未在清单中声明。`, { field: `${path}.method` })
        params = validateParamsInternal(method.params, rawParams, { prefix: `${path}.params` })
      }
      actions[id] = { type: 'call', method: action.method, params }
    } else {
      fail('invalid-action', 'action.type 只支持 set 或 call。', { field: `${path}.type` })
    }
  }
  return actions
}

/**
 * 校验并规范化扩展清单。返回独立副本，不修改输入；错误码稳定（invalid-manifest 等）。
 * 可选 owner 为可信归属标签，写入规范化结果的 owner 字段（不信任清单自报值）。
 */
export function validateManifest(manifest, options = {}) {
  if (!isPlainObject(options)) fail('invalid-manifest', 'validateManifest 的选项必须为普通对象。', { field: 'options' })
  let owner
  if (options.owner !== undefined) {
    if (typeof options.owner !== 'string' || !options.owner.trim() || options.owner.length > REMOTE_UI_LIMITS.maxNameLength || /[\u0000-\u001f\u007f]/.test(options.owner)) {
      fail('invalid-manifest', `owner 必须为 1..${REMOTE_UI_LIMITS.maxNameLength} 字符且不含控制字符。`, { field: 'owner' })
    }
    owner = options.owner
  }
  if (!isPlainObject(manifest)) fail('invalid-manifest', '清单必须为普通对象。', { field: 'manifest' })
  const raw = cloneJsonValue(manifest, 'manifest', 0, { omitUndefinedKeys: true })
  if (jsonByteLength(raw) > REMOTE_UI_LIMITS.maxManifestBytes) {
    fail('manifest-too-large', `清单序列化后超过 ${REMOTE_UI_LIMITS.maxManifestBytes} 字节上限。`, {
      field: 'manifest',
      details: { maxBytes: REMOTE_UI_LIMITS.maxManifestBytes },
    })
  }
  const bad = (message, field, details) => fail('invalid-manifest', message, { field, details })

  if (typeof raw.extensionId !== 'string' || !EXTENSION_ID_RE.test(raw.extensionId)) {
    bad('extensionId 必须形如 "namespace:name"（小写字母/数字/._-，两段各 1..64 字符）。', 'manifest.extensionId')
  }
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > REMOTE_UI_LIMITS.maxNameLength) {
    bad(`name 必须为非空字符串且不超过 ${REMOTE_UI_LIMITS.maxNameLength} 字符。`, 'manifest.name')
  }
  if (typeof raw.version !== 'string' || !VERSION_RE.test(raw.version)) {
    bad(`version 必须为 1..${REMOTE_UI_LIMITS.maxVersionLength} 位版本标识（字母数字开头，可含 . _ + -）。`, 'manifest.version')
  }
  let description
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string' || raw.description.length > REMOTE_UI_LIMITS.maxDescriptionLength) {
      bad(`description 必须为不超过 ${REMOTE_UI_LIMITS.maxDescriptionLength} 字符的字符串。`, 'manifest.description')
    }
    if (raw.description.length > 0) description = raw.description
  }

  // protocols：非空整数数组，必须包含 1；规范化时去重升序。
  if (!Array.isArray(raw.protocols) || raw.protocols.length === 0 || raw.protocols.length > REMOTE_UI_LIMITS.maxProtocols) {
    bad(`protocols 必须为 1..${REMOTE_UI_LIMITS.maxProtocols} 项的协议版本数组。`, 'manifest.protocols')
  }
  const protocolSet = new Set()
  raw.protocols.forEach((item, index) => {
    if (!Number.isSafeInteger(item) || item < 1 || item > 999) bad('protocols 只能包含 1..999 的整数。', `manifest.protocols[${index}]`)
    if (protocolSet.has(item)) bad(`protocols 中的版本 ${item} 重复。`, `manifest.protocols[${index}]`)
    protocolSet.add(item)
  })
  if (!protocolSet.has(REMOTE_UI_VERSION)) bad(`protocols 必须包含本宿主支持的协议版本 ${REMOTE_UI_VERSION}。`, 'manifest.protocols')
  const protocols = [...protocolSet].sort((a, b) => a - b)

  // entries：非空、无重复，且只能来自宿主分配的入口集合。
  if (!Array.isArray(raw.entries) || raw.entries.length === 0 || raw.entries.length > REMOTE_UI_LIMITS.maxEntries) {
    bad(`entries 必须为非空数组且不超过 ${REMOTE_UI_LIMITS.maxEntries} 项。`, 'manifest.entries')
  }
  const entrySet = new Set()
  raw.entries.forEach((item, index) => {
    if (typeof item !== 'string' || !ENTRY_SET.has(item)) {
      bad(`entries[${index}] 不是允许的入口 ID（${REMOTE_UI_ENTRIES.join(', ')}）。`, `manifest.entries[${index}]`)
    }
    if (entrySet.has(item)) bad(`entries 中的 "${item}" 重复。`, `manifest.entries[${index}]`)
    entrySet.add(item)
  })
  const entries = raw.entries.slice()

  // required / optional 能力数组。
  const normalizeCapabilities = (value, field) => {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > REMOTE_UI_LIMITS.maxCapabilities) {
      bad(`${field} 必须为字符串数组且不超过 ${REMOTE_UI_LIMITS.maxCapabilities} 项。`, `manifest.${field}`)
    }
    const seen = new Set()
    const output = []
    value.forEach((item, index) => {
      if (typeof item !== 'string' || item.length > 64 || !CAPABILITY_RE.test(item)) {
        bad(`${field}[${index}] 不是合法能力名。`, `manifest.${field}[${index}]`)
      }
      if (seen.has(item)) bad(`${field} 中的 "${item}" 重复。`, `manifest.${field}[${index}]`)
      seen.add(item)
      output.push(item)
    })
    return output
  }
  const required = normalizeCapabilities(raw.required, 'required')
  const optional = normalizeCapabilities(raw.optional, 'optional')
  for (const capability of required) {
    if (optional.includes(capability)) bad(`能力 "${capability}" 不能同时出现在 required 与 optional 中。`, 'manifest.optional')
  }

  // permissions。
  let permissions = []
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions) || raw.permissions.length > REMOTE_UI_LIMITS.maxPermissions) {
      bad(`permissions 必须为字符串数组且不超过 ${REMOTE_UI_LIMITS.maxPermissions} 项。`, 'manifest.permissions')
    }
    const seenPermissions = new Set()
    raw.permissions.forEach((item, index) => {
      if (typeof item !== 'string' || !PERMISSION_RE.test(item)) {
        bad(`permissions[${index}] 不是合法权限名。`, `manifest.permissions[${index}]`)
      }
      if (seenPermissions.has(item)) bad(`permissions 中的 "${item}" 重复。`, `manifest.permissions[${index}]`)
      seenPermissions.add(item)
    })
    permissions = raw.permissions.slice()
  }

  // methods。
  const rawMethods = raw.methods === undefined ? [] : raw.methods
  if (!Array.isArray(rawMethods) || rawMethods.length > REMOTE_UI_LIMITS.maxMethods) {
    bad(`methods 必须为数组且不超过 ${REMOTE_UI_LIMITS.maxMethods} 项。`, 'manifest.methods')
  }
  const methods = []
  const seenMethods = new Set()
  rawMethods.forEach((method, index) => {
    const base = `methods[${index}]`
    if (!isPlainObject(method)) bad('方法定义必须为普通对象。', base)
    if (typeof method.id !== 'string' || !METHOD_ID_RE.test(method.id)) {
      bad('方法 id 必须为 1..64 位字母开头的字母数字/._- 标识。', `${base}.id`)
    }
    if (seenMethods.has(method.id)) bad(`方法 id "${method.id}" 重复。`, `${base}.id`)
    seenMethods.add(method.id)
    if (method.effect !== 'read' && method.effect !== 'write') bad('方法 effect 必须为 "read" 或 "write"。', `${base}.effect`)
    let permission
    if (method.permission !== undefined) {
      if (typeof method.permission !== 'string' || !PERMISSION_RE.test(method.permission)) {
        bad('方法 permission 不是合法权限名。', `${base}.permission`)
      }
      if (!permissions.includes(method.permission)) {
        bad(`方法权限 "${method.permission}" 未在清单 permissions 中声明。`, `${base}.permission`)
      }
      permission = method.permission
    }
    const params = method.params === undefined ? {} : method.params
    compileParamsSchema(params, `${base}.params`)
    methods.push({ id: method.id, effect: method.effect, ...(permission !== undefined ? { permission } : {}), params })
  })

  const normalized = {
    extensionId: raw.extensionId,
    name: raw.name,
    version: raw.version,
    ...(description !== undefined ? { description } : {}),
    protocols,
    entries,
    required,
    optional,
    permissions,
    methods,
  }
  if (owner !== undefined) normalized.owner = owner
  return normalized
}

/**
 * 校验并规范化 render 返回的页面定义。返回独立副本，不修改输入。
 * 第二个参数为 validateManifest 的结果；传入后会校验 call 动作引用的方法与参数。
 */
export function validatePageDefinition(definition, manifest) {
  if (!isPlainObject(definition)) fail('invalid-page', '页面定义必须为普通对象。', { field: 'page' })
  const hasManifest = manifest !== undefined && manifest !== null
  if (hasManifest && (!isPlainObject(manifest) || !Array.isArray(manifest.methods))) {
    fail('invalid-manifest', 'validatePageDefinition 的 manifest 参数必须是已规范化的清单。', { field: 'manifest' })
  }
  const raw = cloneJsonValue(definition, 'page', 0)
  for (const key of Object.keys(raw)) {
    if (!PAGE_KEYS.has(key)) fail('invalid-page', `不支持的页面定义字段 "${key}"。`, { field: `page.${key}` })
  }
  for (const key of ['meta', 'state', 'body']) {
    if (!hasOwn(raw, key)) fail('invalid-page', `页面定义缺少 ${key}。`, { field: `page.${key}` })
  }

  if (!isPlainObject(raw.meta)) fail('invalid-page', 'meta 必须为普通对象。', { field: 'page.meta' })
  if (typeof raw.meta.id !== 'string' || !META_ID_RE.test(raw.meta.id)) {
    fail('invalid-page', 'meta.id 必须为 1..64 位字母数字/._- 标识。', { field: 'page.meta.id' })
  }
  if (typeof raw.meta.title !== 'string' || !raw.meta.title.trim() || raw.meta.title.length > REMOTE_UI_LIMITS.maxNameLength) {
    fail('invalid-page', `meta.title 必须为非空字符串且不超过 ${REMOTE_UI_LIMITS.maxNameLength} 字符。`, { field: 'page.meta.title' })
  }
  if (raw.meta.entry !== undefined) {
    if (typeof raw.meta.entry !== 'string' || !ENTRY_SET.has(raw.meta.entry)) {
      fail('entry-not-allowed', 'meta.entry 不是协议允许的入口。', { field: 'page.meta.entry' })
    }
    if (hasManifest && Array.isArray(manifest.entries) && !manifest.entries.includes(raw.meta.entry)) {
      fail('entry-not-allowed', `meta.entry "${raw.meta.entry}" 未在清单 entries 中声明。`, { field: 'page.meta.entry' })
    }
  }

  if (hasOwn(raw, 'theme') && !isPlainObject(raw.theme)) {
    fail('invalid-page', 'theme 必须为普通对象。', { field: 'page.theme' })
  }

  if (!isPlainObject(raw.state)) fail('invalid-page', 'state 必须为普通对象。', { field: 'page.state' })
  assertOnlyKeys(raw.state, new Set(['remote', 'local']), 'invalid-page', 'page.state', 'state')
  if (!isPlainObject(raw.state.remote)) fail('invalid-page', 'state.remote 必须为普通对象。', { field: 'page.state.remote' })
  if (raw.state.local !== undefined && !isPlainObject(raw.state.local)) {
    fail('invalid-page', 'state.local 必须为普通对象。', { field: 'page.state.local' })
  }

  const rawActions = raw.actions
  if (rawActions !== undefined && !isPlainObject(rawActions)) fail('invalid-action', 'actions 必须为普通对象。', { field: 'page.actions' })
  const actions = normalizeActions(rawActions, hasManifest, hasManifest ? manifest : undefined)

  const components = validateComponentsAndExpansion(raw.components === undefined ? {} : raw.components, actions, raw.body)

  const normalized = {
    meta: raw.meta,
    ...(hasOwn(raw, 'theme') ? { theme: raw.theme } : {}),
    state: { remote: raw.state.remote, local: raw.state.local === undefined ? {} : raw.state.local },
    components,
    body: raw.body,
    actions,
  }
  if (jsonByteLength(normalized) > REMOTE_UI_LIMITS.maxPageBytes) {
    fail('snapshot-too-large', `页面定义超过 ${REMOTE_UI_LIMITS.maxPageBytes} 字节上限。`, { field: 'page', details: { maxBytes: REMOTE_UI_LIMITS.maxPageBytes } })
  }
  return normalized
}

// The host and the offline authoring tool must accept the same declarative
// subset. The raw manifest (minus dataSource) is also used for registration.
export function validateDshuiDefinition({manifest: raw, page, pages = {}}, skin) {
  const {dataSource: source = 'static', pages:order = ['main'], ...fields} = raw
  let manifest = validateManifest(fields)
  const {extensionId, name, version, entries, permissions, methods} = manifest
  const reject = (field, message) => fail('invalid-page', message, {field})
  if (!extensionId.startsWith('dshui:')) reject('extensionId', '页面包的扩展 ID 必须以 dshui: 开头。')
  if (entries.length !== 1 || entries[0] !== 'plugins') reject('entries', '页面包只允许 plugins 入口。')
  if (methods.length || permissions.length) reject('methods/permissions', '页面包不允许注册方法或申请权限。')
  if (version.length > 32) reject('version', '页面包版本号最多 32 个字符。')
  if (!['static','system','feed'].includes(source)) reject('dataSource', '数据源仅支持 static、system 或 feed。')
  if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)) reject('name', '名称中不允许控制字符。')
  if (!Array.isArray(order) || order[0] !== 'main' || order.length > 8 || new Set(order).size !== order.length ||
      !isPlainObject(pages) || Object.keys(pages).length !== order.length-1 ||
      order.slice(1).some(id=>typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(id) || !hasOwn(pages,id)))
    reject('pages','页面清单与源文件不一致。')
  const multiple = order.length > 1
  if (multiple && !manifest.required.includes('package.pages')) {
    fields.required = [...manifest.required,'package.pages']
    manifest = validateManifest(fields)
  }
  const keys = source === 'static' ? [] : source === 'feed' ? ['feed','connected'] : ['cpu','memory','uptime']
  const definitions = order.map(id => {
    const path = 'pages/'+id+'.json'
    let def
    try { def = validatePageDefinition(id === 'main' ? page : pages[id], manifest) }
    catch (error) {
      if (multiple) reject(path+'.'+(error.field || 'page'),error.message)
      throw error
    }
    if (hasOwn(def.meta,'dshui')) reject(path+'.meta.dshui','此字段由主机生成。')
    if (multiple && (def.meta.id !== id || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(def.meta.title)))
      reject(path+'.meta','页面标识必须与文件名一致，标题不能包含控制字符。')
    for (const action of Object.values(def.actions)) {
      if (action.type !== 'set') reject('actions', '页面包只允许本地 set 动作。')
      if (multiple && action.target === 'local.page' && !order.includes(action.value))
        reject(path+'.actions','跳转目标必须是清单内的页面标识。')
    }
    for (const key of keys) if (hasOwn(def.state.remote,key))
      reject('state.remote.'+key, path+' 中此字段由主机填充，请从初始数据中移除。')
    return def
  })
  // A single authorized snapshot and event stream serve all routes. The skin
  // itself is never put in page data and is fetched separately on explicit request.
  const main = definitions[0]
  const companion = skin && {id:skin.id,name:skin.name,revision:skin.revision,version:skin.version}
  if (multiple || companion) {
    main.meta.dshui = {pages:definitions.slice(1), keys, ...(companion ? {skin:companion} : {})}
    validatePageDefinition(main,manifest)
    if (jsonByteLength(main) > REMOTE_UI_LIMITS.maxSnapshotBytes - 2048 - (source === 'feed' ? 16384 : 0))
      reject('pages','合并后的页面超过快照预算，请缩减内容。')
  }
  if (keys.length) validatePageDefinition({...main,state:{...main.state,remote:{
    ...main.state.remote,...Object.fromEntries(keys.map(key => [key,0])),
  }}},manifest)
  // Include the host-generated installation suffix in the manifest budget.
  validateManifest({...fields,version:version + '.' + '0'.repeat(24)})
  return {fields, source, extensionId, name, version, main, companion,
    titles:definitions.map(def=>def.meta.title)}
}

// ---------------------------------------------------------------------------
// 参数 schema 编译与校验
// ---------------------------------------------------------------------------

function isJsonObjectSchema(schema) {
  if (!isPlainObject(schema)) return false
  if (schema.type === 'object' && (hasOwn(schema, 'properties') || hasOwn(schema, 'required') || hasOwn(schema, 'additionalProperties'))) return true
  if (!hasOwn(schema, 'type') && hasOwn(schema, 'properties') && isPlainObject(schema.properties)
    && (hasOwn(schema, 'required') || hasOwn(schema, 'additionalProperties'))) return true
  return false
}

function compileDescriptor(descriptor, field) {
  let raw = descriptor
  if (typeof raw === 'string') raw = { type: raw }
  if (!isPlainObject(raw)) {
    fail('invalid-manifest', '参数描述必须为字符串或普通对象。', { field })
  }
  let type = raw.type
  if (type === undefined) {
    if (hasOwn(raw, 'properties')) type = 'object'
    else if (hasOwn(raw, 'items')) type = 'array'
    else if (hasOwn(raw, 'enum')) type = 'any'
    else {
      fail('invalid-manifest', '参数描述缺少 type。', { field })
    }
  }
  if (typeof type !== 'string' || !PARAM_TYPES.has(type)) {
    fail('invalid-manifest', `不支持的参数类型 "${String(type)}"。`, { field: `${field}.type` })
  }
  if (raw.nullable !== undefined && typeof raw.nullable !== 'boolean') {
    fail('invalid-manifest', 'nullable 必须为布尔值。', { field: `${field}.nullable` })
  }
  const compiled = { type, nullable: raw.nullable === true }
  if (raw.enum !== undefined) {
    if (!Array.isArray(raw.enum) || raw.enum.length === 0 || raw.enum.length > 64) {
      fail('invalid-manifest', 'enum 必须为 1..64 项的数组。', { field: `${field}.enum` })
    }
    compiled.enum = []
    for (let index = 0; index < raw.enum.length; index += 1) {
      const item = raw.enum[index]
      if (item !== null && !['string', 'number', 'boolean'].includes(typeof item)) {
        fail('invalid-manifest', 'enum 只允许字符串、数字、布尔值或 null。', { field: `${field}.enum[${index}]` })
      }
      if (typeof item === 'number' && !Number.isFinite(item)) fail('invalid-manifest', 'enum 数字必须有限。', { field: `${field}.enum[${index}]` })
      if (type === 'string' && typeof item !== 'string') fail('invalid-manifest', '字符串参数的 enum 只能包含字符串。', { field: `${field}.enum[${index}]` })
      if ((type === 'number' || type === 'integer') && (typeof item !== 'number' || !Number.isFinite(item))) {
        fail('invalid-manifest', '数字参数的 enum 只能包含有限数字。', { field: `${field}.enum[${index}]` })
      }
      if (type === 'integer' && (typeof item !== 'number' || !Number.isSafeInteger(item))) {
        fail('invalid-manifest', '整数参数的 enum 只能包含安全整数。', { field: `${field}.enum[${index}]` })
      }
      if (type === 'boolean' && typeof item !== 'boolean') fail('invalid-manifest', '布尔参数的 enum 只能包含布尔值。', { field: `${field}.enum[${index}]` })
      compiled.enum.push(item)
    }
  }
  if (type === 'string') {
    for (const key of ['minLength', 'maxLength']) {
      if (raw[key] !== undefined && (!Number.isInteger(raw[key]) || raw[key] < 0)) {
        fail('invalid-manifest', `${key} 必须为非负整数。`, { field: `${field}.${key}` })
      }
    }
    const minLength = raw.minLength ?? 0
    const maxLength = Math.min(raw.maxLength ?? REMOTE_UI_LIMITS.maxStringLength, REMOTE_UI_LIMITS.maxStringLength)
    if (minLength > maxLength) fail('invalid-manifest', 'minLength 不能大于 maxLength。', { field })
    compiled.minLength = minLength
    compiled.maxLength = maxLength
  } else if (type === 'number' || type === 'integer') {
    // 同时接受简写 min/max 与 JSON Schema 的 minimum/maximum。
    const minValue = raw.min !== undefined ? raw.min : raw.minimum
    const maxValue = raw.max !== undefined ? raw.max : raw.maximum
    for (const [key, value] of [['min', minValue], ['max', maxValue]]) {
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
        fail('invalid-manifest', `${key} 必须为有限数字。`, { field: `${field}.${key}` })
      }
    }
    if (minValue !== undefined && maxValue !== undefined && minValue > maxValue) {
      fail('invalid-manifest', 'min 不能大于 max。', { field })
    }
    if (minValue !== undefined) compiled.min = minValue
    if (maxValue !== undefined) compiled.max = maxValue
  } else if (type === 'array') {
    for (const key of ['minItems', 'maxItems']) {
      if (raw[key] !== undefined && (!Number.isInteger(raw[key]) || raw[key] < 0)) {
        fail('invalid-manifest', `${key} 必须为非负整数。`, { field: `${field}.${key}` })
      }
    }
    const minItems = raw.minItems ?? 0
    const maxItems = Math.min(raw.maxItems ?? REMOTE_UI_LIMITS.maxParamsArrayItems, REMOTE_UI_LIMITS.maxParamsArrayItems)
    if (minItems > maxItems) fail('invalid-manifest', 'minItems 不能大于 maxItems。', { field })
    compiled.minItems = minItems
    compiled.maxItems = maxItems
    compiled.items = raw.items === undefined ? null : compileDescriptor(raw.items, `${field}.items`)
  } else if (type === 'object') {
    const properties = raw.properties === undefined ? {} : raw.properties
    if (!isPlainObject(properties)) fail('invalid-manifest', 'properties 必须为普通对象。', { field: `${field}.properties` })
    const names = Object.keys(properties)
    if (names.length > REMOTE_UI_LIMITS.maxParamProperties) {
      fail('invalid-manifest', `对象参数属性数量超过上限 ${REMOTE_UI_LIMITS.maxParamProperties}。`, { field: `${field}.properties` })
    }
    const compiledProperties = {}
    for (const name of names) {
      if (!PARAM_NAME_RE.test(name)) fail('invalid-manifest', `参数属性名 "${name}" 无效。`, { field: `${field}.properties.${name}` })
      compiledProperties[name] = compileDescriptor(properties[name], `${field}.properties.${name}`)
    }
    const required = raw.required === undefined ? [] : raw.required
    if (!Array.isArray(required)) fail('invalid-manifest', 'required 必须为字符串数组。', { field: `${field}.required` })
    const requiredSet = new Set()
    for (let index = 0; index < required.length; index += 1) {
      const name = required[index]
      if (typeof name !== 'string' || !hasOwn(compiledProperties, name)) {
        fail('invalid-manifest', `required 中的 "${String(name)}" 必须是已声明的属性。`, { field: `${field}.required[${index}]` })
      }
      if (requiredSet.has(name)) fail('invalid-manifest', `required 中的 "${name}" 重复。`, { field: `${field}.required[${index}]` })
      requiredSet.add(name)
    }
    const additional = raw.additionalProperties
    if (additional !== undefined && typeof additional !== 'boolean') {
      fail('invalid-manifest', 'additionalProperties 只支持布尔值。', { field: `${field}.additionalProperties` })
    }
    compiled.properties = compiledProperties
    compiled.required = requiredSet
    compiled.additionalProperties = additional === true
  }
  return compiled
}

function compileParamsSchema(schema, field) {
  if (!isPlainObject(schema)) {
    fail('invalid-manifest', '方法 params 必须为普通对象（可用 {} 表示不接受参数）。', { field })
  }
  if (isJsonObjectSchema(schema)) {
    if (schema.type !== undefined && schema.type !== 'object') {
      fail('invalid-manifest', '顶层参数 schema 的 type 必须为 object。', { field: `${field}.type` })
    }
    const descriptor = {}
    for (const key of ['properties', 'required', 'additionalProperties', 'nullable']) {
      if (hasOwn(schema, key)) descriptor[key] = schema[key]
    }
    return compileDescriptor(descriptor, field)
  }
  if (hasOwn(schema, 'type')) {
    fail('invalid-manifest', '顶层 params 必须是参数描述表或 { type:"object", properties:{...} }。', { field: `${field}.type` })
  }
  // 参数描述表：顶层每个键都是参数名。
  const properties = {}
  const required = []
  const names = Object.keys(schema)
  if (names.length > REMOTE_UI_LIMITS.maxParamProperties) {
    fail('invalid-manifest', `参数数量超过上限 ${REMOTE_UI_LIMITS.maxParamProperties}。`, { field })
  }
  for (const name of names) {
    if (!PARAM_NAME_RE.test(name)) fail('invalid-manifest', `参数名 "${name}" 无效。`, { field: `${field}.${name}` })
    const original = schema[name]
    let descriptor = original
    let outerRequired = false
    // 描述表中 required:true 表示该顶层参数必填；嵌套 object 的 required 数组则是其子属性必填表。
    // 若对象参数同时需要“自身必填 + 子属性必填”，请使用 JSON Schema 风格顶层声明。
    if (isPlainObject(original) && original.required === true) {
      outerRequired = true
      descriptor = { ...original }
      delete descriptor.required
    } else if (isPlainObject(original) && original.required !== undefined && !Array.isArray(original.required)) {
      fail('invalid-manifest', 'required 必须为布尔值（描述表）或字符串数组（对象子属性）。', { field: `${field}.${name}.required` })
    } else if (isPlainObject(original) && Array.isArray(original.required) && original.type !== 'object' && !hasOwn(original, 'properties')) {
      fail('invalid-manifest', 'required 数组只能用于 type:"object" 的参数描述。', { field: `${field}.${name}.required` })
    }
    properties[name] = compileDescriptor(descriptor, `${field}.${name}`)
    if (outerRequired) required.push(name)
  }
  return { type: 'object', properties, required: new Set(required), additionalProperties: false }
}

function paramsFail(message, field) {
  fail('invalid-params', message, { field })
}

function validateCompiledValue(compiled, value, path) {
  if (value === null) {
    if (compiled.nullable) return
    if (!(compiled.type === 'any' && compiled.enum && compiled.enum.includes(null))) paramsFail('参数不能为 null。', path)
  }
  switch (compiled.type) {
    case 'any':
      break
    case 'string':
      if (typeof value !== 'string') paramsFail('参数必须为字符串。', path)
      if (value.length < compiled.minLength) paramsFail(`字符串长度不能小于 ${compiled.minLength}。`, path)
      if (value.length > compiled.maxLength) paramsFail(`字符串长度不能超过 ${compiled.maxLength}。`, path)
      break
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) paramsFail('参数必须为有限数字。', path)
      if (compiled.min !== undefined && value < compiled.min) paramsFail(`数字不能小于 ${compiled.min}。`, path)
      if (compiled.max !== undefined && value > compiled.max) paramsFail(`数字不能大于 ${compiled.max}。`, path)
      break
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) paramsFail('参数必须为安全整数。', path)
      if (compiled.min !== undefined && value < compiled.min) paramsFail(`整数不能小于 ${compiled.min}。`, path)
      if (compiled.max !== undefined && value > compiled.max) paramsFail(`整数不能大于 ${compiled.max}。`, path)
      break
    case 'boolean':
      if (typeof value !== 'boolean') paramsFail('参数必须为布尔值。', path)
      break
    case 'array':
      if (!Array.isArray(value)) paramsFail('参数必须为数组。', path)
      if (value.length < compiled.minItems) paramsFail(`数组长度不能小于 ${compiled.minItems}。`, path)
      if (value.length > compiled.maxItems) paramsFail(`数组长度不能超过 ${compiled.maxItems}。`, path)
      if (compiled.items) value.forEach((item, index) => validateCompiledValue(compiled.items, item, `${path}[${index}]`))
      break
    case 'object': {
      if (!isPlainObject(value)) paramsFail('参数必须为普通对象。', path)
      for (const name of compiled.required) {
        if (!hasOwn(value, name)) paramsFail(`缺少必填参数 "${name}"。`, `${path}.${name}`)
      }
      for (const key of Object.keys(value)) {
        if (hasOwn(compiled.properties, key)) {
          validateCompiledValue(compiled.properties[key], value[key], `${path}.${key}`)
        } else if (!compiled.additionalProperties) {
          paramsFail(`不允许的参数 "${key}"。`, `${path}.${key}`)
        }
      }
      break
    }
    default:
      paramsFail('参数类型不受支持。', path)
  }
  if (compiled.enum) {
    const matched = compiled.enum.some(item => item === value || (typeof item === 'number' && typeof value === 'number' && Object.is(item, value)))
    if (!matched) paramsFail('参数值不在允许的枚举范围内。', path)
  }
}

function validateParamsInternal(schema, params, { prefix = 'params' } = {}) {
  const compiled = compileParamsSchema(schema === undefined ? {} : schema, 'params')
  const rawParams = params === undefined ? {} : params
  let normalized
  try {
    normalized = cloneJsonValue(rawParams, prefix, 0, {
      maxDepth: REMOTE_UI_LIMITS.maxParamsDepth,
      maxStringLength: REMOTE_UI_LIMITS.maxStringLength,
      maxArrayLength: REMOTE_UI_LIMITS.maxParamsArrayItems,
      maxObjectKeys: REMOTE_UI_LIMITS.maxObjectKeys,
      maxKeyLength: 64,
    })
  } catch (error) {
    if (isRemoteUiError(error) && (error.code === 'forbidden-key' || error.code === 'invalid-json-value' || error.code.startsWith('max-'))) {
      throw new RemoteUiError('invalid-params', `参数不是合法 JSON：${error.message}`, { field: error.field || prefix, details: { reason: error.code } })
    }
    throw error
  }
  if (!isPlainObject(normalized)) paramsFail('参数必须为普通对象。', prefix)
  if (jsonByteLength(normalized) > REMOTE_UI_LIMITS.maxParamsBytes) {
    paramsFail(`参数序列化后不能超过 ${REMOTE_UI_LIMITS.maxParamsBytes} 字节。`, prefix)
  }
  validateCompiledValue(compiled, normalized, prefix)
  return normalized
}

/**
 * 按清单方法 params schema 校验调用参数。schema 无效时抛 invalid-manifest；
 * 参数形状/类型/范围/大小不合时抛 invalid-params（带 field 定位）。
 */
export function validateMethodParams(schema, params) {
  return validateParamsInternal(schema, params, { prefix: 'params' })
}

export function validateRequestId(requestId) {
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
    fail('invalid-request', 'requestId 必须为 1..128 位字母数字或 . _ : - 字符。', { field: 'requestId' })
  }
  return requestId
}

/**
 * 校验 emit()/action remote 的变更集：非空普通对象，顶层键将替换 state.remote 的同名键。
 * 返回深拷贝；错误码 invalid-change（空/非对象）或底层 JSON 预算错误。
 */
export function validateRemoteChanges(change) {
  if (!isPlainObject(change)) fail('invalid-change', '变更集必须为普通对象。', { field: 'change' })
  const copy = cloneJsonValue(change, 'change', 0)
  if (Object.keys(copy).length === 0) fail('invalid-change', '变更集不能为空对象。', { field: 'change' })
  return copy
}

/**
 * 校验并深拷贝任意普通 JSON 数据（result、动态数据等）。不是普通 JSON、含原型污染键、
 * 超过深度/长度预算或含访问器/函数/undefined 时抛出对应稳定错误码。
 */
export function validateJsonData(value, options = {}) {
  const settings = isPlainObject(options) ? options : {}
  return cloneJsonValue(value, typeof settings.field === 'string' ? settings.field : 'value', 0, {
    maxDepth: settings.maxDepth ?? REMOTE_UI_LIMITS.maxDepth,
    maxStringLength: settings.maxStringLength ?? REMOTE_UI_LIMITS.maxStringLength,
    maxArrayLength: settings.maxArrayLength ?? REMOTE_UI_LIMITS.maxArrayLength,
    maxObjectKeys: settings.maxObjectKeys ?? REMOTE_UI_LIMITS.maxObjectKeys,
    maxKeyLength: settings.maxKeyLength ?? REMOTE_UI_LIMITS.maxKeyLength,
  })
}

/** 当前运行时用于 HTTP 分派的路径后缀；供网关/插件入口文档化引用。 */
export const REMOTE_EXTENSIONS_ROUTE_PREFIX = '/remote/api/extensions'
/** 网关注入的可信请求头。 */
export const REMOTE_EXTENSIONS_DEVICE_HEADER = 'x-dsh-remote-ext-device'
export const REMOTE_EXTENSIONS_READONLY_HEADER = 'x-dsh-remote-ext-readonly'
/** 仅用于测试/injected id 形状提示（运行时内部会再次校验）。 */
export const REMOTE_UI_PAGE_ID_PATTERN = TRIAL_ID_RE
/** 供离线工具/前端共用：扩展 ID、方法 ID、请求 ID 的稳定格式。 */
export const REMOTE_UI_PATTERNS = Object.freeze({
  extensionId: EXTENSION_ID_RE,
  methodId: METHOD_ID_RE,
  actionId: ACTION_ID_RE,
  requestId: REQUEST_ID_RE,
  componentName: COMPONENT_NAME_RE,
  capability: CAPABILITY_RE,
  permission: PERMISSION_RE,
  metaId: META_ID_RE,
  pageId: TRIAL_ID_RE,
})
