'use strict'
// Remote UI v1 宿主运行时、HTTP 线约定、内置参考扩展与实验 SDK 测试。
// 全部使用 Node 内置模块；HTTP 仅绑定 127.0.0.1:0；每个 runtime 在测试结束时 dispose，server/定时器精确清理。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')

const extensionsReady = import('../packages/plugin/remote-extensions.mjs')
const protocolReady = import('../packages/plugin/remote-ui-protocol.mjs')
const sdkReady = import('../packages/plugin/remote-extension-sdk.mjs')

const BUILTIN_ID = 'example.monitor:panel'
const ECHO_ID = 'test.echo:panel'
const PHONE_A = { 'x-dsh-remote-ext-device': 'device:phone-a', 'x-dsh-remote-ext-readonly': '0' }
const PHONE_A_RO = { 'x-dsh-remote-ext-device': 'device:phone-a', 'x-dsh-remote-ext-readonly': '1' }
const PHONE_B = { 'x-dsh-remote-ext-device': 'device:phone-b', 'x-dsh-remote-ext-readonly': '0' }
// 直接嵌入调用使用的 identity（HTTP 测试则通过网关注入头，二者由运行时分别规范化）。
const ID_A = Object.freeze({ scope: 'device:phone-a', readOnly: false })
const ID_A_RO = Object.freeze({ scope: 'device:phone-a', readOnly: true })
const ID_B = Object.freeze({ scope: 'device:phone-b', readOnly: false })
const CAPS_FULL = ['layout.basic', 'display.stat', 'action.call', 'motion.basic']
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02])

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function makeIdSequence(ids) {
  let index = 0
  return () => {
    if (index >= ids.length) throw new Error('测试 randomId 序列已耗尽')
    return ids[index++]
  }
}

function runtimeFor(t, options = {}) {
  return extensionsReady.then(({ createRemoteExtensions }) => {
    const runtime = createRemoteExtensions({ publishBridge: false, cacheSweepIntervalMs: 0, ...options })
    t.after(() => runtime.dispose())
    return runtime
  })
}

