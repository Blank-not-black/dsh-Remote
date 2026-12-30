'use strict'
// Remote UI v1 客户端（public/remote-extensions.js）与插件页接入的零依赖测试。
// 使用 Node 内置 node:test + 自建最小 DOM mock；不依赖 jsdom，不访问真实主机或网络。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const PUBLIC = path.join(ROOT, 'public')
const remoteSource = fs.readFileSync(path.join(PUBLIC, 'remote-extensions.js'), 'utf8')
const extensionsSource = fs.readFileSync(path.join(PUBLIC, 'extensions.js'), 'utf8')
const cssSource = fs.readFileSync(path.join(PUBLIC, 'remote-extensions.css'), 'utf8')
const indexHtml = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')

const EXT_ID = 'example.monitor:panel'
const tick = () => new Promise(resolve => setImmediate(resolve))
const flush = async (count = 6) => { for (let i = 0; i < count; i++) await tick() }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, timeout = 2000, label = 'condition') {
  const started = Date.now()
  for (;;) {
    let value
    try { value = check() } catch (_) { value = false }
    if (value) return value
    if (Date.now() - started > timeout) throw new Error('waitFor timed out: ' + label)
    await sleep(5)
  }
}
const clone = value => JSON.parse(JSON.stringify(value))
const ok = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body })
const jsonError = (status, code, message) => ({ ok: false, status, body: { ok: false, code, message } })
function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

// ---------------------------------------------------------------------------
// 最小 DOM mock：只实现渲染器/插件页实际使用的接口；写入 innerHTML 会直接失败。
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
    this.createdTags = []
  }
  createElement(tag) { this.createdTags.push(String(tag).toLowerCase()); return new Element(tag, this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(row => row !== fn) }
  dispatch(type, event = {}) { for (const fn of [...(this.listeners[type] || [])]) fn(Object.assign({ type, target: this }, event)) }
  querySelector(selector) { return this.body.querySelector(selector) }
  querySelectorAll(selector) { return this.body.querySelectorAll(selector) }
  setHidden(hidden) { this.hidden = !!hidden; this.visibilityState = hidden ? 'hidden' : 'visible'; this.dispatch('visibilitychange') }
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
  listenerCount(type) { return (this.listeners[type] || []).length }
}
function findAll(root, predicate) {
  const out = []
  const walk = el => { if (!el) return; if (predicate(el)) out.push(el); for (const child of el.children || []) walk(child) }
  walk(root)
  return out
}
const textNodes = (root, text) => findAll(root, el => el.textContent === text)
const buttonByText = (root, text) => findAll(root, el => el.tagName === 'BUTTON' && (el.textContent === text || el.getAttribute('aria-label') === text))[0]
const byClass = (root, cls) => findAll(root, el => el.classList && el.classList.contains(cls))

function makeUrlMock() {
  const urls = { created: [], revoked: [] }
  let seq = 0
  return {
    urls,
    URL: {
      createObjectURL(blob) { const url = 'blob:mock-' + (++seq); urls.created.push({ url, blob }); return url },
      revokeObjectURL(url) { urls.revoked.push(url) },
    },
  }
}
function createRendererEnv(options = {}) {
  const doc = new DocumentMock()
  const win = new WindowMock()
  if (options.graphics) {
    doc.createElementNS = (namespace, tag) => doc.createElement(tag)
    win.matchMedia = query => ({ matches: !options.reduce && query === '(prefers-reduced-motion: no-preference)' })
  }
  const url = options.url || makeUrlMock()
  const fetchCalls = []
  const realFetch = async (input, init) => { fetchCalls.push({ url: String(input), init }); throw new Error('test must not call real fetch: ' + input) }
  const context = vm.createContext({
    window: win, document: doc, fetch: options.fetchImpl || realFetch,
    AbortController, setTimeout, clearTimeout, URL: url.URL, Date, Math, console, queueMicrotask,
  })
  vm.runInContext(remoteSource, context, { filename: 'public/remote-extensions.js' })
  return { context, win, doc, api: win.DshRemoteExtensions, fetchCalls, fetchImpl: options.fetchImpl || realFetch, url }
}

function scriptedTransport(handler) {
  const calls = []
  return {
    calls,
    request(method, path, opts = {}) {
      const record = { method, path, query: opts.query, body: opts.body, raw: !!opts.raw, signal: opts.signal }
      calls.push(record)
      return handler(method, path, opts, calls, record)
    },
  }
}

// ---------------------------------------------------------------------------
// 快照夹具
// ---------------------------------------------------------------------------
function monitorSnapshot() {
  return {
    schema: 'remote-ui', version: 1, extensionId: EXT_ID, pageId: 'page-42', revision: 7,
    meta: { id: 'overview', title: '主机监控', entry: 'plugins' },
    theme: { accent: '$primary' },
    state: {
      remote: {
        cpu: 32, memory: 68, note: null,
        tasks: [
          { id: 't1', title: '修复登录', status: '进行中', urgent: true },
          { id: 't2', title: '发布文档', status: '完成', urgent: false },
        ],
      },
      local: { details: false, name: '', enabled: false, level: 3 },
    },
    components: {
      Metric: {
        props: ['label', 'value'],
        body: { type: 'Card', children: [{ type: 'Stat', label: '{{props.label}}', value: '{{props.value}}%' }] },
      },
    },
    body: {
      type: 'Column', style: { padding: 16, gap: 12 },
      children: [
        { type: 'Grid', columns: { compact: 1, medium: 2, expanded: 2 }, children: [
          { type: 'Metric', props: { label: 'CPU', value: { bind: 'remote.cpu' } } },
          { type: 'Metric', props: { label: '内存', value: { bind: 'remote.memory' } } },
        ] },
        { type: 'Row', children: [
          { type: 'Badge', text: '只读设备', tone: 'warning' },
          { type: 'Icon', name: 'cpu', label: '处理器' },
          { type: 'Text', text: 'CPU {{remote.cpu}}% · 备注 {{remote.note}}' },
          { type: 'Button', text: '显示说明', onClick: { action: 'showDetails' } },
        ] },
        { type: 'Text', visible: { bind: 'local.details' }, text: '占用率来自本次采样。' },
        { type: 'Progress', label: '内存占用', value: { bind: 'remote.memory' } },
        { type: 'Button', text: '刷新', onClick: { action: 'refresh' } },
      ],
    },
    actions: {
      showDetails: { type: 'set', target: 'local.details', value: true },
      refresh: { type: 'call', method: 'sample', params: {} },
    },
  }
}

function liveEnv(handler, options = {}) {
  const env = createRendererEnv({ graphics: options.graphics })
  const transport = options.transport || scriptedTransport(handler)
  const target = env.doc.createElement('div')
  env.doc.body.append(target)
  const configState = { valid: true }
  const config = {
    connection: { server: 'http://host:8787' },
    valid: () => configState.valid,
    url: route => 'http://host:8787' + route,
    headers: { authorization: 'Bearer test-only' },
  }
  const handle = env.api.mount({
    config, target, transport,
    extension: { extensionId: EXT_ID, name: '主机监控', version: '0.1.0', source: 'builtin' },
    context: options.context === undefined ? { workspaceId: 'W1', sessionId: 'S1' } : options.context,
    events: options.events === true,
    actionTimeout: options.actionTimeout || 500,
    renderTimeout: options.renderTimeout || 1000,
    statusTimeout: options.statusTimeout || 500,
    retryBaseDelay: options.retryBaseDelay === undefined ? 15 : options.retryBaseDelay,
    requestIdFactory: options.requestIdFactory,
  })
  return Object.assign(env, { transport, target, config, configState, handle, calls: transport.calls })
}
function createEventChannel() {
  const queue = []
  const waiters = []
  return {
    push(response) { if (waiters.length) waiters.shift().resolve(response); else queue.push(response) },
    take(signal) {
      if (queue.length) return Promise.resolve(queue.shift())
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject }
        waiters.push(waiter)
        if (!signal) return
        const onAbort = () => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          const error = new Error('aborted'); error.name = 'AbortError'; error.code = 'aborted'; reject(error)
        }
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      })
    },
    get waiting() { return waiters.length },
  }
}
const actionButton = (root, name) => findAll(root, el => el.tagName === 'BUTTON' && el.getAttribute('data-re-action') === name)[0]
const fieldByLabel = (root, label) => byClass(root, 're-field').find(el => byClass(el, 're-label')[0]?.textContent === label || el.textContent.startsWith(label))

// ===========================================================================
// 一、纯渲染 / 安全
// ===========================================================================
test('包内跳转按页隔离输入和静态数据，刷新保留当前页，配套皮肤按需读取',async t=>{
  const env=createRendererEnv()
  const target=env.doc.createElement('div')
  env.doc.body.append(target)
  const page=monitorSnapshot()
  page.extensionId='dshui:test'
  const skin={id:'blue',name:'晴港',revision:1,version:3}
  const notes={meta:{id:'notes',title:'随手记'},state:{remote:{label:'子页'},local:{name:'初始'}},
    body:{type:'Column',children:[{type:'Text',text:'{{remote.label}} {{remote.cpu}}'},
      {type:'Input',label:'备注',bind:'local.name'}]}}
  page.meta={id:'main',title:'概览',dshui:{pages:[notes],keys:['cpu'],skin}}
  page.actions={go:{type:'set',target:'local.page',value:'notes'}}
  page.body={type:'Button',text:'去记录',onClick:{action:'go'}}
  const previews=[]
  const transport=scriptedTransport(async (method,path,opts)=>{
    if (path==='/close') return ok({ok:true})
    assert.equal(path,'/render')
    return opts.body.companion ? ok({ok:true,skin}) : ok({ok:true,page:clone(page)})
  })
  const handle=env.api.mount({target,transport,extensionId:page.extensionId,events:false,config:{previewSkin:value=>previews.push(value)}})
  t.after(()=>handle.close())
  await handle.ready
  buttonByText(target,'去记录').click()
  assert.match(target.textContent,/子页 32/)
  assert.equal(handle.getState().remote.tasks,undefined)
  const input=findAll(target,e=>e.tagName==='INPUT')[0]
  input.value='新内容'
  input.dispatch('input')
  buttonByText(target,'概览').click()
  assert.equal(handle.getState().local.name,'')
  buttonByText(target,'随手记').click()
  assert.equal(transport.calls.length,1)
  page.state.remote.cpu=43
  await handle.refresh()
  assert.match(target.textContent,/子页 43/)
  assert.equal(handle.getState().local.name,'新内容')
  assert.equal(previews.length,0)
  byClass(target,'re-companion')[0].click()
  await flush()
  assert.equal(previews.length,1)
  assert.equal(transport.calls.at(-1).body.companion,true)
  assert.equal(transport.calls.at(-1).body.pageId,page.pageId)
})

test('离线预览渲染布局、自定义组件、列表、条件、插值与缺失值，不发任何真实请求', async () => {
  const env = createRendererEnv()
  const snapshot = monitorSnapshot()
  snapshot.body.children.push(
    { type: 'List', items: { bind: 'remote.tasks' }, itemKey: 'id', template: { type: 'Row', children: [
      { type: 'Text', text: '{{item.title}}' },
      { type: 'Badge', text: '{{item.status}}', tone: { bind: 'item.urgent' } },
    ] } },
    { type: 'Empty', title: '暂无任务', text: '全部完成' },
    { type: 'Loading', text: '同步中' },
    { type: 'Progress', label: '未知指标', value: { bind: 'remote.missing' } },
    { type: 'Table', columns: [{ key: 'title', label: '任务' }, { key: 'status', label: '状态', align: 'right' }], rows: { bind: 'remote.tasks' } },
    { type: 'Text', text: '缺失值={{remote.missing}} 空值={{remote.note}}' },
  )
  const target = env.doc.createElement('div')
  env.doc.body.append(target)
  const handle = env.api.renderTo(target, snapshot)
  await handle.ready

  assert.equal(handle.mode, 'preview')
  assert.equal(handle.getState().closed, false)
  assert.equal(handle.getState().revision, 7)
  // 离线标注可见，且没有任何真实 fetch
  const notice = byClass(target, 're-preview-notice')[0]
  assert.ok(notice && notice.hidden === false)
  assert.match(notice.textContent, /离线预览/)
  assert.match(notice.textContent, /未连接主机/)
  assert.equal(env.fetchCalls.length, 0)

  // 标题 / 自定义组件 / 插值 / 条件
  assert.equal(byClass(target, 're-title')[0].textContent, '主机监控')
  assert.ok(textNodes(target, 'CPU').length >= 1)
  assert.ok(textNodes(target, '32%').length >= 1, '自定义组件 props 绑定应渲染 32%')
  assert.ok(textNodes(target, '68%').length >= 1)
  assert.equal(textNodes(target, '占用率来自本次采样。').length, 0, 'visible 绑定为 false 时不渲染')
  const grid = byClass(target, 're-grid')[0]
  assert.ok(grid)
  assert.equal(grid.style.getPropertyValue('--re-grid-compact'), '1')
  assert.equal(grid.style.getPropertyValue('--re-grid-medium'), '2')
  assert.equal(grid.style.getPropertyValue('--re-grid-expanded'), '2')
  assert.equal(byClass(target, 're-col')[0].style.getPropertyValue('padding'), '16px')
  assert.equal(byClass(target, 're-col')[0].style.getPropertyValue('gap'), '12px')
  // style 白名单：合法颜色 token 映射为变量，非法属性被忽略
  assert.ok(env.context)

  // 列表：items 绑定 + item 行上下文 + 稳定 key
  const rows = byClass(target, 're-list-item')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(row => row.getAttribute('data-re-key')), ['t1', 't2'])
  assert.ok(rows[0].textContent.includes('修复登录'))
  assert.ok(rows[0].textContent.includes('进行中'))
  assert.equal(rows[1].getAttribute('role'), 'listitem')
  // 表格
  const table = byClass(target, 're-table')[0]
  assert.ok(table)
  assert.match(table.textContent, /任务.*状态.*修复登录.*进行中/)
  assert.equal(byClass(target, 're-table-empty').length, 0)
  // Empty / Loading
  assert.equal(byClass(target, 're-empty-title')[0].textContent, '暂无任务')
  assert.match(byClass(target, 're-loading')[0].textContent, /同步中/)
  // 缺失值与 null 显示 —，不伪造 0
  assert.ok(textNodes(target, '缺失值=— 空值=—').length === 1, '缺失/null 应显示 —')
  assert.ok(!findAll(target, el => el.textContent === '缺失值=0 空值=0').length)
  // 进度条与 aria
  const progress = byClass(target, 're-progress-track')[0]
  assert.equal(progress.getAttribute('aria-valuenow'), '68')
  // 缺失的进度值显示 — 与不可用文本，不伪造 0
  const missingProgress = byClass(target, 're-progress-track')[1]
  assert.ok(missingProgress.classList.contains('is-missing'))
  assert.equal(missingProgress.getAttribute('aria-valuenow'), undefined)
  assert.equal(missingProgress.getAttribute('aria-valuetext'), '不可用')
  assert.equal(byClass(target, 're-progress-missing')[0].textContent, '—')
  assert.equal(byClass(target, 're-progress-fill').length, 1, '缺失值不渲染进度填充')
  assert.ok(byClass(target, 're-badge-warning')[0])
  assert.equal(byClass(target, 're-icon')[0].getAttribute('aria-label'), '处理器')
  assert.equal(byClass(target, 're-icon')[0].getAttribute('role'), 'img')

  handle.close()
  assert.equal(handle.getState().closed, true)
  assert.equal(target.children.length, 0, '关闭后移除渲染根节点')
  env.api.close()
})

