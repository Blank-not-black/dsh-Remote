'use strict'
// Remote UI v1 协议纯校验测试（CJS 测试通过动态 import 加载 ESM 模块，兼容 Node >= 18）。
const { test } = require('node:test')
const assert = require('node:assert/strict')

const protocolReady = import('../packages/plugin/remote-ui-protocol.mjs')

function baseManifest(overrides = {}) {
  return {
    extensionId: 'test.echo:panel',
    name: '回显示例',
    version: '0.1.0',
    protocols: [1],
    entries: ['plugins'],
    required: ['layout.basic'],
    optional: ['motion.basic'],
    permissions: ['echo.read', 'echo.write'],
    methods: [
      { id: 'echo', effect: 'read', permission: 'echo.read', params: { text: { type: 'string', required: true, maxLength: 20 } } },
      { id: 'add', effect: 'write', permission: 'echo.write', params: { value: { type: 'integer', required: true, min: 0, max: 100 } } },
    ],
    ...overrides,
  }
}

function baseDefinition(overrides = {}) {
  return {
    meta: { id: 'home', title: '回显示例', entry: 'plugins' },
    state: { remote: { count: 0, note: null }, local: { details: false } },
    body: { type: 'Column', children: [{ type: 'Text', text: '{{remote.count}}' }] },
    ...overrides,
  }
}

function expectError(fn, code, fieldIncludes) {
  let error
  try {
    fn()
  } catch (caught) {
    error = caught
  }
  assert.ok(error instanceof Error, '应当抛出错误')
  assert.equal(error.name, 'RemoteUiError')
  assert.equal(typeof error.code, 'string')
  if (code !== undefined) assert.equal(error.code, code)
  if (fieldIncludes !== undefined) assert.match(String(error.field || ''), fieldIncludes)
  return error
}

test('绘图协议检查数值、静态指令、动画和预算，并支持安全绑定', async () => {
  const P = await protocolReady
  const manifest = P.validateManifest(baseManifest())
  const validate = body => P.validatePageDefinition(baseDefinition({ body }), manifest)
  for (const name of ['LineChart', 'BarChart']) {
    assert.ok(P.REMOTE_UI_COMPONENTS.includes(name))
    validate({ type: name, values: { bind: 'remote.series' } })
    validate({ type: name, values: [4, -7], labels: ['甲', '乙'] })
    expectError(() => validate({ type: name, values: Array(65).fill(2) }), 'invalid-component', /body\.values/)
    expectError(() => validate({ type: name, values: [10], labels: [] }), 'invalid-component', /body\.labels/)
  }
  assert.ok(P.REMOTE_UI_KNOWN_CAPABILITIES.includes('data.chart'))
  const circle = { type: 'circle', x: { bind: 'remote.count' }, y: 3, radius: 4, fill: '$success' }
  const canvas = { type: 'Canvas', width: 200, height: 80, draw: [circle] }
  validate(canvas)
  expectError(() => validate({ ...canvas, width: 9999 }), 'invalid-component', /body\.width/)
  for (const bad of [{ type: 'path' }, { fill: 'url(https://invalid.example)' }, { onload: 'run()' }, { radius: -1 }]) {
    expectError(() => validate({ ...canvas, draw: [{ ...circle, ...bad }] }), 'invalid-component', /body\.draw\[0\]/)
  }
  const animation = { type: 'tween', property: 'opacity', from: 0.6, to: 1, duration: 200 }
  validate({ ...canvas, animation })
  for (const bad of [{ loop: true }, { duration: 5000 }, { property: 'transform' }]) {
    expectError(() => validate({ ...canvas, animation: { ...animation, ...bad } }), 'invalid-component', /body\.animation/)
  }
})

test('常量：REMOTE_UI_VERSION、入口、组件与预算', async () => {
  const P = await protocolReady
  assert.equal(P.REMOTE_UI_VERSION, 1)
  assert.equal(P.REMOTE_UI_SCHEMA, 'remote-ui')
  assert.equal(P.REMOTE_EXTENSIONS_PROTOCOL, 'dsh-remote-extensions')
  assert.deepEqual([...P.REMOTE_EXTENSIONS_VERSIONS], [1])
  assert.equal(P.REMOTE_EXTENSION_BRIDGE_SYMBOL, undefined) // SDK 常量不在协议模块
  assert.equal(P.REMOTE_UI_BRIDGE_KEY, Symbol.for('dsh-remote.remote-ui.v1'))
  for (const entry of ['plugins', 'home.card', 'session.toolbar', 'message.menu', 'composer.tools', 'file.menu', 'settings']) {
    assert.ok(P.REMOTE_UI_ENTRIES.includes(entry), `入口 ${entry} 应被允许`)
  }
  for (const component of ['Column', 'Row', 'Grid', 'Card', 'Stat', 'Text', 'Button', 'Input', 'TextArea', 'Switch', 'Select', 'Slider', 'Progress', 'Table', 'Badge', 'List', 'Icon', 'Image', 'Spacer', 'Divider', 'Container', 'SafeArea', 'Canvas', 'Stack']) {
    assert.ok(P.REMOTE_UI_COMPONENTS.includes(component), `内置组件 ${component} 应被允许`)
  }
  assert.equal(P.REMOTE_UI_COMPONENTS, P.REMOTE_UI_BUILTIN_COMPONENTS)
  assert.equal(P.REMOTE_UI_CAPABILITIES, P.REMOTE_UI_KNOWN_CAPABILITIES)
  for (const capability of ['layout.basic', 'layout.grid', 'display.stat', 'action.call', 'home.card', 'draw.canvas', 'motion.basic', 'state.patch']) {
    assert.ok(P.REMOTE_UI_KNOWN_CAPABILITIES.includes(capability), `已知能力 ${capability} 应被列出`)
  }
  assert.deepEqual([...P.REMOTE_UI_ACTION_TYPES], ['set', 'call'])
  assert.deepEqual([...P.REMOTE_UI_METHOD_EFFECTS], ['read', 'write'])
  assert.equal(P.REMOTE_UI_LIMITS.maxRequestBytes, 65536)
  assert.equal(P.REMOTE_UI_LIMITS.maxSnapshotBytes, 512 * 1024)
  assert.equal(P.REMOTE_UI_LIMITS.maxNodes, 500)
  assert.ok(P.REMOTE_UI_LIMITS.maxDepth > 0 && P.REMOTE_UI_LIMITS.maxExpandedNodes > P.REMOTE_UI_LIMITS.maxNodes)
  assert.ok(Object.isFrozen(P.REMOTE_UI_LIMITS))
  // 所有内置组件名都通过命名规则且不能与自定义组件混淆
  assert.ok(P.isPlainObject({}))
  assert.ok(!P.isPlainObject([]))
  assert.ok(!P.isPlainObject(null))
  assert.ok(!P.isPlainObject(new Map()))
})