async function serve(t, runtime) {
  const server = http.createServer((req, res) => {
    Promise.resolve(runtime.handle(req, res)).catch(() => {
      try {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
        if (!res.writableEnded) res.end('{"ok":false,"code":"internal-error"}')
      } catch {
        /* 连接可能已断开 */
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await new Promise(resolve => {
      server.close(() => resolve())
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    })
  }
  t.after(close)
  return { origin: `http://127.0.0.1:${port}`, base: `http://127.0.0.1:${port}/remote/api/extensions`, close }
}

async function request(server, path, { method = 'GET', body, headers = {}, rawBody, contentType = 'application/json' } = {}) {
  const finalHeaders = { ...headers }
  if ((body !== undefined || rawBody !== undefined) && contentType !== null) {
    if (!Object.keys(finalHeaders).some(key => key.toLowerCase() === 'content-type')) finalHeaders['content-type'] = contentType
  }
  const init = { method, headers: finalHeaders }
  if (rawBody !== undefined) init.body = rawBody
  else if (body !== undefined) init.body = JSON.stringify(body)
  const response = await fetch(path.startsWith('http') ? path : `${server.base}${path}`, init)
  const text = await response.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = undefined
  }
  return { response, status: response.status, headers: response.headers, text, json }
}

function createEchoFixture(P) {
  const calls = {
    render: 0, echo: 0, add: 0, slowAdd: 0, replace: 0, mixed: 0, rejectMe: 0, failMe: 0,
    throwMe: 0, throwRemote: 0, plainMe: 0, emitMe: 0, emitAndRemote: 0, ctxInfo: 0,
    badRemote: 0, hugeRemote: 0, badResult: 0, badStatus: 0,
  }
  let activeSlow = 0
  let maxActiveSlow = 0
  const manifest = {
    extensionId: ECHO_ID,
    name: '回显示例',
    version: '0.2.0',
    description: '用于验证 Remote UI 宿主约定的合成扩展',
    protocols: [1],
    entries: ['plugins', 'settings'],
    required: ['layout.basic', 'display.stat', 'action.call'],
    optional: ['motion.basic'],
    permissions: ['echo.read', 'echo.write'],
    methods: [
      { id: 'echo', effect: 'read', permission: 'echo.read', params: { text: { type: 'string', required: true, maxLength: 20 } } },
      { id: 'add', effect: 'write', permission: 'echo.write', params: { value: { type: 'integer', required: true, min: 0, max: 100 } } },
      { id: 'slowAdd', effect: 'write', permission: 'echo.write', params: { value: { type: 'integer', required: true, min: 0, max: 100 }, delayMs: { type: 'integer', min: 0, max: 500 } } },
      { id: 'replace', effect: 'write', permission: 'echo.write', params: { label: { type: 'string', required: true, maxLength: 32 } } },
      { id: 'mixed', effect: 'read', permission: 'echo.read', params: { data: { type: 'object', required: true, additionalProperties: true } } },
      { id: 'rejectMe', effect: 'read', params: {} },
      { id: 'failMe', effect: 'read', params: {} },
      { id: 'throwMe', effect: 'read', params: {} },
      { id: 'throwRemote', effect: 'read', params: {} },
      { id: 'plainMe', effect: 'read', params: {} },
      { id: 'emitMe', effect: 'read', params: {} },
      { id: 'emitAndRemote', effect: 'read', params: {} },
      { id: 'ctxInfo', effect: 'read', params: {} },
      { id: 'badRemote', effect: 'read', params: {} },
      { id: 'hugeRemote', effect: 'read', params: {} },
      { id: 'badResult', effect: 'read', params: {} },
      { id: 'badStatus', effect: 'read', params: {} },
    ],
  }
  const handlers = {
    render(ctx) {
      calls.render += 1
      return {
        meta: { id: 'overview', title: '回显示例', entry: ctx.entry, subtitle: '合成夹具' },
        theme: { accent: '$primary' },
        state: {
          remote: { count: 0, label: '初始', keep: true, tag: null, context: ctx.context },
          local: { details: false, entry: ctx.entry },
        },
        body: {
          type: 'Column',
          style: { padding: 12, gap: 8 },
          children: [
            { type: 'Text', text: '计数 {{remote.count}}' },
            { type: 'Button', text: '显示说明', onClick: { action: 'showDetails' } },
            { type: 'Text', visible: { bind: 'local.details' }, text: '说明文字' },
            { type: 'Button', text: '刷新', onClick: { action: 'refresh' } },
          ],
        },
        actions: {
          showDetails: { type: 'set', target: 'local.details', value: true },
          refresh: { type: 'call', method: 'echo', params: { text: 'hello' } },
          setCount: { type: 'call', method: 'add', params: { value: 1 } },
        },
      }
    },
    methods: {
      echo(ctx, params) {
        calls.echo += 1
        return { text: params.text, echoedBy: ctx.method }
      },
      add(ctx, params) {
        calls.add += 1
        return { remote: { count: params.value }, result: { value: params.value } }
      },
      async slowAdd(ctx, params) {
        calls.slowAdd += 1
        activeSlow += 1
        maxActiveSlow = Math.max(maxActiveSlow, activeSlow)
        try {
          await sleep(params.delayMs === undefined ? 30 : params.delayMs)
          return { remote: { count: params.value }, result: { value: params.value } }
        } finally {
          activeSlow -= 1
        }
      },
      replace(ctx, params) {
        calls.replace += 1
        return { remote: { label: params.label }, result: { label: params.label } }
      },
      mixed(ctx, params) {
        calls.mixed += 1
        return { data: params.data }
      },
      rejectMe() {
        calls.rejectMe += 1
        return { status: 'rejected', error: { code: 'not-allowed', message: '暂不允许' } }
      },
      failMe() {
        calls.failMe += 1
        return { status: 'failed', error: { code: 'boom', message: '业务失败' } }
      },
      throwMe() {
        calls.throwMe += 1
        const error = new Error('SECRET internal stack /home/secret/path')
        error.stack = 'SECRET stack trace'
        throw error
      },
      throwRemote() {
        calls.throwRemote += 1
        throw new P.RemoteUiError('custom-failure', '明确的业务失败', { status: 400 })
      },
      plainMe() {
        calls.plainMe += 1
        return { hello: 'world', tags: [1, 2] }
      },
      emitMe(ctx) {
        calls.emitMe += 1
        ctx.emit({ tag: 'emitted' })
        return { result: 'ok' }
      },
      emitAndRemote(ctx) {
        calls.emitAndRemote += 1
        ctx.emit({ part: 'emit' })
        return { remote: { part: 'remote' }, result: 'both' }
      },
      ctxInfo(ctx) {
        calls.ctxInfo += 1
        return {
          keys: Object.keys(ctx),
          hasEmit: typeof ctx.emit,
          context: ctx.context,
          method: ctx.method,
          requestId: ctx.requestId,
          extensionId: ctx.extensionId,
          pageId: ctx.pageId,
          entry: ctx.entry,
          capabilities: ctx.capabilities,
          suspicious: Object.keys(ctx).filter(key => /token|cookie|header|auth|raw/i.test(key)),
        }
      },
      badRemote() {
        calls.badRemote += 1
        return { remote: JSON.parse('{"__proto__":{"polluted":true}}') }
      },
      hugeRemote() {
        calls.hugeRemote += 1
        return { remote: { chunks: Array.from({ length: 20 }, () => 'y'.repeat(30000)) } }
      },
      badResult() {
        calls.badResult += 1
        return () => {}
      },
      badStatus() {
        calls.badStatus += 1
        return { status: 'weird' }
      },
    },
  }
  return { manifest, handlers, calls, slowStats: () => ({ activeSlow, maxActiveSlow }) }
}

async function setupEcho(t, options = {}) {
  const P = await protocolReady
  const runtime = await runtimeFor(t, options)
  const fixture = createEchoFixture(P)
  const handle = runtime.register(fixture.manifest, fixture.handlers)
  return { runtime, handle, fixture, P }
}

async function renderEcho(runtime, body = {}, identity = ID_A) {
  const result = await runtime.render({ extensionId: ECHO_ID, entry: 'plugins', protocolVersion: 1, capabilities: CAPS_FULL, ...body }, identity)
  return result.page
}

function actionBody(page, overrides = {}) {
  return {
    extensionId: page.extensionId,
    pageId: page.pageId,
    requestId: 'req-default',
    expectedRevision: page.revision,
    method: 'echo',
    params: { text: 'hi' },
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// 内置参考扩展
// ---------------------------------------------------------------------------

test('内置参考扩展：list/manifest 发现元数据、规范化字段且不调用业务处理函数', async (t) => {
  const { createRemoteExtensions, registerBuiltinExtensions } = await extensionsReady
  const fixedNow = Date.parse('2026-12-24T00:00:00.000Z')
  const runtime = await runtimeFor(t, { now: () => fixedNow })
  assert.equal(runtime.owner, 'plugin')
  assert.equal(runtime.disposed, false)
  const handle = registerBuiltinExtensions(runtime)
  assert.equal(handle.extensionId, BUILTIN_ID)
  assert.equal(typeof handle.emit, 'function')
  assert.equal(typeof handle.dispose, 'function')
  assert.ok(Object.isFrozen(handle))

  const listed = await runtime.list()
  assert.equal(listed.ok, true)
  assert.equal(listed.schema, 'remote-ui')
  assert.equal(listed.protocol, 'dsh-remote-extensions')
  assert.deepEqual(listed.versions, [1])
  assert.equal(listed.generatedAt, '2026-12-24T00:00:00.000Z')
  assert.equal(listed.extensions.length, 1)
  const ext = listed.extensions[0]
  assert.equal(ext.extensionId, BUILTIN_ID)
  assert.equal(ext.name, '主机监控')
  assert.equal(ext.version, '0.1.0')
  assert.equal(typeof ext.description, 'string')
  assert.equal(ext.source, 'builtin')
  assert.deepEqual(ext.entries, ['plugins'])
  assert.deepEqual(ext.protocols, [1])
  assert.deepEqual(ext.required, ['layout.basic', 'display.stat', 'action.call'])
  assert.deepEqual(ext.optional, ['home.card', 'draw.canvas', 'motion.basic'])
  assert.deepEqual(ext.permissions, ['monitor.read'])
  assert.deepEqual(ext.methods, [{ id: 'sample', effect: 'read', permission: 'monitor.read', params: {} }])
  assert.equal(ext.available, true)
  assert.equal('unavailableReason' in ext, false)
  assert.equal('handlers' in ext, false)
  assert.deepEqual(Object.keys(ext).sort(), ['available', 'description', 'entries', 'extensionId', 'methods', 'name', 'optional', 'permissions', 'protocols', 'required', 'source', 'version'])
  // list 返回副本：修改不影响后续发现
  ext.entries.push('settings')
  ext.methods[0].id = 'mutated'
  const again = await runtime.list()
  assert.deepEqual(again.extensions[0].entries, ['plugins'])
  assert.equal(again.extensions[0].methods[0].id, 'sample')
  const thirdList = await runtime.list()
  assert.notEqual(again.extensions[0], thirdList.extensions[0]) // 每次返回新对象
  assert.notEqual(again.extensions[0].methods[0], thirdList.extensions[0].methods[0])

  const manifestString = await runtime.manifest(BUILTIN_ID)
  assert.equal(manifestString.ok, true)
  assert.equal(manifestString.manifest.extensionId, BUILTIN_ID)
  assert.equal(manifestString.manifest.name, '主机监控')
  assert.deepEqual(manifestString.manifest.methods, ext.methods.map(() => ({ id: 'sample', effect: 'read', permission: 'monitor.read', params: {} })))
  assert.deepEqual(manifestString.manifest.entries, ['plugins'])
  assert.equal(manifestString.manifest.source, undefined)
  assert.equal(manifestString.manifest.available, undefined)
  const manifestObject = await runtime.manifest({ extensionId: BUILTIN_ID })
  assert.deepEqual(manifestObject.manifest, manifestString.manifest)
  // 修改返回的清单不污染运行时
  manifestString.manifest.name = '被改'
  assert.equal((await runtime.manifest(BUILTIN_ID)).manifest.name, '主机监控')

  await assert.rejects(() => runtime.manifest('example.monitor:missing'), error => error.name === 'RemoteUiError' && error.code === 'extension-not-found' && error.status === 404)
  await assert.rejects(() => runtime.manifest(''), error => error.code === 'missing-parameter' && error.field === 'extensionId')
  await assert.rejects(() => runtime.manifest('Bad Id'), error => error.code === 'invalid-extension-id')
  // 重复注册内置扩展明确报错且不覆盖原注册
  assert.throws(() => registerBuiltinExtensions(runtime), error => error.name === 'RemoteUiError' && error.code === 'duplicate-extension' && error.status === 409)
  assert.equal((await runtime.list()).extensions.length, 1)
  // 只接受本模块创建的运行时
  assert.throws(() => registerBuiltinExtensions(null), TypeError)
  assert.throws(() => registerBuiltinExtensions({}), TypeError)
  assert.equal(createRemoteExtensions instanceof Function, true)
})

test('内置参考扩展：render 快照与设计文档同构，已有 pageId 刷新只返回权威快照', async (t) => {
  const { registerBuiltinExtensions } = await extensionsReady
  const runtime = await runtimeFor(t, { randomId: () => 'page-42' })
  const handle = registerBuiltinExtensions(runtime)
  const result = await runtime.render({ extensionId: BUILTIN_ID }) // 内部/测试调用可省略 capabilities
  assert.equal(result.ok, true)
  const page = result.page
  assert.equal(page.schema, 'remote-ui')
  assert.equal(page.version, 1)
  assert.equal(page.extensionId, BUILTIN_ID)
  assert.equal(page.pageId, 'page-42')
  assert.equal(page.revision, 1)
  assert.deepEqual(page.meta, { id: 'overview', title: '主机监控', entry: 'plugins' })
  assert.deepEqual(page.theme, { accent: '$primary' })
  assert.deepEqual(page.state.local, { details: false })
  assert.ok(Number.isFinite(page.state.remote.cpu) && Number.isInteger(page.state.remote.cpu) && page.state.remote.cpu >= 0 && page.state.remote.cpu <= 100, `cpu=${page.state.remote.cpu}`)
  assert.ok(Number.isFinite(page.state.remote.memory) && Number.isInteger(page.state.remote.memory) && page.state.remote.memory >= 0 && page.state.remote.memory <= 100, `memory=${page.state.remote.memory}`)
  assert.deepEqual(page.components, {
    Metric: {
      props: ['label', 'value'],
      body: { type: 'Card', children: [{ type: 'Stat', label: '{{props.label}}', value: '{{props.value}}%' }] },
    },
  })
  assert.deepEqual(page.actions, {
    showDetails: { type: 'set', target: 'local.details', value: true },
    refresh: { type: 'call', method: 'sample', params: {} },
  })
  assert.equal(page.body.type, 'Column')
  assert.deepEqual(page.body.style, { padding: 16, gap: 12 })
  assert.equal(page.body.children.length, 4)
  const grid = page.body.children[0]
  assert.equal(grid.type, 'Grid')
  assert.deepEqual(grid.columns, { compact: 1, medium: 2, expanded: 2 })
  assert.equal(grid.children.length, 2)
  assert.deepEqual(grid.children[0], { type: 'Metric', props: { label: 'CPU', value: { bind: 'remote.cpu' } } })
  assert.deepEqual(grid.children[1], { type: 'Metric', props: { label: '内存', value: { bind: 'remote.memory' } } })
  assert.deepEqual(page.body.children[1], { type: 'Button', text: '显示说明', onClick: { action: 'showDetails' } })
  assert.deepEqual(page.body.children[2], { type: 'Text', visible: { bind: 'local.details' }, text: '占用率来自本次采样。' })
  assert.deepEqual(page.body.children[3], { type: 'Button', text: '刷新', onClick: { action: 'refresh' } })
  // 已有 pageId：同设备作用域 + 同扩展返回当前权威快照，不重新采样/不推进修订
  const refreshed = await runtime.render({ extensionId: BUILTIN_ID, pageId: 'page-42', entry: 'plugins', protocolVersion: 1, capabilities: CAPS_FULL })
  assert.deepEqual(refreshed.page, page)
  assert.equal((await runtime.events({ extensionId: BUILTIN_ID, pageId: 'page-42', sinceRevision: 1 })).events.length, 0)
  // 修改 render 返回值不影响内部页面
  page.state.remote.cpu = -1
  page.body.children.length = 0
  assert.equal((await runtime.render({ extensionId: BUILTIN_ID, pageId: 'page-42' })).page.state.remote.cpu >= 0, true)
  // 未知/跨设备 pageId 404，不泄露；不存在的扩展 404
  await assert.rejects(() => runtime.render({ extensionId: BUILTIN_ID, pageId: 'page-unknown' }), error => error.code === 'page-not-found' && error.status === 404)
  await assert.rejects(() => runtime.render({ extensionId: BUILTIN_ID, pageId: 'page-42' }, { scope: 'device:phone-b', readOnly: false }), error => error.code === 'page-not-found' && error.status === 404)
  await assert.rejects(() => runtime.render({ extensionId: 'example.monitor:missing' }), error => error.code === 'extension-not-found' && error.status === 404)
  await assert.rejects(() => runtime.render({ extensionId: BUILTIN_ID, entry: 'settings' }), error => error.code === 'entry-not-allowed' && error.status === 400)
  await assert.rejects(() => runtime.render({ extensionId: BUILTIN_ID, entry: 'home.card' }), error => error.code === 'entry-not-allowed')
  // 随机 ID 用尽时给出明确错误且不覆盖已有页面
  await assert.rejects(() => runtime.render({ extensionId: BUILTIN_ID }), error => error.code === 'page-id-exhausted' && error.status === 500)
  assert.equal((await runtime.render({ extensionId: BUILTIN_ID, pageId: 'page-42' })).page.revision, 1)
  handle.dispose()
})

test('内置参考扩展：sample 产生真实 CPU/内存数字、回执、补丁与连续修订', async (t) => {
  const { registerBuiltinExtensions } = await extensionsReady
  const fixedNow = Date.parse('2026-12-24T01:02:03.000Z')
  const runtime = await runtimeFor(t, { randomId: () => 'page-monitor', now: () => fixedNow })
  registerBuiltinExtensions(runtime)
  const page = (await runtime.render({ extensionId: BUILTIN_ID, capabilities: CAPS_FULL })).page
  assert.equal(page.revision, 1)
  const first = await runtime.action({ extensionId: BUILTIN_ID, pageId: 'page-monitor', requestId: 'req-1', expectedRevision: 1, method: 'sample', params: {} })
  assert.equal(first.ok, true)
  assert.equal(first.requestId, 'req-1')
  assert.equal(first.extensionId, BUILTIN_ID)
  assert.equal(first.pageId, 'page-monitor')
  assert.equal(first.status, 'completed')
  assert.equal(first.revision, 2)
  assert.equal(first.error, undefined)
  assert.equal(first.result.sampledAt, '2026-12-24T01:02:03.000Z')
  const ev1 = await runtime.events({ extensionId: BUILTIN_ID, pageId: 'page-monitor', sinceRevision: 1 })
  assert.equal(ev1.revision, 2)
  assert.equal(ev1.events.length, 1)
  const patch1 = ev1.events[0]
  assert.deepEqual(Object.keys(patch1).sort(), ['baseRevision', 'changes', 'extensionId', 'pageId', 'revision', 'type'])
  assert.equal(patch1.type, 'state.patch')
  assert.equal(patch1.extensionId, BUILTIN_ID)
  assert.equal(patch1.pageId, 'page-monitor')
  assert.equal(patch1.baseRevision, 1)
  assert.equal(patch1.revision, 2)
  assert.deepEqual(Object.keys(patch1.changes).sort(), ['cpu', 'memory'])
  for (const key of ['cpu', 'memory']) {
    const value = patch1.changes[key]
    assert.ok(typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value <= 100, `${key}=${value}`)
  }
  const afterFirst = (await runtime.render({ extensionId: BUILTIN_ID, pageId: 'page-monitor' })).page
  assert.equal(afterFirst.revision, 2)
  assert.deepEqual(afterFirst.state.remote, { cpu: patch1.changes.cpu, memory: patch1.changes.memory })
  // 第二次刷新：expectedRevision=2 → rev3，再产生一个补丁
  const second = await runtime.action({ extensionId: BUILTIN_ID, pageId: 'page-monitor', requestId: 'req-2', expectedRevision: 2, method: 'sample', params: {} })
  assert.equal(second.status, 'completed')
  assert.equal(second.revision, 3)
  assert.equal(second.result.sampledAt, '2026-12-24T01:02:03.000Z')
  const ev2 = await runtime.events({ extensionId: BUILTIN_ID, pageId: 'page-monitor', sinceRevision: 2 })
  assert.equal(ev2.revision, 3)
  assert.equal(ev2.events.length, 1)
  assert.equal(ev2.events[0].baseRevision, 2)
  assert.equal(ev2.events[0].revision, 3)
  const evAll = await runtime.events({ extensionId: BUILTIN_ID, pageId: 'page-monitor', sinceRevision: 1 })
  assert.deepEqual(evAll.events.map(event => event.revision), [2, 3])
  assert.deepEqual(evAll.events.map(event => event.baseRevision), [1, 2])
  assert.equal(evAll.revision, 3)
  // 只读设备可执行 effect:'read' 的刷新（只读限制针对 write 方法）
  const ro = await runtime.action({ extensionId: BUILTIN_ID, pageId: 'page-monitor', requestId: 'req-ro', expectedRevision: 3, method: 'sample', params: {} }, { scope: 'local:embedded', readOnly: true })
  assert.equal(ro.status, 'completed')
  assert.equal(ro.revision, 4)
  // 未知动作（本地动作 showDetails 不是主机方法）被拒绝，修订不变
  await assert.rejects(() => runtime.action({ extensionId: BUILTIN_ID, pageId: 'page-monitor', requestId: 'req-local', expectedRevision: 4, method: 'showDetails', params: {} }), error => error.code === 'unknown-method' && error.status === 404)
  await assert.rejects(() => runtime.action({ extensionId: BUILTIN_ID, pageId: 'page-monitor', requestId: 'req-p', expectedRevision: 4, method: 'sample', params: { extra: 1 } }), error => error.code === 'invalid-params')
  assert.equal((await runtime.render({ extensionId: BUILTIN_ID, pageId: 'page-monitor' })).page.revision, 4)
})

// ---------------------------------------------------------------------------
// 自定义扩展：动作、回执、幂等、并发、上下文
// ---------------------------------------------------------------------------

test('动作回执：普通值、completed/rejected/failed、异常脱敏、无效结果与修订不变', async (t) => {
  const { runtime, fixture } = await setupEcho(t, { randomId: makeIdSequence(['page-1', 'page-2']) })
  const page = await renderEcho(runtime, { context: { workspaceId: 'ws-1' } }, ID_A)
  // 普通对象返回值作为 result（不被误判为控制回执）
  const plain = await runtime.action(actionBody(page, { requestId: 'r-plain', method: 'plainMe', params: {} }), ID_A)
  assert.equal(plain.status, 'completed')
  assert.equal(plain.revision, 1)
  assert.deepEqual(plain.result, { hello: 'world', tags: [1, 2] })
  // 字符串等普通值
  const echo = await runtime.action(actionBody(page, { requestId: 'r-echo', method: 'echo', params: { text: '你好' } }), ID_A)
  assert.deepEqual(echo.result, { text: '你好', echoedBy: 'echo' })
  assert.equal(echo.revision, 1)
  // 拒绝 / 失败由 handler 主动返回：HTTP 200 回执语义（直接方法返回同样结构），修订不变
  const rejected = await runtime.action(actionBody(page, { requestId: 'r-rej', method: 'rejectMe', params: {} }), ID_A)
  assert.deepEqual(rejected, { ok: true, requestId: 'r-rej', extensionId: ECHO_ID, pageId: page.pageId, status: 'rejected', revision: 1, error: { code: 'not-allowed', message: '暂不允许' } })
  const failed = await runtime.action(actionBody(page, { requestId: 'r-fail', method: 'failMe', params: {} }), ID_A)
  assert.equal(failed.status, 'failed')
  assert.deepEqual(failed.error, { code: 'boom', message: '业务失败' })
  assert.equal(failed.revision, 1)
  // 未预期异常脱敏成 handler-failed，不泄露 message/stack
  const thrown = await runtime.action(actionBody(page, { requestId: 'r-throw', method: 'throwMe', params: {} }), ID_A)
  assert.equal(thrown.status, 'failed')
  assert.deepEqual(thrown.error, { code: 'handler-failed', message: '操作执行失败。' })
  assert.equal(thrown.revision, 1)
  assert.equal(JSON.stringify(thrown).includes('SECRET'), false)
  // handler 明确抛 RemoteUiError：保留其 code/message，仍是 failed 回执
  const thrownRemote = await runtime.action(actionBody(page, { requestId: 'r-throw-remote', method: 'throwRemote', params: {} }), ID_A)
  assert.equal(thrownRemote.status, 'failed')
  assert.deepEqual(thrownRemote.error, { code: 'custom-failure', message: '明确的业务失败' })
  // 无效结果（函数 / 非法 status / 原型污染 remote）→ failed invalid-result，修订不变
  for (const method of ['badResult', 'badStatus', 'badRemote']) {
    const receipt = await runtime.action(actionBody(page, { requestId: `r-${method}`, method, params: {} }), ID_A)
    assert.equal(receipt.status, 'failed', method)
    assert.equal(receipt.revision, 1)
    assert.equal(receipt.error.code, 'invalid-result', method)
    assert.equal(receipt.error.message, '扩展返回了无效结果。')
  }
  assert.equal({}.polluted, undefined)
  // 超大 remote：failed snapshot-too-large，页面状态与修订不变
  const huge = await runtime.action(actionBody(page, { requestId: 'r-huge', method: 'hugeRemote', params: {} }), ID_A)
  assert.equal(huge.status, 'failed')
  assert.equal(huge.error.code, 'snapshot-too-large')
  assert.equal(huge.revision, 1)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-1' }, ID_A)).page.revision, 1)
  assert.equal((await runtime.events({ extensionId: ECHO_ID, pageId: 'page-1', sinceRevision: 1 }, ID_A)).events.length, 0)
  // 计数确认每个方法都只执行一次
  assert.equal(fixture.calls.plainMe, 1)
  assert.equal(fixture.calls.echo, 1)
  assert.equal(fixture.calls.rejectMe, 1)
  assert.equal(fixture.calls.failMe, 1)
  assert.equal(fixture.calls.throwMe, 1)
  assert.equal(fixture.calls.throwRemote, 1)
  assert.equal(fixture.calls.badRemote, 1)
  assert.equal(fixture.calls.hugeRemote, 1)
  assert.equal(fixture.calls.badResult, 1)
  assert.equal(fixture.calls.badStatus, 1)
})

test('正常写入：completed 回执、顶层键合并补丁、修订+1 与快照一致', async (t) => {
  const { runtime } = await setupEcho(t)
  const page = await renderEcho(runtime)
  assert.equal(page.state.remote.count, 0)
  const first = await runtime.action(actionBody(page, { requestId: 'add-1', method: 'add', params: { value: 7 } }), ID_A)
  assert.deepEqual(first, { ok: true, requestId: 'add-1', extensionId: ECHO_ID, pageId: page.pageId, status: 'completed', revision: 2, result: { value: 7 } })
  const snapshot = (await runtime.render({ extensionId: ECHO_ID, pageId: page.pageId }, ID_A)).page
  assert.equal(snapshot.revision, 2)
  assert.equal(snapshot.state.remote.count, 7)
  assert.equal(snapshot.state.remote.keep, true)
  assert.equal(snapshot.state.remote.label, '初始')
  assert.equal(snapshot.state.local.details, false)
  const ev = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1 }, ID_A)
  assert.equal(ev.events.length, 1)
  assert.deepEqual(ev.events[0], { type: 'state.patch', extensionId: ECHO_ID, pageId: page.pageId, baseRevision: 1, revision: 2, changes: { count: 7 } })
  // 第二个写入只能基于最新 revision；remote 只替换列出的顶层键
  await assert.rejects(() => runtime.action(actionBody(page, { requestId: 'stale', method: 'add', params: { value: 8 } }), ID_A), error => error.code === 'revision-conflict' && error.status === 409 && error.field === 'expectedRevision')
  const second = await runtime.action(actionBody(page, { requestId: 'replace-2', expectedRevision: 2, method: 'replace', params: { label: '新标签' } }), ID_A)
  assert.equal(second.status, 'completed')
  assert.equal(second.revision, 3)
  const snapshot2 = (await runtime.render({ extensionId: ECHO_ID, pageId: page.pageId }, ID_A)).page
  assert.equal(snapshot2.state.remote.count, 7)
  assert.equal(snapshot2.state.remote.label, '新标签')
  // 事件补丁只包含变更键，客户端按 baseRevision 顺序应用可还原
  const events = (await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1 }, ID_A)).events
  assert.deepEqual(events.map(event => [event.baseRevision, event.revision, event.changes]), [[1, 2, { count: 7 }], [2, 3, { label: '新标签' }]])
})

test('幂等：同键同 method/params 返回缓存回执不重复执行；冲突 409；TTL、数量上限与页面/设备隔离', async (t) => {
  const P = await protocolReady
  let clock = 1_000_000
  const runtime = await runtimeFor(t, {
    now: () => clock,
    requestTtlMs: 1000,
    requestCacheLimit: 2,
    cacheSweepIntervalMs: 0,
    randomId: makeIdSequence(['page-a', 'page-b', 'page-c']),
  })
  const fixture = createEchoFixture(P)
  const handle = runtime.register(fixture.manifest, fixture.handlers)
  const pageA = await renderEcho(runtime, {}, ID_A)
  const pageB = await renderEcho(runtime, {}, ID_A)
  const body = actionBody(pageA, { requestId: 'idem-1', method: 'add', params: { value: 5 } })
  const first = await runtime.action(body, ID_A)
  assert.equal(first.revision, 2)
  assert.equal(fixture.calls.add, 1)
  // 重放：即使 expectedRevision 已旧且时间稍后，同 method/params 仍返回原回执（不再调用 handler、不再 emit）
  clock += 500
  const replay = await runtime.action({ ...body, expectedRevision: 1 }, ID_A)
  assert.deepEqual(replay, first)
  assert.equal(fixture.calls.add, 1)
  assert.equal((await runtime.events({ extensionId: ECHO_ID, pageId: 'page-a', sinceRevision: 1 }, ID_A)).events.length, 1)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-a' }, ID_A)).page.revision, 2)
  // 参数对象键顺序不同但值相同 → 稳定序列化指纹一致，返回缓存回执
  const m1 = await runtime.action(actionBody(pageA, { requestId: 'idem-mixed', expectedRevision: 2, method: 'mixed', params: { data: { a: 1, b: { x: 2, y: 3 } } } }), ID_A)
  const m2 = await runtime.action(actionBody(pageA, { requestId: 'idem-mixed', expectedRevision: 2, method: 'mixed', params: { data: { b: { y: 3, x: 2 }, a: 1 } } }), ID_A)
  assert.deepEqual(m2, m1)
  assert.equal(fixture.calls.mixed, 1)
  // 同键不同参数 / 不同方法 → 409 request-id-conflict，不调用 handler、不改状态
  await assert.rejects(() => runtime.action({ ...body, params: { value: 6 } }, ID_A), error => error.code === 'request-id-conflict' && error.status === 409 && error.field === 'requestId')
  await assert.rejects(() => runtime.action({ ...body, method: 'replace', params: { label: 'x' } }, ID_A), error => error.code === 'request-id-conflict' && error.status === 409)
  assert.equal(fixture.calls.add, 1)
  assert.equal(fixture.calls.replace, 0)
  // 同 requestId 在不同页面/不同设备作用域是不同键
  const pageBReceipt = await runtime.action(actionBody(pageB, { requestId: 'idem-1', method: 'add', params: { value: 5 } }), ID_A)
  assert.equal(pageBReceipt.status, 'completed')
  assert.equal(pageBReceipt.revision, 2)
  assert.equal(fixture.calls.add, 2)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-b' }, ID_A)).page.state.remote.count, 5)
  // TTL 到期后仅丢弃回执，保持同页写入去重
  clock += 600 // 距离 first 已 1100ms > 1000ms TTL
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'page-a', requestId: 'idem-1' }, ID_A), { ok: true, found: false, status: 'unknown' })
  await assert.rejects(runtime.action({ ...body, expectedRevision: 2 }, ID_A), {code:'receipt-expired'})
  assert.equal(fixture.calls.add, 2)
  await assert.rejects(runtime.action(body, ID_A), {code:'receipt-expired'})
  // 回执数量上限（2）：依次写入 cap-a / cap-b / cap-c 后，最旧的 cap-a 被淘汰
  let rev = 2
  for (const [requestId, value] of [['cap-a', 11], ['cap-b', 12], ['cap-c', 13]]) {
    const receipt = await runtime.action(actionBody(pageA, { requestId, expectedRevision: rev, method: 'add', params: { value } }), ID_A)
    assert.equal(receipt.status, 'completed')
    rev = receipt.revision
  }
  assert.equal(rev, 5)
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'page-a', requestId: 'cap-a' }, ID_A), { ok: true, found: false, status: 'unknown' })
  assert.equal((await runtime.status({ extensionId: ECHO_ID, pageId: 'page-a', requestId: 'cap-b' }, ID_A)).found, true)
  assert.equal((await runtime.status({ extensionId: ECHO_ID, pageId: 'page-a', requestId: 'cap-c' }, ID_A)).found, true)
  // 容量淘汰后也不允许重复执行
  await assert.rejects(runtime.action(actionBody(pageA, { requestId: 'cap-a', expectedRevision: rev, method: 'add', params: { value: 11 } }), ID_A), {code:'receipt-expired'})
  assert.equal(fixture.calls.add, 5)
  // 停用扩展清理其回执并阻止旧键继续使用
  handle.dispose()
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'page-a', requestId: 'cap-b' }, ID_A), { ok: true, found: false, status: 'unknown' })
})

