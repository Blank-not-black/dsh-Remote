'use strict'
// DSH Remote 扩展开发工具（remote-extension-dev.mjs / CLI / 示例 / Skill）的零依赖测试。
// 只用 Node 内置 node:test + node:assert；不访问网络、不触碰真实 ~/.dsh-remote 或真实宿主。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, '..')
const devReady = import('../packages/plugin/remote-extension-dev.mjs')
const protocolReady = import('../packages/plugin/remote-ui-protocol.mjs')
const renderer = require('../public/remote-extensions.js')

const EXAMPLE_DIR = path.join(ROOT, 'examples', 'remote-extensions', 'host-monitor')
const CLI = path.join(ROOT, 'scripts', 'remote-extension-dev.mjs')
const cliReady = import(pathToFileURL(CLI).href)
const SKILL_DIR = path.join(ROOT, 'packages', 'plugin', 'skills', 'dsh-remote-extension-dev')
const MANIFEST_FILE = 'remote/manifest.json'
const PAGE_FILE = 'remote/overview.json'
const FIXTURE_NAMES = ['normal', 'empty', 'loading', 'error', 'denied']

const clone = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))
const flush = async (count = 8) => { for (let i = 0; i < count; i += 1) await tick() }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(check, timeout = 2000, label = 'condition') {
  const started = Date.now()
  for (;;) {
    let value
    try { value = check() } catch (_) { value = false }
    if (value) return value
    if (Date.now() - started > timeout) throw new Error(`waitFor timed out: ${label}`)
    await sleep(5)
  }
}

function makeTemp(t, prefix = 'dsh-extdev-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function exampleParts() {
  const fixtures = {}
  for (const name of FIXTURE_NAMES) fixtures[name] = readJson(path.join(EXAMPLE_DIR, 'fixtures', `${name}.json`))
  return {
    manifest: readJson(path.join(EXAMPLE_DIR, 'remote', 'manifest.json')),
    page: readJson(path.join(EXAMPLE_DIR, 'remote', 'overview.json')),
    fixtures,
  }
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

function writeBundleTo(dir, parts, options = {}) {
  if (parts.manifest !== undefined) writeJsonFile(path.join(dir, 'remote', 'manifest.json'), parts.manifest)
  if (parts.page !== undefined) writeJsonFile(path.join(dir, 'remote', 'overview.json'), parts.page)
  for (const [name, fixture] of Object.entries(parts.fixtures || {})) writeJsonFile(path.join(dir, 'fixtures', `${name}.json`), fixture)
  if (options.actions !== undefined) {
    fs.mkdirSync(path.join(dir, 'remote'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'remote', 'actions.js'), options.actions, 'utf8')
  }
}

function assertIssueShape(issue) {
  assert.deepEqual(Object.keys(issue).sort(), ['code', 'field', 'file', 'message'])
  assert.equal(typeof issue.file, 'string')
  assert.equal(typeof issue.field, 'string')
  assert.equal(typeof issue.code, 'string')
  assert.equal(typeof issue.message, 'string')
  assert.ok(issue.file.length > 0 && issue.field.length > 0 && issue.code.length > 0 && issue.message.length > 0)
}

// ---------------------------------------------------------------------------
// 最小 DOM mock（只实现渲染器 preview 实际使用的接口；innerHTML 写入直接失败）。
// ---------------------------------------------------------------------------
class ClassList {
  constructor(el) { this.el = el }
  _list() { return this.el.className.split(/\s+/).filter(Boolean) }
  add(...names) { const list = this._list(); for (const name of names) if (name && !list.includes(name)) list.push(name); this.el.className = list.join(' ') }
  remove(...names) { const drop = new Set(names); this.el.className = this._list().filter(name => !drop.has(name)).join(' ') }
  contains(name) { return this._list().includes(name) }
  toggle(name, force) { const on = force === undefined ? !this.contains(name) : !!force; if (on) this.add(name); else this.remove(name); return on }
}
class Style {
  constructor() { this.values = Object.create(null) }
  setProperty(name, value) { this.values[String(name)] = String(value) }
  getPropertyValue(name) { return this.values[String(name)] || '' }
}
class Element {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase()
    this.ownerDocument = doc || null
    this.children = []
    this.parentNode = null
    this.listeners = Object.create(null)
    this.attributes = Object.create(null)
    this.className = ''
    this.classList = new ClassList(this)
    this.style = new Style()
    this._text = null
    this._value = ''
    this.hidden = false
    this.disabled = false
    this.checked = false
    this.dataset = {}
    this.scrollTop = 0
    this.selectionStart = undefined
    this.selectionEnd = undefined
    this.selectionDirection = 'none'
  }
  get parentElement() { return this.parentNode && this.parentNode.tagName ? this.parentNode : null }
  get textContent() { return (this._text === null ? '' : this._text) + this.children.map(child => child.textContent || '').join('') }
  set textContent(value) { for (const child of this.children) child.parentNode = null; this.children = []; this._text = value === null || value === undefined ? '' : String(value) }
  get innerHTML() { throw new Error('innerHTML must not be read') }
  set innerHTML(_) { throw new Error('innerHTML must not be written') }
  set outerHTML(_) { throw new Error('outerHTML must not be written') }
  get firstChild() { return this.children[0] || null }
  get value() { return this._value }
  set value(next) {
    this._value = next === null || next === undefined ? '' : String(next)
    if (this.tagName === 'INPUT' || this.tagName === 'TEXTAREA') { this.selectionStart = this._value.length; this.selectionEnd = this._value.length }
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue
      if (typeof node === 'string') { const text = new Element('#text', this.ownerDocument); text._text = node; this.children.push(text); text.parentNode = this; continue }
      this.children.push(node); node.parentNode = this
    }
  }
  prepend(...nodes) { for (const node of [...nodes].reverse()) { this.children.unshift(node); node.parentNode = this } }
  replaceChildren(...nodes) { for (const child of this.children) child.parentNode = null; this.children = []; this._text = null; this.append(...nodes) }
  removeChild(node) { const index = this.children.indexOf(node); if (index >= 0) { this.children.splice(index, 1); node.parentNode = null } return node }
  remove() { if (this.parentNode) this.parentNode.removeChild(this) }
  contains(node) { if (node === this) return true; return this.children.some(child => child.contains ? child.contains(node) : child === node) }
  matches(selector) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1))
    if (selector.startsWith('#')) return this.getAttribute('id') === selector.slice(1)
    if (selector.startsWith('[')) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector)
      if (!m) return false
      const value = this.getAttribute(m[1])
      return m[2] === undefined ? value !== undefined : value === m[2]
    }
    return this.tagName === selector.toUpperCase()
  }
  querySelectorAll(selector) { const out = []; const walk = el => { for (const child of el.children) { if (child.matches && child.matches(selector)) out.push(child); walk(child) } }; walk(this); return out }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  addEventListener(type, fn, opts) { (this.listeners[type] ||= []).push({ fn, once: !!(opts && opts.once) }) }
  removeEventListener(type, fn) { if (this.listeners[type]) this.listeners[type] = this.listeners[type].filter(row => row.fn !== fn) }
  dispatch(type, extra = {}) {
    const event = Object.assign({ type, target: this, currentTarget: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, stopPropagation() {} }, extra)
    for (const row of [...(this.listeners[type] || [])]) { if (row.once) this.removeEventListener(type, row.fn); row.fn.call(this, event) }
    return event
  }
  click() { if (this.disabled) return; if (this.tagName === 'BUTTON') this.dispatch('click') }
  focus() { if (this.disabled) return; if (this.ownerDocument) this.ownerDocument.activeElement = this }
  blur() { if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body }
  setSelectionRange(start, end, direction = 'none') { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction }
  setAttribute(name, value) { this.attributes[String(name)] = String(value) }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : undefined }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) }
  removeAttribute(name) { delete this.attributes[name] }
}
class DocumentMock {
  constructor() {
    this.listeners = Object.create(null)
    this.activeElement = null
    this.hidden = false
    this.visibilityState = 'visible'
    this.scrollingElement = { scrollTop: 0 }
    this.body = new Element('body', this)
    this.documentElement = new Element('html', this)
    this.documentElement.setAttribute('data-theme', 'default')
    this._ids = new Map()
  }
  createElement(tag) { return new Element(tag, this) }
  getElementById(id) {
    if (!this._ids.has(id)) {
      const el = new Element('div', this)
      el.setAttribute('id', id)
      this._ids.set(id, el)
      this.body.append(el)
    }
    return this._ids.get(id)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(row => row !== fn) }
  dispatch(type, event = {}) { for (const fn of [...(this.listeners[type] || [])]) fn(Object.assign({ type, target: this }, event)) }
  querySelector(selector) { return this.body.querySelector(selector) }
  querySelectorAll(selector) { return this.body.querySelectorAll(selector) }
}
class WindowMock {
  constructor() {
    this.I18N = { lang: 'zh' }
    this.innerWidth = 390
    this.listeners = Object.create(null)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(row => row !== fn) }
  dispatch(type, event = {}) { for (const fn of [...(this.listeners[type] || [])]) fn(Object.assign({ type }, event)) }
}