test('折线、正负柱、画布与首屏淡入可离线绘制，减少动态时只显示终态', async t => {
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/dshui/trends/pages/main.json'), 'utf8'))
  for (const reduce of [false, true]) {
    const env = createRendererEnv({ graphics: true, reduce })
    const target = env.doc.createElement('div')
    env.doc.body.append(target)
    const handle = env.api.renderTo(target, { ...monitorSnapshot(), ...clone(example) })
    t.after(() => handle.close())
    await handle.ready
    for (const cap of ['draw.canvas', 'data.chart', 'motion.basic']) assert.ok(env.api.CAPABILITIES.includes(cap))
    assert.equal(target.querySelectorAll('svg').length, 3)
    assert.equal(target.querySelector('polyline').getAttribute('points').split(' ').length, 7)
    const bars = byClass(target, 're-chart')[1]
    const y0 = Number(bars.querySelector('line').getAttribute('y1'))
    const rects = bars.querySelectorAll('rect')
    assert.equal(rects.length, 7)
    assert.equal(Number(rects[0].getAttribute('y')), y0)
    assert.ok(Number(rects[1].getAttribute('y')) < y0)
    assert.ok(rects.every(rect => Number(rect.getAttribute('height')) >= 0))
    const canvas = () => target.querySelector('.re-canvas')
    assert.equal(canvas().querySelector('line').getAttribute('x1'), '120')
    assert.equal(byClass(target, 're-fade-in').length, reduce ? 0 : 1)
    const slider = target.querySelector('input')
    slider.value = '70'
    slider.dispatch('change')
    assert.equal(canvas().querySelector('line').getAttribute('x1'), '70')
    assert.equal(byClass(target, 're-fade-in').length, 0)
    assert.equal(env.fetchCalls.length, 0)
  }
})

test('图形绑定只读数值，拒绝外链、未知指令和超额绘制，保留局部 fallback', async t => {
  const env = createRendererEnv({ graphics: true })
  const target = env.doc.createElement('div')
  env.doc.body.append(target)
  const snapshot = monitorSnapshot()
  const fallback = { type: 'Text', text: '替代内容' }
  const canvas = { type: 'Canvas', width: 80, height: 40, fallback }
  const line = { type: 'LineChart', values: [1], fallback }
  snapshot.state.remote.unsafe = [{ type: 'circle', x: 12, y: 12, radius: 4, fill: 'url(https://invalid.example)' }]
  snapshot.body.children = [
    { ...canvas, draw: { bind: 'remote.unsafe' } },
    { ...canvas, draw: [{ type: 'image', src: 'https://invalid.example' }] },
    { ...line, values: Array(65).fill(0) },
    { ...line, values: [1, '2'] },
    { ...line, values: [1e10] },
    { ...line, values: [0, 0], labels: ['<script>bad</script>', '安全'] },
    { type: 'Text', text: '正常正文' },
  ]
  const handle = env.api.renderTo(target, snapshot)
  t.after(() => handle.close())
  await handle.ready
  assert.equal(textNodes(target, '替代内容').length, 5)
  assert.equal(target.querySelectorAll('svg').length, 1)
  assert.equal(target.querySelector('script'), null)
  assert.equal(target.querySelector('image'), null)
  assert.doesNotMatch(target.querySelector('polyline').getAttribute('points'), /Infinity|NaN/)
  assert.equal(env.fetchCalls.length, 0)
  for (const [size, count] of [[1, 8], [64, 4]]) {
    const el = env.doc.createElement('div')
    snapshot.body.children = Array.from({ length: 10 }, () => ({ ...line, values: Array(size).fill(5) }))
    const view = env.api.renderTo(el, snapshot)
    t.after(() => view.close())
    await view.ready
    assert.equal(el.querySelectorAll('svg').length, count)
    assert.equal(textNodes(el, '替代内容').length, 10 - count)
  }
})

