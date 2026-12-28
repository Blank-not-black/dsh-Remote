/* The phone observes one turn. Only explicit, foreground requests can read pixels. */
'use strict'
;(function(root) {
  const text = (zh, en) => root.I18N?.lang === 'en' ? en : zh
  function decoded(value) {
    if (typeof value !== 'string') return value
    if (value.length > 65536) return
    try { return JSON.parse(value) } catch {}
  }
  function latest(entries) {
    let start = entries.length - 1
    while (start > 0 && entries[start]?.event?.type !== 'turn/start') start--
    let result, ended = false
    const calls = new Set()
    for (let i = start; i < entries.length; ++i) {
      const {type, data = {}, time} = entries[i]?.event || {}
      if (type === 'turn/end') ended = true
      const call = type === 'tool/call' || type === 'tool/ptc-dispatch-start' || type === 'tool/ptc-dispatch'
      const id = data.callId || data.message?.source?.callId || data.message?.toolCallId
      if (call && ['cua_run_code','cua'].includes(data.name || data.toolName)) {
        const args = decoded(data.arguments ?? data.args ?? data.input)
        const description = typeof args?.description === 'string' ? args.description.slice(0, 180) : ''
        const key = data.subCallId || id
        if (key) calls.add(key)
        result = { ...result, description:description || result?.description || '', seq:entries[start]?.seq, ended:false }
        if (type === 'tool/ptc-dispatch' && !data.isError && args?.params?.windowId &&
            calls.has(data.rootCallId)) result.windowSeen = true
        // Only use the selected application's structured result. Never show
        // listApps entries, selectors, window titles, paths or program text.
        if (type === 'tool/ptc-dispatch' && !data.isError && args?.method === 'getApp' &&
            calls.has(data.rootCallId) && data.content?.[0]?.type === 'text') {
          const selected = decoded(data.content[0].text)
          if (typeof selected?.name === 'string' && selected.appHandle) {
            const app = selected.name.trim().slice(0,120)
            if (app && !/[\\/]/.test(app)) {
              if (result.app && result.app !== app) { delete result.image; delete result.time }
              result.app = app
            }
          }
        }
      }
      if (type !== 'tool/result' || !result || !id || !calls.has(id)) continue
      calls.delete(id)
      const blocks = data.message?.content ?? data.content
      if (!Array.isArray(blocks)) continue
      for (const block of blocks) {
        if (block?.type !== 'image' || !block.attachment?.attachmentId) continue
        result.image = block.attachment
        result.time = time
      }
    }
    return result && { ...result, ended }
  }

  // Used for the connection label only. The gateway decides preview access.
  function localCandidate(url) {
    try {
      const host = new URL(url).hostname
      return /^(?:localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[(?:::1|f[cd][\da-f]{2}:[\da-f:]+|fe[89ab][\da-f]:[\da-f:]+)\])$/i.test(host)
    } catch { return false }
  }

  function question(item, lang) {
    const { id, intent, options, detail } = item
    const filled = value => typeof value === 'string' && value.trim().length > 0
    if (!Array.isArray(options) || !options.every(o => filled(o?.label))) return null
    const en = lang === 'en'
    if (id === 'cua-first-use' && filled(detail) && options.length === 1 && !intent) {
      return { title: en ? 'Before using computer control' : '首次使用电脑控制', labels: new Map([[options[0].label, en ? 'I understand' : '我已了解']]) }
    }
    const app = id === 'cua-app-access'
    if ((!app && id !== 'cua-system-input') || intent?.kind !== 'approval') return null
    const name = intent.subject?.name
    if (app && !filled(name)) return null
    const choices = [
      [intent.approve, en ? 'Allow for this session' : '本会话允许'],
      [intent.reject, en ? 'Deny' : '拒绝']
    ]
    if (intent.remember != null) {
      const { approve, reject } = intent.remember
      if (approve == null && reject == null) return null
      if (approve != null) choices.push([approve, en ? 'Always allow (remember)' : '始终允许（记住选择）'])
      if (reject != null) choices.push([reject, en ? 'Always deny (remember)' : '始终拒绝（记住选择）'])
    }
    const labels = new Map(choices)
    if (labels.size !== choices.length || options.length !== labels.size ||
        new Set(options.map(o => o.label)).size !== labels.size || !options.every(o => labels.has(o.label))) return null
    const title = app
      ? (en ? 'Allow computer control to access this app?' : '允许电脑控制功能访问此应用吗？')
      : (en ? 'Allow system-wide mouse and keyboard input across apps?' : '允许在整个系统中跨应用操作鼠标和键盘吗？')
    const detailText = intent.display?.detail?.[en ? 'en' : 'zh']
    const icon = intent.subject?.icon
    return { title, name: filled(name) ? name : '', labels, detail: filled(detailText) ? detailText : detail,
      icon: typeof icon === 'string' && icon.length <= 65536 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(icon) ? icon : '' }
  }

  let controller
  function mount(host) {
    const wrap = document.getElementById('history-wrap')
    if (!wrap || controller) return
    const ball = document.createElement('button')
    ball.id = 'cua-ball'
    ball.type = 'button'
    ball.hidden = true
    ball.setAttribute('aria-haspopup', 'dialog')
    ball.setAttribute('aria-controls', 'cua-card')
    ball.innerHTML = '<svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4M7 8l3 2-3 2m6 0h3"/></svg><i></i>'
    wrap.append(ball)
    const card = document.createElement('dialog')
    card.id = 'cua-card'
    card.setAttribute('aria-labelledby','cua-title')
    card.innerHTML = '<header><div><strong id="cua-title"></strong><small></small></div><button type="button" data-close>×</button></header>' +
      '<div data-app hidden></div><p></p><div class="cua-frame"><img hidden><span></span></div><small data-note role="status"></small>' +
      '<button type="button" data-answer hidden></button><div class="cua-actions"><button type="button" data-shot></button><button type="button" data-capture hidden></button><button type="button" data-live aria-pressed="false" hidden></button><button type="button" data-stop></button></div>'
    document.body.append(card)
    const find = s => card.querySelector(s)
    const answer = find('[data-answer]')
    const capture = find('[data-capture]'), app = find('[data-app]')
    const shot = find('[data-shot]'), live = find('[data-live]'), stop = find('[data-stop]')
    const image = find('img'), note = find('[data-note]'), blank = find('span')
    image.draggable = false
    const zoom = root.DshImagePreview?.bindZoom(find('.cua-frame'), image)
    let session, turn, connection, info, timer, request, streaming = false, shown, local, epoch = 0
    const valid = token => token === epoch && card.open && !document.hidden && connection?.valid() && session === host.session()
    function clearImage() {
      image.hidden = true
      image.removeAttribute('src')
      zoom?.reset()
      blank.hidden = false
      shown = undefined
    }
    function display(src, label) {
      blank.hidden = true
      image.alt = label
      image.src = src
      image.hidden = false
    }
    function halt() {
      epoch++
      clearTimeout(timer)
      request?.abort()
      request = undefined
      streaming = false
      shot.disabled = capture.disabled = live.disabled = false
      capture.hidden = true
      live.setAttribute('aria-pressed','false')
      live.textContent = text('开启实时','Go live')
      clearImage()
    }
    function collapse() {
      halt()
      if (card.open) card.close()
    }
    function reset() {
      collapse()
      ball.hidden = true
      session = turn = connection = info = undefined
    }
    function update() {
      const running = !info.ended && host.running()
      const pending = host.pending?.()
      const label = pending ? text('电脑操作 · 待确认','Computer use · Review required') : text('电脑操作','Computer use')
      ball.classList.toggle('attention', !!pending)
      ball.title = label
      ball.setAttribute('aria-label', label)
      ball.classList.toggle('active', running)
      if (!card.open) return
      find('strong').textContent = label
      find('[data-close]').setAttribute('aria-label', text('收起','Collapse'))
      const name = pending?.questions?.find(q => q.id === 'cua-app-access')?.intent?.subject?.name || info.app
      app.hidden = !name
      app.textContent = name ? text('应用 · ','App · ') + name : ''
      find('p').textContent = info.description || text('查看本轮应用窗口','View this turn’s application window')
      find('header small').textContent = (running ? text('进行中','Running') : text('本轮已结束','Turn ended')) +
        ' · ' + (streaming ? (local ? text('局域网实时预览','Live on LAN') : text('中转实时预览','Live via relay')) : text('截图模式','Snapshots'))
      answer.hidden = !pending
      answer.textContent = text('查看授权请求','Review permission')
      stop.hidden = !running
      stop.textContent = text('停止本轮','Stop turn')
      shot.hidden = !info.image || streaming
      shot.textContent = shown && shown !== 'capture' && shown !== info.image?.attachmentId ? text('查看新截图','New snapshot') : text('查看截图','View snapshot')
      if (!running) live.hidden = true
      capture.hidden = streaming || !(info.app || info.windowSeen)
      capture.textContent = text('截一张','Capture')
      capture.title = text('截取当前授权窗口，结束后 10 分钟内可用','Capture the authorized window for up to 10 minutes after the turn')
      blank.textContent = streaming ? text('等待下一次窗口操作…','Waiting for the next window action…') :
        info.image ? text('点按查看本轮最近的截图','View the latest snapshot from this turn') : text('本轮还没有返回截图','No snapshot returned this turn')
    }
    function sync() {
      const id = host.session()
      if (!id || !host.visible()) return reset()
      if (session !== id || !connection?.valid()) reset()
      const next = latest(host.entries()) || (host.pending?.() ? { seq:'pending' } : null)
      if (!next) return reset()
      if (turn !== next.seq) reset()
      session = id
      turn = next.seq
      connection ||= host.connection()
      info = next
      ball.hidden = false
      if (streaming && (info.ended || !host.running())) { halt(); note.textContent = text('实时预览已结束','Live preview ended') }
      update()
    }
    async function poll(token) {
      if (!valid(token) || info.ended || !host.running()) return
      if (local !== host.direct()) return collapse()
      try {
        request = new AbortController()
        const started = Date.now()
        const value = await host.preview(session, streaming, request.signal)
        if (!valid(token)) return
        if (local !== host.direct()) return collapse()
        if (!value?.available || value.busy || (streaming && !value.active)) throw Error()
        live.hidden = !value.active || !host.running() || info.ended
        capture.hidden = streaming || !(value.app || info.app || info.windowSeen)
        if (value.app) {
          info.app = value.app
          app.hidden = false
          app.textContent = text('应用 · ','App · ') + value.app
        }
        if (!streaming && !live.hidden && !shown && !shot.disabled) note.textContent = local
          ? text('直连 · 点按截取当前应用窗口','LAN · Tap to capture the current window')
          : text('仅预览已授权窗口，会使用中转流量','Live preview uses relay data and shows only the authorized window')
        if (streaming && ['failed','error'].includes(value.phase)) throw Error()
        if (streaming && value.frame && /^data:image\/jpeg;base64,\/9j\//.test(value.frame) && value.frame.length < 450000) {
          display(value.frame, value.app)
          note.textContent = value.app + ' · ' + new Date().toLocaleTimeString()
        }
        if (streaming && !image.hidden && Date.now() - lastFrame > 2400 && !value.frame) {
          clearImage()
          note.textContent = text('画面已暂停','Preview paused')
        }
        if (streaming && value.frame) lastFrame = Date.now()
        // Count relay round-trip time toward the poll interval so slow reads
        // don't add another full interval before renewing the short lease.
        const delay = local ? 350 : Math.max(0, 350 - (Date.now() - started))
        timer = setTimeout(() => poll(token), streaming ? delay : 2000)
      } catch {
        if (!valid(token)) return
        if (streaming) { halt(); update() }
        live.hidden = true
        if (!shown) note.textContent = text('当前连接或宿主仅支持截图','Snapshots only on this connection or host')
      }
    }
    let lastFrame = 0
    ball.onclick = () => {
      sync()
      if (!info || card.open) return
      halt()
      live.hidden = true
      local = host.direct()
      note.textContent = text('实时预览默认关闭','Live preview is off by default')
      if (info.ended && (info.app || info.windowSeen)) note.textContent = text('本轮结束后 10 分钟内可截取原窗口','Capture the same window for 10 minutes after the turn')
      card.showModal()
      update()
      void poll(epoch)
    }
    shot.onclick = async () => {
      if (!info?.image || !valid(epoch) || streaming || shot.disabled) return
      const token = epoch, ref = info.image, time = new Date(info.time)
      shot.disabled = true
      note.textContent = text('正在读取截图…','Loading snapshot…')
      try {
        const result = await host.attachment(ref, session)
        if (!valid(token)) return
        const mime = result?.attachment?.mediaType
        if (result?.attachment?.attachmentId !== ref.attachmentId || !/^image\/(?:jpeg|png|webp)$/.test(mime)
          || typeof result.data !== 'string' || result.data.length > 16*1024*1024 || !/^[a-z0-9+/]+={0,2}$/i.test(result.data)) throw Error()
        zoom?.reset()
        display('data:' + mime + ';base64,' + result.data, text('操作截图','Snapshot'))
        shown = ref.attachmentId
        note.textContent = text('操作截图','Snapshot') + (Number.isFinite(+time) ? ' · ' + time.toLocaleTimeString() : '')
        update()
      } catch { if (valid(token)) note.textContent = text('截图读取失败，请重试','Could not load snapshot. Retry.') }
      finally { if (valid(token)) shot.disabled = false }
    }
    capture.onclick = async () => {
      if (capture.hidden || capture.disabled || !valid(epoch) || streaming) return
      halt()
      const token = epoch
      capture.hidden = false
      shot.disabled = capture.disabled = live.disabled = true
      note.textContent = text('正在截取授权窗口…','Capturing the authorized window…')
      request = new AbortController()
      try {
        const value = await host.preview(session, 'shot', request.signal)
        if (!valid(token)) return
        if (value?.code === 'busy') {
          note.textContent = text('窗口正忙或刚截过图，请稍后再试','Window busy or recently captured. Try again shortly.')
          return
        }
        if (typeof value?.frame !== 'string' || !value.frame.startsWith('data:image/png;base64,iVBORw0KGgo') ||
            value.frame.length > 16*1024*1024 + 22) throw Error()
        display(value.frame, value.app)
        shown = 'capture'
        note.textContent = text('手动截图','Captured') + ' · ' + value.app + ' · ' + new Date().toLocaleTimeString()
      } catch {
        if (valid(token)) note.textContent = text('无法截图，请检查连接、原窗口和授权是否仍有效','Check the connection, original window and permission.')
      } finally {
        if (valid(token)) {
          shot.disabled = capture.disabled = live.disabled = false
          timer = setTimeout(() => poll(token), 3000)
        }
      }
    }
    live.onclick = () => {
      if (!valid(epoch) || live.hidden || info.ended || !host.running()) return
      if (local !== host.direct()) return collapse()
      const start = !streaming
      halt()
      streaming = start
      live.setAttribute('aria-pressed', String(start))
      live.textContent = start ? text('关闭实时','End live') : text('开启实时','Go live')
      note.textContent = start ? text('仅传输当前应用窗口','Sharing the active app window only') : text('实时预览已关闭','Live preview off')
      update()
      void poll(epoch)
    }
    answer.onclick = () => {
      const pending = host.pending?.()
      if (pending && valid(epoch)) { collapse(); host.answer(pending) }
    }
    stop.onclick = () => { if (valid(epoch)) { collapse(); host.cancel() } }
    card.onclose = () => { if (!card.open) halt() }
    find('[data-close]').onclick = collapse
    card.oncancel = collapse
    card.onclick = e => { if (e.target === card && e.clientX !== undefined) {
      const r = card.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) collapse()
    } }
    document.addEventListener('visibilitychange', () => { if (document.hidden) collapse(); else sync() })
    root.addEventListener('pagehide', collapse)
    root.addEventListener('offline', collapse)
    controller = { sync, reset }
    sync()
  }
  const api = { latest, localCandidate, question, mount, sync: () => controller?.sync(), reset: () => controller?.reset() }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.DshCua = api
})(typeof window === 'undefined' ? globalThis : window)