function findAll(root, predicate) {
  const out = []
  const walk = el => { if (!el) return; if (predicate(el)) out.push(el); for (const child of el.children || []) walk(child) }
  walk(root)
  return out
}
const byClass = (root, cls) => findAll(root, el => el.classList && el.classList.contains(cls))
const actionButton = (root, name) => findAll(root, el => el.tagName === 'BUTTON' && el.getAttribute('data-re-action') === name)[0]

/**
 * 把生成 HTML 里的内联 <script> 原样取出，在带最小 DOM mock 的 vm 中依次执行：
 * 第一段是真实渲染器，第二段是预览启动脚本（内部调用 DshRemoteExtensions.mount({mode:'preview', page:...})）。
 */
async function mountGeneratedHtml(html, graphics = false) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1])
  assert.ok(scripts.length >= 2, 'generated preview should contain renderer and boot scripts')
  const doc = new DocumentMock()
  const win = new WindowMock()
  if (graphics) {
    doc.createElementNS = (namespace, tag) => doc.createElement(tag)
    win.matchMedia = () => ({ matches: true })
  }
  const fetchCalls = []
  const context = vm.createContext({
    window: win,
    document: doc,
    fetch: async (...args) => { fetchCalls.push(args); throw new Error('offline preview must never call fetch') },
    AbortController,
    setTimeout,
    clearTimeout,
    URL: { createObjectURL() { return 'blob:mock' }, revokeObjectURL() {} },
    Date,
    Math,
    console,
    queueMicrotask,
  })
  scripts.forEach((code, index) => {
    const compiled = new vm.Script(code, { filename: `remote-extension-preview-inline-${index}.js` })
    compiled.runInContext(context)
  })
  const target = doc.getElementById('dsh-remote-preview-root')
  const state = win.__DSH_REMOTE_PREVIEW__
  const handle = state && state.handle
  if (handle && handle.ready && typeof handle.ready.then === 'function') await handle.ready
  await flush()
  return { context, win, doc, target, state, handle, fetchCalls, scripts }
}

function spawnCli(args, options = {}) {
  const tmp = options.tmp || os.tmpdir()
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 30000,
    cwd: options.cwd || ROOT,
    windowsHide: true,
    env: {
      ...process.env,
      NO_COLOR: '1',
      HOME: tmp,
      USERPROFILE: tmp,
      DSH_HOME: path.join(tmp, 'dsh-home'),
    },
  })
}

/**
 * 在进程内调用 CLI 导出的 runCli（与直接执行脚本走同一个 main、同样的退出码与输出流），
 * 避免沙箱禁止 child_process.spawn 时无法覆盖退出码/输出。通过临时 chdir 支持默认 --out 的 cwd 行为。
 */
async function runCli(args, options = {}) {
  const { runCli: invoke } = await cliReady
  let stdout = ''
  let stderr = ''
  const io = {
    stdout: { write(chunk) { stdout += String(chunk) } },
    stderr: { write(chunk) { stderr += String(chunk) } },
  }
  const previousCwd = process.cwd()
  if (options.cwd) process.chdir(options.cwd)
  try {
    const status = await invoke(args, io)
    return { status, stdout, stderr, error: undefined }
  } finally {
    if (options.cwd) process.chdir(previousCwd)
  }
}

function subprocessBlocked(result) {
  return !!result && !!result.error && result.error.code === 'EPERM'
}

// ===========================================================================
// 一、合法示例与静态校验
// ===========================================================================

test('合法示例：load/validate 通过，清单、页面、夹具符合 Remote UI v1 约定', async () => {
  const dev = await devReady
  const protocol = await protocolReady
  const bundle = dev.loadExtensionBundle(EXAMPLE_DIR)
  assert.equal(bundle.dir, path.resolve(EXAMPLE_DIR))
  assert.equal(bundle.hasActions, true)
  assert.equal(bundle.fixturesFound, true)
  assert.equal(bundle.manifest.extensionId, 'example.host-monitor:panel')
  assert.notEqual(bundle.manifest.extensionId, 'example.monitor:panel')
  assert.deepEqual(bundle.manifest.protocols, [1])
  assert.deepEqual(bundle.manifest.entries, ['plugins'])
  assert.deepEqual(bundle.manifest.permissions, ['monitor.read'])
  assert.deepEqual(bundle.manifest.methods, [{ id: 'sample', effect: 'read', permission: 'monitor.read', params: {} }])

  const result = dev.validateExtensionBundle(bundle)
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.warnings, [])
  for (const issue of [...result.errors, ...result.warnings]) assertIssueShape(issue)

  // 内存 bundle 形式同样可校验（便于测试与生成器集成）。
  const inMemory = { manifest: clone(bundle.manifest), page: clone(bundle.page), fixtures: clone(bundle.fixtures) }
  const memoryResult = dev.validateExtensionBundle(inMemory)
  assert.equal(memoryResult.ok, true, JSON.stringify(memoryResult.errors))
  assert.deepEqual(memoryResult.errors, [])
  assert.deepEqual(memoryResult.warnings, [])
  // 内存对象用 overview/definition 作为页面本体别名也应可用。
  const aliasResult = dev.validateExtensionBundle({ manifest: clone(bundle.manifest), overview: clone(bundle.page), fixtures: clone(bundle.fixtures) })
  assert.equal(aliasResult.ok, true, JSON.stringify(aliasResult.errors))

  // required 只使用真实渲染器 CAPABILITIES 支持的能力；optional 也应为真实支持项，示例无未知能力。
  assert.ok(Array.isArray(renderer.CAPABILITIES) && renderer.CAPABILITIES.length > 0)
  for (const capability of bundle.manifest.required) assert.ok(renderer.CAPABILITIES.includes(capability), `required 应被真实渲染器支持：${capability}`)
  for (const capability of bundle.manifest.optional || []) assert.ok(renderer.CAPABILITIES.includes(capability), `optional 应为真实能力：${capability}`)
  assert.equal(renderer.checkExtension(bundle.manifest, renderer.CAPABILITIES).ok, true)
  assert.equal(bundle.manifest.required.includes('draw.canvas'), false)

  // overview.json 是页面定义本体，不含运行时字段，且能通过协议校验器。
  for (const runtimeKey of ['extensionId', 'pageId', 'revision', 'schema', 'version']) {
    assert.equal(Object.prototype.hasOwnProperty.call(bundle.page, runtimeKey), false, `overview.json 不应含运行时字段 ${runtimeKey}`)
  }
  assert.deepEqual(Object.keys(bundle.page).sort(), ['actions', 'body', 'components', 'meta', 'state', 'theme'])
  const normalizedManifest = protocol.validateManifest(bundle.manifest)
  const normalizedPage = protocol.validatePageDefinition(bundle.page, normalizedManifest)
  assert.equal(normalizedPage.meta.id, 'overview')
  assert.equal(normalizedPage.meta.entry, 'plugins')
  assert.deepEqual(normalizedPage.actions.refresh, { type: 'call', method: 'sample', params: {} })
  assert.deepEqual(normalizedPage.actions.showDetails, { type: 'set', target: 'local.details', value: true })
  assert.ok(normalizedPage.components.Metric)

  // 夹具列表排序、元信息与状态覆盖。
  assert.deepEqual(dev.listFixtures(EXAMPLE_DIR), ['denied', 'empty', 'error', 'loading', 'normal'])
  assert.deepEqual(Object.keys(bundle.fixtures).sort(), ['denied', 'empty', 'error', 'loading', 'normal'])
  for (const name of FIXTURE_NAMES) {
    assert.equal(bundle.fixtures[name].name, name)
    assert.ok(bundle.fixtures[name].state && bundle.fixtures[name].state.remote)
    assert.ok(bundle.fixtures[name].state.remote.view)
    assert.equal(typeof bundle.fixtureFiles[name], 'string')
    assert.ok(bundle.fixtureFiles[name].startsWith('fixtures/'))
  }
  assert.equal(bundle.fixtures.normal.state.remote.metrics.cpu, 37)
  assert.equal(bundle.fixtures.normal.state.remote.metrics.memory, 61)
  assert.equal(bundle.fixtures.error.state.remote.stale, true)
  assert.equal(bundle.fixtures.denied.state.remote.view.denied, true)
  // 示例夹具都必须不含真实感令牌/URL/本机路径（validate 已无 sensitive-* 警告）。
  assert.equal(result.warnings.some(warning => warning.code.startsWith('sensitive-')), false)
})