test('并发与串行：同页 action 串行执行，两个不同请求同修订只有一个成功，另一个 409 并回当前修订', async (t) => {
  const { runtime, fixture } = await setupEcho(t)
  const page = await renderEcho(runtime)
  const first = runtime.action(actionBody(page, { requestId: 'slow-1', expectedRevision: 1, method: 'slowAdd', params: { value: 10, delayMs: 55 } }), ID_A)
  const second = runtime.action(actionBody(page, { requestId: 'slow-2', expectedRevision: 1, method: 'slowAdd', params: { value: 20, delayMs: 20 } }), ID_A)
  const [res1, res2] = await Promise.allSettled([first, second])
  assert.equal(res1.status, 'fulfilled')
  assert.equal(res1.value.status, 'completed')
  assert.equal(res1.value.revision, 2)
  assert.equal(res2.status, 'rejected')
  assert.equal(res2.reason.name, 'RemoteUiError')
  assert.equal(res2.reason.code, 'revision-conflict')
  assert.equal(res2.reason.status, 409)
  assert.equal(res2.reason.details.currentRevision, 2)
  assert.equal(fixture.calls.slowAdd, 1)
  assert.deepEqual(fixture.slowStats(), { activeSlow: 0, maxActiveSlow: 1 })
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: page.pageId }, ID_A)).page.state.remote.count, 10)
  assert.equal((await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1 }, ID_A)).events.length, 1)
  // 后续请求基于最新修订成功
  const third = await runtime.action(actionBody(page, { requestId: 'slow-3', expectedRevision: 2, method: 'slowAdd', params: { value: 30, delayMs: 5 } }), ID_A)
  assert.equal(third.status, 'completed')
  assert.equal(third.revision, 3)
  assert.equal(fixture.calls.slowAdd, 2)
  // 幂等重放在并发场景仍然只执行一次：先完成的请求被重放
  const replay = await runtime.action(actionBody(page, { requestId: 'slow-1', expectedRevision: 1, method: 'slowAdd', params: { value: 10, delayMs: 55 } }), ID_A)
  assert.equal(replay.revision, 2)
  assert.equal(fixture.calls.slowAdd, 2)
  // 不同页面的慢操作不互相阻塞（各自锁）：两个页面并行执行，总耗时远小于串行之和
  const pageB = await renderEcho(runtime)
  const started = Date.now()
  const results = await Promise.all([
    runtime.action(actionBody(page, { requestId: 'par-a', expectedRevision: 3, method: 'slowAdd', params: { value: 40, delayMs: 60 } }), ID_A),
    runtime.action(actionBody(pageB, { requestId: 'par-b', expectedRevision: 1, method: 'slowAdd', params: { value: 50, delayMs: 60 } }), ID_A),
  ])
  const elapsed = Date.now() - started
  assert.deepEqual(results.map(receipt => receipt.status), ['completed', 'completed'])
  assert.ok(elapsed < 115, `不同页面应并行执行，实际耗时 ${elapsed}ms`)
})

test('上下文与隔离：ctx 不含令牌/原始头/ Cookie，context 固定，跨页与跨上下文数据隔离', async (t) => {
  const { runtime, fixture } = await setupEcho(t)
  const pageA = await renderEcho(runtime, { context: { workspaceId: 'ws-a', sessionId: 'sess-1' } }, ID_A)
  const pageB = await renderEcho(runtime, { context: { workspaceId: 'ws-b' } }, ID_A)
  assert.equal(pageA.pageId === pageB.pageId, false)
  assert.deepEqual(pageA.state.remote.context, { workspaceId: 'ws-a', sessionId: 'sess-1' })
  // 开启写入后，页面 A 的修订与状态不影响页面 B
  const addA = await runtime.action(actionBody(pageA, { requestId: 'a-1', method: 'add', params: { value: 3 } }), ID_A)
  assert.equal(addA.revision, 2)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: pageA.pageId }, ID_A)).page.state.remote.count, 3)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: pageB.pageId }, ID_A)).page.state.remote.count, 0)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: pageB.pageId }, ID_A)).page.revision, 1)
  assert.equal((await runtime.events({ extensionId: ECHO_ID, pageId: pageB.pageId, sinceRevision: 1 }, ID_A)).events.length, 0)
  // ctx 内容：只有受控字段 + 受控 emit；不包含 headers/token/cookie/auth；context 与 render 时一致
  const info = await runtime.action(actionBody(pageA, { requestId: 'ctx-1', expectedRevision: 2, method: 'ctxInfo', params: {} }), ID_A)
  assert.equal(info.status, 'completed')
  assert.equal(info.revision, 2)
  assert.equal(info.result.extensionId, ECHO_ID)
  assert.equal(info.result.pageId, pageA.pageId)
  assert.equal(info.result.entry, 'plugins')
  assert.equal(info.result.method, 'ctxInfo')
  assert.equal(info.result.requestId, 'ctx-1')
  assert.deepEqual(info.result.context, { workspaceId: 'ws-a', sessionId: 'sess-1' })
  assert.deepEqual(info.result.capabilities, CAPS_FULL)
  assert.equal(info.result.hasEmit, 'function')
  assert.deepEqual(info.result.suspicious, [])
  assert.deepEqual(info.result.keys.sort(), ['capabilities', 'context', 'emit', 'entry', 'extensionId', 'method', 'pageId', 'requestId', 'signal'].sort())
  // action 不接受 context（未知字段 400），不能临时换上下文
  await assert.rejects(
    () => runtime.action({ ...actionBody(pageA, { requestId: 'ctx-2', expectedRevision: 2, method: 'ctxInfo', params: {} }), context: { workspaceId: 'ws-evil' } }, ID_A),
    error => error.code === 'invalid-request' && error.field === 'context',
  )
  // 刷新页面时更换 context / entry 被拒绝；省略 entry/context 的刷新沿用实例绑定
  await assert.rejects(() => runtime.render({ extensionId: ECHO_ID, pageId: pageA.pageId, context: { workspaceId: 'ws-b' } }, ID_A), error => error.code === 'context-mismatch' && error.status === 400 && error.field === 'context')
  await assert.rejects(() => runtime.render({ extensionId: ECHO_ID, pageId: pageA.pageId, entry: 'settings' }, ID_A), error => error.code === 'page-mismatch' && error.status === 400 && error.field === 'entry')
  const refresh = await runtime.render({ extensionId: ECHO_ID, pageId: pageA.pageId }, ID_A)
  assert.deepEqual(refresh.page.state.remote.context, { workspaceId: 'ws-a', sessionId: 'sess-1' })
  assert.equal(refresh.page.revision, 2)
  assert.equal(fixture.calls.render, 2)
  // 同一设备作用域下另一扩展不能操作本页；重复 render 不重新调用 handler
  const before = fixture.calls.render
  await runtime.render({ extensionId: ECHO_ID, pageId: pageA.pageId }, ID_A)
  assert.equal(fixture.calls.render, before)
  // 不带身份的嵌入调用与 HTTP 本地回退作用域相互隔离
  const localPage = await renderEcho(runtime, {}, null) // null identity → 内嵌 local:embedded 作用域
  await assert.rejects(() => runtime.action(actionBody(localPage), { scope: 'device:phone-a', readOnly: false }), error => error.code === 'page-not-found' && error.status === 404)
  const localInfo = await runtime.action(actionBody(localPage, { requestId: 'ctx-local', method: 'ctxInfo', params: {} }))
  assert.deepEqual(localInfo.result.context, {})
  // context 新页面校验
  await assert.rejects(() => runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL, context: { workspaceId: 'w', profileId: 'p' } }), error => error.code === 'invalid-context' && error.field === 'context.profileId')
  await assert.rejects(() => runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL, context: { sessionId: 42 } }), error => error.code === 'invalid-context')
  await assert.rejects(() => runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL, context: [] }), error => error.code === 'invalid-context')
})

test('emit/ctx.emit：外部 emit 更新所有页面、action 内 emit、emit+remote，以及非法/超限 emit 的全有或全无', async (t) => {
  const { runtime, handle, fixture } = await setupEcho(t, { randomId: makeIdSequence(['page-e1', 'page-e2']) })
  const page1 = await renderEcho(runtime, {}, ID_A)
  const page2 = await renderEcho(runtime, {}, ID_A)
  assert.equal(page1.pageId, 'page-e1')
  // 外部 emit：两个页面各自 rev+1，单次补丁，null 作为显式值保留；不调用任何 handler
  const callsBefore = { ...fixture.calls }
  assert.equal(handle.emit({ count: 42, extra: null }), true)
  assert.deepEqual(fixture.calls, callsBefore)
  for (const pageId of ['page-e1', 'page-e2']) {
    const snapshot = (await runtime.render({ extensionId: ECHO_ID, pageId }, ID_A)).page
    assert.equal(snapshot.revision, 2)
    assert.equal(snapshot.state.remote.count, 42)
    assert.equal(snapshot.state.remote.extra, null)
    assert.equal(snapshot.state.remote.keep, true)
    const events = await runtime.events({ extensionId: ECHO_ID, pageId, sinceRevision: 1 }, ID_A)
    assert.equal(events.events.length, 1)
    assert.deepEqual(events.events[0].changes, { count: 42, extra: null })
    assert.equal(events.events[0].baseRevision, 1)
    assert.equal(events.events[0].revision, 2)
  }
  // 非法 emit 抛稳定错误且完全不改状态/不产生补丁
  for (const [bad, code] of [[null, 'invalid-change'], [[], 'invalid-change'], [{}, 'invalid-change'], [() => {}, 'invalid-change'], [{ bad: () => {} }, 'invalid-json-value'], [{ bad: Number.NaN }, 'invalid-json-value'], [JSON.parse('{"__proto__":{"x":1}}'), 'forbidden-key']]) {
    assert.throws(() => handle.emit(bad), error => error.name === 'RemoteUiError' && error.code === code)
  }
  for (const pageId of ['page-e1', 'page-e2']) {
    const snapshot = (await runtime.render({ extensionId: ECHO_ID, pageId }, ID_A)).page
    assert.equal(snapshot.revision, 2)
    assert.equal(snapshot.state.remote.count, 42)
    assert.equal((await runtime.events({ extensionId: ECHO_ID, pageId, sinceRevision: 2 }, ID_A)).events.length, 0)
  }
  // action 内 ctx.emit：产生补丁并入回执修订（emit 即时生效）
  const emitted = await runtime.action(actionBody(page1, { requestId: 'emit-1', expectedRevision: 2, method: 'emitMe', params: {} }), ID_A)
  assert.equal(emitted.status, 'completed')
  assert.equal(emitted.revision, 3)
  assert.deepEqual(emitted.result, 'ok')
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-e1' }, ID_A)).page.state.remote.tag, 'emitted')
  // 页面 2 与页面 1 同设备、同入口且同上下文，同步到 rev3
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-e2' }, ID_A)).page.revision, 3)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-e2' }, ID_A)).page.state.remote.tag, 'emitted')
  const evEmit = await runtime.events({ extensionId: ECHO_ID, pageId: 'page-e1', sinceRevision: 2 }, ID_A)
  assert.deepEqual(evEmit.events.map(event => [event.baseRevision, event.revision, event.changes]), [[2, 3, { tag: 'emitted' }]])
  // action 内同时 ctx.emit 与返回 remote：emit 即时广播一个补丁，remote 返回后仅作用于当前页面再一个补丁；回执修订为最终值
  const both = await runtime.action(actionBody(page1, { requestId: 'both-1', expectedRevision: 3, method: 'emitAndRemote', params: {} }), ID_A)
  assert.equal(both.status, 'completed')
  assert.equal(both.revision, 5)
  assert.equal(both.result, 'both')
  const snapshotBoth = (await runtime.render({ extensionId: ECHO_ID, pageId: 'page-e1' }, ID_A)).page
  assert.equal(snapshotBoth.revision, 5)
  assert.equal(snapshotBoth.state.remote.part, 'remote')
  // 页面 2 只收到了广播的 emit 部分（rev3→4），没有收到页面 1 的 remote 返回值
  const snapshotPage2AfterBoth = (await runtime.render({ extensionId: ECHO_ID, pageId: 'page-e2' }, ID_A)).page
  assert.equal(snapshotPage2AfterBoth.revision, 4)
  assert.equal(snapshotPage2AfterBoth.state.remote.part, 'emit')
  const evBoth = await runtime.events({ extensionId: ECHO_ID, pageId: 'page-e1', sinceRevision: 3 }, ID_A)
  assert.deepEqual(evBoth.events.map(event => [event.baseRevision, event.revision, event.changes]), [[3, 4, { part: 'emit' }], [4, 5, { part: 'remote' }]])
  // 写方法内 emit + 返回 remote 同样正常（写入 effect 不受影响）；页面 2 从 rev4 开始：emit→5，remote→6
  const emittedWrite = await runtime.action(actionBody(page2, { requestId: 'emit-w', expectedRevision: 4, method: 'emitAndRemote', params: {} }), ID_A)
  assert.equal(emittedWrite.status, 'completed')
  assert.equal(emittedWrite.revision, 6)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-e2' }, ID_A)).page.state.remote.part, 'remote')
  // 页面 1 也收到广播的 emit 部分（rev5→6），但不受页面 2 的 remote 返回值影响
  const snapshotPage1AfterWrite = (await runtime.render({ extensionId: ECHO_ID, pageId: 'page-e1' }, ID_A)).page
  assert.equal(snapshotPage1AfterWrite.revision, 6)
  assert.equal(snapshotPage1AfterWrite.state.remote.part, 'emit')
  // 旧句柄：dispose 后迟到 emit 返回 false 且不改变任何页面
  handle.dispose()
  assert.equal(handle.emit({ count: 999 }), false)
  assert.equal(handle.emit({ count: 999 }), false)
  assert.equal(handle.emit(null), false) // 失效句柄即使参数非法也只 no-op
  await assert.rejects(() => runtime.render({ extensionId: ECHO_ID, pageId: 'page-e1' }, ID_A), error => error.code === 'extension-not-found')
})