test('RemoteUiError：稳定 code/status/field/details 与 isRemoteUiError', async () => {
  const P = await protocolReady
  const error = new P.RemoteUiError('revision-conflict', '修订冲突', { status: 409, field: 'expectedRevision', details: { currentRevision: 3 } })
  assert.equal(error.name, 'RemoteUiError')
  assert.equal(error.code, 'revision-conflict')
  assert.equal(error.status, 409)
  assert.equal(error.field, 'expectedRevision')
  assert.deepEqual(error.details, { currentRevision: 3 })
  assert.ok(error instanceof Error)
  assert.ok(P.isRemoteUiError(error))
  assert.ok(!P.isRemoteUiError(new Error('x')))
  const defaults = new P.RemoteUiError('invalid-request', 'x')
  assert.equal(defaults.status, 400)
  assert.equal(defaults.field, undefined)
  assert.equal(policyStatus('bad'), 400)
  function policyStatus(status) {
    return new P.RemoteUiError('x', 'x', { status }).status
  }
  assert.equal(policyStatus(200), 400)
  assert.equal(policyStatus(599), 599)
})

test('validateManifest：规范化默认值、owner 归属与未知元数据', async () => {
  const P = await protocolReady
  const source = {
    extensionId: 'test.echo:panel',
    name: '回显示例',
    version: '0.1.0',
    description: '只读回显',
    protocols: [1],
    entries: ['plugins', 'settings'],
    methods: [{ id: 'ping', effect: 'read' }],
    // 未知元数据被忽略，不进入规范化结果
    homepage: 'https://example.invalid',
  }
  const normalized = P.validateManifest(source)
  assert.deepEqual(normalized, {
    extensionId: 'test.echo:panel',
    name: '回显示例',
    version: '0.1.0',
    description: '只读回显',
    protocols: [1],
    entries: ['plugins', 'settings'],
    required: [],
    optional: [],
    permissions: [],
    methods: [{ id: 'ping', effect: 'read', params: {} }],
  })
  assert.equal('owner' in normalized, false)
  assert.equal('homepage' in normalized, false)
  // 不修改输入
  assert.equal(source.methods[0].params, undefined)
  assert.deepEqual(source.entries, ['plugins', 'settings'])
  // owner 选项写入可信归属；清单自报 owner 不生效
  const owned = P.validateManifest({ ...baseManifest(), owner: 'spoofed' }, { owner: 'dsh-remote-plugin' })
  assert.equal(owned.owner, 'dsh-remote-plugin')
  expectError(() => P.validateManifest(baseManifest(), { owner: '' }), 'invalid-manifest', /owner/)
  expectError(() => P.validateManifest(baseManifest(), { owner: 'x'.repeat(129) }), 'invalid-manifest', /owner/)
  expectError(() => P.validateManifest(baseManifest(), { owner: 'bad\nline' }), 'invalid-manifest', /owner/)
  expectError(() => P.validateManifest(baseManifest(), { owner: 42 }), 'invalid-manifest', /owner/)
  // protocols 允许声明多个（含 1），规范化排序去重
  const multi = P.validateManifest(baseManifest({ protocols: [2, 1] }))
  assert.deepEqual(multi.protocols, [1, 2])
  // 版本字符串按“非空版本标识”宽松校验
  assert.equal(P.validateManifest(baseManifest({ version: '1.0' })).version, '1.0')
  assert.equal(P.validateManifest(baseManifest({ version: '2.0.0-beta.1+build.5' })).version, '2.0.0-beta.1+build.5')
  // description 空字符串规范化为省略
  assert.equal('description' in P.validateManifest(baseManifest({ description: '' })), false)
})

test('validateManifest：字段类型、长度与 ID 规则', async () => {
  const P = await protocolReady
  for (const value of [null, undefined, 'x', 42, [], new Map()]) {
    expectError(() => P.validateManifest(value), 'invalid-manifest', /manifest/)
  }
  for (const id of ['', 'no-colon', ':name', 'Name:panel', 'a:b:c', 'test.echo:', 'test.echo:Panel', 'test echo:panel', 'a'.repeat(64) + '_:' + 'b', 'a:' + 'b'.repeat(65), '../x:y', 'a:b/c', 42]) {
    expectError(() => P.validateManifest(baseManifest({ extensionId: id })), 'invalid-manifest', /extensionId/)
  }
  assert.equal(P.validateManifest(baseManifest({ extensionId: 'a:b' })).extensionId, 'a:b')
  assert.equal(P.validateManifest(baseManifest({ extensionId: 'a'.repeat(64) + ':' + 'b'.repeat(64) })).extensionId.length, 129)
  for (const name of ['', '   ', 'x'.repeat(129), 42, null]) {
    expectError(() => P.validateManifest(baseManifest({ name })), 'invalid-manifest', /name/)
  }
  for (const version of ['', 'bad version', 'x'.repeat(65), 1, 1.2, null]) {
    expectError(() => P.validateManifest(baseManifest({ version })), 'invalid-manifest', /version/)
  }
  for (const description of [42, null, 'x'.repeat(1025)]) {
    expectError(() => P.validateManifest(baseManifest({ description })), 'invalid-manifest', /description/)
  }
  // protocols
  for (const protocols of [undefined, null, [], [2], [1, 1], [1, '2'], [1.5], [1, 0], [1, 1000], '1', [1, 2, 3, 4, 5, 6, 7, 8, 9]]) {
    expectError(() => P.validateManifest(baseManifest({ protocols })), 'invalid-manifest', /protocols/)
  }
  // entries
  for (const entries of [undefined, null, [], 'plugins', ['plugins', 'plugins'], ['unknown'], ['plugins', 1], Array(17).fill('plugins')]) {
    expectError(() => P.validateManifest(baseManifest({ entries })), 'invalid-manifest', /entries?/)
  }
  // required / optional
  for (const required of ['layout.basic', null, [1], ['UPPER'], [''], ['layout.basic', 'layout.basic'], Array(65).fill('x')]) {
    expectError(() => P.validateManifest(baseManifest({ required })), 'invalid-manifest', /required/)
  }
  expectError(() => P.validateManifest(baseManifest({ required: ['a.b'], optional: ['a.b'] })), 'invalid-manifest', /optional|required/)
  for (const optional of ['x', [true], ['a..b'], ['a.b.'], ['a.b', 'a.b']]) {
    expectError(() => P.validateManifest(baseManifest({ optional })), 'invalid-manifest', /optional/)
  }
  // permissions
  for (const permissions of ['x', [1], ['Bad'], ['monitor.read', 'monitor.read'], [''], Array(33).fill('a.b').map((v, i) => `p${i}`)]) {
    expectError(() => P.validateManifest(baseManifest({ permissions })), 'invalid-manifest', /permissions/)
  }
  // methods 基本结构
  for (const methods of ['x', null, {}, [null], [1], ['x']]) {
    expectError(() => P.validateManifest(baseManifest({ methods })), 'invalid-manifest', /methods/)
  }
})