test('清单错误：非法 ID、重复方法 ID、未声明权限、未知必需能力均定位到 remote/manifest.json 字段', async () => {
  const dev = await devReady
  const protocol = await protocolReady
  const base = exampleParts()
  const run = manifest => dev.validateExtensionBundle({ ...base, manifest })

  let result = run({ ...base.manifest, extensionId: 'Not A Valid ID' })
  assert.equal(result.ok, false)
  let issue = result.errors.find(item => item.file === MANIFEST_FILE && item.code === 'invalid-manifest')
  assert.ok(issue)
  assert.equal(issue.field, 'extensionId')
  assert.match(issue.message, /extensionId/)
  result.errors.forEach(assertIssueShape)

  result = run({ ...base.manifest, methods: [...base.manifest.methods, { ...base.manifest.methods[0] }] })
  issue = result.errors.find(item => item.code === 'invalid-manifest' && item.field === 'methods[1].id')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.match(issue.message, /重复/)

  result = run({ ...base.manifest, permissions: [] })
  issue = result.errors.find(item => item.field === 'methods[0].permission')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.code, 'invalid-manifest')
  assert.match(issue.message, /monitor\.read/)

  for (const graphic of ['data.chart', 'draw.canvas', 'motion.basic']) assert.ok(renderer.CAPABILITIES.includes(graphic))
  // draw.path 是协议合法能力名，但当前 WebUI 渲染器 CAPABILITIES 不支持：现有 checkExtension 报缺失，工具映射为字段错误。
  const withExtraRequired = protocol.validateManifest({ ...base.manifest, required: [...base.manifest.required, 'draw.path'] })
  assert.equal(withExtraRequired.required.includes('draw.path'), true)
  result = run({ ...base.manifest, required: [...base.manifest.required, 'draw.path'] })
  assert.equal(result.ok, false)
  issue = result.errors.find(item => item.code === 'unsupported-capability')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.file, MANIFEST_FILE)
  assert.equal(issue.field, `required[${base.manifest.required.length}]`)
  assert.match(issue.message, /draw\.path/)
  assert.match(issue.message, /CAPABILITIES/)

  // 可选但当前不支持：只警告，不阻止通过。
  result = run({ ...base.manifest, optional: [...base.manifest.optional, 'draw.path'] })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  const optionalWarning = result.warnings.find(item => item.code === 'optional-capability-unsupported')
  assert.ok(optionalWarning)
  assert.equal(optionalWarning.file, MANIFEST_FILE)
  assert.equal(optionalWarning.field, `optional[${base.manifest.optional.length}]`)
  assert.match(optionalWarning.message, /draw\.path/)

  // 原型污染键（来自 JSON 的真实自有键）由现有 cloneJsonValue 报 forbidden-key，不污染 Object.prototype。
  const pollutedText = fs.readFileSync(path.join(EXAMPLE_DIR, 'remote', 'manifest.json'), 'utf8').replace('"protocols": [', '"__proto__": { "polluted": true }, "protocols": [')
  const polluted = JSON.parse(pollutedText)
  result = dev.validateExtensionBundle({ ...base, manifest: polluted })
  issue = result.errors.find(item => item.code === 'forbidden-key')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.file, MANIFEST_FILE)
  assert.equal(issue.field, '__proto__')
  assert.equal({}.polluted, undefined)

  // 内存 bundle 缺清单：合成 file-missing 错误。
  const missing = dev.validateExtensionBundle({ page: base.page, fixtures: base.fixtures })
  assert.equal(missing.ok, false)
  issue = missing.errors.find(item => item.file === MANIFEST_FILE && item.code === 'file-missing')
  assert.ok(issue)
  assert.equal(issue.field, '$')
})

test('页面错误：缺字段、未知组件、未声明方法/动作、组件递归、原型污染与越界均定位到 remote/overview.json 字段', async () => {
  const dev = await devReady
  const base = exampleParts()
  const run = page => dev.validateExtensionBundle({ ...base, page })

  // 缺 body
  let page = clone(base.page)
  delete page.body
  let result = run(page)
  let issue = result.errors.find(item => item.file === PAGE_FILE && item.code === 'invalid-page')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.field, 'body')

  // 未知组件
  page = clone(base.page)
  page.body.children[0].type = 'HtmlFrame'
  result = run(page)
  issue = result.errors.find(item => item.code === 'invalid-component')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.file, PAGE_FILE)
  assert.equal(issue.field, 'body.children[0].type')
  assert.match(issue.message, /HtmlFrame/)

  // 动作调用未声明方法
  page = clone(base.page)
  page.actions.refresh.method = 'reboot'
  result = run(page)
  issue = result.errors.find(item => item.code === 'unknown-method')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.file, PAGE_FILE)
  assert.equal(issue.field, 'actions.refresh.method')
  assert.match(issue.message, /reboot/)

  // 事件引用未声明动作
  page = clone(base.page)
  const row = page.body.children.find(node => node.type === 'Row')
  const rowIndex = page.body.children.indexOf(row)
  row.children[0].onClick.action = 'notDeclared'
  result = run(page)
  issue = result.errors.find(item => item.code === 'unknown-action')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.field, `body.children[${rowIndex}].children[0].onClick.action`)

  // 组件递归环
  page = clone(base.page)
  page.components.LoopA = { body: { type: 'LoopB' } }
  page.components.LoopB = { body: { type: 'LoopA' } }
  result = run(page)
  issue = result.errors.find(item => item.code === 'component-cycle')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.match(issue.field, /^components\.(LoopA|LoopB)\.body$/)
  assert.match(issue.message, /LoopA/)
  assert.match(issue.message, /LoopB/)

  // 页面 state.local 的原型污染键（JSON.parse 产生的自有键）
  page = clone(base.page)
  page.state.local = JSON.parse('{"__proto__":{"polluted":true},"details":false}')
  result = run(page)
  issue = result.errors.find(item => item.code === 'forbidden-key')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.file, PAGE_FILE)
  assert.equal(issue.field, 'state.local.__proto__')
  assert.equal({}.polluted, undefined)

  // meta.entry 未在清单 entries 声明
  page = clone(base.page)
  page.meta.entry = 'settings'
  result = run(page)
  issue = result.errors.find(item => item.code === 'entry-not-allowed')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.field, 'meta.entry')

  // 页面深层嵌套超过协议深度预算（32）：max-depth，字段指向具体 child 路径。
  page = clone(base.page)
  let deep = { type: 'Text', text: 'too deep' }
  for (let depth = 0; depth < 40; depth += 1) deep = { type: 'Column', children: [deep] }
  const deepIndex = page.body.children.length
  page.body.children.push(deep)
  result = run(page)
  issue = result.errors.find(item => item.code === 'max-depth')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.file, PAGE_FILE)
  assert.ok(issue.field.startsWith(`body.children[${deepIndex}]`), issue.field)

  // 节点总数越界（>500）：node-limit。
  page = clone(base.page)
  // 每个数组长度都低于 maxArrayLength(512)，但原始节点总数超过 maxNodes(500)。
  for (let group = 0; group < 11; group += 1) {
    page.body.children.push({ type: 'Column', children: Array.from({ length: 48 }, () => ({ type: 'Text', text: 'x' })) })
  }
  result = run(page)
  issue = result.errors.find(item => item.code === 'node-limit')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.file, PAGE_FILE)
  assert.ok(issue.field.startsWith('body.children['), issue.field)

  // 错误对象形状统一
  for (const item of result.errors) assertIssueShape(item)
})

