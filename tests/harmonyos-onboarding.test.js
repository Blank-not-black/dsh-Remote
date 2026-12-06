'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Onboarding.ets')
const guide = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const live = (overrides = {}) => ({ connected: false, session: false, sessionReady: false, sent: false, ...overrides })

// 会话页的按钮墙收进左侧抽屉后，引导指向的待处理/文件/连接仍是真实控件：id 由侧栏分组数据提供。
const navFile = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/PrimaryNav.ets')
const navSource = readFileSync(navFile, 'utf8').replace(/\bexport /g, '')
const nav = () => Function('return ' + stripTypeScriptTypes(`(function () {
  ${navSource}
  return { SIDEBAR_GROUPS, sidebarControlIds };
})()`))()
const pageSource = () => readFileSync(
  join(__dirname, '../harmonyos-next/entry/src/main/ets/pages/Index.ets'), 'utf8')

test('HarmonyOS guides the eight documented steps in order and points at real controls', async () => {
  const { ONBOARDING_STEPS } = await guide()
  assert.deepEqual(ONBOARDING_STEPS.map(step => step.id),
    ['connect', 'session', 'message', 'results', 'files', 'branch', 'diagnosis', 'feedback'])
  assert.deepEqual(ONBOARDING_STEPS.map(step => step.target), ['setup_connect', 'open_create', 'composer',
    'open_pending', 'open_host_files', 'fork_', 'open_connection_status', 'community_feedback_message'])
  for (const step of ONBOARDING_STEPS) {
    assert.ok(step.title.trim().length > 0)
    assert.ok(step.body.trim().length > 0)
    assert.ok(step.action.trim().length > 0)
    assert.ok(step.tips.length >= 2)
  }
  // 三个原本在会话首页的按钮已收进左侧抽屉；页面不再重复渲染这些 id，而是按 entry.controlId 渲染侧栏行。
  const sidebar = nav().sidebarControlIds()
  for (const target of ['open_pending', 'open_host_files', 'open_connection_status']) {
    assert.ok(sidebar.includes(target), `${target} must stay a real sidebar control`)
    assert.doesNotMatch(pageSource(), new RegExp(`id\\('${target}'\\)`), `${target} must not be duplicated on the page`)
  }
  assert.match(pageSource(), /ForEach\(SIDEBAR_GROUPS, \(group: SidebarGroupDef\) =>/)
})

test('HarmonyOS keeps only schema, step and status on the device', async () => {
  const { defaultProgress, encodeProgress, parseProgress, ONBOARDING_SCHEMA } = await guide()
  assert.deepEqual(defaultProgress(), { schema: ONBOARDING_SCHEMA, step: 0, status: 'new' })
  const encoded = encodeProgress({ schema: 1, step: 3, status: 'paused' })
  assert.deepEqual(JSON.parse(encoded), { schema: 1, step: 3, status: 'paused' })
  assert.deepEqual(parseProgress(encoded), { schema: 1, step: 3, status: 'paused' })
  const stored = JSON.parse(encodeProgress({
    schema: 1, step: 2, status: 'paused', token: 'secret', address: 'http://host', sessionId: 's-1',
    draft: 'hello', feedback: 'text',
  }))
  assert.deepEqual(Object.keys(stored).sort(), ['schema', 'status', 'step'])
  for (const raw of ['', 'not json', '{"schema":2,"step":1,"status":"paused"}', '{"schema":1,"step":8,"status":"paused"}',
    '{"schema":1,"step":-1,"status":"paused"}', '{"schema":1,"step":1.5,"status":"paused"}',
    '{"schema":1,"step":1,"status":"running"}', 'null', '[]']) {
    assert.deepEqual(parseProgress(raw), { schema: 1, step: 0, status: 'new' }, 'fallback for ' + raw)
  }
})

test('HarmonyOS gates the first three steps on real acceptance only', async () => {
  const { stepReady, defaultProgress } = await guide()
  const at = step => ({ schema: 1, step, status: 'paused' })
  assert.equal(stepReady(at(0), live()), false)
  assert.equal(stepReady(at(0), live({ connected: true })), true)
  assert.equal(stepReady(at(1), live({ connected: true })), false)
  assert.equal(stepReady(at(1), live({ connected: true, session: true })), false)
  assert.equal(stepReady(at(1), live({ connected: true, session: true, sessionReady: true })), true)
  assert.equal(stepReady(at(1), live({ connected: false, session: true, sessionReady: true })), false)
  assert.equal(stepReady(at(2), live({ connected: true, session: true, sessionReady: true })), false)
  assert.equal(stepReady(at(2), live({ connected: true, session: true, sent: true })), true)
  assert.equal(stepReady(at(2), live({ connected: true, session: false, sent: true })), false)
  for (const step of [3, 4, 5, 6, 7]) assert.equal(stepReady(at(step), live()), true, 'step ' + step)
  assert.equal(stepReady(defaultProgress(), live()), false)
})

test('HarmonyOS explains why a gated step is still waiting', async () => {
  const { statusText } = await guide()
  const at = step => ({ schema: 1, step, status: 'paused' })
  assert.match(statusText(at(0), live()), /尚未确认电脑连接/)
  assert.match(statusText(at(1), live({ connected: true })), /加载历史/)
  assert.match(statusText(at(2), live({ connected: true })), /没有打开会话/)
  assert.match(statusText(at(2), live({ connected: true, session: true })), /等待主机确认/)
  assert.match(statusText(at(2), live({ connected: true, session: true, sent: true })), /已确认这一步/)
  assert.match(statusText(at(4), live()), /不必真的执行操作/)
})

test('HarmonyOS advances, skips one step, goes back and completes', async () => {
  const { advanceProgress, backProgress, startProgress, skipAllProgress, defaultProgress } = await guide()
  let progress = startProgress(defaultProgress(), false)
  assert.deepEqual(progress, { schema: 1, step: 0, status: 'paused' })
  assert.equal(advanceProgress(progress, false, false), progress, 'blocked while the gate is unmet')
  progress = advanceProgress(progress, true, false)
  assert.deepEqual(progress, { schema: 1, step: 1, status: 'paused' }, 'skip bypasses the gate')
  progress = backProgress(progress)
  assert.deepEqual(progress, { schema: 1, step: 0, status: 'paused' })
  assert.equal(backProgress(progress).step, 0, 'no step below the first')
  for (let step = 0; step < 7; step++) progress = advanceProgress(progress, true, false)
  assert.equal(progress.step, 7)
  assert.equal(progress.status, 'paused')
  progress = advanceProgress(progress, false, true)
  assert.deepEqual(progress, { schema: 1, step: 7, status: 'complete' })
  assert.deepEqual(startProgress(progress, true), { schema: 1, step: 0, status: 'paused' }, 'restart resets')
  assert.deepEqual(startProgress(progress, false), { schema: 1, step: 0, status: 'paused' })
  assert.deepEqual(skipAllProgress({ schema: 1, step: 5, status: 'paused' }),
    { schema: 1, step: 5, status: 'skipped' })
})

test('HarmonyOS resumes at the reply step after an accepted message', async () => {
  const { persistedProgress, pauseProgress, startProgress } = await guide()
  const message = { schema: 1, step: 2, status: 'paused' }
  assert.deepEqual(persistedProgress(message, true), { schema: 1, step: 3, status: 'paused' })
  assert.deepEqual(persistedProgress(message, false), { schema: 1, step: 2, status: 'paused' })
  assert.deepEqual(pauseProgress(message, true), { schema: 1, step: 3, status: 'paused' })
  assert.deepEqual(pauseProgress(message, false), { schema: 1, step: 2, status: 'paused' })
  assert.deepEqual(startProgress({ schema: 1, step: 3, status: 'paused' }, false),
    { schema: 1, step: 3, status: 'paused' }, 'paused progress resumes where it stopped')
  assert.deepEqual(persistedProgress({ schema: 1, step: 4, status: 'paused' }, true),
    { schema: 1, step: 4, status: 'paused' }, 'only the message step folds forward')
})

test('HarmonyOS hides the entry after completion or a whole-guide skip', async () => {
  const { entryVisible, entryTitle, restartCopy, defaultProgress } = await guide()
  assert.equal(entryVisible(defaultProgress(), false), true)
  assert.equal(entryVisible(defaultProgress(), true), false, 'existing users with sessions start hidden')
  assert.equal(entryVisible({ schema: 1, step: 2, status: 'paused' }, true), true)
  assert.equal(entryVisible({ schema: 1, step: 7, status: 'complete' }, false), false)
  assert.equal(entryVisible({ schema: 1, step: 3, status: 'skipped' }, false), false)
  assert.match(entryTitle({ schema: 1, step: 2, status: 'paused' }), /继续新手引导 · 3\/8/)
  assert.match(entryTitle(defaultProgress()), /第一次用/)
  assert.deepEqual(restartCopy({ schema: 1, step: 7, status: 'complete' }),
    { name: '新手引导', description: '重新查看连接、对话与常见操作' })
  assert.deepEqual(restartCopy({ schema: 1, step: 2, status: 'paused' }),
    { name: '新手引导', description: '按步骤熟悉连接、对话与常见操作' })
})

test('HarmonyOS accepts a message once, for the current step, session and connection', async () => {
  const { acceptNotice, noticeSent, EMPTY_NOTICE } = await guide()
  const message = { schema: 1, step: 2, status: 'paused' }
  assert.deepEqual(acceptNotice(message, false, 's-1'), EMPTY_NOTICE, 'paused guide records nothing')
  assert.deepEqual(acceptNotice(message, true, ''), EMPTY_NOTICE, 'needs a session')
  assert.deepEqual(acceptNotice({ schema: 1, step: 1, status: 'paused' }, true, 's-1'), EMPTY_NOTICE)
  const notice = acceptNotice(message, true, 's-1')
  assert.deepEqual(notice, { sent: true, sessionId: 's-1' })
  assert.equal(noticeSent(notice, 's-1'), true)
  assert.equal(noticeSent(notice, 's-2'), false, 'acceptance does not leak to another session')
  assert.equal(noticeSent(notice, ''), false)
  assert.equal(noticeSent(EMPTY_NOTICE, 's-1'), false)
})