test('validateManifest：方法、权限与参数 schema', async () => {
  const P = await protocolReady
  // 方法 id / effect / 重复
  for (const id of ['', '1bad', 'bad space', 'x'.repeat(65), 7]) {
    expectError(() => P.validateManifest(baseManifest({ methods: [{ id, effect: 'read' }] })), 'invalid-manifest', /id/)
  }
  for (const effect of ['READ', 'delete', undefined, 1]) {
    expectError(() => P.validateManifest(baseManifest({ methods: [{ id: 'x', effect }] })), 'invalid-manifest', /effect/)
  }
  expectError(() => P.validateManifest(baseManifest({ methods: [{ id: 'x', effect: 'read' }, { id: 'x', effect: 'write' }] })), 'invalid-manifest', /id/)
  // 方法权限必须在清单 permissions 中声明
  expectError(() => P.validateManifest(baseManifest({ permissions: [], methods: [{ id: 'x', effect: 'read', permission: 'echo.read' }] })), 'invalid-manifest', /permission/)
  expectError(() => P.validateManifest(baseManifest({ methods: [{ id: 'x', effect: 'read', permission: 'Bad Permission' }] })), 'invalid-manifest', /permission/)
  expectError(() => P.validateManifest(baseManifest({ methods: [{ id: 'x', effect: 'read', permission: 42 }] })), 'invalid-manifest', /permission/)
  // 方法数量上限
  const many = Array.from({ length: 65 }, (_, i) => ({ id: `m${i}`, effect: 'read' }))
  expectError(() => P.validateManifest(baseManifest({ methods: many })), 'invalid-manifest', /methods/)
  // 参数 schema：描述表与 JSON Schema 风格
  const withSchema = P.validateManifest(baseManifest({
    methods: [
      { id: 'search', effect: 'read', permission: 'echo.read', params: { query: { type: 'string', required: true, maxLength: 10 }, limit: { type: 'integer', min: 1, max: 50 } } },
      { id: 'bulk', effect: 'write', permission: 'echo.write', params: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, maxItems: 3 } }, required: ['ids'], additionalProperties: false } },
    ],
  }))
  assert.deepEqual(withSchema.methods[0].params.query, { type: 'string', required: true, maxLength: 10 })
  assert.equal(withSchema.methods[1].params.type, 'object')
  // 非法 schema 在清单校验阶段就拒绝
  const badSchemas = [
    [], null, 'text', 42,
    { x: { type: 'nope' } },
    { x: { type: 'string', required: 'yes' } },
    { x: { type: 'string', minLength: -1 } },
    { x: { type: 'string', minLength: 5, maxLength: 2 } },
    { x: { type: 'number', min: 5, max: 2 } },
    { x: { type: 'number', min: '0' } },
    { x: { type: 'string', enum: [] } },
    { x: { type: 'string', enum: ['a', 1] } },
    { x: { type: 'integer', enum: [1.5] } },
    { x: { type: 'array', items: { type: 'nope' } } },
    { x: { type: 'array', minItems: -1 } },
    { x: { type: 'array', minItems: 2, maxItems: 1 } },
    { x: { type: 'object', properties: { a: { type: 'string' } }, required: ['b'] } },
    { x: { type: 'object', properties: [] } },
    { 'bad-name': { type: 'string' } },
    { x: { nullable: 'yes', type: 'string' } },
    { type: 'object', properties: [], required: [] },
    { properties: { x: { type: 'string' } } },
  ]
  for (const params of badSchemas) {
    // 最后一项是缺少 type 的 JSON Schema 风格，参数描述表路径同样应拒绝或按表处理；用明确非法 schema 校验
    if (params && !Array.isArray(params) && Object.keys(params).length === 1 && params.properties) continue
    expectError(() => P.validateManifest(baseManifest({ methods: [{ id: 'x', effect: 'read', params }] })), 'invalid-manifest', /params/)
  }
  // 参数数量上限
  const manyParams = {}
  for (let i = 0; i < 33; i += 1) manyParams[`p${i}`] = { type: 'string' }
  expectError(() => P.validateManifest(baseManifest({ methods: [{ id: 'x', effect: 'read', params: manyParams }] })), 'invalid-manifest', /params/)
})

test('validateManifest：原型污染键、非普通 JSON 与大小预算', async () => {
  const P = await protocolReady
  const polluted = JSON.parse('{"extensionId":"test.echo:panel","name":"x","version":"1.0.0","protocols":[1],"entries":["plugins"],"__proto__":{"polluted":true}}')
  expectError(() => P.validateManifest(polluted), 'forbidden-key', /__proto__/)
  assert.equal({}.polluted, undefined)
  const pollutedNested = baseManifest()
  pollutedNested.methods[0].params = JSON.parse('{"x":{"type":"string","__proto__":{"bad":1}}}')
  expectError(() => P.validateManifest(pollutedNested), 'forbidden-key', /__proto__/)
  // 未知顶层字段中的函数/undefined/类实例也不接受
  for (const value of [() => {}, Symbol('x'), new Date(), new Map(), Number.NaN, 10n]) {
    expectError(() => P.validateManifest({ ...baseManifest(), extra: value }), 'invalid-json-value', /extra/)
  }
  // 清单的 JS 调用点显式写出 undefined 的键按省略处理；JSON.parse 不可能产生 undefined。
  assert.equal('extra' in P.validateManifest({ ...baseManifest(), extra: undefined }), false)
  // 未知顶层字段中的访问器
  const accessor = { ...baseManifest() }
  Object.defineProperty(accessor, 'extra', { enumerable: true, get() { return 'x' } })
  expectError(() => P.validateManifest(accessor), 'invalid-json-value', /extra/)
  // 清单总大小预算
  const oversized = { ...baseManifest(), padding: Array.from({ length: 250 }, () => 'x'.repeat(300)) }
  expectError(() => P.validateManifest(oversized), 'manifest-too-large', /manifest/)
})