test('文件/夹具错误与警告：坏 JSON、缺失文件、非法夹具结构、缺失降级视图、缺失 fallback、敏感内容只告警', async t => {
  const dev = await devReady

  // 坏清单 JSON：解析错误定位到 remote/manifest.json。
  let dir = makeTemp(t)
  fs.mkdirSync(path.join(dir, 'remote'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'remote', 'manifest.json'), '{ "extensionId": ', 'utf8')
  fs.copyFileSync(path.join(EXAMPLE_DIR, 'remote', 'overview.json'), path.join(dir, 'remote', 'overview.json'))
  let result = dev.validateExtensionBundle(dev.loadExtensionBundle(dir))
  assert.equal(result.ok, false)
  let issue = result.errors.find(item => item.file === MANIFEST_FILE)
  assert.ok(issue)
  assert.equal(issue.code, 'invalid-json')
  assert.equal(issue.field, '$')
  for (const item of result.errors) assertIssueShape(item)

  // 空目录：缺清单、缺页面，fixtures 缺失只给 warning。
  dir = makeTemp(t)
  result = dev.validateExtensionBundle(dev.loadExtensionBundle(dir))
  assert.equal(result.ok, false)
  assert.ok(result.errors.some(item => item.file === MANIFEST_FILE && item.code === 'file-missing' && item.field === '$'))
  assert.ok(result.errors.some(item => item.file === PAGE_FILE && item.code === 'file-missing' && item.field === '$'))
  assert.ok(result.warnings.some(item => item.code === 'fixtures-missing' || item.code === 'missing-fixture-view'))

  // 不存在的目录：返回 errors，不抛异常；listFixtures 返回 []。
  const missingDir = path.join(os.tmpdir(), `dsh-extdev-missing-${process.pid}-${Date.now()}`)
  assert.deepEqual(dev.listFixtures(missingDir), [])
  result = dev.validateExtensionBundle(dev.loadExtensionBundle(missingDir))
  assert.equal(result.ok, false)
  assert.ok(result.errors.some(item => item.file === MANIFEST_FILE && item.code === 'file-missing'))

  // 坏夹具 JSON：错误定位到 fixtures/broken.json，其他夹具仍可校验。
  const base = exampleParts()
  dir = makeTemp(t)
  writeBundleTo(dir, base)
  fs.writeFileSync(path.join(dir, 'fixtures', 'broken.json'), '{ "name": "broken", ', 'utf8')
  result = dev.validateExtensionBundle(dev.loadExtensionBundle(dir))
  assert.equal(result.ok, false)
  issue = result.errors.find(item => item.file === 'fixtures/broken.json')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.code, 'invalid-json')
  assert.equal(issue.field, '$')
  assert.deepEqual(dev.listFixtures(dir), ['broken', 'denied', 'empty', 'error', 'loading', 'normal'])

  // 夹具结构校验：未知字段、state 未知分区、name 不匹配、revision 非法、非法夹具名。
  const withFixture = (name, fixture) => dev.validateExtensionBundle({ ...base, fixtures: { ...base.fixtures, [name]: fixture } })
  result = withFixture('normal', { ...base.fixtures.normal, script: 'process.exit(1)' })
  issue = result.errors.find(item => item.file === 'fixtures/normal.json')
  assert.ok(issue)
  assert.equal(issue.code, 'invalid-fixture')
  assert.equal(issue.field, 'script')
  assert.match(issue.message, /不支持字段 "script"/)

  result = withFixture('normal', { ...base.fixtures.normal, state: { ...base.fixtures.normal.state, device: { platform: 'web' } } })
  issue = result.errors.find(item => item.file === 'fixtures/normal.json')
  assert.ok(issue)
  assert.equal(issue.code, 'invalid-fixture')
  assert.equal(issue.field, 'state.device')

  result = withFixture('normal', { ...base.fixtures.normal, name: 'other' })
  issue = result.errors.find(item => item.file === 'fixtures/normal.json')
  assert.equal(issue.code, 'invalid-fixture')
  assert.equal(issue.field, 'name')

  result = withFixture('normal', { ...base.fixtures.normal, revision: -1 })
  issue = result.errors.find(item => item.file === 'fixtures/normal.json')
  assert.equal(issue.code, 'invalid-fixture')
  assert.equal(issue.field, 'revision')

  result = withFixture('Bad Name', base.fixtures.normal)
  issue = result.errors.find(item => item.code === 'invalid-fixture-name')
  assert.ok(issue)
  assert.equal(issue.file, 'fixtures/Bad Name.json')
  assert.equal(issue.field, '$')

  // 夹具原型污染键：由 validateJsonData 报 forbidden-key，不污染 Object.prototype。
  const pollutedFixture = JSON.parse(JSON.stringify(base.fixtures.normal).replace('"details":false', '"details":false,"__proto__":{"polluted":true}'))
  result = withFixture('normal', pollutedFixture)
  issue = result.errors.find(item => item.file === 'fixtures/normal.json' && item.code === 'forbidden-key')
  assert.ok(issue, JSON.stringify(result.errors))
  assert.equal(issue.field, 'state.local.__proto__')
  assert.equal({}.polluted, undefined)

  // 缺失降级视图：只给 warning，校验仍通过。
  const partial = clone(base.fixtures)
  delete partial.denied
  delete partial.error
  result = dev.validateExtensionBundle({ ...base, fixtures: partial })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  const missingViews = result.warnings.filter(item => item.code === 'missing-fixture-view')
  assert.equal(missingViews.length, 2)
  assert.deepEqual(missingViews.map(item => item.file).sort(), ['fixtures/denied.json', 'fixtures/error.json'])
  for (const item of missingViews) { assertIssueShape(item); assert.equal(item.field, '$') }

  // 缺失 fixtures 整体：只给 fixtures-missing warning，不阻止静态校验。
  result = dev.validateExtensionBundle({ manifest: base.manifest, page: base.page })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.ok(result.warnings.some(item => item.code === 'fixtures-missing'))

  // 需要不支持能力的节点缺 fallback：warning；补上 fallback 后消失。
  const fallbackBase = { ...base, fixtures: clone(base.fixtures) }
  fallbackBase.page = clone(base.page)
  const canvasIndex = fallbackBase.page.body.children.length
  fallbackBase.page.body.children.push({ type: 'Canvas', width: 300, height: 120, accessibilityLabel: '主机在线', draw: [] })
  result = dev.validateExtensionBundle(fallbackBase)
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  let fallbackWarning = result.warnings.find(item => item.code === 'fallback-missing')
  assert.ok(fallbackWarning)
  assert.equal(fallbackWarning.file, PAGE_FILE)
  assert.equal(fallbackWarning.field, `body.children[${canvasIndex}].fallback`)
  assert.match(fallbackWarning.message, /draw\.canvas/)

  const fallbackPage = clone(fallbackBase.page)
  fallbackPage.body.children[canvasIndex].fallback = { type: 'Text', text: '主机在线' }
  result = dev.validateExtensionBundle({ ...fallbackBase, page: fallbackPage })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.equal(result.warnings.some(item => item.code === 'fallback-missing'), false)

  // 敏感内容：真实感令牌、非保留示例域名 URL、本机路径只 warning，且不在 message 回显敏感值。
  const leaky = clone(base.fixtures.normal)
  const fakeToken = `ghp_${'A'.repeat(36)}`
  leaky.state.remote.note = `${fakeToken} 或访问 https://intranet.acme-corp.com/status 以及 https://example.com/status 和 https://panel.example.test/ok；本机路径 C:\\Users\\alice\\monitor.json`
  result = dev.validateExtensionBundle({ ...base, fixtures: { ...base.fixtures, normal: leaky } })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  const sensitive = result.warnings.filter(item => item.code.startsWith('sensitive-'))
  assert.ok(sensitive.some(item => item.code === 'sensitive-token'), JSON.stringify(sensitive))
  assert.ok(sensitive.some(item => item.code === 'sensitive-url'), JSON.stringify(sensitive))
  assert.ok(sensitive.some(item => item.code === 'sensitive-local-path'), JSON.stringify(sensitive))
  for (const item of sensitive) {
    assertIssueShape(item)
    assert.equal(item.file, 'fixtures/normal.json')
    assert.equal(item.field, 'state.remote.note')
    assert.equal(item.message.includes(fakeToken), false, 'warning 不应回显疑似令牌')
    assert.equal(item.message.includes('intranet.acme-corp.com'), false, 'warning 不应回显疑似真实 URL')
  }
  assert.equal(sensitive.filter(item => item.code === 'sensitive-url').length, 1, '同一字段的 URL 只告警一次')

  // 保留示例域名不误杀；纯合成数据不产生 sensitive-*。
  const synthetic = clone(base.fixtures.normal)
  synthetic.state.remote.note = '示例地址：https://example.com/report、https://status.example.org/、https://panel.example.test/demo；令牌为合成占位 <redacted-token>。'
  result = dev.validateExtensionBundle({ ...base, fixtures: { ...base.fixtures, normal: synthetic } })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.deepEqual(result.warnings.filter(item => item.code.startsWith('sensitive-')), [])

  // 示例目录全部夹具也没有 sensitive / missing 告警。
  result = dev.validateExtensionBundle(dev.loadExtensionBundle(EXAMPLE_DIR))
  assert.equal(result.warnings.length, 0)
})

// ===========================================================================
// 二、绝不执行不可信脚本、夹具缺失与预览生成
// ===========================================================================