test('热更新保留中文组合输入、选区和嵌套滚动，刷新图表并保留数据展开状态', async t => {
  const snapshot = monitorSnapshot()
  snapshot.state.remote.samples = [5, 9, 2]
  snapshot.body = { type: 'Scroll', children: [
    { type: 'LineChart', values: { bind: 'remote.samples' }, label: '记录' },
    { type: 'TextArea', label: '草稿', bind: 'local.name' },
  ] }
  const channel = createEventChannel()
  const h = liveEnv((method, route, opts) => {
    if (route === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
    if (route === '/events') return channel.take(opts.signal)
    throw new Error(route)
  }, { graphics: true, events: true })
  t.after(() => h.handle.close())
  await h.handle.ready
  const field = () => h.target.querySelector('textarea')
  const scroll = () => h.target.querySelector('.re-scroll')
  const point = () => h.target.querySelector('polyline').getAttribute('points')
  const before = point()
  const old = field()
  old.focus()
  old.dispatch('compositionstart')
  old.value = 'zhong'
  old.dispatch('input')
  scroll().scrollTop = 148
  scroll().scrollLeft = 9
  h.target.querySelector('details').open = true
  channel.push(ok({ ok: true, extensionId: EXT_ID, pageId: 'page-42', revision: 8, events: [
    { type: 'state.patch', extensionId: EXT_ID, pageId: 'page-42', baseRevision: 7, revision: 8, changes: { samples: [2, 8, 5] } },
  ] }))
  await waitFor(() => h.handle.getState().revision === 8)
  assert.equal(field(), old)
  old.value = '中'
  old.setSelectionRange(1, 1)
  old.scrollTop = 12
  old.dispatch('compositionend')
  assert.notEqual(point(), before)
  assert.equal(field().value, '中')
  assert.equal(h.doc.activeElement, field())
  assert.equal(field().selectionStart, 1)
  assert.equal(field().scrollTop, 12)
  assert.equal(scroll().scrollTop, 148)
  assert.equal(scroll().scrollLeft, 9)
  assert.equal(h.target.querySelector('details').open, true)
  assert.equal(h.calls.some(call => call.path === '/action'), false)
  snapshot.revision = 9
  snapshot.state.remote.samples = [1, 2, 3]
  await h.handle.refresh()
  assert.equal(field().value, '中')
  assert.equal(scroll().scrollTop, 148)
  assert.equal(h.target.querySelector('details').open, true)
  snapshot.pageId = 'new-page'
  snapshot.revision = 1
  await h.handle.refresh()
  assert.equal(field().value, '')
  assert.equal(scroll().scrollTop || 0, 0)
  assert.equal(!!h.target.querySelector('details').open, false)
})

test('未知组件 / Canvas / 缺能力走 fallback 或局部占位，保留宿主退出按钮', async () => {
  const env = createRendererEnv()
  const snapshot = monitorSnapshot()
  snapshot.body.children = [
    { type: 'BrandNewWidget', children: [{ type: 'Text', text: '不会渲染' }] },
    { type: 'BrandNewWidget', fallback: { type: 'Text', text: '降级说明' } },
    { type: 'Canvas', accessibilityLabel: '主机在线', draw: [{ type: 'circle' }] },
    { type: 'Canvas', fallback: { type: 'Text', text: '画布替代文字' } },
    { type: 'FancyChart', requires: ['draw.canvas', 'motion.basic'], fallback: { type: 'Text', text: '图表不可用' } },
    { type: 'Text', text: '仍可阅读的正文' },
  ]
  const target = env.doc.createElement('div'); env.doc.body.append(target)
  const handle = env.api.renderTo(target, snapshot)
  await handle.ready
  assert.equal(textNodes(target, '不会渲染').length, 0)
  assert.ok(textNodes(target, '降级说明').length === 1)
  assert.ok(textNodes(target, '主机在线').length === 1, 'Canvas 无 fallback 时显示 accessibilityLabel 等价文字')
  assert.ok(textNodes(target, '画布替代文字').length === 1)
  assert.ok(textNodes(target, '图表不可用').length === 1)
  assert.ok(textNodes(target, '仍可阅读的正文').length === 1)
  assert.equal(byClass(target, 're-canvas').length, 0)
  assert.ok(byClass(target, 're-placeholder').length >= 1)
  // 宿主工具栏刷新/退出区域仍存在，不受未知组件影响
  assert.ok(buttonByText(target, '刷新'))
  assert.equal(handle.getState().phase, 'ready')
  // 缺少绘图接口的客户端不声明画布与动画。
  assert.ok(!env.api.CAPABILITIES.includes('draw.canvas'))
  assert.ok(!env.api.CAPABILITIES.includes('motion.basic'))
  assert.ok(env.api.CAPABILITIES.includes('layout.basic'))
  assert.ok(env.api.CAPABILITIES.includes('display.stat'))
  assert.ok(env.api.CAPABILITIES.includes('action.call'))
  handle.close()
})

test('组件循环、保留名覆盖、超深与超长内容被安全限制或截断', async () => {
  const env = createRendererEnv()
  const snapshot = monitorSnapshot()
  snapshot.components.Text = { body: { type: 'Text', text: 'HACK-OVERRIDE' } }
  snapshot.components.Button = { body: { type: 'Text', text: 'HACK-OVERRIDE' } }
  snapshot.components.__proto__ = { body: { type: 'Text', text: 'HACK-PROTO' } }
  snapshot.components.LoopA = { body: { type: 'Text', text: 'A' } }
  snapshot.components.LoopB = { body: { type: 'LoopA' } }
  snapshot.components.LoopA = { body: { type: 'Column', children: [{ type: 'Text', text: 'A' }, { type: 'LoopB' }] } }
  snapshot.components.SelfLoop = { body: { type: 'SelfLoop' } }
  let deep = { type: 'Text', text: '最深文本' }
  for (let i = 0; i < 30; i++) deep = { type: 'Column', children: [deep] }
  const longText = '长'.repeat(6000)
  snapshot.body = { type: 'Column', children: [
    { type: 'Text', text: '正常文本' },
    { type: 'LoopA' },
    { type: 'SelfLoop' },
    deep,
    { type: 'Text', text: longText },
  ] }
  const target = env.doc.createElement('div'); env.doc.body.append(target)
  const handle = env.api.renderTo(target, snapshot)
  await handle.ready
  assert.ok(textNodes(target, '正常文本').length === 1, '保留名不能覆盖内置 Text')
  assert.equal(textNodes(target, 'HACK-OVERRIDE').length, 0)
  assert.ok(!target.textContent.includes('HACK-PROTO'))
  assert.ok(target.textContent.includes('A'), '非循环部分仍渲染')
  assert.ok(byClass(target, 're-placeholder').some(el => /循环/.test(el.textContent)), '组件循环显示局部占位')
  assert.ok(byClass(target, 're-placeholder').some(el => el.getAttribute('data-re-placeholder') === 'depth'), '超深层级显示局部占位')
  const texts = findAll(target, el => el.tagName === 'P').map(el => el.textContent)
  const truncated = texts.find(text => text.startsWith('长长长'))
  assert.ok(truncated, '超长文本仍渲染截断后的部分')
  assert.ok(truncated.length <= env.api.LIMITS.text + 1)
  assert.ok(truncated.endsWith('…'))
  // 页面超出总节点数时截断并提示，但工具栏仍在
  const many = monitorSnapshot()
  many.body = { type: 'Column', children: Array.from({ length: 700 }, (_, i) => ({ type: 'Text', text: '行' + i })) }
  const target2 = env.doc.createElement('div'); env.doc.body.append(target2)
  const handle2 = env.api.renderTo(target2, many); await handle2.ready
  assert.ok(byClass(target2, 're-limit-note').length === 1)
  assert.ok(buttonByText(target2, '刷新'), '达到节点上限后宿主工具栏仍可用')
  assert.ok(byClass(target2, 're-text').length <= env.api.LIMITS.nodes)
  handle.close(); handle2.close()
})

test('文本转义、恶意 HTML/脚本不执行，危险样式与外部图片/链接被拒绝，原型污染不生效', async () => {
  const env = createRendererEnv()
  const snapshot = monitorSnapshot()
  const payload = '<img src=x onerror="globalThis.__pwn=1"><script>globalThis.__pwn=2</script>'
  snapshot.components.Proto = { props: ['label'], body: { type: 'Text', text: '{{props.label}}' } }
  snapshot.body = { type: 'Column', children: [
    { type: 'Text', text: payload },
    { type: 'Text', text: '{{remote.__proto__.polluted}}|{{remote.constructor.prototype.polluted}}|{{props.__proto__.polluted}}' },
    { type: 'Text', html: '<b>raw-html-field</b>', innerHTML: '<b>raw-html-field</b>', text: '只有 text 字段' },
    { type: 'Text', text: '危险样式', style: {
      color: 'red', background: 'url(https://evil.example/x.png)', backgroundImage: 'url(https://evil.example/x.png)',
      fontFamily: 'url(https://evil.example/font.woff)', position: 'fixed', zIndex: 99999, display: 'block',
      padding: '16px; background:url(x)', border: '1px solid $divider', borderRadius: 12, opacity: 2,
      content: 'expression(alert(1))', color2: 'expression(alert(1))', textAlign: 'center',
    } },
    { type: 'Image', resource: 'logo', src: 'https://evil.example/tracker.png', url: 'https://evil.example/tracker.png', alt: '主机图标' },
    { type: 'Image', alt: '没有资源' },
    { type: 'Link', href: 'javascript:globalThis.__pwn=3', text: '点击我' },
    { type: 'Button', text: '内联脚本', onClick: 'javascript:globalThis.__pwn=4' },
    { type: 'Proto', props: { label: '{{remote.cpu}}' } },
  ] }
  const target = env.doc.createElement('div'); env.doc.body.append(target)
  // 用 JSON.parse 构造含 __proto__ 的自有属性快照
  snapshot.state.remote = JSON.parse('{"cpu":32,"__proto__":{"polluted":"YES"},"constructor":{"prototype":{"polluted":"YES"}}}')
  const handle = env.api.renderTo(target, snapshot)
  await handle.ready
  // 文本仍是字面量，没有生成 img/script 标签
  assert.ok(textNodes(target, payload).length === 1)
  assert.equal(findAll(target, el => el.tagName === 'SCRIPT').length, 0)
  assert.equal(findAll(target, el => el.tagName === 'IMG' && el.getAttribute('src') && String(el.src || '').startsWith('http')).length, 0)
  assert.equal(findAll(target, el => el.tagName === 'A').length, 0)
  assert.equal(findAll(target, el => el.tagName === 'B').length, 0)
  // 原型污染：宿主全局与 vm 上下文均未被污染；危险路径解析为缺失
  assert.equal(env.context.__pwn, undefined)
  assert.equal(vm.runInContext('Object.prototype.polluted', env.context), undefined)
  assert.ok(textNodes(target, '—|—|—').length === 1, '危险路径不解析原型链')
  // 只有 text 字段显示，html/innerHTML 字段被忽略
  assert.ok(textNodes(target, '只有 text 字段').length === 1)
  // 样式白名单
  const danger = textNodes(target, '危险样式')[0]
  assert.equal(danger.style.getPropertyValue('color'), 'red')
  assert.equal(danger.style.getPropertyValue('padding'), '') // '16px; background:url(x)' 不是纯长度
  assert.equal(danger.style.getPropertyValue('background'), '')
  assert.equal(danger.style.getPropertyValue('background-image'), '')
  assert.equal(danger.style.getPropertyValue('font-family'), '')
  assert.equal(danger.style.getPropertyValue('position'), '')
  assert.equal(danger.style.getPropertyValue('z-index'), '')
  assert.equal(danger.style.getPropertyValue('display'), '')
  assert.equal(danger.style.getPropertyValue('content'), '')
  assert.equal(danger.style.getPropertyValue('color2'), '')
  assert.equal(danger.style.getPropertyValue('border'), '1px solid var(--re-divider)')
  assert.equal(danger.style.getPropertyValue('border-radius'), '12px')
  assert.equal(danger.style.getPropertyValue('opacity'), '1')
  assert.equal(danger.style.getPropertyValue('text-align'), 'center')
  // 图片：不接受 src/url 外部地址，只允许受控 resource
  const images = findAll(target, el => el.tagName === 'IMG')
  assert.ok(images.length >= 1)
  for (const img of images) assert.ok(!String(img.src || '').startsWith('http'), '外部图片地址不得赋给 img.src')
  assert.equal(env.url.urls.created.length, 0, '离线预览未注入 transport 时不加载资源')
  // Link 未知组件 => 占位；内联脚本 onClick 不映射为方法
  assert.ok(byClass(target, 're-placeholder').some(el => /Link/.test(el.textContent)))
  const inline = buttonByText(target, '内联脚本')
  assert.ok(inline)
  inline.click(); await flush()
  assert.equal(env.context.__pwn, undefined)
  assert.match(byClass(target, 're-action-status')[0].textContent, /操作不可用/)
  assert.equal(byClass(target, 're-action-status')[0].textContent.includes('javascript:'), true, '仅作为文本展示未知动作，不执行')
  // 自定义组件只接收声明的 props
  assert.ok(byClass(target, 're-fragment').some(el => el.textContent === '32'))
  // 静态检查：源码不使用 innerHTML / eval / new Function
  assert.doesNotMatch(remoteSource, /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write\s*\(/)
  assert.doesNotMatch(remoteSource, /\beval\s*\(|new\s+Function\s*\(/)
  assert.doesNotMatch(cssSource, /@import|expression\s*\(|url\s*\(/i)
  handle.close()
})

test('renderTo 支持 fixture 包装与注入 transport：按钮仅生成模拟回执且全局 fetch 永不被调用', async () => {
  const env = createRendererEnv()
  const snapshot = monitorSnapshot()
  const target = env.doc.createElement('div'); env.doc.body.append(target)
  const handle = env.api.renderTo(target, { ok: true, page: snapshot })
  await handle.ready
  assert.equal(env.fetchCalls.length, 0)
  const refresh = findAll(target, el => el.tagName === 'BUTTON' && el.getAttribute('data-re-action') === 'refresh')[0]
  assert.ok(refresh)
  refresh.click()
  await waitFor(() => /操作已完成/.test(byClass(target, 're-action-status')[0].textContent), 1000, 'simulated receipt status')
  const state = handle.getState()
  assert.equal(env.fetchCalls.length, 0, '离线预览不得调用真实 fetch')
  assert.equal(state.remote.cpu, 32, '模拟回执不修改主机数据')
  assert.equal(state.revision, 7, '模拟回执不推进已渲染修订')
  assert.equal(state.lastReceipt.status, 'completed')
  assert.equal(state.lastReceipt.result.simulated, true)
  assert.match(byClass(target, 're-action-status')[0].textContent, /操作已完成|模拟/)
  assert.ok(byClass(target, 're-preview-notice')[0].textContent.includes('未连接主机'))
  // 本地 set 在离线预览照常工作且不调用 transport
  buttonByText(target, '显示说明').click(); await flush()
  assert.ok(textNodes(target, '占用率来自本次采样。').length === 1)
  assert.equal(env.fetchCalls.length, 0)

  // 注入 transport 的离线挂载：动作/资源只走注入的 transport，仍不触碰全局 fetch
  const calls = []
  const injected = { calls, request(method, path, opts) { calls.push({ method, path, opts }); if (path === '/action') return Promise.resolve(ok({ ok: true, requestId: opts.body.requestId, extensionId: EXT_ID, pageId: 'page-42', status: 'completed', revision: 7, result: { message: '模拟完成-injected' } })); return Promise.resolve(ok({ ok: true, found: false, status: 'unknown' })) } }
  const target2 = env.doc.createElement('div'); env.doc.body.append(target2)
  const handle2 = env.api.renderTo(target2, snapshot, { transport: injected })
  await handle2.ready
  findAll(target2, el => el.tagName === 'BUTTON' && el.getAttribute('data-re-action') === 'refresh')[0].click()
  await waitFor(() => /模拟完成-injected/.test(byClass(target2, 're-action-status')[0].textContent), 1000, 'injected receipt')
  assert.ok(calls.some(call => call.path === '/action' && call.opts.body.method === 'sample'))
  assert.equal(env.fetchCalls.length, 0)
  assert.ok(byClass(target2, 're-preview-notice')[0].textContent.includes('离线预览'))
  // 也支持把 fixture/transport 放在第二个参数的对象形式
  const target3 = env.doc.createElement('div'); env.doc.body.append(target3)
  const handle3 = env.api.renderTo(target3, { fixture: snapshot, transport: { request() { return Promise.reject(new Error('unused')) } } })
  await handle3.ready
  assert.ok(byClass(target3, 're-preview-notice')[0].textContent.includes('未连接主机'))
  assert.ok(textNodes(target3, '32%').length >= 1)
  handle.close(); handle2.close(); handle3.close()
})

test('无效快照在预览中显示可见错误面板而不崩溃', async () => {
  const env = createRendererEnv()
  const target = env.doc.createElement('div'); env.doc.body.append(target)
  const handle = env.api.renderTo(target, { schema: 'remote-ui', version: 1, extensionId: EXT_ID })
  await handle.ready
  assert.equal(handle.getState().phase, 'error')
  assert.ok(byClass(target, 're-fatal')[0])
  assert.match(byClass(target, 're-fatal')[0].textContent, /离线预览数据无效|页面实例标识无效|修订号/)
  const validation = env.api.validateUi({ ok: true, page: { schema: 'other' } })
  assert.equal(validation.ok, false)
  assert.ok(validation.errors.length >= 1)
  handle.close()
})

// ===========================================================================
// 二、本地状态、输入绑定与动作映射
// ===========================================================================
test('本地 set 不发起请求；Input/Switch/Select 只写 local，自定义 props 随之刷新，未知或越界动作不执行', async () => {
  const snapshot = monitorSnapshot()
  snapshot.components.NameTag = { props: ['name'], body: { type: 'Text', text: '你好 {{props.name}}' } }
  snapshot.state.local = { details: false, name: '', enabled: false, level: 3 }
  snapshot.actions = {
    showDetails: { type: 'set', target: 'local.details', value: true },
    setNested: { type: 'set', target: 'local.form.note', value: '嵌套已写入' },
    hackRemote: { type: 'set', target: 'remote.cpu', value: 999 },
    hackProps: { type: 'set', target: 'props.name', value: '被篡改' },
    hackDevice: { type: 'set', target: 'device.theme', value: 'hacked' },
  }
  snapshot.body = { type: 'Column', children: [
    { type: 'Text', visible: { bind: 'local.details' }, text: '占用率来自本次采样。' },
    { type: 'Button', text: '显示说明', onClick: { action: 'showDetails' } },
    { type: 'Button', text: '写嵌套', onClick: { action: 'setNested' } },
    { type: 'Input', label: '名称', bind: 'local.name' },
    { type: 'Input', label: '远程只读', value: { bind: 'remote.cpu' } },
    { type: 'Text', text: '输入：{{local.name}}' },
    { type: 'NameTag', props: { name: { bind: 'local.name' } } },
    { type: 'Switch', label: '启用通知', bind: 'local.enabled' },
    { type: 'Select', label: '级别', bind: 'local.level', options: [{ label: '低', value: 1 }, { label: '中', value: 2 }, { label: '高', value: 3 }] },
    { type: 'Text', text: '开关={{local.enabled}} 级别={{local.level}}' },
    { type: 'Button', text: '写远程', onClick: { action: 'hackRemote' } },
    { type: 'Button', text: '写属性', onClick: { action: 'hackProps' } },
    { type: 'Button', text: '写设备', onClick: { action: 'hackDevice' } },
    { type: 'Button', text: '未知动作', onClick: { action: 'notDeclared' } },
    { type: 'Button', text: '直接给方法', onClick: { method: 'evilMethod' } },
    { type: 'Button', text: '未绑定' },
    { type: 'Text', text: '嵌套：{{local.form.note}}' },
    { type: 'Text', text: '远程：{{remote.cpu}}' },
  ] }
  const h = liveEnv((method, path) => {
    if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
    return Promise.reject(new Error('unexpected transport path ' + path))
  }, { events: false })
  await h.handle.ready
  assert.equal(h.calls.length, 1)
  assert.equal(h.handle.getState().status, null)

  // 1) set -> 只改 local，不触发任何请求
  buttonByText(h.target, '显示说明').click(); await flush()
  let state = h.handle.getState()
  assert.equal(state.local.details, true)
  assert.ok(textNodes(h.target, '占用率来自本次采样。').length === 1)
  assert.equal(h.calls.length, 1, '本地 set 不应发送任何请求')

  // 2) 嵌套 set
  buttonByText(h.target, '写嵌套').click(); await flush()
  assert.equal(h.handle.getState().local.form.note, '嵌套已写入')
  assert.ok(textNodes(h.target, '嵌套：嵌套已写入').length === 1)

  // 3) Input：只有 local 变化，文本、自定义组件 props 和焦点都跟随
  let input = findAll(fieldByLabel(h.target, '名称'), el => el.tagName === 'INPUT')[0]
  assert.ok(input)
  input.focus()
  input.value = '小明'
  input.dispatch('input'); await flush()
  state = h.handle.getState()
  assert.equal(state.local.name, '小明')
  assert.equal(state.remote.cpu, 32)
  assert.equal(h.calls.length, 1, '输入绑定不得发送请求')
  assert.ok(textNodes(h.target, '输入：小明').length === 1)
  assert.ok(textNodes(h.target, '你好 小明').length >= 1, '自定义组件 props 绑定 local 后应刷新')
  assert.equal(byClass(h.target, 're-fragment').find(el => el.getAttribute('data-re-component') === 'NameTag').textContent, '你好 小明')
  const nextInput = findAll(fieldByLabel(h.target, '名称'), el => el.tagName === 'INPUT')[0]
  assert.notEqual(nextInput, input, '重建后输入框是新节点')
  assert.equal(nextInput.value, '小明')
  assert.equal(h.doc.activeElement, nextInput, '重建后焦点应回到同一输入框')
  // 绑定到 remote 的输入为只读：展示主机值，禁止写入 remote/local
  const remoteInput = findAll(fieldByLabel(h.target, '远程只读'), el => el.tagName === 'INPUT')[0]
  assert.ok(remoteInput)
  assert.equal(remoteInput.value, '32')
  assert.equal(remoteInput.disabled, true)
  assert.equal(remoteInput.readOnly, true)
  remoteInput.checked = false
  remoteInput.value = '999'
  remoteInput.dispatch('input'); remoteInput.dispatch('change'); await flush()
  assert.equal(h.handle.getState().remote.cpu, 32, '输入不得写入 remote')
  assert.equal(h.handle.getState().local.cpu, undefined, '输入不得把 remote 绑定转存到 local')
  assert.equal(h.calls.length, 1)

  // 4) Switch / Select 只写 local
  const toggle = byClass(h.target, 're-switch-input')[0]
  toggle.checked = true; toggle.dispatch('change'); await flush()
  assert.equal(h.handle.getState().local.enabled, true)
  assert.ok(textNodes(h.target, '开关=true 级别=3').length === 1)
  const select = findAll(fieldByLabel(h.target, '级别'), el => el.tagName === 'SELECT')[0]
  select.value = '1'; select.dispatch('change'); await flush()
  assert.equal(h.handle.getState().local.level, 2, 'Select 应保留选项原始数字类型')
  assert.ok(textNodes(h.target, '开关=true 级别=2').length === 1)
  assert.equal(h.calls.length, 1)

  // 5) 越界 set 目标被拒绝，不修改 remote/props/device
  for (const [label, pattern] of [['写远程', /只能修改页面本地状态|拒绝/], ['写属性', /只能修改页面本地状态|拒绝/], ['写设备', /只能修改页面本地状态|拒绝/]]) {
    buttonByText(h.target, label).click(); await flush()
    assert.match(byClass(h.target, 're-action-status')[0].textContent, pattern)
    assert.equal(h.handle.getState().remote.cpu, 32)
  }
  assert.equal(h.handle.getState().local.name, '小明')
  assert.equal(h.calls.length, 1)

  // 6) 未声明 action / 节点直接写 method / 未绑定按钮都不执行
  buttonByText(h.target, '未知动作').click(); await flush()
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /操作不可用|未在页面声明/)
  buttonByText(h.target, '直接给方法').click(); await flush()
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /操作不可用|未在页面声明/)
  assert.equal(h.calls.filter(call => call.path === '/action').length, 0)
  assert.equal(h.calls.length, 1, '未知/绕过动作不得产生任何请求')
  assert.equal(buttonByText(h.target, '未绑定').disabled, true)
  assert.ok(textNodes(h.target, '远程：32').length === 1)
  h.handle.close()
})

test('输入 onInput 通过已声明动作 call 发送绑定参数；处理中不叠加，完成后恢复', async () => {
  const snapshot = monitorSnapshot()
  snapshot.state.local = { query: '' }
  snapshot.actions = { search: { type: 'call', method: 'search', params: { query: { bind: 'local.query' } } } }
  snapshot.body = { type: 'Column', children: [
    { type: 'Input', label: '搜索', bind: 'local.query', onInput: { action: 'search' } },
    { type: 'Text', text: '关键词：{{local.query}}' },
  ] }
  const pending = []
  const h = liveEnv((method, path, opts) => {
    if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
    if (path === '/action') { const d = deferred(); pending.push({ d, body: opts.body }); return d.promise }
    return Promise.reject(new Error('unexpected ' + path))
  }, { events: false, actionTimeout: 2000 })
  await h.handle.ready
  let input = findAll(fieldByLabel(h.target, '搜索'), el => el.tagName === 'INPUT')[0]
  input.focus(); input.value = 'abc'; input.dispatch('input'); await flush()
  assert.equal(h.handle.getState().local.query, 'abc')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].body.method, 'search')
  assert.deepEqual(clone(pending[0].body.params), { query: 'abc' })
  assert.equal(pending[0].body.expectedRevision, 7)
  const firstId = pending[0].body.requestId
  assert.match(firstId, /^req-/)
  // 进行中继续输入：本地输入保留，但不叠加新的 call
  input = findAll(fieldByLabel(h.target, '搜索'), el => el.tagName === 'INPUT')[0]
  input.focus(); input.value = 'abcd'; input.dispatch('input'); await flush()
  assert.equal(h.handle.getState().local.query, 'abcd')
  assert.ok(textNodes(h.target, '关键词：abcd').length === 1)
  assert.equal(pending.length, 1, '同一动作进行中不得叠加请求')
  assert.equal(h.handle.getState().actionStates.search.status, 'pending')
  // 完成后允许下一次输入发送新请求
  pending[0].d.resolve(ok({ ok: true, requestId: firstId, extensionId: EXT_ID, pageId: 'page-42', status: 'completed', revision: 7 }))
  await flush()
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /操作已完成/)
  input = findAll(fieldByLabel(h.target, '搜索'), el => el.tagName === 'INPUT')[0]
  input.focus(); input.value = 'abcde'; input.dispatch('input'); await flush()
  assert.equal(pending.length, 2)
  assert.notEqual(pending[1].body.requestId, firstId)
  assert.deepEqual(clone(pending[1].body.params), { query: 'abcde' })
  pending[1].d.resolve(ok({ ok: true, requestId: pending[1].body.requestId, extensionId: EXT_ID, pageId: 'page-42', status: 'completed', revision: 7 }))
  await flush()
  h.handle.close()
})

// ===========================================================================
// 三、call 请求、回执与补丁时序
// ===========================================================================
test('call 发送正确的 requestId/method/params/expectedRevision，进行中禁用防重；回执先到不推进已渲染修订', async () => {
  const snapshot = monitorSnapshot()
  const actionDeferred = deferred()
  const h = liveEnv((method, path, opts) => {
    if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
    if (path === '/action') return actionDeferred.promise
    return Promise.reject(new Error('unexpected ' + path))
  }, { events: false, actionTimeout: 2000 })
  await h.handle.ready
  const button = actionButton(h.target, 'refresh')
  assert.ok(button)
  button.click(); await flush(2)
  const actionCalls = h.calls.filter(call => call.path === '/action')
  assert.equal(actionCalls.length, 1)
  const payload = actionCalls[0].body
  assert.equal(payload.extensionId, EXT_ID)
  assert.equal(payload.pageId, 'page-42')
  assert.equal(payload.expectedRevision, 7)
  assert.equal(payload.method, 'sample')
  assert.deepEqual(clone(payload.params), {})
  assert.match(payload.requestId, /^req-[A-Za-z0-9._:-]{1,120}$/)
  assert.deepEqual(Object.keys(payload).sort(), ['expectedRevision', 'extensionId', 'method', 'pageId', 'params', 'requestId'])
  assert.equal(actionButton(h.target, 'refresh').disabled, true, '请求进行中按钮禁用')
  assert.equal(actionButton(h.target, 'refresh').getAttribute('aria-busy'), 'true')
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /正在执行/)
  // 即使直接派发 click 事件，进行中的动作也去重
  actionButton(h.target, 'refresh').dispatch('click'); await flush()
  assert.equal(h.calls.filter(call => call.path === '/action').length, 1, '防重复提交')

  // 回执先到：只表示主机最新修订，不得单凭回执推进已渲染数据
  actionDeferred.resolve(ok({ ok: true, requestId: payload.requestId, extensionId: EXT_ID, pageId: 'page-42', status: 'completed', revision: 8, result: { message: '采样完成' } }))
  await waitFor(() => /操作已完成/.test(byClass(h.target, 're-action-status')[0].textContent), 1000, 'receipt status')
  let state = h.handle.getState()
  assert.equal(state.revision, 7, '回执不得推进已渲染修订')
  assert.equal(state.remote.cpu, 32)
  assert.ok(textNodes(h.target, '32%').length >= 1, '数据仍显示旧的 32%')
  assert.equal(actionButton(h.target, 'refresh').disabled, false, '完成后恢复按钮')
  assert.equal(state.lastReceipt.status, 'completed')
  assert.equal(state.lastReceipt.result.message, '采样完成')
  assert.equal(h.calls.filter(call => call.path === '/action').length, 1)
  assert.ok(h.calls.filter(call => call.path === '/status').length === 0, '成功回执无需轮询状态')
  h.handle.close()
})

