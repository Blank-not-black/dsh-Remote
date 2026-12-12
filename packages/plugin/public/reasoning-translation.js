/* DSH reasoning machine translation for the Remote chat.
 * Reads the official cot-translation plugin's durable Session records, splits
 * reasoning exactly like the official client and translates the expanded body
 * through the Host cotTranslation Remote. Zero dependencies; each shell attaches
 * its own rpc/session adapter. The original text always stays in the Session. */
'use strict';
;(function (root) {
  // activity.js renders at most this many UTF-16 units; translating more than
  // the reader can see would only spend requests and grow the cache.
  const SOURCE_LIMIT = 12000
  const MAX_ROWS = 300
  const LIMITS_TIMEOUT_MS = 20000
  const TRANSLATE_TIMEOUT_MS = 90000
  // Host preferences can change from the DSH Plugins page while this client is open.
  const LIMITS_TTL_MS = 5 * 60 * 1000

  function normalizeLanguage(value) {
    const tag = String(value ?? '').trim().toLowerCase()
    if (!tag || tag === 'auto') return ''
    return tag.split('-')[0]
  }

  /**
   * Split reasoning into completed paragraphs and request-sized fragments.
   * Mirrors the official GUI consumer so saved records and new requests share
   * the same source strings.
   * @param {string} text - original reasoning including its exact whitespace.
   * @param {boolean} running - whether the final paragraph may still grow.
   * @param {number} maxTextChars - Host request limit in UTF-16 code units.
   * @returns {{text:string,suffix:string,complete:boolean}[]}
   */
  function splitReasoning(text, running, maxTextChars) {
    const source = String(text ?? '')
    const limit = Number.isSafeInteger(maxTextChars) && maxTextChars >= 2 ? maxTextChars : 4000
    const result = []
    const separator = /\r?\n(?:[\t ]*\r?\n)+/g
    let start = 0
    for (;;) {
      const match = separator.exec(source)
      let remaining = source.slice(start, match?.index ?? source.length)
      while (remaining.length > limit) {
        let cut = limit
        if (/[\uD800-\uDBFF]/.test(remaining.charAt(cut - 1))) cut -= 1
        const whitespace = remaining.slice(0, cut).search(/\s+\S*$/)
        if (whitespace > 0) cut = whitespace
        const piece = remaining.slice(0, cut)
        remaining = remaining.slice(cut)
        const suffix = remaining.match(/^\s+/)?.[0] ?? ''
        remaining = remaining.slice(suffix.length)
        result.push({ text: piece, suffix, complete: true })
      }
      result.push({ text: remaining, suffix: match?.[0] ?? '', complete: match !== null || !running })
      if (match === null) return result
      start = match.index + match[0].length
    }
  }

  /**
   * Compose display text from translated fragments, keeping originals for
   * untranslated or still-streaming pieces.
   * @param {{text:string,suffix:string,complete:boolean}[]} fragments
   * @param {(text:string)=>string|undefined} lookup - translated text by exact source.
   * @returns {{text:string,translated:number,total:number}}
   */
  function composeFragments(fragments, lookup) {
    const list = Array.isArray(fragments) ? fragments : []
    const translate = typeof lookup === 'function' ? lookup : () => undefined
    let text = ''
    let translated = 0
    let total = 0
    for (const fragment of list) {
      const source = String(fragment?.text ?? '')
      const suffix = String(fragment?.suffix ?? '')
      const translatable = fragment?.complete === true && source.trim() !== ''
      if (translatable) total += 1
      const value = translatable ? translate(source) : undefined
      if (typeof value === 'string' && value !== '') {
        text += value + suffix
        translated += 1
      } else text += source + suffix
    }
    return { text, translated, total }
  }

  /**
   * Index `plugin:translator/*` Session records by their exact source text.
   * A later record for the same text wins; language and provider let a reader
   * prefer the currently selected route without losing older records.
   */
  function createRecordIndex() {
    const requests = new Map()
    const results = new Map()
    const bySource = new Map()
    const byLanguage = new Map()
    const isSeq = value => Number.isSafeInteger(value) && value >= 0

    function store(request, text, seq) {
      if (!request || typeof request.text !== 'string' || !request.text) return
      if (typeof text !== 'string' || !text) return
      const record = {
        text,
        targetLanguage: String(request.targetLanguage ?? ''),
        provider: String(request.provider ?? ''),
        seq,
      }
      const previous = bySource.get(request.text)
      if (!previous || previous.seq <= seq) bySource.set(request.text, record)
      // Keep one record per language so a preference switch can reuse the other
      // saved translation instead of billing the same fragment again.
      const language = request.text + '\u0000' + normalizeLanguage(record.targetLanguage)
      const prior = byLanguage.get(language)
      if (!prior || prior.seq <= seq) byLanguage.set(language, record)
    }

    function resolve(seq) {
      if (!requests.has(seq) || !results.has(seq)) return
      store(requests.get(seq), results.get(seq), seq)
    }

    return {
      /**
       * @param {object} event - one committed Session event.
       * @returns {boolean} whether it was a translator record.
       */
      apply(event) {
        if (!event || typeof event.type !== 'string' || typeof event.data !== 'object' || event.data === null) return false
        const data = event.data
        if (event.type === 'plugin:translator/request') {
          if (typeof data.text !== 'string' || !data.text) return false
          const seq = Number(event.seq)
          if (!isSeq(seq)) return false
          requests.set(seq, { text: data.text, targetLanguage: String(data.targetLanguage ?? ''), provider: String(data.provider ?? '') })
          resolve(seq)
          return true
        }
        if (event.type === 'plugin:translator/result') {
          if (typeof data.text !== 'string' || !data.text) return false
          const seq = Number(data.requestSeq)
          if (!isSeq(seq)) return false
          results.set(seq, data.text)
          resolve(seq)
          return true
        }
        return false
      },
      /** Retain a translation this client just received. */
      remember(text, translated, facts = {}) {
        if (typeof text !== 'string' || !text || typeof translated !== 'string' || !translated) return
        store({ text, targetLanguage: String(facts.targetLanguage ?? ''), provider: String(facts.provider ?? '') }, translated, Number.MAX_SAFE_INTEGER)
      },
      /**
       * @param {string} text - exact fragment source.
       * @param {string} [language] - explicit target language; empty accepts the newest record.
       */
      lookup(text, language) {
        const wanted = normalizeLanguage(language)
        const hit = wanted ? byLanguage.get(text + '\u0000' + wanted) : bySource.get(text)
        return hit?.text
      },
      clear() { requests.clear(); results.clear(); bySource.clear(); byLanguage.clear() },
      get size() { return bySource.size },
    }
  }

  function escapeAttribute(value) {
    return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  }

  function attach(options = {}) {
    const state = {
      connection: '',
      session: '',
      enabled: false,
      known: false,
      limitsAt: 0,
      limitsPromise: null,
      // Token of the newest Host capability probe on this connection.
      limitsToken: null,
      maxTextChars: 4000,
      preferences: null,
      records: createRecordIndex(),
      rows: new Map(),
      // Row key -> the token of the newest in-flight request for that row.
      pending: new Map(),
      scope: null,
      bound: false,
    }

    function uiLanguage() {
      try { return String(options.language?.() || 'zh') } catch { return 'zh' }
    }

    function currentSession() {
      try { return String(options.sessionId?.() || '') } catch { return '' }
    }

    function connectionKey() {
      try { return String(options.connectionKey?.() || '') } catch { return '' }
    }

    function labels() {
      try { return options.labels?.() || {} } catch { return {} }
    }

    function sourceOf(key) {
      try { return String(options.source?.(key) || '') } catch { return '' }
    }

    function targetLanguage() {
      const preference = state.preferences?.targetLanguage
      if (!preference || preference === 'auto') return uiLanguage()
      return preference
    }

    function lookupLanguage() {
      const preference = state.preferences?.targetLanguage
      return !preference || preference === 'auto' ? '' : preference
    }

    function abortScope() {
      state.pending.clear()
      if (state.scope) { try { state.scope.abort() } catch {} }
      state.scope = new AbortController()
    }

    function resetScope() {
      state.rows.clear()
      abortScope()
    }

    function resetSession(session) {
      state.session = session
      state.records.clear()
      resetScope()
    }

    function resetConnection() {
      state.enabled = false
      state.known = false
      state.limitsAt = 0
      // A probe (and any row activity) belongs to the connection it was issued
      // on. Retire both so a late reply cannot publish the old Host's
      // capabilities or translations for the new Host's identical Session id.
      state.limitsToken = null
      state.limitsPromise = null
      state.preferences = null
      state.maxTextChars = 4000
      state.records.clear()
      resetScope()
    }

    function trackConnection() {
      const key = connectionKey()
      if (key === state.connection) return
      state.connection = key
      resetConnection()
    }

    function trackSession() {
      const session = currentSession()
      if (session !== state.session) resetSession(session)
      return session
    }

    function ensureScope(session) {
      if (state.session !== session) resetSession(session)
      if (!state.scope) state.scope = new AbortController()
      return state.scope
    }

    function trimRows() {
      while (state.rows.size > MAX_ROWS) state.rows.delete(state.rows.keys().next().value)
    }

    function seedRow(row) {
      const language = lookupLanguage()
      for (const fragment of row.fragments) {
        if (row.values.has(fragment.text)) continue
        const hit = state.records.lookup(fragment.text, language)
        if (hit !== undefined) row.values.set(fragment.text, hit)
      }
    }

    function ensureRow(key, source) {
      let row = state.rows.get(key)
      if (row && row.source === source) { seedRow(row); return row }
      row = {
        source,
        fragments: splitReasoning(source, false, state.maxTextChars),
        values: new Map(),
        view: 'translated',
        pending: false,
        failed: false,
        requested: false,
      }
      state.rows.delete(key)
      state.rows.set(key, row)
      trimRows()
      seedRow(row)
      return row
    }

    function viewFor(key, source) {
      // Rendering calls this while the chat view is being built, before the
      // post-render sync, so a connection or Session switch must be noticed here.
      trackConnection()
      trackSession()
      if (!state.enabled || !source) return null
      const row = ensureRow(key, source)
      const composed = composeFragments(row.fragments, text => row.values.get(text))
      return {
        text: composed.text,
        translated: composed.translated,
        total: composed.total,
        view: row.view,
        pending: row.pending,
        failed: row.failed,
        ready: composed.translated > 0,
      }
    }

    function elementFor(key) {
      if (typeof document === 'undefined') return null
      const host = document.getElementById('history')
      if (!host) return null
      return host.querySelector('details.activity-reasoning[data-activity-key="' + escapeAttribute(key) + '"]')
    }

    function directChild(element, className) {
      for (let node = element?.firstElementChild; node; node = node.nextElementSibling) {
        if (node.classList?.contains(className)) return node
      }
      return null
    }

    function ensureToolbar(body) {
      if (!body) return null
      const existing = directChild(body, 'activity-reasoning-toolbar')
      if (existing) return existing
      const bar = document.createElement('div')
      bar.className = 'activity-reasoning-toolbar'
      bar.setAttribute('role', 'group')
      body.insertBefore(bar, body.firstChild)
      return bar
    }

    function escapeHtml(value) {
      return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
    }

    function viewSignature(view) {
      return [view.pending, view.failed, view.ready, view.view, view.translated, view.total].join('|')
    }

    // One toolbar plan feeds both the render-time HTML and later DOM updates, so
    // a re-render and a state change always show the same controls.
    function toolbarParts(view) {
      if (!view) return []
      const text = labels()
      if (!view.ready && view.pending) return [{ action: 'none', label: text.translating || '…', disabled: true }]
      if (!view.ready && view.failed) return [{ action: 'retry', label: text.retry || 'Retry' }, { note: text.failed || 'Translation failed' }]
      if (!view.ready) return [{ action: 'translate', label: text.translate || 'Translate' }]
      const parts = [{ action: 'toggle', label: view.view === 'original' ? (text.translation || 'Translation') : (text.original || 'Original') }]
      if (view.pending) parts.push({ note: text.translating || '…' })
      else if (view.failed) parts.push({ action: 'retry', label: text.retry || 'Retry' })
      return parts
    }

    function toolbarHtml(key, view) {
      const parts = toolbarParts(view)
      if (!parts.length) return ''
      const content = parts.map(part => part.note
        ? `<span class="activity-reasoning-state">${escapeHtml(part.note)}</span>`
        : `<button type="button" class="activity-reasoning-action" data-reasoning-action="${escapeHtml(part.action)}" data-reasoning-key="${escapeHtml(key)}"${part.disabled ? ' disabled' : ''}>${escapeHtml(part.label)}</button>`).join('')
      return `<div class="activity-reasoning-toolbar" role="group" data-reasoning-signature="${escapeHtml(viewSignature(view))}">${content}</div>`
    }

    function updateToolbar(bar, view, key) {
      if (!bar) return
      const signature = viewSignature(view)
      if (bar.dataset.reasoningSignature === signature) return
      bar.dataset.reasoningSignature = signature
      bar.textContent = ''
      for (const part of toolbarParts(view)) {
        if (part.note) {
          const note = document.createElement('span')
          note.className = 'activity-reasoning-state'
          note.textContent = part.note
          bar.appendChild(note)
          continue
        }
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'activity-reasoning-action'
        button.dataset.reasoningAction = part.action
        button.dataset.reasoningKey = key
        button.disabled = part.disabled === true
        button.textContent = part.label
        bar.appendChild(button)
      }
    }

    function applyRow(element, key, source) {
      const view = viewFor(key, source)
      if (!view) return
      const body = directChild(element, 'activity-body')
      const text = body ? directChild(body, 'activity-reasoning-text') : null
      if (!body || !text) return
      updateToolbar(ensureToolbar(body), view, key)
      const next = view.view === 'original' || !view.ready ? source : view.text
      if (text.textContent !== next) text.textContent = next
      element.dataset.reasoningTranslation = view.pending ? 'pending' : view.failed ? 'failed' : view.ready ? 'ready' : 'idle'
      element.dataset.reasoningView = view.view
    }

    function updateRow(key) {
      const element = elementFor(key)
      if (!element) return
      const row = state.rows.get(key)
      if (!row) return
      applyRow(element, key, row.source)
    }

    function rowsInDocument() {
      if (typeof document === 'undefined') return []
      const host = document.getElementById('history')
      if (!host) return []
      return [...host.querySelectorAll('details.activity-reasoning')]
    }

    function clearDecorations() {
      for (const element of rowsInDocument()) {
        const body = directChild(element, 'activity-body')
        const bar = body ? directChild(body, 'activity-reasoning-toolbar') : null
        if (bar) bar.remove()
        delete element.dataset.reasoningTranslation
        delete element.dataset.reasoningView
        const text = body ? directChild(body, 'activity-reasoning-text') : null
        const row = state.rows.get(String(element.dataset.activityKey || ''))
        if (text && row) text.textContent = row.source
      }
      state.rows.clear()
    }

    function syncRows() {
      if (!state.enabled) return
      for (const element of rowsInDocument()) {
        if (element.classList.contains('is-live')) continue
        const key = String(element.dataset.activityKey || '')
        if (!key) continue
        const source = sourceOf(key)
        if (!source) continue
        applyRow(element, key, source)
        if (!element.open) continue
        const row = state.rows.get(key)
        if (!row || row.pending || row.failed || row.requested) continue
        void translateRow(key)
      }
    }

    async function ensureLimits(force = false) {
      trackConnection()
      trackSession()
      if (state.enabled && !force) return true
      const ttl = state.enabled ? LIMITS_TTL_MS : 60 * 1000
      if (!force && state.known && Date.now() - state.limitsAt < ttl) return state.enabled
      if (state.limitsPromise) return state.limitsPromise
      const token = {}
      const connection = state.connection
      state.limitsToken = token
      const promise = (async () => {
        // Yield once so `state.limitsPromise` is assigned before even a
        // synchronous rpc failure can retire it.
        await Promise.resolve()
        let next = false
        let stale = false
        try {
          const value = await options.rpc('cotTranslation.limits', {}, LIMITS_TIMEOUT_MS)
          stale = state.limitsToken !== token || state.connection !== connection || connectionKey() !== connection
          if (!stale) {
            const preferences = value?.preferences
            if (!preferences || typeof preferences.provider !== 'string' || typeof preferences.targetLanguage !== 'string') {
              throw new Error('invalid translation snapshot')
            }
            const limit = Number(value?.maxTextChars)
            const nextLimit = Number.isSafeInteger(limit) && limit >= 2 ? limit : 4000
            const previous = state.preferences
            const changed = !previous || previous.provider !== preferences.provider || previous.targetLanguage !== preferences.targetLanguage
            const resized = nextLimit !== state.maxTextChars
            state.maxTextChars = nextLimit
            state.preferences = { provider: preferences.provider, targetLanguage: preferences.targetLanguage }
            // Re-plan mounted rows for a new request limit or target language:
            // their cached fragments and translations no longer apply.
            if (changed || resized) {
              abortScope()
              for (const row of state.rows.values()) {
                row.fragments = splitReasoning(row.source, false, nextLimit)
                row.values.clear()
                row.pending = false
                row.failed = false
                row.requested = false
                seedRow(row)
              }
            }
            next = true
          }
        } catch {
          stale = state.limitsToken !== token || state.connection !== connection || connectionKey() !== connection
          next = false
        }
        // Only the probe that still owns the slot may publish its result or
        // retire the shared promise; a reset already replaced both.
        if (state.limitsToken !== token) return false
        state.limitsToken = null
        state.limitsPromise = null
        if (stale) {
          // The connection moved on before this reply arrived: drop the old
          // Host's rows/records instead of letting them drive the new Host.
          trackConnection()
          trackSession()
          return false
        }
        // A Host that withdrew the optional bundle removes the controls again.
        if (!next && state.enabled) clearDecorations()
        state.enabled = next
        state.known = true
        state.limitsAt = Date.now()
        if (next) syncRows()
        return next
      })()
      state.limitsPromise = promise
      return promise
    }

    async function translateRow(key) {
      const session = trackSession()
      const connection = connectionKey()
      const row = state.rows.get(key)
      if (!row || !session || row.pending || state.pending.has(key)) return
      // A row key can outlive a Session, connection or preference change while a
      // request is still in flight. Only the newest request for the key may
      // finish the row, else a late reply would clear a newer request's pending
      // state and let the same paid fragment be requested twice.
      const token = {}
      state.pending.set(key, token)
      const current = () => state.pending.get(key) === token && !state.scope?.signal.aborted
      try {
        if (!(await ensureLimits(false))) return
        if (!current() || state.session !== session) return
        // Repeated paragraphs in one message share one paid request; display
        // still expands every occurrence from the same translated source.
        const missing = []
        const seen = new Set()
        for (const fragment of row.fragments) {
          if (!fragment.complete || fragment.text.trim() === '' || row.values.has(fragment.text) || seen.has(fragment.text)) continue
          seen.add(fragment.text)
          missing.push(fragment)
        }
        if (!missing.length) return
        const scope = ensureScope(session)
        const language = targetLanguage()
        const provider = state.preferences?.provider
        if (!current() || scope.signal.aborted || currentSession() !== session || connectionKey() !== connection) return
        row.pending = true
        row.failed = false
        row.requested = true
        updateRow(key)
        for (const fragment of missing) {
          // A request that was superseded while awaiting must not touch the row
          // or the record cache with a reply for an older connection/language.
          if (!current() || scope.signal.aborted || currentSession() !== session || state.session !== session ||
            connectionKey() !== connection || targetLanguage() !== language) return
          if (row.values.has(fragment.text)) continue
          const payload = { text: fragment.text, targetLanguage: language, sessionId: session }
          if (provider) payload.provider = provider
          const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.any([scope.signal, AbortSignal.timeout(TRANSLATE_TIMEOUT_MS + 15000)])
            : scope.signal
          const translated = await options.rpc('cotTranslation.translate', payload, TRANSLATE_TIMEOUT_MS + 15000, signal)
          if (!current() || scope.signal.aborted || currentSession() !== session || state.session !== session ||
            connectionKey() !== connection || targetLanguage() !== language) return
          if (typeof translated !== 'string' || !translated) continue
          row.values.set(fragment.text, translated)
          state.records.remember(fragment.text, translated, { targetLanguage: language, provider })
          updateRow(key)
        }
      } catch (error) {
        // Aborts caused by a Session/connection/preference switch are not a
        // failure of the row the user is now looking at.
        if (!current() || currentSession() !== session) return
        if (error?.message === 'AUTH') return
        row.failed = true
        // A rejected request usually means the Host preferences moved on.
        if (error?.rpcRejected) state.known = false
      } finally {
        if (state.pending.get(key) === token) {
          state.pending.delete(key)
          if (row.pending) {
            row.pending = false
            updateRow(key)
          }
        }
      }
    }

    function expandRow(key) {
      trackConnection()
      trackSession()
      // The feature check runs on the first expansion, so the row may not exist
      // until then: rows are otherwise created while rendering an enabled row.
      let row = state.rows.get(key)
      if (!row) {
        const source = sourceOf(key)
        if (!source) return
        row = ensureRow(key, source)
      }
      if (row.pending) return
      void ensureLimits(false).then(enabled => {
        if (!enabled || currentSession() !== state.session) return
        syncRows()
        if (row.failed && row.requested) return
        void translateRow(key)
      })
    }

    function bind() {
      if (state.bound || typeof document === 'undefined') return
      state.bound = true
      document.addEventListener('click', event => {
        const button = event.target?.closest?.('button[data-reasoning-action]')
        if (!button || button.disabled) return
        const key = String(button.dataset.reasoningKey || '')
        const row = state.rows.get(key)
        if (!row) return
        event.preventDefault()
        event.stopPropagation()
        const action = button.dataset.reasoningAction
        if (action === 'toggle') {
          row.view = row.view === 'original' ? 'translated' : 'original'
          updateRow(key)
          return
        }
        if (action === 'retry') row.failed = false
        if (action === 'translate' || action === 'retry') {
          row.requested = true
          void ensureLimits(action === 'retry').then(enabled => { if (enabled) void translateRow(key) })
        }
      }, true)
      // A group body is hydrated on expansion, so DOM rows can appear without
      // a history render; any disclosure toggle therefore re-syncs our rows.
      document.addEventListener('toggle', event => {
        const detail = event.target
        if (!detail || detail.tagName !== 'DETAILS') return
        const reasoning = detail.classList?.contains('activity-reasoning') === true
        setTimeout(() => {
          syncRows()
          if (reasoning && detail.open && !detail.classList.contains('is-live')) {
            const key = String(detail.dataset.activityKey || '')
            if (key) expandRow(key)
          }
        }, 0)
      }, true)
    }

    const controller = {
      /** @param {string} sessionId @param {Array<{event?:object}|object>} entries */
      observe(sessionId, entries) {
        const session = String(sessionId || '')
        if (!session || session !== currentSession()) return false
        trackConnection()
        if (state.session !== session) resetSession(session)
        let changed = false
        for (const entry of entries || []) {
          const event = entry?.event || entry
          if (state.records.apply(event)) changed = true
        }
        if (changed && state.enabled) {
          for (const key of state.rows.keys()) updateRow(key)
        }
        return changed
      },
      sync() {
        trackConnection()
        trackSession()
        syncRows()
      },
      /** Forget Host preferences, saved records and probes after a connection or session change. */
      reset() {
        state.connection = connectionKey()
        resetConnection()
        state.session = currentSession()
      },
      /** Force a fresh Host preferences read (used when a request was rejected). */
      refresh() { state.known = false; return ensureLimits(true) },
      get enabled() { return state.enabled },
      get rowCount() { return state.rows.size },
      get recordCount() { return state.records.size },
      viewFor,
      toolbarHtml,
      splitReasoning,
      composeFragments,
    }
    bind()
    active = controller
    return controller
  }

  let active = null
  const api = {
    splitReasoning, composeFragments, createRecordIndex, attach, SOURCE_LIMIT, normalizeLanguage,
    /** Render-time view used by activity.js while building a reasoning row. */
    rowView: (key, source) => (active === null ? null : active.viewFor(key, source)),
    /** Render-time toolbar HTML for the same row; empty when the feature is off. */
    toolbarHtml: (key, view) => (active === null || !view ? '' : active.toolbarHtml(key, view)),
  }
  root.DshReasoningTranslation = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})(typeof window === 'undefined' ? globalThis : window)
