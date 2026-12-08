'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const controller = fs.readFileSync(path.join(root, 'services/VoiceDictation.ets'), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/\bexport /g, '')
const page = fs.readFileSync(path.join(root, 'pages/Index.ets'), 'utf8')
const pageMethods = page.slice(page.indexOf('  private openVoice('), page.indexOf('  private changeDraft('))
const makeVoice = Function('abilityAccessCtrl', 'audio', 'speechRecognizer', 'canIUse', 'setTimeout', 'clearTimeout',
  'return ' + stripTypeScriptTypes(`(function () {
    ${controller}
    class Page { ${pageMethods} }
    return { VoiceDictation, insertDictation, voiceDictationSupported, Page };
  })()`))
const flush = () => new Promise(resolve => setImmediate(resolve))

function device({ supported = true, grant = Promise.resolve({ authResults: [0] }), start = Promise.resolve(),
  initialize } = {}) {
  const calls = []
  const probes = []
  const frames = []
  let listener
  let audioData
  let session
  let nextTimer = 0
  const timers = new Map()
  const permission = { GrantStatus: { PERMISSION_GRANTED: 0 },
    createAtManager: () => ({ requestPermissionsFromUser: (_context, names) => {
      calls.push(['permission', names])
      return grant
    } }) }
  const mic = {
    on: (_name, callback) => { audioData = callback },
    off: () => { audioData = undefined },
    start: () => { calls.push('startMic'); return start },
    stop: async () => { calls.push('stopMic') },
    release: async () => { calls.push('releaseMic') },
  }
  const audio = {
    AudioSamplingRate: { SAMPLE_RATE_16000: 16000 },
    AudioChannel: { CHANNEL_1: 1 },
    AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 16 },
    AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
    SourceType: { SOURCE_TYPE_VOICE_RECOGNITION: 1 },
    createAudioCapturer: async options => { calls.push(['mic', options]); return mic },
  }
  const engine = {
    setListener: value => { listener = value },
    startListening: value => { session = value.sessionId; calls.push(['listen', value.audioInfo]) },
    writeAudio: (_id, data) => frames.push(data),
    finish: () => { calls.push('finish') },
    cancel: () => { calls.push('cancel') },
    shutdown: () => { calls.push('shutdown') },
  }
  const speech = { createEngine: async options => {
    calls.push(['engine', options])
    if (initialize) await initialize
    return engine
  } }
  const { VoiceDictation, insertDictation, voiceDictationSupported, Page } = makeVoice(permission, audio, speech,
    capability => { probes.push(capability); return supported },
    (callback, delay) => { timers.set(++nextTimer, { callback, delay }); return nextTimer },
    id => timers.delete(id))
  const views = []
  const dictation = new VoiceDictation({}, view => views.push(view))
  return { dictation, insertDictation, voiceDictationSupported, Page, calls, probes, frames, views, timers,
    startListener() { listener.onStart(session, ''); return flush() },
    data(bytes) { audioData?.(Uint8Array.from(bytes).buffer) },
    result(text, isFinal, isLast, id = session) { listener.onResult(id, { result: text, isFinal, isLast }) },
    complete() { listener.onComplete(session, '') } }
}

test('HarmonyOS voice capability probe reports support and keeps unsupported start inert', async () => {
  const capable = device()
  assert.equal(capable.voiceDictationSupported(), true)
  assert.deepEqual(capable.probes, ['SystemCapability.AI.SpeechRecognizer'])
  const incapable = device({ supported: false })
  assert.equal(incapable.voiceDictationSupported(), false)
  assert.equal(incapable.probes.length, 1)
  const page = new incapable.Page()
  page.openVoice()
  assert.deepEqual(page.voiceView, { phase: 'error', text: '', message: '此设备无法使用系统语音识别。' })
  assert.equal(page.showVoice, undefined)
  assert.equal(incapable.probes.length, 2)
  await incapable.dictation.start()
  assert.equal(incapable.views.at(-1).message, '此设备无法使用系统离线语音识别。')
  assert.equal(incapable.probes.length, 3)
  // 能力缺失时连权限申请都不发生，更不会创建引擎或麦克风。
  assert.deepEqual(incapable.calls, [])
})