test('补丁先于回执到达：数据按修订 8 更新；回执随后到达不重复推进或重复应用', async () => {
  const snapshot = monitorSnapshot()
  const channel = createEventChannel()
  const actionDeferred = deferred()
  const transport = scriptedTransport((method, path, opts) => {
    if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
    if (path === '/events') return channel.take()
    if (path === '/action') return actionDeferred.promise
    return Promise.reject(new Error('unexpected ' + path))
  })
  const h = liveEnv(null, { transport, events: true, actionTimeout: 2000 })
  await h.handle.ready
  await waitFor(() => h.calls.some(call => call.path === '/events'), 1000, 'first events request')
  const firstEvents = h.calls.find(call => call.path === '/events')
  assert.deepEqual(clone(firstEvents.query), { extensionId: EXT_ID, pageId: 'page-42', sinceRevision: 7, wait: 15000 })
  actionButton(h.target, 'refresh').click(); await flush(2)
  const actionCall = h.calls.find(call => call.path === '/action')
  assert.ok(actionCall)
  assert.equal(h.handle.getState().remote.cpu, 32)
  // 补丁 7 -> 8 先到
  channel.push(ok({ ok: true, extensionId: EXT_ID, pageId: 'page-42', revision: 8, events: [{ type: 'state.patch', extensionId: EXT_ID, pageId: 'page-42', baseRevision: 7, revision: 8, changes: { cpu: 43, memory: 72 } }] }))
  await waitFor(() => h.handle.getState().remote.cpu === 43, 1000, 'patch applied')
  let state = h.handle.getState()
  assert.equal(state.revision, 8)
  assert.equal(state.remote.memory, 72)
  assert.ok(textNodes(h.target, '43%').length >= 1)
  assert.ok(textNodes(h.target, '72%').length >= 1)
  assert.ok(textNodes(h.target, '43%').length >= 1, '自定义组件 props 应随补丁刷新')
  assert.equal(actionButton(h.target, 'refresh').disabled, true, '回执未到前仍视为进行中')
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /正在执行/)
  // 回执到达（revision 8）
  actionDeferred.resolve(ok({ ok: true, requestId: actionCall.body.requestId, extensionId: EXT_ID, pageId: 'page-42', status: 'completed', revision: 8, result: { message: '已采样' } }))
  await waitFor(() => /操作已完成/.test(byClass(h.target, 're-action-status')[0].textContent), 1000, 'receipt after patch')
  state = h.handle.getState()
  assert.equal(state.revision, 8)
  assert.equal(state.remote.cpu, 43)
  assert.equal(state.remote.memory, 72)
  assert.equal(actionButton(h.target, 'refresh').disabled, false)
  assert.equal(h.calls.filter(call => call.path === '/action').length, 1, '不得重放写操作')
  await waitFor(() => h.calls.filter(call => call.path === '/events').length >= 2, 1000, 'next events request')
  const nextEvents = h.calls.filter(call => call.path === '/events')[1]
  assert.equal(nextEvents.query.sinceRevision, 8, '下一次长轮询带上已渲染修订 8')
  // 长轮询超时是正常继续：不重取快照、不改变修订
  channel.push(ok({ ok: true, extensionId: EXT_ID, pageId: 'page-42', revision: 8, events: [], timeout: true }))
  await waitFor(() => h.calls.filter(call => call.path === '/events').length >= 3, 1000, 'events after timeout')
  assert.equal(h.calls.filter(call => call.path === '/events')[2].query.sinceRevision, 8)
  assert.equal(h.calls.filter(call => call.path === '/render').length, 1, '长轮询超时不得触发 render')
  assert.equal(h.handle.getState().revision, 8)
  h.handle.close()
})

test('重复/旧补丁丢弃；缺口与乱序时带 pageId 重取权威快照并保留本地输入与新增默认值', async (t) => {
  const initial = monitorSnapshot()
  initial.body.children.push({ type: 'Input', label: '名称', bind: 'local.name' }, { type: 'Text', text: '内存={{remote.memory}}' })
  const afterGap = clone(initial)
  afterGap.revision = 10
  afterGap.state.remote = { cpu: 55, memory: 70, note: 'ok' }
  afterGap.state.local = { name: 'host-default', details: true, newKey: 'from-host' }
  const afterFlag = clone(initial)
  afterFlag.revision = 11
  afterFlag.state.remote = { cpu: 61, memory: 71, note: null }
  afterFlag.state.local = { name: 'host-2', details: true, newKey: 'ignored' }
  const pages = [initial, afterGap, afterFlag]
  const channel = createEventChannel()
  let renderCount = 0
  const transport = scriptedTransport((method, path, opts) => {
    if (path === '/render') { const page = pages[Math.min(renderCount, pages.length - 1)]; renderCount += 1; return Promise.resolve(ok({ ok: true, page: clone(page) })) }
    if (path === '/events') return channel.take()
    return Promise.reject(new Error('unexpected ' + path))
  })
  const h = liveEnv(null, { transport, events: true })
  t.after(() => h.handle.close())
  await h.handle.ready
  await waitFor(() => h.calls.filter(call => call.path === '/events').length === 1, 1000, 'events request #1')
  assert.equal(h.handle.getState().revision, 7)
  // 本地草稿
  let input = findAll(fieldByLabel(h.target, '名称'), el => el.tagName === 'INPUT')[0]
  input.focus(); input.value = 'draft'; input.dispatch('input'); await flush()
  assert.equal(h.handle.getState().local.name, 'draft')

  // 1) 旧/重复补丁（revision 6 -> 7，当前已是 7）被丢弃，不重取
  channel.push(ok({ ok: true, extensionId: EXT_ID, pageId: 'page-42', revision: 7, events: [{ type: 'state.patch', extensionId: EXT_ID, pageId: 'page-42', baseRevision: 6, revision: 7, changes: { cpu: 1 } }] }))
  await waitFor(() => h.calls.filter(call => call.path === '/events').length === 2, 1000, 'events request #2')
  await flush()
  assert.equal(renderCount, 1, '旧补丁不得触发重取')
  assert.equal(h.handle.getState().revision, 7)
  assert.equal(h.handle.getState().remote.cpu, 32)

  // 2) 缺口补丁（7 -> 9，跳过 8）被拒绝，带 pageId 重取快照
  channel.push(ok({ ok: true, extensionId: EXT_ID, pageId: 'page-42', revision: 9, events: [{ type: 'state.patch', extensionId: EXT_ID, pageId: 'page-42', baseRevision: 7, revision: 9, changes: { cpu: 99 } }] }))
  await waitFor(() => h.handle.getState().revision === 10, 1500, 'gap refresh to revision 10')
  const renders = h.calls.filter(call => call.path === '/render')
  assert.equal(renders.length, 2)
  assert.equal(renders[1].body.pageId, 'page-42')
  assert.equal(renders[1].body.extensionId, EXT_ID)
  assert.equal(renders[1].body.entry, 'plugins')
  assert.equal(renders[1].body.protocolVersion, 1)
  assert.ok(Array.isArray(renders[1].body.capabilities) && renders[1].body.capabilities.includes('layout.basic'))
  let state = h.handle.getState()
  assert.equal(state.remote.cpu, 55)
  assert.equal(state.remote.memory, 70)
  assert.equal(state.local.name, 'draft', '重取快照保留已有本地输入')
  assert.equal(state.local.details, false, '已有 local 值保留，不被主机默认值覆盖')
  assert.equal(state.local.newKey, 'from-host', '主机快照新增的 local 默认值补齐')
  assert.ok(textNodes(h.target, '内存=70').length === 1)
  assert.ok(textNodes(h.target, '55%').length >= 1)
  input = findAll(fieldByLabel(h.target, '名称'), el => el.tagName === 'INPUT')[0]
  assert.equal(input.value, 'draft')
  assert.equal(h.doc.activeElement, input, '重取快照后输入框焦点保留')
  // 重取后继续订阅，游标为权威修订 10
  await waitFor(() => h.calls.filter(call => call.path === '/events').length >= 3, 1000, 'events after gap refresh')
  let eventCalls = h.calls.filter(call => call.path === '/events')
  assert.equal(eventCalls[eventCalls.length - 1].query.sinceRevision, 10)

  // 3) gap:true 同样重取权威快照
  channel.push(ok({ ok: true, extensionId: EXT_ID, pageId: 'page-42', revision: 10, gap: true, events: [] }))
  await waitFor(() => h.handle.getState().revision === 11, 1500, 'gap flag refresh to revision 11')
  state = h.handle.getState()
  assert.equal(h.calls.filter(call => call.path === '/render').length, 3)
  assert.equal(state.remote.cpu, 61)
  assert.equal(state.remote.note, null)
  assert.equal(state.local.name, 'draft')
  assert.equal(state.local.newKey, 'from-host', '已有新增 local 值仍保留')
  assert.ok(textNodes(h.target, '内存=71').length === 1)
  input = findAll(fieldByLabel(h.target, '名称'), el => el.tagName === 'INPUT')[0]
  assert.equal(input.value, 'draft')
  await waitFor(() => h.calls.filter(call => call.path === '/events').length >= 4, 1000, 'events after gap flag')
  eventCalls = h.calls.filter(call => call.path === '/events')
  assert.equal(eventCalls[eventCalls.length - 1].query.sinceRevision, 11)

  // 4) 补丁到达时基线已是旧修订（例如 9 -> 10，但当前为 11）也丢弃，不重取
  channel.push(ok({ ok: true, extensionId: EXT_ID, pageId: 'page-42', revision: 11, events: [{ type: 'state.patch', extensionId: EXT_ID, pageId: 'page-42', baseRevision: 9, revision: 10, changes: { cpu: 1 } }] }))
  await waitFor(() => h.calls.filter(call => call.path === '/events').length >= 5, 1000, 'events after stale patch')
  await flush()
  assert.equal(h.calls.filter(call => call.path === '/render').length, 3)
  assert.equal(h.handle.getState().revision, 11)
  assert.equal(h.handle.getState().remote.cpu, 61)
})

