/**
 * Remote UI v1（实验）插件作者侧薄封装 SDK。
 *
 * 这是实验性 SDK 边界：本模块不启动 HTTP、不创建运行时、不保存或伪造插件身份、来源或设备作用域。
 * 它只做两件事：
 *   1. defineRemoteExtension(manifest, handlers)：在插件本地校验清单与 handlers 基本形状，返回定义对象；
 *   2. registerRemoteExtension(definitionOrManifest, handlers?)：通过全局桥
 *      globalThis[Symbol.for('dsh-remote.remote-ui.v1')] 找到当前激活的宿主运行时，把清单与处理函数
 *      原样转交给 runtime.register(manifest, handlers)。source 由宿主运行时绑定（普通插件为 'plugin'；
 *      第三方不能自报 'builtin'），SDK 不传 source/owner，也不读取或转发任何请求头/Cookie/令牌。
 *
 * 导出：
 *   REMOTE_EXTENSION_BRIDGE_SYMBOL = Symbol.for('dsh-remote.remote-ui.v1')
 *   defineRemoteExtension(manifest, handlers) -> frozen definition { manifest, handlers }
 *     - manifest 经 validateManifest 校验并规范化；无效时同步抛 RemoteUiError。
 *     - handlers 必须为对象且 render 为函数；methods 与 actions 只能给一个且均为函数表；
 *       resources 为 {id: fn} 函数表，resource 若提供须为函数。违反时抛 RemoteUiError
 *       （code 'invalid-handlers'）。处理函数本身不被包装/改写。
 *   registerRemoteExtension(definitionOrManifest, handlers?) -> 宿主返回的注册句柄 {extensionId, emit, dispose}
 *     - 可传 defineRemoteExtension 的返回值，或直接传 (manifest, handlers)。
 *     - 宿主桥缺失：抛 RemoteUiError，code 'host-bridge-unavailable'，status 503，
 *       消息明确说明未找到全局宿主桥；桥存在但不是运行时/没有 register：code 'host-bridge-invalid'。
 *     - 注册失败（清单无效、重复 ID 等）由运行时的 RemoteUiError 原样抛出。
 *   resolveRemoteUiHost() -> 当前激活运行时（同样在无桥/桥无效时抛上述 RemoteUiError），供工具/测试探测。
 *
 * 宿主如何发布桥：createRemoteExtensions() 默认（publishBridge 非 false）把运行时对象写入
 * globalThis[Symbol.for('dsh-remote.remote-ui.v1')]，dispose() 时恢复先前值；也可以在宿主中手动
 * 赋值运行时的 {runtime} 或函数；SDK 兼容 runtime 本身、{runtime}、{getRuntime()} 或返回运行时的函数。
 * 同一进程内以后发布的运行时为“当前激活”运行时。
 *
 * 已知限制（实验阶段）：第三方插件与 DSH 宿主、Remote 运行时通常同进程；这里的来源与权限只是
 * 声明和路由层约定，不是进程级隔离。真实 DSH 宿主的服务发现、插件身份注入、授权 UI、卸载/升级联动
 * 仍待接入；当前版本不提供 npm 包名、TypeScript 类型或模板/预览代码生成。
 */

import {
  REMOTE_UI_BRIDGE_KEY,
  RemoteUiError,
  isPlainObject,
  validateManifest,
} from './remote-ui-protocol.mjs'

export const REMOTE_EXTENSION_BRIDGE_SYMBOL = REMOTE_UI_BRIDGE_KEY

const DEFINITION_BRAND = Symbol('dsh-remote.remote-extension.definition')
const METHOD_HANDLER_NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const RESOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

function invalidHandlers(message, field) {
  return new RemoteUiError('invalid-handlers', message, { status: 400, field })
}

