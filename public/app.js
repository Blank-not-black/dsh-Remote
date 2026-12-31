/* DSH Remote 移动控制台 · 零依赖 */
'use strict'

const I18N = window.I18N
const t = (k, v) => I18N.t(k, v)
I18N.init(window.APP_STR)
// 仅旧单选在没有网关地址或明确收到 401 时可直投，网络异常时不自动重发。
// 普通反馈仍只走网关，避免绕过网关的鉴权与隐私处理。
const DIRECT_POLL_FEEDBACK_URL = 'https://vm-0-2-ubuntu.tail1f6fc4.ts.net/submit'

/* ---------------- 状态 ---------------- */
const LS = {
  // Browser sessions must never inherit another user's saved hosts or keys.
  transient(k) { return (globalThis.DshWebSession || globalThis.DshTablet?.embedded) && ['token','server','servers','servers-v2','activeServer'].includes(k) },
  key(k, scope = historyCacheScope) { return globalThis.DshSessionCache?.preferenceKey?.(k,scope) || k },
  get(k, d, scope) { if (this.transient(k)) return d; try { return localStorage.getItem(this.key(k,scope)) ?? d } catch { return d } },
  set(k, v) { if (this.transient(k)) return true; if (globalThis.DshWebSession && String(v).includes(globalThis.DshWebSession.handle)) return false; try { localStorage.setItem(this.key(k), v); return true } catch(error) { try { globalThis.DshDiagnostics?.storageFailure(k,error) } catch {} return false } },
  del(k) { if (this.transient(k)) return; try { localStorage.removeItem(this.key(k)) } catch {} }
}
const CLIENT_ID = (() => {
  try {
    const key = 'dshRemoteClientIdV2'
    let id = localStorage.getItem(key)
    if (!id) {
      id = (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
      localStorage.setItem(key, id)
    }
    return id
  } catch { return '' }
})()
let doctorSessionHandoff = false
function clientIdHeaders() { return CLIENT_ID ? { 'x-dsh-remote-client-id': CLIENT_ID } : {} }

/* 按连接身份隔离：本地缓存先显示，远端历史在后台校验与合并。 */
const CACHE = {
  get sessions() { return connectionCacheKey('sessions') },
  get history() { return connectionCacheKey('history') }
}
function connectionCacheKey(kind, server=state.server, token=state.token) {
  return connectionCacheScope(kind, server, token).primary
}
function connectionCacheScope(kind, server, token) {
  const peer = verifiedCachePeer(server, token)
  const host = globalThis.DshSessionCache?.boundHost?.(state, server, token)
  const identity = peer ? ['relay', peer, token] : [server || location.origin, token]
  return { primary: cacheKeyFor(kind, host ? [...identity, host] : identity), peer, host }
}
function cacheKeyFor(kind, identity) {
  const hash = new SHA256()
  hash.update(new TextEncoder().encode(JSON.stringify(identity)))
  return kind + 'CacheV2:' + hash.hex()
}
function verifiedCachePeer(server, token) {
  if (globalThis.DSH_REMOTE_E2EE_DISABLED === true) return ''
  const entry = state.servers?.find(item => item.url === server && serverToken(item) === token && item.cacheRelayPin)
  if (!entry) return ''
  try {
    const pair = JSON.parse(window.NativeE2ee.info(entry.cacheRelayOrigin))
    if (pair.configured && pair.encrypted && !pair.error && pair.fingerprint === entry.cacheRelayPin) return entry.cacheRelayPin
  } catch {}
  return ''
}
function connectionCacheReadKeys(kind, server=state.server, token=state.token, removing=false) {
  // A bound host never reads unbound legacy keys. Avoid a synchronous
  // NativeE2ee.info round trip per alternative route on the first paint.
  const { primary, peer, host } = connectionCacheScope(kind, server, token)
  if (!peer || (host && !removing)) return [primary]
  const addresses = [server, ...state.servers.filter(item => serverToken(item) === token &&
    connectionCacheKey(kind, item.url, token) === primary).map(item => item.url)]
  if (removing && addresses.some(url => url !== server)) return [cacheKeyFor(kind, [server || location.origin, token])]
  if (host) return [primary]
  return [primary, ...new Set(addresses.map(url => cacheKeyFor(kind, [url || location.origin, token])))]
}
function readCachedSessions() {
  const keys = typeof connectionCacheReadKeys === 'function' ? connectionCacheReadKeys('sessions') : [CACHE.sessions]
  for (const key of keys) {
    const items = globalThis.DshSessionCache?.readKey ? globalThis.DshSessionCache.readKey(key) : cacheRead(key)
    if (Array.isArray(items)) return items
  }
  return []
}
function cacheRead(key, d = null) {
  try { return JSON.parse(LS.get(key, '')) || d } catch { return d }
}
function cacheWrite(key, value) {
  try { LS.set(key, JSON.stringify(value)) } catch { LS.del(key) }
}
const state = {
  token: '',
  wsTicket: { token: '', server: '', value: '', expiresAt: 0 },
  server: '',             // 当前生效的网关地址, 空 = 同源(浏览器模式)
  servers: [],            // 服务器列表: [{id,url,note,group,token}]；连接身份 = 地址 + 令牌
  groups: ['默认'],       // 组名列表(顺序保留)
  activeGroup: '默认',    // 当前连接组
  autoSelect: { '默认': true },   // 组内自动测速选优 / 手动指定
  groupActive: { '默认': '' },    // 每组当前生效的 server id(手动模式)
  serverLatency: {},      // 地址 + 令牌 -> 最近一次 /health 测速毫秒数
  gatewayHealth: {},      // url -> /health 协议版本与能力声明
  selectingServer: false, // 防重入: 测速/切换中
  sessions: [],
  sessionSort: LS.get('sessionSort', 'time') === 'workspace' ? 'workspace' : 'time',
  workspaceFilter: '',
  byId: new Map(),
  current: null,           // 当前打开的 sessionId
  sessionRecovery: { status: 'idle', error: '' },
  pendingProjections: new Map(),
  lastStreamResyncAt: 0,
  hostInfo: null,
  localVersion: '',
  updateInfo: null,
  warnedGatewayVersions: new Set(),
  versionWarningMode: '',  // 'app-behind' | 'gateway-behind'，决定版本提醒弹窗的文案与按钮
  announcement: null,
  announcementItems: [],
  announcementIndex: 0,
  announcements: [],
  approvals: [],           // 待处理审批
  approvalRecords: new Map(), // 审批记录：审计事件(approval/asked+decided)与实时审批帧
  approvalStore: null,
  questions: [],           // 待处理提问
  queues: {},              // sessionId -> queue items
  compactionBootAt: Date.now(),
  compactions: {},         // sessionId -> {active, phase, startedAt, message, source}
  pendingCommands: {},     // sessionId -> command name; waits briefly before showing generic progress
  compactionPollTimer: null,
  compactionClockTimer: null,
  sessionTurnTimes: {},    // sessionId -> 本轮开始/结束时间，避免中间事件推动排序
  jobs: {},                // sessionId -> jobs
  sessionActivity: new Set(), // 已发送消息或已执行命令的会话
  pendingPrompts: new Set(),  // 正在提交消息的会话
  history: emptyHistory(),
  streamsOk: { mux: false, host: false },
  streamMode: 'ws', // 'ws' | 'poll'
  pollSeq: { mux: 0, host: 0 },
  refreshTimer: null,
  fs: { path: null, initial: null, loaded: false, loading: false, upload: null, workspaceId: '', roots: [], rootIndex: 0, preview: null },
  composerImages: [], // 当前草稿中的图片附件：只在发送成功后释放
  models: { loaded: false, loading: false, groups: [], current: null, failures: [] },
  modelSettings: { status: 'idle', error: '', writable: false, hasDocument: false, providers: [], namespaces: [], credentials: {} },
  modelEditor: null,
  wb: null,
  wbProjects: [],
  wbArchived: [],
  wbPinned: [],
  wbOpen: false,
  wbOpenProjects: {},
  subagentSessions: {}
}

// Increment on every identity transition, including A -> B -> A and token edits.
let connectionGeneration = 0, sessionsRequest = 0, filesRequest = 0, workbenchRequest = 0, fsPreviewGeneration = 0
let switchingPairedRoute = false, composerGeneration = 0
for (const key of ['server', 'token']) {
  let value = state[key]
  Object.defineProperty(state, key, {
    enumerable: true,
    get: () => value,
    set(next) {
      if (next === value) return
      cancelHistoryLoad()
      if (!switchingPairedRoute && state.current) globalThis.DshTablet?.leavingHost?.()
      if (typeof hostLinks !== 'undefined' && hostLinks && realtimeStreams?.ownerLink) {
        const owner = realtimeStreams.ownerLink
        if (owner.valid() && !owner.denied) {
          owner.workspaces = { projects:state.wbProjects, archived:state.wbArchived, pinned:state.wbPinned }
        }
        realtimeStreams = null
        queueHostSync()
      }
      value = next; connectionGeneration++
      if (key === 'token' && next) state.pausedRouteId = ''
      const source = typeof document !== 'undefined' && document.getElementById('update-source')
      if (source) source.hidden = true
      if (state.updateInfo) {
        state.updateInfo = null
        document.getElementById('btn-download-update')?.classList.add('hidden')
        const desc = document.getElementById('update-desc')
        if (desc) desc.textContent = ''
        resetUpdateExpand()
      }
      state.approvalStore?.leave()
      if (state.controlPanelReady) resetDshControlTarget()
      if (typeof sessionManager !== 'undefined') sessionManager?.reset()
      if (typeof document !== 'undefined') document.getElementById('modal-workspace-admin')?.classList.add('hidden')
      if (state.versionWarningMode) closeAppVersionWarning()
      globalThis.DshCua?.reset()
      // Same authenticated host and credential. Invalidate old requests and
      // sockets, but leave the open conversation, editor and attachments intact.
      if (key === 'server' && switchingPairedRoute) {
        // Outstanding reads belong to the old route. Their stale callbacks
        // cannot release these flags after the connection generation changes.
        if (state.models?.loading) state.models.loading = false
        if (state.modelSettings?.status === 'loading') state.modelSettings.status = 'idle'
        globalThis.DshCua?.sync()
        resetRealtimeConnection()
        clearTimeout(state.refreshTimer); state.refreshTimer = null
        return
      }
      composerGeneration++
      // Drafts can contain personal text. Never render them for another host.
      state.announcementDrafts = null
      state.announcementSubmitting = null
      if (state.announcement) {
        state.announcement = null
        state.announcementItems = []
        document.getElementById('announcement-poll-options')?.replaceChildren?.()
        document.getElementById('modal-announcement')?.classList.add('hidden')
      }
      window.DshSlashSuggestions?.close()
      window.DshImagePreview?.reset?.()
      clearTimeout(state.refreshTimer); state.refreshTimer = null
      state.startupList = null
      state.sessions = []; state.byId.clear(); state.pendingProjections.clear(); state.runtimeErrors = new Map()
      state.hostInfo = null
      resetRealtimeConnection()
      if (typeof planReviewController !== 'undefined') planReviewController?.reset?.()
      if (typeof turnDiffController !== 'undefined') turnDiffController?.reset?.()
      if (typeof approveApproval === 'function') approveApproval.inFlight = null
      state.current = null; state.history = emptyHistory(); state.subagentSessions = {}; window.DshSubagents?.reset()
      state.composerFiles?.clear()
      state.models = { loaded: false, loading: false, groups: [], current: null, failures: [] }
      state.modelSettings = { status: 'idle', error: '', writable: false, hasDocument: false, providers: [], namespaces: [], credentials: {} }; state.modelEditor = null
      state.goalEdit = null; state.goalEditContext = null
      state.approvals = []; state.questions = []; state.questionModal = null
      state.queues = {}; state.jobs = {}; state.compactions = {}; state.compactionTerminals = {}; state.compactionSeqs = {}; state.compactionBootAt = Date.now(); state.pendingCommands = {}; state.sessionTurnTimes = {}
      state.sessionActivity = new Set(); state.pendingPrompts = new Set()
      if (typeof clearFsServerView === 'function') clearFsServerView()
      else { state.fs.path = null; state.fs.initial = null; state.fs.loaded = false; state.fs.roots = []; state.fs.rootIndex = 0 }
      state.fs.preparing = null
      if (typeof scheduleFsReloadForServer === 'function') scheduleFsReloadForServer()
      state.wb = null; state.wbProjects = []; state.wbArchived = []; state.wbPinned = []; state.workspaceFilter = ''; state.fs.workspaceId = ''; clearTimeout(scheduleHistoryCacheSave._t)
      if (typeof LS !== 'undefined' && LS.key && state.token) {
        let scope
        const currentScope = () => scope ??= historyCacheScope()
        state.workspaceFilter = LS.get('workspaceFilterV1','', currentScope)
        state.fs.workspaceId = LS.get('fsWorkspaceIdV1','', currentScope)
      }
      window.DshPluginCenter?.close()
      window.DshInsights?.close()
      window.DshExtensions?.close()
      window.DshExtensions?.invalidateCapabilities()
      window.DshFileInbox?.reset()
      window.DshSessionDeck?.reset()
      window.DshApprovalSummary?.reset()
      if (typeof document !== 'undefined') document.getElementById('btn-insights')?.classList.add('hidden')
      if(typeof document!=='undefined') {
        const identityGeneration=connectionGeneration
        queueMicrotask(() => {
          if (identityGeneration !== connectionGeneration) return
          if (typeof groupDrawerOpen === 'function' && groupDrawerOpen() && $('group-drawer').dataset.panel) closeGroupDrawer()
          if (typeof startOverviewDetection === 'function') startOverviewDetection(true, true)
        })
        document.getElementById('history')?.replaceChildren?.()
        const generation=connectionGeneration
        queueMicrotask(()=>{if(generation!==connectionGeneration)return;if(typeof conversationView!=='undefined')conversationView?.reset();if(!state.current&&document.body.classList.contains('in-session')){document.body.classList.remove('in-session');showView('view-home')};restoreCachedSessionList()})
      }
      if (typeof document !== 'undefined') {
        document.getElementById('modal-workspace')?.classList.add('hidden')
        if (document.getElementById('modal-workspace')?.dataset?.returnTo) closeWorkspaceModal()
        document.querySelector?.('dialog.phone-picker[open]')?.close()
        for (const id of ['modal-question', 'modal-new-session', 'modal-rename', 'modal-archive', 'modal-goal']) document.getElementById(id)?.classList.add('hidden')
        if (typeof renderPending === 'function') renderPending()
        if (typeof renderModelSettings === 'function') renderModelSettings()
        const generation = connectionGeneration
        queueMicrotask(() => {
          if (generation === connectionGeneration && document.getElementById('view-plugins')?.classList.contains('hidden') === false) openPluginPage()
        })
      }
    },
  })
}
function captureConnection() {
  const generation = connectionGeneration, server = state.server, token = state.token
  return { server, token, generation, valid: () => generation === connectionGeneration && server === state.server && token === state.token }
}


const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function uuid() { return crypto.randomUUID ? crypto.randomUUID() : 'r' + Math.random().toString(36).slice(2) + Date.now().toString(36) }

function toast(text, kind = '') {
  const el = $('toast')
  el.textContent = text
  el.className = 'toast ' + kind
  clearTimeout(toast._t)
  toast._t = setTimeout(() => el.classList.add('hidden'), 3200)
}

/* ---------------- 手机端下拉选择 ---------------- */
// Use the browser's skinnable picker when available. Older WebViews hand an
// unstyled select to Android, so intercept activation there, including controls
// created later by extensions. The original select owns value, focus and events.
let customSelectCurrent = null

function enhanceCustomSelect(select) {
  if (!select?.options) return
  for (const option of select.options) {
    const raw = option.textContent
    const name = option.dataset.workspaceName
    const split = name ? name.length : raw.indexOf(' — ')
    if (split < 1 || raw.slice(split, split + 3) !== ' — ') continue
    option.dataset.path = raw.slice(split + 3)
    option.setAttribute('aria-label', raw)
    option.textContent = raw.slice(0, split)
  }
}

function positionSelectMenu() {
  if (!customSelectCurrent) return
  const { select, menu } = customSelectCurrent
  const r = select.getBoundingClientRect()
  const viewport = window.visualViewport
  const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0
  const right = x + (viewport?.width || innerWidth) - 10
  const bottom = y + (viewport?.height || innerHeight) - 10
  if (!r.width || !r.height || r.bottom <= y || r.top >= bottom || select.matches(':disabled')) {
    closeCustomSelect({ restoreFocus: false })
    return
  }
  const width = Math.min(right - x - 10, Math.max(r.width, 194))
  const left = r.left + width > right ? r.right - width : r.left
  menu.style.width = width + 'px'
  menu.style.left = Math.max(x + 10, Math.min(left, right - width)) + 'px'
  const below = bottom - r.bottom - 5, above = r.top - y - 15
  const up = below < Math.min(menu.scrollHeight + 2, 352) && above > below
  menu.style.maxHeight = Math.min(352, Math.max(60, up ? above : below)) + 'px'
  menu.style.top = Math.max(y + 10, Math.min(bottom - menu.offsetHeight, up ? r.top - 5 - menu.offsetHeight : r.bottom + 5)) + 'px'
  menu.style.transformOrigin = up ? 'bottom' : 'top'
}

function closeCustomSelect({ restoreFocus = true } = {}) {
  if (!customSelectCurrent) return
  const {select, menu, observer} = customSelectCurrent
  customSelectCurrent = null
  observer.disconnect()
  window.removeEventListener('resize', positionSelectMenu)
  window.visualViewport?.removeEventListener('resize', positionSelectMenu)
  window.visualViewport?.removeEventListener('scroll', positionSelectMenu)
  select.removeAttribute('aria-expanded')
  select.removeAttribute('aria-controls')
  if (menu.open) menu.close()
  menu.replaceChildren()
  if (restoreFocus && select.isConnected) select.focus({ preventScroll: true })
}

function openCustomSelect(select) {
  if (select.matches(':disabled') || !select.options.length || customSelectCurrent?.select === select) return
  closeCustomSelect({ restoreFocus: false })
  const menu = $('custom-select-menu')
  const label = select.getAttribute('aria-label') || select.labels?.[0]?.firstChild?.textContent?.trim() || t('select.choose')
  menu.setAttribute('aria-label', label)
  let selectedButton
  for (const option of select.options) {
    if (option.hidden || option.closest('optgroup[hidden]')) continue
    const item = document.createElement('button')
    item.type = 'button'
    item.setAttribute('role', 'option')
    item.setAttribute('aria-selected', String(option.selected))
    item.disabled = option.matches(':disabled')
    item.textContent = option.label
    if (option.dataset.path) item.dataset.path = option.dataset.path
    item.addEventListener('click', () => {
      if (!select.isConnected || option.closest('select') !== select || option.matches(':disabled') || select.matches(':disabled')) return
      const changed = select.selectedIndex !== option.index
      select.selectedIndex = option.index
      closeCustomSelect()
      if (!changed) return
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    menu.append(item)
    if (option.selected && !item.disabled) selectedButton = item
  }
  if (!menu.childElementCount) return
  const observer = new MutationObserver(records => {
    if (!select.isConnected || !select.getClientRects().length || records.some(r => select.contains(r.target))) {
      closeCustomSelect({ restoreFocus: false })
    }
  })
  customSelectCurrent = {select, menu, observer}
  select.setAttribute('aria-expanded', 'true')
  select.setAttribute('aria-controls', menu.id)
  menu.showModal()
  positionSelectMenu()
  if (!menu.open) return
  const target = selectedButton || menu.querySelector('button:enabled')
  target?.focus({ preventScroll: true })
  if (target) menu.scrollTop = target.offsetTop - (menu.clientHeight - target.offsetHeight) / 2
  observer.observe(select, {subtree:true, childList:true, attributes:true, characterData:true})
  observer.observe(document.body, {subtree:true, childList:true})
  window.addEventListener('resize', positionSelectMenu)
  window.visualViewport?.addEventListener('resize', positionSelectMenu)
  window.visualViewport?.addEventListener('scroll', positionSelectMenu)
}

function initCustomSelects() {
  if (window.CSS?.supports('appearance', 'base-select') && CSS.supports('selector(select::picker(select))')) {
    document.documentElement.classList.add('native-select-picker')
    return
  }
  const menu = $('custom-select-menu')
  const single = el => el?.tagName === 'SELECT' && !el.multiple && el.size <= 1
  document.addEventListener('mousedown', event => {
    if (single(event.target) && event.button === 0) event.preventDefault()
  }, true)
  document.addEventListener('click', event => {
    if (!single(event.target)) return
    event.preventDefault()
    openCustomSelect(event.target)
  }, true)
  menu.addEventListener('click', event => {
    if (event.target === menu) closeCustomSelect()
  })
  menu.addEventListener('cancel', event => { event.preventDefault(); closeCustomSelect() })
  menu.addEventListener('close', () => { if (!menu.open) closeCustomSelect({ restoreFocus: false }) })
  document.addEventListener('keydown', event => {
    if (!customSelectCurrent) {
      if (single(event.target) && [' ', 'Enter', 'F4', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault()
        openCustomSelect(event.target)
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeCustomSelect()
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      const items = [...menu.querySelectorAll('button:enabled')]
      const index = items.indexOf(document.activeElement)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1)
      items[Math.max(0, Math.min(items.length - 1, next))]?.focus()
    }
  }, true)
}

/* ---------------- 反馈 ---------------- */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true } catch {}
  try {
    const ta = document.createElement('textarea')
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
    document.body.appendChild(ta); ta.focus(); ta.select()
    const ok = document.execCommand('copy')
    ta.remove(); return ok
  } catch { return false }
}
function doctorEnvironment() {
  let report = {}
  try { report = globalThis.DshDiagnostics?.report?.() || {} } catch {}
  const health = activeGatewayHealth()
  return {
    surface: CAP?.isNativePlatform?.() ? 'Android app' : 'Mobile web',
    appVersion: state.localVersion || report.client?.version || '',
    gatewayVersion: health?.version || '',
    gatewayOk: health?.ok === true,
    gatewayReachable: health?.upstreamReachable,
    dshVersion: state.hostInfo?.version || '',
    host: currentServerEntry()?.note || state.server || location.origin,
    mux: state.streamsOk?.mux ? 'connected' : state.streamMode || 'unknown',
    hostEvents: state.streamsOk?.host ? 'connected' : state.streamMode || 'unknown',
  }
}
function openDoctor() {
  if (!window.DshDoctor) {
    toast(t('feedback.submitFailed', { msg: 'doctor unavailable' }), 'err')
    return
  }
  const connection=captureConnection(), accessToken=state.token
  window.DshDoctor.open({
    connection,
    loadTarget:()=>window.DshDoctorEntry.loadTarget({url:apiUrl,headers:{authorization:'Bearer '+accessToken},connection}),
    surface: 'mobile',
    rpc: (method, payload) => rpc(method, payload),
    openSession: async id => { await openSession(id); return connection.valid() && state.current===id && !$('view-session').classList.contains('hidden') },
    workspaceId: () => workspaceForSession(state.byId.get(state.current))?.workspaceId || workspaceById(state.workspaceFilter)?.workspaceId || '',
    cwd: () => sessionCwd(state.byId.get(state.current)) || '',
    environment: doctorEnvironment,
    diagnostics: () => globalThis.DshDiagnostics?.report?.(),
    exportDiagnostics: () => globalThis.DshDiagnostics?.download?.(),
    copy: copyText,
    toast,
  })
}
function openFeedbackModal(options = {}) {
  if (!options.preserveDraft && !state.feedbackConnectionRejected) {
    state.feedbackType = 'bug'
    document.querySelectorAll('#fb-chips .fb-chip').forEach(b => b.classList.toggle('current', b.dataset.fbType === 'bug'))
    $('fb-msg').value = ''
    $('fb-contact').value = ''
    $('fb-include-diagnostics').checked = false
    $('fb-include-crashes').checked = false
    $('fb-crash-details').open = false
  }
  updateFeedbackLength()
  void loadCrashPreview()
  $('modal-feedback').classList.remove('hidden')
  setTimeout(() => $('fb-msg').focus(), 50)
}
function closeFeedbackModal() { $('modal-feedback').classList.add('hidden') }
function openFeedbackSuccess() {
  $('modal-feedback-success').classList.remove('hidden')
  setTimeout(() => $('feedback-success-confirm').focus(), 50)
}
function closeFeedbackSuccess() {
  $('modal-feedback-success').classList.add('hidden')
  $('btn-feedback-open')?.focus()
}
async function loadCrashPreview() {
  const generation=loadCrashPreview.generation=(loadCrashPreview.generation||0)+1
  const connection=captureConnection(),preview=$('fb-crash-preview')
  preview.textContent=t('feedback.crashLoading')
  const selected=$('fb-include-diagnostics').checked,crashes=$('fb-include-crashes').checked
  if(!selected&&!crashes){preview.textContent=I18N.lang==='en'?'Select a log option above to preview the attachment.':'勾选上方日志选项后，可在这里预览拟上传的附件。';return}
  const read=async route=>{try{const response=await fetch(updateBase()+route,{headers:{authorization:'Bearer '+connection.token},signal:AbortSignal.timeout(5000),cache:'no-store'});if(!response.ok)throw Error();return await response.json()}catch{return {unavailable:true}}}
  const evidence={}
  if(selected){evidence.client=globalThis.DshDiagnostics?.report();evidence.gateway=await read('/diagnostics')}
  if(crashes){const data=await read('/crash-logs');evidence.crashes=data.upload||data}
  if(connection.valid()&&generation===loadCrashPreview.generation)preview.textContent=JSON.stringify(evidence,null,2)
}
function updateFeedbackLength() {
  const length = $('fb-msg').value.trim().length, over = length > 20000
  $('fb-length').textContent = I18N.lang === 'en' ? length + ' / 20000 characters' + (over ? ' — shorten before submitting; your text is preserved.' : '') : length + ' / 20000 字符' + (over ? '，请精简后提交；全文已保留。' : '')
  $('fb-msg').setAttribute('aria-invalid', String(over))
  $('fb-copy-draft').textContent = I18N.lang === 'en' ? 'Copy text' : '复制全文'
}
async function submitFeedback() {
  const type = state.feedbackType || 'bug'
  const message = $('fb-msg').value.trim()
  const contact = $('fb-contact').value.trim()
  const includeDiagnostics = $('fb-include-diagnostics').checked
  const includeCrashLogs = $('fb-include-crashes').checked
  const clientDiagnostics=includeDiagnostics?globalThis.DshDiagnostics?.report():null
  if (!message) { toast(t('feedback.empty'), 'err'); return }
  if (message.length > 20000) { toast(t('feedback.tooLong'), 'err'); return }
  const btn = $('fb-submit')
  btn.disabled = true
  const diagnostic=globalThis.DshDiagnostics?.start('feedback.submit')
  try {
    const base = updateBase()
    if (!base) throw new Error(t('feedback.networkError'))
    const res = await fetch(base + '/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token },
      body: JSON.stringify({ type, message, contact, appVersion: state.localVersion, includeDiagnostics, includeCrashLogs,...(clientDiagnostics?{clientDiagnostics}:{}) })
    })
    diagnostic?.end({phase:res.ok?'complete':'failed',httpStatus:res.status})
    let json = {}
    try { json = await res.json() } catch {}
    if (res.ok && json.ok) { closeFeedbackModal(); openFeedbackSuccess()
      state.feedbackConnectionRejected = false
      const status=$('feedback-diagnostics-status'),saved=json.diagnostics?.saved===true&&json.diagnostics.reportId===clientDiagnostics?.reportId
      status.textContent=clientDiagnostics?(saved?(I18N.lang==='en'?'Diagnostic report saved. ID: ':'诊断日志已保存，编号：')+clientDiagnostics.reportId:(I18N.lang==='en'?'Feedback received, but the server did not confirm the complete diagnostic report. Copy or export the local log to supplement it.':'反馈已收到，但服务器未确认完整诊断日志已保存。请复制或导出本地日志补充。')):''
      status.classList.toggle('hidden',!clientDiagnostics)
    }
    else if (res.status === 429) { toast(json.retryAfter ? t('feedback.rateLimitedAt', { n: json.retryAfter }) : t('feedback.rateLimited'), 'err') }
    else if (json.error === 'message too long' && Number.isSafeInteger(json.max)) { toast(I18N.lang === 'en' ? 'This gateway limits feedback to ' + json.max + ' characters. Your full text is preserved; update the host gateway.' : '当前网关正文上限为 ' + json.max + ' 字符，全文已保留；请更新主机网关。', 'err') }
    else if (json.error === 'collector-message-limit') { toast(I18N.lang === 'en' ? 'The collector still limits feedback to ' + json.max + ' characters. Your full text is preserved; copy it before updating the collector.' : '收集器仍只支持 ' + json.max + ' 字符，全文已保留；可先复制全文，待收集器升级后再提交。', 'err') }
    else if (json.error === 'collector-body-limit') { toast(I18N.lang === 'en' ? 'The collector rejected the request size. Your full text is preserved; copy it before updating the collector.' : '收集器请求体超限，全文已保留；请先复制，待收集器升级后再提交。', 'err') }
    else if (json.error === 'feedback_service_unavailable') { toast(I18N.lang === 'en' ? 'Delivery is unconfirmed; it may have been received. Your text is preserved. Check before resubmitting.' : '发送结果未确认，可能已收到。全文已保留，请先核对，勿重复提交。', 'err') }
    else if (json.error === 'feedback-content-unconfirmed') { toast(I18N.lang === 'en' ? 'The content receipt did not match. It may have been received; check before resubmitting. Your text is preserved.' : '正文保存回执不一致，可能已收到；请先核对，勿重复提交。全文已保留。', 'err') }
    else if (res.status === 401 || res.status === 426) {
      state.feedbackConnectionRejected = true
      toast(t('conn.feedbackBlocked'), 'err')
    }
    else { toast(t('feedback.submitFailed', { msg: json.error || res.status }), 'err') }
  } catch(error) {
    diagnostic?.fail(error)
    toast(I18N.lang === 'en' ? 'Delivery is unconfirmed; it may have been received. Your text is preserved. Check before resubmitting.' : '发送结果未确认，可能已收到。全文已保留，请先核对，勿重复提交。', 'err')
  } finally {
    btn.disabled = false
  }
}

function fmtTime(ts) {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60e3) return t('time.justNow')
  if (diff < 3600e3) return Math.floor(diff / 60e3) + t('time.minAgo')
  if (diff < 86400e3) return Math.floor(diff / 3600e3) + t('time.hourAgo')
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function fmtTokens(n) {
  if (n == null) return '—'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return String(n)
}

function fmtStatsDate(value, withYear = false) {
  const raw = String(value || '')
  const date = new Date(`${raw}T00:00:00`)
  if (!raw || Number.isNaN(date.getTime())) return raw
  try {
    const locale = I18N.lang === 'en' ? 'en-US' : 'zh-CN'
    return new Intl.DateTimeFormat(locale, withYear
      ? { year: 'numeric', month: 'short', day: 'numeric' }
      : { month: 'numeric', day: 'numeric' }).format(date)
  } catch { return raw.slice(5) }
}

function fmtSize(n) {
  if (n == null || Number.isNaN(Number(n))) return '—'
  const b = Number(n)
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB'
  if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(1) + ' MB'
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KB'
  return b + ' B'
}

function fmtFullTime(ts) {
  if (!ts) return '—'
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/* ---------------- API ---------------- */
function saveAutoPairedRelay(origin, connection) {
  if (globalThis.DSH_REMOTE_E2EE_DISABLED === true || !connection.valid()) return
  const token=connection.headers.authorization.slice(7)
  let entry = state.servers.find(s=>s.url===origin&&serverToken(s)===token&&s.group===state.activeGroup)
  const added = !entry
  if (!entry) {
    entry = {id:newServerId(),url:origin,note:I18N.lang==='en'?'Cloud relay':'公网中转',group:state.activeGroup,token}
    state.servers.push(entry)
  }
  // Only inherit the identity of the LAN route used to register this relay.
  const owner = state.servers.find(s => s.group === state.activeGroup && s.url === state.server && serverToken(s) === token)
  const inherited = owner?.pairing && owner !== entry &&
    (owner.pairing.id !== entry.pairing?.id || entry.pairing?.source !== 'relay')
  if (inherited) entry.pairing = { ...owner.pairing, source: 'relay' }
  // Legacy QR: host.describe and first address refresh can finish in either order.
  if (owner && owner !== entry && !owner.pairing && !entry.pairing) entry.relayOwner = owner.id
  // The pairing flow has already authenticated both addresses and checked the public certificate.
  let linked = false
  try {
    const pair = JSON.parse(window.NativeE2ee.info(origin))
    const lan = connection.url('/relay').slice(0, -'/relay'.length)
    if (pair.configured && pair.encrypted && !pair.error && /^[a-f0-9]{64}$/.test(pair.fingerprint)) {
      for (const address of state.servers) {
        if ([lan, origin].includes(address.url) && serverToken(address) === token &&
            (address.cacheRelayPin !== pair.fingerprint || address.cacheRelayOrigin !== origin)) {
          address.cacheRelayOrigin = origin
          address.cacheRelayPin = pair.fingerprint
          delete address.allowPlainRelay
          linked = true
        }
      }
    }
  } catch {}
  if (!added && !linked && !inherited) return
  saveServers();renderServers();syncBgConfig()
  if (linked) restoreCachedSessionList()
  if (added) toast(I18N.lang==='en'?'Public access verified. LAN remains connected.':'公网已验证，局域网连接保留。','ok')
}
let relaySetup = null
function relaySetupFor(connection) {
  if (relaySetup && relaySetup.token === connection.token && relaySetup.servers.includes(connection.server)) return relaySetup.id
  return ''
}
function offerLocalRelayPairing(connection=captureConnection(), force=false, activationId='') {
  if (globalThis.DSH_REMOTE_E2EE_DISABLED === true) return
  if (!connection.token || !connection.valid()) return
  const scan = state.scannedRelay
  const hint = scan?.token === connection.token && scan.servers.includes(connection.server) ? scan.origin : ''
  return window.DshRelayAutoPair?.offer({
    connection:()=>({valid:connection.valid,url:path=>connection.server+path,headers:{authorization:'Bearer '+connection.token},setupId:relaySetupFor(connection)}),
    relayHint: activationId || force ? '' : hint,
    hasRelay: origin => state.servers.some(s => s.group === state.activeGroup && s.url === origin && serverToken(s) === connection.token),
    onPaired:saveAutoPairedRelay,force,activationId,
    onStatus:(message,error)=>{if((force||hint)&&error&&connection.valid())toast(message,'err')},
  })
}
let relayActivationSync = null
function syncRelayActivation(activationId, force = false) {
  if (globalThis.DSH_REMOTE_E2EE_DISABLED === true) return
  if (!CAP?.isNativePlatform?.() || !/^[a-f0-9]{32}$/.test(activationId || '')) return
  if (relayActivationSync?.id === activationId && relayActivationSync.connection.valid()) return relayActivationSync.task
  const connection = captureConnection()
  const job = { id: activationId, connection }
  job.task = Promise.resolve(offerLocalRelayPairing(connection, force, activationId))
    .catch(() => ({ ok: false }))
    .then(result => {
      if (!result?.ok && relayActivationSync === job) relayActivationSync = null
      return result
    })
  relayActivationSync = job
  return job.task
}
function apiUrl(path) {
  return (state.server || '') + path
}

let wsTicketPromise = null
let wsTicketConnection = null
async function getWsTicket() {
  // Share only an in-flight request. A completed ticket may be exhausted or
  // belong to the gateway instance that just exited.
  if (wsTicketPromise && wsTicketConnection?.valid()) return wsTicketPromise
  const connection = captureConnection()
  const token = state.token
  const server = state.server
  const job = (async () => {
    if (activeGatewayCapability('wsTicket') === false) throw Object.assign(new Error('ws ticket unsupported'), { unsupported: true })
    const read = async signal => {
      const res = await fetch(apiUrl('/api/ws-ticket'), {
        method: 'POST',
        signal,
        headers: {
          authorization: 'Bearer ' + token,
          'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web',
          ...clientIdHeaders(),
        }
      })
      if (!res.ok) throw Object.assign(new Error('ws ticket HTTP ' + res.status), { status: res.status, unsupported: [404, 405, 501].includes(res.status) })
      return res.json()
    }
    const data = await (globalThis.DshNetwork?.readWithDeadline
      ? globalThis.DshNetwork.readWithDeadline(read,8000)
      : read(AbortSignal.timeout(8000)))
    if (wsTicketPromise !== job || !connection.valid()) throw new Error('stale ws ticket')
    if (!data?.ticket || !Number(data.expiresAt)) throw new Error('invalid ws ticket')
    state.wsTicket = { token, server, value: data.ticket, expiresAt: Number(data.expiresAt) }
    return data.ticket
  })()
  wsTicketPromise = job
  wsTicketConnection = connection
  try { return await job } finally { if (wsTicketPromise === job) { wsTicketPromise = null; wsTicketConnection = null } }
}

function updateBase() {
  const configured = String(state.server || '').replace(/\/+$/, '')
  if (configured) return configured
  if (!/^https?:$/.test(location.protocol)) return ''
  const origin = location.origin.replace(/\/+$/, '')
  return location.pathname === '/remote' || location.pathname.startsWith('/remote/')
    ? origin + '/remote'
    : origin
}

function adminApiUrl(path) {
  const base = String(state.server || '').replace(/\/+$/, '')
  if (base) return base + path
  // DSH 抽屉页面同源运行在 /remote/ 前缀下，管理接口也必须带此前缀；
  // 独立网关根页面则继续使用 /admin/api/*。
  return location.pathname.startsWith('/remote/') ? '/remote' + path : path
}

function fmtCost(n) {
  return '¥' + (Number(n) || 0).toFixed(2)
}

function bucketTokens(b) {
  return (b.input || 0) + (b.cacheRead || 0) + (b.cacheWrite || 0) + (b.output || 0)
}

function phoneModelLabel() {
  try { return String(window.NativeBackground?.getDeviceLabel?.() || '').trim().slice(0, 64) }
  catch { return '' }
}
async function rpc(method, payload = {}, timeoutMs = 45000, cancellation = null) {
  const diagnostic=globalThis.DshDiagnostics?.start('rpc',{method,sessionId:payload.sessionId,server:state.server})
  try {
  const opts = {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() },
    body: JSON.stringify({ type: 'client-request', rpcId: uuid(), method, payload,
      ...(method === 'host.describe' && CAP?.isNativePlatform?.() ? { deviceModel: phoneModelLabel() || undefined } : {}),
      ...(method === 'host.describe' && state.pairAck?.until > Date.now() && state.pairAck.token === state.token &&
        state.pairAck.servers.includes(state.server) ? { pairSession: state.pairAck.session } : {}) })
  }
  if (cancellation) opts.signal = cancellation
  else if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    opts.signal = AbortSignal.timeout(timeoutMs)
  }
  const operation = window.DshOperations?.supports(method) && (window.DshOperations.requiresReceipt?.(method) || activeGatewayCapability('operations') === true)
  const connection = operation ? captureConnection() : null
  const receipt = operation ? await window.DshOperations.execute({ method, payload, url: apiUrl, headers: opts.headers,
    scopeEnabled: activeGatewayCapability('receiptScope') === true, valid: () => connection.valid() }) : null
  const res = receipt ? { status: 200, ok: true, json: async () => receipt } : await fetch(apiUrl('/api/' + method), opts)
  diagnostic?.end({phase:'response',httpStatus:res.status})
  if (res.status === 401) throw new Error('AUTH')
  if (!res.ok) { const error = new Error('HTTP ' + res.status); error.status = res.status; throw error }
  const full = await res.json()
  if (!full?.result) throw new Error(t('err.badResponse'))
  if (!full.result.ok) {
    const err = full.result.error || {}
    const error = new Error(err.code === 'session/migration-required' ? t('session.migrationRequired') : err.message || t('err.dshError'))
    error.code = err.code
    error.rpcRejected = true
    throw error
  }
  diagnostic?.end({phase:'complete'})
  return full.result.value
  } catch(error) { diagnostic?.fail(error);throw error }
}

async function respond(rpcId, value) {
  const connection = captureConnection()
  const owner = typeof realtimeStreams !== 'undefined' && realtimeStreams?.ownerLink
  const opts = {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() },
    body: JSON.stringify({ type: 'client-response', rpcId, result: { ok: true, value } })
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    opts.signal = AbortSignal.timeout(15000)
  }
  const cursors = owner?.cursors || state.pollSeq
  const epoch = cursors?.muxEpoch
  const res = await fetch(apiUrl('/api/respond' + (epoch ? '?expectedEpoch=' + encodeURIComponent(epoch) : '')), opts)
  if (res.status === 401) throw new Error('AUTH')
  const receipt = await res.json()
  if (cursors?.muxEpoch !== epoch) throw new Error('upstream-changed')
  // Both explicit outcomes retire this request, including a decision made elsewhere.
  // An HTTP error or an incomplete receipt leaves the outcome unknown.
  if (!res.ok || typeof receipt?.accepted !== 'boolean') throw new Error(t('fs.networkError'))
  if (owner?.valid?.()) {
    if (value?.approvalId && owner.approvals.get(value.approvalId)?.rpcId === rpcId) owner.approvals.delete(value.approvalId)
    if (value?.answer) owner.questions.delete(rpcId)
    if (!owner.visible()) syncLinkPending(owner)
    // A → B → A can refocus the original link before this receipt arrives.
    // Reconcile from that link only, never the currently selected peer's IDs.
    else if (!connection.valid() && !owner.denied) showHostLink(owner)
  }
  if (connection.valid()) {
    if (value?.approvalId) clearPendingNotification({ type: 'approval/resolved', approvalId: value.approvalId })
    else if (value?.answer) clearPendingNotification({ type: 'question/resolved', questionRpcId: rpcId })
  }
  return receipt.accepted
}

function operationPendingHost(connection) {
  try {
    const url = new URL(connection?.server || '', location.href)
    return url.host || location.host
  } catch { return location.host }
}
// A durable write may have been applied even if the connection identity changed
// while its receipt was pending. Never drop that fact silently.
function notifyPendingOperation(error, connection) {
  if (connection?.valid()) toast(error.message, 'err')
  else toast(t('send.unconfirmedSwitched', { host: operationPendingHost(connection) }), 'err')
}
async function safeRpc(method, payload, errText, pending = null) {
  const connection = captureConnection()
  try {
    const value = await (pending || rpc(method, payload))
    if (!connection.valid()) return null
    if (method === 'session.list' && activeConnectionIssue()) getConnectionMonitor().observeAuth(connection)
    return value
  }
  catch (e) {
    if (e.operationPending) { notifyPendingOperation(e, connection); return null }
    if (!connection.valid()) return null
    if (e.message === 'AUTH') authFailure()
    else if (e.status === 426) authFailure(426)
    else if (e.message === 'PAIRED_ROUTE_UNVERIFIED' || e.message === 'RELAY_IDENTITY_CHANGED') {
      toast(globalThis.I18N?.lang==='en' ? 'Could not verify this computer. Check its connection in Devices.' : '未能核对电脑身份，请在「设备」中检查连接方式。','err')
    }
    else if (method !== 'session.list' || !(globalThis.DshDeviceHub?.pairing() || globalThis.DshDeviceHub?.planning?.())) toast(errText ? `${errText}：${e.message}` : e.message, 'err')
    return null
  }
}

let hostDescribePromise = null
let hostDescribeConnection = null
let hostDescribeRetryTimer = null
let hostDescribeFailures = 0
function hostDescriptionText(host) {
  const detail = t('settings.hostDesc', { version: host?.version || t('settings.unknown'), cwd: host?.cwd || t('settings.unknown'), n: Number.isSafeInteger(host?.attachedSessions) ? host.attachedSessions : t('settings.unknown') })
  const { links } = connectionSnapshot()
  const upstream = window.DshNetwork.linkLabel(links.dsh.state, I18N.lang === 'en')
  const details = [...['mux', 'host'].map(kind => kind + ' ' + window.DshNetwork.linkLabel(links[kind].state, I18N.lang === 'en'))]
  if (links.dsh.code) details.unshift(links.dsh.code)
  if (links.dsh.at) details.push(new Date(links.dsh.at).toLocaleTimeString())
  return [detail, upstream, ...details].join(' · ')
}

function scheduleHostDescribeRetry() {
  if (!state.token || hostDescribeRetryTimer) return
  const delays = [2000, 5000, 15000, 30000, 60000]
  const delay = delays[Math.min(Math.max(0, hostDescribeFailures - 1), delays.length - 1)]
  hostDescribeRetryTimer = setTimeout(() => {
    hostDescribeRetryTimer = null
    void refreshHostDescription()
  }, delay)
}

async function refreshHostDescription({ notify = false, afterPair = false } = {}) {
  if (!state.token) return null
  if (!afterPair && hostDescribePromise && hostDescribeConnection?.valid()) return hostDescribePromise
  const connection = captureConnection()
  hostDescribeConnection = connection
  const job = (async () => {
    try {
      if (notify) void refreshConnectionHealth()
      const host = await rpc('host.describe', {}, 5000)
      if (!connection.valid()) return null
      state.hostInfo = host
      hostDescribeFailures = 0
      if (hostDescribeRetryTimer) clearTimeout(hostDescribeRetryTimer)
      hostDescribeRetryTimer = null
      const desc = $('host-desc')
      if (desc && host) desc.textContent = hostDescriptionText(host)
      renderOverview()
      if (!globalThis.DshTablet?.embedded) void offerLocalRelayPairing(connection)
      return host
    } catch (error) {
      if (!connection.valid()) return null
      if (error.message === 'AUTH') authFailure()
      else {
        hostDescribeFailures++
        scheduleHostDescribeRetry()
        if (notify) toast(`${t('settings.probeFailed')}：${error.message}`, 'err')
      }
      return null
    } finally {
      if (hostDescribePromise === job) { hostDescribePromise = null; hostDescribeConnection = null }
    }
  })()
  hostDescribePromise = job
  return job
}

/* ---------------- 多服务器分组管理 + 自动选优 ---------------- */
function newServerId() {
  return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

function ensureGroup(name) {
  if (!name) name = '默认'
  if (!state.groups.includes(name)) state.groups.push(name)
  if (!(name in state.autoSelect)) state.autoSelect[name] = true
  if (!(name in state.groupActive)) state.groupActive[name] = ''
  return name
}

function groupServers(group) {
  return state.servers.filter(s => s.group === group)
}

// The address book can be inspected while another computer is streaming.
// Only a successful connection changes the persisted active group.
function inspectedGroup() {
  return state.groups?.includes(state.inspectedGroup) ? state.inspectedGroup : state.activeGroup
}

function inspectGroup(group, route) {
  if (!state.groups.includes(group)) return
  state.inspectedGroup = group
  state.inspectedRoute = route?.id
  state.addressCheck = null
  renderServers()
}

function activeServers() {
  return groupServers(state.activeGroup)
}

function normalizedServerToken(token) { return typeof token === 'string' ? token.trim() : '' }
function serverIdentity(url, token) {
  url = globalThis.DshSessionCache?.endpoint?.(url) ?? url
  return `${String(url || '').replace(/\/+$/, '')}\u0000${normalizedServerToken(token)}`
}
function serverKey(server) {
  return serverIdentity(server?.url ?? server, server?.token)
}
function serverToken(server) { return normalizedServerToken(server?.token) }
function groupToken(group = state.activeGroup) {
  const tokens = [...new Set(groupServers(group).map(serverToken).filter(Boolean))]
  return tokens.length === 1 ? tokens[0] : ''
}
function syncGroupToken(group, token) {
  const value = normalizedServerToken(token)
  if (!group || !value || groupServers(group).some(hasHostIdentity)) return 0
  let changed = 0
  for (const server of groupServers(group)) {
    if (serverToken(server) === value) continue
    server.token = value
    // A pairing/PIN link belongs to the old credential and must not survive a token change.
    delete server.cacheRelayPin
    delete server.cacheRelayOrigin
    delete server.pairing
    delete server.treeHost
    delete server.treeOwner
    delete server.connectedTreeHost
    delete server.computer
    delete server.computerAuto
    delete server.relayOwner
    delete server.allowPlainRelay
    changed++
  }
  return changed
}
function hasHostIdentity(s) {
  return !!(s.pairing || s.treeHost || s.treeOwner || s.connectedTreeHost || s.relayOwner ||
    (/^[a-f0-9]{64}$/.test(s.cacheRelayPin || '') && s.cacheRelayOrigin) || serverToken(s).startsWith('dt1_'))
}
function savedAddress(raw) {
  try {
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return ''
    return u.href.replace(/\/+$/, '')
  } catch { return '' }
}
// A manually supplied endpoint is not proof of identity. It must still answer
// the paired challenge before any bearer is sent, including in background use.
function pairAddress(source, raw) {
  if (!source?.pairing?.id || !pairedGuard || (source.treeHost && source.pairing.id !== source.treeHost)) return null
  const url = new URL(raw)
  if (url.origin !== raw) return null
  const relay = url.protocol === 'https:'
  if (relay && (source.cacheRelayPin || source.treeEncrypted) &&
      (!source.cacheRelayPin || source.cacheRelayOrigin !== raw)) return null
  if (!relay && !DshNetwork.privateIPv4(url.hostname)) return null
  const pairing = { ...source.pairing, source: relay ? 'relay' : 'manual',
    excluded: (source.pairing.excluded || []).filter(x => x !== url.hostname) }
  return { pairing, cacheRelayOrigin:source.cacheRelayOrigin, cacheRelayPin:source.cacheRelayPin,
    ...(source.treeHost && source.treeOwner ? {
      treeHost:source.treeHost,treeOwner:source.treeOwner,treeManual:true,treeEncrypted:!!source.treeEncrypted,
    } : {}),
    computer:source.computer, computerAuto:source.computerAuto }
}
function recordAddressChange(route, excluded, nextUrl) {
  globalThis.DshAccountTree?.setAddressExcluded?.(state, route, excluded)
  if (!route.pairing?.id || route.pairing.source === 'relay') return
  const host = new URL(route.url).hostname
  if (nextUrl && new URL(nextUrl).hostname === host) return
  for (const other of state.servers) {
    if (other.pairing?.id !== route.pairing.id || serverToken(other) !== serverToken(route)) continue
    const hosts = new Set(other.pairing.excluded)
    if (excluded) hosts.add(host)
    else hosts.delete(host)
    other.pairing.excluded = [...hosts]
  }
}
function currentServerEntry() {
  return state.servers.find(s => s.group === state.activeGroup && s.url === state.server && serverToken(s) === state.token)
    || state.servers.find(s => s.url === state.server && serverToken(s) === state.token)
    || state.servers.find(s => s.url === state.server)
    || null
}
function setCurrentAccessToken(value) {
  const token = normalizedServerToken(value)
  if (!token) return false
  const current = currentServerEntry()
  const group = state.activeGroup
  if (current && (current.group !== group || serverToken(current) !== state.token)) {
    toast(t('servers.stale'), 'err')
    return false
  }
  if (groupServers(group).some(hasHostIdentity)) {
    if (token !== serverToken(current)) {
      toast(t('servers.pairedToken'), 'err')
      return false
    }
  } else if (groupServers(group).some(s => serverToken(s) && serverToken(s) !== state.token)) {
    toast(t('servers.mixed'), 'err')
    return false
  } else syncGroupToken(group, token)
  state.token = token
  LS.set('token', token)
  saveServers()
  return true
}

/** 旧结构迁移: servers(string[]) + server/activeServer -> 新分组结构, 幂等(仅当 servers-v2 不存在时执行)。 */
function migrateServersV1() {
  if (LS.get('servers-v2', null) !== null) return
  let arr = null
  try { arr = JSON.parse(LS.get('servers', '')) } catch {}
  if (!Array.isArray(arr)) {
    const legacy = LS.get('server', '')
    arr = legacy ? [legacy] : []
  }
  const urls = arr.map(s => String(s || '').trim().replace(/\/+$/, ''))
    .filter(s => /^https?:\/\//i.test(s))
  state.servers = urls.map((url, i) => ({ id: 's' + (i + 1), url, note: '', group: '默认', token: normalizedServerToken(state.token) }))
  state.groups = ['默认']
  state.activeGroup = '默认'
  state.autoSelect = { '默认': true }
  state.groupActive = { '默认': '' }
  const active = LS.get('activeServer', '')
  if (active === 'origin') {
    state.server = ''
  } else {
    const hit = state.servers.find(s => s.url === active)
    state.server = hit ? hit.url : (state.servers[0]?.url || '')
    state.groupActive['默认'] = hit ? hit.id : (state.servers[0]?.id || '')
  }
  saveServers()
}

function loadServers() {
  let data = null
  try { data = JSON.parse(globalThis.DshSessionCache?.loadBook ? globalThis.DshSessionCache.loadBook(LS) : LS.get('servers-v2', '')) } catch {}
  if (!data || !Array.isArray(data.servers)) {
    migrateServersV1()
    return
  }
  const legacyToken = normalizedServerToken(state.token || LS.get('token', ''))
  state.servers = data.servers.filter(s => s && typeof s.url === 'string')
    .map(s => ({ id: s.id || newServerId(), url: s.url.replace(/\/+$/, ''), note: s.note || '', group: s.group || '默认', token: s.token == null ? legacyToken : normalizedServerToken(s.token),
      ...(typeof s.computer === 'string' ? { computer: s.computer.slice(0,64) } : {}),
      ...(typeof s.computerAuto === 'boolean' ? { computerAuto: s.computerAuto } : {}),
      ...(typeof s.treeOwner==='string'&&typeof s.treeHost==='string'?{treeOwner:s.treeOwner,treeHost:s.treeHost,
        treeManual:s.treeManual===true,treeEncrypted:s.treeEncrypted===true}:{}),
      ...(s.allowPlainRelay === true ? { allowPlainRelay: true } : {}),
      ...(typeof s.relayOwner === 'string' && s.relayOwner ? { relayOwner: s.relayOwner } : {}),
      ...(s.pairing && /^[a-f0-9]{32}$/.test(s.pairing.id) && Array.isArray(s.pairing.excluded) ? { pairing: s.pairing } : {}),
      ...(typeof s.cacheRelayOrigin === 'string' && /^[a-f0-9]{64}$/.test(s.cacheRelayPin || '') ? { cacheRelayOrigin: s.cacheRelayOrigin, cacheRelayPin: s.cacheRelayPin } : {}) }))
  state.excludedTreeRoutes = Array.isArray(data.excludedTreeRoutes) ? data.excludedTreeRoutes.filter(x=>typeof x==='string') : []
  state.removedLocalHosts = Array.isArray(data.removedLocalHosts) ? data.removedLocalHosts.filter(x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x)) : []
  state.treeRouteState = Array.isArray(data.treeRouteState) ? data.treeRouteState : []
  state.hostNumbers = globalThis.DshDeviceHub?.hostNumbers?.(state.servers, data.hostNumbers)
  state.hostAliases = globalThis.DshDeviceHub?.hostAliases?.(state.servers, data.hostAliases)
  state.primaryHostId = globalThis.DshDeviceHub?.primaryId?.(state.hostNumbers, data.primaryHostId)
  state.groups = Array.isArray(data.groups) && data.groups.length ? data.groups : ['默认']
  state.activeGroup = state.groups.includes(data.activeGroup) ? data.activeGroup : '默认'
  state.autoSelect = data.autoSelect || {}
  state.groupActive = data.groupActive || {}
  globalThis.DshSessionCache?.tidyRoutes?.(state)
  ensureGroup('默认')
  for (const s of state.servers) ensureGroup(s.group)
  if (!state.groups.includes(state.activeGroup)) state.activeGroup = '默认'
  // 恢复当前连接地址
  const manual = state.groupActive[state.activeGroup]
  const addresses = activeServers()
  const candidate = data.disconnected === true ? null : addresses.find(s => s.id === manual) ||
    (addresses.length === 1 ? addresses[0] : globalThis.DshSessionCache?.singleGrantRoute?.(addresses))
  const selected = globalThis.DshSessionCache?.restoreSelection
    ? DshSessionCache.restoreSelection(state,data,candidate) : candidate
  state.server = selected?.url || ''
  if (selected) {
    state.token = serverToken(selected)
    LS.set('token', state.token)
  } else if (state.servers.length || state.activeGroup !== '默认') {
    // An empty saved group has no credential for the browser origin.
    state.token = ''
  }
}

// A rejected write (including another window's edit) must leave the live
// streams, uploads, credentials and selection intact.
function saveServers(change = null, beforeApply) {
  const book = change ? {...state,...change} : state
  const hostNumbers = globalThis.DshDeviceHub?.hostNumbers?.(book.servers, book.hostNumbers)
  const hostAliases = globalThis.DshDeviceHub?.hostAliases?.(book.servers, book.hostAliases)
  const primaryHostId = globalThis.DshDeviceHub?.primaryId?.(hostNumbers, book.primaryHostId)
  const selection = globalThis.DshSessionCache?.connectionFields?.(book) ||
    {disconnected: !book.server && !book.token && !!book.servers.length}
  const raw = JSON.stringify({
    servers: book.servers, hostNumbers, hostAliases, primaryHostId, ...selection,
    removedLocalHosts: book.removedLocalHosts,
    excludedTreeRoutes: book.excludedTreeRoutes,
    treeRouteState: book.treeRouteState,
    groups: book.groups,
    activeGroup: book.activeGroup,
    autoSelect: book.autoSelect,
    groupActive: book.groupActive,
  })
  if (globalThis.DshSessionCache?.saveBook) {
    if (!globalThis.DshSessionCache.saveBook(LS,raw,()=>toast(I18N.lang==='en'?'Address book changed in another window. Reload before editing.':'其他窗口已更新地址簿，本次未保存。请刷新后再编辑。','err'))) return false
  } else if (LS.set('servers-v2',raw) === false) return false
  beforeApply?.()
  Object.assign(state, change, {hostNumbers,hostAliases,primaryHostId}, selection)
  if (typeof queueHostSync === 'function') queueHostSync()
  globalThis.DshTablet?.routesChanged?.()
  if (typeof syncSavedBackgroundRoutes === 'function') syncSavedBackgroundRoutes()
  // 旧 key 保留但不再写入(回滚兼容)
  return true
}

function serverCandidates(acrossGroups = false, name = state.activeGroup) {
  const group = name===state.activeGroup ? activeServers() : state.servers.filter(s=>s.group===name)
  const active = group.find(s => s.url === state.server && serverToken(s) === state.token)
  const pinned = group.find(s => s.id === state.groupActive[name])
  // A background speed check must never promote another computer because
  // its address happens to be pinned in the same group.
  if (acrossGroups && state.server && !active) return []
  const selected = active || pinned || group[0]
  // Only automatic Android reconnects can borrow another group's verified
  // routes. A manual choice, an unverified address or another key stays local.
  const shared = acrossGroups && CAP?.isNativePlatform?.() && selected?.pairing?.id && state.autoSelect[state.activeGroup] !== false
  const pool = shared ? state.servers.filter(s => state.autoSelect[s.group] !== false) : group
  const identity = s => s?.pairing?.id || s?.treeHost || s?.connectedTreeHost
  const list = pool.filter(s => {
    if (!selected || s === selected) return true
    if (serverToken(s) !== serverToken(selected)) return false
    if (identity(s) !== identity(selected)) return false
    return !CAP?.isNativePlatform?.() || !!s.pairing === !!selected.pairing
  }).map(s => ({ ...s, token: serverToken(s) }))
  // Only an unconfigured browser may fall back to its own gateway.
  if (!CAP?.isNativePlatform?.() && location.origin && !state.servers.length && !state.server && state.activeGroup === '默认') {
    list.push({ id: 'origin', url: location.origin, token: state.token, origin: true })
  }
  return list
}

async function pingServer(base, token, pairing, probe) {
  const u = String(base || '').replace(/\/+$/, '')
  const relay = pairing?.source === 'relay'
  const explain = code => {
    if (!probe) return
    const words = {
      credential:['缺少访问凭据，请检查此地址的配对。','No access credential. Check pairing for this address.'],
      denied:['此电脑拒绝了访问，请检查设备权限或配对。','Access refused. Check device access or pairing.'],
      identity:['无法核对电脑身份，请检查地址是否属于这台电脑。','Could not verify this computer. Check its address.'],
      gateway:['网关无响应，请检查连接地址和网络。','Gateway unavailable. Check its address and network.'],
      encrypted:['此地址需要有效的加密配对，请在同一局域网内核对公网配对。','This address requires encrypted pairing. Check public pairing on the same LAN.'],
      relay:['未能通过中转核对电脑身份，请检查公网地址和加密配对。','Could not verify the computer over relay. Check its public address and pairing.'],
      auth:['网关已响应，未能验证会话访问。','Gateway responded but session access could not be verified.'],
      host:['网关已连接，未能读取 DSH 状态。','Gateway reached. DSH status unavailable.'],
      dsh:['网关已连接，电脑上的 DSH 暂时没有响应。','Gateway reached. DSH is not responding.'],
      timeout:['连接检查超时，请重试或更换连接方式。','Connection check timed out. Retry or use another route.']
    }
    if (!probe.denied || code==='encrypted' || !probe.reason) probe.reason=words[code]?.[globalThis.I18N?.lang==='en'?1:0]
  }
  const onDenied = () => { if (probe) {probe.denied = true; explain('denied')} }
  if (pairing?.id && pairedGuard) {
    try { if ((await pairedGuard.check(u, token, onDenied))?.id !== pairing.id) {explain('identity');return Infinity} }
    catch (error) {
      if (error.message === 'RELAY_IDENTITY_CHANGED' || error.message === 'INVALID_RELAY_ROUTE') {onDenied();explain('encrypted')}
      else explain(relay?'relay':'identity')
      return Infinity
    }
  } else if (pairing?.id && pairing.source !== 'relay' && globalThis.crypto?.subtle) {
    const identity = await DshNetwork.pairingAddresses(u, token, pairing.id, undefined, onDenied)
    if (!identity || (pairing.source === 'auto' && identity.peer !== new URL(u).hostname)) return Infinity
  }
  return DshNetwork.probeGateway(u, {
    onDenied, relay, onFailure:explain,
    verifyHost: probe?.verifyHost === true,
    headers: token === undefined ? undefined : { authorization: token ? 'Bearer ' + token : '', 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() },
    onHealth: health => {
      state.gatewayHealth[u] = health
      if (probe) probe.unavailable = health.upstreamReachable === false
      if (!probe?.standby) renderOverview()
    },
  })
}

function activeGatewayCapability(name) {
  const capabilities = activeGatewayHealth({ allowStale: true })?.capabilities
  if (!capabilities || !Object.prototype.hasOwnProperty.call(capabilities, name)) return null
  return Number(capabilities[name]) > 0
}

function activeGatewayHealth({ allowStale = false } = {}) {
  const key = String(state.server || location.origin || '').replace(/\/+$/, '')
  return state.gatewayHealth[key] || null
}

function dshReachable() {
  return connectionSnapshot().links.dsh.state === 'ok'
}

async function selectFastestServer({ silent = false, reconnect = true, pairedUrls, targetGroup } = {}) {
  if (silent && !pairedUrls && !targetGroup && typeof pendingNavigationBusy !== 'undefined' && pendingNavigationBusy) return
  // A removed or retired selection remains disconnected even after the five-minute timer.
  if (silent && !targetGroup && !pairedUrls && !state.server && !state.token) return
  if (silent && globalThis.DshWebSession?.handle === state.token && state.token) return
  const request = selectFastestServer.request = (selectFastestServer.request || 0) + 1
  const connection = captureConnection(), previousGroup = state.activeGroup, group = targetGroup ?? previousGroup
  const policy = JSON.stringify([state.autoSelect, state.groupActive, state.servers])
  const valid = () => connection.valid() && request === selectFastestServer.request && state.activeGroup === previousGroup && policy === JSON.stringify([state.autoSelect, state.groupActive, state.servers])
  state.selectingServer = true
  try {
    if (!silent) toast(t('speed.testing'))
    // A new pairing must not switch to an unrelated saved host or the browser origin.
    const candidates = serverCandidates(silent && !pairedUrls,group).filter(server => !pairedUrls ||
      (pairedUrls.includes(server.url) && serverToken(server) === connection.token))
    let chosen = ''
    let chosenToken = state.token
    let best = null
    let ms = Infinity

    if (state.autoSelect[group] !== false) {
      const probe = async server => [server, await pingServer(server.url, server.token, server.pairing, targetGroup ? {verifyHost:true} : undefined)]
      let measured
      if ((silent || targetGroup) && !pairedUrls && candidates.length && candidates.every(s => s.pairing) && globalThis.DshNetwork?.firstPairedRoute) {
        // A working LAN route needs no metered relay traffic. Preserve a
        // healthy current direct route, but don't wait for a dead adapter.
        const direct = candidates.filter(s => s.pairing.source !== 'relay')
          .sort((a, b) => Number(b.url === connection.server) - Number(a.url === connection.server))
        measured = await DshNetwork.firstPairedRoute(direct.filter(s=>!s.pairing.historical || s.url===connection.server).map(probe))
        if (valid() && !measured.some(([, latency]) => Number.isFinite(latency))) {
          measured.push(...await DshNetwork.firstPairedRoute(direct.filter(s=>s.pairing.historical && s.url!==connection.server).map(probe)))
        }
        if (valid() && !measured.some(([, latency]) => Number.isFinite(latency))) {
          measured.push(...await DshNetwork.firstPairedRoute(candidates.filter(s => s.pairing.source === 'relay').map(probe)))
        }
      } else {
        const probes = candidates.map(probe)
        measured = (pairedUrls || targetGroup || silent) && probes.length > 1 && globalThis.DshNetwork?.firstPairedRoute
          ? await DshNetwork.firstPairedRoute(probes) : await Promise.all(probes)
      }
      if (!valid()) return null
      for (const [server, latency] of measured) state.serverLatency[serverKey(server)] = latency
      const reachable = measured.filter(([, latency]) => Number.isFinite(latency)).map(([server]) => server)
      // Respect the address explicitly placed first by the host during pairing.
      best = (pairedUrls && reachable.find(server => server.url === pairedUrls[0])) ||
        (silent && !pairedUrls && reachable.find(server => server.pairing && server.pairing.source !== 'relay' &&
          server.url === connection.server && serverToken(server) === connection.token)) ||
        (silent && !pairedUrls && reachable.find(server => server.pairing && server.pairing.source !== 'relay')) ||
        reachable.sort((a, b) => state.serverLatency[serverKey(a)] - state.serverLatency[serverKey(b)])[0] || null
      const sameOrigin = !CAP?.isNativePlatform?.() && best?.url === location.origin
      chosen = best ? (sameOrigin && best.origin ? '' : best.url) : (state.server || '')
      chosenToken = best ? serverToken(best) : state.token
      ms = best ? state.serverLatency[serverKey(best)] : Infinity
    } else {
      const manual = state.groupActive[group]
      const target = candidates.find(s => s.id === manual) || candidates[0]
      if (!target) { renderServers(); return null }
      chosen = target.origin ? '' : target.url
      chosenToken = serverToken(target)
      if (chosen && (!silent||target.treeHost)) {
        const key = serverKey(target)
        const latency = targetGroup ? await pingServer(chosen,chosenToken,target.pairing,{verifyHost:true})
          : await pingServer(chosen, chosenToken, target.pairing)
        if(!targetGroup&&target.treeHost&&!Number.isFinite(latency))return null
        if (!valid()) return null
        state.serverLatency[key] = latency
        ms = latency
        if (Number.isFinite(latency)) best = target
      }
    }

    if (!valid()) return null
    if (targetGroup) {
      if (!Number.isFinite(ms)) { toast(t('speed.allDown'),'err'); return null }
      state.activeGroup = group
      if (chosen===state.server && chosenToken===state.token) saveServers()
    }
    renderServers()
    if (chosen !== state.server || chosenToken !== state.token) {
      state.hostInfo = null
      hostDescribeFailures = 0
      if (hostDescribeRetryTimer) clearTimeout(hostDescribeRetryTimer)
      hostDescribeRetryTimer = null
      const sameHost = !!best?.pairing && chosenToken === connection.token && !!pairedGuard &&
        state.servers.some(s => s.group === group && s.url === connection.server &&
          serverToken(s) === chosenToken && s.pairing?.id === best.pairing.id)
      const restoreUpload = resetFsForServer(best)
      if (sameHost) {
        switchingPairedRoute = true
        try { state.server = chosen } finally { switchingPairedRoute = false }
      } else state.server = chosen
      state.token = chosenToken
      // A new object keeps old XHR callbacks inert. Resume only on an
      // explicit click, after probing the same session on the proven route.
      restoreUpload?.()
      LS.set('token', state.token)
      if (state.autoSelect[state.activeGroup] !== false && best) {
        const srv = state.servers.find(s => s.id === best.id)
        if (srv) {
          if (srv.group && srv.pairing?.id) state.activeGroup = srv.group
          state.groupActive[state.activeGroup] = srv.id
        }
      }
      saveServers()
      syncBgConfig()
      renderServers()
      if (best?.pairing) schedulePairedRefresh(true)
      if (!silent) {
        if (chosen) toast(t('speed.switched', { url: chosen, ms: Number.isFinite(ms) ? ms : 0 }), 'ok')
        else toast(t('speed.switchedOrigin'), 'ok')
      }
      if (reconnect && state.token) {
        openStreams(); refreshAll()
        // A failed first address may never establish both event channels.
        if (best?.pairing) void refreshHostDescription()
        if (sameHost && state.current) recoverSessionHistory()
      }
    } else if (!silent) {
      if (best) toast(t('speed.alreadyBest', { url: chosen || t('speed.origin'), ms: state.serverLatency[serverKey(best)] }), 'ok')
      else if (chosen) toast(t('speed.manualUsing', { url: chosen, ms: Number.isFinite(ms) ? ms : '—' }), 'ok')
      else toast(t('speed.allDown'), 'err')
    }
    if (typeof schedulePairedRefresh === 'function' && valid() && !best) schedulePairedRefresh()
    await maybeWarnVersionMismatch()
    return chosen
  } finally {
    if (request === selectFastestServer.request) state.selectingServer = false
  }
}

function serverTitle(s) {
  return s.note || displayServerUrl(s.url)
}

// Do not persist trust across app launches. A successful address response must
// match the current connection before the relay workflow can rely on its ID.
let verifiedPairing = null
let pairingRefresh = null, pairingTimer = null, lastPairingRefresh = 0
function verifiedPairingId() {
  return verifiedPairing?.connection.valid() && verifiedPairing.group === state.activeGroup &&
    currentServerEntry()?.pairing?.id === verifiedPairing.id ? verifiedPairing.id : ''
}
function refreshableEntry() {
  const entry = currentServerEntry()
  if (!entry || entry.group !== state.activeGroup || serverToken(entry) !== state.token) return null
  if (entry.pairing) return entry
  // Older QRs and LAN pairing have no host ID. Bootstrap only from an
  // existing direct connection after the new gateway advertises support.
  if (state.autoSelect[entry.group] === false || !state.gatewayHealth?.[entry.url]?.capabilities?.pairingAddresses) return null
  try {
    const url = new URL(entry.url)
    if (url.protocol === 'http:' && url.origin === entry.url && DshNetwork.privateIPv4(url.hostname)) return entry
  } catch {}
  return null
}
function schedulePairedRefresh(force = false) {
  if (globalThis.DshTablet?.embedded) return
  if (document.hidden || !state.token || navigator.onLine === false || !refreshableEntry()) return
  if (force) {
    pairingRefresh?.abort()
    lastPairingRefresh = 0
    verifiedPairing = null
  }
  if (!force && (pairingRefresh || pairingTimer || Date.now() - lastPairingRefresh < 60000)) return
  clearTimeout(pairingTimer)
  pairingTimer = setTimeout(() => {
    pairingTimer = null
    if (!document.hidden && navigator.onLine !== false) void refreshPairedAddresses()
  }, 320)
}
async function refreshPairedAddresses(retry = false) {
  const connection = captureConnection(), group = state.activeGroup
  const entry = refreshableEntry()
  if (!entry) return
  const pairing = entry.pairing || { id: '', source: 'saved', excluded: [] }
  const members = pairing.id ? groupServers(group).filter(s =>
    s.pairing?.id === pairing.id && serverToken(s) === connection.token) : [entry]
  const snapshot = JSON.stringify(members)
  const task = new AbortController()
  pairingRefresh?.abort()
  pairingRefresh = task
  lastPairingRefresh = Date.now()
  const timeout = setTimeout(() => task.abort(), 10000)
  try {
    const book = await DshNetwork.refreshPairedHost({ ...pairing, hostId: pairing.id, current: entry.url,
      token: connection.token, routes: members.map(s => s.url), signal: task.signal,
      rediscover: !!pairing.id && state.autoSelect[group] !== false && !!CAP?.isNativePlatform?.() })
    if (task.signal.aborted || !connection.valid() || group !== state.activeGroup || document.hidden ||
        entry !== refreshableEntry() || !members.every(s => state.servers.includes(s)) || snapshot !== JSON.stringify(members)) return
    if (!book) {
      // Android can announce a new route before DHCP and DNS are ready. Retry
      // once after the native broadcast cooldown, then use the normal cadence.
      if (!retry && pairing.id && CAP?.isNativePlatform?.() && state.autoSelect[group] !== false && !pairingTimer) {
        pairingTimer = setTimeout(() => {
          pairingTimer = null
          if (!document.hidden && navigator.onLine !== false && connection.valid() && group === state.activeGroup &&
              entry === refreshableEntry() && state.autoSelect[group] !== false) {
            if (!state.selectingServer) void selectFastestServer({ silent: true })
            void refreshPairedAddresses(true)
          }
        }, 5000)
      }
      return
    }
    if (pairing.id && book.id !== pairing.id) return
    if (!pairing.id && (!book.currentVerified || book.peer !== new URL(entry.url).hostname ||
        groupServers(group).some(s => s.pairing && s.pairing.id !== book.id))) return
    if (book.currentVerified) verifiedPairing = { id: book.id, connection, group }
    const next = { id: book.id, port: book.port, localName: book.localName, excluded: pairing.excluded }
    const added = []
    for (const url of book.found) {
      const saved = groupServers(group).find(s => savedAddress(s.url) === url && serverToken(s) === connection.token)
      if (saved) {
        // found contains individually verified endpoints. Never infer identity from an advertised IP.
        if (!saved.pairing && !saved.treeHost && !saved.connectedTreeHost) {
          saved.pairing = { ...next, source: 'saved' }
          added.push(saved)
        }
        continue
      }
      // A refresh must not recreate a manually moved address or claim a
      // shared origin belonging to another credential, even in another group.
      if (state.servers.some(s => savedAddress(s.url) === url)) continue
      const route = { id: newServerId(), url, note: '', group, token: connection.token, pairing: { ...next, source: 'auto' } }
      if (entry.treeOwner && entry.treeHost === book.id) {
        Object.assign(route,{treeOwner:entry.treeOwner,treeHost:book.id,treeEncrypted:!!entry.treeEncrypted})
      }
      const linked = members.find(s => s.cacheRelayPin && s.cacheRelayOrigin)
      if (linked) { route.cacheRelayPin = linked.cacheRelayPin; route.cacheRelayOrigin = linked.cacheRelayOrigin }
      state.servers.push(route)
      added.push(route)
    }
    for (const member of members) {
      const source = member.pairing?.source || pairing.source
      // An old QR can contain manually advertised IPs as well as adapters.
      // Missing from a fresh signed list means lower priority, never removal.
      const url = new URL(member.url)
      const eligible = source === 'qr' && !member.treeManual && !member.note &&
        url.protocol === 'http:' && Number(url.port || 80) === book.port &&
        (DshNetwork.privateIPv4?.(url.hostname) || /^198\.1[89]\./.test(url.hostname))
      const historical = eligible && member !== entry && (book.currentVerified && book.ips.length
        ? !book.ips.includes(url.hostname) : member.pairing?.historical)
      member.pairing = { ...next, source, ...(historical ? { historical:true } : {}) }
    }
    if (!pairing.id && book.currentVerified) {
      for (const relay of groupServers(group)) {
        if (relay.relayOwner !== entry.id || relay.pairing || serverToken(relay) !== connection.token) continue
        relay.pairing = { ...next, source: 'relay' }
        delete relay.relayOwner
      }
    }
    // Retire only addresses learned by refresh. Manual, relay, scanned and
    // currently selected entries stay available, even on a transient outage.
    if (book.ips.length && book.currentVerified) {
      state.servers = state.servers.filter(s => s === entry || !members.includes(s) || s.pairing.source !== 'auto' || s.note || s.treeManual ||
        s.id === state.groupActive[group] || book.ips.includes(new URL(s.url).hostname))
    }
    if (added.length || snapshot !== JSON.stringify(members.filter(s => state.servers.includes(s)))) {
      saveServers()
      renderServers()
      if (!pairing.id) syncBgConfig()
    }
    if (book.currentVerified) globalThis.DshDeviceHub?.verified?.(verifiedPairingId())
    if (state.autoSelect[group] !== false && (added.length || !book.currentVerified || entry.pairing.source === 'relay' && book.ips.length)) {
      void selectFastestServer({ silent: true })
    }
  } catch (error) {
    if (!task.signal.aborted) console.warn('Address refresh failed', error?.name)
  } finally {
    clearTimeout(timeout)
    if (task === pairingRefresh) pairingRefresh = null
  }
}

function groupSummary(group, servers) {
  const older = servers.filter(historicalRoute).length
  const count = servers.length - older
  const current = (!state.servers || state.activeGroup === group) &&
    servers.some(s => s.url === state.server && serverToken(s) === state.token)
  return [
    current && t('groups.connected'),
    count === 1 ? t('groups.oneAddress') : t('groups.serverCount', { count }),
    older > 0 && t('groups.historical', { count:older }),
    t(state.autoSelect[group] === false ? 'groups.manual' : 'groups.auto'),
  ].filter(Boolean).join(' · ')
}

function historicalRoute(s) {
  return s.pairing?.historical && s.pairing.source === 'qr' && !s.note && !s.treeManual &&
    state.autoSelect[s.group] !== false && state.groupActive?.[s.group] !== s.id &&
    !(s.url === state.server && serverToken(s) === state.token) && !Number.isFinite(state.serverLatency?.[serverKey(s)])
}

function filterHostGroups() {
  const input = $('host-filter')
  const enabled = state.groups.length >= 4
  $('host-search').classList.toggle('hidden', !enabled)
  const group = state.groups.includes(state.inspectedGroup) ? state.inspectedGroup : state.activeGroup
  if (!enabled || input.dataset.group !== group) input.value = ''
  input.dataset.group = group
  const query = input.value.trim().toLowerCase()
  let matches = 0
  $('server-list').querySelectorAll('[data-group]').forEach(card => {
    const match = [card.dataset.group,card.dataset.computers].some(value=>value?.toLowerCase().includes(query))
    card.classList.toggle('hidden', !match)
    if (match) matches++
  })
  $('host-results').textContent = matches ? '' : t('groups.none')
}

function renderGroupSelect() {
  const label = $('group-select-label')
  const menu = $('group-select-menu')
  if (!label || !menu) return
  const group = inspectedGroup()
  label.textContent = group
  if (group === state.activeGroup) $('group-select-btn')?.setAttribute('aria-label', t('groups.currentLabel', { group: state.activeGroup }))
  else $('group-select-btn')?.setAttribute('aria-label', t('groups.viewing', { group }))
  menu.innerHTML = state.groups.map(g =>
    `<button type="button" class="group-option ${g === group ? 'current' : ''}" data-group-option="${esc(g)}">${esc(g)}${g === group ? ' ✓' : ''}<small>${groupSummary(g, groupServers(g))}</small></button>`).join('')
  menu.querySelectorAll('[data-group-option]').forEach(b =>
    b.addEventListener('click', () => {
      closeGroupMenu()
      $('group-select-btn').focus()
      inspectGroup(b.dataset.groupOption)
      revealAddressGroup()
    }))
}

function toggleGroupMenu() {
  const menu = $('group-select-menu')
  if (!menu) return
  const closed = menu.classList.toggle('hidden')
  $('group-select-btn').setAttribute('aria-expanded', String(!closed))
  if (!closed) menu.querySelector('.current')?.focus()
}

function closeGroupMenu() {
  const menu = $('group-select-menu')
  if (menu) menu.classList.add('hidden')
  $('group-select-btn')?.setAttribute('aria-expanded', 'false')
}

let groupDrawerReturnFocus = null
let groupDrawerRoute = null
let drawerSettingsReturn = null

function groupDrawerOpen() {
  return $('group-drawer')?.classList.contains('hidden') === false
}

async function updateGroupDrawerRoute() {
  const status = $('group-drawer-connection')
  if (!status || !groupDrawerOpen()) return
  if (groupDrawerRoute?.connection.valid()) {
    status.textContent = t('groups.drawerRoute.' + groupDrawerRoute.category)
    return
  }
  const connection = captureConnection()
  const base = updateBase()
  const route = { connection, category: connection.token && base ? 'checking' : 'disconnected' }
  groupDrawerRoute = route
  status.textContent = t('groups.drawerRoute.' + route.category)
  if (route.category === 'disconnected') return

  try {
    const response = await fetch(adminApiUrl('/admin/api/relay'), {
      headers: { authorization: 'Bearer ' + connection.token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    const data = response.ok ? await response.json() : null
    route.category = window.DshRelaySettings?.connectionCategory?.(data, base) || 'unknown'
  } catch {
    route.category = 'unknown'
  }
  if (groupDrawerRoute === route && connection.valid()) {
    status.textContent = t('groups.drawerRoute.' + route.category)
  }
}

function personalHostScope(host,token) {
  return 'sessionsCacheV2:recent:' + cacheKeyFor('personal',[host,token])
}
function personalComputers() {
  return globalThis.DshDeviceHub?.hosts(state,personalHostScope) || []
}

function renderGroupDrawer() {
  const trigger = $('group-drawer-trigger')
  const brandGroup = $('brand-group-name')
  const list = $('group-drawer-list')
  const hosts = personalComputers()
  const name = hosts.find(h => h.active)?.name || t(state.token ? 'groups.drawerLegacy' : 'groups.drawerNoComputer')
  if (brandGroup) brandGroup.textContent = name
  if ($('drawer-computer')) $('drawer-computer').textContent = name
  if ($('more-computer')) $('more-computer').textContent = hosts.length ? name : ''
  const route = $('conn-badge')?.querySelector('.phone-route')
  if (route) route.textContent = name + ' · ' + route.dataset.transport
  if ($('new-session-host')) $('new-session-host').textContent = name
  if (trigger) trigger.setAttribute('aria-label', t('groups.drawerOpenFor', { group: name }))
  if (!list || $('group-drawer-groups-panel').hidden || !groupDrawerOpen()) return
  void updateGroupDrawerRoute()
  list.innerHTML = hosts.map(host => {
    const selected = host.active
    return `<button type="button" class="group-drawer-option ${selected ? 'current' : ''}" data-quick-host="${esc(host.key)}" ${selected ? 'aria-current="true"' : ''}>
      <span class="group-drawer-option-mark" aria-hidden="true"></span>
      <span class="group-drawer-option-copy"><span class="group-drawer-option-name">${esc(host.name)}</span><span class="group-drawer-option-meta">${esc(DshDeviceHub.routeSummary(host,state))}</span></span>
      <span class="group-drawer-option-check" aria-hidden="true">${selected ? '✓' : ''}</span>
    </button>`
  }).join('')
}

function revealAddressGroup() {
  const box = $('server-list')
  const group = Array.from(box.querySelectorAll('[data-group]')).find(el => el.dataset.group === inspectedGroup())
  if (!group) return
  const route = Array.from(group.querySelectorAll('[data-use-server]')).find(el => el.dataset.useServer === state.inspectedRoute)
  const target = route?.querySelector('.server-note') || group.querySelector('[data-group-name]')
  target?.focus({ preventScroll: true })
  ;(route || group).scrollIntoView({ block: route ? 'center' : 'start' })
}
function openAdvancedConnections(host, route) {
  // Always look the host up again. A scan or sync may have replaced the old routes.
  const target = host && personalComputers().find(h => h.id === host.id)
  if (host && !target) return toast(t('servers.stale'), 'err')
  const entry = route ? target?.routes.find(s => s.id === route.id && s.url === route.url && serverToken(s) === serverToken(route)) :
    target?.entries.find(s => s.id === state.groupActive[s.group]) || target?.entries[0]
  if (host && !entry) return toast(t('servers.stale'), 'err')
  if ($('host-filter')) $('host-filter').value = ''
  inspectGroup(entry?.group || state.activeGroup, route ? entry : undefined)
  showView('view-settings')
  showSettingsPage('servers')
  globalThis.DshDeviceHub?.advancedPage?.('servers')
  const addresses = $('workflow-settings-servers-local')
  if (addresses) addresses.open = true
  requestAnimationFrame(revealAddressGroup)
}

function renderGroupDrawerSessions() {
  const list = $('group-drawer-sessions')
  if (!list || $('group-drawer-recent').hidden || !groupDrawerOpen()) return
  const archived = new Set(state.wbArchived || [])
  const sessions = state.sessions.filter(session => isVisibleSession(session) && !archived.has(session.sessionId))
    .sort((a, b) => sessionSortTime(b) - sessionSortTime(a)).slice(0, 5)
  $('group-drawer-recent-empty').hidden = sessions.length > 0
  const folder = $('drawer-workspace-files')
  if (folder) {
    const { path } = groupDrawerFilesLocation()
    folder.querySelector('span').textContent = path?.split(/[\\/]/).filter(Boolean).pop() || t('fs.workspace')
    folder.title = path || ''
  }
  const rows = sessions.map(session => {
    const id = session.sessionId
    const title = esc(sessionLabelOf(session))
    const current = id === state.current && !$('view-session').classList.contains('hidden')
    return `<button type="button" class="group-drawer-session${current ? ' current' : ''}" data-drawer-session="${esc(id)}"${current ? ' aria-current="true"' : ''}>
      <span class="group-drawer-session-title" title="${title}">${title}</span>
      <time class="portrait-only">${esc(phoneDate(sessionSortTime(session)))}</time>
      <span class="group-drawer-session-meta">${esc(sessionWorkspaceName(session))}${session.running ? `<span class="portrait-only">${esc(t('sessions.running'))}</span>` : ''}</span>
    </button>`
  }).join('')
  if (list.innerHTML === rows) return
  const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.drawerSession : null
  list.innerHTML = rows
  if (focusedId) {
    const focus = [...list.children].find(row => row.dataset.drawerSession === focusedId) || $('group-drawer-panel-title')
    focus.focus({ preventScroll: true })
  }
}

const GROUP_DRAWER_SHORTCUT_PREFS = 'groupDrawerHiddenShortcutsV1'

function readGroupDrawerHiddenShortcuts() {
  const stored = cacheRead(GROUP_DRAWER_SHORTCUT_PREFS)
  return new Set(Array.isArray(stored) ? stored.filter(key => typeof key === 'string') : [])
}

function applyGroupDrawerShortcuts(hidden) {
  for (const shortcut of $('group-drawer').querySelectorAll('[data-drawer-shortcut]')) {
    shortcut.hidden = hidden.has(shortcut.dataset.drawerShortcut)
  }
}

function saveGroupDrawerShortcuts(hidden) {
  if (!LS.set(GROUP_DRAWER_SHORTCUT_PREFS, JSON.stringify([...hidden]))) {
    toast(t('groups.drawerSaveFailed'), 'err')
    return false
  }
  applyGroupDrawerShortcuts(hidden)
  return true
}

function renderGroupDrawerEditor() {
  const options = $('group-drawer-shortcut-options')
  const rows = [...$('group-drawer').querySelectorAll('[data-drawer-shortcut]')].map(shortcut => {
    const row = document.createElement('label')
    const name = document.createElement('span')
    const checkbox = document.createElement('input')
    row.className = 'group-drawer-toggle'
    name.textContent = t(shortcut.dataset.i18nAria)
    checkbox.type = 'checkbox'
    checkbox.checked = !shortcut.hidden
    checkbox.dataset.drawerShortcutSetting = shortcut.dataset.drawerShortcut
    row.append(shortcut.querySelector('svg').cloneNode(true), name, checkbox)
    return row
  })
  options.replaceChildren(...rows)
}

const GROUP_DRAWER_PREVIEW_LIMIT = 6
let groupDrawerPreviewRead = null
let groupDrawerDirectory = null

function isGroupDrawerPanel(name) {
  return groupDrawerOpen() && $('group-drawer').dataset.panel === name
}

async function renderGroupDrawerNewSession() {
  const connection = captureConnection()
  const preview = new AbortController()
  groupDrawerPreviewRead = preview
  const current = () => isGroupDrawerPanel('new') && connection.valid() && groupDrawerPreviewRead === preview
  const form = $('group-drawer-new-form')
  const status = $('group-drawer-new-status')
  $('drawer-new-workspace').hidden = true
  form.hidden = true
  status.hidden = false
  $('group-drawer-new-connect').hidden = !!connection.token
  status.textContent = t(connection.token ? 'session.loading' : 'groups.drawerConnectFirst')
  if (!connection.token) return
  form.append($('new-session-card'))
  try {
    if (!await prepareNewSessionForm('', current)) return
    status.hidden = true
    form.hidden = false
    $('drawer-new-workspace').hidden = false
  } catch {
    if (current()) status.textContent = t('groups.drawerPreviewFailed')
  }
}

function groupDrawerPreviewRow(title, meta, icon = '') {
  return `<div class="group-drawer-preview-row">${icon}<div class="group-drawer-option-copy">
    <span class="group-drawer-option-name" title="${esc(title)}">${esc(title)}</span>
    <span class="group-drawer-option-meta">${esc(meta)}</span>
  </div></div>`
}

async function readGroupDrawerPreview(name, url, headers, render) {
  const status = $('group-drawer-' + name + '-status')
  const list = $('group-drawer-' + name + '-list')
  const connection = captureConnection()
  list.replaceChildren()
  status.textContent = t(connection.token ? 'session.loading' : 'groups.drawerConnectFirst')
  if (!connection.token) return
  const controller = new AbortController()
  groupDrawerPreviewRead = controller
  const current = () => groupDrawerPreviewRead === controller && !controller.signal.aborted && connection.valid() && isGroupDrawerPanel(name)
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
    if (!response.ok) throw Error('preview request failed')
    const data = await response.json()
    if (current()) render(data, list, status, current)
  } catch {
    if (current()) status.textContent = t('groups.drawerPreviewFailed')
  }
}

function groupDrawerFilesLocation() {
  const session = document.body.classList.contains('in-session') ? state.byId.get(state.current) : null
  const workspace = session ? workspaceForSession(session)
    : $('view-home').classList.contains('hidden') ? null : workspaceById(state.workspaceFilter)
  const root = workspace?.path || sessionCwd(session)
  const folder = state.fs.loaded ? state.fs.path : ''
  if (root && !fsPathInside(folder, root)) return { path: root, workspaceId: workspace?.workspaceId || '' }
  return { path: folder || workspaceById(state.fs.workspaceId)?.path || '', workspaceId: state.fs.workspaceId }
}

function renderGroupDrawerFiles(uploadedName = '') {
  const path = $('group-drawer-files-path')
  const upload = $('group-drawer-files-upload')
  groupDrawerDirectory = null
  upload.disabled = true
  path.hidden = true
  const target = groupDrawerFilesLocation()
  return readGroupDrawerPreview('files', fsApiUrl('/list', { path: target.path }), fsHeaders(), (data, list, status, current) => {
    if (!Array.isArray(data.entries) || typeof data.path !== 'string' || !data.path.trim()) throw Error('invalid file list')
    path.textContent = data.path
    path.hidden = false
    path.scrollLeft = path.scrollWidth
    // The preview can be open before the full file page has ever loaded.
    const valid = () => {
      if (!current()) return false
      const location = groupDrawerFilesLocation()
      return location.path === target.path && location.workspaceId === target.workspaceId
    }
    groupDrawerDirectory = { path: data.path, workspaceId: target.workspaceId, valid }
    upload.disabled = !!state.fs.upload
    status.textContent = t(data.entries.length ? 'groups.drawerFileCount' : 'fs.emptyDir', { n: data.entries.length })
    const entries = data.entries.slice(0, GROUP_DRAWER_PREVIEW_LIMIT)
    if (uploadedName && !entries.some(entry => entry.name === uploadedName)) {
      const added = data.entries.find(entry => entry.name === uploadedName)
      if (added) entries[entries.length - 1] = added
    }
    list.innerHTML = entries.map(entry => {
      const isDir = entry.type === 'dir'
      return groupDrawerPreviewRow(entry.name, isDir ? t('fs.dir') : fmtSize(entry.size), fsIconSvg(isDir))
    }).join('')
    if (!document.body.classList.contains('phone-portrait') && !document.body.classList.contains('pad')) return
    const connection = captureConnection()
    for (const [index, item] of Array.from(list.children).entries()) {
      const entry = entries[index]
      if (entry.type !== 'file' || !data.path || !fsCanPreview(entry.name, entry.size)) continue
      const preview = document.createElement('button')
      preview.type = 'button'
      preview.className = item.className
      preview.append(...item.childNodes)
      preview.addEventListener('click', () => {
        if (!connection.valid()) return
        const trigger = groupDrawerReturnFocus
        closeGroupDrawer({ restoreFocus:false })
        void openFsPreview(fsJoin(data.path,entry.name),entry.name)
        state.fs.previewReturn = { trigger, valid:connection.valid, generation:fsPreviewGeneration }
      })
      item.replaceWith(preview)
    }
  })
}

function renderGroupDrawerPlugins() {
  const config = optionalPluginConfig()
  void readGroupDrawerPreview('plugins', config.url('/remote/api/plugins/state'), config.headers, (data, list, status) => {
    if (data.ok !== true || !Array.isArray(data.items)) throw Error('invalid plugin state')
    const plugins = data.items.filter(item => item?.name).sort((a, b) => Number(!!b.enabled) - Number(!!a.enabled))
    status.textContent = t(plugins.length ? 'groups.drawerPluginCount' : 'groups.drawerNoPlugins', { n: plugins.length })
    list.innerHTML = plugins.slice(0, GROUP_DRAWER_PREVIEW_LIMIT).map(item => {
      const stateLabel = t(item.enabled ? 'groups.drawerPluginEnabled' : 'groups.drawerPluginDisabled')
      const meta = item.version ? item.version + ' · ' + stateLabel : stateLabel
      return groupDrawerPreviewRow(item.displayName || item.name, meta)
    }).join('')
  })
}

function renderGroupDrawerOperations() {
  if (!isGroupDrawerPanel('operations')) return
  const pending = [
    ...state.approvals.map(item => ({ sessionId: item.sessionId, title: t('pending.approvalTitle', { tool: item.toolName || t('tool.default') }) })),
    ...state.questions.map(item => ({ sessionId: item.sessionId, title: item.questions?.[0]?.question || t('notify.questionTitle') })),
  ]
  const receipts = window.DshOperations?.pending().length || 0
  $('group-drawer-pending-summary').textContent = t(pending.length ? 'pending.count' : 'pending.empty', { n: pending.length })
  $('group-drawer-receipts-summary').textContent = t(receipts ? 'groups.drawerReceipts' : 'groups.drawerNoReceipts', { n: receipts })
  $('group-drawer-pending-list').innerHTML = pending.slice(0, GROUP_DRAWER_PREVIEW_LIMIT)
    .map(item => groupDrawerPreviewRow(item.title, titleOf(state.byId.get(item.sessionId)))).join('')
}

function renderGroupDrawerSettings() {
  const rows = [...$('settings-home').querySelectorAll('[data-settings-group], #btn-host-schedule')].filter(row => !row.hidden)
  $('group-drawer-settings-list').innerHTML = rows.map(row => {
    const target = row.dataset.settingsGroup
    const title = row.querySelector('.setting-name')?.textContent || row.textContent.trim()
    const description = row.querySelector('.setting-desc')?.textContent || ''
    return `<button type="button" class="group-drawer-preview-row" ${target ? `data-drawer-setting="${esc(target)}"` : 'data-drawer-view="view-schedule"'}>
      <span class="group-drawer-option-copy"><span class="group-drawer-option-name">${esc(title)}</span>
      ${description ? `<span class="group-drawer-option-meta">${esc(description)}</span>` : ''}</span>
      <span aria-hidden="true">›</span></button>`
  }).join('')
}

function renderGroupDrawerVersion() {
  const version = getConnectionMonitor().current().health?.version || activeGatewayHealth()?.version
  $('group-drawer-gateway-version').textContent = version ? 'v' + version : '—'
}

function setGroupDrawerPanel(name, moveFocus = true) {
  const drawer = $('group-drawer')
  const previous = drawer.dataset.panel || ''
  if (previous !== name) {
    groupDrawerPreviewRead?.abort()
    groupDrawerPreviewRead = null
    if (['new', 'search'].includes(previous) && customSelectCurrent?.select.closest('[data-drawer-panel]')?.dataset.drawerPanel === previous) {
      closeCustomSelect({ restoreFocus: false })
    }
    if (previous === 'new') $('modal-new-session').append($('new-session-card'))
    if (previous === 'files') {
      groupDrawerDirectory = null
      $('fs-pull').before($('fs-progress'))
    }
  }
  let active
  let previousTrigger
  for (const button of drawer.querySelectorAll('[data-drawer-open-panel]')) {
    const key = button.dataset.drawerOpenPanel
    button.setAttribute('aria-expanded', String(key === name))
    if (key === name) active = button
    if (key === previous) previousTrigger = button
  }
  drawer.dataset.panel = active ? name : ''
  $('group-drawer-panel').hidden = !active
  for (const section of drawer.querySelectorAll('[data-drawer-panel]')) {
    section.hidden = section.dataset.drawerPanel !== drawer.dataset.panel
  }
  if (!active) {
    if (moveFocus) previousTrigger?.focus({ preventScroll: true })
    return
  }
  const title = $('group-drawer-panel-title')
  title.textContent = t(name === 'new' ? 'newSession.title' : active.dataset.i18nAria)
  drawer.querySelector('.group-drawer-body').scrollTop = 0
  if (name === 'recent') renderGroupDrawerSessions()
  if (name === 'groups') renderGroupDrawer()
  if (name === 'edit') renderGroupDrawerEditor()
  if (name === 'search') refreshDrawerSearch()
  if (name === 'new') void renderGroupDrawerNewSession()
  if (name === 'files') {
    $('group-drawer-files-list').before($('fs-progress'))
    void renderGroupDrawerFiles()
  }
  if (name === 'operations') renderGroupDrawerOperations()
  if (name === 'plugins') renderGroupDrawerPlugins()
  if (name === 'settings') renderGroupDrawerSettings()
  if (name === 'version') renderGroupDrawerVersion()
  if (moveFocus) title.focus({ preventScroll: true })
}

function backGroupDrawer() {
  if ($('group-drawer').dataset.fullSearch) closeGroupDrawer()
  else if ($('group-drawer').dataset.panel) setGroupDrawerPanel('')
  else closeGroupDrawer()
}

function openGroupDrawer(source, panel) {
  const drawer = $('group-drawer')
  const backdrop = $('group-drawer-backdrop')
  const trigger = $('group-drawer-trigger')
  if (!drawer || !backdrop || !trigger) return
  groupDrawerReturnFocus = source || (document.activeElement === $('btn-session-more') ? document.activeElement : trigger)
  drawer.classList.remove('hidden')
  backdrop.classList.remove('hidden')
  document.body.classList.add('group-drawer-open')
  trigger.setAttribute('aria-expanded', 'true')
  $('session-drawer-trigger')?.setAttribute('aria-expanded', 'true')
  $('pad-shortcuts')?.setAttribute('aria-expanded', 'true')
  const hidden = readGroupDrawerHiddenShortcuts()
  applyGroupDrawerShortcuts(hidden)
  // Never override an explicit destination or re-enable a hidden shortcut.
  const recent = (document.body.classList.contains('phone-portrait') || document.body.classList.contains('pad')) && !hidden.has('recent')
  if (source && source === $('btn-search-sessions')) drawer.dataset.fullSearch = 'true'
  setGroupDrawerPanel(panel ?? (recent ? 'recent' : ''), false)
  drawer.querySelector('.group-drawer-icons').scrollTop = 0
  requestAnimationFrame(() => {
    if (groupDrawerOpen() && !drawer.contains(document.activeElement)) {
      $(drawer.dataset.panel ? 'group-drawer-panel-title' : 'group-drawer-close')?.focus({ preventScroll: true })
    }
  })
}

function closeGroupDrawer({ restoreFocus = true } = {}) {
  const drawer = $('group-drawer')
  const backdrop = $('group-drawer-backdrop')
  const trigger = $('group-drawer-trigger')
  if (!drawer || !backdrop || drawer.classList.contains('hidden')) return
  setGroupDrawerPanel('', false)
  delete drawer.dataset.fullSearch
  drawer.classList.add('hidden')
  backdrop.classList.add('hidden')
  document.body.classList.remove('group-drawer-open')
  trigger?.setAttribute('aria-expanded', 'false')
  $('session-drawer-trigger')?.setAttribute('aria-expanded', 'false')
  $('pad-shortcuts')?.setAttribute('aria-expanded', 'false')
  if (restoreFocus) (groupDrawerReturnFocus || trigger)?.focus({ preventScroll: true })
  groupDrawerReturnFocus = null
  groupDrawerRoute = null
}

function keepGroupDrawerFocus(event) {
  if (!groupDrawerOpen() || customSelectCurrent) return
  if (document.querySelector('dialog[open]')) return
  if ($('modal-workspace').dataset.returnTo && !$('modal-workspace').classList.contains('hidden')) {
    if (event.key === 'Escape') { event.preventDefault(); closeWorkspaceModal() }
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    backGroupDrawer()
    return
  }
  if (event.key !== 'Tab') return
  const drawer = $('group-drawer')
  const targets = [...drawer.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
    .filter(element => element.getClientRects().length)
  if (!targets.length) return
  const first = targets[0]
  const last = targets[targets.length - 1]
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
}

// Probe the entries themselves. Group diagnostics must not borrow the selected
// connection or send its credential to an unrelated saved address.
async function checkAddresses(group, target) {
  const routes = target ? [target] : groupServers(group)
  if (!routes.length || routes.some(s => s.group !== group || !state.servers.includes(s))) return
  inspectGroup(group, target)
  const connection = captureConnection()
  const check = { group, routes }
  const page = globalThis.document?.getElementById('settings-page-servers')
  const settings = globalThis.document?.getElementById('view-settings')
  const visible = () => !page?.classList.contains('hidden') && !settings?.classList.contains('hidden')
  const inSettings = visible()
  const policy = () => JSON.stringify([state.autoSelect[group], state.groupActive[group],
    routes.map(s => [s.group, s.url, serverToken(s), s.pairing, s.treeOwner, s.treeHost, s.cacheRelayOrigin, s.cacheRelayPin, s.allowPlainRelay])])
  const initial = policy()
  state.addressCheck = check
  if (target) {
    // A pending automatic selection must not overtake the user's explicit choice.
    selectFastestServer.request = (selectFastestServer.request || 0) + 1
    state.selectingServer = false
    selectPersonalHost.request = (selectPersonalHost.request || 0) + 1
  }
  const pick = selectPersonalHost.request
  renderServers()
  const results = await Promise.all(routes.map(async s => {
    const probe = { verifyHost: true }
    if (!serverToken(s)) return { s, ms: Infinity, issue: t('servers.tokenMissing') }
    let ms
    try { ms = await pingServer(s.url, serverToken(s), s.pairing, probe) } catch {}
    if (Number.isFinite(ms) && !probe.unavailable && !probe.denied) return { s, ms }
    const issue = probe.reason || t(probe.denied ? 'servers.verifyFailed' : probe.unavailable ? 'servers.dshOffline' : 'servers.routeOffline')
    return { s, ms: Infinity, issue }
  }))
  if (state.addressCheck !== check) return
  state.addressCheck = null
  if ((inSettings && !visible()) || initial !== policy() || !routes.every(s => state.servers.includes(s)) ||
      target && (!connection.valid() || pick !== selectPersonalHost.request)) {
    renderServers()
    return
  }
  state.addressIssues ??= new WeakMap()
  for (const {s,ms,issue} of results) {
    state.serverLatency[serverKey(s)] = ms
    if (issue) state.addressIssues.set(s, issue)
    else state.addressIssues.delete(s)
  }
  if (!target) {
    const count = results.filter(r => Number.isFinite(r.ms)).length
    renderServers()
    toast(t('groups.tested', { group, count, total: results.length }), count ? 'ok' : 'err')
    return
  }
  if (results[0].issue) {
    renderServers()
    toast(results[0].issue, 'err')
    return
  }
  if (!activateVerifiedRoute(target)) return
  void refreshAll()
  toast(t('servers.manualSelected', { url: serverTitle(target) }), 'ok')
}

function renderServers() {
  const box = $('server-list')
  if (!box) return
  const duplicates = new Map(), ips = new Map(), endpoints = new Map()
  for (const s of state.servers) {
    try {
      const url = new URL(s.url)
      if (!/^[0-9.]+$/.test(url.hostname)) continue
      const same = endpoints.get(url.href), other = ips.get(url.hostname)
      if (same || other) {
        const en = globalThis.I18N?.lang === 'en'
        const hint = same ? (en ? 'Same address · separate entries' : '相同地址 · 已分别保留')
          : (en ? 'Same IP · different endpoints' : '相同 IP · 服务地址不同')
        duplicates.set(s, hint)
        if (same || !duplicates.has(other)) duplicates.set(same || other, hint)
      }
      ips.set(url.hostname, s)
      endpoints.set(url.href, s)
    } catch {}
  }
  renderGroupSelect()
  renderGroupDrawer()
  const hosts = typeof personalComputers==='function' ? personalComputers() : []
  globalThis.DshDeviceHub?.drawNames?.(hosts)
  const inspected = inspectedGroup()
  $('host-add-target').textContent = t('groups.target', { group: inspected })
  const draft = $('host-new-token')
  const needToken = !groupServers(inspected).some(serverToken) &&
    (state.servers.length > 0 || !!state.server || inspected !== '默认')
  if (draft.dataset.group && draft.dataset.group !== inspected) {
    draft.value = ''
    $('server-input').value = ''
  }
  draft.dataset.group = inspected
  draft.classList.toggle('hidden', !needToken)
  if (!needToken) draft.value = ''
  const openHistory = new Set(Array.from(box.querySelectorAll('details[data-old-addresses][open]'),el=>el.dataset.oldAddresses))
  const groupsHtml = state.groups.map(g => {
    const list = groupServers(g)
    const older = list.filter(historicalRoute)
    const visible = older.length ? list.filter(s=>!older.includes(s)) : list
    const auto = state.autoSelect[g] !== false
    const tokens = new Set(list.map(serverToken).filter(Boolean))
    const mixedToken = tokens.size > 1 || new Set(list.map(s => s.pairing?.id || s.treeHost || s.connectedTreeHost).filter(Boolean)).size > 1
    const legacyRepair = mixedToken && g === state.activeGroup && !list.some(hasHostIdentity) &&
      list.some(s => s.url === state.server && serverToken(s) === state.token)
    const expanded = g === inspected
    const names = hosts.filter(h=>h.routes.some(s=>s.group===g)).map(h=>h.name)
    const addressRow = s => {
      const ms = state.serverLatency[serverKey(s)]
      const active = g === state.activeGroup && s.url === state.server && serverToken(s) === state.token
      const checking = state.addressCheck?.routes.includes(s)
      const issue = !checking && ((ms === Infinity && state.addressIssues?.get(s)) || duplicates.get(s))
      // 只显示一条最有用的状态，避免地址被状态文案挤成竖排。
      let badge = `<span class="server-badge">${t('servers.untested')}</span>`
      if (!s.token) badge = `<span class="server-badge bad">${t('servers.tokenMissing')}</span>`
      else if (checking) badge = `<span class="server-badge">${t('servers.checking')}</span>`
      else if (Number.isFinite(ms)) badge = `<span class="server-badge ${active ? 'good' : ''}">${ms}ms${active ? t('servers.current') : ''}</span>`
      else if (ms !== undefined) badge = '<span class="server-badge bad">' + t('servers.unreachable') + '</span>'
      else if (active) badge = `<span class="server-badge good">${t('servers.currentOnly')}</span>`
      return `<div class="server-row ${active ? 'active' : ''}" data-use-server="${esc(s.id)}" data-inspected="${!!s.id && state.inspectedRoute === s.id}">
        <span class="server-main"><span class="server-note" title="${esc(serverTitle(s))}" role="button" tabindex="0" aria-label="${esc(t('servers.connectTo',{url:displayServerUrl(s.url)}))}">${esc(serverTitle(s))}</span>${s.note ? `<span class="server-url">${esc(displayServerUrl(s.url))}</span>` : ''}</span>${badge}
        <button class="server-edit" data-edit-server="${esc(s.id)}" title="${t('servers.edit')}" aria-label="${t('servers.edit')}">✎</button>
        <button class="server-del" data-del-server="${esc(s.id)}" aria-label="${t('servers.delete')}">✕</button>
        ${issue ? `<small class="server-issue" role="status">${esc(issue)}</small>` : ''}
      </div>`
    }
    const computers = names.join('、')
    return `<div class="srv-group" data-group="${esc(g)}" data-computers="${esc(computers)}">
      <div class="srv-group-head">
        <button class="srv-group-name" data-group-name="${esc(g)}" aria-current="${g === state.activeGroup}" aria-expanded="${expanded}"><span class="srv-group-label">${expanded ? '▾' : '▸'} ${esc(g)}</span>${computers && computers !== g ? `<span class="srv-computers">${esc(computers)}</span>` : ''}<span class="srv-group-count">${groupSummary(g, list)}</span></button>
        <button class="srv-group-speed mini-btn" data-speed-group="${esc(g)}" ${list.length ? '' : 'disabled'} aria-label="${esc(g)} · ${t('groups.speedTest')}" title="${t('groups.speedTest')}">⚡</button>
        <label class="switch small" title="${t('groups.autoSelect')}">
          <input type="checkbox" aria-label="${esc(g)} · ${t('groups.autoSelect')}" data-auto-group="${esc(g)}" ${auto ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
        ${g !== '默认' ? `<button class="srv-group-del" data-del-group="${esc(g)}" aria-label="${esc(g)} · ${t('groups.delete')}" title="${t('groups.delete')}">✕</button>` : ''}
      </div>
      <div class="srv-group-body ${expanded ? '' : 'hidden'}">
        ${list.length ? `<p class="srv-group-hint">${t('groups.routeHint')}</p>` : ''}
        ${mixedToken ? `<p class="srv-group-warning">${t('servers.mixed')}</p>` : ''}
        ${list.length ? visible.map(addressRow).join('') : '<div class="server-empty">' + t('groups.noServer') + '</div>'}
        ${older.length ? `<details class="srv-history" data-old-addresses="${esc(g)}" ${openHistory.has(g)||older.some(s=>s.id===state.inspectedRoute) ? 'open' : ''}>
          <summary>${t('groups.historical',{count:older.length})}</summary>
          <p class="srv-group-hint">${t('groups.historyHint')}</p>
          ${older.map(addressRow).join('')}
        </details>` : ''}
        <div class="srv-group-actions">
          <button class="mini-btn" data-add-address="${esc(g)}">${t('groups.addAddress')}</button>
          ${g !== '默认' ? `<button class="mini-btn" data-rename-group="${esc(g)}">${t('groups.rename')}</button>` : ''}
          ${legacyRepair ? `<button class="srv-group-sync mini-btn" data-sync-group="${esc(g)}">${t('groups.syncToken')}</button>` : ''}
        </div>
      </div>
    </div>`
  }).join('')

  const focused = document.activeElement
  const restore = box.contains(focused) && focused.dataset
  const focusedAddress = focused?.closest('[data-use-server]')?.dataset.useServer
  box.innerHTML = groupsHtml
  filterHostGroups()
  if (focusedAddress) {
    const row = Array.from(box.querySelectorAll('[data-use-server]')).find(el => el.dataset.useServer === focusedAddress)
    row?.querySelector('.server-note')?.focus()
  } else if (restore) {
    for (const key of ['groupName', 'autoGroup', 'speedGroup']) {
      if (restore[key]) Array.from(box.querySelectorAll('button,input')).find(el => el.dataset[key] === restore[key])?.focus()
    }
  }
  box.querySelectorAll('.server-note').forEach(main => main.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    main.click()
  }))
  box.querySelectorAll('[data-group-name]').forEach(b => {
    b.title = t('groups.switchHint')
    b.addEventListener('click', () => inspectGroup(b.dataset.groupName))
  })
  box.querySelectorAll('[data-add-address]').forEach(b => b.addEventListener('click', () => {
    inspectGroup(b.dataset.addAddress)
    const pair = $('workflow-settings-servers-pair')
    if (pair) pair.open = true
    $('server-input').focus()
    $('server-input').scrollIntoView({ block: 'center' })
  }))
  box.querySelectorAll('[data-rename-group]').forEach(b => b.addEventListener('click', () => renameGroup(b.dataset.renameGroup)))
  box.querySelectorAll('[data-speed-group]').forEach(b => b.addEventListener('click', () => checkAddresses(b.dataset.speedGroup)))
  box.querySelectorAll('[data-sync-group]').forEach(b => b.addEventListener('click', () => {
    const group = b.dataset.syncGroup
    if (group !== state.activeGroup || groupServers(group).some(hasHostIdentity) ||
        !groupServers(group).some(s => s.url === state.server && serverToken(s) === state.token)) return
    const token = normalizedServerToken(state.token)
    if (!token) return toast(I18N.lang === 'en' ? 'No current token to sync.' : '当前没有可用的令牌。', 'err')
    const count = groupServers(group).length
    const message = I18N.lang === 'en'
      ? `Use the current connection token for all ${count} addresses in group "${group}"?`
      : `用当前连接令牌统一组「${group}」的 ${count} 个地址？`
    if (!window.confirm(message)) return
    const changed = syncGroupToken(group, token)
    saveServers(); renderServers()
    toast(I18N.lang === 'en' ? `Token synced for ${changed} address(es).` : `已同步 ${changed} 个地址的令牌。`, 'ok')
    syncBgConfig()
  }))
  box.querySelectorAll('[data-auto-group]').forEach(chk => chk.addEventListener('change', (e) => {
    const g = e.target.dataset.autoGroup
    globalThis.DshAccountTree?.claimGroup?.(state,g)
    state.autoSelect[g] = e.target.checked
    if (!e.target.checked) {
      const selected = groupServers(g).find(s => s.url === state.server && serverToken(s) === state.token)
      if (selected) state.groupActive[g] = selected.id
    }
    saveServers()
    renderServers()
    syncBgConfig()
    if (e.target.checked && g === state.activeGroup && currentServerEntry()?.pairing) void selectFastestServer({ silent: true })
    toast(t(e.target.checked ? 'groups.autoOn' : 'groups.autoOff', { group: g }), 'ok')
  }))
  box.querySelectorAll('[data-del-group]').forEach(b => b.addEventListener('click', () => deleteGroup(b.dataset.delGroup)))
  box.querySelectorAll('[data-del-server]').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation()
    const entry = state.servers.find(s => s.id === b.dataset.delServer)
    if (entry && confirm(t('servers.removeAddress', { url: displayServerUrl(entry.url) }))) removeServer(entry.id)
  }))
  box.querySelectorAll('[data-edit-server]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); editServer(b.dataset.editServer) }))
  box.querySelectorAll('[data-use-server]').forEach(row => row.addEventListener('click', (e) => {
    if (e.target.closest('button')) return
    const id = row.dataset.useServer
    const s = state.servers.find(x => x.id === id)
    if (!s) return
    void checkAddresses(s.group, s)
  }))

  const cur = state.servers.find(s => s.group === state.activeGroup && s.url === state.server && serverToken(s) === state.token)
  const curNote = displayServerUrl(state.server)
  const curGroup = hosts.find(h => h.active && h.routes.includes(cur))?.name || cur?.group
  const curMs = cur ? state.serverLatency[serverKey(cur)] : undefined
  $('server-desc').textContent = state.server
    ? !cur ? t('servers.currentDesc', { url: curNote }) : t('servers.currentDescGroup', { group: curGroup, url: curNote }) + (Number.isFinite(curMs) ? ' · ' + curMs + 'ms' : '')
    : (CAP?.isNativePlatform?.() ? t('servers.notSet') : t('servers.defaultDesc'))
  updateConn()
}

async function addServer() {
  const input = $('server-input')
  if (!input?.value?.trim()) return toast(t('servers.needAddress'), 'err')
  const raw = savedAddress(input.value.trim())
  if (!raw) return toast(t('servers.badProtocol'), 'err')
  const group = inspectedGroup()
  const list = groupServers(group)
  const tokens = new Set(list.map(serverToken).filter(Boolean))
  if (tokens.size > 1 || new Set(list.map(s=>s.pairing?.id || s.treeHost || s.connectedTreeHost).filter(Boolean)).size > 1)
    return toast(t('servers.mixed'), 'err')
  // A new group must never inherit a different host's credential.
  const draft = $('host-new-token')
  const initial = !state.servers.length && !state.server && group === state.activeGroup && group === '默认'
  const token = tokens.size ? [...tokens][0] : normalizedServerToken(initial ? state.token :
    draft?.dataset?.group === group ? draft.value : '')
  if (state.servers.some(s => serverIdentity(s.url, serverToken(s)) === serverIdentity(raw, token))) return toast(t('servers.duplicate'))
  const owner = list.find(s => serverToken(s) === token && s.cacheRelayPin && s.pairing) ||
    list.find(s => serverToken(s) === token && hasHostIdentity(s))
  const link = owner ? pairAddress(owner, raw) : null
  if (owner && !link) return toast(t('servers.pairAddress'), 'err')
  if (!owner && token && (tokens.size || initial) && !confirm(t('servers.useToken', { group, url: raw }))) return
  const note = prompt(t('servers.promptNote'), '')
  if (note === null) return
  const entry = { id: newServerId(), url: raw, note: note.trim(), group, token, ...link }
  globalThis.DshAccountTree?.claimGroup?.(state,group)
  recordAddressChange(entry, false)
  state.servers.push(entry)
  state.inspectedRoute = entry.id
  saveServers()
  if (input) input.value = ''
  if (draft) draft.value = ''
  renderServers()
  toast(t('servers.added'), 'ok')
  if (token && !state.server && group === state.activeGroup) await checkAddresses(group, entry)
}

function editServer(id) {
  const s = state.servers.find(x => x.id === id)
  if (!s) return
  const value = (prompt(t('servers.promptEditUrl'), displayServerUrl(s.url)) || '').trim()
  if (!value) return
  const raw = savedAddress(value)
  if (!raw) return toast(t('servers.badProtocol'), 'err')
  const moved = raw !== s.url
  const paired = hasHostIdentity(s)
  const link = paired && moved ? pairAddress(s, raw) : null
  if (paired && moved && !link) return toast(t('servers.pairAddress'), 'err')
  const tokenInput = paired ? '' : prompt(t(moved ? 'servers.enterToken' : 'servers.promptEditToken'), '')
  if (tokenInput === null) return
  const token = normalizedServerToken(tokenInput) || (moved && !paired ? '' : serverToken(s))
  if (state.servers.some(x => x.id !== id && serverIdentity(x.url, serverToken(x)) === serverIdentity(raw, token))) return toast(t('servers.duplicate'))
  const note = prompt(t('servers.promptEditNote', { url: raw }), s.note || '')
  if (note === null) return
  const group = prompt(t('servers.promptEditGroup'), s.group || '默认')
  if (group === null) return
  const wasActive = state.server === s.url && state.token === serverToken(s) && state.activeGroup === s.group
  const previousToken = serverToken(s)
  const nextGroup = group.trim() || '默认'
  if (Object.hasOwn(Object.prototype, nextGroup)) return toast(t('groups.duplicate'), 'err')
  const rotateGroup = wasActive && !moved && s.group === nextGroup && previousToken !== token &&
    groupServers(s.group).every(x => !hasHostIdentity(x) && serverToken(x) === previousToken)
  const identityChanged = moved || previousToken !== token
  if (s.group !== nextGroup || identityChanged || s.note !== note.trim()) {
    globalThis.DshAccountTree?.claimGroup?.(state,s.group)
    if (s.group !== nextGroup) globalThis.DshAccountTree?.claimGroup?.(state,nextGroup)
    if (s.treeOwner && s.treeHost) s.treeManual = true
    if (s.pairing?.source === 'auto') s.pairing.source = 'saved'
  }
  if (identityChanged) {
    if (moved) recordAddressChange(s, true, raw)
    if (link && s.pairing.source !== 'relay' && new URL(raw).hostname !== new URL(s.url).hostname)
      link.pairing.excluded = [...new Set([...link.pairing.excluded, new URL(s.url).hostname])]
    if (state.serverLatency) delete state.serverLatency[serverKey(s)]
    state.addressIssues?.delete(s)
    delete s.pairing
    delete s.treeHost
    delete s.treeOwner
    delete s.treeManual
    delete s.treeEncrypted
    delete s.connectedTreeHost
    delete s.computer
    delete s.computerAuto
    delete s.relayOwner
    delete s.allowPlainRelay
    delete s.cacheRelayOrigin
    delete s.cacheRelayPin
    if (link) Object.assign(s,link)
  }
  if (s.group !== nextGroup && state.groupActive[s.group] === s.id) state.groupActive[s.group] = ''
  s.url = raw
  s.note = note.trim()
  s.group = ensureGroup(nextGroup)
  s.token = token
  if (moved) recordAddressChange(s, false)
  state.inspectedGroup = s.group
  state.inspectedRoute = s.id
  // Editing one address changes the credential for the whole group only
  // for a rotation of the current, single-credential legacy host.
  if (rotateGroup) syncGroupToken(s.group, token)
  if (wasActive) {
    state.activeGroup = s.group
    state.groupActive[s.group] = s.id
    if (identityChanged) {
      resetFsForServer()
      window.NativeBackground?.savePeakReminderConfig?.(JSON.stringify({ enabled:false }))
      state.server = ''
      state.token = ''
      LS.set('token', '')
    }
  }
  saveServers()
  renderServers()
  toast(t('servers.edited'), 'ok')
  if (wasActive && identityChanged && token) void checkAddresses(s.group, s)
}

function removeServer(id) {
  const s = state.servers.find(x => x.id === id)
  if (!s) return
  recordAddressChange(s, true)
  globalThis.DshDeviceHub?.forget(s)
  const token = serverToken(s)
  const scopes = new Set([cacheKeyFor('history', [s.url, token]), ...connectionCacheReadKeys('history',s.url,token,true)])
  for (const scope of scopes) {
    void window.DshImageCache?.clear(scope)
    void window.DshHistory.cacheClear(scope)
    clearSessionCache(scope)
    state.approvalStore?.remove(scope)
  }
  state.servers = state.servers.filter(x => x.id !== id)
  const wasActive = state.server === s.url && state.token === serverToken(s) && state.activeGroup === s.group
  if (state.serverLatency) delete state.serverLatency[serverKey(s)]
  if (wasActive) {
    resetFsForServer()
    state.server = ''
    state.token = ''
    LS.set('token', '')
    // The peak receiver has its own persisted credential and is separate
    // from the per-host poll list refreshed by saveServers().
    window.NativeBackground?.savePeakReminderConfig?.(JSON.stringify({ enabled:false }))
  }
  // 清理该组手动指定
  for (const g of state.groups) if (state.groupActive[g] === id) state.groupActive[g] = ''
  saveServers()
  renderServers()
  if (wasActive) {
    toast(t('servers.removedActive'))
    const sibling = s.pairing && groupServers(s.group).find(other => other.pairing?.id === s.pairing.id && serverToken(other) === token)
    if (sibling) void checkAddresses(s.group, sibling)
  }
}

/* ---------------- 组管理 ---------------- */
function switchGroup(name) {
  if (!state.groups.includes(name)) return
  // A legacy address group may also be the only route to a paired computer.
  // Use the same verified switch without persisting an offline group first.
  const routes=state.servers.filter(s=>s.group===name)
  if(routes.length && globalThis.DshDeviceHub?.selectInPlace){
    const host=personalComputers().find(h=>!h.active && h.entries.length===routes.length && routes.every(s=>h.entries.includes(s)))
    if(host)return DshDeviceHub.selectInPlace(host)
  }
  if(routes.length)return selectFastestServer({targetGroup:name})
  inspectGroup(name)
}

function addGroup() {
  const name = (prompt(t('groups.promptAdd')) || '').trim()
  if (!name) return
  if (Object.hasOwn(Object.prototype, name) || state.groups.includes(name)) return toast(t('groups.duplicate'), 'err')
  ensureGroup(name)
  state.inspectedGroup = name
  saveServers()
  renderServers()
  toast(t('groups.added', { group: name }), 'ok')
  revealAddressGroup()
}

function renameGroup(oldName) {
  if (oldName === '默认') return
  const name = (prompt(t('groups.promptRename', { group: oldName }), oldName) || '').trim()
  if (!name || name === oldName) return
  if (Object.hasOwn(Object.prototype, name) || state.groups.includes(name)) return toast(t('groups.duplicate'), 'err')
  const idx = state.groups.indexOf(oldName)
  if (idx < 0) return
  globalThis.DshAccountTree?.claimGroup?.(state,oldName)
  state.groups[idx] = name
  for (const s of state.servers) if (s.group === oldName) s.group = name
  if (state.activeGroup === oldName) state.activeGroup = name
  if (state.inspectedGroup === oldName) state.inspectedGroup = name
  if (name in state.autoSelect) delete state.autoSelect[name]
  state.autoSelect[name] = state.autoSelect[oldName] !== false
  delete state.autoSelect[oldName]
  state.groupActive[name] = state.groupActive[oldName] || ''
  delete state.groupActive[oldName]
  saveServers()
  renderServers()
  toast(t('groups.renamed', { group: name }), 'ok')
}

function deleteGroup(name) {
  if (name === '默认') return toast(t('groups.cannotDeleteDefault'), 'err')
  if (!state.groups.includes(name)) return
  if (!confirm(t('groups.confirmDelete', { group: name }))) return
  globalThis.DshAccountTree?.claimGroup?.(state,name)
  const previous = state.activeGroup === name ? currentServerEntry() : null
  state.groups = state.groups.filter(g => g !== name)
  for (const s of state.servers) if (s.group === name) {
    s.group = '默认'
    if (s.treeOwner && s.treeHost) s.treeManual = true
    if (s.pairing?.source === 'auto') s.pairing.source = 'saved'
  }
  delete state.autoSelect[name]
  delete state.groupActive[name]
  if (state.activeGroup === name) {
    state.activeGroup = '默认'
    state.groupActive['默认'] = previous?.id || ''
  }
  if (state.inspectedGroup === name) state.inspectedGroup = '默认'
  saveServers()
  renderServers()
  toast(t('groups.deleted'), 'ok')
}

/* ---------------- 事件流 (WebSocket + 轮询降级) ---------------- */
var connectionHealthMonitor
var hostLinks
var realtimeStreams
var recoveryPending
var realtimeWasHidden = false
var lastRealtimeRecovery = 0

function connectionHeaders(connection) {
  return { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() }
}

function eventPollUrl(connection) {
  return (connection.server || '') + '/api/events.poll'
}

function getConnectionMonitor() {
  return connectionHealthMonitor ??= new window.DshNetwork.ConnectionMonitor({
    capture: captureConnection, online: () => navigator.onLine !== false,
    healthUrl: (connection, probe) => String(connection.server || location.origin).replace(/\/+$/, '') + '/health?probe=' + probe,
    onHealth: (connection, health) => {
      const key = String(connection.server || location.origin).replace(/\/+$/, '')
      if (!connection.valid()) return
      state.gatewayHealth[key] = health
      if (typeof isGroupDrawerPanel === 'function' && isGroupDrawerPanel('version')) renderGroupDrawerVersion()
      if (health?.capabilities?.pairingAddresses) schedulePairedRefresh()
      void maybeWarnVersionMismatch()
    },
    pollUrl: eventPollUrl, headers: connectionHeaders, changed: updateConn,
  })
}

function refreshConnectionHealth(options) {
  return getConnectionMonitor().check(options)
}

function connectionSnapshot() {
  const monitor = getConnectionMonitor()
  const sample = monitor.current()
  const channels = {}
  for (const kind of ['mux', 'host']) {
    const channel = realtimeStreams?.channels[kind]
    const link = channel?.link || { state: 'checking' }
    const collector = monitor.recentHealth()?.events?.[kind]
    channels[kind] = collector?.connected === false && (link.state === 'ws' || link.state === 'poll')
      ? { ...link, transport: link.state, state: 'degraded', code: kind.toUpperCase() + '_COLLECTOR_DOWN', at: sample.gateway.at }
      : link
  }
  const syncing = !state.current ? { state: 'idle' } : state.history.loading || state.history.source === 'syncing'
    ? { state: 'checking' } : state.history.source === 'error'
      ? { state: 'degraded', code: 'SESSION_SYNC_FAILED' }
      : { state: state.sessionRecovery.status === 'cached' ? 'cached' : 'ok' }
  return monitor.snapshot({
    configured: !!state.token, online: navigator.onLine !== false,
    recovering: !!recoveryPending || Object.values(channels).some(link => link.state === 'recovering'),
    channels, syncing
  })
}

function activeConnectionIssue() {
  return connectionHealthMonitor?.current().auth.httpStatus || null
}

function authFailure(status = 401) {
  const previous = activeConnectionIssue()
  getConnectionMonitor().observeAuth(captureConnection(), status)
  if (!previous) toast(t(status === 426 ? 'conn.pairingNotice' : 'conn.authNotice'), 'err')
}

function liveHostRoute(host) {
  return hostLinks?.route(host)
}

function streamChoices(host) {
  return DshDeviceHub.routeChoices(state,host).filter(e => e.pairing?.id === host.id)
}

function queueHostSync() {
  if (!hostLinks || hostLinks.scheduled) return
  hostLinks.scheduled = true
  queueMicrotask(() => {
    hostLinks.scheduled = false
    // The foreground can be empty while other paired hosts remain live.
    hostLinks.sync()
    if (realtimeStreams?.ownerLink && !realtimeStreams.ownerLink.valid()) {
      realtimeStreams = null
      if (hostEnabled() && currentServerEntry()?.pairing) openStreams()
    }
  })
}

function hostEnabled() {
  return !document.hidden && navigator.onLine !== false && !realtimeWasHidden
}

// Keep standby work read-only. In particular, neither the current list nor
// current credentials can be consulted when a previous host finishes a read.
function refreshOtherSessions(link) {
  if (link.refreshTimer || link.visible() || link.denied || !link.valid()) return
  link.refreshTimer = setTimeout(async () => {
    link.refreshTimer = null
    if (link.visible() || !link.valid() || !hostEnabled()) return
    if (link.reading) { link.dirty = true; return }
    link.reading = true
    const epoch = hostLinks.app.epoch()
    const revision = link.revision || 0
    const current = () => link.valid() && !link.visible() && !link.denied && hostEnabled() && epoch === hostLinks.app.epoch()
    try {
      const value = await DshNetwork.readWithDeadline(async signal => {
        const response = await fetch(link.server + '/api/session.list', {
          method:'POST', headers:{...connectionHeaders(link),'content-type':'application/json'},
          body:JSON.stringify({type:'client-request',method:'session.list',rpcId:uuid(),payload:{}}),
          redirect:'error', cache:'no-store', signal
        })
        if ([401,403,426].includes(response.status)) markLinkAuth(link,response.status)
        if (!response.ok) return
        return (await response.json())?.result
      },15000,link.abort.signal)
      if (!current()) return
      if (!value?.ok || !Array.isArray(value.value?.items)) { link.listFailed=true; return }
      if (revision !== (link.revision || 0)) { link.dirty=true; return }
      link.listFailed=false
      hostLinks.listed(link,value.value.items,epoch)
      const rows = value.value.items.filter(s=>s?.sessionId && !s.parentSessionId && !s.blank && s.origin !== 'subagent')
        .map(s=>hostOverviewRow(s))
      DshDeviceHub.background(link.key,{rows})
    } catch { if (current()) link.listFailed=true }
    finally {
      link.reading = false
      if (link.dirty) { link.dirty = false; refreshOtherSessions(link) }
    }
  },450)
}

function markLinkAuth(link,status) {
  if (!link.valid() || link.denied) return
  if ([401,403,426].includes(status)) {
    // Ignore a late success from the other channel. The next foreground
    // repair or verified standby probe must obtain a new ticket and replay.
    link.denied = true
    link.items = null
    link.workspaces = null
    link.streams.reset()
    link.approvals.clear()
    link.questions.clear()
    link.jobs = Object.create(null)
    link.queues = Object.create(null)
    link.queueSeq = Object.create(null)
    if (link.visible()) {
      state.jobs = link.jobs
      state.queues = link.queues
      state.approvals = []
      state.questions = []
      if (state.questionModal) {
        state.questionModal = null
        $('modal-question')?.classList.add('hidden')
      }
      renderPending()
      showStreamState(link.streams)
      authFailure(status)
    } else DshDeviceHub.background(link.key,{pending:[],rows:[]})
    return
  }
  if (link.visible()) getConnectionMonitor().observeAuth(captureConnection(),status)
}

function showStreamState(streams) {
  for (const kind of ['mux','host']) state.streamsOk[kind] = streams.channels[kind].link.state === 'ws'
  state.streamMode = Object.values(streams.channels).some(channel=>channel.poll) ? 'poll' : 'ws'
  updateConn()
}

function showHostLink(link) {
  if (!link.visible() || link.denied) return
  const previous = state.approvals
  state.pollSeq = link.cursors
  state.jobs = link.jobs ||= Object.create(null)
  state.queues = link.queues ||= Object.create(null)
  state.approvals = [...link.approvals.values()]
  state.questions = [...link.questions.values()]
  if (state.questionModal && !state.questions.includes(state.questionModal)) {
    state.questionModal = null
    $('modal-question')?.classList.add('hidden')
  }
  for (const item of state.approvals) {
    if (item.callId && item.arguments == null && !previous.includes(item))
      void window.DshApprovalRecords?.hydrate?.(item,state,captureConnection(),rpc,renderPending)
  }
  renderPending()
  showStreamState(link.streams)
}

function syncLinkPending(link) {
  const pending = [...link.approvals.values(),...link.questions.values()].map(v=>v.sessionId)
  DshDeviceHub.background(link.key,{pending})
}

function hostLinkFrame(link,kind,full) {
  const f = full?.payload
  if (!f || !link.valid() || link.denied) return
  if (f.sessionId) {
    const id = f.sessionId
    if (kind === 'host' && f.type === 'host/session-removed') {
      delete link.jobs?.[id]
      delete link.queues?.[id]
      delete link.queueSeq?.[id]
    }
    if (kind === 'mux' && f.type === 'session/queue') {
      const versions = link.queueSeq ||= Object.create(null)
      if (Number.isSafeInteger(f.seq)) {
        if (versions[id] > f.seq) return
        versions[id] = f.seq
      }
      if (!link.visible()) (link.queues ||= Object.create(null))[id] = f.items || []
    }
    if (kind === 'mux' && f.type === 'session/jobs' && !link.visible())
      (link.jobs ||= Object.create(null))[id] = f.jobs || []
  }
  let changed = true
  if (kind === 'mux' && f.type === 'approval/requested') link.approvals.set(f.approvalId,{...f,rpcId:full.rpcId})
  else if (kind === 'mux' && f.type === 'approval/resolved') link.approvals.delete(f.approvalId)
  else if (kind === 'mux' && f.type === 'question/requested') link.questions.set(full.rpcId,{...f,rpcId:full.rpcId})
  else if (kind === 'mux' && f.type === 'question/resolved') link.questions.delete(f.questionRpcId)
  else changed = false
  if (link.visible()) return kind === 'mux' ? onMuxFrame(full,link) : onHostFrame(full)
  if (kind === 'host' && f.type === 'host/pinned-sessions-changed') {
    link.workspaces ||= {}
    link.workspaces.pinned=f.pinnedSessionIds || []
  }
  if (kind === 'host' && f.sessionId && link.items) {
    const item = link.items.find(s=>s.sessionId===f.sessionId)
    if (f.type === 'host/session-removed') link.items = link.items.filter(s=>s!==item)
    if (item && f.type === 'host/session-activity') item.updatedAt = Number(f.updatedAt) || Date.now()
    if (item && f.type === 'host/session-status') {
      item.running = !!f.running
      if (item.running) item.error = false
    }
    if (item && f.type === 'host/agent-error') { item.running=false; item.error=true }
    if (['host/session-removed','host/session-status','host/agent-error'].includes(f.type))
      link.revision = (link.revision || 0) + 1
  }
  if (changed) {
    syncLinkPending(link)
    window.NativeBackground?.handlePendingEvent?.(link.server,link.token,JSON.stringify(full),
      f.type.endsWith('/requested') && LS.get('notify','0') === '1')
  }
  if (kind === 'host') {
    if (['host/session-status','host/agent-error'].includes(f.type)) {
      window.NativeBackground?.handleTaskEvent?.(link.server,link.token,JSON.stringify(full),f.replay === true)
      DshDeviceHub.background(link.key,{sessionId:f.sessionId,running:!!f.running})
    }
    if (f.type === 'host/pinned-sessions-changed') DshDeviceHub.background(link.key,{pinned:f.pinnedSessionIds || []})
    if (['host/session-added','host/session-removed','host/archived-sessions-changed'].includes(f.type)) refreshOtherSessions(link)
  }
  if (changed || (f.type === 'session/projection' && f.key === 'title')) refreshOtherSessions(link)
}

function createHostStreams(link) {
  const ticket = () => {
    if (!link.ticket) link.ticket = DshNetwork.readWithDeadline(async signal => {
      const response = await fetch(link.server + '/api/ws-ticket', {
        method:'POST', headers:connectionHeaders(link), redirect:'error', signal
      })
      if (!response.ok) throw Object.assign(new Error('WS ticket rejected'),{status:response.status})
      const data = await response.json()
      if (!link.valid() || !data?.ticket || !Number(data.expiresAt)) throw new Error('Invalid ticket')
      return data.ticket
    },8000,link.abort.signal).finally(()=>{link.ticket=null})
    return link.ticket
  }
  const clear = () => {
    link.approvals.clear()
    link.questions.clear()
    if (link.visible()) { state.approvals=[]; state.questions=[]; renderPending() }
    else syncLinkPending(link)
  }
  const streams = new DshNetwork.RealtimeStreams({
    capture:()=>link, enabled:()=>link.valid() && !link.denied && hostEnabled(),
    ticket, scope:()=>({client:'app',id:CLIENT_ID}),headers:connectionHeaders,pollUrl:eventPollUrl,
    continuity:kind=>{
      const version = Number(state.gatewayHealth[link.server]?.capabilities?.streamContinuity)
      return version>=2 || (version>=1 && kind==='mux')
    },
    auth:(_,status)=>markLinkAuth(link,status),
    poll:(kind,signal)=>pollKind(kind,signal,link),
    streamEpoch:(kind,epoch)=>adoptStreamEpoch(link.cursors,kind,epoch,link),
    pollStarted(kind) {
      link.cursors[kind]=0
      if (kind==='mux') {
        resetMuxBaseline(link)
        if (link.visible()) refreshAll()
        else refreshOtherSessions(link)
      }
    },
    changed() {
      if (!link.valid()) return
      if (link.visible()) showStreamState(streams)
      else DshDeviceHub.refresh()
      if (!hostLinks.ready(link)) {
        link.announced=false
        link.items=null
      }
      else if (!link.announced) {
        link.announced=true
        if (typeof syncSavedBackgroundRoutes === 'function') syncSavedBackgroundRoutes()
      }
    },
    frame:(kind,full)=>hostLinkFrame(link,kind,full),
    opened(kind,restoring) {
      if (kind==='mux' && !restoring) clear()
      if (!link.visible()) {
        if (kind==='mux') refreshOtherSessions(link)
        return
      }
      if (kind==='mux') { refreshAll('stream-open'); resyncAfterStreamOpen() }
      else if (state.streamsOk.mux) resyncAfterStreamOpen()
      if (state.streamsOk.mux && state.streamsOk.host) void refreshHostDescription()
    }
  })
  streams.ownerLink=link
  return streams
}

function ensureHostLinks() {
  if (!pairedGuard || globalThis.DshTablet?.embedded || globalThis.DshWebSession || !DshNetwork.HostLinks) return
  hostLinks ??= new DshNetwork.HostLinks({
    enabled:hostEnabled, hosts:()=>personalComputers().filter(h=>!h.paused), choices:streamChoices,
    epoch:()=>window.NativeLan?.routeEpoch?.() || 0, preload:refreshOtherSessions,
    selected:(url,token)=>state.server===url && state.token===token,
    focused:streams=>streams===realtimeStreams,
    show:showHostLink, create:createHostStreams, changed:()=>DshDeviceHub.refresh(),
    async probe(entry) {
      const info={verifyHost:true,standby:true}
      const ms=await pingServer(entry.url,entry.token,entry.pairing,info)
      return {ms:info.unavailable ? Infinity : ms,denied:info.denied}
    }
  })
  queueHostSync()
  return hostLinks
}

function pairedStreams() {
  if (state.token) return ensureHostLinks()?.focus()
}

function adoptStreamEpoch(cursors,kind,epoch,link) {
  const previous = cursors[kind+'Epoch']
  cursors[kind+'Epoch'] = epoch
  if (!previous || previous === epoch) return
  cursors[kind] = 0
  if (kind === 'mux') resetMuxBaseline(link)
}
function resetMuxBaseline(link) {
  if (link) {
    link.approvals.clear()
    link.questions.clear()
    link.jobs = Object.create(null)
    link.queues = Object.create(null)
    link.queueSeq = Object.create(null)
    if (!link.visible()) { syncLinkPending(link); return }
  }
  state.jobs = link?.jobs || Object.create(null)
  state.queues = link?.queues || Object.create(null)
  if (typeof hostQueue !== 'undefined') {
    hostQueue?.invalidate()
    if (state.current) hostQueue?.reconnect()
  }
  state.approvals = []
  state.questions = []
  approveApproval.inFlight = new Set()
  if (state.questionModal) {
    state.questionModal = null
    $('modal-question')?.classList.add('hidden')
  }
  renderPending()
}

function getRealtimeStreams() {
  const owner = realtimeStreams?.ownerLink
  if (owner && (owner.denied || !owner.valid())) realtimeStreams=null
  if (!realtimeStreams) realtimeStreams = pairedStreams()

  return realtimeStreams ??= new window.DshNetwork.RealtimeStreams({
    capture: captureConnection,
    enabled: () => !!state.token && navigator.onLine !== false && !document.hidden && !realtimeWasHidden,
    ticket: getWsTicket,
    scope: () => ({ client: CAP?.isNativePlatform?.() ? 'app' : 'web', id: CLIENT_ID }),
    headers: connectionHeaders,
    pollUrl: eventPollUrl,
    continuity: kind => {
      const version = Number(activeGatewayHealth({ allowStale: true })?.capabilities?.streamContinuity)
      return version >= 2 || (version >= 1 && kind === 'mux')
    },
    auth: (connection, status) => {
      if (!connection.valid()) return
      if (status === 401 || status === 426) authFailure(status)
      else getConnectionMonitor().observeAuth(connection)
    },
    poll: pollKind,
    streamEpoch: (kind,epoch) => adoptStreamEpoch(state.pollSeq,kind,epoch),
    pollStarted: kind => {
      state.pollSeq[kind] = 0
      if (kind === 'mux') { resetMuxBaseline(); refreshAll() }
    },
    changed: () => {
      for (const kind of ['mux', 'host']) state.streamsOk[kind] = realtimeStreams.channels[kind].link.state === 'ws'
      state.streamMode = Object.values(realtimeStreams.channels).some(channel => channel.poll) ? 'poll' : 'ws'
      updateConn()
    },
    frame: (kind, frame) => kind === 'mux' ? onMuxFrame(frame) : onHostFrame(frame),
    opened: (kind, restoring) => {
      if (kind === 'mux') {
        if (!restoring) { state.approvals = []; state.questions = []; renderPending() }
        refreshAll('stream-open')
        resyncAfterStreamOpen()
      } else if (state.streamsOk.mux) resyncAfterStreamOpen()
      if (state.streamsOk.mux && state.streamsOk.host) void refreshHostDescription()
    }
  })
}

function resetRealtimeConnection() {
  if (recoveryPending) clearTimeout(recoveryPending)
  recoveryPending = null
  lastRealtimeRecovery = 0
  if (realtimeStreams?.ownerLink) {
    hostLinks.dispose(realtimeStreams.ownerLink)
    realtimeStreams = null
  } else realtimeStreams?.reset()
  connectionHealthMonitor?.reset()
  window.DshNetwork?.resetLatency()
  state.streamsOk = { mux: false, host: false }
  state.streamMode = 'ws'
  state.pollSeq = { mux: 0, host: 0 }
}

function openStreams(fresh = false) {
  if (!state.token || navigator.onLine === false || document.hidden || realtimeWasHidden) return
  void refreshConnectionHealth({ fresh: fresh === true })
  getRealtimeStreams().repair()
  if (typeof queueHostSync === 'function') queueHostSync()
}

function markRealtimeBackgrounded() {
  if (realtimeWasHidden) return
  if (state.servers?.length) invalidatePairedRoute()
  realtimeWasHidden = true
  if (recoveryPending) clearTimeout(recoveryPending)
  recoveryPending = null
  if (typeof hostLinks !== 'undefined' && hostLinks) hostLinks.suspend()
  if (!realtimeStreams?.ownerLink) realtimeStreams?.suspend()
  connectionHealthMonitor?.suspend()
}

function recoverRealtime() {
  if (document.hidden || navigator.onLine === false || recoveryPending) return
  if (!state.token) {
    // A suspended WebView may return with no foreground host. Allow the
    // remaining links and the next explicit selection to open streams.
    const suspended = realtimeWasHidden
    realtimeWasHidden = false
    if (typeof hostLinks !== 'undefined' && hostLinks) {
      if (suspended) hostLinks.resume()
      else queueHostSync()
    }
    return
  }
  if (!realtimeWasHidden && Date.now() - lastRealtimeRecovery < 750) return
  recoveryPending = setTimeout(() => {
    recoveryPending = null
    if (document.hidden || navigator.onLine === false || !state.token) return
    if (realtimeWasHidden) {
      realtimeWasHidden = false
      wsTicketPromise = null
      wsTicketConnection = null
      getRealtimeStreams().resume()
      if (typeof hostLinks !== 'undefined') hostLinks?.resume(realtimeStreams)
    }
    lastRealtimeRecovery = Date.now()
    if (state.servers?.length && currentServerEntry()?.pairing) {
      schedulePairedRefresh(true)
      if (state.autoSelect[state.activeGroup] !== false) void selectFastestServer({ silent: true })
    }
    openStreams(true)
    recoverSessionHistory()
    updateConn()
  }, 120)
  updateConn()
}

function invalidatePairedRoute() {
  state.startupList = null
  pairedGuard?.invalidate()
  pairingRefresh?.abort()
  clearTimeout(pairingTimer); pairingTimer = null
  verifiedPairing = null
  if (typeof selectPersonalHost === 'function') selectPersonalHost.request = (selectPersonalHost.request || 0) + 1
  selectFastestServer.request = (selectFastestServer.request || 0) + 1
  state.selectingServer = false
}
window.addEventListener('offline', () => {
  if (typeof hostLinks !== 'undefined') hostLinks?.reset()
  invalidatePairedRoute()
  resetRealtimeConnection()
  updateConn()
})
function onRouteChange() {
  if (typeof hostLinks !== 'undefined') hostLinks?.reset()
  if (currentServerEntry()?.pairing) invalidatePairedRoute()
  // A transport change also strands in-flight long polls on manual routes.
  resetRealtimeConnection()
  wsTicketPromise = null
  wsTicketConnection = null
  recoverRealtime()
}
window.addEventListener('online', onRouteChange)
window.addEventListener('dshremote:route-change', onRouteChange)
// Native shells may resume a frozen WebView before visibilitychange fires.
window.addEventListener('dshremote:resume', recoverRealtime)
// Only an actual interface type change starts a new route. Effective type is
// a latency estimate and can change without the phone changing networks.
let networkConnectionType = navigator.connection?.type
navigator.connection?.addEventListener?.('change', () => {
  const type = navigator.connection.type
  if (!type || type === networkConnectionType) return
  networkConnectionType = type
  if (currentServerEntry()?.pairing) return onRouteChange()
  resetRealtimeConnection()
  if (document.hidden || !state.token) return
  recoverRealtime()
  schedulePairedRefresh(true)
  if (state.servers.length) void selectFastestServer({ silent: true })
})

setInterval(() => {
  if (!document.hidden && state.token && navigator.onLine !== false) {
    openStreams()
    schedulePairedRefresh()
    const link = realtimeStreams?.ownerLink
    // Two failed health checks on the selected route are enough to look for
    // another verified route of the same computer. Leave manual choices alone.
    if (link && !state.selectingServer && state.autoSelect[state.activeGroup] !== false &&
        connectionHealthMonitor?.current().failed >= 2 && Date.now() - (link.lastFailover || 0) >= 30000 &&
        serverCandidates(true).some(s=>s.pairing?.id===link.id && serverToken(s)===link.token && s.url!==link.server)) {
      link.lastFailover = Date.now()
      void selectFastestServer({silent:true})
    }
    sessionSyncTick()
  }
}, window.DshNetwork.CHECK_INTERVAL_MS)

async function pollKind(kind, cancellation, link) {
  const streams = link?.streams || getRealtimeStreams()
  if (!streams.isPolling(kind)) return
  const connection = link || captureConnection(), cursors = link?.cursors || state.pollSeq
  const valid = () => connection.valid() && streams.isPolling(kind) && (link || state.pollSeq === cursors) && !cancellation?.aborted
  function applyBatch(data) {
    if (link) markLinkAuth(link,200)
    else getConnectionMonitor().observeAuth(connection)
    // 网关重启或客户端离线过久后，游标可能落后于内存环形缓冲；
    // 从当前缓冲重新接收，并刷新权威会话列表，避免静默漏事件。
    window.DshNetwork.replayPollPage(cursors, kind, data, {
      onReset() {
        if (kind === 'mux') resetMuxBaseline(link)
        if (link && !link.visible()) { refreshOtherSessions(link); return }
        scheduleRefresh()
        if (state.current) void resyncCurrentSession()
      },
      beforeReplay(events, effectiveSince) {
        if (kind !== 'mux' || globalThis.DshTablet?.embedded || !window.NativeBackground?.handlePendingEvent) return
        // Mark resolved requests before replaying the baseline to avoid duplicate notifications.
        for (const item of events) {
          const payload = item.event?.payload
          if (item.seq > effectiveSince && ['approval/resolved', 'question/resolved'].includes(payload?.type)) {
            window.NativeBackground.handlePendingEvent(link?.server || bgBase(), link?.token || state.token || '', JSON.stringify(item.event), false)
          }
        }
      },
      apply: frame => link ? hostLinkFrame(link,kind,frame) : kind === 'mux' ? onMuxFrame(frame) : onHostFrame(frame),
    })
  }
  if (streams.recoverStream && await streams.recoverStream(kind, connection, cursors, cancellation, valid, data => {
    streams.pollResult(kind, true)
    applyBatch(data)
  })) return
  if (!valid()) return
  const since = cursors[kind] || 0
  let res, data
  try {
    const read = async signal => {
      const query = new URLSearchParams({ kind, since: String(since), wait: '25000', epoch: cursors[kind + 'Epoch'] || '' })
      const response = await fetch(eventPollUrl(connection) + '?' + query, { signal, headers: connectionHeaders(connection), redirect: 'error', cache: 'no-store' })
      return { res: response, data: response.ok ? await response.json() : null }
    }
    const result = await window.DshNetwork.readWithDeadline(read, window.DshNetwork.profile().pollTimeout, cancellation)
    res = result.res
    data = result.data
  } catch (error) {
    if (valid()) streams.pollResult(kind, false, error.name === 'TimeoutError' ? 'POLL_TIMEOUT' : 'POLL_REQUEST_FAILED')
    return
  }
  if (!valid()) return
  if (res.status === 401 || res.status === 426 || (link && res.status === 403)) {
    if (link) markLinkAuth(link,res.status)
    else authFailure(res.status)
  }
  const received = res.ok && Array.isArray(data?.events)
  streams.pollResult(kind, received, received ? '' : res.ok ? 'POLL_RESPONSE_INVALID' : 'POLL_HTTP_' + res.status)
  if (!received) return
  applyBatch(data)
  return data.waitSupported === true ? 100 : 4000
}

/* Restore the mobile layout when Android's WebView becomes visible. */
function onResume() {
  if (document.hidden) return
  applyNativeInsets()
  document.body.classList.toggle('in-session', !$('view-session').classList.contains('hidden'))
  const bar = document.querySelector('.topbar')
  if (bar) {
    bar.style.display = 'none'
    void bar.offsetHeight
    bar.style.display = ''
  }
  window.scrollTo(0, 0)
  if (!$('settings-page-notify')?.classList.contains('hidden')) applyBgConfigFromNative()
  void openPendingNavigation()
  recoverRealtime()
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) markRealtimeBackgrounded()
  else onResume()
})
window.addEventListener('pageshow', onResume)
setInterval(() => {
  if (!document.hidden && state.token && state.servers.length) void selectFastestServer({ silent: true })
}, 300000)

function onMuxFrame(full, link) {
  const f = full.payload
  if (!f) return
  if (f.type === 'session/event' || f.type === 'session/projection') state.startupList = null
  if (typeof planReviewController !== 'undefined') planReviewController?.handleFrame?.(full)
  if (f.type === 'session/reasoning') {
    if (f.sessionId === state.current) { applyReasoningBaseline(f.partialReasoning); scheduleReasoningRender() }
    return
  }
  if (f.type === 'session/event') return onSessionEvent(f.sessionId, f.event, { remoteEventId: full.remoteEventId, replay: f.replay === true })
  if (f.type === 'session/subscribed') return
  if (f.type === 'approval/requested') {
    state.approvals = state.approvals.filter(a => a.approvalId !== f.approvalId)
    const item = link?.approvals.get(f.approvalId) || { ...f, rpcId: full.rpcId }
    state.approvals.push(item)
    collectApprovalFrame(f)
    if (item.callId && item.arguments == null) {
      void window.DshApprovalRecords?.hydrate?.(item, state, captureConnection(), rpc, renderPending)
    }
    notifyPendingRequest(full, t('notify.approvalTitle'), t('notify.approvalBody', { tool: f.toolName || t('tool.unknown') }))
    renderPending(); return
  }
  if (f.type === 'approval/resolved') { collectApprovalFrame(f); clearPendingNotification(f); state.approvals = state.approvals.filter(a => a.approvalId !== f.approvalId); renderPending(); return }
  if (f.type === 'question/requested') {
    state.questions = state.questions.filter(q => q.rpcId !== full.rpcId)
    state.questions.push(link?.questions.get(full.rpcId) || { ...f, rpcId: full.rpcId })
    notifyPendingRequest(full, t('notify.questionTitle'), f.questions?.map(q => q.question).join(' / ') || t('notify.questionBody'))
    renderPending(); if (typeof refreshPlanReview === 'function') refreshPlanReview(); return
  }
  if (f.type === 'question/resolved') {
    clearPendingNotification(f)
    state.questions = state.questions.filter(q => q.rpcId !== f.questionRpcId)
    if (state.questionModal?.rpcId === f.questionRpcId) { $('modal-question').classList.add('hidden'); state.questionModal = null }
    renderPending(); if (typeof refreshPlanReview === 'function') refreshPlanReview(); return
  }
  if (f.type === 'session/queue') {
    if (hostQueue?.accept(f.sessionId, f.seq) !== false) setSessionQueue(f.sessionId, f.items || [])
    renderQueue(); return
  }
  if (f.type === 'session/jobs') { state.jobs[f.sessionId] = f.jobs || []; renderJobs(); return }
  if (f.type === 'session/projection') {
    applyProjection(f.sessionId, f.key, f.value, f.seq)
    if (f.key === 'plan' && f.sessionId === state.current && typeof refreshPlanReview === 'function') refreshPlanReview()
    if (f.key === 'conversationContinuation' && f.sessionId === state.current) renderHistory()
    if (f.key === 'agentTeam') window.DshSubagents?.updateTeam?.(f.sessionId, f.value, f.seq)
    return
  }
  if (f.type === 'stream/error') { toast(t('stream.error', { msg: f.error?.message || '' }), 'err') }
  if (f.type === 'session/stream-error' && f.sessionId === state.current) { setSessionRecovery('error', f.error?.code === 'session/migration-required' ? t('session.migrationRequired') : f.error?.message); toast(f.error?.code === 'session/migration-required' ? t('session.migrationRequired') : f.error?.message, 'err') }
}
function onHostFrame(full) {
  const f = full.payload
  if (!f) return
  if (f.sessionId || f.type === 'host/pinned-sessions-changed' || f.type === 'host/archived-sessions-changed') state.startupList = null
  if (f.type === 'host/relay-activation') { if (!globalThis.DshTablet?.embedded) void syncRelayActivation(f.activationId); return }
  if (f.type === 'schedule/changed') { void hostSchedule?.refresh(true); return }
  if (!globalThis.DshTablet?.embedded && ['host/session-status', 'host/agent-error'].includes(f.type) && typeof window !== 'undefined' && window.NativeBackground?.handleTaskEvent) window.NativeBackground.handleTaskEvent(bgBase(), state.token || '', JSON.stringify(full), f.replay === true)
  if (f.type === 'host/pinned-sessions-changed') {
    state.wbPinned = Array.isArray(f.pinnedSessionIds) ? f.pinnedSessionIds : []
    renderSessions()
    return
  }
  if (['host/session-added', 'host/session-removed', 'host/workspace-changed', 'host/workspace-removed', 'host/workspace-order-changed', 'host/archived-sessions-changed'].includes(f.type)) return scheduleRefresh()
  if (f.type === 'host/session-activity') {
    const session = state.byId.get(f.sessionId)
    if (session) { session.updatedAt = Number(f.updatedAt) || Date.now(); scheduleListRender() }
    scheduleSessionSync(f.sessionId)
    return
  }
  if (f.type === 'host/session-status') {
    if (f.running && state.runtimeErrors?.delete(f.sessionId) && state.current === f.sessionId) renderHistory()
    const s = state.byId.get(f.sessionId)
    if (s) { s.running = f.running; if (f.running) s.error = false; if (state.current === f.sessionId) { renderSessionCards(); updateCancelBtn(); renderSessionSub(); updateSessionStatus(); renderQueue() } }
    if (!f.running) scheduleSessionSync(f.sessionId)
    return
  }
  if (f.type === 'host/agent-error') {
    const s = state.byId.get(f.sessionId)
    if (s) { s.error = true; s.running = false }
    rememberRuntimeError(f.sessionId, f.message)
    if (state.current === f.sessionId) { renderSessionSub(); updateSessionStatus(); toast(t('session.errorMsg', { msg: f.message }), 'err') }
    return
  }
  if (f.type === 'host/remote-event') return scheduleRefresh()
}

function activeCompaction(sessionId = state.current) {
  const compact = state.compactions[sessionId]
  return compact?.active === true ? compact : null
}

function compactElapsed(startedAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - Number(startedAt || Date.now())) / 1000))
  const minutes = Math.floor(seconds / 60)
  const remain = seconds % 60
  return minutes > 0 ? `${minutes}:${String(remain).padStart(2, '0')}` : `${remain}s`
}

function setCompactionStatus(sessionId, next) {
  state.compactionTerminals ||= {}
  if (!sessionId) return
  const previous = state.compactions[sessionId]
  const active = next?.active === true
  if (active) {
    state.compactions[sessionId] = {
      active: true,
      phase: next.phase || previous?.phase || 'running',
      command: String(next.command || previous?.command || 'compact'),
      startedAt: Number(next.startedAt) || previous?.startedAt || Date.now(),
      message: String(next.message || ''),
      source: next.source || previous?.source || 'event',
      compactionId: next.compactionId || previous?.compactionId || '',
      notify: next.notify ?? previous?.notify ?? (next.source === 'command'),
    }
  } else {
    delete state.compactions[sessionId]
    if (previous?.active) {
      state.compactionTerminals[sessionId] = { startedAt: previous.startedAt, compactionId: previous.compactionId }
    }
    if (previous?.active && previous.notify && next?.notify !== false && ['complete', 'failed'].includes(next?.phase)) {
      const command = previous.command || 'compact'
      if (command === 'export' && next?.phase === 'complete' && state.current === sessionId && typeof downloadSessionExport === 'function') void downloadSessionExport(sessionId)
      if (next?.phase === 'failed') toast(command === 'compact'
        ? t('session.compactFailed', { msg: next.message || t('send.failed') })
        : t('session.commandFailed', { command, msg: next.message || t('send.failed') }), 'err')
      else toast(command === 'compact' ? t('session.compactComplete') : t('session.commandComplete', { command }), 'ok')
    }
  }
  ensureCompactionMonitoring()
  if (state.current === sessionId) updateSessionStatus()
}

async function refreshCompactionStatus(sessionId = state.current) {
  if (!sessionId) return
  const connection = captureConnection()
  try {
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined
    const url = new URL(connection.server + '/remote/api/command-status', location.href)
    url.searchParams.set('sessionId', sessionId)
    const res = await fetch(url, { headers: { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() }, ...(signal ? { signal } : {}) })
    if (!connection.valid()) return
    if (res.status === 401) { authFailure(); return }
    if (!res.ok) return
    if (!connection.valid()) return
    const body = await res.json().catch(() => null)
    if (!connection.valid()) return
    const operation = body?.operation || body?.compact
    if (!operation) return
    if (operation.startedAt && activeCompaction(sessionId)?.startedAt > Number(operation.startedAt)) return
    const pending = state.pendingCommands[sessionId]
    if (operation.active === true) {
      const terminal = state.compactionTerminals?.[sessionId]
      if (terminal && Number(operation.startedAt) <= terminal.startedAt) return
      delete state.pendingCommands[sessionId]
      setCompactionStatus(sessionId, { ...operation, source: 'status' })
    } else if (activeCompaction(sessionId) && activeCompaction(sessionId).source !== 'event') {
      setCompactionStatus(sessionId, operation)
    } else if (pending) {
      if (operation.phase === 'failed') toast(t('session.commandFailed', { command: pending, msg: operation.message || t('send.failed') }), 'err')
      delete state.pendingCommands[sessionId]
    }
  } catch {}
}

function ensureCompactionMonitoring() {
  const active = Object.values(state.compactions).some(compact => compact?.active)
  if (!active) {
    if (state.compactionPollTimer) clearInterval(state.compactionPollTimer)
    if (state.compactionClockTimer) clearInterval(state.compactionClockTimer)
    state.compactionPollTimer = null
    state.compactionClockTimer = null
    return
  }
  if (!state.compactionClockTimer) {
    state.compactionClockTimer = setInterval(() => {
      if (activeCompaction()) updateSessionStatus()
    }, 1000)
  }
  if (!state.compactionPollTimer) {
    state.compactionPollTimer = setInterval(() => {
      const compact = activeCompaction()
      if (compact && compact.source !== 'event') void refreshCompactionStatus()
    }, 3000)
  }
}

function observeCompactionEvent(sessionId, event, meta = {}) {
  if (!event || !sessionId || !['compaction/start','compaction/end','session/end-seed'].includes(event.type)) return
  state.compactionSeqs ||= {}; state.compactionBootAt ||= Date.now()
  const seq = Number(event.seq), previous = activeCompaction(sessionId)
  if (seq > 0 && seq <= (state.compactionSeqs[sessionId] || 0)) return
  const id = event.data?.compactionId || ''
  if (event.type === 'compaction/end' && previous?.compactionId && previous.compactionId !== id) return
  if (seq > 0) state.compactionSeqs[sessionId] = seq
  const time = typeof event.time === 'number' ? event.time : Date.parse(event.time)
  if (event.type === 'compaction/start') {
    setCompactionStatus(sessionId, { active: true, phase: 'running', compactionId: id,
      startedAt: previous?.startedAt || (Number.isFinite(time) ? time : Date.now()), source: previous?.source || 'event',
      notify: meta.replay ? false : previous?.notify || Number.isFinite(time) && time >= state.compactionBootAt })
  } else {
    setCompactionStatus(sessionId, { active: false, phase: event.type === 'session/end-seed' ? 'interrupted' : event.data?.error ? 'failed' : 'complete',
      message: event.data?.error || '', ...(meta.replay || event.type === 'session/end-seed' ? { notify: false } : {}) })
  }
}

function forwardTaskEvent(sessionId, event, meta = {}) {
  if (globalThis.DshTablet?.embedded || !window.NativeBackground?.handleTaskEvent) return
  const frame = { remoteEventId: meta.remoteEventId, payload: { type: 'session/event', sessionId, event } }
  try { window.NativeBackground.handleTaskEvent(bgBase(), state.token || '', JSON.stringify(frame), meta.replay === true) } catch {}
}

function onSessionEvent(sessionId, event, meta = {}) {
  if (!event) return
  if (!meta.replay && state.current === sessionId) globalThis.DshSkinLibrary?.session?.(sessionId, null, event)
  if (state.current === sessionId) state.composerFiles?.observe?.([event])
  if (event?.type === 'tool/call' && window.DshApprovalRecords?.observeCall?.(state.approvals, sessionId, event)) renderPending()
  if (typeof planReviewController !== 'undefined') planReviewController?.handleEvent?.(sessionId, event)
  if (typeof turnDiffController !== 'undefined') turnDiffController?.handleEvent?.(sessionId, event)
  if (['agent/status', 'agent/error', 'turn/start', 'turn/end', 'goal/completed',
       'tool/call', 'tool/result', 'deliverables/presented', 'workspace/changes'].includes(event.type)) {
    forwardTaskEvent(sessionId, event, meta)
    if (!meta.replay && (event.type === 'goal/completed' || event.type === 'agent/error') && window.NativeBackground?.readSessionNotifications) scheduleSessionSync(sessionId)
  }
  const s = state.byId.get(sessionId)
  observeCompactionEvent(sessionId, event, meta)
  if (event.type === 'turn/start' || event.type === 'turn/end') {
    if (event.type === 'turn/end' && event.data?.reason?.kind === 'error' && s) {
      s.error = true; s.running = false
      if (state.current === sessionId) { updateCancelBtn(); renderSessionSub(); updateSessionStatus() }
    }
    noteSessionTurnTime(sessionId, event)
    scheduleListRender()
    if (event.type === 'turn/start') state.runtimeErrors?.delete(sessionId)
    if (event.type === 'turn/end' && !meta.replay) scheduleSessionSync(sessionId)
  }
  if (event.type === 'agent/status') {
    if (event.data?.running) state.runtimeErrors?.delete(sessionId)
    else if (!meta.replay) scheduleSessionSync(sessionId)
    if (s) { s.running = !!event.data?.running; s.blank = false; if (s.running) s.error = false }
    if (state.current === sessionId) { updateCancelBtn(); renderSessionSub(); updateSessionStatus() }
  }
  if (event.type === 'session/title' || event.type === 'title') {
    if (event.data?.title && s) s.projections.values.title = event.data.title
    if (state.current === sessionId) renderSessionTitle()
  }
  if (state.current === sessionId) {
    // Translator records are durable Session events but never displayed rows.
    try { window.DshReasoningTranslation?.observe?.(sessionId, [event]) } catch {}
    insertLiveEvent(event)
  }
  if (['plan/mode', 'tool/call', 'tool/result'].includes(event.type) && typeof refreshPlanReview === 'function') refreshPlanReview()
  if (['goal/created', 'goal/updated', 'goal/completed', 'goal/cleared', 'todo/updated', 'plan/updated', 'checkpoint/created'].includes(event.type)) scheduleRefresh()
}

/* ---------------- 数据刷新 ---------------- */
function scheduleRefresh() {
  if (state.refreshTimer) return
  const connection = captureConnection()
  state.refreshTimer = setTimeout(() => { state.refreshTimer = null; if (connection.valid()) void refreshAll() }, 700)
}

async function refreshAll(source) {
  await refreshSessions({ source, workbench: source !== 'startup' })
  if (state.current) { renderSessionCards(); renderSessionSub(); updateCancelBtn(); updateSessionStatus() }
  renderPending(); renderQueue(); renderJobs(); updateConn()
}

async function refreshSessions({ workbench = true, source } = {}) {
  if(typeof restoreCachedSessionList==='function')restoreCachedSessionList()
  const connection = captureConnection(), request = ++sessionsRequest
  const owner = typeof realtimeStreams !== 'undefined' && realtimeStreams?.ownerLink
  const epoch = owner && hostLinks.app.epoch()
  // The first mux open needs a fresh snapshot to close the subscription gap.
  // While it is in flight, the startup read may replace the disk cache once.
  // Any other refresh, live mutation or completed follow-up closes this window.
  const opening = state.startupList
  const pending = source === 'startup' && opening?.pending && opening.connection.valid() &&
    opening.route === window.NativeLan?.routeEpoch?.() ? opening.pending : null
  const startup = source === 'startup' ? { request, owner, epoch } : null
  if (source === 'stream-open' && opening && opening.request + 1 === request &&
      opening.owner === owner && opening.epoch === epoch) {
    opening.followup = request
  } else state.startupList = startup
  const update = safeRpc('session.list', {}, t('err.sessionList'), pending).then(v => {
    const interim = startup && state.startupList === startup && startup.followup === sessionsRequest
    if (state.startupList?.request === request || state.startupList?.followup === request) state.startupList = null
    if (!connection.valid()) return
    if (request !== sessionsRequest) {
      if (!interim || !Array.isArray(v?.items) || !hostEnabled() || state.current ||
          (owner && (!owner.valid() || !owner.visible() || owner.denied || hostLinks.app.epoch() !== epoch))) return
    }
    if (!v || !Array.isArray(v.items)) {
      if (owner && owner.visible()) owner.listFailed=true
      globalThis.DshDeviceHub?.sessions(false)
      // 网关不可达: 用上次成功的会话列表兜底, 用户仍能打开历史缓存
      if (!state.sessions.length) {
        const cached = readCachedSessions()
        if (Array.isArray(cached) && cached.length) {
          state.sessions = cached
          state.byId = new Map(cached.map(s => [s.sessionId, s]))
          renderSessions()
          toast(t('sessions.cacheFallback'), 'ok')
        }
      }
      return
    }
    state.sessions = v.items || []
    if (!interim && owner && owner.visible()) {
      owner.revision=(owner.revision || 0)+1
      owner.listFailed=false
      hostLinks.listed(owner,state.sessions,epoch)
    }
    state.byId = new Map(state.sessions.map(s => [s.sessionId, s]))
    for (const [id, child] of Object.entries(state.subagentSessions || {})) {
      const listed = state.byId.get(id)
      const merged = listed ? { ...child, ...listed, parentSessionId: child.parentSessionId, subagentMode: child.subagentMode, origin: 'subagent' } : child
      state.byId.set(id, merged)
      state.subagentSessions[id] = merged
    }
    if (interim) {
      // Leave cache persistence, host readiness and deep links to the
      // authoritative response. Never report an interim list as a reload.
      renderSessions()
      return
    }
    applyPendingProjections()
    writeSessionCache(state.sessions)
    globalThis.DshTablet?.listed?.(connection.valid)
    globalThis.DshDeviceHub?.sessions(true)
    if(typeof window!=='undefined')window.DshDoctorEntry?.consumeSessionLink(openSession,state.byId)
    renderSessions()
    if (typeof sessionManager !== 'undefined') sessionManager?.hydrate?.()
    return true
  })
  // Workspace metadata is independent of session.list. Never block the list on it.
  if (workbench) void refreshWorkbench()
  refreshSessions.latest = update
  return update
}

// Reconnecting the live stream can start a second list request. Follow the
// winning update for this connection without reissuing it or trusting cache.
async function reloadHostSessions() {
  const connection = captureConnection()
  let pending = refreshSessions()
  for (;;) {
    const current = refreshSessions.latest
    const listed = await pending
    if (!connection.valid()) return false
    if (current === refreshSessions.latest) return !!listed
    pending = refreshSessions.latest
  }
}

function removeLocalSessionRecord(sessionId) {
  if (!sessionId) return
  for (const scope of connectionCacheReadKeys('history')) void window.DshHistory.cacheRemove(scope,sessionId)
  state.sessions = state.sessions.filter(session => session?.sessionId !== sessionId)
  state.byId.delete(sessionId)
  state.pendingProjections.delete(sessionId)
  state.sessionActivity.delete(sessionId)
  state.pendingPrompts.delete(sessionId)
  delete state.queues[sessionId]
  delete state.jobs[sessionId]
  LS.del(historyCacheScope()) // Also discard the obsolete monolithic cache.
  writeSessionCache(state.sessions)
}

function proj(s, key, d) { return s?.projections?.values?.[key] ?? d }
function optionalPluginConfig(connection = captureConnection()) {
  return { connection, getPins: () => LS.get('remoteShortcutsV1', '[]'),
    setPins: value => LS.set('remoteShortcutsV1', value), presets: () => readPresets(), valid: connection.valid, url: path => connection.server + path,
    headers: { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() } }
}
function availableInsightTabs(capabilities, session) {
  const context = capabilities.context
  return [...(context ? ['context'] : []), ...(capabilities.cost ? ['cost'] : [])]
}
async function refreshInsightEntry() {
  const control = $('btn-insights'), id = state.current, connection = captureConnection()
  if (!control || !id || !connection.token || !window.DshExtensions) { control?.classList.add('hidden'); return }
  const capabilities = await window.DshExtensions.getCapabilities(optionalPluginConfig(connection))
  if (!connection.valid() || state.current !== id) return
  const tabs = availableInsightTabs(capabilities, state.byId.get(id))
  control.classList.toggle('hidden', !tabs.length)
  const label = t(tabs.length === 2 ? 'insights.title' : tabs[0] === 'cost' ? 'insights.costTitle' : 'insights.contextTitle')
  control.textContent = label; control.title = label; control.setAttribute('aria-label', label)
}
async function openInsights(tab = 'context', fullPage = false) {
  const connection = captureConnection(), id = state.current
  const capabilities = await window.DshExtensions.getCapabilities(optionalPluginConfig(connection))
  if (!connection.valid() || state.current !== id || !id) return
  const allowedTabs = availableInsightTabs(capabilities, state.byId.get(id))
  if (!allowedTabs.length) { void refreshInsightEntry(); return }
  window.DshInsights?.close()
  const view = fullPage ? getConversationView() : null, wasPaused = view?.paused
  view?.pause()
  window.DshInsights?.open({ tab, fullPage, allowedTabs, connection, url: path => connection.server + path,
    getSession: () => state.byId.get(state.current), getTitle: () => sessionTitleValue(state.byId.get(state.current)),
    onFullPage: selected => void openInsights(selected, true),
    onClose: () => { if (view && !wasPaused && connection.valid() && state.current === id) view.resume() } })
}
function hydrateSessionProjections(sessionId, projections) {
  const s = state.byId.get(sessionId)
  if (!s || !projections || typeof projections !== 'object') return
  const incomingSeq = Number(projections.asOfSeq) || 0
  const current = s.projections || { asOfSeq: 0, values: {} }
  if (projections.kind === 'cached' && current.kind === 'sequenced') return
  if (current.kind === 'cached' || projections.kind === 'cached') {
    s.projections = { ...projections, asOfSeq: incomingSeq, kind: projections.kind || 'sequenced', values: { ...(current.values || {}), ...(projections.values || {}) } }
    return
  }
  const currentSeq = Number(current.asOfSeq) || 0
  if (incomingSeq < currentSeq) return
  s.projections = {
    kind: projections.kind || current.kind || 'sequenced',
    asOfSeq: Math.max(currentSeq, incomingSeq),
    values: { ...(current.values || {}), ...(projections.values || {}) }
  }
}
function applyPendingProjections() {
  for (const [sessionId, projections] of state.pendingProjections) {
    if (!state.byId.has(sessionId)) continue
    hydrateSessionProjections(sessionId, projections)
    state.pendingProjections.delete(sessionId)
  }
}
function applyProjection(sessionId, key, value, seq) {
  const s = state.byId.get(sessionId)
  if (!s) {
    const pending = state.pendingProjections.get(sessionId) || { asOfSeq: 0, values: {} }
    pending.values[key] = value
    pending.asOfSeq = Math.max(pending.asOfSeq || 0, seq || 0)
    state.pendingProjections.set(sessionId, pending)
    return
  }
  if (s.projections?.kind === 'cached') s.projections = { kind: 'sequenced', asOfSeq: 0, values: { ...(s.projections.values || {}) } }
  const currentSeq = Number(s.projections?.asOfSeq) || 0
  if (seq && seq < currentSeq) return
  s.projections = s.projections || { asOfSeq: 0, values: {} }
  s.projections.values = s.projections.values || {}
  s.projections.values[key] = value
  s.projections.asOfSeq = Math.max(currentSeq, seq || 0)
  if (state.current === sessionId) { renderSessionTitle(); renderSessionCards() }
  if (['title', 'goal', 'todos', 'plan', 'sessionListMetadata'].includes(key)) scheduleRefresh()
  else renderSessions()
}
function setSessionRecovery(status, error = '') {
  state.sessionRecovery = { status, error: String(error || '') }
  if (state.current) { renderSessionSub(); updateSessionStatus() }
}
function recoveryLabel() {
  const status = state.sessionRecovery.status
  if (status === 'loading' || status === 'resuming') return t('session.recovering')
  if (status === 'cached') return t('session.recoveryCached')
  if (status === 'error') return t('session.recoveryFailed')
  return ''
}
function resyncCurrentSession() {
  if (!state.current) return Promise.resolve()
  return loadHistory(true).then(() => {
    if (state.current) { renderSessionCards(); renderSessionSub(); updateCancelBtn(); updateSessionStatus() }
  })
}
// Coalesce activity/status signals, including signals received during a history read.
function scheduleSessionSync(sessionId = state.current, delay = 250) {
  if (!sessionId || sessionId !== state.current) return
  const history = state.history, connection = captureConnection()
  if (history.syncTimer) return
  delay = Math.max(delay, 2000 - (Date.now() - (history.lastSyncAt || 0)))
  history.syncTimer = setTimeout(() => {
    history.syncTimer = null
    if (!connection.valid() || state.current !== sessionId || state.history !== history) return
    if (history.loading) { scheduleSessionSync(sessionId, 500); return }
    void resyncCurrentSession().catch(() => {})
  }, delay)
}
function sessionSyncTick() {
  if (document.visibilityState === 'visible' && state.token && navigator.onLine !== false &&
      state.current && !state.history.loading && Date.now() - (state.history.lastSyncAt || 0) >= 15000) scheduleSessionSync(state.current, 0)
}
function rememberRuntimeError(sessionId, message) {
  if (!sessionId) return
  state.runtimeErrors ||= new Map()
  state.runtimeErrors.set(sessionId, String(message || ''))
  if (state.runtimeErrors.size > 100) state.runtimeErrors.delete(state.runtimeErrors.keys().next().value)
  if (sessionId === state.current) { renderHistory(); scheduleSessionSync(sessionId) }
}
function resyncAfterStreamOpen() {
  if (typeof hostSchedule !== 'undefined') void hostSchedule?.refresh(true)
  if (!state.current || Date.now() - state.lastStreamResyncAt < 1200) return
  state.lastStreamResyncAt = Date.now()
  if (typeof hostQueue !== 'undefined') hostQueue?.reconnect()
  scheduleSessionSync(state.current, 0)
}
function sessionTitleValue(s) {
  const value = proj(s, 'title', '')
  return value == null ? '' : String(value).trim()
}
function hasSessionTitle(s) { return !!sessionTitleValue(s) }
function titleOf(s) { return sessionTitleValue(s) || (s?.sessionId ? t('session.untitled') : t('session.unknown')) }
function sessionLabelOf(s) {
  const title = titleOf(s)
  if (!s?.sessionId || hasSessionTitle(s)) return title
  return `${title} · ${String(s.sessionId).slice(-8)}`
}
function short(id) { return '…' + String(id).slice(-8) }
function isTopLevelSession(session) {
  // Ordinary forks also carry parentSessionId; only explicit subagents leave the main list.
  return !!session && session.origin !== 'subagent'
}
// DSH marks sessions created via "new session" but never prompted as blank and hides
// them in its own UI; keep the same semantics here so they do not occupy the list,
// the workspace tree or the home stats.
function isVisibleSession(session) { return isTopLevelSession(session) && !session?.blank }
function topLevelSessions() { return state.sessions.filter(isVisibleSession) }
const GOAL_TERMINAL_PHASES = new Set(['complete', 'cleared'])
function isGoalTerminal(goal) {
  return !!goal && GOAL_TERMINAL_PHASES.has(goal.phase)
}
function goalOf(s) {
  const p = proj(s, 'goal')
  if (!p) return null
  return p.goal && typeof p.goal === 'object' ? p.goal : p
}
const COLLAPSED_GOALS_KEY = 'dshCollapsedGoalsV1'
function collapsedGoals() {
  try {
    const value = JSON.parse(LS.get(COLLAPSED_GOALS_KEY, '[]'))
    return Array.isArray(value) ? value.filter(item => item && typeof item.sessionId === 'string' && typeof item.goalId === 'string') : []
  } catch { return [] }
}
function goalDisplayId(goal) { return String(goal?.id || '__current__') }
function isGoalCollapsed(sessionId, goal) {
  const goalId = goalDisplayId(goal)
  return collapsedGoals().some(item => item.sessionId === sessionId && item.goalId === goalId)
}
function setGoalCollapsed(sessionId, goal, collapsed) {
  const goalId = goalDisplayId(goal)
  const next = collapsedGoals().filter(item => item.sessionId !== sessionId)
  if (collapsed) next.push({ sessionId, goalId })
  LS.set(COLLAPSED_GOALS_KEY, JSON.stringify(next.slice(-100)))
}

function updatePendingBadge() {
  const pending = state.approvals.length + state.questions.length
  const value = $('more-pending')
  if (value) value.textContent = pending ? pending + (I18N.lang === 'en' ? ' pending' : ' 项待处理') : ''
  for (const id of ['nav-pending', 'group-drawer-pending', 'quick-pending']) {
    const badge = $(id)
    if (!badge) continue
    badge.classList.toggle('hidden', pending === 0)
    badge.textContent = pending || ''
  }
}

/* ---------------- 工作台与归档会话 ---------------- */
function wbPathKey(p) {
  // 缓存挂在函数自身上：tests/workspace-membership.test.js 只截取本函数体
  // 到 vm 里执行，声明在函数外会拿不到。
  const cache = wbPathKey.cache || (wbPathKey.cache = new Map())
  const raw = String(p || '')
  const cached = cache.get(raw)
  if (cached !== undefined) return cached
  let value = raw.replace(/\\/g, '/').replace(/\/+/g, '/')
  if (value.length > 1) value = value.replace(/\/+$/, '')
  const windows = /^[A-Za-z]:\//.test(value) || /Windows/i.test(navigator.platform || navigator.userAgent || '')
  const result = windows ? value.toLowerCase() : value
  if (cache.size >= 4000) cache.clear()
  cache.set(raw, result)
  return result
}
function wbBaseName(p) {
  const value = String(p || '').replace(/[\\/]+$/, '')
  return value.split(/[\\/]/).pop() || value
}
function wbStrictInside(pathValue, rootValue) {
  const pathKey = wbPathKey(pathValue)
  const rootKey = wbPathKey(rootValue)
  if (!pathKey || !rootKey || pathKey === rootKey) return false
  return pathKey.startsWith(rootKey.endsWith('/') ? rootKey : rootKey + '/')
}
function wbJoin(root, name) {
  const raw = String(root || '')
  const separator = raw.includes('\\') ? '\\' : '/'
  return raw.replace(/[\\/]+$/, '') + separator + String(name || '')
}
function workbenchRoot() {
  return state.wb?.bound && state.wb.path ? state.wb.path : ''
}
const WORKSPACE_UNGROUPED = '__ungrouped__'
function workspaceItems() {
  return (state.wbProjects || []).filter(w => w && typeof w.workspaceId === 'string' && w.workspaceId && typeof w.path === 'string' && w.path)
}
const WORKBENCH_ORDER_CACHE_KEY = 'workbenchOrderV1'
function workbenchOrderScope() { return String(state.server || location.origin || 'default') }
function workbenchOrderStore() {
  const value = cacheRead(WORKBENCH_ORDER_CACHE_KEY, {})
  if (!value || typeof value !== 'object') return { scopes: {} }
  if (!value.scopes || typeof value.scopes !== 'object') value.scopes = {}
  return value
}
function workbenchOrderScopeValue() {
  const store = workbenchOrderStore()
  const key = workbenchOrderScope()
  if (!store.scopes[key] || typeof store.scopes[key] !== 'object') store.scopes[key] = {}
  return { store, value: store.scopes[key] }
}
function orderedItems(items, ids, getId) {
  const source = Array.isArray(items) ? items : []
  const byId = new Map(source.map(item => [String(getId(item)), item]))
  const result = []
  const used = new Set()
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = String(id)
    const item = byId.get(key)
    if (item && !used.has(key)) { result.push(item); used.add(key) }
  }
  for (const item of source) {
    const key = String(getId(item))
    if (!used.has(key)) { result.push(item); used.add(key) }
  }
  return result
}
function orderedWorkspaceItems(items) {
  const { value } = workbenchOrderScopeValue()
  return orderedItems(items, value.workspaceIds, item => item.workspaceId)
}
function orderedWorkspaceSessions(workspaceId, items, value = workbenchOrderScopeValue().value, pinned = new Set(state.wbPinned || [])) {
  const ordered = orderedItems(items, value.sessionIds?.[String(workspaceId)], item => item.sessionId)
  // Host pinning outranks the client-side manual order in every grouped view.
  return ordered.sort((a, b) => Number(pinned.has(b.sessionId)) - Number(pinned.has(a.sessionId)))
}
function saveWorkbenchOrder(mutator) {
  const { store, value } = workbenchOrderScopeValue()
  mutator(value)
  cacheWrite(WORKBENCH_ORDER_CACHE_KEY, store)
}
function commitWorkspaceOrder(order) {
  saveWorkbenchOrder(value => { value.workspaceIds = order.map(String) })
  renderWorkbench()
  toast(t('wb.orderSaved'), 'ok')
}
function commitWorkspaceSessionOrder(workspaceId, order) {
  if (!workspaceId) return
  saveWorkbenchOrder(value => {
    value.sessionIds ||= {}
    value.sessionIds[String(workspaceId)] = order.map(String)
  })
  renderWorkbench()
  toast(t('wb.orderSaved'), 'ok')
}
function workspaceById(workspaceId) {
  return workspaceItems().find(w => w.workspaceId === workspaceId) || null
}
function workspaceOwnsSession(workspace, session) {
  if (!workspace || !session?.sessionId) return false
  if (String(session.workspaceId || '') === workspace.workspaceId) return true
  if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.some(id => String(id) === String(session.sessionId))) return true
  const cwdKey = wbPathKey(sessionCwd(session))
  const workspaceKey = wbPathKey(workspace.path)
  return !!cwdKey && !!workspaceKey && (cwdKey === workspaceKey || cwdKey.startsWith(workspaceKey.endsWith('/') ? workspaceKey : workspaceKey + '/'))
}
function workspaceForSession(session) {
  if (!session) return null
  return workspaceItems().find(workspace => workspaceOwnsSession(workspace, session)) || null
}
// Index a single render only. Match the first workspace in host order, even
// when a parent directory precedes a more specific path or an explicit ID.
function sessionWorkspaceResolver(workspaces) {
  const ids = new Map(), members = new Map(), roots = new Map(), resolved = new Map()
  const first = (map, key, i) => { if (key && !map.has(key)) map.set(key, i) }
  workspaces.forEach((w, i) => {
    first(ids, w.workspaceId, i)
    first(roots, wbPathKey(w.path), i)
    if (Array.isArray(w.sessionIds)) for (const id of w.sessionIds) first(members, String(id), i)
  })
  return session => {
    if (!session?.sessionId || !workspaces.length) return null
    if (resolved.has(session)) return resolved.get(session)
    let index = Math.min(ids.get(String(session.workspaceId || '')) ?? Infinity, members.get(String(session.sessionId)) ?? Infinity)
    const cwd = wbPathKey(sessionCwd(session))
    if (cwd.startsWith('/')) index = Math.min(index, roots.get('/') ?? Infinity)
    for (let end = cwd.length; end > 0 && index !== 0; end = cwd.lastIndexOf('/', end - 1)) {
      index = Math.min(index, roots.get(cwd.slice(0, end)) ?? Infinity)
    }
    const project = workspaces[index] || null
    resolved.set(session, project)
    return project
  }
}
function workspaceName(workspace) {
  return String(workspace?.title || wbBaseName(workspace?.path) || workspace?.path || '').trim()
}
function workspaceOptionLabel(workspace) {
  const name = workspaceName(workspace)
  return workspace.path && workspace.path !== name ? `${name} — ${workspace.path}` : name
}
function workspaceOptionsHtml({ all = false, ungrouped = false, root = false, selected = '' } = {}) {
  const rows = []
  if (all) rows.push({ id: '', label: t('workspace.all') })
  if (root) {
    const roots = state.fs.roots.length ? state.fs.roots : ['']
    roots.forEach((rootPath, index) => rows.push({
      id: index === 0 ? '' : `__fs_root__:${index}`,
      label: rootPath && roots.length > 1 ? `${t('fs.root')} — ${rootPath}` : t('fs.root'),
    }))
  }
  for (const workspace of workspaceItems()) rows.push({ id: workspace.workspaceId, label: workspaceOptionLabel(workspace), name: workspaceName(workspace) })
  if (ungrouped) rows.push({ id: WORKSPACE_UNGROUPED, label: t('workspace.ungrouped') })
  return rows.map(row => `<option value="${esc(row.id)}"${row.name ? ` data-workspace-name="${esc(row.name)}"` : ''}${row.id === selected ? ' selected' : ''}>${esc(row.label)}</option>`).join('')
}
function renderWorkspaceNavigation() {
  const items = workspaceItems()
  if (state.workspaceFilter !== WORKSPACE_UNGROUPED && state.workspaceFilter && !workspaceById(state.workspaceFilter)) {
    state.workspaceFilter = ''
    LS.del('workspaceFilterV1')
  }
  const sessionSelect = $('session-workspace-filter')
  if (sessionSelect) {
    sessionSelect.innerHTML = workspaceOptionsHtml({ all: true, ungrouped: true, selected: state.workspaceFilter })
    enhanceCustomSelect(sessionSelect)
    const picker = $('phone-workspace-picker')
    if (picker) picker.textContent = sessionSelect.selectedOptions?.[0]?.textContent || t('workspace.all')
  }
  const selectedWorkspace = workspaceById(state.workspaceFilter)
  const pathBox = $('session-workspace-path')
  const scope = $('workspace-scope')
  if (scope) scope.textContent = selectedWorkspace ? workspaceName(selectedWorkspace) : sessionSelect?.selectedOptions?.[0]?.textContent || t('workspace.all')
  if (pathBox) pathBox.textContent = selectedWorkspace?.path || ''
  const filesButton = $('session-workspace-files')
  if (filesButton) filesButton.disabled = !selectedWorkspace

  if (state.fs.workspaceId && !workspaceById(state.fs.workspaceId)) {
    state.fs.workspaceId = ''
    LS.del('fsWorkspaceIdV1')
  }
  const fsSelect = $('fs-workspace')
  if (fsSelect) {
    const selected = state.fs.workspaceId || (state.fs.rootIndex > 0 ? `__fs_root__:${state.fs.rootIndex}` : '')
    fsSelect.innerHTML = workspaceOptionsHtml({ root: true, selected })
    enhanceCustomSelect(fsSelect)
  }
  if ($('modal-new-session') && !$('modal-new-session').classList.contains('hidden')) renderNewSessionWorkspace()
  return items
}
async function refreshWorkbench({ discover = false } = {}) {
  const connection = captureConnection(), request = ++workbenchRequest
  const valid = () => connection.valid() && request === workbenchRequest
  const sharedRead = (name, read) => window.DshNetwork?.shareRead ? window.DshNetwork.shareRead(JSON.stringify([connection.server, connection.token, connection.generation, name]), read) : read()
  if (!state.token) return
  const workspaceRead = sharedRead('workspace.list', () => connection.valid() ? rpc('workspace.list', {}) : null).catch(() => null)
  try {
    const target = apiUrl('/workbench')
    const res = await sharedRead('workbench', async () => {
      if(!connection.valid())return {ok:false,value:null}
      const response = await fetch(target, {
        headers: { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() }, signal: AbortSignal.timeout(10000)
      })
      return { ok: response.ok, value: await response.json().catch(() => null) }
    })
    if (!valid()) return
    if (res.ok) {
      const value = res.value
      if (!valid()) return
      if (value && typeof value.bound === 'boolean') state.wb = value
    }
  } catch {}
  if (!valid()) return
  try {
    const value = await workspaceRead
    if (!valid()) return
    if (value) state.wbProjects = Array.isArray(value.items) ? value.items : []
    if (value) globalThis.DshDeviceHub?.workspacesReady()
    if (value) state.wbArchived = Array.isArray(value.archivedSessionIds) ? value.archivedSessionIds : []
    if (value) state.wbPinned = Array.isArray(value.pinnedSessionIds) ? value.pinnedSessionIds : []
  } catch {
    if (!valid()) return
    state.wbProjects = []
    state.wbArchived = []
    state.wbPinned = []
  }
  // 以磁盘实际目录为准同步工作台项目：删除目录后不再残留，新增子目录自动收纳。
  if (discover && state.wb?.bound && state.wb.path) {
    try {
      const listRes = await fetch(fsApiUrl('/list', { path: state.wb.path }), { headers: fsHeaders() })
      if (!valid()) return
      if (listRes.ok) {
        const listData = await listRes.json().catch(() => ({}))
        if (!valid()) return
        if (Array.isArray(listData.entries)) {
          const diskDirs = new Set(listData.entries.filter(e => e.type === 'dir').map(e => wbPathKey(wbJoin(state.wb.path, e.name))))
          // 工作台只管理自己根目录下的项目；DSH 中位于其他路径的工作区必须保留，
          // 否则手机的工作区选择器会因绑定了工作台而丢失条目。
          state.wbProjects = state.wbProjects.filter(w => !wbStrictInside(w.path, state.wb.path) || diskDirs.has(wbPathKey(w.path)))
          const have = new Set(state.wbProjects.map(w => wbPathKey(w.path)))
          for (const entry of listData.entries) {
            if (entry.type !== 'dir') continue
            const projectPath = wbJoin(state.wb.path, entry.name)
            if (have.has(wbPathKey(projectPath))) continue
            if (!valid()) return
            try {
              const created = await rpc('workspace.create', { path: projectPath })
              if (!valid()) return
              if (created?.workspace) { state.wbProjects.push(created.workspace); have.add(wbPathKey(projectPath)) }
            } catch {}
            if (!valid()) return
          }
        }
      }
    } catch {}
    if (!valid()) return
  }
  renderWorkspaceNavigation()
  renderWorkbench()
  renderSessions()
  if (typeof sessionManager !== 'undefined') sessionManager?.hydrate?.()
}
function renderWorkbench() {
  const bar = $('workbench-bar')
  if (!bar) return
  const bound = !!state.wb?.bound && !!state.wb.path
  const toggle = $('wb-toggle')
  const panel = $('wb-panel')
  bar.classList.toggle('bound', bound)
  bar.classList.toggle('unbound', !bound)
  if (!bound) {
    $('wb-label').textContent = t('wb.unbound')
    toggle.setAttribute('aria-expanded', 'false')
    panel.classList.add('hidden')
    panel.innerHTML = ''
    return
  }
  $('wb-label').textContent = t('wb.bound', { title: state.wb.title || wbBaseName(state.wb.path) })
  toggle.setAttribute('aria-expanded', state.wbOpen ? 'true' : 'false')
  panel.classList.toggle('hidden', !state.wbOpen)
  if (!state.wbOpen) { panel.innerHTML = ''; return }
  const projects = orderedWorkspaceItems(state.wbProjects.filter(w => wbStrictInside(w.path, workbenchRoot())))
  if (!projects.length) {
    panel.innerHTML = `<div class="wb-empty">${esc(t('wb.noProjects'))}</div>`
    return
  }
  const archivedSet = new Set(state.wbArchived || [])
  const projectHtml = projects.map(w => {
    const id = String(w.workspaceId || '')
    const open = !!state.wbOpenProjects[id]
    const sessions = orderedWorkspaceSessions(id, (w.sessionIds || []).map(sid => state.byId.get(sid)).filter(isVisibleSession).filter(s => !archivedSet.has(s.sessionId)))
    const body = open ? `<div class="wb-sessions">${sessions.length ? sessions.map(s => `
      <div class="session-swipe" data-session-swipe data-id="${esc(s.sessionId)}" role="button" tabindex="0" aria-label="${esc(sessionLabelOf(s))}">
        <button class="wb-session" type="button" data-wb-session="${esc(s.sessionId)}" data-motion-key="${esc(s.sessionId)}">
          <span class="wb-session-drag-handle" data-reorder-handle aria-hidden="true">⠿</span>
          <span class="wb-session-title">${esc(sessionLabelOf(s))}</span>
          <span class="wb-session-meta">${s.running ? esc(t('sessions.running')) : esc(fmtTime(sessionSortTime(s)))}</span>
        </button>
        <button type="button" class="sc-archive-btn" data-archive-session="${esc(s.sessionId)}">${esc(t('session.archive'))}</button>
      </div>`).join('') : `<div class="wb-empty">${esc(t('wb.noSessions'))}</div>`}</div>` : ''
    return `<div class="wb-project ${open ? 'open' : ''}" data-wb-project="${esc(id)}" data-motion-key="${esc(id)}">
      <div class="wb-project-head">
        <span class="wb-drag-handle" data-reorder-handle aria-hidden="true">⠿</span>
        <span class="wb-chevron" aria-hidden="true">${open ? '▾' : '▸'}</span>
        <span class="wb-project-title">${esc(w.title || wbBaseName(w.path) || w.path)}</span>
        <button class="mini-btn wb-new" type="button" data-wb-new="${esc(id)}">${esc(t('wb.newSession'))}</button>
      </div>${body}
    </div>`
  }).join('')
  if (window.DshMotion?.relayout) {
    window.DshMotion.relayout(panel, '.wb-project', () => { panel.innerHTML = projectHtml })
  } else panel.innerHTML = projectHtml
  window.DshMotion?.list(panel, '.wb-session')
  window.DshMotion?.bindLongPressReorder(panel, '.wb-project', {
    handleSelector: '.wb-project-head',
    excludeSelector: '[data-wb-new]',
    onCommit: ({ order }) => commitWorkspaceOrder(order)
  })
  window.DshMotion?.bindLongPressReorder(panel, '.session-swipe', {
    groupSelector: '.wb-project',
    handleSelector: '.wb-session',
    onCommit: ({ item, order }) => commitWorkspaceSessionOrder(item.closest('[data-wb-project]')?.dataset.wbProject, order)
  })
}

function sessionCwd(s) { return typeof s?.cwd === 'string' ? s.cwd.trim() : '' }
function sessionWorkspaceLabel(s, workspace = workspaceForSession(s)) {
  return workspace?.path || sessionCwd(s) || t('sessions.workspaceUnknown')
}
function sessionWorkspaceName(s, workspace = workspaceForSession(s)) {
  return workspace ? workspaceName(workspace) : workspaceDisplayName(sessionWorkspaceLabel(s, workspace))
}
function workspaceDisplayName(label) {
  const value = String(label || '').trim()
  if (!value || value === t('sessions.workspaceUnknown')) return value || t('sessions.workspaceUnknown')
  const clean = value.replace(/[\\/]+$/, '')
  const parts = clean.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || value
}
function sessionSortTime(s) {
  return Math.max(Number(state.sessionTurnTimes[s?.sessionId]) || 0, Number(s?.updatedAt) || 0, Number(s?.createdAt) || 0)
}
function noteSessionTurnTime(sessionId, eventOrTime) {
  const raw = typeof eventOrTime === 'object' ? eventOrTime?.time : eventOrTime
  const time = Number(raw) > 0 ? Number(raw) : Date.now()
  if (!sessionId || !Number.isFinite(time)) return
  state.sessionTurnTimes[sessionId] = Math.max(Number(state.sessionTurnTimes[sessionId]) || 0, time)
}
function sessionWorkspaceOrderKey(s, workspace) {
  return String(workspace?.workspaceId || 'path:' + (sessionWorkspaceLabel(s, workspace) || WORKSPACE_UNGROUPED))
}
function commitWorkspaceGroupOrder(order) {
  saveWorkbenchOrder(value => { value.workspaceIds = order.map(String) })
  renderSessions()
  renderWorkbench()
  toast(t('wb.orderSaved'), 'ok')
}
function sortedSessions() {
  const items = topLevelSessions()
  const pinned = new Set(state.wbPinned || [])
  const pinRank = session => pinned.has(session.sessionId) ? 0 : 1
  if (state.sessionSort === 'workspace') {
    const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare
    return items.sort((a, b) => {
      const byPin = pinRank(a) - pinRank(b)
      if (byPin) return byPin
      const aw = sessionCwd(a) || '\uffff'
      const bw = sessionCwd(b) || '\uffff'
      const byWorkspace = compare(aw, bw)
      return byWorkspace || (sessionSortTime(b) - sessionSortTime(a))
    })
  }
  return items.sort((a, b) => pinRank(a) - pinRank(b) || sessionSortTime(b) - sessionSortTime(a))
}
let listRenderTimer = 0
// 事件流里每个 turn/tool/reasoning 帧都会改状态；合并成 120ms 一次的尾随渲染，
// 避免列表与总览在隐藏时反复重建。
function scheduleListRender() {
  if (listRenderTimer) return
  listRenderTimer = setTimeout(() => {
    listRenderTimer = 0
    renderSessions()
    renderOverview()
  }, 120)
}

function renderSessions() {
  globalThis.DshDeviceHub?.capture()
  const list = $('session-list')
  const allItems = sortedSessions()
  const resolveWorkspace = sessionWorkspaceResolver(workspaceItems())
  const filter = state.workspaceFilter && state.workspaceFilter !== WORKSPACE_UNGROUPED ? workspaceById(state.workspaceFilter) : null
  const approvals = new Set(state.approvals.map(a => a.sessionId))
  const questions = new Set(state.questions.map(q => q.sessionId))
  const archivedSet = new Set(state.wbArchived || [])
  const pinnedSet = new Set(state.wbPinned || [])
  const seen = new Set()
  const visible = allItems.filter(s => {
    if (seen.has(s.sessionId)) return false
    seen.add(s.sessionId)
    if (!state.workspaceFilter) return true
    if (state.workspaceFilter === WORKSPACE_UNGROUPED) return !resolveWorkspace(s)
    return workspaceOwnsSession(filter, s)
  })
  const archived = visible.filter(s => archivedSet.has(s.sessionId))
  const main = visible.filter(s => !archivedSet.has(s.sessionId))
  const showArchived = LS.get('showArchivedV1', '0') === '1'
  const renderSession = s => {
      const project = resolveWorkspace(s)
      const workspace = sessionWorkspaceLabel(s, project)
      const workspaceTitle = sessionWorkspaceName(s, project)
      const title = sessionLabelOf(s)
      const isPinned = pinnedSet.has(s.sessionId)
      const goal = goalOf(s)
      const approval = approvals.has(s.sessionId)
      const question = questions.has(s.sessionId)
      const pending = approval || question ? 'pending' : ''
      const queueN = (state.queues[s.sessionId] || []).filter(i => i.placement === 'queued').length
      const activity = [pending && (approval && !question
        ? (I18N.lang === 'en' ? 'Approval' : '待审批') : t('sessions.statPending')), s.running && t('sessions.running')].filter(Boolean).join(' · ')
      const badge = goal ? `<span class="sc-badge ${goal.phase === 'active' ? 'goal-active' : ''}">${esc(t('sessions.goalBadge', { phase: goal.phase || '?' }))}</span>` : ''
      const queueBadge = queueN ? `<span class="sc-badge">${esc(t('sessions.queueBadge', { n: queueN }))}</span>` : ''
      const archiveButton = archivedSet.has(s.sessionId)
        ? `<button type="button" class="sc-archive-btn" data-unarchive-session="${esc(s.sessionId)}">${esc(t('session.unarchive'))}</button>`
        : `<button type="button" class="sc-archive-btn" data-archive-session="${esc(s.sessionId)}">${esc(t('session.archive'))}</button>`
      return `<div class="session-swipe" data-session-swipe data-id="${esc(s.sessionId)}" role="button" tabindex="0" aria-label="${esc([title, activity].filter(Boolean).join(' · '))}">
        <div class="session-card ${state.current === s.sessionId ? 'current' : ''}">
        <div class="sc-title">${isPinned ? '<span class="sc-pin" role="img" aria-label="' + esc(t('sessions.pinned')) + '"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 3 7 7-3 1-4 4-1 4-8-8 4-1 4-4zM9 15l-6 6"/></svg></span> ' : ''}${esc(title)}</div>
        <div class="sc-meta">
          <span class="sc-context">
            ${activity ? `<span class="sc-activity ${pending || 'running'}">${esc(activity)}</span>` : ''}
            <span class="sc-workspace" title="${esc(workspace)}">${esc(workspaceTitle)}</span>
          </span>
          <span class="sc-time">${document.body.classList.contains('phone-portrait') ? phoneDate(sessionSortTime(s)) : fmtTime(sessionSortTime(s))}</span>
        </div>
        ${badge || queueBadge ? `<div class="sc-status">${badge}${queueBadge}</div>` : ''}
        <span class="sc-arrow" aria-hidden="true"><span class="wide-only">›</span><svg class="portrait-only" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"><path d="M9 5l7 7-7 7"/></svg></span>
        </div>
        ${archiveButton}
      </div>`
  }
  function* renderItems(items, section) {
    const row = (session, parent) => ({ key: 'row:' + session.sessionId, parent, html: renderSession(session) })
    if (state.sessionSort !== 'workspace') {
      for (const session of items) yield row(session)
      return
    }
    const groups = []
    const byKey = new Map()
    for (const session of items) {
      const project = resolveWorkspace(session)
      const key = sessionWorkspaceOrderKey(session, project)
      let group = byKey.get(key)
      if (!group) {
        group = { key, label: sessionWorkspaceName(session, project), path: sessionWorkspaceLabel(session, project), items: [] }
        byKey.set(key, group)
        groups.push(group)
      }
      group.items.push(session)
    }
    const { value } = workbenchOrderScopeValue()
    for (const group of orderedItems(groups, value.workspaceIds, group => group.key)) {
      const key = section + ':' + group.key
      yield { key, html: `<div class="session-workspace-group" data-workspace-group="${esc(group.key)}" data-motion-key="${esc(group.key)}">
      <div class="session-group-label" data-reorder-handle title="${esc(group.path)}"><span class="session-group-drag-handle" aria-hidden="true">⠿</span><span class="session-group-icon" aria-hidden="true">⌂</span><span class="session-group-name">${esc(group.label)}</span></div></div>` }
      for (const session of orderedWorkspaceSessions(group.key, group.items, value, pinnedSet)) yield row(session, key)
    }
  }
  function* rows() {
    yield* renderItems(main, 'main')
    if (archived.length) {
      yield { key: 'divider', html: `<button class="archived-toggle" type="button" data-archived-toggle>${esc(showArchived ? t('wb.archivedShown') : t('wb.archivedHidden'))}</button>` }
      if (showArchived) yield* renderItems(archived, 'archived')
    } else if (!main.length) yield { key: 'empty', html: `<div class="empty">${esc(t('home.empty'))}</div>` }
  }
  if (renderSessionRows(list, rows(), main.length + (showArchived ? archived.length : 0))) {
    window.DshMotion?.bindLongPressReorder(list, '.session-workspace-group', {
      handleSelector: '.session-group-label',
      onCommit: ({ order }) => commitWorkspaceGroupOrder(order)
    })
    window.DshMotion?.bindLongPressReorder(list, '.session-swipe', {
      groupSelector: '.session-workspace-group',
      handleSelector: '.session-card',
      onCommit: ({ item, order }) => commitWorkspaceSessionOrder(item.closest('[data-workspace-group]')?.dataset.workspaceGroup, order)
    })
  }
  list.classList.toggle('workspace-sorted', state.sessionSort === 'workspace')
  const sort = $('session-sort')
  if (sort) sort.value = state.sessionSort
  const running = allItems.filter(s => s.running).length
  const pending = state.approvals.length + state.questions.length
  const stats = `
    <div class="stat running"><div class="v">${running}</div><div class="k">${t('sessions.statRunning')}</div></div>
    <div class="stat pending"><div class="v">${pending}</div><div class="k">${t('sessions.statPending')}</div></div>
    <div class="stat ctx"><div class="v">${visible.length}</div><div class="k">${t('sessions.statTotal')}</div></div>`
  const strip = $('stat-strip')
  if (strip.__renderedHtml !== stats) { strip.innerHTML = stats; strip.__renderedHtml = stats }
  updatePendingBadge()
  renderGroupDrawerSessions()
}

// Keep the complete model available for clicks/search, but only format and
// parse the cards that will be mounted in this frame. A refresh can supersede
// a partially mounted list without tearing down its visible prefix.
function renderSessionRows(list, rows, total) {
  const generation = connectionGeneration
  const previous = list.__sessionRows
  if (previous?.frame) cancelAnimationFrame(previous.frame)
  const sameHost = previous?.generation === generation
  const old = sameHost ? previous.nodes : new Map()
  const job = list.__sessionRows = { generation, nodes: new Map(), count: 0 }
  const native = window.Capacitor?.isNativePlatform?.()
  const limit = native ? Math.max(10, sameHost ? previous.count : 0) : Infinity
  const batch = size => {
    const parts = []
    for (let cards = 0; cards < size;) {
      const { value: part, done } = rows.next()
      if (done) break
      if (part.key.startsWith('row:')) { cards++; job.count++ }
      parts.push(part)
    }
    return parts
  }
  const first = batch(total > limit ? limit : Infinity)
  let changed = old.size !== first.length
  for (const [index, part] of first.entries()) {
    const prior = old.get(part.key)
    if (prior?.html === part.html) part.node = prior.node
    part.index = index
    if (!part.node || prior.index !== index || prior.parent !== part.parent) changed = true
    job.nodes.set(part.key, part)
  }
  const mount = (parts, append) => {
    const template = document.createElement('template')
    template.innerHTML = parts.filter(part => !part.node).map(part => part.html).join('')
    const last = new Map()
    for (const part of parts) {
      if (!part.node) part.node = template.content.removeChild(template.content.firstElementChild)
      const parent = part.parent ? job.nodes.get(part.parent).node : list
      // A workspace shell already contains its label.
      const previousNode = last.get(parent) || (part.parent && parent.firstElementChild)
      const cursor = append ? null : previousNode ? previousNode.nextElementSibling : parent.firstElementChild
      if (cursor !== part.node) parent.insertBefore(part.node, cursor)
      last.set(parent, part.node)
    }
  }
  if (changed) {
    const patch = () => {
      if (!sameHost) list.replaceChildren()
      for (const [key, prior] of old) if (job.nodes.get(key)?.node !== prior.node) prior.node.remove()
      mount(first, false)
    }
    // This layout disables row animation. Measuring every card before a
    // partial patch would still force synchronous layout in the WebView.
    const animate = !native || (job.count === total && !document.body.classList.contains('workflow-v8'))
    if (animate && window.DshMotion?.relayout) window.DshMotion.relayout(list, '.session-swipe', patch)
    else patch()
  }
  const more = () => {
    if (list.__sessionRows !== job || generation !== connectionGeneration) return
    const parts = batch(total - job.count > 16 ? 16 : Infinity)
    if (!parts.length) return
    for (const part of parts) {
      part.index = job.nodes.size
      job.nodes.set(part.key, part)
    }
    mount(parts, true)
    job.frame = job.count < total ? requestAnimationFrame(more) : 0
  }
  // The parser can run several rAF callbacks before the first styled paint.
  // Leave that frame for the visible rows and the startup click handlers.
  const schedule = () => {
    if (list.__sessionRows === job && generation === connectionGeneration)
      job.frame = requestAnimationFrame(() => { job.frame = requestAnimationFrame(more) })
  }
  if (job.count < total) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule, { once: true })
    else schedule()
  }
  return changed
}

/* ---------------- 会话详情 ---------------- */
const emptySessionCleanup = new Set()
async function archiveEmptySessionOnLeave(sessionId, leaving = false) {
  const base = state.server, connection=captureConnection()
  const protectedSession = () => !connection.valid() || state.server !== base || (!leaving && state.current !== sessionId)
    || !!state.byId.get(sessionId)?.parentSessionId || state.byId.get(sessionId)?.origin === 'subagent'
    || !state.byId.has(sessionId) || state.byId.get(sessionId)?.running
    || state.sessionActivity?.has(sessionId) || state.pendingPrompts?.has(sessionId)
    || (state.queues[sessionId] || []).length > 0
    || (state.composerImages || []).length > 0 || !!state.composerFiles?.items?.().length || !!$('composer-input')?.value?.trim()
  if (!sessionId || emptySessionCleanup.has(sessionId) || protectedSession()) return false
  emptySessionCleanup.add(sessionId)
  try {
    const history = await rpc('session.history', { sessionId, maxMessages: 1 })
    if (protectedSession() || !Array.isArray(history?.events) || history.events.some(item => !['permission/preset', 'sandbox/mode', 'approval/policy'].includes(item?.event?.type || item?.type))
        || history.hasMore || (history.partialReasoning || []).length) return false
    const result = await rpc('workspace.archiveSession', { sessionId })
    if (!Array.isArray(result?.archivedSessionIds) || !result.archivedSessionIds.includes(sessionId)) return false
    if (state.server !== base) return false
    await refreshSessions()
    return true
  } catch { return false } // 离线、历史未知或归档失败时保留会话。
  finally { emptySessionCleanup.delete(sessionId) }
}

const composerDrafts = new Map()
function stashComposerDraft(sessionId = state.current) {
  const input = $('composer-input')
  if (!sessionId || !input) return
  const text = input.value
  globalThis.DshTablet?.storeFiles?.(sessionId,(state.composerImages||[]).map(i=>i.file),
    (state.composerFiles?.items?.()||[]).map(i=>i.file))
  const drafts = globalThis.DshTablet?.drafts?.() || composerDrafts
  if (text) drafts.set(sessionId, text)
  else drafts.delete(sessionId)
}
function restoreComposerDraft(sessionId) {
  const input = $('composer-input')
  if (!input) return
  const saved = globalThis.DshTablet?.takeFiles?.(sessionId)
  if (saved) {
    clearComposerImages()
    state.composerImages = saved.images.map(file=>({id:uuid(),file,url:URL.createObjectURL(file)}))
    renderComposerImages()
    state.composerFiles?.restore?.(saved.files)
  }
  const text = (globalThis.DshTablet?.drafts?.() || composerDrafts).get(sessionId) || ''
  if (input.value === text) return
  input.value = text
  if (typeof autosize === 'function') autosize(input)
}

// 打开会话时先把历史请求发出去，与本地缓存恢复并行；缓存命中后直接展示，
// 网络结果回来后只做一次对账渲染。
function prefetchSessionHistory(id) {
  const readBoundary = window.NativeBackground?.notificationReadBoundary?.()
  const network = window.DshNetwork?.profile() || { historyPageSize: 60, readTimeout: 45000 }
  const payload = { sessionId: id, maxMessages: network.historyPageSize }
  const child = state.subagentSessions?.[id] || state.byId.get(id)
  if (child?.origin === 'subagent' && child.parentSessionId) Object.assign(payload, { parentSessionId: child.parentSessionId, subagentMode: child.subagentMode || 'unknown' })
  const controller = new AbortController()
  const promise = window.DshNetwork.readWithDeadline(
    signal => rpc('session.history', payload, network.readTimeout, signal),
    network.readTimeout,
    controller.signal
  )
  // 调用方可能先取消或换会话；预取本身不应产生未处理的 rejection。
  promise.catch(() => {})
  return { promise, controller, network, payload, readBoundary }
}

async function openSession(id) {
  if (globalThis.DshTablet?.focusExisting?.(id)) return
  globalThis.DshDeviceHub?.opened(id)
  globalThis.DshDiagnostics?.record('session.open',{phase:'start',sessionId:id,server:state.server})
  if (state.current && state.current !== id) {
    if (typeof stashComposerDraft === 'function') stashComposerDraft(state.current)
    // Attachments belong to the conversation that added them, never to the next one.
    if (typeof clearComposerImages === 'function') clearComposerImages()
    state.composerFiles?.clear()
    if (typeof hideComposerMenu === 'function') hideComposerMenu()
    try { $('composer-image-menu')?.classList?.add('hidden') } catch {}
    void archiveEmptySessionOnLeave(state.current,true)
  }
  cancelHistoryLoad()
  state.current = id
  if (typeof syncComposerToolsScope === 'function') syncComposerToolsScope()
  if (typeof planReviewController !== 'undefined') planReviewController?.setSession?.(id)
  setSessionRecovery('loading')
  state.history = emptyHistory()
  const openingHistory=state.history, openingConnection=captureConnection()
  // Start the network read before the local cache restore so the two overlap;
  // loadHistory() reuses this request instead of issuing a second one.
  const historyPrefetch = prefetchSessionHistory(id)
  let historyPrefetchCancelled = false
  openingHistory.loadController = historyPrefetch.controller
  openingHistory.loading = true
  document.body.classList.add('in-session')
  showView('view-session')
  if (typeof restoreComposerDraft === 'function') restoreComposerDraft(id)
  if (typeof updateContextRing === 'function') updateContextRing()
  $('btn-rename-session').classList.remove('hidden')
  $('btn-archive-session').classList.toggle('hidden', (state.wbArchived || []).includes(id))
  $('session-cards').innerHTML = ''
  renderSessionTitle(); renderSessionSub(); updateCancelBtn(); updateSessionStatus()
  renderSessionCards()
  $('history').innerHTML = '<div class="empty">' + t('history.loading') + '</div>'
  renderQueue()
  renderSessionPending()
  if (typeof hostQueue !== 'undefined') hostQueue?.reconnect()
  void refreshCompactionStatus(id)
  getConversationView().reset()
  try { const restored=await restoreCachedHistory();globalThis.DshDiagnostics?.record('history.cache',{phase:restored?'hit':'miss',sessionId:id}) } catch(error) {
    globalThis.DshDiagnostics?.record('history.cache',{phase:'failed',sessionId:id,...globalThis.DshDiagnostics.errorFacts(error)})
    if(state.current!==id||state.history!==openingHistory||!openingConnection.valid()){historyPrefetch.controller.abort();return}
    // A broken local cache must not prevent fetching the authoritative history;
    // the cancelled prefetch must be replaced by a fresh authoritative read.
    cancelHistoryLoad()
    historyPrefetchCancelled = true
    Object.assign(openingHistory,emptyHistory())
    getConversationView().reset()
  }
  if(state.current!==id||state.history!==openingHistory||!openingConnection.valid()){historyPrefetch.controller.abort();return}
  if (!historyPrefetchCancelled && openingHistory.loadController !== historyPrefetch.controller) return
  openingHistory.loading = false
  await loadHistory(true, historyPrefetchCancelled ? null : historyPrefetch)
  if (state.current !== id || state.history !== openingHistory || !openingConnection.valid()) return
  renderSessionCards()
  void refreshSessions({ workbench: false })
}

function sessionHasPendingActivity(sessionId, session) {
  return !!session?.running
    || state.sessionActivity.has(sessionId)
    || state.pendingPrompts.has(sessionId)
    || (state.queues[sessionId] || []).some(item => item?.placement !== 'context')
}

function shouldDiscardEmptySession(sessionId) {
  const session = state.byId.get(sessionId)
  // Returning to a live link before its queue snapshot arrives is not
  // evidence of an empty conversation.
  if (typeof realtimeStreams !== 'undefined' && realtimeStreams?.ownerLink &&
      (!Object.hasOwn(state.queues, sessionId) || state.jobs?.[sessionId]?.length)) return false
  if (!session || sessionHasPendingActivity(sessionId, session)) return false
  return state.current === sessionId && !state.history.loading && !state.history.renderError
    && !(state.composerImages || []).length && !state.composerFiles?.items?.().length && !$('composer-input')?.value?.trim()
    && isEmptySessionHistory(state.history)
}

async function closeSession({ archived = false } = {}) {
  globalThis.DshDiagnostics?.record('session.back',{phase:'start',sessionId:state.current,loading:state.history.loading,loaded:state.history.loaded,renderErrors:state.history.renderError?1:0})
  const sessionId = state.current
  if (typeof stashComposerDraft === 'function') stashComposerDraft(sessionId)
  const closing = state.byId.get(sessionId)
  // Ordinary forks also carry parentSessionId; only a subagent record returns to its parent.
  const parentId = closing?.origin === 'subagent' ? closing.parentSessionId : null
  if (parentId && parentId !== sessionId) {
    setComposerFullscreen(false);hideComposerMenu()
    try { $('composer-image-menu')?.classList?.add('hidden') } catch {}
    return openSession(parentId)
  }
  const wasLoading = state.history.loading
  cancelHistoryLoad()
  const connection=captureConnection(),discard=!archived&&!wasLoading&&shouldDiscardEmptySession(sessionId)
  state.current = null
  globalThis.DshSkinLibrary?.session?.(null)
  state.composerFiles?.clear()
  if (typeof updateContextRing === 'function') updateContextRing()
  if (typeof syncComposerToolsScope === 'function') syncComposerToolsScope()
  if (typeof planReviewController !== 'undefined') planReviewController?.setSession?.(null)
  if (typeof turnDiffController !== 'undefined') turnDiffController?.setSession?.(null)
  if (typeof planReviewHost !== 'undefined') planReviewHost?.classList.add('hidden')
  state.history = emptyHistory()
  document.body.classList.remove('in-session')
  showView('view-home')
  globalThis.DshDiagnostics?.record('session.back',{phase:'navigate',sessionId})
  renderSessionPending()
  setComposerFullscreen(false)
  clearComposerImages()
  setSessionRecovery('idle')
  $('btn-rename-session').classList.add('hidden')
  $('btn-archive-session').classList.add('hidden')
  hideComposerMenu()
  renderSessions()
  renderWorkbench()
  // Navigation must never wait for history reads or archive RPCs. A later session
  // owns its own navigation even while this best-effort cleanup is still pending.
  if(discard && await archiveEmptySessionOnLeave(sessionId,true) && connection.valid()) {
    removeLocalSessionRecord(sessionId)
    renderSessions();renderWorkbench()
  }
}

/* Android 手势返回/实体返回: 注册后系统不再直接杀 App, 由这里接管导航 */
function bindNativeBack() {
  if (!CAP?.isNativePlatform?.()) return
  try {
    if (!globalThis.DshTablet?.embedded) CAP.Plugins?.App?.addListener?.('appStateChange', ({ isActive }) => {
      if (isActive) onResume()
      else markRealtimeBackgrounded()
    })
    const onBack = () => {
      if (globalThis.DshDeviceHub?.backOffline?.()) return
      if (typeof window !== 'undefined' && window.DshSlashSuggestions?.close()) return
      if ($('composer-wrap')?.classList.contains('fs')) { setComposerFullscreen(false); return }
      if (customSelectCurrent) { closeCustomSelect(); return }
      const liveSheet = document.querySelector?.('dialog.phone-live-sheet[open]')
      if (liveSheet) { liveSheet.close(); return }
      const picker = document.querySelector?.('dialog.phone-picker[open]')
      if (picker) { picker.close(); return }
      if ($('modal-workspace')?.dataset?.returnTo && !$('modal-workspace').classList.contains('hidden')) { closeWorkspaceModal(); return }
      if (groupDrawerOpen()) { backGroupDrawer(); return }
      if (typeof window !== 'undefined' && window.DshImagePreview?.closeSaveMenu?.()) return
      if ($('cua-card')?.open) { $('cua-card').close(); return }
      if (typeof window !== 'undefined' && window.DshImagePreview?.isOpen?.()) { window.DshImagePreview.close(); return }
      if (typeof window !== 'undefined' && window.DshExtensions?.closeShortcuts(true)) return
      if (typeof window !== 'undefined' && window.DshFileInbox?.close()) return
      // Plain popovers are not .modal or <dialog>; without this the Android back key
      // skips them and closes the conversation (or the app) instead.
      const imageMenu = $('composer-image-menu')
      if (typeof imageMenu?.classList?.contains === 'function' && typeof imageMenu.classList.add === 'function' && !imageMenu.classList.contains('hidden')) { imageMenu.classList.add('hidden'); return }
      const composerMenu = $('composer-menu')
      const canHideComposerMenu = typeof hideComposerMenu === 'function' || typeof composerMenu?.classList?.add === 'function'
      if (canHideComposerMenu && typeof composerMenu?.classList?.contains === 'function' && !composerMenu.classList.contains('hidden')) { if (typeof hideComposerMenu === 'function') hideComposerMenu(); else composerMenu.classList.add('hidden'); return }
      if (typeof window !== 'undefined' && typeof document.querySelector === 'function' && document.querySelector('.doctor-overlay:not(.hidden)') && typeof window.DshDoctor?.close === 'function') { window.DshDoctor.close(); return }
      const dialog = document.querySelector('dialog[open]')
      if (dialog) { dialog.close(); return }
      const openModal = [...document.querySelectorAll('.modal')].find(m => !m.classList.contains('hidden'))
      if (openModal?.id === 'modal-file-preview') { closeFsPreview(); return }
      if (openModal) { if (openModal.id === 'modal-notes') closeNotesModal(); else if (openModal.id === 'modal-archive') closeArchiveConfirm(); else if (openModal.id === 'modal-rename') closeRenameSession(); else if (openModal.id === 'modal-app-version-warning') closeAppVersionWarning(false); else if (openModal.id === 'modal-scan-live') closeLiveScan(''); else if (openModal.id === 'modal-announcement') { if (state.announcementItems.some(item => item.force)) return; closeAnnouncement(false); return } else openModal.classList.add('hidden'); return }   // 先关弹窗
      if (globalThis.DshTablet?.back?.()) return
      if (!$('view-settings').classList.contains('hidden')) {
        if ($('settings-home').classList.contains('hidden')) backSettingsPage()
        else showView('view-home')
        return
      }
      if (!$('view-plugins').classList.contains('hidden')) { if (!window.DshExtensions?.back?.()) showView('view-settings'); return }
      if ($('view-schedule')?.classList.contains('hidden') === false) { backSchedulePage(); return }
      if (document.body.classList.contains('in-session')) { void closeSession(); return } // 会话页 → 回主页
      if (!$('view-files').classList.contains('hidden')) {           // 文件页 → 上级目录 → 主页
        if (state.fs.path && state.fs.initial && state.fs.path !== state.fs.initial) { fsUp(); return }
        if (sessionFilesOrigin?.connection.valid() && sessionFilesOrigin.sessionId === state.current &&
            sessionFilesOrigin.history === state.history) { showView('view-session'); return }
        showView('view-home'); return
      }
      if ($('view-home').classList.contains('hidden')) { showView('view-home'); return }
      try { CAP.Plugins?.App?.exitApp?.() } catch {}                  // 主页再返回 → 退出(与系统一致)
    }
    if (globalThis.DshTablet?.embedded) globalThis.DshTablet.onBack = onBack
    else CAP.Plugins?.App?.addListener?.('backButton', onBack)
  } catch {}
}

function renderSessionTitle() {
  const s = state.byId.get(state.current)
  $('session-title').textContent = s ? titleOf(s) : t('session.unknown')
  if (typeof updateContextRing === 'function') updateContextRing()
}

const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * 15
function formatContextTokens(value) {
  const n = Number(value) || 0
  if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(n % 1e3 === 0 ? 0 : 1) + 'K'
  return String(Math.round(n))
}
// The host publishes contextPressure (dsh-context may also publish contextTimeline);
// both are plain projections, so the ring works without any plugin installed.
function contextUsage() {
  const session = state.byId.get(state.current)
  if (!session) return null
  const pressure = proj(session, 'contextPressure')
  let used = Number(pressure?.pressureTokens), total = Number(pressure?.contextWindow)
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    const timeline = proj(session, 'contextTimeline')
    used = Number(timeline?.current?.total)
    total = Number(timeline?.contextWindow)
  }
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null
  used = Math.max(0, used)
  return { used, total, ratio: Math.min(1, used / total) }
}
function updateContextRing() {
  const ring = $('context-ring')
  if (!ring) return
  const usage = contextUsage()
  if (!usage) { ring.classList.add('hidden'); return }
  ring.classList.remove('hidden')
  ring.dataset.level = usage.ratio >= 0.85 ? 'danger' : usage.ratio >= 0.6 ? 'warn' : 'normal'
  const fill = $('context-ring-fill')
  if (fill) fill.style.strokeDashoffset = String(CONTEXT_RING_CIRCUMFERENCE * (1 - usage.ratio))
  const percent = Math.round(usage.ratio * 100)
  const label = $('context-ring-label')
  if (label) label.textContent = percent + '%'
  const detail = t('context.usage', { used: formatContextTokens(usage.used), total: formatContextTokens(usage.total), percent })
  ring.title = detail
  ring.setAttribute('aria-label', detail)
}

function sessionOrigin(session) {
  const host = personalComputers().find(item => item.active)?.name || t(state.token ? 'groups.drawerLegacy' : 'groups.drawerNoComputer')
  return [host, sessionWorkspaceName(session)].filter(Boolean).join(' · ')
}

function renderSessionSub() {
  const s = state.byId.get(state.current)
  const sub = $('session-sub')
  if (!s) { sub.replaceChildren(); sub.removeAttribute('title'); return }
  const workspace = s.cwd || ''
  const name = workspace.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || workspace
  const computer = personalComputers().find(host => host.active)?.name || t(state.token ? 'groups.drawerLegacy' : 'groups.drawerNoComputer')
  const folder = name || t('session.noWorkspace')
  sub.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/></svg>
    <bdi class="session-computer">${esc(computer)}</bdi><span aria-hidden="true">/</span>
    <bdi class="session-folder">${esc(folder)}</bdi><span aria-hidden="true">›</span>`
  sub.title = computer + ' / ' + (workspace || folder)
}

/** 顶栏状态: 运行中=蓝色流动渐变, 中断/出错=橙红渐变, 空闲=原样式 */
function updateSessionStatus() {
  renderComposerSend()
  const s = state.byId.get(state.current)
  globalThis.DshSkinLibrary?.session?.(state.current, s)
  const head = $('session-head')
  if (!head) return
  const composerStatus = $('composer-status')
  const compact = activeCompaction()
  if (composerStatus) {
    const queued = (state.queues[state.current] || []).some(i => i.placement !== 'context')
    composerStatus.classList.toggle('hidden', !s?.running && !compact && !queued)
    composerStatus.classList.toggle('compacting', !!compact)
  }
  const composerText = $('composer-status-text')
  if (composerText) composerText.textContent = compact
    ? (compact.command === 'compact'
        ? t('session.compacting', { elapsed: compactElapsed(compact.startedAt) })
        : t('session.commandRunning', { command: compact.command, elapsed: compactElapsed(compact.startedAt) }))
    : t(document.body.classList.contains('phone-portrait') ? 'sessions.running' : 'composer.running')
  head.classList.remove('running', 'interrupted')
  const queued = (state.queues[state.current] || []).some(i => i.placement !== 'context')
  if (s?.running || queued || compact) head.classList.add('running')
  else if (s?.error) head.classList.add('interrupted')
}

function updateCancelBtn() {
  globalThis.DshCua?.sync()
  const s = state.byId.get(state.current)
  const running = s?.running || (state.queues[state.current] || []).some(i => i.placement !== 'context')
  $('btn-cancel').classList.toggle('hidden', !running)
  $('composer-status')?.classList.toggle('hidden', !running && !activeCompaction())
}

const HISTORY_MAX_VISIBLE = 5000  // 已加载的可显示事件上限(消息/工具/状态, 不含 chunk)

function emptyHistory() {
  return {
    visible: [], seqs: new Set(), minSeq: Infinity,
    hasMore: false, loading: false, loaded: false, renderStart: 0, renderEnd: 0,
    partialReasoning: new Map()
  }
}

function sessionHistoryHasContent(history) {
  return !!history && ((history.visible?.length || 0) > 0 || (history.partialReasoning?.size || 0) > 0)
}

function isEmptySessionHistory(history) {
  return history?.loaded === true && !sessionHistoryHasContent(history)
}

function reasoningStreamKey(data, index) {
  return `${data?.turn ?? '?'}:${data?.step ?? '?'}:${index ?? '?'}`
}

/**
 * DSH 的实时思考以 assistant/chunk 下发，历史尾页可能把增量压成
 * reasoning-chunks。最终 assistant/message 到达后再由正式消息接管展示。
 */
function applyReasoningBaseline(items) {
  if (!Array.isArray(items)) return
  state.history.reasoningVersion = (state.history.reasoningVersion || 0) + 1
  state.history.partialReasoning.clear()
  for (const item of items) state.history.partialReasoning.set(reasoningStreamKey(item, item.index), item)
}

function applyReasoningStreamEvent(event) {
  const h = state.history
  const data = event?.data || {}
  let changed = false
  if (event?.type === 'assistant/chunk') {
    const chunk = data.chunk || {}
    const key = reasoningStreamKey(data, chunk.index)
    if (chunk.type === 'block-start' && chunk.blockType === 'reasoning') {
      h.partialReasoning.set(key, { turn: data.turn, step: data.step, index: chunk.index, text: '' })
      changed = true
    } else if (chunk.type === 'reasoning-delta') {
      const item = h.partialReasoning.get(key) || { turn: data.turn, step: data.step, index: chunk.index, text: '' }
      item.text += String(chunk.text || '')
      h.partialReasoning.set(key, item)
      changed = true
    } else if (chunk.type === 'block-end' && chunk.block?.type === 'reasoning') {
      h.partialReasoning.set(key, {
        turn: data.turn, step: data.step, index: chunk.index,
        text: String(chunk.block.text ?? chunk.block.content ?? '')
      })
      changed = true
    }
  } else if (event?.type === 'reasoning-chunks') {
    const key = reasoningStreamKey(data, data.index)
    const item = h.partialReasoning.get(key) || { turn: data.turn, step: data.step, index: data.index, text: '' }
    item.text += Array.isArray(data.texts) ? data.texts.join('') : String(data.text || '')
    h.partialReasoning.set(key, item)
    changed = true
  } else if (event?.type === 'assistant/message' || event?.type === 'assistant/attempt') {
    for (const [key, item] of h.partialReasoning) {
      if (item.turn === data.turn && item.step === data.step) {
        h.partialReasoning.delete(key)
        changed = true
      }
    }
  }
  return changed
}

let reasoningRenderTimer = null
function weakStreamTrim() { return !!window.DshNetwork?.streamTrimmed?.() }
function scheduleReasoningRender() {
  if (reasoningRenderTimer) return
  reasoningRenderTimer = setTimeout(() => {
    reasoningRenderTimer = null
    if (!state.current) return
    renderHistory(false, 'fixed')
  }, weakStreamTrim() ? 500 : 80)
}

function partialReasoningHtml() {
  if (weakStreamTrim()) return state.history.partialReasoning.size ? window.DshActivity?.streamNotice?.() || '' : ''
  return [...state.history.partialReasoning.values()]
    .filter(item => item.text)
    .sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0) || (a.step ?? 0) - (b.step ?? 0) || (a.index ?? 0) - (b.index ?? 0))
    .map(item => window.DshActivity ? window.DshActivity.reasoning({text:item.text,live:true,key:window.DshActivity.reasoningKey(item,item.index,'live-reasoning')}) : `<div class="msg assistant reasoning-live"><div class="role">${esc(t('role.dsh'))}</div><details class="tool" open><summary>${esc(t('block.thinkingLive'))}</summary><div class="tool-text">${esc(truncate(item.text, 12000))}</div></details></div>`)
    .join('')
}


function readSessionCache() {
  if (typeof readCachedSessions === 'function') return readCachedSessions()
  const scope = historyCacheScope()
  if (globalThis.DshSessionCache?.read) return globalThis.DshSessionCache.read(scope)
  const canonical = cacheRead(CACHE.sessions, null)
  if (Array.isArray(canonical)) return canonical
  try {
    const legacy = JSON.parse(LS.get(scope + ':sessions', ''))
    if (Array.isArray(legacy)) { cacheWrite(CACHE.sessions, legacy); return legacy }
  } catch {}
  return null
}
function writeSessionCache(list) {
  const value = Array.isArray(list) ? list.slice(0, 80) : []
  const keys = typeof connectionCacheReadKeys === 'function' ? connectionCacheReadKeys('sessions') : [CACHE.sessions]
  let saved = false
  for (const key of keys) {
    if (globalThis.DshSessionCache?.writeKey) saved = globalThis.DshSessionCache.writeKey(key, value) || saved
    else { cacheWrite(key, value); saved = true }
  }
  return saved
}
function clearSessionCache(scope = historyCacheScope()) {
  globalThis.DshSessionCache?.clearPreferences?.(scope)
  if (globalThis.DshSessionCache?.clear) return globalThis.DshSessionCache.clear(scope)
  try { LS.del(scope.replace(/^historyCacheV2:/, 'sessionsCacheV2:')) } catch {}
  try { LS.del(scope + ':sessions') } catch {}
}
function clearAllSessionCaches() {
  globalThis.DshDeviceHub?.clear()
  if (globalThis.DshSessionCache?.clearAll) return globalThis.DshSessionCache.clearAll()
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    for (const key of Object.keys(storage)) {
      if (key.startsWith('sessionsCacheV2:') || (key.startsWith('historyCacheV2:') && key.endsWith(':sessions'))) storage.removeItem(key)
    }
    return true
  } catch { return false }
}

function restoreCachedSessionList() {
  if (state.sessions.length || (typeof realtimeStreams !== 'undefined' && realtimeStreams?.ownerLink?.items === state.sessions)) return
  try {
    const items = readSessionCache()
    state.sessions = Array.isArray(items) ? items.filter(item => typeof item?.sessionId === 'string').slice(0, 80) : []
    state.byId = new Map(state.sessions.map(item => [item.sessionId, item]))
    // Render even when no cache exists: an identity switch must clear the old
    // connection's list instead of leaving its DOM behind.
    renderSessions()
  } catch {}
}

let conversationView = null
function historyCacheScope(server=state.server,token=state.token) { return connectionCacheKey('history',server,token) }
function captureChatImage() {
  const connection=captureConnection(),sessionId=state.current
  return {scope:historyCacheScope(),valid:()=>connection.valid()&&state.current===sessionId}
}
function historySource(value) {
  state.history.source=value
  const el=$('history-source')
  if(el)el.textContent=t(({cache:'history.cached',syncing:'history.syncing',synced:'history.synced',saved:'history.saved',offline:'history.offline',saveFailed:'history.cacheFailed',error:'history.renderFailed'})[value]||'history.synced')
}
function getConversationView() {
  if(!conversationView)conversationView=new window.DshHistory.HistoryView($('history'),{
    progressive: !!window.Capacitor?.isNativePlatform?.(),
    html:entry=>eventHtml(entry, {toolNames:state.history.toolNames}),
    errorLabel:()=>t('history.renderFailed'),
    older:()=>loadHistory(false),olderLabel:()=>t('history.earlier'),loadingLabel:()=>t('history.loadingEarlier'),live:partialReasoningHtml,
    retry:()=>loadHistory(true),retryLabel:()=>t('history.retry'),unreadableLabel:()=>I18N.lang==='en'?'No displayable messages on this page. Load earlier records or retry. If DSH reports a migration failure, open the original session in DSH.':'本页历史没有可显示的消息，请加载更早记录或重试。如提示格式迁移失败，请先在 DSH 中打开原会话。',
    changed:view=>{
      state.history.renderStart=view.start;state.history.renderEnd=view.end
      const latest=$('btn-history-latest')
      if(latest){latest.classList.toggle('hidden',view.atBottom&&view.unread===0&&!state.history.tailEvicted);latest.textContent=t('history.latest')+(view.unread?' ('+view.unread+')':view.hasPending?' · '+(I18N.lang==='en'?'New content':'有新内容'):'')}
      updateRail(view.domChanged);window.DshReasoningTranslation?.sync?.()
      if (state.history.notificationRead) checkNotificationRead(view)
    },
    scrolled:()=>{updateRail()}
  })
  return conversationView
}
function scheduleHistoryCacheSave() {
  clearTimeout(scheduleHistoryCacheSave._t)
  const connection=captureConnection(),id=state.current,history=state.history,scope=historyCacheScope()
  scheduleHistoryCacheSave._t=setTimeout(()=>{if(connection.valid()&&state.current===id&&state.history===history)void saveHistoryCache(scope,id,history)},500)
}
async function saveHistoryCache(scope=historyCacheScope(),id=state.current,history=state.history) {
  if(!id||!history.visible.length||history.tailEvicted)return
  const hostKey=personalComputers().find(h=>h.active)?.key
  const saved=await window.DshHistory.cacheSave(scope,id,{hostKey,title:titleOf(state.byId.get(id)),events:history.visible,minSeq:history.minSeq,hasMore:history.hasMore,partialReasoning:[...history.partialReasoning.values()]},250)
  if(!saved&&state.current===id&&state.history===history&&scope===historyCacheScope())historySource('saveFailed')
  if(saved&&state.current===id&&state.history===history&&scope===historyCacheScope()&&['synced','saveFailed'].includes(history.source))historySource('saved')
}
async function restoreCachedHistory() {
  const connection=captureConnection(),id=state.current,history=state.history
  if(!id)return false
  const valid = () => connection.valid() && state.current === id && state.history === history && (!history.loaded || history.cached)
  let cached
  for (const scope of connectionCacheReadKeys('history')) {
    cached = await window.DshHistory.cacheLoad(scope,id,legacyId=>window.DshHistory.decodeLegacy(LS.get(scope,''),legacyId))
    if (!valid()) return false
    if (cached?.hostKey && cached.hostKey !== personalComputers().find(h=>h.active)?.key) { cached=null; continue }
    if (cached?.events?.length) break
  }
  if (!cached?.events?.length) return false
  history.visible=cached.events.slice(-250).filter(entry=>entry?.seq!=null&&shouldShowEvent(entry.event?.type,entry.event)).sort((a,b)=>a.seq-b.seq)
  history.seqs=new Set(history.visible.map(entry=>entry.seq));history.loaded=true;history.cached=true;history.hasMore=cached.events.length>250||cached.hasMore!==false;history.minSeq=cached.events.length>250?(history.visible[0]?.seq??Infinity):Number.isFinite(cached.minSeq)?cached.minSeq:history.visible[0]?.seq??Infinity
  if(cached.title&&!hasSessionTitle(state.byId.get(id)))hydrateSessionProjections(id,{values:{title:cached.title},asOfSeq:0})
  applyReasoningBaseline(cached.partialReasoning||[]);historySource('cache');setSessionRecovery('cached');renderHistory(true)
  return true
}
function trimVisible(direction='tail') {
  const h=state.history,excess=h.visible.length-5000
  if(excess<=0)return
  const older=direction==='older'||conversationView?.reading
  const removed=older?h.visible.splice(5000):h.visible.splice(0,excess)
  for(const entry of removed)h.seqs.delete(entry.seq)
  if(older)h.tailEvicted=true
  else{h.minSeq=h.visible[0]?.seq??Infinity;h.headEvicted=true;h.hasMore=true}
}

function cancelHistoryLoad() {
  const history=state.history
  if(!history)return
  const controller=history.loadController
  history.loadController=null
  history.loading=false
  controller?.abort()
  clearTimeout(history.syncTimer);history.syncTimer=null
}
function recoverSessionHistory() {
  cancelHistoryLoad()
  scheduleSessionSync()
}
async function loadHistory(reset = true, prefetched = null) {
  const connection=captureConnection(),id=state.current,history=state.history
  if(!id||history.loading||(!reset&&Date.now()<(history.retryAfter||0))){prefetched?.controller?.abort();return}
  const diagnostic=globalThis.DshDiagnostics?.start('history.load',{sessionId:id,server:state.server,reset,cached:!!history.cached,count:history.visible.length})
  const reasoningVersion=history.reasoningVersion||0,hadContent=history.visible.length>0
  const controller=prefetched?.controller || new AbortController()
  history.loadController=controller
  const valid=()=>connection.valid()&&state.current===id&&state.history===history&&history.loadController===controller
  history.loading=true
  if (reset) delete history.notificationRead
  history.lastSyncAt=Date.now()
  let v
  // Contain preparation and final DOM failures as well as network errors. Reset
  // the view before replacing its DOM so an identical retry cannot reuse stale nodes.
  const failLoad = (error,renderFailure=false) => {
    diagnostic?.fail(error)
    history.loading=false;history.retryAfter=Date.now()+1500
    if(error.message==='AUTH'){authFailure();return}
    if(history.visible.length&&!renderFailure){try{renderHistory(false,'fixed');history.renderError=!!getConversationView().renderErrors;historySource(history.renderError?'error':'offline');setSessionRecovery(history.renderError?'error':'cached',error.message);return}catch{}}
    history.renderError=true;historySource('error')
    setSessionRecovery('error',error.message)
    getConversationView().reset?.()
    $('history').innerHTML='<div class="history-empty">'+esc(error.message)+'</div>'
    const retry=document.createElement('button');retry.type='button';retry.className='history-page-control';retry.textContent=t('history.retry');retry.addEventListener('click',()=>{void loadHistory(true)});$('history').append(retry)
  }
  try {
    if(reset){if(hadContent)historySource('syncing');else setSessionRecovery('loading')}
    const network=prefetched?.network || window.DshNetwork?.profile() || {historyPageSize:60,readTimeout:45000}
    const payload=prefetched?.payload || {sessionId:id,maxMessages:network.historyPageSize}
    if(!prefetched){
      const child=state.subagentSessions?.[id] || state.byId.get(id)
      if(child?.origin==='subagent' && child.parentSessionId) Object.assign(payload,{parentSessionId:child.parentSessionId,subagentMode:child.subagentMode || 'unknown'})
    }
    if(!reset&&Number.isFinite(history.minSeq))payload.beforeSeq=history.minSeq
    getConversationView().more.disabled=true
    getConversationView().more.textContent=getConversationView().options.loadingLabel()
    const readBoundary = reset && (prefetched ? prefetched.readBoundary : window.NativeBackground?.notificationReadBoundary?.())
    v=prefetched
      ? await prefetched.promise
      : await window.DshNetwork.readWithDeadline(signal=>rpc('session.history',payload,network.readTimeout,signal),network.readTimeout,controller.signal)
    globalThis.DshDiagnostics?.record('history.load',{phase:'response',traceId:diagnostic?.traceId,sessionId:id,rawCount:Array.isArray(v?.events)?v.events.length:0})
    if(!valid())return
    let liveReasoning, rawSeqs, floor
    liveReasoning=(history.reasoningVersion||0)!==reasoningVersion?new Map(history.partialReasoning):null
    hydrateSessionProjections(id,v.projections);history.loaded=true
    const incoming=v.events||[],prepared=[]
    try { window.DshReasoningTranslation?.observe?.(id, incoming) } catch {}
    state.composerFiles?.observe?.(incoming)
    let approvalChanged=false
    for (const entry of incoming) {
      const ev=entry?.event
      applyReasoningStreamEvent(ev)
      if(ev?.type==='turn/start'||ev?.type==='turn/end')noteSessionTurnTime(id,ev)
      if(collectApprovalEvent(id,ev))approvalChanged=true
      if(ev?.seq==null||!shouldShowEvent(ev.type,ev))continue
      prepared.push({seq:ev.seq,event:ev,view:entry.view})
    }
    rawSeqs=incoming.map(entry=>entry?.event?.seq).filter(Number.isFinite);floor=rawSeqs.length?Math.min(...rawSeqs):Infinity
    if(reset){const retainedOlder=!!v.hasMore&&history.visible.some(entry=>entry.seq<floor);const ceiling=rawSeqs.length?Math.max(...rawSeqs)+1:Infinity;history.visible=rawSeqs.length?window.DshHistory.reconcile(history.visible,prepared,floor,!!v.hasMore,ceiling):[];history.minSeq=retainedOlder?Math.min(history.minSeq,floor):floor;history.tailEvicted=false}
    else{history.visible=window.DshHistory.reconcile(history.visible,prepared,floor,true,payload.beforeSeq);history.minSeq=Math.min(history.minSeq,floor)}
    history.seqs=new Set(history.visible.map(entry=>entry.seq));history.headEvicted=false;trimVisible(reset?'tail':'older')
    if(liveReasoning)history.partialReasoning=liveReasoning;else applyReasoningBaseline(v.partialReasoning)
    history.hasMore=(!!v.hasMore||(reset&&history.headEvicted)) && rawSeqs.length>0 && (reset || floor<payload.beforeSeq)
    try {
      history.loading=false;history.cached=false
      renderSessionTitle();renderSessionSub();renderSessionCards()
      globalThis.DshDiagnostics?.record('history.render',{phase:'start',traceId:diagnostic?.traceId,sessionId:id,count:history.visible.length})
      renderHistory(!hadContent,reset?'fixed':'keep')
      history.renderError=!!getConversationView().renderErrors
      historySource(history.renderError?'error':'synced');setSessionRecovery(history.renderError?'error':'ready')
      if(approvalChanged)renderApprovalRecords()
      $('history-hint').textContent=t('history.count',{n:history.visible.filter(entry=>entry.event?.type==='user/message'||entry.event?.type==='assistant/message').length})
      diagnostic?.end({phase:history.renderError?'failed':'rendered',count:history.visible.length,renderedCount:getConversationView().end-getConversationView().start,renderErrors:getConversationView().renderErrors||0})
      if(!history.renderError)scheduleHistoryCacheSave()
      if (!history.renderError && readBoundary) {
        queueNotificationRead(connection, id, history, incoming, readBoundary)
      }
    } catch(error) { failLoad(error,true) }
  } catch(error) { if(valid())failLoad(error) }
  finally { if(history.loadController===controller){history.loading=false;history.loadController=null} }
}

let historyRenderTimer = 0
// 回放/流式事件可能连续到达；合并成一次尾随渲染，避免每条事件都整段重绘历史。
function scheduleHistoryRender(delay = 80) {
  if (historyRenderTimer) return
  historyRenderTimer = setTimeout(() => {
    historyRenderTimer = 0
    if (!state.current) return
    renderHistory(false, 'fixed')
  }, delay)
}

function insertLiveEvent(event) {
  const h = state.history
  const approvalChanged = collectApprovalEvent(state.current, event)
  if (approvalChanged && event?.type === 'approval/decided') scheduleHistoryRender()
  if (approvalChanged) renderApprovalRecords()
  const reasoningChanged = applyReasoningStreamEvent(event)
  if (event?.type === 'assistant/chunk' || event?.type === 'reasoning-chunks') {
    if (reasoningChanged) scheduleReasoningRender()
    return
  }
  const seq = event?.seq
  if (seq == null || h.seqs.has(seq) || !shouldShowEvent(event.type, event)) {
    if (reasoningChanged) scheduleReasoningRender()
    return
  }
  h.seqs.add(seq)
  window.DshHistory.insertSorted(h.visible, { seq, event })
  trimVisible()
  scheduleHistoryRender()
  scheduleHistoryCacheSave()
}

function isToolEvent(type) { return window.DshActivity?.isToolEvent?.(type) ?? (type === 'tool/call' || type === 'tool/result') }

function filteredEntries() {
  const showTools = LS.get('showTools', '1') !== '0'
  const f = state.history.visible.filter(e => showTools || !isToolEvent(e.event?.type))
  state.history.filtered = f
  return f
}

function canForkTurnResult() {
  const session = state.byId.get(state.current)
  return !!session && session.origin !== 'subagent' && session.formatStatus !== 'migration-required' && activeGatewayCapability('operations') === true
}
function bindTurnResultActions() {
  window.DshChatCopy?.bind($('history'), {
    capture: () => { const connection = captureConnection(), sessionId = state.current, history = state.history; return { history, valid: () => connection.valid() && state.current === sessionId && state.history === history } },
    copy: copyText, notice: toast,
  })
  window.DshTurnResults.bind($('history'), {
    chooseWorkspace: () => newSession(),
    capture: () => {
      const connection = captureConnection(), sessionId = state.current, history = state.history
      return { sessionId, entries: history.visible, key: JSON.stringify([connection.server, connection.token]), canFork: canForkTurnResult(),
        valid: () => connection.valid() && state.current === sessionId && state.history === history }
    },
    copy: copyText,
    fork: payload => rpc('session.fork', payload),
    open: async (id, context) => {
      const parent = state.byId.get(context.sessionId)
      if (!context.valid()) return
      // The fork already returned a confirmed ID. Do not wait for a catalog
      // read before opening it: a reconnecting host can leave that read pending.
      if (!state.byId.has(id)) {
        const branch = { ...parent, projections: parent?.projections ? { ...JSON.parse(JSON.stringify(parent.projections)), asOfSeq: 0 } : undefined,
          sessionId: id, parentSessionId: context.sessionId, origin: 'fork', running: false, blank: false }
        if (branch.projections?.values) delete branch.projections.values.conversationContinuation
        state.byId.set(id, branch)
        state.sessions.unshift(branch)
        renderSessions()
      }
      await openSession(id)
    }
  })
}

function renderHistory(reset=false,mode='auto') {
  globalThis.DshCua?.sync()
  const filtered=filteredEntries(),toolNames=new Map()
  for(const entry of state.history.visible){const d=entry.event?.data;if(entry.event?.type==='tool/call'&&d?.callId&&d.name)toolNames.set(d.callId,d.name)}
  state.history.toolNames=toolNames
  $('history-hint').textContent=t('history.count',{n:state.history.visible.filter(entry=>entry.event?.type==='user/message'||entry.event?.type==='assistant/message').length})
  let prepared=window.DshActivity?.prepare(filtered)||filtered
  // 弱网精简：尚未返回的调用在完成前不展示，只留已完成的消息与工具结果。
  if(weakStreamTrim())prepared=prepared.filter(entry=>entry.event?.type!=='tool/call'||entry.view?.toolActivity)
  // DSH 0.2.1 also embeds tool blocks in messages; the separated events own the grouped rows.
  state.history.suppressBlockTools = state.history.visible.some(entry => entry.event?.type === 'tool/call')
  const activity = window.DshActivity
  const groupLive = activity?.group && !weakStreamTrim()
  if(activity?.group)prepared=activity.group(prepared, {
    liveReasoning: groupLive ? [...state.history.partialReasoning.values()] : [],
    running: !!state.byId.get(state.current)?.running,
    suppressBlockTools: state.history.suppressBlockTools,
    showTools: LS.get('showTools', '1') !== '0',
  })
  if (window.DshApprovalRecords?.decorate) prepared = window.DshApprovalRecords.decorate(prepared, state.approvalRecords, state.current)
  if (window.DshTurnResults) {
    prepared = window.DshTurnResults.decorate(prepared, state.history.visible, { showTools: LS.get('showTools', '1') !== '0', sessionId: state.current, canFork: canForkTurnResult() })
    bindTurnResultActions()
  }
  if (typeof turnDiffController !== 'undefined' && turnDiffController) {
    turnDiffController.setLayout('mobile')
    turnDiffController.setSession(state.current)
    const turnDiffHtmlFor = window.DshTurnDiff.transcript(turnDiffController.view())
    prepared = prepared.map(entry => entry.event?.type === 'turn/end'
      ? { ...entry, view: { ...entry.view, turnFiles: turnDiffHtmlFor(entry) } } : entry)
  }
  if (activity?.withContinuation && activeGatewayCapability('sessionContinuation') === true) {
    const sessionId = state.current, history = state.history, connection = captureConnection()
    const session = state.byId.get(sessionId)
    prepared = activity.withContinuation($('history'), prepared, {
      history, ending: session && session.origin !== 'subagent' && session.formatStatus !== 'migration-required'
        && !(state.wbArchived || []).includes(sessionId)
        ? proj(session, 'conversationContinuation') : undefined,
      valid: () => connection.valid() && state.current === sessionId && state.history === history,
      render: () => renderHistory(),
      submit: ending => rpc('session.continue', { sessionId, ending }),
      failed: error => {
        if (error.operationPending) notifyPendingOperation(error, connection)
        else if (connection.valid() && state.current === sessionId && state.history === history) {
          toast(error.message, 'err'); void resyncCurrentSession()
        }
      },
    })
  }
  if(window.DshActivity?.groupFailures)prepared=window.DshActivity.groupFailures(prepared)
  const hostError = state.runtimeErrors?.get(state.current)
  const recordedError = state.history.visible.some(entry => window.DshActivity?.failure?.(entry.event)?.message === hostError)
  const runtimeHtml = hostError && !recordedError ? window.DshActivity?.failureHtml?.(hostError) || '' : ''
  getConversationView().set(prepared,{reset,follow:mode==='bottom',live:(groupLive?'':partialReasoningHtml())+runtimeHtml,hasMore:state.history.hasMore,loading:state.history.loading,emptyLabel:t('history.empty')})
  if (state.history.notificationFocus) resumeNotificationFocus(state.history)
  window.DshImagePreview?.hydrate?.($('history'))
  if (typeof refreshPlanReview === 'function') refreshPlanReview()
}
window.applyStreamPreference=()=>{if(state.current)renderHistory(false,'auto')}

/* 右侧导航条: 用户发言节点 + 拖动快速定位 */
let historyRailLayout=null
function updateRail(rebuild=false) {
  const box=$('history'),thumb=$('rail-thumb'),nodesBox=$('rail-nodes')
  if(!box||!thumb||!nodesBox)return
  const sh=box.scrollHeight,ch=box.clientHeight
  if(sh<=ch){thumb.style.display='none';nodesBox.replaceChildren();historyRailLayout=null;return}
  thumb.style.display=''
  const trackH=Math.max(1,ch-8),thumbH=Math.max(32,ch/sh*trackH),ratio=box.scrollTop/Math.max(1,sh-ch)
  thumb.style.height=thumbH+'px';thumb.style.top=(4+ratio*(trackH-thumbH))+'px'
  if(rebuild||!historyRailLayout||historyRailLayout.height!==sh||historyRailLayout.viewport!==ch||historyRailLayout.width!==box.clientWidth){
    const top=box.getBoundingClientRect().top
    const allOffsets=[...box.querySelectorAll('.msg.user')].map(el=>el.getBoundingClientRect().top-top+box.scrollTop)
    const count=Math.min(24,allOffsets.length),offsets=Array.from({length:count},(_,i)=>allOffsets[Math.round(i*(allOffsets.length-1)/Math.max(1,count-1))])
    nodesBox.innerHTML=offsets.map(off=>'<div class="rail-node" data-offset="'+Math.round(off)+'" style="top:'+Math.min(4+trackH,4+off/Math.max(1,sh)*trackH)+'px"></div>').join('')
    historyRailLayout={height:sh,viewport:ch,width:box.clientWidth,offsets}
  }
  let active=-1;historyRailLayout.offsets.forEach((offset,i)=>{if(offset<=box.scrollTop+60)active=i})
  for(let i=0;i<nodesBox.children.length;i++)nodesBox.children[i].classList.toggle('active',i===active)
}

function bindRail() {
  const box = $('history')
  const thumb = $('rail-thumb')
  const nodesBox = $('rail-nodes')
  if (!box || !thumb || !nodesBox) return
  nodesBox.addEventListener('click', (e) => {
    const node = e.target.closest('.rail-node')
    if (!node) return
    getConversationView().intentUntil=Date.now()+1500
    getConversationView().reading=true
    box.scrollTo({ top: Math.max(0, Number(node.dataset.offset) - 10), behavior: 'smooth' })
  })
  let drag = null
  thumb.addEventListener('pointerdown', (e) => {
    drag = { y: e.clientY, top: box.scrollTop }
    try { thumb.setPointerCapture(e.pointerId) } catch {}
  })
  thumb.addEventListener('pointermove', (e) => {
    if (!drag) return
    getConversationView().intentUntil=Date.now()+1500
    getConversationView().reading=true
    const trackH = Math.max(1, box.clientHeight - 8)
    const delta = (e.clientY - drag.y) / trackH * Math.max(1, box.scrollHeight - box.clientHeight)
    box.scrollTop = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, drag.top + delta))
    updateRail()
  })
  thumb.addEventListener('pointerup', () => { drag = null })
  thumb.addEventListener('pointercancel', () => { drag = null })
}

/* 事件 → HTML */
const INTERESTING_EVENTS = new Set([
  'turn/start', 'turn/end',
  'user/message', 'assistant/message', 'assistant/attempt',
  'tool/call', 'tool/result', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch',
  'agent/status', 'agent/error',
  'checkpoint/created', 'compaction/complete', 'compaction/summary',
  'goal/created', 'goal/updated', 'goal/completed', 'goal/cleared',
  'todo/updated', 'plan/updated',
  'question/asked', 'question/resolved',
  'approval/asked', 'approval/resolved',
  'deliverables/presented', 'workspace/changes'
])
function messageSource(data) {
  const source = data?.source ?? data?.message?.source
  return source && typeof source === 'object' ? source : null
}
function isHumanUserMessage(event) {
  if (event?.type !== 'user/message') return false
  const source = messageSource(event.data || {})
  // Older DSH events may not carry source metadata; keep those visible for compatibility.
  return !source || source.kind === 'user'
}
function shouldShowEvent(type, event) {
  if (!INTERESTING_EVENTS.has(type)) return false
  if (type === 'user/message' && !isHumanUserMessage(event)) {
    return window.DshActivity.reminderTexts(event?.data || {}).length > 0
  }
  return true
}
function eventHtml(entry, ctx = {}) {
  if (entry.view?.reminders) return window.DshActivity.remindersHtml(entry.view.reminders)
  if (entry.view?.failureGroup) return window.DshActivity.failureGroupHtml(entry.view.failureGroup, item => eventHtml(item, ctx))
  const seq = entry.seq
  const ev = entry.event || {}
  const data = ev.data || {}
  const type = ev.type || 'event'
  const failure = window.DshActivity?.failureHtml?.(window.DshActivity.failure(ev), false, entry.view?.continuation) || ''
  if (type === 'turn/end') {
    const review = window.DshTurnResults?.reviewHtml?.(entry) || ''
    return failure + review + (entry.view?.turnResult ? window.DshTurnResults.html(entry.view.turnResult) : '')
  }
  // Successful boundaries stay quiet; failed turns keep their durable explanation.
  if (type === 'turn/start') return failure
  if (type === 'agent/error') return '' // anchor only, the host or turn/end owns the error text
  if (type === 'deliverables/presented' || type === 'workspace/changes') return ''
  if (type === 'assistant/attempt') return window.DshActivity?.attemptHtml?.(ev) || ''
  if (entry.view?.activityTurn) return window.DshActivity.turnHtml(entry.view.activityTurn)
  if (entry.view?.activityGroup) return window.DshActivity.groupHtml(entry.view.activityGroup, item => eventHtml(item, ctx))
  if (!shouldShowEvent(type, ev)) return ''
  if (window.DshActivity && isToolEvent(type)) return window.DshActivity.toolEvent(entry)
  let inner = ''

  if (type === 'user/message' || type === 'assistant/message') {
    const msg = data.message || {}
    const role = data.role || msg.role || (type.startsWith('user') ? 'user' : 'assistant')
    const blocks = msg.content || data.content || []
    if (type === 'user/message' && !isHumanUserMessage(ev)) return ''
    const body = blocks.map((block,index)=>blockHtml(block,index,{...data,seq,suppressBlockTools:state.history.suppressBlockTools})).join('')
    // Inline tool blocks duplicate the separated tool events; when those events exist the
    // calls live in the activity group, so an assistant message with nothing else disappears.
    if (!body) return ''
    const terminal = role === 'assistant' ? '<svg class="portrait-only assistant-terminal" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l6 6-6 6m8 0h8"/></svg>' : ''
    inner = `<div class="msg ${esc(role)}" data-seq="${seq}"><div class="role">${terminal}${esc(role === 'user' ? t('role.me') : t('role.dsh'))}</div>${body}</div>`
  } else if (type === 'tool/call') {
    const name = data.name || data.toolName || t('tool.default')
    const step = (data.turn != null ? ` · turn ${data.turn}` : '') + (data.step != null ? `.${data.step}` : '')
    inner = `<details class="tool" data-seq="${seq}"><summary>🔧 ${esc(name)}<span class="tool-meta-inline">${esc(step)}</span></summary><pre>${esc(safeJson(data.arguments ?? data.args ?? data.input ?? data))}</pre></details>`
  } else if (type === 'tool/result') {
    const callId = data.callId || data.message?.source?.callId
    const name = (callId && ctx.toolNames?.get(callId)) || t('tool.result')
    const err = data.error || data.ok === false
    inner = `<details class="tool result ${err ? 'error' : ''}" data-seq="${seq}"><summary>📦 ${esc(name)}<span class="tool-meta-inline">${t('tool.result')}</span></summary><pre>${esc(truncate(safeJson(data.result ?? data.output ?? data.message ?? data), 4000))}</pre></details>`
  } else if (type === 'approval/asked') {
    const record = state.approvalRecords?.get(data.id)
    inner = record && window.DshApprovalRecords?.lineHtml(record, t)
      || `<div class="approval-event">🔐 ${esc(data.toolName || t('tool.default'))}</div>`
  } else if (type === 'agent/status') {
    const running = !!data.running
    inner = `<div class="event" data-seq="${seq}">${running ? t('event.taskStart') : t('event.taskEnd')}</div>`
  } else if (type === 'llm/usage') {
    inner = `<div class="event" data-seq="${seq}">tokens ${fmtTokens(data.inputTokens)} → ${fmtTokens(data.outputTokens)}</div>`
  } else if (type === 'checkpoint/created' || type === 'compaction/complete' || type === 'compaction/summary') {
    inner = `<div class="event" data-seq="${seq}">⟳ ${esc(type)}</div>`
  } else {
    inner = `<div class="event" data-seq="${seq}">${esc(type)}</div>`
  }
  return inner
}

function blockHtml(b,index=0,context={}) {
  if (!b || typeof b !== 'object') return `<p>${esc(String(b))}</p>`
  if ((b.type === 'tool-call' || b.type === 'tool-result') && (context.suppressBlockTools || LS.get('showTools', '1') === '0')) return ''
  if (typeof window !== 'undefined' && window.DshActivity) {
    const key='block:'+context.seq+':'+index
    if (b.type==='thinking'||b.type==='reasoning') return window.DshActivity.reasoning({text:b.text??b.content??'',key:window.DshActivity.reasoningKey(context,index,key)})
    if (b.type==='tool-call'||b.type==='tool-result') return window.DshActivity.tool({key,name:b.name||b.toolName,...(b.type==='tool-call'?{args:b.arguments??b.args??b.input}:{result:b.result??b.output??b.content??b,error:!!(b.error||b.ok===false||b.isError)})})
  }
  switch (b.type) {
    case 'text': return window.DshActivity.hasVisibleText(b.text) ? `<div class="md">${window.mdToHtml ? window.mdToHtml(b.text ?? '', { fileLinks: true, imageLabel: t('block.image'), copyCode: true, copyScope: window.DshChatCopy?.scope(state.history), copyCodeLabel: window.I18N?.lang === 'en' ? 'Copy code' : '复制代码' }) : esc(b.text ?? '')}</div>` : ''
    case 'file': if (typeof window !== 'undefined' && window.DshChatFiles) return window.DshChatFiles.render(b); return `<div class="tool">📎 ${esc(b.attachment?.name || b.name || 'file')} <small>${esc(b.attachment?.bytes ?? b.bytes ?? '')} bytes</small></div>`
    case 'image': {
      if (b.attachment && window.DshImagePreview) return window.DshImagePreview.attachmentHtml(b.attachment, t('block.image'), state.current)
    const alt = b.name || b.filename || t('block.image')
      return `<button type="button" class="chat-image" data-chat-image aria-label="${esc(t('block.image'))}"><img alt="${esc(alt)}" src="data:${esc(b.mediaType || 'image/png')};base64,${esc(b.data || '')}" draggable="false"></button>`
    }
    case 'thinking':
    case 'reasoning':
      return `<details class="tool"><summary>${t('block.thinking')}</summary><div class="tool-text">${esc(truncate(String(b.text ?? b.content ?? safeJson(b)), 6000))}</div></details>`
    case 'code': return window.DshChatCopy?.code(b.content ?? b.code ?? '', b.language || b.lang || '', { scope: window.DshChatCopy?.scope(state.history) }) || `<pre>${esc(b.content ?? b.code ?? '')}</pre>`
    case 'tool-call':
      return `<details class="tool"><summary>🔧 ${esc(b.name || b.toolName || t('block.toolCall'))}</summary><pre>${esc(truncate(safeJson(b.arguments ?? b), 4000))}</pre></details>`
    case 'tool-result':
      return `<details class="tool result"><summary>📦 ${esc(b.name || b.toolName || t('block.toolResult'))}</summary><pre>${esc(truncate(safeJson(b.content ?? b), 4000))}</pre></details>`
    default: return `<details class="tool"><summary>${esc(t('block.unknown', { type: b.type || '?' }))}</summary><pre>${esc(truncate(safeJson(b), 2000))}</pre></details>`
  }
}

function safeJson(v) {
  try { return typeof v === 'string' ? v : JSON.stringify(v, null, 2) }
  catch { return String(v) }
}
function truncate(s, n) { return String(s).length > n ? String(s).slice(0, n) + t('truncated') : s }

/* 会话卡片(goal/todo/subagents); 统计进顶栏 📊 弹窗 */
function statsHtml(s) {
  const stats = proj(s, 'sessionStats')
  const usage = proj(s, 'tokenUsage')
  const ctx = proj(s, 'contextPressure')
  const perms = proj(s, 'permissions')
  let html = ''
  if (stats) {
    const llmMin = stats.llmMs ? (stats.llmMs / 60000).toFixed(1) : null
    html += `<div class="card"><div class="card-title">${t('stats.roundTitle')}</div>
      <div class="card-row"><span class="k">${t('stats.turnsSteps')}</span><span class="v">${stats.turns ?? '—'} / ${stats.steps ?? '—'}</span></div>
      <div class="card-row"><span class="k">${t('stats.llmTime')}</span><span class="v">${llmMin ? llmMin + t('stats.minutes') : '—'}</span></div>
      ${usage ? `<div class="card-row"><span class="k">${t('stats.outputCache')}</span><span class="v">${fmtTokens(usage.outputTokens)} / ${fmtTokens(usage.cacheReadTokens)}</span></div>` : ''}
      ${ctx ? `<div class="card-row"><span class="k">${t('stats.ctxPressure')}</span><span class="v">${fmtTokens(ctx.pressureTokens)} / ${fmtTokens(ctx.contextWindow)}</span></div>` : ''}
      ${perms?.currentValue ? `<div class="card-row"><span class="k">${t('stats.permission')}</span><span class="v">${esc(perms.currentValue)}</span></div>` : ''}
    </div>`
  }
  return html || '<div class="empty">' + t('stats.empty') + '</div>'
}

let sessionSubagentsJob = null
function rememberSubagent(entry, parentId) {
  const childId = entry.id
  const child = state.byId.get(childId) || { sessionId: childId, cwd: state.byId.get(parentId)?.cwd || '' }
  Object.assign(child, { parentSessionId: parentId, origin: 'subagent', subagentMode: entry.mode || child.subagentMode || 'unknown' })
  if (entry.label && !child.projections?.values?.title) {
    child.projections ||= { values: {} }
    child.projections.values ||= {}
    child.projections.values.title = entry.label
  }
  state.byId.set(childId, child)
  state.subagentSessions ||= {}
  state.subagentSessions[childId] = child
}
async function openSubagentSession(childId, parentId, entry = {}, rootId = parentId) {
  if (!childId || childId === parentId || state.current !== rootId) return
  rememberSubagent({ ...entry, id: childId }, parentId)
  await openSession(childId)
}
async function loadSessionSubagents(sessionId) {
  if (sessionSubagentsJob?.sessionId === sessionId && sessionSubagentsJob.connection.valid()) return sessionSubagentsJob.promise
  const connection = captureConnection(), job = { sessionId, connection }
  job.promise = (async () => {
    const value = await rpc('subagent.list', { parentSessionId: sessionId })
    return connection.valid() ? value : null
  })()
  sessionSubagentsJob = job
  try { return await job.promise } finally { if (sessionSubagentsJob === job) sessionSubagentsJob = null }
}
let sessionCardsRenderGeneration = 0
async function renderSessionCards() {
  const connection = captureConnection()
  window.DshInsights?.update()
  void refreshInsightEntry()
  const renderGeneration = ++sessionCardsRenderGeneration
  const sessionId = state.current
  const s = state.byId.get(sessionId)
  const box = $('session-cards')
  const statsBox = $('stats-body')
  if (!s) { box.innerHTML = ''; if (statsBox) statsBox.innerHTML = ''; return }
  if (statsBox) { try { statsBox.innerHTML = statsHtml(s) } catch {} }
  box.innerHTML = ''
  const goal = goalOf(s)
  const todos = proj(s, 'todos')
  let html = ''

  if (goal && !isGoalTerminal(goal)) {
    const collapsed = isGoalCollapsed(sessionId, goal)
    html += `<div data-deck-kind="goal" class="goal-disclosure${collapsed ? ' is-collapsed' : ''}">
      <div id="goal-panel-mobile" class="card goal-card${collapsed ? ' hidden' : ''}">
        <div class="goal-card-head"><div class="card-title">${esc(window.DshSessionDeck?.goalState(goal.phase) || goal.phase || t('goal.title'))}</div>
          <button type="button" class="goal-collapse-btn" data-goal-collapse="1" aria-expanded="true" aria-controls="goal-panel-mobile" title="${esc(t('goal.collapse'))}"><span aria-hidden="true">›</span>${t('goal.collapseShort')}</button>
        </div>
        <div class="goal-obj">${esc(goal.objective || '')}</div>
        <button type="button" class="portrait-only phone-goal-open" data-goal="view">${bcText('任务目标', 'Task goal')} ›</button>
        <div class="goal-actions">
          ${goal.phase === 'active' ? '<button class="mini-btn" data-goal="pause">' + t('goal.pause') + '</button>' : '<button class="mini-btn" data-goal="resume">' + t('goal.resume') + '</button>'}
          <button class="mini-btn" data-goal="complete">${t('goal.complete')}</button>
          <details class="deck-more" data-deck-details="goal-${esc(goal.id || '')}"><summary>${I18N.lang === 'en' ? 'More' : '更多'}</summary><div class="deck-full-content">${esc(goal.objective || '')}<p>revision ${esc(goal.revision ?? '?')}</p></div><div class="goal-actions"><button class="mini-btn" data-goal="edit">${t('goal.edit')}</button><button class="mini-btn" data-goal="clear">${t('goal.clear')}</button></div></details>
        </div>
      </div>
      <button type="button" class="goal-side-tab${collapsed ? '' : ' hidden'}" data-goal-collapse="0" aria-expanded="false" aria-controls="goal-panel-mobile" aria-label="${esc(t('goal.expand'))}" title="${esc(t('goal.expand'))}"><span aria-hidden="true">‹</span><span>${t('goal.title')}</span><small>${t('goal.collapsedHint')}</small></button>
    </div>`
  }
  if (todos?.items?.length) {
    html += `<div data-deck-kind="todos" class="card">${window.DshSessionDeck?.taskHtml(todos.items) || `<div class="card-title">${t('todos.title')}</div>${todos.items.map(t =>
      `<div><span class="pill ${t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'active' : ''}">${esc(t.status || 'pending')}</span>${esc(t.content || '')}</div>`
    ).join('')}`}</div>`
  }
  box.innerHTML = html
  box.querySelectorAll('[data-goal]').forEach(btn =>
    btn.addEventListener('click', () => goalAction(btn.dataset.goal)))
  box.querySelectorAll('[data-goal-collapse]').forEach(btn =>
    btn.addEventListener('click', () => {
      const collapse = btn.dataset.goalCollapse === '1'
      const currentGoal = goalOf(state.byId.get(state.current))
      if (!currentGoal) return
      setGoalCollapsed(state.current, currentGoal, collapse)
      void renderSessionCards()
      requestAnimationFrame(() => box.querySelector(`[data-goal-collapse="${collapse ? '0' : '1'}"]`)?.focus())
    }))

  // 子代理
  if (!connection.valid() || renderGeneration !== sessionCardsRenderGeneration || state.current !== sessionId) return
  window.DshSubagents?.configure($('btn-subagents'), {
    sessionId, title: titleOf(s), activity: s.running === true ? 'running' : s.running === false ? 'inactive' : 'unknown', parentId: s.origin === 'subagent' ? s.parentSessionId : null,
    valid: () => connection.valid() && state.current === sessionId,
    read: loadSessionSubagents, remember: rememberSubagent,
    onShow: () => conversationView?.pause(), onClose: () => conversationView?.resume(),
    open: (entry, parentId) => openSubagentSession(entry.id, parentId, entry, sessionId),
    interrupt: interruptSubagent,
  })
}

function setGoalPhaseLocal(phase) {
  const s = state.byId.get(state.current)
  const p = s && proj(s, 'goal')
  const goal = p && typeof p === 'object' && p.goal && typeof p.goal === 'object' ? p.goal : p
  if (!goal) return
  goal.phase = phase
  renderSessions()
  renderSessionCards()
}

async function goalAction(kind) {
  const connection = captureConnection(), sessionId = state.current, history = state.history
  const valid = () => connection.valid() && state.current === sessionId && state.history === history
  const s = state.byId.get(state.current)
  const goal = goalOf(s)
  if (!goal) return toast(t('goal.none'))
  const ref = { id: goal.id, revision: goal.revision }
  if (kind === 'view') return openGoalModal(goal)
  if (kind === 'edit') return openGoalModal(goal, true)
  const map = { pause: 'goal.pause', resume: 'goal.resume', complete: 'goal.complete', clear: 'goal.clear' }
  const method = map[kind]
  if (!method) return
  if (kind === 'clear' && !confirm(t('goal.confirmClear'))) return
  if (kind === 'complete' && !confirm(t('goal.confirmComplete'))) return
  const result = await safeRpc(method, { sessionId, ref }, t('goal.actionFailed'))
  if (result == null || !valid()) return
  if (kind === 'complete') setGoalPhaseLocal('complete')
  if (kind === 'clear') setGoalPhaseLocal('cleared')
  toast(t('goal.actionSubmitted'), 'ok')
  scheduleRefresh()
}

async function interruptSubagent(childId, parentId = state.current) {
  const connection = captureConnection(), rootId = state.current
  if (!confirm(t('subagent.confirmInterrupt'))) return
  const result = await safeRpc('subagent.interrupt', { parentSessionId: parentId, childSessionId: childId, mode: 'continuable' }, t('subagent.interruptFailed'))
  if (result == null || !connection.valid() || state.current !== rootId) return
  toast(t('subagent.interruptSubmitted'), 'ok')
  return true
}

/* ---------------- 发送 / 取消 / 快捷菜单 ---------------- */
const NO_FALLBACK_SLASH_COMMANDS = new Set(['compact', 'export'])
const SLASH_COMMAND_TIMEOUT_MS = 20_000
// 比插件端的 120 秒多留 5 秒，让服务端能返回确定的失败结果而非客户端先中断。
const LONG_RUNNING_SLASH_COMMAND_TIMEOUT_MS = 125_000

function slashCommandName(text) {
  const match = /^\/+([^\s/]+)/.exec(String(text || '').trim())
  return match ? match[1].toLowerCase() : ''
}

function sessionLogFilename(sessionId) {
  return `dsh-session-${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '_')}.zip`
}

function sessionLogExportUrl(sessionId, includeToken = false) {
  const url = new URL(apiUrl('/api/session.export'), location.href)
  url.searchParams.set('sessionId', sessionId)
  url.searchParams.set('includeDescendants', 'true')
  return url
}

async function downloadSessionExport(sessionId) {
  const connection = captureConnection()
  const nativePlatform = !!CAP?.isNativePlatform?.()
  const nativeDownload = !!(nativePlatform && window.NativeFile?.downloadToDownloads)
  if (nativePlatform && !nativeDownload) {
    toast(t('fs.downloadUnsupported'), 'err')
    return
  }
  const pluginOrigin = location.pathname === '/remote' || location.pathname.startsWith('/remote/')
  const url = sessionLogExportUrl(sessionId, !nativeDownload && (!!state.server || !pluginOrigin))
  const headers = state.token ? { authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() } : {}
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(LONG_RUNNING_SLASH_COMMAND_TIMEOUT_MS)
      : undefined
    const preflight = await fetch(url, { method: 'HEAD', headers, ...(signal ? { signal } : {}) })
    if (!connection.valid()) return
    if (preflight.status === 401) { authFailure(); return }
    if (!preflight.ok) throw new Error('HTTP ' + preflight.status)
    const filename = sessionLogFilename(sessionId)
    if (nativeDownload) {
      window.NativeFile.downloadToDownloads(url.href, filename, state.token)
      toast(t('fs.downloadStarted'), 'ok')
      return
    }
    // 浏览器下载目的地由浏览器自身的下载设置决定；同源插件页无需暴露网关 token。
    const anchor = document.createElement('a')
    anchor.href = await window.DshNetwork.downloadHref(url, connection.token, connection.valid)
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    toast(t('session.exportStarted'), 'ok')
  } catch (e) {
    console.error('session export download failed', e)
    toast(t('session.exportFailed', { msg: e?.message || '' }), 'err')
  }
}

async function runSlashCommand(text, requireExecuted = false) {
  const clean = String(text || '').trim()
  if (!clean.startsWith('/') || !state.current) return false
  const sessionId = state.current, connection = captureConnection()
  const command = slashCommandName(clean)
  const noFallback = command === 'permission' || NO_FALLBACK_SLASH_COMMANDS.has(command)
  try {
    const res = await fetch(apiUrl('/remote/api/command'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() },
      body: JSON.stringify({ sessionId, line: clean, async: true }),
      signal: AbortSignal.timeout(command === 'export' ? LONG_RUNNING_SLASH_COMMAND_TIMEOUT_MS : SLASH_COMMAND_TIMEOUT_MS),
    })
    if (!connection.valid() || (state.current !== sessionId && command !== 'compact' && command !== 'export')) return !requireExecuted
    if ([404, 405].includes(res.status) && !noFallback) return false
    if (res.status === 401) { authFailure(); return !requireExecuted }
    if (!res.ok) throw new Error('command response unavailable')
    const data = await res.json()
    if (!connection.valid() || (state.current !== sessionId && command !== 'compact' && command !== 'export')) return !requireExecuted
    if (!data?.ok) throw new Error('command rejected')
    if (data.executed === false) {
      if (!noFallback) return false
      throw new Error('control command not executed')
    }
    if (data.executed !== true) throw new Error('unknown command result')
    if (data.accepted) {
      if (command === 'compact' || command === 'export') {
        setCompactionStatus(sessionId, { ...(data.operation || data.compact), active: true, command, source: 'command' })
      } else {
        state.pendingCommands ||= {}
        state.pendingCommands[sessionId] = command
        const result = await waitCommandOperation(sessionId, data.operation, connection)
        if (!connection.valid() || state.current !== sessionId) return !requireExecuted
        delete state.pendingCommands[sessionId]
        if (result.executed === false && !noFallback) return false
        if (result.phase !== 'complete' || result.executed === false) throw new Error('command did not complete')
      }
    } else if (command === 'export') await downloadSessionExport(sessionId)
    else if (!requireExecuted) toast(t('send.commandExecuted'), 'ok')
    return true
  } catch (error) {
    if (!connection.valid() || state.current !== sessionId) return !requireExecuted
    if (!requireExecuted) toast(t('session.commandTimedOut'), 'err')
    // A lost response may follow execution. Only explicit not-executed responses can fall back.
    return !requireExecuted
  }
}

async function waitCommandOperation(sessionId, initial, connection) {
  if (!initial || !initial.startedAt) throw new Error('missing operation identity')
  const deadline = Date.now() + SLASH_COMMAND_TIMEOUT_MS
  let operation = initial
  while (Date.now() < deadline) {
    if (!connection.valid() || state.current !== sessionId) throw new Error('stale command')
    if (!operation.active) {
      if (!['complete', 'failed'].includes(operation.phase)) throw new Error('unknown operation')
      return operation
    }
    await new Promise(resolve => setTimeout(resolve, 100))
    if (!connection.valid() || state.current !== sessionId) throw new Error('stale command')
    const url = apiUrl('/remote/api/command-status') + '?sessionId=' + encodeURIComponent(sessionId)
    const res = await fetch(url, { headers: { authorization: 'Bearer ' + state.token, ...clientIdHeaders() }, signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) })
    if (!res.ok) throw new Error('command status unavailable')
    const body = await res.json()
    operation = body?.operation
    if (body?.ok !== true || !operation || (initial.id ? operation.id !== initial.id : operation.startedAt !== initial.startedAt)) throw new Error('operation changed')
  }
  throw new Error('command result unconfirmed')
}

function bytesToBase64(bytes) {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)))
  }
  return btoa(binary)
}

function imageTypeOk(type) {
  return ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(type || '').toLowerCase())
}

function renderComposerImages() {
  const box = $('composer-attachments')
  if (!box) return
  document.body.classList.toggle('has-composer-images', state.composerImages.length > 0)
  box.classList.toggle('hidden', state.composerImages.length === 0)
  box.innerHTML = state.composerImages.map(item => `<div class="composer-attachment" title="${esc(item.file.name || t('block.image'))}">
    <img src="${esc(item.url)}" alt="${esc(item.file.name || t('block.image'))}">
    <button type="button" class="composer-attachment-remove" data-remove-image="${esc(item.id)}" aria-label="${esc(t('composer.removeImage'))}">×</button>
  </div>`).join('')
}

function clearComposerImages() {
  state.composerImagePreparing = null
  state.composerImages.splice(0).forEach(item => { try { URL.revokeObjectURL(item.url) } catch {} })
  renderComposerImages()
}

function removeComposerImage(id) {
  const index = state.composerImages.findIndex(item => item.id === id)
  if (index < 0) return
  const [item] = state.composerImages.splice(index, 1)
  try { URL.revokeObjectURL(item.url) } catch {}
  renderComposerImages()
  toast(t('composer.imageRemoved'), 'ok')
}

async function addComposerImages(files) {
  const incoming = Array.from(files || []).filter(Boolean)
  if (!incoming.length || state.composerImagePreparing) return
  if (state.composerImages.length + incoming.length > 20) {
    toast(t('composer.imageLimit', { count: 20 }), 'err')
    return
  }
  const connection = captureConnection(), sessionId = state.current
  const batch = state.composerImagePreparing = {}
  let added = 0
  try {
    for (const original of incoming) {
      if (!imageTypeOk(original.type)) { toast(t('composer.imageUnsupported'), 'err'); continue }
      const limit = 3.5 * 1024 * 1024
      const file = original.size > limit ? await window.DshChatFiles?.compressImage(original, limit) : original
      if (state.composerImagePreparing !== batch || !connection.valid() || state.current !== sessionId) return
      if (!file) { toast(t('composer.imageTooLarge', { size: '3.5 MB' }), 'err'); continue }
      if (file !== original) toast(window.DshChatFiles.compressedLabel(original, file), 'ok')
      state.composerImages.push({ id: uuid(), file, url: URL.createObjectURL(file) })
      added++
    }
  } finally {
    if (state.composerImagePreparing === batch) {
      state.composerImagePreparing = null
      renderComposerImages()
    }
  }
  if (added && incoming.every(file => file.size <= 3.5 * 1024 * 1024)) toast(t('composer.imageAdded'), 'ok')
}

function dataUrlToFile(dataUrl, name = 'photo.jpg') {
  const m = /^data:([^;,]+);base64,(.*)$/i.exec(String(dataUrl || ''))
  if (!m) return null
  const bytes = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0))
  return new File([bytes], name, { type: m[1] })
}

async function captureComposerImage(source) {
  const connection = captureConnection(), history = state.history, sessionId = state.current
  const selection = captureComposerImage.latest = {}
  const valid = () => selection === captureComposerImage.latest && connection.valid() &&
    state.history === history && state.current === sessionId
  if (!CAP?.isNativePlatform?.()) {
    const template = $(source === 'CAMERA' ? 'composer-camera-input' : 'composer-gallery-input')
    if (!template) return
    // A late change event belongs to the picker that opened it.
    const input = template.cloneNode(false)
    template.replaceWith(input)
    input.onchange = () => {
      if (valid()) void addComposerImages(input.files)
      input.value = ''
      input.onchange = null
    }
    input.click()
    return
  }
  const camera = CAP.Plugins?.Camera
  if (!camera?.getPhoto) { toast(t('scan.unsupported'), 'err'); return }
  try {
    if (source === 'CAMERA') {
      const perm = await camera.requestPermissions?.({ permissions: ['camera'] })
      if (!valid()) return
      if (perm && perm.camera !== 'granted') { toast(t('scan.permissionDenied'), 'err'); return }
    }
    const photo = await camera.getPhoto({
      resultType: 'dataUrl', source: source === 'PHOTOS' ? 'PHOTOS' : 'CAMERA', quality: 85,
      correctOrientation: true, saveToGallery: false
    })
    if (!valid()) return
    const file = dataUrlToFile(photo?.dataUrl, `dsh-image-${Date.now()}.${photo?.format || 'jpg'}`)
    if (file) addComposerImages([file])
  } catch (e) {
    if (!valid()) return
    const msg = String(e?.message || e || '')
    if (!/cancel/i.test(msg)) toast(t('composer.imageReadFailed', { msg }), 'err')
  }
}

function toggleComposerImageMenu() {
  const menu = $('composer-image-menu')
  if (!menu) return
  const show = menu.classList.contains('hidden')
  menu.classList.toggle('hidden', !show)
  $('btn-image')?.classList.toggle('active', show)
}

async function sendSessionText(text) {
  return sendSessionContent(text, [])
}

let composerSending = false
let composerTools = null
let sessionSearchController = null
let sessionSearchMount = null
let sessionSearchConnection = null
let sessionManager = null
let workspaceAdminMount = null
let planReviewController = null
let planReviewHost = null
let turnDiffController = null
const composerSendFeedback = new Map()
const steeringInFlight = new Set()
function composerContext() { return `${connectionGeneration}\0${state.current}` }
function steerSendingEnabled() { return LS.get('steerSendingEnabled', '0') === '1' }
function composerIsBusy() {
  return !!state.byId.get(state.current)?.running || (state.queues[state.current] || []).some(item => item.placement === 'queued')
}
function composerSendMode(alternate = false) {
  if (window.DshWorkflow?.isMounted()) return alternate && composerIsBusy() ? 'steer' : 'queue'
  if (!steerSendingEnabled() || !composerIsBusy()) return 'queue'
  const preferred = LS.get('busySendMode', 'queue') === 'steer' ? 'steer' : 'queue'
  return alternate ? (preferred === 'queue' ? 'steer' : 'queue') : preferred
}
function renderComposerSend() {
  window.DshWorkflow?.update()
  const enabled = steerSendingEnabled() && composerIsBusy()
  const mode = composerSendMode()
  for (const id of ['btn-send', 'btn-fs-send']) {
    const button = $(id)
    if (!button) continue
    if (composerSending || !button.classList.contains('send-hold-ready')) button.textContent = t(composerSending ? 'send.submitting' : enabled ? `send.${mode}Button` : 'composer.send')
    button.disabled = composerSending
    button.classList.toggle('steer-mode', enabled && mode === 'steer')
    button.title = t(enabled ? 'send.holdHint' : 'composer.send')
    button.setAttribute('aria-label', button.textContent)
  }
  const feedback = composerSendFeedback.get(composerContext())
  const node = $('composer-send-status')
  if (node) {
    node.textContent = feedback ? t(feedback.key, { msg: feedback.message || '' }) : enabled ? t('send.holdHint') : ''
    node.classList.toggle('hidden', !node.textContent)
    node.dataset.phase = feedback?.phase || 'hint'
  }
  window.DshWorkflow?.update()
}
function setComposerSendFeedback(context, key, phase, message = '') {
  composerSendFeedback.set(context, { key, phase, message })
  if (composerSendFeedback.size > 100) composerSendFeedback.delete(composerSendFeedback.keys().next().value)
  renderComposerSend()
}
// No preflight or automatic retry: an ambiguous timeout may already have delivered the message.
async function sendPrompt(payload, context) {
  const connection = captureConnection()
  try {
    const value = await rpc('session.prompt', payload)
    return connection.valid() ? value : null
  } catch (error) {
    if (error.operationPending) {
      // Keep the warning on screen instead of a 3-second toast while the
      // connection is unchanged; otherwise attribute it to the old connection.
      if (connection.valid() && composerContext() === context) {
        setComposerSendFeedback(context, error.receiptMissing ? 'send.receiptMissing' : 'send.resultUnconfirmed', 'unknown')
      }
      else notifyPendingOperation(error, connection)
      return null
    }
    if (!connection.valid()) return null
    if (error.message === 'AUTH') authFailure()
    else toast(t('send.failed') + '：' + error.message, 'err')
    return null
  }
}
async function submitSteer(method, payload, context) {
  const connection = captureConnection()
  if (steeringInFlight.has(context)) {
    if (composerContext() === context) toast(t('send.steerPending'), 'err')
    return null
  }
  steeringInFlight.add(context)
  setComposerSendFeedback(context, 'send.steerPending', 'pending')
  const slow = setTimeout(() => setComposerSendFeedback(context, 'send.steerSlow', 'pending'), 3000)
  try {
    const result = await rpc(method, payload)
    if (!result?.accepted) {
      setComposerSendFeedback(context, 'send.steerUnconfirmed', 'unknown')
      return result
    }
    setComposerSendFeedback(context, 'send.steerAccepted', 'accepted')
    if (composerContext() === context) toast(t('send.steerAccepted'), 'ok')
    return result
  } catch (error) {
    setComposerSendFeedback(context, error.rpcRejected || error.message === 'AUTH' ? 'send.steerRejected' : 'send.steerUnconfirmed', error.rpcRejected ? 'error' : 'unknown', error.message)
    if (error.operationPending && (!connection.valid() || composerContext() !== context)) notifyPendingOperation(error, connection)
    if (error.message === 'AUTH' && composerContext() === context) authFailure()
    return null
  } finally { clearTimeout(slow); steeringInFlight.delete(context) }
}

function bindComposerSend(button) {
  let press = null
  let suppressClickUntil = 0
  const cancel = () => {
    if (!press) return
    clearTimeout(press.timer)
    press = null
    suppressClickUntil = Date.now() + 1000
    button.classList.remove('send-hold-ready')
    renderComposerSend()
  }
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || composerSending || !steerSendingEnabled() || !composerIsBusy()) return
    cancel()
    suppressClickUntil = 0
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, context: composerContext(), mode: composerSendMode(), alternate: composerSendMode(true), ready: false }
    press.timer = setTimeout(() => {
      if (!press || composerSending || composerContext() !== press.context) { cancel(); return }
      press.ready = true
      button.classList.add('send-hold-ready')
      button.textContent = t(press.alternate === 'steer' ? 'send.releaseSteer' : 'send.releaseQueue')
    }, 450)
    button.setPointerCapture?.(event.pointerId)
  })
  button.addEventListener('pointermove', event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) cancel()
  })
  button.addEventListener('pointerup', event => {
    if (!press || event.pointerId !== press.id) return
    const intent = press
    cancel()
    event.preventDefault()
    if (intent.context === composerContext() && steerSendingEnabled()) void sendMessage(intent.ready ? intent.alternate : intent.mode)
  })
  for (const name of ['pointercancel', 'lostpointercapture', 'blur']) button.addEventListener(name, cancel)
  button.addEventListener('contextmenu', event => { if (press || Date.now() < suppressClickUntil) event.preventDefault() })
  button.addEventListener('keydown', () => { cancel(); suppressClickUntil = 0 })
  button.addEventListener('click', () => { if (Date.now() >= suppressClickUntil) void sendMessage() })
}

async function sendSessionContent(text, images, requestedMode = 'queue', files = []) {
  if (state.byId.get(state.current)?.origin === 'subagent') { toast('子代理记录为只读 / Subagent records are read only'); return false }
  const clean = String(text || '').trim()
  if ((!clean && !images.length && !files.length) || !state.current || composerSending) return false
  const sessionId = state.current
  const context = composerContext()

  const mode = requestedMode === 'steer' && (window.DshWorkflow?.isMounted() || steerSendingEnabled()) && composerIsBusy() ? 'steer' : 'queue'
  if (mode === 'steer' && clean.startsWith('/')) {
    setComposerSendFeedback(context, 'send.steerSlash', 'error')
    return false
  }
  composerSending = true
  const buttons = [$('btn-send'), $('btn-fs-send')].filter(Boolean)
  buttons.forEach(button => { button.disabled = true })
  const pendingPrompts = state.pendingPrompts, sessionActivity = state.sessionActivity
  pendingPrompts.add(sessionId)
  try {
    if (mode === 'steer') setComposerSendFeedback(context, 'send.steerPending', 'pending')
    else { composerSendFeedback.delete(context); renderComposerSend() }
    if (!images.length && !files.length && clean && await runSlashCommand(clean)) {
      sessionActivity.add(sessionId)
      return true
    }
    const content = files.length ? await state.composerFiles.stage(files) : []
    content.push(...await encodeComposerImagesFor(images))
    if (clean) content.push({ type: 'text', text: clean })
    if (composerContext() !== context || (files.length && !state.composerFiles.has(files))) {
      setComposerSendFeedback(context, 'send.contextChanged', 'error')
      return false
    }
    setSessionRecovery('resuming')
    const payload = {
      sessionId,
      mode,
      content
    }
    const v = mode === 'steer'
      ? await submitSteer('session.prompt', payload, context)
      : await sendPrompt(payload, context)
    if (composerContext() !== context) return !!v?.accepted
    if (v?.accepted) {
      state.sessionActivity.add(sessionId)
      // Optional teaching UI must never turn a confirmed send into a failure.

      if (composerContext() === context) {
        setSessionRecovery('ready')
        noteSessionTurnTime(sessionId, Date.now())
        renderSessions()
        if (files.length) {
          state.composerFiles?.submitted?.(v.requestId)
          scheduleSessionSync(sessionId)
        } else if (mode !== 'steer') toast(images.length ? t('send.imageSent') : (clean.startsWith('/') ? t('send.commandSent') : t('send.sent')), 'ok')
      }
      return true
    }
    if (v?.command?.text) {
      state.sessionActivity.add(sessionId)
      if (state.current === sessionId) toast(t('send.commandExecuted'), 'ok')
      return true
    }
    if (state.current === sessionId) setSessionRecovery('error')
    return false
  } catch (e) {
    if (mode === 'steer') setComposerSendFeedback(context, 'send.steerRejected', 'error', e?.message || String(e))
    if (composerContext() === context) {
      setSessionRecovery('error', e?.message)
      toast(t(files.length ? 'composer.fileUploadFailed' : 'composer.imageReadFailed', { msg: e?.message || e }), 'err')
    }
    return false
  } finally {
    pendingPrompts.delete(sessionId)
    composerSending = false
    buttons.forEach(button => { button.disabled = false })
    renderComposerSend()
  }
}

async function encodeComposerImagesFor(images) {
  return Promise.all(images.map(async item => ({
    type: 'image', mediaType: item.file.type, data: bytesToBase64(new Uint8Array(await item.file.arrayBuffer())),
    ...(item.file.name ? { name: item.file.name } : {})
  })))
}

async function sendMessage(requestedMode) {
  if (state.composerFiles?.isPreparing?.() || state.composerImagePreparing) {
    toast(t('composer.compressingImage'), 'err')
    return
  }
  const input = $('composer-input')
  if (typeof window !== 'undefined') window.DshSlashSuggestions?.close()
  const originalText = input.value
  const clean = originalText.trim()
  // Quoted selections are composed into the same user message as Markdown
  // blockquotes; the Host receives one ordinary prompt and sees no client-made
  // approval/reference side channel. A slash command keeps its leading token.
  const quoted = clean && !clean.startsWith('/') && typeof composerTools !== 'undefined' ? composerTools?.quotes() || [] : []
  const quoteText = quoted.length ? window.DshComposerTools.formatQuotes(quoted) : ''
  const text = [quoteText, clean].filter(Boolean).join('\n\n')
  const context = composerContext()
  const images = state.composerImages.slice()
  const files = state.composerFiles?.items() || []
  if ((!text && !images.length && !files.length) || !state.current) return
  if (files.length && clean.startsWith('/')) { toast(t('composer.fileSlashUnsupported'), 'err'); return }
  if (images.length && clean.startsWith('/')) { toast(t('composer.imageSlashUnsupported'), 'err'); return }
  const mode = typeof requestedMode === 'string' ? requestedMode : composerSendMode()
  if (await sendSessionContent(text, images, mode, files) && composerContext() === context) {
    if (input.value === originalText) { input.value = ''; autosize(input) }
    if (typeof composerDrafts !== 'undefined') {
      const drafts = globalThis.DshTablet?.drafts?.() || composerDrafts
      if (drafts.get(state.current) === originalText) drafts.delete(state.current)
    }
    if (state.composerImages.length === images.length && images.every((item, i) => item === state.composerImages[i])) clearComposerImages()
    if (files.length) state.composerFiles?.discard(files)
    if (quoted.length) composerTools?.clearQuotes(quoted.map(quote => quote.id))
  }
}

function insertMenuCommand(command) {
  if (typeof composerTools !== 'undefined' && composerTools?.insertCommand?.(command)) return
  const input = $('composer-input')
  input.value = '/' + command + ' ' + (input.value.trim() ? input.value : '')
  input.focus()
  autosize(input)
}
function hideComposerMenu() {
  $('composer-menu').classList.add('hidden')
  $('btn-plus').classList.remove('active')
}

/* ---------------- B/C 输入、搜索与管理 ---------------- */
function bcEnglish() { return I18N.lang === 'en' }
function bcText(zh, en) { return bcEnglish() ? en : zh }

async function bcRpc(method, payload, options = {}) {
  return rpc(method, payload, Number.isFinite(options.timeoutMs) ? options.timeoutMs : 45000, options.signal || null)
}

function composerToolsHost() {
  return {
    scope: () => ({ key: JSON.stringify([composerGeneration, state.current]), sessionId: state.current || '', connection: captureConnection() }),
    async listReferences(scope, query) {
      const sessionId = scope?.sessionId || state.current
      if (!sessionId) return null
      const [files, sessions] = await Promise.allSettled([
        bcRpc('fileReferences.list', { sessionId, query: String(query || '') }, { timeoutMs: 12000 }),
        bcRpc('sessionReferenceResolver.candidates', { sessionId, query: String(query || '') }, { timeoutMs: 12000 }),
      ])
      if (files.status !== 'fulfilled' && sessions.status !== 'fulfilled') return null
      const references = []
      if (files.status === 'fulfilled' && Array.isArray(files.value)) {
        for (const row of files.value) {
          const insert = window.DshComposerTools.fileReferenceMention(row)
          if (!insert) continue
          references.push({
            insert,
            label: row?.kind === 'directory' ? String(row?.path || '') + '/' : String(row?.path || ''),
            detail: row?.kind === 'directory' ? bcText('目录', 'Directory') : bcText('文件', 'File'),
            kind: 'file',
            allowed: true,
          })
        }
      }
      if (sessions.status === 'fulfilled' && Array.isArray(sessions.value)) {
        for (const row of sessions.value) {
          if (typeof row?.mention !== 'string' || !row.mention.startsWith('@')) continue
          references.push({
            insert: row.mention,
            label: row.displayTitle || row.label || row.sessionId || '',
            detail: row.cwd || '',
            kind: 'session',
            allowed: true,
          })
        }
      }
      return { supported: true, references }
    },
    notice: (text, kind) => toast(text, kind === 'err' ? 'err' : ''),
  }
}

let quoteSelectionButton = null
function selectedMessageQuote() {
  const selection = window.getSelection?.()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const history = $('history')
  if (!history || !range.commonAncestorContainer) return null
  const startNode = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
  const endNode = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer
  const startMessage = startNode?.closest?.('.msg')
  const endMessage = endNode?.closest?.('.msg')
  if (!startMessage || !endMessage || startMessage !== endMessage || !history.contains(startMessage)) return null
  const text = selection.toString().replace(/\r\n?/g, '\n').trim()
  if (!text) return null
  const role = startMessage.classList.contains('user') ? 'user' : startMessage.classList.contains('assistant') ? 'assistant' : ''
  const messageId = startMessage.dataset.seq || ''
  const rect = range.getBoundingClientRect()
  return { text, role, messageId, rect }
}

function hideQuoteSelectionButton() {
  if (!quoteSelectionButton) return
  quoteSelectionButton.hidden = true
  quoteSelectionButton.classList.add('hidden')
}

function updateQuoteSelectionButton() {
  if (!quoteSelectionButton || !composerTools) return
  const selected = selectedMessageQuote()
  if (!selected) { hideQuoteSelectionButton(); return }
  const rect = selected.rect
  const x = Math.max(8, Math.min(window.innerWidth - 150, rect.left + rect.width / 2 - 70))
  const y = Math.max(8, Math.min(window.innerHeight - 56, rect.bottom + 8))
  quoteSelectionButton.style.left = x + 'px'
  quoteSelectionButton.style.top = y + 'px'
  quoteSelectionButton.hidden = false
  quoteSelectionButton.classList.remove('hidden')
  quoteSelectionButton.dataset.ready = '1'
}

function initQuoteSelection() {
  if (quoteSelectionButton) return
  quoteSelectionButton = document.createElement('button')
  quoteSelectionButton.type = 'button'
  quoteSelectionButton.className = 'ct-quote-pick hidden'
  quoteSelectionButton.hidden = true
  quoteSelectionButton.textContent = t('composer.quoteSelection')
  quoteSelectionButton.addEventListener('pointerdown', event => event.preventDefault())
  quoteSelectionButton.addEventListener('click', event => {
    event.preventDefault()
    const selected = selectedMessageQuote()
    hideQuoteSelectionButton()
    if (!selected || !composerTools) return
    composerTools.addQuote({ messageId: selected.messageId, role: selected.role, text: selected.text })
    window.getSelection?.()?.removeAllRanges?.()
    toast(t('composer.quoteAdded'), 'ok')
  })
  document.body.append(quoteSelectionButton)
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === $('composer-input')) return
    updateQuoteSelectionButton()
  })
  window.addEventListener('scroll', hideQuoteSelectionButton, { passive: true })
  window.addEventListener('resize', hideQuoteSelectionButton)
}

function initComposerToolsUi() {
  if (composerTools || !window.DshComposerTools) return
  const input = $('composer-input')
  const composer = input?.closest?.('.composer')
  const wrap = $('composer-wrap')
  if (!input || !composer || !wrap) return
  const anchor = document.createElement('div')
  anchor.className = 'ct-anchor'
  const menu = document.createElement('div')
  menu.id = 'composer-tools-menu'
  menu.className = 'ct-menu hidden'
  menu.hidden = true
  anchor.append(menu)
  const quotes = document.createElement('div')
  quotes.id = 'composer-tools-quotes'
  quotes.className = 'ct-quotes hidden'
  quotes.hidden = true
  const hint = document.createElement('p')
  hint.id = 'composer-tools-hint'
  hint.className = 'ct-hint hidden'
  hint.hidden = true
  composer.before(anchor)
  composer.before(quotes)
  composer.before(hint)
  composerTools = window.DshComposerTools.create({
    input,
    menu,
    hint,
    quoteList: quotes,
    host: composerToolsHost(),
    commands: false,
    onChange: () => autosize(input),
  })
  initQuoteSelection()
}

function syncComposerToolsScope() {
  composerTools?.setScope?.({ key: JSON.stringify([composerGeneration, state.current]), sessionId: state.current || '', connection: captureConnection() })
}

function sessionSearchAdapter() {
  return {
    rpc: bcRpc,
    sessions: () => (state.sessions || []).filter(s => s && s.sessionId && s.origin !== 'subagent' && s.blank !== true),
    workspaces: () => workspaceItems(),
    archivedSessionIds: () => state.wbArchived || [],
    pinnedSessionIds: () => state.wbPinned || [],
    titleOf: session => titleOf(session),
    historyRoot: () => $('history'),
    openSession: async (sessionId) => {
      closeGroupDrawer({ restoreFocus: false })
      await openSession(sessionId)
    },
    notice: (message) => toast(message),
  }
}

function initSessionSearchUi() {
  if (!window.DshSessionSearch) return
  $('group-drawer-search')?.classList.remove('hidden')
  const shortcut = $('btn-search-sessions')
  shortcut?.classList.remove('hidden')
  shortcut?.addEventListener('click', () => {
    openGroupDrawer(shortcut, '')
    setGroupDrawerPanel('search', false)
    $('session-search-host').querySelector('[data-dr-search-input]')?.focus({ preventScroll: true })
  })
}

function refreshDrawerSearch() {
  if (!sessionSearchConnection?.valid()) {
    sessionSearchController?.cancelSearch()
    sessionSearchMount?.destroy()
    sessionSearchConnection = captureConnection()
    sessionSearchController = window.DshSessionSearch.init(sessionSearchAdapter())
    sessionSearchMount = window.DshSessionSearch.mount($('session-search-host'), sessionSearchController, {
      enhanceWorkspaceSelect: enhanceCustomSelect,
    })
  }
  sessionSearchController.syncCatalog()
  sessionSearchMount?.refresh()
}

function workspaceRemovalConfirmation(request) {
  const impact = request?.impact || {}
  const lines = [
    bcText(`移除工作区登记「${request?.displayTitle || impact.name || ''}」？`, `Remove the workspace registration "${request?.displayTitle || impact.name || ''}"?`),
    bcText('只删除工作区登记，不删除磁盘目录、文件或会话历史。', 'Only the Workspace registration is removed; directories, files and conversation history stay on disk.'),
    bcText(`该工作区关联 ${impact.total || 0} 个会话${impact.archivedCount ? `（${impact.archivedCount} 个已归档）` : ''}。移除后这些会话将不再按该工作区分组。`, `${impact.total || 0} conversation(s) are associated${impact.archivedCount ? `, ${impact.archivedCount} archived` : ''}. Their Workspace grouping disappears after removal.`),
  ]
  return window.confirm(lines.join('\n\n'))
}

function promptWorkspaceTitle({ workspace, current }) {
  const value = window.prompt(t('workspace.renamePrompt'), current || workspace?.title || '')
  return value == null ? null : String(value)
}

function initSessionManagementUi() {
  if (sessionManager || !window.DshSessionManagement) return
  sessionManager = window.DshSessionManagement.init({
    rpc: bcRpc,
    sessions: () => state.sessions,
    workspaces: () => workspaceItems(),
    archivedSessionIds: () => state.wbArchived || [],
    pinnedSessionIds: () => state.wbPinned || [],
    titleOf: session => titleOf(session),
    refresh: async () => { await Promise.all([refreshWorkbench(), refreshSessions({ workbench: false })]) },
    confirm: workspaceRemovalConfirmation,
    promptTitle: promptWorkspaceTitle,
    toast,
  })
  const manageButton = document.createElement('button')
  manageButton.id = 'btn-manage-workspaces'
  manageButton.type = 'button'
  manageButton.className = 'mini-btn'
  manageButton.textContent = t('workspace.manage')
  $('session-workspace-files')?.after(manageButton)
  manageButton.addEventListener('click', openWorkspaceAdmin)
  $('btn-archived-list')?.addEventListener('click', openArchivedList)
  $('workspace-connection')?.addEventListener('click', () => $('conn-badge').click())
  $('drawer-archive')?.addEventListener('click', () => {
    closeGroupDrawer()
    openArchivedList()
  })
  const dialog = $('session-actions')
  if (dialog) {
    const box = document.createElement('div')
    box.id = 'session-admin-actions'
    dialog.querySelector('#btn-archive-session')?.before(box)
    window.DshSessionManagement.bindWorkspaceAdmin(box, sessionManager, {
      onResult: result => { if (result?.ok) renderSessions() },
    })
  }
  updateBcControlLabels()
}

function ensureWorkspaceAdminModal() {
  let modal = $('modal-workspace-admin')
  if (modal) return modal
  modal = document.createElement('div')
  modal.id = 'modal-workspace-admin'
  modal.className = 'modal hidden'
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  modal.setAttribute('aria-labelledby', 'workspace-admin-title')
  modal.innerHTML = `<div class="modal-card"><div id="workspace-admin-title" class="modal-title"></div><div class="modal-body" id="workspace-admin-host"></div><div class="modal-actions"><button type="button" class="btn subtle" data-workspace-admin-close></button></div></div>`
  document.body.append(modal)
  const close = () => modal.classList.add('hidden')
  modal.addEventListener('click', event => {
    if (event.target === modal || event.target.closest('[data-workspace-admin-close]')) close()
  })
  modal.querySelector('[data-workspace-admin-close]').textContent = t('modal.close')
  modal.querySelector('#workspace-admin-title').textContent = t('workspace.manage')
  return modal
}

function openWorkspaceAdmin() {
  if (!sessionManager) return
  const modal = ensureWorkspaceAdminModal()
  sessionManager.hydrate()
  if (!workspaceAdminMount) {
    workspaceAdminMount = window.DshSessionManagement.mountWorkspaceAdmin($('workspace-admin-host'), sessionManager, {
      promptTitle: promptWorkspaceTitle,
      onResult: result => { if (result?.ok) { renderSessions(); workspaceAdminMount?.refresh() } },
    })
  } else workspaceAdminMount.refresh()
  modal.querySelector('#workspace-admin-title').textContent = t('workspace.manage')
  modal.querySelector('[data-workspace-admin-close]').textContent = t('modal.close')
  modal.classList.remove('hidden')
}

function refreshSessionAdminActions() {
  const box = $('session-admin-actions')
  const session = state.byId.get(state.current)
  if (!box || !sessionManager || !session) return
  box.innerHTML = window.DshSessionManagement.renderSessionAdminActions(session, sessionManager.getState())
  const pin = box.querySelector?.('[data-dr-session-admin-action$="pin-session"]')
  if (pin) pin.insertAdjacentHTML('afterbegin','<svg class="portrait-only" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="m14 3 7 7-3 1-4 5-1 5L3 11l5-1 5-4zM8 16l-5 5"/></svg>')
}

function openArchivedList() {
  $('session-workspace-actions').open = false
  const list = document.createElement('div')
  list.className = 'phone-archive-list'
  const dialog = window.DshWorkflow.detail($('btn-archived-list').textContent, list)
  const connection = captureConnection()
  function draw() {
    list.replaceChildren()
    const ids = new Set(state.wbArchived)
    for (const session of topLevelSessions().filter(s => ids.has(s.sessionId))) {
      const row = document.createElement('div')
      const title = document.createElement('bdi')
      title.textContent = titleOf(session)
      const restore = document.createElement('button')
      restore.className = 'mini-btn'
      restore.textContent = t('session.unarchive')
      restore.addEventListener('click', async () => {
        if (!connection.valid()) { dialog.close(); return }
        restore.disabled = true
        try { await unarchiveSessionFromList(session.sessionId) }
        finally {
          if (!connection.valid()) dialog.close()
          else if (dialog.open) draw()
        }
      })
      row.append(title, restore)
      list.append(row)
    }
    if (!list.children.length) list.textContent = I18N.lang === 'en' ? 'No archived conversations' : '暂无已归档会话'
  }
  draw()
}

async function unarchiveSessionFromList(sessionId) {
  if (!sessionManager) return
  await sessionManager.unarchive(sessionId)
  renderSessions()
}

function updateBcControlLabels() {
  const manage = $('btn-manage-workspaces')
  if (manage) manage.textContent = t('workspace.manage')
  if (quoteSelectionButton) quoteSelectionButton.textContent = t('composer.quoteSelection')
  const modal = $('modal-workspace-admin')
  if (modal) {
    modal.querySelector('#workspace-admin-title').textContent = t('workspace.manage')
    modal.querySelector('[data-workspace-admin-close]').textContent = t('modal.close')
  }
}

function initBcFeatures() {
  initComposerToolsUi()
  initSessionSearchUi()
  initSessionManagementUi()
  initReviewFeatures()
  syncComposerToolsScope()
}

function isPlanReviewQuestion(question) {
  return !!window.DshPlanReview?.planReviewOf?.(question?.questions)
}

function planReviewSnapshot(sessionId) {
  const session = state.byId.get(sessionId)
  const plan = session?.projections?.values?.plan
  return {
    plan,
    questions: (state.questions || []).filter(frame => String(frame?.sessionId || '') === String(sessionId || '')),
    connected: !!state.streamsOk?.mux,
    readOnly: session?.origin === 'subagent',
    capability: plan === undefined ? undefined : true,
  }
}

function updatePlanReviewVisibility(view) {
  if (!planReviewHost) return
  planReviewHost.classList.toggle('hidden', !window.DshPlanReview.hasContent(view))
}

function refreshPlanReview() {
  if (!planReviewController) return
  let view = null
  try { view = planReviewController.render() } catch {}
  updatePlanReviewVisibility(view)
  return view
}

function turnDiffEnabled() {
  return LS.get('turnDiffEnabled', '0') === '1'
}

async function fetchHostChangesJson(path, query) {
  const connection = captureConnection()
  const url = new URL(apiUrl(path), location.href)
  for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, String(value))
  const res = await fetch(url.href, {
    headers: { authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() },
    cache: 'no-store',
    signal: AbortSignal.timeout(45000),
  })
  if (res.status === 401 && connection.valid()) authFailure()
  let data = null
  try { data = await res.json() } catch {}
  return { ok: res.ok, status: res.status, data }
}

function initReviewFeatures() {
  if (window.DshPlanReview && !planReviewController) {
    const anchor = $('session-cards')
    if (anchor) {
      planReviewHost = document.createElement('section')
      planReviewHost.id = 'plan-review-host'
      planReviewHost.className = 'plan-review-host hidden'
      planReviewHost.setAttribute('aria-live', 'polite')
      anchor.after(planReviewHost)
      planReviewController = window.DshPlanReview.create({
        command: async line => ({ executed: await runSlashCommand(line, true) }),
        respond: (rpcId, value) => respond(rpcId, value),
        state: {
          sessionId: () => state.current,
          connection: captureConnection,
          snapshot: sessionId => planReviewSnapshot(sessionId),
          entries: sessionId => state.current === sessionId ? state.history.visible : [],
        },
        dom: { root: planReviewHost, entry: $('btn-plan-enter') },
        onOpenPlan: () => {},
        notify: (message, kind) => { if (message) toast(message, kind === 'err' ? 'err' : '') },
      })
      updatePlanReviewVisibility(planReviewController.view())
    }
  }
  if (window.DshTurnDiff && !turnDiffController) {
    turnDiffController = window.DshTurnDiff.create({
      state: {
        sessionId: () => state.current,
        entries: sessionId => state.current === sessionId ? state.history.visible : [],
      },
      fetchJson: fetchHostChangesJson,
      onView: view => globalThis.DshTablet?.changes?.(view),
      onSummary: ({ sessionId, seq, turn, total }) => {
        if (sessionId === state.current) forwardTaskEvent(sessionId, { type: 'workspace/changes', seq, data: { turn, total, summaryUpdate: true } })
      },
      layout: 'mobile',
      enabled: turnDiffEnabled,
      chatFiles: true,
      notify: (message, kind) => { if (message) toast(message, kind === 'err' ? 'err' : '') },
    })
    turnDiffController.setEnabled(turnDiffEnabled())
    window.DshTurnDiff.bind($('history'), turnDiffController, () => {
      const toggle = $('opt-turn-diff')
      if (toggle && !toggle.checked) toggle.click()
    })
  }
  initTurnDiffSetting()
}

function initTurnDiffSetting() {
  const page = $('settings-page-general')
  if (!page || $('opt-turn-diff')) return
  // The optional Workflow shell restructures this page after boot; attach to
  // its stable card when present, else to the static group/page for plain UI.
  const group = page.querySelector('[data-workflow-settings-slot="input"]')
    || page.querySelector('[data-workflow-settings-slot]')
    || page.querySelector('.settings-group:last-child')
    || page
  const row = document.createElement('div')
  row.className = 'setting-row'
  row.innerHTML = `<div><div class="setting-name"></div><div class="setting-desc"></div></div><label class="switch"><input type="checkbox" id="opt-turn-diff"><span class="slider"></span></label>`
  row.querySelector('.setting-name').textContent = t('settings.turnDiffTitle')
  row.querySelector('.setting-desc').textContent = t('settings.turnDiffDesc')
  group.append(row)
  const checkbox = row.querySelector('#opt-turn-diff')
  checkbox.checked = turnDiffEnabled()
  checkbox.addEventListener('change', () => {
    LS.set('turnDiffEnabled', checkbox.checked ? '1' : '0')
    turnDiffController?.setEnabled(checkbox.checked)
    if (state.current) renderHistory(false, 'keep')
  })
}

function updateTurnDiffSettingLabel() {
  const row = $('opt-turn-diff')?.closest('.setting-row')
  if (!row) return
  const name = row.querySelector('.setting-name')
  const desc = row.querySelector('.setting-desc')
  if (name) name.textContent = t('settings.turnDiffTitle')
  if (desc) desc.textContent = t('settings.turnDiffDesc')
}

// 主机拥有权限模式（沙箱+审批捆绑）与可选目录；Remote 只按主机返回渲染，
// 不为未安装或不存在的预设造选项。旧主机没有该目录时回退三种沙箱模式。
// 目录直接作为“指令”列表中的权限模式行显示，Auto review 可用时同样出现在这里。
function currentPermissionPreset() {
  const perms = state.current ? proj(state.byId.get(state.current), 'permissions') : null
  return typeof perms?.currentValue === 'string' ? perms.currentValue : ''
}

let permissionPresetRequest = 0
function refreshPermissionPresets() {
  const submenu = $('permission-submenu')
  if (!submenu || !window.DshPermissionPresets) return
  const request = ++permissionPresetRequest
  const sessionId = state.current
  const permissionConnection = captureConnection()
  void window.DshPermissionPresets.open({
    container: submenu,
    current: currentPermissionPreset(),
    connection: permissionConnection,
    currentValid: () => permissionConnection.valid() && state.current === sessionId && request === permissionPresetRequest,
    rpc,
    t,
    toast,
    request: async (value) => {
      if (!permissionConnection.valid() || !sessionId || state.current !== sessionId || request !== permissionPresetRequest) return false
      return runSlashCommand('/permission ' + value, true)
    },
    close: hideComposerMenu,
  })
}

function toggleComposerMenu() {
  const menu = $('composer-menu')
  const show = menu.classList.contains('hidden')
  menu.classList.toggle('hidden', !show)
  $('btn-plus').classList.toggle('active', show)
  if (show) refreshPermissionPresets()
  if (show) void window.DshSlashSuggestions?.openPanel()
  if (show && !state.models.loaded && !state.models.loading) loadSessionModels()
}

function isMobileDevice() {
  return !!CAP?.isNativePlatform?.() || /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent || '')
}
function mobileEnterAction() {
  return LS.get('mobileEnterAction', 'newline') === 'send' ? 'send' : 'newline'
}

async function loadSessionModels() {
  if (!state.current || (state.models.loading && state.models.owner === state.current)) return
  const connection = captureConnection(), sessionId = state.current, models = state.models
  if (models.owner !== sessionId) {
    models.owner = sessionId
    models.current = null
    models.groups = []
    models.loaded = false
    models.failures = []
  }
  const request = models.request = (models.request || 0) + 1
  const valid = () => connection.valid() && state.current === sessionId && state.models === models && models.request === request
  models.loading = true
  renderModelMenu()
  try {
    const v = await rpc('session.models', { sessionId })
    if (!valid()) return
    models.groups = v.groups || []
    models.current = v.current || null
    models.failures = v.failures || []
    models.loaded = true
  } catch (e) {
    if (!valid()) return
    if (e.message === 'AUTH') { models.loading = false; renderModelMenu(); authFailure(); return }
    toast(t('models.loadFailed', { msg: e.message }), 'err')
  }
  state.models.loading = false
  renderModelMenu()
}

function renderModelMenu() {
  if (typeof renderPhoneModels === 'function') renderPhoneModels()
  const box = $('menu-models')
  if (!box) return
  if (state.models.loading) { box.innerHTML = '<span>' + t('models.loading') + '</span>'; return }
  const groups = state.models.groups || []
  if (!groups.length) {
    box.innerHTML = '<span>' + ((state.models.failures || []).map(f => f.name + ' ' + t('models.unavailable')).join('；') || t('models.none')) + '</span>'
    const effortGroup = $('menu-effort-group')
    if (effortGroup) effortGroup.classList.add('hidden')
    return
  }
  const cur = state.models.current
  box.innerHTML = groups.map(g => `
    <div style="width:100%">
      <div class="model-provider">${esc(g.name || g.id)}</div>
      <div class="menu-chips">${(g.models || []).map(m => {
        const isCur = cur && cur.provider === g.id && cur.model === m.id
        return `<button class="model-chip ${isCur ? 'current' : ''}" data-model="${esc(m.id)}" data-provider="${esc(g.id)}">${esc(m.name || m.id)}</button>`
      }).join('')}</div>
    </div>`).join('')
  box.querySelectorAll('[data-model]').forEach(btn =>
    btn.addEventListener('click', () => selectSessionModel(btn.dataset.provider, btn.dataset.model)))
  renderEffortMenu()
}

function renderEffortMenu() {
  const group = $('menu-effort-group')
  const box = $('menu-efforts')
  if (!group || !box) return
  const cur = state.models.current
  const provider = (state.models.groups || []).find(g => g.id === cur?.provider)
  const model = (provider?.models || []).find(m => m.id === cur?.model)
  const { efforts, defaultEffort, custom } = reasoningEffortOptions(model)
  group.classList.toggle('hidden', !cur || !efforts.length)
  box.innerHTML = efforts.map(e => {
    const isCur = cur?.reasoningEffort === e.id || (!cur?.reasoningEffort && e.id === defaultEffort)
    return `<button class="menu-chip ${isCur ? 'current' : ''}" data-effort="${esc(e.id)}" title="${esc(e.description || '')}">${esc(e.name || e.id)}</button>`
  }).join('') + (custom ? `<span class="effort-hint">${esc(t('models.effortCustomHint'))}</span>` : '')
  box.querySelectorAll('[data-effort]').forEach(btn =>
    btn.addEventListener('click', () => selectSessionEffort(btn.dataset.effort)))
}

function reasoningEffortOptions(model) {
  const raw = Array.isArray(model?.reasoning?.efforts) && model.reasoning.efforts.length
    ? model.reasoning.efforts
    : (Array.isArray(model?.reasoningEfforts) && model.reasoningEfforts.length ? model.reasoningEfforts : null)
  const names = {
    low: t('models.effortLow'), high: t('models.effortHigh'), max: t('models.effortMax'), off: t('models.effortOff')
  }
  if (raw) {
    return {
      efforts: raw.map(e => typeof e === 'string' ? { id: e, name: names[e] || e } : e),
      defaultEffort: model?.reasoning?.defaultEffort,
      custom: !model?.reasoning?.efforts
    }
  }
  return {
    efforts: ['low', 'high', 'max'].map(id => ({ id, name: names[id] })),
    defaultEffort: undefined,
    custom: true
  }
}

async function selectSessionEffort(effortId) {
  const cur = state.models.current
  if (!state.current || !cur) return
  const connection = captureConnection(), sessionId = state.current, models = state.models
  const request = models.request = (models.request || 0) + 1
  const v = await safeRpc('session.selectModel', {
    sessionId, provider: cur.provider, model: cur.model, reasoningEffort: effortId
  }, t('models.effortFailed'))
  if (!connection.valid() || state.current !== sessionId || state.models !== models || models.request !== request) return
  if (v?.selected) {
    state.models.current = v.selected
    renderEffortMenu()
    toast(t('models.effortSwitched', { effort: effortId }), 'ok')
  }
}

async function selectSessionModel(provider, modelId) {
  if (!state.current) return
  const connection = captureConnection(), sessionId = state.current, models = state.models
  const request = models.request = (models.request || 0) + 1
  const group = (state.models.groups || []).find(g => g.id === provider)
  const model = (group?.models || []).find(m => m.id === modelId)
  const payload = { sessionId, provider, model: modelId }
  const effort = model?.reasoning?.defaultEffort || model?.reasoning?.efforts?.[0]?.id
  if (effort) payload.reasoningEffort = effort
  const v = await safeRpc('session.selectModel', payload, t('models.switchFailed'))
  if (!connection.valid() || state.current !== sessionId || state.models !== models || models.request !== request) return
  if (v?.selected) {
    state.models.current = v.selected
    renderModelMenu()
    toast(t('models.switched', { model: v.selected.model }), 'ok')
  }
}

async function cancelSession() {
  if (!state.current) return
  if (!confirm(t('session.confirmStop'))) return
  const v = await safeRpc('session.cancel', { sessionId: state.current }, t('session.stopFailed'))
  if (v?.accepted) { setSessionRecovery('ready'); toast(t('session.stopRequested'), 'ok') }
}

let renamePendingSessionId = null
function renameSession(sessionId = state.current) {
  const session = state.byId.get(sessionId)
  if (!session) return
  renamePendingSessionId = sessionId
  $('rename-session-meta').textContent = [$('brand-group-name')?.textContent, sessionWorkspaceName(session)].filter(Boolean).join(' · ')
  $('rename-session-input').value = sessionTitleValue(session)
  $('modal-rename').classList.remove('hidden')
  setTimeout(() => { $('rename-session-input').focus(); $('rename-session-input').select() }, 40)
}
function closeRenameSession() {
  renamePendingSessionId = null
  $('modal-rename').classList.add('hidden')
}
async function confirmRenameSession() {
  const sessionId = renamePendingSessionId
  if (!sessionId) return
  const connection = captureConnection()
  const title = $('rename-session-input').value.trim()
  if (!title) return toast(t('session.renameEmpty'), 'err')
  const button = $('rename-confirm')
  button.disabled = true
  setSessionRecovery('resuming')
  try {
    const value = await safeRpc('session.rename', { sessionId, title }, t('session.renameFailed'))
    if (!connection.valid() || renamePendingSessionId !== sessionId) return
    if (value == null) { setSessionRecovery('error'); return }
    if (value != null) applyProjection(sessionId, 'title', value.title || title, value.seq)
    closeRenameSession()
    setSessionRecovery('ready')
    toast(t('session.renamed'), 'ok')
    await refreshSessions()
  } finally {
    button.disabled = false
  }
}

function loadSessionPresets(prefix) {
  return window.DshSessionPresets.open({select:$(prefix+'-agent-preset'),hint:$(prefix+'-agent-preset-hint'),rpc,connection:captureConnection(),
    rendered: rows => { if (prefix === 'new-session') window.DshWorkflow?.drawerPresets?.(rows) }})
}
async function newSession(preferredWorkspace = '') {
  if (!state.token) { showView('view-settings'); return }
  const connection = captureConnection()
  if (await prepareNewSessionForm(preferredWorkspace, connection.valid)) $('modal-new-session').classList.remove('hidden')
}
async function prepareNewSessionForm(preferredWorkspace, current) {
  if (!workspaceItems().length) await refreshWorkbench()
  if (!current()) return false
  const preferred = typeof preferredWorkspace === 'string' && preferredWorkspace || workspaceById(state.workspaceFilter)?.workspaceId || LS.get('lastNewSessionWorkspaceV1', '')
  renderNewSessionWorkspace(preferred)
  void loadSessionPresets('new-session')
  return true
}
function renderNewSessionWorkspace(preferredId = '') {
  const items = workspaceItems()
  const select = $('new-session-workspace')
  if (!select) return
  const current = workspaceById(preferredId || select.value)?.workspaceId || items[0]?.workspaceId || ''
  select.innerHTML = workspaceOptionsHtml({ selected: current })
  select.disabled = !items.length
  enhanceCustomSelect(select)
  const workspace = workspaceById(select.value)
  $('new-session-workspace-name').textContent = workspace ? workspaceName(workspace) : ''
  $('new-session-workspace-path').textContent = workspace?.path || ''
  window.DshWorkflow?.drawerWorkspace?.(workspace && workspaceName(workspace), workspace?.path)
  $('new-session-empty').classList.toggle('hidden', !!items.length)
  $('new-session-create').disabled = !workspace
}
function closeNewSessionModal() {
  if (isGroupDrawerPanel('new')) { setGroupDrawerPanel(''); return }
  $('modal-new-session').classList.add('hidden')
}
async function createSessionInWorkspace() {
  if (createSessionInWorkspace.busy) return
  const connection = captureConnection()
  const workspaceId = $('new-session-workspace').value
  if (!workspaceById(workspaceId)) return toast(t('newSession.chooseWorkspace'), 'err')
  const preset = window.DshSessionPresets.selection($('new-session-agent-preset'))
  if (!preset.valid) return toast(window.DshSessionPresets.staleMessage(), 'err')
  const button = $('new-session-create')
  createSessionInWorkspace.busy = true
  button.disabled = true
  try {
    const v = await safeRpc('session.create', { workspaceId: workspaceId, ...preset.payload }, t('home.createFailed'))
    if (!connection.valid() || !v?.sessionId) return
    // Never repurpose the session-list filter for a newly created session: "sort by
    // time" must keep showing every workspace. Remember it for the next create only.
    state.fs.workspaceId = workspaceId
    LS.set('fsWorkspaceIdV1', workspaceId)
    LS.set('lastNewSessionWorkspaceV1', workspaceId)
    closeNewSessionModal()
    toast(t('home.created'), 'ok')
    const workspace = workspaceById(workspaceId)
    const session = { sessionId: v.sessionId, cwd: workspace?.path || '', running: false, projections: { values: {} } }
    state.byId.set(session.sessionId, session)
    state.sessions.unshift(session)
    void openSession(session.sessionId)
    void refreshSessions()
  } finally { createSessionInWorkspace.busy = false; button.disabled = false }
}

let archivePendingSessionId = null
function archiveSession(sessionId) {
  const session = state.byId.get(sessionId)
  if (!session) return
  archivePendingSessionId = sessionId
  $('archive-session-title').textContent = titleOf(session)
  const phone = document.body.classList.contains('phone-portrait')
  const modal = $('modal-archive')
  modal.querySelector('.modal-title').textContent = phone ? bcText('归档这条会话？', 'Archive this conversation?') : t('session.archiveTitle')
  modal.querySelector('.archive-modal-desc').textContent = phone ? bcText('归档会将这条会话从普通列表中隐藏，保留对话记录。', 'Archiving hides this conversation from the main list and keeps its history.') : t('session.archiveDesc')
  $('archive-dismiss').setAttribute('aria-label', t('modal.close'))
  $('archive-session-workspace').textContent = phone ? sessionOrigin(session) : sessionWorkspaceLabel(session)
  $('modal-archive').classList.remove('hidden')
}
function closeArchiveConfirm() {
  archivePendingSessionId = null
  $('modal-archive').classList.add('hidden')
}
async function confirmArchiveSession() {
  const sessionId = archivePendingSessionId
  if (!sessionId) return
  const connection = captureConnection(), history = state.history
  const button = $('archive-confirm')
  button.disabled = true
  try {
    const value = await safeRpc('workspace.archiveSession', { sessionId }, t('session.archiveFailed', { msg: '' }))
    if (value == null || !connection.valid() || archivePendingSessionId !== sessionId) return
    closeArchiveConfirm()
    toast(t('session.archived'), 'ok')
    await refreshSessions()
    if (connection.valid() && state.current === sessionId && state.history === history) void closeSession({ archived:true })
  } finally {
    button.disabled = false
  }
}

let swipeTracking = null
let swipeSuppressClickUntil = 0
function closeRevealedSwipes(except = null) {
  document.querySelectorAll('.session-swipe.revealed').forEach(row => {
    if (row !== except) row.classList.remove('revealed')
  })
}
// Leave the outer edge to Android Back. Resolve a single intent at touch
// start so a host switch can never also open a drawer or archive a row.
function navigationSwipe(kind, dx, dy, threshold=54) {
  if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy)*1.7) return ''
  if (kind === 'tabs') return dx < 0 ? 'next' : 'previous'
  if (kind === 'drawer' || kind === 'list') return dx < 0 ? kind : ''
  return dx > 0 ? kind : ''
}
function bindNavigationSwipe() {
  let gesture
  const reset = () => { gesture = null }
  const blocked = () => !!document.querySelector('dialog[open]:not(.hub-reader),.modal:not(.hidden),.sheet-backdrop:not(.hidden),.reorder-dragging,.custom-select-open') ||
    !!window.getSelection()?.toString()
  document.addEventListener('touchstart', event => {
    reset()
    const node = event.target
    if (event.touches.length !== 1 || event.defaultPrevented || blocked() ||
        node.closest('input,textarea,select,[contenteditable=true],pre,code,table,video,canvas,#composer-wrap,.session-swipe.revealed,.pad-splitter,.pad-inspector')) return
    const {clientX:x,clientY:y,identifier} = event.touches[0]
    if (x < 24 || x > innerWidth-24) return
    const reader = node.closest('.hub-reader')
    const strip = node.closest('#host-switch')
    const list = node.closest('#view-home')
    const chat = node.closest('#view-session')
    const pad = document.body.classList.contains('pad-work')
    let kind
    if (reader) kind = 'reader'
    else if (groupDrawerOpen()) {
      if (!node.closest('#group-drawer,#group-drawer-backdrop')) return
      kind = 'drawer'
    } else if (strip) {
      if (strip.querySelector('select')) return
      kind = 'tabs'
    } else if (pad && list && document.body.classList.contains('pad-list-open')) {
      if (node.closest('[data-session-swipe]')) return
      kind = 'list'
    } else {
      if (!node.closest('#main,.topbar') || node.closest('button,a,summary,[role=slider],#first-pair')) return
      const offset = x - (pad && chat ? chat.getBoundingClientRect().left : 0)
      if (offset < 0 || offset > 88) return
      if (pad && chat) kind = 'pane'
      else if (!globalThis.DshTablet?.embedded) kind = 'open'
    }
    if (!kind) return
    for (let p=node; p && p!==document.body; p=p.parentElement) {
      if (p.scrollWidth>p.clientWidth+2 && /auto|scroll/.test(getComputedStyle(p).overflowX)) return
    }
    gesture = { kind,x,y,identifier,node,strip,reader,axis:false }
  }, {capture:true,passive:true})
  document.addEventListener('touchmove', event => {
    if (!gesture) return
    if (event.touches.length!==1) return reset()
    const t=event.touches[0],dx=t.clientX-gesture.x,dy=t.clientY-gesture.y
    if (!gesture.axis) {
      if (Math.max(Math.abs(dx),Math.abs(dy))<10) return
      if (!navigationSwipe(gesture.kind,dx,dy,10)) return reset()
      gesture.axis=true
    }
    if (event.cancelable) event.preventDefault()
  }, {capture:true,passive:false})
  document.addEventListener('touchend', event => {
    const g=gesture
    reset()
    if (!g?.axis || event.touches.length || !g.node.isConnected || blocked()) return
    const t=event.changedTouches[0]
    if (!t || t.identifier!==g.identifier) return
    const action=navigationSwipe(g.kind,t.clientX-g.x,t.clientY-g.y)
    if (!action) return
    if (event.cancelable) event.preventDefault()
    if (g.reader?.open) return globalThis.DshDeviceHub?.backOffline()
    if (document.querySelector('dialog[open]')) return
    if (groupDrawerOpen()) {
      if (action==='drawer') closeGroupDrawer()
      return
    }
    if (action==='pane' || action==='list') return globalThis.DshTablet?.swipeList?.(action==='pane')
    if (action==='open') {
      const source = document.body.classList.contains('in-session') ? 'session-drawer-trigger' :
        document.body.classList.contains('pad') ? 'pad-shortcuts' : 'group-drawer-trigger'
      openGroupDrawer($(source))
    } else if (g.strip && !g.strip.hidden) {
      const buttons=[...g.strip.querySelectorAll('.hub-tab')]
      const index=buttons.findIndex(b=>b.getAttribute('aria-pressed')==='true')
      if(index>=0) buttons[index+(action==='next'?1:-1)]?.click()
    }
  }, {capture:true,passive:false})
  document.addEventListener('touchcancel',reset,{capture:true,passive:true})
  window.addEventListener('blur',reset)
  window.addEventListener('resize',reset)
}
function bindSessionSwipe() {
  const containers = [$('session-list'), $('wb-panel')].filter(Boolean)
  for (const list of containers) list.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) return
    const row = e.target.closest('[data-session-swipe]')
    if (!row) return
    closeRevealedSwipes(row)
    const touch = e.touches[0]
    swipeTracking = {
      row,
      startX: touch.clientX,
      startY: touch.clientY,
      offset: row.classList.contains('revealed') ? -92 : 0,
      axis: null
    }
  }, { passive: true })
  for (const list of containers) list.addEventListener('touchmove', e => {
    if (!swipeTracking || e.touches.length !== 1) return
    const touch = e.touches[0]
    const dx = touch.clientX - swipeTracking.startX
    const dy = touch.clientY - swipeTracking.startY
    if (!swipeTracking.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 8) {
      swipeTracking.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
    }
    if (swipeTracking.axis !== 'x') return
    e.preventDefault()
    const offset = Math.max(-92, Math.min(0, swipeTracking.offset + dx))
    swipeTracking.row.style.setProperty('--swipe-x', offset + 'px')
  }, { passive: false })
  for (const list of containers) list.addEventListener('touchend', () => {
    if (!swipeTracking) return
    if (swipeTracking.axis === 'x') {
      const row = swipeTracking.row
      const offset = parseFloat(row.style.getPropertyValue('--swipe-x') || swipeTracking.offset)
      row.classList.toggle('revealed', offset <= -46)
      row.style.removeProperty('--swipe-x')
      swipeSuppressClickUntil = Date.now() + 350
    }
    swipeTracking = null
  }, { passive: true })
  for (const list of containers) list.addEventListener('touchcancel', () => { swipeTracking = null }, { passive: true })
}

/* ---------------- 系统总览 / 待办 ---------------- */
let overviewDetector = null
let overviewPulse = null
let overviewStarting = true
function overviewChecks() {
  const { links } = connectionSnapshot()
  return {
    gateway: links.gateway.state === 'ok',
    dsh: links.dsh.state === 'ok',
    mux: links.mux.state === 'ws' || links.mux.state === 'poll',
    host: links.host.state === 'ws' || links.host.state === 'poll'
  }
}

function repairMissingStreams() {
  if (!state.selectingServer && !overviewStarting && !recoveryPending) getRealtimeStreams().repair()
}

async function probeOverviewLinks(signal) {
  const connection = captureConnection()
  await refreshConnectionHealth()
  if (!connection.valid() || signal.aborted) throw Error('stale check')
  return { gateway: connectionSnapshot().links.gateway.state === 'ok' }
}

function startOverviewDetection(force=false,identityChanged=false) {
  if(identityChanged)overviewDetector?.pause()
  if(!window.DshLinkCheck)return
  if(!overviewDetector)overviewDetector=new window.DshLinkCheck.LinkCheck({
    active:()=>document.visibilityState==='visible'&&!$('view-activity').classList.contains('hidden'),
    configured:()=>!!state.token&&(!!state.server||/^https?:$/.test(location.protocol)),online:()=>navigator.onLine,
    snapshot:overviewChecks,repair:repairMissingStreams,probe:probeOverviewLinks,changed:renderOverview
  })
  overviewDetector.start(force)
}
window.addEventListener('online',()=>startOverviewDetection(true))
window.addEventListener('offline',()=>startOverviewDetection(true))
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')startOverviewDetection(true);else {overviewDetector?.pause();overviewPulse?.pause()}})

function renderOverview() {
  if (renderOverview.switchFrame) return
  window.DshWorkflow?.update()
  const ring = $('overview-pulse-ring')
  if (!ring) return
  const checks = overviewChecks()
  const detection=overviewDetector?.model,checking=detection?.phase==='checking'||(detection?.phase==='degraded'&&detection?.probing===true)
  const online = Object.values(checks).filter(Boolean).length
  $('overview-refresh').disabled=detection?.probing===true
  const status = online === 4 ? 'nominal' : online > 0 ? 'degraded' : 'offline'
  const pulseCard = document.querySelector('.overview-pulse-card')
  if (pulseCard) {
    if(!overviewPulse&&window.DshLinkCheck?.PulseVisual)overviewPulse=new window.DshLinkCheck.PulseVisual({card:pulseCard,active:()=>document.visibilityState==='visible'&&!$('view-activity').classList.contains('hidden')})
    overviewPulse?.setChecking(checking)
    overviewPulse?.setLinks(checks)
    pulseCard.classList.remove('status-nominal', 'status-degraded', 'status-offline')
    pulseCard.classList.toggle('status-checking',checking)
    pulseCard.setAttribute('aria-busy',String(checking))
    pulseCard.classList.add('status-' + status)
  }
  const updates = []
  const setOverviewText = (id, value) => updates.push([$(id), value])
  setOverviewText('overview-health',checking ? t('overview.checking') : online === 4 ? t('overview.live') : online ? `${online}/4` : t('overview.offlineCore'))
  setOverviewText('overview-health-caption',checking ? `${online}/4` : online === 4 ? t('overview.allLinked') : online ? t('overview.confirmedShort') : t('overview.offlineShort'))
  setOverviewText('overview-status',checking ? t('overview.checking') : t(`overview.${status}`))
  setOverviewText('overview-status-desc',checking ? t('overview.autoChecking',{n:online}) : detection?.phase==='degraded' ? t('overview.autoRetry',{n:online}) : t('overview.components',{n:online}))
  for (const [name, ok] of Object.entries(checks)) {
    const item = document.querySelector(`[data-overview-link="${name}"]`)
    if (!item) continue
    item.classList.toggle('ok', ok)
    item.classList.toggle('off', !ok&&!checking)
    item.classList.toggle('pending',!ok&&checking)
    const value = item.querySelector('b')
    if (value) setOverviewText(value.id || (value.id=`overview-link-${name}`), ok ? t('overview.online') : checking ? t('overview.checkingShort') : t('overview.offlineShort'))
  }
  if (overviewPulse?.texts) overviewPulse.texts(updates)
  else for (const [node, value] of updates) if (node && node.textContent !== value) node.textContent = value

  const pending = [
    ...state.approvals.map(a => ({ kind: 'approval', item: a })),
    ...state.questions.map(q => ({ kind: 'question', item: q }))
  ]
  $('overview-attention-count').textContent = pending.length ? t('overview.pendingCount', { n: pending.length }) : '—'
  $('overview-attention-list').innerHTML = pending.length ? pending.map(({ kind, item }) => {
    const title = sessionLabelOf(state.byId.get(item.sessionId))
    if (kind === 'approval') return `<div class="overview-attention-item" data-overview-approval="${esc(item.approvalId)}">
      ${approvalCard(item, 'overview')}
      <button type="button" class="portrait-only overview-review-request" aria-haspopup="dialog">${bcText('查看审批详情', 'Review request')}</button>
    </div>`
    return `<button type="button" class="overview-attention-item question" data-overview-question="${esc(item.rpcId)}">
      <span class="overview-item-mark">?</span><span class="overview-item-copy"><span class="overview-item-title">${esc(item.questions?.[0]?.question || t('notify.questionTitle'))}</span><span class="overview-item-desc">${esc(title)}</span></span><span class="overview-item-arrow">›</span>
    </button>`
  }).join('') : `<div class="overview-empty">${t('pending.empty')}</div>`
  $('overview-attention-list').querySelectorAll('[data-overview-approve]').forEach(btn => {
    btn.addEventListener('click', () => approveApproval(btn.closest('[data-overview-approval]')?.dataset.overviewApproval || '', btn.dataset.overviewApprove === '1'))
  })
  $('overview-attention-list').querySelectorAll('[data-overview-question]').forEach(btn => {
    btn.addEventListener('click', () => openQuestionModal(state.questions.find(q => q.rpcId === btn.dataset.overviewQuestion)))
  })
  renderApprovalRecords()

  const topSessions = topLevelSessions()
  const running = topSessions.filter(s => s.running).length
  const sessions = topSessions.sort((a, b) => Number(b.running) - Number(a.running) || (sessionSortTime(b) - sessionSortTime(a))).slice(0, 4)
  const primary = $('overview-primary-action')
  if (primary) {
    let action = 'new'
    let label = t('overview.action.newSession')
    let sessionId = ''
    if (!state.token) {
      action = 'settings'
      label = t('overview.action.connect')
    } else if (online > 0 && online < 4) {
      action = 'refresh'
      label = t('overview.action.refresh')
    } else if (pending.length) {
      action = 'attention'
      label = t('overview.action.attention')
    } else if (sessions.length) {
      action = 'session'
      sessionId = sessions[0].sessionId
      label = t('overview.action.openSession')
    }
    primary.textContent = label
    primary.dataset.overviewAction = action
    primary.dataset.overviewSession = sessionId
    primary.disabled = status === 'offline' && action === 'refresh'
  }
  $('overview-dsh-version').textContent = state.hostInfo?.version || '—'
  $('overview-gateway-version').textContent = checks.gateway ? t('overview.online') : t('overview.offlineShort')
  $('overview-active-sessions').textContent = String(running)
  const connectionMode = connectionSnapshot().primary
  $('overview-connection-mode').textContent = window.DshNetwork.connectionLabel(connectionMode, I18N.lang === 'en')
  $('overview-active-count').textContent = running ? t('overview.activeCount', { n: running }) : ''
  $('overview-session-list').innerHTML = sessions.length ? sessions.map(s => `<button type="button" class="overview-session-item ${s.running ? 'running' : ''}" data-overview-session="${esc(s.sessionId)}">
    <span class="overview-item-mark">${s.running ? '●' : '○'}</span><span class="overview-item-copy"><span class="overview-item-title">${esc(sessionLabelOf(s))}</span><span class="overview-item-desc">${s.running ? esc(t('sessions.running')) + ' · ' : ''}${esc(fmtTime(sessionSortTime(s)))}</span></span><span class="overview-item-arrow">›</span>
  </button>`).join('') : `<div class="overview-empty">${t('overview.noSession')}</div>`
  $('overview-session-list').querySelectorAll('[data-overview-session]').forEach(btn => btn.addEventListener('click', () => openSession(btn.dataset.overviewSession)))
}

/* ---------------- 审批记录 ---------------- */
// 审批内容与结果来自会话审计事件（approval/asked + approval/decided）与实时审批帧；
// 只记录主机已写日志的最小字段，不计模型 token，也不改写主机数据。
state.approvalStore = window.DshApprovalRecords?.createStore?.(state, LS, historyCacheScope)
function ensureApprovalRecords() { state.approvalStore?.select() }
function resetApprovalRecords() { state.approvalStore?.reset() }
function saveApprovalRecords() { state.approvalStore?.save() }
function collectApprovalEvent(sessionId, event) {
  ensureApprovalRecords()
  if (!window.DshApprovalRecords?.fromEvent(state.approvalRecords, sessionId, event)) return false
  saveApprovalRecords()
  return true
}
function collectApprovalFrame(frame) {
  ensureApprovalRecords()
  if (!window.DshApprovalRecords?.fromFrame(state.approvalRecords, frame)) return false
  if (frame.type === 'approval/resolved' && state.current && (!frame.sessionId || frame.sessionId === state.current)) scheduleHistoryRender()
  saveApprovalRecords()
  renderApprovalRecords()
  return true
}
function renderApprovalRecords() {
  const box = $('approval-records-list')
  if (!box) return
  ensureApprovalRecords()
  const api = window.DshApprovalRecords
  const rows = api ? api.list(state.approvalRecords, 8) : []
  const count = $('approval-records-count')
  if (count) count.textContent = rows.length ? t('pending.count', { n: rows.length }) : '—'
  box.innerHTML = rows.length
    ? rows.map(record => api.recordHtml(record, t, { session: titleOf(state.byId.get(record.sessionId)) })).join('')
    : '<div class="empty">' + t('approval.recordsEmpty') + '</div>'
}

function renderPending() {
  globalThis.DshDeviceHub?.capture()
  globalThis.DshCua?.sync()
  const list = $('pending-list')
  const items = [
    ...state.approvals.map(a => ({ kind: 'approval', a })),
    ...state.questions.map(q => ({ kind: 'question', q }))
  ]
  $('pending-count').textContent = items.length ? t('pending.count', { n: items.length }) : ''
  list.innerHTML = items.length ? items.map(it => {
    if (it.kind === 'approval') {
      const a = it.a
      return `<div class="pending-card approval" data-approval="${esc(a.approvalId)}">${approvalCard(a, 'pending')}</div>`
    }
    const q = it.q
    const title = titleOf(state.byId.get(q.sessionId))
    return `<div class="pending-card question" data-question="${esc(q.rpcId)}">
      <div class="pc-title">❓ ${esc(q.questions?.[0]?.question || t('notify.questionTitle'))}</div>
      <div class="pc-desc">${q.questions?.length > 1 ? t('pending.questionCount', { n: q.questions.length }) : ''}</div>
      <div class="pc-session">${esc(title)}</div>
      <div class="goal-actions"><button class="mini-btn" data-answer="1">${t('pending.answer')}</button></div>
    </div>`
  }).join('') : '<div class="empty">' + t('pending.empty') + '</div>'
  list.querySelectorAll('[data-approve]').forEach(btn => {
    const card = btn.closest('[data-approval]')
    btn.addEventListener('click', () => approveApproval(card?.dataset.approval || '', btn.dataset.approve === '1'))
  })
  list.querySelectorAll('[data-question]').forEach(btn =>
    btn.addEventListener('click', () => openQuestionModal(state.questions.find(q => q.rpcId === btn.dataset.question))))
  renderSessionPending()
  updatePendingBadge()
  renderGroupDrawerOperations()
  renderOverview()
}

function reviewApproval(id) {
  const connection = captureConnection()
  const item = state.approvals.find(request => request.approvalId === id)
  if (!item) return null
  const signature = () => JSON.stringify([item.sessionId, item.rpcId, item.approvalId, item.toolName, item.callId,
    state.byId.get(item.sessionId)?.cwd, item.reason, item.arguments])
  const original = signature()
  return {
    content: approvalCard(item, 'focus'),
    valid: () => connection.valid() && state.approvals.includes(item) && signature() === original
  }
}
function approvalCard(item, placement) {
  const session = state.byId.get(item.sessionId)
  const server = currentServerEntry()
  return window.DshSessionDeck.approvalHtml(item, approvalDetail(item), {
    placement, server: state.server || location.origin,
    focused: placement === 'focus',
    computer: placement === 'focus' ? personalComputers().find(host => host.active)?.name : '',
    note: server && serverToken(server) === state.token ? server.note : '',
    workspace: session?.cwd, session: session ? sessionLabelOf(session) : item.sessionId,
  })
}
function approvalDetail(a) {
  const lines = []
  if (a?.reason) lines.push(window.DshApprovalRecords?.displayReason(a.reason) || String(a.reason))
  if (a?.arguments !== undefined) lines.push(safeJson(a.arguments))
  if (a?.callId) lines.push(`callId: ${a.callId}`)
  return lines.join('\n') || t('pending.noReason')
}

function renderSessionPending() {
  window.DshFileInbox?.render()
  const box = $('session-pending')
  if (!box) return
  const sessionId = state.current
  const items = [
    ...state.approvals.filter(a => a.sessionId === sessionId).map(a => ({ kind: 'approval', item: a })),
    ...state.questions.filter(q => q.sessionId === sessionId).map(q => ({ kind: 'question', item: q }))
  ]
  box.classList.toggle('hidden', !sessionId || !items.length)
  if (!sessionId || !items.length) { box.innerHTML = ''; return }
  box.innerHTML = `<div class="session-pending-head"><span>${esc(t('overview.attention'))}</span><span>${esc(t('pending.count', { n: items.length }))}</span></div><div class="session-pending-list">${items.map(({ kind, item }) => {
    if (kind === 'approval') return `<article class="pending-card approval" data-session-approval="${esc(item.approvalId)}">${approvalCard(item, 'session')}
      <button type="button" class="portrait-only phone-review-request" aria-haspopup="dialog">${I18N.lang === 'en' ? 'Review request' : '查看审批详情'}</button></article>`
    return `<button type="button" class="pending-card question" data-session-question="${esc(item.rpcId)}" aria-haspopup="dialog">
      <span class="question-card-head"><span class="pc-title">❓ ${esc(item.questions?.[0]?.header || t('notify.questionTitle'))}</span><span class="mini-btn">${t('pending.answer')}</span></span>
      <span class="question-summary">${esc(questionSummary(item))}</span>
    </button>`
  }).join('')}</div>`
  box.querySelectorAll('[data-session-approve]').forEach(button => {
    button.addEventListener('click', () => approveApproval(button.closest('[data-session-approval]')?.dataset.sessionApproval || '', button.dataset.sessionApprove === '1'))
  })
  box.querySelectorAll('[data-session-question]').forEach(button => {
    button.addEventListener('click', () => openQuestionModal(state.questions.find(q => q.rpcId === button.dataset.sessionQuestion)))
  })
}

async function approveApproval(id, allow) {
  const connection = captureConnection()
  const owner = typeof realtimeStreams !== 'undefined' && realtimeStreams?.ownerLink
  const a = state.approvals.find(x => x.approvalId === id)
  const inFlight = approveApproval.inFlight || (approveApproval.inFlight = new Set())
  if (!a || inFlight.has(id)) return
  inFlight.add(id)
  // Remove the card immediately: a handled or stale approval must not linger, and
  // a second tap must not submit the same decision twice.
  state.approvals = state.approvals.filter(x => x.rpcId !== a.rpcId)
  renderPending()
  const restoreCard = () => {
    // A new host owns a different request set, even when its approval IDs coincide.
    if (approveApproval.inFlight !== inFlight) return
    if (owner && (!owner.valid() || owner.denied || owner.approvals.get(id) !== a)) return
    if (!state.approvals.some(x => x.rpcId === a.rpcId)) state.approvals = [a, ...state.approvals]
    renderPending()
  }
  let ok
  try {
    ok = await respond(a.rpcId, { sessionId: a.sessionId, approvalId: a.approvalId, outcome: allow ? 'allowed-once' : 'rejected' })
  } catch (e) {
    inFlight.delete(id)
    if (!connection.valid()) { restoreCard(); return }
    // Transport failure leaves the decision unknown: put the card back so the user
    // can retry instead of silently losing the approval.
    restoreCard()
    if (e.message === 'AUTH') authFailure()
    else toast(t('pending.submitFailed', { msg: e.message || t('fs.networkError') }), 'err')
    return
  }
  inFlight.delete(id)
  if (approveApproval.inFlight !== inFlight) return
  if (!connection.valid()) { restoreCard(); return }
  toast(ok ? (allow ? t('pending.allowed') : t('pending.rejected')) : t('pending.stale'), ok ? 'ok' : 'err')
  // The host either accepted the answer or no longer has the request; either way
  // the card is finished.
  state.approvals = state.approvals.filter(x => x.rpcId !== a.rpcId)
  renderPending()
}

function questionSummary(q) {
  return (q.questions || []).map(item => String(item.question || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`#>]/g, '')).join(' / ').replace(/\s+/g, ' ').trim().slice(0, 240)
}

function cuaQuestion(item) {
  return window.DshCua?.question(item, window.I18N?.lang)
}

function questionMarkup(item, cua = cuaQuestion(item)) {
  if (cua) {
    const lines = [item.header, item.question, cua.detail || item.detail].filter(Boolean)
    return `<div class="cua-question">${cua.icon ? '<img alt="" width="24" height="24" src="' + cua.icon + '"> ' : ''}<strong>${cua.title}</strong>${cua.name ? ` <bdi>${esc(cua.name)}</bdi>` : ''}${lines.map(line => `<div dir="auto">${esc(line)}</div>`).join('')}</div>`
  }
  const text = String(item.question || '')
  return (item.header ? `<strong>${esc(item.header)}</strong>` : '') + (window.mdToHtml ? window.mdToHtml(text, { richContent: false, fileLinks: true }) : esc(text))
}

function fitQuestionViewport() {
  const viewport = window.visualViewport
  const modal = $('modal-question')
  if (!modal || !viewport) return
  modal.style.top = viewport.offsetTop + 'px'
  modal.style.height = viewport.height + 'px'
  modal.style.bottom = 'auto'
}

function openQuestionModal(q) {
  if (!q) return
  if (typeof isPlanReviewQuestion === 'function' && isPlanReviewQuestion(q)) {
    if (typeof refreshPlanReview === 'function') refreshPlanReview()
    if (typeof planReviewHost !== 'undefined') planReviewHost?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    return
  }
  state.questionModal = q
  $('question-body').innerHTML = q.questions.map((item, i) => {
    const cua = cuaQuestion(item)
    return `
    <div class="q-item">
      <div class="q-text md">${questionMarkup(item, cua)}</div>
      ${(item.options || []).map((o, j) => `
        <label class="q-option"><input type="${!cua && item.multiSelect ? 'checkbox' : 'radio'}" name="q${i}" value="${esc(o.label)}" data-q="${i}"><span>${cua ? `<strong>${cua.labels.get(o.label)}</strong> <bdi>${esc(o.label)}</bdi>` : esc(o.label)}${o.description ? `<div class="muted">${esc(o.description)}</div>` : ''}</span></label>`).join('')}
      ${cua ? '' : `<textarea rows="2" placeholder="${t('question.customPlaceholder')}" data-qcustom="${i}"></textarea>`}
    </div>`
  }).join('')
  $('modal-question').classList.remove('hidden')
  $('question-body').scrollTop = 0
  fitQuestionViewport()
}

async function submitQuestion() {
  const connection = captureConnection()
  const q = state.questionModal
  if (!q || !state.questions.includes(q)) return
  let invalidChoice = false
  const answers = q.questions.map((item, i) => {
    const sel = [...$('question-body').querySelectorAll(`input[data-q="${i}"]:checked`)].map(x => x.value)
    const cua = cuaQuestion(item)
    if (cua) {
      if (sel.length !== 1 || !cua.labels.has(sel[0])) invalidChoice = true
      return { id: item.id, selected: sel }
    }
    const custom = $('question-body').querySelector(`[data-qcustom="${i}"]`)?.value?.trim()
    const ans = { id: item.id, selected: sel }
    if (custom) ans.custom = custom
    if (!sel.length && !custom) return null
    return ans
  }).filter(Boolean)
  if (invalidChoice || !answers.length) return toast(t('question.needAnswer'), 'err')
  if (submitQuestion.busy) return
  submitQuestion.busy = true
  let ok
  try {
    ok = await respond(q.rpcId, { sessionId: q.sessionId, answer: { answers } })
  } catch (e) {
    if (!connection.valid()) return
    if (e.message === 'AUTH') authFailure()
    else toast(t('question.submitFailed', { msg: e.message || t('fs.networkError') }), 'err')
    return
  } finally {
    submitQuestion.busy = false
  }
  if (!connection.valid()) return
  if (ok) {
    toast(t('question.submitted'), 'ok')
    state.questions = state.questions.filter(x => x.rpcId !== q.rpcId)
  } else {
    // The host no longer holds this question: leave the modal instead of trapping
    // the user in a form whose answer can never be accepted.
    toast(t('question.stale'), 'err')
    state.questions = state.questions.filter(x => x.rpcId !== q.rpcId)
  }
  if (state.questionModal === q) { $('modal-question').classList.add('hidden'); state.questionModal = null }
  renderPending()
}

/* ---------------- 后台任务 ---------------- */
function setSessionQueue(sessionId, items) {
  state.queues[sessionId] = items
}

const hostAccess = connection => window.DshHostQueue.readAccess(connection, apiUrl)
const hostQueue = window.DshHostQueue?.create({ rpc, access: hostAccess, capture: captureConnection, box: () => $('queue-dock'),
  session: () => state.current, items: () => state.queues[state.current], running: () => !!state.byId.get(state.current)?.running,
  apply(sessionId, snapshot) {
    const link = realtimeStreams?.ownerLink
    if (link && Number.isSafeInteger(snapshot.seq)) {
      const versions = link.queueSeq ||= Object.create(null)
      if (versions[sessionId] > snapshot.seq) return
      versions[sessionId] = snapshot.seq
    }
    setSessionQueue(sessionId, snapshot.items)
    const session = state.byId.get(sessionId)
    if (session) session.running = snapshot.running
  },
})
const hostSchedule = window.DshHostSchedule?.create({ rpc, access: hostAccess, capture: captureConnection, box: () => $('view-schedule'),
  workspaces: workspaceItems,
  sessions: () => state.sessions.filter(row => row.origin !== 'subagent' && !(state.wbArchived || []).includes(row.sessionId)).map(row => ({ id: row.sessionId, label: titleOf(row) })),
  async openSession(id) {
    const connection = captureConnection()
    await refreshSessions()
    if (!connection.valid()) return
    if (!state.byId.has(id)) return toast(t('session.unknown'), 'err')
    await openSession(id)
  },
})
function renderQueue() {
  renderComposerSend()
  hostQueue?.render()
  const s = state.byId.get(state.current)
  if (!s) return
  const items = (state.queues[state.current] || []).filter(item => item?.placement === 'queued')
  updateCancelBtn()
  updateSessionStatus()
  // 队列数量在会话列表已显示; 详情页不重复大 UI
  $('history-hint').textContent = items.length ? t('history.queueAndCount', { q: items.length, n: state.history.visible.filter(entry=>entry.event?.type==='user/message'||entry.event?.type==='assistant/message').length }) : t('history.countOnly', { n: state.history.visible.filter(entry=>entry.event?.type==='user/message'||entry.event?.type==='assistant/message').length })
  renderSessions()
}

function renderJobs() {
  const box = $('jobs-list')
  const all = Object.entries(state.jobs).filter(([, jobs]) => jobs?.length)
  if (!all.length) { box.innerHTML = '<div class="empty">' + t('jobs.empty') + '</div>'; return }
  box.innerHTML = all.flatMap(([sid, jobs]) => jobs.map(j => {
    const title = titleOf(state.byId.get(sid))
    return `<div class="job-card">
      <div class="job-name">${esc(j.label || j.id)} <span class="pill ${j.status === 'running' ? 'active' : 'done'}">${esc(j.status)}</span></div>
      <div class="job-state">${esc(j.kind)} · ${esc(title)} · ${j.startedAt ? fmtTime(j.startedAt) : ''}${j.detail ? ' · ' + esc(j.detail) : ''}</div>
    </div>`
  }).join(''))
}

/* ---------------- 文件传输 ---------------- */
function fsHeaders() {
  return {
    authorization: 'Bearer ' + state.token,
    'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web',
    ...clientIdHeaders()
  }
}

function fsJoin(dir, name) {
  const meta = fsPathMeta(dir)
  if (!meta.value) return String(name || '')
  return meta.value.endsWith(meta.separator) ? meta.value + name : meta.value + meta.separator + name
}

function fsParent(p) {
  const meta = fsPathMeta(p)
  if (!meta.value) return ''
  if (meta.root && fsPathEqual(meta.value, meta.root)) return meta.root
  const idx = meta.value.lastIndexOf(meta.separator)
  if (idx < 0) return meta.root || ''
  const parent = meta.value.slice(0, idx)
  return meta.root && parent.length < meta.root.length ? meta.root : (parent || meta.root)
}

function fsPathMeta(input) {
  const source = String(input || '').trim()
  const windows = /^[A-Za-z]:(?:[\\/]|$)/.test(source) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(source) || source.includes('\\')
  if (!windows) {
    let value = source.replace(/\/+/g, '/')
    const root = value.startsWith('/') ? '/' : ''
    if (root && value.length > root.length) value = value.replace(/\/+$/, '')
    return { value, root, separator: '/', windows: false }
  }
  let value = source.replace(/\//g, '\\')
  const unc = /^\\{2,}/.test(value)
  value = unc
    ? '\\\\' + value.replace(/^\\+/, '').replace(/\\+/g, '\\')
    : value.replace(/\\+/g, '\\')
  let root = ''
  if (unc) {
    const parts = value.slice(2).split('\\').filter(Boolean)
    root = parts.length >= 2 ? `\\\\${parts[0]}\\${parts[1]}` : value
  } else {
    const drive = /^([A-Za-z]:)/.exec(value)
    if (drive) {
      root = drive[1] + '\\'
      if (value === drive[1]) value = root
    }
  }
  if (root && value.length > root.length) value = value.replace(/\\+$/, '')
  return { value, root, separator: '\\', windows: true }
}

function fsPathKey(value) {
  const meta = fsPathMeta(value)
  return meta.windows ? meta.value.toLowerCase() : meta.value
}

function fsPathEqual(left, right) {
  return fsPathKey(left) === fsPathKey(right)
}

function fsPathInside(candidate, root) {
  const child = fsPathMeta(candidate)
  const boundary = fsPathMeta(root)
  if (!child.value || !boundary.value || child.windows !== boundary.windows) return false
  const childKey = child.windows ? child.value.toLowerCase() : child.value
  const rootKey = boundary.windows ? boundary.value.toLowerCase() : boundary.value
  if (childKey === rootKey) return true
  const prefix = rootKey.endsWith(boundary.separator) ? rootKey : rootKey + boundary.separator
  return childKey.startsWith(prefix)
}

/** 主机身份变化时旧路径/列表/预览/上传立即失效；只清状态不清 DOM 会让旧行和旧任务继续可操作。 */
function clearFsServerView() {
  const upload = state.fs.upload
  state.fs.preparing = null
  if (state.fs.transfers) {
    state.fs.transfers = null
    if (typeof hideFsProgress === 'function') hideFsProgress()
  }
  if (upload) {
    upload.cancelled = true
    upload.controller?.abort()
    try { upload.xhr?.abort() } catch {}
    state.fs.upload = null
    if (typeof hideFsProgress === 'function') hideFsProgress()
    if (typeof setFsButtons === 'function') setFsButtons(false)
  }
  filesRequest++
  state.fs.listController?.abort()
  state.fs.listController = null
  fsPreviewGeneration++
  state.fs.path = null
  state.fs.initial = null
  state.fs.loaded = false
  state.fs.loading = false
  state.fs.preview = null
  state.fs.previewReturn = null
  state.fs.roots = []
  state.fs.rootIndex = 0
  state.fs.workspaceId = ''
  const path = $('fs-path')
  if (path) path.textContent = ''
  const list = $('fs-list')
  if (list) list.innerHTML = ''
  $('modal-file-preview')?.classList.add('hidden')
}

function resetFsForServer(verifiedTarget) {
  const upload = state.fs.upload
  const id = verifiedTarget?.pairing?.id
  const token = state.token
  const keep = !!(upload?.file && !upload.cancelled && id && pairedGuard &&
    serverToken(verifiedTarget) === token && state.servers.some(s => s.url === state.server &&
      serverToken(s) === token && s.pairing?.id === id))
  clearFsServerView()
  if (keep) return () => {
    if (state.token === token && state.server === verifiedTarget.url && verifiedTarget.pairing?.id === id &&
        !state.fs.upload) restoreRoutedUpload(upload)
  }
}

const FS_PREVIEW_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.log', '.json', '.jsonl', '.js', '.mjs', '.cjs', '.jsx',
  '.ts', '.tsx', '.py', '.css', '.html', '.htm', '.xml', '.yaml', '.yml', '.toml',
  '.ini', '.conf', '.env', '.sh', '.bash', '.zsh', '.fish', '.sql', '.java', '.kt',
  '.kts', '.go', '.rs', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.rb', '.vue',
  '.svelte', '.gradle', '.properties', '.gitignore', '.dockerfile'
])
function fsPreviewExtension(name) {
  const lower = String(name || '').toLowerCase()
  if (lower === 'dockerfile') return '.dockerfile'
  const dot = lower.lastIndexOf('.')
  return dot >= 0 ? lower.slice(dot) : ''
}
function fsCanPreview(name, size) {
  if (activeGatewayHealth({ allowStale: true })?.capabilities?.filePageDownloadMaxBytes) return false
  return Number(size) <= 1024 * 1024 && FS_PREVIEW_EXTENSIONS.has(fsPreviewExtension(name))
}
function openWorkspaceFiles(workspaceId, origin = null) {
  const workspace = workspaceById(workspaceId)
  if (!workspace) return
  state.fs.workspaceId = workspace.workspaceId
  state.fs.loaded = false
  LS.set('fsWorkspaceIdV1', workspace.workspaceId)
  renderWorkspaceNavigation()
  showView('view-files', undefined, origin)
}

async function openWorkspaceModal(origin) {
  const connection = captureConnection()
  const drawer = origin === 'drawer'
  if (!state.token) { toast(t('fs.noTokenToast'), 'err'); showView('view-settings'); return }
  if (!state.fs.path) await loadFs(null, { silent: true })
  if (!connection.valid() || (drawer && !isGroupDrawerPanel('new'))) return
  if (drawer) {
    $('modal-workspace').dataset.returnTo = 'drawer'
    $('group-drawer').inert = true
  } else delete $('modal-workspace').dataset.returnTo
  $('workspace-parent-path').textContent = state.fs.path || '~'
  $('workspace-name').value = ''
  $('modal-workspace').classList.remove('hidden')
  if (!drawer) void loadSessionPresets('workspace')
  setTimeout(() => $('workspace-name').focus(), 50)
}
function closeWorkspaceModal() {
  const modal = $('modal-workspace')
  modal.classList.add('hidden')
  if (modal.dataset.returnTo) {
    delete modal.dataset.returnTo
    $('group-drawer').inert = false
    if (isGroupDrawerPanel('new')) $('drawer-new-workspace').focus({preventScroll:true})
  }
}
function selectCreatedWorkspace(workspace) {
  state.wbProjects = [...state.wbProjects.filter(w=>w.workspaceId!==workspace.workspaceId),workspace]
  renderWorkspaceNavigation()
  if (isGroupDrawerPanel('new')) renderNewSessionWorkspace(workspace.workspaceId)
}
async function createWorkspace() {
  if (createWorkspace.busy) return
  const drawer = $('modal-workspace')?.dataset?.returnTo === 'drawer'
  const preset = drawer ? {valid:true} : window.DshSessionPresets.selection($('workspace-agent-preset'))
  if (!preset.valid) return toast(window.DshSessionPresets.staleMessage(), 'err')
  const name = $('workspace-name').value.trim()
  if (!name) { toast(t('workspace.nameRequired'), 'err'); $('workspace-name').focus(); return }
  const connection = captureConnection()
  createWorkspace.busy = true
  const parent = state.fs.path || ''
  const button = $(drawer ? 'workspace-create-only' : 'workspace-create')
  button.disabled = true
  try {
    const res = await fetch(fsApiUrl('/mkdir', { path: parent, name }), { method: 'POST', headers: fsHeaders() })
    if (!connection.valid()) return
    if (res.status === 401) { fsAuthError(401); return }
    const data = await res.json().catch(() => ({}))
    if (!connection.valid()) return
    if (!res.ok) {
      const msg = data.error === 'exists' ? t('workspace.exists') : data.error === 'bad-name' ? t('workspace.invalidName') : data.error || ('HTTP ' + res.status)
      throw new Error(msg)
    }
    closeWorkspaceModal()
    await loadFs(parent || null, { silent: true })
    if (!connection.valid()) return
    let workspace = null
    try {
      const created = await rpc('workspace.create', { path: data.path })
      if (!connection.valid()) return
      workspace = created?.workspace || null
    } catch (error) {
      if (drawer) throw error
    }
    if (!connection.valid()) return
    if (drawer) {
      if (workspace?.workspaceId) selectCreatedWorkspace(workspace)
      else toast(t('workspace.createdNoSession'), 'err')
      return
    }
    const sessionPayload = workspace?.workspaceId ? { workspaceId: workspace.workspaceId } : { cwd: data.path }
    const v = await safeRpc('session.create', { ...sessionPayload, ...preset.payload }, t('home.createFailed'))
    if (!connection.valid()) return
    if (workspace?.workspaceId) {
      state.fs.workspaceId = workspace.workspaceId
      LS.set('fsWorkspaceIdV1', workspace.workspaceId)
    }
    await refreshSessions()
    if (!connection.valid()) return
    if (v?.sessionId) {
      toast(t('workspace.created'), 'ok')
      openSession(v.sessionId)
    } else {
      toast(t('workspace.createdNoSession'), 'ok')
    }
  } catch (e) {
    if (!connection.valid()) return
    if (e.message === 'AUTH') fsAuthError(401)
    else toast(t('workspace.createFailed', { msg: e.message || t('fs.networkError') }), 'err')
  } finally {
    createWorkspace.busy = false
    button.disabled = false
  }
}

function fsApiUrl(sub, params = {}) {
  const u = new URL(apiUrl('/fs' + sub), location.href)
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') u.searchParams.set(k, v)
  }
  return u.href
}

/** 对话里 Markdown 图片的本地路径：相对路径按当前会话工作区解析，读取走 /fs/file。 */
async function chatImageAttachment(attachment, sessionId) {
  const connection = captureConnection()
  if (!sessionId || sessionId !== state.current || !connection.valid()) throw new Error('stale image')
  const ref = typeof attachment === 'string' ? { attachmentId: attachment } : attachment
  if (!ref || !/^(?:sha256:)?[a-f0-9]{64}$/.test(String(ref.attachmentId || ''))) throw new Error('invalid image attachment')
  // DSH 现代 RPC 会校验整个附件引用（媒体类型/尺寸/字节数），只传 attachmentId 会被拒绝。
  const payload = { sessionId, attachment: {
    attachmentId: ref.attachmentId,
    ...(ref.mediaType === undefined ? {} : { mediaType: ref.mediaType }),
    ...(ref.bytes === undefined ? {} : { bytes: ref.bytes }),
    ...(ref.width === undefined ? {} : { width: ref.width }),
    ...(ref.height === undefined ? {} : { height: ref.height }),
    ...(ref.name ? { name: ref.name } : {}),
  } }
  const session = state.byId?.get(sessionId)
  if (session?.origin === 'subagent' && session.parentSessionId) {
    payload.parentSessionId = session.parentSessionId
    payload.subagentMode = session.subagentMode || 'unknown'
  }
  const result = await rpc('session.attachment', payload, 120000)
  if (!connection.valid() || state.current !== sessionId) throw new Error('stale image')
  return result
}
function chatImageRequest(pathValue) {
  const value = String(pathValue || '').trim()
  if (!value) return null
  let target = value
  if (!/^(?:[A-Za-z]:[\\/]|\\\\|\/|~[\\/])/.test(value)) {
    const root = state.byId.get(state.current)?.cwd || ''
    if (root) target = root.replace(/[\\/]+$/, '') + (root.includes('\\') ? '\\' : '/') + value.replace(/^\.?[\\/]+/, '')
  }
  return { url: fsApiUrl('/file', { path: target }), headers: fsHeaders() }
}

function chatImageFilename(ref) {
  const safe = value => String(value || '').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 200)
  if (ref?.name) return safe(ref.name) || 'image'
  const fromPath = ref?.kind === 'path' ? String(ref.path || '').split(/[\\/]/).pop() : ''
  if (fromPath) return safe(fromPath) || 'image'
  const id = String(ref?.attachmentId || '').replace(/^sha256:/, '')
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[String(ref?.mediaType || '').toLowerCase()] || ''
  return 'image-' + id.slice(0, 8) + (ext ? '.' + ext : '')
}

// Long-press save for chat images: path images reuse /fs/file, attachment images the
// session-file endpoint the plugin now serves for image blocks. Both go through the
// system DownloadManager on Android; browsers fall back to an anchor download.
async function saveChatImage(ref) {
  if (!ref || !state.token) return
  const connection = captureConnection()
  let url = ''
  try {
    if (ref.kind === 'attachment') {
      if (!/^(?:sha256:)?[a-f0-9]{64}$/.test(String(ref.attachmentId || ''))) return
      // Native shells serve the UI from https://localhost, so anchor the endpoint on
      // the paired gateway origin instead of location.href (DownloadManager cannot
      // reach the device-local WebView origin).
      const target = new URL((connection.server || '') + '/remote/api/session-file', location.href)
      target.searchParams.set('sessionId', ref.sessionId || state.current || '')
      // The plugin validates bare 64-hex ids; some upstream refs carry a sha256: prefix.
      target.searchParams.set('attachmentId', String(ref.attachmentId).replace(/^sha256:/, ''))
      url = target.href
    } else {
      const request = chatImageRequest(ref.path)
      if (!request?.url) return
      url = request.url
    }
    if (!connection.valid()) return
    const name = chatImageFilename(ref)
    if (CAP?.isNativePlatform?.()) {
      if (!window.NativeFile?.downloadToDownloads) { toast(t('fs.downloadUnsupported'), 'err'); return }
      if (typeof pairedGuard !== 'undefined' && pairedGuard) await pairedGuard.check(connection.server, connection.token)
      if (!connection.valid()) return
      window.NativeFile.downloadToDownloads(url, name, state.token)
      toast(t('fs.downloadStarted'), 'ok')
      return
    }
    const anchor = document.createElement('a')
    const target = new URL(url, location.href)
    anchor.href = await window.DshNetwork.downloadHref(target, connection.token, connection.valid)
    anchor.download = name
    anchor.referrerPolicy = 'no-referrer'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    toast(t('fs.downloadStarted'), 'ok')
  } catch (error) {
    toast(t('fs.downloadFailed', { msg: error?.message || '' }), 'err')
  }
}

function fsAuthError(status) {
  if (status === 401) authFailure()
}

async function loadFs(dir, { silent = false, resetRoot = false } = {}) {
  const connection = captureConnection(), request = ++filesRequest
  const valid = () => connection.valid() && request === filesRequest
  state.fs.listController?.abort()
  if (!state.token) {
    $('fs-path').textContent = t('fs.noToken')
    $('fs-list').innerHTML = '<div class="empty">' + t('fs.goSettings') + '</div>'
    return
  }
  if (resetRoot) { state.fs.initial = null; state.fs.path = null }
  const controller = new AbortController()
  state.fs.listController = controller
  state.fs.loading = true
  const target = dir ?? state.fs.path ?? ''
  if (!silent) {
    $('fs-list').innerHTML = '<div class="empty">' + t('fs.loading') + '</div>'
    $('fs-path').textContent = target ? '…' + target.slice(-40) : t('fs.loading')
  }
  try {
    const res = await fetch(fsApiUrl('/list', target ? { path: target } : {}), { headers: fsHeaders(), signal: controller.signal })
    if (!valid()) return
    if (res.status === 401) { fsAuthError(401); return }
    const data = await res.json().catch(() => ({}))
    if (!valid()) return
    if (!res.ok || !Array.isArray(data.entries)) throw new Error(data.error === 'not-found' ? t('fs.notFound') : data.error === 'forbidden' ? t('fs.forbidden') : data.error || ('HTTP ' + res.status))
    state.fs.path = data.path
    if (!state.fs.initial) state.fs.initial = data.path
    if (Array.isArray(data.roots) && data.roots.length) state.fs.roots = data.roots.map(value => String(value || '')).filter(Boolean)
    if (!state.fs.roots.length) state.fs.roots = [data.path]
    if (!state.fs.workspaceId) {
      const rootIndex = state.fs.roots.findIndex(root => fsPathInside(data.path, root))
      if (rootIndex >= 0) state.fs.rootIndex = rootIndex
    }
    state.fs.loaded = true
    renderWorkspaceNavigation()
    renderFs(data)
  } catch (e) {
    if (!valid()) return
    if (e.message === 'AUTH') return
    state.fs.loaded = false
    $('fs-path').textContent = target || '~'
    $('fs-list').innerHTML = `<div class="empty">${esc(t('fs.loadFailed', { msg: e.message || t('fs.networkError') }))}</div>`
    if (!silent) toast(t('fs.loadFailedToast', { msg: e.message }), 'err')
  } finally {
    if (request === filesRequest) { state.fs.loading = false; state.fs.listController = null }
  }
}

/**
 * 身份切换后若用户仍停在文件页，用已就绪的新连接加载一次；
 * 隐藏页面交给 showView 的懒加载，避免切主机时双请求。
 */
function scheduleFsReloadForServer() {
  const generation = connectionGeneration
  queueMicrotask(() => {
    if (generation !== connectionGeneration || state.fs.loaded || state.fs.loading) return
    const view = $('view-files')
    if (!view || view.classList.contains('hidden') !== false) return
    void loadFs(null, { silent: true, resetRoot: true })
  })
}

function renderFs(data) {
  $('fs-path').textContent = data.path || '~'
  $('fs-location-toggle')?.setAttribute('aria-expanded', 'false')
  const location = $('fs-location-toggle')
  if (location) {
    location.title = data.path || '~'
    const atRoot = fsPathEqual(data.path, state.fs.initial)
    location.toggleAttribute('data-root', atRoot)
    const folder = atRoot ? (I18N.lang === 'en' ? 'Root' : '根目录') : (data.path || '~').split(/[\\/]/).filter(Boolean).pop()
    location.dataset.folder = folder || '~'
  }
  const list = $('fs-list')
  if (!data.entries.length) {
    list.innerHTML = '<div class="empty">' + t('fs.emptyDir') + '</div>'
    return
  }
  list.innerHTML = data.entries.map(e => {
    const isDir = e.type === 'dir'
    const preview = !isDir && fsCanPreview(e.name, e.size)
    return `<button type="button" class="fs-row" data-name="${esc(e.name)}" data-type="${esc(e.type)}" data-size="${Number(e.size) || 0}">
      <span class="fs-ico">${fsIconSvg(isDir, e.name)}</span>
      <span class="fs-meta">
        <span class="fs-name">${esc(e.name)}</span>
        <span class="fs-sub wide-only">${isDir ? t('fs.dir') : fmtSize(e.size)} · ${fmtFullTime(e.mtimeMs)}</span>
        <span class="fs-sub portrait-only">${esc(phoneDate(e.mtimeMs, true))}</span>
      </span>
      ${isDir ? '' : `<span class="fs-size portrait-only">${fmtSize(e.size)}</span>`}
      ${isDir ? '' : `<span class="ext-sr-only">${esc(t(preview ? 'fs.preview' : 'fs.download'))}</span>`}
      <svg class="fs-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="${isDir || preview ? 'm9 6 6 6-6 6' : 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'}"/>
      </svg>
    </button>`
  }).join('')
  list.querySelectorAll('.fs-row').forEach(row =>
    row.addEventListener('click', () => fsOpenEntry(row.dataset.name, row.dataset.type, Number(row.dataset.size))))
}

function phoneDate(ms, withTime = false) {
  if (!ms) return ''
  const date = new Date(ms), now = new Date()
  if (!Number.isFinite(date.getTime())) return ''
  const day = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const days = (day(now) - day(date)) / 86400000
  const time = String(date.getHours()).padStart(2,'0') + ':' + String(date.getMinutes()).padStart(2,'0')
  if (!withTime && !days) return now >= date && now - date < 60000 ? t('time.justNow') : time
  const en = I18N.lang === 'en'
  const label = days === 0 ? (en ? 'Today' : '今天') : days === 1 ? (en ? 'Yesterday' : '昨天')
    : days > 1 && days < 7 ? (en ? ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][date.getDay()] : '周' + '日一二三四五六'[date.getDay()])
    : (date.getMonth() + 1) + '/' + date.getDate()
  return withTime ? label + ' ' + time : label
}

function fsIconSvg(isDir, name = '') {
  const extension = fsPreviewExtension(name)
  const outline = isDir ? 'M3.2 9.2q0-3.4 3.4-3.4h5.25q1.2 0 2.1.98l2.25 2.36h9.3q3.3 0 3.3 3.22v10.75q0 3.2-3.3 3.2h-19q-3.3 0-3.3-3.2ZM3.4 12.4h10.1' : 'M8.9 3.1h9.7l7.3 7.2v15.4q0 3.15-3.2 3.15H8.9q-3.2 0-3.2-3.15V6.3q0-3.2 3.2-3.2ZM18.6 3.1v4.8q0 2.4 2.4 2.4h4.9' +
    (extension === '.json' ? 'M13.4 14.8q-1.9 0-1.9 1.8v1q0 1.4-1.6 1.4 1.6 0 1.6 1.4v1q0 1.8 1.9 1.8M18.6 14.8q1.9 0 1.9 1.8v1q0 1.4 1.6 1.4-1.6 0-1.6 1.4v1q0 1.8-1.9 1.8' : /^\.(js|jsx|mjs|cjs|ts|tsx|css|html|py|java|kt|go|rs|sh|yml|yaml|xml)$/.test(extension)
      ? 'M13.2 15.5 10.4 19l2.8 3.5m5.65-7 2.75 3.5-2.75 3.5' : extension === '.zip' ? 'M12 4v2h2V4m0 3.6v2h2v-2m-4 4v2h2v-2m0 4v2h2v-2m-4 4h4v3h-4Z' : 'M10.6 15.1H21m-10.4 4H21m-10.4 4h6')
  const path = isDir ? 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18'
    : /^\.(png|jpe?g|gif|webp|svg|avif|heic|bmp)$/.test(extension) ? 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 17l5-5 4 4 4-5 5 5M9 8h.1'
    : /^\.(js|jsx|mjs|cjs|ts|tsx|css|html|json|py|java|kt|go|rs|sh|yml|yaml|xml)$/.test(extension) ? 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16'
    : 'M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 3v5h5M9 13h6M9 17h4'
  return `<svg class="portrait-only" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="${isDir ? 2.05 : 1.95}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${outline}"/></svg>
    <svg class="wide-only" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`
}

function fsOpenEntry(name, type, size = 0) {
  if (!name || !state.fs.path) return
  const p = fsJoin(state.fs.path, name)
  if (type === 'dir') return loadFs(p)
  if (fsCanPreview(name, size)) return openFsPreview(p, name)
  const limit = activeGatewayHealth({ allowStale: true })?.capabilities?.filePageDownloadMaxBytes
  if (limit && size > limit) return toast(t('fs.basicUploadLimit'), 'err')
  downloadFsFile(name)
}

function downloadFsFile(name) {
  const p = fsJoin(state.fs.path, name)
  downloadFsPath(p, name)
}

async function downloadFsPath(p, name) {
  const url = fsApiUrl('/file', { path: p, download: '1' })
  if (CAP?.isNativePlatform?.()) {
    if (window.NativeFile?.downloadToDownloads) {
      try {
        if (typeof pairedGuard !== 'undefined' && pairedGuard) {
          const connection = captureConnection()
          await pairedGuard.check(connection.server, connection.token)
          if (!connection.valid()) return
        }
        const id = window.NativeFile.downloadToDownloads(url, name, state.token)
        if (!id) return
        if (window.NativeFile.getFileDownloadStatus) watchFsDownload(id, captureConnection())
        toast(t('fs.downloadStarted'), 'ok')
      } catch (e) {
        toast(t('fs.downloadFailed', { msg: e?.message || '' }), 'err')
      }
      return
    }
    toast(t('fs.downloadUnsupported'), 'err')
    return
  }
  const connection = captureConnection()
  const a = document.createElement('a')
  const u = new URL(url)
  try { a.href = await window.DshNetwork.downloadHref(u, connection.token, connection.valid) } catch { return toast(t('send.failed'), 'err') }
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
}

function watchFsDownload(id, connection) {
  const tick = () => {
    if (!connection.valid()) return
    try {
      const result = JSON.parse(window.NativeFile.getFileDownloadStatus(id))
      if (result.phase === 'error') toast(t('fs.downloadFailed', { msg: result.error || '' }), 'err')
      else if (result.phase === 'complete') toast(t('fs.downloadComplete'), 'ok')
      else if (['downloading', 'paused'].includes(result.phase)) setTimeout(tick, 2000)
    } catch {}
  }
  setTimeout(tick, 1500)
}

async function openFsPreview(pathValue, name) {
  const connection = captureConnection(), generation = ++fsPreviewGeneration
  state.fs.preview = { path: pathValue, name, extension: fsPreviewExtension(name), content: '' }
  $('file-preview-title').textContent = name
  $('file-preview-path').textContent = pathValue
  $('file-preview-loading').textContent = t('fs.previewLoading')
  $('file-preview-loading').classList.remove('hidden')
  $('file-preview-source').classList.add('hidden')
  $('file-preview-rendered').classList.add('hidden')
  $('file-preview-tabs').classList.add('hidden')
  $('modal-file-preview').classList.remove('hidden')
  try {
    const res = await fetch(fsApiUrl('/preview', { path: pathValue }), { headers: fsHeaders() })
    if (!connection.valid() || generation !== fsPreviewGeneration) return
    if (res.status === 401) { closeFsPreview(); fsAuthError(401); return }
    const data = await res.json().catch(() => ({}))
    if (!connection.valid() || generation !== fsPreviewGeneration) return
    if (!res.ok) {
      const message = data.error === 'preview-too-large' ? t('fs.previewTooLarge')
        : (data.error === 'preview-unsupported' || data.error === 'preview-binary') ? t('fs.previewUnsupported')
          : t('fs.previewFailed', { msg: data.error || ('HTTP ' + res.status) })
      throw new Error(message)
    }
    state.fs.preview = data
    $('file-preview-loading').classList.add('hidden')
    $('file-preview-source').textContent = data.content || ''
    const markdown = data.extension === '.md' || data.extension === '.markdown'
    const htmlPreview = (data.extension === '.html' || data.extension === '.htm') && !!window.DshGenUi
    $('file-preview-tabs').classList.toggle('hidden', !markdown && !htmlPreview)
    if (markdown) $('file-preview-rendered').innerHTML = window.mdToHtml(data.content || '', { filePreview: true })
    if (htmlPreview) $('file-preview-rendered').innerHTML = window.DshGenUi.html(data.content || '')
    showFsPreviewMode(markdown || htmlPreview ? 'rendered' : 'source')
  } catch (e) {
    if (!connection.valid() || generation !== fsPreviewGeneration) return
    $('file-preview-loading').textContent = e.message || t('fs.previewFailed', { msg: t('fs.networkError') })
  }
}
function showFsPreviewMode(mode) {
  const rendered = mode === 'rendered' && !($('file-preview-tabs').classList.contains('hidden'))
  $('file-preview-source').classList.toggle('hidden', rendered)
  $('file-preview-rendered').classList.toggle('hidden', !rendered)
  $('file-preview-source-tab').classList.toggle('current', !rendered)
  $('file-preview-rendered-tab').classList.toggle('current', rendered)
  $('file-preview-source-tab').setAttribute('aria-pressed', String(!rendered))
  $('file-preview-rendered-tab').setAttribute('aria-pressed', String(rendered))
}
function closeFsPreview() {
  const origin = state.fs.previewReturn
  state.fs.previewReturn = null
  fsPreviewGeneration++
  state.fs.preview = null
  $('modal-file-preview').classList.add('hidden')
  if (origin && origin.generation === fsPreviewGeneration - 1 && origin.valid()) openGroupDrawer(origin.trigger, 'files')
}

function showFsProgress(pct, loaded, total) {
  if ($('fs-progress-name')) $('fs-progress-name').textContent = state.fs.upload?.name || ''
  $('fs-progress').classList.remove('hidden')
  $('fs-progress-bar').style.width = Math.max(2, Math.min(100, pct)) + '%'
  $('fs-progress-text').textContent = `${pct}% · ${fmtSize(loaded)} / ${fmtSize(total)}`
  const size = $('phone-upload-size')
  if (size) size.textContent = [loaded,total].map(v=>fmtSize(v).replace(/\.0 /,' ')).join(' / ')
}

function setFsProgressText(text) {
  $('fs-progress-text').textContent = text
  if ($('phone-upload-size')) $('phone-upload-size').textContent = text
}

function hideFsProgress() {
  $('fs-progress').classList.add('hidden')
  $('fs-progress-bar').style.width = '0%'
}

function setFsButtons(show, paused = false) {
  $('group-drawer-files-upload').disabled = show || !groupDrawerDirectory
  const pauseBtn = $('fs-pause-btn')
  const cancelBtn = $('fs-cancel-btn')
  if (!pauseBtn || !cancelBtn) return
  pauseBtn.classList.toggle('hidden', !show)
  cancelBtn.classList.toggle('hidden', !show)
  if (show) pauseBtn.textContent = paused ? t('fs.resume') : t('fs.pause')
  pauseBtn.setAttribute('aria-label',pauseBtn.textContent)
  pauseBtn.classList.toggle('is-paused',paused)
  window.DshWorkflow?.refreshUploads?.()
}

function restoreRoutedUpload(previous) {
  const { file, session, path, name, size, offset, finishAttempted } = previous
  if (!file || !session || !state.token) return
  // Only resetFsForServer's verified same-host handoff may retain waiting files.
  if (previous.transfers) {
    state.fs.transfers = previous.transfers
    state.fs.transfers.connection = captureConnection()
  }
  state.fs.upload = { file, session, path, name, size, offset, finishAttempted, transfers:previous.transfers,
    paused:true, active:false, cancelled:false, connection:captureConnection() }
  const pct = Math.round(offset / Math.max(1, size) * 100)
  showFsProgress(pct, offset, size)
  setFsButtons(true, true)
  setFsProgressText(t('fs.pausedPct', { pct }))
}
function pauseFsUpload() {
  const up = state.fs.upload
  if (!up) return
  if (!up.active) {
    if (up.paused) resumeFsUpload()
    return
  }
  up.pauseRequested = true
  up.wakeRetry?.()
  try { up.xhr?.abort() } catch {}
}

function resumeFsUpload() {
  const up = state.fs.upload
  if (!up || !up.file) return
  up.paused = false
  runFsUpload(up)
}

async function cancelFsUpload() {
  const up = state.fs.upload
  if (!up || up.cancelled) return
  up.cancelled = true
  up.controller?.abort()
  try { up.xhr?.abort() } catch {}
  try {
    await fetch(fsApiUrl('/upload-control', { path: up.path, name: up.name, session: up.session, action: 'cancel' }), {
      method: 'POST', headers: fsHeaders(), signal: AbortSignal.timeout(15000)
    })
  } catch {}
  if (state.fs.upload !== up) return
  settleFsUpload(up, false)
  toast(t('fs.uploadCancelled'))
}

const FS_CHUNK_SIZE = 4 * 1024 * 1024 // 4MB/块, 断线后重选同一文件自动续传

/** 把文件 [start,end) 逐块喂给 hasher(续传时补齐已传前缀); 期间可被暂停打断 */
async function hashFsRange(file, hasher, start, end, up) {
  const step = FS_CHUNK_SIZE
  for (let off = start; off < end; off += step) {
    const buf = await file.slice(off, Math.min(off + step, end)).arrayBuffer()
    if (up?.pauseRequested) {
      const err = new Error(t('fs.pausedErr')); err.code = 'PAUSED'; throw err
    }
    hasher.update(new Uint8Array(buf))
  }
}

// Keep one streaming writer, one bound destination and only lightweight receipts.
// A changed selection after the picker returns must never reroute a queued file.
async function advanceFsTransfers(batch) {
  const current = () => state.fs.transfers === batch && batch.connection.valid()
  if (!current() || state.fs.upload || batch.preparing) return
  while (batch.waiting.length && current()) {
    const file = batch.waiting.shift()
    batch.preparing = file
    try { await uploadFsFile(file, batch.path, current, batch) }
    catch (error) { if (current()) toast(error.message || t('fs.networkError'), 'err') }
    finally { batch.preparing = null }
    if (!current() || state.fs.upload) return
    batch.receipts.push({ name:file.name, size:file.size, failed:true })
  }
  if (!current()) return
  setFsButtons(false)
  if (!batch.receipts.length) {
    state.fs.transfers = null
    hideFsProgress()
    return
  }
  const failed = batch.receipts.filter(r=>r.failed).length
  $('fs-progress-name').textContent = I18N.lang === 'en' ? 'Upload results' : '上传结果'
  const count = (batch.receipts.length-failed)+' / '+batch.receipts.length
  setFsProgressText((I18N.lang === 'en' ? 'Uploaded ' : '已上传 ') + count)
  $('fs-progress-bar').style.width = (100*(batch.receipts.length-failed)/batch.receipts.length)+'%'
  $('fs-progress').classList.remove('hidden')
  window.DshWorkflow?.refreshUploads?.()
}

function settleFsUpload(up, success) {
  if (state.fs.upload !== up) return
  state.fs.upload = null
  const batch = up.transfers
  if (batch && batch === state.fs.transfers && batch.connection.valid()) {
    if (success) batch.receipts.push({name:up.name,size:up.size})
    void advanceFsTransfers(batch)
  } else {
    hideFsProgress()
    setFsButtons(false)
  }
}

function chooseFsUpload(destination) {
  if (!destination?.valid() || !destination.path) return
  if (state.fs.upload?.active || state.fs.preparing || state.fs.upload?.transfers) {
    if (state.fs.upload?.transfers) $('fs-upload-details').click()
    else toast(t('fs.uploadBusy'), 'err')
    return
  }
  const connection = captureConnection()
  const current = () => connection.valid() && destination.valid()
  const input = $('fs-file-input')
  input.multiple = document.body.classList.contains('phone-portrait') && !state.fs.upload
  input.onchange = () => {
    const files = Array.from(input.files || [])
    input.value = ''
    input.onchange = null
    if (!files.length || !current() || state.fs.upload?.active || state.fs.preparing || state.fs.upload?.transfers) return
    state.fs.transfers = null
    if (!input.multiple) return void uploadFsFile(files[0], destination.path, current)
    const batch = state.fs.transfers = { connection, path:destination.path, waiting:files, receipts:[] }
    void advanceFsTransfers(batch).then(()=>{
      if (state.fs.transfers===batch && connection.valid() && !$('fs-progress').closest('.hidden,[hidden]')) $('fs-upload-details').click()
    })
  }
  input.oncancel = () => { input.onchange = null }
  input.click()
}

async function uploadFsFile(file, path, current, transfers) {
  if (!file) return
  if (!state.token) { toast(t('fs.noTokenToast'), 'err'); showView('view-settings'); return }
  if (state.fs.upload?.active || state.fs.preparing) { toast(t('fs.uploadBusy'), 'err'); return }
  const limit = activeGatewayHealth({ allowStale: true })?.capabilities?.filePageUploadMaxBytes || 2 * 1024 * 1024 * 1024
  if (file.size > limit) {
    const batch = state.fs.preparing = {}
    const original = file
    try { file = await window.DshChatFiles?.compressImage(original, limit) }
    finally { if (state.fs.preparing === batch) state.fs.preparing = null }
    if (!current() || state.fs.upload?.active) return
    if (!file) { toast(limit === 10_000_000 ? t('fs.basicUploadLimit') : t('fs.uploadSizeLimit', { size: fmtSize(limit) }), 'err'); return }
    toast(window.DshChatFiles.compressedLabel(original, file), 'ok')
  }

  const prev = state.fs.upload
  if (prev && prev.path === path && prev.name === file.name && prev.size === file.size) {
    prev.file = file
    runFsUpload(prev)
    return
  }
  // 换传别的文件: 顺手清掉旧任务的服务端分片, 不残留隐藏 .part
  if (prev) {
    prev.cancelled = true
    try { prev.xhr?.abort() } catch {}
    try {
      fetch(fsApiUrl('/upload-control', { path: prev.path, name: prev.name, session: prev.session, action: 'cancel' }), {
        method: 'POST', headers: fsHeaders(), signal: AbortSignal.timeout(15000)
      }).catch(() => {})
    } catch {}
  }
  const up = {
    session: uuid(), path, name: file.name, size: file.size, transfers,
    offset: 0, file, xhr: null, active: false, paused: false, cancelled: false
  }
  state.fs.upload = up
  runFsUpload(up)
}

async function runFsUpload(up) {
  if (!up?.file || up.active || up.cancelled) return
  for (let attempt = 0; attempt <= 3; attempt++) {
    if (!await tryFsUpload(up, attempt)) return
    if (!up.connection.valid() || up.cancelled || state.fs.upload !== up) return
    up.active = true
    setFsProgressText(t('fs.reconnecting', { count: attempt + 1 }))
    await new Promise(resolve => {
      const signal = up.controller.signal
      const wake = () => {
        clearTimeout(timer)
        window.removeEventListener?.('online', wake)
        window.removeEventListener?.('dshremote:resume', wake)
        signal.removeEventListener('abort', wake)
        up.wakeRetry = null
        resolve()
      }
      const timer = setTimeout(wake, 1000 * 2 ** attempt)
      up.wakeRetry = wake
      window.addEventListener?.('online', wake)
      window.addEventListener?.('dshremote:resume', wake)
      signal.addEventListener('abort', wake, { once: true })
    })
    up.active = false
    if (!up.connection.valid() || up.cancelled || state.fs.upload !== up) return
    if (up.pauseRequested) {
      up.paused = true
      setFsButtons(true, true)
      setFsProgressText(t('fs.pausedPct', { pct: Math.round(up.offset / Math.max(1, up.size) * 100) }))
      return
    }
    // Each retry re-probes and hashes the acknowledged prefix before sending more data.
  }
}

function finishFsUpload(up, wasResumed) {
  settleFsUpload(up, true)
  toast(t('fs.uploadDone', { name: up.name, resumed: wasResumed ? t('fs.resumedSuffix') : '' }), 'ok')
  if (state.fs.loaded && !state.fs.loading && state.fs.path === up.path) void loadFs(up.path, { silent: true })
  if (groupDrawerDirectory?.path === up.path && groupDrawerDirectory.valid()) void renderGroupDrawerFiles(up.name)
}

async function tryFsUpload(up, attempt) {
  if (!up || !up.file || up.active) return
  const connection = up.connection ||= captureConnection()
  const valid = () => connection.valid() && state.fs.upload === up && !up.cancelled
  if (!valid()) return
  up.controller = new AbortController()
  up.active = true
  up.cancelled = false
  up.paused = false
  up.pauseRequested = false
  setFsButtons(true, false)
  showFsProgress(Math.round(up.offset / Math.max(1, up.size) * 100), up.offset, up.size)

  const transient = message => Object.assign(new Error(message), { retryable: true })
  const retryStatus = status => [408, 502, 503, 504].includes(status)
  const uploadChunk = async (params, blob) => {
    if (typeof pairedGuard !== 'undefined' && pairedGuard) await pairedGuard.check(connection.server, connection.token)
    if (!valid()) throw new Error('CONNECTION_CHANGED')
    return sendChunk(params, blob)
  }
  const sendChunk = (params, blob) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    up.xhr = xhr
    xhr.open('POST', fsApiUrl('/upload', params))
    xhr.timeout = window.DshNetwork?.profile().weak ? 180000 : 90000
    xhr.ontimeout = () => { if (up.xhr === xhr) up.xhr = null; reject(transient('上传等待超时，可查询进度后继续')) }
    xhr.setRequestHeader('authorization', 'Bearer ' + state.token)
    xhr.setRequestHeader('x-dsh-remote-client', CAP?.isNativePlatform?.() ? 'app' : 'web')
    if (CLIENT_ID) xhr.setRequestHeader('x-dsh-remote-client-id', CLIENT_ID)
    // Offset and size are already included in the URL for every resumable chunk.
    xhr.upload.onprogress = (e) => {
      if (valid() && e.lengthComputable) {
        const loaded = up.offset + Math.min(e.loaded, e.total)
        showFsProgress(Math.round(loaded / Math.max(1, up.size) * 100), loaded, up.size)
      }
    }
    xhr.onload = () => {
      if (up.xhr === xhr) up.xhr = null
      let json = {}
      try { json = JSON.parse(xhr.responseText || '{}') } catch {}
      if (retryStatus(xhr.status)) return reject(transient('HTTP ' + xhr.status))
      if ([200,201,409,422].includes(xhr.status)) up.finishAttempted = false
      resolve({ status: xhr.status, json })
    }
    xhr.onerror = () => { if (up.xhr === xhr) up.xhr = null; reject(transient(t('fs.networkError'))) }
    xhr.upload.onerror = () => { if (up.xhr === xhr) up.xhr = null; reject(transient(t('fs.networkInterrupt'))) }
    xhr.onabort = () => {
      if (up.xhr === xhr) up.xhr = null
      const err = new Error(t(up.cancelled ? 'fs.cancelledErr' : 'fs.pausedErr'))
      err.code = up.cancelled ? 'CANCELLED' : 'PAUSED'
      reject(err)
    }
    if (params.finish === '1') up.finishAttempted = true
    xhr.send(blob)
  })

  const probe = async () => {
    const read = async signal => {
      const res = await fetch(fsApiUrl('/upload-probe', { path: up.path, name: up.name, session: up.session, size: String(up.size) }), { headers: fsHeaders(), signal })
      if (retryStatus(res.status)) throw transient('HTTP ' + res.status)
      const json = await res.json()
      return { status: res.status, json }
    }
    const { status, json } = window.DshNetwork?.readWithDeadline
      ? await window.DshNetwork.readWithDeadline(read, window.DshNetwork.profile().readTimeout, up.controller.signal)
      : await read(AbortSignal.timeout(45000))
    if (!valid()) return null
    if (status === 401) { fsAuthError(401); return null }
    if (status !== 200 || !json.ok) throw new Error(json.error || ('HTTP ' + status))
    if (!Number.isSafeInteger(json.partialSize) || json.partialSize < 0 || json.partialSize > up.size) throw new Error('Invalid upload offset')
    up.offset = json.partialSize
    return json
  }

  let overwrite = false
  let wasResumed = false
  let offsetCorrections = 0
  let hasher = new SHA256()
  try {
    const info = await probe()
    if (info === null || !valid()) return
    if (up.finishAttempted && (info.targetExists || !(info.partExists || info.partialSize > 0))) {
      throw new Error(window.I18N?.lang === 'en' ? 'Final upload unconfirmed. Check the destination before starting again.'
        : '最后一块的提交结果未确认，请先检查目标文件，再决定是否重新上传。')
    }
    up.finishAttempted = false
    if (info.partialSize > 0) wasResumed = true
    if (info.targetExists && info.targetSize === up.size && !overwrite) {
      if (!confirm(t('fs.confirmOverwrite'))) { settleFsUpload(up, false); return }
      overwrite = true
    }
    if (up.offset > 0) await hashFsRange(up.file, hasher, 0, up.offset, up)
    if (!valid()) return
    showFsProgress(Math.round(up.offset / Math.max(1, up.size) * 100), up.offset, up.size)

    while (up.offset < up.size) {
      if (!valid()) return
      const chunkSize = up.chunkSize || (window.DshNetwork?.profile().weak ? 256 * 1024 : FS_CHUNK_SIZE)
      const end = Math.min(up.offset + chunkSize, up.size)
      const blob = up.file.slice(up.offset, end)
      const before = hasher.clone()
      const chunkBytes = new Uint8Array(await blob.arrayBuffer())
      if (!valid()) return
      if (up.pauseRequested) {
        const err = new Error(t('fs.pausedErr')); err.code = 'PAUSED'; throw err
      }
      hasher.update(chunkBytes)
      const isLast = end >= up.size
      const params = { path: up.path, name: up.name, session: up.session, offset: String(up.offset), size: String(up.size) }
      if (isLast) { params.finish = '1'; params.sha256 = hasher.hex() }
      if (overwrite) params.overwrite = '1'
      const startedAt = Date.now()
      const r = await uploadChunk(params, blob)
      if (!valid()) return
      const elapsed = Date.now() - startedAt
      up.chunkSize = elapsed > 15000 ? Math.max(65536, Math.floor(chunkSize / 2)) : elapsed < 2000 ? Math.min(FS_CHUNK_SIZE, chunkSize * 2) : chunkSize
      if (r.status === 401) { fsAuthError(401); return }
      if (r.status === 200 && r.json.offset != null) { up.offset = r.json.offset; continue }
      if (r.status === 201) {
        const expected = params.sha256 || hasher.hex()
        if (r.json.sha256 && r.json.sha256 !== expected) {
          const err = new Error(t('fs.checksumMismatch')); err.checksum = true
          throw err
        }
        finishFsUpload(up, wasResumed)
        return
      }
      if (r.status === 409 && r.json.error === 'conflict') {
        hasher = before // 这段数据没被写入, 回退哈希状态后带 overwrite=1 重发
        if (!confirm(t('fs.confirmOverwrite2'))) { settleFsUpload(up, false); return }
        overwrite = true
        continue
      }
      if (r.status === 409 && r.json.error === 'offset-mismatch') {
        if (++offsetCorrections > 3) throw new Error('Upload offset keeps changing; query progress before retrying')
        if (await probe() === null || !valid()) return
        hasher = new SHA256()
        if (up.offset > 0) await hashFsRange(up.file, hasher, 0, up.offset, up)
        continue
      }
      if (r.status === 422 && r.json.error === 'checksum-mismatch') {
        const err = new Error(t('fs.checksumCleared'))
        err.checksum = true
        throw err
      }
      throw new Error(r.json.error || ('HTTP ' + r.status))
    }

    // offset 已到文件末尾但还没落位(0 字节文件 / 续传时最后一块已完成而 rename 被中断):
    // 发一个空 finish 块完成收尾, 同时带上全量 SHA-256 校验
    if (up.offset >= up.size) {
      const expected = hasher.hex()
      const params = { path: up.path, name: up.name, session: up.session, offset: String(up.offset), size: String(up.size), finish: '1', sha256: expected }
      if (overwrite) params.overwrite = '1'
      if (!valid()) return
      if (up.pauseRequested) { const err = new Error(t('fs.pausedErr')); err.code = 'PAUSED'; throw err }
      let r = await uploadChunk(params, new Blob([]))
      if (!valid()) return
      if (r.status === 401) { fsAuthError(401); return }
      if (r.status === 409 && r.json.error === 'conflict') {
        if (!confirm(t('fs.confirmOverwrite2'))) { settleFsUpload(up, false); return }
        params.overwrite = '1'
        r = await uploadChunk(params, new Blob([]))
        if (!valid()) return
        if (r.status === 401) { fsAuthError(401); return }
      }
      if (r.status === 422 && r.json.error === 'checksum-mismatch') {
        const err = new Error(t('fs.checksumCleared'))
        err.checksum = true
        throw err
      }
      if (r.status !== 201) throw new Error(r.json.error || ('HTTP ' + r.status))
      if (r.json.sha256 && r.json.sha256 !== expected) {
        const err = new Error(t('fs.checksumMismatch')); err.checksum = true
        throw err
      }
      finishFsUpload(up, wasResumed)
      return
    }

    hideFsProgress()
    setFsButtons(false)
  } catch (e) {
    up.active = false
    if (!valid() || e?.code === 'CANCELLED') return
    if (attempt < 3 && !up.pauseRequested && (e?.retryable || e?.name === 'TimeoutError' || e?.name === 'TypeError' && /fetch|network/i.test(e.message))) return true
    if (up.pauseRequested || e?.code === 'PAUSED') {
      up.paused = true
      setFsButtons(true, true)
      setFsProgressText(t('fs.pausedPct', { pct: Math.round(up.offset / Math.max(1, up.size) * 100) }))
      toast(t('fs.pausedToast'), 'ok')
      return
    }
    if (e?.checksum) {
      // 坏分片保留只会反复校验失败: 服务端删掉, 下一次「继续」从 0 完整重传
      up.paused = true
      up.offset = 0
      try {
        await fetch(fsApiUrl('/upload-control', { path: up.path, name: up.name, session: up.session, action: 'cancel' }), {
          method: 'POST', headers: fsHeaders()
        })
      } catch {}
      if (!valid()) return
      setFsButtons(true, true)
      setFsProgressText(t('fs.checksumFailed'))
      toast(e.message, 'err')
      return
    }
    up.paused = true
    setFsButtons(true, true)
    const notice = { BASIC_UPLOAD_TOO_LARGE: 'fs.basicUploadLimit', FILE_QUOTA_EXCEEDED: 'fs.fileQuotaReached' }[e.message]
    toast(t('fs.uploadInterrupted', { msg: notice ? t(notice) : e.message }), 'err')
  } finally {
    up.active = false
  }
}

function fsUp() {
  if (!state.fs.path || !state.fs.initial) return
  const parent = fsParent(state.fs.path)
  if (fsPathEqual(state.fs.path, state.fs.initial) || !fsPathInside(parent, state.fs.initial)) {
    toast(t('fs.alreadyRoot'))
    return
  }
  loadFs(parent)
}

function bindFsPullRefresh() {
  const view = $('view-files')
  if (!view) return
  const pull = $('fs-pull')
  let startY = null
  view.addEventListener('touchstart', (e) => {
    if (window.scrollY <= 0) { startY = e.touches[0].clientY; pull.style.height = '0px' }
  }, { passive: true })
  view.addEventListener('touchmove', (e) => {
    if (startY == null) return
    const dy = e.touches[0].clientY - startY
    if (dy > 4 && window.scrollY <= 0) {
      pull.style.height = Math.min(64, dy / 2) + 'px'
      pull.textContent = dy > 80 ? t('fs.pullRelease') : t('fs.pullDown')
    }
  }, { passive: true })
  view.addEventListener('touchend', () => {
    if (startY == null) return
    const h = parseFloat(pull.style.height || '0')
    startY = null
    if (h >= 40) {
      pull.textContent = t('fs.refreshing')
      loadFs(null, { silent: true })
    }
    pull.style.height = '0px'
  })
}

/* ---------------- goal 编辑 ---------------- */
function openGoalOverview(goal, context) {
  const panel = $('modal-goal'), body = $('goal-body')
  const heading = panel.querySelector('.modal-title')
  heading.textContent = bcText('任务目标', 'Task goal')
  $('goal-edit').classList.add('hidden')
  const phase = goal?.phase
  const status = phase === 'active' ? bcText('运行中', 'Running') : window.DshSessionDeck.goalState(phase)
  const [first, ...rest] = String(goal?.objective || '').trim().split(/\r?\n/)
  const text = rest.join('\n').trim()
  const done = !goal || isGoalTerminal(goal)
  const next = phase === 'active' ? 'pause' : 'resume'
  const control = next === 'pause' ? bcText('暂停目标', 'Pause goal') : bcText('继续目标', 'Resume goal')
  const action = (type, label) => `<button type="button" data-objective="${type}"><span>${esc(label)}</span></button>`
  body.innerHTML = `<p class="goal-state">${esc(goal ? status : t('goal.none'))}</p>
    ${goal ? `<div class="objective"><strong>${esc(first)}</strong>${text ? `<small>${esc(text)}</small>` : ''}</div>` : ''}
    <div class="objective-actions">${done
      ? action('create', bcText('设置目标', 'Set goal'))
      : action('edit', t('modal.updateGoal')) + (['active','paused','blocked'].includes(phase) ? action(next, control) : '')}
    </div>`
  for (const button of body.querySelectorAll('[data-objective]')) {
    const type = button.dataset.objective
    button.prepend(window.DshWorkflow.icon(type))
    button.addEventListener('click', () => {
      if (!context.connection.valid() || state.current !== context.sessionId || state.history !== context.history) return panel.classList.add('hidden')
      const latest = goalOf(state.byId.get(context.sessionId))
      // A refreshed goal must be reviewed before applying an action to a new revision.
      if (latest?.id !== goal?.id || latest?.revision !== goal?.revision || latest?.phase !== phase) {
        openGoalModal(latest)
        return
      }
      panel.classList.add('hidden')
      if (type === 'create') insertMenuCommand('goal')
      else void goalAction(type)
    })
  }
  panel.classList.remove('hidden')
}
function openGoalModal(goal, editing = false) {
  state.goalEdit = goal && { ...goal }
  state.goalEditContext = { connection: captureConnection(), sessionId: state.current, history: state.history }
  if (globalThis.document?.body?.classList.contains('phone-portrait')) {
    const panel = $('modal-goal')
    panel.classList.toggle('goal-overview', !editing)
    if (!editing) return openGoalOverview(state.goalEdit, state.goalEditContext)
    panel.querySelector('.modal-title').textContent = t('modal.updateGoal')
  } else {
    $('modal-goal').classList.remove('goal-overview')
    $('modal-goal').querySelector('.modal-title').textContent = t('modal.goalTitle')
  }
  $('goal-body').innerHTML = `
    <div class="kv"><span class="k">phase</span><span class="v">${esc(goal.phase || '?')}</span></div>
    <div class="kv"><span class="k">revision</span><span class="v">${esc(goal.revision ?? '?')}</span></div>
    <textarea id="goal-edit-text" rows="4" style="width:100%;margin-top:10px">${esc(goal.objective || '')}</textarea>`
  $('goal-edit').classList.remove('hidden')
  $('modal-goal').classList.remove('hidden')
}

async function submitGoalEdit() {
  const goal = state.goalEdit
  if (!goal) return
  const context = state.goalEditContext
  const valid = () => context?.connection.valid() && state.current === context.sessionId && state.history === context.history && state.goalEdit === goal
  if (!valid()) { $('modal-goal').classList.add('hidden'); return }
  const objective = $('goal-edit-text')?.value?.trim()
  if (!objective) return toast(t('goal.cannotEmpty'), 'err')
  const result = await safeRpc('goal.edit', { sessionId: context.sessionId, ref: { id: goal.id, revision: goal.revision }, objective }, t('goal.updateFailed'))
  if (result == null || !valid()) return
  $('modal-goal').classList.add('hidden')
  toast(t('goal.updated'), 'ok')
  scheduleRefresh()
}

/* ---------------- 检查更新 ---------------- */
function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim())
  if (!m) return { core: [0, 0, 0], pre: null }
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null }
}
function cmpVersion(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b)
  for (let i = 0; i < 3; i++) {
    const d = pa.core[i] - pb.core[i]
    if (d) return d
  }
  // 无预发布后缀 = 正式版 > 任何 rc; 两个 rc 按段比较(数字段按数值, 字母段按字典序)
  if (!pa.pre && !pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  const sa = String(pa.pre).split('.'), sb = String(pb.pre).split('.')
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    const x = sa[i] ?? '', y = sb[i] ?? ''
    if (x === y) continue
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) { const d = Number(x) - Number(y); if (d) return d }
    else if (nx !== ny) return nx ? -1 : 1 // 数字段 < 字母段(semver 规则)
    else { const d = x.localeCompare(y); if (d) return d }
  }
  return 0
}

function isComparableVersion(value) {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(value || '').trim())
}

function versionRelation(appVersion, gatewayVersion) {
  if (!isComparableVersion(appVersion) || !isComparableVersion(gatewayVersion)) return ''
  const gap = cmpVersion(gatewayVersion, appVersion)
  return gap > 0 ? 'app-behind' : gap < 0 ? 'gateway-behind' : ''
}

function isAppBehindGateway(appVersion, gatewayVersion) {
  return versionRelation(appVersion, gatewayVersion) === 'app-behind'
}

function isGatewayBehindApp(appVersion, gatewayVersion) {
  return versionRelation(appVersion, gatewayVersion) === 'gateway-behind'
}

function isAppVersionWarningOpen() {
  const modal = $('modal-app-version-warning')
  return !!modal && !modal.classList.contains('hidden')
}

async function maybeWarnVersionMismatch({ probe = false } = {}) {
  if (!CAP?.isNativePlatform?.() || !state.localVersion) return false
  const base = String(state.server || '').replace(/\/+$/, '')
  if (!base) return false
  // Speed probes share the URL cache, even across credentials. Only the
  // connection monitor owns a version for the current authenticated route.
  const monitor = getConnectionMonitor()
  const sample = monitor.current()
  if (probe && !sample.health) await monitor.check()
  if (!sample.connection.valid() || monitor.current() !== sample) return false
  const health = sample.health
  const gatewayVersion = String(health?.version || '').trim()
  if (!isComparableVersion(gatewayVersion) || !isComparableVersion(state.localVersion)) return false
  const mode = versionRelation(state.localVersion, gatewayVersion)
  const warningKey = `${base}\u0000${mode}\u0000${state.localVersion}\u0000${gatewayVersion}`
  const seen = state.warnedGatewayVersions.has(warningKey)
  if (state.versionWarningMode && state.versionWarningKey !== warningKey && (!mode || seen)) closeAppVersionWarning()
  if (!mode || seen) return false
  const anotherModal = [...document.querySelectorAll('.modal')]
    .some(modal => modal.id !== 'modal-app-version-warning' && !modal.classList.contains('hidden'))
  if (anotherModal || state.featureNotice?.open) return false
  state.warnedGatewayVersions.add(warningKey)
  state.versionWarningKey = warningKey
  state.versionWarningMode = mode
  const gatewayBehind = mode === 'gateway-behind'
  $('app-version-current').textContent = 'v' + state.localVersion
  $('app-version-gateway').textContent = 'v' + gatewayVersion
  // 文案按提醒方向切换；元素自带的 data-i18n 只作为默认值，切换前移除避免语言变更覆盖。
  const setText = (id, key) => {
    const node = $(id)
    if (!node) return
    node.removeAttribute('data-i18n')
    node.textContent = t(key)
  }
  setText('app-version-warning-title', gatewayBehind ? 'update.gatewayBehindTitle' : 'update.gatewayAheadTitle')
  setText('app-version-warning-body', gatewayBehind ? 'update.gatewayBehindBody' : 'update.gatewayAheadBody')
  setText('app-version-warning-hint', gatewayBehind ? 'update.gatewayBehindHint' : 'update.gatewayAheadHint')
  setText('app-version-update', gatewayBehind ? 'update.gatewayBehindAction' : 'update.checkNow')
  $('modal-app-version-warning').classList.remove('hidden')
  setTimeout(() => { if (state.versionWarningKey === warningKey) $('app-version-update')?.focus() }, 50)
  return true
}

function closeAppVersionWarning(checkNow = false) {
  const mode = state.versionWarningMode
  state.versionWarningMode = ''
  state.versionWarningKey = ''
  $('modal-app-version-warning').classList.add('hidden')
  if (!checkNow) {
    scheduleStartupNotices(150)
  } else if (mode === 'gateway-behind') {
    // App 更新不了网关：引导到插件中心，由用户在主机侧升级 DSH Remote 插件。
    showView('view-plugins')
  } else {
    openUpdateSettings()
  }
}

function openUpdateSettings() {
  showView('view-settings')
  showSettingsPage('about')
  if (typeof prefStep === 'function' && $('phone-gateway-version')) prefStep($('settings-page-about'), 'service')
  $('settings-update-row')?.scrollIntoView({ block: 'start' })
  $('btn-check-update')?.focus({ preventScroll: true })
  void checkUpdate(false)
}

function resetUpdateExpand() {
  const desc = $('update-desc')
  if (desc) desc.classList.remove('expanded')
  const btn = $('btn-update-expand')
  if (btn) btn.classList.add('hidden')
}

function renderUpdateExpandBtn() {
  const btn = $('btn-update-expand')
  if (!btn || btn.classList.contains('hidden')) return
  btn.textContent = t($('update-desc').classList.contains('expanded') ? 'update.collapse' : 'update.expand')
}

function toggleUpdateExpand() {
  $('update-desc').classList.toggle('expanded')
  renderUpdateExpandBtn()
}

async function loadLocalVersion() {
  if (loadLocalVersion._promise) return loadLocalVersion._promise
  const job = (async () => {
    try {
      const read = async signal => {
        const res = await fetch('version.json?t=' + Date.now(), { cache: 'no-store', signal })
        if (!res.ok) return ''
        return String((await res.json())?.version || '')
      }
      let version = ''
      if (globalThis.DshNetwork?.readWithDeadline) {
        // Deadline covers the body read as well as the response headers.
        version = await globalThis.DshNetwork.readWithDeadline(read, 1500)
      } else {
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        const timer = controller ? setTimeout(() => controller.abort(), 1500) : null
        try { version = await read(controller?.signal) } finally { if (timer) clearTimeout(timer) }
      }
      if (version) state.localVersion = version
    } catch {}
    if (!state.localVersion && CAP?.isNativePlatform?.()) {
      state.localVersion = (window.NativeUpdate?.getInstalledVersion?.() || '').replace(/\.rc\.(\d+)$/, '-rc.$1')
    }
    const drawerVersion = $('group-drawer-version')
    if (drawerVersion) drawerVersion.textContent = state.localVersion ? 'v' + state.localVersion : '—'
    $('update-desc').textContent = state.localVersion ? t('update.currentV', { version: state.localVersion }) : t('update.noVersion')
    return state.localVersion
  })()
  loadLocalVersion._promise = job
  try { return await job } finally { if (loadLocalVersion._promise === job) loadLocalVersion._promise = null }
}

/* ---------------- 远程公告 ----------------
 * 与 update.json 放在同一台服务器上，格式见 README/发布说明。
 * 公告只读取文本并用 textContent/转义后的换行渲染，不执行服务端下发的 HTML/脚本。
 */
const ANNOUNCEMENTS_KEY = 'seenAnnouncementsV1'
const ANNOUNCEMENT_HISTORY_KEY = 'announcementHistoryV1'
const ANNOUNCEMENT_VOTES_KEY = 'announcementVotesV1'
const FEATURE_NOTICES_KEY = 'appFeatureNoticesV1'
const ANNOUNCEMENTS_POLL_MS = 30 * 1000
const announcementDeferred = new Set()
// Keep authorizations out of the persisted announcement history.
const announcementRoutes = new WeakMap()
const announcementDeferralKey = item => (announcementRoutes.get(item)?.base || updateBase()) + ':' + item.id
let announcementCheckPromise = null
let announcementPollTimer = null
let announcementPollingStarted = false
// LS.set silently tolerates quota/security errors. Keep failed writes available to
// the UI, and use sessionStorage so a page reload can retain the acknowledgement.
const announcementStorageFallback = new Map()
function clearAnnouncementFallback(key) {
  announcementStorageFallback.delete(key)
  try { sessionStorage.removeItem(key) } catch {}
}
function readAnnouncementStorage(key, fallback) {
  const saved = LS.get(key, null)
  let pending = announcementStorageFallback.get(key)
  if (!pending) {
    try { pending = JSON.parse(sessionStorage.getItem(key) || 'null') } catch {}
    if (!pending || typeof pending.value !== 'string' || !(pending.previous === null || typeof pending.previous === 'string')) pending = null
  }
  if (pending) {
    // Honor a newer persistent value written by another page, including recovery
    // of our own failed write. A blocked read may still return null.
    if (saved !== null && saved !== pending.previous) {
      clearAnnouncementFallback(key)
      return saved
    }
    announcementStorageFallback.set(key, pending)
    return pending.value
  }
  return saved ?? fallback
}
function writeAnnouncementStorage(key, value) {
  try { LS.set(key, value) } catch {}
  const saved = LS.get(key, null)
  if (saved === value) {
    clearAnnouncementFallback(key)
    return
  }
  const pending = { previous: saved, value }
  const alreadyFailed = announcementStorageFallback.has(key)
  announcementStorageFallback.set(key, pending)
  let backend = 'memory'
  try {
    sessionStorage.setItem(key, JSON.stringify(pending))
    backend = 'session'
  } catch {}
  if (!alreadyFailed) globalThis.DshDiagnostics?.record('announcement.storage', {
    phase: 'failed', storageBackend: backend,
    storageKey: key === ANNOUNCEMENT_HISTORY_KEY ? 'history' : key === ANNOUNCEMENT_VOTES_KEY ? 'votes' : 'seen'
  })
}
function resetAnnouncementStorage() {
  announcementDeferred.clear()
  state.announcementDrafts = null
  for (const key of [ANNOUNCEMENTS_KEY, ANNOUNCEMENT_HISTORY_KEY, ANNOUNCEMENT_VOTES_KEY, FEATURE_NOTICES_KEY]) {
    LS.del(key)
    clearAnnouncementFallback(key)
  }
}
function readSeenAnnouncements() {
  try {
    const value = JSON.parse(readAnnouncementStorage(ANNOUNCEMENTS_KEY, '{}'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}
function markAnnouncementsSeen(items) {
  const ids = [...new Set((items || []).map(item => typeof item === 'string' ? item : item?.id).filter(Boolean))]
  if (!ids.length) return
  const seen = readSeenAnnouncements()
  const now = Date.now()
  for (const id of ids) seen[id] = now
  const keys = Object.keys(seen)
  if (keys.length > 100) {
    keys.sort((a, b) => Number(seen[a]) - Number(seen[b]))
    for (const key of keys.slice(0, keys.length - 100)) delete seen[key]
  }
  writeAnnouncementStorage(ANNOUNCEMENTS_KEY, JSON.stringify(seen))
  renderAnnouncementBoard()
}
function markAnnouncementSeen(id) { markAnnouncementsSeen([id]) }
function readAnnouncementVotes() {
  try {
    const value = JSON.parse(readAnnouncementStorage(ANNOUNCEMENT_VOTES_KEY, '{}'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}
function announcementVoteKey(announcementId, pollId) {
  return `${announcementId}\u0000${pollId}`
}
function storeAnnouncementVote(announcementId, pollId, optionId) {
  const votes = readAnnouncementVotes()
  votes[announcementVoteKey(announcementId, pollId)] = { ...(optionId ? { optionId } : { submitted: true }), votedAt: Date.now() }
  const keys = Object.keys(votes)
  if (keys.length > 100) {
    keys.sort((a, b) => Number(votes[a]?.votedAt || 0) - Number(votes[b]?.votedAt || 0))
    for (const key of keys.slice(0, keys.length - 100)) delete votes[key]
  }
  writeAnnouncementStorage(ANNOUNCEMENT_VOTES_KEY, JSON.stringify(votes))
  renderAnnouncementBoard()
}
function announcementVote(item) {
  if (!item?.poll?.id) return null
  const saved = readAnnouncementVotes()[announcementVoteKey(item.id, item.poll.id)]
  // `submitted` is only ever written by the form path (storeAnnouncementVote with no
  // optionId), so it already implies a non-legacy poll.
  if (saved?.submitted) return { ...saved, option: { label: I18N.lang === 'en' ? 'Submitted' : '已提交' } }
  if (!saved?.optionId) return null
  const option = item.poll.options.find(entry => entry.id === saved.optionId)
  return option ? { ...saved, option } : null
}
function readAnnouncementHistory() {
  try {
    const value = JSON.parse(readAnnouncementStorage(ANNOUNCEMENT_HISTORY_KEY, '[]'))
    return Array.isArray(value) ? value.filter(item => item && typeof item.id === 'string') : []
  } catch { return [] }
}
function storeAnnouncementHistory(items) {
  const merged = new Map(readAnnouncementHistory().map(item => [item.id, item]))
  for (const item of items) if (item?.id) merged.set(item.id, item)
  const list = [...merged.values()].sort((a, b) => Number(b.publishedAt || 0) - Number(a.publishedAt || 0)).slice(0, 50)
  writeAnnouncementStorage(ANNOUNCEMENT_HISTORY_KEY, JSON.stringify(list))
  return list
}
function announcementBoardItems() {
  const seen = readSeenAnnouncements()
  const merged = new Map(readAnnouncementHistory().map(item => [item.id, item]))
  for (const item of state.announcements) if (item?.id) merged.set(item.id, item)
  return [...merged.values()]
    .filter(item => !seen[item.id])
    .sort((a, b) => Number(b.publishedAt || 0) - Number(a.publishedAt || 0))
    .slice(0, 1)
}
function renderAnnouncementBoard() {
  const box = $('overview-announcement-list')
  if (!box) return
  const items = announcementBoardItems()
  if (!items.length) {
    box.innerHTML = `<div class="overview-empty">${esc(t('overview.communityEmpty'))}</div>`
    return
  }
  box.innerHTML = items.map(item => {
    const poll = !!item.poll
    const vote = announcementVote(item)
    const date = Number(item.publishedAt) > 0 ? fmtFullTime(item.publishedAt) : t('announcement.noDate')
    const action = poll ? (vote ? t('overview.communityVoted') : t('overview.communityVote')) : t('overview.communityView')
    return `<button class="overview-announcement-card ${poll ? 'poll' : 'notice'}" type="button" data-home-announcement="${esc(item.id)}">
      <span class="overview-announcement-meta"><span class="overview-announcement-badge">${esc(t(poll ? 'overview.communityPoll' : 'overview.communityNotice'))}</span><span class="overview-announcement-new">${esc(t('overview.communityNew'))}</span><span class="overview-announcement-date">${esc(date)}</span></span>
      <span class="overview-announcement-title">${esc(item.title)}</span>
      <span class="overview-announcement-copy">${esc(item.summary || item.content)}</span>
      <span class="overview-announcement-footer"><span>${esc(action)}</span><span aria-hidden="true">›</span></span>
    </button>`
  }).join('')
}
function renderAnnouncementHistory() {
  const box = $('announcement-history-list')
  if (!box) return
  const hasFeature = state.featureNotice?.renderHistory()
  const list = readAnnouncementHistory()
  if (!list.length) {
    box.innerHTML = hasFeature ? '' : `<div class="empty">${esc(t('announcement.historyEmpty'))}</div>`
    return
  }
  box.innerHTML = list.map(item => {
    const date = Number(item.publishedAt) > 0 ? fmtFullTime(item.publishedAt) : t('announcement.noDate')
    const action = item.actionUrl ? `<a class="announcement-action" href="${esc(item.actionUrl)}" target="_blank" rel="noopener">${esc(item.actionText || t('announcement.open'))}</a>` : ''
    const vote = announcementVote(item)
    const pollAction = item.poll ? (vote
      ? `<div class="announcement-poll-status">${esc(t('announcement.voteThanks', { option: vote.option.label }))}</div>`
      : `<button class="mini-btn" type="button" data-announcement-poll="${esc(item.id)}">${esc(t('announcement.voteFromHistory'))}</button>`) : ''
    return `<details class="announcement-history-item"><summary><span>${esc(item.title)}</span><small>${esc(date)}</small></summary><div class="announcement-history-content">${announcementBodyHtml(item)}${action}${pollAction}</div></details>`
  }).join('')
}
function openAnnouncementHistory() {
  renderAnnouncementHistory()
  $('modal-announcement-history')?.classList.remove('hidden')
}
function closeAnnouncementHistory() {
  $('modal-announcement-history')?.classList.add('hidden')
}
function announcementVersionMatch(item) {
  const min = String(item.minVersion || item.minAppVersion || '').trim()
  const max = String(item.maxVersion || item.maxAppVersion || '').trim()
  if (!state.localVersion) return false
  if (min && cmpVersion(state.localVersion, min) < 0) return false
  if (max && cmpVersion(state.localVersion, max) > 0) return false
  return true
}
function normalizeAnnouncementPresentation(item) {
  if (typeof item?.summary !== 'string' || !Array.isArray(item.sections) || !item.sections.length || item.sections.length > 8) return {}
  const summary = item.summary.trim()
  if (!summary || summary.length > 2000) return {}
  let length = summary.length
  const sections = []
  for (const row of item.sections) {
    if (!row || typeof row.title !== 'string' || typeof row.content !== 'string') return {}
    const title = row.title.trim(), content = row.content.trim()
    if (!title || title.length > 160 || !content || content.length > 10000) return {}
    length += title.length + content.length
    if (length > 20000) return {}
    sections.push({ title, content, expanded: row.expanded === true })
  }
  return { summary, sections }
}
function announcementBodyHtml(item) {
  const text = value => esc(String(value ?? '').replace(/\r\n?/g, '\n')).replace(/\n/g, '<br>')
  const presentation = normalizeAnnouncementPresentation(item)
  if (!presentation.sections) return text(item?.content)
  return `<div class="announcement-summary">${text(presentation.summary)}</div><div class="announcement-sections">` + presentation.sections.map(section =>
    `<details class="announcement-section"${section.expanded ? ' open' : ''}><summary><span class="announcement-section-title">${esc(section.title)}</span><span class="announcement-section-expand">${esc(t('announcement.expand'))}</span><span class="announcement-section-collapse">${esc(t('announcement.collapse'))}</span></summary><div class="announcement-section-body">${text(section.content)}</div></details>`
  ).join('') + '</div>'
}
function normalizeAnnouncementPoll(value, announcementId) {
  if (window.DshAnnouncementForms) return window.DshAnnouncementForms.normalize(value, announcementId)
  if (!value || typeof value !== 'object') return null
  const id = String(value.id || announcementId || '').trim().slice(0, 120)
  const question = String(value.question || '').trim().slice(0, 300)
  if (!id || !question || !Array.isArray(value.options)) return null
  const seen = new Set()
  const options = []
  for (const raw of value.options.slice(0, 8)) {
    const optionId = String(raw?.id || '').trim().slice(0, 120)
    const label = String(raw?.label || '').trim().slice(0, 200)
    if (!optionId || !label || seen.has(optionId)) continue
    seen.add(optionId)
    options.push({ id: optionId, label, description: String(raw?.description || '').trim().slice(0, 500) })
  }
  return options.length >= 2 ? { id, question, options } : null
}
function normalizeAnnouncement(item, base) {
  if (!item || typeof item !== 'object') return null
  const id = String(item.id || '').trim().slice(0, 120)
  const title = String(item.title || '').trim().slice(0, 160)
  const content = String(item.content ?? item.body ?? '').trim().slice(0, 20000)
  if (!id || !title || !content || !announcementVersionMatch(item)) return null
  const now = Date.now()
  const startsAt = Date.parse(item.publishedAt || item.startsAt || '')
  const expiresAt = Date.parse(item.expiresAt || '')
  if (Number.isFinite(startsAt) && startsAt > now) return null
  if (Number.isFinite(expiresAt) && expiresAt <= now) return null
  let actionUrl = String(item.actionUrl || item.url || '').trim()
  if (actionUrl) {
    try {
      const parsed = new URL(actionUrl, base + '/')
      if (!['http:', 'https:'].includes(parsed.protocol)) actionUrl = ''
      else actionUrl = parsed.href
    } catch { actionUrl = '' }
  }
  return {
    id, title, content, actionUrl,
    ...normalizeAnnouncementPresentation(item),
    actionText: String(item.actionText || '').trim().slice(0, 80),
    publishedAt: Number.isFinite(startsAt) ? startsAt : 0,
    force: item.force === true,
    poll: normalizeAnnouncementPoll(item.poll, id)
  }
}
function renderAnnouncementPoll(item) {
  const panel = $('announcement-poll')
  const poll = item?.poll
  panel.classList.toggle('hidden', !poll)
  if (!poll) return
  const vote = announcementVote(item)
  const draft = state.announcementDrafts?.[announcementVoteKey(item.id, poll.id)]
  const pending = !!draft && draft === state.announcementSubmitting
  const unknown = !!draft?.requestId && !pending && !vote
  const locked = !!vote || pending || unknown
  $('announcement-poll-question').textContent = poll.question
  const forms = window.DshAnnouncementForms
  $('announcement-poll-options').innerHTML = poll.legacy === false && forms
    ? forms.render(poll, draft?.answers || [], locked, I18N.lang === 'en')
    : poll.options.map(option => `
    <label class="announcement-poll-option">
      <input type="radio" name="announcement-poll-option" value="${esc(option.id)}"${(vote?.optionId || draft?.optionId) === option.id ? ' checked' : ''}${locked ? ' disabled' : ''}>
      <span><strong>${esc(option.label)}</strong>${option.description ? `<small>${esc(option.description)}</small>` : ''}</span>
    </label>`).join('')
  const status = $('announcement-poll-status')
  const en = I18N.lang === 'en'
  status.textContent = vote ? t('announcement.voteThanks', { option: vote.option.label })
    : pending ? (en ? 'Submitting… Please wait.' : '正在提交，请稍候。')
    : unknown ? (en ? 'Delivery unconfirmed. Your answers are kept on this page. No automatic retry.' : '提交结果待确认，答卷已在本页保留，不会自动重投。') : ''
  status.classList.toggle('hidden', !status.textContent)
  const submit = $('announcement-poll-submit')
  submit.textContent = unknown ? (en ? 'Retry same answers' : '重试原答卷') : t('announcement.voteSubmit')
  submit.classList.toggle('hidden', !!vote)
  submit.disabled = !!vote || !!state.announcementSubmitting
  if (poll.legacy !== false) submit.disabled ||= !document.querySelector('input[name="announcement-poll-option"]:checked')
}
function renderAnnouncementPagination() {
  const total = state.announcementItems.length
  const nav = $('announcement-pagination')
  if (!nav) return
  nav.classList.toggle('hidden', total < 2)
  $('announcement-page').textContent = total > 1 ? t('announcement.page', { current: state.announcementIndex + 1, total }) : ''
  $('announcement-prev').disabled = state.announcementIndex <= 0
  $('announcement-next').disabled = state.announcementIndex >= total - 1
}
function renderAnnouncementModal() {
  const item = state.announcementItems[state.announcementIndex]
  if (!item) return
  state.announcement = item
  $('announcement-title').textContent = item.title
  $('announcement-content').innerHTML = announcementBodyHtml(item)
  renderAnnouncementPoll(item)
  const action = $('announcement-action')
  if (item.actionUrl) {
    action.href = item.actionUrl
    action.textContent = item.actionText || t('announcement.open')
    action.classList.remove('hidden')
  } else {
    action.removeAttribute('href')
    action.textContent = ''
    action.classList.add('hidden')
  }
  // 同批存在强制公告时，不能借由切到普通公告而绕过“稍后再看”限制。
  $('announcement-later').classList.toggle('hidden', state.announcementItems.some(entry => entry.force))
  renderAnnouncementPagination()
}
function openAnnouncementModal(items, index = 0) {
  const list = (Array.isArray(items) ? items : [items]).filter(item => item?.id)
  if (!list.length) return
  state.announcementItems = list
  state.announcementIndex = Math.max(0, Math.min(Number(index) || 0, list.length - 1))
  renderAnnouncementModal()
  $('modal-announcement').classList.remove('hidden')
  globalThis.DshDiagnostics?.record('announcement.show',{phase:'shown',announcementId:state.announcement?.id,count:list.length})
}
function showAnnouncementAt(index) {
  if (!state.announcementItems.length) return
  state.announcementIndex = Math.max(0, Math.min(index, state.announcementItems.length - 1))
  renderAnnouncementModal()
}
function saveAnnouncementDraft() {
  const item = state.announcement
  const poll = item?.poll
  if (!poll || announcementVote(item)) return
  const key = announcementVoteKey(item.id, poll.id)
  const drafts = state.announcementDrafts ||= Object.create(null)
  if (drafts[key]?.requestId) return
  const draft = poll.legacy === false && window.DshAnnouncementForms
    ? { answers: window.DshAnnouncementForms.read($('announcement-poll-options'), poll) }
    : { optionId: document.querySelector('input[name="announcement-poll-option"]:checked')?.value || '' }
  drafts[key] = draft
  $('announcement-poll-submit').disabled = !!state.announcementSubmitting || (!draft.answers && !draft.optionId)
}
async function submitAnnouncementVote() {
  const item = state.announcement
  const poll = item?.poll
  if (!poll || state.announcementSubmitting || announcementVote(item)) return
  const key = announcementVoteKey(item.id, poll.id)
  saveAnnouncementDraft()
  const draft = state.announcementDrafts[key]
  const forms = window.DshAnnouncementForms
  const option = poll.options.find(entry => entry.id === draft.optionId)
  const answer = poll.legacy === false && forms ? forms.validate(poll, draft)
    : option ? { optionId: option.id } : { error: 'answer required' }
  if (answer.error) {
    const q = poll.questions?.find(row => row.id === answer.questionId)
    return toast((q ? q.question + '：' : '') + (I18N.lang === 'en' ? 'Check required answers and selection limits.' : '请检查必填内容、字数和选项数量。'), 'err')
  }
  const message = forms ? forms.encode(item.id, poll.id, answer) : `Poll ${poll.id}: ${option.id}`
  if (!message) return toast(I18N.lang === 'en' ? 'Answers are too long. Please shorten them.' : '回答总长度过长，请适当精简。', 'err')
  const retry = !!draft.requestId
  if (retry && !window.confirm(I18N.lang === 'en'
    ? 'Your previous vote may have arrived. Older servers may count retries twice. Retry these answers?'
    : '上次答卷可能已经收到，旧版服务可能重复计票。仍要重试原答卷吗？')) return
  const route = item.fromPrimary ? announcementRoutes.get(item) : null
  if (item.fromPrimary && !route?.valid()) return toast(t('announcement.voteNetworkError'), 'err')
  const base = route?.base || updateBase()
  if (!base && poll.legacy === false) return toast(t('announcement.voteNetworkError'), 'err')
  // Random per ballot. Reuse only on a user-confirmed retry of the locked answers.
  draft.requestId ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
  const connection = captureConnection()
  const valid = () => connection.valid() && (!route || route.valid()) && state.announcementDrafts?.[key] === draft
  const diagnostic = globalThis.DshDiagnostics?.start('announcement.vote', { announcementId: item.id, count: poll.questions?.length || 1 })
  state.announcementSubmitting = draft
  renderAnnouncementPoll(item)
  const payload = { type: 'poll', message, announcementId: item.id, pollId: poll.id, ...answer, appVersion: state.localVersion, pollRequestId: draft.requestId }
  const post = async signal => {
    let res = null
    // A gateway can refresh announcements twice (2 × 8 s), then forward for 30 s.
    // Do not catch an uncertain POST here and fall through to the public collector.
    if (base) {
      if (route && (!await route.verify() || !valid())) throw new Error('STALE_ANNOUNCEMENT')
      const token = route ? route.token() : state.token
      res = await fetch(base + '/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
        signal, redirect: 'error'
      })
    }
    // Direct submission is limited to legacy single-choice votes with no
    // gateway or an explicit pre-forward authorization rejection.
    if ((!res || res.status === 401) && poll.legacy !== false && valid() && !signal?.aborted) {
      res = await fetch(DIRECT_POLL_FEEDBACK_URL, {
        method: 'POST',
        mode: 'cors',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal, redirect: 'error'
      })
    }
    return { res, data: await res?.json().catch(() => null) }
  }
  try {
    const { res, data } = await (globalThis.DshNetwork?.readWithDeadline
      ? globalThis.DshNetwork.readWithDeadline(post, 60000)
      : post(globalThis.AbortSignal?.timeout?.(60000)))
    if (!valid()) { diagnostic?.end({phase:'skipped',reason:'unavailable'}); return }
    if (res?.ok && data?.ok === true) {
      delete state.announcementDrafts[key]
      storeAnnouncementVote(item.id, poll.id, answer.optionId || '')
      markAnnouncementSeen(item.id)
      diagnostic?.end({phase:'complete',httpStatus:res.status})
      renderAnnouncementHistory()
      toast(poll.legacy === false ? (I18N.lang === 'en' ? 'Submitted successfully' : '已成功提交') : t('announcement.voteThanks', { option: option.label }), 'ok')
    } else if (!data?.uncertain && [400, 401, 403, 404, 413, 429].includes(res?.status)) {
      // A rejected retry cannot settle an earlier missing receipt.
      if (!retry) delete draft.requestId
      diagnostic?.end({phase:'failed',httpStatus:res.status})
      toast(res.status === 429 ? t('announcement.voteAgainLater') : t('announcement.voteFailed', { msg: data?.error || res.status }), 'err')
    } else {
      diagnostic?.end({phase:'failed',httpStatus:res?.status || 0})
    }
  } catch (e) {
    diagnostic?.fail(e)
  } finally {
    if (state.announcementSubmitting === draft) {
      state.announcementSubmitting = null
      if (state.announcement?.poll) renderAnnouncementPoll(state.announcement)
    }
  }
}
function closeAnnouncement(markSeen) {
  if (markSeen) markAnnouncementsSeen(state.announcementItems)
  else {
    for (const item of state.announcementItems) if (!item.force) announcementDeferred.add(announcementDeferralKey(item))
    // Deferral is session-only and bounded; unread/history state is unchanged.
    while (announcementDeferred.size > 200) announcementDeferred.delete(announcementDeferred.values().next().value)
  }
  globalThis.DshDiagnostics?.record('announcement.close',{phase:markSeen?'acknowledged':'dismissed',announcementId:state.announcement?.id,count:state.announcementItems.length})
  state.announcement = null
  state.announcementItems = []
  state.announcementIndex = 0
  $('modal-announcement').classList.add('hidden')
}
async function fetchAnnouncements() {
  const base = updateBase()
  if (!base || !state.localVersion || isAppVersionWarningOpen()) return false
  const diagnostic=globalThis.DshDiagnostics?.start('announcement.fetch')
  try {
    const read = async (origin, abort) => {
      const signal = abort || (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined)
      const res = await fetch(origin + '/announcements.json?t=' + Date.now(),
        { cache: 'no-store', signal, redirect: 'error', credentials: 'omit' })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const raw = await res.text()
      if (raw.length > 512 * 1024) throw new Error('ANNOUNCEMENT_TOO_LARGE')
      return { res, data: JSON.parse(raw) }
    }
    const plan = state.primaryHostId ? preferredContentPlan() : null
    const result = plan ? await readPreferredContent(plan, read, plan.valid) : { value: await read(base) }
    if (plan && (!plan.valid() || !result.route.valid())) return false
    const { res, data } = result.value
    const source = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [data])
    const normalized = source.map(item => normalizeAnnouncement(item, result.route?.base || base)).filter(Boolean)
    if (result.route?.verify) for (const item of normalized) {
      item.fromPrimary = true
      announcementRoutes.set(item, result.route)
    }
    state.announcements = normalized.sort((a, b) => Number(b.publishedAt || 0) - Number(a.publishedAt || 0))
    storeAnnouncementHistory(normalized)
    renderAnnouncementBoard()
    const seen = readSeenAnnouncements()
    // Decide after the response arrives. A pairing flow or notification may have opened meanwhile.
    const deferOrdinary = $('first-pair')?.hidden === false || state.history?.fromNotification ||
      globalThis.DshDeviceHub?.planning?.() || Date.now() < state.pairNoticeUntil
    const items = normalized.filter(item => !seen[item.id])
      .filter(item => item.force || (!deferOrdinary && !announcementDeferred.has(announcementDeferralKey(item))))
      .sort((a, b) => b.publishedAt - a.publishedAt)
    // 新旧界面均提示未读公告；拉取期间新出现的版本提醒仍优先展示。
    if (state.featureNotice?.open) { diagnostic?.end({phase:'skipped',count:items.length,reason:'already-open'}); return false }
    if (!items.length || state.announcement || isAppVersionWarningOpen()) { diagnostic?.end({phase:'skipped',count:items.length,reason:state.announcement?'already-open':isAppVersionWarningOpen()?'version-warning':'already-read'}); return false }
    // A required announcement goes first. Keep ordinary ones unread on the board.
    if (!items.some(item => item.force) && state.featureNotice?.offer()) {
      diagnostic?.end({phase:'skipped',count:items.length,reason:'already-open'})
      return true
    }
    openAnnouncementModal(items)
    diagnostic?.end({phase:'received',count:items.length,httpStatus:res.status})
    return true
  } catch(error) { diagnostic?.fail(error); return false }
}

function checkAnnouncements() {
  if (announcementCheckPromise) return announcementCheckPromise
  announcementCheckPromise = fetchAnnouncements()
    .then(shown => shown || state.featureNotice?.offer() || false)
    .finally(() => { announcementCheckPromise = null })
  return announcementCheckPromise
}

function startAnnouncementPolling() {
  if (announcementPollingStarted) return
  announcementPollingStarted = true
  announcementPollTimer = setInterval(() => {
    if (!document.hidden) void checkAnnouncements()
  }, ANNOUNCEMENTS_POLL_MS)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void checkAnnouncements()
  })
  window.addEventListener('online', () => { void checkAnnouncements() })
}

let startupNoticeTimer = null
function scheduleStartupNotices(delay = 4000) {
  clearTimeout(startupNoticeTimer)
  startupNoticeTimer = setTimeout(async () => {
    if (isAppVersionWarningOpen()) return
    if (globalThis.DshDeviceHub?.planning?.()) return
    const shown = await checkAnnouncements()
    if (!shown && state.token && !isAppVersionWarningOpen()) checkUpdate(true)
  }, delay)
}

/* ---------------- 安装后的本机功能公告 ----------------
 * Only bundled code can supply a setting. Neither announcements.json nor
 * update.json (including saved history) can select a native method or action.
 */
function installedFeatures() {
  const features = []
  const bridge = window.NativeBackground
  if (bridge?.floatingShortcutEnabled && bridge?.setFloatingShortcut) {
    features.push({
      id: 'float',
      iconPath: 'M9 19H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3M13 12h7a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z',
      changeEvent: 'dsh-floating-changed',
      read: () => bridge.floatingShortcutEnabled(),
      set: enabled => bridge.setFloatingShortcut(enabled)
    })
  }
  return features
}

function initFeatureNotice(features) {
  const dialog = $('feature-notice')
  const native = window.NativeUpdate
  if (!CAP?.isNativePlatform?.() || globalThis.DshTablet?.embedded ||
      !dialog?.showModal || !native?.isAppUpdate) return
  let version, upgraded
  try {
    version = native.getInstalledVersion().replace(/\.rc\.(\d+)$/, '-rc.$1')
    upgraded = native.isAppUpdate() === true
  } catch { return }
  // An installed release drives the dialog. Development builds must not consume
  // a future release's notice or its new settings.
  if (!/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(version)) return
  let latest = '', introduced = {}
  const releases = new Map()
  try {
    const saved = JSON.parse(readAnnouncementStorage(FEATURE_NOTICES_KEY, '{}'))
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      if (Array.isArray(saved.releases)) {
        if (isComparableVersion(saved.latest)) latest = saved.latest
        if (saved.introduced && typeof saved.introduced === 'object') introduced = saved.introduced
        for (const entry of saved.releases) {
          if (isComparableVersion(entry?.version) && typeof entry.notes === 'string') releases.set(entry.version, entry.notes)
        }
      } else {
        // Earlier builds only stored { featureId: firstShownVersion }.
        introduced = saved
        for (const release of Object.values(introduced)) {
          if (typeof release === 'string' && isComparableVersion(release)) releases.set(release, '')
        }
      }
    }
  } catch {}
  for (const release of releases.keys()) {
    if (!latest || cmpVersion(release, latest) > 0) latest = release
  }
  const fresh = features.filter(feature => !Object.prototype.hasOwnProperty.call(introduced, feature.id))
  function remember(shown) {
    latest = version
    for (const feature of fresh) introduced[feature.id] = shown ? version : ''
    writeAnnouncementStorage(FEATURE_NOTICES_KEY, JSON.stringify({
      latest, introduced, releases: [...releases].map(([version, notes]) => ({ version, notes }))
    }))
  }
  if (!upgraded) {
    if (!latest || cmpVersion(version, latest) > 0) remember(false)
    return
  }

  function read(feature) {
    try {
      const value = feature.read()
      if (typeof value === 'boolean') return value
    } catch {}
    return null
  }
  const rows = new Map()
  const label = (feature, key) => t('feature.' + feature.id + '.' + key)
  function refresh(row) {
    clearTimeout(row.timer)
    const { feature, input, status } = row
    const value = read(feature)
    input.disabled = value === null
    input.checked = value === true
    if (value === row.requested) row.requested = null
    status.textContent = value === null ? t('feature.unavailable')
      : row.requested === true ? label(feature, 'denied')
      : row.requested === false ? t('feature.failed') : ''
  }
  function makeRow(feature) {
    const element = $('feature-setting').content.firstElementChild.cloneNode(true)
    const input = element.querySelector('input'), status = element.querySelector('.feature-status')
    const name = element.querySelector('.setting-name')
    const prefix = 'feature-' + feature.id
    if (feature.iconPath) element.querySelector('svg path').setAttribute('d', feature.iconPath)
    name.id = prefix + '-name'
    name.textContent = label(feature, 'title')
    status.id = prefix + '-status'
    input.id = prefix + '-switch'
    name.htmlFor = input.id
    input.setAttribute('aria-labelledby', name.id)
    input.setAttribute('aria-describedby', prefix + '-description ' + status.id)
    const row = { feature, input, status, requested: null }
    rows.set(feature, row)
    refresh(row)
    input.addEventListener('change', () => {
      if (!dialog.open || input.disabled) return
      row.requested = input.checked
      // A permission activity may open. Keep the old position until the
      // native setting reports its actual state, independently for each row.
      input.checked = !row.requested
      input.disabled = true
      status.textContent = t('feature.pending')
      try {
        if (feature.changeEvent) row.timer = setTimeout(() => refresh(row), 4000)
        feature.set(row.requested)
        if (!feature.changeEvent) refresh(row)
      } catch {
        refresh(row)
        status.textContent = t('feature.failed')
      }
    })
    return element
  }
  function show(items, release, notes) {
    for (const row of rows.values()) clearTimeout(row.timer)
    rows.clear()
    $('feature-version').textContent = 'v' + release
    const paragraphs = items.map(feature => {
      const paragraph = document.createElement('p')
      paragraph.id = 'feature-' + feature.id + '-description'
      paragraph.textContent = label(feature, 'body')
      return paragraph
    })
    if (notes || !paragraphs.length) {
      const intro = document.createElement('p')
      intro.textContent = notes || t('feature.updated')
      paragraphs.unshift(intro)
    }
    $('feature-summary').replaceChildren(...paragraphs)
    $('feature-list').replaceChildren(...items.map(makeRow))
    dialog.showModal()
    $('feature-summary').scrollTop = 0
    dialog.querySelector('.workflow-sheet-body').scrollTop = 0
  }
  function offer() {
    if (dialog.open) return true
    if ((latest && cmpVersion(version, latest) <= 0) || document.hidden || doctorSessionHandoff || pendingNavigationBusy ||
        $('view-home').classList.contains('hidden') || state.history?.fromNotification || state.announcement || isAppVersionWarningOpen() ||
        $('first-pair')?.hidden === false || Date.now() < state.pairNoticeUntil ||
        globalThis.DshDeviceHub?.planning?.() || groupDrawerOpen() ||
        document.querySelector('.modal:not(.hidden), dialog[open], .doctor-overlay:not(.hidden), input:focus, textarea:focus')) return false
    let notes = ''
    try { notes = native.getInstalledUpdateNotes?.()?.trim() || '' } catch {}
    show(fresh, version, notes)
    releases.set(version, notes)
    // Bound stored text without forgetting which settings were introduced.
    while (releases.size > 20) releases.delete(releases.keys().next().value)
    remember(true)
    return true
  }
  function renderHistory() {
    const buttons = [...releases].sort(([a], [b]) => cmpVersion(b, a)).map(([release, notes]) => {
      const items = features.filter(feature => introduced[feature.id] === release)
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'workflow-button'
      button.setAttribute('aria-haspopup', 'dialog')
      const names = items.map(item => label(item, 'title')).join(I18N.lang === 'en' ? ', ' : '、')
      button.textContent = t('feature.title') + ' v' + release + (names ? ' · ' + names : '')
      button.addEventListener('click', () => {
        closeAnnouncementHistory()
        show(items, release, notes)
      })
      return button
    })
    $('feature-history').replaceChildren(...buttons)
    return buttons.length > 0
  }
  $('feature-dismiss').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    for (const row of rows.values()) clearTimeout(row.timer)
    rows.clear()
  })
  const refreshRows = () => { if (dialog.open) rows.forEach(refresh) }
  for (const feature of features) {
    if (!feature.changeEvent) continue
    window.addEventListener(feature.changeEvent, () => {
      if (dialog.open && rows.has(feature)) refresh(rows.get(feature))
    })
  }
  window.addEventListener('dshremote:resume', refreshRows)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRows() })
  return {
    get open() { return dialog.open },
    close() { if (dialog.open) dialog.close() },
    offer, renderHistory
  }
}

/* ---------------- 更新内容弹窗 ---------------- */
const NOTES_KEY = 'seenNotesVersion'
let notesVersion = ''
let notesPages = []
let notesPage = 0
function splitNotes(notes) {
  return String(notes || '').split(/[；;]/).map(s => s.trim()).filter(Boolean)
}
function renderNotesPages(items) {
  const box = $('notes-pages')
  if (!box) return
  const pages = []
  for (let i = 0; i < items.length; i += 3) pages.push(items.slice(i, i + 3))
  notesPages = pages
  notesPage = 0
  box.innerHTML = pages.map(page => `<div class="notes-page" style="flex:0 0 100%;scroll-snap-align:start;box-sizing:border-box;min-width:0;">${page.map(item => `<div class="notes-item" style="padding:6px 0;line-height:1.5;">${esc(item)}</div>`).join('')}</div>`).join('')
  box.scrollLeft = 0
  updateNotesPage()
}
function renderNotesVersionPages(entries) {
  const box = $('notes-pages')
  if (!box) return
  notesPages = entries
  notesPage = 0
  box.innerHTML = entries.map(entry => {
    const items = splitNotes(entry.notes)
    return `<div class="notes-page" style="flex:0 0 100%;scroll-snap-align:start;box-sizing:border-box;min-width:0;">
      <div class="notes-version-title" style="font-weight:700;margin-bottom:6px;opacity:.9;">v${esc(entry.version)}</div>
      ${items.length ? items.map(item => `<div class="notes-item" style="padding:6px 0;line-height:1.5;">${esc(item)}</div>`).join('') : `<div class="notes-item" style="padding:6px 0;line-height:1.5;">${esc(entry.notes || '')}</div>`}
    </div>`
  }).join('')
  box.scrollLeft = 0
  updateNotesPage()
}
function updateNotesPage() {
  const box = $('notes-pages')
  const pageEl = $('notes-page')
  if (!box || !pageEl) return
  const total = notesPages.length || 1
  const idx = Math.min(Math.max(0, Math.round(box.scrollLeft / Math.max(1, box.clientWidth))), total - 1)
  notesPage = idx
  pageEl.textContent = t('notes.page', { current: idx + 1, total })
}
function scrollNotes(dir) {
  const box = $('notes-pages')
  if (box) box.scrollBy({ left: dir * box.clientWidth, behavior: 'smooth' })
}
function openNotesModal(info) {
  if (!info?.version || state.featureNotice?.open) return
  const history = Array.isArray(info.history) ? info.history.filter(h => h && typeof h.version === 'string' && typeof h.notes === 'string' && !String(h.version).includes('-rc')) : []
  const latestStable = history[0]?.version || info.version
  if (history.length) {
    const entries = history.filter(h => cmpVersion(h.version, state.localVersion) > 0)
    if (!entries.length) return
    if (LS.get(NOTES_KEY) === latestStable) return
    notesVersion = latestStable
    const vEl = $('notes-version')
    if (vEl) vEl.textContent = 'v' + latestStable
    renderNotesVersionPages(entries.reverse())
    $('modal-notes').classList.remove('hidden')
    return
  }
  if (String(info.version).includes('-rc')) return
  if (LS.get(NOTES_KEY) === info.version) return
  const items = splitNotes(info.notes)
  if (!items.length) return
  notesVersion = info.version
  const vEl = $('notes-version')
  if (vEl) vEl.textContent = 'v' + info.version
  renderNotesPages(items)
  $('modal-notes').classList.remove('hidden')
}
function closeNotesModal() {
  $('modal-notes').classList.add('hidden')
  if (notesVersion) { LS.set(NOTES_KEY, notesVersion); notesVersion = '' }
}

let activeUpdateCheck
let preferredContentEpoch = 0
const updateChoices = new WeakMap()

// Changing a preference must not switch the live conversation or repoint its
// authenticated requests. Only public release metadata and notices use this plan.
function invalidateUpdateChoice() {
  preferredContentEpoch++
  activeUpdateCheck = null
  state.updateInfo = null
  $('btn-download-update')?.classList.add('hidden')
  $('update-source').hidden = true
  $('update-desc').textContent = t('update.currentV', { version: state.localVersion || '–' })
  resetUpdateExpand()
}

function preferredContentPlan() {
  const epoch = preferredContentEpoch
  const current = updateBase()
  const primary = () => typeof personalComputers === 'function' && state.servers?.length
    ? personalComputers().find(h => h.primary && !h.paused) : null
  const host = primary()
  const valid = () => epoch === preferredContentEpoch && primary()?.key === host?.key && current === updateBase()
  const choices = []
  if (host && !host.active && current && state.token) {
    // Respect the same manual route, grant and relay exclusions as host switching.
    const live = liveHostRoute(host)
    const priority = s => s === live ? 0 : s.pairing.source === 'relay' ? 3 : s.pairing.historical ? 2 : 1
    const entries = streamChoices(host).sort((a,b) => priority(a)-priority(b))
    for (const entry of entries) {
      const { url, token, group } = entry
      const base = url.replace(/\/+$/, '')
      if (!base || base === current || choices.some(c => c.base === base)) continue
      const allowed = () => valid() && entry.url === url && entry.token === token && entry.group === group &&
        entry.pairing?.id === host.id && streamChoices(primary()).includes(entry)
      const verify = async () => {
        if (!allowed()) return false
        try {
          const origin = new URL(base)
          if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password ||
              origin.pathname !== '/' || origin.search || origin.hash ||
              entry.pairing.excluded?.includes(origin.hostname)) return false
          if (DshNetwork.requiresRelayPairing(entry)) return false
          const proof = typeof pairedGuard !== 'undefined' && pairedGuard
            ? await pairedGuard.check(base, token)
            : await DshNetwork.pairingAddresses(base, token, host.id)
          return proof?.id === host.id && (entry.pairing.source !== 'auto' || proof.peer === origin.hostname) && allowed()
        } catch { return false }
      }
      choices.push({ base, valid: allowed, verify, tier: entry === live ? 0 : entry.pairing.source === 'relay' ? 2 : entry.pairing.historical ? 1 : 0, token: () => allowed() ? token : '' })
    }
  }
  if (current) choices.push({ base: current, valid, fallback: !!host && !host.active })
  return { choices, valid, host }
}

async function readPreferredContent(plan, read, valid) {
  let error
  const until = Date.now() + 8000
  // Only hedge read-only metadata requests. A verified route is still
  // required for every GET, and the installer receives just the winner.
  for (const tier of [0,1,2]) {
    const pending = plan.choices.filter(r => r.verify && r.tier === tier)
    if (!pending.length || !valid() || Date.now() >= until) continue
    const attempt = async signal => {
      while (pending.length && valid() && !signal.aborted) {
        const route = pending.shift()
        try {
          if (!await route.verify() || signal.aborted || !valid() || !route.valid()) continue
          const value = await read(route.base, signal)
          if (!signal.aborted && valid() && route.valid()) return { value, route }
        } catch (e) { error = e }
      }
      throw error || Error('Unavailable')
    }
    const cancel = new AbortController()
    let timer
    try {
      const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Timeout')), until - Date.now()) })
      const workers = Array.from({ length:Math.min(3,pending.length) }, () => attempt(cancel.signal))
      return await Promise.race([Promise.any(workers), deadline])
    } catch (e) { error ||= e }
    finally { clearTimeout(timer); cancel.abort() }
  }
  for (const route of plan.choices) {
    if (!valid()) break
    if (route.verify || !route.valid()) continue
    try {
      const value = await read(route.base)
      if (valid() && route.valid()) return { value, route }
    } catch (e) { error = e }
  }
  throw error || new Error(t('update.needServer'))
}

function renderUpdateSource(plan, route, official = false) {
  const el = $('update-source')
  if (!el) return
  el.hidden = !plan.host
  if (el.hidden) return
  const en = globalThis.I18N?.lang === 'en'
  const name = plan.host.name
  const source = route?.fallback
    ? (en ? name + ' unavailable · Using current computer' : '主设备「' + name + '」不可用，已用当前连接')
    : route ? (en ? 'Primary · ' : '主设备 · ') + name
      : (en ? name + ' unavailable' : '主设备「' + name + '」不可用')
  el.textContent = source + (official ? (en ? ' · GitHub release' : ' · GitHub 正式版') : '')
}

async function readUpdateManifest(base, patch = false, signal) {
  const res = await fetch(base + '/update.json?t=' + Date.now() + '&local=' + encodeURIComponent(state.localVersion || ''),
    { signal: signal || AbortSignal.timeout(patch ? 15000 : 8000), cache: 'no-store', redirect: 'error', credentials: 'omit' })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const host = await res.json()
  if (typeof host?.version !== 'string' || !host.version ||
      (typeof isComparableVersion === 'function' && !isComparableVersion(host.version))) throw new Error(t('update.noVersion'))
  if ((patch || cmpVersion(host.version, state.localVersion) > 0) && !/^[a-f0-9]{64}$/i.test(host.sha256 || '')) {
    throw new Error(t('update.hashMissing'))
  }
  return { ...host, source: 'host', base }
}

async function checkUpdate(silent) {
  if (silent && activeUpdateCheck && !activeUpdateCheck.silent) return
  if (!state.localVersion) {
    $('update-desc').textContent = t('update.noVersion')
    resetUpdateExpand()
    if (!silent) toast(t('update.noVersion'), 'err')
    return
  }
  const plan = preferredContentPlan()
  const connection = captureConnection()
  const native = window.NativeUpdate
  const canCheckOfficial = !silent && CAP?.isNativePlatform?.() && native?.checkOfficialRelease
    && native.getOfficialReleaseStatus && native.downloadOfficialRelease && native.getDownloadStatus
  if (!plan.choices.length && !canCheckOfficial) {
    if (!silent) toast(t('update.needServer'), 'err')
    $('update-desc').textContent = state.localVersion ? `${t('update.currentV', { version: state.localVersion })} · ${t('update.needServer')}` : t('update.needServer')
    resetUpdateExpand()
    return
  }
  const request = { silent }
  activeUpdateCheck = request
  const valid = () => activeUpdateCheck === request && connection.valid() && plan.valid()
  if (!silent) toast(t('update.checking'))
  try {
    let info, route
    try {
      const result = await readPreferredContent(plan, (base, signal) => readUpdateManifest(base, false, signal), valid)
      info = result.value
      route = result.route
    } catch (error) {
      if (!canCheckOfficial) throw error
    }
    if (!valid()) return
    if (canCheckOfficial && (!info || cmpVersion(info.version, state.localVersion) <= 0)) {
      info = await checkOfficialAndroidRelease(native, valid)
      if (!valid()) return
    }
    if (route && !route.valid()) return
    renderUpdateSource(plan, route, info.source === 'official')
    if (!silent || !window.DshWorkflow?.isMounted()) openNotesModal(info)
    if (info.version && cmpVersion(info.version, state.localVersion) > 0) {
      state.updateInfo = info
      if (route && info.source === 'host') updateChoices.set(info, route)
      const hasNotes = !!(info.notes && String(info.notes).trim())
      $('update-desc').textContent = info.source === 'official'
        ? t('update.foundOfficial', { version: info.version })
        : t('update.found', { version: info.version, notes: hasNotes ? '：' + info.notes : '' })
      $('update-desc').classList.remove('expanded')
      $('btn-update-expand').classList.toggle('hidden', !hasNotes)
      renderUpdateExpandBtn()
      $('btn-download-update').classList.remove('hidden')
      if (!silent) toast(t(info.source === 'official' ? 'update.foundOfficial' : 'update.found', { version: info.version }), 'ok')
      else notify(t('update.foundTitle'), t('update.foundBody', { version: info.version }))
    } else {
      state.updateInfo = null
      $('update-desc').textContent = state.localVersion ? t('update.latestV', { version: state.localVersion }) : t('update.latestRemote', { version: info.version || '?' })
      $('btn-download-update').classList.add('hidden')
      resetUpdateExpand()
      if (!silent) toast(t('update.latestToast'), 'ok')
    }
  } catch (e) {
    if (!valid()) return
    if (!silent) {
      state.updateInfo = null
      $('btn-download-update').classList.add('hidden')
    }
    renderUpdateSource(plan, null)
    $('update-desc').textContent = t('update.checkFailedDesc', { msg: e.message || t('fs.networkError') })
    resetUpdateExpand()
    if (!silent) toast(t('update.checkFailed', { msg: e.message }), 'err')
  } finally {
    if (activeUpdateCheck === request) activeUpdateCheck = null
  }
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

let updateDownloadBusy = false
let updateDownloadTimer = null
let updateDownloadSample = null

async function checkOfficialAndroidRelease(native, valid) {
  $('update-desc').textContent = t('update.checkingOfficial')
  native.checkOfficialRelease()
  const deadline = Date.now() + 24000
  while (valid() && Date.now() < deadline) {
    const status = JSON.parse(native.getOfficialReleaseStatus())
    if (status.phase === 'complete' && /^\d+\.\d+\.\d+$/.test(status.version) && /^[a-f0-9]{64}$/i.test(status.sha256)) {
      return { source: 'official', version: status.version, sha256: status.sha256 }
    }
    if (status.phase !== 'checking') break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(t('update.officialUnavailable'))
}

function updateDownloadProgress(value) {
  const box = $('update-download-progress')
  if (!box) return
  const received = Math.max(0, Number(value.received) || 0)
  const total = Math.max(0, Number(value.total) || 0)
  const now = performance.now()
  if (!updateDownloadSample || received < updateDownloadSample.received) updateDownloadSample = { time: now, received, speed: 0 }
  const elapsed = now - updateDownloadSample.time
  if (elapsed >= 800) updateDownloadSample = { time: now, received, speed: Math.max(0, received - updateDownloadSample.received) * 1000 / elapsed }
  const format = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`
  const bar = $('update-download-bar')
  box.classList.remove('hidden')
  if (total > 0) bar.value = Math.min(100, received * 100 / total)
  else bar.removeAttribute('value')
  const phase = value.phase || 'downloading'
  let status
  if (phase !== 'error') status = t(`update.phase.${phase}`)
  else if (value.code === 'installer') status = t('update.installerFailed')
  else if (value.code === 'verify') status = t(value.patch ? 'update.patchMismatch' : 'update.corrupted')
  else if (value.code === 'storage') status = t('update.storageFailed')
  else status = t('update.downloadFailed', { msg: value.error || t('fs.networkError') })
  $('update-download-status').textContent = status
  $('update-download-detail').textContent = `${total > 0 ? `${Math.min(100, received * 100 / total).toFixed(0)}% · ` : ''}${format(received)}${total > 0 ? ` / ${format(total)}` : ''} · ${format(phase === 'downloading' || phase === 'official' ? updateDownloadSample.speed : 0)}/s`
}

function refreshCachedInstaller() {
  const button = $('btn-install-cached')
  if (!button) return
  let available = false
  try { available = !!window.NativeUpdate?.hasVerifiedUpdate?.() } catch {}
  button.classList.toggle('hidden', !available || updateDownloadBusy)
}

function finishUpdateDownload() {
  updateDownloadBusy = false
  refreshCachedInstaller()
  clearInterval(updateDownloadTimer)
  updateDownloadTimer = null
  $('btn-download-update').disabled = false
  const forceButton=$('btn-force-download-update');if(forceButton)forceButton.disabled=false
}

async function verifyUpdateApk(info, url) {
  const controller = new AbortController()
  let timer
  let received = 0, total = 0, phase = 'downloading'
  const progressTimer = setInterval(() => updateDownloadProgress({ phase, received, total }), 500)
  const resetTimeout = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), 60000) }
  try {
    resetTimeout()
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' })
    if (!res.ok) return { ok: false, status: res.status }
    total = Number(res.headers.get('content-length')) || 0
    const chunks = []
    if (res.body?.getReader) {
      const reader = res.body.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        chunks.push(value)
        received += value.byteLength
        resetTimeout()
        updateDownloadProgress({ phase: 'downloading', received, total })
      }
    } else {
      chunks.push(new Uint8Array(await res.arrayBuffer()))
      received = chunks[0].byteLength
    }
    if (total > 0 && total !== received) return { ok: false, corrupted: true }
    const blob = new Blob(chunks, { type: 'application/vnd.android.package-archive' })
    phase = 'verifying'
    updateDownloadProgress({ phase, received, total: total || received })
    const expected = String(info.sha256 || '').trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(expected)) return { ok: false, corrupted: true }
    const actual = await sha256Hex(await blob.arrayBuffer())
    if (actual !== expected) return { ok: false, corrupted: true }
    return { ok: true, blob }
  } catch (err) { return { ok: false, network: true, msg: err?.message || '' } }
  finally { clearTimeout(timer); clearInterval(progressTimer) }
}

async function downloadUpdate(force = false) {
  if (updateDownloadBusy || (force !== true && !state.updateInfo)) return
  const plan = preferredContentPlan()
  let route = !force && updateChoices.get(state.updateInfo)
  let base = route?.base || updateBase()
  const official = !force && state.updateInfo?.source === 'official'
  if (!official && !base) { toast(t('update.needServer'), 'err'); return }
  const connection = captureConnection()
  updateDownloadBusy = true
  refreshCachedInstaller()
  updateDownloadSample = null
  $('btn-download-update').disabled = true
  const forceButton=$('btn-force-download-update');if(forceButton)forceButton.disabled=true
  let nativePending=false
  try {
    let info=state.updateInfo
    if(force===true){
      updateDownloadProgress({phase:'checking',received:0,total:0})
      // Same-version patches deliberately bypass only version comparison. Both
      // metadata and APK bytes are fetched afresh; hash verification still applies.
      const result=await readPreferredContent(plan, (url,signal)=>readUpdateManifest(url,true,signal), ()=>connection.valid()&&plan.valid())
      info=result.value
      route=result.route
      base=route.base
      renderUpdateSource(plan,route)
    } else if(route?.verify && !await route.verify())throw new Error(t('update.checkAgain'))
    if(!connection.valid())return
    if(!plan.valid() || (route && !route.valid()))throw new Error(t('update.checkAgain'))
    const sha256=String(info?.sha256||'').trim().toLowerCase()
    if(!/^[0-9a-f]{64}$/.test(sha256))throw new Error(t('update.hashMissing'))
    if (!official && info.base && info.base !== base) throw new Error(t('update.checkAgain'))
    const target = official ? null : new URL(info.apkUrl || 'dsh-remote.apk', base + '/')
    if (target && (target.origin !== new URL(base).origin || target.username || target.password)) throw new Error(t('update.checkAgain'))
    if (force) target.searchParams.set('dshPatch', Date.now().toString(36) + '-' + sha256.slice(0, 16))
    const url = target?.href
    updateDownloadProgress({ phase: official ? 'official' : 'downloading' })
    const native = window.NativeUpdate
    if (CAP?.isNativePlatform?.() && native?.downloadVerifiedAndInstall && native.getDownloadStatus) {
      const started = official ? native.downloadOfficialRelease(info.version, sha256) : native.downloadVerifiedAndInstall(url, sha256)
      if (!started) throw new Error(t('update.busy'))
      let usingOfficial = official
      nativePending=true
      const poll = () => {
        try {
          const value = JSON.parse(native.getDownloadStatus())
          if (value.phase === 'error' && value.code === 'unavailable' && !force && !usingOfficial
              && connection.valid() && plan.valid() && (!route || route.valid()) && /^\d+\.\d+\.\d+$/.test(info.version) && native.downloadOfficialRelease) {
            // The host and GitHub may serve different builds with the same version.
            if (native.downloadOfficialRelease(info.version, sha256)) {
              usingOfficial = true
              updateDownloadProgress({ phase: 'official' })
              return
            }
          }
          if (usingOfficial && value.phase === 'downloading') value.phase = 'official'
          updateDownloadProgress({ ...value, patch: force })
          if (['complete', 'installer', 'error'].includes(value.phase)) finishUpdateDownload()
        } catch (error) { updateDownloadProgress({ phase: 'error', error: error.message }); finishUpdateDownload() }
      }
      updateDownloadTimer = setInterval(poll, 500)
      poll()
      return
    }
    if (official) throw new Error(t('update.officialUnavailable'))
    const result = await verifyUpdateApk(info, url)
    if(!connection.valid() || !plan.valid() || (route && !route.valid()))return
    if (!result.ok) throw new Error(result.corrupted ? t(force===true?'update.patchMismatch':'update.corrupted') : result.status ? t('update.serverFileMissing') : result.msg || t('fs.networkError'))
    {
      // 无校验的原生安装入口已移除: 新旧壳统一走下方"下载并本地校验"路径。
      const objectUrl = URL.createObjectURL(result.blob)
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = 'dsh-remote.apk'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000)
      updateDownloadProgress({ phase: 'complete', received: result.blob.size, total: result.blob.size })
    }
  } catch (error) { if(connection.valid())updateDownloadProgress({ phase: 'error', error: error.message }) }
  finally { if(!nativePending)finishUpdateDownload() }
}


/* ---------------- 通知 ---------------- */
const CAP = window.Capacitor || globalThis.DshTablet?.platform || null
const pairedGuard = CAP?.isNativePlatform?.() ? window.DshNetwork?.guardPairedRequests?.((origin, token) => {
  const matches = state.servers.filter(s => {
    if (!s.pairing || serverToken(s) !== token) return false
    try { return new URL(s.url).origin === origin } catch { return false }
  })
  return matches.find(s=>s.group===state.activeGroup) || matches[0]
}) : null
// A read applies only to results already posted when this fresh tail request began.
// Cache restoration, pagination, background refresh and failed renders never acknowledge a result.
function queueNotificationRead(connection, id, history, incoming, before) {
  if (!Number.isSafeInteger(before) || !window.NativeBackground?.readSessionNotifications) return
  let messageSeq = 0, latest = 0, result = false
  for (const { event } of incoming) {
    if (!Number.isSafeInteger(event?.seq) || event.seq <= 0) continue
    latest = Math.max(latest, event.seq)
    if (event.type === 'assistant/message') messageSeq = Math.max(messageSeq, event.seq)
    if (['turn/end', 'goal/completed', 'agent/error'].includes(event.type) ||
        (event.type === 'agent/status' && event.data?.running === false)) result = true
  }
  if (messageSeq && (state.byId.get(id)?.running === false || state.runtimeErrors?.has(id))) result = true
  if (!messageSeq && !result) return
  history.notificationRead = { connection, id, before, messageSeq, resultSeq: result ? latest : 0 }
  checkNotificationRead(getConversationView())
}

function checkNotificationRead(view) {
  const history = state.history, read = history.notificationRead
  if (!read || read.scheduled || document.hidden || !view.atBottom || view.paused) return
  read.scheduled = true
  requestAnimationFrame(() => {
    read.scheduled = false
    if (state.history !== history || history.notificationRead !== read || state.current !== read.id || !read.connection.valid()) return
    if (document.hidden || history.cached || history.loading || history.renderError || history.tailEvicted ||
        view.paused || view.renderErrors || view.hasPending || !view.atBottom || view.end < view.entries.length ||
        !view.box.clientHeight || !view.nodes.size || groupDrawerOpen() ||
        document.querySelector('dialog[open],.modal:not(.hidden)')) return
    delete history.notificationRead
    try {
      window.NativeBackground.readSessionNotifications(bgBase(), state.token, read.id, read.before, read.resultSeq, read.messageSeq)
    } catch {}
  })
}

const pendingNotificationSeen = new Set()
function notifyPendingRequest(full, title, body) {
  if (globalThis.DshTablet?.embedded) return
  const bridge = window.NativeBackground
  if (bridge?.handlePendingEvent) {
    bridge.handlePendingEvent(bgBase(), state.token || '', JSON.stringify(full), LS.get('notify', '0') === '1')
    return
  }
  const key = connectionGeneration + ':' + (full.payload?.approvalId || full.rpcId)
  if (LS.get('notify', '0') !== '1' || pendingNotificationSeen.has(key)) return
  if (pendingNotificationSeen.size >= 512) pendingNotificationSeen.delete(pendingNotificationSeen.values().next().value)
  pendingNotificationSeen.add(key)
  notify(title, body)
}
function clearPendingNotification(payload) {
  // A decision in the secondary tablet pane also resolves the primary notification.
  try { window.NativeBackground?.handlePendingEvent?.(bgBase(), state.token || '', JSON.stringify({ payload }), false) } catch {}
}

// Resuming Android can replace the first history read with a recovery read.
// Keep just the location on this history, without storing the bridge payload.
function resumeNotificationFocus(history) {
  const pending = history.notificationFocus
  if (!pending) return
  if (history !== state.history || pending.sessionId !== state.current ||
      !pending.valid() || Date.now() > pending.until) {
    delete history.notificationFocus
    return
  }
  if (!history.loaded && !history.visible.length) return
  if (!history.loaded && !history.visible.some(row => row.seq === pending.eventSeq)) return
  delete history.notificationFocus
  focusTaskEvent(pending)
}

// A notification targets an exact event of the already selected host/session.
// Delivery events may follow turn/end. Never guess the most recent turn.
function focusTaskEvent({ sessionId, focus, eventSeq }) {
  if (sessionId !== state.current || !Number.isSafeInteger(eventSeq) || eventSeq <= 0) return
  const entries = state.history.visible
  const index = entries.findIndex(entry => entry.seq === eventSeq)
  const source = entries[index]?.event
  const accepted = {
    delivery: ['deliverables/presented'],
    checks: ['tool/result', 'turn/end'],
    failure: ['agent/error', 'tool/result', 'turn/end'],
  }
  if (!Object.hasOwn(accepted, focus) || !accepted[focus].includes(source?.type)) return
  const turn = source.data?.turn
  let end = source.type === 'turn/end' ? entries[index] : null
  if (!end && Number.isSafeInteger(turn)) {
    end = entries.find(row => row.event?.type === 'turn/end' && row.event.data?.turn === turn)
  } else if (!end && source.type !== 'deliverables/presented') {
    for (let i = index + 1; i < entries.length; i++) {
      if (entries[i].event?.type === 'turn/start') break
      if (entries[i].event?.type === 'turn/end') { end = entries[i]; break }
    }
  }
  if (!end || !Number.isSafeInteger(end.seq)) return
  const view = getConversationView()
  const grouped = view.entries.find(row => row.view?.failureGroup?.items.some(item => item.seq === end.seq))
  const row = view.reveal(grouped?.seq ?? end.seq)
  if (!row) return
  let target
  if (focus === 'failure' && source.type !== 'tool/result') {
    if (grouped) {
      const disclosure = row.querySelector('details')
      if (disclosure) { disclosure.open = true; window.DshActivity?.hydrate?.(disclosure) }
      const errors = grouped.view.failureGroup.items.filter(item => window.DshActivity?.failure?.(item.event))
      target = row.querySelectorAll('.chat-runtime-error')[errors.findIndex(item => item.seq === end.seq)]
    } else target = row.querySelector('.chat-runtime-error')
  } else {
    const review = row.querySelector(`.turn-review[data-review-seq="${end.seq}"]`)
    if (!review) return
    const panel = focus === 'delivery' ? 'delivery' : 'checks'
    const item = review.querySelector(`[data-check-seq="${eventSeq}"]`)
    const button = review.querySelector(`[data-review-tab="${panel}"]`)
    if (button && (!item || item.closest('[data-review-panel]')) && button.getAttribute('aria-expanded') !== 'true') button.click()
    const previous = item?.closest('.review-previous')
    if (previous) previous.open = true
    target = item || button
  }
  target?.scrollIntoView({ block: 'center' })
}

let pendingNavigationBusy = false, pendingNavigationReady = false
// An intent's base is only an input to the original notification identity.
// Never dial it directly or infer a host from a display name or session ID.
async function selectNotificationHost(target, matches, current) {
  if (typeof target.base !== 'string' || !target.base) return 'removed'
  selectFastestServer.request = (selectFastestServer.request || 0) + 1
  state.selectingServer = false
  const original = state.servers.find(s => s.url === target.base && matches(s.url, serverToken(s)))
  const id = target.pairingId || original?.pairing?.id
  const selected = () => {
    const connection = captureConnection(), session = state.current
    return () => connection.valid() && session === state.current
  }
  if (id) {
    if (!/^[a-f0-9]{32}$/.test(id) || original && original.pairing?.id !== id) return 'removed'
    const host = personalComputers().find(h => h.id === id)
    if (!host) return 'removed'
    const entries = backgroundHostRoutes(host).filter(s => matches(target.base, serverToken(s)))
    if (!entries.length) return 'removed'
    const live = typeof liveHostRoute === 'function' && liveHostRoute(host)
    if (host.active && entries.includes(live) && live.url === state.server && serverToken(live) === state.token) return selected()
    let failure = 'offline'
    const unchanged = () => {
      if (!current()) return false
      const allowed = new Set(backgroundHostRoutes(host))
      return entries.every(s => allowed.has(s))
    }
    const ok = await selectPersonalHost({ ...host, entries }, unchanged, undefined, () => { failure = 'denied' })
    if (!ok) return failure
    return personalComputers().some(h => h.active && h.key === host.key && h.entries.some(s =>
      entries.includes(s) && s.url === state.server && serverToken(s) === state.token)) ? selected() : 'removed'
  }
  // A legacy manual address has no paired-host proof and may not borrow
  // alternative addresses, even if they belong to the same display group.
  if (!original || !backgroundRouteTrusted(original)) return 'removed'
  if (original.url === state.server && serverToken(original) === state.token) return selected()
  const token = serverToken(original), probe = { verifyHost: true }
  const ms = await pingServer(original.url, token, undefined, probe)
  if (!current() || !state.servers.includes(original) || !backgroundRouteTrusted(original) || original.url !== target.base ||
      original.pairing || token !== serverToken(original)) return 'removed'
  if (!Number.isFinite(ms) || probe.unavailable) return probe.denied ? 'denied' : 'offline'
  resetFsForServer()
  state.activeGroup = original.group
  state.groupActive[original.group] = original.id
  state.server = original.url; state.token = token
  LS.set('token', token)
  saveServers(); syncBgConfig(); renderServers(); openStreams()
  return selected()
}
function notificationRouteError(reason) {
  const english = window.I18N?.lang === 'en'
  if (reason === 'denied') return english ? 'Verify this computer’s pairing or access permissions.' : '请核对通知所属电脑的配对和访问权限。'
  if (reason === 'offline') return english ? 'Could not reach the computer for this notification. Check its connections in Devices.' : '暂时连不上通知所属电脑，请在「设备」中检查连接方式。'
  return t('notify.hostUnavailable')
}
async function openPendingNavigation() {
  const bridge = window.NativeBackground
  if (!pendingNavigationReady || pendingNavigationBusy || !bridge?.getPendingNavigation ||
      globalThis.DshTablet?.embedded || globalThis.document?.hidden) return
  const raw = bridge.getPendingNavigation()
  if (!raw) return
  pendingNavigationBusy = true
  try {
    const target = JSON.parse(raw)
    const matches = (base, token) => bridge.matchesPendingNavigation(base, token, target.identity)
    if (target.base || target.pairingId) {
      const before = captureConnection(), previous = state.current
      const current = () => before.valid() && state.current === previous && bridge.getPendingNavigation() === raw
      const result = await selectNotificationHost(target, matches, current)
      if (bridge.getPendingNavigation() !== raw) return
      if (typeof result !== 'function' || !result()) {
        if (typeof result === 'string' && current()) toast(notificationRouteError(result), 'err')
        bridge.acknowledgePendingNavigation(raw)
        return
      }
    } else if (!matches(bgBase(), state.token || '')) {
      // Compatibility with older bridges forwarding an opaque identity only.
      const server = state.servers.find(s => matches(s.url, serverToken(s)))
      if (!server) { toast(t('notify.hostUnavailable'), 'err'); bridge.acknowledgePendingNavigation(raw); return }
      state.activeGroup = server.group
      state.groupActive[server.group] = server.id
      state.server = server.url; state.token = serverToken(server)
      LS.set('token', state.token)
      saveServers(); syncBgConfig(); renderServers(); openStreams()
    }
    bridge.acknowledgePendingNavigation(raw)
    const connection = captureConnection(), previous = state.current
    if (target.kind === 'inbox' && target.hostOnly && target.base) {
      showView('view-files')
      void window.DshFileInbox?.open()
      return
    }
    const listed = target.base ? await reloadHostSessions() : await refreshSessions()
    if (!connection.valid() || state.current !== previous || bridge.getPendingNavigation()) return
    if (target.base && !listed) { toast(notificationRouteError('offline'), 'err'); return }
    if (target.hostOnly === true) { showView('view-home'); return }
    if (state.byId.has(target.sessionId)) {
      await openSession(target.sessionId)
      // A host switch or another session opened while awaiting must not surface
      // a request or feedback from the notification's stale context.
      if (!connection.valid() || state.current !== target.sessionId || bridge.getPendingNavigation()) return
      // An ordinary startup notice must not cover a tapped notification.
      // Retain unread status. The flag belongs to this open history only.
      if (state.history) state.history.fromNotification = true
      state.featureNotice?.close()
      if (state.announcement && !state.announcementSubmitting && !state.announcementItems.some(item => item.force)) {
        closeAnnouncement(false)
      }
      const request = typeof target.request === 'string' ? target.request : ''
      const separator = request.indexOf(':')
      const kind = separator > 0 ? request.slice(0, separator) : ''
      const requestId = separator > 0 ? request.slice(separator + 1) : ''
      if (!request) {
        // Old or incomplete task notices must not open an unrelated question.
        if (target.requestOverflow === true) return
        if (target.task === true) {
          if (target.focus && Number.isSafeInteger(target.eventSeq) && state.history) {
            state.history.notificationFocus = {
              sessionId: target.sessionId, focus: target.focus, eventSeq: target.eventSeq,
              valid: connection.valid, until: Date.now() + 30000,
            }
            resumeNotificationFocus(state.history)
          }
          return
        }
        // Only older untyped, single-host reminders used a session as a hint
        // to open a question. A message summary has no pending request.
        if (target.kind === 'messages' || target.pairingId) return
        const question = state.questions.find(q => q.sessionId === target.sessionId)
        if (question) openQuestionModal(question)
      } else if (kind === 'question' && requestId) {
        // Exact request identity: a stale notification must never open a newer
        // question in the same session.
        const question = state.questions.find(q => q.sessionId === target.sessionId && q.rpcId === requestId)
        if (question) openQuestionModal(question)
        else toast(t('notify.requestNotFound'))
      } else if (kind === 'approval' && requestId) {
        // Approvals expose their action card in the session; never substitute a
        // question when the approval request is already gone.
        if (!state.approvals.some(a => a.sessionId === target.sessionId && a.approvalId === requestId)) toast(t('notify.requestNotFound'))
        else window.DshSessionDeck?.focusApproval?.(requestId)
      }
    } else {
      showView('view-activity')
      toast(t('notify.sessionMissing'), 'err')
    }
  } catch {
    if (bridge.getPendingNavigation() === raw) {
      bridge.acknowledgePendingNavigation(raw)
      toast(t('notify.hostUnavailable'), 'err')
    }
  }
  finally {
    pendingNavigationBusy = false
    const next = bridge.getPendingNavigation()
    if (next && next !== raw) void openPendingNavigation()
  }
}
window.addEventListener('dsh-pending-navigation', () => void openPendingNavigation())
async function ensureNotify() {
  // App 内走原生通知插件(WebView 的 Web Notification 在 MIUI 拿不到权限)
  if (CAP?.isNativePlatform?.()) {
    try {
      const L = CAP.Plugins?.LocalNotifications
      if (!L?.requestPermissions) return false
      const p = await L.requestPermissions()
      return p?.display === 'granted'
    } catch (e) {
      toast(t('notify.permissionFailed', { msg: e?.message || '' }), 'err')
      return false
    }
  }
  if (!('Notification' in window)) return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  return await Notification.requestPermission() === 'granted'
}
function notify(title, body) {
  if (LS.get('notify', '0') !== '1') return
  if (CAP?.isNativePlatform?.()) {
    try {
      CAP.Plugins.LocalNotifications.schedule({
        notifications: [{
          id: (Date.now() % 100000) + 1,
          title: 'DSH Remote · ' + title,
          body,
          schedule: { at: new Date(Date.now() + 800) }
        }]
      })
    } catch {}
    return
  }
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('DSH Remote · ' + title, { body })
    }
  } catch {}
}

function syncFloatingAppearance() {
  if (!window.NativeBackground?.setFloatingAppearance || globalThis.DshTablet?.embedded) return
  const root = document.documentElement
  const palette = root.dataset.theme === 'fish' ? 'fish' : getComputedStyle(root).colorScheme === 'dark' ? 'dark' : 'light'
  window.NativeBackground.setFloatingAppearance(palette, I18N.lang === 'en')
}

function syncFloatingShortcut() {
  const bridge = window.NativeBackground
  const input = $('opt-floating')
  if (!input || !bridge?.floatingShortcutEnabled || !bridge?.setFloatingShortcut || globalThis.DshTablet?.embedded) return
  try {
    input.checked = bridge.floatingShortcutEnabled() === true
    $('floating-shortcut').classList.remove('hidden')
    $('floating-help')?.classList.remove('hidden')
  } catch { $('floating-shortcut').classList.add('hidden') }
}

function openFloatingShortcut() {
  if (globalThis.DshTablet?.embedded || !pendingNavigationReady || document.hidden) return
  const action = window.NativeBackground?.takeFloatingShortcut?.()
  if (action !== 'pending' && action !== 'new') return
  if (!state.token) {
    showView('view-settings')
    showSettingsPage('servers')
    return
  }
  if (groupDrawerOpen()) closeGroupDrawer({ restoreFocus: false })
  if (action === 'pending') {
    if (window.DshWorkflow?.isMounted()) void window.DshWorkflow.showOperations()
    else showView('view-activity')
  } else {
    window.DshWorkflow?.close()
    void newSession()
  }
}

function bindFloatingShortcut() {
  if (globalThis.DshTablet?.embedded) return
  syncFloatingAppearance()
  window.addEventListener('dsh-theme-change', syncFloatingAppearance)
  syncFloatingShortcut()
  $('opt-floating').addEventListener('change', event => {
    const requested = event.target.checked
    syncFloatingShortcut()
    window.NativeBackground?.setFloatingShortcut?.(requested)
  })
  window.addEventListener('dsh-floating-changed', syncFloatingShortcut)
  window.addEventListener('dshremote:resume', () => { syncFloatingShortcut(); openFloatingShortcut() })
  document.addEventListener('visibilitychange', openFloatingShortcut)
}

function offerNotificationCheck() {
  const panel = $('notify-pair-check')
  if (panel && window.NativeBackground?.testNotification) panel.hidden = false
}

function notificationFeedback(message, awaiting = false) {
  $('notify-check-message').textContent = message
  $('notify-check-seen').hidden = !awaiting
  $('notify-check-feedback').classList.toggle('hidden', !message)
}

async function sendTestNotification() {
  if (window.NativeBackground?.testNotification) {
    const button = $('btn-test-notify')
    if (button.disabled) return
    const english = I18N.lang === 'en'
    const kind = $('test-notify-kind').value
    button.disabled = true
    notificationFeedback('')
    try {
      if (!await ensureNotify()) return notificationFeedback(t('settings.notifyDenied'))
      if (kind !== $('test-notify-kind').value) return
      const sent = window.NativeBackground.testNotification(kind)
      notificationFeedback(sent ? (english
        ? 'Submitted to Android. Check the notification shade. This only tests the local channel.'
        : '已提交给 Android，请查看通知栏。本次仅测试本机通知渠道。')
        : (english ? 'Submission failed. Check system permissions and the selected channel.' : '提交失败，请检查系统通知权限和所选渠道。'), !!sent)
    } catch {
      notificationFeedback(english ? 'Test failed. Try again.' : '测试失败，请重试。')
    } finally {
      button.disabled = false
      applyBgConfigFromNative()
    }
    return
  }
  if (!CAP?.isNativePlatform?.()) {
    toast(t('settings.testNotifyUnavailable'), 'err')
    return
  }
  const L = CAP.Plugins?.LocalNotifications
  if (!L?.schedule) {
    toast(t('settings.testNotifyUnavailable'), 'err')
    return
  }
  const ok = await ensureNotify()
  if (!ok) { toast(t('settings.notifyDenied'), 'err'); return }
  try {
    await L.schedule({
      notifications: [{
        id: 8899,
        title: 'DSH Remote',
        body: '测试通知 · Test',
        schedule: { at: new Date(Date.now() + 3000) }
      }]
    })
    toast(t('settings.testNotifySent'), 'ok')
  } catch (e) {
    toast(t('settings.testNotifyFailed', { msg: e?.message || '' }), 'err')
  }
}

/* ---------------- 后台轮询（Android 前台服务） ---------------- */
function bgBridge() { return window.NativeBackground }
function bgBase() { return (state.server || location.origin || '').replace(/\/+$/, '') }
function notificationStatus(cfg, english, lastTest, approvalsOn) {
  const label = (zh, en) => english ? en : zh
  if (!cfg) return label('网页仅在页面运行时尝试提醒。关闭页面后无法接收后台通知。', 'Web reminders require this page to be running. Closing it stops reminders.')
  const flag = value => value === true ? label('开启', 'on') : value === false ? label('关闭', 'off') : label('未知', 'unknown')
  const stamp = value => {
    const time = new Date(Number(value))
    return time.getTime() > 0 ? time.toLocaleString(english ? 'en-US' : 'zh-CN') : label('暂无记录', 'none yet')
  }
  const receiver = cfg.loginExpired ? label('登录失效', 'login expired') : !cfg.enabled ? label('未开启', 'off')
    : cfg.serviceRunning === true ? label('运行中', 'running') : cfg.serviceRunning === false ? label('未运行', 'stopped') : label('未知', 'unknown')
  return [
    label('系统通知 ', 'System ') + flag(cfg.notificationsEnabled),
    label('审批渠道 ', 'Approvals ') + flag(cfg.attentionChannelEnabled) + ' · ' + label('结果渠道 ', 'Results ') + flag(cfg.taskChannelEnabled),
    typeof cfg.peakChannelEnabled === 'boolean' ? label('峰谷渠道 ', 'Peak alerts ') + flag(cfg.peakChannelEnabled) : '',
    label('后台接收 ', 'Background ') + receiver,
    cfg.enabled && Number.isInteger(cfg.hostCount) && cfg.hostCount > 0
      ? label('接收范围 ', 'Monitored computers ') + cfg.hostCount + label(' 台电脑', '') +
        (cfg.expiredHostCount > 0 ? label(' · 需重新验证 ', ' · Reconnect ') + cfg.expiredHostCount + label(' 台', '') : '') : '',
    label('上次成功轮询 ', 'Last successful poll ') + stamp(cfg.lastSuccessAt),
    label('上次确认收到本机测试通知 ', 'Last local test confirmed ') + stamp(lastTest),
    approvalsOn === false ? label('审批提醒已关闭，测试通知不受此开关影响。', 'Approval reminders are off. Local tests bypass this switch.') : '',
    cfg.notifyTaskDone === false ? label('任务结束通知已关闭。', 'Task reminders are off.') : '',
    cfg.powerSave ? label('系统省电模式已开启，提醒可能延迟。', 'Battery saver may delay reminders.') : '',
  ].filter(Boolean).join('\n')
}
function applyBgConfigFromNative(preferencesOnly = false) {
  const b = bgBridge()
  $('inbox-notify-row')?.classList?.toggle('hidden', !b?.subscribeInbox)
  const check = $('notify-check-status')
  const permission = $('notify-permission')
  if (!b?.getBackgroundConfig) {
    if (check) check.textContent = notificationStatus(null, I18N.lang === 'en')
    return
  }
  try {
    const quick = preferencesOnly && typeof b.getBackgroundPreferences === 'function'
    const cfg = JSON.parse((quick ? b.getBackgroundPreferences() : b.getBackgroundConfig()) || '{}')
    if (!quick && permission) permission.textContent = cfg.notificationsEnabled === true ? t('settings.notifyAllowed')
      : cfg.notificationsEnabled === false ? t('settings.notifyBlocked') : ''
    if (!quick && check) {
      const lastTest = typeof LS !== 'undefined' && LS.get('notificationTestSeenAt', '')
      check.textContent = notificationStatus(cfg, I18N.lang === 'en', lastTest, $('opt-notify')?.checked)
    }
    $('opt-bg-poll').checked = !!cfg.enabled
    const v = String(cfg.intervalMin ?? 1)
    const opts = Array.from($('bg-interval')?.options || [])
    if (opts.some(o => o.value === v)) $('bg-interval').value = v

    if ($('opt-inbox-notify')) $('opt-inbox-notify').checked = cfg.notifyInbox === true
    if ($('opt-task-done')) $('opt-task-done').checked = cfg.notifyTaskDone !== false
    const status = $('bg-auth-status')
    if (status) {
      status.removeAttribute('data-i18n')
      status.textContent = cfg.loginExpired ? t('settings.bgAuthFailed') : cfg.enabled && cfg.serviceRunning === false
        ? (I18N.lang === 'en' ? 'Receiver stopped. Toggle to retry. ' : '后台接收未运行，重新开关后重试。') + (cfg.serviceState || '') : ''
      status.classList.toggle('hidden', !status.textContent)
    }
  } catch {
    if (check) check.textContent = I18N.lang === 'en' ? 'Status unavailable' : '暂时无法读取通知状态'
  }
}
// A group is a UI preference, not evidence that two addresses share a host.
// Native code verifies each candidate's pairing proof before sending its bearer.
function backgroundHostRoutes(host) {
  if (host.paused) return []
  const choices = DshDeviceHub.routeChoices(state,host)
  const live = typeof liveHostRoute === 'function' && liveHostRoute(host)
  const active = choices.find(s => s.url === state.server && s.token === state.token)
  const token = choices[0]?.token
  const routes = new Map()
  if (!token || !/^[a-f0-9]{32}$/.test(host.id)) return []
  for (const s of choices) {
    if (s.pairing?.id !== host.id || s.token !== token || routes.has(s.url) || !backgroundRouteTrusted(s)) continue
    routes.set(s.url, s)
  }
  const all = [...routes.values()].sort((a,b)=>Number(!!a.pairing.historical)-Number(!!b.pairing.historical))
  const first = [live, active, all.find(s => s.pairing.source !== 'relay')].find(s => s && all.includes(s))
  // Keep a verified path warm. Try a saved relay before walking stale adapters.
  const relay = all.find(s => s.pairing.source === 'relay')
  return [...new Set([first, relay, ...all].filter(Boolean))]
}
function backgroundRouteTrusted(s) {
  let u
  try { u = new URL(s.url) } catch { return false }
  if (u.origin !== s.url || !['http:', 'https:'].includes(u.protocol)) return false
  const relay = s.pairing?.source === 'relay'
  if (relay) {
    if (s.treeEncrypted && (!s.cacheRelayPin || s.allowPlainRelay || s.cacheRelayOrigin !== s.url)) return false
    if (u.protocol !== 'https:' || s.cacheRelayOrigin && s.cacheRelayOrigin !== s.url ||
        s.cacheRelayPin && !/^[a-f0-9]{64}$/.test(s.cacheRelayPin)) return false
  } else if (s.pairing?.excluded?.includes(u.hostname)) return false
  // Never downgrade a paired or pinned address via a duplicate manual entry.
  return !state.servers.some(other => {
    if (other.url !== s.url || other.token !== s.token) return false
    if (other.pairing?.id !== s.pairing?.id || (other.pairing?.source === 'relay') !== relay) return true
    return relay && (other.cacheRelayPin !== s.cacheRelayPin || !!other.allowPlainRelay !== !!s.allowPlainRelay)
  })
}
function backgroundPin(s) {
  return s?.pairing?.source === 'relay' && !s.allowPlainRelay ? s.cacheRelayPin || '' : ''
}
function backgroundHosts() {
  const hosts = []
  for (const host of personalComputers()) {
    const entries = backgroundHostRoutes(host)
    if (!entries.length) continue
    const routes = entries.map(s => {
      const relay = s.pairing.source === 'relay'
      return { base:s.url, pairingPin:relay ? s.cacheRelayPin || '' : '',
        ...(relay && s.allowPlainRelay === true ? {allowPlainRelay:true} : {}) }
    })
    const item = { pairingId: host.id, name: host.name, token: entries[0].token, routes }
    if (host.active) hosts.unshift(item)
    else hosts.push(item)
  }
  return hosts
}
let backgroundRoutesQueued = false, clearingBackgroundRoutes = false
function syncSavedBackgroundRoutes() {
  if (backgroundRoutesQueued || clearingBackgroundRoutes || globalThis.DshTablet?.embedded || !bgBridge()?.saveBackgroundConfig) return
  backgroundRoutesQueued = true
  queueMicrotask(() => {
    if (backgroundRoutesQueued) saveBgConfig(!!$('opt-bg-poll')?.checked)
  })
}
function saveBgConfig(enabled) {
  backgroundRoutesQueued = false
  const b = bgBridge()
  if (!b?.saveBackgroundConfig || clearingBackgroundRoutes || globalThis.DshTablet?.embedded) return false
  let base = bgBase(), token = state.token || ''
  const intervalMin = parseFloat($('bg-interval')?.value || '0.5') || 0.5
  const notifyTaskDone = $('opt-task-done')?.checked !== false
  const route = state.servers?.find(s => s.url === base && s.token === token && s.group === state.activeGroup)
    || state.servers?.find(s => s.url === base && s.token === token)
  let pairingId = route?.pairing?.id || '', pairingPin = backgroundPin(route)
  const hosts = typeof personalComputers === 'function' ? backgroundHosts() : null
  // Keep the legacy top-level fields for older services and a manually entered
  // current host. Never revive a removed route as an unpaired background host.
  if (hosts && (!token || !route || !backgroundRouteTrusted(route) || pairingId && !hosts.some(h => h.pairingId === pairingId &&
      h.token === token && h.routes.some(r => r.base === base)))) {
    const fallback = hosts[0]
    base = fallback?.routes[0].base || ''
    token = fallback?.token || ''
    pairingId = fallback?.pairingId || ''
    pairingPin = fallback?.routes[0].allowPlainRelay ? '' : fallback?.routes[0].pairingPin || ''
  }
  enabled = !!(enabled && base && token)
  const name = hosts?.find(h => h.pairingId === pairingId && h.token === token)?.name ||
    (!pairingId && route?.url === base && route?.token === token ? route.note || '' : '')
  const saved = b.saveBackgroundConfig(JSON.stringify({ enabled, intervalMin, base, pairingId, pairingPin, token, name,
    clientId: CLIENT_ID || '', notifyTaskDone, notifyInbox: !!$('opt-inbox-notify')?.checked, hosts: hosts || [] })) !== false
  if (enabled) $('bg-auth-status')?.classList.add('hidden')
  return saved
}
function syncBgConfig() {
  if (globalThis.DshTablet?.embedded) return
  if (bgBridge()?.saveBackgroundConfig) saveBgConfig(!!$('opt-bg-poll')?.checked)
  void syncPeakReminders()
}

/* ---------------- 预设提示词 ---------------- */
const PRESETS_KEY = 'dshPromptPresets'
const PRESET_NAME_MAX = 20
const PRESET_TEXT_MAX = 2000
const PRESET_LIMIT = 20
function readPresets() {
  try {
    const v = JSON.parse(LS.get(PRESETS_KEY, '[]') || '[]')
    return Array.isArray(v) ? v.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.text === 'string') : []
  } catch { return [] }
}
function writePresets(list) {
  LS.set(PRESETS_KEY, JSON.stringify(list))
  renderPresets()
  renderPresetMenu()
}
function renderPresets() {
  const box = $('preset-list')
  if (!box) return
  const list = readPresets()
  if ($('phone-preset-count')) $('phone-preset-count').textContent = String(list.length) + (I18N.lang === 'zh' ? ' 条' : '')
  if (!list.length) {
    box.innerHTML = `<div class="server-empty">${esc(t('presets.empty'))}</div>`
    return
  }
  box.innerHTML = list.map(p => `<div class="server-row">
    <div class="server-main"><div class="server-note">${esc(p.name)}</div><div class="server-url">${esc((p.text || '').slice(0, 60))}</div></div>
    <button class="mini-btn" data-preset-edit="${esc(p.id)}">${t('presets.edit')}</button>
    <button class="mini-btn" data-preset-del="${esc(p.id)}">${t('presets.delete')}</button>
  </div>`).join('')
  box.querySelectorAll('[data-preset-edit]').forEach(b => b.addEventListener('click', () => editPreset(b.dataset.presetEdit)))
  box.querySelectorAll('[data-preset-del]').forEach(b => b.addEventListener('click', () => deletePreset(b.dataset.presetDel)))
}
function renderPresetMenu() {
  const group = $('preset-menu-group')
  const listBox = $('preset-menu-list')
  if (!group || !listBox) return
  const list = readPresets()
  group.classList.toggle('hidden', !list.length)
  listBox.innerHTML = list.map(p => `<button class="menu-chip" data-preset="${esc(p.id)}">${esc(p.name)}</button>`).join('')
}
function promptPreset(id) {
  const list = readPresets()
  const existing = id ? list.find(p => p.id === id) : null
  const name = prompt(t('presets.namePrompt'), existing?.name || '')
  if (name == null) return
  const text = prompt(t('presets.textPrompt'), existing?.text || '')
  if (text == null) return
  const n = (name || '').trim()
  if (!n) return toast(t('presets.nameEmpty'), 'err')
  if (n.length > PRESET_NAME_MAX) return toast(t('presets.nameTooLong'), 'err')
  if (text.length > PRESET_TEXT_MAX) return toast(t('presets.textTooLong'), 'err')
  if (existing) {
    existing.name = n
    existing.text = text
  } else {
    if (list.length >= PRESET_LIMIT) return toast(t('presets.limit'), 'err')
    list.push({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: n, text })
  }
  writePresets(list)
  toast(existing ? t('presets.saved') : t('presets.added'), 'ok')
}
function addPreset() { promptPreset(null) }
function editPreset(id) { promptPreset(id) }
function deletePreset(id) {
  const list = readPresets()
  const p = list.find(x => x.id === id)
  if (!p) return
  if (!confirm(t('presets.confirmDelete', { name: p.name }))) return
  writePresets(list.filter(x => x.id !== id))
  toast(t('presets.deleted'), 'ok')
}

/* ---------------- 插件规则驱动的 Android 峰谷通知 ---------------- */
const LEGACY_PEAK_NOTIFICATION_IDS = [8801, 8802, 8803, 8804]

async function cancelLegacyPeakNotifications() {
  if (!CAP?.isNativePlatform?.()) return false
  const notifications = CAP.Plugins?.LocalNotifications
  if (!notifications?.cancel) return true
  try {
    await notifications.cancel({ notifications: LEGACY_PEAK_NOTIFICATION_IDS.map(id => ({ id })) })
    return true
  } catch (error) {
    console.warn('Failed to cancel legacy peak reminders', error)
    return false
  }
}

async function cancelPeakReminders() {
  if (!CAP?.isNativePlatform?.()) return false
  const legacyCleaned = await cancelLegacyPeakNotifications()
  const b = bgBridge()
  if (b?.savePeakReminderConfig) return b.savePeakReminderConfig(JSON.stringify({ enabled: false })) !== false && legacyCleaned
  if (!b?.stopPeakReminder) return false
  try {
    const stopped = b.stopPeakReminder() !== false
    return stopped && legacyCleaned
  } catch { return false }
}

async function restorePeakReminders() {
  await cancelLegacyPeakNotifications()
  let enabled = LS.get('peakRemind', '')
  if (!enabled) {
    try { enabled = JSON.parse(bgBridge()?.getPeakReminderConfig?.() || '{}').enabled ? '1' : '0' } catch { enabled = '0' }
  }
  $('opt-peak-remind').checked = enabled === '1'
  LS.set('peakRemind', enabled)
  if (enabled === '1') await syncPeakReminders()
}
let peakReminderRead = 0
async function syncPeakReminders() {
  const b = bgBridge()
  if (!CAP?.isNativePlatform?.() || !b?.savePeakReminderConfig) return false
  const enabled = LS.get('peakRemind', '0') === '1', serial = ++peakReminderRead
  const route = state.servers?.find(s => s.url === bgBase() && s.token === state.token && s.group === state.activeGroup)
  const pairingId = route?.pairing?.id || ''
  const relayFingerprint = route?.pairing?.source === 'relay' ? route.cacheRelayPin || '' : ''
  const allowPlainRelay = route?.pairing?.source === 'relay' && route.allowPlainRelay === true
  const pairingPin = allowPlainRelay ? '' : relayFingerprint
  const trusted = !globalThis.DshNetwork?.requiresRelayPairing?.(route) &&
    (!route || typeof backgroundRouteTrusted!=='function' || backgroundRouteTrusted(route))
  const config = { enabled:enabled && !!state.token && trusted, base:bgBase(), pairingId, pairingPin, relayFingerprint, allowPlainRelay,
    token:enabled && trusted ? state.token || '' : '', clientId:CLIENT_ID || '' }
  const status = $('peak-remind-status'), say = value => { if (status) status.textContent = value }
  const started = b.savePeakReminderConfig(JSON.stringify(config)) !== false
  if (!enabled) { say(''); return started }
  if (!started) { say(I18N.lang === 'en' ? 'Background receiver failed to start. Check system restrictions.' : '后台提醒未启动，请检查系统限制后重试。'); return false }
  if (!state.token || !trusted) { say(t('settings.bgNeedToken')); return false }
  say(I18N.lang === 'en' ? 'Reading dsh-cost-meter rules…' : '正在读取 dsh-cost-meter 规则…')
  const connection = captureConnection()
  try {
    const response = await fetch(connection.server + '/remote/api/insights/peak-reminders', { headers: { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': 'app', ...clientIdHeaders() }, signal: AbortSignal.timeout(20000) })
    const data = await response.json()
    if (!connection.valid() || serial !== peakReminderRead || (route && (!state.servers.includes(route) ||
        (route.pairing?.id || '') !== pairingId || (route.pairing?.source === 'relay' ? route.cacheRelayPin || '' : '') !== relayFingerprint ||
        (route.pairing?.source === 'relay' && route.allowPlainRelay === true) !== allowPlainRelay ||
        globalThis.DshNetwork?.requiresRelayPairing?.(route)))) return false
    if (!response.ok || data.ok !== true) throw Error('unavailable')
    if (b.savePeakReminderConfig(JSON.stringify({ ...config, policy: data })) === false) return false
    say(data.available !== true ? (I18N.lang === 'en' ? 'No compatible cost-meter rules on this host.' : '主机未提供兼容的费用插件规则，请检查插件和网关版本。')
      : data.enabled === false ? (I18N.lang === 'en' ? 'Reminders are disabled in dsh-cost-meter.' : '费用插件已关闭峰谷提醒，请在 DSH 峰谷计价设置中开启。')
      : (I18N.lang === 'en' ? 'Rules synced. Android will deliver reminders in the background.' : '规则已同步，由 Android 在后台发送通知。'))
    return data.available === true
  } catch {
    if (connection.valid() && serial === peakReminderRead) say(I18N.lang === 'en' ? 'Rules could not refresh. The receiver will retry; only unexpired cached rules apply.' : '规则暂未刷新，后台会重试；仅使用未过期的已缓存规则。')
    return false
  }
}

/* ---------------- 模型设置 ---------------- */
const MODEL_SETTINGS_FIELDS = ['baseURL', 'api', 'apiKeyEnv', 'displayName', 'models']
const MODEL_REASONING_LIMIT = 12
const MODEL_REASONING_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

function modelValueAt(value, path = []) {
  let current = value
  for (const part of path) {
    if (current === null || typeof current !== 'object') return undefined
    current = current[part]
  }
  return current
}

function cloneModelValue(value) {
  if (value === undefined) return undefined
  try { return structuredClone(value) } catch {}
  try { return JSON.parse(JSON.stringify(value)) } catch { return value }
}

function modelObjectAt(value, path = []) {
  const result = modelValueAt(value, path)
  return result && typeof result === 'object' && !Array.isArray(result) ? cloneModelValue(result) : {}
}

function modelKeyRefFor(provider, namespace, path) {
  const effective = modelObjectAt(namespace?.value, path)
  const user = modelObjectAt(namespace?.user, path)
  const named = typeof user.apiKeyEnv === 'string' && user.apiKeyEnv.trim()
    ? user.apiKeyEnv.trim()
    : typeof effective.apiKeyEnv === 'string' && effective.apiKeyEnv.trim()
      ? effective.apiKeyEnv.trim()
      : ''
  if (named) return named
  if (namespace?.ns === 'llm-deepseek') return 'DEEPSEEK_API_KEY'
  if (namespace?.ns === 'llm-pi-ai') return provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY'
  return ''
}

function modelProfileName(row) {
  const display = String(row.displayName || row.provider || '')
  return display === row.provider ? display : `${display} (${row.provider})`
}

function modelSettingsNamespace(ns) {
  return state.modelSettings.namespaces.find(item => item.ns === ns) || null
}

function modelSettingsRow(provider) {
  return state.modelSettings.providers.find(row => row.provider === provider) || null
}

function modelSettingsPathChanged(before, after, key) {
  return JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key])
}

function modelCatalogRows(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(model => model && typeof model === 'object' && !Array.isArray(model))
    .map(model => cloneModelValue(model))
}

function modelReasoningRows(model) {
  const reasoning = modelObjectAt(model, ['reasoning'])
  const raw = Array.isArray(reasoning.efforts) && reasoning.efforts.length
    ? reasoning.efforts
    : (Array.isArray(model?.reasoningEfforts) ? model.reasoningEfforts : [])
  return raw.map(item => {
    const value = typeof item === 'string' ? { id: item } : modelObjectAt(item)
    return {
      id: typeof value.id === 'string' ? value.id.trim() : '',
      name: typeof value.name === 'string' ? value.name.trim() : '',
      description: typeof value.description === 'string' ? value.description.trim() : ''
    }
  })
}

function withModelReasoning(model, rows, defaultEffort = '') {
  const next = cloneModelValue(model) || {}
  delete next.reasoningEfforts
  const reasoning = modelObjectAt(next, ['reasoning'])
  const efforts = rows.map(row => {
    const value = { id: String(row.id || '').trim() }
    if (String(row.name || '').trim()) value.name = String(row.name).trim()
    if (String(row.description || '').trim()) value.description = String(row.description).trim()
    return value
  })
  if (efforts.length) {
    reasoning.efforts = efforts
    const selected = efforts.some(row => row.id === defaultEffort) ? defaultEffort : ''
    if (selected) reasoning.defaultEffort = selected
    else delete reasoning.defaultEffort
    next.reasoning = reasoning
  } else {
    delete reasoning.efforts
    delete reasoning.defaultEffort
    if (Object.keys(reasoning).length) next.reasoning = reasoning
    else delete next.reasoning
  }
  return next
}

function modelReasoningError(models) {
  for (const model of models) {
    const rows = modelReasoningRows(model)
    if (rows.length > MODEL_REASONING_LIMIT) return t('settings.modelReasoningLimit', { count: MODEL_REASONING_LIMIT })
    const ids = new Set()
    for (const row of rows) {
      if (!row.id) return t('settings.modelReasoningIdRequired')
      if (!MODEL_REASONING_ID_RE.test(row.id)) return t('settings.modelReasoningInvalid')
      if (ids.has(row.id)) return t('settings.modelReasoningDuplicate')
      ids.add(row.id)
    }
    const defaultEffort = modelObjectAt(model, ['reasoning']).defaultEffort
    if (defaultEffort && !ids.has(defaultEffort)) return t('settings.modelReasoningDefaultInvalid')
  }
  return ''
}

async function loadModelSettings(force = false) {
  const connection = captureConnection()
  if (!state.token) {
    state.modelSettings = { ...state.modelSettings, status: 'error', error: t('token.notSetHint') }
    renderModelSettings()
    return
  }
  if (state.modelSettings.status === 'loading') return
  if (!force && state.modelSettings.status === 'ready') return
  state.modelSettings = { ...state.modelSettings, status: 'loading', error: '' }
  renderModelSettings()
  try {
    const [providersValue, settingsValue] = await Promise.all([
      rpc('llm.providers', {}),
      rpc('settings.describe', {})
    ])
    if (!connection.valid()) return
    const namespaces = Array.isArray(settingsValue?.namespaces) ? settingsValue.namespaces : []
    const providers = Array.isArray(providersValue?.providers) ? providersValue.providers : []
    const rows = providers.map(entry => {
      const settingsPath = Array.isArray(entry.settingsPath) ? entry.settingsPath : []
      const namespace = namespaces.find(item => item.ns === entry.settingsNs) || null
      const effective = modelObjectAt(namespace?.value, settingsPath)
      const keyRef = modelKeyRefFor(entry.provider, namespace, settingsPath)
      return {
        ...entry,
        settingsPath,
        keyRef,
        namespace,
        configured: namespace !== null && (settingsPath.length === 0 || modelValueAt(namespace.value, settingsPath) !== undefined),
        effective,
        credential: null
      }
    })
    const refs = [...new Set(rows.map(row => row.keyRef).filter(Boolean))]
    let credentials = {}
    if (refs.length > 0) {
      const value = await rpc('credentials.describe', { refs })
      if (!connection.valid()) return
      credentials = value?.credentials && typeof value.credentials === 'object' ? value.credentials : {}
    }
    state.modelSettings = {
      status: 'ready',
      error: '',
      writable: settingsValue?.writable === true,
      hasDocument: settingsValue?.hasDocument === true,
      providers: rows.map(row => ({ ...row, credential: row.keyRef ? credentials[row.keyRef] || null : null })),
      namespaces,
      credentials
    }
    state.modelEditor = null
  } catch (error) {
    if (!connection.valid()) return
    state.modelSettings = { ...state.modelSettings, status: 'error', error: error?.message || String(error) }
  }
  renderModelSettings()
}

function renderModelSettings() {
  if (typeof renderPhoneModels === 'function') renderPhoneModels()
  const status = $('model-settings-status')
  const list = $('model-settings-list')
  if (!status || !list) return
  const current = state.modelSettings
  if (current.status === 'loading') {
    status.className = 'model-settings-status muted'
    status.textContent = t('settings.modelLoading')
    list.innerHTML = ''
    return
  }
  if (current.status === 'error') {
    status.className = 'model-settings-status error'
    status.textContent = t('settings.modelUnavailable', { msg: current.error || t('err.dshError') })
    list.innerHTML = ''
    return
  }
  if (!current.providers.length) {
    status.className = 'model-settings-status muted'
    status.textContent = t('settings.modelEmpty')
    list.innerHTML = ''
    return
  }
  status.className = 'model-settings-status ' + (current.writable ? 'muted' : 'model-readonly')
  status.textContent = current.writable ? t('settings.modelIntro') : t('settings.modelReadOnly')
  list.innerHTML = current.providers.map(renderModelProviderCard).join('')
}

function renderModelProviderCard(row) {
  const editor = state.modelEditor?.provider === row.provider ? renderModelEditor() : ''
  const credentialConfigured = row.credential?.configured === true
  const dot = row.keyRef ? (credentialConfigured ? 'configured' : '') : 'unknown'
  const stateLabel = row.keyRef
    ? (credentialConfigured ? t('settings.modelConfigured') : t('settings.modelMissing'))
    : t('settings.modelConfigured')
  return `<article class="model-provider-card" data-model-provider-card="${esc(row.provider)}">
    <div class="model-provider-head">
      <div class="model-provider-identity">
        <span class="model-provider-dot ${dot}" title="${esc(stateLabel)}" aria-label="${esc(stateLabel)}"></span>
        <span class="model-provider-name">${esc(row.displayName || row.provider)}</span>
        <code class="model-provider-route">${esc(row.provider)}</code>
      </div>
      <button class="mini-btn" type="button" data-model-action="edit" data-model-provider="${esc(row.provider)}">${esc(t('settings.modelEdit'))}</button>
    </div>
    ${editor}
  </article>`
}

function renderModelReasoningEditor(model, index, readOnly) {
  const rows = modelReasoningRows(model)
  const reasoning = modelObjectAt(model, ['reasoning'])
  const defaultEffort = typeof reasoning.defaultEffort === 'string' ? reasoning.defaultEffort : ''
  const effortRows = rows.length
    ? rows.map((row, effortIndex) => `<div class="model-reasoning-entry">
        <input class="model-input" data-model-field="reasoning-id" data-model-index="${index}" data-reasoning-index="${effortIndex}" value="${esc(row.id)}" placeholder="${esc(t('settings.modelReasoningId'))}" aria-label="${esc(t('settings.modelReasoningId'))} ${effortIndex + 1}" ${readOnly ? 'disabled' : ''}>
        <input class="model-input" data-model-field="reasoning-name" data-model-index="${index}" data-reasoning-index="${effortIndex}" value="${esc(row.name)}" placeholder="${esc(t('settings.modelReasoningName'))}" aria-label="${esc(t('settings.modelReasoningName'))} ${effortIndex + 1}" ${readOnly ? 'disabled' : ''}>
        <input class="model-input" data-model-field="reasoning-description" data-model-index="${index}" data-reasoning-index="${effortIndex}" value="${esc(row.description)}" placeholder="${esc(t('settings.modelReasoningDescription'))}" aria-label="${esc(t('settings.modelReasoningDescription'))} ${effortIndex + 1}" ${readOnly ? 'disabled' : ''}>
        <button class="model-entry-remove" type="button" data-model-action="remove-reasoning" data-model-index="${index}" data-reasoning-index="${effortIndex}" aria-label="${esc(t('settings.modelReasoningRemove'))}" title="${esc(t('settings.modelReasoningRemove'))}" ${readOnly ? 'disabled' : ''}>×</button>
      </div>`).join('')
    : `<div class="model-empty">${esc(t('settings.modelReasoningEmpty'))}</div>`
  const defaultOptions = rows.filter(row => row.id).map(row => `<option value="${esc(row.id)}" ${defaultEffort === row.id ? 'selected' : ''}>${esc(row.name || row.id)}</option>`).join('')
  return `<div class="model-reasoning" data-model-reasoning-editor="${index}">
    <div class="model-reasoning-head">
      <div><div class="model-catalog-title">${esc(t('settings.modelReasoning'))}</div><div class="model-catalog-hint">${esc(t('settings.modelReasoningHint'))}</div></div>
      <div class="model-catalog-actions"><button class="mini-btn" type="button" data-model-action="add-reasoning" data-model-index="${index}" ${readOnly || rows.length >= MODEL_REASONING_LIMIT ? 'disabled' : ''}>${esc(t('settings.modelReasoningAdd'))}</button><button class="mini-btn" type="button" data-model-action="clear-reasoning" data-model-index="${index}" ${readOnly || !rows.length ? 'disabled' : ''}>${esc(t('settings.modelReasoningClear'))}</button></div>
    </div>
    <div class="model-reasoning-list">${effortRows}</div>
    <label class="model-reasoning-default"><span>${esc(t('settings.modelReasoningDefault'))}</span><select class="model-input" data-model-field="reasoning-default" data-model-index="${index}" ${readOnly || !rows.length ? 'disabled' : ''}><option value="" ${defaultEffort ? '' : 'selected'}>${esc(t('settings.modelReasoningProviderDefault'))}</option>${defaultOptions}</select></label>
  </div>`
}

function renderModelEditor() {
  const editor = state.modelEditor
  if (!editor) return ''
  const readOnly = !state.modelSettings.writable || editor.busy
  const keyPlaceholder = editor.keyConfigured && !editor.clearKey
    ? t('settings.modelApiKeyStored')
    : t('settings.modelApiKeyPlaceholder')
  const models = editor.models || []
  const modelList = models.length
    ? models.map((model, index) => `<div class="model-entry-card">
        <div class="model-entry">
          <input class="model-input" data-model-field="model-id" data-model-index="${index}" value="${esc(model.id || '')}" placeholder="${esc(t('settings.modelId'))}" aria-label="${esc(t('settings.modelId'))} ${index + 1}" ${readOnly ? 'disabled' : ''}>
          <input class="model-input model-name-input" data-model-field="model-name" data-model-index="${index}" value="${esc(model.name || '')}" placeholder="${esc(t('settings.modelName'))}" aria-label="${esc(t('settings.modelName'))} ${index + 1}" ${readOnly ? 'disabled' : ''}>
          <button class="model-entry-remove" type="button" data-model-action="remove-model" data-model-index="${index}" aria-label="${esc(t('settings.modelRemove'))}" title="${esc(t('settings.modelRemove'))}" ${readOnly ? 'disabled' : ''}>×</button>
        </div>
        ${renderModelReasoningEditor(model, index, readOnly)}
      </div>`).join('')
    : `<div class="model-empty">${esc(t('settings.modelNoModels'))}</div>`
  const discovery = editor.discovered?.length
    ? `<div class="model-discovery">
        <div class="model-discovery-head"><span>${esc(t('settings.modelCandidates'))}</span><button class="mini-btn" type="button" data-model-action="select-all">${esc(editor.discoverySelected.size === editor.discovered.length ? t('settings.modelSelectNone') : t('settings.modelSelectAll'))}</button></div>
        <div class="model-discovery-list">${editor.discovered.map((model, index) => `<label class="model-discovery-row"><input type="checkbox" data-model-candidate="${esc(model.id)}" ${editor.discoverySelected.has(model.id) ? 'checked' : ''}><code>${esc(model.id)}${model.name && model.name !== model.id ? ` · ${esc(model.name)}` : ''}</code></label>`).join('')}</div>
        <button class="mini-btn" type="button" data-model-action="add-selected" ${readOnly ? 'disabled' : ''}>${esc(t('settings.modelAddSelected'))}</button>
      </div>`
    : ''
  const effectText = editor.applies === 'restart' ? t('settings.modelRestart') : t('settings.modelLive')
  return `<div class="model-editor">
    <div class="model-editor-title"><strong>${esc(editor.displayName || editor.provider)}</strong><code>${esc(editor.provider)}</code></div>
    <div class="model-field">
      <label for="model-api-key-${esc(editor.provider)}">${esc(t('settings.modelApiKey'))}</label>
      <input id="model-api-key-${esc(editor.provider)}" class="model-input" type="password" autocomplete="off" data-model-field="apiKey" value="${esc(editor.keyDraft || '')}" placeholder="${esc(keyPlaceholder)}" ${readOnly || editor.keyWritable === false ? 'disabled' : ''}>
      ${editor.keyConfigured && editor.keyWritable !== false ? `<button class="mini-btn" type="button" data-model-action="clear-key" ${readOnly ? 'disabled' : ''}>${esc(t('settings.modelClearKey'))}</button>` : ''}
    </div>
    <div class="model-inline">
      <div class="model-field"><label for="model-base-url-${esc(editor.provider)}">${esc(t('settings.modelBaseUrl'))}</label><input id="model-base-url-${esc(editor.provider)}" class="model-input" type="url" data-model-field="baseURL" value="${esc(editor.baseURL || '')}" placeholder="${esc(t('settings.modelBaseUrlPlaceholder'))}" ${readOnly ? 'disabled' : ''}></div>
      ${editor.api ? `<div class="model-field"><span class="model-field-label">${esc(t('settings.modelProtocol'))}</span><input class="model-input" data-model-field="api" value="${esc(editor.api)}" ${readOnly ? 'disabled' : ''}></div>` : ''}
    </div>
    <div class="model-catalog">
      <div class="model-catalog-head"><div><div class="model-catalog-title">${esc(t('settings.modelCatalog'))}</div><div class="model-catalog-hint">${esc(t('settings.modelCatalogHint'))}</div></div><div class="model-catalog-actions"><button class="mini-btn" type="button" data-model-action="discover" ${readOnly || editor.busy ? 'disabled' : ''}>${esc(editor.busy ? t('settings.modelFetching') : t('settings.modelFetch'))}</button><button class="mini-btn" type="button" data-model-action="add-model" ${readOnly ? 'disabled' : ''}>${esc(t('settings.modelAdd'))}</button></div></div>
      <div class="model-list">${modelList}</div>
      ${discovery}
    </div>
    ${editor.error ? `<p class="model-editor-error">${esc(editor.error)}</p>` : ''}
    <div class="model-editor-actions"><span class="model-catalog-hint">${esc(effectText)}</span><button class="mini-btn" type="button" data-model-action="cancel">${esc(t('settings.modelCancel'))}</button><button class="mini-btn primary" type="button" data-model-action="save" ${readOnly ? 'disabled' : ''}>${esc(editor.busy ? t('settings.modelSaving') : t('settings.modelSave'))}</button></div>
  </div>`
}

function openModelEditor(provider) {
  const row = modelSettingsRow(provider)
  const namespace = row?.namespace
  if (!row || !namespace) return
  const effective = modelObjectAt(namespace.value, row.settingsPath)
  const user = modelObjectAt(namespace.user, row.settingsPath)
  state.modelEditor = {
    provider: row.provider,
    displayName: row.displayName,
    settingsNs: row.settingsNs,
    settingsPath: row.settingsPath,
    namespace,
    userProfile: user,
    effectiveProfile: effective,
    keyRef: row.keyRef || '',
    keyConfigured: row.credential?.configured === true,
    keyWritable: row.credential?.writable !== false,
    baseURL: typeof (user.baseURL ?? effective.baseURL) === 'string' ? (user.baseURL ?? effective.baseURL) : '',
    initialBaseURL: typeof user.baseURL === 'string' ? user.baseURL : '',
    api: typeof (user.api ?? effective.api) === 'string' ? (user.api ?? effective.api) : '',
    initialApi: typeof user.api === 'string' ? user.api : '',
    models: modelCatalogRows(user.models ?? effective.models),
    modelsDirty: false,
    baseURLDirty: false,
    apiDirty: false,
    keyDraft: '',
    clearKey: false,
    discovered: [],
    discoverySelected: new Set(),
    applies: namespace.applies,
    busy: false,
    error: ''
  }
  renderModelSettings()
}

function collectModelEditorForm() {
  const editor = state.modelEditor
  const root = $('model-settings-list')
  if (!editor || !root) return
  const base = root.querySelector('[data-model-field="baseURL"]')
  const api = root.querySelector('[data-model-field="api"]')
  const key = root.querySelector('[data-model-field="apiKey"]')
  if (base) editor.baseURL = base.value.trim()
  if (api) editor.api = api.value.trim()
  if (key) editor.keyDraft = key.value
  root.querySelectorAll('[data-model-field="model-id"]').forEach(input => {
    const index = Number(input.dataset.modelIndex)
    if (editor.models[index]) editor.models[index].id = input.value.trim()
  })
  root.querySelectorAll('[data-model-field="model-name"]').forEach(input => {
    const index = Number(input.dataset.modelIndex)
    if (editor.models[index]) {
      const value = input.value.trim()
      if (value) editor.models[index].name = value
      else delete editor.models[index].name
    }
  })
  editor.models.forEach((model, index) => {
    const section = root.querySelector(`[data-model-reasoning-editor="${index}"]`)
    if (!section) return
    const rows = [...section.querySelectorAll('[data-model-field="reasoning-id"]')].map((input, effortIndex) => ({
      id: input.value.trim(),
      name: section.querySelector(`[data-model-field="reasoning-name"][data-reasoning-index="${effortIndex}"]`)?.value.trim() || '',
      description: section.querySelector(`[data-model-field="reasoning-description"][data-reasoning-index="${effortIndex}"]`)?.value.trim() || ''
    }))
    const defaultEffort = section.querySelector('[data-model-field="reasoning-default"]')?.value || ''
    editor.models[index] = withModelReasoning(model, rows, defaultEffort)
  })
}

function setModelEditorError(message) {
  if (!state.modelEditor) return
  state.modelEditor.error = message || ''
  renderModelSettings()
}

async function discoverModelSettings() {
  const editor = state.modelEditor
  if (!editor || editor.busy) return
  const connection = captureConnection(), valid = () => connection.valid() && state.modelEditor === editor
  collectModelEditorForm()
  editor.busy = true
  editor.error = ''
  renderModelSettings()
  try {
    const payload = { settingsNs: editor.settingsNs }
    if (editor.provider) payload.provider = editor.provider
    if (editor.baseURL) payload.baseURL = editor.baseURL
    if (editor.api) payload.api = editor.api
    if (editor.keyDraft.trim()) payload.apiKey = editor.keyDraft.trim()
    const value = await rpc('llm.discoverModels', payload)
    if (!valid()) return
    const found = Array.isArray(value?.models) ? value.models.filter(model => model && typeof model.id === 'string' && model.id.trim()) : []
    if (!found.length) throw new Error(t('settings.modelFetchEmpty'))
    const known = new Set(editor.models.map(model => model.id))
    editor.discovered = found
    editor.discoverySelected = new Set(found.filter(model => !known.has(model.id)).map(model => model.id))
  } catch (error) {
    if (!valid()) return
    editor.error = t('settings.modelFetchFailed', { msg: error?.message || String(error) })
  } finally {
    editor.busy = false
  }
  if (valid()) renderModelSettings()
}

function addDiscoveredModels() {
  const editor = state.modelEditor
  if (!editor) return
  collectModelEditorForm()
  const known = new Set(editor.models.map(model => model.id))
  for (const candidate of editor.discovered || []) {
    if (!editor.discoverySelected.has(candidate.id) || known.has(candidate.id)) continue
    editor.models.push({ id: candidate.id, ...(candidate.name ? { name: candidate.name } : {}), ...(candidate.contextWindow ? { contextWindow: candidate.contextWindow } : {}), ...(candidate.maxTokens ? { maxTokens: candidate.maxTokens } : {}) })
    known.add(candidate.id)
  }
  editor.modelsDirty = true
  editor.discovered = []
  editor.discoverySelected = new Set()
  renderModelSettings()
}

async function saveModelEditor() {
  const editor = state.modelEditor
  if (!editor || editor.busy) return
  const connection = captureConnection(), valid = () => connection.valid() && state.modelEditor === editor
  collectModelEditorForm()
  if (!state.modelSettings.writable) return setModelEditorError(t('settings.modelReadOnly'))
  const models = editor.models || []
  if (editor.modelsDirty && models.some(model => !String(model.id || '').trim())) return setModelEditorError(t('settings.modelIdRequired'))
  const reasoningError = editor.modelsDirty ? modelReasoningError(models) : ''
  if (reasoningError) return setModelEditorError(reasoningError)
  if (editor.keyDraft.trim() && !editor.keyRef) return setModelEditorError(t('settings.modelSaveFailed', { msg: t('settings.modelApiKey') }))
  editor.busy = true
  editor.error = ''
  renderModelSettings()
  try {
    const before = editor.userProfile || {}
    const after = { ...before }
    if (editor.baseURLDirty) {
      if (editor.baseURL) after.baseURL = editor.baseURL
      else delete after.baseURL
    }
    if (editor.apiDirty) {
      if (editor.api) after.api = editor.api
      else delete after.api
    }
    if (editor.modelsDirty) after.models = models.map(model => cloneModelValue(model))
    if (editor.settingsNs === 'llm-pi-ai' && editor.keyDraft.trim() && !after.apiKeyEnv) after.apiKeyEnv = editor.keyRef
    const ops = MODEL_SETTINGS_FIELDS.flatMap(key => {
      if (!modelSettingsPathChanged(before, after, key)) return []
      const path = [...editor.settingsPath, key]
      return after[key] === undefined ? [{ op: 'unset', path }] : [{ op: 'set', path, value: after[key] }]
    })
    if (ops.length) {
      const value = await rpc('settings.mutate', { ns: editor.settingsNs, ops, expectedRevision: editor.namespace.revision })
      if (!valid()) return
      editor.namespace = value
    }
    if (editor.keyDraft.trim()) {
      await rpc('credentials.set', { ref: editor.keyRef, value: editor.keyDraft.trim() })
    } else if (editor.clearKey && editor.keyConfigured && editor.keyRef) {
      await rpc('credentials.unset', { ref: editor.keyRef })
    }
    if (!valid()) return
    state.modelEditor = null
    await loadModelSettings(true)
    if (!connection.valid()) return
    toast(t('settings.modelSaved'), 'ok')
  } catch (error) {
    if (!valid()) return
    editor.error = t('settings.modelSaveFailed', { msg: error?.message || String(error) })
  } finally {
    if (state.modelEditor === editor) {
      editor.busy = false
      renderModelSettings()
    }
  }
}

function handleModelSettingsClick(event) {
  const action = event.target.closest('[data-model-action]')
  if (!action) return
  const type = action.dataset.modelAction
  if (type === 'edit') return openModelEditor(action.dataset.modelProvider)
  if (type === 'cancel') { state.modelEditor = null; renderModelSettings(); return }
  if (type === 'save') return void saveModelEditor()
  const editor = state.modelEditor
  if (!editor) return
  if (type === 'add-model') {
    collectModelEditorForm(); editor.models.push({ id: '' }); editor.modelsDirty = true; renderModelSettings(); return
  }
  if (type === 'remove-model') {
    collectModelEditorForm(); editor.models.splice(Number(action.dataset.modelIndex), 1); editor.modelsDirty = true; renderModelSettings(); return
  }
  if (type === 'add-reasoning') {
    collectModelEditorForm()
    const index = Number(action.dataset.modelIndex)
    const model = editor.models[index]
    if (!model) return
    const rows = modelReasoningRows(model)
    if (rows.length >= MODEL_REASONING_LIMIT) return setModelEditorError(t('settings.modelReasoningLimit', { count: MODEL_REASONING_LIMIT }))
    rows.push({ id: '', name: '', description: '' })
    editor.models[index] = withModelReasoning(model, rows, modelObjectAt(model, ['reasoning']).defaultEffort || '')
    editor.modelsDirty = true
    renderModelSettings()
    return
  }
  if (type === 'remove-reasoning') {
    collectModelEditorForm()
    const index = Number(action.dataset.modelIndex)
    const effortIndex = Number(action.dataset.reasoningIndex)
    const model = editor.models[index]
    if (!model) return
    const rows = modelReasoningRows(model)
    rows.splice(effortIndex, 1)
    editor.models[index] = withModelReasoning(model, rows, modelObjectAt(model, ['reasoning']).defaultEffort || '')
    editor.modelsDirty = true
    renderModelSettings()
    return
  }
  if (type === 'clear-reasoning') {
    collectModelEditorForm()
    const index = Number(action.dataset.modelIndex)
    const model = editor.models[index]
    if (!model) return
    editor.models[index] = withModelReasoning(model, [], '')
    editor.modelsDirty = true
    renderModelSettings()
    return
  }
  if (type === 'clear-key') { collectModelEditorForm(); editor.keyDraft = ''; editor.clearKey = true; renderModelSettings(); return }
  if (type === 'discover') return void discoverModelSettings()
  if (type === 'add-selected') return addDiscoveredModels()
  if (type === 'select-all') {
    const ids = (editor.discovered || []).map(model => model.id)
    editor.discoverySelected = editor.discoverySelected.size === ids.length ? new Set() : new Set(ids)
    renderModelSettings()
  }
}

function handleModelSettingsInput(event) {
  const editor = state.modelEditor
  if (!editor) return
  const field = event.target.dataset.modelField
  if (field === 'baseURL') editor.baseURLDirty = true
  if (field === 'api') editor.apiDirty = true
  if (field === 'model-id' || field === 'model-name' || field?.startsWith('reasoning-')) editor.modelsDirty = true
}

async function openModelConfigDocument() {
  const value = await safeRpc('settings.openDocument', {}, t('settings.modelOpenConfigFailed'))
  if (value?.opened) toast(t('settings.modelOpenedConfig'), 'ok')
}
/* ---------------- 视图切换 ---------------- */
let sessionFilesOrigin = null
function showView(id, pluginRoute = 'manage', origin = null) {
  sessionFilesOrigin = id === 'view-files' ? origin : null
  drawerSettingsReturn = null
  state.composerFiles?.refresh()
  if (groupDrawerOpen()) closeGroupDrawer({ restoreFocus: false })
  window.DshSlashSuggestions?.close()
  window.DshExtensions?.closeShortcuts()
  if (id !== 'view-session') window.DshSubagents?.close()
  document.body?.classList.toggle('viewing-subagent', id === 'view-session' && state.byId.get(state.current)?.origin === 'subagent')
  window.DshWorkflow?.close()
  if (window.DshWorkflow?.isMounted() && id === 'view-activity') id = 'view-home'
  if (id !== 'view-session') conversationView?.pause()
  if (id !== 'view-session' && document.body.classList.contains('in-session') && state.current && !sessionFilesOrigin) void archiveEmptySessionOnLeave(state.current)
  const leavingSchedule = id !== 'view-schedule' && !$('view-schedule').classList.contains('hidden')
  for (const v of ['view-home', 'view-files', 'view-devices', 'view-session', 'view-activity', 'view-plugins', 'view-settings', 'view-schedule']) $(v).classList.toggle('hidden', v !== id)
  globalThis.DshDeviceHub?.view(id)
  if (leavingSchedule) hostSchedule?.leave()
  if (id === 'view-schedule') void hostSchedule?.refresh(true)
  // 离开会话页必须清掉 in-session, 否则其他页面顶栏被 body 样式隐藏
  document.body.classList.toggle('in-session', id === 'view-session')
  globalThis.DshCua?.sync()
  window.DshFileInbox?.render()
  window.DshSessionDeck?.refresh()
  if (id === 'view-session') conversationView?.resume()
  $('session-actions')?.close()
  $('session-info')?.close()
  const navView = id === 'view-schedule' ? 'view-settings' : id
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === navView))
  window.DshMotion?.view($(id))
  window.DshMotion?.navigate?.($(id))
  window.scrollTo(0, 0)
  if (id === 'view-files' && !state.fs.loaded) {
    const workspace = workspaceById(state.fs.workspaceId)
    loadFs(sessionFilesOrigin?.path || workspace?.path || null, { silent: !sessionFilesOrigin, resetRoot: true })
  }
  if (id === 'view-plugins') openPluginPage(pluginRoute)
  else window.DshExtensions?.close()
  if (id === 'view-settings') showSettingsHome()
  globalThis.DshTablet?.view?.(id)
  if(id==='view-activity')startOverviewDetection(true);else {overviewDetector?.pause();overviewPulse?.pause()}
}

const SETTINGS_GROUPS = ['general', 'model', 'tests', 'servers', 'cloud-relay', 'notify', 'theme', 'about']
function rememberDrawerSettings() {
  if (!document.body.classList.contains('phone-portrait') || $('group-drawer').dataset.panel !== 'settings') return null
  const view = document.querySelector('#main > .view:not(.hidden)')?.id
  if (!['view-home','view-session','view-settings','view-files','view-devices'].includes(view)) return null
  return { view, trigger:groupDrawerReturnFocus, valid:captureConnection().valid,
    session:state.current, scroll:window.scrollY, history:$('history').scrollTop }
}

function backSchedulePage() {
  if (drawerSettingsReturn) backSettingsPage()
  else showView('view-settings')
}

// The portrait overview routes into the live controls. The same forms and
// connection-bound controllers remain in place for tablets, rotation and Back.
function prefText(zh, en) { return I18N.lang === 'en' ? en : zh }
function prefElement(tag, cls, text) {
  const el = document.createElement(tag)
  el.className = cls
  if (text != null) el.textContent = text
  return el
}
function prefRow(name, value, run, kind = 'next', sub = '') {
  const row = prefElement(run ? 'button' : 'div', 'phone-pref-row ' + kind)
  if (run) { row.type = 'button'; row.addEventListener('click', run) }
  const label = prefElement('span', 'phone-pref-label', name)
  if (sub) label.append(prefElement('small', '', sub))
  row.append(label)
  if (value) row.append(prefElement('span', 'phone-pref-value', value))
  return row
}
function prefSection(title, rows, note) {
  const section = prefElement('section', 'phone-pref-section')
  if (title) section.append(prefElement('h2', '', title))
  const list = prefElement('div', 'phone-pref-list')
  list.append(...rows)
  section.append(list)
  if (note) section.append(prefElement('p', '', note))
  return section
}
function prefHostName() {
  return personalComputers().find(h => h.active)?.name || currentServerEntry()?.note || state.server || location.host
}
function prefOverview(page) {
  let overview = page.querySelector('.phone-pref-overview')
  if (!overview) {
    overview = prefElement('div', 'phone-pref-overview')
    page.querySelector('.workflow-subpage-body').append(overview)
  }
  return overview
}
function prefStep(page, step) {
  if (step) page.dataset.prefStep = step
  else delete page.dataset.prefStep
  window.scrollTo(0, 0)
}
function phonePreferenceBack() {
  const page = document.querySelector('body.phone-portrait #view-settings:not(.hidden) .workflow-subpage[data-pref-step]:not(.hidden)')
  if (!page) return false
  if (page.dataset.prefStep === 'editor') {
    if (state.modelEditor?.busy) return true
    state.modelEditor = null
    renderModelSettings()
  }
  prefStep(page, '')
  return true
}

function renderPhoneServiceStatus() {
  const gateway = $('phone-gateway-version'), service = $('phone-dsh-state')
  if (!gateway || !service || !$('settings-page-about')?.offsetWidth) return
  const status = connectionSnapshot().links.dsh.state
  const health = getConnectionMonitor().current().health
  gateway.textContent = health?.version || '—'
  $('phone-version').textContent = state.localVersion || '—'
  service.textContent = status === 'ok' ? prefText('运行中', 'Running') : DshNetwork.linkLabel(status, I18N.lang === 'en')
  service.classList.toggle('running', status === 'ok')
}
function renderPhoneAbout(page) {
  const version = prefRow(prefText('网关版本', 'Gateway version'), '—', () => prefStep(page, 'service'), 'plain')
  const service = prefRow(prefText('DSH 状态', 'DSH status'), '—', () => DshWorkflow.connectionDetails(), 'plain')
  version.lastElementChild.id = 'phone-gateway-version'
  service.lastElementChild.id = 'phone-dsh-state'
  prefOverview(page).replaceChildren(
    prefSection(prefText('版本与服务', 'Version and service'), [
      version, service,
      prefRow(t('settings.updateTitle'), '', () => {
        prefStep(page, 'service')
        $('btn-check-update').click()
      }, 'primary')
    ]),
    prefSection(prefText('支持', 'Support'), [
      prefRow(t('settings.announcementHistoryTitle'), '', openAnnouncementHistory),
      prefRow(prefText('反馈问题', 'Report an issue'), '', () => $('btn-feedback-open').click()),
      prefRow(prefText('赞赏支持', 'Support the project'), '', openDonateModal)
    ]),
    prefSection('', [prefRow(prefText('清空本地数据', 'Clear local data'), '', () => prefStep(page, 'data'), 'danger')],
      prefText('这会移除本机保存的令牌与缓存。', 'Removes tokens and caches stored on this device.'))
  )
  renderPhoneServiceStatus()
  if (state.token && !getConnectionMonitor().current().health) void refreshConnectionHealth()
}

function phonePickSessionModel(groups, initialProvider) {
  const sessionId = state.current, models = state.models, connection = captureConnection()
  const valid = () => connection.valid() && sessionId === state.current && state.models === models
  const content = prefElement('div', 'phone-pref-choices')
  const panel = DshWorkflow.detail(prefText('选择模型', 'Choose model'), content)
  if (!panel) return
  function showGroups() {
    content.replaceChildren(prefSection(prefText('提供方', 'Provider'), groups.map(group =>
      prefRow(group.name || group.id, '', () => showModels(group)))))
  }
  function showModels(group) {
    const rows = group.models.map(model => prefRow(model.name || model.id,
      models.current?.provider === group.id && models.current?.model === model.id ? '✓' : '',
      () => {
        panel.close()
        if (valid()) void selectSessionModel(group.id, model.id)
      }, 'plain'))
    content.replaceChildren(prefSection(group.name || group.id, rows),
      prefSection('', [prefRow(prefText('选择其他提供方', 'Other providers'), '', showGroups)]))
  }
  if (initialProvider) showModels(initialProvider)
  else showGroups()
}

function renderPhoneModels() {
  const page = $('settings-page-model')
  if (!page || page.classList.contains('hidden') || !document.body.classList.contains('phone-portrait')) return
  const current = state.modelSettings
  const providers = current.status === 'ready' ? current.providers : []
  const add = $('phone-add-provider')
  if (!add) return
  const host = prefHostName(), connection = captureConnection()
  const editing = !!state.modelEditor
  if (editing && page.dataset.prefStep !== 'editor') prefStep(page, 'editor')
  if (!editing && page.dataset.prefStep === 'editor') prefStep(page, '')
  const overview = prefOverview(page)
  const session = state.byId.get(state.current)
  const models = state.models
  const ready = session && models.owner === session.sessionId && !models.loading && models.loaded
  const selected = ready && models.current
  const groups = ready ? models.groups.filter(g => g.models?.length) : []
  const provider = groups.find(group => group.id === selected?.provider)
  const sessionRows = groups.length ? [
    prefRow(prefText('提供方', 'Provider'), provider?.name || selected?.provider || '—', () => phonePickSessionModel(groups), 'picker'),
    prefRow(prefText('模型', 'Model'), selected?.model || '—', () => phonePickSessionModel(groups, provider), 'picker')
  ] : [prefRow(!session ? prefText('未打开会话', 'No active session') : models.loading ? t('models.loading') : t('models.none'),
    session && !models.loading ? t('settings.modelRefresh') : '', session && !models.loading ? loadSessionModels : null, 'plain')]
  function edit(row, scope) {
    if (!connection.valid() || state.modelSettings !== current) return
    if (!row.namespace) { toast(t('settings.modelReadOnly'), 'err'); return }
    openModelEditor(row.provider)
    if (scope === 'catalog') page.querySelector('.model-catalog')?.scrollIntoView({ block: 'center' })
    if (scope === 'key') page.querySelector('[data-model-field="apiKey"]')?.focus()
  }
  function providerRow(row, action) {
    const count = groups.find(group => group.id === row.provider)?.models.length || (Array.isArray(row.effective?.models) && row.effective.models.length)
    const configured = row.keyRef ? row.credential?.configured : row.configured
    const label = configured == null ? '—' : t(configured ? 'settings.modelConfigured' : 'settings.modelMissing')
    const entry = prefRow(row.displayName || row.provider, label, action, 'next provider',
      count ? prefText(count + ' 个可用模型', count + ' available model' + (count === 1 ? '' : 's')) : '')
    const icon = prefElement('span', 'phone-provider-icon')
    const path = row.settingsNs === 'llm-pi-ai'
      ? 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20Z'
      : 'm2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5'
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>'
    entry.prepend(icon)
    return entry
  }
  function pickProvider(scope, title) {
    const content = prefElement('div', 'phone-pref-choices')
    const panel = DshWorkflow.detail(title, content)
    if (!panel) return
    const rows = providers.map(row => providerRow(row, () => {
      panel.close()
      edit(row, scope)
    }))
    const note = scope === 'add' ? prefText('只可配置当前主机已声明的提供方。', 'Choose a provider supported by this host.') : ''
    if (rows.length) content.append(prefSection(host, rows, note))
    else content.append(prefSection(host, [prefRow($('model-settings-status').textContent, '', null, 'plain')]))
    content.append(prefSection('', [
      prefRow(t('settings.modelRefresh'), '', () => {
        panel.close()
        if (!connection.valid()) return
        void loadModelSettings(true)
        if (state.current) void loadSessionModels()
      }, 'primary'),
      prefRow(t('settings.modelOpenConfig'), '', () => { panel.close(); if (connection.valid()) void openModelConfigDocument() })
    ]))
  }
  const addTitle = prefText('添加提供方', 'Add provider')
  add.setAttribute('aria-label', addTitle)
  add.onclick = () => pickProvider('add', addTitle)
  const list = providers.map(row => providerRow(row, () => edit(row)))
  if (!list.length) {
    const status = current.status === 'loading' ? t('settings.modelLoading') :
      current.status === 'error' ? t('settings.modelUnavailable', { msg: current.error || t('err.dshError') }) : t('settings.modelEmpty')
    list.push(prefRow(status, '', null, 'plain'))
    if (current.status !== 'loading') list.push(prefRow(t('settings.modelRefresh'), '', () => loadModelSettings(true), 'primary'))
  }
  const catalog = t('settings.modelCatalog'), keys = prefText('访问凭据', 'Credentials')
  overview.replaceChildren(
    prefSection(prefText('当前会话', 'Current session'), sessionRows, [host, session && sessionWorkspaceName(session)].filter(Boolean).join(' · ')),
    prefSection(prefText('提供方', 'Providers'), list, providers.length && !current.writable ? t('settings.modelReadOnly') : ''),
    prefSection(prefText('管理', 'Management'), [
      prefRow(catalog, '', () => pickProvider('catalog', catalog)),
      prefRow(keys, '', () => pickProvider('key', keys))
    ], prefText('只显示配置状态。查看或更改访问凭据时，请先核对主机。', 'Only configuration status is shown. Verify the host before managing credentials.'))
  )
}
function preparePhonePreferences() {
  const visible = document.querySelector('#view-settings:not(.hidden) .workflow-subpage:not(.hidden)')
  if (visible?.id === 'settings-page-about') renderPhoneAbout(visible)
  if (visible?.id === 'settings-page-model') {
    renderPhoneModels()
    if (state.current && state.models.owner !== state.current) void loadSessionModels()
  }
}

function backSettingsPage() {
  if (phonePreferenceBack()) return
  if (globalThis.DshDeviceHub?.leaveAdvanced?.()) return
  const origin = drawerSettingsReturn
  drawerSettingsReturn = null
  if (!origin || !origin.valid() || (origin.view === 'view-session' && state.current !== origin.session)) {
    if (origin && !$('view-schedule').classList.contains('hidden')) showView('view-settings')
    else showSettingsHome()
    return
  }
  showView(origin.view)
  window.scrollTo(0, origin.scroll)
  if (origin.view === 'view-session') $('history').scrollTop = origin.history
  openGroupDrawer(origin.trigger, 'settings')
}

function showSettingsHome() {
  const home = $('settings-home')
  if (!home) return
  home.classList.remove('hidden')
  for (const name of SETTINGS_GROUPS) $('settings-page-' + name)?.classList.add('hidden')
  globalThis.DshTablet?.settingsHome?.()
  window.scrollTo(0, 0)
}
function showSettingsPage(name) {
  const home = $('settings-home')
  if (!home || !SETTINGS_GROUPS.includes(name)) return
  home.classList.add('hidden')
  for (const g of SETTINGS_GROUPS) $('settings-page-' + g)?.classList.toggle('hidden', g !== name)
  if (name === 'servers') {
    const openSections = $('settings-page-servers')?.querySelectorAll('.workflow-settings-disclosure[open]')
    openSections?.forEach(section => { section.open = false })
  }
  window.scrollTo(0, 0)
  globalThis.DshTablet?.settings?.(name)
  if (name === 'about' || name === 'model') {
    delete $('settings-page-' + name).dataset.prefStep
    if (document.body.classList.contains('phone-portrait')) preparePhonePreferences()
  }
  if (name==='servers'||name==='cloud-relay') globalThis.DshDeviceHub?.showOverview?.(name)
  if (name === 'notify') applyBgConfigFromNative()
  if (name === 'model') void loadModelSettings()
  if (name === 'about' && $('phone-version')) $('phone-version').textContent = state.localVersion || ''
  if (name === 'general' && typeof initTurnDiffSetting === 'function') {
    initTurnDiffSetting()
    if ($('phone-preset-count')) renderPresets()
  }
}

function renderFirstPair() {
  const panel = $('first-pair')
  if (!panel) return
  const show = !!globalThis.DshDeviceHub?.pairing() || (!!CAP?.isNativePlatform?.() && !state.token && !state.servers.length)
  panel.hidden = !show
  $('view-home').classList.toggle('first-connection', show)
}

function updateConn() {
  if (typeof renderPhoneServiceStatus === 'function') renderPhoneServiceStatus()
  renderFirstPair()
  globalThis.DshDeviceHub?.refresh()
  globalThis.DshTablet?.status?.()
  state.composerFiles?.refresh()
  overviewDetector?.observe()
  const el = $('conn-badge')
  el.removeAttribute('data-i18n')
  el.removeAttribute('data-i18n-title')
  // mux/host 的打开顺序不稳定；连接状态改变时同步重绘总览，避免后打开的
  // 通道只更新顶栏、总览却永久停留在 3/4。
  renderOverview()
  const cur = currentServerEntry()
  const ms = cur ? state.serverLatency[serverKey(cur)] : undefined
  const curGroup = cur ? cur.group : state.activeGroup
  const curLabel = cur ? (cur.note || cur.url) : (state.server || t('speed.origin'))
  const actionTitle = window.DshWorkflow?.isMounted() ? 'conn.details' : 'conn.refresh'
  const titleBase = t('conn.titleGroup', { group: curGroup, url: curLabel, ms: Number.isFinite(ms) ? ms + 'ms' : '—' }) + ' · ' + t(actionTitle)
  const issue = activeConnectionIssue()
  const hint = $(el.getAttribute('aria-describedby'))
  if (hint) hint.textContent = t(issue ? 'conn.troubleshoot' : hint.dataset.i18n)
  const snapshot = connectionSnapshot()
  const status = window.DshNetwork.connectionLabel(snapshot.primary, I18N.lang === 'en')
  const name = $('brand-group-name')?.textContent
  if (name && cur && snapshot.primary === 'online') {
    const route = document.createElement('span')
    route.className = 'portrait-only phone-route'
    route.dataset.transport = DshDeviceHub.routeType(cur)
    route.textContent = name + ' · ' + route.dataset.transport
    const label = document.createElement('span')
    label.className = 'wide-only'
    label.textContent = status
    el.replaceChildren(route, label)
  } else el.textContent = status
  el.className = 'topbar-btn conn-badge ' + (snapshot.primary === 'online' ? 'on' : 'off')
  const statusTitle = issue ? t('conn.troubleshoot') : snapshot.primary === 'poll' ? t('conn.pollTitle') : ''
  const hostDesc = $('host-desc')
  if (hostDesc) hostDesc.textContent = hostDescriptionText(state.hostInfo)
  el.title = statusTitle ? statusTitle + ' · ' + titleBase : titleBase
}

function autosize(el) {
  // 全屏编辑时 textarea 由 flex 容器提供整块高度；普通的 120px 限高
  // 不能覆盖这里，否则输入超过约五行后会被重新压回小输入框。
  if (el?.id === 'composer-input' && $('composer-wrap')?.classList.contains('fs')) {
    el.style.height = '100%'
    updateComposerFullscreenButton()
    return
  }
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 120) + 'px'
  if (el.id === 'composer-input') updateComposerFullscreenButton()
}

function updateComposerFullscreenButton() {
  const input = $('composer-input')
  const wrap = $('composer-wrap')
  const button = $('btn-fs-toggle')
  if (!input || !wrap || !button) return
  const active = wrap.classList.contains('fs')
  const shouldShow = active || input.scrollHeight > 120
  button.classList.toggle('hidden', !shouldShow)
  $('composer-input-wrap')?.classList.toggle('has-fs-btn', shouldShow)
  $('fs-ico')?.setAttribute('data-morph-state', active ? 'open' : 'closed')
  button.title = t(active ? 'composer.exitFullscreen' : 'composer.fullscreen')
  button.setAttribute('aria-label', t(active ? 'composer.exitFullscreen' : 'composer.fullscreen'))
}

function setComposerFullscreen(on) {
  const wrap = $('composer-wrap')
  if (!wrap) return
  $('btn-session-more')?.classList.toggle('hidden', !!on)
  $('session-actions')?.close()
  $('btn-fs-send')?.classList.toggle('hidden', !on)
  if (on) {
    $('composer-image-menu')?.classList.add('hidden')
    $('btn-image')?.classList.remove('active')
  }
  wrap.classList.toggle('fs', !!on)
  document.body.classList.toggle('composer-fullscreen', !!on)
  if (on) {
    $('composer-input')?.style.removeProperty('height')
  } else {
    wrap.style.transform = ''
    wrap.classList.remove('dragging')
    autosize($('composer-input'))
  }
  updateComposerFullscreenButton()
}

function bindComposerFullscreenGesture() {
  const handle = $('composer-fs-handle')
  if (!handle) return
  let startY = 0
  let tracking = false
  handle.addEventListener('touchstart', e => {
    if (!$('composer-wrap').classList.contains('fs') || e.touches.length !== 1) return
    tracking = true
    startY = e.touches[0].clientY
  }, { passive: true })
  handle.addEventListener('touchmove', e => {
    if (!tracking || e.touches.length !== 1) return
    const dy = e.touches[0].clientY - startY
    if (dy <= 0) return
    e.preventDefault()
    $('composer-wrap').classList.add('dragging')
    $('composer-wrap').style.transform = `translateY(${Math.min(dy, 180)}px)`
  }, { passive: false })
  const finish = () => {
    if (!tracking) return
    const wrap = $('composer-wrap')
    const transform = wrap.style.transform.match(/translateY\(([-\d.]+)px\)/)
    const dy = transform ? Number(transform[1]) : 0
    tracking = false
    wrap.classList.remove('dragging')
    if (dy > 60) setComposerFullscreen(false)
    else wrap.style.transform = ''
  }
  handle.addEventListener('touchend', finish, { passive: true })
  handle.addEventListener('touchcancel', finish, { passive: true })
}

/* ---------------- 初始化 ---------------- */
/** 解析 dshremote://pair?token=..&server=.. 配对二维码；server 可重复以携带多个主机地址。 */
function applyPairUrl(url, options = {}) {
  try {
    const u = new URL(String(url).trim())
    if (u.protocol !== 'dshremote:' || u.hostname !== 'pair') return false
    if (u.searchParams.has('device')) return false
    if (u.searchParams.has('secure')) {
      const bridge = window.NativeE2ee
      if (!bridge?.supported?.() || !window.DshE2eeTransport?.resolve || window.DSH_REMOTE_E2EE_DISABLED ||
          Array.from(u.searchParams).length !== 1 || u.href.length > 3000) return false
      const [origin, der, fingerprint, routeToken, deviceId, deviceSecret, expiresAt] = JSON.parse(u.searchParams.get('secure'))
      const target = new URL(origin)
      if (target.origin !== origin || target.protocol !== 'https:' || target.port ||
          !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(target.hostname) || !/^[A-Za-z0-9+/=]{100,1500}$/.test(der) ||
          !/^[0-9a-f]{64}$/.test(fingerprint) || !/^[a-f0-9]{32}$/.test(deviceId) ||
          !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return false
      const old = JSON.parse(bridge.info(origin))
      if (old.fingerprint && old.fingerprint !== fingerprint) return false
      if (!window.confirm('配对电脑并启用端到端加密？仅扫描自己电脑上的二维码。\n' + origin + '\n主机指纹 ' + fingerprint)) return false
      const pairing = { protocol: 'dsh-remote-native-tls13-v2', hostname: 'dsh-remote-e2ee.local',
        relayUrl: origin + '/dsh/v1/encrypted', routeToken, deviceId, deviceSecret, expiresAt, fingerprint,
        certificate: '-----BEGIN CERTIFICATE-----\n' + der + '\n-----END CERTIFICATE-----' }
      const saved = JSON.parse(bridge.configure(JSON.stringify(pairing), old.fingerprint || ''))
      if (saved?.origin !== origin || saved.fingerprint !== fingerprint ||
          !window.DshE2eeTransport.resolve(origin + '/health').startsWith('http://127.0.0.1:')) return false
      // Only a non-secret placeholder enters the regular address book. The
      // device proof is added by the native proxy inside pinned TLS.
      u.search = new URLSearchParams({ server: origin, token: 'tunnel-' + fingerprint }).toString()
      options = {}
    }
    const tok = (u.searchParams.get('token') || '').trim()
    const servers = [...new Set(u.searchParams.getAll('server')
      .map(value => value.trim().replace(/\/+$/, ''))
      .filter(value => /^https?:\/\//i.test(value)).map(value => new URL(value).href.replace(/\/+$/, '')))]
    if (!tok || !servers.length) return false
    const hostId = u.searchParams.get('hostId') || ''
    if (hostId && !/^[a-f0-9]{32}$/.test(hostId)) return false
    if (servers.length > 64 || servers.some(url => {
      const target = new URL(url)
      return target.username || target.password || target.search || target.hash
    })) return false
    const excluded = [...new Set(u.searchParams.getAll('exclude').filter(ip => /^[0-9.]{7,15}$/.test(ip)))].slice(0, 64)
    const localName = u.searchParams.get('localName') || ''
    const sameAddress = (s, url) => {
      if (s.url === url) return true
      try { return new URL(s.url).href.replace(/\/+$/, '') === url } catch { return false }
    }
    const alreadyPaired = servers.every(url => state.servers.some(s => normalizedServerToken(s.token) === tok &&
      sameAddress(s, url) && (!hostId || (s.pairing?.id === hostId && s.pairing.localName === localName &&
        JSON.stringify(s.pairing.excluded) === JSON.stringify(excluded)))))
    if (options.confirmExisting && !alreadyPaired && (state.token || (state.servers || []).length)) {
      // 深链可被任意应用/网页触发: 已有配置时必须由用户确认，不能静默换服务器和令牌
      const confirmed = window.confirm(t('scan.pairConfirm', { servers: servers.join('\n') }))
      if (!confirmed) return false
    }
    const previousServer = state.server
    const previousToken = state.token
    // Ephemeral hint, never a server candidate. Authenticate the LAN host first.
    const relay = u.searchParams.get('relay') || ''
    state.scannedRelay = relay ? { origin: relay, servers, token: tok } : null
    if (hostId) {
      // A new installation can reuse the same address and shared token. Run
      // the normal identity transition even when both strings are unchanged.
      const previous = state.servers.find(s=>s.group===state.activeGroup && s.url===previousServer && s.token===previousToken)
      if (previousServer===servers[0] && previousToken===tok && (previous?.pairing?.id||previous?.treeHost)!==hostId)
        state.token=''
      const same = s => s.pairing?.id === hostId && s.token === tok && (!s.treeHost || s.treeHost === hostId)
      const matches = state.servers.filter(same)
      const match = matches.find(s=>sameAddress(s,servers[0])) || matches.find(s=>s.group===state.activeGroup) || matches[0]
      if (match) {
        state.activeGroup = match.group
        state.servers = state.servers.filter(s => {
          if (!same(s)) return true
          s.pairing.excluded = excluded
          if (s.note || s.treeManual || !['qr','auto'].includes(s.pairing.source) || !excluded.includes(new URL(s.url).hostname)) return true
          if (state.groupActive?.[s.group] === s.id) state.groupActive[s.group] = ''
          return false
        })
      }
      else if (state.servers.some(s => s.group === state.activeGroup && (s.token !== tok ||
          (s.pairing?.id || s.treeHost || s.connectedTreeHost || hostId) !== hostId))) {
        const computer = options.personal && typeof options.computer === 'string' && options.computer.trim()
        const label = computer || (/^[a-z0-9-]{1,63}\.local$/i.test(localName) && localName.slice(0,-6))
        const base = label && label.length<=64 && !Object.hasOwn(Object.prototype,label) &&
          !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(label) ? label : 'PC ' + hostId.slice(0, 6)
        let name = base, index = 2
        while (state.groups.includes(name)) name = base + '-' + index++
        state.activeGroup = ensureGroup(name)
      }
    }
    state.token = tok
    LS.set('token', tok)
    for (let i = servers.length - 1; i >= 0; i--) {
      const server = servers[i]
      let item = hostId && state.servers.find(s => sameAddress(s,server) && s.pairing?.id === hostId &&
        (!s.treeHost || s.treeHost === hostId) && normalizedServerToken(s.token) === tok)
      if (!item) item = state.servers.find(s => s.group === state.activeGroup && sameAddress(s,server) && normalizedServerToken(s.token) === tok &&
        (!hostId || (s.pairing?.id || s.treeHost || s.connectedTreeHost || hostId) === hostId))
      if (item) item.url = server
      const prior = item && (item.pairing?.source || 'saved')
      if (!item) {
        item = { id: newServerId(), url: server, note: '', group: state.activeGroup, token: tok }
        state.servers.unshift(item)
      }
      if (hostId) {
        if (options.personal && options.computer) {
          item.computer = options.computer
          item.computerAuto = options.computerAuto
        }
        const source = ['relay','saved','manual'].includes(prior) ? prior : 'qr'
        item.pairing = { id: hostId, source, port: Number(new URL(server).port || 80),
          localName: /^[a-z0-9-]{1,63}\.local$/.test(localName) ? localName : '',
          excluded }
      }
    }
    if (hostId && state.removedLocalHosts?.includes(hostId)) {
      state.removedLocalHosts = state.removedLocalHosts.filter(id=>id!==hostId)
    }
    // A scan must never replace the credentials of unrelated saved addresses.
    state.lastPairCount = servers.length
    // Echo the desktop's random correlation value only to this scan's LAN
    // origins. Never persist it in the address book or send it to a relay.
    const session = u.searchParams.get('pairSession')
    state.pairAck = /^[a-f0-9]{32}$/.test(session || '') ? { session, token: tok, servers, until: Date.now() + 120000 } : null
    const first = state.servers.find(s => s.group === state.activeGroup && s.url === servers[0] &&
      (!hostId || s.pairing?.id === hostId) && normalizedServerToken(s.token) === tok)
    if (!first) return false
    if (previousServer !== first.url || previousToken !== tok) resetFsForServer()
    state.server = first.url
    state.token = tok
    if (!state.groupActive || typeof state.groupActive !== 'object') state.groupActive = {}
    state.groupActive[state.activeGroup] = first.id
    saveServers()
    renderServers()
    $('token-desc').textContent = t('token.savedScan')
    syncBgConfig()
    if (hostId) schedulePairedRefresh(true)
    // A live scan, gallery scan or deep link can arrive after boot/resume selection already ran.
    if (servers.length > 1 && state.autoSelect?.[state.activeGroup] !== false) {
      void selectFastestServer({ silent: true, pairedUrls: servers })
    }
    const setupId = u.searchParams.get('relaySetup')
    if (!globalThis.DSH_REMOTE_E2EE_DISABLED && /^[a-f0-9]{32}$/.test(setupId || '') && window.NativeE2ee?.configure) {
      relaySetup = { id: setupId, token: tok, servers }
      // First-time users can accept the same explicit security prompt on
      // Home. Do not move them away from the conversations they just opened.
      if (previousToken && !options.personal) {
        showView('view-settings')
        showSettingsPage('cloud-relay')
        globalThis.DshDeviceHub?.advancedPage?.('cloud-relay')
      }
      requestAnimationFrame(() => {
        if (previousToken) $('relay-phone-pairing')?.scrollIntoView({ block: 'start' })
        const connection = captureConnection()
        if (relaySetupFor(connection) === setupId) void offerLocalRelayPairing(connection)
      })
    }
    // Even a repeat scan of the same URL needs a new host.describe. An
    // in-flight request can predate this scan and its pairing metadata.
    if (hostId && typeof refreshHostDescription === 'function') void refreshHostDescription({ afterPair: true })
    if (!alreadyPaired && typeof offerNotificationCheck === 'function') offerNotificationCheck()
    return true
  } catch {
    return false
  }
}

/** 按需加载 jsQR：仅扫码时解析 257KB，避免拖慢启动 */
let jsqrLoading = null
/** 与其他脚本保持一致：沿用页面构建戳做缓存键，避免升级后读到旧缓存 */
function jsqrAssetUrl() {
  const build = document.querySelector('meta[name="dsh-remote-build"]')?.content || ''
  return 'jsqr.min.js' + (/^[a-f0-9]{64}$/.test(build) ? '?dsr-build=' + build : '')
}
function ensureJsQR() {
  if (window.jsQR) return Promise.resolve(window.jsQR)
  if (!jsqrLoading) {
    jsqrLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      let timer = 0
      // 加载失败/超时/脚本没挂上 jsQR 都视为一次可重试的失败，
      // 否则 jsqrLoading 会把 undefined 永久缓存下去。
      const fail = () => {
        clearTimeout(timer)
        jsqrLoading = null
        script.remove()
        reject(new Error(t('scan.decodeUnsupported')))
      }
      timer = setTimeout(fail, 10000)
      script.src = jsqrAssetUrl()
      script.onload = () => {
        if (!window.jsQR) return fail()
        clearTimeout(timer)
        resolve(window.jsQR)
      }
      script.onerror = fail
      document.head.appendChild(script)
    })
  }
  return jsqrLoading
}

/** 拍照/相册得到的 dataUrl → 画到 canvas → jsQR 纯本地解码(不依赖任何谷歌服务) */
async function decodeQrDataUrl(dataUrl) {
  await ensureJsQR()
  const img = new Image()
  await new Promise((resolve, reject) => {
    img.onload = resolve
    img.onerror = () => reject(new Error(t('scan.imageLoadFailed')))
    img.src = dataUrl
  })
  const maxSide = 1600
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale))
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error(t('scan.decodeUnsupported'))
  ctx.drawImage(img, 0, 0, w, h)
  const imageData = ctx.getImageData(0, 0, w, h)
  const code = window.jsQR?.(imageData.data, w, h, { inversionAttempts: 'attemptBoth' })
  return code?.data || ''
}

// 每次打开独立持有摄像头和解码任务。取消后即使旧帧迟到，也不能导入它或关闭新窗口。
let liveScan = null
const liveScanGallery = Symbol('gallery')

function stopLiveScanWorker(scan) {
  scan.worker?.terminate()
  scan.worker = null
  if (scan.workerUrl) URL.revokeObjectURL(scan.workerUrl)
  scan.workerUrl = ''
}

function startLiveScanWorker(scan) {
  if (!window.Worker || !window.Blob || !window.URL?.createObjectURL) return
  try {
    const sourceUrl = new URL(jsqrAssetUrl(), document.baseURI).href
    const workerSource = `
      self.onmessage = event => {
        try {
          if (!self.jsQR) self.importScripts(${JSON.stringify(sourceUrl)})
          const { data, width, height } = event.data
          const code = self.jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })
          self.postMessage({ raw: code?.data || '' })
        } catch {
          self.postMessage({ error: true })
        }
      }
    `
    scan.workerUrl = URL.createObjectURL(new Blob([workerSource], { type: 'application/javascript' }))
    scan.worker = new Worker(scan.workerUrl)
  } catch {
    stopLiveScanWorker(scan)
  }
}

function closeLiveScan(result = '', error = null) {
  const scan = liveScan
  if (!scan) return
  liveScan = null
  clearTimeout(scan.timer)
  clearTimeout(scan.hintTimer)
  scan.cancelDecode?.()
  stopLiveScanWorker(scan)
  scan.stream?.getTracks().forEach(track => track.stop())
  scan.video.srcObject = null
  $('modal-scan-live').classList.add('hidden')
  if (error) scan.reject(error)
  else scan.resolve(result)
}

// 逐帧串行等待，系统检测器或 Worker 没有响应时也能继续走本地解码。
async function waitLiveDecode(scan, pending, ms) {
  let timer
  try {
    return await Promise.race([pending, new Promise((resolve, reject) => {
      scan.cancelDecode = () => resolve(null)
      timer = setTimeout(() => reject(new Error('QR decode timeout')), ms)
    })])
  } finally {
    clearTimeout(timer)
    scan.cancelDecode = null
  }
}

async function decodeLiveFrame(scan) {
  const { video, canvas, context } = scan
  // 通常只扫描取景框；每三次保留一次完整画面，避免大码和偏离中心的定位点被切掉。
  const full = ++scan.jsFrames % 3 === 0
  const side = Math.floor(Math.min(video.videoWidth, video.videoHeight) * 0.64)
  const sw = full ? video.videoWidth : side
  const sh = full ? video.videoHeight : side
  const sx = Math.floor((video.videoWidth - sw) / 2)
  const sy = Math.floor((video.videoHeight - sh) / 2)
  const maxSide = full ? (scan.worker ? 960 : 720) : 480
  const scale = Math.min(1, maxSide / Math.max(1, sw, sh))
  const w = Math.max(1, Math.round(sw * scale))
  const h = Math.max(1, Math.round(sh * scale))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  context.drawImage(video, sx, sy, sw, sh, 0, 0, w, h)
  const { data } = context.getImageData(0, 0, w, h)
  const worker = scan.worker
  if (!worker) return window.jsQR?.(data, w, h, { inversionAttempts: 'attemptBoth' })?.data || ''
  try {
    const reply = new Promise((resolve, reject) => {
      worker.onmessage = event => event.data?.error ? reject(new Error('QR worker failed')) : resolve(event.data?.raw || '')
      worker.onerror = worker.onmessageerror = reject
      worker.postMessage({ data, width: w, height: h }, [data.buffer])
    })
    return await waitLiveDecode(scan, reply, 2000)
  } catch {
    // 缓冲区已转移，下一帧改在主线程重新取图。
    stopLiveScanWorker(scan)
    return ''
  }
}

async function scanLiveFrame(scan) {
  if (liveScan !== scan) return
  const { video } = scan
  try {
    if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
      let raw = ''
      if (scan.detector) {
        try {
          const codes = await waitLiveDecode(scan, scan.detector.detect(video), 1000)
          raw = codes?.[0]?.rawValue || ''
        } catch { scan.detector = null }
        if (liveScan !== scan) return
      }
      // 有些 WebView 声称支持 QR 却一直返回空数组。保留系统检测，同时隔帧尝试 jsQR。
      if (!raw && (!scan.detector || ++scan.misses % 2 === 0)) raw = await decodeLiveFrame(scan)
      if (raw && liveScan === scan) return closeLiveScan(raw)
    }
  } catch {
    // 摄像头帧在切后台或权限切换时可能暂时不可读，下一帧继续即可。
  }
  if (liveScan === scan) scan.timer = setTimeout(() => scanLiveFrame(scan), 180)
}

async function startLiveCamera(scan) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 960, max: 1280 },
      height: { ideal: 720, max: 1280 },
      frameRate: { ideal: 24, max: 30 }
    }
  })
  if (liveScan !== scan) {
    stream.getTracks().forEach(track => track.stop())
    return
  }
  scan.stream = stream
  scan.video.srcObject = stream
  await scan.video.play()
  if (liveScan !== scan) return
  $('scan-live-status').textContent = t('scan.liveHint')
  scan.hintTimer = setTimeout(() => {
    if (liveScan === scan) $('scan-live-status').textContent = t('scan.liveRetry')
  }, 6000)
  try {
    if (window.BarcodeDetector) scan.detector = new window.BarcodeDetector({ formats: ['qr_code'] })
  } catch { scan.detector = null }
  scan.canvas = document.createElement('canvas')
  scan.context = scan.canvas.getContext('2d', { willReadFrequently: true })
  if (!scan.context) throw new Error(t('scan.decodeUnsupported'))
  startLiveScanWorker(scan)
  void scanLiveFrame(scan)
}

/** 打开持续取帧的本地摄像头扫码；返回 undefined 表示当前 WebView 不支持实时摄像头。 */
async function scanPairLive() {
  if (!navigator.mediaDevices?.getUserMedia) return undefined
  const video = $('scan-live-video')
  const modal = $('modal-scan-live')
  if (!video || !modal) return undefined
  await ensureJsQR().catch(() => null)
  if (!window.jsQR) return undefined
  const camera = CAP.Plugins?.Camera
  const perm = await camera?.requestPermissions?.({ permissions: ['camera'] })
  if (perm && perm.camera !== 'granted') throw new Error(t('scan.permissionDenied'))
  if (liveScan) return ''
  modal.classList.remove('hidden')
  $('scan-live-status').textContent = t('scan.liveStarting')
  return new Promise((resolve, reject) => {
    const scan = { video, resolve, reject, misses: 0, jsFrames: 0 }
    liveScan = scan
    startLiveCamera(scan).catch(error => {
      if (liveScan === scan) closeLiveScan('', error)
    })
  })
}

/** App 内扫码优先使用实时摄像头取帧；不支持时回退到官方 Camera 拍照/相册 + jsQR。 */
async function scanPair(source, upgrade) {
  if (!CAP?.isNativePlatform?.()) {
    toast(t('scan.browserHint'), 'err')
    return
  }
  if (source === 'CAMERA') {
    try {
      const liveRaw = await scanPairLive()
      if (liveRaw === liveScanGallery) return scanPair('PHOTOS')
      if (liveRaw !== undefined) {
        if (!liveRaw) return toast(t('scan.cancelled'), 'ok')
        if (await globalThis.DshDeviceHub?.scan(liveRaw, false, upgrade)) return
        if (applyPairUrl(liveRaw)) {
          if (globalThis.DshDeviceHub?.paired()) return
          openStreams()
          refreshAll()
        } else toast(t('scan.notPair'), 'err')
        return
      }
    } catch (e) {
      const msg = String(e?.message || e || '')
      toast(/cancel/i.test(msg) ? t('scan.cancelled') : t('scan.failed', { msg }), 'err')
      return
    }
  }
  const camera = CAP.Plugins?.Camera
  if (!camera?.getPhoto) { toast(t('scan.unsupported'), 'err'); return }
  try {
    // 显式指定来源绕过 PROMPT: 小米/HyperOS 的 PROMPT 选择器会错乱(选拍照开相册/选相册开相机)
    if (source === 'CAMERA') {
      const perm = await camera.requestPermissions?.({ permissions: ['camera'] })
      if (perm && perm.camera !== 'granted') { toast(t('scan.permissionDenied'), 'err'); return }
    }
    const photo = await camera.getPhoto({
      resultType: 'dataUrl',
      source: source === 'PHOTOS' ? 'PHOTOS' : 'CAMERA',
      quality: 85,
      correctOrientation: true,
      saveToGallery: false,
    })
    if (!photo?.dataUrl) { toast(t('scan.noPhoto'), 'err'); return }
    const raw = await decodeQrDataUrl(photo.dataUrl)
    if (!raw) { toast(t('scan.noQr'), 'err'); return }
    if (await globalThis.DshDeviceHub?.scan(raw, false, upgrade)) return
    if (applyPairUrl(raw)) {
      if (globalThis.DshDeviceHub?.paired()) return
      openStreams()
      refreshAll()
    } else {
      toast(t('scan.notPair'), 'err')
    }
  } catch (e) {
    const msg = String(e?.message || e || '')
    toast(/cancel/i.test(msg) ? t('scan.cancelled') : t('scan.failed', { msg }), 'err')
  }
}

/** 系统相机/浏览器扫码后通过 dshremote:// 链接唤起 App: 这里接住并配对 */
function bindNativeLinks() {
  if (!CAP?.isNativePlatform?.()) return
  try {
    const connect = data => {
      if (data?.url && globalThis.DshDeviceHub && /[?&]device=/.test(data.url)) {
        void globalThis.DshDeviceHub.scan(data.url,true)
        return
      }
      if (!data?.url || !applyPairUrl(data.url, { confirmExisting: true })) return
      if (globalThis.DshDeviceHub?.paired()) return
      openStreams()
      void refreshAll()
    }
    let receivedLink = false
    CAP.Plugins?.App?.addListener?.('appUrlOpen', data => {
      receivedLink = true
      connect(data)
    })
    const startup = captureConnection()
    CAP.Plugins?.App?.getLaunchUrl?.().then(data => {
      if (!receivedLink && startup.valid()) connect(data)
    }).catch(() => {})
  } catch {}
}

function disableE2eeState() {
  try { window.NativeE2ee?.clear?.() } catch {}
  let changed = false, removedCurrent = false
  state.servers = state.servers.filter(server => {
    const current = server.url === state.server && serverToken(server) === state.token
    // Remove only the auto-added encrypted public address; keep its LAN sibling.
    if (server.cacheRelayOrigin && server.url === server.cacheRelayOrigin) {
      changed = true
      if (current) removedCurrent = true
      if (state.groupActive[server.group] === server.id) state.groupActive[server.group] = ''
      return false
    }
    if (server.cacheRelayOrigin || server.cacheRelayPin) {
      delete server.cacheRelayOrigin
      delete server.cacheRelayPin
      changed = true
    }
    return true
  })
  if (!changed) return
  if (removedCurrent) {
    // A legacy build without relay support has not verified a replacement.
    // Leave the choice to the user, even if other computers are reachable.
    state.server = ''
    state.token = ''
    LS.set('token', '')
    window.NativeBackground?.savePeakReminderConfig?.(JSON.stringify({ enabled:false }))
  }
  saveServers()
}

function initToken() {
  const web = window.DshWebSession
  state.token = web?.handle || LS.get('token', '')
  if (!web) loadServers()
  if (web) {
    state.server = ''
    state.token = web.handle
    doctorSessionHandoff = false
  } else {
    doctorSessionHandoff = window.DshDoctorEntry?.restoreSessionConnection?.({state,newId:newServerId,persist:()=>{LS.set('token',state.token);saveServers()}}) === true
  }
  if (globalThis.DSH_REMOTE_E2EE_DISABLED === true) disableE2eeState()
  $('token-desc').textContent = state.token ? t('token.savedLocal') : t('token.notSet')
  $('server-desc').textContent = displayServerUrl(state.server) || t('servers.defaultDesc')
}

function displayServerUrl(raw) {
  try {
    const url = new URL(raw)
    return url.origin + (url.pathname === '/' ? '' : url.pathname)
  } catch { return '' }
}

let dshControlPollPromise = null

function dshControlButtonsBusy(busy, supported = true) {
  const buttons = [$('btn-dsh-start'), $('btn-dsh-restart')].filter(Boolean)
  buttons.forEach(button => {
    button.disabled = busy || !supported
    button.classList.toggle('hidden', !supported)
  })
}

function dshControlFailureText(value) {
  const key = {
    SERVICE_NOT_FOUND: 'settings.dshErrorServiceNotFound',
    INVALID_SERVICE: 'settings.dshErrorInvalidService',
    SYSTEMCTL_NOT_FOUND: 'settings.dshErrorSystemctlNotFound',
    SYSTEMD_UNAVAILABLE: 'settings.dshErrorSystemdUnavailable',
    SERVICE_CONTROL_NOT_FOUND: 'settings.dshErrorServiceControlNotFound',
    SERVICE_DISABLED: 'settings.dshErrorServiceDisabled',
    SERVICE_STOP_TIMEOUT: 'settings.dshErrorServiceStopTimeout',
    STATUS_PARSE_FAILED: 'settings.dshErrorStatusParseFailed',
    PERMISSION_DENIED: 'settings.dshErrorPermissionDenied',
    COMMAND_TIMEOUT: 'settings.dshErrorCommandTimeout',
    COMMAND_FAILED: 'settings.dshErrorCommandFailed',
    SERVICE_FAILED: 'settings.dshErrorServiceFailed',
    SERVICE_TIMEOUT: 'settings.dshErrorServiceTimeout',
    UPSTREAM_TIMEOUT: 'settings.dshErrorUpstreamTimeout',
    EVENTS_TIMEOUT: 'settings.dshErrorEventsTimeout',
    OPERATION_NOT_FOUND: 'settings.dshErrorOperationNotFound',
    OPERATION_IN_PROGRESS: 'settings.dshErrorOperationProgress',
  }[value?.code]
  return key
    ? t(key, { service: value?.service || value?.status?.service || 'dsh-web' })
    : t('settings.dshErrorGeneric', { msg: value?.error || value?.message || value?.code || t('conn.off') })
}

function dshControlStageText(operation, step = operation) {
  const seconds = Math.max(0, Math.round(Number(step?.elapsedMs ?? operation?.elapsedMs ?? 0) / 1000))
  const action = operation?.action === 'start' ? t('settings.dshStart') : t('settings.dshRestart')
  const service = operation?.service || operation?.status?.service || 'dsh-web'
  if (step?.stage === 'queued') return t('settings.dshStageQueued')
  if (step?.stage === 'checking') return t('settings.dshStageChecking', { service })
  if (step?.stage === 'command') return t('settings.dshStageCommand', { action })
  if (step?.stage === 'waiting-service') return t('settings.dshStageWaitingService', { seconds })
  if (step?.stage === 'waiting-upstream') return t('settings.dshStageWaitingUpstream', { seconds })
  if (step?.stage === 'waiting-events') return t('settings.dshStageWaitingEvents', { seconds })
  if (step?.stage === 'complete') {
    if (operation?.code === 'ALREADY_RUNNING') return t('settings.dshAlreadyRunning', { pid: operation?.status?.mainPid || '—' })
    return t('settings.dshSuccessDetail', {
      action,
      pid: operation?.status?.mainPid || '—',
      status: operation?.upstream?.status || '—',
      seconds: Math.max(0, Math.round(Number(operation?.elapsedMs || step?.elapsedMs || 0) / 1000)),
    })
  }
  if (step?.stage === 'failed') return dshControlFailureText(operation)
  return step?.message || operation?.message || '—'
}

function renderDshControlOperation(operation) {
  const desc = $('dsh-control-desc')
  const box = $('dsh-control-steps')
  if (!desc || !box || !operation) return
  const failed = operation.stage !== 'unknown' && (operation.stage === 'failed' || operation.done && operation.ok === false)
  desc.textContent = failed ? t('settings.dshFailed', { msg: dshControlFailureText(operation) }) : dshControlStageText(operation)
  const steps = Array.isArray(operation.steps) && operation.steps.length
    ? operation.steps
    : [{ stage: operation.stage || 'queued', elapsedMs: operation.elapsedMs || 0, message: operation.message || '' }]
  box.classList.remove('hidden')
  box.innerHTML = steps.map((step, index) => {
    const current = !operation.done && index === steps.length - 1
    const isFailed = step.stage === 'failed'
    const success = step.stage === 'complete'
    const mark = isFailed ? '×' : success ? '✓' : current ? '…' : '✓'
    const cls = isFailed ? 'failed' : success ? 'success' : current ? 'current' : ''
    const detail = isFailed && operation.detail
      ? `<span class="dsh-control-step-detail">${esc(t('settings.dshErrorDetail', { detail: operation.detail }))}</span>`
      : ''
    return `<div class="dsh-control-step ${cls}"><span class="dsh-control-step-mark" aria-hidden="true">${mark}</span><span>${esc(dshControlStageText(operation, step))}</span>${detail}</div>`
  }).join('')
  dshControlButtonsBusy(!operation.done, true)
}

async function readDshControlResponse(res) {
  const text = await res.text()
  if (!text) return {}
  try { return JSON.parse(text) } catch { return { error: `HTTP ${res.status}`, detail: text.slice(0, 500) } }
}

let dshControlPollContext = null
function dshControlContext() {
  const connection = captureConnection(), url = adminApiUrl('/admin/api/dsh')
  return { ...connection, url }
}

async function pollDshControlOperation(operationId, initial, context = dshControlContext()) {
  let value = initial
  if (context.valid() && value?.done) { renderDshControlOperation(value); return value }
  const deadline = Math.min(Number(initial?.deadlineAt) || Date.now() + 60000, Date.now() + 320000)
  let failures = 0
  while (context.valid() && Date.now() < deadline) {
    renderDshControlOperation(value)
    if (value.done) return value
    await new Promise(resolvePromise => setTimeout(resolvePromise, Math.min(700 * (failures + 1), 3000)))
    if (!context.valid()) return null
    try {
      const res = await fetch(context.url + '?operation=' + encodeURIComponent(operationId), {
        headers: { authorization: 'Bearer ' + context.token }, cache: 'no-store', signal: AbortSignal.timeout(8000)
      })
      if (!context.valid()) return null
      if (res.status === 401) { authFailure(); throw Object.assign(new Error('unauthorized'), { auth: true }) }
      const next = await readDshControlResponse(res)
      if (!context.valid()) return null
      if (!res.ok) {
        if (res.status === 404 || res.status === 429 || res.status >= 500) throw new Error('gateway recovering')
        throw Object.assign(new Error(next.error || next.message || `HTTP ${res.status}`), { dshPayload: { ...next, httpStatus: res.status } })
      }
      if (next.operationId !== operationId) throw new Error('invalid operation response')
      value = next; failures = 0
      if (value.done) { renderDshControlOperation(value); return value }
    } catch (error) {
      if (!context.valid()) return null
      if (error.auth || error.dshPayload) throw error
      failures++
      value = { ...value, done: false, stage: 'recovering', message: t('settings.dshRecovering') }
    }
  }
  return context.valid() ? { ...value, done: true, ok: false, stage: 'unknown', code: 'RESULT_UNKNOWN', message: t('settings.dshResultUnknown') } : null
}

function renderDshControlStatus(value) {
  const desc = $('dsh-control-desc')
  const box = $('dsh-control-steps')
  if (!desc || !value) return
  if (value.supported === false) {
    desc.textContent = value.code ? dshControlFailureText(value) : value.message || t('settings.dshUnsupported')
    dshControlButtonsBusy(false, false)
    return
  }
  if (value.ok === false) {
    desc.textContent = t('settings.dshStatusFailed', { msg: dshControlFailureText(value) })
    dshControlButtonsBusy(false, false)
    return
  }
  dshControlButtonsBusy(false, true)
  $('btn-dsh-start').disabled = value.running === true || value.canStart === false
  $('btn-dsh-restart').disabled = value.canRestart === false || value.running === false
  if (box && !dshControlPollPromise) box.classList.add('hidden')
  if (value.canStart === false && value.code) { desc.textContent=dshControlFailureText(value); return }
  const service = value.service || 'dsh-web'
  const serviceState = `${value.activeState || value.state || 'unknown'}/${value.subState || 'unknown'}`
  desc.textContent = value.running
    ? t('settings.dshRunningDetail', { service, pid: value.mainPid || '—', state: serviceState })
    : t('settings.dshStoppedDetail', { service, state: serviceState })
}

async function loadDshControl() {
  if (!state.token || !$('dsh-control-desc')) return
  if (dshControlPollPromise && dshControlPollContext?.valid()) return
  state.controlTarget = null
  dshControlButtonsBusy(true)
  const context = dshControlContext()
  state.controlRead = context
  const valid = () => context.valid() && state.controlRead === context
  if (activeGatewayCapability('dshLifecycle') === false) {
    renderDshControlStatus({
      supported: false,
      message: activeGatewayHealth()?.dshControl?.message || t('settings.dshUnsupported')
    })
    return
  }
  try {
    const res = await fetch(context.url, { headers: { authorization: 'Bearer ' + context.token }, cache: 'no-store', signal: AbortSignal.timeout(8000) })
    if (!valid()) return
    if (res.status === 401) return authFailure()
    const value = await readDshControlResponse(res)
    if (!valid()) return
    if (!res.ok) throw Object.assign(new Error(value.error || value.message || `HTTP ${res.status}`), { dshPayload: value })
    if (dshControlPollPromise && dshControlPollContext?.valid()) return
    renderDshControlStatus(value)
    if (value.supported !== false && value.ok !== false) {
      state.controlTarget = context
      const desc = $('dsh-control-desc')
      desc.textContent = (context.server ? new URL(context.url).host : location.host) + ' · ' + desc.textContent
    }
    if (value.operation?.operationId && !value.operation.done) {
      dshControlPollContext = context
      const job = pollDshControlOperation(value.operation.operationId, value.operation, context)
        .then(result => { if (context.valid() && result) renderDshControlOperation(result) })
        .catch(error => {
          if (context.valid() && !error?.auth) $('dsh-control-desc').textContent = t('settings.dshFailed', { msg: error?.dshPayload ? dshControlFailureText(error.dshPayload) : t('settings.dshResultUnknown') })
        })
        .finally(() => { if (dshControlPollPromise === job) { dshControlPollPromise = null; if (context.valid()) void loadDshControl() } })
      dshControlPollPromise = job
    }
  } catch (error) {
    if (!valid()) return
    state.controlTarget = null
    dshControlButtonsBusy(true)
    $('dsh-control-desc').textContent = t('settings.dshStatusFailed', { msg: error?.dshPayload ? dshControlFailureText(error.dshPayload) : t('conn.off') })
  }
}

function resetDshControlTarget() {
  state.controlRead = state.controlTarget = null
  dshControlPollContext = dshControlPollPromise = null
  dshControlButtonsBusy(true)
  const desc = $('dsh-control-desc')
  if (desc) desc.textContent = t(state.token ? 'settings.dshControlProbing' : 'token.notSetHint')
  const steps = $('dsh-control-steps')
  steps?.classList.add('hidden')
  steps?.replaceChildren?.()
  const owner = captureConnection()
  if (owner.token) queueMicrotask(() => { if (owner.valid()) void loadDshControl() })
}

async function controlDsh(action) {
  if (dshControlPollPromise && dshControlPollContext?.valid()) return
  const context = state.controlTarget
  if (!context?.valid()) return
  const requestId = uuid()
  let release
  const busy = new Promise(resolve => { release = resolve })
  dshControlPollPromise = busy; dshControlPollContext = context
  const label = action === 'start' ? t('settings.dshStart') : t('settings.dshRestart')
  dshControlButtonsBusy(true, true)
  renderDshControlOperation({ action, service: 'dsh-web', accepted: true, done: false, stage: 'queued', elapsedMs: 0, steps: [] })
  try {
    let res
    try { res = await fetch(context.url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + context.token, 'content-type': 'application/json' },
      body: JSON.stringify({ action, requestId }), signal: AbortSignal.timeout(8000),
    }) } catch {
      if (!context.valid()) return
      const recovered = await pollDshControlOperation(requestId, { action, done: false, deadlineAt: Date.now() + 60000 }, context)
      if (context.valid() && recovered) renderDshControlOperation(recovered)
      return
    }
    if (!context.valid()) return
    if (res.status === 401) return authFailure()
    let v = await readDshControlResponse(res)
    if (!context.valid()) return
    if (res.status === 409 && v.operation?.operationId) v = v.operation
    else if (!res.ok) throw Object.assign(new Error(v.error || v.message || `HTTP ${res.status}`), { dshPayload: { ...v, httpStatus: res.status } })

    if (v.accepted && v.operationId) {
      v = await pollDshControlOperation(v.operationId, v, context)
      if (!context.valid() || !v) return
      if (v.stage === 'unknown') { renderDshControlOperation(v); return }
      if (!v.ok) throw Object.assign(new Error(dshControlFailureText(v)), { dshPayload: v })
      renderDshControlOperation(v)
      toast(dshControlStageText(v), 'ok')
      return
    }

    // 兼容旧网关：它会在单个 POST 中直接返回最终状态。
    if (v.ok === false) throw Object.assign(new Error(v.error || v.message || `HTTP ${res.status}`), { dshPayload: v })
    renderDshControlStatus(v)
    toast(t('settings.dshStarted', { action: label }), 'ok')
  } catch (error) {
    if (!context.valid()) return
    if (error?.auth) return
    const payload = error?.dshPayload
    const message = payload ? dshControlFailureText(payload) : t('settings.dshResultUnknown')
    if (payload) renderDshControlOperation({ action, service: payload.service || 'dsh-web', done: true, ok: false, stage: 'failed', steps: payload.steps || [], ...payload })
    else $('dsh-control-desc').textContent = t('settings.dshFailed', { msg: message })
    toast(t('settings.dshFailed', { msg: message }), 'err')
  } finally {
    release()
    if (dshControlPollPromise === busy) { dshControlPollPromise = null; if (context.valid()) void loadDshControl() }
  }
}

function renderLangBtn() {
  const btn = $('btn-lang')
  if (btn) btn.textContent = I18N.lang === 'zh' ? 'EN' : '中文'
}

const THEME_META = [
  { id: 'default', sw: ['#0D1117', '#21262D', '#58A6FF'] },
  { id: 'dark', sw: ['#161316', '#302323', '#FFB86B'] },
  { id: 'light', sw: ['#F5F7F8', '#FFFFFF', '#176B87'] },
  { id: 'neutral', sw: ['#EEF1E8', '#FAFBF6', '#47643C'] },
  { id: 'mono', sw: ['#050505', '#333333', '#F5F5F5'] },
  { id: 'fish', sw: ['#EAF6FF', '#FFFFFF', '#2F52D0'] },
  { id: 'penguin', sw: ['#EDF3FA', '#FFFFFF', '#2B6CB0'] },
  { id: 'penguin-night', sw: ['#10151B', '#1A222C', '#F2C230'] },
  { id: 'bocchi', sw: ['#FFD9E8', '#FFFFFF', '#D0105A'] },
  { id: 'nijika', sw: ['#FFF3D5', '#FFFFFF', '#94600C'] },
  { id: 'ryo', sw: ['#E9F1FA', '#FFFFFF', '#315D91'] },
  { id: 'kita', sw: ['#FFE9E5', '#FFFFFF', '#B6373C'] },
  { id: 'penguin-logistics', sw: ['#12161B', '#1D252E', '#E9B66F'] },
  { id: 'miku', sw: ['#F3FFFC', '#FFFFFF', '#126D69'] }
]

function renderThemeBtn() {
  const btn = $('btn-theme')
  if (btn) btn.textContent = window.DSHTheme.currentSkin?.()?.name || t('theme.' + window.DSHTheme.get())
  if ($('more-theme')) $('more-theme').textContent = btn?.textContent || ''
}
window.addEventListener('dsh-theme-change', renderThemeBtn)

function openThemePanel(companion) {
  window.DSHTheme.openPicker({
    companion,
    themes: THEME_META, label: id => t('theme.' + id), lang: I18N.lang,
    onSelect: id => { window.DSHTheme.set(id); renderThemeBtn() }
  })
}

function openDonateModal() {
  const m = $('modal-donate')
  if (m) m.classList.remove('hidden')
}


function bindSessionDialogs() {
  if (typeof ResizeObserver !== 'undefined') {
    const wrap=$('composer-wrap')
    const observer=new ResizeObserver(()=>{
      if(!wrap.classList.contains('fs'))document.documentElement.style.setProperty('--composer-height', wrap.getBoundingClientRect().height+'px')
      if(document.body.classList.contains('in-session'))document.documentElement.style.setProperty('--composer-top', $('session-sub').getBoundingClientRect().bottom+'px')
    })
    observer.observe(wrap)
    observer.observe($('session-head'))
    observer.observe($('session-sub'))
    const history = $('history')
    new ResizeObserver(() => {
      if (history.clientHeight && !conversationView?.paused) {
        conversationView?.resizeViewport()
        updateRail()
      }
    }).observe(history)
  }
  const actions=$('session-actions'), info=$('session-info');
  $('btn-session-more').addEventListener('click',()=>{if(typeof refreshSessionAdminActions === 'function')refreshSessionAdminActions();actions.showModal()});
  actions.addEventListener('click',e=>{if(e.target===actions)actions.close();else if(e.target.closest('button'))actions.close()},true);
  let origin
  const openInfo = () => {
    const session = state.byId.get(state.current)
    if (!session) return
    origin = { connection: captureConnection(), sessionId: state.current, history: state.history, path: session.cwd }
    const workspace = workspaceForSession(session)
    const path = session.cwd || t('session.noWorkspace')
    $('session-info-name').textContent = titleOf(session)
    $('session-info-origin').textContent = sessionOrigin(session)
    $('session-info-path').textContent = path
    $('session-path-open').querySelector('bdi').textContent = path
    $('session-path-open').disabled = !session.cwd || !workspace || !fsPathInside(session.cwd, workspace.path)
    $('session-info-id').textContent = session.sessionId
    $('session-id-copy').setAttribute('aria-label', bcText('复制会话 ID', 'Copy conversation ID'))
    $('session-path-copy').disabled = $('btn-copy-session-workspace').disabled = !session.cwd
    info.querySelector('[data-session-dialog-close]').setAttribute('aria-label', t('modal.close'))
    info.showModal()
  }
  const current = () => info.open && origin?.connection.valid() && origin.sessionId === state.current &&
    origin.history === state.history && state.byId.get(state.current)?.cwd === origin.path
  $('session-path-open').addEventListener('click', () => {
    if (!current()) return info.close()
    const workspace = workspaceForSession(state.byId.get(origin.sessionId))
    if (!workspace || !fsPathInside(origin.path, workspace.path)) return
    info.close()
    openWorkspaceFiles(workspace.workspaceId, origin)
  })
  $('session-title').addEventListener('click',openInfo);
  $('session-sub').addEventListener('click',openInfo);
  $('btn-session-info').addEventListener('click',openInfo);
  info.addEventListener('click',e=>{if(e.target===info||e.target.closest('[data-session-dialog-close]'))info.close()});
  for (const id of ['session-id-copy', 'session-path-copy', 'btn-copy-session-workspace']) {
    $(id).addEventListener('click', async () => {
      if (!current()) return info.close()
      const value = id === 'session-id-copy' ? origin.sessionId : origin.path
      if (value && await copyText(value)) toast(t('feedback.copied'), 'ok')
    })
  }
}

function bindUi() {
  bindSessionDialogs()
  renderLangBtn()
  renderThemeBtn()
  $('btn-lang').addEventListener('click', () => {
    I18N.setLang(I18N.lang === 'zh' ? 'en' : 'zh')
    syncFloatingAppearance()
    renderLangBtn()
    renderThemeBtn()
    renderUpdateExpandBtn()
    renderServers()
    renderSessions()
    renderWorkbench()
    renderAnnouncementBoard()
    renderPending(); renderQueue(); renderJobs()
    updateConn()
    if (state.modelSettings.status === 'ready' || state.modelSettings.status === 'error' || state.modelSettings.status === 'loading') renderModelSettings()
    if (state.current) { renderSessionTitle(); renderSessionSub(); renderSessionCards(); renderHistory(true) }
    else renderModelMenu()
    loadLocalVersion()
    if (typeof updateBcControlLabels === 'function') updateBcControlLabels()
    if (typeof updateTurnDiffSettingLabel === 'function') updateTurnDiffSettingLabel()
    if (state.current && typeof refreshPlanReview === 'function') refreshPlanReview()
    if (state.hostInfo) $('host-desc').textContent = hostDescriptionText(state.hostInfo)
    $('token-desc').textContent = state.token ? t('token.savedLocal') : t('token.notSet')
  })
  $('btn-theme').addEventListener('click', () => openThemePanel())
  $('donate-close').addEventListener('click', () => $('modal-donate').classList.add('hidden'))
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-donate-open]')) openDonateModal()
  })
  // 更新内容弹窗
  $('notes-close').addEventListener('click', closeNotesModal)
  $('notes-prev').addEventListener('click', () => scrollNotes(-1))
  $('notes-next').addEventListener('click', () => scrollNotes(1))
  $('notes-pages').addEventListener('scroll', updateNotesPage)
  $('modal-notes').addEventListener('click', (e) => { if (e.target === $('modal-notes')) closeNotesModal() })
  renderServers()
  // 底部导航
  document.querySelectorAll('.nav-btn').forEach(b =>
    b.addEventListener('click', () => showView(b.dataset.view)))
  $('btn-host-schedule')?.addEventListener('click', () => showView('view-schedule'))
  $('phone-schedule-head')?.querySelector('button').addEventListener('click', backSchedulePage)
  $('overview-primary-action').addEventListener('click', () => {
    const button = $('overview-primary-action')
    const action = button.dataset.overviewAction
    if (action === 'session' && button.dataset.overviewSession) return openSession(button.dataset.overviewSession)
    if (action === 'new') return newSession()
    if (action === 'settings') return showView('view-settings')
    if (action === 'refresh') return openStreams(true)
    const first = document.querySelector('.overview-attention-item')
    if (first) {
      first.scrollIntoView({ behavior: 'smooth', block: 'center' })
      if (first.matches('button')) first.focus({ preventScroll: true })
    }
  })
  // 会话列表点击与键盘激活共享目标。
  $('session-list').addEventListener('keydown', event => {
    const card = event.target.closest('[data-session-swipe]')
    if (card && event.target === card && ['Enter', ' '].includes(event.key)) {
      event.preventDefault()
      if (!globalThis.DshDeviceHub?.openCachedRow?.(card.dataset.id)) void openSession(card.dataset.id)
    }
  })
  $('session-list').addEventListener('click', (e) => {
    if (swipeSuppressClickUntil > Date.now()) { swipeSuppressClickUntil = 0; return }
    if (e.target.closest('[data-archived-toggle]')) {
      LS.set('showArchivedV1', LS.get('showArchivedV1', '0') === '1' ? '0' : '1')
      renderSessions()
      return
    }
    const archive = e.target.closest('[data-archive-session]')
    if (archive) {
      e.stopPropagation()
      archiveSession(archive.dataset.archiveSession)
      return
    }
    const unarchive = e.target.closest('[data-unarchive-session]')
    if (unarchive) {
      e.stopPropagation()
      if (typeof unarchiveSessionFromList === 'function') void unarchiveSessionFromList(unarchive.dataset.unarchiveSession)
      return
    }
    const swipeRow = e.target.closest('[data-session-swipe]')
    if (swipeRow?.classList.contains('revealed')) {
      swipeRow.classList.remove('revealed')
      return
    }
    const card = e.target.closest('[data-id]')
    if (card && !globalThis.DshDeviceHub?.openCachedRow?.(card.dataset.id)) openSession(card.dataset.id)
  })
  bindSessionSwipe()
  $('wb-toggle').addEventListener('click', () => {
    if (!state.wb?.bound) return
    state.wbOpen = !state.wbOpen
    renderWorkbench()
  })
  $('wb-panel').addEventListener('click', (e) => {
    const archive = e.target.closest('[data-archive-session]')
    if (archive) {
      e.stopPropagation()
      archiveSession(archive.dataset.archiveSession)
      return
    }
    const newButton = e.target.closest('[data-wb-new]')
    if (newButton) {
      void newSession(newButton.dataset.wbNew)
      return
    }
    const head = e.target.closest('.wb-project-head')
    if (head) {
      const project = head.closest('[data-wb-project]')
      const id = project?.dataset.wbProject
      if (id) { state.wbOpenProjects[id] = !state.wbOpenProjects[id]; renderWorkbench() }
      return
    }
    const session = e.target.closest('[data-wb-session]')
    if (session) openSession(session.dataset.wbSession)
  })
  $('btn-back').addEventListener('click', () => { void closeSession() })
  $('btn-stats').addEventListener('click', () => { renderSessionCards(); $('modal-stats').classList.remove('hidden') })
  $('btn-insights').addEventListener('click', () => openInsights())
  $('context-ring')?.addEventListener('click', () => { if (contextUsage()) void openInsights('context', true) })
  $('stats-close').addEventListener('click', () => $('modal-stats').classList.add('hidden'))
  $('conn-badge').addEventListener('click', () => {
    if (window.DshWorkflow?.isMounted()) return window.DshWorkflow.connectionDetails()
    toast(t('common.refreshing'))
    openStreams()
    void refreshAll()
  })
  window.DshExtensions?.bindShortcuts({ trigger: $('btn-plugin-shortcuts'), menu: $('plugin-shortcuts-menu'),
    config: () => optionalPluginConfig(), connected: () => !!state.token, hasSession: () => !!state.current,
    beforeOpen: () => { closeGroupDrawer({ restoreFocus: false }) },
    open: route => {
      if (route === 'context') void openInsights('context', true)
      else if (route === 'files' || route === 'schedule') showView('view-' + route)
      else if (route?.preset) {
        const preset = readPresets().find(p => p.id === route.preset)
        const input = $('composer-input')
        if (!preset || !state.current || $('view-session').classList.contains('hidden') || input.disabled || input.readOnly) return
        input.setRangeText(preset.text, input.selectionStart, input.selectionEnd, 'end')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.focus()
      } else showView('view-plugins', route)
    },
    canInsert: () => !!state.current && !$('view-session').classList.contains('hidden') && !$('composer-input').disabled && !$('composer-input').readOnly })
  $('overview-refresh').addEventListener('click', () => {
    toast(t('common.refreshing'))
    startOverviewDetection(true)
    void Promise.all([refreshAll(), checkAnnouncements()])
  })
  // 反馈
  $('home-doctor').addEventListener('click', openDoctor)
  $('fb-cancel').addEventListener('click', closeFeedbackModal)
  $('fb-submit').addEventListener('click', submitFeedback)
  $('fb-msg').addEventListener('input', updateFeedbackLength)
  $('fb-copy-draft').addEventListener('click', async () => { const ok = await copyText($('fb-msg').value); toast(I18N.lang === 'en' ? (ok ? 'Copied' : 'Copy failed') : (ok ? '已复制全文' : '复制失败，请重试'), ok ? 'ok' : 'err') })
  $('fb-include-diagnostics').addEventListener('change',()=>{void loadCrashPreview()})
  $('fb-include-crashes').addEventListener('change',()=>{void loadCrashPreview()})
  $('feedback-success-confirm').addEventListener('click', closeFeedbackSuccess)
  $('modal-feedback-success').addEventListener('click', (e) => {
    if (e.target === $('modal-feedback-success')) closeFeedbackSuccess()
  })
  document.querySelectorAll('#fb-chips .fb-chip').forEach(btn =>
    btn.addEventListener('click', () => {
      state.feedbackType = btn.dataset.fbType
      document.querySelectorAll('#fb-chips .fb-chip').forEach(b => b.classList.toggle('current', b === btn))
    }))
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modal-feedback-success').classList.contains('hidden')) closeFeedbackSuccess()
    else if (e.key === 'Escape' && isAppVersionWarningOpen()) closeAppVersionWarning(false)
  })
  $('btn-new-session').addEventListener('click', newSession)
  const workspaceActions = $('session-workspace-actions')
  document.addEventListener('click', event => {
    if (workspaceActions.open && (!workspaceActions.contains(event.target) || event.target.closest('button'))) {
      workspaceActions.open = false
    }
  })
  workspaceActions.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !workspaceActions.open) return
    workspaceActions.open = false
    workspaceActions.querySelector('summary').focus()
  })
  $('session-workspace-filter').addEventListener('change', (e) => {
    globalThis.DshDeviceHub?.filterChanged()
    state.workspaceFilter = e.target.value
    if (state.workspaceFilter) LS.set('workspaceFilterV1', state.workspaceFilter)
    else LS.del('workspaceFilterV1')
    renderWorkspaceNavigation()
    renderSessions()
  })
  $('session-workspace-files').addEventListener('click', () => openWorkspaceFiles(state.workspaceFilter))
  $('new-session-workspace').addEventListener('change', (e) => renderNewSessionWorkspace(e.target.value))
  $('new-session-cancel').addEventListener('click', closeNewSessionModal)
  $('new-session-create').addEventListener('click', createSessionInWorkspace)
  $('modal-new-session').addEventListener('click', (e) => { if (e.target === $('modal-new-session')) closeNewSessionModal() })
  $('btn-new-workspace').addEventListener('click', openWorkspaceModal)
  $('session-sort')?.addEventListener('change', (e) => {
    state.sessionSort = e.target.value === 'workspace' ? 'workspace' : 'time'
    LS.set('sessionSort', state.sessionSort)
    // "By time" is a cross-workspace view: a workspace filter left over from an
    // earlier create must not silently narrow it.
    if (state.sessionSort === 'time' && state.workspaceFilter) {
      state.workspaceFilter = ''
      LS.del('workspaceFilterV1')
      renderWorkspaceNavigation()
    }
    renderSessions()
  })
  $('fs-workspace').addEventListener('change', (e) => {
    const rootMatch = /^__fs_root__:(\d+)$/.exec(e.target.value)
    if (rootMatch) {
      state.fs.rootIndex = Math.min(Number(rootMatch[1]), Math.max(0, state.fs.roots.length - 1))
      state.fs.workspaceId = ''
    } else {
      state.fs.rootIndex = 0
      state.fs.workspaceId = e.target.value
    }
    if (state.fs.workspaceId) LS.set('fsWorkspaceIdV1', state.fs.workspaceId)
    else LS.del('fsWorkspaceIdV1')
    state.fs.loaded = false
    const workspace = workspaceById(state.fs.workspaceId)
    const rootPath = !workspace && rootMatch ? state.fs.roots[state.fs.rootIndex] : null
    loadFs(workspace?.path || rootPath || null, { resetRoot: true })
  })
  $('file-preview-close').addEventListener('click', closeFsPreview)
  $('file-preview-done').addEventListener('click', closeFsPreview)
  $('file-preview-source-tab').addEventListener('click', () => showFsPreviewMode('source'))
  $('file-preview-rendered-tab').addEventListener('click', () => showFsPreviewMode('rendered'))
  $('file-preview-download').addEventListener('click', () => {
    const preview = state.fs.preview
    if (preview?.path && preview?.name) downloadFsPath(preview.path, preview.name)
  })
  $('modal-file-preview').addEventListener('click', (e) => { if (e.target === $('modal-file-preview')) closeFsPreview() })
  $('btn-cancel').addEventListener('click', cancelSession)
  $('btn-rename-session').addEventListener('click', () => renameSession())
  $('btn-archive-session').addEventListener('click', () => archiveSession(state.current))
  $('rename-cancel').addEventListener('click', closeRenameSession)
  $('rename-confirm').addEventListener('click', confirmRenameSession)
  $('rename-session-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) confirmRenameSession() })
  $('modal-rename').addEventListener('click', e => { if (e.target === $('modal-rename')) closeRenameSession() })
  bindComposerSend($('btn-send'))
  bindComposerSend($('btn-fs-send'))
  $('btn-plus').addEventListener('click', toggleComposerMenu)
  $('btn-image').addEventListener('click', toggleComposerImageMenu)
  state.composerFiles = window.DshChatFiles?.bindComposer?.({
    button: $('btn-chat-file'), input: $('composer-file-input'), list: $('composer-files'),
    allowed: () => !!state.current && !!state.token && state.byId.get(state.current)?.origin !== 'subagent' && activeGatewayCapability('chatFileUpload') === true,
    capture: () => {
      const connection = captureConnection(), sessionId = state.current
      const fileLimit = activeGatewayHealth({ allowStale: true })?.capabilities?.chatFileUploadMaxBytes
      return { ...connection, sessionId, fileLimit, headers: fsHeaders(), valid: () => connection.valid() && state.current === sessionId }
    },
    notice: toast, onPick: toggleComposerImageMenu,
  })
  $('composer-image-menu').addEventListener('click', (e) => {
    const option = e.target.closest('[data-image-source]')
    if (!option) return
    $('composer-image-menu').classList.add('hidden')
    $('btn-image').classList.remove('active')
    captureComposerImage(option.dataset.imageSource)
  })
  $('composer-attachments').addEventListener('click', (e) => {
    const button = e.target.closest('[data-remove-image]')
    if (button) removeComposerImage(button.dataset.removeImage)
  })
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#composer-image-menu, #btn-image')) {
      $('composer-image-menu')?.classList.add('hidden')
      $('btn-image')?.classList.remove('active')
    }
  })
  $('composer-menu').addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-cmd]')
    if (chip) {
      const command = String(chip.dataset.cmd || '').replace(/^\/+/, '')
      hideComposerMenu()
      if (command === 'goal' && document.body.classList.contains('phone-portrait')) {
        openGoalModal(goalOf(state.byId.get(state.current)))
      } else insertMenuCommand(command)
      return
    }
    const preset = e.target.closest('[data-preset]')
    if (preset) {
      const found = readPresets().find(x => x.id === preset.dataset.preset)
      if (found) {
        const input = $('composer-input')
        input.value = found.text
        input.focus()
        autosize(input)
      }
      hideComposerMenu()
    }
  })
  $('btn-model-refresh').addEventListener('click', loadSessionModels)
  const input = $('composer-input')
  input.addEventListener('input', () => autosize(input))
  window.DshSlashSuggestions?.mount({
    input, t,
    panel: $('composer-command-list'), chipClass: 'menu-chip', chipAttribute: 'data-cmd',
    context() {
      const connection = captureConnection(), sessionId = state.current, history = state.history
      if (!sessionId || state.byId.get(sessionId)?.origin === 'subagent') return null
      return {
        sessionId, url: path => connection.server + path,
        headers: { authorization: 'Bearer ' + connection.token, ...clientIdHeaders() },
        valid: () => connection.valid() && state.current === sessionId && state.history === history,
      }
    },
    readSkills: sessionId => rpc('skills.list', { sessionId }, 5000),
  })
  $('btn-fs-toggle').addEventListener('click', () => setComposerFullscreen(!$('composer-wrap').classList.contains('fs')))
  bindComposerFullscreenGesture()
  updateComposerFullscreenButton()
  input.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.key !== 'Enter' || e.isComposing || composerTools?.keydown(e)) return
    if (isMobileDevice() && mobileEnterAction() !== 'send') return
    if (!e.shiftKey) { e.preventDefault(); sendMessage() }
  })

  // 审批
  $('approval-allow').addEventListener('click', () => {
    const a = state.approvalModal
    if (a) { approveApproval(a.approvalId, true); $('modal-approval').classList.add('hidden') }
  })
  $('approval-reject').addEventListener('click', () => {
    const a = state.approvalModal
    if (a) { approveApproval(a.approvalId, false); $('modal-approval').classList.add('hidden') }
  })
  // 提问
  $('question-submit').addEventListener('click', submitQuestion)
  $('question-later').addEventListener('click', () => $('modal-question').classList.add('hidden'))
  window.visualViewport?.addEventListener('resize', fitQuestionViewport)
  window.visualViewport?.addEventListener('scroll', fitQuestionViewport)
  // goal
  $('goal-close').addEventListener('click', () => $('modal-goal').classList.add('hidden'))
  $('goal-edit').addEventListener('click', submitGoalEdit)
  $('workspace-cancel').addEventListener('click', closeWorkspaceModal)
  $('workspace-create').addEventListener('click', createWorkspace)
  $('workspace-create-only').addEventListener('click', createWorkspace)
  $('drawer-new-workspace').addEventListener('click', () => openWorkspaceModal('drawer'))
  $('workspace-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') createWorkspace() })
  $('modal-workspace').addEventListener('click', (e) => { if (e.target === $('modal-workspace')) closeWorkspaceModal() })
  $('archive-dismiss').addEventListener('click', closeArchiveConfirm)
  $('archive-cancel').addEventListener('click', closeArchiveConfirm)
  $('archive-confirm').addEventListener('click', confirmArchiveSession)
  $('modal-archive').addEventListener('click', (e) => { if (e.target === $('modal-archive')) closeArchiveConfirm() })
  $('announcement-prev').addEventListener('click', () => showAnnouncementAt(state.announcementIndex - 1))
  $('announcement-next').addEventListener('click', () => showAnnouncementAt(state.announcementIndex + 1))
  $('announcement-later').addEventListener('click', () => closeAnnouncement(false))
  $('announcement-confirm').addEventListener('click', () => closeAnnouncement(true))
  $('announcement-poll-options').addEventListener('change', saveAnnouncementDraft)
  $('announcement-poll-options').addEventListener('input', saveAnnouncementDraft)
  $('announcement-poll-submit').addEventListener('click', submitAnnouncementVote)
  $('modal-announcement').addEventListener('click', (e) => {
    if (e.target === $('modal-announcement') && !state.announcementItems.some(item => item.force)) closeAnnouncement(false)
  })
  $('announcement-history-close').addEventListener('click', closeAnnouncementHistory)
  $('announcement-history-list').addEventListener('click', (e) => {
    const button = e.target.closest('[data-announcement-poll]')
    if (!button) return
    const item = readAnnouncementHistory().find(entry => entry.id === button.dataset.announcementPoll)
    if (item?.poll) { closeAnnouncementHistory(); openAnnouncementModal(item) }
  })
  $('modal-announcement-history').addEventListener('click', (e) => {
    if (e.target === $('modal-announcement-history')) closeAnnouncementHistory()
  })
  $('overview-announcement-history').addEventListener('click', openAnnouncementHistory)
  $('overview-announcement-list').addEventListener('click', (e) => {
    const button = e.target.closest('[data-home-announcement]')
    if (!button) return
    const item = announcementBoardItems().find(entry => entry.id === button.dataset.homeAnnouncement)
    if (item) openAnnouncementModal(item)
  })
  // 设置
  $('view-settings').addEventListener('click', (e) => {
    const group = e.target.closest('[data-settings-group]')
    if (group) { showSettingsPage(group.dataset.settingsGroup); return }
    if (e.target.closest('[data-settings-back]')) { backSettingsPage(); return }
  })
  $('btn-model-settings-refresh')?.addEventListener('click', () => loadModelSettings(true))
  $('btn-model-settings-open')?.addEventListener('click', openModelConfigDocument)
  $('model-settings-list')?.addEventListener('click', handleModelSettingsClick)
  $('model-settings-list')?.addEventListener('input', handleModelSettingsInput)
  $('first-pair-scan').addEventListener('click', () => scanPair('CAMERA'))
  $('first-pair-album').addEventListener('click', () => scanPair('PHOTOS'))
  $('first-pair-more').addEventListener('click', () => { showView('view-settings'); showSettingsPage('servers') })
  $('btn-scan-camera').addEventListener('click', () => scanPair('CAMERA'))
  $('btn-scan-gallery').addEventListener('click', () => scanPair('PHOTOS'))
  $('scan-live-cancel')?.addEventListener('click', () => closeLiveScan(''))
  $('scan-live-gallery')?.addEventListener('click', () => closeLiveScan(liveScanGallery))
  $('modal-scan-live')?.addEventListener('click', e => { if (e.target === $('modal-scan-live')) closeLiveScan('') })
  if (window.DshWebSession) {
    $('btn-change-token').removeAttribute('data-i18n')
    $('btn-change-token').textContent = '退出登录'
    $('token-desc').textContent = '浏览器会话'
  }
  $('btn-change-token').addEventListener('click', () => {
    if (window.DshWebSession) return window.DshWebSession.logout()
    const input = prompt(t('token.prompt'), state.token)
    if (input && setCurrentAccessToken(input)) { $('token-desc').textContent = t('token.saved'); toast(t('token.savedReconnect'), 'ok'); openStreams(); refreshAll(); syncBgConfig() }
  })
  $('btn-server-speed').addEventListener('click', () => checkAddresses(state.activeGroup))
  $('btn-server-add').addEventListener('click', addServer)
  window.DshLanDiscovery?.mount($('btn-lan-discover'), result => {
    const url = new URL('dshremote://pair')
    url.searchParams.set('server', result.server); url.searchParams.set('token', result.token)
    if (result.hostId) url.searchParams.set('hostId', result.hostId)
    if (!applyPairUrl(url.href)) return toast(t('send.failed'), 'err')
    const server = state.servers.find(entry => entry.url === result.server && entry.token === result.token)
    if (server) { server.note = String(result.name || '').slice(0, 40); saveServers(); renderServers() }
    openStreams(); toast(t('scan.paired', { count: state.lastPairCount }), 'ok')
  })
  $('btn-group-add').addEventListener('click', addGroup)
  $('host-add-target').addEventListener('click', event => {
    event.stopPropagation()
    const addresses = $('workflow-settings-servers-local')
    if (addresses) addresses.open = true
    $('group-select-btn').focus()
    if ($('group-select-menu').classList.contains('hidden')) toggleGroupMenu()
  })
  $('host-filter').addEventListener('input', filterHostGroups)
  $('group-select').addEventListener('keydown', e => {
    if (e.key !== 'Escape' || $('group-select-menu').classList.contains('hidden')) return
    e.stopPropagation()
    closeGroupMenu()
    $('group-select-btn').focus()
  })
  $('group-select').addEventListener('focusout', e => {
    if (!e.currentTarget.contains(e.relatedTarget)) closeGroupMenu()
  })
  $('group-select-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleGroupMenu() })
  $('group-drawer-trigger').addEventListener('click', () => { groupDrawerOpen() ? closeGroupDrawer() : openGroupDrawer() })
  bindNavigationSwipe()
  $('session-drawer-trigger').addEventListener('click', event => openGroupDrawer(event.currentTarget))
  $('btn-quick-operations').addEventListener('click', () => {
    if (window.DshWorkflow?.isMounted()) void window.DshWorkflow.showOperations()
    else showView('view-activity')
  })
  $('group-drawer-close').addEventListener('click', () => closeGroupDrawer())
  $('group-drawer-backdrop').addEventListener('click', () => closeGroupDrawer())
  $('group-drawer-collapse').addEventListener('click', backGroupDrawer)
  $('group-drawer-shortcut-options').addEventListener('change', (event) => {
    const checkbox = event.target.closest('input[data-drawer-shortcut-setting]')
    if (!checkbox) return
    const hidden = readGroupDrawerHiddenShortcuts()
    const key = checkbox.dataset.drawerShortcutSetting
    if (checkbox.checked) hidden.delete(key)
    else hidden.add(key)
    if (!saveGroupDrawerShortcuts(hidden)) checkbox.checked = !checkbox.checked
  })
  $('group-drawer-reset-shortcuts').addEventListener('click', () => {
    if (saveGroupDrawerShortcuts(new Set())) renderGroupDrawerEditor()
  })
  $('session-open-drawer').addEventListener('click', () => {
    $('session-actions').close()
    $('btn-session-more').focus({ preventScroll: true })
    openGroupDrawer()
  })
  $('group-drawer-host').addEventListener('click', () => {
    closeGroupDrawer({ restoreFocus: false })
    showView('view-settings')
    showSettingsPage('servers')
  })
  $('drawer-computer').addEventListener('click', () => setGroupDrawerPanel('groups'))
  $('drawer-workspace-files').addEventListener('click', () => setGroupDrawerPanel('files'))
  $('group-drawer').addEventListener('click', (event) => {
    const target = event.target.closest('[data-drawer-open-panel], [data-drawer-view], [data-drawer-setting], [data-drawer-session]')
    if (!target) return
    const { drawerOpenPanel, drawerView, drawerSetting, drawerSession } = target.dataset
    if (drawerOpenPanel) {
      setGroupDrawerPanel($('group-drawer').dataset.panel === drawerOpenPanel ? '' : drawerOpenPanel)
    } else if (drawerSetting && SETTINGS_GROUPS.includes(drawerSetting)) {
      const origin = rememberDrawerSettings()
      showView('view-settings')
      drawerSettingsReturn = origin
      showSettingsPage(drawerSetting)
    } else if (drawerView) {
      const origin = drawerView === 'view-schedule' ? rememberDrawerSettings() : null
      const directory = drawerView === 'view-files' && groupDrawerDirectory?.valid() ? groupDrawerDirectory : null
      closeGroupDrawer({ restoreFocus: false })
      if (directory && directory.path !== state.fs.path) {
        state.fs.workspaceId = directory.workspaceId
        if (directory.workspaceId) LS.set('fsWorkspaceIdV1', directory.workspaceId)
        else LS.del('fsWorkspaceIdV1')
        state.fs.loaded = true
        showView('view-files')
        void loadFs(directory.path, { resetRoot: true })
        return
      }
      showView(drawerView)
      drawerSettingsReturn = origin
    } else if (state.byId.has(drawerSession)) {
      const current = drawerSession === state.current && !$('view-session').classList.contains('hidden')
      closeGroupDrawer({ restoreFocus: current })
      if (!current) void openSession(drawerSession)
    }
  })
  $('group-drawer-update')?.addEventListener('click', () => {
    closeGroupDrawer({ restoreFocus: false })
    openUpdateSettings()
  })
  $('group-drawer-operations-open').addEventListener('click', () => {
    closeGroupDrawer()
    if (window.DshWorkflow?.isMounted()) void window.DshWorkflow.showOperations()
    else showView('view-activity')
  })
  $('group-drawer-list').addEventListener('click', (e) => {
    const option = e.target.closest('[data-quick-host]')
    if (!option) return
    const host = personalComputers().find(h => h.key === option.dataset.quickHost)
    closeGroupDrawer({ restoreFocus: false })
    if (host) void DshDeviceHub.select(host)
  })
  $('group-drawer-manage').addEventListener('click', () => {
    closeGroupDrawer({ restoreFocus: false })
    showView('view-devices')
  })
  document.addEventListener('keydown', keepGroupDrawerFocus)
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#group-select')) closeGroupMenu()
  })
  $('server-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addServer() }
  })
  $('btn-host-describe').addEventListener('click', async () => {
    await refreshHostDescription({ notify: true })
  })
  $('btn-dsh-start')?.addEventListener('click', () => controlDsh('start'))
  $('btn-dsh-restart')?.addEventListener('click', () => controlDsh('restart'))
  $('btn-check-update').addEventListener('click', () => checkUpdate(false))
  $('btn-download-update').addEventListener('click', () => void downloadUpdate())
  $('btn-install-cached').addEventListener('click', () => {
    if (!updateDownloadBusy) window.NativeUpdate?.installVerifiedUpdate?.()
  })
  window.addEventListener('dshremote:resume', refreshCachedInstaller)
  window.addEventListener('dshremote:update-ready', refreshCachedInstaller)
  refreshCachedInstaller()
  $('btn-force-download-update').addEventListener('click', () => void downloadUpdate(true))
  $('btn-update-expand').addEventListener('click', toggleUpdateExpand)
  $('app-version-later').addEventListener('click', () => closeAppVersionWarning(false))
  $('app-version-update').addEventListener('click', () => closeAppVersionWarning(true))
  $('modal-app-version-warning').addEventListener('click', (e) => {
    if (e.target === $('modal-app-version-warning')) closeAppVersionWarning(false)
  })
  $('btn-reset').addEventListener('click', async () => {
    if (!confirm(t('settings.confirmReset'))) return
    clearTimeout(scheduleHistoryCacheSave._t)
    await window.DshHistory.cacheClear()
    await window.DshImageCache?.clear()
    LS.del('token'); LS.del('notify'); LS.del('server'); LS.del('mobileEnterAction'); LS.del('steerSendingEnabled'); LS.del('busySendMode'); resetAnnouncementStorage()
    if (bgBridge()?.saveBackgroundConfig) saveBgConfig(false)
    location.reload()
  })
  $('mobile-enter-action').value = mobileEnterAction()
  $('opt-steer-send').checked = steerSendingEnabled()
  $('busy-send-mode').value = LS.get('busySendMode', 'queue') === 'steer' ? 'steer' : 'queue'
  $('busy-send-mode').disabled = !steerSendingEnabled()
  $('opt-steer-send').addEventListener('change', event => {
    LS.set('steerSendingEnabled', event.target.checked ? '1' : '0')
    $('busy-send-mode').disabled = !event.target.checked
    renderComposerSend()
  })
  $('busy-send-mode').addEventListener('change', event => {
    LS.set('busySendMode', event.target.value === 'steer' ? 'steer' : 'queue')
    renderComposerSend()
  })
  $('mobile-enter-action').addEventListener('change', (e) => {
    const action = e.target.value === 'send' ? 'send' : 'newline'
    LS.set('mobileEnterAction', action)
    toast(t(action === 'send' ? 'settings.mobileEnterSend' : 'settings.mobileEnterNewline'), 'ok')
  })
  $('opt-notify').checked = LS.get('notify', '0') === '1'
  window.NativeBackground?.setPendingNotificationsEnabled?.($('opt-notify').checked)
  $('opt-notify').addEventListener('change', async (e) => {
    if (e.target.checked) {
      const ok = await ensureNotify()
      if (!ok) { e.target.checked = false; applyBgConfigFromNative(); return toast(t('settings.notifyDenied')) }
    }
    LS.set('notify', e.target.checked ? '1' : '0')
    window.NativeBackground?.setPendingNotificationsEnabled?.(e.target.checked)
    applyBgConfigFromNative()
  })
  bindFloatingShortcut()
  if (window.NativeBackground?.openNotificationChannel) {
    $('btn-notify-channel').classList.remove('hidden')
    $('btn-notify-channel').addEventListener('click', () => window.NativeBackground.openNotificationChannel($('test-notify-kind').value))
  } else {
    for (const option of Array.from($('test-notify-kind').options)) {
      if (!['approval', 'turn', 'error'].includes(option.value)) option.remove()
    }
  }
  $('btn-test-notify').addEventListener('click', sendTestNotification)
  $('notify-pair-open').addEventListener('click', () => {
    $('notify-pair-check').hidden = true
    showView('view-settings')
    showSettingsPage('notify')
  })
  $('notify-pair-later').addEventListener('click', () => { $('notify-pair-check').hidden = true })
  $('notify-check-refresh').addEventListener('click', applyBgConfigFromNative)
  $('notify-check').addEventListener('toggle', () => { if ($('notify-check').open) applyBgConfigFromNative() })
  $('test-notify-kind').addEventListener('change', () => notificationFeedback(''))
  $('notify-check-seen').addEventListener('click', () => {
    window.NativeBackground?.dismissTestNotification?.($('test-notify-kind').value)
    LS.set('notificationTestSeenAt', String(Date.now()))
    notificationFeedback(I18N.lang === 'en' ? 'Local test receipt confirmed.' : '已确认收到本地测试通知。')
    applyBgConfigFromNative()
  })
  $('btn-announcement-history').addEventListener('click', openAnnouncementHistory)
  // 启动时清理旧版 LocalNotifications 和前台提醒服务，提醒交给 dsh-cost-meter。
  restorePeakReminders()
  $('opt-peak-remind').addEventListener('change', async event => {
    const input = event.target
    if (input.checked) {
      if (!CAP?.isNativePlatform?.() || !bgBridge()?.savePeakReminderConfig) { input.checked = false; return toast(t('peakRemind.browserOnly'), 'err') }
      if (!state.token) { input.checked = false; return toast(t('settings.bgNeedToken'), 'err') }
      if (!await ensureNotify()) { input.checked = false; return toast(t('settings.notifyDenied'), 'err') }
    }
    LS.set('peakRemind', input.checked ? '1' : '0')
    await syncPeakReminders()
  })
  applyBgConfigFromNative(true)
  $('opt-bg-poll').addEventListener('change', async (e) => {
    if (e.target.checked) {
      if (!CAP?.isNativePlatform?.() || !bgBridge()?.saveBackgroundConfig) {
        e.target.checked = false
        return toast(t('settings.bgNativeOnly'), 'err')
      }
      if (!state.token && !backgroundHosts().length) {
        e.target.checked = false
        return toast(t('settings.bgNeedToken'), 'err')
      }
      const ok = await ensureNotify()
      if (!ok) { e.target.checked = false; applyBgConfigFromNative(); return toast(t('settings.notifyDenied')) }
      const saved = saveBgConfig(true)
      applyBgConfigFromNative()
      toast(saved ? t('settings.bgOn') : (I18N.lang === 'en' ? 'Could not start background receiver. Check system restrictions.' : '后台接收启动失败，请检查系统限制后重试。'), saved ? 'ok' : 'err')
    } else {
      saveBgConfig(false)
      applyBgConfigFromNative()
      toast(t('settings.bgOff'), 'ok')
    }
  })
  $('bg-interval').addEventListener('change', () => {
    if ($('opt-bg-poll')?.checked) saveBgConfig(true)
  })
  $('opt-inbox-notify')?.addEventListener('change', () => saveBgConfig(!!$('opt-bg-poll')?.checked))
  $('opt-task-done')?.addEventListener('change', async event => {
    if (event.target.checked && !await ensureNotify()) { event.target.checked = false; toast(t('settings.notifyDenied'), 'err') }
    if (bgBridge()?.saveBackgroundConfig) saveBgConfig($('opt-bg-poll')?.checked)
    applyBgConfigFromNative()
  })
  renderPresets()
  renderPresetMenu()
  $('btn-preset-add').addEventListener('click', addPreset)
  $('opt-tools').checked = LS.get('showTools', '1') !== '0'
  $('opt-tools').addEventListener('change', (e) => {
    LS.set('showTools', e.target.checked ? '1' : '0')
    if (state.current) renderHistory(true)
    toast(e.target.checked ? t('settings.toolsShown') : t('settings.toolsHidden'), 'ok')
  })

  // 文件页
  $('fs-up').addEventListener('click', fsUp)
  $('fs-location-toggle').addEventListener('click', ({ currentTarget }) => {
    currentTarget.setAttribute('aria-expanded', String(currentTarget.getAttribute('aria-expanded') !== 'true'))
  })
  $('fs-new-workspace').addEventListener('click', openWorkspaceModal)
  $('fs-refresh').addEventListener('click', () => { toast(t('common.refreshing')); loadFs() })
  $('group-drawer-files-upload').addEventListener('click', () => {
    if (!groupDrawerDirectory?.valid()) return void renderGroupDrawerFiles()
    chooseFsUpload(groupDrawerDirectory)
  })
  $('fs-upload-btn').addEventListener('click', () => {
    const path = state.fs.path
    if (!state.token) return toast(t('fs.noTokenToast'), 'err')
    if (!path || !state.fs.loaded || state.fs.loading) return toast(t(state.fs.loading ? 'fs.loading' : 'fs.notFound'), 'err')
    chooseFsUpload({ path, valid: () => state.fs.loaded && !state.fs.loading && path === state.fs.path })
  })
  $('fs-pause-btn').addEventListener('click', pauseFsUpload)
  $('fs-cancel-btn').addEventListener('click', cancelFsUpload)
  bindFsPullRefresh()

  bindRail()
  window.DshImagePreview?.configure?.({ resolvePath: chatImageRequest, resolveAttachment: chatImageAttachment, capture: captureChatImage, save: saveChatImage })

  bindChatFiles($('history'))
  bindChatFiles($('question-body'), () => state.questionModal?.sessionId)
  initCustomSelects()

  $('btn-history-latest').addEventListener('click',()=>{getConversationView().latest();if(state.history.tailEvicted)void loadHistory(true)})
  $('history').addEventListener('load',()=>updateRail(true),true)
}

function bindChatFiles(target, current = () => state.current) {
  window.DshChatFiles?.bind(target, () => {
    const c = captureConnection(), sessionId = current()
    return { ...c, sessionId, cwd:sessionCwd(state.byId.get(sessionId)), native:!!CAP?.isNativePlatform?.(),
      headers:{authorization:'Bearer '+c.token,...clientIdHeaders()}, notice:toast,
      preview:(path,name)=>window.DshWorkflow?.preview({...c,headers:{authorization:'Bearer '+c.token}},path,name),
      valid:()=>c.valid() && sessionId === current() }
  })
}

/* App 内真实系统栏 inset(刘海/状态栏/手势条) */
function applyNativeInsets() {
  try {
    const raw = window.NativeUpdate?.getInsets?.()
    if (!raw) return
    const ins = JSON.parse(raw)
    if (ins.mode === 'overlap') document.documentElement.dataset.nativeInsets = 'overlap'
    document.documentElement.style.setProperty('--native-top', (ins.top || 0) + 'px')
    document.documentElement.style.setProperty('--native-bottom', (ins.bottom || 0) + 'px')
  } catch {}
}

window.addEventListener('dsh-native-insets', applyNativeInsets)

// The Android entry has already parsed the list and all of app.js. Restore
// the real, connection-scoped rows before deferred scripts and settings UI.
function prepareNativeSessionList() {
  if (!CAP?.isNativePlatform?.() || !window.NativeBackground || !window.DshWorkflow?.mount ||
      globalThis.DshTablet?.embedded || window.DshWebSession || location.search || location.hash ||
      window.NativeBackground.getPendingNavigation?.()) return false
  initToken()
  if (!state.token || doctorSessionHandoff) return true

  // Match the layout that workflow.mount will use. In the unstyled layout
  // the first card can be below the viewport, even when its DOM is ready.
  applyNativeInsets()
  document.body.classList.add('workflow-v8')
  document.body.classList.toggle('phone-portrait', window.matchMedia('(orientation: portrait)').matches)
  $('stat-strip').hidden = true
  restoreCachedSessionList()
  if (state.sessions.length) {
    captureStartupSessionTap($('session-list'))
    // Overlap the normal route check with painting. The guarded requests
    // still validate their own host, token and network generation.
    if (pairedGuard && state.server && !document.hidden && navigator.onLine !== false) {
      void pairedGuard.check(state.server, state.token).catch(() => {})
    }
  }
  return true
}

function captureStartupSessionTap(list) {
  const connection = captureConnection()
  let id
  const remember = event => {
    const card = event.target.closest('[data-session-swipe]')
    if (!card || event.target.closest('button')) return
    if (event.type === 'keydown' && (event.target !== card || !['Enter', ' '].includes(event.key))) return
    event.preventDefault()
    id = card.dataset.id
  }
  list.addEventListener('click', remember)
  list.addEventListener('keydown', remember)
  // Keep capturing through the first paint, until the regular handlers and
  // workflow are installed. A notification or a host switch takes priority.
  state.finishStartupTap = () => {
    list.removeEventListener('click', remember)
    list.removeEventListener('keydown', remember)
    if (!id || !pendingNavigationReady || pendingNavigationBusy || state.current ||
        !connection.valid() || !state.byId.has(id) || window.NativeBackground?.getPendingNavigation?.()) return
    if (!globalThis.DshDeviceHub?.openCachedRow?.(id)) void openSession(id)
  }
}

async function boot(connectionPrepared = false) {
  // A second pane runs its own real session runtime, never another app startup.
  if (globalThis.DshTablet?.embedded) {
    Object.assign(state, globalThis.DshTablet.connection())
    bindUi()
    initBcFeatures()
    bindNativeBack()
    overviewStarting = false
    showView('view-home')
    updateConn()
    openStreams()
    await Promise.all([refreshAll(), refreshHostDescription()])
    void globalThis.DshTablet?.ready?.()
    return
  }
  if (!connectionPrepared) initToken()
  bindUi()
  state.controlPanelReady = true
  if (typeof initBcFeatures === 'function') initBcFeatures()
  syncBgConfig()
  renderAnnouncementBoard()
  renderLangBtn()
  bindNativeBack()
  bindNativeLinks()
  applyNativeInsets()
  // The workflow replaces the old overview with home in this same turn.
  showView(window.DshWorkflow?.mount ? 'view-home' : 'view-activity')
  updateConn()
  // Restore the startup connection's list before any network wait. The
  // connection setter also queues a restore, but it must not be the only path:
  // an identity switch has to clear the old DOM even when the new scope is empty.
  if (state.token) restoreCachedSessionList()
  const versionReady = loadLocalVersion()
  // A cold-start tap may belong to a different, reachable computer. Do not
  // let the previous host's startup requests block or override this selection.
  pendingNavigationReady = true
  const tapped = !!window.NativeBackground?.getPendingNavigation?.()
  if (tapped) await openPendingNavigation()
  if (!state.token) {
    overviewStarting=false
    $('token-desc').textContent = t('token.notSetHint')
  } else {
    // 多服务器: 启动时静默测速一次, 选最快的连接(同源页面也参与比较)
    overviewStarting=false
    const homeStartup = connectionPrepared && !tapped && !doctorSessionHandoff && hostEnabled()
    // Establish list ownership first. Queue the home read ahead of health,
    // tickets and workspace metadata, all on the same guarded connection.
    if (homeStartup) getRealtimeStreams()
    const initialRefresh = homeStartup ? refreshAll('startup') : null
    openStreams()
    if (homeStartup) void refreshWorkbench()
    if (!tapped && !doctorSessionHandoff) void selectFastestServer({ silent: true })
    // The version read is only for update prompts and announcements. Do not
    // hold streams or session refresh behind it; 1.5s is enforced inside.
    void versionReady.then(() => maybeWarnVersionMismatch({ probe: true })).catch(() => {})
    await Promise.all([initialRefresh || refreshAll(),refreshHostDescription()])
    loadDshControl()
  }
  // 网关从中央 HTTPS 公告源读取并在不可达时回退内置文件。前台每 30 秒检查，
  // 回到前台或网络恢复时立即补查；公告优先，避免启动时两个弹窗重叠。
  state.featureNotice = initFeatureNotice(installedFeatures())
  startAnnouncementPolling()
  scheduleStartupNotices()
  renderPending()
  initTurnDiffSetting()
  void openPendingNavigation()
  openFloatingShortcut()
  if (!pendingNavigationBusy && !doctorSessionHandoff && !state.current) void globalThis.DshTablet?.ready?.()
  window.dispatchEvent(new Event('dsh-relay-activation'))
}

let startupConnectionPrepared = false
document.addEventListener('DOMContentLoaded', startHome)

function startHome() {
  function launch() {
    void boot(startupConnectionPrepared)
    try { mountWorkflow() } finally {
      state.finishStartupTap?.()
      state.finishStartupTap = null
      if (state.startupList?.pending) state.startupList = null
    }
  }
  if (!startupConnectionPrepared || !state.finishStartupTap || !state.token || !state.server ||
      !hostEnabled() || state.current || doctorSessionHandoff || window.NativeBackground?.getPendingNavigation?.()) {
    launch()
    return
  }

  // Queue only the read. The guarded fetch still waits for the paired route,
  // and refreshSessions retains ownership of applying the result after boot.
  const connection = captureConnection(), route = window.NativeLan?.routeEpoch?.()
  const pending = rpc('session.list')
  pending.catch(() => {}) // boot may discard this read on a switch or notification
  state.startupList = { pending, connection, route }

  // Give the cached rows and the route proof one frame before binding the
  // settings UI. A backgrounded WebView can stop delivering animation frames.
  let started = false
  const resume = () => {
    if (started) return
    started = true
    clearTimeout(deadline)
    cancelAnimationFrame(frame)
    launch()
  }
  const deadline = setTimeout(resume, 48)
  let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(resume) })
}

function mountWorkflow() {
  window.DshWorkflow?.mount({
    desktop: false,
    phonePreferences: preparePhonePreferences,
    start: () => { if (!$('view-activity').classList.contains('hidden')) showView('view-home') },
    snapshot: () => ({ token: !!state.token, host: personalComputers().find(h=>h.active)?.name || currentServerEntry()?.note || state.server || location.host,
      connectionIssue: activeConnectionIssue(), address: state.server || location.host, offline: navigator.onLine === false,
      connection: connectionSnapshot(),
      pending: state.approvals.length + state.questions.length, busy: composerIsBusy(), sending: composerSending }),
    settings: name => { showView('view-settings'); showSettingsPage(name) },
    presets: readPresets, reviewApproval,
    uploads: () => {
      const {upload,transfers,path} = state.fs
      const format = v => fmtSize(v).replace(/\.0 /,' ')
      return { path:upload?.path || transfers?.path || path, name:upload?.name, active:!!upload, format,
        waiting:transfers?.waiting || [], receipts:transfers?.receipts || [],
        remove: file => {
          if (transfers && transfers === state.fs.transfers) {
            const index = transfers.waiting.indexOf(file)
            if (index >= 0) transfers.waiting.splice(index,1)
          }
        } }
    },
    cloudRelayReady: () => pendingNavigationReady,
    plugins: route => showView('view-plugins', route), models: loadSessionModels, send: sendMessage,
    feedback: openFeedbackModal,
    doctor: openDoctor,
    browse: () => { closeNewSessionModal(); showView('view-files') },
    workspaceMenu: () => {
      const connection = captureConnection()
      const archived = new Set(state.wbArchived || [])
      const sessions = topLevelSessions().filter(s => !archived.has(s.sessionId))
      const items = workspaceItems().map(w => ({
        id:w.workspaceId, name:workspaceName(w), path:w.path,
        count:sessions.filter(s => workspaceOwnsSession(w,s)).length
      }))
      return { items, valid:connection.valid, ungrouped:WORKSPACE_UNGROUPED,
        other:sessions.filter(s=>!workspaceForSession(s)).length }
    },
    register: async () => {
      const connection=captureConnection(), path=state.fs.path
      if(!path)return toast('请先选择主机目录','err')
      try {
        const value=await rpc('workspace.create',{path})
        if(!connection.valid()||!value?.workspace)return
        if ($('modal-workspace').dataset.returnTo === 'drawer') {
          closeWorkspaceModal()
          selectCreatedWorkspace(value.workspace)
          return
        }
        state.wbProjects=[...state.wbProjects.filter(w=>w.workspaceId!==value.workspace.workspaceId),value.workspace]
        state.workspaceFilter=value.workspace.workspaceId;closeWorkspaceModal();await newSession()
      }catch(error){if(connection.valid())toast(error.message,'err')}
    },
    command: runSlashCommand, refresh: refreshAll, retry: () => {
      if (!state.token && DshDeviceHub.reconnect()) return
      openStreams(true); startOverviewDetection(true); void refreshAll()
    },
    operations: () => { const connection=captureConnection(); return { url:apiUrl,headers:{authorization:'Bearer '+connection.token},scopeEnabled:activeGatewayCapability('receiptScope')===true,valid:connection.valid } },
    importTree: tree=>{
      importPersonalTree(tree)
      window.DshDeviceHub?.installTree(tree, false)
    },
    selectTreeHost: host=>{
      if(state.treeOrigin===host.id&&globalThis.DshWebSession)return location.reload()
      const target=personalComputers().find(h=>h.id===host.id)
      if(target)void DshDeviceHub.selectInPlace(target)
      else toast('此主机没有已验证的可用地址，请通过局域网连接或配置加密配对。','err')
    },
    relayHost: () => {
      // The selected group may still be probing its routes. Only name the connection in use.
      const entry = currentServerEntry()
      if (!entry || !state.token || serverToken(entry) !== state.token) return null
      const host = personalComputers().find(h => h.active)
      return { group: host?.name || entry.group, addresses: host?.entries.length ?? groupServers(entry.group).length,
        automatic: state.autoSelect[entry.group] !== false, changing: entry.group !== state.activeGroup }
    },
    relay: () => { const connection=captureConnection(); return { url:()=>adminApiUrl('/admin/api/relay'),headers:{authorization:'Bearer '+connection.token,...clientIdHeaders()},valid:connection.valid,connected:!!connection.token,setupId:relaySetupFor(connection),pairingHostId:verifiedPairingId() } },
    syncRelayActivation: globalThis.DSH_REMOTE_E2EE_DISABLED !== true && CAP?.isNativePlatform?.() ? status => syncRelayActivation(status.activationId, true) : undefined,
    e2eeAutoPaired: globalThis.DSH_REMOTE_E2EE_DISABLED === true ? undefined : saveAutoPairedRelay,
    e2eeScan: globalThis.DSH_REMOTE_E2EE_DISABLED === true ? undefined : () => scanPair('CAMERA'),
    e2eeConnect: globalThis.DSH_REMOTE_E2EE_DISABLED === true ? undefined : (origin, connection) => {
      if (!connection.valid()) return
      const token = connection.headers.authorization.slice(7)
      resetRealtimeConnection(); state.wsTicket = null
      if (applyPairUrl('dshremote://pair?' + new URLSearchParams({ server: origin, token }).toString())) { void refreshAll(); openStreams() }
    },
    e2eeModeChange: globalThis.DSH_REMOTE_E2EE_DISABLED === true ? undefined : (origin, connection) => {
      if (!connection.valid() || new URL(apiUrl('/relay'),location.href).origin !== origin) return
      const entry = currentServerEntry()
      if (entry?.pairing?.source === 'relay' && entry.cacheRelayPin) {
        try {
          const info = JSON.parse(window.NativeE2ee.info(origin))
          entry.allowPlainRelay = info.configured && !info.error && info.fingerprint === entry.cacheRelayPin && info.encrypted === false
          saveServers()
        } catch { return }
      }
      pairedGuard?.invalidate()
      resetRealtimeConnection(); state.wsTicket = null
      syncBgConfig(); void refreshAll(); openStreams()
    },
    discover: () => { if (confirm('登记当前绑定目录下的子目录为工作区？')) void refreshWorkbench({ discover: true }) },
    files: () => {
      const workspace = workspaceForSession(state.byId.get(state.current))
      if (workspace) return openWorkspaceFiles(workspace.workspaceId)
      const cwd = sessionCwd(state.byId.get(state.current))
      if (!cwd) return toast('当前会话没有工作目录', 'err')
      state.fs.loaded = true; showView('view-files'); void loadFs(cwd, { resetRoot: true })
    },
    approvalRecords: renderApprovalRecords,
    clearApprovalRecords: resetApprovalRecords,
    clear: clearWorkflowData,
    admin: () => {
      const url = new URL(adminApiUrl('/admin/'), location.href)
      // Open authenticated management through its own login flow. No credential
      // in a newly created URL, browser history, or referrer.
      window.open(url.href, '_blank', 'noopener,noreferrer')
    },
    recover: (row, receipt) => {
      const value = receipt.result?.result?.value
      if (row.method === 'session.create' && value?.sessionId) void openSession(value.sessionId)
      if (row.sessionId === state.current) void resyncCurrentSession()
    },
  })
  mountDeviceHub()
  if (!state.token && state.servers.length && !pendingNavigationBusy && !doctorSessionHandoff) {
    if (!DshDeviceHub.reconnect(true)) ensureHostLinks()
  }
  globalThis.DshTablet?.mount({
    state, hosts:personalComputers, show:showView, settings:showSettingsPage, drawer:openGroupDrawer, stash:stashComposerDraft,
    drafts:composerDrafts, diff:turnDiffController, native:!!CAP?.isNativePlatform?.(), english:()=>I18N.lang === 'en',
    background:markRealtimeBackgrounded, bindChatFiles, open:openSession, select:selectPersonalHost, refresh:refreshSessions,
    key:()=>state.token ? connectionCacheKey('draft') : '', clearImages:clearComposerImages,
    stamp:(key,id)=>cacheKeyFor('tablet',[key,id]), status:()=>connectionSnapshot().primary,
    statusLabel:key=>DshNetwork.connectionLabel(key,I18N.lang === 'en'), retry:recoverRealtime,
    warn:message=>toast(message,'err')
  })
}

function pendingMove(tree,id,token,mark) {
  const key=cacheKeyFor('pendingMove',[tree.account,tree.device,tree.host,id,token])
  if(mark===true)return LS.set(key,String(Date.now()+86400000))
  const until=Number(LS.get(key,0))
  if(mark===false||until&&until<=Date.now()){LS.del(key);return false}
  return until>Date.now()
}
function importPersonalTree(tree) {
  if (!state.server && globalThis.DshWebSession?.handle === state.token) state.treeOrigin = tree.host
  const current = currentServerEntry()
  if (current && (serverToken(current) !== state.token || current.url !== state.server ||
      current.pairing?.id && current.pairing.id !== tree.host || current.treeHost && current.treeHost !== tree.host ||
      current.connectedTreeHost && current.connectedTreeHost !== tree.host)) return
  if (current) current.connectedTreeHost = tree.host
  let changed = globalThis.DshAccountTree?.mergeRoutes(state,tree,newServerId)
  if(tree.device&&tree.devices?.find(d=>d.id===tree.device)?.role==='manager'){
    for(const route of state.servers){
      const id=route.pairing?.id,token=serverToken(route)
      if(!id||id===tree.host||!token.startsWith('dt1_'+tree.device+'.'))continue
      if(pendingMove(tree,id,token)&&globalThis.DshAccountTree?.replacePeerRoutes(state,tree,id,token)){
        pendingMove(tree,id,token,false);pairedGuard?.invalidate();changed=true
      }
    }
  }
  for (const entry of state.servers) {
    const host = tree.hosts.find(h => h.id === (entry.pairing?.id || entry.treeHost || entry.connectedTreeHost))
    if (host && globalThis.DshAccountTree?.canApplyHost?.(state,tree,host) !== false &&
        (entry.computer !== host.name || entry.computerAuto !== host.autoName) &&
        (!entry.treeOwner || entry.treeOwner === tree.account) &&
        (host.id === tree.host ? serverToken(entry) === state.token : host.token && serverToken(entry) === host.token)) {
      entry.computer = host.name
      entry.computerAuto = host.autoName
      changed = true
    }
  }
  if (globalThis.DshNetwork?.lostTreeRoute?.(state,current)) {
    pairedGuard?.invalidate()
    resetFsForServer()
    state.token = ''
    state.server = ''
    LS.set('token','')
    window.NativeBackground?.savePeakReminderConfig?.(JSON.stringify({enabled:false}))
    changed = true
  }
  if (changed) { saveServers(); renderServers() }
}

// Only change the selected group after a route of this exact host and
// credential has passed its usual identity check. A failed switch is inert.
async function selectPersonalHost(host, valid, unavailable, denied, instant) {
  const connection = captureConnection(), group = state.activeGroup
  const request = selectPersonalHost.request = (selectPersonalHost.request || 0) + 1
  const choices = DshDeviceHub.routeChoices(state,host)
  if (!choices.length) {
    unavailable?.(globalThis.I18N?.lang==='en' ? 'Check the manually selected address for this computer.' : '请检查这台电脑的手动选址设置。')
    return false
  }
  const initial = JSON.stringify(choices)
  const check = async s => {
    const token=serverToken(s), url=s.url, probe={verifyHost:true}
    try {
      const ms=await pingServer(url,token,s.pairing,probe)
      return { entry:s, ms:probe.unavailable || probe.denied ? Infinity : ms, token, url, denied:probe.denied,reason:probe.reason }
    } catch { return null }
  }
  const current = () => valid() && connection.valid() && group === state.activeGroup && request === selectPersonalHost.request &&
    initial === JSON.stringify(DshDeviceHub.routeChoices(state,host))
  const available = results => results.filter(c => Number.isFinite(c?.ms)).sort((a,b) => a.ms-b.ms)[0]
  const live = typeof liveHostRoute === 'function' && liveHostRoute(host)
  if (instant && (instant.entry !== live || !choices.includes(live) ||
      hostLinks.instant(host)?.link !== instant.link)) return false
  const results = instant ? [{entry:live, ms:0, token:serverToken(live), url:live.url}]
    : []
  for (const priority of [0,1,2]) {
    if (available(results) || !current()) break
    const batch = choices.filter(s=>(s===live ? 0 : s.pairing?.source==='relay' ? 2 : s.pairing?.historical ? 1 : 0)===priority)
      .sort((a,b)=>Number(b===live)-Number(a===live))
    if(!batch.length)continue
    if(batch.length>1 && globalThis.DshNetwork?.firstPairedRoute){
      const measured = await DshNetwork.firstPairedRoute(batch.map(async s=>{
        const result=await check(s)
        return [result,result?.ms]
      }))
      results.push(...measured.map(([result])=>result))
    } else results.push(...await Promise.all(batch.map(check)))
  }
  const best = available(results)
  if (!best && current() && choices.length &&
      personalComputers().some(h=>h.key===host.key && choices.every(s=>h.entries.includes(s)))) {
    const rejected = results.find(c=>c?.denied)
    if (rejected) denied?.(rejected.reason)
    else {
      const relay = results.find(c=>c?.entry.pairing?.source==='relay')
      let reason = relay?.reason || results.find(c=>c?.reason)?.reason
      if (!relay && host.entries.some(e=>e.treeEncrypted) && !host.routes?.some(e=>e.pairing?.source==='relay')) {
        reason = globalThis.I18N?.lang==='en' ? 'Pair the encrypted relay for this computer on the local network.' : '这台电脑的加密中转还没有在本机配对，请连到同一局域网后重新扫码。'
      } else if (!relay && host.routes?.some(e=>e.pairing?.source==='relay'&&!choices.includes(e))) {
        reason = globalThis.I18N?.lang==='en' ? 'Relay was skipped. Check manual selection and the pairing used by this address.' : '本次未使用中转，请检查手动选址和公网地址使用的配对。'
      }
      unavailable?.(reason)
    }
  }
  if (!best || !current() || best.url !== best.entry.url || serverToken(best.entry) !== best.token ||
      !personalComputers().some(h => h.key === host.key && h.entries.includes(best.entry))) return false
  const entry = best.entry
  // Assigning the route, its credential and its pending events all update
  // the overview. Paint only the final state of the new computer.
  if (instant && typeof requestAnimationFrame === 'function' && !renderOverview.switchFrame) {
    renderOverview.switchFrame = requestAnimationFrame(() => {
      renderOverview.switchFrame = null
      renderOverview()
    })
  }
  if (!activateVerifiedRoute(entry)) return false
  if (instant && instant.link.visible()) {
    const {items, workspaces} = instant.link
    if (items) {
      state.sessions = items
      state.byId = new Map(items.map(s => [s.sessionId, s]))
      state.wbProjects = workspaces?.projects || []
      state.wbArchived = workspaces?.archived || []
      state.wbPinned = workspaces?.pinned || []
      renderSessions()
    }
  }
  void refreshHostDescription()
  return true
}

// The host switcher, notification taps and explicit address selection share
// the same commit. No caller may activate an entry until its probe succeeds.
function activateVerifiedRoute(entry) {
  const token = serverToken(entry)
  if (!token || !state.servers.includes(entry)) return false
  const change = {activeGroup:entry.group,groupActive:{...state.groupActive,[entry.group]:entry.id},
    inspectedGroup:entry.group,inspectedRoute:undefined,addressCheck:null,server:entry.url,token}
  let restoreUpload
  if (!saveServers(change,()=>{
    selectFastestServer.request = (selectFastestServer.request || 0) + 1
    state.selectingServer = false
    if (state.server !== entry.url || state.token !== token) restoreUpload = resetFsForServer(entry)
  })) return false
  restoreUpload?.()
  LS.set('token', token)
  renderServers()
  syncBgConfig()
  if (entry.pairing) schedulePairedRefresh(true)
  openStreams()
  return true
}

// Old history rows are bound to a route and credential. Only accept a route
// still owned by this computer, never a whole address group or another token.
function offlineHistoryScopes(host) {
  const scopes = new Set()
  for (const entry of host.entries) {
    const token = serverToken(entry)
    if (!token || personalHostScope(host.id,token)!==host.key || !state.servers.includes(entry)) continue
    const peer = verifiedCachePeer(entry.url,token)
    const ambiguous = state.servers.some(other=>serverToken(other)===token &&
      (other.pairing?.id || other.treeHost || other.connectedTreeHost)!==host.id &&
      (entry.url===other.url || peer && verifiedCachePeer(other.url,token)===peer))
    if (ambiguous) continue
    scopes.add(historyCacheScope(entry.url,token))
    if (peer && !globalThis.DshSessionCache?.boundHost?.(state,entry.url,token)) scopes.add(cacheKeyFor('history',[entry.url,token]))
  }
  return scopes
}

function hostOverviewRow(s, active = false) {
  // Session IDs and workspace bindings are scoped to the connected host.
  return {
    id:s.sessionId, title:sessionLabelOf(s), running:!!s.running,
    workspace:active ? sessionWorkspaceName(s) : workspaceDisplayName(sessionCwd(s)),
    updatedAt:active ? sessionSortTime(s) : Math.max(Number(s.updatedAt) || 0, Number(s.createdAt) || 0)
  }
}

function mountDeviceHub() {
  const rows = (items, active = false) => items.filter(s => s?.sessionId && !s.parentSessionId && s.origin !== 'subagent')
    .map(s => hostOverviewRow(s,active))
  window.DshDeviceHub?.mount({
    state, first:renderFirstPair, show:showView, select:selectPersonalHost, importTree:importPersonalTree,
    currentRoute:currentServerEntry,
    connected:()=>connectionSnapshot().primary==='online',
    scanCamera:()=>{if(!CAP?.isNativePlatform?.())return false;void scanPair('CAMERA');return true},
    pauseConnection:globalThis.DshTablet?.embedded||globalThis.DshWebSession?null:()=>changePhoneConnection(),
    resumeConnection:()=>{
      const route=state.servers.find(s=>s.id===state.pausedRouteId)
      if(!route)return false
      void checkAddresses(route.group,route)
      return true
    },
    removeLocal:globalThis.DshTablet?.embedded||globalThis.DshWebSession?null:host=>changePhoneConnection(host),
    makePrimary: globalThis.DshTablet?.embedded || globalThis.DshWebSession ? null : id=>{
      if(!DshDeviceHub.setPrimary(state,id,saveServers))return false
      invalidateUpdateChoice()
      renderServers()
      DshDeviceHub.refresh()
      return true
    },
    rename: globalThis.DshTablet?.embedded || globalThis.DshWebSession ? null : (id,name)=>{
      if(!DshDeviceHub.setHostAlias(state,id,name,saveServers))return false
      renderServers()
      if(state.current)renderSessionSub()
      DshDeviceHub.refresh()
      return true
    },
    upgrade: CAP?.isNativePlatform?.() && !doctorSessionHandoff && !globalThis.DshTablet?.embedded ? {
      verified: verifiedPairingId,
      seen: () => LS.get('deviceTreeIntroV1') === '1',
      mark: () => LS.set('deviceTreeIntroV1','1'),
      scan: (source,plan) => scanPair(source,plan),
      resume: () => scheduleStartupNotices()
    } : null,
    name:() => phoneModelLabel() || (I18N.lang === 'en' ? 'My phone' : '我的手机'),
    scope:personalHostScope, advanced:openAdvancedConnections,
    reviewPending: (sessionId, trigger) => {
      const item = state.approvals.find(request => request.sessionId === sessionId)
      if (!item) return false
      const card = Array.from($('overview-attention-list').querySelectorAll('[data-overview-approval]'))
        .find(node => node.dataset.overviewApproval === item.approvalId)
      return card && window.DshWorkflow?.reviewRequest(card, trigger)
    },
    instant:host=>hostLinks?.instant(host),
    liveStatus:host=>hostLinks && !host.active ? hostLinks.status(host) : null,
    pendingMove,
    verifyLocal: pairedGuard ? async (url,token,id) => {
      try { return (await pairedGuard.check(url,token))?.id===id } catch { return false }
    } : null,
    restorePeer:(tree,id,previous)=>{
      if(!DshAccountTree.replacePeerRoutes(state,tree,id,previous))return
      pairedGuard?.invalidate()
      saveServers();renderServers();syncBgConfig()
    },
    historyScopes:offlineHistoryScopes,
    disconnected:()=>['deviceOffline','gatewayOffline','dshStopped','dshOffline','dshTimeout'].includes(connectionSnapshot().primary),
    human:isHumanUserMessage,
    forget:key => LS.del(key),
    history:key => {
      const items = cacheRead(key,[])
      return Array.isArray(items) ? items.filter(r => Array.isArray(r) && typeof r[0] === 'string' && Number.isFinite(r[1])) : []
    },
    saveHistory:cacheWrite, phoneDate,
    rows:() => rows(topLevelSessions().filter(s => !state.wbArchived.includes(s.sessionId)),true),
    cached:host => {
      for (const s of host.entries) {
        const key = connectionCacheKey('sessions',s.url,serverToken(s))
        const items = globalThis.DshSessionCache?.readKey ? globalThis.DshSessionCache.readKey(key) : cacheRead(key)
        if (Array.isArray(items) && items.length) return rows(items)
      }
      return []
    },
    context:() => {
      const connection = captureConnection()
      return { endpoint:adminApiUrl('/admin/api/tree'), valid:connection.valid,
        headers:{ authorization:'Bearer '+connection.token,...clientIdHeaders() } }
    },
    settings:name => { showView('view-settings'); showSettingsPage(name) },
    status:() => DshNetwork.connectionLabel(connectionSnapshot().primary,I18N.lang === 'en'),
    add:() => {
      if (CAP?.isNativePlatform?.()) return scanPair('CAMERA')
      showView('view-settings'); showSettingsPage('servers')
    },
    apply:applyPairUrl, connect:() => { openStreams(true); void refreshAll() },
    toast:msg=>toast(msg,'ok'), refresh:refreshAll, reload:reloadHostSessions, open:openSession, warn:msg => toast(msg,'err'),
    success:() => {
      // Let the user see the result before an ordinary poll can cover it.
      // Nothing is marked as read and forced announcements still take priority.
      state.pairNoticeUntil = Date.now() + 15000
      toast(I18N.lang === 'en' ? 'Connected' : '已连接电脑','ok')
    },
    restore:filter => {
      const before = state.workspaceFilter
      state.workspaceFilter = filter
      renderWorkspaceNavigation()
      if (before !== state.workspaceFilter) renderSessions()
    }
  })
}

// Pause keeps the complete address book. Removal only forgets the selected
// physical computer on this client and never revokes a grant on the host.
function changePhoneConnection(remove) {
  const entry = currentServerEntry()
  const host = remove && personalComputers().find(h=>h.id===remove.id&&h.key===remove.key)
  if (remove ? !host || host.routes.length!==remove.routes.length || host.routes.some(s=>!remove.routes.includes(s)) :
      !entry || !state.token || serverToken(entry)!==state.token) {
    toast(t('servers.stale'),'err')
    return false
  }
  const english=I18N.lang==='en'
  const message=host ? english
    ? 'Remove “'+host.name+'” and its '+host.routes.length+' saved addresses and credentials from this phone? Scan again to reconnect. Other computers, conversations and relay access will be kept.'
    : '从本机移除「'+host.name+'」的 '+host.routes.length+' 个地址及其凭据？再次连接需要重新扫码。其他电脑、主机上的会话和云中转资格均保留。'
    : english ? 'Disconnect now? Addresses and credentials will be kept. This computer will not poll in the background while disconnected.'
    : '断开当前连接？保留地址和访问凭据，断开期间暂停该电脑的后台轮询。'
  if (!confirm(message)) return false
  const disconnect = !host || host.active
  const change = DshDeviceHub.connectionChange(state,entry,host)
  if(!saveServers(change)){
    toast(english?'Unable to save the address book.':'未能保存地址簿。','err')
    return false
  }
  if(host){
    const origins=new Set()
    for(const item of host.routes){
      DshDeviceHub.forgetScope(personalHostScope(host.id,serverToken(item)))
      if(item.cacheRelayOrigin)origins.add(item.cacheRelayOrigin)
      if(state.serverLatency)delete state.serverLatency[serverKey(item)]
    }
    if(globalThis.DSH_REMOTE_E2EE_DISABLED!==true&&window.NativeE2ee?.remove){
      // Native relay pairings are keyed by origin, which can be shared.
      for(const origin of origins){
        if(state.servers.some(s=>s.url===origin||s.cacheRelayOrigin===origin))continue
        let removed=false
        try{removed=window.NativeE2ee.remove(origin)!==false}catch{}
        if(!removed)toast(english?'Unable to remove encrypted pairing.':'加密配对未能清理，请重试。','err')
      }
    }
    pairedGuard?.invalidate()
  }
  if(disconnect){
    selectFastestServer.request=(selectFastestServer.request||0)+1
    selectPersonalHost.request=(selectPersonalHost.request||0)+1
    state.addressCheck=null
    state.selectingServer=false
    resetFsForServer()
    LS.del('token')
    LS.del('server')
    window.NativeBackground?.savePeakReminderConfig?.(JSON.stringify({enabled:false}))
  }
  renderServers()
  syncBgConfig()
  globalThis.DshDeviceHub?.refresh()
  updateConn()
  if(host?.active)DshDeviceHub.reconnect(true)
  return true
}

async function clearWorkflowData(kind) {
  const english = window.I18N?.lang === 'en'
  const messages = { history: english ? 'Clear cached conversation history on this device?' : '清除这台设备的会话历史缓存？主机记录保留。',
    images: english ? 'Clear cached images on this device? Images will download again when viewed.' : '清除本机图片缓存？再次查看时会重新下载。',
    caches: english ? 'Clear history and image caches? Connections and preferences will be kept.' : '清除本机历史和图片缓存？保留连接、凭证与偏好设置。',
    connection: english ? 'Remove this connection, credential and its caches? Other connections will be kept.' : '移除当前地址、保存的凭证及其缓存？其他连接条目保留。',
    all: english ? 'Clear all local Remote settings, local skins and credentials and stop background reminders? Host data stays.' : '清除本机全部 Remote 配置、本地皮肤与凭证，并停止后台轮询和提醒？主机数据保留。' }
  if (!confirm(messages[kind])) return
  if (['history','images','caches'].includes(kind)) {
    clearTimeout(scheduleHistoryCacheSave._t)
    if(kind!=='images')cancelHistoryLoad()
    const results=[]
    if(kind!=='images')results.push(await window.DshHistory.cacheClear())
    if(kind!=='images')results.push(clearAllSessionCaches())
    if(kind!=='history')results.push(await window.DshImageCache.clear())
    if(results.includes(false))return toast(english?'Some caches could not be cleared. Retry shortly.':'部分缓存未能清除，请稍后重试。','err')
    return toast(english ? 'Cache cleared' : '缓存已清除', 'ok')
  }
  if (kind === 'connection') {
    const connection = captureConnection(), scopes = connectionCacheReadKeys('history', state.server, state.token, true)
    cancelHistoryLoad()
    await Promise.all(scopes.flatMap(scope => [
      window.DshImageCache.clear(scope),
      window.DshHistory.cacheClear(scope),
      clearSessionCache(scope),
    ]))
    if(!connection.valid())return
    const current = currentServerEntry()
    const remaining = current ? state.servers.filter(server => server.id !== current.id) : state.servers
    if (globalThis.DSH_REMOTE_E2EE_DISABLED !== true && !remaining.some(server => server.url === state.server) && window.NativeE2ee?.remove?.(state.server) === false) return toast(english ? 'Unable to remove encrypted pairing.' : '加密配对未能清理，请重试。','err')
    if (current) {
      if (current.pairing) recordAddressChange(current, true)
      globalThis.DshDeviceHub?.forget(current)
    }
      for (const scope of scopes) state.approvalStore?.remove(scope)
    if (current) state.servers = state.servers.filter(server => server.id !== current.id)
    state.groupActive[state.activeGroup] = ''
    state.token = ''; state.server = ''; LS.del('token'); LS.del('server'); saveServers()
    window.NativeBackground?.savePeakReminderConfig?.(JSON.stringify({ enabled:false }))
    resetRealtimeConnection(); renderServers(); showView('view-settings'); showSettingsPage('servers')
    return
  }
  clearingBackgroundRoutes = true
  backgroundRoutesQueued = false
  window.NativeBackground?.saveBackgroundConfig?.(JSON.stringify({ enabled:false, base:'', token:'', clientId:'', intervalMin:1, notifyTaskDone:false, hosts:[] }))
  window.NativeBackground?.savePeakReminderConfig?.(JSON.stringify({ enabled:false }))
  window.NativeBackground?.setPendingNotificationsEnabled?.(false)
  window.NativeBackground?.setFloatingShortcut?.(false)
  await cancelPeakReminders()
  cancelHistoryLoad()
  clearTimeout(scheduleHistoryCacheSave._t)
  await window.DshHistory.cacheClear()
  await window.DshImageCache.clear()
  clearAllSessionCaches()
  resetAnnouncementStorage()
  if (await window.DshWorkflow.clearStorage() === false) window.alert(english ? 'Could not clear the local skin library.' : '本地皮肤库未能清除。')
  if (globalThis.DSH_REMOTE_E2EE_DISABLED !== true && window.NativeE2ee?.clear?.() === false) {
    clearingBackgroundRoutes = false
    return toast(english ? 'Encrypted pairing could not be cleared. Retry.' : '加密配对未能清理，请重试。','err')
  }
  location.reload()
}

function openPluginPage(route = 'manage') {
  const english = window.I18N?.lang === 'en'
  $('view-plugins').setAttribute?.('aria-label', (route === 'pages' || route?.page) ? (english ? 'Custom pages' : '自定义页面') : (english ? 'Manage plugins' : '插件管理'))
  const connection = captureConnection()
  if (!connection.token) {
    $('plugin-page').textContent = '请先在设置中连接 DSH 主机。'
    return
  }
  window.DshExtensions.mount({
    getPins: () => LS.get('remoteShortcutsV1', '[]'),
    setPins: value => LS.set('remoteShortcutsV1', value), presets: () => readPresets(),
    previewSkin:companion => openThemePanel(companion),
    connection, phoneHost: () => prefHostName(), getWorkspaces: () => workspaceItems(),
    getWorkspaceId: () => workspaceById(state.workspaceFilter)?.workspaceId || workspaceForSession(state.byId.get(state.current))?.workspaceId || '',
    openTeamCaptain: async id => { if (!connection.valid()) return; await openSession(id) },
    openTaskSession: async (id, workspaceId) => {
      if (!connection.valid() || $('view-plugins').classList.contains('hidden')) return
      if (!workspaceItems().some(row => row.workspaceId === workspaceId)) throw Error('unavailable')
      await openSession(id)
    },
    openTeamMember: async (id, parentId) => {
      const selected = state.current
      const catalog = await loadSessionSubagents(parentId)
      if (!connection.valid() || $('view-plugins').classList.contains('hidden') || state.current !== selected) return
      const entry = catalog?.entries?.find(row => row.id === id)
      if (!entry || entry.kind === 'diagnostic') throw Error('unavailable')
      rememberSubagent(entry, parentId)
      await openSession(id)
    },
     getSession: () => state.byId.get(state.current), getTitle: () => sessionTitleValue(state.byId.get(state.current)),
    back: () => showView('view-settings'),
    openContext: () => void openInsights('context', true),
    returnToSession: () => showView('view-session'), scrollTop: () => window.scrollTo(0,0),
    url: path => connection.server + path,
    headers: { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() },
    valid: connection.valid,
  }, $('plugin-page'), route)
}

// Operation logs stay on this device; users can copy or export them.
globalThis.DshDiagnostics?.configure({surface:"mobile",copy:copyText,
  owner:()=>({server:state.server,host:currentServerEntry()?.pairing?.id,generation:connectionGeneration}),
  snapshot:()=>({sessionId:state.current,server:state.server,loading:!!state.history.loading,loaded:!!state.history.loaded,count:state.history.visible.length,...globalThis.DshDiagnostics.nativeSnapshot()})})
globalThis.DshFileInbox?.mount({ capture: captureConnection, url: apiUrl,
  subscribe: (connection, notice) => bgBridge()?.subscribeInbox?.(connection.server || bgBase(), connection.token, notice),
  owner: () => globalThis.DshSessionCache?.boundHost?.(state,state.server,state.token) || verifiedCachePeer(state.server,state.token) || state.server || location.origin,
  context: () => ({ sessionId: state.current, inChat: !$('view-session').classList.contains('hidden') }),
  sessionTitle: id => sessionTitleValue(state.byId.get(id)), openFiles: () => showView('view-files'),
  headers: connection => ({ authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': CAP?.isNativePlatform?.() ? 'app' : 'web', ...clientIdHeaders() }),
  native: () => CAP?.isNativePlatform?.() ? window.NativeFile : null })
globalThis.DshSessionDeck?.mount({
  mobile: true,
  onViewportChange: () => conversationView?.resizeViewport(),
  context: () => ({ sessionId: state.current, inChat: !$('view-session').classList.contains('hidden') }),
})
globalThis.DshApprovalSummary?.mount({ capture: captureConnection, items: () => state.approvals,
  url: (connection, path) => connection.server + path,
  headers: connection => ({ authorization: 'Bearer ' + connection.token, ...clientIdHeaders() }) })
globalThis.DshCua?.mount({
  session: () => state.current,
  visible: () => document.body.classList.contains('in-session'),
  entries: () => state.history?.visible || [],
  running: () => !!state.byId.get(state.current)?.running,
  connection: captureConnection,
  direct: () => !state.servers.some(s => s.url === state.server && s.pairing?.source === 'relay') &&
    globalThis.DshCua.localCandidate(state.server || location.href),
  attachment: chatImageAttachment,
  pending: () => state.questions.find(q => q.sessionId === state.current && q.questions?.some(cuaQuestion)),
  answer: openQuestionModal,
  cancel: cancelSession,
  async preview(sessionId, live, signal) {
    const single = live === 'shot'
    const path = (single ? '/remote/api/cua-snapshot' : '/remote/api/cua-preview') +
      '?sessionId=' + encodeURIComponent(sessionId) + (live === true ? '&live=1' : '')
    const response = await fetch(apiUrl(path), { method: single ? 'POST' : 'GET', headers: connectionHeaders(captureConnection()),
      signal: AbortSignal.any([signal, AbortSignal.timeout(single ? 10000 : 4000)]), cache: 'no-store', redirect: 'error' })
    if (!response.ok) throw Error('CUA preview unavailable')
    return response.json()
  },
})

if (!globalThis.DshTablet?.embedded) globalThis.DshCacheUpgrade?.mount({
  scopes:()=>state.servers.flatMap(server=>connectionCacheReadKeys('history',server.url,serverToken(server))),
  safe:()=>!window.DSHTheme?.isPicking?.()&&!state.current&&!state.approvals.length&&!state.questions.length&&!composerSending
    &&!document.querySelector('.pad-secondary')
    &&![...document.querySelectorAll('textarea,input:not([type="checkbox"]):not([type="radio"])')].some(input=>input.getBoundingClientRect().width&&input.value)
    &&!document.querySelector('[data-transfer-id]')&&!state.sessions.some(session=>session.running)
})

// 思考过程机器翻译：官方 cot-translation 插件启用时，展开的思考行可切换译文/原文。
globalThis.DshReasoningTranslation?.attach({
  sessionId:()=>state.current,
  connectionKey:()=>state.server+'\u0000'+state.token,
  rpc:(method,payload,timeout,signal)=>rpc(method,payload,timeout,signal),
  language:()=>I18N.lang==='en'?'en':'zh',
  source:key=>window.DshActivity?.reasoningSource?.(key)||'',
  labels:()=>({original:t('reasoning.original'),translation:t('reasoning.translation'),translate:t('reasoning.translate'),
    translating:t('reasoning.translating'),failed:t('reasoning.translationFailed'),retry:t('reasoning.retry')}),
})

// Keep this after the module bindings used by the connection setters.
startupConnectionPrepared = prepareNativeSessionList()