test('HarmonyOS voice is permission gated and releases resources during startup cancellation', async () => {
  const unavailable = device({ supported: false })
  await unavailable.dictation.start()
  assert.equal(unavailable.views.at(-1).phase, 'error')
  assert.deepEqual(unavailable.calls, [])
  const denied = device({ grant: Promise.resolve({ authResults: [-1] }) })
  await denied.dictation.start()
  assert.match(denied.views.at(-1).message, /权限未授予/)
  assert.deepEqual(denied.calls, [['permission', ['ohos.permission.MICROPHONE']]])

  const authorization = Promise.withResolvers()
  const leaving = device({ grant: authorization.promise })
  const starting = leaving.dictation.start()
  leaving.dictation.cancel()
  authorization.resolve({ authResults: [0] })
  await starting
  assert.deepEqual(leaving.calls, [['permission', ['ohos.permission.MICROPHONE']]])

  const initialization = Promise.withResolvers()
  const pending = device({ initialize: initialization.promise })
  const attempt = pending.dictation.start()
  await flush()
  pending.dictation.cancel()
  await pending.dictation.start()
  assert.match(pending.views.at(-1).message, /正在释放/)
  initialization.resolve()
  await attempt
  assert.deepEqual(pending.calls, [
    ['permission', ['ohos.permission.MICROPHONE']], ['engine', { language: 'zh-CN', online: 1 }], 'shutdown',
  ])
})

test('HarmonyOS voice starts capture after speech readiness and retains PCM across callbacks', async () => {
  const env = device()
  await env.dictation.start()
  assert.deepEqual(env.calls[1], ['engine', { language: 'zh-CN', online: 1 }])
  assert.equal(env.calls.includes('startMic'), false)
  assert.deepEqual(env.calls[3], ['listen', { audioType: 'pcm', sampleRate: 16000, soundChannel: 1, sampleBit: 16 }])
  await env.startListener()
  assert.equal(env.views.at(-1).phase, 'recording')
  env.data(Array(638).fill(11))
  assert.equal(env.frames.length, 0)
  env.data([12, 13, 14, 15])
  assert.deepEqual(Array.from(env.frames[0].slice(636)), [11, 11, 12, 13])
  env.result('旧连接', true, true, 'stale')
  env.result('待确认', false, false)
  env.result('确认第一句。', true, false)
  env.result('临时内容', false, false)
  env.dictation.stop()
  env.dictation.stop()
  assert.equal(env.views.at(-1).phase, 'finishing')
  assert.deepEqual(Array.from(env.frames[1]), [14, 15, ...Array(638).fill(0)])
  env.data([16, 17])
  env.result('确认第二句。', true, true)
  env.complete()
  await flush()
  assert.deepEqual(env.views.at(-1), { phase: 'review', text: '确认第一句。确认第二句。', message: '确认文字后可插入草稿。' })
  assert.equal(env.timers.size, 0)
  assert.equal(env.frames.length, 2)
  for (const call of ['stopMic', 'releaseMic', 'finish', 'shutdown']) {
    assert.equal(env.calls.filter(value => value === call).length, 1)
  }
  assert.equal(env.calls.includes('cancel'), false)
})

test('HarmonyOS voice cancellation rejects late results and releases a microphone still starting', async () => {
  const start = Promise.withResolvers()
  const env = device({ start: start.promise })
  await env.dictation.start()
  await env.startListener()
  env.dictation.cancel()
  env.result('不应插入', true, true)
  env.complete()
  env.data([1, 2])
  start.resolve()
  await flush()
  assert.deepEqual(env.calls.slice(-4), ['cancel', 'shutdown', 'stopMic', 'releaseMic'])
  assert.equal(env.views.some(view => view.phase === 'review' || view.phase === 'recording'), false)
  assert.deepEqual(env.frames, [])
  assert.equal(env.timers.size, 0)
})

test('HarmonyOS voice times out without exposing unfinished text or leaving a microphone active', async () => {
  const env = device()
  await env.dictation.start()
  await env.startListener()
  env.result('尚未稳定的文字', false, false)
  const [recording] = env.timers.values()
  assert.equal(recording.delay, 59000)
  recording.callback()
  const [finishing] = env.timers.values()
  assert.equal(finishing.delay, 4000)
  finishing.callback()
  await flush()
  assert.equal(env.views.at(-1).phase, 'error')
  assert.equal(env.views.at(-1).text, '')
  assert.equal(env.timers.size, 0)
  assert.ok(env.calls.includes('releaseMic'))
})

