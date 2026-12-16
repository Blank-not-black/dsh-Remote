'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8')
const moduleApi = require(path.join(ROOT, 'public', 'reasoning-translation.js'))

// attach() only needs addEventListener at load time; clicking a toolbar button
// then drives translateRow without building the chat DOM.
function toolbarDocument() {
  const listeners = new Map()
  return {
    document: {
      addEventListener(type, handler) { listeners.set(type, handler) },
      getElementById() { return null },
    },
    click(action, key) {
      const handler = listeners.get('click')
      assert.equal(typeof handler, 'function', 'click listener is bound')
      const button = { disabled: false, dataset: { reasoningAction: action, reasoningKey: key } }
      handler({ target: { closest: () => button }, preventDefault() {}, stopPropagation() {} })
    },
  }
}

async function waitFor(check, label, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('timed out waiting for ' + label)
}

test('机器翻译：分段与官方客户端一致（段落、空白后缀、UTF-16 上限）', () => {
  assert.deepEqual(moduleApi.splitReasoning('第一段\n\n第二段', false, 4000), [
    { text: '第一段', suffix: '\n\n', complete: true },
    { text: '第二段', suffix: '', complete: true },
  ])
  assert.deepEqual(moduleApi.splitReasoning('仍在思考的尾巴', true, 4000), [
    { text: '仍在思考的尾巴', suffix: '', complete: false },
  ])
  assert.deepEqual(moduleApi.splitReasoning('aaaaaaaaaa bbbbbbbbbb ccc', false, 10), [
    { text: 'aaaaaaaaaa', suffix: ' ', complete: true },
    { text: 'bbbbbbbbbb', suffix: ' ', complete: true },
    { text: 'ccc', suffix: '', complete: true },
  ])
  // A split never separates a surrogate pair (emoji), same as the official consumer.
  const emoji = 'a'.repeat(9) + '😀' + 'bbbbb'
  assert.deepEqual(moduleApi.splitReasoning(emoji, false, 10), [
    { text: 'a'.repeat(9), suffix: '', complete: true },
    { text: '😀bbbbb', suffix: '', complete: true },
  ])
  // Trailing whitespace becomes the fragment suffix, not part of the request text.
  assert.deepEqual(moduleApi.splitReasoning('词'.repeat(12), false, 10), [
    { text: '词'.repeat(10), suffix: '', complete: true },
    { text: '词'.repeat(2), suffix: '', complete: true },
  ])
  assert.deepEqual(moduleApi.splitReasoning('', false, 4000), [{ text: '', suffix: '', complete: true }])
})

test('机器翻译：译文片段与原文混排，保留空白和未翻译部分', () => {
  const fragments = moduleApi.splitReasoning('第一段\n\n第二段\n\n第三段', false, 4000)
  const composed = moduleApi.composeFragments(fragments, text => text === '第一段' ? 'First' : undefined)
  assert.equal(composed.text, 'First\n\n第二段\n\n第三段')
  assert.equal(composed.translated, 1)
  assert.equal(composed.total, 3)
  const complete = moduleApi.composeFragments(fragments, text => '<' + text + '>')
  assert.equal(complete.text, '<第一段>\n\n<第二段>\n\n<第三段>')
  assert.equal(complete.translated, 3)
  // An unfinalized streaming paragraph is never replaced.
  const running = moduleApi.composeFragments([{ text: 'tail', suffix: '', complete: false }], () => 'DO NOT USE')
  assert.equal(running.text, 'tail')
  assert.equal(running.total, 0)
})

