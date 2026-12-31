'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
const app = read('public/app.js')
const source = app.slice(app.indexOf('function syncFloatingAppearance()'), app.indexOf('function offerNotificationCheck()'))

function fixture() {
  const events = {}, calls = []
  const input = { checked: false, addEventListener: (name, fn) => { events[name] = fn } }
  const row = { hidden: true, classList: { remove() { row.hidden = false }, add() { row.hidden = true } } }
  const context = vm.createContext({
    $: id => id === 'opt-floating' ? input : row,
    window: {
      addEventListener(name, fn) { events[name] = fn },
      DshWorkflow: { isMounted: () => true, showOperations() { calls.push('pending') }, close() {} },
    },
    document: { hidden: false, addEventListener(name, fn) { events[name] = fn } },
    DshTablet: { embedded: false }, pendingNavigationReady: true,
    state: { token: 'fixture' }, groupDrawerOpen: () => false,
    showView: id => calls.push(id), showSettingsPage: name => calls.push(name),
    newSession: () => calls.push('form'),
  })
  vm.runInContext(source, context)
  return { context, calls, events, row, input }
}

test('Android shortcut stays hidden on web, older shells and secondary panes', () => {
  for (const mode of ['web', 'old', 'secondary']) {
    const { context, row } = fixture()
    if (mode !== 'web') context.window.NativeBackground = { testNotification() {} }
    if (mode === 'secondary') {
      context.DshTablet.embedded = true
      context.window.NativeBackground = { floatingShortcutEnabled: () => true, setFloatingShortcut() {} }
    }
    context.bindFloatingShortcut()
    assert.equal(row.hidden, true)
  }
})

test('floating toggle waits for the actual Android setting, including denial, revocation and closing from the menu', () => {
  const { context, calls, events, row, input } = fixture()
  let enabled = false
  context.window.NativeBackground = { floatingShortcutEnabled: () => enabled, setFloatingShortcut: value => calls.push(value) }
  context.bindFloatingShortcut()
  assert.equal(row.hidden, false)
  assert.deepEqual(calls, [])
  input.checked = true
  events.change({ target: input })
  assert.deepEqual(calls, [true])
  events['dsh-floating-changed']()
  assert.equal(input.checked, false)
  enabled = true
  events['dsh-floating-changed']()
  assert.equal(input.checked, true)
  enabled = false
  events['dshremote:resume']()
  assert.equal(input.checked, false)
  assert.deepEqual(calls, [true])
})

test('quick actions are consumed once in the visible primary pane, with connection setup when unpaired', () => {
  const { context, calls, events } = fixture()
  let action = 'pending'
  context.window.NativeBackground = { takeFloatingShortcut() { const next = action; action = null; return next } }
  context.bindFloatingShortcut()
  context.pendingNavigationReady = false
  events['dshremote:resume']()
  context.pendingNavigationReady = true
  context.document.hidden = true
  events.visibilitychange()
  context.document.hidden = false
  context.DshTablet.embedded = true
  context.openFloatingShortcut()
  assert.equal(action, 'pending')
  context.DshTablet.embedded = false
  events.visibilitychange()
  events['dshremote:resume']()
  for (action of ['open', 'approve', 'new']) context.openFloatingShortcut()
  assert.deepEqual(calls, ['pending', 'form'])
  context.state.token = ''
  action = 'pending'
  context.openFloatingShortcut()
  assert.deepEqual(calls.slice(2), ['view-settings', 'servers'])
})