test('emit 超限：多页面中任一页面合并后超出快照预算时整体拒绝，不留下部分更新', async (t) => {
  const runtime = await runtimeFor(t, { randomId: makeIdSequence(['big-1', 'big-2']) })
  const chunks = Array.from({ length: 14 }, () => 'x'.repeat(30000)) // ~420 KB，低于 512 KiB
  const handle = runtime.register({
    extensionId: 'test.big:panel',
    name: '大页面',
    version: '1.0.0',
    protocols: [1],
    entries: ['plugins'],
    methods: [],
  }, {
    render() {
      return { meta: { id: 'big', title: '大页面' }, state: { remote: { chunks }, local: {} }, body: { type: 'Text', text: 'big' } }
    },
  })
  const pageA = (await runtime.render({ extensionId: 'test.big:panel' }, ID_A)).page
  const pageB = (await runtime.render({ extensionId: 'test.big:panel' }, ID_B)).page
  assert.equal(pageA.revision, 1)
  assert.equal(pageB.revision, 1)
  const extra = Array.from({ length: 8 }, () => 'y'.repeat(30000)) // +240 KB 超出预算
  assert.throws(() => handle.emit({ extra }), error => error.code === 'snapshot-too-large' && error.status === 413)
  for (const [pageId, device] of [['big-1', ID_A], ['big-2', ID_B]]) {
    const snapshot = (await runtime.render({ extensionId: 'test.big:panel', pageId }, device)).page
    assert.equal(snapshot.revision, 1)
    assert.equal('extra' in snapshot.state.remote, false)
    assert.equal((await runtime.events({ extensionId: 'test.big:panel', pageId, sinceRevision: 1 }, device)).events.length, 0)
  }
  // 单独更新一个很小的键仍然可行
  assert.equal(handle.emit({ extra: 'ok' }), true)
  assert.equal((await runtime.render({ extensionId: 'test.big:panel', pageId: 'big-1' }, ID_A)).page.state.remote.extra, 'ok')
  assert.equal((await runtime.render({ extensionId: 'test.big:panel', pageId: 'big-2' }, ID_B)).page.revision, 2)
})

// ---------------------------------------------------------------------------
// 事件缓冲、长轮询与状态查询
// ---------------------------------------------------------------------------

test('events：sinceRevision 边界、连续补丁、超缓冲 gap 不返回不连续补丁', async (t) => {
  const { runtime } = await setupEcho(t, { eventBufferLimit: 3 })
  const page = await renderEcho(runtime, {}, ID_A)
  // 初始只有快照 rev1，没有补丁
  assert.deepEqual(await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1 }, ID_A), { ok: true, extensionId: ECHO_ID, pageId: page.pageId, revision: 1, events: [] })
  let revision = 1
  for (let value = 1; value <= 4; value += 1) {
    const receipt = await runtime.action(actionBody(page, { requestId: `ev-${value}`, expectedRevision: revision, method: 'add', params: { value } }), ID_A)
    assert.equal(receipt.status, 'completed')
    revision = receipt.revision
  }
  assert.equal(revision, 5)
  // 缓冲上限 3：保留的是 rev3/4/5 的补丁（base 2/3/4），rev1→2 已被淘汰
  const gapOld = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1 }, ID_A)
  assert.equal(gapOld.ok, true)
  assert.equal(gapOld.gap, true)
  assert.deepEqual(gapOld.events, [])
  assert.equal(gapOld.revision, 5)
  const gapZero = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 0 }, ID_A)
  assert.equal(gapZero.gap, true)
  assert.deepEqual(gapZero.events, [])
  // sinceRevision=2 恰好等于仍保留的最旧补丁 baseRevision：返回连续 rev3/4/5
  const ok = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 2 }, ID_A)
  assert.equal(ok.gap, undefined)
  assert.equal(ok.revision, 5)
  assert.deepEqual(ok.events.map(event => [event.baseRevision, event.revision]), [[2, 3], [3, 4], [4, 5]])
  assert.deepEqual(ok.events.map(event => event.changes.count), [2, 3, 4])
  // 应用连续补丁可还原权威快照
  const restored = { ...page.state.remote }
  for (const patch of ok.events) Object.assign(restored, patch.changes)
  assert.deepEqual(restored, (await runtime.render({ extensionId: ECHO_ID, pageId: page.pageId }, ID_A)).page.state.remote)
  // 中间起点/当前起点/超前起点
  const mid = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 3 }, ID_A)
  assert.deepEqual(mid.events.map(event => event.revision), [4, 5])
  assert.deepEqual(await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 5 }, ID_A), { ok: true, extensionId: ECHO_ID, pageId: page.pageId, revision: 5, events: [] })
  const ahead = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 99 }, ID_A)
  assert.equal(ahead.gap, true)
  assert.deepEqual(ahead.events, [])
  assert.equal(ahead.revision, 5)
  // 事件响应是副本：修改它不污染缓冲
  ok.events[0].changes.count = 999
  assert.equal((await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 2 }, ID_A)).events[0].changes.count, 2)
})

test('events 长轮询：无新事件时等待、补丁/超时唤醒、多个等待者、signal 中止与超时清理', async (t) => {
  const { runtime } = await setupEcho(t, { maxWaitMs: 400, randomId: () => 'page-wait' })
  const page = await renderEcho(runtime, {}, ID_A)
  // 已有事件立即返回，不等待
  const t0 = Date.now()
  const immediate = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1, wait: 400 }, ID_A)
  assert.deepEqual(immediate.events, [])
  assert.ok(Date.now() - t0 >= 300 && Date.now() - t0 < 1500, '无新事件时应等待到超时')
  assert.equal(immediate.timeout, true)
  // 两个等待者 + emit 唤醒
  const waiter1 = runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1, wait: 400 }, ID_A)
  const waiter2 = runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 1, wait: 400 }, ID_A)
  await sleep(20)
  // 触发刷新
  const pageReceipt = await runtime.action(actionBody(page, { requestId: 'wake-1', expectedRevision: 1, method: 'add', params: { value: 5 } }), ID_A)
  assert.equal(pageReceipt.revision, 2)
  const [w1, w2] = await Promise.all([waiter1, waiter2])
  for (const w of [w1, w2]) {
    assert.equal(w.ok, true)
    assert.equal(w.revision, 2)
    assert.equal(w.timeout, undefined)
    assert.equal(w.gap, undefined)
    assert.deepEqual(w.events.map(event => [event.baseRevision, event.revision, event.changes.count]), [[1, 2, 5]])
  }
  // 等待期间已过时：当前 revision 已是 2，从 2 等待并注入更晚的补丁
  const waiter3 = runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 2, wait: 400 }, ID_A)
  await sleep(15)
  const secondReceipt = await runtime.action(actionBody(page, { requestId: 'wake-2', expectedRevision: 2, method: 'add', params: { value: 6 } }), ID_A)
  assert.equal(secondReceipt.revision, 3)
  const w3 = await waiter3
  assert.deepEqual(w3.events.map(event => [event.baseRevision, event.revision, event.changes.count]), [[2, 3, 6]])
  // wait 超过 maxWaitMs 被截断为 400ms（不会挂起更久）
  const clampStart = Date.now()
  const clamped = await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 3, wait: 60000 }, ID_A)
  const clampElapsed = Date.now() - clampStart
  assert.equal(clamped.timeout, true)
  assert.deepEqual(clamped.events, [])
  assert.ok(clampElapsed >= 300 && clampElapsed < 2000, `wait 应截断到 maxWaitMs，实际 ${clampElapsed}ms`)
  // wait=0 或缺省：没有新事件立即返回，不挂起
  assert.equal((await runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 3 }, ID_A)).timeout, undefined)
  // signal 中止：拒绝 request-aborted，清理 waiter/timer；之后 emit 不再触碰已中止等待者
  const controller = new AbortController()
  const aborted = runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 3, wait: 400 }, ID_A, { signal: controller.signal })
  await sleep(15)
  controller.abort()
  await assert.rejects(aborted, error => error.name === 'RemoteUiError' && error.code === 'request-aborted')
  await sleep(20)
  const afterAbort = await runtime.action(actionBody(page, { requestId: 'wake-3', expectedRevision: 3, method: 'add', params: { value: 7 } }), ID_A)
  assert.equal(afterAbort.revision, 4)
  // 已中止的 signal 立即拒绝
  await assert.rejects(() => runtime.events({ extensionId: ECHO_ID, pageId: page.pageId, sinceRevision: 4, wait: 100 }, ID_A, { signal: controller.signal }), error => error.code === 'request-aborted')
})

test('status：完整回执查询、未找到/过期/跨设备/跨页不泄露，查询参数校验', async (t) => {
  const P = await protocolReady
  let clock = 5000
  const runtime = await runtimeFor(t, { now: () => clock, requestTtlMs: 2000, randomId: makeIdSequence(['st-a', 'st-b']) })
  const fixture = createEchoFixture(P)
  runtime.register(fixture.manifest, fixture.handlers)
  const pageA = (await runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A)).page
  const pageB = (await runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A)).page
  const completed = await runtime.action(actionBody(pageA, { requestId: 'st-completed', expectedRevision: 1, method: 'add', params: { value: 4 } }), ID_A)
  const rejected = await runtime.action(actionBody(pageA, { requestId: 'st-rejected', expectedRevision: 2, method: 'rejectMe', params: {} }), ID_A)
  const failed = await runtime.action(actionBody(pageA, { requestId: 'st-failed', expectedRevision: 2, method: 'failMe', params: {} }), ID_A)
  for (const receipt of [completed, rejected, failed]) {
    const found = await runtime.status({ extensionId: ECHO_ID, pageId: 'st-a', requestId: receipt.requestId }, ID_A)
    assert.equal(found.ok, true)
    assert.equal(found.found, true)
    assert.deepEqual(found.receipt, receipt)
    // 返回副本
    found.receipt.status = 'mutated'
  }
  assert.equal((await runtime.status({ extensionId: ECHO_ID, pageId: 'st-a', requestId: 'st-completed' }, ID_A)).receipt.status, 'completed')
  // 未找到
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'st-a', requestId: 'st-unknown' }, ID_A), { ok: true, found: false, status: 'unknown' })
  // 同扩展的另一页面、其他设备、未知扩展/页面：都不泄露
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'st-b', requestId: 'st-completed' }, ID_A), { ok: true, found: false, status: 'unknown' })
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'st-a', requestId: 'st-completed' }, ID_B), { ok: true, found: false, status: 'unknown' })
  assert.deepEqual(await runtime.status({ extensionId: 'test.other:panel', pageId: 'st-a', requestId: 'st-completed' }, ID_A), { ok: true, found: false, status: 'unknown' })
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'st-unknown', requestId: 'st-completed' }, ID_A), { ok: true, found: false, status: 'unknown' })
  // 过期
  clock += 2001
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'st-a', requestId: 'st-completed' }, ID_A), { ok: true, found: false, status: 'unknown' })
  // 参数错误
  await assert.rejects(() => runtime.status({ extensionId: ECHO_ID, pageId: 'st-a' }, ID_A), error => error.code === 'missing-parameter' && error.field === 'requestId')
  await assert.rejects(() => runtime.status({ extensionId: ECHO_ID, pageId: 'st-a', requestId: 'bad id' }, ID_A), error => error.code === 'invalid-request-id' && error.field === 'requestId')
  await assert.rejects(() => runtime.status({ pageId: 'st-a', requestId: 'x' }, ID_A), error => error.code === 'missing-parameter' && error.field === 'extensionId')
  await assert.rejects(() => runtime.status({ extensionId: 'Bad', pageId: 'st-a', requestId: 'x' }, ID_A), error => error.code === 'invalid-extension-id')
  await assert.rejects(() => runtime.status({ extensionId: ECHO_ID, requestId: 'x' }, ID_A), error => error.code === 'missing-parameter' && error.field === 'pageId')
  await assert.rejects(() => runtime.status('extensionId=a&extensionId=b&pageId=p&requestId=r', ID_A), error => error.code === 'invalid-query')
})

// ---------------------------------------------------------------------------
// 受控资源
// ---------------------------------------------------------------------------

test('resource：受控二进制、MIME 白名单、大小限制、拒绝路径/URL、通用处理器与归属校验', async (t) => {
  const P = await protocolReady
  const runtime = await runtimeFor(t, { randomId: makeIdSequence(['res-page-1', 'res-page-2', 'res-generic-1']) })
  const render = () => ({ meta: { id: 'assets', title: '资源' }, state: { remote: {} }, body: { type: 'Text', text: 'assets' } })
  runtime.register({
    extensionId: 'test.assets:panel', name: '资源示例', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [],
  }, {
    render,
    resources: {
      'logo.png': () => ({ mime: 'image/png', data: PNG_BYTES }),
      'note.txt': () => ({ mime: 'text/plain; charset=utf-8', data: '你好 resource' }),
      'data.bin': () => ({ mime: 'application/octet-stream', data: new Uint8Array([1, 2, 3]) }),
      'arraybuffer.png': () => {
        const buffer = new ArrayBuffer(3)
        new Uint8Array(buffer).set([9, 8, 7])
        return { mime: 'image/png', data: buffer }
      },
      'too-big.bin': () => ({ mime: 'application/octet-stream', data: Buffer.alloc(262145, 1) }),
      'bad.html': () => ({ mime: 'text/html', data: '<script>alert(1)</script>' }),
      'svg.svg': () => ({ mime: 'image/svg+xml', data: '<svg onload="alert(1)"></svg>' }),
      'bad-data': () => ({ mime: 'image/png', data: 123 }),
      'throw.bin': () => { throw new Error('SECRET file path /etc/passwd') },
      'missing-mime': () => ({ data: Buffer.from([1]) }),
    },
  })
  runtime.register({
    extensionId: 'test.assets:generic', name: '通用资源', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [],
  }, {
    render,
    resource(ctx, resourceId) {
      assert.equal(ctx.extensionId, 'test.assets:generic')
      if (resourceId === 'ok.png') return { mime: 'image/png', data: PNG_BYTES }
      throw new P.RemoteUiError('resource-not-found', '自定义不存在。', { status: 404 })
    },
  })
  const a = (await runtime.render({ extensionId: 'test.assets:panel' }, ID_A)).page
  assert.equal(a.pageId, 'res-page-1')
  const page2 = (await runtime.render({ extensionId: 'test.assets:panel' }, ID_A)).page
  assert.equal(page2.pageId, 'res-page-2')
  const query = (resourceId, pageId = a.pageId) => ({ extensionId: 'test.assets:panel', pageId, resourceId })
  // 有效二进制与大小/类型
  const logo = await runtime.resource(query('logo.png'), ID_A)
  assert.equal(logo.mime, 'image/png')
  assert.equal(logo.cacheControl, 'no-store')
  assert.equal(logo.bytes, PNG_BYTES.length)
  assert.ok(Buffer.isBuffer(logo.data))
  assert.deepEqual([...logo.data], [...PNG_BYTES])
  const note = await runtime.resource(query('note.txt'), ID_A)
  assert.equal(note.mime, 'text/plain; charset=utf-8')
  assert.equal(note.data.toString('utf8'), '你好 resource')
  assert.deepEqual([...(await runtime.resource(query('data.bin'), ID_A)).data], [1, 2, 3])
  assert.deepEqual([...(await runtime.resource(query('arraybuffer.png'), ID_A)).data], [9, 8, 7])
  // 同一扩展的另一个页面也能访问其资源
  assert.equal((await runtime.resource(query('logo.png', 'res-page-2'), ID_A)).bytes, PNG_BYTES.length)
  // 大小上限 256 KiB
  await assert.rejects(() => runtime.resource(query('too-big.bin'), ID_A), error => error.code === 'resource-too-large' && error.status === 413)
  // 危险/不安全 MIME 或非法 data 拒绝
  await assert.rejects(() => runtime.resource(query('bad.html'), ID_A), error => error.code === 'invalid-resource' && error.status === 500)
  await assert.rejects(() => runtime.resource(query('svg.svg'), ID_A), error => error.code === 'invalid-resource')
  await assert.rejects(() => runtime.resource(query('bad-data'), ID_A), error => error.code === 'invalid-resource')
  await assert.rejects(() => runtime.resource(query('missing-mime'), ID_A), error => error.code === 'invalid-resource')
  const thrown = await runtime.resource(query('throw.bin'), ID_A).then(() => null, error => error)
  assert.equal(thrown.code, 'resource-failed')
  assert.equal(thrown.message.includes('SECRET'), false)
  // 未声明资源 / 路径遍历 / 外部 URL / 编码绕过
  await assert.rejects(() => runtime.resource(query('unknown.png'), ID_A), error => error.code === 'resource-not-found' && error.status === 404)
  for (const badId of ['../secret', '..', 'https://evil.example/a.png', 'file:///etc/passwd', 'a/b', 'a\\b', 'logo.png?x=1', 'logo.png#x', '%2e%2e%2fsecret', 'a..b', '', 'x'.repeat(65), 'bad id']) {
    await assert.rejects(() => runtime.resource(query(badId), ID_A), error => error.status === 400 || error.code === 'invalid-resource-id', `resourceId=${badId}`)
  }
  // 归属：不同设备 / 未知页面 / 未知扩展 / 跨扩展页面
  await assert.rejects(() => runtime.resource(query('logo.png'), ID_B), error => error.code === 'page-not-found' && error.status === 404)
  await assert.rejects(() => runtime.resource(query('logo.png', 'res-unknown'), ID_A), error => error.code === 'page-not-found')
  await assert.rejects(() => runtime.resource({ extensionId: 'test.assets:missing', pageId: a.pageId, resourceId: 'logo.png' }, ID_A), error => error.code === 'extension-not-found')
  await assert.rejects(() => runtime.resource({ extensionId: 'test.assets:generic', pageId: a.pageId, resourceId: 'logo.png' }, ID_A), error => error.code === 'page-not-found')
  // 通用 handlers.resource(ctx, resourceId) 回退
  const g = (await runtime.render({ extensionId: 'test.assets:generic' }, ID_A)).page
  const genericOk = await runtime.resource({ extensionId: 'test.assets:generic', pageId: g.pageId, resourceId: 'ok.png' }, ID_A)
  assert.deepEqual([...genericOk.data], [...PNG_BYTES])
  await assert.rejects(() => runtime.resource({ extensionId: 'test.assets:generic', pageId: g.pageId, resourceId: 'missing.png' }, ID_A), error => error.code === 'resource-not-found' && error.message === '自定义不存在。')
})

