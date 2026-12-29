/* Packaged Android WebUI: paired public origins always use the native TLS proxy. */
;(function(root) {
  'use strict'
  if (root.DSH_REMOTE_E2EE_DISABLED === true) {
    root.DshE2eeTransport = { resolve: input => input, mount() {} }
    return
  }
  const bridge = root.NativeE2ee
  if (!bridge?.resolve) return
  const active = new Set()
  function changed(origin) { for (const request of [...active]) if (request.origin === origin) request.cancel() }
  function resolveMapping(input) {
    const original = String(input), value = JSON.parse(bridge.resolve(original))
    if (value.error || typeof value.url !== 'string') throw new Error('E2EE_TRANSPORT_UNAVAILABLE')
    if ((value.secure || value.paired) && !/^(?:http|ws):\/\/127\.0\.0\.1:\d+\/e2ee-[a-f0-9]{48}\//.test(value.url)) throw new Error('E2EE_TRANSPORT_UNAVAILABLE')
    return value
  }
  const resolve = input => resolveMapping(input).url
  function listenerState(mapped) {
    try { return JSON.parse(bridge.localHttpState?.(mapped) || '{}') || {} } catch { return {} }
  }
  function listenerFacts(mapped, initial) {
    if (!initial) return {}
    const current = listenerState(mapped)
    return {
      relayProxyId: initial.relayProxyId,
      relayListenerBefore: initial.relayListener,
      relayListenerAfter: current.relayListener,
      relayAcceptBefore: initial.relayAcceptCount,
      relayAcceptAfter: current.relayAcceptCount,
      relaySlotLimit: initial.relaySlotLimit,
      relaySlotsUsedBefore: initial.relaySlotsUsed,
      relaySlotsUsedAfter: current.relaySlotsUsed,
      relayBusyBefore: initial.relayBusyCount,
      relayBusyAfter: current.relayBusyCount,
    }
  }
  async function nativeHttp({ mapped, init, signal, traceId, route, method, timeout, start, read }) {
    const initial = listenerState(mapped)
    const started = Date.now()
    let id, status, stage = 'native-unavailable', response
    try {
      if (signal.aborted) { stage = 'native-aborted'; return null }
      const headers = new Headers(init.headers)
      id = start(headers.get('authorization') || '', headers.get('x-dsh-remote-client-id') || '')
      if (!id) return null
      stage = 'native-timeout'
      while (!signal.aborted && Date.now() - started < timeout) {
        const raw = bridge.pollHttpRequest(id)
        if (raw) {
          const result = JSON.parse(raw)
          stage = result.outcome
          status = result.status || undefined
          if (stage === 'native-response') {
            stage = 'native-invalid'
            response = read(result)
            if (response) stage = 'native-response'
          }
          return response || null
        }
        await new Promise(resolve => setTimeout(resolve, 60))
      }
      if (signal.aborted) stage = 'native-aborted'
      return null
    } catch {
      if (stage !== 'native-invalid') stage = 'native-network'
      return null
    } finally {
      if (id) { try { bridge.cancelHttpRequest(id) } catch {} }
      root.DshDiagnostics?.record('relay.native', {
        ...listenerFacts(mapped, initial), phase: response?.ok ? 'response' : 'failed', relayStage: stage, relayMode: 'mapped',
        relayRoute: route, httpMethod: method, traceId, httpStatus: status, durationMs: Date.now() - started,
      })
    }
  }
  function jsonResponse(body, status) {
    return new Response([204, 205, 304].includes(status) ? null : body, { status, headers: { 'content-type': 'application/json' } })
  }
  function nativeSessionList(mapped, init, signal, traceId) {
    if (typeof bridge.startListProbe !== 'function' || signal.aborted || typeof init?.body !== 'string') return null
    let body
    try { body = JSON.parse(init.body) } catch { return null }
    if (body?.type !== 'client-request' || body.method !== 'session.list' || typeof body.rpcId !== 'string'
      || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload) || Object.keys(body.payload).length) return null
    return nativeHttp({ mapped, init, signal, traceId, route: 'session.list', method: 'POST', timeout: 6000,
      start: (auth, clientId) => bridge.startListProbe(mapped, auth, clientId, body.rpcId),
      read: ({ status, body }) => {
        if (status !== 200) return null
        const rpc = JSON.parse(body)?.result
        return rpc?.ok === true && Array.isArray(rpc.value?.items) ? jsonResponse(body, status) : null
      },
    })
  }
  function nativeHistory(mapped, init, signal, traceId) {
    return nativeHttp({ mapped, init, signal, traceId, route: 'session.history', method: 'POST', timeout: 13000,
      start: (auth, clientId) => bridge.startHistoryRequest(mapped, auth, clientId, init.body),
      read: ({ status, body }) => jsonResponse(body, status),
    })
  }
  async function nativeOperation(mapped, method, init, signal) {
    if (signal.aborted) throw signal.reason
    const body = method === 'POST' ? init.body : null
    if (body?.length > 4 * 1024 * 1024) return jsonResponse('{"error":"body-too-large"}', 413)
    const response = await nativeHttp({ mapped, init, signal, route: 'operations', method, timeout: 15000,
      start: (auth, clientId) => bridge.startOperationRequest(mapped, method, auth, clientId, body),
      read: ({ status, body }) => jsonResponse(body, status),
    })
    if (signal.aborted) throw signal.reason
    if (!response) throw new TypeError('E2EE_OPERATION_TRANSPORT_FAILED')
    return response
  }
  const fetch = root.fetch.bind(root)
  root.fetch = function(input, init) {
    let diagnostic, diagnosticRoute, relayMode, mapped, initialListener, cleanup
    try {
      const request = typeof root.Request === 'function' && input instanceof root.Request
      const url = request ? input.url : new URL(String(input), root.location.href).href
      const parsed = new URL(url)
      const method = String(init?.method || (request ? input.method : 'GET')).toUpperCase()
      if (typeof bridge.httpDiagnostics === 'function' && method === 'POST') {
        const route = parsed.pathname.slice(5)
        if (parsed.pathname.startsWith('/api/') && ['session.list', 'session.history', 'ws-ticket', 'operations'].includes(route)) diagnosticRoute = route
      }
      const mapping = resolveMapping(url)
      mapped = mapping.url
      relayMode = mapped === url ? 'direct' : 'mapped'
      const useNativeOperation = relayMode === 'mapped' && mapping.secure === true && !request
        && typeof bridge.startOperationRequest === 'function' && parsed.pathname === '/api/operations'
        && (method === 'POST' ? typeof init?.body === 'string' && /^\?id=[A-Za-z0-9_-]{16,80}$/.test(parsed.search)
          : method === 'GET' && init?.body == null && /^\?(?:scope=1|id=[A-Za-z0-9_-]{16,80}(?:&expectedReceiptScope=[a-f0-9]{64})?)$/.test(parsed.search))
      const useNativeTicket = relayMode === 'mapped' && mapping.secure === true && !request && method === 'POST'
        && parsed.pathname === '/api/ws-ticket' && !parsed.search && init?.body == null && typeof bridge.startTicketRequest === 'function'
      const useNativeHistory = relayMode === 'mapped' && mapping.secure === true && !request && method === 'POST'
        && parsed.pathname === '/api/session.history' && !parsed.search && typeof init?.body === 'string'
        && init.body.length <= 8192 && typeof bridge.startHistoryRequest === 'function'
      if (!useNativeOperation && !useNativeTicket && diagnosticRoute) diagnostic = root.DshDiagnostics?.start('relay.fetch', { relayRoute: diagnosticRoute, httpMethod: method })
      if (diagnostic && relayMode === 'mapped') initialListener = listenerState(mapped)
      const controller = new root.AbortController(), signal = init?.signal || (request ? input.signal : null)
      const cancel = () => controller.abort(signal?.reason), entry = { origin: parsed.origin, cancel: () => controller.abort() }
      if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true })
      active.add(entry)
      cleanup = () => { active.delete(entry); signal?.removeEventListener('abort', cancel) }
      if (useNativeOperation) return nativeOperation(mapped, method, init || {}, controller.signal).finally(cleanup)
      const browserFetch = () => fetch(mapped === url ? input : request ? new root.Request(mapped, input) : mapped, { ...init, signal: controller.signal })
      if (useNativeTicket) {
        return nativeHttp({ mapped, init, signal: controller.signal, route: 'ws-ticket', method, timeout: 6000,
          start: (auth, clientId) => bridge.startTicketRequest(mapped, auth, clientId),
          read: ({ status, body }) => jsonResponse(body, status),
        }).then(response => {
          if (controller.signal.aborted) throw controller.signal.reason
          return response || browserFetch()
        }).finally(cleanup)
      }
      const result = browserFetch()
      if (!diagnostic && !useNativeHistory) return result.finally(cleanup)
      return result.then(response => {
        diagnostic?.end({ ...listenerFacts(mapped, initialListener), phase: response.ok ? 'response' : 'failed', relayStage: 'response', relayMode, httpStatus: response.status })
        return response
      }, async error => {
        diagnostic?.end({ ...root.DshDiagnostics.errorFacts(error), ...listenerFacts(mapped, initialListener), phase: 'failed', relayStage: 'fetch-failed', relayMode })
        if (error.name === 'TypeError' && !controller.signal.aborted) {
          let recovered
          if (useNativeHistory) recovered = await nativeHistory(mapped, init, controller.signal, diagnostic?.traceId)
          else if (relayMode === 'mapped' && !request && method === 'POST' && parsed.pathname === '/api/session.list' && !parsed.search) {
            recovered = await nativeSessionList(mapped, init, controller.signal, diagnostic?.traceId)
          }
          if (controller.signal.aborted) throw controller.signal.reason || error
          if (recovered) return recovered
        }
        throw error
      }).finally(cleanup)
    } catch (error) {
      cleanup?.()
      if (!mapped && diagnosticRoute) diagnostic = root.DshDiagnostics?.start('relay.fetch', { relayRoute: diagnosticRoute, httpMethod: 'POST' })
      diagnostic?.end({ ...root.DshDiagnostics.errorFacts(error), ...listenerFacts(mapped, initialListener), phase: 'failed', relayStage: relayMode ? 'fetch-failed' : 'resolve-failed', relayMode })
      return Promise.reject(error)
    }
  }
  if (root.WebSocket) {
    const WebSocket = root.WebSocket
    root.WebSocket = class extends WebSocket {
      constructor(url, protocols) {
        const original = new URL(String(url), root.location.href)
        super(resolve(original.href), ...(protocols === undefined ? [] : [protocols]))
        const entry = { origin: original.origin.replace(/^wss:/, 'https:'), cancel: () => this.close() }; active.add(entry)
        this.addEventListener?.('close', () => active.delete(entry), { once: true })
      }
    }
  }
  if (root.XMLHttpRequest) {
    const open = root.XMLHttpRequest.prototype.open
    const entries = new WeakMap()
    root.XMLHttpRequest.prototype.open = function(method, url, ...args) {
      const original = new URL(String(url), root.location.href), mapped = resolve(original.href)
      const previous = entries.get(this); if (previous) active.delete(previous)
      const result = open.call(this, method, mapped, ...args)
      const entry = { origin: original.origin, cancel: () => this.abort() }; active.add(entry); entries.set(this, entry)
      this.addEventListener?.('loadend', () => active.delete(entry), { once: true })
      return result
    }
  }
  function externalAllowed(input) {
    try { const state = JSON.parse(bridge.info(new URL(String(input), root.location.href).origin)); return !state.configured && !state.required } catch { return false }
  }
  const externalNotice = () => root.alert?.(root.I18N?.lang === 'en' ? 'Use this paired relay inside the app. Open management locally on your host.' : '此配对中转需要在应用内使用；管理页面请从主机本地打开。')
  if (root.open) {
    const open = root.open.bind(root)
    root.open = (url, ...args) => { if (!externalAllowed(url)) { externalNotice(); return null }; return open(url, ...args) }
  }
  root.document?.addEventListener('click', event => {
    const anchor = event.target?.closest?.('a[href]')
    if (anchor && !externalAllowed(anchor.href)) { event.preventDefault(); event.stopImmediatePropagation(); externalNotice() }
  }, true)
  root.DshE2eeTransport = { resolve, mount(target, { connection, onConnect, onModeChange, onAutoPaired, onScan } = {}) {
    if (!target || target.dataset.e2eeMounted) return
    target.dataset.e2eeMounted = 'true'
    const en = () => root.I18N?.lang === 'en', text = (zh, english) => en() ? english : zh
    const guide = document.createElement('section'), title = document.createElement('h3'), explanation = document.createElement('p')
    const progress = document.createElement('p'), button = document.createElement('button'), status = document.createElement('p')
    guide.id = 'relay-phone-pairing'; guide.className = 'relay-pair-guide'; guide.tabIndex = -1
    progress.setAttribute('role', 'status'); progress.className = 'relay-pair-progress'
    const file = document.createElement('input'); file.type = 'file'; file.accept = '.json,application/json'; file.hidden = true
    const autoPair = document.createElement('button'); autoPair.type = 'button'
    const startLabel = text('开始公网配对', 'Pair for public access')
    autoPair.textContent = startLabel
    const logBox = document.createElement('details'), logSummary = document.createElement('summary')
    const logPre = document.createElement('pre'), logActions = document.createElement('div'), logHint = document.createElement('p')
    const logCopy = document.createElement('button'), logRefresh = document.createElement('button'), logClear = document.createElement('button')
    logBox.className = 'relay-pair-log'; logSummary.textContent = text('配对日志（可复制反馈）', 'Pairing log (copy for support)')
    logPre.className = 'relay-pair-log-text'; logPre.setAttribute('aria-live', 'polite')
    logActions.className = 'relay-pair-log-actions'; logHint.className = 'relay-pair-log-hint'; logHint.setAttribute('role', 'status')
    logCopy.type = 'button'; logCopy.textContent = text('复制日志', 'Copy log')
    logRefresh.type = 'button'; logRefresh.textContent = text('刷新', 'Refresh')
    logClear.type = 'button'; logClear.textContent = text('清空', 'Clear')
    function renderLog() {
      try {
        const value = root.DshRelayAutoPair?.logText?.() || ''
        logPre.textContent = value || text('暂无配对记录。', 'No pairing records yet.')
      } catch { logPre.textContent = text('日志读取失败。', 'Could not read the log.') }
    }
    async function copyLog() {
      const value = root.DshRelayAutoPair?.logText?.() || ''
      let ok = false
      try { if (root.navigator?.clipboard?.writeText) { await root.navigator.clipboard.writeText(value); ok = true } } catch {}
      if (!ok) {
        try {
          const area = root.document.createElement('textarea')
          area.value = value; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.top = '-1000px'
          root.document.body.append(area); area.select(); ok = root.document.execCommand?.('copy') === true; area.remove()
        } catch { ok = false }
      }
      logHint.textContent = ok ? text('已复制配对日志。', 'Pairing log copied.') : text('复制失败，请展开日志后手动选择复制。', 'Copy failed. Expand the log and copy it manually.')
    }
    logCopy.addEventListener('click', () => void copyLog())
    logRefresh.addEventListener('click', renderLog)
    logClear.addEventListener('click', () => { root.DshRelayAutoPair?.clearLog?.(); renderLog(); logHint.textContent = text('已清空配对日志。', 'Pairing log cleared.') })
    logActions.append(logCopy, logRefresh, logClear); logBox.append(logSummary, logPre, logActions, logHint)
    autoPair.addEventListener('click', () => {
      const ctx = connection()
      if (!root.DshRelayAutoPair?.localUrl(ctx.url('/relay'))) {
        status.textContent = text('请先连接自己电脑的局域网地址，再配置公网配对。', 'Connect to your computer’s LAN address first, then configure relay pairing.')
        return
      }
      status.textContent = ''
      void root.DshRelayAutoPair.offer({ connection, onPaired: onAutoPaired, force: true, onStatus: value => {
        if (!ctx.valid()) return
        status.textContent = root.DshRelayAutoPair.progress?.(ctx) ? '' : value
        renderLog(); renderMode()
      } })
    })
    const modeLabel = document.createElement('label'), modeSwitch = document.createElement('input'), modeText = document.createElement('span'), modeStatus = document.createElement('p')
    modeLabel.className = 'relay-encryption-switch'; modeSwitch.type = 'checkbox'; modeSwitch.checked = false; modeSwitch.dataset.e2eeToggle = 'true'
    modeText.textContent = text('端到端加密（默认关闭）', 'End-to-end encryption (off by default)'); modeLabel.append(modeSwitch, modeText)
    modeStatus.setAttribute('role', 'status'); modeStatus.className = 'relay-encryption-status'
    title.textContent = text('手机公网配对', 'Pair this phone for public access')
    explanation.textContent = text('电脑开通中转后，用这台手机扫描电脑管理页的连接码。已连上电脑局域网时，也可在这里直接配对。', 'After enabling relay on your computer, scan its connection code with this phone. You can also pair here over an existing LAN connection.')
    const advanced = document.createElement('details'), advancedTitle = document.createElement('summary')
    advancedTitle.textContent = text('配对文件、加密设置与日志', 'Pairing files, encryption and logs')
    button.type = 'button'; button.textContent = text('导入本机配对文件', 'Import local pairing file')
    status.setAttribute('role', 'status')
    const scan = document.createElement('button')
    scan.type = 'button'; scan.textContent = text('扫描电脑连接码', 'Scan computer connection code')
    scan.hidden = typeof onScan !== 'function'
    scan.addEventListener('click', () => onScan?.())
    guide.append(title, explanation, progress, scan, autoPair, status)
    advanced.append(advancedTitle, modeLabel, modeStatus, button, file, logBox)
    target.append(guide, advanced)
    guide.hidden = true; advanced.hidden = true
    let selectedOrigin = '', identity = ''
    // Host policy controls this panel only. A plain or inaccessible computer
    // must never erase the phone's other pairings or shut down their proxies.
    let policy
    async function loadPlanPolicy() {
      guide.hidden = advanced.hidden = true
      selectedOrigin = identity = status.textContent = ''
      try {
        const ctx = policy = connection()
        if (ctx.connected === false) return
        const response = await root.fetch(ctx.url('/relay'), { headers: ctx.headers, cache: 'no-store', redirect:'error', signal: root.AbortSignal?.timeout?.(8000) })
        const value = response.ok ? await response.json() : null
        if (policy !== ctx || !ctx.valid()) return
        const allowed = value?.e2ee?.allowed !== false && value?.e2ee?.enabled === true
        guide.hidden = !allowed
        advanced.hidden = !allowed
        if (allowed) renderMode()
      } catch { /* keep the encryption UI hidden until the host proves eligibility */ }
    }
    void loadPlanPolicy()
    function modeContext() {
      const ctx = connection(), key = JSON.stringify([ctx.url('/relay'),ctx.headers?.authorization||''])
      if (key !== identity) { identity = key; selectedOrigin = new URL(ctx.url('/relay'),root.location.href).origin }
      selectedOrigin = root.DshRelayAutoPair?.pairedOrigin(ctx.url('/relay')) || selectedOrigin
      return ctx
    }
    function renderMode() {
      if (guide.hidden || !policy?.valid()) return
      try {
        const ctx = modeContext(), pairing = root.DshRelayAutoPair?.progress?.(ctx)
        const local = root.DshRelayAutoPair?.localUrl(ctx.url('/relay')) && /^Bearer \S+$/.test(ctx.headers?.authorization || '')
        const message = pairing?.message || (local
          ? text('已选中局域网地址，可以开始公网配对。', 'A LAN address is selected. Start public pairing here.')
          : text('请扫描电脑显示的连接码，或先连接电脑的局域网地址。', 'Scan the code shown on the computer or connect to it over LAN.'))
        if (progress.textContent !== message) progress.textContent = message
        progress.dataset.phase = pairing?.phase || 'idle'
        autoPair.textContent = pairing?.phase === 'ready' || pairing?.phase === 'error'
          ? text('重新验证公网配对', 'Verify public pairing again') : startLabel
        autoPair.disabled = !local || pairing?.phase === 'working'
        scan.disabled = pairing?.phase === 'working'
        const state = JSON.parse(bridge.info(selectedOrigin))
        modeSwitch.checked = !!state.configured && state.encrypted !== false
        modeSwitch.disabled = !!state.tunnel || !!state.error || !state.configured || typeof bridge.setEncryption !== 'function'
        modeStatus.dataset.security = !state.configured || state.error ? 'pending' : modeSwitch.checked ? 'encrypted' : 'legacy'
        modeStatus.textContent = selectedOrigin + ' · ' + (state.error ? text('无法读取安全状态，请重试；不会自动降级。','Security status unavailable. No automatic fallback.') : !state.configured
          ? text('默认关闭，待本地配对；当前连接尚不能标记为已加密。','Off by default; local pairing required. This connection is not yet verified as encrypted.')
          : modeSwitch.checked ? text('端到端加密已启用；每次连接仍需通过主机证书校验。','End-to-end encryption enabled; each connection must verify the host certificate.')
          : text('警告：端到端加密已关闭。仅有 HTTPS，中转方在技术上可读取内容和访问令牌。','Warning: end-to-end encryption is OFF. HTTPS remains, but the relay can technically read content and access tokens.'))
      } catch { modeSwitch.disabled = true; modeStatus.textContent = text('无法读取安全状态。','Security status unavailable.') }
    }
    modeSwitch.addEventListener('change', () => {
      if (guide.hidden || !policy?.valid()) return
      const requested = modeSwitch.checked, ctx = modeContext(), origin = selectedOrigin
      renderMode()
      try {
        const state = JSON.parse(bridge.info(origin))
        if (!state.configured || state.error || !ctx.valid()) return
        if (!requested && !root.confirm(text('确认关闭端到端加密？\n关闭后，中转服务器在技术上可读取对话、图片及 Remote 访问令牌。令牌泄露可能导致主机被操作和模型额度被消耗。外层 HTTPS 仍保留，但不能阻止中转方读取内容。\n此选择仅对当前主机保存，重启后仍生效。取消可保持加密。\n目标：','Turn off end-to-end encryption?\nThe relay can technically read conversations, images and the Remote access token. A leaked token may allow host access and model usage. HTTPS remains but does not hide content from the relay.\nThis choice persists for this host after restart. Cancel to keep encryption.\nHost: ') + origin)) return
        if (!ctx.valid()) return
        const result = JSON.parse(bridge.setEncryption(origin, requested, state.fingerprint, !requested))
        if (result.error || result.encrypted !== requested) throw Error('E2EE_MODE_CHANGE_FAILED')
        changed(origin); onModeChange?.(origin, ctx); renderMode()
        status.textContent = requested ? text('已开启；连接失败时不会自动降级。','Enabled. Connection failures never trigger fallback.') : text('已关闭端到端加密，HTTPS 仍保留。','End-to-end encryption disabled; HTTPS remains.')
      } catch { renderMode(); status.textContent = text('模式未能切换，原设置保留。开启失败时请检查系统和证书，不能跳过校验。','Mode change failed; the previous setting is kept. Check system support and the certificate; verification cannot be skipped.') }
    })
    root.setInterval?.(() => {
      if (!policy?.valid()) void loadPlanPolicy()
      else renderMode()
    }, 1000)
    renderMode(); renderLog()
    if (bridge.supported?.() === false) status.textContent = text('此系统不支持 TLS 1.3，加密模式无法连接。可升级系统；若选择关闭，须先确认风险。','This system lacks TLS 1.3. Upgrade Android, or explicitly acknowledge the risks before disabling encryption.')
    button.addEventListener('click', () => file.click())
    file.addEventListener('change', async () => {
      const ctx = connection(), selected = file.files?.[0]; file.value = ''
      if (!selected || selected.size > 16384) { status.textContent = text('请选择不超过 16KB 的配对 JSON 文件。', 'Select a pairing JSON file up to 16KB.'); return }
      button.disabled = true
      try {
        const json = await selected.text(), pair = JSON.parse(json), url = new URL(pair.relayUrl)
        if (!ctx.valid()) return
        if (url.protocol !== 'https:' || url.pathname !== '/relay/v1/e2ee' || !/^[a-f0-9]{64}$/.test(pair.fingerprint)) throw Error('INVALID_E2EE_PAIRING')
        const old = JSON.parse(bridge.info(url.origin))
        if (old.error) throw Error(old.error)
        const prompt = text('确认此文件来自自己的主机本地？\n主机地址：', 'Confirm this file came locally from your own host?\nHost: ') + url.origin
          + '\n' + text('证书指纹：', 'Certificate fingerprint: ') + pair.fingerprint
          + (old.configured && old.fingerprint !== pair.fingerprint ? '\n' + text('主机证书已改变，此操作将替换旧配对。', 'The host certificate changed. This replaces the previous pairing.') : '')
        if (!root.confirm(prompt) || !ctx.valid()) return
        // Reuse a credential only after the current authenticated host confirms
        // this exact certificate and public origin. Never send host A's token to B.
        let sameHost = false
        try {
          const response = await root.fetch(ctx.url('/relay'), { headers: ctx.headers, signal: root.AbortSignal.timeout(8000) })
          const host = response.ok ? await response.json() : null
          sameHost = host?.e2ee?.fingerprint === pair.fingerprint && new URL(host.publicUrl).origin === url.origin
        } catch {}
        if (!ctx.valid()) return
        const result = JSON.parse(bridge.configure(json, old.fingerprint || ''))
        if (result.error || !result.origin) throw Error('E2EE_IMPORT_FAILED')
        selectedOrigin = result.origin
        changed(result.origin)
        status.textContent = sameHost ? text('加密配对已保存，连接时将校验主机证书。', 'Pairing saved. The host certificate will be verified when connecting.')
          : text('加密配对已保存。请在主机与连接中选择对应公网地址并填写该主机的访问令牌，当前连接的凭证不会自动复用。', 'Pairing saved. Select its public URL in Hosts and connections and enter that host’s access token. The current credential will not be reused automatically.')
        if (sameHost) onConnect?.(result.origin, ctx)
        renderMode()
      } catch { if (ctx.valid()) status.textContent = text('配对导入失败，请检查文件、有效期和主机配置；不会使用旧链路重试。', 'Pairing import failed. Check the file, expiry and host configuration. No legacy fallback will be attempted.') }
      finally { button.disabled = false }
    })
  } }
})(typeof window !== 'undefined' ? window : globalThis)