test('Android shortcut is opt-in, independent of polling, and uses a non-focusable window', () => {
  const base = 'android/app/src/main/'
  const java = base + 'java/com/dshremote/app/'
  const service = read(java + 'FloatingShortcutService.java')
  const overlay = read(java + 'FloatingShortcutWindow.java')
  assert.match(read(base + 'AndroidManifest.xml'), /\.FloatingShortcutService"\s+android:exported="false"\s+android:foregroundServiceType="specialUse"/)
  assert.match(service, /getBoolean\("enabled", false\)/)
  assert.match(service, /Settings\.canDrawOverlays/)
  assert.match(service, /isKeyguardLocked/)
  assert.match(service, /getAndSet\(null\)/)
  assert.match(overlay, /TYPE_APPLICATION_OVERLAY/)
  assert.match(overlay, /FLAG_NOT_FOCUSABLE/)
  assert.match(overlay, /removeViewImmediate/)
  assert.doesNotMatch(service + overlay, /RemotePollService|PeakReminderService|pending_session|pending_identity/)
})

test('shortcut and Open Remote load the installed Android icon without tinting it', () => {
  const java = 'android/app/src/main/java/com/dshremote/app/'
  const overlay = read(java + 'FloatingShortcutWindow.java')
  assert.match(overlay, /getApplicationInfo\(\)\.loadIcon\(context\.getPackageManager\(\)\)/)
  assert.match(overlay, /LayerDrawable artwork = new LayerDrawable\(new Drawable\[\]\{surface\(0xffffffff, 0\), appIcon\(\)/)
  assert.match(overlay, /button\.setBackground\(new RippleDrawable\(.*artwork, null\)\)/)
  assert.match(overlay, /R\.string\.floating_open, appIcon\(\)/)
  assert.doesNotMatch(overlay.slice(overlay.indexOf('int title, Drawable drawable')), /setTint\(/)
  assert.doesNotMatch(overlay, /ic_remote_status|ic_remote_remote/)
  for (const service of ['FloatingShortcutService.java', 'RemotePollService.java']) {
    assert.match(read(java + service), /setSmallIcon\([^\n]*R\.drawable\.ic_remote_status/)
  }
})

test('Android shortcut uses a circular clip, a compact edge handle and explicit hide/restore actions', () => {
  const base = 'android/app/src/main/'
  const overlay = read(base + 'java/com/dshremote/app/FloatingShortcutWindow.java')
  assert.match(overlay, /outline\.setOval\(0, 0, view\.getWidth\(\), view\.getHeight\(\)\)/)
  assert.match(overlay, /button\.setClipToOutline\(true\)/)
  assert.match(overlay, /if \(handle\) buttonWidth = dp\(.*AccessibilityManager.*\? 48 : 28\)/)
  assert.match(overlay, /setSystemGestureExclusionRects/)
  assert.match(overlay, /getBoolean\("tucked", false\)/)
  assert.match(overlay, /putBoolean\("tucked", dock\.tucked\)/)
  assert.match(overlay, /R\.string\.floating_hide, .*settle\(dock\.withTuck\(true\)\)/)
  assert.match(overlay, /setOnClickListener\(view -> settle\(dock\.withTuck\(false\)\)/)
  assert.match(overlay, /setOnLongClickListener\(view -> \{ open\.accept\("open"\)/)
  assert.match(overlay, /case MotionEvent\.ACTION_CANCEL:\s+snap\(\)/)
  for (const locale of ['values', 'values-en']) {
    const strings = read(base + 'res/' + locale + '/strings.xml')
    assert.match(strings, /name="floating_restore">[^<]+<\/string>/)
    assert.match(strings, /name="floating_hide">[^<]+<\/string>/)
  }
})

test('Android edge placement distinguishes sideways intent from height adjustment and survives rotation', t => {
  const { spawnSync } = require('node:child_process')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dsh-floating-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const opts = { encoding: 'utf8', windowsHide: true, cwd: dir }
  if (spawnSync('javac', ['-version'], opts).status !== 0) return t.skip('JDK unavailable')
  const fixture = path.join(dir, 'DockTest.java')
  fs.writeFileSync(fixture, `package com.dshremote.app;
    public class DockTest {
      public static void main(String[] ignored) {
        for (boolean right : new boolean[]{true, false}) {
          int sign = right ? 1 : -1;
          FloatingShortcutDock ball = new FloatingShortcutDock(right, false, .5f);
          assert ball.x(300) == (right ? 300 : 0);
          assert ball.y(400) == 200;
          FloatingShortcutDock vertical = ball.drop(300, 400, sign * 6, 30, 12);
          assert vertical.right == right && !vertical.tucked && vertical.y(400) == 230;
          FloatingShortcutDock hidden = ball.drop(300, 400, sign * 12, 0, 12);
          assert hidden.right == right && hidden.tucked;
          assert hidden.x(700) == (right ? 700 : 0) && hidden.y(200) == 100;
          assert hidden.drop(320, 400, -sign * 10, -80, 12).tucked;
          assert !hidden.drop(320, 400, -sign * 12, 0, 12).tucked;
          assert !hidden.withTuck(false).tucked && hidden.withTuck(false).right == right;
          FloatingShortcutDock across = ball.drop(300, 400, -sign * 170, 0, 12);
          assert across.right != right && !across.tucked;
          FloatingShortcutDock far = ball.drop(300, 400, -sign * 295, 0, 12);
          assert far.right != right && far.tucked;
          assert ball.drop(300, 400, 0, -600, 12).y(400) == 0;
          assert ball.drop(300, 400, 0, 600, 12).y(400) == 400;
          assert ball.drop(0, 0, 0, 5, 12).y(400) == 200;
          assert ball.drop(1, 1, 0, 0, 12).right == right;
          assert ball.x(-1) == 0 && ball.y(-1) == 0;
        }
      }
    }`)
  const source = path.join(__dirname, '../android/app/src/main/java/com/dshremote/app/FloatingShortcutDock.java')
  const build = spawnSync('javac', ['-encoding', 'UTF-8', '-d', dir, source, fixture], opts)
  assert.equal(build.status, 0, build.stderr)
  const run = spawnSync('java', ['-ea', '-cp', dir, 'com.dshremote.app.DockTest'], opts)
  assert.equal(run.status, 0, run.stderr)
})

test('notification test choices use different monochrome icons and preserve existing channel IDs', () => {
  const src = 'android/app/src/main/'
  const java = src + 'java/com/dshremote/app/'
  const icons = ['approval', 'question', 'done', 'failure', 'peak', 'valley', 'time', 'status'].map(name =>
    read(src + 'res/drawable/ic_remote_' + name + '.xml').match(/android:pathData="([^"]+)"/)[1])
  assert.equal(new Set(icons).size, icons.length)
  const html = read('public/index.html').match(/<select id="test-notify-kind"[^>]*>([\s\S]*?)<\/select>/)[1]
  assert.deepEqual([...html.matchAll(/option value="(\w+)"/g)].map(m => m[1]), ['approval', 'question', 'turn', 'goal', 'error', 'peak', 'valley'])
  assert.match(read(java + 'PendingNotifications.java'), /"dsh_remote_attention"/)
  assert.match(read(java + 'TaskNotifications.java'), /"dsh_remote_task_results"/)
  const peak = read(java + 'PeakReminderService.java')
  assert.match(peak, /"dsh_remote_peak_events"/)
  assert.match(peak, /nm\.notify\(peak \? 8811 : 8812,[^\n]+\s+nm\.cancel\(peak \? 8812 : 8811\)/)
  assert.match(peak, /period.phase == 1 \? R.drawable.ic_remote_peak : period.phase == 0 \? R.drawable.ic_remote_valley : R.drawable.ic_remote_time/)
})

test('successful and explicitly stale answers retire the exact request, unknown responses keep it', async () => {
  const calls = []
  let valid = true, response
  const context = vm.createContext({
    state: { token: 'fixture' }, clientIdHeaders: () => ({}), CAP: null,
    captureConnection: () => ({ valid: () => valid }), apiUrl: url => url, t: key => key,
    fetch: async () => response, clearPendingNotification: value => calls.push(JSON.stringify(value)),
  })
  const start = app.indexOf('async function respond(')
  vm.runInContext(app.slice(start, app.indexOf('\n}', start) + 2), context)
  response = { ok: true, status: 200, json: async () => ({ accepted: true }) }
  assert.equal(await context.respond('req', { approvalId: 'A' }), true)
  response.json = async () => ({ accepted: false })
  assert.equal(await context.respond('plan', { answer: {} }), false)
  valid = false
  await context.respond('old', { answer: {} })
  valid = true
  response.ok = false
  await assert.rejects(context.respond('offline', { answer: {} }))
  response.ok = true
  response.json = async () => ({ error: 'unknown' })
  await assert.rejects(context.respond('unknown', { approvalId: 'B' }))
  assert.deepEqual(calls.map(value => JSON.parse(value)), [
    { type: 'approval/resolved', approvalId: 'A' }, { type: 'question/resolved', questionRpcId: 'plan' },
  ])
})

test('only a visible rendered tail acknowledges notifications posted before the matching request', () => {
  const calls = [], frames = []
  const view = { atBottom: true, end: 2, entries: [{}, {}], nodes: new Map([[10, {}]]), box: { clientHeight: 500 } }
  const history = {}, connection = { valid: () => true }
  const incoming = [{ event: { seq: 10, type: 'assistant/message' } }, { event: { seq: 12, type: 'turn/end' } }]
  const ctx = vm.createContext({
    state: { current: 'S', history, token: 'fixture', byId: new Map() }, document: { hidden: false, querySelector: () => null },
    window: { NativeBackground: { readSessionNotifications: (...args) => calls.push(args) } },
    getConversationView: () => view, groupDrawerOpen: () => false, bgBase: () => 'local', requestAnimationFrame: fn => frames.push(fn),
  })
  vm.runInContext(app.slice(app.indexOf('function queueNotificationRead('), app.indexOf('const pendingNotificationSeen')), ctx)
  const queue = () => ctx.queueNotificationRead(connection, 'S', history, incoming, 101)
  ctx.document.hidden = true
  queue()
  ctx.document.hidden = false
  view.atBottom = false
  ctx.checkNotificationRead(view)
  assert.equal(frames.length, 0)
  view.atBottom = true
  for (const [object, key, value] of [[history, 'cached', true], [history, 'tailEvicted', true], [view, 'renderErrors', 1],
    [ctx.state, 'current', 'other'], [ctx.document, 'hidden', true], [view, 'hasPending', true], [connection, 'valid', () => false]]) {
    const original = object[key]
    ctx.checkNotificationRead(view)
    object[key] = value
    frames.shift()()
    object[key] = original
  }
  assert.deepEqual(calls, [])
  ctx.checkNotificationRead(view)
  ctx.checkNotificationRead(view)
  frames.shift()()
  assert.deepEqual(calls, [['local', 'fixture', 'S', 101, 12, 10]])
  assert.equal(history.notificationRead, undefined)
  assert.equal(frames.length, 0)
})