test('机器翻译：会话记录配对、最新结果优先并可按语言筛选', () => {
  const index = moduleApi.createRecordIndex()
  // A result page may load before its request when history pages overlap.
  assert.equal(index.apply({ type: 'plugin:translator/result', seq: 9, data: { requestSeq: 7, text: '你好' } }), true)
  assert.equal(index.apply({ type: 'plugin:translator/request', seq: 7, data: { text: 'hello', targetLanguage: 'zh', provider: 'bing' } }), true)
  assert.equal(index.lookup('hello', ''), '你好')
  assert.equal(index.lookup('hello', 'zh'), '你好')
  assert.equal(index.lookup('hello', 'zh-CN'), '你好')
  assert.equal(index.lookup('hello', 'en'), undefined, 'a stale language is not shown')
  assert.equal(index.lookup('missing', ''), undefined)
  // Newer same-source records win for the language-agnostic view; per-language
  // records are retained so switching preferences can reuse them.
  index.apply({ type: 'plugin:translator/request', seq: 11, data: { text: 'hello', targetLanguage: 'en', provider: 'bing' } })
  index.apply({ type: 'plugin:translator/result', seq: 12, data: { requestSeq: 11, text: 'Hi' } })
  assert.equal(index.lookup('hello', ''), 'Hi')
  assert.equal(index.lookup('hello', 'zh'), '你好')
  assert.equal(index.lookup('hello', 'en'), 'Hi')
  // Unrelated records and malformed payloads are ignored.
  assert.equal(index.apply({ type: 'plugin:translator/result', seq: 13, data: { requestSeq: 'x', text: 'bad' } }), false)
  assert.equal(index.apply({ type: 'assistant/message', seq: 14, data: {} }), false)
  assert.equal(index.apply(null), false)
  index.remember('fragment', '译文', { targetLanguage: 'zh', provider: 'bing' })
  assert.equal(index.lookup('fragment', 'zh'), '译文')
  assert.equal(index.size, 2)
  index.clear()
  assert.equal(index.lookup('hello', ''), undefined)
})

test('机器翻译：Host 未启用插件时不产生任何翻译界面状态', async () => {
  const controller = moduleApi.attach({
    sessionId: () => 's1',
    connectionKey: () => 'c1',
    rpc: async method => { throw Object.assign(new Error('translation unavailable'), { rpcRejected: true }) },
    language: () => 'zh',
    source: () => '',
  })
  assert.equal(await controller.refresh(), false)
  assert.equal(controller.enabled, false)
  assert.equal(controller.viewFor('reasoning:1', 'some reasoning'), null)
})

test('机器翻译：启用后复用会话里已保存的译文，并只翻译缺失片段', async () => {
  const calls = []
  const controller = moduleApi.attach({
    sessionId: () => 'session-1',
    connectionKey: () => 'connection-1',
    rpc: async (method, payload) => {
      calls.push({ method, payload })
      if (method === 'cotTranslation.limits') {
        return { maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: 'zh' }, availableProviders: ['bing', 'google'] }
      }
      if (method === 'cotTranslation.translate') return 'T(' + payload.text + ')'
      throw new Error('unexpected method ' + method)
    },
    language: () => 'zh',
    source: () => '',
    labels: () => ({ original: '原文', translation: '译文' }),
  })
  assert.equal(await controller.refresh(), true)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { method: 'cotTranslation.limits', payload: {} })

  controller.observe('session-1', [
    { event: { type: 'plugin:translator/request', seq: 3, data: { text: '第二段', targetLanguage: 'zh', provider: 'bing' } } },
    { event: { type: 'plugin:translator/result', seq: 4, data: { requestSeq: 3, text: 'Second' } } },
    { event: { type: 'assistant/message', seq: 5, data: { content: [] } } },
  ])
  const view = controller.viewFor('reasoning:0', '第一段\n\n第二段')
  assert.equal(view.text, '第一段\n\nSecond')
  assert.equal(view.translated, 1)
  assert.equal(view.total, 2)
  assert.equal(view.view, 'translated')
  assert.equal(view.ready, true)
  assert.equal(view.pending, false)
  // The row render path asks the same controller, so re-renders draw the
  // translation directly instead of the original text.
  assert.equal(typeof moduleApi.rowView, 'function')
  const rendered = moduleApi.rowView('reasoning:0', '第一段\n\n第二段')
  assert.equal(rendered.text, '第一段\n\nSecond')
  const toolbar = moduleApi.toolbarHtml('reasoning:0', rendered)
  assert.match(toolbar, /class="activity-reasoning-toolbar"/)
  assert.match(toolbar, /原文/)
  const escaped = moduleApi.toolbarHtml('k"<x', rendered)
  assert.match(escaped, /data-reasoning-key="k&quot;&lt;x"/)
  assert.doesNotMatch(escaped, /k"<x/)
  // A different session resets the index instead of leaking translations across Sessions.
  controller.sync()
  const stale = controller.viewFor('reasoning:1', '第二段')
  assert.equal(stale.text, 'Second')
})