// ---------------------------------------------------------------------------
// 注册与生命周期
// ---------------------------------------------------------------------------

test('注册校验：重复 ID、handlers 形状、actions 别名、未声明方法不可调用、声明未实现、额外资源不暴露', async (t) => {
  const P = await protocolReady
  const { runtime, fixture } = await setupEcho(t, { randomId: makeIdSequence(['page-life-1', 'page-life-2', 'page-life-3', 'page-life-4', 'page-life-5']) })
  // 重复 ID 不覆盖原注册
  const other = createEchoFixture(P)
  assert.throws(() => runtime.register(fixture.manifest, other.handlers), error => error.name === 'RemoteUiError' && error.code === 'duplicate-extension' && error.status === 409)
  const page = (await runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A)).page
  await runtime.action(actionBody(page, { requestId: 'dup-echo', method: 'echo', params: { text: 'original' } }), ID_A)
  assert.equal(fixture.calls.echo, 1)
  assert.equal(other.calls.echo, 0)
  // handlers 形状
  const simpleManifest = { extensionId: 'test.simple:panel', name: '简单', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [{ id: 'ping', effect: 'read', params: {} }] }
  const simpleRender = () => ({ meta: { id: 'x', title: 'X' }, state: { remote: {} }, body: { type: 'Text', text: 'x' } })
  for (const handlers of [null, undefined, [], 'x', {}, { render: 'no' }, { render: simpleRender, methods: null }, { render: simpleRender, methods: [] }, { render: simpleRender, methods: { ping: 'no' } }, { render: simpleRender, actions: { ping: 1 } }, { render: simpleRender, methods: { ping() {} }, actions: { ping() {} } }, { render: simpleRender, resources: [] }, { render: simpleRender, resources: { '../x': () => ({}) } }, { render: simpleRender, resources: { 'a..b': () => ({}) } }, { render: simpleRender, resources: { ok: 'no' } }, { render: simpleRender, resource: 'no' }]) {
    assert.throws(() => runtime.register({ ...simpleManifest, extensionId: 'test.badhandlers:panel' }, handlers), error => error.name === 'RemoteUiError' && error.code === 'invalid-handlers', `handlers=${String(handlers)}`)
  }
  // actions 别名可用
  let aliasCalls = 0
  const aliasHandle = runtime.register({ ...simpleManifest, extensionId: 'test.alias:panel' }, {
    render: simpleRender,
    actions: { ping(ctx, params) { aliasCalls += 1; assert.deepEqual(params, {}); return { pong: true, method: ctx.method } } },
  })
  const aliasPage = (await runtime.render({ extensionId: 'test.alias:panel' }, ID_A)).page
  const aliasReceipt = await runtime.action({ extensionId: 'test.alias:panel', pageId: aliasPage.pageId, requestId: 'alias-1', expectedRevision: 1, method: 'ping', params: {} }, ID_A)
  assert.equal(aliasReceipt.status, 'completed')
  assert.deepEqual(aliasReceipt.result, { pong: true, method: 'ping' })
  assert.equal(aliasCalls, 1)
  // 未在清单声明但 handler 中存在的方法：不可调用、不执行
  let undeclaredCalls = 0
  runtime.register({ ...simpleManifest, extensionId: 'test.extra:panel' }, {
    render: simpleRender,
    methods: { ping() { return {} }, secret() { undeclaredCalls += 1; return { secret: true } } },
  })
  const extraPage = (await runtime.render({ extensionId: 'test.extra:panel' }, ID_A)).page
  await assert.rejects(() => runtime.action({ extensionId: 'test.extra:panel', pageId: extraPage.pageId, requestId: 'x-1', expectedRevision: 1, method: 'secret', params: {} }, ID_A), error => error.code === 'unknown-method' && error.status === 404)
  assert.equal(undeclaredCalls, 0)
  // 清单声明但未提供 handler：注册成功，调用时明确 500 method-unavailable，仍不执行任何东西
  runtime.register({ ...simpleManifest, extensionId: 'test.unimpl:panel', methods: [{ id: 'todo', effect: 'read', params: {} }] }, { render: simpleRender })
  const unimplPage = (await runtime.render({ extensionId: 'test.unimpl:panel' }, ID_A)).page
  await assert.rejects(() => runtime.action({ extensionId: 'test.unimpl:panel', pageId: unimplPage.pageId, requestId: 'x-2', expectedRevision: 1, method: 'todo', params: {} }, ID_A), error => error.code === 'method-unavailable' && error.status === 500)
  // 第三方不能自报 builtin 来源
  assert.throws(() => runtime.register({ ...simpleManifest, extensionId: 'test.spoof:panel' }, { render: simpleRender, methods: { ping() { return {} } } }, { source: 'builtin' }), error => error.code === 'invalid-source' && error.status === 403)
  assert.throws(() => runtime.register({ ...simpleManifest, extensionId: 'test.spoof2:panel' }, { render: simpleRender, methods: { ping() { return {} } } }, { source: 'other' }), error => error.code === 'invalid-source' && error.status === 400)
  const listed = await runtime.list()
  assert.equal(listed.extensions.some(ext => ext.extensionId === 'test.spoof:panel'), false)
  assert.equal(listed.extensions.every(ext => ext.source === 'plugin'), true)
  // owner:'builtin' 的运行时普通注册默认为 builtin（可信宿主自建场景）
  const builtinOwnerRuntime = await runtimeFor(t, { owner: 'builtin' })
  builtinOwnerRuntime.register({ ...simpleManifest, extensionId: 'test.trusted:panel' }, { render: simpleRender, methods: { ping() { return {} } } })
  assert.equal((await builtinOwnerRuntime.list()).extensions[0].source, 'builtin')
  aliasHandle.dispose()
  aliasHandle.dispose() // 幂等
})

test('生命周期：handle.dispose 移除列表、失效页面/旧句柄/等待者；重注册后旧句柄不能影响新注册', async (t) => {
  const P = await protocolReady
  const runtime = await runtimeFor(t, { randomId: makeIdSequence(['page-old', 'page-new', 'page-new2']) })
  const oldFixture = createEchoFixture(P)
  const oldHandle = runtime.register(oldFixture.manifest, oldFixture.handlers)
  const oldPage = (await runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A)).page
  assert.equal(oldPage.pageId, 'page-old')
  // 挂起等待者，随后 dispose 应取消它
  const waiting = runtime.events({ extensionId: ECHO_ID, pageId: 'page-old', sinceRevision: 1, wait: 5000 }, ID_A)
  await sleep(20)
  oldHandle.dispose()
  await assert.rejects(waiting, error => error.name === 'RemoteUiError' && error.code === 'page-not-found' && error.status === 404)
  // 再次 dispose 幂等
  oldHandle.dispose()
  // 列表移除、旧 page/action/emit 失效
  const listed = await runtime.list()
  assert.equal(listed.extensions.some(ext => ext.extensionId === ECHO_ID), false)
  await assert.rejects(() => runtime.manifest(ECHO_ID), error => error.code === 'extension-not-found')
  await assert.rejects(() => runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A), error => error.code === 'extension-not-found')
  await assert.rejects(() => runtime.action(actionBody(oldPage, { requestId: 'old-act' }), ID_A), error => error.code === 'extension-not-found' && error.status === 404)
  await assert.rejects(() => runtime.events({ extensionId: ECHO_ID, pageId: 'page-old', sinceRevision: 1 }, ID_A), error => error.code === 'extension-not-found')
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'page-old', requestId: 'old-act' }, ID_A), { ok: true, found: false, status: 'unknown' })
  assert.equal(oldHandle.emit({ count: 99 }), false)
  assert.equal(oldHandle.emit({}), false)
  // 重注册同一 ID（新代次）：新页面/新句柄正常，旧句柄彻底无效
  const newFixture = createEchoFixture(P)
  const newHandle = runtime.register(newFixture.manifest, newFixture.handlers)
  assert.notEqual(newHandle, oldHandle)
  const newPage = (await runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A)).page
  assert.equal(newPage.pageId, 'page-new')
  assert.equal(newPage.revision, 1)
  // 旧 pageId 仍不可用；旧 emit/dispose 不影响新注册；新句柄 emit 只作用于新页面
  await assert.rejects(() => runtime.action(actionBody(oldPage, { requestId: 'old-act-2' }), ID_A), error => error.code === 'page-not-found' && error.status === 404)
  assert.equal(oldHandle.emit({ count: 99 }), false)
  oldHandle.dispose()
  assert.equal((await runtime.list()).extensions.filter(ext => ext.extensionId === ECHO_ID).length, 1)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-new' }, ID_A)).page.state.remote.count, 0)
  assert.equal(newHandle.emit({ count: 8 }), true)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'page-new' }, ID_A)).page.state.remote.count, 8)
  // 新页面 action 正常
  const receipt = await runtime.action(actionBody(newPage, { requestId: 'new-act', expectedRevision: 2, method: 'add', params: { value: 3 } }), ID_A)
  assert.equal(receipt.status, 'completed')
  assert.equal(receipt.revision, 3)
  assert.equal(newFixture.calls.add, 1)
  assert.equal(oldFixture.calls.add, 0)
  // 旧请求的缓存在旧扩展上，不会串到新注册
  assert.deepEqual(await runtime.status({ extensionId: ECHO_ID, pageId: 'page-new', requestId: 'old-act' }, ID_A), { ok: true, found: false, status: 'unknown' })
  newHandle.dispose()
})

test('runtime.dispose：清空列表、所有入口返回 runtime-disposed、取消等待者、旧句柄失效且幂等', async (t) => {
  const P = await protocolReady
  const runtime = await runtimeFor(t, { randomId: () => 'page-d', now: () => Date.UTC(2026, 0, 1) })
  const fixture = createEchoFixture(P)
  const handle = runtime.register(fixture.manifest, fixture.handlers)
  const page = (await runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A)).page
  const waiting = runtime.events({ extensionId: ECHO_ID, pageId: 'page-d', sinceRevision: 1, wait: 5000 }, ID_A)
  await sleep(20)
  runtime.dispose()
  await assert.rejects(waiting, error => error.name === 'RemoteUiError' && error.code === 'runtime-disposed' && error.status === 410)
  assert.equal(runtime.disposed, true)
  assert.equal(handle.emit({ count: 1 }), false)
  handle.dispose() // no-op
  assert.deepEqual(await runtime.list(), { ok: true, schema: 'remote-ui', protocol: 'dsh-remote-extensions', versions: [1], extensions: [], generatedAt: '2026-01-01T00:00:00.000Z' })
  const disposedChecks = [
    () => runtime.manifest(ECHO_ID),
    () => runtime.render({ extensionId: ECHO_ID }),
    () => runtime.action(actionBody(page, { requestId: 'd-after' }), ID_A),
    () => runtime.events({ extensionId: ECHO_ID, pageId: 'page-d', sinceRevision: 1 }, ID_A),
    () => runtime.status({ extensionId: ECHO_ID, pageId: 'page-d', requestId: 'x' }, ID_A),
    () => runtime.resource({ extensionId: ECHO_ID, pageId: 'page-d', resourceId: 'logo.png' }, ID_A),
  ]
  for (const call of disposedChecks) {
    await assert.rejects(call, error => error.name === 'RemoteUiError' && error.code === 'runtime-disposed' && error.status === 410)
  }
  assert.throws(() => runtime.register(fixture.manifest, fixture.handlers), error => error.name === 'RemoteUiError' && error.code === 'runtime-disposed' && error.status === 410)
  const { registerBuiltinExtensions } = await extensionsReady
  assert.throws(() => registerBuiltinExtensions(runtime), error => error.code === 'runtime-disposed' && error.status === 410)
  runtime.dispose() // 幂等
})

// ---------------------------------------------------------------------------
// 渲染输出校验与权限扩展点
// ---------------------------------------------------------------------------

test('render 输出校验：handler 抛错脱敏、非法页面/非法绑定/原型污染/超预算均为 500 且不创建页面', async (t) => {
  const P = await protocolReady
  const runtime = await runtimeFor(t, { randomId: makeIdSequence(['bad-1', 'bad-2', 'bad-3', 'bad-4', 'bad-5', 'bad-6', 'bad-7', 'bad-8']) })
  const minimal = { meta: { id: 'x', title: 'X', entry: 'plugins' }, state: { remote: {} }, body: { type: 'Text', text: 'x' } }
  const registerRender = (id, render) => runtime.register({ extensionId: id, name: '坏渲染', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [] }, { render })
  registerRender('test.bad:throw', () => { const error = new Error('SECRET render stack'); error.stack = 'SECRET stack'; throw error })
  registerRender('test.bad:remote', () => { throw new P.RemoteUiError('render-denied', '扩展拒绝渲染', { status: 403 }) })
  registerRender('test.bad:component', () => ({ ...minimal, body: { type: 'Nope' } }))
  registerRender('test.bad:binding', () => ({ ...minimal, body: { type: 'Text', text: '{{constructor.constructor("x")()}}' } }))
  registerRender('test.bad:proto', () => ({ ...minimal, body: JSON.parse('{"type":"Text","text":"x","__proto__":{"polluted":true}}') }))
  registerRender('test.bad:entry', () => ({ ...minimal, meta: { id: 'x', title: 'X', entry: 'settings' } }))
  registerRender('test.bad:null', () => null)
  registerRender('test.big:render', () => ({ ...minimal, state: { remote: { chunks: Array.from({ length: 20 }, () => 'y'.repeat(30000)) } } }))
  const cases = [
    ['test.bad:throw', 'handler-failed', 500],
    ['test.bad:remote', 'render-denied', 403],
    ['test.bad:component', 'handler-invalid-output', 500],
    ['test.bad:binding', 'handler-invalid-output', 500],
    ['test.bad:proto', 'handler-invalid-output', 500],
    ['test.bad:entry', 'handler-invalid-output', 500],
    ['test.bad:null', 'handler-invalid-output', 500],
    ['test.big:render', 'snapshot-too-large', 500],
  ]
  for (const [extensionId, code, status] of cases) {
    const error = await runtime.render({ extensionId, capabilities: [] }).then(() => null, caught => caught)
    assert.ok(error, `${extensionId} 应失败`)
    assert.equal(error.name, 'RemoteUiError')
    assert.equal(error.code, code, extensionId)
    assert.equal(error.status, status, extensionId)
    const serialized = JSON.stringify({ code: error.code, message: error.message, field: error.field, details: error.details })
    assert.equal(serialized.includes('SECRET'), false, `${extensionId} 不应泄露内部栈/秘密`)
    assert.equal(serialized.includes('stack'), false)
  }
  assert.equal({}.polluted, undefined)
  // 所有失败渲染都没有留下页面（随机 ID 生成的页面不可达）
  for (const id of ['bad-1', 'bad-2', 'bad-3', 'bad-4', 'bad-5', 'bad-6', 'bad-7', 'bad-8']) {
    // 这些 ID 所属扩展没有成功页面；用 render 已有 pageId 应 page-not-found（对已注册扩展）或 extension-not-found
    const ext = id === 'bad-1' ? 'test.bad:throw' : id === 'bad-2' ? 'test.bad:remote' : id === 'bad-3' ? 'test.bad:component' : id === 'bad-4' ? 'test.bad:binding' : id === 'bad-5' ? 'test.bad:proto' : id === 'bad-6' ? 'test.bad:entry' : id === 'bad-7' ? 'test.bad:null' : 'test.big:render'
    await assert.rejects(() => runtime.render({ extensionId: ext, pageId: id }, ID_A), error => error.code === 'page-not-found' && error.status === 404)
  }
  // 失败不阻止后续成功；list 仍只列出已注册扩展
  assert.equal((await runtime.list()).extensions.length, 8)
})