function validateSdkHandlers(handlers) {
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
    throw invalidHandlers('handlers 必须为对象。', 'handlers')
  }
  if (typeof handlers.render !== 'function') {
    throw invalidHandlers('handlers.render 必须为函数。', 'handlers.render')
  }
  if (handlers.methods !== undefined && handlers.actions !== undefined) {
    throw invalidHandlers('handlers.methods 与 handlers.actions 只能提供一个。', 'handlers')
  }
  const methodSource = handlers.methods !== undefined ? handlers.methods : handlers.actions
  if (methodSource !== undefined) {
    if (!methodSource || typeof methodSource !== 'object' || Array.isArray(methodSource)) {
      throw invalidHandlers('handlers.methods/actions 必须为方法表对象。', 'handlers.methods')
    }
    for (const [name, fn] of Object.entries(methodSource)) {
      if (!METHOD_HANDLER_NAME_RE.test(name)) throw invalidHandlers(`处理方法名 "${name}" 无效。`, `handlers.methods.${name}`)
      if (typeof fn !== 'function') throw invalidHandlers(`处理函数 "${name}" 必须为函数。`, `handlers.methods.${name}`)
    }
  }
  if (handlers.resources !== undefined) {
    if (!handlers.resources || typeof handlers.resources !== 'object' || Array.isArray(handlers.resources)) {
      throw invalidHandlers('handlers.resources 必须为资源表对象。', 'handlers.resources')
    }
    for (const [id, fn] of Object.entries(handlers.resources)) {
      // 资源 ID 不接受任意路径或外部 URL（与运行时 register 的规则保持一致）。
      if (!RESOURCE_ID_RE.test(id) || id.includes('..')) throw invalidHandlers(`资源 ID "${id}" 无效（不允许路径或 URL）。`, `handlers.resources.${id}`)
      if (typeof fn !== 'function') throw invalidHandlers(`资源处理函数 "${id}" 必须为函数。`, `handlers.resources.${id}`)
    }
  }
  if (handlers.resource !== undefined && typeof handlers.resource !== 'function') {
    throw invalidHandlers('handlers.resource 必须为函数。', 'handlers.resource')
  }
}

/**
 * 定义一个 Remote UI 扩展（纯本地校验，不需要宿主桥）。返回的对象可交给 registerRemoteExtension。
 */
export function defineRemoteExtension(manifest, handlers) {
  const normalized = validateManifest(manifest)
  validateSdkHandlers(handlers)
  const definition = { manifest: normalized, handlers }
  Object.defineProperty(definition, DEFINITION_BRAND, { value: true, enumerable: false })
  return Object.freeze(definition)
}

function bridgeCandidate(bridge) {
  let candidate = bridge
  if (typeof bridge === 'function') {
    try {
      candidate = bridge()
    } catch {
      throw new RemoteUiError('host-bridge-invalid', 'Remote UI 宿主桥函数执行失败。', { status: 503 })
    }
  }
  if (candidate && typeof candidate.register !== 'function') {
    if (candidate.runtime && typeof candidate.runtime.register === 'function') candidate = candidate.runtime
    else if (typeof candidate.getRuntime === 'function') {
      try {
        candidate = candidate.getRuntime()
      } catch {
        throw new RemoteUiError('host-bridge-invalid', 'Remote UI 宿主桥的 getRuntime() 执行失败。', { status: 503 })
      }
    }
  }
  if (!candidate || typeof candidate.register !== 'function') {
    throw new RemoteUiError('host-bridge-invalid', 'Remote UI 宿主桥无效：目标对象没有 register 方法。', { status: 503 })
  }
  return candidate
}

/**
 * 通过 Symbol.for('dsh-remote.remote-ui.v1') 全局桥解析当前激活运行时。
 * 没有宿主桥时抛出明确的 host-bridge-unavailable；不创建假运行时。
 */
export function resolveRemoteUiHost() {
  let bridge
  try {
    bridge = globalThis[REMOTE_EXTENSION_BRIDGE_SYMBOL]
  } catch {
    bridge = undefined
  }
  if (bridge === undefined || bridge === null) {
    throw new RemoteUiError(
      'host-bridge-unavailable',
      'Remote UI 宿主桥未激活：未找到 Symbol.for("dsh-remote.remote-ui.v1")。请先启用 DSH Remote 的 Remote UI 运行时再注册扩展。',
      { status: 503 },
    )
  }
  return bridgeCandidate(bridge)
}

function isDefinition(value) {
  return !!value && typeof value === 'object' && value[DEFINITION_BRAND] === true && hasOwn(value, 'manifest') && hasOwn(value, 'handlers')
}

/**
 * 把扩展注册到当前激活的宿主运行时。身份、来源由运行时绑定，SDK 只转交清单与 handlers。
 */
export function registerRemoteExtension(definitionOrManifest, handlers) {
  let manifest
  let resolvedHandlers
  if (isDefinition(definitionOrManifest)) {
    manifest = definitionOrManifest.manifest
    resolvedHandlers = definitionOrManifest.handlers
  } else if (
    definitionOrManifest && typeof definitionOrManifest === 'object'
    && handlers === undefined
    && hasOwn(definitionOrManifest, 'manifest') && hasOwn(definitionOrManifest, 'handlers')
    && isPlainObject(definitionOrManifest.manifest)
  ) {
    manifest = definitionOrManifest.manifest
    resolvedHandlers = definitionOrManifest.handlers
  } else {
    manifest = definitionOrManifest
    resolvedHandlers = handlers
  }
  const host = resolveRemoteUiHost()
  return host.register(manifest, resolvedHandlers)
}

/** Trusted host plugins may publish public JSON to a feed package. No device or session secrets. */
export function publishPageData(extensionId, data) {
  return resolveRemoteUiHost().publishPageData?.(extensionId, data) ?? false
}