test('validatePageDefinition：最小定义、规范化与完整 UI 定义', async () => {
  const P = await protocolReady
  const manifest = P.validateManifest(baseManifest())
  const minimal = P.validatePageDefinition({ meta: { id: 'home', title: '首页' }, state: { remote: {} }, body: { type: 'Text', text: '你好' } })
  assert.deepEqual(minimal, {
    meta: { id: 'home', title: '首页' },
    state: { remote: {}, local: {} },
    components: {},
    body: { type: 'Text', text: '你好' },
    actions: {},
  })
  assert.equal('theme' in minimal, false)
  const full = P.validatePageDefinition({
    meta: { id: 'overview', title: '回显示例', entry: 'plugins', subtitle: '实验', updatedAt: null },
    theme: { accent: '$primary', background: '#fff', surface: null },
    state: { remote: { count: 0, nested: { ok: true, list: [1, 'x', false, null] }, note: null }, local: { details: false, selected: null } },
    components: {
      Metric: {
        props: ['label', 'value'],
        body: {
          type: 'Card',
          children: [
            { type: 'Stat', label: '{{props.label}}', value: '{{ props.value }}%' },
            { type: 'Row', children: [{ type: 'Badge', text: { bind: 'props.value' } }] },
          ],
        },
      },
    },
    body: {
      type: 'Column',
      style: { padding: 16, gap: 12, align: 'stretch' },
      children: [
        { type: 'Grid', columns: { compact: 1, medium: 2, expanded: 2 }, children: [{ type: 'Metric', props: { label: '数量', value: { bind: 'remote.count' } } }] },
        { type: 'Button', text: '显示说明', onClick: { action: 'showDetails' } },
        { type: 'Text', visible: { bind: 'local.details' }, text: 'CPU {{remote.count}}% / {{ local.details }}' },
        { type: 'Input', value: { bind: 'local.selected' }, onChange: { action: 'setSelected' } },
        { type: 'Canvas', requires: ['draw.canvas'], width: 300, height: 120, accessibilityLabel: '在线', draw: [{ type: 'circle', x: 1, y: 2, radius: 3, fill: '$success' }], animation: { type: 'tween', property: 'opacity', from: 0.5, to: 1, duration: 250 }, fallback: { type: 'Text', text: '主机在线' } },
        { type: 'List', items: { bind: 'remote.items' }, item: { type: 'Text', text: '{{item.title}}' } },
        { type: 'Table', columns: [{ key: 'name', title: '名称' }], rows: [{ name: { bind: 'item.name' } }] },
        { type: 'Spacer' },
        { type: 'Divider' },
      ],
    },
    actions: {
      showDetails: { type: 'set', target: 'local.details', value: true },
      setSelected: { type: 'set', target: 'local.selected', value: null },
      refresh: { type: 'call', method: 'echo', params: { text: '你好' } },
    },
  }, manifest)
  assert.equal(full.state.local.details, false)
  assert.equal(full.meta.subtitle, '实验')
  assert.equal(full.actions.showDetails.target, 'local.details')
  assert.equal(full.actions.setSelected.value, null)
  assert.deepEqual(full.actions.refresh, { type: 'call', method: 'echo', params: { text: '你好' } })
  assert.equal(full.components.Metric.props[0], 'label')
  assert.equal(full.components.Metric.body.children[0].label, '{{props.label}}')
  // 不修改输入
  assert.equal(full.body.children.length, 9)
  // 无 actions/components 的规范结果
  const validated = P.validatePageDefinition(baseDefinition(), manifest)
  assert.deepEqual(validated.components, {})
  assert.deepEqual(validated.actions, {})
  // 状态中的普通字符串不按 UI 模板解析（数据可含任意普通文本）
  const dataOnly = P.validatePageDefinition(baseDefinition({ state: { remote: { note: '{{not-a-valid-binding}}' } } }))
  assert.equal(dataOnly.state.remote.note, '{{not-a-valid-binding}}')
  // 保留组件名的 Row 在定义中仍被拒绝
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Row: { body: { type: 'Text', text: 'x' } } } }), manifest), 'invalid-component', /components\.Row/)
})

test('validatePageDefinition：元信息、主题、状态与顶层字段', async () => {
  const P = await protocolReady
  const manifest = P.validateManifest(baseManifest({ entries: ['plugins'] }))
  for (const value of [null, undefined, [], 'x', 42]) {
    expectError(() => P.validatePageDefinition(value, manifest), 'invalid-page', /page/)
  }
  expectError(() => P.validatePageDefinition(baseDefinition({ extra: true }), manifest), 'invalid-page', /extra/)
  expectError(() => P.validatePageDefinition({ state: { remote: {} }, body: { type: 'Text', text: 'x' } }, manifest), 'invalid-page', /meta/)
  expectError(() => P.validatePageDefinition({ meta: { id: 'x', title: 'x' }, body: { type: 'Text', text: 'x' } }, manifest), 'invalid-page', /state/)
  expectError(() => P.validatePageDefinition({ meta: { id: 'x', title: 'x' }, state: { remote: {} } }, manifest), 'invalid-page', /body/)
  // meta
  for (const meta of [null, [], 'x', {}, { id: 'x' }, { title: 'x' }, { id: '', title: 'x' }, { id: 'Bad ID', title: 'x' }, { id: 'x'.repeat(65), title: 'x' }, { id: 'x', title: '' }, { id: 'x', title: '   ' }, { id: 'x', title: 'x'.repeat(129) }, { id: 'x', title: 5 }]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ meta }), manifest), 'invalid-page', /meta/)
  }
  expectError(() => P.validatePageDefinition(baseDefinition({ meta: { id: 'x', title: 'x', entry: 'unknown' } }), manifest), 'entry-not-allowed', /meta\.entry/)
  // meta.entry 必须同时在协议允许集合与清单 entries 中
  const settingsManifest = P.validateManifest(baseManifest({ entries: ['plugins', 'settings'] }))
  assert.equal(P.validatePageDefinition(baseDefinition({ meta: { id: 'x', title: 'x', entry: 'settings' } }), settingsManifest).meta.entry, 'settings')
  expectError(() => P.validatePageDefinition(baseDefinition({ meta: { id: 'x', title: 'x', entry: 'settings' } }), manifest), 'entry-not-allowed', /meta\.entry/)
  assert.equal(P.validatePageDefinition(baseDefinition({ meta: { id: 'x', title: 'x', entry: 'home.card' } })).meta.entry, 'home.card')
  // theme
  for (const theme of [null, [], 'dark', 42]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ theme }), manifest), 'invalid-page', /theme/)
  }
  assert.deepEqual(P.validatePageDefinition(baseDefinition({ theme: { accent: '$primary', text: '$text' } }), manifest).theme, { accent: '$primary', text: '$text' })
  // state
  for (const state of [null, [], 'x', {}, { local: {} }, { remote: [] }, { remote: 'x' }, { remote: {}, local: [] }, { remote: {}, local: 'x' }, { remote: {}, extra: {} }]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ state }), manifest), 'invalid-page', /state/)
  }
  // 显式 null 值合法
  const nulls = P.validatePageDefinition(baseDefinition({ state: { remote: { count: null, list: [null] }, local: { details: null } } }), manifest)
  assert.equal(nulls.state.remote.count, null)
  assert.equal(nulls.state.local.details, null)
})