test('机器翻译：渲染思考行时直接画出译文，避免重渲染先闪原文', () => {
  const context = { window: { I18N: { lang: 'zh' }, DshReasoningTranslation: null } }
  vm.createContext(context)
  vm.runInContext(read('public/activity.js'), context)
  const activity = context.window.DshActivity
  const calls = []
  context.window.DshReasoningTranslation = {
    rowView: (key, source) => {
      calls.push({ key, source })
      return { text: '你好\n\n世界', translated: 2, total: 2, view: 'translated', pending: false, failed: false, ready: true }
    },
    toolbarHtml: () => '<div class="activity-reasoning-toolbar">TOOLBAR</div>',
  }
  const html = activity.reasoning({ text: 'Hello\n\nWorld', key: 'reasoning:1' })
  assert.match(html, /你好/)
  assert.match(html, /TOOLBAR/)
  assert.doesNotMatch(html, />Hello</)
  assert.deepEqual(calls, [{ key: 'reasoning:1', source: 'Hello\n\nWorld' }])

  // The original view keeps the source text but still renders the toolbar.
  context.window.DshReasoningTranslation.rowView = () => ({ text: '你好', translated: 1, total: 1, view: 'original', pending: false, failed: false, ready: true })
  const original = activity.reasoning({ text: 'Hello', key: 'reasoning:2' })
  assert.match(original, />Hello</)
  assert.match(original, /TOOLBAR/)

  // Live reasoning must never consult or render the translation layer.
  context.window.DshReasoningTranslation.rowView = () => { throw new Error('live rows must not translate') }
  const live = activity.reasoning({ text: 'Streaming', key: 'live-reasoning:1', live: true })
  assert.match(live, /Streaming/)
  assert.doesNotMatch(live, /TOOLBAR/)
})

test('机器翻译：文案与键值在渲染期工具栏中转义', () => {
  const controller = moduleApi.attach({
    sessionId: () => 's-escape',
    connectionKey: () => 'c-escape',
    rpc: async (method) => {
      if (method === 'cotTranslation.limits') return { maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: 'zh' }, availableProviders: ['bing'] }
      throw new Error('unexpected method ' + method)
    },
    language: () => 'zh',
    source: () => '',
    labels: () => ({ original: '原<文>', translation: '译"文"', retry: '重试' }),
  })
  const view = { text: 'x', translated: 1, total: 1, view: 'translated', pending: true, failed: false, ready: true }
  const html = moduleApi.toolbarHtml('k<"&', view)
  assert.match(html, /原&lt;文&gt;/)
  assert.match(html, /data-reasoning-key="k&lt;&quot;&amp;"/)
  assert.match(html, /activity-reasoning-state">…/)
  assert.equal(controller.enabled, false)
})

test('机器翻译：同一条消息内的重复段落只发一次付费请求', async () => {
  const root = toolbarDocument()
  const previous = global.document
  global.document = root.document
  try {
    const translations = []
    const controller = moduleApi.attach({
      sessionId: () => 'dup-session',
      connectionKey: () => 'dup-connection',
      rpc: async (method, payload) => {
        if (method === 'cotTranslation.limits') return { maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: 'zh' }, availableProviders: ['bing'] }
        if (method === 'cotTranslation.translate') {
          translations.push(payload.text)
          return 'T(' + payload.text + ')'
        }
        throw new Error('unexpected method ' + method)
      },
      language: () => 'zh',
      source: () => '',
    })
    assert.equal(await controller.refresh(), true)
    const source = '重复段落\n\n重复段落\n\n不同段落'
    const initial = controller.viewFor('reasoning:dup', source)
    assert.equal(initial.translated, 0)
    assert.equal(initial.total, 3)
    root.click('translate', 'reasoning:dup')
    await waitFor(() => {
      const view = controller.viewFor('reasoning:dup', source)
      return view.ready && !view.pending && view.translated === 3
    }, 'deduplicated translation')
    assert.deepEqual(translations, ['重复段落', '不同段落'])
    assert.equal(controller.viewFor('reasoning:dup', source).text, 'T(重复段落)\n\nT(重复段落)\n\nT(不同段落)')
  } finally {
    if (previous === undefined) delete global.document
    else global.document = previous
  }
})

