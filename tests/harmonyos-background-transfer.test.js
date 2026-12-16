'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services')
const source = name => fs.readFileSync(path.join(root, name), 'utf8')
const native = source('BackgroundFileTransfer.ets').replace(/^import .*;$/gm, '').replace(/\bexport /g, '')
const makeTransfer = Function('backgroundTaskManager', 'wantAgent', 'Date',
  'return ' + stripTypeScriptTypes('(function () {\n' + native + '\nreturn BackgroundFileTransfer;\n})()'))
const flush = () => new Promise(resolve => setImmediate(resolve))

function device({ modern = true, denied = false } = {}) {
  let now = 1000000
  const listeners = new Set()
  const stopped = []
  const requests = []
  const updates = []
  const handles = []
  class Clock extends Date { static now() { return now } }
  const api = {
    ContinuousTaskRequest: class {},
    BackgroundTaskMode: { MODE_DATA_TRANSFER: 1 },
    BackgroundTaskSubmode: { SUBMODE_NORMAL_NOTIFICATION: 2, SUBMODE_LIVE_VIEW_NOTIFICATION: 3 },
    ContinuousTaskCancelReason: { USER_CANCEL: 1, USER_CANCEL_REMOVE_NOTIFICATION: 3 },
    on(_type, callback) { listeners.add(callback) },
    off(_type, callback) { listeners.delete(callback) },
    async startBackgroundRunning(_context, task) {
      requests.push(task)
      if (denied) throw new Error('not permitted')
      return { continuousTaskId: 49 }
    },
    async stopBackgroundRunning(_context, id) { stopped.push(id) },
  }
  if (modern) {
    api.startContinuousTask = async (_context, task) => {
      requests.push(task)
      if (denied) throw new Error('not permitted')
      return await new Promise(resolve => handles.push(resolve))
    }
    api.updateDataTransferProgress = (_context, value) => updates.push(structuredClone(value))
  }
  const agent = { OperationType: { START_ABILITY: 1 }, WantAgentFlags: { UPDATE_PRESENT_FLAG: 1 },
    async getWantAgent(info) { return info } }
  const Transfer = makeTransfer(api, agent, Clock)
  const context = { abilityInfo: { bundleName: 'isolated.fixture', moduleName: 'entry', name: 'EntryAbility' } }
  function create(kind) {
    const support = []
    let interrupts = 0
    const task = new Transfer(context, kind, state => support.push(state), () => interrupts++)
    return { task, support, get interrupts() { return interrupts } }
  }
  return { listeners, stopped, requests, updates, handles, create,
    advance(ms) { now += ms },
    emit(id, reason) { for (const callback of [...listeners]) callback({ id, reason }) } }
}

test('HarmonyOS delegates only real transfer progress and releases the exact task on completion', async () => {
  const env = device()
  const { task, support } = env.create('download')
  assert.equal(env.requests.length, 0)
  task.start()
  task.start()
  await flush()
  assert.equal(env.requests.length, 1)
  assert.equal(env.requests[0].progressInfo.fileName, '下载文件')
  env.handles[0](42)
  await flush()
  task.report(102400, 1024000)
  env.advance(1400)
  task.report(307200, 1024000)
  env.advance(1400)
  task.report(1024000, 1024000)
  assert.deepEqual(env.updates.map(row => row.progressInfo.progressValue), [0, 30, 99])
  task.finish(true)
  task.finish()
  await flush()
  assert.equal(env.updates.at(-1).progressInfo.progressValue, 100)
  assert.deepEqual(env.stopped, [42])
  assert.deepEqual(support, ['requesting', 'background', 'idle'])
  assert.equal(env.listeners.size, 0)
})

test('HarmonyOS releases grants received after cancellation and has a foreground fallback on rejection', async () => {
  const pending = device()
  const { task, support } = pending.create('upload')
  task.start()
  await flush()
  task.finish()
  pending.handles[0](18)
  await flush()
  assert.deepEqual(pending.stopped, [18])
  assert.deepEqual(support, ['requesting', 'idle'])
  assert.equal(pending.listeners.size, 0)

  const denied = device({ denied: true })
  const limited = denied.create('download')
  limited.task.start()
  await flush()
  assert.deepEqual(limited.support, ['requesting', 'foreground'])
  assert.equal(limited.interrupts, 0)
  assert.equal(denied.listeners.size, 0)
})

test('HarmonyOS scopes cancellation to the matching transfer and retains foreground progress on system expiry', async () => {
  const env = device()
  const upload = env.create('upload'), download = env.create('download')
  upload.task.start()
  download.task.start()
  await flush()
  env.handles[0](43)
  env.emit(44, 3)
  env.handles[1](44)
  await flush()
  assert.equal(download.interrupts, 1)
  assert.equal(upload.interrupts, 0)
  env.emit(43, 4)
  assert.equal(upload.interrupts, 0)
  assert.equal(upload.support.at(-1), 'foreground')
  assert.equal(download.support.at(-1), 'foreground')
  download.task.finish()
  upload.task.finish()
  assert.deepEqual(env.stopped, [])
})

test('HarmonyOS uses API 21 task IDs when progress templates are unavailable and shows bytes for unknown ZIP sizes', async () => {
  const legacy = device({ modern: false })
  const task = legacy.create('export').task
  task.start()
  await flush()
  assert.deepEqual(legacy.requests[0].backgroundTaskSubmodes, [2])
  assert.equal(legacy.requests[0].progressInfo, undefined)
  task.finish()
  assert.deepEqual(legacy.stopped, [49])

  const env = device()
  const current = env.create('export').task
  current.start()
  await flush()
  env.handles[0](17)
  await flush()
  env.advance(1400)
  current.report(2242)
  assert.equal(env.updates.at(-1).progressInfo.progressValue, undefined)
  assert.match(env.updates.at(-1).progressInfo.fileName, /2 KiB/)
})

test('HarmonyOS system cancellation pauses an upload attempt while preserving its resumable session', async () => {
  const code = source('FileUpload.ets').replace(/^import .*;$/gm, '').replace(/\bexport /g, '')
  const Upload = Function('Gateway', 'GatewayError', 'util', 'return ' +
    stripTypeScriptTypes('(function () {\n' + code + '\nreturn FileUpload;\n})()'))(
    class Gateway { close() {} }, Error, { generateRandomUUID() { return 'fixture-upload' } })
  const upload = new Upload({}, 'workspace', 'fixture.bin', '', '')
  const conducted = []
  let respond
  upload.perform = async function (_gateway, report) {
    this.active()
    conducted.push(this.session)
    report('uploading', 1024, 2048)
    await this.whileActive(new Promise(resolve => { respond = resolve }))
    this.active()
  }
  const first = upload.start(() => {})
  upload.pause()
  await assert.rejects(first, /系统已停止后台上传/)
  const second = upload.start(() => {})
  upload.finalizing = true
  upload.pause()
  respond()
  await second
  assert.deepEqual(conducted, ['fixture-upload', 'fixture-upload'])
})