test('只读设备、failed 与 rejected 回执：明确失败并解除禁用，保留输入，不查询也不自动重发', async (t) => {
  const snapshot = monitorSnapshot()
  snapshot.body = { type: 'Column', children: [
    { type: 'Input', label: '备注', bind: 'local.name' },
    { type: 'Button', text: '写入音量', onClick: { action: 'write' } },
    { type: 'Button', text: '执行失败', onClick: { action: 'fail' } },
    { type: 'Button', text: '主机拒绝', onClick: { action: 'reject' } },
  ] }
  snapshot.actions = {
    write: { type: 'call', method: 'setVolume', params: { value: 5 } },
    fail: { type: 'call', method: 'failOp', params: {} },
    reject: { type: 'call', method: 'rejectOp', params: {} },
  }
  const h = liveEnv((method, path, opts) => {
    if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
    if (path === '/action') {
      const payload = opts.body
      if (payload.method === 'setVolume') return Promise.resolve(jsonError(403, 'read-only-device', 'device is read only'))
      if (payload.method === 'failOp') return Promise.resolve(ok({ ok: true, requestId: payload.requestId, extensionId: EXT_ID, pageId: 'page-42', status: 'failed', revision: 7, error: { code: 'busy', message: '主机忙，请稍后再试' } }))
      if (payload.method === 'rejectOp') return Promise.resolve(ok({ ok: true, requestId: payload.requestId, extensionId: EXT_ID, pageId: 'page-42', status: 'rejected', revision: 7, error: { code: 'not-allowed', message: '当前状态不允许该操作' } }))
    }
    if (path === '/status') return Promise.reject(new Error('status must not be queried for definite results'))
    return Promise.reject(new Error('unexpected ' + path))
  }, { events: false })
  t.after(() => h.handle.close())
  await h.handle.ready
  let input = findAll(fieldByLabel(h.target, '备注'), el => el.tagName === 'INPUT')[0]
  input.focus(); input.value = '保留我'; input.dispatch('input'); await flush()

  buttonByText(h.target, '写入音量').click()
  await waitFor(() => /只读/.test(byClass(h.target, 're-action-status')[0].textContent), 1000, 'readonly error')
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /当前设备为只读/)
  assert.equal(actionButton(h.target, 'write').disabled, false, '明确拒绝后应恢复按钮')
  assert.equal(h.handle.getState().actionStates.write, undefined)
  assert.equal(h.handle.getState().local.name, '保留我')

  buttonByText(h.target, '执行失败').click()
  await waitFor(() => /操作失败/.test(byClass(h.target, 're-action-status')[0].textContent), 1000, 'failed receipt')
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /主机忙/)
  assert.equal(actionButton(h.target, 'fail').disabled, false)

  buttonByText(h.target, '主机拒绝').click()
  await waitFor(() => /操作被拒绝/.test(byClass(h.target, 're-action-status')[0].textContent), 1000, 'rejected receipt')
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /当前状态不允许该操作/)
  assert.equal(actionButton(h.target, 'reject').disabled, false)
  await sleep(40)
  assert.equal(h.calls.filter(call => call.path === '/action').length, 3, '每个动作只发送一次，不得自动重放')
  assert.equal(h.calls.filter(call => call.path === '/status').length, 0, '明确结果不需要查询状态')
  assert.ok(!buttonByText(h.target, '查询结果'), '明确失败不显示结果待确认查询按钮')
  input = findAll(fieldByLabel(h.target, '备注'), el => el.tagName === 'INPUT')[0]
  assert.equal(input.value, '保留我', '错误后保留用户输入')
  assert.equal(h.handle.getState().remote.cpu, 32)
})

test('409 revision-conflict：提示页面已过期、未执行，并带 pageId 重取快照同时保留 local', async (t) => {
  const initial = monitorSnapshot()
  initial.body.children.push({ type: 'Input', label: '备注', bind: 'local.name' })
  const latest = clone(initial)
  latest.revision = 9
  latest.state.remote = { cpu: 77, memory: 80, note: 'fresh' }
  latest.state.local = { name: 'host-default', details: true }
  let renders = 0
  const h = liveEnv((method, path, opts) => {
    if (path === '/render') { const page = renders++ === 0 ? initial : latest; return Promise.resolve(ok({ ok: true, page: clone(page) })) }
    if (path === '/action') return Promise.resolve(jsonError(409, 'revision-conflict', '页面修订已变化'))
    if (path === '/events') return new Promise(() => {})
    return Promise.reject(new Error('unexpected ' + path))
  }, { events: false })
  t.after(() => h.handle.close())
  await h.handle.ready
  let input = findAll(fieldByLabel(h.target, '备注'), el => el.tagName === 'INPUT')[0]
  input.focus(); input.value = '草稿'; input.dispatch('input'); await flush()
  actionButton(h.target, 'refresh').click()
  await waitFor(() => h.handle.getState().revision === 9, 1500, 'conflict refresh')
  const state = h.handle.getState()
  assert.equal(state.remote.cpu, 77)
  assert.equal(state.local.name, '草稿')
  assert.equal(h.calls.filter(call => call.path === '/action').length, 1, '冲突不自动重发')
  const renderCalls = h.calls.filter(call => call.path === '/render')
  assert.equal(renderCalls.length, 2)
  assert.equal(renderCalls[1].body.pageId, 'page-42')
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /页面已过期/)
  assert.match(byClass(h.target, 're-action-status')[0].textContent, /操作未执行/)
  input = findAll(fieldByLabel(h.target, '备注'), el => el.tagName === 'INPUT')[0]
  assert.equal(input.value, '草稿')
  assert.equal(actionButton(h.target, 'refresh').disabled, false)
})

test('超时/断线/5xx 进入“结果待确认”，禁止自动重放；查询结果用同一 requestId 并可解除锁定', async (t) => {
  // --- 超时：查询得到 completed 回执 ---
  {
    const snapshot = monitorSnapshot()
    snapshot.body = { type: 'Column', children: [
      { type: 'Input', label: '备注', bind: 'local.name' },
      { type: 'Button', text: '保存', onClick: { action: 'save' } },
    ] }
    snapshot.actions = { save: { type: 'call', method: 'saveOp', params: { note: 'hello' } } }
    let actionPayload = null, statusQueries = 0
    const h = liveEnv((method, path, opts) => {
      if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
      if (path === '/action') { actionPayload = opts.body; return new Promise(() => {}) /* 永不返回，模拟超时 */ }
      if (path === '/status') {
        statusQueries += 1
        // 与宿主 status(query) 实际返回一致：回执放在 receipt 字段内。
        return Promise.resolve(ok({ ok: true, found: true, receipt: { ok: true, requestId: actionPayload.requestId, extensionId: EXT_ID, pageId: 'page-42', status: 'completed', revision: 8, result: { message: '已保存' } } }))
      }
      return Promise.reject(new Error('unexpected ' + path))
    }, { events: false, actionTimeout: 30 })
    t.after(() => h.handle.close())
    await h.handle.ready
    let input = findAll(fieldByLabel(h.target, '备注'), el => el.tagName === 'INPUT')[0]
    input.focus(); input.value = '草稿'; input.dispatch('input'); await flush()
    buttonByText(h.target, '保存').click()
    await waitFor(() => h.handle.getState().actionStates.save?.status === 'unknown', 1200, 'timeout -> unknown')
    assert.equal(h.calls.filter(call => call.path === '/action').length, 1)
    assert.equal(actionButton(h.target, 'save').disabled, true, '结果待确认时保持锁定')
    const statusText = byClass(h.target, 're-action-status')[0].textContent
    assert.match(statusText, /结果待确认/)
    assert.match(statusText, /请求超时/)
    assert.ok(buttonByText(h.target, '查询结果'), '必须提供查询结果路径')
    await sleep(90)
    assert.equal(h.calls.filter(call => call.path === '/action').length, 1, '超时后不得自动重发写请求')
    assert.equal(h.calls.filter(call => call.path === '/status').length, 0, '不自动轮询状态')
    input = findAll(fieldByLabel(h.target, '备注'), el => el.tagName === 'INPUT')[0]
    assert.equal(input.value, '草稿', '超时保留输入')
    buttonByText(h.target, '查询结果').click()
    await waitFor(() => /操作已完成/.test(byClass(h.target, 're-action-status')[0].textContent), 1500, 'status query completed')
    assert.equal(statusQueries, 1)
    const query = h.calls.find(call => call.path === '/status')
    assert.deepEqual(clone(query.query), { extensionId: EXT_ID, pageId: 'page-42', requestId: actionPayload.requestId })
    assert.equal(query.method, 'GET')
    assert.equal(h.handle.getState().actionStates.save, undefined)
    assert.equal(actionButton(h.target, 'save').disabled, false)
    assert.equal(h.handle.getState().revision, 7, '查询回执同样不推进已渲染修订')
    assert.equal(h.handle.getState().remote.cpu, 32)
    assert.equal(h.calls.filter(call => call.path === '/action').length, 1, '查询结果不是重发动作')
    h.handle.close()
  }
  // --- 断线：查询先失败可重试，再返回 found:false（保持锁定，继续核对） ---
  {
    const snapshot = monitorSnapshot()
    snapshot.body = { type: 'Button', text: '保存', onClick: { action: 'save' } }
    snapshot.actions = { save: { type: 'call', method: 'saveOp', params: {} } }
    let actionPayload = null, statusQueries = 0
    const h = liveEnv((method, path, opts) => {
      if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
      if (path === '/action') { actionPayload = opts.body; return Promise.reject(new TypeError('network down')) }
      if (path === '/status') {
        statusQueries += 1
        if (statusQueries === 1) return Promise.reject(new TypeError('still offline'))
        return Promise.resolve(ok({ ok: true, found: false, status: 'unknown' }))
      }
      return Promise.reject(new Error('unexpected ' + path))
    }, { events: false, actionTimeout: 500 })
    t.after(() => h.handle.close())
    await h.handle.ready
    buttonByText(h.target, '保存').click()
    await waitFor(() => h.handle.getState().actionStates.save?.status === 'unknown', 1200, 'network -> unknown')
    assert.match(byClass(h.target, 're-action-status')[0].textContent, /结果待确认/)
    assert.match(byClass(h.target, 're-action-status')[0].textContent, /网络连接中断/)
    assert.equal(actionButton(h.target, 'save').disabled, true)
    await sleep(60)
    assert.equal(h.calls.filter(call => call.path === '/action').length, 1, '断线不得自动重放')
    // 第一次查询失败：保持未知并仍可再次查询
    buttonByText(h.target, '查询结果').click()
    await waitFor(() => /暂时无法查询结果/.test(byClass(h.target, 're-action-status')[0].textContent), 1500, 'status query failed')
    assert.equal(h.handle.getState().actionStates.save?.status, 'unknown')
    assert.equal(actionButton(h.target, 'save').disabled, true)
    assert.ok(buttonByText(h.target, '查询结果'))
    // 第二次查询：主机未找到该请求 -> 无回执不等于未执行，保留原请求
    buttonByText(h.target, '查询结果').click()
    await waitFor(() => /主机未找到该请求/.test(byClass(h.target, 're-action-status')[0].textContent), 1500, 'status not found')
    assert.equal(statusQueries, 2)
    assert.equal(h.handle.getState().actionStates.save.status, 'unknown')
    assert.equal(actionButton(h.target, 'save').disabled, true)
    assert.ok(buttonByText(h.target, '查询结果'))
    await sleep(60)
    assert.equal(h.calls.filter(call => call.path === '/action').length, 1, '核对未找到后也不自动重发')
    assert.equal(clone(h.calls.find(call => call.path === '/status').query).requestId, actionPayload.requestId)
    h.handle.close()
  }
  // --- HTTP 500：结果未知，不自动重发 ---
  {
    const snapshot = monitorSnapshot()
    snapshot.actions = { refresh: { type: 'call', method: 'sample', params: {} } }
    const h = liveEnv((method, path) => {
      if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
      if (path === '/action') return Promise.resolve(jsonError(500, 'internal-error', 'internal'))
      return Promise.reject(new Error('unexpected ' + path))
    }, { events: false })
    t.after(() => h.handle.close())
    await h.handle.ready
    actionButton(h.target, 'refresh').click()
    await waitFor(() => h.handle.getState().actionStates.refresh?.status === 'unknown', 1200, '500 -> unknown')
    assert.match(byClass(h.target, 're-action-status')[0].textContent, /结果待确认/)
    await sleep(40)
    assert.equal(h.calls.filter(call => call.path === '/action').length, 1)
    assert.equal(actionButton(h.target, 'refresh').disabled, true)
    h.handle.close()
  }
})