test('机器翻译：请求等待时切换连接，迟到译文不写入缓存也不落到新连接', async () => {
  let connection = 'conn-1'
  let release
  const gate = new Promise(resolve => { release = resolve })
  let started
  const startedPromise = new Promise(resolve => { started = resolve })
  const root = toolbarDocument()
  const previous = global.document
  global.document = root.document
  try {
    const controller = moduleApi.attach({
      sessionId: () => 'late-session',
      connectionKey: () => connection,
      rpc: async (method, payload) => {
        if (method === 'cotTranslation.limits') return { maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: 'zh' }, availableProviders: ['bing'] }
        if (method === 'cotTranslation.translate') {
          started()
          await gate
          return '迟到译文(' + payload.text + ')'
        }
        throw new Error('unexpected method ' + method)
      },
      language: () => 'zh',
      source: () => '',
    })
    assert.equal(await controller.refresh(), true)
    const source = 'late paragraph'
    assert.equal(controller.viewFor('reasoning:late', source).text, source)
    root.click('translate', 'reasoning:late')
    await startedPromise
    // The connection moved on but the controller has not re-synced yet: this is
    // the window where a late reply used to be cached as if it belonged to conn-2.
    connection = 'conn-2'
    release()
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(controller.recordCount, 0, 'late reply is not cached for the new connection')
    assert.equal(await controller.refresh(), true)
    const view = controller.viewFor('reasoning:late', source)
    assert.equal(view.text, source)
    assert.equal(view.translated, 0)
    assert.equal(view.ready, false)
  } finally {
    if (previous === undefined) delete global.document
    else global.document = previous
  }
})

test('机器翻译：迟到的旧回复不清理重试请求的等待态，也不触发重复付费', async () => {
  const root = toolbarDocument()
  const previous = global.document
  global.document = root.document
  try {
    let preference = 'zh'
    const resolvers = []
    const translations = []
    const controller = moduleApi.attach({
      sessionId: () => 'retry-session',
      connectionKey: () => 'retry-connection',
      rpc: async (method, payload) => {
        if (method === 'cotTranslation.limits') return { maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: preference }, availableProviders: ['bing'] }
        if (method === 'cotTranslation.translate') {
          translations.push({ text: payload.text, language: payload.targetLanguage })
          return new Promise(resolve => { resolvers.push(resolve) })
        }
        throw new Error('unexpected method ' + method)
      },
      language: () => 'zh',
      source: () => '',
    })
    assert.equal(await controller.refresh(), true)
    const source = 'retry paragraph'
    controller.viewFor('reasoning:retry', source)
    root.click('translate', 'reasoning:retry')
    await waitFor(() => translations.length === 1, 'first request')
    preference = 'en'
    assert.equal(await controller.refresh(), true)
    root.click('translate', 'reasoning:retry')
    await waitFor(() => translations.length === 2, 'retry request')
    assert.equal(translations[0].language, 'zh')
    assert.equal(translations[1].language, 'en')

    // The aborted first request answers after the newer request is waiting; its
    // finalizer must not clear the newer request's pending state.
    resolvers[0]('old-zh')
    await new Promise(resolve => setImmediate(resolve))
    const pendingView = controller.viewFor('reasoning:retry', source)
    assert.equal(pendingView.pending, true, 'newer request is still pending')
    assert.equal(pendingView.failed, false)
    root.click('translate', 'reasoning:retry')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(translations.length, 2, 'no duplicate paid request')

    resolvers[1]('new-en')
    await waitFor(() => {
      const view = controller.viewFor('reasoning:retry', source)
      return view.ready && !view.pending
    }, 'retry result')
    assert.equal(controller.viewFor('reasoning:retry', source).text, 'new-en')
    assert.equal(controller.recordCount, 1, 'the late old-language reply is not cached')
  } finally {
    if (previous === undefined) delete global.document
    else global.document = previous
  }
})

