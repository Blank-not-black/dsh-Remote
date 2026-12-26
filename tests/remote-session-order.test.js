'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const source = fs.readFileSync(path.join(__dirname, '../packages/plugin/client.js'), 'utf8')
const flat = '__flat_session_order__'

function fixture(mode = 'manual') {
  const saved = { w: ['b','pin','a'], [flat]: ['a','b','pin'], other: ['x'] }
  const state = { orderBy: mode, sessionOrderByAccount: saved }
  const list = { phase: 'ready', ids: [], byId: {} }
  const groups = { phase: 'ready', items: [{workspaceId: 'w', sessionIds: []}], archivedSessionIds: [], pinnedSessionIds: ['pin'] }
  const timers = new Map(), listeners = new Set(), rows = [], actions = [], requests = []
  function observable(data) {
    return { list: { getSnapshot: () => data, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } } }
  }
  const ui = { sessions: observable(list), workspaces: observable(groups), view: {
    syncSessionOrders(changes) { actions.push(changes); Object.assign(saved, JSON.parse(JSON.stringify(changes))) },
  } }
  let seq = 0
  const c = vm.createContext({
    localStorage: {getItem(key) { assert.equal(key,'dsh.workspace.view.v5'); return JSON.stringify(state) }},
    setTimeout: (fn,ms) => { timers.set(++seq,{fn,ms});return seq }, clearTimeout: id => timers.delete(id),
    AbortController, callSettings: async (action) => { requests.push(action); return {sessions:rows} }
  })
  vm.runInContext(source.slice(source.indexOf('    function watchRemoteCreations('),source.indexOf("    var inject = ['slots']")),c)
  const stop = c.watchRemoteCreations(ui)
  function add(id, workspaceId = 'w', fields = {}) {
    list.ids.push(id)
    list.byId[id] = {id,...fields}
    if (workspaceId) groups.items[0].sessionIds.push(id)
    rows.push({sessionId:id, workspaceId})
  }
  async function flush(ms = 180) {
    if (ms === 180) for (const fn of listeners) fn()
    for (const [id,timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); await timer.fn() }
  }
  return { c, ui, state, groups, list, saved, add, rows, flush, stop, timers, actions, requests, listeners }
}

test('Remote creation precedes manual rows in both views, preserving pins and later drag order',async () => {
  const f = fixture()
  f.add('a')
  f.add('new')
  f.saved.w.push('new') // Host can append before the gateway returns.
  f.add('newer')
  await f.flush()
  assert.deepEqual(f.saved.w,['newer','new','b','pin','a'])
  assert.deepEqual(f.saved[flat],['newer','new','a','b','pin'])
  assert.deepEqual(f.groups.pinnedSessionIds,['pin'])
  assert.deepEqual(f.saved.other,['x'])
  assert.equal(f.actions.length,1)
  f.saved.w = ['b','new','pin','a','newer']
  await f.flush(1200)
  assert.deepEqual(f.saved.w,['b','new','pin','a','newer'])
  assert.equal(f.actions.length,1)
  f.stop()
  assert.equal(f.listeners.size + f.timers.size,0)
})
test('waits for workspace, first message and confirmation, excludes local and archived rows',async () => {
  const f = fixture()
  f.add('blank','w',{blank:true})
  f.add('child','w',{origin:'subagent'})
  f.add('archived')
  f.groups.archivedSessionIds.push('archived')
  f.add('local')
  f.rows.pop()
  f.add('late')
  f.groups.items[0].sessionIds.pop()
  await f.flush()
  assert.equal(f.actions.length,0)
  f.groups.items[0].sessionIds.push('late')
  f.list.byId.blank.blank=false
  await f.flush()
  assert.deepEqual(f.saved.w,['late','blank','b','pin','a'])
  f.add('stray','')
  const pending = f.rows.pop()
  await f.flush()
  f.rows.push(pending)
  await f.flush(1200)
  assert.deepEqual(f.saved[''],['stray'])
  assert.deepEqual(f.saved[flat],['stray','late','blank','a','b','pin'])
  f.stop()
})
test('recent order and older Hosts stay untouched, including a mode change during lookup',async () => {
  const f = fixture('updated')
  f.add('first')
  await f.flush()
  assert.deepEqual(f.requests,[])
  assert.equal(f.c.watchRemoteCreations({}),undefined)
  f.state.orderBy='manual'
  f.add('second')
  f.c.callSettings=async () => { f.state.orderBy='updated'; return {sessions:f.rows} }
  await f.flush()
  assert.equal(f.actions.length,0)
  f.stop()
})

test('manual drag during a lookup wins over automatic placement in that view', async () => {
  const f = fixture()
  f.add('new')
  f.saved.w.push('new')
  f.c.callSettings = async () => {
    f.saved.w = ['b','new','pin','a']
    return { sessions: f.rows }
  }
  await f.flush()
  assert.deepEqual(f.saved.w, ['b','new','pin','a'])
  assert.deepEqual(f.saved[flat], ['new','a','b','pin'])
  f.stop()
})

test('a late reply after teardown cannot reorder sessions or schedule a retry', async () => {
  const f = fixture()
  f.add('new')
  let resolve, signal
  f.c.callSettings = (_, __, controller) => {
    signal = controller.signal
    return new Promise(done => { resolve = done })
  }
  const query = f.flush()
  f.stop()
  assert.equal(signal.aborted, true)
  resolve({ sessions: f.rows })
  await query
  assert.equal(f.actions.length, 0)
  assert.equal(f.listeners.size + f.timers.size, 0)
})