test('HarmonyOS voice inserts only reviewed text without erasing a draft or switching sessions', () => {
  const { Page, insertDictation } = device()
  assert.deepEqual(insertDictation('甲😺乙', ' 嗨 ', 2), { text: '甲😺嗨乙', caret: 4 })
  assert.deepEqual(insertDictation('原稿', '文字', -1), { text: '原稿文字', caret: 4 })
  const p = new Page()
  Object.assign(p, {
    active: { sessionId: 'a' }, visible: true, draft: '前后', referenceSelection: { start: 0, end: 1 },
    conversationGeneration: 7, closeReferences() {}, isActiveReadOnly: () => false,
    changeDraft(text) { this.draft = text },
  })
  p.openVoice()
  p.voiceView = { phase: 'review', text: '文本', message: '' }
  p.active = { sessionId: 'b' }
  p.insertVoiceDraft()
  assert.equal(p.draft, '前后')
  assert.match(p.voiceView.message, /会话已变化/)
  p.active = { sessionId: 'a' }
  p.draft = '新草稿'
  p.insertVoiceDraft()
  assert.equal(p.draft, '新草稿')
  p.draft = '前后'
  p.insertVoiceDraft()
  assert.equal(p.showVoice, false)
  assert.equal(p.draft, '前文本后')
  assert.deepEqual(p.referenceSelection, { start: 3, end: 3 })
})

test('HarmonyOS composer sheet only renders the voice row when the capability probe passes', () => {
  assert.match(page, /voiceDictationSupported[^\n]*from '\.\.\/services\/VoiceDictation'/)
  const start = page.indexOf('  private composerSheet()')
  assert.ok(start > 0, 'the composer sheet builder must exist')
  const sheet = page.slice(start, page.indexOf('// 对话页「更多操作」菜单', start))
  const lines = sheet.split(/\r?\n/)
  const guardLine = lines.findIndex(line => line.trim() === 'if (voiceDictationSupported()) {')
  assert.ok(guardLine > 0, 'the voice row must be guarded by voiceDictationSupported()')
  const rowLine = lines.findIndex(line => line.includes("controlId: 'open_voice_draft'"))
  assert.ok(rowLine > guardLine, 'the voice row comes after the capability guard')
  // `if` 的收尾是同行缩进下的第一个单独 `}`；语音行必须落在它之前。
  const indent = lines[guardLine].match(/^\s*/)[0].length
  const closeLine = lines.findIndex((line, index) =>
    index > rowLine && line.trim() === '}' && line.match(/^\s*/)[0].length === indent)
  assert.ok(closeLine > rowLine, 'the voice row stays inside the capability guard')
  for (const id of ['pick_chat_image', 'pick_chat_file', 'open_references']) {
    const line = lines.findIndex(value => value.includes(`controlId: '${id}'`))
    assert.ok(line > 0 && line < guardLine, `${id} must stay outside the capability guard`)
  }
})

function section(startMarker, endMarker) {
  const start = page.indexOf(startMarker)
  assert.ok(start >= 0, `${startMarker} must exist`)
  const end = endMarker === undefined ? -1 : page.indexOf(endMarker, start)
  assert.ok(endMarker === undefined || end > start, `${endMarker} must follow ${startMarker}`)
  return page.slice(start, end === -1 ? undefined : end)
}