test('不执行 actions.js 或夹具中的脚本：恶意副作用、脚本字符串与转义注入都只作为数据处理', async t => {
  const dev = await devReady
  const dir = makeTemp(t)
  const marker = path.join(dir, 'must-not-exist.marker')
  const parts = exampleParts()
  const evilActions = [
    "import { writeFileSync } from 'node:fs'",
    `writeFileSync(${JSON.stringify(marker)}, 'actions.js was executed')`,
    "throw new Error('actions.js must never be executed by validate/preview')",
  ].join('\n')
  const fixtures = clone(parts.fixtures)
  fixtures.normal.state.remote.payload = "(() => { globalThis.__fixture_script_ran = true; return 'x' })()"
  fixtures.normal.state.remote.injected = '</script><script>globalThis.__dev_pwned = true</script>'
  writeBundleTo(dir, { ...parts, fixtures }, { actions: evilActions })

  const bundle = dev.loadExtensionBundle(dir)
  assert.equal(bundle.hasActions, true)
  const result = dev.validateExtensionBundle(bundle)
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.equal(fs.existsSync(marker), false, 'validate 不应执行 actions.js')

  assert.deepEqual(dev.listFixtures(dir), ['denied', 'empty', 'error', 'loading', 'normal'])
  assert.equal(fs.existsSync(marker), false)

  const html = dev.createPreviewHtml({ bundle: dir, fixture: 'normal' })
  assert.equal(typeof html, 'string')
  assert.equal(fs.existsSync(marker), false, 'createPreviewHtml 不应执行 actions.js')
  assert.equal(html.includes('actions.js was executed'), false)
  assert.equal(/<\/script><script>globalThis\.__dev_pwned/.test(html), false, '夹具里的 </script> 必须被转义为 JSON 数据')
  assert.ok(html.includes('\\u003c/script\\u003e'), '内嵌 JSON 应以 \\u003c 转义尖括号')

  const env = await mountGeneratedHtml(html)
  assert.equal(fs.existsSync(marker), false, '挂载离线预览不应执行 actions.js')
  assert.equal(env.context.__fixture_script_ran, undefined, '夹具中的脚本字符串不得被求值')
  assert.equal(env.win.__dev_pwned, undefined, '夹具中的 </script><script> 不得逃逸内联块')
  assert.equal(env.context.__dev_pwned, undefined)
  assert.equal(env.state.ok, true, env.state.error || '')
  assert.equal(env.fetchCalls.length, 0)
  assert.deepEqual(byClass(env.target, 're-stat-value').map(el => el.textContent), ['37%', '61%'])
})

test('夹具选择与错误：listFixtures 缺失返回空、未知夹具抛 fixture-not-found、校验失败拒绝生成预览', async () => {
  const dev = await devReady
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-extdev-list-'))
  try {
    assert.deepEqual(dev.listFixtures(empty), [])
    fs.mkdirSync(path.join(empty, 'fixtures'))
    fs.writeFileSync(path.join(empty, 'fixtures', 'zeta.json'), '{}')
    fs.writeFileSync(path.join(empty, 'fixtures', 'alpha.json'), '{}')
    fs.writeFileSync(path.join(empty, 'fixtures', 'readme.txt'), 'not a fixture')
    fs.mkdirSync(path.join(empty, 'fixtures', 'nested.json'))
    assert.deepEqual(dev.listFixtures(empty), ['alpha', 'zeta'])
  } finally {
    fs.rmSync(empty, { recursive: true, force: true })
  }
  assert.deepEqual(dev.listFixtures(''), [])
  assert.deepEqual(dev.listFixtures(path.join(os.tmpdir(), 'dsh-extdev-never-exists-xyz')), [])

  const bundle = dev.loadExtensionBundle(EXAMPLE_DIR)
  // 默认夹具 normal、可选夹具 error 都生成对应快照的预览。
  const normalHtml = dev.createPreviewHtml({ bundle })
  assert.ok(normalHtml.includes('"pageId":"preview-normal"'))
  assert.ok(normalHtml.includes('"fixture":"normal"'))
  const errorHtml = dev.createPreviewHtml({ bundle, fixture: 'error' })
  assert.ok(errorHtml.includes('"pageId":"preview-error"'))
  assert.ok(errorHtml.includes('"error":true'))
  assert.ok(errorHtml.includes('"stale":true'))
  assert.ok(errorHtml.includes('"fixture":"error"'))
  // 目录字符串 bundle 也可直接传入。
  assert.equal(typeof dev.createPreviewHtml({ bundle: EXAMPLE_DIR, fixture: 'denied' }), 'string')

  assert.throws(
    () => dev.createPreviewHtml({ bundle, fixture: 'missing' }),
    error => error.name === 'RemoteExtensionDevError' && error.code === 'fixture-not-found' && /未找到夹具 "missing"/.test(error.message) && /normal/.test(error.message) && error.available.includes('error'),
  )
  assert.throws(
    () => dev.createPreviewHtml({ bundle, fixture: '../normal' }),
    error => error.name === 'RemoteExtensionDevError' && error.code === 'invalid-fixture',
  )
  assert.throws(() => dev.createPreviewHtml({ bundle: null }), error => error.code === 'invalid-options')
  assert.throws(() => dev.createPreviewHtml(), error => error.code === 'invalid-options')

  const bad = { ...bundle, page: { ...bundle.page, actions: { ...bundle.page.actions, refresh: { type: 'call', method: 'nope', params: {} } } } }
  assert.throws(
    () => dev.createPreviewHtml({ bundle: bad }),
    error => error.name === 'RemoteExtensionDevError' && error.code === 'invalid-bundle' && Array.isArray(error.issues) && error.issues.some(item => item.file === PAGE_FILE && item.field === 'actions.refresh.method' && item.code === 'unknown-method'),
  )
  // 自定义 rendererPath / stylePath 不存在时给出明确错误。
  assert.throws(() => dev.createPreviewHtml({ bundle, rendererPath: path.join(empty, 'missing.js') }), error => error.code === 'invalid-bundle' || error.code === 'renderer-unavailable')
  assert.throws(() => dev.createPreviewHtml({ bundle, stylePath: path.join(empty, 'missing.css') }), error => error.code === 'style-unavailable')
})

// ===========================================================================
// 三、离线预览 HTML：自包含、真实渲染器 preview 模式与五态挂载
// ===========================================================================

// The built-in monitor uses the SVG namespace identifier, which is not a fetch target.
// Ignore that literal only as the first argument of the renderer's createElementNS call.
function hasNetworkAddress(html) {
  const withoutNamespace = html.replace("document.createElementNS('http://www.w3.org/2000/svg', tag)", '')
  return /https?:\/\//i.test(withoutNamespace)
}

test('专注趋势示例可生成离线 HTML，按绘图能力渲染或回退到完整文字', async t => {
  const dev = await devReady
  const read = file => JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/dshui/trends', file), 'utf8'))
  const { dataSource, ...manifest } = read('manifest.json')
  assert.equal(dataSource, 'static')
  const page = read('pages/main.json')
  const bundle = { manifest, page, fixtures: { normal: { state: page.state } } }
  const html = dev.createPreviewHtml({ bundle, fixture: 'normal' })
  assert.equal(hasNetworkAddress(html), false)
  for (const graphics of [true, false]) {
    const env = await mountGeneratedHtml(html, graphics)
    t.after(() => env.handle.close())
    assert.equal(byClass(env.target, 're-chart').length, graphics ? 2 : 0)
    assert.equal(byClass(env.target, 're-canvas').length, graphics ? 1 : 0)
    if (!graphics) assert.match(env.target.textContent, /65、105、45、90、135、70、95/)
    assert.equal(env.fetchCalls.length, 0)
  }
})

