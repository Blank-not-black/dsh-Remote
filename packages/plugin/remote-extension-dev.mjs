/**
 * DSH Remote 扩展开发工具（Remote UI v1 · 0.10.1 实验）。
 *
 * 纯本地、无网络、无新增依赖。给 `scripts/remote-extension-dev.mjs` 与测试复用，也可直接导入：
 *   loadExtensionBundle(dir)            读取 `<dir>/remote/manifest.json`、`<dir>/remote/overview.json`、`<dir>/fixtures/*.json`
 *   validateExtensionBundle(bundle)     静态校验，返回 { ok, errors, warnings }；错误/警告均为 { file, field, code, message }
 *   listFixtures(dir)                   列出 `<dir>/fixtures/*.json` 的夹具名（排序后的字符串数组）
 *   createPreviewHtml(options)          用真实 `public/remote-extensions.js` / `.css` 生成自包含离线预览 HTML
 *
 * 设计边界：
 * - 清单和页面分别复用 `validateManifest` / `validatePageDefinition`，不复制一套协议规则。
 *   `remote/overview.json` 是页面定义本身（meta/theme/state/components/body/actions），不是带 runtime 字段的快照。
 * - 客户端能力以 `public/remote-extensions.js` 导出的 `CAPABILITIES` 和 `checkExtension` 为准。
 * - 校验只读取 JSON 与受信任的第一方渲染器；**绝不导入、执行 `remote/actions.js` 或夹具里的任何内容**。
 * - 离线预览走真实渲染器的 `mount({ mode: 'preview', page })`：不连接主机、不发送请求，按钮只生成模拟回执。
 * - 夹具是合成数据：校验对疑似真实令牌、非保留示例域名 URL、本机绝对路径只给 warning，不误杀 example 域名。
 */
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  REMOTE_UI_SCHEMA,
  REMOTE_UI_VERSION,
  REMOTE_UI_LIMITS,
  isPlainObject,
  isRemoteUiError,
  validateJsonData,
  validateManifest,
  validatePageDefinition,
} from './remote-ui-protocol.mjs'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(MODULE_DIR, '..', '..')
export const DEFAULT_RENDERER_PATH = path.join(REPO_ROOT, 'public', 'remote-extensions.js')
export const DEFAULT_STYLE_PATH = path.join(REPO_ROOT, 'public', 'remote-extensions.css')

export const DEFAULT_FIXTURE = 'normal'
/** 建议每个可离线预览的扩展至少提供的夹具；缺失只给 warning，不阻止校验通过。 */
export const RECOMMENDED_FIXTURES = Object.freeze(['normal', 'empty', 'loading', 'error', 'denied'])
export const RECOMMENDED_FIXTURE_HINTS = Object.freeze({
  normal: '正常数据',
  empty: '空列表 / 暂无数据',
  loading: '加载中',
  error: '失败或超时降级',
  denied: '无权限或只读拒绝',
})
export const BUNDLE_FILES = Object.freeze({
  manifest: 'remote/manifest.json',
  page: 'remote/overview.json',
  actions: 'remote/actions.js',
  fixturesDir: 'fixtures',
})
export const PREVIEW_EXTENSION_SOURCE = '离线预览（未注册）'

const MANIFEST_FILE = BUNDLE_FILES.manifest
const PAGE_FILE = BUNDLE_FILES.page
const FIXTURE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const FIXTURE_KEYS = new Set(['name', 'title', 'description', 'revision', 'state'])
const FIXTURE_STATE_KEYS = new Set(['remote', 'local'])
const SYNTHETIC_HOST_RE = /(?:^|\.)example\.(?:com|org|net)$|\.(?:example|test|invalid|localhost)$/i

/** 工具自身的可捕获错误（CLI 用 error.code / error.issues / error.available 给出中文提示）。 */
export class RemoteExtensionDevError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'RemoteExtensionDevError'
    this.code = code
    if (options.issues !== undefined) this.issues = options.issues
    if (options.available !== undefined) this.available = options.available
    if (options.cause !== undefined) this.cause = options.cause
  }
}

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const cloneJson = value => JSON.parse(JSON.stringify(value))

function makeIssue(file, field, code, message) {
  return {
    file: typeof file === 'string' && file ? file : '$',
    field: typeof field === 'string' && field ? field : '$',
    code: typeof code === 'string' && code ? code : 'invalid',
    message: typeof message === 'string' && message ? message : '校验失败。',
  }
}

/** 把协议校验器抛出的 { code, message, field } 映射成相对于具体 JSON 文件的字段路径。 */
function mapProtocolIssue(file, error, prefix) {
  const rawField = error && typeof error.field === 'string' ? error.field : ''
  let field = rawField
  if (field === prefix) field = '$'
  else if (prefix && field.startsWith(`${prefix}.`)) field = field.slice(prefix.length + 1)
  if (!field) field = '$'
  const code = error && typeof error.code === 'string' && error.code ? error.code : 'validation-error'
  const message = error && typeof error.message === 'string' && error.message ? error.message : '校验失败。'
  return makeIssue(file, field, code, message)
}

// ---------------------------------------------------------------------------
// 一、目录读取（只读 JSON；不执行任何扩展代码）
// ---------------------------------------------------------------------------