test('机器翻译：换主机后迟到的 limits 不覆盖新主机、不释放新探测', async () => {
  for (const late of ['resolve', 'reject']) {
    for (const order of ['after-b', 'before-b']) {
      const root = toolbarDocument()
      const previous = global.document
      global.document = root.document
      try {
        let connection = 'host-A'
        const limits = []
        const translations = []
        const label = late + '/' + order
        const controller = moduleApi.attach({
          sessionId: () => 'shared-session',
          connectionKey: () => connection,
          rpc: (method, payload) => {
            if (method === 'cotTranslation.limits') return new Promise((resolve, reject) => { limits.push({ resolve, reject }) })
            if (method === 'cotTranslation.translate') {
              translations.push({ text: payload.text, targetLanguage: payload.targetLanguage, provider: payload.provider })
              return Promise.resolve('B(' + payload.text + ')')
            }
            return Promise.reject(new Error('unexpected method ' + method))
          },
          language: () => 'zh',
          source: () => '',
        })

        const probeA = controller.refresh()
        await waitFor(() => limits.length === 1, label + ' A limits probe')
        controller.observe('shared-session', [
          { event: { type: 'plugin:translator/request', seq: 1, data: { text: 'hello', targetLanguage: 'zh', provider: 'bing' } } },
          { event: { type: 'plugin:translator/result', seq: 2, data: { requestSeq: 1, text: 'A译文' } } },
        ])
        assert.equal(controller.recordCount, 1, label + ': A history is indexed')

        connection = 'host-B'
        controller.sync()
        assert.equal(controller.recordCount, 0, label + ': A history does not follow the shared Session id')
        assert.equal(controller.rowCount, 0, label + ': A rows are dropped')

        const probeB = controller.refresh()
        await waitFor(() => limits.length === 2, label + ' B limits probe')
        if (order === 'after-b') {
          limits[1].resolve({ maxTextChars: 4000, preferences: { provider: 'google', targetLanguage: 'en' } })
          assert.equal(await probeB, true, label + ': B probe succeeds')
        }

        if (late === 'reject') limits[0].reject(new Error('A limits failed late'))
        else limits[0].resolve({ maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: 'zh' } })
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(await probeA, false, label + ': late A probe is discarded')

        if (order === 'before-b') {
          // A's late reply must not release B's still-pending shared probe.
          void controller.refresh()
          await new Promise(resolve => setImmediate(resolve))
          assert.equal(limits.length, 2, label + ': B probe promise is kept')
          limits[1].resolve({ maxTextChars: 4000, preferences: { provider: 'google', targetLanguage: 'en' } })
          assert.equal(await probeB, true, label + ': B probe succeeds')
        }

        assert.equal(controller.enabled, true, label + ': B capability survives the late A reply')
        const source = 'hello'
        const view = controller.viewFor('row', source)
        assert.ok(view, label + ': B row renders')
        assert.equal(view.text, source)
        assert.equal(view.translated, 0, label + ': A translation is not reused')
        root.click('translate', 'row')
        await waitFor(() => translations.length === 1, label + ' B translation request')
        assert.deepEqual(translations[0], { text: 'hello', targetLanguage: 'en', provider: 'google' }, label + ': B preferences are used')
      } finally {
        if (previous === undefined) delete global.document
        else global.document = previous
      }
    }
  }
})