test('离线预览 HTML：内联真实 renderer 与 CSS、自包含、无外部 http(s) 资源引用、脚本可编译', async () => {
  const dev = await devReady
  const bundle = dev.loadExtensionBundle(EXAMPLE_DIR)
  const html = dev.createPreviewHtml({ bundle, fixture: 'normal' })
  assert.match(html, /^<!doctype html>/i)
  assert.ok(html.includes('<html lang="zh-CN">'))
  assert.ok(html.includes('<meta charset="utf-8">'))
  assert.ok(html.includes('离线预览 · 未连接主机'))

  // 真实渲染器与样式均已内联（不是自造的简化渲染器）。
  const rendererSource = fs.readFileSync(path.join(ROOT, 'public', 'remote-extensions.js'), 'utf8')
  const cssSource = fs.readFileSync(path.join(ROOT, 'public', 'remote-extensions.css'), 'utf8')
  assert.ok(html.length > rendererSource.length + cssSource.length, 'HTML 应包含内联渲染器与样式')
  assert.ok(html.includes('function createSession'))
  assert.ok(html.includes('sessions.add(handle)'))
  assert.ok(html.includes('.re-root'))
  assert.ok(html.includes('.re-preview-notice'))
  assert.ok(html.includes('function offlineRequest'))
  // 调用真实 renderer 的 preview 模式与合成快照。
  assert.ok(html.includes('DshRemoteExtensions'))
  assert.ok(html.includes('window.DshRemoteExtensions.mount({'))
  assert.ok(html.includes("mode: 'preview'"))
  assert.ok(html.includes('page: data.snapshot'))
  assert.ok(html.includes('"pageId":"preview-normal"'))
  assert.ok(html.includes('"extensionId":"example.host-monitor:panel"'))
  assert.ok(html.includes('"metrics":{"cpu":37,"memory":61}'))
  assert.match(html, /Content-Security-Policy/)
  assert.match(html, /connect-src 'none'/)

  // 自包含与无外部资源引用。
  assert.equal(/<script\b[^>]*\bsrc\s*=/i.test(html), false, '不得加载外部脚本')
  assert.equal(/<link\b/i.test(html), false, '不得引用外部样式/字体')
  assert.equal(/<img\b/i.test(html), false, '不得含外部图片标签')
  assert.equal(/@import\b/i.test(html), false, '不得使用 CSS @import')
  assert.equal(/url\(\s*['"]?https?:/i.test(html), false, '不得使用外部 URL 资源')
  assert.equal(hasNetworkAddress(html), false, '自包含预览只能包含 SVG 命名空间，不能包含网络地址')
  assert.equal(/<iframe\b/i.test(html), false)
  assert.equal(/<base\b/i.test(html), false)

  // 内联脚本可被 vm 编译；首段为渲染器，末段调用 mount。
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.ok(scripts.length >= 2)
  for (const [, code] of scripts) {
    assert.doesNotThrow(() => new vm.Script(code), '内联脚本应是合法 JS')
  }
  assert.ok(scripts[0][1].includes('function createSession'))
  assert.ok(scripts[1][1].includes("mode: 'preview'"))
  assert.ok(scripts[1][1].includes('window.DshRemoteExtensions.mount({'))
  // 内联渲染器源码中不能出现未转义的 </script（否则 HTML 会被截断）。
  assert.equal(/<\/script/i.test(scripts[0][1]), false)
  assert.equal(/<\/style/i.test(cssSource), false)
})

test('离线预览实际走 renderer preview 模式：五种夹具渲染、状态区分、本地 set 不请求、刷新只生成模拟回执', async () => {
  const dev = await devReady
  const bundle = dev.loadExtensionBundle(EXAMPLE_DIR)
  const mountFixture = async name => {
    const html = dev.createPreviewHtml({ bundle, fixture: name })
    const env = await mountGeneratedHtml(html)
    assert.equal(env.fetchCalls.length, 0, `${name}: 预览不得调用 fetch`)
    assert.ok(env.state, `${name}: 预览启动脚本应设置状态`)
    assert.equal(env.state.ok, true, `${name}: ${env.state.error || ''}`)
    assert.equal(env.state.mode, 'preview')
    assert.equal(env.state.fixture, name)
    assert.equal(env.state.extensionId, 'example.host-monitor:panel')
    assert.equal(env.state.ready, true)
    assert.ok(env.handle, `${name}: 应返回渲染器会话句柄`)
    assert.equal(env.handle.mode, 'preview')
    assert.equal(env.handle.getState().mode, 'preview')
    assert.equal(env.handle.getState().phase, 'ready')
    const root = byClass(env.target, 're-root')[0]
    assert.ok(root)
    assert.equal(root.getAttribute('data-re-mode'), 'preview')
    const notice = byClass(env.target, 're-preview-notice')[0]
    assert.ok(notice, `${name}: 应显示渲染器离线提示`)
    assert.equal(notice.hidden, false)
    assert.match(notice.textContent, /离线预览 · 未连接主机/)
    assert.match(notice.textContent, /模拟回执/)
    assert.match(byClass(env.target, 're-meta-preview')[0].textContent, /未连接主机/)
    return env
  }

  // ---- normal：数据、说明本地切换、刷新模拟回执 ----
  let env = await mountFixture('normal')
  assert.equal(env.handle.getState().revision, 4)
  assert.match(byClass(env.target, 're-title')[0].textContent, /主机监控/)
  assert.deepEqual(byClass(env.target, 're-stat-label').map(el => el.textContent), ['CPU', '内存'])
  assert.deepEqual(byClass(env.target, 're-stat-value').map(el => el.textContent), ['37%', '61%'])
  assert.equal(byClass(env.target, 're-alert').length, 0)
  assert.equal(byClass(env.target, 're-empty-state').length, 0)
  assert.equal(env.target.textContent.includes('占用率来自最近一次采样'), false, '说明初始不可见')
  assert.ok(env.target.textContent.includes('最近采样：2026-12-24T09:15:00+08:00'))

  const showDetails = actionButton(env.target, 'showDetails')
  assert.ok(showDetails)
  showDetails.click()
  await flush()
  assert.equal(env.handle.getState().local.details, true)
  assert.equal(env.fetchCalls.length, 0, '显示说明只改本地状态，不应发出请求')
  assert.ok(env.target.textContent.includes('占用率来自最近一次采样'))
  assert.ok(env.target.textContent.includes('离线预览和夹具中的数字与时间均为合成值'))

  const refresh = actionButton(env.target, 'refresh')
  assert.ok(refresh)
  assert.equal(refresh.disabled, false)
  refresh.click()
  await waitFor(() => env.handle.getState().lastReceipt && env.handle.getState().lastReceipt.status === 'completed', 2000, 'normal refresh receipt')
  await flush()
  const afterRefresh = env.handle.getState()
  assert.equal(env.fetchCalls.length, 0, '刷新按钮只生成模拟回执，绝不能调用 fetch')
  assert.equal(afterRefresh.lastReceipt.status, 'completed')
  assert.equal(afterRefresh.lastReceipt.result.simulated, true)
  assert.equal(afterRefresh.lastReceipt.result.method, 'sample')
  assert.equal(afterRefresh.revision, 4, '离线模拟回执不应伪造主机补丁或推进修订')
  // state 来自 vm 上下文，跨 realm 对象先转成宿主普通对象再比较。
  assert.deepEqual(JSON.parse(JSON.stringify(afterRefresh.remote.metrics)), { cpu: 37, memory: 61 })
  assert.equal(afterRefresh.local.details, true, '模拟刷新不应丢失本地状态')
  assert.deepEqual(byClass(env.target, 're-stat-value').map(el => el.textContent), ['37%', '61%'])
  const statusEl = byClass(env.target, 're-action-status')[0]
  assert.ok(statusEl && statusEl.hidden === false)
  assert.ok(statusEl.textContent.includes('操作已完成'))
  assert.ok(env.target.textContent.includes('主机已处理该操作') || env.target.textContent.includes('操作已完成'))

  // ---- empty：空状态，不显示指标/最近采样 ----
  env = await mountFixture('empty')
  assert.equal(env.handle.getState().revision, 2)
  assert.equal(byClass(env.target, 're-stat-value').length, 0)
  const emptyState = byClass(env.target, 're-empty-state')[0]
  assert.ok(emptyState)
  assert.match(emptyState.textContent, /暂无采样数据/)
  assert.equal(env.target.textContent.includes('最近采样：'), false)
  assert.equal(env.target.textContent.includes('37%'), false)

  // ---- loading：加载中，刷新按钮禁用，不展示占位百分比 ----
  env = await mountFixture('loading')
  assert.equal(env.handle.getState().revision, 1)
  assert.equal(byClass(env.target, 're-stat-value').length, 0)
  const loadingText = byClass(env.target, 're-loading-text')[0]
  assert.ok(loadingText)
  assert.match(loadingText.textContent, /正在读取主机采样/)
  const loadingRefresh = actionButton(env.target, 'refresh')
  assert.ok(loadingRefresh)
  assert.equal(loadingRefresh.disabled, true, '加载中刷新按钮应禁用')

  // ---- error：超时告警 + 保留上次合成数据 + 过期标记 ----
  env = await mountFixture('error')
  assert.equal(env.handle.getState().revision, 5)
  const errorAlert = byClass(env.target, 're-alert-error')[0]
  assert.ok(errorAlert)
  assert.match(errorAlert.textContent, /采样超时或失败/)
  assert.deepEqual(byClass(env.target, 're-stat-value').map(el => el.textContent), ['37%', '61%'])
  assert.ok(env.target.textContent.includes('最近采样：2026-12-24T09:15:00+08:00'))
  assert.ok(env.target.textContent.includes('状态：数据可能已过期'))
  assert.equal(byClass(env.target, 're-alert-warning').length, 0, 'error 夹具的对象不是无权限告警')

  // ---- denied：仅权限说明，不显示指标/上次采样 ----
  env = await mountFixture('denied')
  assert.equal(byClass(env.target, 're-stat-value').length, 0)
  assert.equal(byClass(env.target, 're-alert-error').length, 0)
  const deniedAlert = byClass(env.target, 're-alert-warning')[0]
  assert.ok(deniedAlert)
  assert.match(deniedAlert.textContent, /没有读取权限/)
  assert.match(deniedAlert.textContent, /monitor\.read/)
  assert.equal(env.target.textContent.includes('最近采样：'), false)
  assert.equal(env.target.textContent.includes('37%'), false)
})

test('预览对元数据与快照做 HTML/脚本转义：注入的 </script>、img 与事件处理器不会生效', async t => {
  const dev = await devReady
  const base = exampleParts()
  const hostile = clone(base)
  hostile.manifest.name = 'Host </script><script>globalThis.__injected = true</script>'
  hostile.page.meta.title = 'Title <img src=x onerror="globalThis.__injected=true"> & "quoted"'
  hostile.fixtures.normal.title = 'Fixture </script><script>globalThis.__injected = true</script>'
  hostile.fixtures.normal.state.remote.note = '</script><script>globalThis.__injected = true</script>'
  const html = dev.createPreviewHtml({ bundle: hostile, fixture: 'normal' })
  assert.equal(/<\/script><script>globalThis\.__injected/.test(html), false)
  assert.equal(/<script>globalThis\.__injected/.test(html), false)
  assert.equal(/<img\s+src=x/i.test(html), false, '元数据中的 img 标签必须被转义')
  assert.ok(html.includes('\\u003c/script\\u003e'))
  assert.ok(html.includes('Host &lt;/script&gt;'), '静态标题区应做 HTML 转义')
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.equal(scripts.length, 2, '注入内容不得产生额外 script 块')
  for (const [, code] of scripts) assert.doesNotThrow(() => new vm.Script(code))

  const env = await mountGeneratedHtml(html)
  assert.equal(env.state.ok, true, env.state.error || '')
  assert.equal(env.context.__injected, undefined, '注入脚本不得执行')
  assert.equal(env.win.__injected, undefined)
  assert.equal(env.fetchCalls.length, 0)
  const title = byClass(env.target, 're-title')[0]
  assert.ok(title.textContent.includes('Title <img src=x onerror="globalThis.__injected=true"> & "quoted"'), '标题应作为纯文本显示')
  assert.deepEqual(byClass(env.target, 're-stat-value').map(el => el.textContent), ['37%', '61%'])
})

// ===========================================================================
// 四、CLI
// ===========================================================================

test('CLI：中文帮助、无参数/未知命令非零、validate 成功/失败退出码、fixtures 列表、preview 写入 --out', async t => {
  const tmp = makeTemp(t)
  // 真实子进程烟测（正常环境会执行）；本沙箱禁止 Node child_process.spawn 时改用进程内 runCli 覆盖完整断言。
  const subprocessProbe = spawnCli(['--help'], { tmp })
  if (subprocessBlocked(subprocessProbe)) {
    t.diagnostic('子进程 spawn 在本沙箱返回 EPERM；CLI 断言改用导出的 runCli 在进程内执行（同一个 main、退出码与输出流）。--help 与 validate 已另经 pwsh 直接执行 node 脚本验证。')
  } else {
    assert.equal(subprocessProbe.status, 0, subprocessProbe.stderr || String(subprocessProbe.error))
    assert.match(subprocessProbe.stdout, /validate/)
    assert.match(subprocessProbe.stdout, /离线预览/)
    const subprocessValidate = spawnCli(['validate', EXAMPLE_DIR, '--json'], { tmp })
    assert.equal(subprocessValidate.status, 0, subprocessValidate.stderr)
    assert.equal(JSON.parse(subprocessValidate.stdout).ok, true)
  }

  let run = await runCli(['--help'], { tmp })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /validate/)
  assert.match(run.stdout, /preview/)
  assert.match(run.stdout, /fixtures/)
  assert.match(run.stdout, /离线预览/)
  assert.match(run.stdout, /退出码/)
  assert.match(run.stdout, /未连接主机/)
  assert.equal(run.stderr, '')

  run = await runCli([], { tmp })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /缺少命令/)
  assert.match(run.stderr, /用法/)

  run = await runCli(['frobnicate', EXAMPLE_DIR], { tmp })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /未知命令：frobnicate/)
  assert.match(run.stderr, /--help/)

  run = await runCli(['validate', EXAMPLE_DIR, '--bogus'], { tmp })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /未知选项：--bogus/)

  run = await runCli(['validate', EXAMPLE_DIR, '--help'], { tmp })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /用法/)

  // validate 成功
  run = await runCli(['validate', EXAMPLE_DIR], { tmp })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /校验通过/)
  assert.match(run.stdout, /example\.host-monitor:panel/)
  assert.match(run.stdout, /sample（read，权限 monitor\.read）/)
  assert.match(run.stdout, /normal/)
  assert.equal(run.stderr, '')

  run = await runCli(['validate', EXAMPLE_DIR, '--json'], { tmp })
  assert.equal(run.status, 0, run.stderr)
  const parsedOk = JSON.parse(run.stdout)
  assert.deepEqual(Object.keys(parsedOk).sort(), ['errors', 'ok', 'warnings'])
  assert.equal(parsedOk.ok, true)
  assert.deepEqual(parsedOk.errors, [])
  assert.deepEqual(parsedOk.warnings, [])

  // validate 失败：字段定位 + exit 1（人类可读与 --json 两种输出）。
  const badDir = path.join(tmp, 'bad-bundle')
  const badParts = exampleParts()
  badParts.page.actions.refresh.method = 'notDeclared'
  writeBundleTo(badDir, badParts)
  run = await runCli(['validate', badDir], { tmp })
  assert.equal(run.status, 1)
  const combined = run.stderr + run.stdout
  assert.match(combined, /校验未通过/)
  assert.match(combined, /remote\/overview\.json:actions\.refresh\.method/)
  assert.match(combined, /unknown-method/)
  assert.match(combined, /notDeclared/)

  run = await runCli(['validate', badDir, '--json'], { tmp })
  assert.equal(run.status, 1)
  const parsedBad = JSON.parse(run.stdout)
  assert.equal(parsedBad.ok, false)
  assert.ok(parsedBad.errors.some(item => item.file === PAGE_FILE && item.field === 'actions.refresh.method' && item.code === 'unknown-method'))

  // fixtures 列表
  run = await runCli(['fixtures', EXAMPLE_DIR], { tmp })
  assert.equal(run.status, 0, run.stderr)
  for (const name of FIXTURE_NAMES) assert.match(run.stdout, new RegExp(`\\b${name}\\b`))
  assert.match(run.stdout, /可用夹具（5 个）/)
  assert.match(run.stdout, /正常数据（合成）/)
  run = await runCli(['fixtures', path.join(tmp, 'no-such-dir')], { tmp })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /目录不存在/)

  // preview 写入 --out（父目录不存在时自动创建），打印绝对路径且内容自包含。
  const outNormal = path.join(tmp, 'previews', 'nested', 'normal.html')
  run = await runCli(['preview', EXAMPLE_DIR, '--fixture', 'normal', '--out', outNormal], { tmp })
  assert.equal(run.status, 0, run.stderr)
  assert.ok(fs.existsSync(outNormal))
  assert.ok(run.stdout.includes(path.resolve(outNormal)), '应打印预览文件路径')
  assert.match(run.stdout, /已生成自包含离线预览/)
  assert.match(run.stdout, /未连接主机/)
  assert.match(run.stdout, /预览成功 ≠ 主机已注册 ≠ 设备已授权 ≠ 真实操作已完成/)
  const normalFile = fs.readFileSync(outNormal, 'utf8')
  assert.match(normalFile, /^<!doctype html>/i)
  assert.ok(normalFile.includes('"pageId":"preview-normal"'))
  assert.ok(normalFile.includes("mode: 'preview'"))
  assert.equal(hasNetworkAddress(normalFile), false)

  // --fixture=error --out=... 等号写法；失败夹具生成。
  const outError = path.join(tmp, 'error.html')
  run = await runCli(['preview', EXAMPLE_DIR, '--fixture=error', '--out=' + outError], { tmp })
  assert.equal(run.status, 0, run.stderr)
  const errorFile = fs.readFileSync(outError, 'utf8')
  assert.ok(errorFile.includes('"pageId":"preview-error"'))
  assert.ok(errorFile.includes('"stale":true'))

  // 省略 --out：在当前目录生成默认文件名（cwd 用临时目录，避免写入仓库）。
  run = await runCli(['preview', EXAMPLE_DIR, '--fixture', 'loading'], { tmp, cwd: tmp })
  assert.equal(run.status, 0, run.stderr)
  const defaultOut = path.join(tmp, 'remote-extension-preview-loading.html')
  assert.ok(fs.existsSync(defaultOut))
  assert.ok(run.stdout.includes(path.resolve(defaultOut)))

  // 未知夹具：exit 1，列出可用夹具，不写文件。
  const outMissing = path.join(tmp, 'missing.html')
  run = await runCli(['preview', EXAMPLE_DIR, '--fixture', 'nope', '--out', outMissing], { tmp })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /未找到夹具 "nope"/)
  assert.match(run.stderr, /normal/)
  assert.equal(fs.existsSync(outMissing), false)

  // 校验失败拒绝生成预览，并输出字段定位。
  run = await runCli(['preview', badDir, '--out', outMissing], { tmp })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /校验未通过/)
  assert.match(run.stderr, /remote\/overview\.json:actions\.refresh\.method/)
  assert.equal(fs.existsSync(outMissing), false)

  // 参数用法错误：非零退出且不产生文件。
  run = await runCli(['preview', EXAMPLE_DIR, '--out'], { tmp })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /选项 --out 需要一个值/)
  run = await runCli(['preview', EXAMPLE_DIR, '--fixture'], { tmp })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /选项 --fixture 需要一个值/)
  run = await runCli(['validate'], { tmp })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /validate 需要且只需要一个参数/)
})