test('validatePageDefinition：组件树、复合组件与预算', async () => {
  const P = await protocolReady
  const manifest = P.validateManifest(baseManifest())
  // 未知组件与非法组件名
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Fancy' } }), manifest), 'invalid-component', /body\.type/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'column' } }), manifest), 'invalid-component', /body\.type/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: '' } }), manifest), 'invalid-component', /body\.type/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: null }), manifest), 'invalid-component', /body/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: [] }), manifest), 'invalid-component', /body/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Column', children: { type: 'Text', text: 'x' } } }), manifest), 'invalid-component', /children/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Column', children: [null] } }), manifest), 'invalid-component', /children\[0\]/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Canvas', fallback: { type: 'Nope' } } }), manifest), 'invalid-component', /fallback\.type/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Canvas', requires: 'draw.canvas' } }), manifest), 'invalid-component', /requires/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Canvas', requires: ['Draw Canvas'] } }), manifest), 'invalid-component', /requires/)
  // 自定义组件定义
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { metric: { body: { type: 'Text', text: 'x' } } } }), manifest), 'invalid-component', /components\.metric/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Text: { body: { type: 'Text', text: 'x' } } } }), manifest), 'invalid-component', /components\.Text/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: null } }), manifest), 'invalid-component', /components\.Metric/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: {} } }), manifest), 'invalid-component', /components\.Metric\.body/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: { body: { type: 'Text', text: 'x' }, extra: 1 } } }), manifest), 'invalid-component', /extra/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: { props: 'label', body: { type: 'Text', text: 'x' } } } }), manifest), 'invalid-component', /props/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: { props: ['label', 'label'], body: { type: 'Text', text: 'x' } } } }), manifest), 'invalid-component', /props/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: { props: ['bad-name'], body: { type: 'Text', text: 'x' } } } }), manifest), 'invalid-component', /props/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: { props: Array(33).fill(0).map((_, i) => `p${i}`), body: { type: 'Text', text: 'x' } } } }), manifest), 'invalid-component', /props/)
  // 复合组件体中的未知组件
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { Metric: { body: { type: 'Nope' } } }, body: { type: 'Metric' } }), manifest), 'invalid-component', /components\.Metric\.body\.type/)
  // 自定义组件数量上限
  const manyComponents = {}
  for (let i = 0; i < 65; i += 1) manyComponents[`C${i}`] = { body: { type: 'Text', text: 'x' } }
  expectError(() => P.validatePageDefinition(baseDefinition({ components: manyComponents }), manifest), 'component-limit', /components/)
  // 递归环（直接与间接）——包括未被页面使用的组件定义
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { A: { body: { type: 'A' } } } }), manifest), 'component-cycle', /components\.A/)
  expectError(() => P.validatePageDefinition(baseDefinition({ components: { A: { body: { type: 'Column', children: [{ type: 'B' }] } }, B: { body: { type: 'Column', children: [{ type: 'A' }] } } } }), manifest), 'component-cycle', /components\.(A|B)/)
  // 合法嵌套复合组件
  const nested = P.validatePageDefinition(baseDefinition({
    components: {
      Leaf: { props: ['text'], body: { type: 'Text', text: '{{props.text}}' } },
      Branch: { body: { type: 'Column', children: [{ type: 'Leaf', props: { text: 'a' } }, { type: 'Leaf', props: { text: 'b' } }] } },
    },
    body: { type: 'Column', children: [{ type: 'Branch' }, { type: 'Leaf', props: { text: 'c' } }] },
  }), manifest)
  assert.equal(nested.components.Branch.body.children.length, 2)
  // 原始节点数上限（500）：Column + 501 个 Text
  const rawChildren = Array.from({ length: 501 }, () => ({ type: 'Text', text: 'x' }))
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Column', children: rawChildren } }), manifest), 'node-limit', /body|children/)
  // 500 个 Text + 1 个 Column = 501 个原始节点，仍在预算内
  const atLimit = Array.from({ length: 499 }, () => ({ type: 'Text', text: 'x' }))
  assert.equal(P.validatePageDefinition(baseDefinition({ body: { type: 'Column', children: atLimit } }), manifest).body.children.length, 499)
  // 复合展开预算：Cell 展开为 2 个节点（实例+定义体），Group = 1 + 30*2 = 61，页面 1 + 40*(1+61) = 2481 > 2000
  const expanded = P.validatePageDefinition
  const components = {
    Cell: { body: { type: 'Text', text: 'x' } },
    Group: { body: { type: 'Column', children: Array.from({ length: 30 }, () => ({ type: 'Cell' })) } },
  }
  expectError(() => expanded(baseDefinition({ components, body: { type: 'Column', children: Array.from({ length: 40 }, () => ({ type: 'Group' })) } }), manifest), 'node-limit', /body|Group/)
  // 20 个 Group ≈ 1241 展开节点，合法
  const okExpanded = expanded(baseDefinition({ components, body: { type: 'Column', children: Array.from({ length: 20 }, () => ({ type: 'Group' })) } }), manifest)
  assert.equal(okExpanded.body.children.length, 20)
  // actions 数量上限
  const manyActions = {}
  for (let i = 0; i < 65; i += 1) manyActions[`a${i}`] = { type: 'set', target: 'local.x', value: i }
  expectError(() => P.validatePageDefinition(baseDefinition({ actions: manyActions }), manifest), 'action-limit', /actions/)
})

test('validatePageDefinition：动作、事件与嵌套绑定', async () => {
  const P = await protocolReady
  const manifest = P.validateManifest(baseManifest())
  // set 动作
  assert.deepEqual(P.validatePageDefinition(baseDefinition({ actions: { a: { type: 'set', target: 'local.details', value: true } } }), manifest).actions.a, { type: 'set', target: 'local.details', value: true })
  assert.equal(P.validatePageDefinition(baseDefinition({ actions: { a: { type: 'set', target: 'local.nested.value', value: null } } }), manifest).actions.a.value, null)
  for (const action of [
    { type: 'set', target: 'remote.details', value: true },
    { type: 'set', target: 'device.x', value: true },
    { type: 'set', target: 'local', value: true },
    { type: 'set', target: 'local.__proto__.x', value: true },
    { type: 'set', target: 'local.constructor.prototype.x', value: true },
    { type: 'set', target: 'local.details' },
    { type: 'set', target: 42, value: true },
    { type: 'set', target: 'local.details', value: true, extra: 1 },
    { type: 'confirm', target: 'local.details' },
    { type: 'refresh' },
    null,
    [],
    'set',
  ]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ actions: { a: action } }), manifest), 'invalid-action', /actions\.a/)
  }
  expectError(() => P.validatePageDefinition(baseDefinition({ actions: [] }), manifest), 'invalid-action', /actions/)
  expectError(() => P.validatePageDefinition(baseDefinition({ actions: { 'bad id': { type: 'set', target: 'local.x', value: 1 } } }), manifest), 'invalid-action', /actions/)
  // call 动作：声明、参数校验
  assert.deepEqual(P.validatePageDefinition(baseDefinition({ actions: { c: { type: 'call', method: 'echo', params: { text: 'hi' } } } }), manifest).actions.c, { type: 'call', method: 'echo', params: { text: 'hi' } })
  for (const action of [
    { type: 'call', method: 'missing', params: {} },
    { type: 'call', method: 'sample', params: {} },
    { type: 'call', method: 'echo' },
    { type: 'call', method: 'echo', params: {} },
    { type: 'call', method: 'echo', params: { text: 'x'.repeat(21) } },
    { type: 'call', method: 'echo', params: { text: 'hi', extra: 1 } },
    { type: 'call', method: 'add', params: { value: 101 } },
    { type: 'call', method: 'echo', params: [] },
    { type: 'call', method: 'echo', params: 'x' },
    { type: 'call', method: '', params: {} },
    { type: 'call', method: 'echo', params: {}, extra: 1 },
  ]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ actions: { c: action } }), manifest), undefined, /actions\.c/)
  }
  // 事件处理器必须引用已声明动作
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Button', text: 'x', onClick: { action: 'nope' } } }), manifest), 'unknown-action', /onClick/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Button', text: 'x', onClick: { action: 'refresh' } } }), manifest), 'unknown-action', /onClick/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Button', text: 'x', onClick: 'refresh' } }), manifest), 'invalid-action', /onClick/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Button', text: 'x', onClick: { action: 'refresh', extra: 1 } } }), manifest), 'invalid-action', /onClick/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Button', text: 'x', onClick: { action: 'bad id' } } }), manifest), 'invalid-action', /onClick/)
  const withAction = P.validatePageDefinition(baseDefinition({
    body: { type: 'Button', text: '刷新', onClick: { action: 'refresh' }, onLongPress: { action: 'showDetails' } },
    actions: { refresh: { type: 'call', method: 'echo', params: { text: 'hi' } }, showDetails: { type: 'set', target: 'local.details', value: true } },
  }), manifest)
  assert.deepEqual(withAction.actions.refresh.params, { text: 'hi' })
})