test('工具栏手动刷新带 pageId 重取权威快照；400 context-mismatch 清除旧上下文数据并提示重新打开', async (t) => {
  const initial = monitorSnapshot()
  const fresh = clone(initial)
  fresh.revision = 8
  fresh.state.remote = { cpu: 40, memory: 60, note: null }
  let mismatch = false
  const h = liveEnv((method, path, opts) => {
    if (path === '/render') {
      if (opts.body.pageId && mismatch) return Promise.resolve(jsonError(400, 'context-mismatch', '页面实例的上下文已固定，刷新时不能更换。'))
      return Promise.resolve(ok({ ok: true, page: clone(opts.body.pageId ? fresh : initial) }))
    }
    return Promise.reject(new Error('unexpected ' + path))
  }, { events: false })
  t.after(() => h.handle.close())
  await h.handle.ready
  const toolbarRefresh = () => byClass(h.target, 're-refresh')[0]
  assert.ok(toolbarRefresh())
  toolbarRefresh().click()
  await waitFor(() => h.handle.getState().revision === 8, 1500, 'manual toolbar refresh')
  let renders = h.calls.filter(call => call.path === '/render')
  assert.equal(renders.length, 2)
  assert.equal(renders[1].body.pageId, 'page-42')
  assert.equal(renders[1].body.extensionId, EXT_ID)
  assert.equal(h.handle.getState().remote.cpu, 40)
  assert.ok(textNodes(h.target, '40%').length >= 1)
  assert.equal(toolbarRefresh().disabled, false)

  // 宿主报告上下文不再匹配：不得继续展示旧页面，清除状态并提示返回重开
  mismatch = true
  toolbarRefresh().click()
  await waitFor(() => byClass(h.target, 're-fatal')[0], 1500, 'context mismatch panel')
  const state = h.handle.getState()
  assert.equal(state.pageId, null)
  assert.equal(state.revision, null)
  assert.equal(state.remote.cpu, undefined)
  assert.equal(state.phase, 'error')
  assert.match(byClass(h.target, 're-fatal')[0].textContent, /页面上下文已变化/)
  assert.match(state.banner.text, /上下文/)
  assert.ok(!findAll(h.target, el => /\b(?:32|40)%/.test(el.textContent || '')).length, '旧上下文的数据不得继续显示')
  assert.ok(toolbarRefresh(), '宿主工具栏仍在，可退出或重试')
})

// ===========================================================================
// 四、生命周期：可见性、重连、关闭与资源清理
// ===========================================================================
test('仅在可见且已连接时长轮询：隐藏立即 abort，恢复可见/在线时带 pageId 重新核对修订', async (t) => {
  const initial = monitorSnapshot()
  const afterVisible = clone(initial); afterVisible.revision = 8; afterVisible.state.remote = { cpu: 45, memory: 70, note: 'v' }
  const afterOnline = clone(initial); afterOnline.revision = 9; afterOnline.state.remote = { cpu: 49, memory: 71, note: 'o' }
  const afterReconnect = clone(initial); afterReconnect.revision = 10; afterReconnect.state.remote = { cpu: 52, memory: 72, note: 'r' }
  const pages = [initial, afterVisible, afterOnline, afterReconnect]
  const channel = createEventChannel()
  let renderCount = 0
  const transport = scriptedTransport((method, path, opts) => {
    if (path === '/render') { const page = pages[Math.min(renderCount, pages.length - 1)]; renderCount += 1; return Promise.resolve(ok({ ok: true, page: clone(page) })) }
    if (path === '/events') return channel.take(opts.signal)
    return Promise.reject(new Error('unexpected ' + path))
  })
  const h = liveEnv(null, { transport, events: true })
  t.after(() => h.handle.close())
  await h.handle.ready
  await waitFor(() => h.calls.filter(call => call.path === '/events').length === 1, 1000, 'events #1')
  const eventCalls = () => h.calls.filter(call => call.path === '/events')
  const renderCalls = () => h.calls.filter(call => call.path === '/render')
  assert.equal(eventCalls()[0].query.sinceRevision, 7)
  assert.equal(eventCalls()[0].query.wait, 15000)
  assert.equal(h.win.listenerCount('online'), 1)
  assert.equal(h.win.listenerCount('offline'), 1)
  assert.equal((h.doc.listeners.visibilitychange || []).length, 1)
  assert.equal(h.handle.getState().eventsActive, true)

  // 页面隐藏：立即 abort 长轮询，且不再发起新请求
  h.doc.setHidden(true); await flush()
  assert.equal(eventCalls()[0].signal.aborted, true, '隐藏时中止 events 请求')
  assert.equal(h.handle.getState().eventsActive, false)
  await sleep(30)
  assert.equal(eventCalls().length, 1, '隐藏期间不得轮询')

  // 恢复可见：带 pageId 重新 render 核对修订，再以新修订续订
  h.doc.setHidden(false)
  await waitFor(() => h.handle.getState().revision === 8, 1500, 'visible refresh')
  assert.equal(renderCalls().length, 2)
  assert.equal(renderCalls()[1].body.pageId, 'page-42')
  assert.equal(h.handle.getState().remote.cpu, 45)
  await waitFor(() => eventCalls().length >= 2 && eventCalls()[1].signal.aborted === false, 1000, 'events #2')
  assert.equal(eventCalls()[1].query.sinceRevision, 8)

  // 离线：停止轮询并提示，保留页面；在线：重新核对修订
  h.win.dispatch('offline'); await flush()
  assert.equal(eventCalls()[1].signal.aborted, true)
  assert.equal(h.handle.getState().eventsActive, false)
  assert.match(h.handle.getState().banner.text, /网络已断开/)
  assert.equal(h.handle.getState().remote.cpu, 45, '离线保留当前页面')
  h.win.dispatch('online')
  await waitFor(() => h.handle.getState().revision === 9, 1500, 'online refresh')
  assert.equal(renderCalls().length, 3)
  assert.equal(renderCalls()[2].body.pageId, 'page-42')
  assert.equal(h.handle.getState().remote.cpu, 49)
  await waitFor(() => eventCalls().length >= 3 && eventCalls()[2].signal.aborted === false, 1000, 'events #3')
  assert.equal(eventCalls()[2].query.sinceRevision, 9)

  // 连接失效期间 online 不得发请求；恢复后 online 带 pageId 重取
  h.configState.valid = false
  h.win.dispatch('online'); await flush(3)
  assert.equal(renderCalls().length, 3, '连接无效时不得刷新')
  assert.equal(h.handle.getState().eventsActive, false)
  h.configState.valid = true
  h.win.dispatch('online')
  await waitFor(() => h.handle.getState().revision === 10, 1500, 'reconnect refresh')
  assert.equal(renderCalls().length, 4)
  assert.equal(renderCalls()[3].body.pageId, 'page-42')
  assert.equal(h.handle.getState().remote.cpu, 52)
  await waitFor(() => eventCalls().length >= 4 && eventCalls()[3].signal.aborted === false, 1000, 'events #4')
  assert.equal(eventCalls()[3].query.sinceRevision, 10)

  // 关闭：abort 在途事件、移除全部监听
  const pending = eventCalls()[3]
  h.handle.close()
  assert.equal(pending.signal.aborted, true, '关闭时中止 events 请求')
  assert.equal(h.handle.getState().closed, true)
  assert.equal(h.handle.getState().eventsActive, false)
  assert.equal(h.win.listenerCount('online'), 0)
  assert.equal(h.win.listenerCount('offline'), 0)
  assert.equal((h.doc.listeners.visibilitychange || []).length, 0)
})

test('关闭/切换会 abort 在途动作、丢弃迟到回执与迟到快照，并支持模块级 close 清理全部会话', async () => {
  const snapshot = monitorSnapshot()
  // (1) 在途写请求：close 后 abort，迟到回执不得更新状态或状态栏
  {
    const actionDeferred = deferred()
    let actionSignal = null
    const h = liveEnv((method, path, opts) => {
      if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
      if (path === '/action') { actionSignal = opts.signal; return actionDeferred.promise }
      return Promise.reject(new Error('unexpected ' + path))
    }, { events: false, actionTimeout: 2000 })
    await h.handle.ready
    actionButton(h.target, 'refresh').click(); await flush(2)
    assert.ok(actionSignal && actionSignal.aborted === false)
    h.handle.close()
    assert.equal(actionSignal.aborted, true, '关闭时应 abort 在途动作')
    assert.equal(h.handle.getState().closed, true)
    assert.equal(h.target.children.length, 0)
    actionDeferred.resolve(ok({ ok: true, requestId: 'req-late', extensionId: EXT_ID, pageId: 'page-42', status: 'completed', revision: 8, result: { message: '迟到回执' } }))
    await sleep(20)
    assert.equal(h.handle.getState().status, null, '迟到回执不得写入已关闭会话')
    assert.equal(h.handle.getState().remote.cpu, 32)
    assert.equal(h.handle.getState().revision, 7)
  }
  // (2) 迟到的首次 render：close 后响应无效
  {
    const renderDeferred = deferred()
    let renderSignal = null
    const h = liveEnv((method, path, opts) => {
      if (path === '/render') { renderSignal = opts.signal; return renderDeferred.promise }
      return Promise.reject(new Error('unexpected ' + path))
    }, { events: false, renderTimeout: 2000 })
    await waitFor(() => renderSignal !== null, 1000, 'initial render request')
    assert.ok(renderSignal && renderSignal.aborted === false)
    h.handle.close()
    assert.equal(renderSignal.aborted, true)
    renderDeferred.resolve(ok({ ok: true, page: clone(snapshot) }))
    await h.handle.ready
    await sleep(15)
    assert.equal(h.handle.getState().pageId, null, '迟到快照不得写入已关闭会话')
    assert.equal(h.handle.getState().revision, null)
    assert.equal(h.handle.getState().closed, true)
    assert.equal(h.target.children.length, 0)
    assert.equal((h.doc.listeners.visibilitychange || []).length, 0)
  }
  // (3) 模块级 close() 关闭仍存活的预览会话
  {
    const env = createRendererEnv()
    const target = env.doc.createElement('div'); env.doc.body.append(target)
    const handle = env.api.renderTo(target, snapshot)
    await handle.ready
    assert.equal(handle.isClosed(), false)
    env.api.close()
    assert.equal(handle.isClosed(), true)
    assert.equal(target.children.length, 0)
  }
})

test('事件订阅失败区分旧网关与撤销：404 page-not-found/401 清除页面；404 旧网关仅提示不支持订阅并保留数据', async (t) => {
  // 页面实例被撤销/失效：清除数据并可退出
  {
    const snapshot = monitorSnapshot()
    const channel = createEventChannel()
    const transport = scriptedTransport((method, path, opts) => {
      if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
      if (path === '/events') return channel.take(opts.signal)
      return Promise.reject(new Error('unexpected ' + path))
    })
    const h = liveEnv(null, { transport, events: true })
    t.after(() => h.handle.close())
    await h.handle.ready
    await waitFor(() => h.calls.some(call => call.path === '/events'), 1000, 'events request')
    channel.push(jsonError(404, 'page-not-found', '页面实例不存在或已失效。'))
    await waitFor(() => byClass(h.target, 're-fatal')[0], 1500, 'revoked fatal panel')
    const state = h.handle.getState()
    assert.equal(state.pageId, null)
    assert.equal(state.revision, null)
    assert.equal(state.eventsActive, false)
    assert.match(byClass(h.target, 're-fatal')[0].textContent, /页面实例不存在或已失效/)
    assert.ok(!findAll(h.target, el => /\b32%/.test(el.textContent || '')).length, '无效页面的数据不再显示')
    assert.ok(byClass(h.target, 're-title'), '宿主工具栏/标题仍在，可返回')
  }
  // 旧网关不支持事件订阅：保留已渲染数据并提示手动刷新，不误报扩展失效
  {
    const snapshot = monitorSnapshot()
    const channel = createEventChannel()
    const transport = scriptedTransport((method, path, opts) => {
      if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
      if (path === '/events') return channel.take(opts.signal)
      return Promise.reject(new Error('unexpected ' + path))
    })
    const h = liveEnv(null, { transport, events: true })
    t.after(() => h.handle.close())
    await h.handle.ready
    await waitFor(() => h.calls.some(call => call.path === '/events'), 1000, 'events request old gateway')
    channel.push(jsonError(404, 'not-found', 'unknown endpoint'))
    await waitFor(() => /不支持自定义扩展的事件订阅/.test(h.handle.getState().banner?.text || ''), 1500, 'unsupported events banner')
    const state = h.handle.getState()
    assert.equal(state.pageId, 'page-42')
    assert.equal(state.revision, 7)
    assert.equal(state.remote.cpu, 32)
    assert.equal(state.eventsActive, false)
    assert.ok(textNodes(h.target, '32%').length >= 1)
    assert.equal(byClass(h.target, 're-fatal').length, 0)
  }
})

