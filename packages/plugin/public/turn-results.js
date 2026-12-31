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
  const isShell = data => /^(shell|bash|pwsh|powershell|exec_command|run_command|terminal)$/i.test(data.name || data.toolName)
  function testCommand(data) {
    let args = data.arguments ?? data.args ?? data.input
    if (typeof args === 'string' && args.trimStart().startsWith('{')) {
      try { args = JSON.parse(args) } catch { return '' }
    }
    const cmd = typeof args === 'string' ? args : args?.command ?? args?.cmd
    if (typeof cmd !== 'string') return ''
    const line = cmd.trim()
    if (/[;&|\r\n<>`$]/.test(line)) return ''
    if (!/^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test(?::[\w-]+)?|check)|node\s+--test|(?:python[3]?\s+-m\s+)?(?:pytest|unittest)|(?:cargo|go|dotnet|gradle|\.\/gradlew)\s+test|(?:npx\s+)?(?:jest|vitest))(?:\s|$)/i.test(line)) return ''
    // Keep the full command for identity. Long commands can differ only at the end.
    const workdir = args?.workdir ?? args?.cwd ?? data.workdir ?? data.cwd
    return typeof workdir === 'string' && workdir ? { command: line, workdir } : { command: line }
  }
  function toolOutcome(data, isCheck) {
    // DSH pwsh can return a text block containing either the log or a JSON
    // stdout/stderr envelope. Never inspect the assistant's answer for totals.
    const parts = [data, data.message, data.result, data.output].filter(Boolean)
    const logs = []
    let failed = false, incomplete = false, exited = false
    function read(part) {
      if (!part) return
      if (typeof part === 'string') { logs.push(part); return }
      const code = part.exitCode ?? part.exit_code
      failed ||= !!(part.error || part.ok === false || part.isError || Number.isInteger(code) && code !== 0)
      incomplete ||= !!(part.interrupted || part.timedOut || part.truncated)
      exited ||= code === 0
      for (const value of [part.stdout, part.stderr, part.error, part.error?.code, part.error?.message, part.code]) {
        if (typeof value === 'string') logs.push(value)
      }
    }
    function readText(value) {
      if (typeof value !== 'string') return
      if (value.trimStart().startsWith('{')) {
        try { return read(JSON.parse(value)) } catch { /* plain output */ }
      }
      logs.push(value)
    }
    for (const part of parts) {
      if (typeof part === 'string') { readText(part); continue }
      read(part)
      readText(part.text)
      if (Array.isArray(part.content)) for (const block of part.content) {
        if (!block?.type || block.type === 'text') readText(block?.text)
      }
    }
    if (!isCheck && !logs.some(log => log.includes('SetNamedSecurityInfoW'))) return null
    const log = logs.join('\n').replace(/\x1b\[[0-9;]*m/g, '')
    // Ignore successful test names describing these errors. A generic
    // sandbox failure does not imply a Windows workspace permission problem.
    const diagnostics = log.replace(/^[ \t]*(?:✔|✓|ok\s+\d+|# Subtest:).*$/gm, '')
    if (/\bSetNamedSecurityInfoW\b/i.test(diagnostics) && /\bgrantWrite\b/i.test(diagnostics) &&
        (failed || /\b(?:Win32Error|SANDBOX_PREPARATION_FAILED)\b/i.test(diagnostics))) {
      return { outcome: 'restricted', reason: 'workspace' }
    }
    if (!isCheck) return null
    const totals = {}
    for (const match of log.matchAll(/^[ \t]*(?:(?:stdout|stderr):[ \t]*)?(?:#|ℹ\uFE0F?)[ \t]+(pass|fail|skipped|cancelled)[ \t]+(\d+)[ \t]*\r?$/gm)) {
      const n = Number(match[2])
      if (!Number.isSafeInteger(n)) { incomplete = true; continue }
      const field = match[1]
      // Multiple summaries in one command can be duplicate streams. Do not
      // inflate the totals; keep every explicit failure as negative evidence.
      if (totals[field] != null && totals[field] !== n) incomplete = true
      totals[field] = Math.max(totals[field] || 0, n)
    }
    const sandbox = /\bSANDBOX_PREPARATION_FAILED\b/i.test(diagnostics) ||
      /\bSetNamedSecurityInfoW\b/i.test(diagnostics) && /\bWin32Error\b/i.test(diagnostics)
    const spawn = /\bspawn(?:Sync)?\b[^\r\n]{0,240}\bEPERM\b/i.test(diagnostics)
    if (sandbox || spawn) return { outcome: 'restricted', reason: sandbox ? 'sandbox' : 'spawn' }
    if (failed || totals.fail > 0 || totals.cancelled > 0) return { outcome: 'failed', ...totals }
    if (incomplete) return { outcome: 'unknown' }
    if (totals.pass > 0 && totals.fail === 0) return { outcome: 'reported', ...totals }
    return { outcome: exited ? 'exit-zero' : 'unknown' }
  }
  function collectCheck(turn, event, seq) {
    const data = event.data || {}
    const id = data.callId || data.toolCallId || data.message?.toolCallId || data.message?.source?.callId
    if (!id || !turn || data.turn != null && turn.id != null && data.turn !== turn.id) return
    if (event.type === 'tool/call' && isShell(data)) {
      if (turn.id == null) turn.id = data.turn
      const command = testCommand(data)
      if (command && !turn.checks.has(id)) turn.checks.set(id, { ...command, outcome: 'unknown' })
      else if (!command) turn.otherShellCalls.add(id)
    } else if (event.type === 'tool/result') {
      const check = turn.checks.get(id)
      if (!check) {
        if (turn.otherShellCalls.has(id) && toolOutcome(data, false)?.reason === 'workspace') turn.workspaceSeq = seq
        return
      }
      // Duplicate block and standalone events with a single ID are one
      // attempt, never a retry. A bare exit code cannot erase its failure.
      const outcome = toolOutcome(data, true)
      const rank = { unknown: 0, 'exit-zero': 1, reported: 2, failed: 3, restricted: 4 }
      if (check.resultSeq == null || rank[outcome.outcome] > rank[check.outcome] ||
          outcome.outcome === 'failed' && check.outcome === 'failed' && outcome.fail > 0) {
        const { command, workdir } = check
        turn.checks.set(id, { command, ...(workdir && { workdir }), ...outcome, resultSeq: seq })
      }
    }
  }
  function summarize(entries, sessionId) {
    const results = new Map(), seen = new Set()
    let turn = null
    const fresh = (id, started = false) => ({ id, started, checks: new Map(), otherShellCalls: new Set(), workspaceSeq: null,
      messages: 0, missing: false, samples: 0, total: 0, usage: Object.fromEntries(keys.map(k => [k, 0])), text: '' })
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
        collectCheck(turn, event, entry.seq)
      }
      if (event.type === 'assistant/message') {
        if (!turn || id != null && turn.id != null && id !== turn.id) turn = fresh(id)
        if (turn.id == null) turn.id = id
        const blocks = data.message?.content ?? data.content
        if (Array.isArray(blocks)) for (const block of blocks) {
          if (block?.type !== 'tool-call' && block?.type !== 'tool-result') continue
          collectCheck(turn, { type: block.type === 'tool-call' ? 'tool/call' : 'tool/result',
            data: { ...block, callId: block.callId ?? block.toolCallId ?? block.id, turn: id } }, entry.seq)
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
      if ((turn?.messages || turn?.checks.size || turn?.workspaceSeq != null) && (id == null || turn.id == null || id === turn.id)) {
        const time = typeof event.time === 'number' ? event.time : Date.parse(event.time)
        results.set(entry.seq, { sessionId, atSeq: entry.seq, text: turn.text, checks: [...turn.checks.values()], incomplete: !turn.started,
          workspaceSeq: turn.workspaceSeq,
          time: Number.isFinite(time) && time > 0 && Number.isFinite(new Date(time).getTime()) ? time : null,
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

  // Attempts keep their event order in the details. Only a new call with the
  // same command and working directory can resolve a previous failure.
  function latestChecks(checks) {
    const latest = new Map()
    let recovered = false
    for (const check of checks) {
      const key = JSON.stringify([check.command, check.workdir])
      const previous = latest.get(key)
      if (previous?.outcome === 'failed' || previous?.outcome === 'restricted') {
        if (check.outcome === 'reported') recovered = true
        else if (check.outcome === 'unknown' || check.outcome === 'exit-zero') continue
        else if (previous.outcome === 'failed' && check.outcome === 'restricted') continue
      }
      latest.set(key, check)
    }
    return { current: [...latest.values()], recovered }
  }
  function checkSummary(checks = [], { current, recovered } = latestChecks(checks)) {
    const status = ['failed', 'restricted', 'unknown', 'exit-zero', 'reported'].find(s => current.some(c => c.outcome === s)) || ''
    const labels = {
      failed: text('失败', 'Failed'), restricted: text('环境受限', 'Blocked'),
      unknown: text('待核实', 'Unverified'), 'exit-zero': text('待核实', 'Unverified'),
      reported: recovered ? text('复测通过', 'Retest passed') : text('通过', 'Passed'),
    }
    const field = status === 'reported' ? 'pass' : status === 'failed' ? 'fail' : ''
    const relevant = current.filter(c => c.outcome === status)
    const count = field && relevant.every(c => c[field] > 0) ? relevant.reduce((n, c) => n + c[field], 0) : null
    return { status, label: labels[status] || '', count }
  }
  const checkSeq = seq => Number.isSafeInteger(seq) ? ' data-check-seq="' + seq + '"' : ''
  function checkHtml(check, i, showTools, current) {
    const labels = {
      failed: text('执行失败', 'Failed'),
      restricted: text('环境受限，尚未验证', 'Blocked by the environment, unverified'),
      'exit-zero': text('退出码 0，结果待核实', 'Exit 0, unverified'),
      unknown: text('结果待核实', 'Unverified'),
    }
    const totals = []
    if (check.pass > 0) totals.push(text('通过 ', 'Passed ') + check.pass)
    if (check.fail > 0) totals.push(text('失败 ', 'Failed ') + check.fail)
    if (check.cancelled > 0) totals.push(text('取消 ', 'Cancelled ') + check.cancelled)
    if (check.skipped > 0) totals.push(text('跳过 ', 'Skipped ') + check.skipped)
    if (labels[check.outcome] && !check.fail && !check.cancelled) totals.unshift(labels[check.outcome])
    const note = !current ? '' : check.reason === 'sandbox'
      ? text('沙箱准备失败。请在主机检查工作目录的写入权限，再重试这条命令。', 'Sandbox setup failed. Check write access to the working directory on the host, then retry this command.')
      : check.reason === 'spawn'
        ? text('子进程启动受限。请在主机确认当前环境允许启动测试进程，再重试这条命令。', 'Child process launch was blocked. Check whether the host allows test processes, then retry this command.')
        : ''
    const command = showTools ? esc(check.command) : text('检查 ', 'Check ') + (i + 1)
    const dir = showTools && check.workdir ? '<small dir="auto">' + esc(check.workdir) + '</small>' : ''
    return '<li data-check="' + check.outcome + '"' + checkSeq(check.resultSeq) + '><code>' + command + dir + '</code><span>' + totals.join(' · ') + '</span>' +
      (note ? '<p>' + note + '</p>' : '') + '</li>'
  }

  function reviewHtml(entry) {
    const result = entry.view?.turnResult
    const files = entry.view?.turnFiles
    const checks = result?.checks || []
    const latest = latestChecks(checks)
    const blocked = result?.workspaceSeq != null || latest.current.some(c => c.reason === 'workspace')
    if (!files?.deliveryHtml && !files?.changeHtml && !checks.length && !blocked) return ''
    const kind = entry.event.data?.reason?.kind
    const heading = kind === 'error' ? text('本轮失败', 'Turn failed')
      : ['cancelled', 'canceled', 'interrupted', 'aborted'].includes(kind) ? text('本轮已中断', 'Interrupted') : text('本轮验收', 'Review turn')
    const excerpt = excerptText(result?.text)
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
    // A brief standalone reply is already visible directly above the strip.
    const hasSummary = (files?.deliveryHtml || files?.changeHtml || checks.length) && excerpt &&
      (excerpt.length > 100 || result.text.includes('\n') || /[。！？!?]\s*\S|\.\s+\S/.test(excerpt))
    if (hasSummary) {
      const noChecks = checks.length ? '' : `<p class="review-note">${text('未识别到本轮测试记录', 'No recognized test record for this turn')}</p>`
      add('summary', text('摘要', 'Summary'), null, `<p class="review-excerpt" aria-label="${text('最后回复摘录', 'Last reply excerpt')}">${esc(excerpt.slice(0, 280))}${excerpt.length > 280 ? '…' : ''}</p>${partial}${noChecks}`)
    }
    if (files?.deliveryHtml) add('delivery', text('交付', 'Files'), files.deliveryCount, files.deliveryHtml)
    if (files?.changeHtml) add('changes', text('改动', 'Changes'), files.changeCount, files.changeHtml)
    if (checks.length) {
      const { status, label, count } = checkSummary(checks, latest)
      const current = new Set(latest.current)
      const rows = [], earlier = []
      checks.forEach((check, i) => {
        const active = current.has(check)
        const list = active ? rows : earlier
        list.push(checkHtml(check, i, result.showTools !== false, active))
      })
      const previous = earlier.length ? `<details class="review-previous" data-activity-key="review-attempts:${entry.seq}"><summary>${text('其他尝试', 'Other attempts')} · ${earlier.length}</summary><ul>${earlier.join('')}</ul></details>` : ''
      add('checks', label, count, `<ul aria-label="${text('测试与检查', 'Tests and checks')}">${rows.join('')}</ul>${previous}${partial}`, status)
    }
    const warning = blocked ? `<div class="turn-workspace-warning"${checkSeq(result.workspaceSeq)}>
      <p>${text('命令未执行。请检查当前 Windows 账户能否更改工作目录权限，或改用该账户新建的工作目录。', 'The command did not run. Check whether your Windows account can change permissions on the working directory, or use a directory created by that account.')}</p>
      <button type="button" data-review-workspace="${esc(result.sessionId)}">${text('选择工作区', 'Choose workspace')}</button>
    </div>` : ''
    return `<div class="turn-review" data-review-seq="${entry.seq}" role="group" aria-label="${heading}">
      ${warning}${controls.length ? `<div class="turn-review-controls">${controls.join('')}</div>` : ''}${panels.join('')}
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
    if ((key === 'summary' || key === 'changes') && globalThis.DshWorkflow?.detail) {
      const panel = row.querySelector('[data-review-panel="' + key + '"]')
      const files = key === 'changes' && document.body.classList.contains('phone-portrait')
      const heading = files ? text('文件改动', 'File changes') : button.querySelector('span').textContent
      const dialog = globalThis.DshWorkflow.detail(heading, panel, () => {
        panel.hidden = true
        button.setAttribute('aria-expanded', 'false')
        openReviews.delete(end.event)
      })
      if (dialog) {
        // Don't also expand the inline panel if the conversation is redrawn.
        openReviews.delete(end.event)
        if (files) {
          dialog.classList.add('phone-change-detail')
          const source = document.createElement('p')
          source.className = 'review-project'
          source.textContent = Array.from(document.querySelectorAll('#session-sub bdi'), node => node.textContent).join(' · ')
          panel.after(source)
        } else {
          const title = document.createElement('h3')
          title.textContent = document.getElementById('session-title')?.textContent
          panel.before(title)
        }
        const changes = panel.querySelectorAll('.review-change > button')
        if ((files || changes.length === 1) && changes.length && !panel.querySelector('.review-change > button[aria-expanded=true]')) changes[0].click()
        const excerpt = panel.querySelector('.review-excerpt')
        if (excerpt && navigator.clipboard?.writeText) {
          const copy = document.createElement('button')
          copy.type = 'button'
          copy.textContent = text('复制','Copy')
          copy.addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(excerpt.textContent); copy.textContent = text('已复制','Copied') }
            catch { copy.textContent = text('复制失败','Failed') }
          })
          dialog.querySelector('header').append(copy)
        }
        return
      }
    }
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
    reported: '<circle cx="12" cy="12" r="9"/><path d="m7.5 12 3 3 6-6"/>',
    restricted: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
    'exit-zero': '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4v-.1"/>',
    unknown: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4v-.1"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
    fork: '<circle cx="6" cy="5" r="3"/><circle cx="6" cy="19" r="3"/><circle cx="18" cy="5" r="3"/><path d="M6 8v8m12-8a8 8 0 0 1-8 8H6"/>',
  }
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`
  function formatTokens(n) {
    for (const [size, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (n >= size) return (n / size).toFixed(1).replace(/\.0$/, '') + suffix
    return String(n)
  }
  function html(result) {
    const button = (action, label) => `<button type="button" data-turn-action="${action}" title="${esc(label)}" aria-label="${esc(label)}">${icon(action)}</button>`
    const total = result.total == null ? '—' : formatTokens(result.total) + ' tok'
    const label = text(result.partial && result.total != null ? '已知用量' : '用量', result.partial && result.total != null ? 'Known usage' : 'Usage')
    const u = result.usage
    const detail = text('主机未提供该回合的用量。', 'The host did not report usage for this turn.')
    const date = result.time == null ? null : new Date(result.time)
    const stamp = date ? date.toLocaleTimeString(text('zh-CN', 'en-US'), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : text('时间未知', 'Time unavailable')
    const fullTime = date ? date.toLocaleString(text('zh-CN', 'en-US')) : stamp
    const hint = `${fullTime} · ${label} ${total}`
    const labels = [text('输入', 'Input'), text('输出', 'Output'), text('缓存读取', 'Cache read'), text('缓存写入', 'Cache write')]
    const breakdown = result.total == null ? `<p>${esc(detail)}</p>` : `<dl>${keys.map((key, index) => `<div><dt>${esc(labels[index])}</dt><dd>${u[key].toLocaleString()} tok</dd></div>`).join('')}<div><dt>${esc(text('合计', 'Total'))}</dt><dd>${result.total.toLocaleString()} tok</dd></div></dl>${result.partial ? `<p>${esc(text('记录未加载完整，或部分调用未报告用量。', 'History is incomplete, or some calls did not report usage.'))}</p>` : ''}`
    return `<div class="turn-result" data-turn-seq="${result.atSeq}" data-turn-session="${esc(result.sessionId)}" role="group" aria-label="${esc(text('回合结果', 'Turn result'))}">
      ${result.text ? button('copy', text('复制结果', 'Copy result')) : ''}
      ${result.canFork ? button('fork', text('从此处分支', 'Branch from here')) : ''}
      <details class="turn-result-usage" data-activity-key="turn-usage:${result.atSeq}">
        <summary title="${esc(hint)}" aria-label="${esc(hint)}"><time${date ? ` datetime="${date.toISOString()}"` : ''}>${esc(date ? stamp : text('详情', 'Details'))}</time></summary>
        <div class="turn-result-breakdown"><p>${esc(fullTime)} · ${esc(label)}</p>${breakdown}</div>
      </details>
      <span class="turn-result-status" role="status" aria-live="polite"></span>
    </div>`
  }
  // Delegate on the stable history container so paging/redraws need no new listeners.
  function bind(box, host) {
    if (!box || box.dataset.turnResultsBound) return
    box.dataset.turnResultsBound = '1'
    const pending = new Set()
    box.addEventListener('click', async event => {
      const workspace = event.target.closest?.('[data-review-workspace]')
      if (workspace?.dataset?.reviewWorkspace != null && box.contains(workspace)) {
        const context = host.capture()
        if (context.valid() && workspace.dataset.reviewWorkspace === context.sessionId) return host.chooseWorkspace?.()
        return
      }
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
  const api = { summarize, decorate, checkSummary, reviewHtml, html, bind }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.DshTurnResults = api
})(typeof window === 'undefined' ? globalThis : window)