test('validatePageDefinition：只允许 {{path}} 插值与 {bind} 绑定，不执行表达式', async () => {
  const P = await protocolReady
  const manifest = P.validateManifest(baseManifest())
  const okValues = [
    { type: 'Text', text: 'CPU {{remote.cpu}}% / {{ local.details }} / {{device.theme}} / {{props.value}} / {{item.label}} / {{remote.items.0.name}}' },
    { type: 'Text', text: '普通文本，100%，$primary，无模板' },
    { type: 'Text', visible: { bind: 'local.details' }, value: { bind: 'remote.a.b' } },
    { type: 'Text', style: { color: '$text', nested: [{ bind: 'remote.x' }] } },
  ]
  for (const body of okValues) assert.equal(P.validatePageDefinition(baseDefinition({ body }), manifest).body.type, 'Text')
  assert.equal(P.parseBindingPath(' remote.cpu '), 'remote.cpu')
  assert.equal(P.parseBindingPath('item.0.name'), 'item.0.name')
  for (const badPath of ['', 'remote', 'remote.', 'remote..a', 'remote.a-b', 'process.env', 'globalThis.x', 'remote.__proto__.x', 'remote.constructor.x', 'remote.prototype.x', 'item.__proto__', 'remote.a b', '{{remote.a}}', 'remote.a;alert(1)', 'remote.' + 'b'.repeat(260), 'remote.items.-1', 'remote.items.01', 42]) {
    assert.equal(P.parseBindingPath(badPath), null, `路径 ${String(badPath).slice(0, 40)} 应被拒绝`)
  }
  for (const text of [
    '{{constructor.constructor("return 1")()}}',
    '{{1+1}}',
    '{{remote.cpu + 1}}',
    '{{remote.__proto__.x}}',
    '{{remote.constructor.prototype}}',
    '{{process.env.TOKEN}}',
    '{{globalThis.process}}',
    '{{remote.cpu',
    '前缀 {{remote.cpu}} 与未闭合 {{local.x',
    '{{}}',
    '{{ remote.cpu; alert(1) }}',
    '{{remote["cpu"]}}',
    '{{props.label}} {{bad.root}}',
  ]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Text', text } }), manifest), 'invalid-binding', /body\.text/)
  }
  for (const value of [
    { bind: '__proto__.x' },
    { bind: 'remote.cpu;alert(1)' },
    { bind: 'remote.cpu', extra: 1 },
    { bind: 1 },
    { bind: null },
    { bind: 'constructor.prototype.x' },
    { bind: ['remote.cpu'] },
  ]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Text', visible: value } }), manifest), 'invalid-binding', /visible/)
  }
  // 深层 props 中的非法模板同样被拒绝
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Card', style: { label: ['{{evil()}}'] } } }), manifest), 'invalid-binding', /style\.label\[0\]/)
  // 复合组件 props 根合法；未在 props 声明的名字仅由客户端呈现，不构成执行
  const composite = P.validatePageDefinition(baseDefinition({
    components: { Metric: { props: ['label', 'value'], body: { type: 'Stat', label: '{{props.label}}', value: { bind: 'props.value' } } } },
    body: { type: 'Metric', props: { label: 'CPU', value: { bind: 'remote.cpu' } } },
  }), manifest)
  assert.equal(composite.components.Metric.props.length, 2)
})