test('HarmonyOS voice input is a bottom sheet, not a full page route', () => {
  // mainPage 不再用 showVoice 顶替整页；语音只作为贴底 sheet 叠加在对话页上。
  assert.doesNotMatch(section('  private mainPage()', '  build()'), /showVoice/,
    'mainPage must not switch to a full-page voice branch')
  assert.doesNotMatch(page, /voiceDraftPage/, 'the old full-page voice builder is gone')
  assert.doesNotMatch(section('  private fullScreenRoute()', '  private async loadPluginTicket('), /showVoice/,
    'the voice sheet is not a full-screen route (backdrop stays on the chat page)')
  // build() 把遮罩与容器挂到最外层 Stack，与「+」附件 sheet 同层（顺序：先遮罩后容器）。
  const build = section('  build()')
  assert.match(build, /if \(this\.showVoice\) this\.voiceSheetMask\(\)/)
  assert.match(build, /if \(this\.showVoice\) this\.voiceSheet\(\)/)
  assert.ok(build.indexOf('this.voiceSheetMask()') < build.indexOf('this.voiceSheet()'),
    'the mask mounts before the sheet')
  // 系统/硬件返回键仍能关掉语音。
  assert.match(section('  onBackPress(): boolean {', '  private '), /if \(this\.showVoice\) \{[\s\S]{0,80}?this\.closeVoice\(\)/)
})

test('HarmonyOS voice sheet mask and container follow the composer sheet language', () => {
  const mask = section('  private voiceSheetMask()', '  private voiceSheet()')
  assert.match(mask, /\.backgroundColor\(palette\(this\.paletteId\)\.overlay\)/)
  assert.match(mask, /\.hitTestBehavior\(HitTestMode\.Block\)/)
  assert.match(mask, /\.onClick\(\(\) => this\.closeVoice\(\)\)/)
  assert.match(mask, /TransitionEffect\.OPACITY[^;]*duration: 200/)

  const sheet = section('  private voiceSheet()', '  private voiceStatusTone()')
  // 贴底、自适应、最高 62%：根容器不能是整页高（旧 voiceDraftPage 就是被 Scroll height 100% 撑满的）。
  assert.match(sheet, /\.width\('100%'\)\s*\n\s*\.constraintSize\(\{ maxHeight: '62%' \}\)/)
  const lines = sheet.split(/\r?\n/)
  const rootId = lines.findIndex(line => line.includes(".id('voice_draft_page')"))
  assert.ok(rootId > 0, 'voice_draft_page stays on the sheet root')
  assert.doesNotMatch(lines.slice(rootId - 16, rootId).join('\n'), /\.height\('100%'\)/,
    'the sheet root must not be full height')
  assert.match(sheet, /\.borderRadius\(\{ topLeft: 20, topRight: 20 \}\)/)
  assert.match(sheet, /\.backgroundColor\(palette\(this\.paletteId\)\.bg2\)/)
  assert.match(sheet, /\.border\(\{ width: \{ left: 1, right: 1, top: 1 \}, color: palette\(this\.paletteId\)\.line \}\)/)
  assert.match(sheet, /\.shadow\(/)
  assert.match(sheet, /\.clip\(true\)/)
  assert.match(sheet, /\.padding\(\{ bottom: 20 \}\)/)
  assert.match(sheet, /TransitionEffect\.translate\(\{ y: 320 \}\)[\s\S]{0,120}?duration: 200/)
  // 顶部把手 + 标题行 + 关闭 icon。
  assert.match(sheet, /\.width\(38\)[\s\S]{0,80}?\.height\(4\)/)
  assert.match(sheet, /Text\('语音输入'\)\.fontSize\(15\)\.fontWeight\(600\)/)
  assert.match(sheet, /UiIconButton\(\{ symbol: 'xmark'/)
  // 状态行：7px 圆点 + voice_status；评审阶段内容再套 Scroll（键盘兜底），并给最大高度。
  assert.match(sheet, /\.width\(7\)[\s\S]{0,80}?\.height\(7\)[\s\S]{0,40}?\.borderRadius\(4\)/)
  assert.match(sheet, /\.id\('voice_status'\)/)
  assert.match(sheet, /Scroll\(\)\s*\{/)
  assert.match(sheet, /\.constraintSize\(\{ maxHeight: 300 \}\)/)
  assert.doesNotMatch(sheet, /\.expandSafeArea\(/, 'expandSafeArea(KEYBOARD) would disable keyboard avoidance')
})

test('HarmonyOS voice sheet keeps every existing id and the phase-specific actions', () => {
  const sheet = section('  private voiceSheet()', '  private voiceStatusTone()')
  for (const id of ['voice_draft_page', 'close_voice_draft', 'voice_status', 'voice_transcript',
    'voice_live_text', 'start_voice_recording', 'stop_voice_recording', 'insert_voice_draft',
    'discard_voice_draft']) {
    // 开始/插入经 setupPrimary 的 controlId 落到 .id()，其余直接写 .id()；两种都算保留。
    assert.ok(sheet.includes(id), `${id} must stay on the voice sheet`)
  }
  assert.match(sheet, /this\.voice\?\.start\(\)/)
  assert.match(sheet, /this\.voice\?\.stop\(\)/)
  assert.match(sheet, /this\.insertVoiceDraft\(\)/)
  assert.match(sheet, /\(\) => !!this\.voiceView\.text\.trim\(\)/)
  assert.match(sheet, /TextArea\(\{ text: this\.voiceView\.text, placeholder: '编辑识别结果' \}\)\.id\('voice_transcript'\)/)
  assert.match(sheet, /\.constraintSize\(\{ minHeight: 88, maxHeight: 140 \}\)/)
  assert.match(sheet, /fontSize\(15\)[\s\S]{0,220}?TextOverflow\.Ellipsis/)
  // starting/finishing 只有状态文案：开始/停止/插入分别挂在 idle-error / recording / review 分支里。
  const review = sheet.indexOf("this.voiceView.phase === 'review'")
  const recording = sheet.indexOf("this.voiceView.phase === 'recording'")
  const idle = sheet.indexOf("this.voiceView.phase === 'idle' || this.voiceView.phase === 'error'")
  assert.ok(review > 0 && recording > review && idle > recording,
    'the phase branches keep the documented order: review, recording, idle/error')
  const insert = sheet.indexOf("'insert_voice_draft'")
  const stop = sheet.indexOf("'stop_voice_recording'")
  const start = sheet.indexOf("'start_voice_recording'")
  assert.ok(insert > review && insert < recording, 'the insert button only renders in review')
  assert.ok(stop > recording && stop < idle, 'the stop button only renders while recording')
  assert.ok(start > idle, 'the start button only renders in idle/error')
})
