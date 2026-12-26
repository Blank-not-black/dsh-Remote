/* Completed-turn actions derived from durable events. No dependencies. */
'use strict';
;(function(root) {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
  const text = (zh, en) => root.I18N?.lang === 'en' ? en : zh
  const keys = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
  const count = n => typeof n === 'number' && Number.isFinite(n) && n >= 0
  function messageText(event) {
    const data = event.data || {}, blocks = data.message?.content ?? data.content
    if (Array.isArray(blocks)) return blocks.filter(b => b?.type === 'text').map(b => String(b.text ?? '')).join('\n\n').trim()
    return typeof data.text === 'string' ? data.text.trim() : ''
  }
  // A test run requires a matching tool call and result within one turn.
  // Treat prose, test-like filenames and a successful turn/end as no evidence.
  function testCommand(data) {
    let args = data.arguments ?? data.args ?? data.input
    if (typeof args === 'string' && args.trimStart().startsWith('{')) {
      try { args = JSON.parse(args) } catch { return '' }
    }
    const cmd = typeof args === 'string' ? args : args?.command ?? args?.cmd
    if (typeof cmd !== 'string' || !/^(shell|bash|pwsh|powershell|exec_command|run_command|terminal)$/i.test(data.name || data.toolName)) return ''
    const line = cmd.trim()
    if (/[;&|\r\n<>`$]/.test(line)) return ''
    return /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test(?::[\w-]+)?|check)|node\s+--test|(?:python[3]?\s+-m\s+)?(?:pytest|unittest)|(?:cargo|go|dotnet|gradle|\.\/gradlew)\s+test|(?:npx\s+)?(?:jest|vitest))(?:\s|$)/i.test(line)
      ? line.slice(0, 240) : ''
  }
  function testOutcome(data) {
    const result = data.result ?? data.output ?? data.message ?? data
    const code = result.exitCode ?? result.exit_code ?? data.exitCode ?? data.exit_code
    if (data.error || data.ok === false || data.isError || result.ok === false || result.isError || result.error || Number.isInteger(code) && code !== 0) return 'failed'
    const output = typeof result === 'string' ? result : result.stdout ?? result.text ?? messageText({ data: result })
    // Match explicit runner totals only, never a passing substring in the answer.
    const log = typeof output === 'string' ? output.slice(-6000).replace(/\x1b\[[0-9;]*m/g, '') : ''
    const passed = log.match(/^(?:#|ℹ)\s+pass\s+(\d+)\s*$/m)
    const failed = log.match(/^(?:#|ℹ)\s+fail\s+(\d+)\s*$/m)
    if (/^(?:#|ℹ)\s+(?:fail|cancelled)\s+[1-9]/m.test(log)) return 'failed'
    if (data.interrupted || data.timedOut || data.truncated || result.interrupted || result.timedOut || result.truncated) return 'unknown'
    if (code === 0) return 'exit-zero'
    if (Number(passed?.[1]) > 0 && failed?.[1] === '0') return 'reported'
    return 'unknown'
  }
  function collectCheck(turn, event) {
    const data = event.data || {}
    const id = data.callId || data.message?.source?.callId || data.message?.toolCallId
    if (!id || !turn || data.turn != null && turn.id != null && data.turn !== turn.id) return
    if (event.type === 'tool/call') {
      const command = testCommand(data)
      if (command && !turn.checks.has(id)) turn.checks.set(id, { command, outcome: 'unknown' })
    } else if (event.type === 'tool/result' && turn.checks.has(id)) {
      const check = turn.checks.get(id)
      if (check.outcome !== 'failed') check.outcome = testOutcome(data)
    }
  }
  function summarize(entries, sessionId) {
    const results = new Map(), seen = new Set()
    let turn = null
    const fresh = (id, started = false) => ({ id, started, checks: new Map(), messages: 0, missing: false, samples: 0, total: 0, usage: Object.fromEntries(keys.map(k => [k, 0])), text: '' })
    for (const entry of entries) {
      const event = entry.event || {}, data = event.data || {}, id = data.turn
      if (!Number.isSafeInteger(entry.seq) || seen.has(entry.seq)) continue
      seen.add(entry.seq)
      if (event.type === 'turn/start') { turn = fresh(id, true); continue }
      if (event.type === 'user/message') {
        const source = data.source ?? data.message?.source
        if ((!source || source.kind === 'user') && (!turn || !turn.started)) turn = fresh(id)
      }
      if (event.type === 'tool/call' || event.type === 'tool/result') {
        if (!turn && event.type === 'tool/call') turn = fresh(id)
        collectCheck(turn, event)
      }
      if (event.type === 'assistant/message') {
        if (!turn || id != null && turn.id != null && id !== turn.id) turn = fresh(id)
        if (turn.id == null) turn.id = id
        const blocks = data.message?.content ?? data.content
        if (Array.isArray(blocks)) for (const block of blocks) {
          if (block?.type !== 'tool-call' && block?.type !== 'tool-result') continue
          collectCheck(turn, { type: block.type === 'tool-call' ? 'tool/call' : 'tool/result',
            data: { ...block, callId: block.callId ?? block.id, turn: id } })
        }
        turn.messages++
        const body = messageText(event)
        if (body) turn.text = body
        const u = data.usage
        if (u && (count(u.totalTokens) || count(u.inputTokens) && count(u.outputTokens))) {
          for (const k of keys) if (count(u[k])) turn.usage[k] += u[k]
          // DSH counters are disjoint. Reasoning is already included in output.
          turn.total += count(u.totalTokens) ? u.totalTokens : keys.reduce((n, k) => n + (count(u[k]) ? u[k] : 0), 0)
          turn.samples++
        } else turn.missing = true
      }
      if (event.type !== 'turn/end') continue
      if ((turn?.messages || turn?.checks.size) && (id == null || turn.id == null || id === turn.id)) {
        const time = typeof event.time === 'number' ? event.time : Date.parse(event.time)
        results.set(entry.seq, { sessionId, atSeq: entry.seq, text: turn.text, checks: [...turn.checks.values()], incomplete: !turn.started,
          time: Number.isFinite(time) && time > 0 ? time : null,
          total: turn.samples ? turn.total : null, usage: turn.usage,
          partial: !turn.started || turn.missing })
      }
      turn = null
    }
    return results
  }
  function decorate(prepared, entries, options = {}) {
    const results = summarize(entries, options.sessionId)
    return prepared.map(entry => results.has(entry.seq) && entry.event?.type === 'turn/end'
      ? { ...entry, view: { ...entry.view, turnResult: { ...results.get(entry.seq), showTools: options.showTools !== false, canFork: options.canFork === true } } }
      : entry)
  }
  // History reconciles immutable events by identity. A selection lives only as
  // long as its own turn, even if another host reuses both session and seq.
  const openReviews = new WeakMap()
  // A compact plain-text excerpt. Leave the actual reply and copy action intact.
  function excerptText(value) {
    const shortName = path => path.split(/[\\/]/).filter(Boolean).pop() || path
    const compact = label => /^(?:\/?[a-z]:[\\/]|\/|\\\\)/i.test(label) ? shortName(label) : label
    return String(value || '')
      .replace(/^[ \t]*```[^\n]*/gm, '')
      .replace(/^[ \t]*(?:#{1,6}|>|[-*+])[ \t]+/gm, '')
      .replace(/!?\[([^\[\]\n]*)\]\((?:<[^>\n]*>|(?:[^()\n]|\([^()\n]*\))*)\)/g, (_, label) => compact(label))
      .replace(/`([^`\n]+)`/g, (_, code) => compact(code))
      .replace(/(\*\*|__|~~)([^\n]+?)\1/g, '$2')
      .replace(/(^|[\s(（「：])((?:\/?[a-z]:[\\/]|\/(?!\/)|\\\\)[^\s，。；、」）)]+)/gi, (_, prefix, path) => prefix + shortName(path))
      .replace(/\s+/g, ' ').trim()
  }

  function reviewHtml(entry) {
    const result = entry.view?.turnResult
    const files = entry.view?.turnFiles
    const checks = result?.checks || []
    if (!files && !checks.length) return ''
    const kind = entry.event.data?.reason?.kind
    const heading = kind === 'error' ? text('本轮失败', 'Turn failed')
      : ['cancelled', 'canceled', 'interrupted', 'aborted'].includes(kind) ? text('本轮已中断', 'Interrupted') : text('本轮验收', 'Review turn')
    const excerpt = excerptText(result?.text)
    const labels = {
      failed: text('执行失败', 'Failed'), 'exit-zero': text('退出码 0', 'Exit 0'),
      reported: text('报告无失败', 'No failures reported'), unknown: text('结果待核实', 'Unverified'),
    }
    const active = openReviews.get(entry.event)
    const controls = [], panels = []
    function add(key, label, count, content, status = '') {
      const id = `review-${entry.seq}-${key}`
      const open = active === key
      controls.push(`<button type="button" data-review-tab="${key}" id="${id}-button" aria-expanded="${open}" aria-controls="${id}"${status ? ` data-check="${status}"` : ''}>
        ${icon(status || key)}<span>${label}</span>${key === 'summary' ? '' : `<small>${count ?? ''}</small>`}
      </button>`)
      panels.push(`<div class="turn-review-panel" data-review-panel="${key}" id="${id}" role="region" aria-labelledby="${id}-button"${open ? '' : ' hidden'}>${content}</div>`)
    }
    const partial = result?.incomplete ? `<p class="review-note">${text('仅含已加载的历史', 'Loaded history only')}</p>` : ''
    if (excerpt) {
      const noChecks = checks.length ? '' : `<p class="review-note">${text('未识别到本轮测试记录', 'No recognized test record for this turn')}</p>`
      add('summary', text('摘要', 'Summary'), null, `<p class="review-excerpt" aria-label="${text('最后回复摘录', 'Last reply excerpt')}">${esc(excerpt.slice(0, 280))}${excerpt.length > 280 ? '…' : ''}</p>${partial}${noChecks}`)
    }
    if (files?.deliveryHtml) add('delivery', text('交付', 'Files'), files.deliveryCount, files.deliveryHtml)
    if (files?.changeHtml) add('changes', text('改动', 'Changes'), files.changeCount, files.changeHtml)
    if (checks.length) {
      const failed = checks.filter(c => c.outcome === 'failed').length
      const unknown = checks.filter(c => c.outcome === 'unknown').length
      const status = failed ? 'failed' : unknown ? 'unknown' : ''
      const label = failed ? text('失败', 'Failed') : unknown ? text('待核实', 'Unverified') : text('检查', 'Checks')
      const rows = checks.map((check, i) => `<li data-check="${check.outcome}">
        <code>${result.showTools === false ? text('检查 ', 'Check ') + (i + 1) : esc(check.command)}</code>
        <span>${labels[check.outcome]}</span>
      </li>`).join('')
      add('checks', label, failed || unknown || checks.length, `<ul aria-label="${text('测试与检查', 'Tests and checks')}">${rows}</ul>${partial}`, status)
    }
    return `<div class="turn-review" data-review-seq="${entry.seq}" role="group" aria-label="${heading}">
      <div class="turn-review-controls">${controls.join('')}</div>${panels.join('')}
    </div>`
  }

  function toggleReview(button, context) {
    const row = button.closest('.turn-review')
    if (!row || !context.valid()) return
    const end = context.entries.find(item => item.seq === Number(row.dataset.reviewSeq))
    if (end?.event?.type !== 'turn/end') return
    const key = button.getAttribute('aria-expanded') === 'true' ? '' : button.dataset.reviewTab
    if (key) openReviews.set(end.event, key)
    else openReviews.delete(end.event)
    for (const tab of row.querySelectorAll('[data-review-tab]')) tab.setAttribute('aria-expanded', String(tab.dataset.reviewTab === key))
    for (const panel of row.querySelectorAll('[data-review-panel]')) panel.hidden = panel.dataset.reviewPanel !== key
    // Reveal the first row without scrolling a long comparison past its controls.
    if (key) {
      const history = row.closest('#history')
      const clip = history?.getBoundingClientRect()
      const rect = row.getBoundingClientRect()
      if (clip && rect.bottom > clip.bottom - 60) {
        const by = Math.min(rect.top - clip.top - 8, rect.bottom - clip.bottom + 60)
        if (by > 0) history.scrollBy(0, by)
      }
    }
  }
  const paths = {
    summary: '<path d="M4 5h16M4 12h16M4 19h10"/>',
    delivery: '<path d="M6 3h8l5 5v13H5V3h1Zm7 0v6h6M9 13h6m-6 4h4"/>',
    changes: '<path d="M4 7h8M8 3v8m4 6h8M4 21 20 3"/>',
    checks: '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>',
    failed: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
    unknown: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4v-.1"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
    fork: '<circle cx="6" cy="5" r="3"/><circle cx="6" cy="19" r="3"/><circle cx="18" cy="5" r="3"/><path d="M6 8v8m12-8a8 8 0 0 1-8 8H6"/>',
    usage: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>'
  }
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`
  function formatTokens(n) {
    for (const [size, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (n >= size) return (n / size).toFixed(1).replace(/\.0$/, '') + suffix
    return String(n)
  }
  function html(result) {
    const button = (action, label, disabled = false) => `<button type="button" data-turn-action="${action}" title="${esc(label)}" aria-label="${esc(label)}"${disabled ? ' disabled' : ''}>${icon(action)}<span>${esc(label)}</span></button>`
    const total = result.total == null ? '—' : formatTokens(result.total) + ' tok'
    const label = text(result.partial && result.total != null ? '已知用量' : '用量', result.partial && result.total != null ? 'Known usage' : 'Usage')
    const u = result.usage
    const detail = result.total == null ? text('主机未提供该回合的用量。', 'The host did not report usage for this turn.')
      : `${text('输入', 'Input')} ${u.inputTokens} · ${text('输出', 'Output')} ${u.outputTokens} · ${text('缓存读取', 'Cache read')} ${u.cacheReadTokens} · ${text('缓存写入', 'Cache write')} ${u.cacheWriteTokens} · ${text('合计', 'Total')} ${result.total}` + (result.partial ? text('（记录未加载完整或部分调用未报告用量）', ' (history incomplete or some calls did not report usage)') : '')
    const date = result.time == null ? null : new Date(result.time)
    const stamp = date ? date.toLocaleString(root.I18N?.lang === 'en' ? 'en-US' : 'zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : text('时间未知', 'Time unavailable')
    const labels = [text('输入', 'Input'), text('输出', 'Output'), text('缓存读取', 'Cache read'), text('缓存写入', 'Cache write')]
    const breakdown = result.total == null ? `<p>${esc(detail)}</p>` : `<dl>${keys.map((key, index) => `<div><dt>${esc(labels[index])}</dt><dd>${u[key].toLocaleString()} tok</dd></div>`).join('')}<div><dt>${esc(text('合计', 'Total'))}</dt><dd>${result.total.toLocaleString()} tok</dd></div></dl>${result.partial ? `<p>${esc(text('记录未加载完整，或部分调用未报告用量。', 'History is incomplete, or some calls did not report usage.'))}</p>` : ''}`
    return `<div class="turn-result" data-turn-seq="${result.atSeq}" data-turn-session="${esc(result.sessionId)}" role="group" aria-label="${esc(text('回合结果', 'Turn result'))}">${button('copy', text('复制结果', 'Copy result'), !result.text)}${result.canFork ? button('fork', text('从此处分支', 'Branch from here')) : ''}<details class="turn-result-usage" data-activity-key="turn-usage:${result.atSeq}"><summary title="${esc(detail)}">${icon('usage')}${esc(label)} ${esc(total)}</summary><div class="turn-result-breakdown">${breakdown}</div></details><time${date ? ` datetime="${date.toISOString()}" title="${esc(date.toLocaleString())}"` : ''}>${esc(stamp)}</time><span class="turn-result-status" role="status" aria-live="polite"></span></div>`
  }
  // Delegate on the stable history container so paging/redraws need no new listeners.
  function bind(box, host) {
    if (!box || box.dataset.turnResultsBound) return
    box.dataset.turnResultsBound = '1'
    const pending = new Set()
    box.addEventListener('click', async event => {
      const tab = event.target.closest?.('[data-review-tab]')
      if (tab?.dataset?.reviewTab && box.contains(tab)) return toggleReview(tab, host.capture())
      const button = event.target.closest?.('[data-turn-action]'), row = button?.closest('.turn-result')
      if (!row || !box.contains(row)) return
      const context = host.capture(), atSeq = Number(row.dataset.turnSeq)
      if (context.sessionId !== row.dataset.turnSession || !context.valid()) return
      const result = summarize(context.entries, context.sessionId).get(atSeq)
      if (!result) return
      const key = context.key + ':' + context.sessionId + ':' + atSeq + ':' + button.dataset.turnAction
      if (pending.has(key)) return
      const status = row.querySelector('.turn-result-status')
      pending.add(key); button.disabled = true
      try {
        if (button.dataset.turnAction === 'copy') {
          if (!result.text || !await host.copy(result.text)) throw Error(text('复制失败，请重试', 'Copy failed. Please retry.'))
          if (context.valid()) status.textContent = text('已复制', 'Copied')
        } else if (button.dataset.turnAction === 'fork' && context.canFork) {
          status.textContent = text('正在创建分支…', 'Creating branch…')
          // No prompt is sent to the child. Unknown write receipts are never replayed.
          const child = await host.fork({ sessionId: context.sessionId, atSeq })
          if (!context.valid()) return
          if (!child?.sessionId) throw Error(text('主机未返回分支会话', 'The host did not return a branch session'))
          status.textContent = text('正在打开分支…', 'Opening branch…')
          await host.open(child.sessionId, context)
        }
      } catch (error) {
        if (context.valid()) status.textContent = error.message || text('操作失败', 'Action failed')
      } finally {
        pending.delete(key)
        if (context.valid()) button.disabled = false
      }
    })
  }
  const api = { summarize, decorate, reviewHtml, html, bind }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.DshTurnResults = api
})(typeof window === 'undefined' ? globalThis : window)