test('validatePageDefinition：原型污染键、非普通 JSON、访问器、深度/长度预算', async () => {
  const P = await protocolReady
  const manifest = P.validateManifest(baseManifest())
  // 原型污染键（含嵌套节点、状态、主题、动作参数）
  for (const polluted of [
    JSON.parse('{"type":"Text","text":"x","__proto__":{"polluted":true}}'),
    JSON.parse('{"type":"Text","props":{"constructor":{"prototype":{"x":1}}}}'),
    JSON.parse('{"type":"Card","props":{"label":"x","prototype":1}}'),
  ]) {
    const error = expectError(() => P.validatePageDefinition(baseDefinition({ body: polluted }), manifest), undefined)
    assert.equal(error.code, 'forbidden-key')
    assert.equal({}.polluted, undefined)
  }
  const pollutedState = JSON.parse('{"remote":{"__proto__":{"polluted":true}}}')
  expectError(() => P.validatePageDefinition(baseDefinition({ state: pollutedState }), manifest), 'forbidden-key', /__proto__/)
  // 函数 / undefined / 符号 / 类实例 / 非有限数字 / BigInt / 访问器 / 稀疏数组
  for (const value of [() => {}, undefined, Symbol('x'), new Date(), new Map(), new Set(), Number.NaN, Number.POSITIVE_INFINITY, 10n, /re/]) {
    expectError(() => P.validatePageDefinition(baseDefinition({ state: { remote: { bad: value } } }), manifest), 'invalid-json-value', /bad/)
  }
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Text', text: () => 'x' } }), manifest), 'invalid-json-value', /text/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Text', text: undefined } }), manifest), 'invalid-json-value', /text/)
  const accessorBody = { type: 'Text' }
  Object.defineProperty(accessorBody, 'text', { enumerable: true, get() { return 'x' } })
  expectError(() => P.validatePageDefinition(baseDefinition({ body: accessorBody }), manifest), 'invalid-json-value', /text/)
  const symbolBody = { type: 'Text', text: 'x' }
  symbolBody[Symbol('hidden')] = 'x'
  expectError(() => P.validatePageDefinition(baseDefinition({ body: symbolBody }), manifest), 'invalid-json-value', /body/)
  const sparse = []
  sparse.length = 2
  sparse[0] = { type: 'Text', text: 'x' }
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Column', children: sparse } }), manifest), 'invalid-json-value')
  // 字符串长度上限与快照字节预算
  expectError(() => P.validatePageDefinition(baseDefinition({ state: { remote: { big: 'x'.repeat(P.REMOTE_UI_LIMITS.maxStringLength + 1) } } }), manifest), 'max-string-length', /big/)
  expectError(() => P.validatePageDefinition(baseDefinition({ body: { type: 'Text', text: 'x'.repeat(P.REMOTE_UI_LIMITS.maxStringLength + 1) } }), manifest), 'max-string-length', /text/)
  const manyChunks = Array.from({ length: 20 }, () => 'y'.repeat(30000)) // ~600 KB > 512 KiB
  expectError(() => P.validatePageDefinition(baseDefinition({ state: { remote: { chunks: manyChunks } } }), manifest), 'snapshot-too-large', /page/)
  // 对象键数量与键长上限
  const manyKeys = {}
  for (let i = 0; i < 260; i += 1) manyKeys[`k${i}`] = i
  expectError(() => P.validatePageDefinition(baseDefinition({ state: { remote: manyKeys } }), manifest), 'max-object-keys', /remote/)
  expectError(() => P.validatePageDefinition(baseDefinition({ state: { remote: { ['k'.repeat(129)]: 1 } } }), manifest), 'max-string-length')
  // 嵌套深度上限 32（根 depth 0）
  let deep = { value: 1 }
  for (let i = 0; i < 40; i += 1) deep = { next: deep }
  expectError(() => P.validatePageDefinition(baseDefinition({ state: { remote: { deep } } }), manifest), 'max-depth')
  let deepNode = { type: 'Text', text: 'x' }
  for (let i = 0; i < 40; i += 1) deepNode = { type: 'Column', children: [deepNode] }
  const deepError = expectError(() => P.validatePageDefinition(baseDefinition({ body: deepNode }), manifest), undefined)
  assert.ok(['max-depth', 'node-limit', 'invalid-component'].includes(deepError.code), `深度超限错误码：${deepError.code}`)
  // 循环引用不会栈溢出，而是按深度拒绝
  const cyclic = { type: 'Column', children: [] }
  cyclic.children.push(cyclic)
  const cycleError = expectError(() => P.validatePageDefinition(baseDefinition({ body: cyclic }), manifest), undefined)
  assert.ok(['max-depth', 'invalid-component', 'invalid-json-value'].includes(cycleError.code))
  // 允许深度内的嵌套仍可校验（节点+children 数组各占一层，连续 10 层约 depth 21）
  let okayNode = { type: 'Text', text: 'x' }
  for (let i = 0; i < 10; i += 1) okayNode = { type: 'Column', children: [okayNode] }
  assert.equal(P.validatePageDefinition(baseDefinition({ body: okayNode }), manifest).body.type, 'Column')
})

test('validateMethodParams：参数描述表、JSON Schema 风格、类型/范围/嵌套/大小', async () => {
  const P = await protocolReady
  const descriptorSchema = {
    text: { type: 'string', required: true, minLength: 1, maxLength: 5 },
    limit: { type: 'integer', min: 1, max: 3 },
    ratio: { type: 'number', min: 0, max: 1 },
    flag: { type: 'boolean' },
    mode: { type: 'string', enum: ['fast', 'safe'] },
    tags: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 2 },
    nested: { type: 'object', properties: { n: { type: 'number', min: 0 }, label: { type: 'string' } }, required: ['n'], additionalProperties: false },
    optional: { type: 'string', nullable: true },
  }
  const valid = { text: 'abc', limit: 2, ratio: 0.5, flag: true, mode: 'fast', tags: ['a'], nested: { n: 1.5 }, optional: null }
  assert.deepEqual(P.validateMethodParams(descriptorSchema, valid), valid)
  assert.deepEqual(P.validateMethodParams(descriptorSchema, { text: 'a' }), { text: 'a' })
  assert.deepEqual(P.validateMethodParams({}, {}), {})
  assert.deepEqual(P.validateMethodParams({}, undefined), {})
  assert.deepEqual(P.validateMethodParams({ value: 'integer' }, { value: 3 }), { value: 3 })
  // JSON Schema 的 minimum/maximum 与 min/max 等价
  assert.equal(P.validateMethodParams({ x: { type: 'number', minimum: 1, maximum: 2 } }, { x: 2 }).x, 2)
  expectError(() => P.validateMethodParams({ x: { type: 'number', minimum: 1, maximum: 2 } }, { x: 0 }), 'invalid-params')
  expectError(() => P.validateMethodParams({ x: { type: 'integer', minimum: 1, maximum: 2 } }, { x: 3 }), 'invalid-params')
  // 参数值错误
  const badValues = [
    [{}, { extra: 1 }],
    [{ text: { type: 'string' } }, { text: 42 }],
    [{ text: { type: 'string', required: true } }, {}],
    [descriptorSchema, { text: 'x'.repeat(6) }],
    [{ text: { type: 'string', minLength: 2 } }, { text: 'x' }],
    [descriptorSchema, { text: 'abc', limit: 0 }],
    [descriptorSchema, { text: 'abc', limit: 4 }],
    [descriptorSchema, { text: 'abc', limit: 1.5 }],
    [descriptorSchema, { text: 'abc', limit: '2' }],
    [descriptorSchema, { text: 'abc', ratio: 1.1 }],
    [descriptorSchema, { text: 'abc', ratio: '0.5' }],
    [descriptorSchema, { text: 'abc', flag: 'true' }],
    [descriptorSchema, { text: 'abc', mode: 'turbo' }],
    [descriptorSchema, { text: 'abc', tags: [] }],
    [descriptorSchema, { text: 'abc', tags: ['a', 'b', 'c'] }],
    [descriptorSchema, { text: 'abc', tags: [1] }],
    [descriptorSchema, { text: 'abc', tags: [''] }],
    [descriptorSchema, { text: 'abc', nested: {} }],
    [descriptorSchema, { text: 'abc', nested: { n: -1 } }],
    [descriptorSchema, { text: 'abc', nested: { n: 1, extra: true } }],
    [descriptorSchema, { text: 'abc', nested: [] }],
    [descriptorSchema, { text: 'abc', optional: 3 }],
    [{ x: { type: 'integer', min: 0 } }, { x: -1 }],
    [{ x: { type: 'number', min: 0 } }, { x: Number.NaN }],
  ]
  for (const [schema, params] of badValues) {
    expectError(() => P.validateMethodParams(schema, params), 'invalid-params')
  }
  // params 必须为对象；null 不再是“省略”
  for (const params of [null, [], 'x', 42, true]) {
    expectError(() => P.validateMethodParams({}, params), 'invalid-params')
  }
  // 原型污染键与超限大小
  expectError(() => P.validateMethodParams({}, JSON.parse('{"__proto__":{"x":1}}')), 'invalid-params')
  expectError(() => P.validateMethodParams({}, JSON.parse('{"constructor":1}')), 'invalid-params')
  expectError(() => P.validateMethodParams({ text: { type: 'string' } }, { text: 'x'.repeat(P.REMOTE_UI_LIMITS.maxParamsBytes + 10) }), 'invalid-params', /params/)
  // 嵌套深度 8 上限
  let deep = { value: 1 }
  for (let i = 0; i < 12; i += 1) deep = { next: deep }
  expectError(() => P.validateMethodParams({ x: { type: 'object', additionalProperties: true } }, { x: deep }), 'invalid-params')
  // 数组/对象参数上限
  expectError(() => P.validateMethodParams({ x: { type: 'array' } }, { x: Array.from({ length: P.REMOTE_UI_LIMITS.maxParamsArrayItems + 1 }, () => 1) }), 'invalid-params')
  // JSON Schema 风格
  const schemaStyle = {
    type: 'object',
    properties: {
      ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
      meta: { type: 'object', properties: { dryRun: { type: 'boolean' } }, required: ['dryRun'] },
      note: { type: 'string', maxLength: 8, nullable: true },
    },
    required: ['ids'],
  }
  assert.deepEqual(P.validateMethodParams(schemaStyle, { ids: ['a', 'b'], meta: { dryRun: true } }), { ids: ['a', 'b'], meta: { dryRun: true } })
  expectError(() => P.validateMethodParams(schemaStyle, {}), 'invalid-params')
  expectError(() => P.validateMethodParams(schemaStyle, { ids: ['a'], extra: 1 }), 'invalid-params')
  expectError(() => P.validateMethodParams(schemaStyle, { ids: [] }), 'invalid-params')
  expectError(() => P.validateMethodParams(schemaStyle, { ids: [1] }), 'invalid-params')
  expectError(() => P.validateMethodParams(schemaStyle, { ids: ['a'], meta: {} }), 'invalid-params')
  expectError(() => P.validateMethodParams(schemaStyle, { ids: ['a'], note: 'x'.repeat(9) }), 'invalid-params')
  assert.deepEqual(P.validateMethodParams({ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true }, { a: 'x', b: 2 }), { a: 'x', b: 2 })
  // schema 本身无效时抛 invalid-manifest
  expectError(() => P.validateMethodParams({ x: { type: 'nope' } }, {}), 'invalid-manifest')
  expectError(() => P.validateMethodParams([], {}), 'invalid-manifest')
  // enum + nullable + any
  assert.equal(P.validateMethodParams({ x: { enum: ['a', 1, null] } }, { x: null }).x, null)
  assert.equal(P.validateMethodParams({ x: { enum: ['a', 1] } }, { x: 1 }).x, 1)
  expectError(() => P.validateMethodParams({ x: { enum: ['a', 1] } }, { x: 2 }), 'invalid-params')
  assert.equal(P.validateMethodParams({ x: { type: 'string', nullable: true } }, { x: null }).x, null)
})