test('authorize 扩展点：list 按扩展过滤、其余操作 403 permission-denied、只读写不可被绕过、异常脱敏', async (t) => {
  const P = await protocolReady
  const seen = []
  const runtime = await runtimeFor(t, {
    randomId: makeIdSequence(['auth-page-1', 'auth-page-2', 'auth-hidden', 'auth-denied']),
    authorize: async request => {
      seen.push({ action: request.action, scope: request.identity.scope, readOnly: request.identity.readOnly, extensionId: request.extensionId, method: request.method, effect: request.effect, resourceId: request.resourceId })
      if (request.action === 'list') return request.extensionId !== 'test.hidden:panel'
      if (request.action === 'manifest' && request.extensionId === 'test.denied:panel') return false
      if (request.action === 'render' && request.extensionId === 'test.denied:panel') return false
      if (request.action === 'action' && request.method === 'replace') return { allow: false, reason: '策略禁止替换' }
      if (request.action === 'events' && request.extensionId === 'test.hidden:panel') return false
      return true
    },
  })
  const fixture = createEchoFixture(P)
  runtime.register(fixture.manifest, fixture.handlers)
  const simpleRender = () => ({ meta: { id: 'x', title: 'X' }, state: { remote: {} }, body: { type: 'Text', text: 'x' } })
  runtime.register({ extensionId: 'test.hidden:panel', name: '隐藏', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [] }, { render: simpleRender })
  runtime.register({ extensionId: 'test.denied:panel', name: '拒绝', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [] }, { render: simpleRender })
  // list：hidden 被过滤，其余可见；不发业务 handler
  const listed = await runtime.list({ scope: 'device:phone-a', readOnly: false })
  assert.deepEqual(listed.extensions.map(ext => ext.extensionId).sort(), [ECHO_ID, 'test.denied:panel'].sort())
  assert.ok(seen.some(entry => entry.action === 'list' && entry.extensionId === 'test.hidden:panel' && entry.scope === 'device:phone-a'))
  // denied 扩展的 manifest/render 403
  await assert.rejects(() => runtime.manifest('test.denied:panel', ID_A), error => error.code === 'permission-denied' && error.status === 403)
  await assert.rejects(() => runtime.render({ extensionId: 'test.denied:panel' }, ID_A), error => error.code === 'permission-denied' && error.status === 403)
  // hidden 扩展 render 允许（authorize 只针对 list/events 拒绝该扩展），events 被拒
  const page = (await runtime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A)).page
  // action replace 被策略拒绝：403，不调用 handler，状态/修订不变
  await assert.rejects(() => runtime.action(actionBody(page, { requestId: 'auth-r1', method: 'replace', params: { label: 'x' } }), ID_A), error => error.code === 'permission-denied' && error.status === 403)
  assert.equal(fixture.calls.replace, 0)
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: page.pageId }, ID_A)).page.revision, 1)
  // 允许的 read 方法正常
  const echo = await runtime.action(actionBody(page, { requestId: 'auth-e1', method: 'echo', params: { text: 'ok' } }), ID_A)
  assert.equal(echo.status, 'completed')
  // authorize 收到的身份/操作元数据正确，且 action 描述包含 method/effect/pageId/entry/context；没有 headers/token
  const actionSeen = seen.filter(entry => entry.action === 'action')
  assert.ok(actionSeen.some(entry => entry.method === 'replace' && entry.effect === 'write' && entry.scope === 'device:phone-a' && entry.readOnly === false))
  assert.ok(actionSeen.some(entry => entry.method === 'echo' && entry.effect === 'read'))
  assert.equal(actionSeen.some(entry => Object.keys(entry).some(key => /header|token|cookie/i.test(key))), false)
  // 只读设备的写请求返回 read-only-device，不会因为 authorize 返回 true 而被放行
  const roRuntime = await runtimeFor(t, { randomId: () => 'ro-page', authorize: () => true })
  const roFixture = createEchoFixture(P)
  roRuntime.register(roFixture.manifest, roFixture.handlers)
  const roPage = (await roRuntime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A_RO)).page
  await assert.rejects(() => roRuntime.action(actionBody(roPage, { requestId: 'ro-w', method: 'add', params: { value: 2 } }), ID_A_RO), error => error.code === 'read-only-device' && error.status === 403)
  await assert.rejects(() => roRuntime.action(actionBody(roPage, { requestId: 'ro-r', method: 'replace', params: { label: 'x' } }), ID_A_RO), error => error.code === 'read-only-device' && error.status === 403)
  assert.equal(roFixture.calls.add, 0)
  assert.equal(roFixture.calls.replace, 0)
  // authorize 抛普通异常：500 authorize-failed，不泄露原因
  const brokenRuntime = await runtimeFor(t, { authorize: () => { throw new Error('SECRET policy stack') } })
  const brokenFixture = createEchoFixture(P)
  brokenFixture.handlers.resources = { 'logo.png': () => ({ mime: 'image/png', data: PNG_BYTES }) }
  brokenRuntime.register(brokenFixture.manifest, brokenFixture.handlers)
  for (const call of [
    () => brokenRuntime.list(ID_A),
    () => brokenRuntime.manifest(ECHO_ID, ID_A),
    () => brokenRuntime.render({ extensionId: ECHO_ID, capabilities: CAPS_FULL }, ID_A),
  ]) {
    const error = await call().then(() => null, caught => caught)
    assert.equal(error.code, 'authorize-failed')
    assert.equal(error.status, 500)
    assert.equal(error.message.includes('SECRET'), false)
  }
  // 返回非布尔/非 {allow:boolean} 的值按拒绝处理（安全默认）
  const oddRuntime = await runtimeFor(t, { authorize: () => ({ allow: 'yes' }) })
  oddRuntime.register({ extensionId: 'test.odd:panel', name: '异常策略', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [] }, { render: simpleRender })
  await assert.rejects(() => oddRuntime.render({ extensionId: 'test.odd:panel' }, ID_A), error => error.code === 'permission-denied')
})

// ---------------------------------------------------------------------------
// HTTP 线约定
// ---------------------------------------------------------------------------

test('HTTP 线：发现→render→action→events→status 全链路、响应头、只读写拒绝、跨设备不泄露', async (t) => {
  const P = await protocolReady
  const runtime = await runtimeFor(t, { randomId: makeIdSequence(['http-page-1', 'http-page-2']) })
  const fixture = createEchoFixture(P)
  const handle = runtime.register(fixture.manifest, fixture.handlers)
  const server = await serve(t, runtime)

  // 发现（带网关身份头）
  const list = await request(server, '/list', { headers: PHONE_A })
  assert.equal(list.status, 200)
  assert.equal(list.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(list.headers.get('cache-control'), 'no-store')
  assert.equal(list.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(list.json.ok, true)
  assert.equal(list.json.schema, 'remote-ui')
  assert.equal(list.json.protocol, 'dsh-remote-extensions')
  assert.deepEqual(list.json.versions, [1])
  assert.ok(!Number.isNaN(Date.parse(list.json.generatedAt)))
  const listed = list.json.extensions.find(ext => ext.extensionId === ECHO_ID)
  assert.equal(listed.source, 'plugin')
  assert.deepEqual(listed.required, ['layout.basic', 'display.stat', 'action.call'])
  assert.deepEqual(listed.permissions, ['echo.read', 'echo.write'])
  assert.equal(listed.available, true)
  assert.equal(fixture.calls.render, 0)

  // manifest 查询
  const man = await request(server, `/manifest?extensionId=${encodeURIComponent(ECHO_ID)}`, { headers: PHONE_A })
  assert.equal(man.status, 200)
  assert.deepEqual(man.json, await runtime.manifest(ECHO_ID, ID_A))

  // render：能力协商
  const renderBody = { extensionId: ECHO_ID, entry: 'plugins', protocolVersion: 1, capabilities: CAPS_FULL, context: { workspaceId: 'ws-http', sessionId: 'sess-http' } }
  const rendered = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: renderBody })
  assert.equal(rendered.status, 200)
  assert.equal(rendered.headers.get('cache-control'), 'no-store')
  assert.equal(rendered.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(rendered.json.ok, true)
  const page = rendered.json.page
  assert.equal(page.schema, 'remote-ui')
  assert.equal(page.version, 1)
  assert.equal(page.extensionId, ECHO_ID)
  assert.equal(page.pageId, 'http-page-1')
  assert.equal(page.revision, 1)
  assert.deepEqual(page.meta, { id: 'overview', title: '回显示例', entry: 'plugins', subtitle: '合成夹具' })
  assert.equal(page.theme.accent, '$primary')
  assert.deepEqual(page.state.remote.context, { workspaceId: 'ws-http', sessionId: 'sess-http' })
  assert.equal(page.state.local.details, false)
  assert.equal(fixture.calls.render, 1)
  // 刷新已有实例：也要求能力满足；不重新 render；跨设备/跨扩展 404
  const refreshed = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: { ...renderBody, pageId: page.pageId } })
  assert.equal(refreshed.status, 200)
  assert.deepEqual(refreshed.json.page, page)
  assert.equal(fixture.calls.render, 1)
  const crossRender = await request(server, '/render', { method: 'POST', headers: PHONE_B, body: { ...renderBody, pageId: page.pageId } })
  assert.equal(crossRender.status, 404)
  assert.equal(crossRender.json.code, 'page-not-found')

  // action：read 方法不推进修订
  const echo = await request(server, '/action', {
    method: 'POST', headers: { ...PHONE_A, cookie: 'session=SECRET-COOKIE', authorization: 'Bearer SECRET-TOKEN', 'x-custom-token': 'SECRET-HEADER' },
    body: actionBody(page, { requestId: 'http-echo', method: 'echo', params: { text: 'via-http' } }),
  })
  assert.equal(echo.status, 200)
  assert.equal(echo.headers.get('cache-control'), 'no-store')
  assert.equal(echo.json.status, 'completed')
  assert.equal(echo.json.revision, 1)
  assert.deepEqual(echo.json.result, { text: 'via-http', echoedBy: 'echo' })

  // action：写方法 → 回执 + 补丁 + 修订
  const add1 = await request(server, '/action', { method: 'POST', headers: { ...PHONE_A, cookie: 'session=SECRET' }, body: actionBody(page, { requestId: 'http-add-1', expectedRevision: 1, method: 'add', params: { value: 7 } }) })
  assert.equal(add1.status, 200)
  assert.deepEqual(add1.json, { ok: true, requestId: 'http-add-1', extensionId: ECHO_ID, pageId: 'http-page-1', status: 'completed', revision: 2, result: { value: 7 } })
  // ctxInfo 确认不泄露 Cookie/Authorization/自定义头，context 固定，capabilities 透传
  const ctxResp = await request(server, '/action', { method: 'POST', headers: { ...PHONE_A, cookie: 'session=SECRET', authorization: 'Bearer SECRET', 'x-dsh-token': 'SECRET' }, body: actionBody(page, { requestId: 'http-ctx', expectedRevision: 2, method: 'ctxInfo', params: {} }) })
  assert.equal(ctxResp.status, 200)
  assert.equal(ctxResp.json.status, 'completed')
  assert.deepEqual(ctxResp.json.result.context, { workspaceId: 'ws-http', sessionId: 'sess-http' })
  assert.deepEqual(ctxResp.json.result.capabilities, CAPS_FULL)
  assert.deepEqual(ctxResp.json.result.suspicious, [])
  assert.equal(ctxResp.text.includes('SECRET'), false)
  assert.equal(ctxResp.text.includes('cookie'), false)
  // HTTP 重放同 requestId：返回缓存回执，不重复执行
  const replay = await request(server, '/action', { method: 'POST', headers: PHONE_A, body: actionBody(page, { requestId: 'http-add-1', expectedRevision: 1, method: 'add', params: { value: 7 } }) })
  assert.equal(replay.status, 200)
  assert.deepEqual(replay.json, add1.json)
  assert.equal(fixture.calls.add, 1)
  // 冲突 requestId
  const conflictReq = await request(server, '/action', { method: 'POST', headers: PHONE_A, body: actionBody(page, { requestId: 'http-add-1', expectedRevision: 2, method: 'add', params: { value: 8 } }) })
  assert.equal(conflictReq.status, 409)
  assert.equal(conflictReq.json.code, 'request-id-conflict')
  // 旧修订
  const stale = await request(server, '/action', { method: 'POST', headers: PHONE_A, body: actionBody(page, { requestId: 'http-stale', expectedRevision: 1, method: 'add', params: { value: 9 } }) })
  assert.equal(stale.status, 409)
  assert.equal(stale.json.code, 'revision-conflict')
  assert.equal(stale.json.currentRevision, 2)
  // 业务拒绝/失败为 200 回执
  const rejected = await request(server, '/action', { method: 'POST', headers: PHONE_A, body: actionBody(page, { requestId: 'http-reject', expectedRevision: 2, method: 'rejectMe', params: {} }) })
  assert.equal(rejected.status, 200)
  assert.equal(rejected.json.status, 'rejected')
  assert.deepEqual(rejected.json.error, { code: 'not-allowed', message: '暂不允许' })
  const failed = await request(server, '/action', { method: 'POST', headers: PHONE_A, body: actionBody(page, { requestId: 'http-fail', expectedRevision: 2, method: 'throwMe', params: {} }) })
  assert.equal(failed.status, 200)
  assert.equal(failed.json.status, 'failed')
  assert.deepEqual(failed.json.error, { code: 'handler-failed', message: '操作执行失败。' })
  assert.equal(failed.text.includes('SECRET'), false)

  // events：从 rev1 获取两个补丁（add 1→2；ctxInfo 无补丁）
  const events = await request(server, `/events?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-1&sinceRevision=1&wait=0`, { headers: PHONE_A })
  assert.equal(events.status, 200)
  assert.equal(events.headers.get('cache-control'), 'no-store')
  assert.equal(events.json.ok, true)
  assert.equal(events.json.extensionId, ECHO_ID)
  assert.equal(events.json.pageId, 'http-page-1')
  assert.equal(events.json.revision, 2)
  assert.equal(events.json.events.length, 1)
  assert.deepEqual(events.json.events[0], { type: 'state.patch', extensionId: ECHO_ID, pageId: 'http-page-1', baseRevision: 1, revision: 2, changes: { count: 7 } })
  // status：完整回执、未知、跨设备不泄露
  const status = await request(server, `/status?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-1&requestId=http-add-1`, { headers: PHONE_A })
  assert.equal(status.status, 200)
  assert.deepEqual(status.json, { ok: true, found: true, receipt: add1.json })
  const rejectedStatus = await request(server, `/status?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-1&requestId=http-reject`, { headers: PHONE_A })
  assert.equal(rejectedStatus.json.found, true)
  assert.equal(rejectedStatus.json.receipt.status, 'rejected')
  const unknownStatus = await request(server, `/status?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-1&requestId=http-unknown`, { headers: PHONE_A })
  assert.deepEqual(unknownStatus.json, { ok: true, found: false, status: 'unknown' })
  const crossStatus = await request(server, `/status?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-1&requestId=http-add-1`, { headers: PHONE_B })
  assert.equal(crossStatus.status, 200)
  assert.deepEqual(crossStatus.json, { ok: true, found: false, status: 'unknown' })
  // 跨设备 action/events → 404 page-not-found（与未知页面一致）
  const crossAction = await request(server, '/action', { method: 'POST', headers: PHONE_B, body: actionBody(page, { requestId: 'cross-1', expectedRevision: 2, method: 'echo', params: { text: 'x' } }) })
  assert.equal(crossAction.status, 404)
  assert.equal(crossAction.json.code, 'page-not-found')
  const crossEvents = await request(server, `/events?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-1&sinceRevision=1`, { headers: PHONE_B })
  assert.equal(crossEvents.status, 404)
  assert.equal(crossEvents.json.code, 'page-not-found')
  assert.equal((await runtime.render({ extensionId: ECHO_ID, pageId: 'http-page-1' }, ID_A)).page.revision, 2)

  // 只读设备（同一设备作用域的只读头）：可读/可 render，write 方法 403 read-only-device
  const roRead = await request(server, '/action', { method: 'POST', headers: PHONE_A_RO, body: actionBody(page, { requestId: 'http-ro-read', expectedRevision: 2, method: 'echo', params: { text: 'readonly' } }) })
  assert.equal(roRead.status, 200)
  assert.equal(roRead.json.status, 'completed')
  const roWrite = await request(server, '/action', { method: 'POST', headers: PHONE_A_RO, body: actionBody(page, { requestId: 'http-ro-write', expectedRevision: 2, method: 'replace', params: { label: 'x' } }) })
  assert.equal(roWrite.status, 403)
  assert.equal(roWrite.json.ok, false)
  assert.equal(roWrite.json.code, 'read-only-device')
  assert.equal(roWrite.headers.get('cache-control'), 'no-store')
  assert.equal(fixture.calls.replace, 0)
  const roRender = await request(server, '/render', { method: 'POST', headers: PHONE_A_RO, body: { ...renderBody, pageId: page.pageId } })
  assert.equal(roRender.status, 200)
  assert.equal(roRender.json.page.revision, 2)
  const statusReadOnly = await request(server, `/status?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-1&requestId=http-add-1`, { headers: PHONE_A_RO })
  assert.equal(statusReadOnly.json.found, true)
  // 第二个页面与第一页面隔离
  const rendered2 = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: renderBody })
  assert.equal(rendered2.status, 200)
  assert.equal(rendered2.json.page.pageId, 'http-page-2')
  const events2 = await request(server, `/events?extensionId=${encodeURIComponent(ECHO_ID)}&pageId=http-page-2&sinceRevision=1`, { headers: PHONE_A })
  assert.equal(events2.json.events.length, 0)
  handle.dispose()
})

