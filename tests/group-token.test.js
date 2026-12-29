'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const source = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8').replaceAll('\r\n', '\n')

function extract(start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from)
  assert.ok(from >= 0 && to > from, start + ' -> ' + end)
  return source.slice(from, to)
}

test('groupToken reports a single credential and rejects mixed groups', () => {
  const context = vm.createContext({ state: { activeGroup: 'g', servers: [] } })
  vm.runInContext(extract('function groupServers(', 'function setCurrentAccessToken('), context)
  context.state.servers = [
    { url: 'http://a', token: 't1', group: 'g' },
    { url: 'http://b', token: 't1', group: 'g' },
    { url: 'http://c', token: 't2', group: 'h' },
  ]
  assert.equal(context.groupToken('g'), 't1')
  assert.equal(context.groupToken('h'), 't2')
  context.state.servers.push({ url: 'http://d', token: 't3', group: 'g' })
  assert.equal(context.groupToken('g'), '')
})

test('syncGroupToken updates one group, clears stale pairing links, and leaves other groups alone', () => {
  const context = vm.createContext({ state: { activeGroup: 'g', servers: [] } })
  vm.runInContext(extract('function groupServers(', 'function setCurrentAccessToken('), context)
  context.state.servers = [
    { url: 'http://a', token: 'old', group: 'g', cacheRelayPin: 'p', cacheRelayOrigin: 'https://relay' },
    { url: 'http://b', token: 'old', group: 'g' },
    { url: 'http://c', token: 'keep', group: 'h' },
  ]
  assert.equal(context.syncGroupToken('g', 'new'), 2)
  assert.deepEqual(context.state.servers.filter(s => s.group === 'g').map(s => s.token), ['new', 'new'])
  assert.equal('cacheRelayPin' in context.state.servers[0], false)
  assert.equal('cacheRelayOrigin' in context.state.servers[0], false)
  assert.equal(context.state.servers[2].token, 'keep')
})

test('changing the current token updates every address in its group', () => {
  const context = vm.createContext({
    state: {
      activeGroup: 'g', server: 'http://a', token: 'old',
      servers: [
        { id: 'a', url: 'http://a', token: 'old', group: 'g' },
        { id: 'b', url: 'http://b', token: 'old', group: 'g' },
        { id: 'c', url: 'http://c', token: 'other', group: 'h' },
      ],
    },
    LS: { set() {} },
    saveServers() {},
  })
  vm.runInContext(extract('function groupServers(', 'function setCurrentAccessToken(') +
    '\n' + extract('function setCurrentAccessToken(', '/** 旧结构迁移'), context)
  context.setCurrentAccessToken('new')
  assert.equal(context.state.token, 'new')
  assert.deepEqual(context.state.servers.filter(s => s.group === 'g').map(s => s.token), ['new', 'new'])
  assert.equal(context.state.servers.find(s => s.id === 'c').token, 'other')
})

test('addServer refuses mixed tokens and confirms a legacy group token before reuse', async () => {
  const notices = []
  let approved = false
  const context = vm.createContext({
    URL,
    I18N: { lang: 'zh' },
    t: key => key,
    state: {
      activeGroup: 'g', server: 'http://a', token: 'current',
      servers: [
        { id: 'a', url: 'http://a', token: 't1', group: 'g' },
        { id: 'b', url: 'http://b', token: 't2', group: 'g' },
      ],
    },
    $: () => ({ value: 'http://new' }),
    confirm: () => approved,
    prompt: () => '',
    toast: (text, kind) => notices.push([text, kind]),
    newServerId: () => 'new-id',
    saveServers() {},
    renderServers() {},
    selectFastestServer() {},
  })
  vm.runInContext(extract('function groupServers(', 'function setCurrentAccessToken(') +
    '\n' + extract('async function addServer()', 'function editServer('), context)
  await context.addServer()
  assert.equal(context.state.servers.length, 2)
  assert.equal(notices.at(-1)[0], 'servers.mixed')
  context.state.servers = [
    { id: 'a', url: 'http://a', token: 'group-token', group: 'g' },
  ]
  await context.addServer()
  assert.equal(context.state.servers.length, 1)
  approved = true
  await context.addServer()
  assert.equal(context.state.servers.length, 2)
  assert.equal(context.state.servers[1].token, 'group-token')
})

