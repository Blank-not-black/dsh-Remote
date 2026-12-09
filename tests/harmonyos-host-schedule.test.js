'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/HostSchedule.ets'), 'utf8')
const page = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/components/HostSchedulePage.ets'), 'utf8')
const loadSchedule = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

test('HarmonyOS forwards all Schedule rule types with local wall times or explicit offsets', async () => {
  const { scheduleDraft, scheduleTiming } = await loadSchedule()
  const draft = scheduleDraft('America/New_York')
  const time = (kind, value, days = '') => scheduleTiming({ ...draft, kind, time: value, days })
  assert.deepEqual(time('after', '1'), { kind: 'after', after_seconds: 1 })
  assert.deepEqual(time('every', '60'), { kind: 'every', every_seconds: 60 })
  assert.deepEqual(time('at', '2030-03-10 02:30'),
    { kind: 'at', at: { date: '2030-03-10', time: '02:30:00', time_zone: 'America/New_York' } })
  assert.deepEqual(time('at', '2030-11-03T01:30:00-05:00'), { kind: 'at', at: '2030-11-03T01:30:00-05:00' })
  assert.deepEqual(time('daily', '09:20:32.100'), { kind: 'daily', daily: { time: '09:20:32.100', time_zone: 'America/New_York' } })
  assert.deepEqual(time('weekly', '09:20', '7, 2'),
    { kind: 'weekly', weekly: { time: '09:20:00', time_zone: 'America/New_York', weekdays: [2, 7] } })
  assert.deepEqual(time('cron', '* * * * *'), { kind: 'cron', cron: { expression: '* * * * *', time_zone: 'America/New_York' } })
  assert.deepEqual(time('rrule', 'DTSTART:20300101T120000Z\r\nRRULE:FREQ=MONTHLY'),
    { kind: 'rrule', rrule: 'DTSTART:20300101T120000Z\nRRULE:FREQ=MONTHLY' })
  assert.throws(() => time('every', '59'))
  assert.throws(() => time('after', '9007199254740992'))
  assert.throws(() => time('weekly', '09:20', '1,1'))
  assert.throws(() => time('daily', '24:10'))
  assert.throws(() => time('cron', '* * * * * *'))
})

test('HarmonyOS edits preserve untouched rules and target and transmit only changed fields', async () => {
  const { scheduleDraft, schedulePatch } = await loadSchedule()
  const task = { id: 'sample', title: 'Existing', prompt: 'Original instructions', kind: 'future-host-kind',
    target: { kind: 'new_once', create: { cwd: '/old', agentPreset: 'custom' } } }
  const before = scheduleDraft('UTC', task)
  assert.deepEqual(schedulePatch({ ...before, title: ' New name ' }, before, task), { title: 'New name' })
  assert.deepEqual(schedulePatch({ ...before, cwd: '/replacement' }, before, task),
    { target: { kind: 'new_once', create: { cwd: '/replacement', agentPreset: 'custom' } } })
  assert.deepEqual(schedulePatch({ ...before, destination: 'session', sessionId: 'existing' }, before, task),
    { target: { kind: 'session', sessionId: 'existing' } })
  assert.deepEqual(schedulePatch(before, before, task), {})
  assert.throws(() => schedulePatch({ ...before, sessionId: '', destination: 'session' }, before, task))
  assert.throws(() => schedulePatch({ ...before, prompt: '   ' }, before, task))
  const newTask = scheduleDraft('UTC')
  assert.deepEqual(schedulePatch({ ...newTask, title: 'New', prompt: 'One run', time: '3600' }, newTask), {
    title: 'New', prompt: 'One run', target: { kind: 'new_once', create: {} }, timing: { kind: 'after', after_seconds: 3600 },
  })
})

test('HarmonyOS resumes schedule receipt references without storing editable content or implying execution', async () => {
  const { scheduleReference, deliveryStatus } = await loadSchedule()
  const receiptId = '12345678-acdc-1234-1234-123456789abc'
  assert.deepEqual(scheduleReference(JSON.stringify({ method: 'schedule.run', taskId: 'task', receiptId,
    deleting: true, title: 'sample', prompt: 'private' })),
  { method: 'schedule.run', taskId: 'task', receiptId, deleting: false })
  assert.equal(scheduleReference(JSON.stringify({ method: 'schedule.run', receiptId })), undefined)
  assert.equal(scheduleReference(JSON.stringify({ method: 'session.prompt', taskId: 'task', receiptId })), undefined)
  assert.equal(scheduleReference(JSON.stringify({ method: 'schedule.create', receiptId: '/incorrect' })), undefined)
  assert.equal(deliveryStatus('pending'), '仍在会话收件箱')
  assert.equal(deliveryStatus('completed'), '执行完成')
  assert.equal(deliveryStatus('delivered'), '执行状态未证实')
})