test('Image 只经 /resource 获取 blob：object URL 可复用，失败显示 alt 回退，关闭时 revoke', async (t) => {
  const snapshot = monitorSnapshot()
  snapshot.body = { type: 'Column', children: [
    { type: 'Image', resource: 'logo', alt: '主机图标' },
    { type: 'Button', text: '显示说明', onClick: { action: 'showDetails' } },
  ] }
  const resourceDeferred = deferred()
  let resourceOpts = null
  const h = liveEnv((method, path, opts) => {
    if (path === '/render') return Promise.resolve(ok({ ok: true, page: clone(snapshot) }))
    if (path === '/resource') { resourceOpts = opts; return resourceDeferred.promise }
    return Promise.reject(new Error('unexpected ' + path))
  }, { events: false })
  t.after(() => h.handle.close())
  await h.handle.ready
  await waitFor(() => resourceOpts, 1000, 'resource request')
  assert.equal(h.calls.find(call => call.path === '/resource').method, 'GET')
  assert.equal(resourceOpts.raw, true)
  assert.deepEqual(clone(resourceOpts.query), { extensionId: EXT_ID, pageId: 'page-42', resourceId: 'logo' })
  let img = findAll(h.target, el => el.tagName === 'IMG')[0]
  let fallback = byClass(h.target, 're-image-fallback')[0]
  assert.equal(img.hidden, true, '资源未就绪前不设置图片地址')
  assert.equal(img.getAttribute('src'), undefined)
  assert.equal(fallback.hidden, false)
  assert.equal(fallback.textContent, '主机图标')

  resourceDeferred.resolve(ok({ type: 'image/png', size: 128 }))
  await waitFor(() => h.url.urls.created.length === 1, 1000, 'object url created')
  img = findAll(h.target, el => el.tagName === 'IMG')[0]
  fallback = byClass(h.target, 're-image-fallback')[0]
  assert.equal(img.src, 'blob:mock-1')
  assert.equal(img.hidden, false)
  assert.equal(fallback.hidden, true)
  assert.equal(h.handle.getState().pendingResources, 0)

  // 本地重建复用缓存 URL，不重复请求资源
  buttonByText(h.target, '显示说明').click(); await flush()
  img = findAll(h.target, el => el.tagName === 'IMG')[0]
  assert.equal(img.src, 'blob:mock-1')
  assert.equal(img.hidden, false)
  assert.equal(h.calls.filter(call => call.path === '/resource').length, 1, '重建时复用已缓存资源')
  // 关闭：revoke 全部 object URL
  h.handle.close()
  assert.deepEqual(h.url.urls.revoked, ['blob:mock-1'])

  // 资源失败：保留 alt 回退，不暴露外部 src
  const target2 = h.doc.createElement('div'); h.doc.body.append(target2)
  const injected = { request(method, path) { if (path === '/resource') return Promise.resolve(jsonError(404, 'not-found')); return Promise.reject(new Error('unexpected ' + path)) } }
  const handle2 = h.api.renderTo(target2, snapshot, { transport: injected })
  await handle2.ready
  await waitFor(() => byClass(target2, 're-image-wrap')[0]?.classList.contains('is-unavailable'), 1000, 'resource fallback')
  const img2 = findAll(target2, el => el.tagName === 'IMG')[0]
  const fallback2 = byClass(target2, 're-image-fallback')[0]
  assert.equal(img2.hidden, true)
  assert.equal(fallback2.hidden, false)
  assert.equal(fallback2.textContent, '主机图标')
  assert.ok(!String(img2.src || '').startsWith('blob:'))
  assert.equal(h.url.urls.created.length, 1)
  handle2.close()
})

// ===========================================================================
// 五、插件页集成（public/extensions.js）与发布入口
// ===========================================================================
function fetchResponse(status, body, contentType = 'application/json') {
  const okFlag = status >= 200 && status < 300
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: okFlag, status,
    headers: { get: name => name.toLowerCase() === 'content-type' ? contentType : '' },
    text: async () => text,
    json: async () => typeof body === 'string' ? JSON.parse(body) : body,
    blob: async () => body,
  }
}
function createExtensionsEnv(fetchHandler) {
  const doc = new DocumentMock()
  const win = new WindowMock()
  const url = makeUrlMock()
  const state = { valid: true, fetched: [], manageCalls: [], pauseCount: 0, resumeCount: 0, closeCount: 0 }
  win.DshPluginCenter = {
    mount(config, target) { state.manageCalls.push({ config, target }); target.append(doc.createElement('div')); return Promise.resolve() },
    close() { state.closeCount += 1 },
    pause() { state.pauseCount += 1 },
    resume() { state.resumeCount += 1; return Promise.resolve() },
  }
  win.DshSkillsCenter = { mount() {}, close() {} }
  win.DshInsights = { mount() {}, close() {} }
  win.DshTeams = { mount() {}, close() {} }
  win.DshTasks = { mount() {}, close() {} }
  const fetchImpl = async (input, init = {}) => {
    const href = String(input)
    const parsed = new URL(href)
    const method = String(init.method || 'GET').toUpperCase()
    let body = null
    if (init.body) { try { body = JSON.parse(init.body) } catch (_) { body = init.body } }
    const record = { url: href, method, init, body, headers: init.headers || {}, signal: init.signal }
    state.fetched.push(record)
    const endpoint = parsed.pathname.startsWith('/remote/api/extensions/')
      ? parsed.pathname.slice('/remote/api/extensions'.length)
      : parsed.pathname
    const response = await fetchHandler({ method, endpoint, url: parsed, init, body, record, state })
    if (!response) throw new Error('unhandled fetch ' + method + ' ' + href)
    return response
  }
  const context = vm.createContext({
    window: win, document: doc, fetch: fetchImpl,
    AbortController, AbortSignal, setTimeout, clearTimeout, URL: url.URL, Date, Math, console, queueMicrotask,
    getComputedStyle: () => ({ overflowY: 'visible' }),
  })
  vm.runInContext(remoteSource, context, { filename: 'public/remote-extensions.js' })
  vm.runInContext(extensionsSource, context, { filename: 'public/extensions.js' })
  const config = {
    connection: { server: 'http://host:8787', token: 'test-only-token', valid: () => state.valid },
    valid: () => state.valid,
    url: route => 'http://host:8787' + route,
    headers: { authorization: 'Bearer test-only-token' },
    getSession: () => ({ sessionId: 'S1' }),
    getWorkspaceId: () => 'W1',
    openContext() {},
    scrollTop() {},
    back() {},
  }
  return { doc, win, url, state, config, api: win.DshExtensions, remote: win.DshRemoteExtensions }
}
const pluginStateSnapshot = () => ({ ok: true, runtimeAvailable: true, items: [], runtime: [], operations: [] })
function pendingEventsResponse(init) {
  return new Promise((resolve, reject) => {
    const signal = init.signal
    if (signal && signal.aborted) { const error = new Error('aborted'); error.name = 'AbortError'; reject(error); return }
    if (signal) signal.addEventListener('abort', () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error) }, { once: true })
  })
}

test('插件页列出主机声明的自定义扩展：过滤无插件入口/主机不可用项，缺能力或协议不兼容时禁用并说明原因', async (t) => {
  const extensions = [
    { extensionId: 'example.monitor:panel', name: '主机监控', version: '0.2.0', description: '查看 CPU 与内存占用', source: { kind: 'builtin', package: 'dsh-remote-plugin' }, entries: ['plugins'], protocols: [1], required: ['layout.basic', 'display.stat', 'action.call'], optional: ['draw.canvas', 'home.card'], permissions: ['monitor.read'], methods: [{ id: 'sample', effect: 'read', permission: 'monitor.read' }], available: true },
    { extensionId: 'example.hidden:off', name: '已停用扩展', version: '1.0.0', source: 'builtin', entries: ['plugins'], protocols: [1], required: [], optional: [], permissions: [], available: false, unavailableReason: '插件未启动' },
    { extensionId: 'example.home:card', name: '首页卡片', version: '1.0.0', source: 'adapter', entries: ['home.card', 'session.toolbar'], protocols: [1], required: [], optional: [], permissions: [], available: true },
    { extensionId: 'example.canvas:board', name: '画布面板', version: '0.1.0', description: '需要画布能力', source: 'adapter', entries: ['plugins'], protocols: [1], required: ['layout.basic', 'draw.canvas'], optional: [], permissions: [], available: true },
    { extensionId: 'example.future:v2', name: '未来协议扩展', version: '2.0.0', source: 'adapter', entries: ['plugins'], protocols: [2], required: [], optional: [], permissions: [], available: true },
    { extensionId: 'example.tool:extra', name: '自定义工具', version: '0.3.0', source: 'standalone', entries: ['plugins'], protocols: [1], required: ['input.button', 'action.call'], optional: [], permissions: ['files.read', 'session.read'], available: true },
  ]
  const env = createExtensionsEnv(async ({ method, endpoint }) => {
    if (endpoint === '/list') return fetchResponse(200, { ok: true, protocol: 'dsh-remote-extensions', versions: [1], extensions })
    if (endpoint === '/plugins/state') return fetchResponse(200, pluginStateSnapshot())
    return null
  })
  t.after(() => env.win.DshExtensions.close())
  const target = env.doc.createElement('div'); env.doc.body.append(target)
  env.api.mount(env.config, target, 'pages')
  await waitFor(() => byClass(target, 're-catalog').length === 1, 1500, 'catalog rendered')
  await flush()
  // 页面目录独立加载，不启动插件管理
  assert.equal(env.state.manageCalls.length, 0)
  const slot = byClass(target, 're-catalog-slot')[0]
  assert.equal(slot.hidden, false)
  const cards = byClass(target, 're-catalog-card')
  assert.deepEqual(cards.map(card => card.getAttribute('data-extension-id')), ['example.monitor:panel', 'example.canvas:board', 'example.future:v2', 'example.tool:extra'], '无 plugins 入口或主机 available:false 的扩展不显示为入口')
  const cardFor = id => cards.find(card => card.getAttribute('data-extension-id') === id)
  const monitor = cardFor('example.monitor:panel')
  assert.match(monitor.textContent, /主机监控/)
  assert.match(monitor.textContent, /v0\.2\.0/)
  assert.match(monitor.textContent, /来源：builtin · dsh-remote-plugin/)
  assert.match(monitor.textContent, /查看 CPU 与内存占用/)
  assert.match(monitor.textContent, /权限：monitor\.read/)
  assert.match(monitor.textContent, /必需能力：layout\.basic、display\.stat、action\.call/)
  const monitorOpen = findAll(monitor, el => el.tagName === 'BUTTON')[0]
  assert.equal(monitorOpen.disabled, false)
  assert.equal(monitorOpen.getAttribute('aria-label'), '打开 主机监控')
  assert.match(monitorOpen.textContent, /打开/)
  // 缺少必需能力：保留卡片但禁用并说明
  const canvas = cardFor('example.canvas:board')
  assert.ok(canvas.classList.contains('is-disabled'))
  const canvasOpen = findAll(canvas, el => el.tagName === 'BUTTON')[0]
  assert.equal(canvasOpen.disabled, true)
  assert.match(byClass(canvas, 're-catalog-reason')[0].textContent, /缺少必需能力.*draw\.canvas/)
  // 协议不兼容：禁用并说明原因
  const future = cardFor('example.future:v2')
  const futureOpen = findAll(future, el => el.tagName === 'BUTTON')[0]
  assert.equal(futureOpen.disabled, true)
  assert.match(byClass(future, 're-catalog-reason')[0].textContent, /协议 v2.*仅支持 v1/)
  // 可选能力缺失不影响打开
  const tool = cardFor('example.tool:extra')
  assert.equal(findAll(tool, el => el.tagName === 'BUTTON')[0].disabled, false)
  assert.match(tool.textContent, /权限：files\.read、session\.read/)
  // 主机标记不可用的数量提示（不显示不可用扩展本身）
  assert.ok(byClass(target, 're-catalog-note').some(el => /另有 1 个自定义扩展当前在主机上不可用/.test(el.textContent)))
  // list 请求使用现有 config.url/config.headers，不把令牌放进 URL
  const listRequests = env.state.fetched.filter(row => row.url.endsWith('/remote/api/extensions/list'))
  assert.equal(listRequests.length, 1)
  assert.equal(listRequests[0].method, 'GET')
  assert.equal(listRequests[0].headers.authorization, 'Bearer test-only-token')
  assert.ok(!listRequests[0].url.includes('test-only-token'), '令牌不得出现在 URL 中')
})

test('从自定义页面打开扩展，返回时取消订阅并保留独立目录', async (t) => {
  let eventsRecord = null
  const env = createExtensionsEnv(async ({ method, endpoint, url, body, init }) => {
    if (endpoint === '/list') return fetchResponse(200, { ok: true, protocol: 'dsh-remote-extensions', versions: [1], extensions: [
      { extensionId: EXT_ID, name: '主机监控', version: '0.1.0', description: '查看主机指标', source: 'builtin', entries: ['plugins'], protocols: [1], required: ['layout.basic', 'display.stat', 'action.call'], optional: [], permissions: ['monitor.read'], available: true },
    ] })
    if (endpoint === '/plugins/state') return fetchResponse(200, pluginStateSnapshot())
    if (endpoint === '/render' && method === 'POST') return fetchResponse(200, { ok: true, page: monitorSnapshot() })
    if (endpoint === '/events' && method === 'GET') { eventsRecord = { url, init }; return pendingEventsResponse(init) }
    if (endpoint === '/action' && method === 'POST') return fetchResponse(200, { ok: true, requestId: body.requestId, extensionId: body.extensionId, pageId: body.pageId, status: 'completed', revision: 8, result: { message: '采样成功' } })
    return null
  })
  t.after(() => { try { env.win.DshExtensions.close() } catch (_) {} })
  const target = env.doc.createElement('div'); env.doc.body.append(target)
  env.api.mount(env.config, target, 'pages')
  await waitFor(() => byClass(target, 're-catalog-card').length === 1, 1500, 'catalog card')
  const targetView = byClass(target, 're-catalog-card')[0]
  findAll(targetView, el => el.tagName === 'BUTTON')[0].click()
  await waitFor(() => textNodes(target, '32%').length >= 1, 2000, 'extension page rendered')
  // 视图接管：manager 隐藏、view 显示、目录隐藏
  const header = byClass(target, 'ext-header')[0]
  assert.equal(byClass(target, 'ext-manager').length, 0)
  assert.equal(byClass(target, 'ext-view')[0].hidden, false)
  assert.equal(byClass(target, 'ext-pages')[0].hidden, true)
  assert.equal(buttonByText(target, '← 返回自定义页面').textContent, '← 返回自定义页面')
  assert.equal(env.state.pauseCount, 0)
  const root = byClass(target, 're-root')[0]
  assert.ok(root)
  assert.equal(root.getAttribute('data-re-mode'), 'live')
  assert.match(root.textContent, /主机监控/)
  assert.match(root.textContent, /32%/)
  assert.match(root.textContent, /68%/)
  // 首次 render 请求字段
  const renderRequest = env.state.fetched.find(row => row.url.endsWith('/remote/api/extensions/render'))
  assert.ok(renderRequest)
  assert.equal(renderRequest.method, 'POST')
  assert.equal(renderRequest.headers.authorization, 'Bearer test-only-token')
  assert.equal(renderRequest.headers['content-type'], 'application/json')
  assert.deepEqual(renderRequest.body, {
    extensionId: EXT_ID, entry: 'plugins', protocolVersion: 1,
    capabilities: Array.from(env.remote.CAPABILITIES),
    context: { workspaceId: 'W1', sessionId: 'S1' },
  })
  assert.ok(!('pageId' in renderRequest.body), '首次 render 不带 pageId')
  assert.ok(!renderRequest.url.includes('test-only-token'))
  // 成功渲染后启动长轮询，仅携带查询参数
  await waitFor(() => eventsRecord !== null, 1500, 'events long poll')
  assert.equal(eventsRecord.url.pathname, '/remote/api/extensions/events')
  assert.equal(eventsRecord.url.searchParams.get('extensionId'), EXT_ID)
  assert.equal(eventsRecord.url.searchParams.get('pageId'), 'page-42')
  assert.equal(eventsRecord.url.searchParams.get('sinceRevision'), '7')
  assert.equal(eventsRecord.url.searchParams.get('wait'), '15000')
  assert.equal(eventsRecord.init.headers.authorization, 'Bearer test-only-token')
  assert.ok(!eventsRecord.url.href.includes('test-only-token'))
  // 页面内 call 动作经同一配置发送（不额外持久化/打印令牌）
  actionButton(target, 'refresh').click()
  await waitFor(() => /操作已完成/.test(byClass(target, 're-action-status')[0].textContent), 1500, 'action receipt')
  const actionRequest = env.state.fetched.find(row => row.url.endsWith('/remote/api/extensions/action'))
  assert.ok(actionRequest)
  assert.equal(actionRequest.body.method, 'sample')
  assert.equal(actionRequest.body.expectedRevision, 7)
  assert.match(actionRequest.body.requestId, /^req-/)
  // 返回页面目录：关闭渲染会话并取消事件订阅
  const back = buttonByText(target, '← 返回自定义页面')
  back.click()
  await waitFor(() => eventsRecord.init.signal.aborted === true, 1500, 'events aborted on back')
  await flush()
  assert.equal(byClass(target, 'ext-manager').length, 0)
  assert.equal(byClass(target, 'ext-view')[0].hidden, true)
  assert.equal(byClass(target, 'ext-view')[0].children.length, 0)
  assert.equal(byClass(target, 're-catalog-slot')[0].hidden, false)
  assert.equal(byClass(target, 're-catalog-card').length, 1, '返回后目录保留，不重复请求 list')
  assert.equal(env.state.fetched.filter(row => row.url.endsWith('/extensions/list')).length, 1)
  assert.equal(env.state.manageCalls.length, 0, '未挂载插件管理')
  assert.equal(env.state.resumeCount, 0)
  // 模块关闭：原有 close 行为保持，并关闭任何仍存活的会话
  env.api.close()
  assert.ok(env.state.closeCount >= 1)
  assert.equal(target.children.length, 0)
})