test('rotating a current single-credential legacy token updates the group and re-verifies the edited address', () => {
  const answers = ['http://a', 'new-token', '', 'g']
  let checked
  let reminder
  const context = vm.createContext({
    window: { NativeBackground: { savePeakReminderConfig: data => { reminder=JSON.parse(data) } } },
    URL,
    I18N: { lang: 'zh' },
    t: key => key,
    state: {
      activeGroup: 'g', server: 'http://a', token: 'old', groupActive: { g:'a' },
      servers: [
        { id: 'a', url: 'http://a', token: 'old', group: 'g', cacheRelayPin: 'p' },
        { id: 'b', url: 'http://b', token: 'old', group: 'g' },
        { id: 'c', url: 'http://c', token: 'keep', group: 'h' },
      ],
    },
    prompt: () => answers.shift(),
    displayServerUrl: value => value,
    checkAddresses(group, entry) { checked = [group, entry.id, entry.token] },
    toast() {},
    saveServers() {},
    renderServers() {},
    selectFastestServer() {},
    resetFsForServer() {},
    LS: { set() {} },
    ensureGroup: name => name,
  })
  vm.runInContext(extract('function groupServers(', 'function setCurrentAccessToken(') +
    '\n' + extract('function editServer(', 'function removeServer('), context)
  context.editServer('a')
  assert.equal(context.state.token, '')
  assert.deepEqual(reminder, {enabled:false})
  assert.deepEqual(checked, ['g', 'a', 'new-token'])
  assert.deepEqual(context.state.servers.filter(s => s.group === 'g').map(s => s.token), ['new-token', 'new-token'])
  assert.equal(context.state.servers.find(s => s.id === 'c').token, 'keep')
  assert.equal('cacheRelayPin' in context.state.servers.find(s => s.id === 'a'), false)
})

test('the group only exposes repair for a current mixed legacy group', () => {
  assert.match(source, /data-sync-group="\$\{esc\(g\)\}"/)
  assert.match(source, /legacyRepair = mixedToken && g === state.activeGroup && !list.some\(hasHostIdentity\)/)
  assert.match(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), /本组地址令牌不一致/)
  assert.match(source, /syncGroupToken\(group, token\)/)
  assert.match(source, /if \(rotateGroup\) syncGroupToken\(s.group, token\)/)
})

test('manual fallback stays in the selected group, including the probe and pairing', async () => {
  const first = { id: 'a', group: 'A', url: 'https://a', token: 'old' }
  const target = { id: 'b', group: 'B', url: 'https://b', token: 'new', pairing: { id: 'paired' } }
  const probes = []
  const state = {
    servers: [first, target], activeGroup: 'B', groupActive: { B: 'a' }, autoSelect: { B: false },
    server: first.url, token: first.token, serverLatency: {},
  }
  const c = vm.createContext({
    state, CAP: null, location: { origin: first.url }, LS: { set() {} },
    captureConnection: () => ({ valid: () => true, token: state.token }),
    pingServer: async (...args) => { probes.push(args); return 7 },
    hostDescribeFailures: 0, hostDescribeRetryTimer: null, pairedGuard: null,
    renderServers() {}, saveServers() {}, syncBgConfig() {}, resetFsForServer() {}, schedulePairedRefresh() {},
    maybeWarnVersionMismatch() {}, toast() {}, t: key => key,
  })
  vm.runInContext(extract('function groupServers(', 'function setCurrentAccessToken(') +
    extract('function serverCandidates(', 'async function pingServer(') +
    extract('async function selectFastestServer(', 'function serverTitle('), c)
  assert.deepEqual(Array.from(c.serverCandidates(), s => s.url), [target.url])
  await c.selectFastestServer({ reconnect: false })
  assert.deepEqual(probes, [[target.url, target.token, target.pairing]])
  assert.equal(state.server, target.url)
  assert.equal(state.token, target.token)
  state.activeGroup = 'empty'
  state.autoSelect.empty = false
  await c.selectFastestServer({ reconnect: false })
  assert.equal(probes.length, 1)
  assert.equal(state.server, target.url)
  assert.equal(state.token, target.token)
})

test('adding a first address ignores another group’s connection and stale input', async () => {
  for (const group of ['A', 'B']) {
    const draft = { dataset: { group }, value: 'typed' }
    const state = { activeGroup: 'B', server: 'http://a', token: 'old', servers: [] }
    const c = vm.createContext({
      URL, state, $: id => id === 'server-input' ? { value: 'http://b' } : draft,
      t: key => key, prompt: () => '', newServerId: () => 'b',
      saveServers() {}, renderServers() {}, selectFastestServer() {}, toast() {},
    })
    vm.runInContext(extract('function groupServers(', 'function setCurrentAccessToken(') +
      extract('async function addServer()', 'function editServer('), c)
    await c.addServer()
    assert.equal(state.servers[0].token, group === 'B' ? 'typed' : '')
    assert.equal(draft.value, '')
  }
})

test('restoring an empty group never binds a stale selection or its token to the page origin', () => {
  const data = {
    groups: ['默认', 'empty'], activeGroup: 'empty', groupActive: { empty: 'a' },
    servers: [{ group: '默认', id: 'a', url: 'https://a', token: 'old' }],
  }
  const state = { token: 'old' }
  const c = vm.createContext({ state, LS: { get: () => JSON.stringify(data) } })
  vm.runInContext(extract('function ensureGroup(', 'function setCurrentAccessToken(') +
    extract('function loadServers()', 'function saveServers()'), c)
  c.loadServers()
  assert.equal(state.server, '')
  assert.equal(state.token, '')
  assert.equal(state.servers[0].token, 'old')
})