test('机器翻译：新主机不可用时旧主机的迟到 limits 不能重新启用界面', async () => {
  let connection = 'host-A'
  const limits = []
  const controller = moduleApi.attach({
    sessionId: () => 'shared-session',
    connectionKey: () => connection,
    rpc: (method) => {
      if (method === 'cotTranslation.limits') return new Promise((resolve, reject) => { limits.push({ resolve, reject }) })
      throw new Error('unexpected method ' + method)
    },
    language: () => 'zh',
    source: () => '',
  })
  const probeA = controller.refresh()
  await waitFor(() => limits.length === 1, 'A limits probe')
  connection = 'host-B'
  controller.sync()
  const probeB = controller.refresh()
  await waitFor(() => limits.length === 2, 'B limits probe')
  limits[1].reject(new Error('plugin missing on B'))
  assert.equal(await probeB, false)
  assert.equal(controller.enabled, false)
  limits[0].resolve({ maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: 'zh' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await probeA, false)
  assert.equal(controller.enabled, false, 'late A success does not enable translation on B')
  assert.equal(controller.viewFor('row', 'hello'), null)
})

test('网关：思考翻译使用官方 cotTranslation/limits 与 translate 端点', async () => {
  const context = gatewayBridge()
  const requests = []
  context.callUpstreamRemote = async (endpoint, args) => {
    requests.push({ endpoint, args })
    const value = endpoint === 'cotTranslation/limits'
      ? { maxTextChars: 4000, preferences: { provider: 'bing', targetLanguage: 'auto' }, availableProviders: ['bing'] }
      : 'translated text'
    return { status: 200, body: { result: { ok: true, value } } }
  }

  const limits = await context.translateModernRpc('cotTranslation.limits', {}, 'limits-1')
  assert.equal(requests[0].endpoint, 'cotTranslation/limits')
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].args)), {})
  assert.equal(limits.result.ok, true)
  assert.equal(limits.result.value.maxTextChars, 4000)
  assert.equal(limits.result.value.preferences.targetLanguage, 'auto')

  const translated = await context.translateModernRpc('cotTranslation.translate', {
    text: '第一段', targetLanguage: 'zh', provider: 'bing', sessionId: 's1',
    sourceLanguage: 'zh', unexpected: 'dropped',
  }, 'translate-1')
  assert.equal(requests[1].endpoint, 'cotTranslation/translate')
  assert.deepEqual(JSON.parse(JSON.stringify(requests[1].args)), {
    request: { text: '第一段', targetLanguage: 'zh', sessionId: 's1', provider: 'bing', sourceLanguage: 'zh' },
  })
  assert.equal(translated.result.ok, true)
  assert.equal(translated.result.value, 'translated text')

  const before = requests.length
  for (const payload of [
    { text: '', targetLanguage: 'zh' },
    { text: 'x', targetLanguage: 'not a language!' },
    { targetLanguage: 'zh' },
    { text: 'x', targetLanguage: 'zh', provider: 'unknown-provider' },
  ]) {
    const rejected = await context.translateModernRpc('cotTranslation.translate', payload, 'bad')
    if (payload.provider === 'unknown-provider') {
      // Unknown providers are dropped, never forwarded to the Host.
      assert.equal(rejected.result.ok, true)
      const last = requests.at(-1)
      assert.equal(last.endpoint, 'cotTranslation/translate')
      assert.equal(JSON.parse(JSON.stringify(last.args)).request.provider, undefined)
      continue
    }
    assert.equal(rejected.result.ok, false)
    assert.equal(rejected.result.error.code, 'cotTranslation/invalid-request')
  }
  assert.equal(requests.filter(request => request.endpoint === 'cotTranslation/translate').length, 2)
  assert.ok(requests.length > before)
})

test('网关：思考翻译适配已登记为可回退的生成 RPC，并给翻译单独的等待时间', () => {
  const source = read('gateway.js')
  assert.match(source, /'cotTranslation\.limits', 'cotTranslation\.translate',/)
  assert.match(source, /endpoint = 'cotTranslation\/limits'/)
  assert.match(source, /endpoint = 'cotTranslation\/translate'/)
  assert.match(source, /cotTranslation\/invalid-request/)
  assert.match(source, /method === 'cotTranslation\.translate' \? AbortSignal\.timeout\(120000\)/)
})