test('HTTP 线：路径容错、404/405、Content-Type、非法 JSON、请求体 64 KiB 边界、未知字段与查询参数校验', async (t) => {
  const P = await protocolReady
  const runtime = await runtimeFor(t, { randomId: () => 'http-check-page' })
  runtime.register(createEchoFixture(P).manifest, createEchoFixture(P).handlers)
  const server = await serve(t, runtime)

  // 路径：完整网关前缀、剥掉前缀、任意前缀后缀均可用
  for (const path of [`${server.base}/list`, `${server.origin}/api/extensions/list`, `${server.origin}/some/prefix/api/extensions/list`, `${server.base}/list/`]) {
    const res = await request(server, path, { headers: PHONE_A })
    assert.equal(res.status, 200, path)
    assert.equal(res.json.ok, true)
  }
  // 缺失身份头：仅回退到内嵌作用域，list 仍可用；非法头拒绝
  assert.equal((await request(server, '/list')).status, 200)
  // 网关 device id 允许下划线/连字符/点/冒号（gateway.js remoteExtensionScope 语法）
  for (const device of ['device:dev_abc-123', 'device:abc.def:ghi', 'shared:shared', 'admin:admin']) {
    const res = await request(server, '/list', { headers: { 'x-dsh-remote-ext-device': device, 'x-dsh-remote-ext-readonly': '0' } })
    assert.equal(res.status, 200, device)
  }
  const badRo = await request(server, '/list', { headers: { ...PHONE_A, 'x-dsh-remote-ext-readonly': 'yes' } })
  assert.equal(badRo.status, 400)
  assert.equal(badRo.json.code, 'invalid-request')
  const badScope = await request(server, '/list', { headers: { 'x-dsh-remote-ext-device': 'bad scope' } })
  assert.equal(badScope.status, 403)
  assert.equal(badScope.json.code, 'invalid-device-scope')
  // 未知路径/动作/多余段
  for (const path of ['/nope', '/remote/other', '/unknown', '/render/extra', '/list/extra']) {
    const res = await request(server, `${server.origin}${path}`, { headers: PHONE_A })
    assert.equal(res.status, 404, path)
    assert.equal(res.json.ok, false)
    assert.equal(res.json.code, 'not-found')
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  // 方法不匹配：405 JSON + allow 头
  for (const [method, path, allow] of [['POST', '/list', 'GET'], ['POST', '/manifest?extensionId=a', 'GET'], ['GET', '/render', 'POST'], ['DELETE', '/action', 'POST'], ['PUT', '/events?extensionId=a&pageId=b&sinceRevision=1', 'GET']]) {
    const res = await request(server, path, { method, headers: PHONE_A, ...(method === 'POST' ? { body: {} } : {}) })
    assert.equal(res.status, 405, `${method} ${path}`)
    assert.equal(res.json.code, 'method-not-allowed')
    assert.equal(res.headers.get('allow'), allow)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  // HEAD 的响应按 HTTP 语义不带响应体，但仍返回 405 与 allow/安全头
  const headRes = await fetch(`${server.base}/manifest?extensionId=a`, { method: 'HEAD', headers: PHONE_A })
  assert.equal(headRes.status, 405)
  assert.equal(headRes.headers.get('allow'), 'GET')
  assert.equal(headRes.headers.get('cache-control'), 'no-store')
  assert.equal(await headRes.text(), '')

  // POST Content-Type：仅 application/json（允许 charset 参数）
  const validRender = { extensionId: ECHO_ID, capabilities: CAPS_FULL }
  const noType = await request(server, '/render', { method: 'POST', headers: PHONE_A, rawBody: JSON.stringify(validRender), contentType: null })
  assert.equal(noType.status, 415)
  assert.equal(noType.json.code, 'unsupported-media-type')
  const textPlain = await request(server, '/render', { method: 'POST', headers: PHONE_A, rawBody: JSON.stringify(validRender), contentType: 'text/plain' })
  assert.equal(textPlain.status, 415)
  assert.equal(textPlain.json.code, 'unsupported-media-type')
  const badJson = await request(server, '/render', { method: 'POST', headers: PHONE_A, rawBody: '{"extensionId":', contentType: 'application/json' })
  assert.equal(badJson.status, 400)
  assert.equal(badJson.json.code, 'invalid-json')
  for (const raw of ['[]', '"str"', 'null', '123', 'true']) {
    const res = await request(server, '/render', { method: 'POST', headers: PHONE_A, rawBody: raw, contentType: 'application/json' })
    assert.equal(res.status, 400, raw)
    assert.equal(res.json.code, 'invalid-request')
  }
  const charset = await request(server, '/render', { method: 'POST', headers: PHONE_A, rawBody: JSON.stringify(validRender), contentType: 'application/json; charset=utf-8' })
  assert.equal(charset.status, 200)
  assert.equal(charset.json.page.pageId, 'http-check-page')
  // 未知请求字段
  const unknownField = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: { ...validRender, extra: 1 } })
  assert.equal(unknownField.status, 400)
  assert.equal(unknownField.json.code, 'invalid-request')
  assert.equal(unknownField.json.field, 'extra')

  // 请求体 64 KiB 边界：恰好 65536 字节有效 JSON 接受；65537 字节拒绝 413
  const prefix = JSON.stringify({ extensionId: ECHO_ID, capabilities: CAPS_FULL, pageId: 'no-such-page' })
  const padded = prefix + ' '.repeat(65536 - Buffer.byteLength(prefix))
  assert.equal(Buffer.byteLength(padded), 65536)
  // 65536 字节合法 JSON 会通过体积/JSON 检查，随后因 pageId 不存在返回 404（证明没有被 413 拒绝）
  const atLimit = await request(server, '/render', { method: 'POST', headers: PHONE_A, rawBody: padded, contentType: 'application/json' })
  assert.equal(atLimit.status, 404, `恰好 64 KiB 应被解析，实际 ${atLimit.status} ${atLimit.text.slice(0, 120)}`)
  const over = JSON.stringify({ extensionId: ECHO_ID, capabilities: CAPS_FULL }) + ' '.repeat(70000)
  const overLimit = await request(server, '/render', { method: 'POST', headers: PHONE_A, rawBody: over, contentType: 'application/json' })
  assert.equal(overLimit.status, 413)
  assert.equal(overLimit.json.code, 'body-too-large')
  assert.equal(overLimit.headers.get('cache-control'), 'no-store')
  // 无 Content-Length 的 chunked 超限请求（raw http.request 分块写入）也拒绝 413
  const chunkedResult = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(new URL(server.origin).port), path: '/remote/api/extensions/render', method: 'POST', headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked', ...PHONE_A } }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, text }))
    })
    req.on('error', error => { if (error.code === 'EPIPE' || error.code === 'ECONNRESET') return; reject(error) })
    req.write('{"extensionId":"test.echo:panel","pad":"')
    try {
      for (let i = 0; i < 70; i += 1) req.write('x'.repeat(1000))
      req.end('"}')
    } catch {
      /* 服务端提前 413 关闭连接时忽略写入错误；响应仍会到达 */
    }
  })
  assert.equal(chunkedResult.status, 413)
  assert.equal(JSON.parse(chunkedResult.text).code, 'body-too-large')

  // GET 查询参数校验
  const manifestMissing = await request(server, '/manifest', { headers: PHONE_A })
  assert.equal(manifestMissing.status, 400)
  assert.equal(manifestMissing.json.code, 'missing-parameter')
  assert.equal((await request(server, `/manifest?extensionId=${ECHO_ID}&extensionId=${ECHO_ID}`, { headers: PHONE_A })).status, 400)
  assert.equal((await request(server, `/manifest?extensionId=${ECHO_ID}&foo=1`, { headers: PHONE_A })).json.code, 'invalid-query')
  assert.equal((await request(server, '/manifest?extensionId=unknown.ext:panel', { headers: PHONE_A })).status, 404)
  const evBase = `/events?extensionId=${ECHO_ID}&pageId=http-check-page`
  assert.equal((await request(server, evBase, { headers: PHONE_A })).json.code, 'missing-parameter')
  assert.equal((await request(server, `${evBase}&sinceRevision=-1`, { headers: PHONE_A })).json.code, 'invalid-since-revision')
  assert.equal((await request(server, `${evBase}&sinceRevision=abc`, { headers: PHONE_A })).json.code, 'invalid-since-revision')
  assert.equal((await request(server, `${evBase}&sinceRevision=1&wait=-5`, { headers: PHONE_A })).json.code, 'invalid-wait')
  assert.equal((await request(server, `${evBase}&sinceRevision=1&wait=1.5`, { headers: PHONE_A })).json.code, 'invalid-wait')
  const dupSince = await request(server, `${evBase}&sinceRevision=1&sinceRevision=2`, { headers: PHONE_A })
  assert.equal(dupSince.status, 400)
  assert.equal(dupSince.json.code, 'invalid-query')
  // 缺失/未知页面
  assert.equal((await request(server, `/events?extensionId=${ECHO_ID}&sinceRevision=1`, { headers: PHONE_A })).json.code, 'missing-parameter')
  assert.equal((await request(server, `/events?extensionId=${ECHO_ID}&pageId=nope-page&sinceRevision=1`, { headers: PHONE_A })).status, 404)
  assert.equal((await request(server, `/events?extensionId=other.ext:panel&pageId=http-check-page&sinceRevision=1`, { headers: PHONE_A })).status, 404)
  // status 参数
  assert.equal((await request(server, `/status?extensionId=${ECHO_ID}&pageId=http-check-page`, { headers: PHONE_A })).json.code, 'missing-parameter')
  assert.equal((await request(server, `/status?extensionId=${ECHO_ID}&pageId=http-check-page&requestId=${encodeURIComponent('bad id')}`, { headers: PHONE_A })).status, 400)
  // 查询额外无关参数被忽略（不改变结果），必需参数保持唯一
  const statusWithExtra = await request(server, `/status?extensionId=${ECHO_ID}&pageId=http-check-page&requestId=req-none&_=${Date.now()}`, { headers: PHONE_A })
  assert.equal(statusWithExtra.status, 200)
  assert.deepEqual(statusWithExtra.json, { ok: true, found: false, status: 'unknown' })
  // 所有错误响应统一 JSON + 安全头
  for (const res of [manifestMissing, dupSince, badJson, noType, unknownField]) {
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.json.ok, false)
    assert.equal(typeof res.json.code, 'string')
  }
})

test('HTTP resource：原始二进制、响应头、错误 JSON、归属与路径穿越拒绝', async (t) => {
  const runtime = await runtimeFor(t, { randomId: () => 'http-res-page' })
  runtime.register({
    extensionId: 'test.assets:panel', name: '资源示例', version: '1.0.0', protocols: [1], entries: ['plugins'], methods: [],
  }, {
    render: () => ({ meta: { id: 'assets', title: '资源' }, state: { remote: {} }, body: { type: 'Text', text: 'assets' } }),
    resources: {
      'logo.png': () => ({ mime: 'image/png', data: PNG_BYTES }),
      'note.txt': () => ({ mime: 'text/plain', data: '你好' }),
      'too-big.bin': () => ({ mime: 'application/octet-stream', data: Buffer.alloc(262145) }),
      'bad.html': () => ({ mime: 'text/html', data: '<script>alert(1)</script>' }),
    },
  })
  const server = await serve(t, runtime)
  const render = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: { extensionId: 'test.assets:panel' } })
  assert.equal(render.status, 200)
  const page = render.json.page
  const qs = (resourceId, pageId = page.pageId) => `/resource?extensionId=test.assets:panel&pageId=${pageId}&resourceId=${encodeURIComponent(resourceId)}`
  const ok = await fetch(`${server.base}${qs('logo.png')}`, { headers: PHONE_A })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'image/png')
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(ok.headers.get('content-length'), String(PNG_BYTES.length))
  assert.match(ok.headers.get('content-security-policy') || '', /default-src 'none'/)
  assert.equal(ok.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [...PNG_BYTES])
  const note = await fetch(`${server.base}${qs('note.txt')}`, { headers: PHONE_A })
  assert.equal(note.status, 200)
  assert.equal(note.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(await note.text(), '你好')
  // 错误均为 JSON + 安全头，不返回资源字节
  const tooBig = await request(server, qs('too-big.bin'), { headers: PHONE_A })
  assert.equal(tooBig.status, 413)
  assert.equal(tooBig.json.code, 'resource-too-large')
  assert.equal(tooBig.headers.get('cache-control'), 'no-store')
  const badMime = await request(server, qs('bad.html'), { headers: PHONE_A })
  assert.equal(badMime.status, 500)
  assert.equal(badMime.json.code, 'invalid-resource')
  assert.equal(badMime.text.includes('<script>'), false)
  const unknown = await request(server, qs('missing.png'), { headers: PHONE_A })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.code, 'resource-not-found')
  // 路径/URL 穿越与跨设备
  for (const badId of ['../secret', '..%2Fsecret', 'https%3A%2F%2Fevil.example%2Fx.png', 'a%2Fb', 'a..b']) {
    const res = await request(server, `/resource?extensionId=test.assets:panel&pageId=${page.pageId}&resourceId=${badId}`, { headers: PHONE_A })
    assert.equal(res.status, 400, badId)
    assert.equal(res.json.code, 'invalid-resource-id')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  }
  const cross = await request(server, qs('logo.png'), { headers: PHONE_B })
  assert.equal(cross.status, 404)
  assert.equal(cross.json.code, 'page-not-found')
  assert.equal((await request(server, qs('logo.png', 'no-such-page'), { headers: PHONE_A })).status, 404)
  // 不存在的扩展/页面
  assert.equal((await request(server, `/resource?extensionId=test.missing:panel&pageId=${page.pageId}&resourceId=logo.png`, { headers: PHONE_A })).json.code, 'extension-not-found')
})