test('旧网关(404/501)显示“当前主机或网关不支持自定义扩展”；无效响应/网络失败显示重试提示，不启动插件管理', async () => {
  // 404 旧网关
  {
    const env = createExtensionsEnv(async ({ endpoint }) => {
      if (endpoint === '/list') return fetchResponse(404, { ok: false, code: 'not-found' })
      if (endpoint === '/plugins/state') return fetchResponse(200, pluginStateSnapshot())
      return null
    })
    const target = env.doc.createElement('div'); env.doc.body.append(target)
    env.api.mount(env.config, target, 'pages')
    await waitFor(() => byClass(target, 're-catalog-note').length === 1, 1500, 'unsupported note')
    assert.equal(byClass(target, 're-catalog-note')[0].textContent, '当前主机或网关不支持自定义扩展')
    assert.equal(byClass(target, 're-catalog-slot')[0].hidden, false)
    assert.equal(env.state.manageCalls.length, 0, '不启动插件管理')
    assert.equal(byClass(target, 're-catalog-card').length, 0)
    assert.equal(env.state.fetched.some(row => row.url.endsWith('/render')), false)
    env.api.close()
  }
  // 501 旧网关
  {
    const env = createExtensionsEnv(async ({ endpoint }) => {
      if (endpoint === '/list') return fetchResponse(501, 'not implemented', 'text/plain')
      if (endpoint === '/plugins/state') return fetchResponse(200, pluginStateSnapshot())
      return null
    })
    const target = env.doc.createElement('div'); env.doc.body.append(target)
    env.api.mount(env.config, target, 'pages')
    await waitFor(() => byClass(target, 're-catalog-note').length === 1, 1500, 'unsupported note 501')
    assert.equal(byClass(target, 're-catalog-note')[0].textContent, '当前主机或网关不支持自定义扩展')
    env.api.close()
  }
  // 旧测试/代理把插件快照或其它结构返回给 /list：结构校验不通过时静默隐藏，不误当扩展列表
  {
    const env = createExtensionsEnv(async ({ endpoint }) => {
      if (endpoint === '/list') return fetchResponse(200, pluginStateSnapshot())
      if (endpoint === '/plugins/state') return fetchResponse(200, pluginStateSnapshot())
      return null
    })
    const target = env.doc.createElement('div'); env.doc.body.append(target)
    env.api.mount(env.config, target, 'pages')
    await flush(12)
    assert.equal(byClass(target, 're-catalog-slot')[0].hidden, false, '无效 list 响应提示重试')
    assert.equal(byClass(target, 're-catalog-note').length, 1)
    assert.equal(env.state.manageCalls.length, 0)
    env.api.close()
  }
  // 网络失败：提示刷新，不影响原插件管理
  {
    const env = createExtensionsEnv(async ({ endpoint }) => {
      if (endpoint === '/list') throw new TypeError('offline')
      if (endpoint === '/plugins/state') return fetchResponse(200, pluginStateSnapshot())
      return null
    })
    const target = env.doc.createElement('div'); env.doc.body.append(target)
    env.api.mount(env.config, target, 'pages')
    await flush(12)
    assert.equal(byClass(target, 're-catalog-slot')[0].hidden, false)
    assert.equal(byClass(target, 're-catalog-note').length, 1)
    assert.equal(env.state.manageCalls.length, 0)
    env.api.close()
  }
})

test('列表请求使用结构校验；旧版插件页环境（无 DshRemoteExtensions）不触发任何新请求，保持旧测试兼容', async () => {
  // 使用与 tests/extensions-ui.test.js 相同的极简 vm 上下文，仅加载 extensions.js。
  const doc = { scrollingElement: { scrollTop: 0 }, listeners: {}, addEventListener() {}, createElement(tag) { const el = new Element(tag, null); el.ownerDocument = this; return el } }
  const calls = []
  const modules = {
    DshPluginCenter: { close() {}, mount: (...args) => calls.push(['manage', ...args]), pause() {}, resume() {} },
    DshSkillsCenter: { close() {} }, DshInsights: { close() {} }, DshTeams: { close() {} }, DshTasks: { close() {} },
  }
  const c = vm.createContext({ window: modules, URL, Date, AbortController, AbortSignal, fetch: async (url) => { calls.push(['fetch', String(url)]); return { ok: true, text: async () => JSON.stringify(pluginStateSnapshot()) } }, document: doc, getComputedStyle: () => ({ overflowY: 'visible' }) })
  vm.runInContext(extensionsSource, c)
  const target = new Element('section', doc); target.ownerDocument = doc
  const valid = true
  const config = { connection: { server: 'http://host:8787', token: 'x', valid: () => valid }, valid: () => valid, url: p => 'http://host:8787' + p, headers: {} }
  c.window.DshExtensions.mount(config, target)
  await flush(8)
  assert.equal(calls.filter(row => row[0] === 'manage').length, 1)
  assert.equal(calls.some(row => row[0] === 'fetch' && String(row[1]).includes('/extensions/')), false, '未加载新模块时不得探测 /remote/api/extensions/*')
  c.window.DshExtensions.close()
})

test('index.html 在 extensions.js 之前引入 remote-extensions.js，并保持 dsr-build 查询格式；同步列表提醒', () => {
  const cssAt = indexHtml.indexOf('remote-extensions.css?dsr-build=')
  const jsAt = indexHtml.indexOf('remote-extensions.js?dsr-build=')
  const extAt = indexHtml.indexOf('extensions.js?dsr-build=')
  assert.ok(cssAt > 0, '缺少 remote-extensions.css 引用')
  assert.ok(jsAt > 0, '缺少 remote-extensions.js 引用')
  assert.ok(extAt > 0)
  assert.match(indexHtml, /<link rel="stylesheet" href="remote-extensions\.css\?dsr-build=[a-f0-9]{64}">/)
  assert.match(indexHtml, /<script src="remote-extensions\.js\?dsr-build=[a-f0-9]{64}"><\/script>/)
  assert.ok(jsAt < extAt, 'remote-extensions.js 必须在 extensions.js 之前加载')
  assert.ok(cssAt < extAt, 'remote-extensions.css 应在扩展页脚本之前加载')
  // 所有新增样式使用 re- 前缀/变量，不出现 @import、url()、expression()
  assert.doesNotMatch(cssSource, /@import\b|url\s*\(|expression\s*\(/i)
  assert.doesNotMatch(cssSource, /(^|\n)\s*(html|body|:root)\s*\{/, '不得覆盖宿主全局变量或样式')
  // 新文件需由主代理加入 scripts/sync-plugin.mjs 与随包资源校验（本任务不修改 scripts/package.json）。
  assert.ok(fs.existsSync(path.join(PUBLIC, 'remote-extensions.js')) && fs.existsSync(path.join(PUBLIC, 'remote-extensions.css')))
})

test('desktop loads Remote UI before the plugin menu and closing releases a live page once', async t => {
  const html = fs.readFileSync(path.join(PUBLIC, 'desktop/desktop.html'), 'utf8')
  assert.match(html, /href="\.\.\/remote-extensions\.css\?dsr-build=/)
  const pos = html.indexOf('src="../remote-extensions.js?')
  assert.ok(pos >= 0 && pos < html.indexOf('src="../extensions.js?'))
  const snapshot = monitorSnapshot()
  const h = liveEnv((method, route) => Promise.resolve(ok(route === '/render' ? { ok:true, page:snapshot } : { ok:true })), { events:false })
  t.after(() => h.handle.close())
  await h.handle.ready
  h.handle.close()
  h.handle.close()
  await sleep(10)
  const requests = h.calls.filter(c => c.path === '/close')
  assert.equal(requests.length, 1)
  assert.deepEqual(clone(requests[0].body), { extensionId:snapshot.extensionId, pageId:snapshot.pageId })
})

test('tree credentials require an independent grant and never switch routes for a custom extension',async()=>{
  const env=createExtensionsEnv(async ({endpoint})=>endpoint==='/list'
    ? fetchResponse(403,{error:'independent-device-grant-required'}) : fetchResponse(200,pluginStateSnapshot()))
  const target=env.doc.createElement('div')
  env.api.mount(env.config,target,'pages')
  await waitFor(()=>byClass(target,'re-catalog-note').length===1,1500,'grant restriction')
  assert.match(byClass(target,'re-catalog-note')[0].textContent,/独立设备授权/)
  assert.equal(env.state.fetched.filter(row=>row.url.includes('/extensions/')).length,1)
  env.api.close()
})

test('an outdated basic relay explains the restriction without retrying on another route', async () => {
  const env = createExtensionsEnv(async ({endpoint}) => endpoint === '/list'
    ? fetchResponse(403, {error:'RELAY_ROUTE_NOT_ALLOWED'}) : fetchResponse(200,pluginStateSnapshot()))
  const target = env.doc.createElement('div')
  env.api.mount(env.config, target, 'pages')
  await waitFor(() => byClass(target,'re-catalog-note').length === 1, 1500, 'relay restriction')
  assert.match(byClass(target,'re-catalog-note')[0].textContent, /当前中转不支持/)
  assert.equal(env.state.fetched.filter(row => row.url.includes('/extensions/')).length, 1)
  env.api.close()
})

test('only trusted live monitor schedules samples, pauses on visibility changes and drops its timer on close', async t => {
  const env = createRendererEnv()
  env.doc.createElementNS = (_,tag) => env.doc.createElement(tag)
  const ticks = new Set()
  env.context.setTimeout = (fn, ms) => {
    if (ms !== 3000) return setTimeout(fn, ms)
    ticks.add(fn)
    return fn
  }
  env.context.clearTimeout = id => { if (!ticks.delete(id)) clearTimeout(id) }
  const page = monitorSnapshot()
  const transport = scriptedTransport(async (_,path,{body}) => {
    if (path === '/render') return ok({ok:true,page})
    if (path === '/close') return ok({ok:true})
    assert.equal(path,'/action')
    assert.equal(body.method,'sample')
    return ok({ok:true,...body,status:'completed', revision:page.revision})
  })
  const target = env.doc.createElement('div')
  const extension = {extensionId:EXT_ID,source:'builtin',methods:[{id:'sample',effect:'read',permission:'monitor.read'}]}
  const mount = meta => env.api.mount({target,extension:meta,events:false,transport})
  for (const meta of [{...extension,source:'plugin'},{...extension,methods:[{id:'sample',effect:'write'}]}]) {
    const handle = mount(meta)
    await handle.ready
    assert.equal(ticks.size,0)
    assert.equal(byClass(target,'re-performance').length,0)
    handle.close()
  }
  const handle = mount(extension)
  t.after(()=>handle.close())
  await handle.ready
  await flush()
  assert.equal(byClass(target,'re-plot').length,2)
  assert.equal(ticks.size,1)
  const [tick] = ticks
  ticks.delete(tick)
  await tick()
  assert.equal(transport.calls.filter(r=>r.path==='/action').length,1)
  assert.equal(ticks.size,1)
  const toggle = byClass(target,'re-live-toggle')[0]
  toggle.click()
  assert.equal(ticks.size,0)
  toggle.click()
  assert.equal(ticks.size,1)
  env.doc.setHidden(true)
  assert.equal(ticks.size,0)
  page.revision++
  page.state.remote.cpu = 50
  env.doc.setHidden(false)
  await flush(14)
  assert.equal(ticks.size,1)
  assert.equal(byClass(target,'re-performance')[0].getAttribute('data-points'),'2')
  assert.equal(findAll(target,el=>el.tagName==='POLYLINE').length,2)
  handle.close()
  await flush() // allow the separate 3 s close request timeout to settle
  assert.equal(ticks.size,0)
})