function friendlyJsonError(error) {
  const text = error && typeof error.message === 'string' ? error.message.split('\n')[0] : '未知解析错误'
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

function readJsonTextFile(absPath, label, errors) {
  if (!existsSync(absPath)) {
    errors.push(makeIssue(label, '$', 'file-missing', `缺少文件 ${label}。`))
    return undefined
  }
  let text
  try {
    const stat = statSync(absPath)
    if (!stat.isFile()) {
      errors.push(makeIssue(label, '$', 'file-unreadable', `${label} 不是普通文件。`))
      return undefined
    }
    text = readFileSync(absPath, 'utf8')
  } catch (error) {
    errors.push(makeIssue(label, '$', 'file-unreadable', `无法读取 ${label}：${friendlyJsonError(error)}`))
    return undefined
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  if (!text.trim()) {
    errors.push(makeIssue(label, '$', 'invalid-json', `${label} 为空文件，不是合法 JSON。`))
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    errors.push(makeIssue(label, '$', 'invalid-json', `${label} 不是合法 JSON：${friendlyJsonError(error)}`))
    return undefined
  }
}

function fixtureNamesInDir(dir) {
  const fixtureDir = path.join(path.resolve(dir), BUNDLE_FILES.fixturesDir)
  let entries
  try {
    entries = readdirSync(fixtureDir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter(entry => entry.isFile() && /\.json$/i.test(entry.name))
    .map(entry => entry.name.replace(/\.json$/i, ''))
    .sort()
}

/**
 * 列出扩展目录下 fixtures/*.json 的夹具名（不含扩展名，按名称排序）。
 * 目录或 fixtures 不存在时返回 []，不抛错。只读取文件名，不解析、不执行内容。
 */
export function listFixtures(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return []
  return fixtureNamesInDir(dir)
}

/**
 * 读取磁盘上的扩展包。文件缺失 / JSON 解析失败不会抛出，而是记录在 loadErrors 中交给 validateExtensionBundle 报告。
 * 返回对象可原样传给 validateExtensionBundle / createPreviewHtml。
 */
export function loadExtensionBundle(dir) {
  const loadErrors = []
  const baseDir = typeof dir === 'string' && dir.trim() ? path.resolve(dir) : ''
  const bundle = {
    dir: baseDir,
    manifest: undefined,
    page: undefined,
    fixtures: {},
    fixtureFiles: {},
    fixturesFound: false,
    hasActions: false,
    loadErrors,
    paths: {},
  }
  if (!baseDir) {
    loadErrors.push(makeIssue('$', '$', 'invalid-directory', '扩展目录必须是非空字符串路径。'))
    return bundle
  }
  let stat = null
  try {
    stat = statSync(baseDir)
  } catch {
    stat = null
  }
  if (!stat || !stat.isDirectory()) {
    loadErrors.push(makeIssue('$', '$', 'directory-missing', `扩展目录不存在或不是目录：${dir}`))
  }
  const manifestPath = path.join(baseDir, 'remote', 'manifest.json')
  const pagePath = path.join(baseDir, 'remote', 'overview.json')
  const actionsPath = path.join(baseDir, 'remote', 'actions.js')
  const fixturesDir = path.join(baseDir, BUNDLE_FILES.fixturesDir)
  bundle.paths = { manifest: manifestPath, page: pagePath, actions: actionsPath, fixtures: fixturesDir }

  bundle.manifest = readJsonTextFile(manifestPath, MANIFEST_FILE, loadErrors)
  bundle.page = readJsonTextFile(pagePath, PAGE_FILE, loadErrors)

  let fixtureEntries = []
  try {
    fixtureEntries = readdirSync(fixturesDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /\.json$/i.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    bundle.fixturesFound = true
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      bundle.fixturesFound = false
    } else {
      loadErrors.push(makeIssue(BUNDLE_FILES.fixturesDir, '$', 'file-unreadable', `无法读取 fixtures 目录：${friendlyJsonError(error)}`))
    }
  }
  for (const entry of fixtureEntries) {
    const name = entry.name.replace(/\.json$/i, '')
    const label = `${BUNDLE_FILES.fixturesDir}/${entry.name}`
    const value = readJsonTextFile(path.join(fixturesDir, entry.name), label, loadErrors)
    if (value === undefined) continue
    if (hasOwn(bundle.fixtures, name)) {
      loadErrors.push(makeIssue(label, '$', 'duplicate-fixture', `夹具名 "${name}" 重复（文件名仅大小写不同）。`))
      continue
    }
    bundle.fixtures[name] = value
    bundle.fixtureFiles[name] = label
  }
  bundle.hasActions = existsSync(actionsPath)
  return bundle
}

// ---------------------------------------------------------------------------
// 二、客户端能力（直接取真实渲染器导出的 CAPABILITIES / checkExtension，不另维护清单）
// ---------------------------------------------------------------------------

const clientInfoCache = new Map()
const requireFromHere = createRequire(import.meta.url)

function loadClientInfo(rendererPath) {
  const file = path.resolve(rendererPath || DEFAULT_RENDERER_PATH)
  let stat
  try {
    stat = statSync(file)
    if (!stat.isFile()) throw new Error('不是普通文件')
  } catch (error) {
    return { ok: false, path: file, reason: friendlyJsonError(error) }
  }
  const cacheKey = `${file}\u0000${stat.mtimeMs}\u0000${stat.size}`
  if (clientInfoCache.has(cacheKey)) return clientInfoCache.get(cacheKey)
  try {
    // 渲染器是仓库内受信任的第一方零构建脚本；其 UMD 头在 Node 下 require 只会定义函数并返回 API，不会挂载或联网。
    let resolved = file
    try { resolved = requireFromHere.resolve(file) } catch { /* 保持原路径 */ }
    if (requireFromHere.cache && requireFromHere.cache[resolved]) delete requireFromHere.cache[resolved]
    const mod = requireFromHere(resolved)
    const capabilities = Array.isArray(mod && mod.CAPABILITIES) ? mod.CAPABILITIES.filter(item => typeof item === 'string') : null
    if (!capabilities || capabilities.length === 0 || typeof mod.checkExtension !== 'function') {
      return { ok: false, path: file, reason: '渲染器未导出 CAPABILITIES 或 checkExtension' }
    }
    const info = {
      ok: true,
      path: file,
      capabilities,
      capabilitySet: new Set(capabilities),
      checkExtension: mod.checkExtension,
      protocolVersion: mod.PROTOCOL_VERSION,
      limits: mod.LIMITS,
    }
    clientInfoCache.set(cacheKey, info)
    return info
  } catch (error) {
    return { ok: false, path: file, reason: friendlyJsonError(error) }
  }
}

// ---------------------------------------------------------------------------
// 三、夹具校验：格式、覆盖告警、敏感内容告警
// ---------------------------------------------------------------------------

function validateFixture(raw, name, fileLabel, errors) {
  if (!isPlainObject(raw)) {
    errors.push(makeIssue(fileLabel, '$', 'invalid-fixture', '夹具必须是一个 JSON 对象。'))
    return null
  }
  let normalized
  try {
    // 复用协议预算/普通 JSON/保留键检查（含 __proto__、constructor、prototype、过深/过长等）。
    normalized = validateJsonData(raw, { field: 'fixture' })
  } catch (error) {
    if (isRemoteUiError(error)) errors.push(mapProtocolIssue(fileLabel, error, 'fixture'))
    else errors.push(makeIssue(fileLabel, '$', 'invalid-fixture', `夹具数据无法校验：${friendlyJsonError(error)}`))
    return null
  }
  const localErrors = []
  const fail = (field, message) => localErrors.push(makeIssue(fileLabel, field, 'invalid-fixture', message))
  for (const key of Object.keys(normalized)) {
    if (!FIXTURE_KEYS.has(key)) {
      fail(key, `夹具不支持字段 "${key}"；只允许 name、title、description、revision、state（夹具是纯数据，不含脚本或配置）。`)
    }
  }
  if (hasOwn(normalized, 'name')) {
    if (typeof normalized.name !== 'string' || normalized.name !== name) {
      fail('name', `夹具 name 若提供，必须为字符串且等于文件名（不含 .json）："${name}"。`)
    }
  }
  if (hasOwn(normalized, 'title') && (typeof normalized.title !== 'string' || normalized.title.length > 160)) {
    fail('title', '夹具 title 必须为不超过 160 字符的字符串。')
  }
  if (hasOwn(normalized, 'description') && (typeof normalized.description !== 'string' || normalized.description.length > 500)) {
    fail('description', '夹具 description 必须为不超过 500 字符的字符串。')
  }
  if (hasOwn(normalized, 'revision') && (!Number.isSafeInteger(normalized.revision) || normalized.revision < 0)) {
    fail('revision', '夹具 revision 必须为不小于 0 的整数（预览快照的修订号）。')
  }
  if (hasOwn(normalized, 'state')) {
    if (!isPlainObject(normalized.state)) {
      fail('state', '夹具 state 必须为普通对象，可含 remote / local 覆盖值。')
    } else {
      for (const key of Object.keys(normalized.state)) {
        if (!FIXTURE_STATE_KEYS.has(key)) {
          fail(`state.${key}`, `夹具 state 只允许 remote / local，不支持 "${key}"。`)
        } else if (!isPlainObject(normalized.state[key])) {
          fail(`state.${key}`, `夹具 state.${key} 必须为普通对象。`)
        }
      }
    }
  }
  if (localErrors.length > 0) {
    errors.push(...localErrors)
    return null
  }
  return normalized
}

const TOKEN_RULES = [
  { name: 'GitHub 令牌', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: 'GitHub 细粒度令牌', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'API 密钥', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Slack 令牌', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: '云服务访问密钥', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/ },
  { name: '私钥', re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/ },
  { name: 'Bearer/Basic 凭据', re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/ },
  { name: '凭据赋值', re: /\b(?:token|secret|password|passwd|api[_-]?key)\b\s*["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{16,}/i },
]
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi
const LOCAL_PATH_RULES = [
  /\b[A-Za-z]:[\\/][^\s"'<>]*/,
  /\\\\[A-Za-z0-9._-]+\\[^\s"'<>]+/,
  /(?:^|[\s"'=:(])\/(?:Users|home|root)\/[^\s"'<>]+/,
  /(?:^|[\s"'=:(])~\/[^\s"'<>]+/,
  /\bfile:\/\/[^\s"'<>]+/i,
]

function findSensitiveContent(value) {
  const hits = []
  const seen = new Set()
  const push = (field, code, message) => {
    const key = `${field}\u0000${code}`
    if (seen.has(key)) return
    seen.add(key)
    hits.push({ field: field || '$', code, message })
  }
  const walk = (node, field) => {
    if (typeof node === 'string') {
      for (const rule of TOKEN_RULES) {
        if (rule.re.test(node)) {
          push(field, 'sensitive-token', `疑似包含真实令牌或凭据（${rule.name}）；夹具必须是纯虚构数据，请移除该值或替换为明显的合成占位。`)
          break
        }
      }
      URL_RE.lastIndex = 0
      let matchedUrl = false
      for (let match = URL_RE.exec(node); match !== null; match = URL_RE.exec(node)) {
        let suspicious = false
        try {
          const parsed = new URL(match[0])
          const host = parsed.hostname.toLowerCase()
          if (!SYNTHETIC_HOST_RE.test(host) || parsed.username || parsed.password) suspicious = true
        } catch {
          suspicious = true
        }
        if (suspicious) {
          matchedUrl = true
          break
        }
      }
      if (matchedUrl) {
        push(field, 'sensitive-url', '疑似包含真实或内部 URL；夹具应只使用保留示例域名（如 https://example.com/…）或移除该地址，消息不回显地址内容。')
      }
      if (LOCAL_PATH_RULES.some(re => re.test(node))) {
        push(field, 'sensitive-local-path', '疑似包含本机绝对路径（盘符、UNC、用户目录或 file://）；夹具不应暴露真实路径，请改为合成占位。')
      }
      return
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${field}[${index}]`))
      return
    }
    if (isPlainObject(node)) {
      for (const key of Object.keys(node)) walk(node[key], field ? `${field}.${key}` : key)
    }
  }
  walk(value, '')
  return hits
}

// ---------------------------------------------------------------------------
// 四、页面可选能力降级检查（仅警告，不改变协议校验结果）
// ---------------------------------------------------------------------------

function collectFallbackWarnings(page, client, warnings) {
  if (!page || typeof page !== 'object') return
  const supported = client.capabilitySet
  const walk = (node, field) => {
    if (!isPlainObject(node)) return
    const missing = []
    if (Array.isArray(node.requires)) {
      for (const capability of node.requires) {
        if (typeof capability === 'string' && !supported.has(capability) && !missing.includes(capability)) missing.push(capability)
      }
    }
    const graphic = node.type === 'Canvas' ? 'draw.canvas' : ['LineChart', 'BarChart'].includes(node.type) ? 'data.chart' : null
    if (graphic && !missing.includes(graphic)) missing.push(graphic)
    if (missing.length > 0 && node.fallback === undefined) {
      warnings.push(makeIssue(
        PAGE_FILE,
        `${field}.fallback`,
        'fallback-missing',
        `节点需要部分客户端不支持的能力 ${missing.join('、')}，请添加等价的文字或数字 fallback 以兼容旧端。`,
      ))
    }
    if (Array.isArray(node.children)) node.children.forEach((child, index) => walk(child, `${field}.children[${index}]`))
    if (node.fallback !== undefined) walk(node.fallback, `${field}.fallback`)
  }
  walk(page.body, 'body')
  if (isPlainObject(page.components)) {
    for (const name of Object.keys(page.components)) walk(page.components[name].body, `components.${name}.body`)
  }
}

// ---------------------------------------------------------------------------
// 五、校验入口
// ---------------------------------------------------------------------------

function inspectBundle(bundle, options = {}) {
  const errors = []
  const warnings = []

  if (!isPlainObject(bundle)) {
    errors.push(makeIssue('$', '$', 'invalid-bundle', '扩展包必须是对象（可传 loadExtensionBundle(dir) 的返回值或 { manifest, page, fixtures }）。'))
    return { ok: false, errors, warnings, normalizedManifest: null, normalizedPage: null, validatedFixtures: {}, fixtureFiles: {}, client: null }
  }
  const baseErrors = new Set(errors.map(issue => `${issue.file}\u0000${issue.field}\u0000${issue.code}\u0000${issue.message}`))
  const pushError = issue => {
    const key = `${issue.file}\u0000${issue.field}\u0000${issue.code}\u0000${issue.message}`
    if (baseErrors.has(key)) return
    baseErrors.add(key)
    errors.push(issue)
  }

  if (Array.isArray(bundle.loadErrors)) {
    for (const issue of bundle.loadErrors) {
      if (isPlainObject(issue)) pushError(makeIssue(issue.file, issue.field, issue.code, issue.message))
    }
  }

  const rendererPath = options.rendererPath || bundle.rendererPath || DEFAULT_RENDERER_PATH
  const client = loadClientInfo(rendererPath)

  // ---- 1) 清单 ----
  let normalizedManifest = null
  if (bundle.manifest === undefined) {
    if (!errors.some(issue => issue.file === MANIFEST_FILE)) {
      pushError(makeIssue(MANIFEST_FILE, '$', 'file-missing', `缺少 ${MANIFEST_FILE}（清单）。`))
    }
  } else {
    try {
      normalizedManifest = validateManifest(bundle.manifest)
    } catch (error) {
      if (isRemoteUiError(error)) pushError(mapProtocolIssue(MANIFEST_FILE, error, 'manifest'))
      else pushError(makeIssue(MANIFEST_FILE, '$', 'invalid-manifest', `清单校验异常：${friendlyJsonError(error)}`))
    }
  }

  // ---- 2) 客户端能力（真实渲染器的 CAPABILITIES / checkExtension） ----
  if (!client.ok) {
    warnings.push(makeIssue('public/remote-extensions.js', '$', 'client-capabilities-unavailable', `无法读取当前 WebUI 渲染器的能力清单，已跳过必需能力核对：${client.reason}`))
  }
  if (normalizedManifest) {
    if (client.ok) {
      let support = null
      try {
        support = client.checkExtension(normalizedManifest, client.capabilities)
      } catch (error) {
        warnings.push(makeIssue('public/remote-extensions.js', '$', 'client-capabilities-unavailable', `渲染器 checkExtension 执行失败，已跳过必需能力核对：${friendlyJsonError(error)}`))
      }
      if (support) {
        const missing = Array.isArray(support.missing) ? support.missing.filter(item => typeof item === 'string') : []
        for (const capability of missing) {
          const index = normalizedManifest.required.indexOf(capability)
          pushError(makeIssue(
            MANIFEST_FILE,
            index >= 0 ? `required[${index}]` : 'required',
            'unsupported-capability',
            `必需能力 "${capability}" 不在当前 WebUI 客户端支持的能力清单内（来自 public/remote-extensions.js 的 CAPABILITIES，共 ${client.capabilities.length} 项）。请把它改为 optional 并提供 fallback/降级视图，或调整必需能力；旧端将无法打开依赖该能力的页面。`,
          ))
        }
        if (!support.ok && missing.length === 0 && support.reason) {
          warnings.push(makeIssue(MANIFEST_FILE, 'entries', 'client-entry-warning', `当前 WebUI 渲染器的入口检查提示：${support.reason}。离线预览仍可渲染，但插件页可能无法列出该扩展。`))
        }
      }
      for (let index = 0; index < normalizedManifest.optional.length; index += 1) {
        const capability = normalizedManifest.optional[index]
        if (!client.capabilitySet.has(capability)) {
          warnings.push(makeIssue(
            MANIFEST_FILE,
            `optional[${index}]`,
            'optional-capability-unsupported',
            `可选能力 "${capability}" 当前 WebUI 客户端不支持；请确认页面为缺少它的旧端提供 fallback 或替代视图。`,
          ))
        }
      }
    }
  }

  // ---- 3) 页面定义（必须是 overview.json 本体，由 validatePageDefinition 校验） ----
  let normalizedPage = null
  // 内存对象可用 page，也兼容 overview / definition 作为页面定义本体的别名；目录加载结果始终是 page。
  const rawPage = bundle.page !== undefined ? bundle.page : (bundle.overview !== undefined ? bundle.overview : bundle.definition)
  if (rawPage === undefined) {
    if (!errors.some(issue => issue.file === PAGE_FILE)) {
      pushError(makeIssue(PAGE_FILE, '$', 'file-missing', `缺少 ${PAGE_FILE}（页面定义）。`))
    }
  } else {
    try {
      normalizedPage = validatePageDefinition(rawPage, normalizedManifest || undefined)
    } catch (error) {
      if (isRemoteUiError(error)) pushError(mapProtocolIssue(PAGE_FILE, error, 'page'))
      else pushError(makeIssue(PAGE_FILE, '$', 'invalid-page', `页面校验异常：${friendlyJsonError(error)}`))
    }
  }
  if (normalizedPage && client.ok) collectFallbackWarnings(normalizedPage, client, warnings)

  // ---- 4) 夹具 ----
  const validatedFixtures = {}
  const fixtureFiles = {}
  const rawFixtures = bundle.fixtures
  if (rawFixtures === undefined || rawFixtures === null) {
    if (!errors.some(issue => issue.file === BUNDLE_FILES.fixturesDir)) {
      warnings.push(makeIssue(BUNDLE_FILES.fixturesDir, '$', 'fixtures-missing', '没有提供夹具（fixtures/*.json）；可以完成静态校验，但无法生成离线预览。请至少提供 normal 以及 empty/loading/error/denied 等降级夹具。'))
    }
  } else if (!isPlainObject(rawFixtures)) {
    pushError(makeIssue(BUNDLE_FILES.fixturesDir, 'fixtures', 'invalid-fixtures', 'bundle.fixtures 必须是以夹具名为键的普通对象（或从目录加载）。'))
  } else {
    const names = Object.keys(rawFixtures).sort((a, b) => a.localeCompare(b, 'en'))
    for (const name of names) {
      const label = (bundle.fixtureFiles && typeof bundle.fixtureFiles[name] === 'string' && bundle.fixtureFiles[name]) || `${BUNDLE_FILES.fixturesDir}/${name}.json`
      const fileLabel = /^fixtures\//.test(label) ? label : `${BUNDLE_FILES.fixturesDir}/${name}.json`
      if (!FIXTURE_NAME_RE.test(name)) {
        pushError(makeIssue(fileLabel, '$', 'invalid-fixture-name', `夹具名 "${name}" 无效：文件名（不含 .json）只能由小写字母、数字、下划线和连字符组成，且以字母或数字开头。`))
        continue
      }
      const validated = validateFixture(rawFixtures[name], name, fileLabel, errors)
      if (!validated) continue
      validatedFixtures[name] = validated
      fixtureFiles[name] = fileLabel
      for (const hit of findSensitiveContent(validated)) {
        warnings.push(makeIssue(fileLabel, hit.field, hit.code, hit.message))
      }
    }
    const validNames = Object.keys(validatedFixtures).sort((a, b) => a.localeCompare(b, 'en'))
    if (validNames.length === 0) {
      if (names.length === 0) {
        warnings.push(makeIssue(BUNDLE_FILES.fixturesDir, '$', 'fixtures-missing', 'fixtures 中没有可用的 .json 夹具；可以完成静态校验，但无法生成离线预览。'))
      }
    } else {
      for (const name of RECOMMENDED_FIXTURES) {
        if (hasOwn(validatedFixtures, name)) continue
        warnings.push(makeIssue(
          `${BUNDLE_FILES.fixturesDir}/${name}.json`,
          '$',
          'missing-fixture-view',
          `缺少建议的状态夹具 "${name}"（${RECOMMENDED_FIXTURE_HINTS[name] || name}）；建议补充，以便离线预览该状态与降级视图。`,
        ))
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings, normalizedManifest, normalizedPage, validatedFixtures, fixtureFiles, client }
}

/**
 * 静态校验扩展包。接受 loadExtensionBundle(dir) 的返回值或内存对象 { manifest, page, fixtures }。
 * 返回 { ok, errors: [{ file, field, code, message }], warnings: [...] }。不会执行 actions.js 或 fixtures 中的任何脚本。
 */
export function validateExtensionBundle(bundle) {
  const report = inspectBundle(bundle)
  return { ok: report.errors.length === 0, errors: report.errors, warnings: report.warnings }
}

// ---------------------------------------------------------------------------
// 六、离线预览快照与自包含 HTML
// ---------------------------------------------------------------------------

function mergePlainData(base, override, fieldForError) {
  if (override === undefined) return base === undefined ? undefined : cloneJson(base)
  if (!isPlainObject(base) || !isPlainObject(override)) {
    if (base !== undefined && !isPlainObject(override) && fieldForError) {
      throw new RemoteExtensionDevError('invalid-fixture', `夹具字段 ${fieldForError} 必须是普通对象。`)
    }
    return cloneJson(override)
  }
  const out = {}
  for (const key of Object.keys(base)) out[key] = cloneJson(base[key])
  for (const key of Object.keys(override)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (isPlainObject(out[key]) && isPlainObject(override[key])) out[key] = mergePlainData(out[key], override[key])
    else out[key] = cloneJson(override[key])
  }
  return out
}

/**
 * 由已校验的清单、页面定义与夹具合成预览快照。快照字段与宿主运行时生成的页面快照一致；
 * runtime 字段（schema/version/extensionId/pageId/revision/meta.entry）只在这里补齐，overview.json 本身不含它们。
 */
function composePreviewSnapshot(report, fixtureName) {
  const manifest = report.normalizedManifest
  const page = report.normalizedPage
  const fixture = report.validatedFixtures[fixtureName]
  const fixtureState = isPlainObject(fixture.state) ? fixture.state : {}
  const baseState = page.state || { remote: {}, local: {} }
  const state = {
    remote: mergePlainData(isPlainObject(baseState.remote) ? baseState.remote : {}, fixtureState.remote, 'state.remote'),
    local: mergePlainData(isPlainObject(baseState.local) ? baseState.local : {}, fixtureState.local, 'state.local'),
  }
  const entry = page.meta.entry || (manifest.entries.includes('plugins') ? 'plugins' : manifest.entries[0])
  const snapshot = {
    schema: REMOTE_UI_SCHEMA,
    version: REMOTE_UI_VERSION,
    extensionId: manifest.extensionId,
    pageId: `preview-${fixtureName}`,
    revision: hasOwn(fixture, 'revision') ? fixture.revision : 1,
    meta: { ...page.meta, entry },
  }
  if (page.theme !== undefined) snapshot.theme = page.theme
  snapshot.state = state
  if (Object.keys(page.components || {}).length > 0) snapshot.components = page.components
  snapshot.body = page.body
  if (Object.keys(page.actions || {}).length > 0) snapshot.actions = page.actions
  return snapshot
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

/** 安全嵌入 <script> 内联 JSON：转义 < > & 及 JS 行分隔符，杜绝 </script> / <!-- 截断。 */
function serializeForInlineScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/** 受信任的第一方脚本/样式内联前兜底：防止字面 </script 或 </style 提前结束内联块。 */
function escapeClosingTag(source, tagName) {
  const re = new RegExp(`</${tagName}`, 'gi')
  return source.replace(re, match => `<\\/${match.slice(2)}`)
}

const PREVIEW_SHELL_CSS = `
:root { color-scheme: light dark; --dev-bg: #eef1f5; --dev-surface: #ffffff; --dev-text: #111827; --dev-muted: #5b6472; --dev-border: #d7dce3; --dev-warning-bg: #fff7ed; --dev-warning-border: #fdba74; --dev-warning-text: #9a3412; --dev-code-bg: #f1f5f9; }
@media (prefers-color-scheme: dark) { :root { --dev-bg: #0b0f14; --dev-surface: #111821; --dev-text: #f0f6fc; --dev-muted: #a7b0bc; --dev-border: #30363d; --dev-warning-bg: #2a1d10; --dev-warning-border: #9a5b2a; --dev-warning-text: #ffd7b0; --dev-code-bg: #1b2430; } }
html { -webkit-text-size-adjust: 100%; }
html, body { margin: 0; padding: 0; }
body { min-height: 100vh; background: var(--dev-bg); color: var(--dev-text); font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; font-size: 15px; line-height: 1.65; }
.dev-preview-frame { box-sizing: border-box; width: 100%; max-width: 860px; margin: 0 auto; padding: 20px 16px 40px; }
.dev-preview-banner { box-sizing: border-box; margin: 0 0 14px; padding: 14px 16px; border: 1px solid var(--dev-warning-border); border-radius: 16px; background: var(--dev-warning-bg); color: var(--dev-text); }
.dev-preview-badge { display: inline-block; margin: 0 0 8px; padding: 3px 10px; border-radius: 999px; background: #b45309; color: #ffffff; font-size: 13px; font-weight: 700; letter-spacing: .02em; }
.dev-preview-title { margin: 0 0 2px; font-size: 22px; line-height: 1.35; }
.dev-preview-id { margin: 0 0 10px; color: var(--dev-muted); font-size: 13px; overflow-wrap: anywhere; }
.dev-preview-facts { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0 0 8px; padding: 0; font-size: 13px; }
.dev-preview-facts div { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
.dev-preview-facts dt { color: var(--dev-muted); }
.dev-preview-facts dd { margin: 0; overflow-wrap: anywhere; }
.dev-preview-desc { margin: 0 0 8px; font-size: 13px; }
.dev-preview-hint { margin: 0; color: var(--dev-muted); font-size: 12.5px; line-height: 1.7; }
.dev-preview-hint code, .dev-preview-banner code { padding: 1px 5px; border-radius: 6px; background: var(--dev-code-bg); font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; overflow-wrap: anywhere; }
.dev-preview-stage { box-sizing: border-box; padding: 14px 16px 18px; border: 1px solid var(--dev-border); border-radius: 16px; background: var(--dev-surface); box-shadow: 0 1px 2px rgba(15, 23, 42, .06); }
.dev-preview-root { min-height: 80px; }
.dev-preview-footer { margin: 14px 2px 0; color: var(--dev-muted); font-size: 12px; line-height: 1.7; }
.dev-preview-boot-error { padding: 12px 14px; border: 1px solid var(--dev-warning-border); border-radius: 12px; background: var(--dev-warning-bg); color: var(--dev-text); }
@media (max-width: 480px) { .dev-preview-frame { padding: 12px 10px 28px; } .dev-preview-banner { padding: 12px 12px; border-radius: 14px; } .dev-preview-title { font-size: 19px; } .dev-preview-stage { padding: 10px 8px 12px; border-radius: 14px; } }
@media (prefers-reduced-motion: reduce) { .dev-preview-frame * { scroll-behavior: auto !important; } }
`

function previewBootScript(data) {
  return [
    '(function () {',
    "  'use strict';",
    '  var data = ' + serializeForInlineScript(data) + ';',
    "  var state = { ok: false, mode: 'preview', offline: true, fixture: data.fixture, extensionId: data.extensionId, pageId: data.pageId, error: null, ready: false, handle: null };",
    '  window.__DSH_REMOTE_PREVIEW__ = state;',
    '  function messageOf(error) { return String(error && error.message ? error.message : error); }',
    '  function showBootError(message) {',
    '    try {',
    "      var host = document.getElementById('dsh-remote-preview-root');",
    '      if (!host || typeof document.createElement !== \'function\') return;',
    "      var box = document.createElement('div');",
    "      box.className = 'dev-preview-boot-error';",
    "      box.setAttribute('role', 'alert');",
    "      box.textContent = '离线预览启动失败：' + message;",
    '      if (typeof host.replaceChildren === \'function\') host.replaceChildren(box);',
    '      else host.textContent = box.textContent;',
    '    } catch (_) { /* 显示失败不掩盖原始错误 */ }',
    '  }',
    '  try {',
    '    var api = window.DshRemoteExtensions;',
    "    if (!api || typeof api.mount !== 'function') throw new Error('内联渲染器未导出 DshRemoteExtensions.mount');",
    "    var target = document.getElementById('dsh-remote-preview-root');",
    "    if (!target) throw new Error('页面缺少预览容器');",
    '    // 走现有渲染器的 preview 模式：只渲染内嵌合成快照，所有按钮由 offlineRequest 生成模拟回执，绝不发送真实请求。',
    '    var handle = window.DshRemoteExtensions.mount({',
    "      mode: 'preview',",
    '      offline: true,',
    '      target: target,',
    '      page: data.snapshot,',
    '      extensionId: data.extensionId,',
    '      extension: data.extension,',
    '      events: false',
    '    });',
    '    state.handle = handle;',
    '    state.ok = true;',
    '    state.ready = false;',
    '    if (handle && handle.ready && typeof handle.ready.then === \'function\') {',
    '      handle.ready.then(function () { state.ready = true; }, function (error) { state.ok = false; state.error = messageOf(error); });',
    '    } else { state.ready = true; }',
    '  } catch (error) {',
    '    state.ok = false;',
    '    state.error = messageOf(error);',
    '    showBootError(state.error);',
    '  }',
    '})();',
  ].join('\n')
}

/**
 * 生成自包含的离线预览 HTML。
 * options: { bundle, fixture = 'normal', rendererPath?, stylePath? }
 *  - bundle 可为 loadExtensionBundle(dir) 的返回值、内存 bundle 或目录字符串。
 *  - 读取真实 public/remote-extensions.js 与 public/remote-extensions.css 并内联；不加载外部脚本/字体/网络。
 *  - 校验失败抛 RemoteExtensionDevError('invalid-bundle')；夹具不存在抛 ('fixture-not-found')。均带中文 message。
 */
export function createPreviewHtml(options = {}) {
  if (!isPlainObject(options)) throw new RemoteExtensionDevError('invalid-options', 'createPreviewHtml 的参数必须是对象。')
  const rendererPath = options.rendererPath ? path.resolve(String(options.rendererPath)) : DEFAULT_RENDERER_PATH
  const stylePath = options.stylePath ? path.resolve(String(options.stylePath)) : DEFAULT_STYLE_PATH
  let bundle = options.bundle
  if (typeof bundle === 'string') bundle = loadExtensionBundle(bundle)
  if (!bundle || typeof bundle !== 'object') {
    throw new RemoteExtensionDevError('invalid-options', 'createPreviewHtml 需要 options.bundle（扩展包对象或目录路径）。')
  }
  const report = inspectBundle(bundle, { rendererPath })
  if (report.errors.length > 0) {
    throw new RemoteExtensionDevError('invalid-bundle', `扩展包校验未通过（${report.errors.length} 个错误），无法生成离线预览。`, { issues: report.errors })
  }
  const fixtureName = options.fixture === undefined || options.fixture === null || options.fixture === '' ? DEFAULT_FIXTURE : options.fixture
  if (typeof fixtureName !== 'string' || !FIXTURE_NAME_RE.test(fixtureName)) {
    throw new RemoteExtensionDevError('invalid-fixture', `夹具名无效："${String(fixtureName).slice(0, 80)}"。`)
  }
  const available = Object.keys(report.validatedFixtures).sort((a, b) => a.localeCompare(b, 'en'))
  if (!hasOwn(report.validatedFixtures, fixtureName)) {
    throw new RemoteExtensionDevError(
      'fixture-not-found',
      `未找到夹具 "${fixtureName}"。可用夹具：${available.length > 0 ? available.join('、') : '（无；请先在 fixtures/ 添加 JSON 夹具）'}。`,
      { available },
    )
  }
  let rendererSource
  let styleSource
  try {
    rendererSource = readFileSync(rendererPath, 'utf8')
  } catch (error) {
    throw new RemoteExtensionDevError('renderer-unavailable', `无法读取渲染器 ${rendererPath}：${friendlyJsonError(error)}`, { cause: error })
  }
  try {
    styleSource = readFileSync(stylePath, 'utf8')
  } catch (error) {
    throw new RemoteExtensionDevError('style-unavailable', `无法读取样式 ${stylePath}：${friendlyJsonError(error)}`, { cause: error })
  }
  if (!rendererSource.trim()) throw new RemoteExtensionDevError('renderer-unavailable', `渲染器文件为空：${rendererPath}`)

  const manifest = report.normalizedManifest
  const page = report.normalizedPage
  const fixture = report.validatedFixtures[fixtureName]
  const snapshot = composePreviewSnapshot(report, fixtureName)
  const fixtureTitle = typeof fixture.title === 'string' && fixture.title.trim() ? fixture.title.trim() : ''
  const fixtureDescription = typeof fixture.description === 'string' && fixture.description.trim() ? fixture.description.trim() : ''

  const data = {
    fixture: fixtureName,
    fixtureTitle,
    extensionId: manifest.extensionId,
    pageId: snapshot.pageId,
    extension: {
      extensionId: manifest.extensionId,
      name: manifest.name,
      version: manifest.version,
      source: PREVIEW_EXTENSION_SOURCE,
    },
    snapshot,
  }

  const safeTitle = escapeHtml(`${manifest.name} · ${fixtureName}`)
  const fixtureChips = available.map(name => name === fixtureName
    ? `<strong><code>${escapeHtml(name)}</code></strong>`
    : `<code>${escapeHtml(name)}</code>`).join(' / ')
  const fixtureLine = `${fixtureTitle ? `${escapeHtml(fixtureTitle)}（<code>${escapeHtml(fixtureName)}</code>）` : `<code>${escapeHtml(fixtureName)}</code>`}`
  const inlineRenderer = escapeClosingTag(rendererSource, 'script')
  const inlineStyle = escapeClosingTag(styleSource, 'style')
  const bootScript = previewBootScript(data)

  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; connect-src \'none\'; font-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">',
    `<title>离线预览 · ${safeTitle}</title>`,
    '<!-- 由 DSH Remote 开发工具生成：自包含离线预览。渲染器与样式已内联，不加载外部脚本、字体或网络资源。 -->',
    '<style>',
    PREVIEW_SHELL_CSS.trim(),
    '</style>',
    '<style>',
    inlineStyle,
    '</style>',
    '</head>',
    '<body>',
    '<div class="dev-preview-frame">',
    '<header class="dev-preview-banner">',
    '  <div class="dev-preview-badge">离线预览 · 未连接主机</div>',
    `  <h1 class="dev-preview-title">${escapeHtml(manifest.name)}</h1>`,
    `  <p class="dev-preview-id">${escapeHtml(manifest.extensionId)} · v${escapeHtml(manifest.version)} · 页面 ${escapeHtml(page.meta.id)}</p>`,
    '  <dl class="dev-preview-facts">',
    `    <div><dt>当前夹具</dt><dd>${fixtureLine}</dd></div>`,
    `    <div><dt>可用夹具</dt><dd>${fixtureChips}</dd></div>`,
    '  </dl>',
    fixtureDescription ? `  <p class="dev-preview-desc">${escapeHtml(fixtureDescription)}</p>` : '',
    '  <p class="dev-preview-hint">离线静态页面：渲染器与样式已内联，只渲染内嵌的合成快照；按钮仅生成模拟回执，不会连接主机、读取真实系统数据或发送任何请求。切换夹具请重新运行 <code>preview --fixture &lt;name&gt;</code>。预览成功 ≠ 主机已注册 ≠ 设备已授权 ≠ 真实操作已完成。</p>',
    '</header>',
    '<main class="dev-preview-stage" aria-label="扩展离线预览">',
    '  <div id="dsh-remote-preview-root" class="dev-preview-root"></div>',
    '</main>',
    '<footer class="dev-preview-footer">本页不含外部脚本、字体、图片或网络地址；夹具中的数字、时间与状态均为合成示例。</footer>',
    '</div>',
    '<noscript><p style="margin:16px;color:#9a3412">此离线预览需要在本机浏览器中启用 JavaScript 才能渲染声明式页面。</p></noscript>',
    '<script>',
    inlineRenderer,
    '</script>',
    '<script>',
    bootScript,
    '</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** 供内部复用/测试的协议限额快照（只读引用）。 */
export const DEV_PROTOCOL_LIMITS = REMOTE_UI_LIMITS