test('两个前端外壳都接线：观察记录、同步行、按需翻译并沿用同一渲染模块', () => {
  for (const file of ['public/app.js', 'public/desktop/desktop.js']) {
    const source = read(file)
    assert.match(source, /window\.DshReasoningTranslation\?\.observe\?\.\(/, `${file} observes translator records`)
    assert.match(source, /window\.DshReasoningTranslation\?\.sync\?\.\(\)/, `${file} syncs reasoning rows after render`)
    assert.match(source, /globalThis\.DshReasoningTranslation\?\.attach\(\{/, `${file} attaches the shared controller`)
    assert.match(source, /source:key=>window\.DshActivity\?\.reasoningSource\?\.\(key\)\|\|''/, `${file} translates displayed text`)
    assert.match(source, /rpc:\(method,payload,timeout,signal\)=>rpc\(method,payload,timeout,signal\)/, `${file} reuses the connection RPC`)
  }
  const activity = read('public/activity.js')
  assert.match(activity, /function reasoningSource\(key\)\{return reasoningSources\.get\(String\(key\)\)\}/)
  assert.match(activity, /reasoningSources\.size>600/, 'the source registry stays bounded')
  assert.match(activity, /reasoningSource,/)
  // A translated row is drawn with its translation, never repainted afterwards.
  assert.match(activity, /root\.DshReasoningTranslation\?\.rowView\?\./)
  assert.match(activity, /root\.DshReasoningTranslation\?\.toolbarHtml\?\./)
  assert.match(activity, /value\.live\|\|value\.key==null\?null:/)
  for (const [file, base] of [['public/index.html', 'reasoning-translation.js'], ['public/desktop/desktop.html', '../reasoning-translation.js']]) {
    const html = read(file)
    const script = new RegExp('<script src="' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:\\?dsr-build=[a-f0-9]{64})?"></script>')
    assert.match(html, script, `${file} loads the shared module`)
    assert.match(html, /reasoningOriginal|reasoning\.original/, `${file} carries translation labels`)
  }
  const css = read('public/extensions.css')
  assert.match(css, /\.activity-reasoning-toolbar/)
  assert.match(css, /\.activity-reasoning-action:disabled/)
  const sync = read('scripts/sync-plugin.mjs')
  assert.match(sync, /'reasoning-translation\.js'/)
  assert.match(read('package.json'), /node --check public\/reasoning-translation\.js/)
})

test('思考翻译只在客户端发起 Host 调用，不直连外部翻译服务', () => {
  const source = read('public/reasoning-translation.js')
  assert.doesNotMatch(source, /\bfetch\s*\(/)
  assert.doesNotMatch(source, /translate\.googleapis|edge\.microsoft|deepseek\.com/)
  assert.match(source, /cotTranslation\.limits/)
  assert.match(source, /cotTranslation\.translate/)
  assert.match(source, /plugin:translator\/request/)
  assert.match(source, /plugin:translator\/result/)
})

// The gateway's generated-RPC bridge is exercised in a VM so the real adapter
// mapping runs without a live Host.
function gatewayBridge() {
  const source = read('gateway.js')
  const section = (start, end) => {
    const from = source.indexOf(start)
    const to = source.indexOf(end, from)
    assert.notEqual(from, -1, `missing ${start}`)
    assert.notEqual(to, -1, `missing ${end}`)
    return source.slice(from, to)
  }
  const context = vm.createContext({
    crypto: require('node:crypto'),
    AbortSignal,
    modernState: {
      sessions: new Map(), sessionCursors: new Map(), assistantStreams: new Map(),
      sessionInterests: new Map(), followedSessions: new Set(),
      workspaces: { items: [], archivedSessionIds: [], pinnedSessionIds: [] },
    },
    eventCollectors: { mux: null },
    legacyPush: () => {},
    callUpstreamRemote: async () => ({ status: 200, body: { result: { ok: true, value: {} } } }),
    modernResponseNeedsLegacyFallback: () => false,
    recordCompatibility() {},
    modernReasoningValue: () => ({}),
    UPSTREAM_REQUEST_TIMEOUT_MS: 30000,
  })
  vm.runInContext(
    section('function legacyEnvelope(', 'function modernResponseNeedsLegacyFallback(')
      + section('function applyModernWorkspaceFrame(', 'function modernReasoningValue(')
      + section('async function translateModernRpc(', 'function wsAccept('),
    context,
  )
  return context
}