test('HTTP 长轮询：新补丁唤醒、超时、扩展停用与 runtime.dispose 取消等待者、客户端断开清理', async (t) => {
  const P = await protocolReady
  const { createRemoteExtensions } = await extensionsReady
  const runtime = createRemoteExtensions({ publishBridge: false, cacheSweepIntervalMs: 0, randomId: makeIdSequence(['lp-page', 'lp-page-2']) })
  t.after(() => runtime.dispose())
  const fixture = createEchoFixture(P)
  const handle = runtime.register(fixture.manifest, fixture.handlers)
  const server = await serve(t, runtime)
  const rendered = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: { extensionId: ECHO_ID, capabilities: CAPS_FULL } })
  assert.equal(rendered.status, 200)
  const page = rendered.json.page
  // 1) 新补丁唤醒等待中的 GET /events
  let settled = false
  const wakeStart = Date.now()
  const wakeFetch = fetch(`${server.base}/events?extensionId=${ECHO_ID}&pageId=${page.pageId}&sinceRevision=1&wait=1500`, { headers: PHONE_A }).then(async response => {
    settled = true
    return { status: response.status, headers: response.headers, json: JSON.parse(await response.text()), elapsed: Date.now() - wakeStart }
  })
  await sleep(30)
  assert.equal(settled, false, '没有新事件时 GET /events 应保持等待')
  const add = await request(server, '/action', { method: 'POST', headers: PHONE_A, body: actionBody(page, { requestId: 'lp-add-1', expectedRevision: 1, method: 'add', params: { value: 7 } }) })
  assert.equal(add.status, 200)
  const woken = await wakeFetch
  assert.equal(woken.status, 200)
  assert.equal(woken.headers.get('cache-control'), 'no-store')
  assert.equal(woken.json.revision, 2)
  assert.equal(woken.json.timeout, undefined)
  assert.equal(woken.json.gap, undefined)
  assert.deepEqual(woken.json.events.map(event => [event.baseRevision, event.revision, event.changes.count]), [[1, 2, 7]])
  assert.ok(woken.elapsed >= 20 && woken.elapsed < 1200, `应被补丁立即唤醒，实际 ${woken.elapsed}ms`)
  // 2) 无新事件超时：timeout:true, events:[]
  const timeoutStart = Date.now()
  const timeoutRes = await request(server, `/events?extensionId=${ECHO_ID}&pageId=${page.pageId}&sinceRevision=2&wait=45`, { headers: PHONE_A })
  const timeoutElapsed = Date.now() - timeoutStart
  assert.equal(timeoutRes.status, 200)
  assert.equal(timeoutRes.json.timeout, true)
  assert.equal(timeoutRes.json.revision, 2)
  assert.deepEqual(timeoutRes.json.events, [])
  assert.ok(timeoutElapsed >= 30 && timeoutElapsed < 1000, `超时应约 45ms，实际 ${timeoutElapsed}ms`)
  // 3) 客户端断开：中止 fetch，不产生未处理拒绝；服务端清理 waiter/timer，随后仍可响应且不悬挂
  const controller = new AbortController()
  const abortFetch = fetch(`${server.base}/events?extensionId=${ECHO_ID}&pageId=${page.pageId}&sinceRevision=2&wait=5000`, { headers: PHONE_A, signal: controller.signal })
  await sleep(30)
  controller.abort()
  await assert.rejects(abortFetch, error => error.name === 'AbortError')
  await sleep(40)
  assert.equal((await request(server, '/list', { headers: PHONE_A })).status, 200)
  // 4) 扩展停用：挂起的 events 等待者被取消，HTTP 得到 JSON 错误；旧 timer 不再触发
  const cancelFetch = fetch(`${server.base}/events?extensionId=${ECHO_ID}&pageId=${page.pageId}&sinceRevision=2&wait=5000`, { headers: PHONE_A }).then(async response => ({ status: response.status, json: JSON.parse(await response.text()) }))
  await sleep(30)
  const disposedStart = Date.now()
  handle.dispose()
  const cancelled = await cancelFetch
  assert.equal(cancelled.status, 404)
  assert.equal(cancelled.json.ok, false)
  assert.equal(cancelled.json.code, 'page-not-found')
  assert.ok(Date.now() - disposedStart < 1000, 'dispose 应立即取消等待者')
  // 5) runtime.dispose 取消等待者：需要新注册/页面；重新注册同一 ID（旧句柄已失效）
  const fixture2 = createEchoFixture(P)
  runtime.register(fixture2.manifest, fixture2.handlers)
  const rendered2 = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: { extensionId: ECHO_ID, capabilities: CAPS_FULL } })
  assert.equal(rendered2.status, 200)
  const page2 = rendered2.json.page
  assert.equal(page2.pageId, 'lp-page-2')
  const disposeFetch = fetch(`${server.base}/events?extensionId=${ECHO_ID}&pageId=${page2.pageId}&sinceRevision=1&wait=5000`, { headers: PHONE_A }).then(async response => ({ status: response.status, json: JSON.parse(await response.text()) }))
  await sleep(30)
  const runtimeDisposeStart = Date.now()
  runtime.dispose()
  const runtimeCancelled = await disposeFetch
  assert.equal(runtimeCancelled.status, 410)
  assert.equal(runtimeCancelled.json.ok, false)
  assert.equal(runtimeCancelled.json.code, 'runtime-disposed')
  assert.ok(Date.now() - runtimeDisposeStart < 1000)
  // dispose 后的 HTTP 行为：GET list 返回空列表；其它端点 410 runtime-disposed
  const listAfter = await request(server, '/list', { headers: PHONE_A })
  assert.equal(listAfter.status, 200)
  assert.deepEqual(listAfter.json.extensions, [])
  const renderAfter = await request(server, '/render', { method: 'POST', headers: PHONE_A, body: { extensionId: ECHO_ID, capabilities: CAPS_FULL } })
  assert.equal(renderAfter.status, 410)
  assert.equal(renderAfter.json.code, 'runtime-disposed')
  const eventsAfter = await request(server, `/events?extensionId=${ECHO_ID}&pageId=${page2.pageId}&sinceRevision=1`, { headers: PHONE_A })
  assert.equal(eventsAfter.status, 410)
  assert.equal(eventsAfter.json.code, 'runtime-disposed')
})

// ---------------------------------------------------------------------------
// SDK（实验边界）
// ---------------------------------------------------------------------------

test('SDK：defineRemoteExtension 本地校验、无宿主桥明确报错、经全局桥注册且不伪造身份/来源', async (t) => {
  const { defineRemoteExtension, registerRemoteExtension, resolveRemoteUiHost, REMOTE_EXTENSION_BRIDGE_SYMBOL } = await sdkReady
  const { createRemoteExtensions } = await extensionsReady
  assert.equal(REMOTE_EXTENSION_BRIDGE_SYMBOL, Symbol.for('dsh-remote.remote-ui.v1'))
  const key = Symbol.for('dsh-remote.remote-ui.v1')
  const savedBridge = globalThis[key]
  let runtime
  t.after(() => {
    try {
      runtime?.dispose()
    } finally {
      if (savedBridge === undefined) delete globalThis[key]
      else globalThis[key] = savedBridge
    }
  })
  delete globalThis[key]
  // 没有宿主桥：SDK 明确报错，不创建假运行时
  assert.throws(() => resolveRemoteUiHost(), error => error.name === 'RemoteUiError' && error.code === 'host-bridge-unavailable' && error.status === 503 && /宿主桥/.test(error.message))
  const manifest = {
    extensionId: 'test.sdk:panel',
    name: 'SDK 示例',
    version: '1.0.0',
    protocols: [1],
    entries: ['plugins'],
    required: ['layout.basic'],
    permissions: ['sdk.read'],
    methods: [{ id: 'ping', effect: 'read', permission: 'sdk.read', params: { value: { type: 'string', required: true, maxLength: 10 } } }],
  }
  const handlers = {
    render(ctx) {
      return { meta: { id: 'main', title: 'SDK 示例', entry: ctx.entry }, state: { remote: { pong: null } }, body: { type: 'Text', text: '{{remote.pong}}' }, actions: { ping: { type: 'call', method: 'ping', params: { value: 'a' } } } }
    },
    methods: { ping(ctx, params) { return { remote: { pong: params.value }, result: { ok: true } } } },
  }
  assert.throws(() => registerRemoteExtension(manifest, handlers), error => error.code === 'host-bridge-unavailable' && error.status === 503)
  // 桥存在但不是运行时
  globalThis[key] = { notARuntime: true }
  assert.throws(() => registerRemoteExtension(manifest, handlers), error => error.code === 'host-bridge-invalid' && error.status === 503)
  delete globalThis[key]
  // define 在无宿主时也可用：本地校验清单/handlers
  const definition = defineRemoteExtension(manifest, handlers)
  assert.equal(Object.isFrozen(definition), true)
  assert.equal(definition.manifest.extensionId, 'test.sdk:panel')
  assert.deepEqual(definition.manifest.methods[0].params.value, { type: 'string', required: true, maxLength: 10 })
  assert.equal(definition.handlers, handlers)
  assert.throws(() => defineRemoteExtension({ ...manifest, extensionId: 'Bad Id' }, handlers), error => error.code === 'invalid-manifest')
  assert.throws(() => defineRemoteExtension(manifest, { render: 'no' }), error => error.code === 'invalid-handlers' && error.field === 'handlers.render')
  assert.throws(() => defineRemoteExtension(manifest, { render() {}, methods: null }), error => error.code === 'invalid-handlers')
  assert.throws(() => defineRemoteExtension(manifest, { render() {}, methods: { ping() {} }, actions: { ping() {} } }), error => error.code === 'invalid-handlers')
  assert.throws(() => defineRemoteExtension(manifest, { render() {}, resources: { '../x': () => ({}) } }), error => error.code === 'invalid-handlers')
  // 新建 runtime 默认发布全局桥；SDK 通过桥转交，source 由运行时绑定为 plugin
  runtime = createRemoteExtensions({ randomId: () => 'sdk-page', cacheSweepIntervalMs: 0 })
  assert.equal(globalThis[key], runtime)
  assert.equal(resolveRemoteUiHost(), runtime)
  const handle = registerRemoteExtension(definition)
  assert.equal(handle.extensionId, 'test.sdk:panel')
  const listed = await runtime.list()
  assert.equal(listed.extensions.length, 1)
  assert.equal(listed.extensions[0].source, 'plugin')
  const page = (await runtime.render({ extensionId: 'test.sdk:panel', capabilities: ['layout.basic'] })).page
  assert.equal(page.pageId, 'sdk-page')
  const receipt = await runtime.action({ extensionId: 'test.sdk:panel', pageId: 'sdk-page', requestId: 'sdk-1', expectedRevision: 1, method: 'ping', params: { value: 'hello' } })
  assert.deepEqual(receipt.result, { ok: true })
  assert.equal(receipt.revision, 2)
  assert.equal((await runtime.render({ extensionId: 'test.sdk:panel', pageId: 'sdk-page' })).page.state.remote.pong, 'hello')
  // 第三方通过 SDK 或直接 register 不能自报 builtin
  assert.throws(() => runtime.register({ ...manifest, extensionId: 'test.sdk:builtin' }, { ...handlers, methods: { ping() { return {} } } }, { source: 'builtin' }), error => error.code === 'invalid-source')
  // 直接传 (manifest, handlers) 也可注册；SDK 不改变 handlers
  const handle2 = registerRemoteExtension({ ...manifest, extensionId: 'test.sdk:two' }, { ...handlers, methods: { ping() { return { result: 2 } } } })
  assert.equal((await runtime.list()).extensions.find(ext => ext.extensionId === 'test.sdk:two').source, 'plugin')
  handle2.dispose()
  // 手动把桥指向 {runtime} 包装对象也可解析
  globalThis[key] = { runtime }
  assert.equal(resolveRemoteUiHost(), runtime)
  globalThis[key] = () => runtime
  assert.equal(resolveRemoteUiHost(), runtime)
  // 手动桥被替换后，运行时 dispose 不应清除他人的桥；恢复为运行时自身后 dispose 恢复此前值（undefined）
  runtime.dispose()
  assert.equal(globalThis[key] instanceof Function, true)
  delete globalThis[key] // 外部手动桥由外部清理
  runtime = createRemoteExtensions({ randomId: () => 'sdk-page-2', cacheSweepIntervalMs: 0 })
  assert.equal(globalThis[key], runtime)
  // runtime.dispose 恢复此前桥值（此处为 undefined）并清理；SDK 重新报错
  runtime.dispose()
  runtime = undefined
  assert.equal(key in globalThis, false)
  assert.throws(() => registerRemoteExtension(definition), error => error.code === 'host-bridge-unavailable')
  assert.equal(handle.emit({ pong: 'late' }), false)
  // publishBridge:false 不触碰全局桥；dispose 不覆盖他人发布的桥
  const manual = createRemoteExtensions({ publishBridge: false, cacheSweepIntervalMs: 0 })
  t.after(() => manual.dispose())
  assert.equal(key in globalThis, false)
  globalThis[key] = manual
  const manualHandle = registerRemoteExtension(definition)
  assert.equal(manualHandle.extensionId, 'test.sdk:panel')
  manual.dispose()
  assert.equal(globalThis[key], manual, 'publishBridge:false 的运行时不应清除/覆盖外部设置的桥')
  delete globalThis[key]
})

test('slow writes have a queryable processing receipt, deduplicate and reject mismatched retries', async t => {
  const {runtime, fixture} = await setupEcho(t)
  const page = await renderEcho(runtime)
  const body = actionBody(page,{method:'slowAdd',params:{value:4,delayMs:80}})
  const query = {extensionId:ECHO_ID,pageId:page.pageId,requestId:body.requestId}
  const first = runtime.action(body, ID_A)
  const repeat = runtime.action(body, ID_A)
  await sleep(10)
  assert.equal((await runtime.status(query, ID_A)).receipt?.status, 'processing')
  assert.equal((await runtime.status(query, ID_B)).found, false)
  await assert.rejects(runtime.action({...body,params:{value:3}}, ID_A), {code:'request-id-conflict'})
  assert.deepEqual(await first, await repeat)
  assert.equal((await runtime.status(query, ID_A)).receipt.status, 'completed')
  assert.equal(fixture.calls.slowAdd, 1)
})

test('page limit, owner close, wakeup, idle expiry and pending write protection', async t => {
  let clock = 10
  const {runtime,handle} = await setupEcho(t,{now:()=>clock,pageTtlMs:100,maxPages:2,maxPagesPerScope:1})
  const a = await renderEcho(runtime)
  await assert.rejects(renderEcho(runtime), {code:'page-limit'})
  const b = await renderEcho(runtime,{},ID_B)
  const key = {extensionId:ECHO_ID,pageId:a.pageId}
  assert.throws(() => runtime.closePage(key, ID_B), {code:'page-not-found'})
  const waiter = assert.rejects(runtime.events({...key,sinceRevision:1,wait:500},ID_A), {code:'page-not-found'})
  await sleep(5)
  await runtime.closePage(key,ID_A)
  await waiter
  const next = await renderEcho(runtime)
  const first = runtime.action(actionBody(next,{method:'slowAdd',params:{value:3,delayMs:60}}), ID_A)
  await sleep(5)
  clock+=200
  handle.emit({tag:'updated'})
  await assert.rejects(renderEcho(runtime,{pageId:b.pageId}, ID_B),{code:'page-not-found'})
  assert.equal((await first).status,'completed')
  clock+=200
  await assert.rejects(renderEcho(runtime,{pageId:next.pageId}),{code:'page-not-found'})
  assert.ok((await renderEcho(runtime)).pageId)
})

test('host policy requires explicit profile grants and checks context, effects, resources and revocation', async t => {
  const { createExtensionPolicy } = await extensionsReady
  const grant = { scope:ID_A.scope, extensionId:ECHO_ID, version:'0.2.0', context:{workspaceId:'one'}, methods:{echo:'read', add:'read'}, resources:[] }
  let grants = []
  const {runtime,fixture,handle} = await setupEcho(t,createExtensionPolicy(()=>grants))
  assert.deepEqual((await runtime.list(ID_A)).extensions, [])
  await assert.rejects(renderEcho(runtime),{code:'permission-denied'})
  grants = [{...grant,version:'0.1.0'}]
  assert.equal((await runtime.list(ID_A)).extensions.length,0)
  grants = [grant]
  assert.equal((await runtime.list(ID_A)).extensions.length,1)
  assert.equal((await runtime.list(ID_B)).extensions.length,0)
  await assert.rejects(renderEcho(runtime,{context:{workspaceId:'two'}}),{code:'permission-denied'})
  const page = await renderEcho(runtime,{context:{workspaceId:'one',sessionId:'ignored'}})
  assert.deepEqual(page.state.remote.context, {workspaceId:'one'})
  grant.methods.ctxInfo = 'read'
  await assert.rejects(runtime.action(actionBody(page,{method:'ctxInfo',params:{}}),ID_A),{code:'permission-denied'})
  const key = {extensionId:ECHO_ID,pageId:page.pageId}
  const read = actionBody(page)
  assert.equal((await runtime.action(read, ID_A)).status,'completed')
  const write = actionBody(page,{requestId:'test-write',method:'add',params:{value:1}})
  await assert.rejects(runtime.action(write,ID_A),{code:'permission-denied'})
  assert.equal(fixture.calls.add,0)
  await assert.rejects(runtime.resource({...key,resourceId:'icon'},ID_A),{code:'permission-denied'})
  grant.methods.add='write'
  await assert.rejects(runtime.action(write,ID_A_RO),{code:'read-only-device'})
  assert.equal((await runtime.action(write,ID_A)).status,'completed')
  const poll = assert.rejects(runtime.events({...key,sinceRevision:2,wait:500}, ID_A), {code:'permission-denied'})
  await sleep(5)
  grants = []
  handle.emit({tag:'late'})
  await poll
  await assert.rejects(runtime.status({...key,requestId:read.requestId}, ID_A), {code:'permission-denied'})
  await assert.rejects(runtime.render(key, ID_A), {code:'permission-denied'})
})

test('queued writes recheck grants and action patches do not cross devices or workspaces', async t => {
  let writes = true
  const {runtime,fixture} = await setupEcho(t,{authorize:q => writes || q.effect !== 'write'})
  const page = await renderEcho(runtime)
  const other = await renderEcho(runtime,{},ID_B)
  const scoped = await renderEcho(runtime,{context:{workspaceId:'other'}})
  await runtime.action(actionBody(page,{method:'emitMe',params:{}}),ID_A)
  assert.equal((await renderEcho(runtime,{pageId:other.pageId},ID_B)).revision,1)
  assert.equal((await renderEcho(runtime,{pageId:scoped.pageId})).revision,1)
  const slow = runtime.action(actionBody(page,{method:'slowAdd',params:{value:4,delayMs:60},expectedRevision:2,requestId:'one'}),ID_A)
  const second = runtime.action(actionBody(page,{method:'add',params:{value:5},expectedRevision:3,requestId:'two'}),ID_A)
  const rejected = Promise.all([slow,second].map(p => assert.rejects(p,{code:'permission-denied'})))
  await sleep(5)
  writes = false
  await rejected
  assert.equal(fixture.calls.slowAdd,1)
  assert.equal(fixture.calls.add,0)
})