// 外观换成 UiChip / UiPrimaryButton / v8 面板；id、文案、可用性判据与回调保持不变
// （docs/harmonyos-ui-parity.md §2 / §2.1）。
test('HarmonyOS schedule page keeps every control id on the v8 chips and panels', () => {
  for (const id of ['host_schedule', 'schedule_back', 'refresh_schedule', 'schedule_feedback', 'schedule_pending',
    'schedule_read_only', 'release_schedule', 'create_schedule', 'schedule_prev', 'schedule_next',
    'schedule_history_more', 'schedule_detail_rule', 'schedule_detail_prompt', 'schedule_detail_history',
    'schedule_detail_edit', 'cancel_schedule_action', 'confirm_schedule_action', 'schedule_list_head']) {
    assert.ok(page.includes("'" + id + "'"), `schedule page must keep ${id}`)
  }
  for (const prefix of ['schedule_detail_', 'schedule_history_', 'edit_schedule_', 'run_schedule_',
    'toggle_schedule_', 'delete_schedule_', 'check_delivery_', 'open_delivery_', 'schedule_execution_']) {
    assert.ok(page.includes("'" + prefix + "' +"), `schedule page must keep ${prefix}<key>`)
  }
  // 次级操作是 UiChip；立即运行与新建任务是仅有的两个唯一强调动作（实心 accent 主按钮）。
  assert.match(page, /UiChip\(\{ label: '详情'/)
  assert.match(page, /UiPrimaryButton\(\{ label: '立即运行'/)
  assert.match(page, /UiPrimaryButton\(\{ label: '新建任务'/)
  // 删除是 errorSoft 底 + errorLine 描边 + error 字，且 1px 描边只画在外层容器（内层 Button 透明无边框）。
  const chipStart = page.indexOf('private dangerChip(')
  assert.ok(chipStart > 0, 'the schedule page keeps its own danger chip builder')
  const chip = page.slice(chipStart, page.indexOf('@Builder', chipStart))
  assert.match(chip, /\.backgroundColor\(palette\(this\.paletteId\)\.errorSoft\)/)
  assert.match(chip, /\.border\(\{ width: 1, color: palette\(this\.paletteId\)\.errorLine \}\)/)
  assert.match(chip, /\.borderRadius\(9\)/)
  assert.match(chip, /\.clip\(true\)/)
  const body = chip.slice(chip.indexOf('Button(label)'), chip.indexOf('    .height(32)'))
  assert.doesNotMatch(body, /\.border\(|\.borderRadius\(|\.clip\(/,
    'the inner Button must not carry the border/radius that the outer clip would shave')
  assert.match(body, /\.backgroundColor\(Color\.Transparent\)/)
  // 面板统一 bg2/surface + 1px line + 圆角 18 + 16 内边距；确认面板的删除主操作也是 errorSoft 语义色。
  assert.ok((page.match(/\.borderRadius\(18\)/g) ?? []).length >= 2, 'details and confirm panels keep radius 18')
  assert.ok((page.match(/\.padding\(SPACE\.xl\)/g) ?? []).length >= 2, 'panels keep 16 inner padding')
  assert.match(page, /private dangerPrimary\(label: string, controlId: string, enabled: \(\) => boolean, action: \(\) => void\)/)
  // 页面里不再有系统默认样式的裸按钮：Button( 只剩自绘的 chip / 危险主操作外壳。
  assert.equal((page.match(/\bButton\(/g) ?? []).length, 2, 'only the two v8 shells draw a bare Button')
  assert.doesNotMatch(page, /#[0-9A-Fa-f]{6,8}\b/, 'the schedule page must not hardcode colours')
})

// 模拟器验收坑：列表直接 layoutWeight(1) 会把卡片撑到整页高，只有一两条任务时下方留大片空白。
// 卡片必须在内容容器上（圆角 16 + surface + 1px line + clip），外层 Scroll 只当滚动视口。
test('HarmonyOS schedule cards hug their content and scroll inside instead of stretching', () => {
  const span = (from, to) => page.slice(page.indexOf('private ' + from + '('), page.indexOf('private ' + to + '('));
  const catalog = span('catalog', 'history');
  const history = span('history', 'confirm');
  for (const [name, source] of [['catalog', catalog], ['history', history]]) {
    assert.match(source, /Scroll\(\) \{/, `${name} wraps rows in a scroll viewport`)
    assert.doesNotMatch(source, /\bList\(/, `${name} must not use a List that fills the page`)
    assert.equal((source.match(/\.layoutWeight\(1\)/g) ?? []).length, 1, `${name} only sizes the scroll viewport`)
    assert.match(source, /\.borderRadius\(16\)\s*\n\s*\.backgroundColor\(palette\(this\.paletteId\)\.surface\)/,
      `${name} keeps the shared group tokens on the content container`)
    assert.match(source, /\.align\(Alignment\.Top\)/)
  }
})