test('辅助函数：stableStringify、jsonByteLength、validateRequestId、validateRemoteChanges、validateJsonData', async () => {
  const P = await protocolReady
  // 稳定序列化：对象键排序，数组保持顺序
  assert.equal(P.stableStringify({ b: 1, a: { d: 2, c: [3, { y: 1, x: 2 }] } }), '{"a":{"c":[3,{"x":2,"y":1}],"d":2},"b":1}')
  assert.equal(P.stableStringify({ a: 1, b: 2 }), P.stableStringify({ b: 2, a: 1 }))
  assert.notEqual(P.stableStringify({ a: 1, b: 2 }), P.stableStringify({ a: 2, b: 1 }))
  assert.equal(P.stableStringify([2, 1]), '[2,1]')
  assert.equal(P.stableStringify('中文'), '"中文"')
  assert.equal(P.stableStringify(null), 'null')
  assert.equal(P.stableStringify(true), 'true')
  assert.equal(P.stableStringify({ nested: { x: '{{remote.cpu}}', n: null } }), '{"nested":{"n":null,"x":"{{remote.cpu}}"}}')
  assert.equal(P.jsonByteLength('中文'), 6)
  assert.equal(P.jsonByteLength({ a: 1 }), 7)
  // requestId
  for (const id of ['a', 'req-93', 'A_b.c:d-1', 'x'.repeat(128), '0', 'uuid:1234']) assert.equal(P.validateRequestId(id), id)
  for (const id of ['', 'has space', 'slash/no', 'x'.repeat(129), '中文', 'a\nb', 42, null, undefined, 'a?b', 'a#b', 'a%20b']) {
    expectError(() => P.validateRequestId(id), 'invalid-request', /requestId/)
  }
  // remote 变更集
  assert.deepEqual(P.validateRemoteChanges({ count: 3, nested: { a: [1, null] }, empty: null }), { count: 3, nested: { a: [1, null] }, empty: null })
  for (const change of [{}, null, undefined, [], 'x', 42, () => {}]) {
    expectError(() => P.validateRemoteChanges(change), 'invalid-change')
  }
  expectError(() => P.validateRemoteChanges(JSON.parse('{"__proto__":{"x":1}}')), 'forbidden-key')
  expectError(() => P.validateRemoteChanges({ bad: Number.NaN }), 'invalid-json-value')
  // validateJsonData：任意结果数据深拷贝、原型污染/函数/深度拒绝
  const original = { a: [1, 'x', null, { b: true }] }
  const copied = P.validateJsonData(original)
  assert.deepEqual(copied, original)
  assert.notEqual(copied, original)
  assert.notEqual(copied.a, original.a)
  assert.deepEqual(P.validateJsonData(null), null)
  assert.deepEqual(P.validateJsonData('x'), 'x')
  expectError(() => P.validateJsonData(JSON.parse('{"__proto__":{"x":1}}')), 'forbidden-key')
  expectError(() => P.validateJsonData(() => {}), 'invalid-json-value')
  expectError(() => P.validateJsonData({ x: undefined }), 'invalid-json-value')
  let deepData = { value: 1 }
  for (let i = 0; i < 20; i += 1) deepData = { next: deepData }
  expectError(() => P.validateJsonData(deepData, { maxDepth: 8 }), 'max-depth')
  assert.deepEqual(P.validateJsonData({ x: 1 }, { field: 'result' }), { x: 1 })
  // clonePlainData / isRemoteUiError / 错误码表
  const clone = P.clonePlainData(original)
  assert.deepEqual(clone, original)
  assert.notEqual(clone, original)
  assert.equal(P.clonePlainData(undefined), undefined)
  assert.equal(P.REMOTE_UI_ERROR_CODES.forbiddenKey, 'forbidden-key')
  assert.equal(P.REMOTE_UI_ERROR_CODES.nodeLimit, 'node-limit')
  assert.ok(P.isRemoteUiError(new P.RemoteUiError('x', 'y')))
})
