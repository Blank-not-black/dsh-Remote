/* Conversation context cards. Original nodes and their action handlers stay in place. */
;(function (root) {
  'use strict'
  const priority = { approval: 0, question: 1, file: 2, queue: 3, goal: 4, todos: 5 }
  function createSelection() {
    let rows = [], selected = '', scope = '', scopeSet = false
    const remembered = new Map()
    return {
      get rows() { return rows }, get index() { return rows.findIndex(row => row.key === selected) },
      sync(next, nextScope) {
        const previousIndex = this.index, previousKind = rows[previousIndex]?.kind, changed = !scopeSet || scope !== nextScope
        if (changed) {
          if (scopeSet && selected) remembered.set(scope, selected)
          while (remembered.size > 12) remembered.delete(remembered.keys().next().value)
          scope = nextScope; scopeSet = true; selected = remembered.get(scope) || ''
        }
        rows = next
        if (!rows.some(row => row.key === selected)) {
          const sameKind = !changed && rows.find(row => row.kind === previousKind)
          const preferred = changed || previousIndex < 0 ? [...rows].sort((a, b) => priority[a.kind] - priority[b.kind])[0] : rows[Math.min(previousIndex, rows.length - 1)]
          selected = (sameKind || preferred)?.key || ''
        }
        return this.index
      },
      select(index) { if (rows.length) selected = rows[Math.max(0, Math.min(index, rows.length - 1))].key; return this.index },
      reset() { rows = []; selected = ''; scope = ''; scopeSet = false; remembered.clear() },
    }
  }
  const text = (zh, en) => root.I18N?.lang === 'en' ? en : zh
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const goalState = phase => ({ active: text('进行中', 'In progress'), paused: text('已暂停', 'Paused'), blocked: text('等待处理', 'Blocked'), complete: text('已完成', 'Complete') })[phase] || String(phase || text('状态未知', 'Unknown state'))
  function taskView(items) {
    const done = items.filter(item => item.status === 'completed').length
    return { done, total: items.length, current: items.find(item => item.status === 'in_progress') || items.find(item => item.status !== 'completed') }
  }
  function taskHtml(items) {
    const view = taskView(items), status = value => ({ completed: text('已完成', 'Done'), in_progress: text('进行中', 'In progress'), pending: text('待开始', 'Pending') })[value] || value
    const progress = view.done + '/' + view.total
    const current = view.current ? (view.current.status === 'in_progress' ? text('正在：', 'Now: ') : text('下一步：', 'Next: ')) + (view.current.content || text('未命名任务', 'Untitled task')) : text('全部任务已完成', 'All tasks completed')
    const rows = items.map(item => {
      const state = item.status === 'completed' ? 'done' : item.status === 'in_progress' ? 'active' : 'waiting'
      return `<p class="deck-task-row" data-task-state="${state}"><span class="deck-task-state">${esc(status(item.status))}</span><span>${esc(item.content || '')}</span></p>`
    }).join('')
    return `<div class="deck-context-head"><strong>${progress} ${text('已完成', 'done')}</strong><progress class="deck-progress" value="${view.done}" max="${view.total || 1}" aria-hidden="true"></progress></div>
      <div class="deck-summary-text">${esc(current)}</div>
      <details class="deck-more" data-deck-details="tasks"><summary>${text('全部任务', 'All tasks')}</summary><div class="deck-full-content">${rows}</div></details>`
  }
  const firstString = (...values) => values.find(value => typeof value === 'string' && value.trim()) || ''
  const bounded = (value, limit) => value.length > limit ? value.slice(0, limit) + text('…（见完整请求）', '… (see full request)') : value
  function previewLines(value) {
    const lines = value.slice(0, 480).split(/\r?\n/, 5)
    if (lines.length > 4 || value.length > 480) return lines.slice(0, 4).concat(text('…（见完整请求）', '… (see full request)'))
    return lines
  }
  function changePreview(before, after) {
    if (before === after) return esc(text('替换前后内容相同', 'Identical replacement text'))
    // These are proposed fragments, not a file diff. Only trim complete common lines.
    let change = 0
    while (change < before.length && before[change] === after[change]) change++
    const start = change ? before.lastIndexOf('\n', change - 1) + 1 : 0
    let end = 0, common = 0
    while (common < Math.min(before.length, after.length) - start && before.at(-1 - common) === after.at(-1 - common)) {
      if (before.at(-1 - common) === '\n') end = common
      common++
    }
    if ([before, after].every(value => value.length === common || value.at(-1 - common) === '\n')) end = common
    const offset = change - start > 240 ? change - 80 : start
    const rows = (source, kind, sign) => {
      const fragment = source.slice(offset, source.length - end)
      if (!fragment) return ''
      const excerpt = (offset > start ? '…' : '') + fragment.replace(/\r?\n$/, end ? '' : '↵')
      return previewLines(excerpt).map(line => `<span class="deck-diff-${kind}">${sign} ${esc(line)}</span>`).join('')
    }
    return rows(before, 'remove', '-') + rows(after, 'add', '+')
  }
  function conciseReason(value, repeated) {
    const reason = value.replace(/\s+/g, ' ').trim()
    const literal = repeated.replace(/\s+/g, ' ').trim()
    if (!literal || !reason.includes(literal)) return reason
    const index = reason.indexOf(literal)
    const prefix = reason.slice(0, index).trim()
    const suffix = reason.slice(index + literal.length)
    // Suppress a repeated invocation only. Never discard warnings or other surrounding prose.
    if (!/^(?:(?:需要|申请|请求|请|允许)?(?:执行|运行)?(?:以下)?(?:命令|指令)?|(?:need to )?(?:run|execute|command)?)\s*[:：]?\s*[`"']?$/i.test(prefix)) return reason
    if (suffix && !/^[`"'。，,：:；;.!！\s]/.test(suffix)) return reason
    return suffix.replace(/^[`"'。，,：:；;.!！\s]+/, '')
  }
  function approvalPreview(item, workspace) {
    let args = item.arguments
    if (typeof args === 'string' && args.trim().startsWith('{')) {
      try { args = JSON.parse(args) } catch {}
    }
    const tool = String(item.toolName || '').toLowerCase().replace(/[_.-]/g, '')
    const command = firstString(args?.command, args?.cmd, args?.script)
    const path = firstString(args?.file_path, args?.filePath, args?.path, args?.filename, args?.file, args?.target)
    const url = firstString(args?.url, args?.uri)
    const method = firstString(args?.method, args?.http_method, args?.httpMethod)
    let danger = /^(?:delete|remove|unlink|rm|rmdir|fsdelete|fsremove)(?:file|directory|dir|path)?$/.test(tool)
    let html = '', repeated = '', networkHost = '', cwd = ''
    const line = (key, value, limit = 1024) => `<span>${esc(key)}: ${esc(bounded(value, limit))}</span>`
    if (command) {
      cwd = firstString(args.cwd, args.workdir, args.workDir, args.working_directory, args.workingDirectory)
      danger ||= /^\s*(?:rm|rmdir|del|erase|unlink|remove-item)\s/i.test(command)
      repeated = command
      html = line(text('命令', 'Command'), command, 2400)
      if (cwd) html += line(text('工作目录', 'Working directory'), cwd)
      else if (workspace) html += line(text('会话目录', 'Session directory'), String(workspace))
    } else if (url || args?.domain || args?.host) {
      let host = ''
      try { host = new URL(url || 'https://' + firstString(args.domain, args.host)).host } catch {}
      danger ||= method.toUpperCase() === 'DELETE'
      repeated = url
      networkHost = host || text('目标地址', 'request URL')
      html = line(text('域名', 'Host'), host || text('无法解析，请核对完整请求', 'Unknown, check full request'))
        + line(text('方法', 'Method'), method || text('未提供', 'Unspecified'), 32)
    } else if (path) {
      repeated = path
      html = line(danger ? text('删除目标', 'Delete target') : text('路径', 'Path'), path)
      const before = args.old_string ?? args.oldString, after = args.new_string ?? args.newString
      const content = args.content ?? args.text
      if (!danger && typeof before === 'string' && typeof after === 'string') {
        html += `<span class="deck-preview-label">${args.replace_all === true || args.replaceAll === true ? text('拟替换全部匹配项', 'Proposed replacement of all matches') : text('拟议修改', 'Proposed edit')}</span>` + changePreview(before, after)
      } else if (!danger && typeof content === 'string') {
        html += `<span class="deck-preview-label">${text('拟写入内容', 'Proposed content')}</span><span>${esc(content ? previewLines(content).join('\n') : text('空内容', 'Empty content'))}</span>`
      }
    } else if (typeof args === 'string') html = esc(bounded(args, 1024))
    else if (item.callId && args == null) html = text('未获取到工具参数，请在主机核对后再允许', 'Tool arguments unavailable. Check the host before allowing.')
    return { html, danger, repeated, networkHost, cwd, command, justification: firstString(args?.justification) }
  }
  function approvalHtml(item, fullDetail, context = {}) {
    // Use only the URL authority. Tunnel routes, query strings and credentials stay private.
    let address = ''
    try { address = new URL(context.server || root.location.origin).host } catch {}
    const host = [context.note, address].filter(Boolean).join(' · ') || text('主机未知', 'Unknown host')
    const project = String(context.workspace || '').split(/[\\/]/).filter(Boolean).pop()
    const source = [host, project, context.session].filter(Boolean).join(' / ')
    const action = ({ overview: 'data-overview-approve', desktop: 'data-ds-overview-approve', pending: 'data-approve' })[context.placement] || 'data-session-approve'
    const preview = approvalPreview(item, context.workspace)
    const info = root.DshApprovalRecords?.summary(item, Infinity) || { kind: 'request', text: firstString(item.reason) }
    let purpose = conciseReason(info.text, preview.repeated) || conciseReason(preview.justification, preview.repeated)
    if (preview.networkHost && preview.repeated) purpose = purpose.replaceAll(preview.repeated, () => preview.networkHost)
    purpose = bounded(purpose, 600)
    const reason = info.kind === 'auto' && root.I18N?.lang !== 'en' ? root.DshApprovalRecords?.chineseReference(purpose) || purpose : purpose
    const permission = info.target ? ({ 'danger-full-access': text('完整访问', 'Full access'), 'workspace-write': text('工作区写入', 'Workspace write'), 'read-only': text('只读', 'Read only') })[info.target] || info.target : ''
    const badge = info.kind === 'auto' ? text('审查未通过', 'Review denied') : info.kind === 'escalation' ? text('申请：', 'Request: ') + permission : ''
    const scope = badge || text('仅本次调用', 'This call only')
    if (!fullDetail) fullDetail = [item.reason, typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments, null, 2), item.callId && 'callId: ' + item.callId].filter(Boolean).join('\n')
    const full = [text('主机 ', 'Host ') + host, context.workspace, context.session, text('工具 ', 'Tool ') + (item.toolName || ''), fullDetail].filter(Boolean).join('\n')
    const reasonLine = reason || (!info.text && !preview.justification ? text('主机未提供申请原因', 'The host provided no reason') : '')
    if (context.focused) {
      const { command, cwd, danger } = preview
      const testCommand = /^(?:npm|pnpm|yarn) (?:run )?test(?::[a-z0-9_-]+)?$/.test(command)
      const question = danger ? text('允许删除吗？', 'Allow deletion?') :
        testCommand ? text('允许运行测试吗？', 'Run tests?') :
        command ? text('允许运行命令吗？', 'Run this command?') : text('允许调用工具吗？','Allow this tool call?')
      const field = (key, value) => `<div><span>${esc(key)}</span><bdi>${esc(value)}</bdi></div>`
      const origin = [context.computer || host, project].filter(Boolean).join(' · ')
      const folder = cwd || context.workspace
      const folderKey = cwd ? text('工作目录', 'Working directory') : text('会话目录', 'Session directory')
      const tool = item.toolName || text('工具调用', 'Tool call')
      // Only collapse the duplicate details label when every argument is already visible.
      const inline = command && !danger && !badge && tool === 'shell' && item.arguments?.command === command
        && Object.keys(item.arguments).every(key => key === 'command' || key === 'cwd' || key === 'workdir')
        && !(item.arguments.cwd && item.arguments.workdir)
      return `<div class="request-heading${danger ? ' is-danger' : ''}">
          <strong>${esc(question)}</strong><bdi>${esc(context.session || tool)}</bdi>
          ${badge ? `<b class="request-warning">${esc(badge)}</b>` : ''}
        </div>
        <div class="request-fields">
          ${field(text('请求来源','Source'), origin)}
          ${folder ? field(folderKey,folder) : command ? field(text('工作目录','Working directory'), text('未提供','Unspecified')) : ''}
          ${cwd && context.workspace && cwd !== context.workspace ? field(text('会话目录','Session directory'),context.workspace) : ''}
        </div>
        <h3>${command && tool === 'shell' ? text('执行命令', 'Command') : esc(tool)}</h3>
        <div class="request-arguments" dir="ltr"${inline ? ' data-inline-command' : ''}>${command ? esc(command) : preview.html || text('主机未提供参数', 'No arguments provided')}</div>
        ${reasonLine ? `<p class="request-reason">${esc(reasonLine)}</p>` : ''}
        ${root.DshApprovalSummary?.html(item) || ''}`
    }
    return `<div class="deck-review-head${preview.danger ? ' is-danger' : ''}">
      <strong>${preview.danger ? text('删除 · ', 'Delete · ') : ''}${esc(item.toolName || text('工具调用', 'Tool call'))}</strong>
      <span class="deck-review-badge">${esc(scope)}</span>
    </div>
    <div class="deck-review-content">
      <div class="deck-source">${esc(source)}</div>
      ${reasonLine ? `<p class="deck-review-reason">${esc(reasonLine)}</p>` : ''}
      ${preview.html ? `<div class="deck-argument-preview" dir="ltr">${preview.html}</div>` : ''}
      ${root.DshApprovalSummary?.html(item) || ''}
    </div>
    <div class="deck-review-footer">
      <button type="button" class="deck-decision primary" ${action}="1">${text('允许一次', 'Allow once')}</button>
      <button type="button" class="deck-decision" ${action}="0">${text('拒绝', 'Reject')}</button>
      <details class="deck-more" data-deck-details="approval"><summary>${text('完整请求', 'Full request')}</summary><pre class="deck-full-content">${esc(full)}</pre></details>
    </div>`
  }
  let instance
  function mount(config) {
    if (instance || !root.document) return instance
    const doc = root.document, deck = doc.getElementById('session-deck')
    if (!deck) return
    const stage = deck.querySelector('.session-deck-stage'), sources = ['session-cards', 'queue-dock', 'session-pending', 'file-inbox-session'].map(id => doc.getElementById(id)).filter(Boolean)
    const selection = createSelection(), labels = () => ({ goal: text('目标', 'Goal'), todos: text('任务', 'Tasks'), approval: text('审批', 'Approvals'), question: text('提问', 'Questions'), file: text('文件', 'Files'), queue: text('队列', 'Queue') })
    const make = (tag, cls, value) => { const el = doc.createElement(tag); el.className = cls; if (value != null) el.textContent = value; return el }
    const control = (name, value, fn) => { const el = make('button', 'session-deck-control', value); el.type = 'button'; el.setAttribute('aria-label', name); el.addEventListener('click', fn); return el }
    const header = make('div', 'session-deck-head'), tabs = make('div', 'session-deck-tabs'), controls = make('div', 'session-deck-controls'), count = make('span', 'session-deck-position')
    const notice = make('span', 'session-deck-sr'); notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite')
    tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', text('会话卡片分类', 'Conversation card categories'))
    const previous = control(text('上一张卡片', 'Previous card'), '‹', () => move(-1)), next = control(text('下一张卡片', 'Next card'), '›', () => move(1))
    const fold = control(text('收起卡片', 'Collapse cards'), '⌃', () => { autoFolded = false; folded = !folded; paint() }); fold.setAttribute('aria-controls', 'session-deck-stage')
    controls.append(previous, count, next, fold); header.append(tabs, controls); deck.prepend(header, notice)
    deck.setAttribute('role', 'region'); deck.setAttribute('aria-label', text('会话卡片，可左右切换', 'Conversation cards, switch left or right')); stage.tabIndex = 0
    let folded = false, lastScope = '', lastTabs = '', destroyed = false, queued = false, gesture = null, suppressClickUntil = 0
    const disclosures = new Map()
    // Leave room to read while typing. Never undo a deliberate fold or a selection.
    const compact = config.mobile ? root.matchMedia?.('(max-width:639px) and (max-height:590px)') : null
    const input = compact && doc.getElementById('composer-input')
    let autoFolded = false
    function fitComposer() {
      if (compact.matches && doc.activeElement === input && !folded && !deck.hidden) {
        folded = autoFolded = true
      } else if (!compact.matches && autoFolded) {
        folded = autoFolded = false
      } else return
      if (!deck.hidden) {
        // WebView can clamp the scroll position before the keyboard change is
        // reported. Measure both layouts even if ResizeObserver sees only the last.
        config.onViewportChange?.()
        paint()
        config.onViewportChange?.()
      }
    }
    compact?.addEventListener?.('change', fitComposer)
    input?.addEventListener('focus', fitComposer)
    const visibleSource = el => el && !el.hidden && !el.classList.contains('hidden')
    function collect() {
      const rows = []
      const add = (el, kind, id) => rows.push({ el, kind, key: kind + ':' + id })
      const cards = doc.getElementById('session-cards')
      for (const el of cards?.children || []) add(el, el.dataset.deckKind || 'todos', el.dataset.deckKind || 'todos')
      const pending = doc.getElementById('session-pending')
      if (visibleSource(pending)) for (const el of pending.querySelectorAll('[data-session-approval],[data-session-question]')) {
        const approval = el.dataset.sessionApproval
        add(el, approval != null ? 'approval' : 'question', approval ?? el.dataset.sessionQuestion)
      }
      const files = doc.getElementById('file-inbox-session')
      if (visibleSource(files)) for (const el of files.querySelectorAll('[data-transfer-id]')) add(el, 'file', el.dataset.transferId)
      const queue = doc.getElementById('queue-dock')
      if (visibleSource(queue) && queue.children.length) { add(queue, 'queue', 'queue'); rows[rows.length - 1].count = queue.querySelectorAll('[data-queue-steer]').length || 1 }
      if (config.mobile) rows.sort((a,b) => priority[a.kind] - priority[b.kind])
      return rows
    }
    function refresh() {
      if (destroyed) return
      const context = config.context()
      if (!context.inChat || !context.sessionId) { deck.hidden = true; return }
      const changed = lastScope !== context.sessionId
      if (changed) { folded = autoFolded = false; lastScope = context.sessionId; cancelGesture() }
      const rows = collect(); selection.sync(rows, context.sessionId)
      deck.hidden = !rows.length
      if (rows.length) {
        if (!folded && compact?.matches && doc.activeElement === input) folded = autoFolded = true
        paint()
      }
    }
    function paint() {
      const rows = selection.rows, index = selection.index, names = labels(), counts = {}
      for (const [i, row] of rows.entries()) {
        row.el.dataset.deckCard = row.key
        row.el.toggleAttribute('data-deck-active', i === index)
        const inactive = deck.dataset.inspector == null && (i !== index || folded)
        row.el.inert = inactive
        row.el.setAttribute('aria-hidden', String(inactive))
        for (const detail of row.el.querySelectorAll('details[data-deck-details]')) detail.open = disclosures.has(lastScope + ':' + row.key + ':' + detail.dataset.deckDetails)
        counts[row.kind] = (counts[row.kind] || 0) + (row.count || 1)
      }
      deck.dataset.folded = String(folded); stage.hidden = folded && deck.dataset.inspector == null; deck.dataset.multiple = String(rows.length > 1)
      const active = rows[index]
      const pages = config.mobile ? rows.filter(row => row.kind === active?.kind) : rows
      const page = pages.indexOf(active)
      const paging = pages.length > 1 && !folded
      previous.disabled = page <= 0; next.disabled = page >= pages.length - 1
      previous.hidden = next.hidden = config.mobile && !paging
      count.hidden = !!config.mobile
      count.textContent = pages.length ? (page + 1) + '/' + pages.length : ''
      if (config.mobile) {
        const category = names[active?.kind] || ''
        previous.setAttribute('aria-label', text('上一项', 'Previous') + ' · ' + category)
        next.setAttribute('aria-label', text('下一项', 'Next') + ' · ' + category)
      }
      fold.textContent = folded ? '⌄' : '⌃'; fold.setAttribute('aria-expanded', String(!folded)); fold.setAttribute('aria-label', folded ? text('展开卡片', 'Expand cards') : text('收起卡片', 'Collapse cards'))
      const progress = config.mobile && rows.find(row => row.kind === 'todos')?.el.querySelector('.deck-progress')
      const taskCount = progress ? progress.value + '/' + progress.max : ''
      const pageLabel = config.mobile && paging ? count.textContent : ''
      const signature = JSON.stringify([counts, active?.kind, root.I18N?.lang, taskCount, pageLabel])
      if (signature !== lastTabs) {
        const focused = tabs.contains(doc.activeElement) ? doc.activeElement?.dataset.deckTab : ''
        tabs.replaceChildren()
        const categories = config.mobile ? Object.keys(priority) : ['approval', 'question', 'file', 'goal', 'todos', 'queue']
        for (const kind of categories) if (counts[kind]) {
          const el = control(names[kind], '', () => {
            folded = false
            const current = selection.index
            select(selection.rows[current]?.kind === kind ? current : selection.rows.findIndex(row => row.kind === kind))
          })
          el.className = 'session-deck-tab' + (priority[kind] < 3 ? ' needs-action' : ''); el.dataset.deckTab = kind
          el.setAttribute('aria-pressed', String(rows[index]?.kind === kind)); el.append(make('span', '', names[kind]))
          const total = priority[kind] < 3 || kind === 'queue' ? String(counts[kind]) : kind === 'todos' ? taskCount : ''
          const badge = pageLabel && active.kind === kind ? pageLabel : total
          if (badge) {
            el.append(make('small', '', badge))
            el.setAttribute('aria-label', names[kind] + ' ' + badge)
          }
          tabs.append(el)
        }
        tabs.querySelectorAll('[data-deck-tab]').forEach(el => { if (el.dataset.deckTab === focused) el.focus({ preventScroll: true }) })
        lastTabs = signature
      } else return
      if (config.mobile) {
        // Scroll only the category strip, never the conversation below it.
        const tab = tabs.querySelector('[aria-pressed="true"]')
        if (tab && tabs.scrollWidth > tabs.clientWidth) {
          const bounds = tabs.getBoundingClientRect(), rect = tab.getBoundingClientRect()
          if (rect.left < bounds.left) tabs.scrollLeft -= bounds.left - rect.left + 2
          else if (rect.right > bounds.right) tabs.scrollLeft += rect.right - bounds.right + 2
        }
      }
      notice.textContent = Object.entries(counts).filter(([kind]) => priority[kind] < 3).map(([kind, n]) => names[kind] + ' ' + n).join('，')
    }
    function select(index) { autoFolded = false; cancelGesture(); selection.select(index); paint() }
    function focusApproval(id) {
      if (destroyed || typeof id !== 'string' || !id.trim()) return false
      const context = config.context()
      if (!context.inChat || !context.sessionId) return false
      // Notification navigation can run before the pending-list mutation observer.
      const rows = collect()
      const index = rows.findIndex(row => row.kind === 'approval' && row.el.dataset.sessionApproval === id)
      if (index < 0) return false
      refresh()
      folded = false
      select(index)
      rows[index].el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      return true
    }
    function move(delta) { folded = false; select(selection.index + delta) }
    function cancelGesture() { gesture = null; stage.style.removeProperty('--deck-drag') }
    function down(event) {
      if (deck.dataset.inspector != null) return
      if (selection.rows.length < 2 || event.isPrimary === false || event.button > 0 || event.target.closest('input,textarea,select,a,[contenteditable="true"]')) return
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, claimed: false }
    }
    function drag(event) {
      if (!gesture || event.pointerId !== gesture.id) return
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y
      if (!gesture.claimed) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { cancelGesture(); return }
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return
        gesture.claimed = true; stage.setPointerCapture?.(event.pointerId)
      }
      gesture.dx = dx
      if (event.cancelable) event.preventDefault()
      stage.style.setProperty('--deck-drag', Math.max(-72, Math.min(72, dx)) + 'px')
    }
    function up(event) {
      if (!gesture || event.pointerId !== gesture.id) return
      const { dx, claimed } = gesture
      cancelGesture()
      if (stage.hasPointerCapture?.(event.pointerId)) stage.releasePointerCapture(event.pointerId)
      if (claimed) { suppressClickUntil = Date.now() + 400; if (Math.abs(dx) >= 42) move(dx < 0 ? 1 : -1) }
    }
    function click(event) { if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation() } }
    function disclosure(event) {
      const detail = event.target, card = detail.closest('[data-deck-card]')
      if (!detail.dataset.deckDetails || !card) return
      const key = lastScope + ':' + card.dataset.deckCard + ':' + detail.dataset.deckDetails
      if (detail.open) disclosures.set(key, true); else disclosures.delete(key)
      while (disclosures.size > 64) disclosures.delete(disclosures.keys().next().value)
    }
    function key(event) {
      if (event.target !== stage && !tabs.contains(event.target)) return
      const index = event.key === 'ArrowLeft' ? selection.index - 1 : event.key === 'ArrowRight' ? selection.index + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? selection.rows.length - 1 : null
      if (index != null) { event.preventDefault(); folded = false; select(index) }
    }
    const observer = new root.MutationObserver(() => { if (!queued) { queued = true; root.queueMicrotask(() => { queued = false; refresh() }) } })
    for (const source of sources) observer.observe(source, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'], characterData: true })
    stage.addEventListener('pointerdown', down); stage.addEventListener('pointermove', drag); stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', cancelGesture); stage.addEventListener('click', click, true); stage.addEventListener('toggle', disclosure, true); deck.addEventListener('keydown', key)
    deck.dataset.mounted = 'true'
    instance = { refresh, focusApproval, reset() { selection.reset(); disclosures.clear(); lastScope = ''; lastTabs = ''; folded = autoFolded = false; cancelGesture(); deck.hidden = true }, destroy() {
      destroyed = true; observer.disconnect(); cancelGesture(); header.remove(); notice.remove(); delete deck.dataset.mounted
      compact?.removeEventListener?.('change', fitComposer)
      input?.removeEventListener('focus', fitComposer)
      for (const row of selection.rows) { delete row.el.dataset.deckCard; delete row.el.dataset.deckActive; row.el.inert = false; row.el.removeAttribute('aria-hidden') }
      for (const [name, handler] of [['pointerdown', down], ['pointermove', drag], ['pointerup', up], ['pointercancel', cancelGesture]]) stage.removeEventListener(name, handler)
      stage.removeEventListener('click', click, true); stage.removeEventListener('toggle', disclosure, true); deck.removeEventListener('keydown', key); stage.hidden = false; instance = null
    } }
    refresh(); return instance
  }
  root.DshSessionDeck = { createSelection, goalState, taskView, taskHtml, approvalHtml, mount, focusApproval: id => instance?.focusApproval(id) ?? false, refresh: () => instance?.refresh(), reset: () => instance?.reset() }
  if (typeof module !== 'undefined') module.exports = root.DshSessionDeck
})(typeof window !== 'undefined' ? window : globalThis)