// ===========================================================================
// 五、示例 actions.js 与官方 Skill
// ===========================================================================

test('示例 actions.js：通过 node --check、导入路径正确、导入不自动注册、render/sample 只读且输出可校验', async t => {
  const protocol = await protocolReady
  const actionsPath = path.join(EXAMPLE_DIR, 'remote', 'actions.js')
  let observed = null
  const check = spawnSync(process.execPath, ['--check', actionsPath], { encoding: 'utf8', timeout: 20000, windowsHide: true })
  if (subprocessBlocked(check)) {
    t.diagnostic('子进程 spawn 在本沙箱返回 EPERM：改用进程内动态 import 验证示例语法、导入路径与“不自动注册”；node --check 已另经 pwsh 直接执行验证。')
  } else {
    assert.equal(check.status, 0, check.stderr || String(check.error))
    // 在干净的子进程里导入：没有宿主桥时若能成功导入，说明没有自动注册；否则会抛 host-bridge-unavailable。
    const probeCode = [
      `const m = await import(${JSON.stringify(pathToFileURL(actionsPath).href)});`,
      "const key = Symbol.for('dsh-remote.remote-ui.v1');",
      "const page = m.definition.handlers.render({ entry: 'plugins' });",
      'const sampled = m.definition.handlers.methods.sample();',
      "process.stdout.write(JSON.stringify({ hasBridge: globalThis[key] !== undefined, id: m.definition.manifest.extensionId, register: typeof m.register, defaultIsDefinition: m.default === m.definition, page, sampled }));",
    ].join('\n')
    const probe = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', probeCode], { encoding: 'utf8', timeout: 30000, windowsHide: true })
    assert.equal(probe.status, 0, probe.stderr || String(probe.error))
    observed = JSON.parse(probe.stdout)
  }

  const source = fs.readFileSync(actionsPath, 'utf8')
  assert.match(source, /import\s*\{[^}]*defineRemoteExtension[^}]*registerRemoteExtension[^}]*\}\s*from\s*'\.\.\/\.\.\/\.\.\/\.\.\/packages\/plugin\/remote-extension-sdk\.mjs'/s)
  const resolvedSdk = path.resolve(path.dirname(actionsPath), '../../../../packages/plugin/remote-extension-sdk.mjs')
  assert.ok(fs.existsSync(resolvedSdk), '示例应能从 remote/ 以四级相对路径找到 SDK')
  assert.equal(fs.existsSync(path.resolve(path.dirname(actionsPath), '../../../packages/plugin/remote-extension-sdk.mjs')), false, '三级路径会落到 examples/packages，示例不得使用错误路径')
  assert.equal(/^\s*registerRemoteExtension\s*\(/m.test(source), false, '示例不得在模块顶层自动调用 registerRemoteExtension')
  assert.equal(/\bremote-extensions\.js\b/.test(source), false, '示例不得导入浏览器渲染器代码')
  assert.equal(/\bfrom\s+['"][^'"]*public\//.test(source), false, '示例不得导入 public 浏览器资源')
  assert.match(source, /node:os/)
  assert.match(source, /只读/)

  if (!observed) {
    // 沙箱回退：进程内导入（本测试文件没有创建任何 Remote 宿主桥，示例顶层若无注册即可成功导入）。
    const bridgeKey = Symbol.for('dsh-remote.remote-ui.v1')
    assert.equal(globalThis[bridgeKey], undefined, '测试进程不应预先存在真实宿主桥')
    let mod
    try {
      mod = await import(pathToFileURL(actionsPath).href)
    } catch (error) {
      assert.fail(`示例 actions.js 应能在没有宿主桥时导入（不得自动注册）：${error && error.stack ? error.stack : error}`)
    }
    assert.equal(globalThis[bridgeKey], undefined, '导入示例 actions.js 不得自动发布/注册宿主桥')
    const page = mod.definition.handlers.render({ entry: 'plugins' })
    const sampled = mod.definition.handlers.methods.sample()
    observed = {
      hasBridge: globalThis[bridgeKey] !== undefined,
      id: mod.definition.manifest.extensionId,
      register: typeof mod.register,
      defaultIsDefinition: mod.default === mod.definition,
      page,
      sampled,
    }
  }
  assert.equal(observed.hasBridge, false, '导入示例不应注册或发布宿主桥')
  assert.equal(observed.id, 'example.host-monitor:panel')
  assert.equal(observed.register, 'function')
  assert.equal(observed.defaultIsDefinition, true)
  assert.equal(observed.page.meta.id, 'overview')
  assert.equal(observed.page.meta.entry, 'plugins')

  // render 输出是页面定义本体（无运行时字段），可被现有协议校验器接受。
  for (const runtimeKey of ['schema', 'version', 'extensionId', 'pageId', 'revision']) assert.equal(Object.prototype.hasOwnProperty.call(observed.page, runtimeKey), false)
  const manifest = readJson(path.join(EXAMPLE_DIR, 'remote', 'manifest.json'))
  const normalizedManifest = protocol.validateManifest(manifest)
  const validatedPage = protocol.validatePageDefinition(observed.page, normalizedManifest)
  assert.equal(validatedPage.meta.id, 'overview')
  assert.ok(validatedPage.actions.refresh && validatedPage.actions.showDetails)
  // 真实 os 采样：返回 { remote, result }；若环境受限则允许返回 failed 回执，但不能伪造成功数据。
  const sampled = observed.sampled
  assert.equal(typeof sampled, 'object')
  if (sampled.error || sampled.status === 'failed') {
    assert.equal(sampled.status, 'failed')
    assert.equal(sampled.error.code, 'monitor-unavailable')
  } else {
    assert.deepEqual(Object.keys(sampled).sort(), ['remote', 'result'])
    const remote = protocol.validateRemoteChanges(sampled.remote)
    assert.equal(remote.view.data, true)
    assert.equal(remote.view.error, false)
    assert.equal(remote.view.denied, false)
    assert.equal(remote.stale, false)
    assert.ok(Number.isFinite(remote.metrics.cpu) && remote.metrics.cpu >= 0 && remote.metrics.cpu <= 100)
    assert.ok(Number.isFinite(remote.metrics.memory) && remote.metrics.memory >= 0 && remote.metrics.memory <= 100)
    assert.equal(typeof sampled.result.sampledAt, 'string')
    assert.equal(sampled.result.readOnly, true)
  }
})

test('官方开发 Skill：frontmatter、关键约束、流程与协议速查文件完整', () => {
  const skillPath = path.join(SKILL_DIR, 'SKILL.md')
  const referencePath = path.join(SKILL_DIR, 'references', 'protocol-v1.md')
  assert.ok(fs.existsSync(skillPath))
  assert.ok(fs.existsSync(referencePath))
  const skill = fs.readFileSync(skillPath, 'utf8')
  const reference = fs.readFileSync(referencePath, 'utf8')
  assert.match(skill, /^---\r?\nname: dsh-remote-extension-dev\r?\ndescription: .+\r?\nwhenToUse: .+\r?\n---\r?\n/)
  assert.match(skill, /^# DSH Remote 扩展开发/m)
  // 必须包含的边界与流程关键词（每条都对应实现说明/任务要求）。
  const requiredPhrases = [
    '不能代用户批准安装、申请额外权限、开启公网或发布插件',
    '预览成功、主机已注册、设备已授权、真实操作已完成是四种不同状态',
    'HarmonyOS 不纳入本期',
    '进程隔离',
    '同进程',
    'expectedRevision',
    '幂等',
    '结果未知',
    '先调用 `status` 查询',
    '不重放',
    '确认框不能替代设备授权/主机审批',
    '离线预览 · 未连接主机',
    'validate <bundleDir>',
    'preview <bundleDir>',
    'fixtures <bundleDir>',
    'remote/manifest.json',
    'remote/overview.json',
    'remote/actions.js',
    '参考',
    '独立适配器',
    'Remote 专属插件',
    'fallback',
    '权限差异',
    '卸载',
    '撤销',
  ]
  for (const phrase of requiredPhrases) {
    assert.ok(skill.includes(phrase), `SKILL.md 应包含：${phrase}`)
  }
  assert.match(skill, /references\/protocol-v1\.md/)
  assert.match(skill, /validateExtensionBundle/)
  assert.match(skill, /createPreviewHtml/)
  assert.match(skill, /不存在自动安装|不自动安装|不自动注册|不能自动写真实 profile/)
  // 速查文件应覆盖协议字段、夹具、工具错误码与预算。
  for (const token of [
    'extensionId', 'protocols', 'entries', 'required', 'optional', 'permissions', 'methods',
    'effect', 'params', 'meta', 'theme', 'state', 'components', 'body', 'actions',
    'expectedRevision', 'status', '正常', 'invalid-fixture', 'unsupported-capability',
    'missing-fixture-view', 'fallback-missing', 'sensitive-token', 'max-depth', 'node-limit',
    'offline', 'preview',
  ]) {
    assert.ok(reference.includes(token), `protocol-v1.md 应包含：${token}`)
  }
  assert.ok(reference.length > 3000)
})
