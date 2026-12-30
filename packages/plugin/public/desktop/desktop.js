/* DSH Remote 桌面端 WebUI · 零依赖 · 只引用 --dsr-* 皮肤变量 */
'use strict'

const I18N = window.I18N
const t = (k, v) => I18N.t(k, v)
I18N.init(window.DESKTOP_STR)

const $ = (id) => document.getElementById(id)
const LS = {
  // Browser sessions must never inherit another user's saved hosts or keys.
  transient(k) { return globalThis.DshWebSession && ['token','server','servers','servers-v2','activeServer'].includes(k) },
  key(k) { return globalThis.DshSessionCache?.preferenceKey?.(k,historyCacheScope) || k },
  get(k, d) { if (this.transient(k)) return d; try { return localStorage.getItem(this.key(k)) ?? d } catch { return d } },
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
const CAP = window.Capacitor || null

/* ---------------- 皮肤 ---------------- */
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
function themeGet() {
  if (globalThis.DSHTheme) return globalThis.DSHTheme.get()
  const v = LS.get('dshTheme', '')
  return THEME_META.some(m => m.id === v) ? v : 'fish'
}
function themeApply() {
  const v = themeGet()
  if (!globalThis.DSHTheme) document.documentElement.setAttribute('data-theme', v)
  const btn = $('btn-theme')
  if (btn) btn.textContent = globalThis.DSHTheme?.currentSkin?.()?.name || t('ds.theme.' + v)
  return v
}
function themeSet(id) { window.DSHTheme.set(id); themeApply() }
globalThis.addEventListener?.('dsh-theme-change', themeApply)
themeApply()

/* ---------------- 状态 ---------------- */
function emptyDesktopHistory() {
  return { seqs: new Set(), visible: [], hasMore: false, loading: false, minSeq: Infinity, partialReasoning: new Map(), loaded:false, cached:false, tailEvicted:false }
}
const state = {
  token: window.DshWebSession?.handle || LS.get('token', ''),
  wsTicket: { token: '', server: '', value: '', expiresAt: 0 },
  server: '',
  servers: [], // { id, url, note, group, token }; connection identity = URL + token
  groups: ['默认'],
  activeGroup: '默认',
  autoSelect: { '默认': true },
  groupActive: { '默认': '' },
  serverLatency: {}, // URL + token -> latest /health latency
  gatewayHealth: {},
  selectingServer: false,
  sessions: [],
  sessionSort: LS.get('sessionSort', 'time') === 'workspace' ? 'workspace' : 'time',
  byId: new Map(),
  current: null,
  sessionRecovery: { status: 'idle', error: '' },
  pendingProjections: new Map(),
  lastStreamResyncAt: 0,
  hostInfo: null,
  history: emptyDesktopHistory(),
  approvals: [],
  approvalRecords: new Map(),
  approvalStore: null,
  questions: [],
  queues: {},
  sessionActivity: new Set(),
  compactionBootAt: Date.now(),
  compactions: {},
  pendingCommands: {},
  compactionPollTimer: null,
  compactionClockTimer: null,
  sessionTurnTimes: {},
  questionModal: null,
  streamsOk: { mux: false, host: false },
  streamMode: 'ws', // 'ws' | 'poll'
  pollSeq: { mux: 0, host: 0 },
  fs: { path: null, initial: null, loaded: false, loading: false, roots: [], rootIndex: 0 },
  models: { loaded: false, loading: false, groups: [], current: null, failures: [] },
  workspaces: [],
  wb: { bound: false, path: '', title: '', expanded: false, projects: null, open: null, apiMissing: false },
  archivedIds: [],
  pinnedIds: [],
  view: 'sessions',
  subagentSessions: {}
}

// Increment on every identity transition, including A -> B -> A and token edits.
let connectionGeneration = 0, sessionsRequest = 0, filesRequest = 0, workbenchRequest = 0
for (const key of ['server', 'token']) {
  let value = state[key]
  Object.defineProperty(state, key, {
    enumerable: true,
    get: () => value,
    set(next) {
      if (next === value) return
      cancelHistoryLoad()
      value = next; connectionGeneration++
      state.approvalStore?.leave()
      if (typeof sessionManager !== 'undefined') sessionManager?.reset()
      window.DshSlashSuggestions?.close()
      window.DshImagePreview?.reset?.()
      clearTimeout(state.refreshTimer); state.refreshTimer = null
      state.sessions = []; state.byId.clear(); state.pendingProjections.clear(); state.runtimeErrors = new Map()
      state.hostInfo = null
      resetRealtimeConnection()
      if (typeof planReviewController !== 'undefined') planReviewController?.reset?.()
      if (typeof turnDiffController !== 'undefined') turnDiffController?.reset?.()
      if (typeof approveApproval === 'function') approveApproval.inFlight = null
      state.current = null; state.history = emptyDesktopHistory(); state.subagentSessions = {}; window.DshSubagents?.reset()
      state.composerFiles?.clear()
      state.models = { loaded: false, loading: false, groups: [], current: null, failures: [] }
      state.approvals = []; state.questions = []; state.questionModal = null
      state.queues = {}; state.compactions = {}; state.compactionTerminals = {}; state.compactionSeqs = {}; state.compactionBootAt = Date.now(); state.pendingCommands = {}; state.sessionTurnTimes = {}
      state.sessionActivity = new Set()
      if (typeof clearFsServerViewDesktop === 'function') clearFsServerViewDesktop()
      else { state.fs.path = null; state.fs.initial = null; state.fs.loaded = false; state.fs.roots = []; state.fs.rootIndex = 0 }
      state.workspaces = []; state.archivedIds = []; state.pinnedIds = []; state.wb = { bound: false, path: '', projects: null }
      if (typeof scheduleFsReloadForServerDesktop === 'function') scheduleFsReloadForServerDesktop()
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
        queueMicrotask(()=>{if(identityGeneration===connectionGeneration&&typeof startOverviewDetection==='function')startOverviewDetection(true,true)})
        document.getElementById('history')?.replaceChildren?.()
        const generation=connectionGeneration
        queueMicrotask(()=>{if(generation!==connectionGeneration)return;if(typeof conversationView!=='undefined')conversationView?.reset();if(!state.current&&state.view==='view-chat')showView('view-sessions');restoreCachedSessionList()})
      }
      if (typeof document !== 'undefined') {
        for (const id of ['modal-workspace', 'modal-workspace-admin', 'modal-workbench', 'modal-question', 'modal-new-session', 'modal-rename']) document.getElementById(id)?.classList.add('hidden')
        if (typeof renderNotifStack === 'function') renderNotifStack()
      }
    },
  })
}
function captureConnection() {
  const generation = connectionGeneration, server = state.server, token = state.token
  return { server, token, generation, valid: () => generation === connectionGeneration && server === state.server && token === state.token }
}

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])) }
function short(id) { return '…' + String(id).slice(-8) }
function fmtTime(ts) {
  if (!ts) return '—'
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
function fmtTokens(n) {
  n = Number(n) || 0
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'K'
  return String(Math.round(n))
}
function fmtCost(n) { return '¥' + (Number(n) || 0).toFixed(2) }
function fmtSize(n) {
  n = Number(n) || 0
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB'
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB'
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
  return n + ' B'
}
function toast(text, kind = '') {
  const el = $('toast')
  el.textContent = text
  el.className = 'ds-toast ' + kind
  clearTimeout(toast._t)
  toast._t = setTimeout(() => el.classList.add('hidden'), 2600)
}

/* ---------------- 预设提示词 ---------------- */
const PRESETS_KEY = 'dshPromptPresets'
function readPresets() {
  try {
    const v = JSON.parse(LS.get(PRESETS_KEY, '[]') || '[]')
    return Array.isArray(v) ? v.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.text === 'string') : []
  } catch { return [] }
}
function renderPresetMenuDesktop() {
  const btn = $('btn-preset')
  const menu = $('preset-menu')
  if (!btn || !menu) return
  const list = readPresets()
  btn.style.display = ''
  menu.classList.add('hidden')
  if (!list.length) {
    menu.innerHTML = `<div class="ds-empty">${esc(t('ds.presetsEmpty'))}</div><div class="ds-empty ds-presets-guide">${esc(t('ds.presetsGuide'))}</div>`
    return
  }
  menu.innerHTML = list.map(p => `<button class="ds-action-item" data-ds-preset="${esc(p.id)}">${esc(p.name)}</button>`).join('')
}
const PRESET_NAME_MAX = 20
const PRESET_TEXT_MAX = 2000
const PRESET_LIMIT = 20
function renderPresetSummary() {
  const home = $('preset-count-home')
  const modal = $('preset-count')
  const n = readPresets().length
  if (home) home.textContent = `· ${n}/${PRESET_LIMIT}`
  if (modal) modal.textContent = `${n}/${PRESET_LIMIT}`
}
function writePresets(list) {
  LS.set(PRESETS_KEY, JSON.stringify(list))
  renderPresetSummary()
  renderPresets()
  renderPresetMenuDesktop()
}
function renderPresets() {
  const box = $('preset-list')
  if (!box) return
  const list = readPresets()
  renderPresetSummary()
  if (!list.length) {
    box.innerHTML = `<div class="ds-preset-empty">${esc(t('presets.empty'))}</div>`
    return
  }
  box.innerHTML = list.map(p => `<div class="ds-preset-row">
    <div class="ds-preset-main"><div class="ds-preset-name">${esc(p.name)}</div><div class="ds-preset-preview">${esc((p.text || '').slice(0, 60))}</div></div>
    <button class="ds-mini-btn" data-preset-edit="${esc(p.id)}">${t('presets.edit')}</button>
    <button class="ds-mini-btn" data-preset-del="${esc(p.id)}">${t('presets.delete')}</button>
  </div>`).join('')
  box.querySelectorAll('[data-preset-edit]').forEach(b => b.addEventListener('click', () => editPreset(b.dataset.presetEdit)))
  box.querySelectorAll('[data-preset-del]').forEach(b => b.addEventListener('click', () => deletePreset(b.dataset.presetDel)))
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
function openPresetModal() {
  renderPresets()
  const modal = $('modal-presets')
  if (modal) modal.classList.remove('hidden')
}
function closePresetModal() {
  const modal = $('modal-presets')
  if (modal) modal.classList.add('hidden')
}
function togglePresetMenuDesktop() {
  const menu = $('preset-menu')
  if (!menu) return
  menu.classList.toggle('hidden')
}
function toggleCmdMenuDesktop() {
  const menu = $('cmd-menu')
  if (!menu) return
  const willOpen = menu.classList.contains('hidden')
  if (willOpen) {
    void window.DshSlashSuggestions?.openPanel()
    void refreshPermissionPresetsDesktop()
  }
  menu.classList.toggle('hidden', !willOpen)
}

/* 主机权限模式（沙箱+审批捆绑）目录；直接列在“指令”菜单里，旧主机回退三种沙箱模式。 */
function currentPermissionPreset() {
  const perms = state.current ? proj(state.byId.get(state.current), 'permissions') : null
  return typeof perms?.currentValue === 'string' ? perms.currentValue : ''
}
let permissionPresetRequest = 0
function refreshPermissionPresetsDesktop() {
  const box = $('cmd-perm-inline')
  if (!box || !window.DshPermissionPresets) return
  const request = ++permissionPresetRequest
  const sessionId = state.current
  const permissionConnection = captureConnection()
  return window.DshPermissionPresets.open({
    container: box,
    current: currentPermissionPreset(),
    connection: permissionConnection,
    currentValid: () => permissionConnection.valid() && state.current === sessionId && request === permissionPresetRequest,
    rpc,
    t,
    toast,
    request: async value => {
      if (!permissionConnection.valid() || !sessionId || state.current !== sessionId || request !== permissionPresetRequest) return false
      return runSlashCommand('/permission ' + value, true)
    },
    close: () => { $('cmd-menu')?.classList.add('hidden') },
  })
}

/* ---------------- 模型 / 思考深度 ---------------- */
function toggleModelMenuDesktop() {
  const menu = $('model-menu')
  if (!menu) return
  const willOpen = menu.classList.contains('hidden')
  menu.classList.toggle('hidden', !willOpen)
  if (willOpen && !state.models.loaded && !state.models.loading) loadSessionModels()
}

async function loadSessionModels() {
  if (!state.current || state.models.loading) return
  const connection = captureConnection(), sessionId = state.current, models = state.models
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
    if (e.message === 'AUTH') { toast(t('ds.toastAuth'), 'err'); state.models.loading = false; renderModelMenu(); return }
    toast(t('models.loadFailed', { msg: e.message }), 'err')
  }
  state.models.loading = false
  renderModelMenu()
}

function renderModelMenu() {
  const box = $('model-menu')
  if (!box) return
  if (state.models.loading) { box.innerHTML = `<div class="ds-model-head">${t('menu.modelTitle')}</div><span>${t('models.loading')}</span>`; return }
  const groups = state.models.groups || []
  if (!groups.length) {
    box.innerHTML = `<div class="ds-model-head">${t('menu.modelTitle')}</div><span>${(state.models.failures || []).map(f => esc(f.name) + ' ' + t('models.unavailable')).join('；') || t('models.none')}</span>`
    return
  }
  const cur = state.models.current
  box.innerHTML = `<div class="ds-model-head">${t('menu.modelTitle')}</div>` + groups.map(g => `
    <div class="ds-model-group">
      <div class="ds-model-provider">${esc(g.name || g.id)}</div>
      <div class="ds-model-chips">${(g.models || []).map(m => {
        const isCur = cur && cur.provider === g.id && cur.model === m.id
        return `<button class="ds-model-chip ${isCur ? 'current' : ''}" data-model="${esc(m.id)}" data-provider="${esc(g.id)}">${esc(m.name || m.id)}</button>`
      }).join('')}</div>
    </div>`).join('') + `<div class="ds-model-effort-group" id="model-effort-group"><div class="ds-model-provider">${t('menu.effortTitle')}</div><div class="ds-model-chips" id="model-efforts"></div></div>`
  box.querySelectorAll('[data-model]').forEach(btn =>
    btn.addEventListener('click', () => selectSessionModel(btn.dataset.provider, btn.dataset.model)))
  renderEffortMenu()
}

function renderEffortMenu() {
  const group = $('model-effort-group')
  const box = $('model-efforts')
  if (!group || !box) return
  const cur = state.models.current
  const provider = (state.models.groups || []).find(g => g.id === cur?.provider)
  const model = (provider?.models || []).find(m => m.id === cur?.model)
  const { efforts, defaultEffort, custom } = reasoningEffortOptions(model)
  group.classList.toggle('hidden', !cur || !efforts.length)
  box.innerHTML = efforts.map(e => {
    const isCur = cur?.reasoningEffort === e.id || (!cur?.reasoningEffort && e.id === defaultEffort)
    return `<button class="ds-model-chip ${isCur ? 'current' : ''}" data-effort="${esc(e.id)}" title="${esc(e.description || '')}">${esc(e.name || e.id)}</button>`
  }).join('') + (custom ? `<span class="ds-effort-hint">${esc(t('models.effortCustomHint'))}</span>` : '')
  box.querySelectorAll('[data-effort]').forEach(btn =>
    btn.addEventListener('click', () => selectSessionEffort(btn.dataset.effort)))
}

function reasoningEffortOptions(model) {
  const raw = Array.isArray(model?.reasoning?.efforts) && model.reasoning.efforts.length
    ? model.reasoning.efforts
    : (Array.isArray(model?.reasoningEfforts) && model.reasoningEfforts.length ? model.reasoningEfforts : null)
  const names = { low: t('models.effortLow'), high: t('models.effortHigh'), max: t('models.effortMax'), off: t('models.effortOff') }
  if (raw) {
    return {
      efforts: raw.map(e => typeof e === 'string' ? { id: e, name: names[e] || e } : e),
      defaultEffort: model?.reasoning?.defaultEffort,
      custom: !model?.reasoning?.efforts
    }
  }
  return { efforts: ['low', 'high', 'max'].map(id => ({ id, name: names[id] })), defaultEffort: undefined, custom: true }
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
  let online = false
  try { online = navigator.onLine !== false } catch {}
  return {
    surface: 'Desktop web',
    appVersion: report.client?.version || '',
    gatewayVersion: health?.version || '',
    gatewayOk: health?.ok === true,
    gatewayReachable: health?.upstreamReachable,
    dshVersion: state.hostInfo?.version || '',
    host: currentServerEntry()?.note || state.server || location.host,
    mux: state.streamsOk?.mux ? 'connected' : state.streamMode || 'unknown',
    hostEvents: state.streamsOk?.host ? 'connected' : state.streamMode || 'unknown',
    online,
  }
}
function openDoctor() {
  if (!window.DshDoctor) {
    toast(t('ds.feedbackSubmitFailed', { msg: 'doctor unavailable' }), 'err')
    return
  }
  const session = state.byId.get(state.current)
  const cwd = sessionCwd(session)
  const workspace = workspaceItems().find(item => item.path === cwd)
  const connection=captureConnection(), accessToken=state.token
  window.DshDoctor.open({
    connection,
    loadTarget:()=>window.DshDoctorEntry.loadTarget({url:apiUrl,headers:{authorization:'Bearer '+accessToken},connection}),
    surface: 'desktop',
    rpc: (method, payload) => rpc(method, payload),
    openSession: async id => { await openSession(id); return connection.valid() && state.current===id && !$('view-chat').classList.contains('hidden') },
    workspaceId: workspace?.workspaceId || '',
    cwd: cwd || '',
    environment: doctorEnvironment,
    diagnostics: () => globalThis.DshDiagnostics?.report?.(),
    exportDiagnostics: () => globalThis.DshDiagnostics?.download?.(),
    copy: copyText,
    toast,
  })
}
function openFeedbackModal() {
  document.querySelectorAll('#fb-chips .ds-fb-chip').forEach(b => b.classList.toggle('current', b.dataset.fbType === 'bug'))
  $('fb-msg').value = ''
  $('fb-contact').value = ''
  $('fb-include-diagnostics').checked = false
  $('fb-include-crashes').checked = false
  $('fb-crash-details').open = false
  updateFeedbackLength()
  void loadCrashPreview()
  $('modal-feedback').classList.remove('hidden')
  setTimeout(() => $('fb-msg').focus(), 50)
}
function closeFeedbackModal() { $('modal-feedback').classList.add('hidden') }
function openDonateModal() {
  const m = $('modal-donate')
  if (m) m.classList.remove('hidden')
}
/* ---------------- 更新内容弹窗 ---------------- */
const NOTES_KEY = 'seenNotesVersion'
let notesVersion = ''
let notesPages = []
let notesPage = 0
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
  if (!pa.pre && !pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  const sa = String(pa.pre).split('.'), sb = String(pb.pre).split('.')
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    const x = sa[i] ?? '', y = sb[i] ?? ''
    if (x === y) continue
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx && ny) { const d = Number(x) - Number(y); if (d) return d }
    else if (nx !== ny) return nx ? -1 : 1
    else { const d = x.localeCompare(y); if (d) return d }
  }
  return 0
}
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
  pageEl.textContent = t('ds.notesPage', { current: idx + 1, total })
}
function scrollNotes(dir) {
  const box = $('notes-pages')
  if (box) box.scrollBy({ left: dir * box.clientWidth, behavior: 'smooth' })
}
function openNotesModal(info) {
  if (!info?.version) return
  const history = Array.isArray(info.history) ? info.history.filter(h => h && typeof h.version === 'string' && typeof h.notes === 'string' && !String(h.version).includes('-rc')) : []
  const latestStable = history[0]?.version || info.version
  if (history.length) {
    const seen = LS.get(NOTES_KEY, '')
    let entries
    if (seen) entries = history.filter(h => cmpVersion(h.version, seen) > 0)
    else entries = history.slice(0, 3)
    if (!entries.length) return
    notesVersion = latestStable
    const vEl = $('notes-version')
    if (vEl) vEl.textContent = 'v' + latestStable
    renderNotesVersionPages(entries.slice().reverse())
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
async function checkNotesOnStart() {
  if (typeof window !== 'undefined' && window.DshWorkflow?.isMounted()) return
  try {
    const res = await fetch('../update.json?t=' + Date.now(), { cache: 'no-store' })
    if (!res.ok || res.redirected || !String(res.headers.get('content-type') || '').includes('application/json')) return
    const info = await res.json()
    if (!info || typeof info !== 'object' || !info.version) return
    if (typeof window !== 'undefined' && window.DshWorkflow?.isMounted()) return
    openNotesModal(info)
  } catch {}
}
async function loadCrashPreview() {
  const generation=loadCrashPreview.generation=(loadCrashPreview.generation||0)+1
  const connection=captureConnection(),preview=$('fb-crash-preview')
  preview.textContent=t('ds.feedbackCrashLoading')
  const selected=$('fb-include-diagnostics').checked,crashes=$('fb-include-crashes').checked
  if(!selected&&!crashes){preview.textContent=I18N.lang==='en'?'Select a log option above to preview the attachment.':'勾选上方日志选项后，可在这里预览拟上传的附件。';return}
  const read=async route=>{try{const response=await fetch(apiUrl(route),{headers:{authorization:'Bearer '+connection.token},signal:AbortSignal.timeout(5000),cache:'no-store'});if(!response.ok)throw Error();return await response.json()}catch{return {unavailable:true}}}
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
  const type = document.querySelector('#fb-chips .ds-fb-chip.current')?.dataset.fbType || 'bug'
  const message = $('fb-msg').value.trim()
  const contact = $('fb-contact').value.trim()
  const includeDiagnostics = $('fb-include-diagnostics').checked
  const includeCrashLogs = $('fb-include-crashes').checked
  const clientDiagnostics=includeDiagnostics?globalThis.DshDiagnostics?.report():null
  if (!message) { toast(t('ds.feedbackEmpty'), 'err'); return }
  if (message.length > 20000) { toast(t('ds.feedbackTooLong'), 'err'); return }
  const btn = $('fb-submit')
  btn.disabled = true
  const diagnostic=globalThis.DshDiagnostics?.start('feedback.submit')
  try {
    const res = await fetch(apiUrl('/feedback'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token },
      body: JSON.stringify({ type, message, contact, appVersion: clientDiagnostics?.client.version||'', includeDiagnostics, includeCrashLogs,...(clientDiagnostics?{clientDiagnostics}:{}) })
    })
    diagnostic?.end({phase:res.ok?'complete':'failed',httpStatus:res.status})
    let json = {}
    try { json = await res.json() } catch {}
    if (res.ok && json.ok) { closeFeedbackModal()
      const saved=json.diagnostics?.saved===true&&json.diagnostics.reportId===clientDiagnostics?.reportId
      toast(clientDiagnostics&&!saved?(I18N.lang==='en'?'Feedback received; complete diagnostic report not confirmed. Copy or export the local log.':'反馈已收到，但完整诊断日志未获保存确认，请复制或导出本地日志补充。'):t('ds.feedbackSubmitted'),clientDiagnostics&&!saved?'err':'ok')
    }
    else if (res.status === 429) { toast(t('ds.feedbackRateLimited'), 'err') }
    else if (json.error === 'message too long' && Number.isSafeInteger(json.max)) { toast(I18N.lang === 'en' ? 'This gateway limits feedback to ' + json.max + ' characters. Your full text is preserved; update the host gateway.' : '当前网关正文上限为 ' + json.max + ' 字符，全文已保留；请更新主机网关。', 'err') }
    else if (json.error === 'collector-message-limit') { toast(I18N.lang === 'en' ? 'The collector still limits feedback to ' + json.max + ' characters. Your full text is preserved; copy it before updating the collector.' : '收集器仍只支持 ' + json.max + ' 字符，全文已保留；可先复制全文，待收集器升级后再提交。', 'err') }
    else if (json.error === 'collector-body-limit') { toast(I18N.lang === 'en' ? 'The collector rejected the request size. Your full text is preserved; copy it before updating the collector.' : '收集器请求体超限，全文已保留；请先复制，待收集器升级后再提交。', 'err') }
    else if (json.error === 'feedback_service_unavailable') { toast(I18N.lang === 'en' ? 'Delivery is unconfirmed; it may have been received. Your text is preserved. Check before resubmitting.' : '发送结果未确认，可能已收到。全文已保留，请先核对，勿重复提交。', 'err') }
    else if (json.error === 'feedback-content-unconfirmed') { toast(I18N.lang === 'en' ? 'The content receipt did not match. It may have been received; check before resubmitting. Your text is preserved.' : '正文保存回执不一致，可能已收到；请先核对，勿重复提交。全文已保留。', 'err') }
    else { toast(t('ds.feedbackSubmitFailed', { msg: json.error || res.status }), 'err') }
  } catch(error) {
    diagnostic?.fail(error)
    toast(I18N.lang === 'en' ? 'Delivery is unconfirmed; it may have been received. Your text is preserved. Check before resubmitting.' : '发送结果未确认，可能已收到。全文已保留，请先核对，勿重复提交。', 'err')
  } finally {
    btn.disabled = false
  }
}
function showTip(text, anchorRect) {
  const tip = $('ds-tip')
  if (!tip) return
  tip.textContent = text
  tip.classList.remove('hidden')
  const margin = 8
  const tw = tip.offsetWidth
  const th = tip.offsetHeight
  let left = anchorRect.left + anchorRect.width / 2 - tw / 2
  left = Math.max(margin, Math.min(left, window.innerWidth - tw - margin))
  let top = anchorRect.top - th - 10
  if (top < margin) top = anchorRect.bottom + 10
  tip.style.left = left + 'px'
  tip.style.top = top + 'px'
}
function hideTip() { const tip = $('ds-tip'); if (tip) tip.classList.add('hidden') }

/* ---------------- API ---------------- */
function apiUrl(path) { return (state.server || '') + path }
let wsTicketPromise = null
let wsTicketConnection = null
async function getWsTicket() {
  // Only share an in-flight request; never reuse a previous handshake ticket.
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
        headers: { authorization: 'Bearer ' + token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() }
      })
      if (!res.ok) throw Object.assign(new Error('ws ticket HTTP ' + res.status), { status: res.status, unsupported: [404, 405, 501].includes(res.status) })
      return res.json()
    }
    const data = await (globalThis.DshNetwork?.readWithDeadline
      ? globalThis.DshNetwork.readWithDeadline(read,8000)
      : read(AbortSignal.timeout(8000)))
    if (!connection.valid()) throw new Error('stale ws ticket')
    if (!data?.ticket || !Number(data.expiresAt)) throw new Error('invalid ws ticket')
    state.wsTicket = { token, server, value: data.ticket, expiresAt: Number(data.expiresAt) }
    return data.ticket
  })()
  wsTicketPromise = job
  wsTicketConnection = connection
  try { return await job } finally { if (wsTicketPromise === job) { wsTicketPromise = null; wsTicketConnection = null } }
}
async function rpc(method, payload = {}, timeoutMs = 45000, cancellation = null) {
  const diagnostic=globalThis.DshDiagnostics?.start('rpc',{method,sessionId:payload.sessionId,server:state.server})
  try {
  const opts = {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() },
    body: JSON.stringify({ type: 'client-request', rpcId: uuid(), method, payload })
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
  if (!full?.result) throw new Error('bad response')
  if (!full.result.ok) {
    const err = full.result.error || {}
    const error = new Error(err.code === 'session/migration-required' ? t('session.migrationRequired') : err.message || 'dsh error')
    error.code = err.code
    error.rpcRejected = true
    throw error
  }
  diagnostic?.end({phase:'complete'})
  return full.result.value
  } catch(error) { diagnostic?.fail(error);throw error }
}
async function respond(rpcId, value) {
  const opts = {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() },
    body: JSON.stringify({ type: 'client-response', rpcId, result: { ok: true, value } })
  }
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    opts.signal = AbortSignal.timeout(15000)
  }
  const cursors = state.pollSeq
  const epoch = cursors?.muxEpoch
  const res = await fetch(apiUrl('/api/respond' + (epoch ? '?expectedEpoch=' + encodeURIComponent(epoch) : '')), opts)
  if (res.status === 401) throw new Error('AUTH')
  const receipt = await res.json()
  if (cursors?.muxEpoch !== epoch) throw new Error('upstream-changed')
  if (!res.ok || typeof receipt?.accepted !== 'boolean') throw new Error(t('ds.feedbackNetworkError'))
  return receipt?.accepted === true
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
  else toast(t('ds.sendUnconfirmedSwitched', { host: operationPendingHost(connection) }), 'err')
}
async function safeRpc(method, payload, errText) {
  const connection = captureConnection()
  try { const value = await rpc(method, payload); return connection.valid() ? value : null }
  catch (e) {
    if (e.operationPending) { notifyPendingOperation(e, connection); return null }
    if (!connection.valid()) return null
    if (e.message === 'AUTH') { toast(t('ds.toastAuth'), 'err'); return null }
    toast(errText ? `${errText}：${e.message}` : e.message, 'err')
    return null
  }
}
let hostDescribePromise = null
let hostDescribeConnection = null
let hostDescribeRetryTimer = null
let hostDescribeFailures = 0

function scheduleHostDescribeRetryDesktop() {
  if (!state.token || hostDescribeRetryTimer) return
  const delays = [2000, 5000, 15000, 30000, 60000]
  const delay = delays[Math.min(Math.max(0, hostDescribeFailures - 1), delays.length - 1)]
  hostDescribeRetryTimer = setTimeout(() => {
    hostDescribeRetryTimer = null
    void refreshHostDescriptionDesktop()
  }, delay)
}

async function refreshHostDescriptionDesktop({ notify = false } = {}) {
  if (!state.token) return null
  if (hostDescribePromise && hostDescribeConnection?.valid()) return hostDescribePromise
  const connection = captureConnection()
  hostDescribeConnection = connection
  const job = (async () => {
    try {
      const host = await rpc('host.describe', {}, 5000)
      if (!connection.valid()) return null
      state.hostInfo = host
      hostDescribeFailures = 0
      if (hostDescribeRetryTimer) clearTimeout(hostDescribeRetryTimer)
      hostDescribeRetryTimer = null
      renderOverviewDesktop()
      return host
    } catch (error) {
      if (!connection.valid()) return null
      hostDescribeFailures++
      scheduleHostDescribeRetryDesktop()
      if (notify) toast(error.message === 'AUTH' ? t('ds.toastAuth') : error.message, 'err')
      return null
    } finally {
      if (hostDescribePromise === job) { hostDescribePromise = null; hostDescribeConnection = null }
    }
  })()
  hostDescribePromise = job
  return job
}
function uuid() {
  try { return crypto.randomUUID() } catch { return 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2) }
}

/* ---------------- 多服务端分组管理（与 App 共用 servers-v2） ---------------- */
function newServerId() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }
function ensureGroup(name) {
  if (!name) name = '默认'
  if (!state.groups.includes(name)) state.groups.push(name)
  if (!(name in state.autoSelect)) state.autoSelect[name] = true
  if (!(name in state.groupActive)) state.groupActive[name] = ''
  return name
}
function groupServers(g) { return state.servers.filter(s => s.group === g) }
function activeServers() { return groupServers(state.activeGroup) }
function normalizedServerToken(token) { return typeof token === 'string' ? token.trim() : '' }
function serverIdentity(url, token) {
  url = globalThis.DshSessionCache?.endpoint?.(url) ?? url
  return `${String(url || '').replace(/\/+$/, '')}\u0000${normalizedServerToken(token)}`
}
function serverKey(server) { return serverIdentity(server?.url ?? server, server?.token) }
function serverToken(server) { return normalizedServerToken(server?.token) }
function desktopRouteHost(s) {
  return s?.pairing?.id || s?.treeHost || s?.connectedTreeHost || ''
}
function canSyncLegacyGroup(group) {
  return currentServerEntry()?.group === group && !groupServers(group).some(desktopRouteHost)
    && state.token && state.token !== globalThis.DshWebSession?.handle
}
function currentServerEntry() {
  return state.servers.find(s => s.group === state.activeGroup && s.url === state.server && serverToken(s) === state.token)
    || state.servers.find(s => s.url === state.server && serverToken(s) === state.token)
    || null
}

function migrateServersV1() {
  if (LS.get('servers-v2', null) !== null) return
  let arr = null
  try { arr = JSON.parse(LS.get('servers', '')) } catch {}
  if (!Array.isArray(arr)) {
    const legacy = LS.get('server', '')
    arr = legacy ? [legacy] : []
  }
  const urls = arr.map(s => String(s || '').trim().replace(/\/+$/, '')).filter(s => /^https?:\/\//i.test(s))
  state.servers = urls.map((url, i) => ({ id: 's' + (i + 1), url, note: '', group: '默认', token: normalizedServerToken(state.token) }))
  state.groups = ['默认']; state.activeGroup = '默认'
  state.autoSelect = { '默认': true }; state.groupActive = { '默认': '' }
  const active = LS.get('activeServer', '')
  if (active === 'origin') state.server = ''
  else {
    const hit = state.servers.find(s => s.url === active)
    state.server = hit ? hit.url : (state.servers[0]?.url || '')
    state.groupActive['默认'] = hit ? hit.id : (state.servers[0]?.id || '')
  }
  saveServers()
}
function loadServers() {
  let data = null
  try { data = JSON.parse(globalThis.DshSessionCache?.loadBook ? globalThis.DshSessionCache.loadBook(LS) : LS.get('servers-v2', '')) } catch {}
  if (!data || !Array.isArray(data.servers)) { migrateServersV1(); return }
  const legacyToken = normalizedServerToken(state.token || LS.get('token', ''))
  // The mobile layout also writes this address book. Preserve its route
  // metadata, but do not restore a claim observed only in a previous session.
  state.hostNumbers = data.hostNumbers
  state.hostAliases = data.hostAliases
  state.primaryHostId = data.primaryHostId
  state.removedLocalHosts = data.removedLocalHosts
  state.excludedTreeRoutes = data.excludedTreeRoutes
  state.treeRouteState = data.treeRouteState
  state.servers = data.servers.filter(s => s && typeof s.url === 'string').map(({connectedTreeHost, ...s}) => ({
    ...s, id: s.id || newServerId(), url: s.url.replace(/\/+$/, ''), note: s.note || '', group: s.group || '默认',
    token: s.token == null ? legacyToken : normalizedServerToken(s.token),
  }))
  state.groups = Array.isArray(data.groups) && data.groups.length ? data.groups : ['默认']
  state.activeGroup = state.groups.includes(data.activeGroup) ? data.activeGroup : '默认'
  state.autoSelect = data.autoSelect || {}
  state.groupActive = data.groupActive || {}
  globalThis.DshSessionCache?.tidyRoutes?.(state)
  ensureGroup('默认')
  for (const s of state.servers) ensureGroup(s.group)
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
    state.token = ''
  }
}
function saveServers() {
  const raw = JSON.stringify({
    servers: state.servers, hostNumbers: state.hostNumbers, hostAliases: state.hostAliases, primaryHostId: state.primaryHostId, groups: state.groups, activeGroup: state.activeGroup,
    removedLocalHosts: state.removedLocalHosts,
    ...(globalThis.DshSessionCache?.connectionFields?.(state) || {disconnected: !state.server && !state.token && !!state.servers.length}),
    excludedTreeRoutes: state.excludedTreeRoutes, treeRouteState: state.treeRouteState,
    autoSelect: state.autoSelect, groupActive: state.groupActive,
  })
  if (globalThis.DshSessionCache?.saveBook)
    return globalThis.DshSessionCache.saveBook(LS,raw,()=>toast(I18N.lang==='en'?'Address book changed in another window. Reload before editing.':'其他窗口已更新地址簿，本次未保存。请刷新后再编辑。','err'))
  return LS.set('servers-v2',raw)
}
function serverCandidates(targetHost, group = state.activeGroup, targetId) {
  const list = state.servers.filter(s => s.group === group &&
    (!targetHost || desktopRouteHost(s) === targetHost) && (!targetId || s.id === targetId))
  if (!list.length && !targetHost && !targetId && !state.servers.length && !state.server && group === '默认' && location.origin)
    return [{ id: 'origin', url: location.origin, token: state.token, origin: true }]
  const current = list.find(s => s.url === state.server && serverToken(s) === state.token)
  const anchor = current || list.find(s => s.id === state.groupActive[group]) || list[0]
  // An address group is a UI preference. Its members can belong to different
  // computers or to different controllers on the same computer.
  return list.filter(s => desktopRouteHost(s) === desktopRouteHost(anchor) && serverToken(s) === serverToken(anchor))
}
function pingServer(base, token, verifyHost = false, entry) {
  const host = desktopRouteHost(entry)
  if (globalThis.DshNetwork?.requiresRelayPairing?.(entry)) return Promise.resolve(Infinity)
  if (host) return DshNetwork.pairingAddresses(base, token, host)
    .then(book => book?.id === host ? pingVerifiedServer(base,token,verifyHost) : Infinity, () => Infinity)
  return pingVerifiedServer(base,token,verifyHost)
}
function pingVerifiedServer(base, token, verifyHost) {
  const u = String(base || '').replace(/\/+$/, '')
  return DshNetwork.probeGateway(u, {
    verifyHost,
    headers: token === undefined ? undefined : { authorization: token ? 'Bearer ' + token : '', 'x-dsh-remote-client': 'web', ...clientIdHeaders() },
    onHealth: health => {
      state.gatewayHealth[u] = health
      renderOverviewDesktop()
    },
  })
}
function activeGatewayCapability(name) {
  const capabilities = activeGatewayHealth()?.capabilities
  if (!capabilities || !Object.prototype.hasOwnProperty.call(capabilities, name)) return null
  return Number(capabilities[name]) > 0
}

function activeGatewayHealth() {
  const key = String(state.server || location.origin || '').replace(/\/+$/, '')
  return state.gatewayHealth[key] || null
}

function dshReachable() {
  return connectionSnapshot().links.dsh.state === 'ok'
}

async function selectFastestServer({ silent = false, reconnect = true, targetGroup, targetHost, targetId } = {}) {
  // Cold start may clear the active token while verifying a specific saved host.
  if (silent && !targetGroup && !targetHost && !targetId && !state.server && !state.token) return
  if (silent && globalThis.DshWebSession?.handle === state.token && state.token) return
  const request = selectFastestServer.request = (selectFastestServer.request || 0) + 1
  const connection = captureConnection(), previousGroup = state.activeGroup, group = targetGroup ?? previousGroup
  const policy = JSON.stringify([state.autoSelect[group], state.groupActive[group], state.servers])
  const valid = () => connection.valid() && request === selectFastestServer.request && state.activeGroup === previousGroup && policy === JSON.stringify([state.autoSelect[group], state.groupActive[group], state.servers])
  state.selectingServer = true
  try {
    if (!silent) toast(t('ds.speedTesting'))
    const candidates = serverCandidates(targetHost, group, targetId)
    let chosen = ''
    let chosenToken = state.token
    let best = null
    let ms = Infinity
    if (!targetId && state.autoSelect[group] !== false) {
      const probes = candidates.map(async server => [server, await pingServer(server.url, server.token, !!targetGroup, server)])
      const measured = (silent || targetGroup) && globalThis.DshNetwork?.firstPairedRoute
        ? await DshNetwork.firstPairedRoute(probes) : await Promise.all(probes)
      if (!valid()) return null
      for (const [server, latency] of measured) state.serverLatency[serverKey(server)] = latency
      best = measured.filter(([, latency]) => Number.isFinite(latency)).sort((a,b) => a[1]-b[1])[0]?.[0] || null
      const sameOrigin = best?.url === location.origin && best.origin
      chosen = best ? (sameOrigin ? '' : best.url) : (state.server || '')
      chosenToken = best ? serverToken(best) : state.token
      ms = best ? state.serverLatency[serverKey(best)] : Infinity
    } else {
      const manual = state.groupActive[group]
      best = candidates.find(s => s.id === manual) || candidates[0]
      if (!best) return null
      chosen = best.origin ? '' : best.url
      chosenToken = serverToken(best)
      ms = await pingServer(best.url, chosenToken, !!targetGroup, best)
      if (!valid()) return null
      state.serverLatency[serverKey(best)] = ms
      if (!targetGroup && !Number.isFinite(ms)) return null
    }
    if (!valid()) return null
    if (targetGroup) {
      if (!Number.isFinite(ms)) { toast(t('ds.speedAllDown'),'err'); return null }
      state.activeGroup=group
      if (best && !best.origin) state.groupActive[group] = best.id
      if (chosen===state.server && chosenToken===state.token) saveServers()
    }
    renderServers()
    if (chosen !== state.server || chosenToken !== state.token) {
      state.hostInfo = null
      hostDescribeFailures = 0
      if (hostDescribeRetryTimer) clearTimeout(hostDescribeRetryTimer)
      hostDescribeRetryTimer = null
      resetFsForServerDesktop()
      state.server = chosen
      state.token = chosenToken
      LS.set('token', state.token)
      if (best) { const srv = state.servers.find(s => s.id === best.id); if (srv) state.groupActive[state.activeGroup] = srv.id }
      saveServers()
      renderServers()
      if (!silent) {
        if (chosen) toast(t('ds.speedSwitched', { url: chosen, ms: Number.isFinite(ms) ? ms : 0 }), 'ok')
      }
      if (reconnect && state.token) { openStreams(); refreshSessions() }
    } else if (!silent) {
      if (best && state.autoSelect[group] !== false) toast(t('ds.speedAlreadyBest', { url: chosen, ms: state.serverLatency[serverKey(best)] }), 'ok')
      else if (chosen) toast(t('ds.speedManualUsing', { url: chosen, ms: Number.isFinite(ms) ? ms : '—' }), 'ok')
      else toast(t('ds.speedAllDown'), 'err')
    }
    return chosen
  } finally { if (request === selectFastestServer.request) state.selectingServer = false }
}

function serverTitle(s) { return s.note || s.url }
function renderGroupSelect() {
  const label = $('group-select-label')
  const menu = $('group-select-menu')
  if (!label || !menu) return
  label.textContent = state.activeGroup
  $('group-select-btn')?.setAttribute('aria-label', t('ds.groupsCurrentLabel', { group: state.activeGroup }))
  menu.innerHTML = state.groups.map(g => `<button type="button" class="ds-group-option ${g === state.activeGroup ? 'current' : ''}" data-group-option="${esc(g)}">${esc(g)}${g === state.activeGroup ? ' ✓' : ''}</button>`).join('')
  menu.querySelectorAll('[data-group-option]').forEach(b => b.addEventListener('click', () => {
    closeGroupMenu()
    if (b.dataset.groupOption !== state.activeGroup) switchGroup(b.dataset.groupOption)
  }))
}
function toggleGroupMenu() { $('group-select-menu').classList.toggle('hidden') }
function closeGroupMenu() { $('group-select-menu').classList.add('hidden') }

let desktopGroupDrawerReturnFocus = null

function desktopGroupDrawerOpen() {
  return !$('ds-group-drawer')?.classList.contains('hidden')
}

function renderDesktopGroupDrawer() {
  const trigger = $('ds-group-drawer-trigger')
  const brandGroup = $('ds-brand-group-name')
  const current = $('ds-group-drawer-current')
  const list = $('ds-group-drawer-list')
  if (brandGroup) brandGroup.textContent = state.activeGroup
  if (trigger) trigger.setAttribute('aria-label', t('ds.groupsDrawerOpen') + '：' + state.activeGroup)
  if (current) current.textContent = state.activeGroup
  if (!list) return
  list.innerHTML = state.groups.map(group => {
    const servers = groupServers(group)
    const selected = group === state.activeGroup
    return `<button type="button" class="ds-group-drawer-option ${selected ? 'current' : ''}" data-ds-quick-group="${esc(group)}" ${selected ? 'aria-current="true"' : ''}>
      <span class="ds-group-drawer-mark" aria-hidden="true"></span>
      <span class="ds-group-drawer-copy"><span class="ds-group-drawer-name">${esc(group)}</span><span class="ds-group-drawer-meta">${t('ds.groupsServerCount', { count: servers.length })}</span></span>
      <span class="ds-group-drawer-check" aria-hidden="true">${selected ? '✓' : ''}</span>
    </button>`
  }).join('')
}

function openDesktopGroupDrawer() {
  const drawer = $('ds-group-drawer')
  const backdrop = $('ds-group-drawer-backdrop')
  const trigger = $('ds-group-drawer-trigger')
  if (!drawer || !backdrop || !trigger) return
  renderDesktopGroupDrawer()
  desktopGroupDrawerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : trigger
  drawer.classList.remove('hidden')
  backdrop.classList.remove('hidden')
  trigger.setAttribute('aria-expanded', 'true')
  requestAnimationFrame(() => (drawer.querySelector('[data-ds-quick-group].current') || drawer.querySelector('[data-ds-quick-group]') || drawer).focus({ preventScroll: true }))
}

function closeDesktopGroupDrawer({ restoreFocus = true } = {}) {
  const drawer = $('ds-group-drawer')
  const backdrop = $('ds-group-drawer-backdrop')
  const trigger = $('ds-group-drawer-trigger')
  if (!drawer || !backdrop || drawer.classList.contains('hidden')) return
  drawer.classList.add('hidden')
  backdrop.classList.add('hidden')
  trigger?.setAttribute('aria-expanded', 'false')
  if (restoreFocus) (desktopGroupDrawerReturnFocus || trigger)?.focus({ preventScroll: true })
  desktopGroupDrawerReturnFocus = null
}

function keepDesktopGroupDrawerFocus(event) {
  if (!desktopGroupDrawerOpen()) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeDesktopGroupDrawer()
    return
  }
  if (event.key !== 'Tab') return
  const drawer = $('ds-group-drawer')
  const targets = [...drawer.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
  if (!targets.length) return
  const first = targets[0]
  const last = targets[targets.length - 1]
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
}

function renderServers() {
  const box = $('server-list')
  if (!box) return
  renderGroupSelect()
  renderDesktopGroupDrawer()
  box.innerHTML = state.groups.map(g => {
    const list = groupServers(g)
    const auto = state.autoSelect[g] !== false
    const activeManual = state.groupActive[g] || ''
    const tokens = new Set(list.map(serverToken).filter(Boolean))
    const mixedToken = tokens.size > 1 && canSyncLegacyGroup(g)
    return `<div class="ds-srv-group" data-group="${esc(g)}">
      <div class="ds-srv-head">
        <button class="ds-srv-name" data-group-name="${esc(g)}" title="${t('ds.groupsSwitchHint')}"><span class="ds-srv-label">${g === state.activeGroup ? '▾' : '▸'} ${esc(g)}</span><span class="ds-srv-count">${list.length}</span></button>
        ${mixedToken ? `<button class="ds-mini" data-sync-group="${esc(g)}" title="${I18N.lang === 'en' ? 'This group has mixed tokens; use the current connection token for all addresses' : '本组地址令牌不一致，点击用当前连接令牌统一'}">${I18N.lang === 'en' ? 'Sync token' : '统一令牌'}</button>` : ''}
        <button class="ds-mini" data-speed-group="${esc(g)}" title="${t('ds.speedTest')}">⚡</button>
        <label class="ds-switch" title="${t('ds.groupsAutoSelect')}"><input type="checkbox" data-auto-group="${esc(g)}" ${auto ? 'checked' : ''}><span class="ds-slider"></span></label>
        ${g !== '默认' ? `<button class="ds-mini" data-del-group="${esc(g)}" title="${t('ds.groupsDelete')}">✕</button>` : ''}
      </div>
      <div class="ds-srv-body ${g === state.activeGroup ? '' : 'hidden'}">
        ${list.map(s => {
          const ms = state.serverLatency[serverKey(s)]
          const active = s.url === state.server && serverToken(s) === state.token
          // One status per row keeps long addresses readable.
          let badge = `<span class="ds-server-badge">${t('ds.serversUntested')}</span>`
          if (!s.token) badge = `<span class="ds-server-badge bad">${t('ds.serversTokenMissing')}</span>`
          else if (Number.isFinite(ms)) badge = `<span class="ds-server-badge ${active ? 'good' : ''}">${ms}ms${active ? t('ds.serversCurrent') : ''}</span>`
          else if (ms !== undefined) badge = `<span class="ds-server-badge bad">${t('ds.serversUnreachable')}</span>`
          else if (active) badge = `<span class="ds-server-badge good">${t('ds.serversCurrentOnly')}</span>`
          const activeInGroup = auto ? active : s.id === activeManual
          return `<div class="ds-server-row ${activeInGroup ? 'active' : ''}" data-use-server="${esc(s.id)}">
            <span class="ds-server-main"><span class="ds-server-note" title="${esc(serverTitle(s))}">${esc(serverTitle(s))}</span>${s.note ? `<span class="ds-server-url">${esc(s.url)}</span>` : ''}</span>${badge}
            <button class="ds-mini ds-server-edit" data-edit-server="${esc(s.id)}" title="${t('ds.serversEdit')}" aria-label="${t('ds.serversEdit')}">✎</button>
            <button class="ds-mini ds-server-del" data-del-server="${esc(s.id)}" aria-label="${t('ds.serversDelete')}">✕</button>
          </div>`
        }).join('') || `<div class="ds-empty">${t('ds.groupsNoServer')}</div>`}
      </div>
    </div>`
  }).join('')
  box.querySelectorAll('[data-group-name]').forEach(b => {
    b.addEventListener('click', () => switchGroup(b.dataset.groupName))
    b.addEventListener('dblclick', () => renameGroup(b.dataset.groupName))
  })
  box.querySelectorAll('[data-speed-group]').forEach(b => b.addEventListener('click', () => selectFastestServer({targetGroup:b.dataset.speedGroup})))
  box.querySelectorAll('[data-sync-group]').forEach(b => b.addEventListener('click', () => {
    const group = b.dataset.syncGroup
    if (!canSyncLegacyGroup(group)) return
    const token = normalizedServerToken(state.token)
    if (!token) return toast(I18N.lang === 'en' ? 'No current token to sync.' : '当前没有可用的令牌。', 'err')
    const count = groupServers(group).length
    const message = I18N.lang === 'en'
      ? `Use the current connection token for all ${count} addresses in group "${group}"?`
      : `用当前连接令牌统一组「${group}」的 ${count} 个地址？`
    if (!window.confirm(message)) return
    const targets = groupServers(group).filter(s => serverToken(s) !== token)
    for (const s of targets) s.token = token
    const changed = targets.length
    saveServers(); renderServers()
    toast(I18N.lang === 'en' ? `Token synced for ${changed} address(es).` : `已同步 ${changed} 个地址的令牌。`, 'ok')
    if (state.token) selectFastestServer({ silent: true })
  }))
  box.querySelectorAll('[data-auto-group]').forEach(chk => chk.addEventListener('change', (e) => {
    const g = e.target.dataset.autoGroup
    globalThis.DshAccountTree?.claimGroup?.(state,g)
    state.autoSelect[g] = e.target.checked
    saveServers()
    if (g === state.activeGroup) selectFastestServer({ silent: false })
    toast(t(e.target.checked ? 'ds.groupsAutoOn' : 'ds.groupsAutoOff', { group: g }), 'ok')
  }))
  box.querySelectorAll('[data-del-group]').forEach(b => b.addEventListener('click', () => deleteGroup(b.dataset.delGroup)))
  box.querySelectorAll('[data-del-server]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); removeServer(b.dataset.delServer) }))
  box.querySelectorAll('[data-edit-server]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); editServer(b.dataset.editServer) }))
  box.querySelectorAll('[data-use-server]').forEach(row => row.addEventListener('click', (e) => {
    if (e.target.closest('button')) return
    const id = row.dataset.useServer
    const s = state.servers.find(x => x.id === id)
    if (!s) return
    void selectFastestServer({ targetGroup: s.group, targetId: id })
  }))
  const cur = currentServerEntry()
  const curGroup = cur ? cur.group : state.activeGroup
  const curLabel = cur ? (cur.note || cur.url) : (state.server || t('ds.origin'))
  const curMs = cur ? state.serverLatency[serverKey(cur)] : undefined
  $('server-desc').textContent = t('ds.serversCurrentDesc', { group: curGroup, url: curLabel }) + (Number.isFinite(curMs) ? ' · ' + curMs + 'ms' : '')
  updateConn()
}

async function addServer() {
  const input = $('server-input')
  let raw = (input?.value || '').trim().replace(/\/+$/, '')
  if (!raw) return toast(t('ds.serversNeedAddress'), 'err')
  try { const u = new URL(raw); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad') }
  catch { return toast(t('ds.serversBadProtocol'), 'err') }
  const group = state.activeGroup
  const credential = $('server-token-input')
  const token = normalizedServerToken(credential.value)
  if (!token) { credential.focus(); return toast(t('ds.serversTokenMissing'), 'err') }
  if (state.servers.some(s => serverIdentity(s.url, serverToken(s)) === serverIdentity(raw, token))) return toast(t('ds.serversDuplicate'), 'err')
  const label = prompt(t('ds.serversPromptNote'))
  if (label === null) return
  const note = label.trim()
  globalThis.DshAccountTree?.claimGroup?.(state,group)
  const id = newServerId()
  state.servers.push({ id, url: raw, note, group, token })
  credential.value = ''
  saveServers()
  if (input) input.value = ''
  renderServers()
  toast(t('ds.serversAdded'), 'ok')
  return selectFastestServer({ targetGroup:group, targetId:id })
}
async function editServer(id) {
  const s = state.servers.find(x => x.id === id)
  if (!s) return
  const raw = (prompt(t('ds.serversPromptEditUrl'), s.url) || '').trim().replace(/\/+$/, '')
  if (!raw) return
  try { const u = new URL(raw); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad') }
  catch { return toast(t('ds.serversBadProtocol'), 'err') }
  const tokenInput = prompt(t('ds.serversPromptEditToken'), '')
  if (tokenInput === null) return
  const token = normalizedServerToken(tokenInput) || serverToken(s)
  if (state.servers.some(x => x.id !== id && serverIdentity(x.url, serverToken(x)) === serverIdentity(raw, token))) return toast(t('ds.serversDuplicate'), 'err')
  const note = prompt(t('ds.serversPromptEditNote', { url: raw }), s.note || '')
  if (note === null) return
  const group = prompt(t('ds.serversPromptEditGroup'), s.group || '默认')
  if (group === null) return
  const nextGroup = group.trim() || '默认'
  if (Object.hasOwn(Object.prototype, nextGroup)) return toast(t('ds.groupsDuplicate'), 'err')
  const wasActive = state.activeGroup === s.group && state.server === s.url && state.token === serverToken(s)
  const changed = raw !== s.url || token !== serverToken(s)
  if (changed && (wasActive || desktopRouteHost(s))) {
    const connection = captureConnection(), before = JSON.stringify(state.servers)
    const ms = await pingServer(raw,token,true,s)
    if (!connection.valid() || before !== JSON.stringify(state.servers) || !state.servers.includes(s)) return
    if (!Number.isFinite(ms)) return toast(t('ds.speedAllDown'),'err')
  }
  if (s.group !== nextGroup || changed || s.note !== note.trim()) {
    globalThis.DshAccountTree?.claimGroup?.(state,s.group)
    if (nextGroup !== s.group) globalThis.DshAccountTree?.claimGroup?.(state,nextGroup)
    if (s.treeHost && s.treeOwner) s.treeManual = true
    if (s.pairing?.source === 'auto') s.pairing.source = 'saved'
  }
  if (raw !== s.url) globalThis.DshAccountTree?.setAddressExcluded?.(state,s,true)
  if (state.groupActive[s.group] === id && nextGroup !== s.group) state.groupActive[s.group] = ''
  s.url = raw; s.note = note.trim(); s.group = ensureGroup(nextGroup); s.token = token
  if (changed) globalThis.DshAccountTree?.setAddressExcluded?.(state,s,false)
  if (wasActive) {
    state.activeGroup = s.group
    state.groupActive[s.group] = id
    state.server = raw
    state.token = token
    LS.set('token', token)
  }
  saveServers(); renderServers(); toast(t('ds.serversEdited'), 'ok')
  if (wasActive && changed && state.token) { openStreams(); refreshSessions() }
}
function removeServer(id) {
  const s = state.servers.find(x => x.id === id)
  if (!s) return
  globalThis.DshAccountTree?.setAddressExcluded?.(state,s,true)
  void window.DshImageCache?.clear(historyCacheScope(s.url,serverToken(s)))
  void window.DshHistory.cacheClear(historyCacheScope(s.url,serverToken(s)))
  clearSessionCache(historyCacheScope(s.url,serverToken(s)))
  state.approvalStore?.remove(historyCacheScope(s.url,serverToken(s)))
  state.servers = state.servers.filter(x => x.id !== id)
  const wasActive = state.activeGroup === s.group && state.server === s.url && state.token === serverToken(s)
  for (const g of state.groups) if (state.groupActive[g] === id) state.groupActive[g] = ''
  if (wasActive) {
    state.token = ''; state.server = ''; LS.del('token')
    toast(t('ds.serversRemovedActive'))
  }
  saveServers(); renderServers()
  if (wasActive && state.autoSelect[s.group] !== false) {
    const next = groupServers(s.group).find(other => serverToken(other) === serverToken(s) &&
      desktopRouteHost(other) === desktopRouteHost(s))
    if (next) void selectFastestServer({targetGroup:s.group,targetId:next.id})
  }
}
function switchGroup(name,targetHost) {
  if (!state.groups.includes(name)) return
  if(state.servers.some(s=>s.group===name))return selectFastestServer({targetGroup:name,targetHost})
  state.activeGroup = name
  saveServers(); renderServers()
  toast(t('ds.groupsSwitched', { group: name }), 'ok')
}
function addGroup() {
  const name = (prompt(t('ds.groupsPromptAdd')) || '').trim()
  if (!name) return
  if (Object.hasOwn(Object.prototype,name) || state.groups.includes(name)) return toast(t('ds.groupsDuplicate'), 'err')
  ensureGroup(name); state.activeGroup = name
  saveServers(); renderServers(); toast(t('ds.groupsAdded', { group: name }), 'ok')
}
function renameGroup(oldName) {
  if (oldName === '默认') return
  const name = (prompt(t('ds.groupsPromptRename', { group: oldName }), oldName) || '').trim()
  if (!name || name === oldName) return
  if (Object.hasOwn(Object.prototype,name) || state.groups.includes(name)) return toast(t('ds.groupsDuplicate'), 'err')
  const idx = state.groups.indexOf(oldName)
  if (idx < 0) return
  globalThis.DshAccountTree?.claimGroup?.(state,oldName)
  state.groups[idx] = name
  for (const s of state.servers) if (s.group === oldName) s.group = name
  if (state.activeGroup === oldName) state.activeGroup = name
  state.autoSelect[name] = state.autoSelect[oldName] !== false
  delete state.autoSelect[oldName]
  state.groupActive[name] = state.groupActive[oldName] || ''
  delete state.groupActive[oldName]
  saveServers(); renderServers(); toast(t('ds.groupsRenamed', { group: name }), 'ok')
}
function deleteGroup(name) {
  if (name === '默认') return toast(t('ds.groupsCannotDeleteDefault'), 'err')
  if (!state.groups.includes(name)) return
  if (!confirm(t('ds.groupsConfirmDelete', { group: name }))) return
  globalThis.DshAccountTree?.claimGroup?.(state,name)
  const previous = state.servers.find(s=>s.group===name&&s.url===state.server&&serverToken(s)===state.token)
  state.groups = state.groups.filter(g => g !== name)
  for (const s of state.servers) if (s.group === name) {
    s.group = '默认'
    if (s.treeOwner && s.treeHost) s.treeManual = true
    if (s.pairing?.source === 'auto') s.pairing.source = 'saved'
  }
  delete state.autoSelect[name]; delete state.groupActive[name]
  if (state.activeGroup === name) {
    state.activeGroup = '默认'
    state.groupActive['默认'] = previous?.id || ''
  }
  saveServers(); renderServers(); toast(t('ds.groupsDeleted'), 'ok')
}

var connectionHealthMonitor
var realtimeStreams
var recoveryPending
var realtimeWasHidden = false
var lastRealtimeRecovery = 0

function connectionHeaders(connection) {
  return { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() }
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
      state.gatewayHealth[key] = health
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
  if (!previous) toast(t('ds.toastAuth'), 'err')
}

function adoptStreamEpoch(cursors,kind,epoch) {
  const previous = cursors[kind+'Epoch']
  cursors[kind+'Epoch'] = epoch
  if (!previous || previous === epoch) return
  cursors[kind] = 0
  if (kind === 'mux') resetMuxBaseline()
}
function resetMuxBaseline() {
  state.queues = Object.create(null)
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
  renderNotifStack()
}

function getRealtimeStreams() {
  return realtimeStreams ??= new window.DshNetwork.RealtimeStreams({
    capture: captureConnection,
    enabled: () => !!state.token && navigator.onLine !== false && !document.hidden && !realtimeWasHidden,
    ticket: getWsTicket,
    scope: () => ({ client: 'web', id: CLIENT_ID }),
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
      if (kind === 'mux') { resetMuxBaseline(); refreshSessions() }
    },
    changed: () => {
      for (const kind of ['mux', 'host']) state.streamsOk[kind] = realtimeStreams.channels[kind].link.state === 'ws'
      state.streamMode = Object.values(realtimeStreams.channels).some(channel => channel.poll) ? 'poll' : 'ws'
      updateConn()
    },
    frame: (kind, frame) => kind === 'mux' ? onMuxFrame(frame) : onHostFrame(frame),
    opened: (kind, restoring) => {
      if (kind === 'mux') {
        if (!restoring) { state.approvals = []; state.questions = []; renderNotifStack() }
        resyncAfterStreamOpen(refreshSessions())
      } else if (state.streamsOk.mux) resyncAfterStreamOpen()
      if (state.streamsOk.mux && state.streamsOk.host) void refreshHostDescriptionDesktop()
    }
  })
}

function resetRealtimeConnection() {
  if (recoveryPending) clearTimeout(recoveryPending)
  recoveryPending = null
  lastRealtimeRecovery = 0
  realtimeStreams?.reset()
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
}

function markRealtimeBackgrounded() {
  if (realtimeWasHidden) return
  realtimeWasHidden = true
  if (recoveryPending) clearTimeout(recoveryPending)
  recoveryPending = null
  realtimeStreams?.suspend()
  connectionHealthMonitor?.suspend()
}

function recoverRealtime() {
  if (document.hidden || !state.token || navigator.onLine === false || recoveryPending) return
  if (!realtimeWasHidden && Date.now() - lastRealtimeRecovery < 750) return
  recoveryPending = setTimeout(() => {
    recoveryPending = null
    if (document.hidden || navigator.onLine === false || !state.token) return
    if (realtimeWasHidden) {
      realtimeWasHidden = false
      wsTicketPromise = null
      wsTicketConnection = null
      getRealtimeStreams().resume()
    }
    lastRealtimeRecovery = Date.now()
    openStreams(true)
    recoverSessionHistory()
    updateConn()
  }, 120)
  updateConn()
}

window.addEventListener('offline', () => {
  resetRealtimeConnection()
  updateConn()
})
window.addEventListener('online', recoverRealtime)
window.addEventListener('dshremote:resume', recoverRealtime)
// Only an actual interface type change starts a new route. Effective type is
// a latency estimate and can change without the phone changing networks.
let networkConnectionType = navigator.connection?.type
navigator.connection?.addEventListener?.('change', () => {
  const type = navigator.connection.type
  if (!type || type === networkConnectionType) return
  networkConnectionType = type
  resetRealtimeConnection()
  if (document.hidden || !state.token) return
  recoverRealtime()
  if (state.servers.length) void selectFastestServer({ silent: true })
})

setInterval(() => {
  if (!document.hidden && state.token && navigator.onLine !== false) {
    openStreams()
    sessionSyncTick()
  }
}, window.DshNetwork.CHECK_INTERVAL_MS)

async function pollKind(kind, cancellation) {
  if (!getRealtimeStreams().isPolling(kind)) return
  const connection = captureConnection(), cursors = state.pollSeq
  const valid = () => connection.valid() && getRealtimeStreams().isPolling(kind) && state.pollSeq === cursors && !cancellation?.aborted
  function applyBatch(data) {
    getConnectionMonitor().observeAuth(connection)
    window.DshNetwork.replayPollPage(cursors, kind, data, {
      onReset() {
        if (kind === 'mux') resetMuxBaseline()
        refreshSessions()
        if (state.current) void resyncCurrentSession()
      },
      apply: frame => kind === 'mux' ? onMuxFrame(frame) : onHostFrame(frame),
    })
  }
  if (getRealtimeStreams().recoverStream && await getRealtimeStreams().recoverStream(kind, connection, cursors, cancellation, valid, data => {
    getRealtimeStreams().pollResult(kind, true)
    applyBatch(data)
  })) return
  if (!valid()) return
  const since = state.pollSeq[kind] || 0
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
    if (valid()) getRealtimeStreams().pollResult(kind, false, error.name === 'TimeoutError' ? 'POLL_TIMEOUT' : 'POLL_REQUEST_FAILED')
    return
  }
  if (!valid()) return
  if (res.status === 401 || res.status === 426) authFailure(res.status)
  const received = res.ok && Array.isArray(data?.events)
  getRealtimeStreams().pollResult(kind, received, received ? '' : res.ok ? 'POLL_RESPONSE_INVALID' : 'POLL_HTTP_' + res.status)
  if (!received) return
  applyBatch(data)
  return data.waitSupported === true ? 100 : 4000
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) markRealtimeBackgrounded()
  else recoverRealtime()
})
window.addEventListener('pageshow', recoverRealtime)

function onMuxFrame(full) {
  const f = full.payload
  if (!f) return
  if (typeof planReviewController !== 'undefined') planReviewController?.handleFrame?.(full)
  if (f.type === 'session/reasoning') {
    if (f.sessionId === state.current) { applyReasoningBaseline(f.partialReasoning); scheduleReasoningRender() }
    return
  }
  if (f.type === 'session/event') return onSessionEvent(f.sessionId, f.event, { replay: f.replay === true })
  if (f.type === 'approval/requested') {
    state.approvals = state.approvals.filter(a => a.approvalId !== f.approvalId)
    const item = { ...f, rpcId: full.rpcId }
    state.approvals.push(item)
    collectApprovalFrame(f)
    if (item.callId && item.arguments == null) {
      void window.DshApprovalRecords?.hydrate?.(item, state, captureConnection(), rpc, renderNotifStack)
    }
    renderNotifStack()
    return
  }
  if (f.type === 'approval/resolved') { collectApprovalFrame(f); state.approvals = state.approvals.filter(a => a.approvalId !== f.approvalId); renderNotifStack(); return }
  if (f.type === 'question/requested') {
    state.questions = state.questions.filter(q => q.rpcId !== full.rpcId)
    state.questions.push({ ...f, rpcId: full.rpcId })
    renderNotifStack(); if (typeof refreshPlanReview === 'function') refreshPlanReview()
    return
  }
  if (f.type === 'question/resolved') {
    state.questions = state.questions.filter(q => q.rpcId !== f.questionRpcId)
    if (state.questionModal?.rpcId === f.questionRpcId) { $('modal-question').classList.add('hidden'); state.questionModal = null }
    renderNotifStack(); if (typeof refreshPlanReview === 'function') refreshPlanReview(); return
  }
  if (f.type === 'session/queue') {
    if (hostQueue?.accept(f.sessionId, f.seq) !== false) setSessionQueue(f.sessionId, f.items || [])
    renderQueue(); return
  }
  if (f.type === 'session/projection') {
    applyProjection(f.sessionId, f.key, f.value, f.seq)
    if (f.key === 'plan' && f.sessionId === state.current && typeof refreshPlanReview === 'function') refreshPlanReview()
    if (f.key === 'conversationContinuation' && f.sessionId === state.current) renderHistory()
    if (f.key === 'agentTeam') window.DshSubagents?.updateTeam?.(f.sessionId, f.value, f.seq)
    return
  }
  if (f.type === 'stream/error') toast(f.error?.message || 'stream error', 'err')
  if (f.type === 'session/stream-error' && f.sessionId === state.current) { const message=f.error?.code==='session/migration-required'?t('session.migrationRequired'):f.error?.message;setSessionRecovery('error',message);toast(message,'err') }
}
function onHostFrame(full) {
  const f = full.payload
  if (!f) return
  if (f.type === 'schedule/changed') { void hostSchedule?.refresh(true); return }
  if (f.type === 'host/pinned-sessions-changed') {
    state.pinnedIds = Array.isArray(f.pinnedSessionIds) ? f.pinnedSessionIds : []
    renderSessions()
    return
  }
  if (['host/session-added', 'host/session-removed', 'host/workspace-changed', 'host/workspace-removed', 'host/workspace-order-changed', 'host/archived-sessions-changed'].includes(f.type)) scheduleSessionsRefresh()
  if (f.type === 'host/session-activity') {
    const session = state.byId.get(f.sessionId)
    if (session) { session.updatedAt = Number(f.updatedAt) || Date.now(); renderSessions(); renderOverviewDesktop() }
    scheduleSessionSync(f.sessionId)
    return
  }
  if (f.type === 'host/session-status') {
    if (f.running && state.runtimeErrors?.delete(f.sessionId) && state.current === f.sessionId) renderHistory()
    const s = state.byId.get(f.sessionId)
    if (s) { s.running = f.running; if (f.running) s.error = false; if (state.current === f.sessionId) { renderSessions(); renderQueue(); updateComposerStatus() } renderOverviewDesktop() }
    if (!f.running) scheduleSessionSync(f.sessionId)
  }
  if (f.type === 'host/agent-error') {
    const s = state.byId.get(f.sessionId)
    if (s) { s.error = true; s.running = false }
    rememberRuntimeError(f.sessionId, f.message)
    if (state.current === f.sessionId) { renderQueue(); updateComposerStatus(); toast(String(f.message || ''), 'err') }
  }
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
  if (next?.active === true) {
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
        ? t('ds.compactFailed', { msg: next.message || t('ds.sessionRecoveryFailed') })
        : t('ds.commandFailed', { command, msg: next.message || t('ds.sessionRecoveryFailed') }), 'err')
      else toast(command === 'compact' ? t('ds.compactComplete') : t('ds.commandComplete', { command }), 'ok')
    }
  }
  ensureCompactionMonitoring()
  if (state.current === sessionId) updateComposerStatus()
}
async function refreshCompactionStatus(sessionId = state.current) {
  if (!sessionId) return
  const connection = captureConnection()
  try {
    const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined
    const url = new URL(connection.server + '/remote/api/command-status', location.href)
    url.searchParams.set('sessionId', sessionId)
    const res = await fetch(url, { headers: { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() }, ...(signal ? { signal } : {}) })
    if (!connection.valid()) return
    if (res.status === 401) { toast(t('ds.toastAuth'), 'err'); return }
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
      if (operation.phase === 'failed') toast(t('ds.commandFailed', { command: pending, msg: operation.message || t('ds.sessionRecoveryFailed') }), 'err')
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
  if (!state.compactionClockTimer) state.compactionClockTimer = setInterval(() => { if (activeCompaction()) updateComposerStatus() }, 1000)
  if (!state.compactionPollTimer) state.compactionPollTimer = setInterval(() => {
    const compact = activeCompaction()
    if (compact && compact.source !== 'event') void refreshCompactionStatus()
  }, 3000)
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
  if (state.current === sessionId) {
    renderSessions()
    window.DshInsights?.update()
    if (['goal', 'todos'].includes(key)) renderSessionCards()
  }
  if (['title', 'goal', 'todos', 'plan', 'sessionListMetadata'].includes(key)) scheduleSessionsRefresh()
}
function setSessionRecovery(status, error = '') {
  state.sessionRecovery = { status, error: String(error || '') }
  updateSessionActions()
}
function recoveryLabel() {
  const status = state.sessionRecovery.status
  if (status === 'loading' || status === 'resuming') return t('ds.sessionRecovering')
  if (status === 'error') return t('ds.sessionRecoveryFailed')
  return ''
}
function resyncCurrentSession() {
  if (!state.current) return Promise.resolve()
  return loadHistory().then(() => {
    if (state.current) { renderSessionCards(); updateComposerStatus(); updateSessionActions() }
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
function resyncAfterStreamOpen(listing) {
  if (typeof hostSchedule !== 'undefined') void hostSchedule?.refresh(true)
  if (!state.current || Date.now() - state.lastStreamResyncAt < 1200) return
  state.lastStreamResyncAt = Date.now()
  if (typeof hostQueue !== 'undefined') hostQueue?.reconnect()
  const connection = captureConnection(), history = state.history
  void (listing || refreshSessions()).then(() => {
    if (connection.valid() && history === state.history) return resyncCurrentSession()
  })
}
function proj(s, key, d) { return s?.projections?.values?.[key] ?? d }
function optionalPluginConfig(connection = captureConnection()) {
  return { connection, getPins: () => LS.get('remoteShortcutsV1', '[]'),
    setPins: value => LS.set('remoteShortcutsV1', value), presets: () => readPresets(), valid: connection.valid, url: path => connection.server + path,
    headers: { authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() } }
}
function availableInsightTabs(capabilities) {
  return [...(capabilities.context ? ['context'] : []), ...(capabilities.cost ? ['cost'] : [])]
}
async function refreshInsightEntry() {
  const control = $('btn-insights'), id = state.current, connection = captureConnection()
  if (!control || !id || !connection.token || !window.DshExtensions) { control?.classList.add('hidden'); return }
  const capabilities = await window.DshExtensions.getCapabilities(optionalPluginConfig(connection))
  if (!connection.valid() || state.current !== id) return
  const tabs = availableInsightTabs(capabilities)
  control.classList.toggle('hidden', !tabs.length)
  const label = t(tabs.length === 2 ? 'ds.insights' : tabs[0] === 'cost' ? 'ds.insightsCost' : 'ds.insightsContext')
  control.textContent = label; control.title = label; control.setAttribute('aria-label', label)
}
async function openInsights(tab = 'context', fullPage = false) {
  const connection = captureConnection(), id = state.current
  const capabilities = await window.DshExtensions.getCapabilities(optionalPluginConfig(connection))
  if (!connection.valid() || state.current !== id || !id) return
  const allowedTabs = availableInsightTabs(capabilities)
  if (!allowedTabs.length) { void refreshInsightEntry(); return }
  window.DshInsights?.close()
  const view = fullPage ? conversationView : null, wasPaused = view?.paused
  view?.pause()
  window.DshInsights?.open({ tab, fullPage, allowedTabs, connection, url: path => connection.server + path,
    getSession: () => state.byId.get(state.current), getTitle: () => titleOf(state.byId.get(state.current)),
    onFullPage: selected => void openInsights(selected, true),
    onClose: () => { if (view && !wasPaused && connection.valid() && state.current === id && state.view === 'view-chat') view.resume() } })
}
function sessionTitleValue(s) {
  const value = proj(s, 'title', '')
  return value == null ? '' : String(value).trim()
}
function hasSessionTitle(s) { return !!sessionTitleValue(s) }
function titleOf(s) { return sessionTitleValue(s) || (s?.sessionId ? t('ds.sessionUntitled') : t('ds.sessions')) }
function sessionLabelOf(s) {
  const title = titleOf(s)
  if (!s?.sessionId || hasSessionTitle(s)) return title
  return `${title} · ${String(s.sessionId).slice(-8)}`
}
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
function onSessionEvent(sessionId, event, meta = {}) {
  if (event && !meta.replay && state.current === sessionId) globalThis.DshSkinLibrary?.session?.(sessionId, null, event)
  if (state.current === sessionId) state.composerFiles?.observe?.([event])
  if (event?.type === 'tool/call' && window.DshApprovalRecords?.observeCall?.(state.approvals, sessionId, event)) renderNotifStack()
  if (typeof planReviewController !== 'undefined') planReviewController?.handleEvent?.(sessionId, event)
  if (typeof turnDiffController !== 'undefined') turnDiffController?.handleEvent?.(sessionId, event)
  if (collectApprovalEvent(sessionId, event)) renderApprovalRecordsDesktop()
  if (sessionId === state.current && event?.type === 'approval/decided') renderHistory(false, 'fixed')
  observeCompactionEvent(sessionId, event, meta)
  const failedSession = state.byId.get(sessionId)
  if (event?.type === 'turn/end' && event.data?.reason?.kind === 'error' && failedSession) {
    failedSession.error = true; failedSession.running = false
    if (state.current === sessionId) { renderQueue(); updateComposerStatus() }
  }
  if (event?.type === 'turn/start' || event?.type === 'turn/end') {
    noteSessionTurnTime(sessionId, event)
    renderSessions()
    if (event.type === 'turn/start') state.runtimeErrors?.delete(sessionId)
    if (event.type === 'turn/end' && !meta.replay) scheduleSessionSync(sessionId)
  }
  const session = state.byId.get(sessionId)
  if((event?.type==='session/title'||event?.type==='title')&&event.data?.title&&session){session.projections??={values:{}};session.projections.values??={};session.projections.values.title=event.data.title;if(state.current===sessionId)updateSessionActions()}
  if (event?.type === 'agent/status' && session) {
    if (event.data?.running) state.runtimeErrors?.delete(sessionId)
    else if (!meta.replay) scheduleSessionSync(sessionId)
    session.running = !!event.data?.running
    if (state.current === sessionId) { renderQueue(); updateComposerStatus() }
  }
  if (state.current === sessionId && event) {
    // Translator records are durable Session events but never displayed rows.
    try { window.DshReasoningTranslation?.observe?.(sessionId, [event]) } catch {}
    const h = state.history
    const reasoningChanged = applyReasoningStreamEvent(event)
    if (event.type === 'assistant/chunk' || event.type === 'reasoning-chunks') {
      if (reasoningChanged) scheduleReasoningRender()
      return
    }
    const seq = event.seq
    if (seq != null && !h.seqs.has(seq) && shouldShowEvent(event.type, event)) {
      h.seqs.add(seq)
      window.DshHistory.insertSorted(h.visible, { seq, event })
      trimVisible()
      renderHistory()
      scheduleHistoryCacheSave()
    }
    if (String(event.type || '').startsWith('goal/') || String(event.type || '').startsWith('todo/')) renderSessionCards()
  }
}

/* ---------------- 会话 ---------------- */
function scheduleSessionsRefresh() {
  if (state.refreshTimer) return
  const connection = captureConnection()
  state.refreshTimer = setTimeout(() => { state.refreshTimer = null; if (connection.valid()) void refreshSessions({ workbench: 'defer' }) }, 150)
}
async function refreshSessions({ workbench = true } = {}) {
  if(typeof restoreCachedSessionList==='function')restoreCachedSessionList()
  const connection = captureConnection(), request = ++sessionsRequest
  const listing = safeRpc('session.list', {}, '')
  if (workbench === 'defer') scheduleWorkbenchRefresh()
  else if (workbench) void refreshWorkbench({ silent: true })
  const v = await listing
  if (!connection.valid() || request !== sessionsRequest) return
  if (!v) { renderSessions(); renderOverviewDesktop(); return }
  state.sessions = v.items || []
  state.byId = new Map(state.sessions.map(s => [s.sessionId, s]))
  for (const [id, child] of Object.entries(state.subagentSessions || {})) {
    const listed = state.byId.get(id)
    const merged = listed ? { ...child, ...listed, parentSessionId: child.parentSessionId, subagentMode: child.subagentMode, origin: 'subagent' } : child
    state.byId.set(id, merged)
    state.subagentSessions[id] = merged
  }
  applyPendingProjections()
  writeSessionCache(state.sessions)
  if(typeof window!=='undefined')window.DshDoctorEntry?.consumeSessionLink(openSession,state.byId)
  renderSessions()
  renderOverviewDesktop()
  if (typeof sessionManager !== 'undefined') sessionManager?.hydrate?.()
}
function sessionCwd(s) { return typeof s?.cwd === 'string' ? s.cwd.trim() : '' }
function sessionWorkspaceLabel(s) {
  const cwd = sessionCwd(s)
  return cwd || t('ds.workspaceUnknown')
}
function sessionSortTime(s) {
  return Math.max(Number(state.sessionTurnTimes[s?.sessionId]) || 0, Number(s?.updatedAt) || 0, Number(s?.createdAt) || 0)
}
function sessionWorkspaceOrderKey(s) {
  return 'path:' + (sessionWorkspaceLabel(s) || 'workspace-unknown')
}
function commitWorkspaceGroupOrder(order) {
  saveWorkbenchOrder(value => { value.workspaceIds = order.map(String) })
  renderSessions()
  toast(t('ds.wbOrderSaved'), 'ok')
}
function noteSessionTurnTime(sessionId, eventOrTime) {
  const raw = typeof eventOrTime === 'object' ? eventOrTime?.time : eventOrTime
  const time = Number(raw) > 0 ? Number(raw) : Date.now()
  if (!sessionId || !Number.isFinite(time)) return
  state.sessionTurnTimes[sessionId] = Math.max(Number(state.sessionTurnTimes[sessionId]) || 0, time)
}
function workspaceDisplayName(label) {
  const value = String(label || '').trim()
  if (!value || value === t('ds.workspaceUnknown')) return value || t('ds.workspaceUnknown')
  const clean = value.replace(/[\\/]+$/, '')
  const parts = clean.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || value
}
function sortedSessions() {
  const items = topLevelSessions()
  const pinned = new Set(state.pinnedIds || [])
  const pinRank = session => pinned.has(session.sessionId) ? 0 : 1
  if (state.sessionSort === 'workspace') {
    return items.sort((a, b) => {
      const byPin = pinRank(a) - pinRank(b)
      if (byPin) return byPin
      const aw = sessionCwd(a) || '\uffff'
      const bw = sessionCwd(b) || '\uffff'
      const byWorkspace = aw.localeCompare(bw, undefined, { numeric: true, sensitivity: 'base' })
      return byWorkspace || (sessionSortTime(b) - sessionSortTime(a))
    })
  }
  return items.sort((a, b) => pinRank(a) - pinRank(b) || sessionSortTime(b) - sessionSortTime(a))
}
function renderSessions() {
  const allItems = sortedSessions()
  const wbIds = new Set()
  if (state.wb.bound && state.wb.projects) for (const w of state.wb.projects) for (const id of (w.sessionIds || [])) wbIds.add(id)
  const root = state.wb.bound ? state.wb.path : ''
  const archivedSet = new Set(state.archivedIds || [])
  const pinnedSet = new Set(state.pinnedIds || [])
  const visible = allItems.filter(s => {
    if (!state.wb.bound) return true
    if (archivedSet.has(s.sessionId)) return true
    return !(wbIds.has(s.sessionId) || wbStrictInside(s.cwd, root))
  })
  const archived = visible.filter(s => archivedSet.has(s.sessionId))
  const main = visible.filter(s => !archivedSet.has(s.sessionId))
  const showArchived = LS.get('dsShowArchivedV1', '0') === '1'
  const renderSession = s => {
      const workspace = sessionWorkspaceLabel(s)
      const workspaceName = workspaceDisplayName(workspace)
      const title = sessionLabelOf(s)
      return `<button class="ds-session-item ${state.current === s.sessionId ? 'current' : ''}" data-id="${esc(s.sessionId)}">
        <span class="ds-session-title">${pinnedSet.has(s.sessionId) ? '<span class="ds-session-pin" aria-label="' + esc(t('ds.pinnedSession')) + '">📌</span> ' : ''}${esc(title)}</span>
        <span class="ds-session-workspace" title="${esc(workspace)}">⌂ ${esc(workspaceName)}</span>
        <span class="ds-session-meta"><span class="ds-session-dot ${s.running ? 'running' : ''}"></span>${fmtTime(sessionSortTime(s))}</span>
      </button>`
  }
  const renderItems = (items) => {
    if (state.sessionSort !== 'workspace') return items.map(renderSession).join('')
    const groups = []
    const byKey = new Map()
    for (const session of items) {
      const key = sessionWorkspaceOrderKey(session)
      let group = byKey.get(key)
      if (!group) {
        group = { key, label: workspaceDisplayName(sessionWorkspaceLabel(session)), path: sessionWorkspaceLabel(session), items: [] }
        byKey.set(key, group)
        groups.push(group)
      }
      group.items.push(session)
    }
    const { value } = workbenchOrderScopeValue()
    return orderedItems(groups, value.workspaceIds, group => group.key).map(group => `<div class="ds-session-workspace-group" data-workspace-group="${esc(group.key)}" data-motion-key="${esc(group.key)}">
      <div class="ds-session-group" data-reorder-handle title="${esc(group.path)}"><span class="ds-session-group-drag-handle" aria-hidden="true">⠿</span><span class="ds-session-group-icon" aria-hidden="true">⌂</span><span class="ds-session-group-name">${esc(group.label)}</span></div>
      ${orderedWorkspaceSessions(group.key, group.items).map(renderSession).join('')}
    </div>`).join('')
  }
  const divider = archived.length ? `<button class="ds-archived-toggle" type="button" data-archived-toggle>${esc(showArchived ? t('wb.archivedShown') : t('wb.archivedHidden'))}</button>` : ''
  const hiddenByWorkbench = allItems.length - visible.length
  const html = renderItems(main) + divider + (showArchived ? renderItems(archived) : '') || `<div class="ds-empty">${esc(hiddenByWorkbench ? t('wb.flatHidden', { n: hiddenByWorkbench }) : t('ds.sessionsEmpty'))}</div>`
  $('session-list').innerHTML = html
  $('mobile-session-list').innerHTML = html
  window.DshMotion?.list($('session-list'), '.ds-session-item')
  window.DshMotion?.list($('mobile-session-list'), '.ds-session-item')
  for (const list of [$('session-list'), $('mobile-session-list')].filter(Boolean)) {
    window.DshMotion?.bindLongPressReorder(list, '.ds-session-workspace-group', {
      handleSelector: '.ds-session-group',
      onCommit: ({ order }) => commitWorkspaceGroupOrder(order)
    })
    window.DshMotion?.bindLongPressReorder(list, '.ds-session-item', {
      groupSelector: '.ds-session-workspace-group',
      handleSelector: '.ds-session-item',
      onCommit: ({ item, order }) => commitWorkspaceSessionOrder(item.closest('[data-workspace-group]')?.dataset.workspaceGroup, order)
    })
  }
  $('session-list').classList.toggle('workspace-sorted', state.sessionSort === 'workspace')
  $('mobile-session-list').classList.toggle('workspace-sorted', state.sessionSort === 'workspace')
  const sort = $('session-sort')
  if (sort) sort.value = state.sessionSort
  document.querySelectorAll('[data-archived-toggle]').forEach(b => b.addEventListener('click', () => {
    LS.set('dsShowArchivedV1', LS.get('dsShowArchivedV1', '0') === '1' ? '0' : '1')
    renderSessions()
  }))
  document.querySelectorAll('[data-id]').forEach(b => b.addEventListener('click', () => openSession(b.dataset.id)))
  renderWorkbench()
}

const emptySessionCleanup = new Set()
async function archiveEmptySessionOnLeave(sessionId, leaving = false) {
  const base = state.server, connection=captureConnection()
  const protectedSession = () => !connection.valid() || state.server !== base || (!leaving && state.current !== sessionId)
    || !!state.byId.get(sessionId)?.parentSessionId || state.byId.get(sessionId)?.origin === 'subagent'
    || !state.byId.has(sessionId) || state.byId.get(sessionId)?.running
    || state.sessionActivity?.has(sessionId) || state.pendingPrompts?.has(sessionId)
    || (state.queues[sessionId] || []).length > 0
    || (state.composerImages || []).length > 0 || !!$('composer')?.value?.trim()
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

function prefetchSessionHistory(id) {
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
  return { promise, controller, network, payload }
}

async function openSession(id) {
  globalThis.DshDiagnostics?.record('session.open',{phase:'start',sessionId:id,server:state.server})
  if (state.current && state.current !== id) {
    state.composerFiles?.clear()
    void archiveEmptySessionOnLeave(state.current,true)
  }
  cancelHistoryLoad()
  state.current = id
  if (typeof syncComposerToolsScope === 'function') syncComposerToolsScope()
  if (typeof planReviewController !== 'undefined') planReviewController?.setSession?.(id)
  setSessionRecovery('loading')
  state.history = emptyDesktopHistory()
  const openingHistory=state.history, openingConnection=captureConnection()
  const historyPrefetch = prefetchSessionHistory(id)
  let historyPrefetchCancelled = false
  openingHistory.loadController = historyPrefetch.controller
  openingHistory.loading = true
  state.models = { loaded: false, loading: false, groups: [], current: null, failures: [] }
  showView('view-chat')
  $('ds-title').textContent = titleOf(state.byId.get(id)) || t('ds.sessions')
  updateSessionActions()
  getConversationView().reset()
  $('history').innerHTML = `<div class="ds-empty">${t('ds.historyLoading')}</div>`
  renderSessions()
  renderSessionCards()
  renderQueue()
  renderSessionPendingDesktop()
  if (typeof hostQueue !== 'undefined') hostQueue?.reconnect()
  updateComposerStatus()
  void refreshCompactionStatus(id)
  try { const restored=await restoreCachedHistory();globalThis.DshDiagnostics?.record('history.cache',{phase:restored?'hit':'miss',sessionId:id}) } catch(error) {
    globalThis.DshDiagnostics?.record('history.cache',{phase:'failed',sessionId:id,...globalThis.DshDiagnostics.errorFacts(error)})
    if(state.current!==id||state.history!==openingHistory||!openingConnection.valid()){historyPrefetch.controller.abort();return}
    cancelHistoryLoad()
    historyPrefetchCancelled = true
    Object.assign(openingHistory,emptyDesktopHistory())
    getConversationView().reset()
  }
  if(state.current!==id||state.history!==openingHistory||!openingConnection.valid()){historyPrefetch.controller.abort();return}
  if (!historyPrefetchCancelled && openingHistory.loadController !== historyPrefetch.controller) return
  openingHistory.loading = false
  await loadHistory(true, historyPrefetchCancelled ? null : historyPrefetch)
}
async function closeSession() {
  globalThis.DshDiagnostics?.record('session.back',{phase:'start',sessionId:state.current,loading:state.history.loading,loaded:state.history.loaded,renderErrors:state.history.renderError?1:0})
  const sessionId = state.current
  const closing = state.byId.get(sessionId)
  // Ordinary forks also carry parentSessionId; only a subagent record returns to its parent.
  const parentId = closing?.origin === 'subagent' ? closing.parentSessionId : null
  if (parentId && parentId !== sessionId) return openSession(parentId)
  const wasLoading = state.history.loading
  cancelHistoryLoad()
  const cleanup=sessionId&&!wasLoading&&state.history.loaded&&!state.history.loading&&!state.history.renderError
  state.current = null
  state.composerFiles?.clear()
  if (typeof syncComposerToolsScope === 'function') syncComposerToolsScope()
  if (typeof planReviewController !== 'undefined') planReviewController?.setSession?.(null)
  if (typeof turnDiffController !== 'undefined') turnDiffController?.setSession?.(null)
  if (typeof planReviewHost !== 'undefined') planReviewHost?.classList.add('hidden')
  setSessionRecovery('idle')
  state.history = emptyDesktopHistory()
  showView('view-sessions')
  globalThis.DshDiagnostics?.record('session.back',{phase:'navigate',sessionId})
  const cards = $('session-cards')
  if (cards) cards.innerHTML = ''
  renderQueue()
  renderSessionPendingDesktop()
  updateComposerStatus()
  updateSessionActions()
  if(cleanup)await archiveEmptySessionOnLeave(sessionId,true)
}

function readSessionCache() {
  const scope = historyCacheScope()
  if (globalThis.DshSessionCache?.read) return globalThis.DshSessionCache.read(scope)
  try { const items = JSON.parse(LS.get(scope + ':sessions', '')); return Array.isArray(items) ? items : null } catch { return null }
}
function writeSessionCache(list) {
  const scope = historyCacheScope()
  const value = Array.isArray(list) ? list.slice(0, 80) : []
  if (globalThis.DshSessionCache?.write) return globalThis.DshSessionCache.write(scope, value)
  const canonical = scope.replace(/^historyCacheV2:/, 'sessionsCacheV2:')
  try {
    LS.set(canonical, JSON.stringify(value))
    if (LS.get(scope + ':sessions', null) !== null) LS.set(scope + ':sessions', JSON.stringify(value))
    return true
  } catch { return false }
}
function clearSessionCache(scope = historyCacheScope()) {
  globalThis.DshSessionCache?.clearPreferences?.(scope)
  if (globalThis.DshSessionCache?.clear) return globalThis.DshSessionCache.clear(scope)
  try { LS.del(scope.replace(/^historyCacheV2:/, 'sessionsCacheV2:')) } catch {}
  try { LS.del(scope + ':sessions') } catch {}
}
function clearAllSessionCaches() {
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
  if(state.sessions.length)return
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
function historyCacheScope(server=state.server,token=state.token) {
  const host = globalThis.DshSessionCache?.boundHost?.(state,server,token)
  const identity = [server || location.origin, token]
  if (host) identity.push(host)
  const hash = new SHA256()
  hash.update(new TextEncoder().encode(JSON.stringify(identity)))
  return 'historyCacheV2:' + hash.hex()
}
function captureChatImage() {
  const connection=captureConnection(),sessionId=state.current
  return {scope:historyCacheScope(),valid:()=>connection.valid()&&state.current===sessionId}
}
function historySource(value) {
  state.history.source=value
  const el=$('history-source')
  if(el)el.textContent=t(({cache:'ds.historyCached',syncing:'ds.historySyncing',synced:'ds.historySynced',saved:'ds.historySaved',offline:'ds.historyOffline',saveFailed:'ds.historyCacheFailed',error:'ds.historyRenderFailed'})[value]||'ds.historySynced')
}
function getConversationView() {
  if(!conversationView)conversationView=new window.DshHistory.HistoryView($('history'),{
    html:entry=>eventHtml(entry),
    errorLabel:()=>t('ds.historyRenderFailed'),
    older:()=>loadHistory(false),olderLabel:()=>t('ds.historyEarlier'),loadingLabel:()=>t('ds.historyLoadingEarlier'),live:partialReasoningHtml,
    retry:()=>loadHistory(true),retryLabel:()=>t('ds.historyRetry'),unreadableLabel:()=>I18N.lang==='en'?'No displayable messages on this page. Load earlier records or retry. If DSH reports a migration failure, open the original session in DSH.':'本页历史没有可显示的消息，请加载更早记录或重试。如提示格式迁移失败，请先在 DSH 中打开原会话。',
    changed:view=>{state.history.renderStart=view.start;state.history.renderEnd=view.end;const latest=$('btn-history-latest');if(latest){latest.classList.toggle('hidden',view.atBottom&&view.unread===0&&!state.history.tailEvicted);latest.textContent=t('ds.historyLatest')+(view.unread?' ('+view.unread+')':view.hasPending?' · '+(I18N.lang==='en'?'New content':'有新内容'):'')}window.DshReasoningTranslation?.sync?.()},
    scrolled:()=>{}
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
  const saved=await window.DshHistory.cacheSave(scope,id,{title:titleOf(state.byId.get(id)),events:history.visible,minSeq:history.minSeq,hasMore:history.hasMore,partialReasoning:[...history.partialReasoning.values()]},250)
  if(!saved&&state.current===id&&state.history===history&&scope===historyCacheScope())historySource('saveFailed')
  if(saved&&state.current===id&&state.history===history&&scope===historyCacheScope()&&['synced','saveFailed'].includes(history.source))historySource('saved')
}
async function restoreCachedHistory() {
  const connection=captureConnection(),id=state.current,history=state.history,scope=historyCacheScope()
  if(!id)return false
  const cached=await window.DshHistory.cacheLoad(scope,id,legacyId=>window.DshHistory.decodeLegacy(LS.get(scope,''),legacyId))
  if(!connection.valid()||state.current!==id||state.history!==history||(history.loaded&&!history.cached)||!cached?.events?.length)return false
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
  history.lastSyncAt=Date.now()
  let v
  // Contain preparation and final DOM failures as well as network errors. Reset
  // the view before replacing its DOM so an identical retry cannot reuse stale nodes.
  const failLoad = (error,renderFailure=false) => {
    diagnostic?.fail(error)
    history.loading=false;history.retryAfter=Date.now()+1500
    if(error.message==='AUTH'){return}
    if(history.visible.length&&!renderFailure){try{renderHistory(false,'fixed');history.renderError=!!getConversationView().renderErrors;historySource(history.renderError?'error':'offline');setSessionRecovery(history.renderError?'error':'cached',error.message);return}catch{}}
    history.renderError=true;historySource('error')
    setSessionRecovery('error',error.message)
    getConversationView().reset?.()
    $('history').innerHTML='<div class="history-empty">'+esc(error.message)+'</div>'
    const retry=document.createElement('button');retry.type='button';retry.className='history-page-control';retry.textContent=t('ds.historyRetry');retry.addEventListener('click',()=>{void loadHistory(true)});$('history').append(retry)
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
      updateSessionActions();renderSessionCards()
      globalThis.DshDiagnostics?.record('history.render',{phase:'start',traceId:diagnostic?.traceId,sessionId:id,count:history.visible.length})
      renderHistory(!hadContent,reset?'fixed':'keep')
      history.renderError=!!getConversationView().renderErrors
      historySource(history.renderError?'error':'synced');setSessionRecovery(history.renderError?'error':'ready')
      if(approvalChanged)renderApprovalRecordsDesktop()
      diagnostic?.end({phase:history.renderError?'failed':'rendered',count:history.visible.length,renderedCount:getConversationView().end-getConversationView().start,renderErrors:getConversationView().renderErrors||0})
      if(!history.renderError)scheduleHistoryCacheSave()
    } catch(error) { failLoad(error,true) }
  } catch(error) { if(valid())failLoad(error) }
  finally { if(history.loadController===controller){history.loading=false;history.loadController=null} }
}


const INTERESTING_EVENTS = new Set([
  'turn/start', 'turn/end',
  'user/message', 'assistant/message', 'assistant/attempt', 'tool/call', 'tool/result', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch',
  'agent/status', 'checkpoint/created', 'compaction/complete', 'compaction/summary',
  'goal/created', 'goal/updated', 'goal/completed', 'goal/cleared',
  'todo/updated', 'plan/updated', 'question/asked', 'question/resolved',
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
function reasoningStreamKey(data, index) { return `${data?.turn ?? '?'}:${data?.step ?? '?'}:${index ?? '?'}` }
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
      h.partialReasoning.set(key, { turn: data.turn, step: data.step, index: chunk.index, text: String(chunk.block.text ?? chunk.block.content ?? '') })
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
      if (item.turn === data.turn && item.step === data.step) { h.partialReasoning.delete(key); changed = true }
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
    if (state.current) renderHistory()
  }, weakStreamTrim() ? 500 : 80)
}
function partialReasoningHtml() {
  if (weakStreamTrim()) return state.history.partialReasoning.size ? window.DshActivity?.streamNotice?.() || '' : ''
  return [...state.history.partialReasoning.values()]
    .filter(item => item.text)
    .sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0) || (a.step ?? 0) - (b.step ?? 0) || (a.index ?? 0) - (b.index ?? 0))
    .map(item => window.DshActivity ? window.DshActivity.reasoning({text:item.text,live:true,key:window.DshActivity.reasoningKey(item,item.index,'live-reasoning')}) : `<div class="ds-msg assistant ds-reasoning-live"><div class="role">${esc(t('ds.role.dsh'))}</div><details open><summary>${esc(t('block.thinkingLive'))}</summary><div>${esc(item.text)}</div></details></div>`)
    .join('')
}
function safeJson(v) { try { return JSON.stringify(v, null, 2) } catch { return String(v) } }
function blockHtml(b,index=0,context={}) {
  if (!b) return ''
  if ((b.type === 'tool-call' || b.type === 'tool-result') && context.suppressBlockTools) return ''
  if (typeof window !== 'undefined' && window.DshActivity) {
    const key='block:'+context.seq+':'+index
    if (b.type==='thinking'||b.type==='reasoning') return window.DshActivity.reasoning({text:b.text??b.content??'',key:window.DshActivity.reasoningKey(context,index,key)})
    if (b.type==='tool-call'||b.type==='tool-result') return window.DshActivity.tool({key,name:b.name||b.toolName,...(b.type==='tool-call'?{args:b.arguments??b.args??b.input}:{result:b.result??b.output??b.content??b,error:!!(b.error||b.ok===false||b.isError)})})
  }
  if (b.type === 'text') return window.DshActivity.hasVisibleText(b.text) ? `<div class="md">${window.mdToHtml ? window.mdToHtml(b.text ?? '', { fileLinks: true, imageLabel: t('block.image'), copyCode: true, copyScope: window.DshChatCopy?.scope(state.history), copyCodeLabel: window.I18N?.lang === 'en' ? 'Copy code' : '复制代码' }) : esc(b.text ?? '')}</div>` : ''
  if (b.type === 'code') return window.DshChatCopy?.code(b.content ?? b.code ?? '', b.language || b.lang || '', { scope: window.DshChatCopy?.scope(state.history) }) || `<pre><code>${esc(b.content ?? b.code ?? '')}</code></pre>`
  if (b.type === 'file' && typeof window !== 'undefined' && window.DshChatFiles) return window.DshChatFiles.render(b)
  if (b.type === 'file') return `<div class="ds-tool">📎 ${esc(b.attachment?.name || b.name || 'file')} <small>${esc(b.attachment?.bytes ?? b.bytes ?? '')} bytes</small></div>`
  if (b.type === 'thinking' || b.type === 'reasoning') return `<details><summary>${esc(t('block.thinking'))}</summary><div style="opacity:.82">${esc(b.text ?? b.content ?? '')}</div></details>`
  if (b.type === 'tool-call') return `<div>🔧 ${esc(b.name || '')}</div>`
  if (b.type === 'tool-result') return `<div>📦</div>`
  if (b.type === 'image') {
    if (b.attachment && window.DshImagePreview) return window.DshImagePreview.attachmentHtml(b.attachment, t('block.image'), state.current)
    const alt = b.name || b.filename || t('block.image')
    return `<button type="button" class="chat-image" data-chat-image aria-label="${esc(t('block.image'))}"><img alt="${esc(alt)}" src="data:${esc(b.mediaType || 'image/png')};base64,${esc(b.data || '')}" draggable="false"></button>`
  }
  return ''
}
function eventHtml(entry) {
  if (entry.view?.reminders) return window.DshActivity.remindersHtml(entry.view.reminders)
  if (entry.view?.failureGroup) return window.DshActivity.failureGroupHtml(entry.view.failureGroup, item => eventHtml(item))
  const ev = entry.event || {}
  const data = ev.data || {}
  const type = ev.type || 'event'
  const failure = window.DshActivity?.failureHtml?.(window.DshActivity.failure(ev), false, entry.view?.continuation) || ''
  if (type === 'turn/end') {
    const review = window.DshTurnResults?.reviewHtml?.(entry) || ''
    return failure + review + (entry.view?.turnResult ? window.DshTurnResults.html(entry.view.turnResult) : '')
  }
  if (type === 'turn/start') return failure
  if (type === 'deliverables/presented' || type === 'workspace/changes') return ''
  if (type === 'assistant/attempt') return window.DshActivity?.attemptHtml?.(ev) || ''
  if (entry.view?.activityTurn) return window.DshActivity.turnHtml(entry.view.activityTurn)
  if (entry.view?.activityGroup) return window.DshActivity.groupHtml(entry.view.activityGroup, eventHtml)
  if (!shouldShowEvent(type, ev)) return ''
  if (window.DshActivity?.isToolEvent?.(type)) return window.DshActivity.toolEvent(entry)
  if (type === 'user/message' || type === 'assistant/message') {
    const msg = data.message || {}
    const role = data.role || msg.role || (type.startsWith('user') ? 'user' : 'assistant')
    const blocks = msg.content || data.content || []
    if (type === 'user/message' && !isHumanUserMessage(ev)) return ''
    const text = blocks.map((block,index)=>blockHtml(block,index,{...data,seq:entry.seq,suppressBlockTools:state.history.suppressBlockTools})).join('')
    if (!text) return ''
    return `<div class="ds-msg ${esc(role)}" data-seq="${esc(entry.seq)}"><div class="role">${esc(role === 'user' ? t('ds.role.me') : t('ds.role.dsh'))}</div>${text}</div>`
  }
  if (type === 'tool/call') {
    const name = data.name || data.toolName || t('ds.toolDefault')
    const step = (data.turn != null ? ` · turn ${data.turn}` : '') + (data.step != null ? `.${data.step}` : '')
    return `<details class="ds-tool"><summary>🔧 ${esc(name)}${esc(step)}</summary><pre>${esc(safeJson(data.arguments ?? data.args ?? data.input ?? data))}</pre></details>`
  }
  if (type === 'tool/result') {
    const callId = data.callId || data.message?.source?.callId || ''
    const text = data.text || data.content || safeJson(data.message?.content ?? data)
    return `<details class="ds-tool"><summary>📦 ${esc(callId)}</summary><pre>${esc(safeJson(text))}</pre></details>`
  }
  if (type === 'approval/asked') {
    const record = state.approvalRecords?.get(data.id)
    if (record && window.DshApprovalRecords) return window.DshApprovalRecords.lineHtml(record, t)
    return `<div class="approval-event">🔐 ${esc(data.toolName || t('ds.toolDefault'))}</div>`
  }
  if (type === 'question/asked') return `<div class="ds-tool">❓ ${esc(data.question || '')}</div>`
  return `<div class="ds-tool">${esc(type)}</div>`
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
    chooseWorkspace: () => openNewSessionModal(),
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
      // A confirmed fork remains usable while the session catalog is stalled.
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

function renderHistory(reset=false, mode='auto') {
  let prepared=window.DshActivity?.prepare(state.history.visible)||state.history.visible
  if(weakStreamTrim())prepared=prepared.filter(entry=>entry.event?.type!=='tool/call'||entry.view?.toolActivity)
  state.history.suppressBlockTools = state.history.visible.some(entry => entry.event?.type === 'tool/call')
  const activity = window.DshActivity
  const groupLive = activity?.group && !weakStreamTrim()
  if(activity?.group)prepared=activity.group(prepared, {
    liveReasoning: groupLive ? [...state.history.partialReasoning.values()] : [],
    running: !!state.byId.get(state.current)?.running,
    suppressBlockTools: state.history.suppressBlockTools,
  })
  if (window.DshApprovalRecords?.decorate) prepared = window.DshApprovalRecords.decorate(prepared, state.approvalRecords, state.current)
  if (window.DshTurnResults) {
    prepared = window.DshTurnResults.decorate(prepared, state.history.visible, { sessionId: state.current, canFork: canForkTurnResult() })
    bindTurnResultActions()
  }
  if (typeof turnDiffController !== 'undefined' && turnDiffController) {
    turnDiffController.setLayout('desktop')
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
        && !(state.archivedIds || []).includes(sessionId)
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
  getConversationView().set(prepared,{reset,follow:mode==='bottom',live:(groupLive?'':partialReasoningHtml())+runtimeHtml,hasMore:state.history.hasMore,loading:state.history.loading,emptyLabel:t('ds.historyEmpty')})
  window.DshImagePreview?.hydrate?.($('history'))
  if (typeof refreshPlanReview === 'function') refreshPlanReview()
}
window.applyStreamPreference=()=>{if(state.current)renderHistory(false,'auto')}

/* ---------------- 会话信息卡（goal / todo / 子代理） ---------------- */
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
  const box = $('session-cards')
  const s = state.byId.get(sessionId)
  if (!box) return
  if (!s) { box.innerHTML = ''; return }
  const goal = goalOf(s)
  const todos = proj(s, 'todos')
  let html = ''
  if (goal && !isGoalTerminal(goal)) {
    const collapsed = isGoalCollapsed(sessionId, goal)
    html += `<div data-deck-kind="goal" class="ds-goal-disclosure${collapsed ? ' is-collapsed' : ''}">
      <div id="goal-panel-desktop" class="ds-card ds-goal-card${collapsed ? ' hidden' : ''}">
        <div class="ds-goal-card-head"><div class="ds-card-title">${esc(window.DshSessionDeck?.goalState(goal.phase) || goal.phase || t('goal.title'))}</div>
          <button type="button" class="ds-goal-collapse-btn" data-goal-collapse="1" aria-expanded="true" aria-controls="goal-panel-desktop" title="${esc(t('goal.collapse'))}"><span aria-hidden="true">›</span>${t('goal.collapseShort')}</button>
        </div>
        <div class="ds-goal-obj">${esc(goal.objective || '')}</div>
        <div class="ds-goal-actions">
          ${goal.phase === 'active' ? `<button class="ds-mini-btn" data-goal="pause">${t('goal.pause')}</button>` : `<button class="ds-mini-btn" data-goal="resume">${t('goal.resume')}</button>`}
          <button class="ds-mini-btn" data-goal="complete">${t('goal.complete')}</button>
          <details class="deck-more" data-deck-details="goal-${esc(goal.id || '')}"><summary>${I18N.lang === 'en' ? 'More' : '更多'}</summary><div class="deck-full-content">${esc(goal.objective || '')}<p>revision ${esc(goal.revision ?? '?')}</p></div><div class="ds-goal-actions"><button class="ds-mini-btn" data-goal="edit">${t('goal.edit')}</button><button class="ds-mini-btn" data-goal="clear">${t('goal.clear')}</button></div></details>
        </div>
      </div>
      <button type="button" class="ds-goal-side-tab${collapsed ? '' : ' hidden'}" data-goal-collapse="0" aria-expanded="false" aria-controls="goal-panel-desktop" aria-label="${esc(t('goal.expand'))}" title="${esc(t('goal.expand'))}"><span aria-hidden="true">‹</span><span>${t('goal.title')}</span><small>${t('goal.collapsedHint')}</small></button>
    </div>`
  }
  if (todos?.items?.length) {
    html += `<div data-deck-kind="todos" class="ds-card">${window.DshSessionDeck?.taskHtml(todos.items) || `<div class="ds-card-title">${t('todos.title')}</div>${todos.items.map(item =>
      `<div class="ds-todo-row"><span class="ds-pill ${item.status === 'completed' ? 'done' : item.status === 'in_progress' ? 'active' : ''}">${esc(item.status || 'pending')}</span><span>${esc(item.content || '')}</span></div>`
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
  if (!goal) return toast(t('goal.none'), 'err')
  const ref = { id: goal.id, revision: goal.revision }
  if (kind === 'edit') {
    const objective = prompt(t('goal.editPrompt'), goal.objective || '')
    if (objective === null) return
    if (!objective.trim()) return toast(t('goal.cannotEmpty'), 'err')
    const result = await safeRpc('goal.edit', { sessionId, ref, objective: objective.trim() }, t('goal.updateFailed'))
    if (result == null || !valid()) return
    toast(t('goal.updated'), 'ok')
    refreshSessions()
    renderSessionCards()
    return
  }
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
  refreshSessions()
  renderSessionCards()
}

async function interruptSubagent(childId, parentId = state.current) {
  const connection = captureConnection(), rootId = state.current
  if (!confirm(t('subagent.confirmInterrupt'))) return
  const result = await safeRpc('subagent.interrupt', { parentSessionId: parentId, childSessionId: childId, mode: 'continuable' }, t('subagent.interruptFailed'))
  if (result == null || !connection.valid() || state.current !== rootId) return
  toast(t('subagent.interruptSubmitted'), 'ok')
  return true
}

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

async function downloadSessionExport(sessionId) {
  const connection = captureConnection()
  const url = new URL(apiUrl('/api/session.export'), location.href)
  url.searchParams.set('sessionId', sessionId)
  url.searchParams.set('includeDescendants', 'true')

  const headers = state.token ? { authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() } : {}
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(LONG_RUNNING_SLASH_COMMAND_TIMEOUT_MS)
      : undefined
    const preflight = await fetch(url, { method: 'HEAD', headers, ...(signal ? { signal } : {}) })
    if (!connection.valid()) return
    if (preflight.status === 401) { toast(t('ds.toastAuth'), 'err'); return }
    if (!preflight.ok) throw new Error('HTTP ' + preflight.status)
    const anchor = document.createElement('a')
    anchor.href = await window.DshNetwork.downloadHref(url, connection.token, connection.valid)
    anchor.download = sessionLogFilename(sessionId)
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    toast(t('ds.exportStarted'), 'ok')
  } catch (e) {
    console.error('session export download failed', e)
    toast(t('ds.exportFailed', { msg: e?.message || '' }), 'err')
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
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() },
      body: JSON.stringify({ sessionId, line: clean, async: true }),
      signal: AbortSignal.timeout(command === 'export' ? LONG_RUNNING_SLASH_COMMAND_TIMEOUT_MS : SLASH_COMMAND_TIMEOUT_MS),
    })
    if (!connection.valid() || (state.current !== sessionId && command !== 'compact' && command !== 'export')) return !requireExecuted
    if ([404, 405].includes(res.status) && !noFallback) return false
    if (res.status === 401) { toast(t('ds.toastAuth'), 'err'); return !requireExecuted }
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
    else if (!requireExecuted) toast(t('ds.commandExecuted'), 'ok')
    return true
  } catch (error) {
    if (!connection.valid() || state.current !== sessionId) return !requireExecuted
    if (!requireExecuted) toast(t('ds.commandTimedOut'), 'err')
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

async function sendMessage(requestedMode = 'queue') {
  if (state.composerFiles?.isPreparing?.()) { toast(t('ds.compressingImage'), 'err'); return }
  if (typeof window !== 'undefined') window.DshSlashSuggestions?.close()
  if (state.byId.get(state.current)?.origin === 'subagent') { toast('子代理记录为只读 / Subagent records are read only'); return false }
  const input = $('composer')
  const originalText = input.value, clean = originalText.trim()
  const quoted = clean && !clean.startsWith('/') && typeof composerTools !== 'undefined' ? composerTools?.quotes() || [] : []
  const quoteText = quoted.length ? window.DshComposerTools.formatQuotes(quoted) : ''
  const text = [quoteText, clean].filter(Boolean).join('\n\n')
  const files = state.composerFiles?.items() || []
  if ((!text && !files.length) || !state.current) return
  if (files.length && clean.startsWith('/')) { toast(t('ds.fileSlashUnsupported'), 'err'); return }
  const sessionId = state.current, connection = captureConnection(), history = state.history
  const pending = sendMessage.pending ||= new Set()
  if (pending.has(history)) return
  pending.add(history)
  const valid = () => connection.valid() && state.current === sessionId && state.history === history
  try {
    state.sessionActivity.add(sessionId)
    if (!files.length && await runSlashCommand(clean)) { if (valid() && input.value === originalText) input.value = ''; return }
    let content = []
    if (files.length) {
      try { content = await state.composerFiles.stage(files) }
      catch (error) {
        if (valid()) toast(t('ds.fileUploadFailed', { msg: error.message }), 'err')
        return
      }
    }
    if (text) content.push({ type: 'text', text })
    if (!valid()) return
    setSessionRecovery('resuming')
    const v = await safeRpc('session.prompt', {
      sessionId,
      mode: requestedMode === 'steer' && state.byId.get(sessionId)?.running ? 'steer' : 'queue',
      content
    }, '')
    if (!valid()) return
    if (v?.accepted) {
      if (input.value === originalText) input.value = ''
      if (files.length) {
        state.composerFiles?.submitted?.(v.requestId)
        state.composerFiles?.discard(files)
        scheduleSessionSync(sessionId)
      } else toast(t('ds.toastSent'), 'ok')
      if (quoted.length) composerTools?.clearQuotes(quoted.map(quote => quote.id))
      setSessionRecovery('ready'); noteSessionTurnTime(sessionId, Date.now()); renderSessions()
    }
    else setSessionRecovery('error')
  } finally { pending.delete(history); window.DshWorkflow?.update() }
}

async function cancelSession() {
  if (!state.current) return
  if (!confirm(t('ds.sessionStopConfirm'))) return
  const sessionId = state.current, connection = captureConnection()
  const v = await safeRpc('session.cancel', { sessionId }, t('ds.sessionStopFailed'))
  if (!connection.valid() || state.current !== sessionId) return
  if (v?.accepted) { setSessionRecovery('ready'); toast(t('ds.sessionStopRequested'), 'ok') }
}

let renamePendingSessionId = null
function renameSession(sessionId = state.current) {
  const session = state.byId.get(sessionId)
  if (!session) return
  renamePendingSessionId = sessionId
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
  if (!title) return toast(t('ds.sessionRenameEmpty'), 'err')
  const button = $('rename-confirm')
  button.disabled = true
  setSessionRecovery('resuming')
  try {
    const value = await safeRpc('session.rename', { sessionId, title }, t('ds.sessionRenameFailed'))
    if (!connection.valid() || renamePendingSessionId !== sessionId) return
    if (value == null) { setSessionRecovery('error'); return }
    if (value != null) applyProjection(sessionId, 'title', value.title || title, value.seq)
    closeRenameSession()
    setSessionRecovery('ready')
    toast(t('ds.sessionRenamed'), 'ok')
    await refreshSessions()
  } finally {
    button.disabled = false
  }
}

async function archiveCurrentSession() {
  const sessionId = state.current
  if (!sessionId || !confirm(t('ds.sessionArchiveConfirm'))) return
  const connection = captureConnection()
  const value = await safeRpc('workspace.archiveSession', { sessionId }, t('ds.toastOpFailed'))
  if (!value || !connection.valid()) return
  if (Array.isArray(value.archivedSessionIds)) state.archivedIds = value.archivedSessionIds
  toast(t('ds.sessionArchived'), 'ok')
  if (state.current === sessionId) await closeSession()
  await refreshSessions()
}

function updateComposerStatus() {
  globalThis.DshSkinLibrary?.session?.(state.current, state.byId.get(state.current))
  window.DshWorkflow?.update()
  const status = $('composer-status')
  if (!status) return
  const compact = activeCompaction()
  status.classList.toggle('hidden', !state.byId.get(state.current)?.running && !compact)
  status.classList.toggle('compacting', !!compact)
  const text = $('composer-status-text')
  if (text) text.textContent = compact
    ? (compact.command === 'compact'
        ? t('ds.compacting', { elapsed: compactElapsed(compact.startedAt) })
        : t('ds.commandRunning', { command: compact.command, elapsed: compactElapsed(compact.startedAt) }))
    : t('ds.composerRunning')
  updateSessionActions()
}
function setSessionQueue(sessionId, items) {
  state.queues[sessionId] = items
}

const hostAccess = connection => window.DshHostQueue.readAccess(connection, apiUrl)
const hostQueue = window.DshHostQueue?.create({ rpc, access: hostAccess, capture: captureConnection, box: () => $('queue-dock'),
  session: () => state.current, items: () => state.queues[state.current], running: () => !!state.byId.get(state.current)?.running,
  apply(sessionId, snapshot) {
    setSessionQueue(sessionId, snapshot.items)
    const session = state.byId.get(sessionId)
    if (session) session.running = snapshot.running
  },
})
const hostSchedule = window.DshHostSchedule?.create({ rpc, access: hostAccess, capture: captureConnection, box: () => $('view-schedule'),
  workspaces: workspaceItems,
  sessions: () => state.sessions.filter(row => row.origin !== 'subagent' && !state.archivedIds.includes(row.sessionId)).map(row => ({ id: row.sessionId, label: titleOf(row) })),
  async openSession(id) {
    const connection = captureConnection()
    await refreshSessions()
    if (!connection.valid()) return
    if (!state.byId.has(id)) return toast(t('ds.sessionUntitled'), 'err')
    await openSession(id)
  },
})
function renderQueue() {
  hostQueue?.render()
  updateComposerStatus()
}

/* ---------------- 审批/提问通知卡片栈 ---------------- */
function serverLabel() {
  const cur = currentServerEntry()
  return cur ? (cur.note || cur.url) : (state.server || location.host)
}
function approvalCard(item, placement) {
  const session = state.byId.get(item.sessionId)
  const server = currentServerEntry()
  return window.DshSessionDeck.approvalHtml(item, desktopApprovalDetail(item), {
    placement, server: state.server || location.origin,
    note: server && serverToken(server) === state.token ? server.note : '',
    workspace: session?.cwd, session: session ? sessionLabelOf(session) : item.sessionId,
  })
}
function desktopApprovalDetail(a) {
  const lines = []
  if (a?.reason) lines.push(window.DshApprovalRecords?.displayReason(a.reason) || String(a.reason))
  if (a?.arguments !== undefined) lines.push(safeJson(a.arguments))
  if (a?.callId) lines.push(`callId: ${a.callId}`)
  return lines.join('\n') || t('ds.approvalReason', { reason: '' })
}
function renderSessionPendingDesktop() {
  window.DshFileInbox?.render()
  const box = $('session-pending')
  if (!box) return
  const sessionId = state.current
  // Other sessions still need their alerts while this one is on screen.
  $('notif-stack')?.querySelectorAll('[data-pending-session]').forEach(card => {
    card.toggleAttribute('data-in-session', !!sessionId && card.dataset.pendingSession === sessionId)
  })
  const items = [
    ...state.approvals.filter(a => a.sessionId === sessionId).map(a => ({ kind: 'approval', item: a })),
    ...state.questions.filter(q => q.sessionId === sessionId).map(q => ({ kind: 'question', item: q }))
  ]
  box.classList.toggle('hidden', !sessionId || !items.length)
  if (!sessionId || !items.length) { box.innerHTML = ''; return }
  box.innerHTML = `<div class="ds-session-pending-head"><span>${esc(t('ds.attention'))}</span><span>${items.length}</span></div><div class="ds-session-pending-list">${items.map(({ kind, item }) => {
    if (kind === 'approval') return `<article class="ds-notif-card" data-session-approval="${esc(item.approvalId)}">${approvalCard(item, 'session')}</article>`
    return `<button type="button" class="ds-notif-card question" data-session-question="${esc(item.rpcId)}" aria-haspopup="dialog">
      <span class="ds-question-card-head"><span class="ds-notif-head">❓ ${esc(item.questions?.[0]?.header || t('ds.questionNotify'))}</span><span class="ds-btn">${t('ds.submit')}</span></span>
      <span class="ds-question-summary">${esc(questionSummary(item))}</span>
    </button>`
  }).join('')}</div>`
  box.querySelectorAll('[data-session-approve]').forEach(button => button.addEventListener('click', () => approveApproval(button.closest('[data-session-approval]')?.dataset.sessionApproval || '', button.dataset.sessionApprove === '1')))
  box.querySelectorAll('[data-session-question]').forEach(button => button.addEventListener('click', () => openQuestionModal(state.questions.find(q => q.rpcId === button.dataset.sessionQuestion))))
}
/* ---------------- 审批记录 ---------------- */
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
  if (frame.type === 'approval/resolved' && state.current && (!frame.sessionId || frame.sessionId === state.current)) renderHistory(false, 'fixed')
  saveApprovalRecords()
  renderApprovalRecordsDesktop()
  return true
}
function renderApprovalRecordsDesktop() {
  const box = $('ds-approval-records-list')
  if (!box) return
  ensureApprovalRecords()
  const api = window.DshApprovalRecords
  const rows = api ? api.list(state.approvalRecords, 8) : []
  const count = $('ds-approval-records-count')
  if (count) count.textContent = rows.length ? t('ds.pendingCount', { n: rows.length }) : '—'
  box.innerHTML = rows.length
    ? rows.map(record => api.recordHtml(record, t, { session: titleOf(state.byId.get(record.sessionId)) })).join('')
    : '<div class="empty">' + t('approval.recordsEmpty') + '</div>'
}

function renderNotifStack() {
  const stack = $('notif-stack')
  const items = [
    ...state.approvals.map(a => ({ kind: 'approval', a })),
    ...state.questions.map(q => ({ kind: 'question', q }))
  ]
  stack.innerHTML = items.map(it => {
    if (it.kind === 'approval') {
      const a = it.a
      return `<div class="ds-notif-card" data-approval="${esc(a.approvalId)}" data-pending-session="${esc(a.sessionId)}" tabindex="0">
        ${approvalCard(a, 'pending')}
        <button class="ds-btn" data-ignore-approval>${t('ds.ignore')}</button>
      </div>`
    }
    const q = it.q
    const text = q.questions?.map(x => x.question).join(' / ') || ''
    return `<div class="ds-notif-card question" data-question="${esc(q.rpcId)}" data-pending-session="${esc(q.sessionId)}" tabindex="0">
      <div class="ds-notif-head">❓ ${t('ds.questionNotify')} · ${esc(serverLabel())} · ${fmtTime(q.time || Date.now())}</div>
      <div class="ds-notif-title">${esc(text.slice(0, 120))}</div>
      <div class="ds-notif-actions">
        <button class="ds-btn" data-open-question>${t('ds.submit')}</button>
        <button class="ds-btn" data-ignore-question>${t('ds.ignore')}</button>
      </div>
    </div>`
  }).join('')
  stack.querySelectorAll('[data-approve]').forEach(b => b.addEventListener('click', () => approveApproval(b.closest('[data-approval]')?.dataset.approval || '', b.dataset.approve === '1')))
  stack.querySelectorAll('[data-ignore-approval]').forEach(b => b.addEventListener('click', () => { toast(t('ds.ignored'), 'ok') }))
  stack.querySelectorAll('[data-open-question]').forEach(b => b.addEventListener('click', () => openQuestionModal(state.questions.find(q => q.rpcId === b.closest('[data-question]')?.dataset.question))))
  stack.querySelectorAll('[data-ignore-question]').forEach(b => b.addEventListener('click', () => { toast(t('ds.ignored'), 'ok') }))
  // Esc 忽略最上方卡片
  stack.querySelectorAll('.ds-notif-card').forEach(card => card.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') toast(t('ds.ignored'), 'ok')
  }))
  renderSessionPendingDesktop()
  renderOverviewDesktop()
}
async function approveApproval(id, allow) {
  const connection = captureConnection()
  const a = state.approvals.find(x => x.approvalId === id)
  const inFlight = approveApproval.inFlight || (approveApproval.inFlight = new Set())
  if (!a || inFlight.has(id)) return
  inFlight.add(id)
  state.approvals = state.approvals.filter(x => x.rpcId !== a.rpcId)
  renderNotifStack()
  const restoreCard = () => {
    // A new host owns a different request set, even when its approval IDs coincide.
    if (approveApproval.inFlight !== inFlight) return
    if (!state.approvals.some(x => x.rpcId === a.rpcId)) state.approvals = [a, ...state.approvals]
    renderNotifStack()
  }
  let ok
  try {
    ok = await respond(a.rpcId, { sessionId: a.sessionId, approvalId: a.approvalId, outcome: allow ? 'allowed-once' : 'rejected' })
  } catch (e) {
    inFlight.delete(id)
    if (!connection.valid()) { restoreCard(); return }
    restoreCard()
    if (e.message === 'AUTH') toast(t('ds.toastAuth'), 'err')
    else toast(t('ds.pendingSubmitFailed', { msg: e.message || t('ds.feedbackNetworkError') }), 'err')
    return
  }
  inFlight.delete(id)
  if (approveApproval.inFlight !== inFlight) return
  if (!connection.valid()) { restoreCard(); return }
  toast(ok ? (allow ? t('ds.allowed') : t('ds.rejected')) : t('ds.stale'), ok ? 'ok' : 'err')
  state.approvals = state.approvals.filter(x => x.rpcId !== a.rpcId)
  renderNotifStack()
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
    <div class="ds-q-item">
      <div class="ds-q-text md">${questionMarkup(item, cua)}</div>
      ${(item.options || []).map((o, j) => `
        <label class="ds-q-option"><input type="${!cua && item.multiSelect ? 'checkbox' : 'radio'}" name="q${i}" value="${esc(o.label)}"><span>${cua ? `<strong>${cua.labels.get(o.label)}</strong> <bdi>${esc(o.label)}</bdi>` : esc(o.label)}${o.description ? `<div class="muted">${esc(o.description)}</div>` : ''}</span></label>`).join('')}
      ${cua ? '' : `<textarea rows="2" placeholder="${t('ds.questionCustom')}" data-qcustom="${i}"></textarea>`}
    </div>`
  }).join('')
  $('modal-question').classList.remove('hidden')
  $('question-body').scrollTop = 0
}
async function submitQuestion() {
  const connection = captureConnection()
  const q = state.questionModal
  if (!q) return
  let invalidChoice = false
  const answers = q.questions.map((item, i) => {
    const sel = [...$('question-body').querySelectorAll(`input[name="q${i}"]:checked`)].map(x => x.value)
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
  if (invalidChoice || !answers.length) return toast(t('ds.questionNeedAnswer'), 'err')
  let ok
  try {
    ok = await respond(q.rpcId, { sessionId: q.sessionId, answer: { answers } })
  } catch (e) {
    if (!connection.valid()) return
    if (e.message === 'AUTH') toast(t('ds.toastAuth'), 'err')
    else toast(t('ds.pendingSubmitFailed', { msg: e.message || t('ds.feedbackNetworkError') }), 'err')
    return
  }
  if (!connection.valid()) return
  if (ok) {
    toast(t('ds.questionSubmitted'), 'ok')
    if (state.questionModal === q) { $('modal-question').classList.add('hidden'); state.questionModal = null }
    state.questions = state.questions.filter(x => x.rpcId !== q.rpcId)
    renderNotifStack()
  } else toast(t('ds.stale'), 'err')
}

/* ---------------- B/C 输入、搜索与管理 ---------------- */
let composerTools = null
let sessionSearchController = null
let sessionSearchMount = null
let sessionManager = null
let workspaceAdminMount = null
let quoteSelectionButton = null
let planReviewController = null
let planReviewHost = null
let turnDiffController = null

function bcEnglish() { return I18N.lang === 'en' }
function bcText(zh, en) { return bcEnglish() ? en : zh }

async function bcRpc(method, payload, options = {}) {
  return rpc(method, payload, Number.isFinite(options.timeoutMs) ? options.timeoutMs : 45000, options.signal || null)
}

function composerToolsHost() {
  return {
    scope: () => ({ key: JSON.stringify([connectionGeneration, state.current]), sessionId: state.current || '', connection: captureConnection() }),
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

function selectedMessageQuote() {
  const selection = window.getSelection?.()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const history = $('history')
  if (!history || !range.commonAncestorContainer) return null
  const startNode = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer
  const endNode = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer
  const startMessage = startNode?.closest?.('.ds-msg')
  const endMessage = endNode?.closest?.('.ds-msg')
  if (!startMessage || !endMessage || startMessage !== endMessage || !history.contains(startMessage)) return null
  const text = selection.toString().replace(/\r\n?/g, '\n').trim()
  if (!text) return null
  const role = startMessage.classList.contains('user') ? 'user' : startMessage.classList.contains('assistant') ? 'assistant' : ''
  return { text, role, messageId: startMessage.dataset.seq || '', rect: range.getBoundingClientRect() }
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
  quoteSelectionButton.style.left = Math.max(8, Math.min(window.innerWidth - 150, rect.left + rect.width / 2 - 70)) + 'px'
  quoteSelectionButton.style.top = Math.max(8, Math.min(window.innerHeight - 56, rect.bottom + 8)) + 'px'
  quoteSelectionButton.hidden = false
  quoteSelectionButton.classList.remove('hidden')
}

function initQuoteSelection() {
  if (quoteSelectionButton) return
  quoteSelectionButton = document.createElement('button')
  quoteSelectionButton.type = 'button'
  quoteSelectionButton.className = 'ct-quote-pick hidden'
  quoteSelectionButton.hidden = true
  quoteSelectionButton.textContent = t('ds.quoteSelection')
  quoteSelectionButton.addEventListener('pointerdown', event => event.preventDefault())
  quoteSelectionButton.addEventListener('click', event => {
    event.preventDefault()
    const selected = selectedMessageQuote()
    hideQuoteSelectionButton()
    if (!selected || !composerTools) return
    composerTools.addQuote({ messageId: selected.messageId, role: selected.role, text: selected.text })
    window.getSelection?.()?.removeAllRanges?.()
    toast(t('ds.quoteAdded'), 'ok')
  })
  document.body.append(quoteSelectionButton)
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === $('composer')) return
    updateQuoteSelectionButton()
  })
  window.addEventListener('scroll', hideQuoteSelectionButton, { passive: true })
  window.addEventListener('resize', hideQuoteSelectionButton)
}

function initComposerToolsUi() {
  if (composerTools || !window.DshComposerTools) return
  const input = $('composer')
  if (!input) return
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
  input.before(anchor)
  input.before(quotes)
  input.before(hint)
  composerTools = window.DshComposerTools.create({
    input,
    menu,
    hint,
    quoteList: quotes,
    host: composerToolsHost(),
    commands: false,
    onChange: () => window.DshWorkflow?.update(),
  })
  initQuoteSelection()
}

function syncComposerToolsScope() {
  composerTools?.setScope?.({ key: JSON.stringify([connectionGeneration, state.current]), sessionId: state.current || '', connection: captureConnection() })
}

function initSessionSearchUi() {
  if (sessionSearchController || !window.DshSessionSearch) return
  const sort = $('session-sort')
  const list = $('session-list')
  if (!sort || !list) return
  const toggle = document.createElement('button')
  toggle.id = 'btn-session-search'
  toggle.type = 'button'
  toggle.className = 'ds-icon-btn dr-bc-search-toggle'
  toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>'
  toggle.title = t('ds.searchSessions')
  toggle.setAttribute('aria-label', t('ds.searchSessions'))
  toggle.setAttribute('aria-expanded', 'false')
  sort.before(toggle)
  const host = document.createElement('section')
  host.id = 'session-search-host'
  host.className = 'hidden'
  list.before(host)
  sessionSearchController = window.DshSessionSearch.init({
    rpc: bcRpc,
    sessions: () => (state.sessions || []).filter(s => s && s.sessionId && s.origin !== 'subagent' && s.blank !== true),
    workspaces: () => workspaceItems(),
    archivedSessionIds: () => state.archivedIds || [],
    pinnedSessionIds: () => state.pinnedIds || [],
    titleOf: session => titleOf(session),
    historyRoot: () => $('history'),
    openSession: async (sessionId) => { toggleSessionSearch(false); await openSession(sessionId) },
    notice: message => toast(message),
  })
  sessionSearchMount = window.DshSessionSearch.mount(host, sessionSearchController, {
    onOpen: result => { if (result?.opened) toggleSessionSearch(false) },
  })
  toggle.addEventListener('click', () => toggleSessionSearch())
  updateBcControlLabels()
}

function toggleSessionSearch(force) {
  const host = $('session-search-host')
  const button = $('btn-session-search')
  if (!host || !button || !sessionSearchController) return
  const open = typeof force === 'boolean' ? force : host.classList.contains('hidden')
  host.classList.toggle('hidden', !open)
  button.classList.toggle('is-active', open)
  button.setAttribute('aria-expanded', String(open))
  if (open) {
    sessionSearchController.syncCatalog()
    sessionSearchMount?.refresh()
    requestAnimationFrame(() => host.querySelector('[data-dr-search-input]')?.focus())
  } else hideQuoteSelectionButton()
}

function workspaceRemovalConfirmation(request) {
  const impact = request?.impact || {}
  return window.confirm([
    bcText(`移除工作区登记「${request?.displayTitle || impact.name || ''}」？`, `Remove the workspace registration "${request?.displayTitle || impact.name || ''}"?`),
    bcText('只删除工作区登记，不删除磁盘目录、文件或会话历史。', 'Only the Workspace registration is removed; directories, files and conversation history stay on disk.'),
    bcText(`该工作区关联 ${impact.total || 0} 个会话。移除后不再按该工作区分组。`, `${impact.total || 0} conversation(s) are associated. Their Workspace grouping disappears after removal.`),
  ].join('\n\n'))
}

function promptWorkspaceTitle({ workspace, current }) {
  const value = window.prompt(t('ds.workspaceRenamePrompt'), current || workspace?.title || '')
  return value == null ? null : String(value)
}

function initSessionManagementUi() {
  if (sessionManager || !window.DshSessionManagement) return
  sessionManager = window.DshSessionManagement.init({
    rpc: bcRpc,
    sessions: () => state.sessions,
    workspaces: () => workspaceItems(),
    archivedSessionIds: () => state.archivedIds || [],
    pinnedSessionIds: () => state.pinnedIds || [],
    titleOf: session => titleOf(session),
    refresh: async () => { await Promise.all([refreshWorkbench({ silent: true }), refreshSessions({ workbench: false })]) },
    confirm: workspaceRemovalConfirmation,
    promptTitle: promptWorkspaceTitle,
    toast,
  })
  const create = $('btn-new-workspace')
  const manageButton = document.createElement('button')
  manageButton.id = 'btn-manage-workspaces'
  manageButton.type = 'button'
  manageButton.className = 'ds-icon-btn'
  manageButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h8m4 0h4M4 17h4m4 0h8"/><circle cx="14" cy="7" r="2.5"/><circle cx="10" cy="17" r="2.5"/></svg>'
  manageButton.title = t('ds.manageWorkspaces')
  manageButton.setAttribute('aria-label', t('ds.manageWorkspaces'))
  create?.before(manageButton)
  manageButton.addEventListener('click', openWorkspaceAdmin)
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
  modal.className = 'ds-modal hidden'
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  modal.innerHTML = `<div class="ds-modal-card"><div class="ds-modal-title" id="workspace-admin-title"></div><div class="ds-modal-body" id="workspace-admin-host"></div><div class="ds-modal-actions"><button type="button" class="ds-btn" data-workspace-admin-close></button></div></div>`
  document.body.append(modal)
  modal.addEventListener('click', event => {
    if (event.target === modal || event.target.closest('[data-workspace-admin-close]')) modal.classList.add('hidden')
  })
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
  updateBcControlLabels()
  modal.classList.remove('hidden')
}

function refreshSessionAdminActions() {
  const box = $('session-admin-actions')
  const session = state.byId.get(state.current)
  if (!box || !sessionManager || !session) return
  box.innerHTML = window.DshSessionManagement.renderSessionAdminActions(session, sessionManager.getState())
}

function updateBcControlLabels() {
  const search = $('btn-session-search')
  if (search) { search.title = t('ds.searchSessions'); search.setAttribute('aria-label', t('ds.searchSessions')) }
  const manage = $('btn-manage-workspaces')
  if (manage) { manage.title = t('ds.manageWorkspaces'); manage.setAttribute('aria-label', t('ds.manageWorkspaces')) }
  if (quoteSelectionButton) quoteSelectionButton.textContent = t('ds.quoteSelection')
  const modal = $('modal-workspace-admin')
  if (modal) {
    modal.querySelector('#workspace-admin-title').textContent = t('ds.manageWorkspaces')
    modal.querySelector('[data-workspace-admin-close]').textContent = t('ds.close')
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
  const url = new URL(apiUrl(path), location.href)
  for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, String(value))
  const res = await fetch(url.href, {
    headers: { authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() },
    cache: 'no-store',
    signal: AbortSignal.timeout(45000),
  })
  if (res.status === 401) toast(t('ds.toastAuth'), 'err')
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
      layout: 'desktop',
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
  const group = page.querySelector('[data-workflow-settings-slot="input"]')
    || page.querySelector('[data-workflow-settings-slot]')
    || page
  const row = document.createElement('div')
  row.className = 'ds-setting-row'
  row.innerHTML = `<div><div class="ds-setting-name"></div><div class="ds-setting-desc"></div></div><label class="switch"><input type="checkbox" id="opt-turn-diff"><span class="slider"></span></label>`
  row.querySelector('.ds-setting-name').textContent = t('ds.turnDiffTitle')
  row.querySelector('.ds-setting-desc').textContent = t('ds.turnDiffDesc')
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
  const row = $('opt-turn-diff')?.closest('.ds-setting-row')
  if (!row) return
  const name = row.querySelector('.ds-setting-name')
  const desc = row.querySelector('.ds-setting-desc')
  if (name) name.textContent = t('ds.turnDiffTitle')
  if (desc) desc.textContent = t('ds.turnDiffDesc')
}

/* ---------------- 文件传输 ---------------- */
function fsApiUrl(sub, params = {}) {
  const u = new URL(apiUrl('/fs' + sub), location.href)
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') u.searchParams.set(k, v)
  }
  return u.href
}
function fsHeaders() {
  return { authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() }
}

/** Local image paths inside Markdown: resolve relative to the open session workspace. */
async function chatImageAttachment(attachment, sessionId) {
  const connection = captureConnection()
  if (!sessionId || sessionId !== state.current || !connection.valid()) throw new Error('stale image')
  const ref = typeof attachment === 'string' ? { attachmentId: attachment } : attachment
  if (!ref || !/^(?:sha256:)?[a-f0-9]{64}$/.test(String(ref.attachmentId || ''))) throw new Error('invalid image attachment')
  // DSH modern RPC validates the whole attachment reference, not only its id.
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
function fsParent(p) {
  const meta = fsPathMeta(p)
  if (!meta.value) return null
  if (meta.root && fsPathEqual(meta.value, meta.root)) return meta.root
  const idx = meta.value.lastIndexOf(meta.separator)
  if (idx < 0) return meta.root || null
  const parent = meta.value.slice(0, idx)
  return meta.root && parent.length < meta.root.length ? meta.root : (parent || meta.root)
}
function fsJoin(dir, name) {
  const meta = fsPathMeta(dir)
  if (!meta.value) return String(name || '')
  return meta.value.endsWith(meta.separator) ? meta.value + name : meta.value + meta.separator + name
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
function fsPathEqual(left, right) { return fsPathKey(left) === fsPathKey(right) }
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
/** 主机身份变化时旧路径/列表立即失效；只清状态不清 DOM 会让旧行继续可点。 */
function clearFsServerViewDesktop() {
  filesRequest++
  state.fs.listController?.abort()
  state.fs.listController = null
  state.fs.path = null
  state.fs.initial = null
  state.fs.loaded = false
  state.fs.loading = false
  state.fs.roots = []
  state.fs.rootIndex = 0
  const path = $('fs-path')
  if (path) path.textContent = ''
  const list = $('fs-list')
  if (list) list.innerHTML = ''
  const select = $('fs-root')
  if (select) select.classList.add('hidden')
}

function resetFsForServerDesktop() {
  clearFsServerViewDesktop()
}
async function openWorkspaceModal() {
  const connection = captureConnection()
  if (!state.token) { toast(t('ds.toastAuth'), 'err'); showView('view-settings'); return }
  if (!state.fs.path) await loadFs(null, true)
  if (!connection.valid()) return
  $('workspace-parent-path').textContent = state.fs.path || '~'
  $('workspace-name').value = ''
  $('modal-workspace').classList.remove('hidden')
  void loadSessionPresets('workspace')
  setTimeout(() => $('workspace-name').focus(), 50)
}
function closeWorkspaceModal() { $('modal-workspace').classList.add('hidden') }
async function createWorkspace() {
  if (createWorkspace.busy) return
  const preset = window.DshSessionPresets.selection($('workspace-agent-preset'))
  if (!preset.valid) return toast(window.DshSessionPresets.staleMessage(), 'err')
  const name = $('workspace-name').value.trim()
  if (!name) { toast(t('ds.workspaceNameRequired'), 'err'); $('workspace-name').focus(); return }
  const connection = captureConnection()
  createWorkspace.busy = true
  const parent = state.fs.path || ''
  const button = $('workspace-create')
  button.disabled = true
  try {
    const res = await fetch(fsApiUrl('/mkdir', { path: parent, name }), { method: 'POST', headers: fsHeaders() })
    if (res.status === 401) { toast(t('ds.toastAuth'), 'err'); return }
    const data = await res.json().catch(() => ({}))
    if (!connection.valid()) return
    if (!res.ok) {
      const msg = data.error === 'exists' ? t('ds.workspaceExists') : data.error === 'bad-name' ? t('ds.workspaceInvalidName') : data.error || ('HTTP ' + res.status)
      throw new Error(msg)
    }
    closeWorkspaceModal()
    await loadFs(parent || null, true)
    if (!connection.valid()) return
    let workspace = null
    try {
      const created = await rpc('workspace.create', { path: data.path })
      if (!connection.valid()) return
      workspace = created?.workspace || null
    } catch {}
    if (!connection.valid()) return
    if (workspace?.workspaceId) {
      state.workspaces = [...state.workspaces.filter(item => item.workspaceId !== workspace.workspaceId), workspace]
    }
    const sessionPayload = workspace?.workspaceId ? { workspaceId: workspace.workspaceId } : { cwd: data.path }
    const v = await safeRpc('session.create', { ...sessionPayload, ...preset.payload }, t('ds.toastOpFailed'))
    if (!connection.valid()) return
    await refreshSessions()
    if (!connection.valid()) return
    if (v?.sessionId) {
      if (workspace?.workspaceId) LS.set('lastNewSessionWorkspaceV1', workspace.workspaceId)
      toast(t('ds.workspaceCreated'), 'ok')
      openSession(v.sessionId)
    } else {
      toast(t('ds.workspaceCreatedNoSession'), 'ok')
    }
  } catch (e) {
    if (!connection.valid()) return
    toast(`${t('ds.workspaceCreateFailed')}：${e.message || t('ds.feedbackNetworkError')}`, 'err')
  } finally {
    createWorkspace.busy = false
    button.disabled = false
  }
}
async function loadFs(dir, silent) {
  const connection = captureConnection(), request = ++filesRequest
  const valid = () => connection.valid() && request === filesRequest
  state.fs.listController?.abort()
  if (!state.token) {
    $('fs-path').textContent = t('ds.toastAuth')
    $('fs-list').innerHTML = `<div class="ds-empty">${t('ds.toastAuth')}</div>`
    return
  }
  const controller = new AbortController()
  state.fs.listController = controller
  state.fs.loading = true
  const target = dir ?? state.fs.path ?? ''
  if (!silent) {
    $('fs-list').innerHTML = `<div class="ds-empty">${t('ds.loading')}</div>`
    $('fs-path').textContent = target ? '…' + target.slice(-40) : t('ds.loading')
  }
  try {
    const res = await fetch(fsApiUrl('/list', target ? { path: target } : {}), { headers: fsHeaders(), signal: controller.signal })
    if (!valid()) return
    if (res.status === 401) { toast(t('ds.toastAuth'), 'err'); return }
    const data = await res.json().catch(() => ({}))
    if (!valid()) return
    if (!res.ok || !Array.isArray(data.entries)) throw new Error(data.error || ('HTTP ' + res.status))
    state.fs.path = data.path
    if (!state.fs.initial) state.fs.initial = data.path
    if (Array.isArray(data.roots) && data.roots.length) state.fs.roots = data.roots.map(value => String(value || '')).filter(Boolean)
    if (!state.fs.roots.length) state.fs.roots = [data.path]
    const rootIndex = state.fs.roots.findIndex(root => fsPathInside(data.path, root))
    if (rootIndex >= 0) state.fs.rootIndex = rootIndex
    state.fs.loaded = true
    renderFsRootsDesktop()
    $('fs-path').textContent = data.path
    $('fs-list').innerHTML = (data.entries || []).map(e => `
      <div class="ds-fs-row" data-fs-path="${esc(e.path || fsJoin(data.path, e.name))}" data-fs-dir="${e.type === 'dir' ? '1' : '0'}">
        <span class="ds-fs-type">${desktopFsIconSvg(e.type === 'dir')}</span>
        <span class="ds-fs-name">${esc(e.name)}</span>
        <span class="ds-fs-size">${e.type === 'dir' ? '' : fmtSize(e.size)}</span>
      </div>`).join('') || `<div class="ds-empty">${t('ds.fsEmpty')}</div>`
    $('fs-list').querySelectorAll('[data-fs-path]').forEach(row => row.addEventListener('click', () => {
      if (!state.fs.path) return
      if (row.dataset.fsDir === '1') loadFs(row.dataset.fsPath)
      else window.open(fsApiUrl('/file', { path: row.dataset.fsPath, token: state.token }), '_blank')
    }))
  } catch (e) {
    if (!valid()) return
    $('fs-path').textContent = target || '~'
    $('fs-list').innerHTML = `<div class="ds-empty">${esc(e.message || t('ds.toastConnFailed'))}</div>`
  } finally {
    if (request === filesRequest) { state.fs.loading = false; state.fs.listController = null }
  }
}

/** 身份切换后若仍停在文件页，用已就绪的新连接加载一次；隐藏页面交给 showView 懒加载。 */
function scheduleFsReloadForServerDesktop() {
  const generation = connectionGeneration
  queueMicrotask(() => {
    if (generation !== connectionGeneration || state.fs.loaded || state.fs.loading || state.view !== 'view-files') return
    loadFs(null, true)
  })
}

function renderFsRootsDesktop() {
  const select = $('fs-root')
  if (!select) return
  select.classList.toggle('hidden', state.fs.roots.length <= 1)
  select.innerHTML = state.fs.roots.map((root, index) => `<option value="${index}"${index === state.fs.rootIndex ? ' selected' : ''}>${esc(root)}</option>`).join('')
}

function desktopFsIconSvg(isDir) {
  return isDir
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6.5h6l2 2H20a1 1 0 0 1 1 1v8.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7.5a1 1 0 0 1 .5-1Z"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5h8l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14 3.5v4h4M8 13h8M8 16h6"/></svg>'
}
function fsUp() {
  if (!state.fs.path || !state.fs.initial) return
  const parent = fsParent(state.fs.path)
  if (fsPathEqual(state.fs.path, state.fs.initial) || !fsPathInside(parent, state.fs.initial)) return
  loadFs(parent)
}

/* ---------------- 工作台绑定 / 项目会话 ---------------- */
function wbPathKey(p) {
  let value = String(p || '').replace(/\\/g, '/').replace(/\/+/g, '/')
  if (value.length > 1) value = value.replace(/\/+$/, '')
  const windows = /^[A-Za-z]:\//.test(value) || /Windows/i.test(navigator.platform || navigator.userAgent || '')
  return windows ? value.toLowerCase() : value
}
function wbBaseName(p) {
  const value = String(p || '').replace(/[\\/]+$/, '')
  return value.split(/[\\/]/).pop() || value
}
function workspaceItems() {
  return (state.workspaces || []).filter(w => w && typeof w.workspaceId === 'string' && w.workspaceId && typeof w.path === 'string' && w.path)
}
function workspaceById(workspaceId) {
  return workspaceItems().find(w => w.workspaceId === workspaceId) || null
}
function workspaceName(workspace) {
  return String(workspace?.title || wbBaseName(workspace?.path) || workspace?.path || '').trim()
}
function workspaceOptionLabel(workspace) {
  const name = workspaceName(workspace)
  return workspace.path && workspace.path !== name ? `${name} — ${workspace.path}` : name
}
function workspaceOptionsHtml(selected = '') {
  return workspaceItems().map(workspace => `<option value="${esc(workspace.workspaceId)}"${workspace.workspaceId === selected ? ' selected' : ''}>${esc(workspaceOptionLabel(workspace))}</option>`).join('')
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
function wbFsParent(p) {
  if (!p) return null
  const raw = String(p)
  const separator = raw.includes('\\') ? '\\' : '/'
  const index = raw.lastIndexOf(separator)
  if (index <= 0 || /^[A-Za-z]:$/.test(raw.slice(0, index))) return null
  return raw.slice(0, index)
}
async function wbGateway(method, pathname, body) {
  const options = { method, headers: { authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() } }
  if (body !== undefined) {
    options.headers['content-type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  const res = await fetch(apiUrl(pathname), options)
  if (res.status === 401) throw new Error('AUTH')
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status))
  return data
}
const WORKBENCH_ORDER_CACHE_KEY = 'workbenchOrderV1'
function workbenchOrderScope() { return String(state.server || location.origin || 'default') }
function workbenchOrderStore() {
  let value = null
  try { value = JSON.parse(LS.get(WORKBENCH_ORDER_CACHE_KEY, '{}')) } catch {}
  if (!value || typeof value !== 'object') value = {}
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
function orderedWorkspaceSessions(workspaceId, items) {
  const { value } = workbenchOrderScopeValue()
  const pinned = new Set(state.pinnedIds || [])
  const ordered = orderedItems(items, value.sessionIds?.[String(workspaceId)], item => item.sessionId)
  return ordered.sort((a, b) => Number(pinned.has(b.sessionId)) - Number(pinned.has(a.sessionId)))
}
function saveWorkbenchOrder(mutator) {
  const { store, value } = workbenchOrderScopeValue()
  mutator(value)
  LS.set(WORKBENCH_ORDER_CACHE_KEY, JSON.stringify(store))
}
function commitWorkspaceOrder(order) {
  saveWorkbenchOrder(value => { value.workspaceIds = order.map(String) })
  renderWorkbench()
  toast(t('ds.wbOrderSaved'), 'ok')
}
function commitWorkspaceSessionOrder(workspaceId, order) {
  if (!workspaceId) return
  saveWorkbenchOrder(value => {
    value.sessionIds ||= {}
    value.sessionIds[String(workspaceId)] = order.map(String)
  })
  renderWorkbench()
  toast(t('ds.wbOrderSaved'), 'ok')
}
async function refreshWorkbench({ silent = false, discover = false } = {}) {
  clearTimeout(wbRefreshTimer)
  wbRefreshTimer = null
  const connection = captureConnection(), request = ++workbenchRequest
  const valid = () => connection.valid() && request === workbenchRequest
  const sharedRead = (name, read) => window.DshNetwork?.shareRead ? window.DshNetwork.shareRead(JSON.stringify([connection.server, connection.token, connection.generation, name]), read) : read()
  if (!state.token) { renderWorkbench(); return }
  const workspaceRead = sharedRead('workspace.list', () => connection.valid() ? safeRpc('workspace.list', {}, '') : null)
  let wb = null
  try {
    wb = await sharedRead('workbench', () => connection.valid() ? wbGateway('GET', '/workbench') : null)
    if (!valid()) return
    state.wb.apiMissing = false
  } catch (e) {
    if (!valid()) return
    if (e.message === 'AUTH') { toast(t('ds.toastAuth'), 'err'); return }
    if (!silent) toast(t('wb.loadFailed', { msg: e.message }), 'err')
    if (!state.wb.bound && /404/.test(e.message)) state.wb.apiMissing = true
  }
  const wl = await workspaceRead
  if (!valid()) return
  if(wl){
    state.archivedIds = Array.isArray(wl.archivedSessionIds) ? wl.archivedSessionIds : []
    state.pinnedIds = Array.isArray(wl.pinnedSessionIds) ? wl.pinnedSessionIds : []
    state.workspaces = Array.isArray(wl.items) ? wl.items.slice() : []
  }
  if (!wb) { renderWorkbench(); renderSessions(); return }
  if (!wb.bound) {
    state.wb = { bound: false, path: '', title: '', expanded: false, projects: null, open: null, apiMissing: false }
    renderWorkbench()
    renderSessions()
    return
  }
  state.wb.bound = true
  state.wb.path = wb.path || ''
  state.wb.title = wb.title || ''
  if (!wl) { renderWorkbench(); renderSessions(); return }
  const items = Array.isArray(wl.items) ? wl.items.slice() : []
  if (discover) try {
    const listRes = await fetch(fsApiUrl('/list', { path: state.wb.path }), { headers: fsHeaders() })
    if (!valid()) return
    if (listRes.ok) {
      const listData = await listRes.json().catch(() => ({}))
      if (!valid()) return
      if (Array.isArray(listData.entries)) {
        const diskDirs = new Set(listData.entries.filter(e => e.type === 'dir').map(e => wbPathKey(wbJoin(state.wb.path, e.name))))
        for (let i = items.length - 1; i >= 0; i--) {
          if (!diskDirs.has(wbPathKey(items[i].path))) items.splice(i, 1)
        }
        const have = new Set(items.map(w => wbPathKey(w.path)))
        for (const entry of listData.entries) {
          if (entry.type !== 'dir') continue
          const projectPath = wbJoin(state.wb.path, entry.name)
          if (have.has(wbPathKey(projectPath))) continue
          try {
            const created = await rpc('workspace.create', { path: projectPath })
            if (!valid()) return
            if (created?.workspace) {
              items.push(created.workspace)
              state.workspaces.push(created.workspace)
              have.add(wbPathKey(projectPath))
            }
          } catch {}
          if (!valid()) return
        }
      }
    }
  } catch {}
  if (!valid()) return
  state.wb.projects = orderedWorkspaceItems(items
    .filter(w => wbStrictInside(w.path, state.wb.path))
    .sort((a, b) => String(a.title || wbBaseName(a.path)).localeCompare(String(b.title || wbBaseName(b.path)), 'zh-CN', { numeric: true })))
  renderWorkbench()
  renderSessions()
}
function renderWorkbench() {
  const box = $('workbench-box')
  if (!box) return
  const unbound = $('wb-unbound')
  const bound = $('wb-bound')
  const hint = $('wb-api-hint')
  if (!state.wb.bound) {
    unbound.classList.remove('hidden')
    bound.classList.add('hidden')
    hint?.classList.toggle('hidden', !state.wb.apiMissing)
    return
  }
  unbound.classList.add('hidden')
  bound.classList.remove('hidden')
  $('wb-head-text').textContent = t('wb.bound', { title: state.wb.title || wbBaseName(state.wb.path) })
  $('wb-head').setAttribute('aria-expanded', state.wb.expanded ? 'true' : 'false')
  $('wb-caret').textContent = state.wb.expanded ? '▾' : '▸'
  const panel = $('wb-panel')
  panel.classList.toggle('hidden', !state.wb.expanded)
  if (!state.wb.expanded) return
  const projects = orderedWorkspaceItems(state.wb.projects || [])
  const archivedSet = new Set(state.archivedIds || [])
  let html = `<div class="ds-wb-panel-title">${esc(t('wb.projects'))}</div>`
  html += projects.length ? projects.map(w => {
    const id = String(w.workspaceId || '')
    const sessions = orderedWorkspaceSessions(id, (w.sessionIds || []).map(sid => state.byId.get(sid)).filter(isVisibleSession).filter(s => !archivedSet.has(s.sessionId)).sort((a, b) => sessionSortTime(b) - sessionSortTime(a)))
    const open = state.wb.open === id
    return `<div class="ds-wb-project ${open ? 'open' : ''}" data-wb-project="${esc(id)}" data-motion-key="${esc(id)}">
      <button type="button" class="ds-wb-project-head" data-wb-head="${esc(id)}">
        <span class="ds-wb-drag-handle" data-reorder-handle aria-hidden="true">⠿</span>
        <span class="ds-wb-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>
        <span class="ds-wb-project-title" title="${esc(w.path)}">${esc(w.title || wbBaseName(w.path) || short(id))}</span>
        <span class="ds-wb-project-count">${sessions.length}</span>
      </button>
      <div class="ds-wb-project-body ${open ? '' : 'hidden'}">
        <button type="button" class="ds-mini-btn ds-wb-new-session" data-wb-new="${esc(id)}">+ ${esc(t('wb.newSession'))}</button>
        ${sessions.length ? sessions.map(s => `<button type="button" class="ds-wb-session ${state.current === s.sessionId ? 'current' : ''}" data-wb-session="${esc(s.sessionId)}" data-motion-key="${esc(s.sessionId)}"><span class="ds-wb-session-drag-handle" data-reorder-handle aria-hidden="true">⠿</span><span class="ds-wb-session-dot ${s.running ? 'running' : ''}"></span><span class="ds-wb-session-title">${esc(sessionLabelOf(s))}</span></button>`).join('') : `<div class="ds-wb-session-empty">${esc(t('wb.noSessions'))}</div>`}
      </div>
    </div>`
  }).join('') : `<div class="ds-wb-empty">${esc(t('wb.noProjects'))}</div>`
  html += `<button type="button" class="ds-mini-btn ds-wb-unbind-panel" data-wb-unbind-panel>${esc(t('wb.unbind'))}</button>`
  if (window.DshMotion?.relayout) {
    window.DshMotion.relayout(panel, '.ds-wb-project', () => { panel.innerHTML = html })
  } else panel.innerHTML = html
  window.DshMotion?.list(panel, '.ds-wb-session')
  window.DshMotion?.bindLongPressReorder(panel, '.ds-wb-project', {
    handleSelector: '.ds-wb-project-head',
    excludeSelector: '[data-wb-new]',
    onCommit: ({ order }) => commitWorkspaceOrder(order)
  })
  window.DshMotion?.bindLongPressReorder(panel, '.ds-wb-session', {
    groupSelector: '.ds-wb-project',
    handleSelector: '.ds-wb-session',
    onCommit: ({ item, order }) => commitWorkspaceSessionOrder(item.closest('[data-wb-project]')?.dataset.wbProject, order)
  })
  panel.querySelectorAll('[data-wb-head]').forEach(button => button.addEventListener('click', () => {
    state.wb.open = state.wb.open === button.dataset.wbHead ? null : button.dataset.wbHead
    renderWorkbench()
  }))
  panel.querySelectorAll('[data-wb-new]').forEach(button => button.addEventListener('click', async () => {
    void openNewSessionModal(button.dataset.wbNew)
  }))
  panel.querySelectorAll('[data-wb-session]').forEach(button => button.addEventListener('click', () => openSession(button.dataset.wbSession)))
  panel.querySelectorAll('[data-wb-unbind-panel]').forEach(button => button.addEventListener('click', unbindWorkbench))
}
function renderNewSessionWorkspace(preferredId = '') {
  const items = workspaceItems()
  const select = $('new-session-workspace')
  if (!select) return
  const current = workspaceById(preferredId || select.value)?.workspaceId || items[0]?.workspaceId || ''
  select.innerHTML = workspaceOptionsHtml(current)
  select.disabled = !items.length
  const workspace = workspaceById(select.value)
  $('new-session-workspace-name').textContent = workspace ? workspaceName(workspace) : ''
  $('new-session-workspace-path').textContent = workspace?.path || ''
  $('new-session-empty').classList.toggle('hidden', !!items.length)
  $('new-session-create').disabled = !workspace
}
function loadSessionPresets(prefix) {
  return window.DshSessionPresets.open({select:$(prefix+'-agent-preset'),hint:$(prefix+'-agent-preset-hint'),rpc,connection:captureConnection()})
}
async function openNewSessionModal(preferredWorkspace = '') {
  if (!state.token) return showView('view-settings')
  if (!workspaceItems().length) await refreshWorkbench({ silent: true })
  renderNewSessionWorkspace(typeof preferredWorkspace === 'string' && preferredWorkspace || LS.get('lastNewSessionWorkspaceV1', ''))
  void loadSessionPresets('new-session')
  $('modal-new-session').classList.remove('hidden')
  setTimeout(() => $('new-session-workspace')?.focus(), 50)
}
function closeNewSessionModal() { $('modal-new-session').classList.add('hidden') }
async function createSessionInWorkspace() {
  if (createSessionInWorkspace.busy) return
  const connection = captureConnection()
  const workspaceId = $('new-session-workspace').value
  if (!workspaceById(workspaceId)) return toast(t('ds.newSessionChooseWorkspace'), 'err')
  const preset = window.DshSessionPresets.selection($('new-session-agent-preset'))
  if (!preset.valid) return toast(window.DshSessionPresets.staleMessage(), 'err')
  createSessionInWorkspace.busy = true
  const button = $('new-session-create')
  button.disabled = true
  try {
    const value = await safeRpc('session.create', { workspaceId, ...preset.payload }, '')
    if (!connection.valid() || !value?.sessionId) return
    LS.set('lastNewSessionWorkspaceV1', workspaceId)
    closeNewSessionModal()
    const workspace = workspaceById(workspaceId)
    const session = { sessionId: value.sessionId, cwd: workspace?.path || '', running: false, projections: { values: {} } }
    state.byId.set(session.sessionId, session)
    state.sessions.unshift(session)
    void openSession(session.sessionId)
    void refreshSessions()
  } finally {
    createSessionInWorkspace.busy = false
    button.disabled = false
  }
}
const wbFs = { path: null, initial: null }
function openWorkbenchModal() {
  $('modal-workbench').classList.remove('hidden')
  wbFs.path = null
  wbFs.initial = null
  wbFsLoad(null)
  setTimeout(() => $('wb-path-input').focus(), 50)
}
function closeWorkbenchModal() { wbFs.request = (wbFs.request || 0) + 1; $('modal-workbench').classList.add('hidden') }
async function wbFsLoad(dir) {
  const connection = captureConnection(), request = wbFs.request = (wbFs.request || 0) + 1
  const valid = () => connection.valid() && request === wbFs.request
  const box = $('wb-fs-list')
  const target = dir ?? wbFs.path ?? ''
  box.innerHTML = `<div class="ds-empty">${esc(t('ds.loading'))}</div>`
  $('wb-fs-path').textContent = target ? '…' + target.slice(-40) : '~'
  try {
    const res = await fetch(fsApiUrl('/list', target ? { path: target } : {}), { headers: fsHeaders() })
    const data = await res.json().catch(() => ({}))
    if (!valid()) return
    if (!res.ok || !Array.isArray(data.entries)) throw new Error(data.error || ('HTTP ' + res.status))
    wbFs.path = data.path
    if (!wbFs.initial) wbFs.initial = data.path
    $('wb-fs-path').textContent = data.path
    const dirs = (data.entries || []).filter(e => e.type === 'dir')
    box.innerHTML = dirs.length ? dirs.map(e => {
      const p = wbJoin(data.path, e.name)
      return `<div class="ds-wb-fs-row" data-wb-dir="${esc(p)}"><span class="ds-fs-type">${desktopFsIconSvg(true)}</span><span class="ds-wb-fs-name">${esc(e.name)}</span><button type="button" class="ds-btn ds-wb-select" data-wb-select="${esc(p)}">${esc(t('wb.selectDir'))}</button></div>`
    }).join('') : `<div class="ds-empty">${esc(t('wb.empty'))}</div>`
    box.querySelectorAll('[data-wb-dir]').forEach(row => row.addEventListener('click', e => { if (!e.target.closest('[data-wb-select]')) wbFsLoad(row.dataset.wbDir) }))
    box.querySelectorAll('[data-wb-select]').forEach(button => button.addEventListener('click', () => bindWorkbench(button.dataset.wbSelect)))
  } catch (e) {
    if (!valid()) return
    $('wb-fs-path').textContent = target || '~'
    box.innerHTML = `<div class="ds-empty">${esc(e.message || t('ds.toastConnFailed'))}</div>`
  }
}
function wbFsUp() {
  if (wbFs.path && wbFs.initial && wbFs.path !== wbFs.initial) {
    const parent = wbFsParent(wbFs.path)
    if (parent) wbFsLoad(parent)
  }
}
async function bindWorkbench(rawPath) {
  const connection = captureConnection()
  const value = String(rawPath || '').trim()
  if (!value) return toast(t('wb.pathEmpty'), 'err')
  try {
    const wb = await wbGateway('POST', '/workbench/bind', { path: value })
    if (!connection.valid()) return
    state.wb = { bound: true, path: wb.path || value, title: wb.title || '', expanded: true, projects: null, open: null, apiMissing: false }
    const paths = [state.wb.path]
    try {
      const res = await fetch(fsApiUrl('/list', { path: state.wb.path }), { headers: fsHeaders() })
      const data = await res.json().catch(() => ({}))
      if (!connection.valid()) return
      for (const e of data.entries || []) if (e.type === 'dir') paths.push(wbJoin(state.wb.path, e.name))
    } catch {}
    for (const projectPath of paths) {
      if (!connection.valid()) return
      try { await rpc('workspace.create', { path: projectPath }) } catch {}
    }
    if (!connection.valid()) return
    closeWorkbenchModal()
    await refreshWorkbench({ silent: true })
    if (!connection.valid()) return
    await refreshSessions()
    if (!connection.valid()) return
    toast(t('wb.boundOk', { path: state.wb.path }), 'ok')
  } catch (e) {
    if (!connection.valid()) return
    if (e.message === 'AUTH') return toast(t('ds.toastAuth'), 'err')
    toast(t('wb.bindFailed', { msg: e.message }), 'err')
  }
}
async function unbindWorkbench() {
  if (!confirm(t('wb.unbindConfirm'))) return
  const connection = captureConnection()
  try {
    await wbGateway('POST', '/workbench/unbind')
    if (!connection.valid()) return
    state.wb = { bound: false, path: '', title: '', expanded: false, projects: null, open: null, apiMissing: false }
    renderWorkbench()
    renderSessions()
    toast(t('wb.unboundOk'), 'ok')
  } catch (e) {
    if (!connection.valid()) return
    if (e.message === 'AUTH') return toast(t('ds.toastAuth'), 'err')
    toast(t('wb.unbindFailed', { msg: e.message }), 'err')
  }
}
let wbRefreshTimer = null
function scheduleWorkbenchRefresh() {
  clearTimeout(wbRefreshTimer)
  wbRefreshTimer = setTimeout(() => refreshWorkbench({ silent: true }), 400)
}

/* ---------------- 统计 ---------------- */
function bucketTokens(b) { return (b.input || 0) + (b.cacheRead || 0) + (b.cacheWrite || 0) + (b.output || 0) }
let statsDrawerOpened = false
function toggleStatsDrawer() {
  const drawer = $('stats-drawer')
  if (!drawer) return
  const willOpen = drawer.classList.contains('hidden')
  drawer.classList.toggle('hidden')
  drawer.setAttribute('aria-hidden', willOpen ? 'false' : 'true')
  if (willOpen && !statsDrawerOpened) { statsDrawerOpened = true; loadStats() }
}
async function loadStats() {
  if (!state.token) {
    $('stats-cards').innerHTML = `<div class="ds-empty">${t('ds.statsGatewayDown')}</div>`
    $('stats-token-chart').innerHTML = ''
    $('stats-token-legend').innerHTML = ''
    return
  }
  try {
    const res = await fetch(apiUrl('/stats/summary?days=7'), { headers: { authorization: 'Bearer ' + state.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() } })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const json = await res.json()
    renderStats(json.days || [])
  } catch {
    $('stats-cards').innerHTML = `<div class="ds-empty">${t('ds.statsGatewayDown')}</div>`
    $('stats-token-chart').innerHTML = ''
    $('stats-token-legend').innerHTML = ''
  }
}
function renderStats(days) {
  if (!days.length) {
    $('stats-cards').innerHTML = `<div class="ds-empty">${t('ds.statsEmpty')}</div>`
    $('stats-token-chart').innerHTML = ''
    $('stats-token-legend').innerHTML = ''
    return
  }
  const today = days[days.length - 1]
  const totalTokens = bucketTokens(today.total)
  const peakCost = today.peak.cost || 0
  const offCost = today.off.cost || 0
  const totalCost = peakCost + offCost
  const peakShare = totalCost > 0 ? Math.round(peakCost / totalCost * 100) : 0
  $('stats-cards').innerHTML = `
    <div class="ds-stat-card"><div class="v">${fmtTokens(totalTokens)}</div><div class="k">${t('ds.statsTodayTokens')}
      <div class="ds-bucket-grid">
        <div class="b"><span class="n">${t('ds.statsInput')}</span><span class="t">${fmtTokens(today.total.input)}</span></div>
        <div class="b"><span class="n">${t('ds.statsCacheRead')}</span><span class="t">${fmtTokens(today.total.cacheRead)}</span></div>
        <div class="b"><span class="n">${t('ds.statsCacheWrite')}</span><span class="t">${fmtTokens(today.total.cacheWrite)}</span></div>
        <div class="b"><span class="n">${t('ds.statsOutput')}</span><span class="t">${fmtTokens(today.total.output)}</span></div>
      </div></div></div>
    <div class="ds-stat-card"><div class="v">${fmtCost(totalCost)}</div><div class="k">${t('ds.statsTodayCost')}<br>${t('ds.statsPeak')} ${fmtCost(peakCost)} / ${t('ds.statsOff')} ${fmtCost(offCost)}</div></div>
    <div class="ds-stat-card"><div class="v">${peakShare}%</div><div class="k">${t('ds.statsPeakShare')}<br>${t('ds.statsDays', { n: days.length })}</div></div>`
  $('stats-legend').innerHTML = `<span class="sw peak"></span>${t('ds.statsPeak')} <span class="sw off"></span>${t('ds.statsOff')}`
  $('stats-token-legend').innerHTML = `<span class="sw token"></span>${t('ds.statsTokenTotal')}`
  $('stats-note').textContent = t('ds.statsNote')
  const maxCost = Math.max(...days.map(d => (d.total.cost || 0)), 0.0001)
  $('stats-chart').innerHTML = days.map(d => {
    const cost = d.total.cost || 0
    const peakH = cost > 0 ? Math.round((d.peak.cost || 0) / cost * 100) : 0
    const offH = cost > 0 ? Math.max(0, 100 - peakH) : 0
    const totalH = cost > 0 ? Math.max(3, Math.round(cost / maxCost * 100)) : 0
    const tip = `${d.date}\n${t('ds.statsPeak')} ${fmtCost(d.peak.cost)}\n${t('ds.statsOff')} ${fmtCost(d.off.cost)}`
    return `<div class="ds-stats-bar" data-tip="${esc(tip)}">
      <div class="bars" style="height:${totalH}%"><div class="seg peak" style="height:${peakH}%"></div><div class="seg off" style="height:${offH}%"></div></div>
      <div class="val">${cost > 0 ? fmtCost(cost) : ''}</div>
      <div class="lbl">${d.date.slice(5)}</div>
    </div>`
  }).join('')
  const maxTokens = Math.max(...days.map(d => bucketTokens(d.total)), 1)
  $('stats-token-chart').innerHTML = days.map(d => {
    const tokens = bucketTokens(d.total)
    const totalH = tokens > 0 ? Math.max(3, Math.round(tokens / maxTokens * 100)) : 0
    const tip = `${d.date}\n${t('ds.statsTokenTotal')} ${fmtTokens(tokens)}\n${t('ds.statsInput')} ${fmtTokens(d.total.input)} · ${t('ds.statsOutput')} ${fmtTokens(d.total.output)}`
    return `<div class="ds-stats-bar" data-tip="${esc(tip)}">
      <div class="bars token" style="height:${totalH}%"></div>
      <div class="val">${tokens > 0 ? fmtTokens(tokens) : ''}</div>
      <div class="lbl">${d.date.slice(5)}</div>
    </div>`
  }).join('')
}

/* ---------------- 视图与连接状态 ---------------- */
let overviewDetector = null
let overviewPulse = null
function setOverviewText(id,value){const node=$(id);if(overviewPulse)overviewPulse.text(node,value);else if(node)node.textContent=value}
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
    active:()=>document.visibilityState==='visible'&&!$('view-overview').classList.contains('hidden'),
    configured:()=>!!state.token&&(!!state.server||/^https?:$/.test(location.protocol)),online:()=>navigator.onLine,
    snapshot:overviewChecks,repair:repairMissingStreams,probe:probeOverviewLinks,changed:renderOverviewDesktop
  })
  overviewDetector.start(force)
}
window.addEventListener('online',()=>startOverviewDetection(true))
window.addEventListener('offline',()=>startOverviewDetection(true))
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')startOverviewDetection(true);else {overviewDetector?.pause();overviewPulse?.pause()}})

function renderOverviewDesktop() {
  window.DshWorkflow?.update()
  const ring = $('ds-overview-pulse-ring')
  if (!ring) return
  const checks = overviewChecks()
  const detection=overviewDetector?.model,checking=detection?.phase==='checking'||(detection?.phase==='degraded'&&detection?.probing===true)
  const online = Object.values(checks).filter(Boolean).length
  $('ds-overview-refresh').disabled=detection?.probing===true
  const status = online === 4 ? 'Nominal' : online > 0 ? 'Degraded' : 'Offline'
  const pulseCard = document.querySelector('.ds-overview-pulse-card')
  if (pulseCard) {
    if(!overviewPulse&&window.DshLinkCheck?.PulseVisual)overviewPulse=new window.DshLinkCheck.PulseVisual({card:pulseCard,active:()=>document.visibilityState==='visible'&&!$('view-overview').classList.contains('hidden')})
    overviewPulse?.setChecking(checking)
    overviewPulse?.setLinks(checks)
    pulseCard.classList.remove('status-nominal', 'status-degraded', 'status-offline')
    pulseCard.classList.toggle('status-checking',checking)
    pulseCard.setAttribute('aria-busy',String(checking))
    pulseCard.classList.add('status-' + status.toLowerCase())
  }
  setOverviewText('ds-overview-health',checking ? t('ds.checking') : online === 4 ? t('ds.live') : online ? `${online}/4` : t('ds.offlineCore'))
  setOverviewText('ds-overview-health-caption',checking ? `${online}/4` : online === 4 ? t('ds.allLinked') : online ? t('ds.confirmedShort') : t('ds.offlineShort'))
  setOverviewText('ds-overview-status',checking ? t('ds.checking') : t(`ds.system${status}`))
  setOverviewText('ds-overview-status-desc',checking ? t('ds.autoChecking',{n:online}) : detection?.phase==='degraded' ? t('ds.autoRetry',{n:online}) : t('ds.components',{n:online}))
  for (const [name, ok] of Object.entries(checks)) {
    const item = document.querySelector(`[data-ds-overview-link="${name}"]`)
    if (!item) continue
    item.classList.toggle('ok', ok)
    item.classList.toggle('off', !ok&&!checking)
    item.classList.toggle('pending',!ok&&checking)
    const value = item.querySelector('b')
    if (value) setOverviewText(value.id || (value.id=`ds-overview-link-${name}`), ok ? t('ds.online') : checking ? t('ds.checkingShort') : t('ds.offlineShort'))
  }

  const pending = [
    ...state.approvals.map(a => ({ kind: 'approval', item: a })),
    ...state.questions.map(q => ({ kind: 'question', item: q }))
  ]
  $('ds-overview-attention-count').textContent = pending.length ? t('ds.pendingCount', { n: pending.length }) : '—'
  $('ds-overview-attention-list').innerHTML = pending.length ? pending.map(({ kind, item }) => {
    const title = sessionLabelOf(state.byId.get(item.sessionId))
    if (kind === 'approval') return `<div class="ds-overview-attention-item" data-ds-overview-approval="${esc(item.approvalId)}">
      ${approvalCard(item, 'desktop')}
    </div>`
    return `<button type="button" class="ds-overview-attention-item question" data-ds-overview-question="${esc(item.rpcId)}">
      <span class="ds-overview-mark">?</span><span class="ds-overview-copy"><span class="ds-overview-item-title">${esc(item.questions?.[0]?.question || t('ds.questionNotify'))}</span><span class="ds-overview-item-desc">${esc(title)}</span></span><span class="ds-overview-arrow">›</span>
    </button>`
  }).join('') : `<div class="ds-overview-empty">${t('ds.nothingPending')}</div>`
  $('ds-overview-attention-list').querySelectorAll('[data-ds-overview-approve]').forEach(btn => btn.addEventListener('click', () => approveApproval(btn.closest('[data-ds-overview-approval]')?.dataset.dsOverviewApproval || '', btn.dataset.dsOverviewApprove === '1')))
  $('ds-overview-attention-list').querySelectorAll('[data-ds-overview-question]').forEach(btn => btn.addEventListener('click', () => openQuestionModal(state.questions.find(q => q.rpcId === btn.dataset.dsOverviewQuestion))))
  renderApprovalRecordsDesktop()

  const topSessions = topLevelSessions()
  const running = topSessions.filter(s => s.running).length
  const sessions = topSessions.sort((a, b) => Number(b.running) - Number(a.running) || (sessionSortTime(b) - sessionSortTime(a))).slice(0, 6)
  const primary = $('ds-overview-primary-action')
  if (primary) {
    let action = 'new'
    let label = t('ds.action.newSession')
    let sessionId = ''
    if (!state.token) {
      action = 'settings'
      label = t('ds.action.connect')
    } else if (online > 0 && online < 4) {
      action = 'refresh'
      label = t('ds.action.refresh')
    } else if (pending.length) {
      action = 'attention'
      label = t('ds.action.attention')
    } else if (sessions.length) {
      action = 'session'
      sessionId = sessions[0].sessionId
      label = t('ds.action.openSession')
    }
    primary.textContent = label
    primary.dataset.dsOverviewAction = action
    primary.dataset.dsOverviewSession = sessionId
  }
  $('ds-overview-dsh-version').textContent = state.hostInfo?.version || '—'
  $('ds-overview-gateway-version').textContent = checks.gateway ? t('ds.online') : t('ds.offlineShort')
  $('ds-overview-active-sessions').textContent = String(running)
  const connectionMode = connectionSnapshot().primary
  $('ds-overview-connection-mode').textContent = window.DshNetwork.connectionLabel(connectionMode, I18N.lang === 'en')
  $('ds-overview-active-count').textContent = running ? t('ds.activeCount', { n: running }) : ''
  $('ds-overview-session-list').innerHTML = sessions.length ? sessions.map(s => `<button type="button" class="ds-overview-session-item ${s.running ? 'running' : ''}" data-ds-overview-session="${esc(s.sessionId)}">
    <span class="ds-overview-mark">${s.running ? '●' : '○'}</span><span class="ds-overview-copy"><span class="ds-overview-item-title">${esc(sessionLabelOf(s))}</span><span class="ds-overview-item-desc">${s.running ? esc(t('ds.running')) + ' · ' : ''}${esc(fmtTime(sessionSortTime(s)))}</span></span><span class="ds-overview-arrow">›</span>
  </button>`).join('') : `<div class="ds-overview-empty">${t('ds.noSessions')}</div>`
  $('ds-overview-session-list').querySelectorAll('[data-ds-overview-session]').forEach(btn => btn.addEventListener('click', () => openSession(btn.dataset.dsOverviewSession)))
}

const narrowSidebarQuery = window.matchMedia('(max-width: 1023px)')
function setMobileSidebar(open) {
  const sidebar = $('ds-sidebar')
  const backdrop = $('ds-sidebar-backdrop')
  const trigger = $('btn-mobile-nav')
  if (!sidebar || !backdrop || !trigger) return
  const visible = !!open && narrowSidebarQuery.matches
  sidebar.classList.toggle('mobile-open', visible)
  backdrop.classList.toggle('hidden', !visible)
  trigger.setAttribute('aria-expanded', String(visible))
  sidebar.inert = narrowSidebarQuery.matches && !visible
  $('ds-app')?.classList.toggle('mobile-nav-open', visible)
}

function openDesktopPlugins(route = 'manage') {
  const connection=captureConnection()
  if(!connection.token){$('desktop-plugin-page').textContent=t('ds.toastAuth');return}
  window.DshExtensions.mount({connection,getWorkspaces: () => state.workspaces || [],
    getPins: () => LS.get('remoteShortcutsV1', '[]'),
    setPins: value => LS.set('remoteShortcutsV1', value), presets: () => readPresets(),
    previewSkin:companion => window.DSHTheme.openPicker({
      themes:THEME_META, current:themeGet(), label:id=>t('ds.theme.'+id),
      lang:I18N.lang, onSelect:themeSet, companion,
    }),
    getWorkspaceId: () => (state.workspaces || []).find(w => (w.sessionIds || []).includes(state.current))?.workspaceId || '',
    openTeamCaptain: async id => { if (!connection.valid()) return; await openSession(id) },
    openTaskSession: async (id, workspaceId) => {
      if (!connection.valid() || state.view !== 'view-plugins') return
      if (!(state.workspaces || []).some(row => row.workspaceId === workspaceId)) throw Error('unavailable')
      await openSession(id)
    },
    openTeamMember: async (id, parentId) => {
      const selected = state.current
      const catalog = await loadSessionSubagents(parentId)
      if (!connection.valid() || state.view !== 'view-plugins' || state.current !== selected) return
      const entry = catalog?.entries?.find(row => row.id === id)
      if (!entry || entry.kind === 'diagnostic') throw Error('unavailable')
      rememberSubagent(entry, parentId)
      await openSession(id)
    },
    back:()=>showView('view-settings'),getSession:()=>state.byId.get(state.current),getTitle:()=>titleOf(state.byId.get(state.current)),openContext:()=>void openInsights('context',true),scrollTop:()=>{$('view-plugins').scrollTop=0},url:path=>connection.server+path,headers:{authorization:'Bearer '+connection.token,'x-dsh-remote-client':'web',...clientIdHeaders()},valid:connection.valid},$('desktop-plugin-page'),route)
}

function markDesktopNavigation(view) {
  // Workflow exposes plugins through More. The standalone layout has its own plugin entry.
  const section = view === 'view-chat' ? 'view-sessions'
    : view === 'view-plugins' && window.DshWorkflow?.isMounted() ? 'view-settings' : view
  document.querySelectorAll('.ds-nav-item').forEach(button => {
    const selected = button.dataset.view === section
    button.classList.toggle('active', selected)
    if (selected) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  })
}

function showView(id, pluginRoute = 'manage') {
  state.composerFiles?.refresh()
  window.DshSlashSuggestions?.close()
  window.DshExtensions?.closeShortcuts()
  if (id !== 'view-chat') window.DshSubagents?.close()
  document.body?.classList.toggle('viewing-subagent', id === 'view-chat' && state.byId.get(state.current)?.origin === 'subagent')
  window.DshWorkflow?.close()
  if (window.DshWorkflow?.isMounted() && id === 'view-overview') id = 'view-sessions'
  if (id !== 'view-chat') conversationView?.pause()
  if (state.view === 'view-chat' && id !== 'view-chat' && state.current) void archiveEmptySessionOnLeave(state.current)
  if (state.view === 'view-schedule' && id !== 'view-schedule') hostSchedule?.leave()
  state.view = id
  window.DshFileInbox?.render()
  window.DshSessionDeck?.refresh()
  document.body?.classList.toggle('workflow-at-start', !!window.DshWorkflow?.isMounted() && id === 'view-sessions')
  for (const v of ['view-overview', 'view-sessions', 'view-chat', 'view-files', 'view-plugins', 'view-settings', 'view-schedule']) $(v).classList.toggle('hidden', v !== id)
  if (id === 'view-schedule') void hostSchedule?.refresh(true)
  if (id === 'view-chat') conversationView?.resume()
  markDesktopNavigation(id)
  if (narrowSidebarQuery.matches) setMobileSidebar(false)
  window.DshMotion?.view($(id))
  const titles = { 'view-overview': 'ds.overview', 'view-sessions': 'ds.sessions', 'view-chat': 'ds.sessions', 'view-files': 'ds.files', 'view-settings': 'ds.settings', 'view-plugins': 'ds.plugins', 'view-schedule': 'hostSchedule.title' }
  if (id === 'view-chat') { const s = state.byId.get(state.current); $('ds-title').textContent = s ? titleOf(s) : t('ds.sessions') }
  else if (id === 'view-plugins' && (pluginRoute === 'pages' || pluginRoute?.page)) $('ds-title').textContent = window.I18N?.lang === 'en' ? 'Custom pages' : '自定义页面'
  else $('ds-title').textContent = t(titles[id])
  if (id === 'view-overview') {startOverviewDetection(true);renderOverviewDesktop()}
  else {overviewDetector?.pause();overviewPulse?.pause()}
  if (id === 'view-files' && !state.fs.loaded) loadFs(null, true)
  if (id === 'view-settings') showSettingsHome()
  if (id === 'view-plugins') openDesktopPlugins(pluginRoute)
  else window.DshExtensions?.close()
  updateSessionActions()
}

function updateSessionActions() {
  const active = state.view === 'view-chat' && !!state.current
  $('btn-subagents')?.classList.toggle('hidden', !active)
  $('btn-rename-session')?.classList.toggle('hidden', !active)
  $('btn-archive-session')?.classList.toggle('hidden', !active || state.archivedIds.includes(state.current))
  $('ds-session-status')?.classList.toggle('hidden', !active || !recoveryLabel())
  if (!active) $('ds-workspace')?.classList.add('hidden')
  if (active) {
    const s = state.byId.get(state.current)
    $('ds-title').textContent = s ? titleOf(s) : t('ds.sessions')
    const workspace = s?.cwd || ''
    $('ds-workspace').textContent = (workspace.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || t('ds.noWorkspace')) + '  ›'
    $('ds-workspace').title = workspace
    $('ds-workspace').classList.remove('hidden')
    $('ds-session-status').textContent = recoveryLabel()
  }
  const running = !!state.byId.get(state.current)?.running || (state.queues[state.current] || []).some(i => i.placement !== 'context')
  $('btn-cancel')?.classList.toggle('hidden', !active || !running)
}

const SETTINGS_GROUPS = ['general', 'servers', 'theme', 'about']
function showSettingsHome() {
  const home = $('settings-home')
  if (!home) return
  home.classList.remove('hidden')
  for (const name of SETTINGS_GROUPS) $('settings-page-' + name)?.classList.add('hidden')
}
function showSettingsPage(name) {
  const home = $('settings-home')
  if (!home || !SETTINGS_GROUPS.includes(name)) return
  home.classList.add('hidden')
  for (const g of SETTINGS_GROUPS) $('settings-page-' + g)?.classList.toggle('hidden', g !== name)
  if (name === 'general') renderPresetSummary()
}
function updateConn() {
  state.composerFiles?.refresh()
  overviewDetector?.observe()
  const el = $('conn-badge')
  el.removeAttribute('data-i18n-title')
  // 双实时通道可能按任意顺序打开，连接刷新必须同时刷新系统总览。
  renderOverviewDesktop()
  const cur = currentServerEntry()
  const group = cur ? cur.group : state.activeGroup
  const label = cur ? (cur.note || cur.url) : (state.server || t('ds.origin'))
  const serverText = t('ds.currentServer', { group, url: label })
  const snapshot = connectionSnapshot()
  const labelText = window.DshNetwork.connectionLabel(snapshot.primary, I18N.lang === 'en')
  el.textContent = labelText
  el.className = 'ds-conn ' + (snapshot.primary === 'online' ? 'on' : 'ing')
  el.title = labelText + ' · ' + serverText
  $('server-badge').textContent = serverText
}

/* ---------------- 初始化 ---------------- */

function bindSessionDialogs() {
  const actions=$('session-actions'), info=$('session-info');
  $('btn-session-more').addEventListener('click',()=>{if(typeof refreshSessionAdminActions === 'function')refreshSessionAdminActions();actions.showModal()});
  actions.addEventListener('click',e=>{if(e.target===actions)actions.close();else if(e.target.closest('button'))actions.close()},true);
  const openInfo=()=>{const s=state.byId.get(state.current);if(!s)return; $('session-info-name').textContent=titleOf(s);$('session-info-path').textContent=s.cwd||t('ds.noWorkspace');$('session-info-id').textContent=s.sessionId;$('btn-copy-session-workspace').disabled=!s.cwd;info.showModal()};
  $('ds-title').addEventListener('click',openInfo);
  $('ds-workspace').addEventListener('click',openInfo);
  $('btn-session-info').addEventListener('click',openInfo);
  info.addEventListener('click',e=>{if(e.target===info||e.target.closest('[data-session-dialog-close]'))info.close()});
  $('btn-copy-session-workspace').addEventListener('click',async()=>{const value=state.byId.get(state.current)?.cwd;if(value&&await copyText(value))toast(t('ds.copied'),'ok')});
}

function bindUi() {
  state.composerFiles = window.DshChatFiles?.bindComposer?.({
    button: $('btn-chat-file'), input: $('composer-file-input'), list: $('composer-files'),
    allowed: () => !!state.current && !!state.token && state.byId.get(state.current)?.origin !== 'subagent' && activeGatewayCapability('chatFileUpload') === true,
    capture: () => {
      const connection = captureConnection(), sessionId = state.current
      const fileLimit = activeGatewayHealth()?.capabilities?.chatFileUploadMaxBytes
      return { ...connection, sessionId, fileLimit, headers: { authorization: 'Bearer ' + connection.token, ...clientIdHeaders() }, valid: () => connection.valid() && state.current === sessionId }
    },
    notice: toast,
  })
  $('conn-badge').addEventListener('click', () => { toast(t('ds.connRefresh')); openStreams(true); void refreshSessions(); startOverviewDetection(true) })
  window.DshExtensions?.bindShortcuts({ trigger: $('btn-plugin-shortcuts'), menu: $('plugin-shortcuts-menu'),
    config: () => optionalPluginConfig(), connected: () => !!state.token, hasSession: () => !!state.current,
    beforeOpen: () => setMobileSidebar(false),
    open: route => {
      if (route === 'context') void openInsights('context', true)
      else if (route === 'files' || route === 'schedule') showView('view-' + route)
      else if (route?.preset) {
        const preset = readPresets().find(p => p.id === route.preset)
        const input = $('composer')
        if (!preset || !state.current || $('view-chat').classList.contains('hidden') || input.disabled || input.readOnly) return
        input.setRangeText(preset.text, input.selectionStart, input.selectionEnd, 'end')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.focus()
      } else showView('view-plugins', route)
    },
    canInsert: () => !!state.current && !$('view-chat').classList.contains('hidden') && !$('composer').disabled && !$('composer').readOnly })
  bindSessionDialogs()
  getConversationView()
  $('btn-history-latest').addEventListener('click',()=>{getConversationView().latest();if(state.history.tailEvicted)void loadHistory(true)})
  $('btn-new-session').addEventListener('click', openNewSessionModal)
  $('btn-quick-session').addEventListener('click', openNewSessionModal)
  $('btn-new-workspace').addEventListener('click', openWorkspaceModal)
  $('session-sort')?.addEventListener('change', (e) => {
    state.sessionSort = e.target.value === 'workspace' ? 'workspace' : 'time'
    LS.set('sessionSort', state.sessionSort)
    renderSessions()
  })
  $('btn-mobile-nav').addEventListener('click', () => setMobileSidebar(!$('ds-sidebar').classList.contains('mobile-open')))
  $('ds-sidebar-backdrop').addEventListener('click', () => setMobileSidebar(false))
  narrowSidebarQuery.addEventListener?.('change', () => setMobileSidebar(false))
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('ds-sidebar').classList.contains('mobile-open')) {
      setMobileSidebar(false)
      $('btn-mobile-nav').focus()
    }
  })
  document.querySelectorAll('.ds-nav-item').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)))
  $('ds-overview-refresh').addEventListener('click',()=>{startOverviewDetection(true);if(state.token)void refreshSessions()})
  $('ds-overview-primary-action').addEventListener('click', () => {
    const button = $('ds-overview-primary-action')
    const action = button.dataset.dsOverviewAction
    if (action === 'session' && button.dataset.dsOverviewSession) return openSession(button.dataset.dsOverviewSession)
    if (action === 'new') return $('btn-new-session').click()
    if (action === 'settings') return showView('view-settings')
    if (action === 'refresh') return $('ds-overview-refresh').click()
    const first = document.querySelector('.ds-overview-attention-item')
    if (first) {
      first.scrollIntoView({ behavior: 'smooth', block: 'center' })
      if (first.matches('button')) first.focus({ preventScroll: true })
    }
  })
  $('session-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-archived-toggle]')) {
      LS.set('dsShowArchivedV1', LS.get('dsShowArchivedV1', '0') === '1' ? '0' : '1')
      renderSessions()
      return
    }
    const item = e.target.closest('[data-id]')
    if (item) openSession(item.dataset.id)
  })
  $('btn-wb-bind').addEventListener('click', openWorkbenchModal)
  $('btn-wb-bind-manual').addEventListener('click', () => bindWorkbench($('wb-path-input').value))
  $('wb-path-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); bindWorkbench($('wb-path-input').value) }
  })
  $('wb-fs-up').addEventListener('click', wbFsUp)
  $('wb-fs-home').addEventListener('click', () => wbFsLoad(wbFs.initial || null))
  $('btn-wb-modal-close').addEventListener('click', closeWorkbenchModal)
  $('modal-workbench').addEventListener('click', e => { if (e.target === $('modal-workbench')) closeWorkbenchModal() })
  $('wb-head').addEventListener('click', () => {
    state.wb.expanded = !state.wb.expanded
    if (state.wb.expanded && !state.wb.projects) refreshWorkbench({ silent: false })
    else renderWorkbench()
  })
  $('btn-wb-path').addEventListener('click', () => { if (state.wb.path) toast(t('wb.boundPath', { path: state.wb.path }), 'ok') })
  $('btn-wb-unbind').addEventListener('click', unbindWorkbench)
  $('btn-send').addEventListener('click', sendMessage)
  $('btn-cancel').addEventListener('click', cancelSession)
  $('btn-rename-session').addEventListener('click', () => renameSession())
  $('btn-archive-session').addEventListener('click', archiveCurrentSession)
  $('rename-cancel').addEventListener('click', closeRenameSession)
  $('rename-confirm').addEventListener('click', confirmRenameSession)
  $('rename-session-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) confirmRenameSession() })
  $('modal-rename').addEventListener('click', e => { if (e.target === $('modal-rename')) closeRenameSession() })
  const composer = $('composer')
  window.DshSlashSuggestions?.mount({
    input: composer, t,
    panel: $('desktop-command-list'), chipClass: 'ds-action-item', chipAttribute: 'data-ds-cmd',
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
  composer.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.key !== 'Enter' || e.isComposing || composerTools?.keydown(e)) return
    if (!e.shiftKey) { e.preventDefault(); sendMessage() }
  })
  renderPresetMenuDesktop()
  renderPresetSummary()
  $('btn-cmd').addEventListener('click', (e) => { e.stopPropagation(); toggleCmdMenuDesktop() })
  $('cmd-menu').addEventListener('click', (e) => {
    const item = e.target.closest('[data-ds-cmd]')
    if (item) {
      const command = String(item.dataset.dsCmd || '').replace(/^\/+/, '')
      if (typeof composerTools === 'undefined' || !composerTools?.insertCommand?.(command)) {
        const input = $('composer')
        if (input.value.trim()) input.value = '/' + command + ' ' + input.value
        else input.value = '/' + command + ' '
        input.focus()
      }
      $('cmd-menu').classList.add('hidden')
    }
  })
  $('btn-preset').addEventListener('click', (e) => { e.stopPropagation(); togglePresetMenuDesktop() })
  $('preset-menu').addEventListener('click', (e) => {
    const item = e.target.closest('[data-ds-preset]')
    if (item) {
      const found = readPresets().find(x => x.id === item.dataset.dsPreset)
      if (found) {
        const input = $('composer')
        input.value = found.text
        input.focus()
      }
      $('preset-menu').classList.add('hidden')
    }
  })
  $('btn-model').addEventListener('click', (e) => { e.stopPropagation(); toggleModelMenuDesktop() })
  $('model-menu').addEventListener('click', (e) => {
    if (e.target.closest('[data-model]') || e.target.closest('[data-effort]')) e.stopPropagation()
  })
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#preset-menu') && !e.target.closest('#btn-preset')) $('preset-menu')?.classList.add('hidden')
    if (!e.target.closest('#cmd-menu') && !e.target.closest('#btn-cmd')) $('cmd-menu')?.classList.add('hidden')
    if (!e.target.closest('#model-menu') && !e.target.closest('#btn-model')) $('model-menu')?.classList.add('hidden')
  })
  $('btn-stats-top').addEventListener('click', toggleStatsDrawer)
  for (const id of ['history', 'question-body']) window.DshChatFiles?.bind($(id), () => {
    const c=captureConnection(),sessionId=id==='history'?state.current:state.questionModal?.sessionId
    return { ...c,sessionId,cwd:sessionCwd(state.byId.get(sessionId)),native:false,headers:{authorization:'Bearer '+c.token,...clientIdHeaders()},notice:toast,preview:(path,name)=>window.DshWorkflow?.preview({...c,headers:{authorization:'Bearer '+c.token}},path,name),
      valid:()=>c.valid()&&sessionId===(id==='history'?state.current:state.questionModal?.sessionId) }
  })
  $('btn-insights').addEventListener('click', () => openInsights())
  $('stats-drawer-close').addEventListener('click', toggleStatsDrawer)
  // 赞赏支持
  $('btn-donate-about').addEventListener('click', openDonateModal)
  $('btn-donate-close').addEventListener('click', () => $('modal-donate').classList.add('hidden'))
  // 更新内容弹窗
  $('notes-close').addEventListener('click', closeNotesModal)
  $('notes-prev').addEventListener('click', () => scrollNotes(-1))
  $('notes-next').addEventListener('click', () => scrollNotes(1))
  $('notes-pages').addEventListener('scroll', updateNotesPage)
  $('workspace-cancel').addEventListener('click', closeWorkspaceModal)
  $('workspace-create').addEventListener('click', createWorkspace)
  $('workspace-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') createWorkspace() })
  $('modal-workspace').addEventListener('click', (e) => { if (e.target === $('modal-workspace')) closeWorkspaceModal() })
  $('new-session-workspace').addEventListener('change', () => renderNewSessionWorkspace())
  $('new-session-cancel').addEventListener('click', closeNewSessionModal)
  $('new-session-create').addEventListener('click', createSessionInWorkspace)
  $('modal-new-session').addEventListener('click', (e) => { if (e.target === $('modal-new-session')) closeNewSessionModal() })
  $('modal-notes').addEventListener('click', (e) => { if (e.target === $('modal-notes')) closeNotesModal() })
  // 反馈
  $('fb-cancel').addEventListener('click', closeFeedbackModal)
  $('fb-submit').addEventListener('click', submitFeedback)
  $('fb-msg').addEventListener('input', updateFeedbackLength)
  $('fb-copy-draft').addEventListener('click', async () => { const ok = await copyText($('fb-msg').value); toast(I18N.lang === 'en' ? (ok ? 'Copied' : 'Copy failed') : (ok ? '已复制全文' : '复制失败，请重试'), ok ? 'ok' : 'err') })
  $('fb-include-diagnostics').addEventListener('change',()=>{void loadCrashPreview()})
  $('fb-include-crashes').addEventListener('change',()=>{void loadCrashPreview()})
  document.querySelectorAll('#fb-chips .ds-fb-chip').forEach(btn =>
    btn.addEventListener('click', () => {
      document.querySelectorAll('#fb-chips .ds-fb-chip').forEach(b => b.classList.toggle('current', b === btn))
    }))
  // 统计柱状图悬停提示: 自定义 tooltip, 限制在视口内, 避免原生 title 溢出抽屉
  $('stats-chart').addEventListener('mouseover', (e) => {
    const bar = e.target.closest('.ds-stats-bar')
    if (bar && bar.dataset.tip) showTip(bar.dataset.tip, bar.getBoundingClientRect())
  })
  $('stats-chart').addEventListener('mouseleave', hideTip)
  $('stats-token-chart').addEventListener('mouseover', (e) => {
    const bar = e.target.closest('.ds-stats-bar')
    if (bar && bar.dataset.tip) showTip(bar.dataset.tip, bar.getBoundingClientRect())
  })
  $('stats-token-chart').addEventListener('mouseleave', hideTip)

  $('view-settings').addEventListener('click', (e) => {
    const group = e.target.closest('[data-settings-group]')
    if (group) { showSettingsPage(group.dataset.settingsGroup); return }
    if (e.target.closest('[data-settings-back]')) { showSettingsHome(); return }
  })
  $('btn-manage-presets').addEventListener('click', openPresetModal)
  $('btn-preset-add').addEventListener('click', addPreset)
  $('btn-presets-close').addEventListener('click', closePresetModal)
  $('modal-presets').addEventListener('click', (e) => { if (e.target === $('modal-presets')) closePresetModal() })
  $('btn-server-speed').addEventListener('click', () => selectFastestServer({ silent: false }))
  $('btn-server-add').addEventListener('click', addServer)
  $('btn-group-add').addEventListener('click', addGroup)
  $('group-select-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleGroupMenu() })
  $('ds-group-drawer-trigger').addEventListener('click', () => { desktopGroupDrawerOpen() ? closeDesktopGroupDrawer() : openDesktopGroupDrawer() })
  $('ds-group-drawer-close').addEventListener('click', () => closeDesktopGroupDrawer())
  $('ds-group-drawer-backdrop').addEventListener('click', () => closeDesktopGroupDrawer())
  $('ds-group-drawer-list').addEventListener('click', (e) => {
    const option = e.target.closest('[data-ds-quick-group]')
    if (!option) return
    const group = option.dataset.dsQuickGroup
    closeDesktopGroupDrawer({ restoreFocus: false })
    if (group !== state.activeGroup) switchGroup(group)
  })
  $('ds-group-drawer-manage').addEventListener('click', () => {
    closeDesktopGroupDrawer({ restoreFocus: false })
    showView('view-settings')
    showSettingsPage('servers')
  })
  document.addEventListener('keydown', keepDesktopGroupDrawerFocus)
  document.addEventListener('click', (e) => { if (!e.target.closest('#group-select')) closeGroupMenu() })
  $('server-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addServer() } })
  $('server-token-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addServer() } })

  if (window.DshWebSession) {
    $('desktop-token-input').closest('.ds-setting-row').hidden = true
    $('desktop-token-input').closest('.ds-setting-row').style.display = 'none'
    $('btn-copy-token').removeAttribute('data-i18n')
    $('btn-copy-token').textContent = '退出登录'
    $('token-desc').textContent = '浏览器会话'
  }
  $('btn-copy-token').addEventListener('click', async () => {
    if (window.DshWebSession) return window.DshWebSession.logout()
    try { await navigator.clipboard.writeText(state.token); toast(t('ds.toastCopied'), 'ok') }
    catch { toast(t('ds.toastOpFailed'), 'err') }
  })
  $('desktop-token-save').addEventListener('click', () => void saveAccessTokenDesktop())
  $('desktop-token-input').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void saveAccessTokenDesktop() }
  })
  $('btn-theme').addEventListener('click', () => {
    window.DSHTheme.openPicker({
      themes: THEME_META, current: themeGet(), label: id => t('ds.theme.' + id),
      lang: I18N.lang, onSelect: themeSet
    })
  })
  $('btn-lang').addEventListener('click', () => {
    I18N.setLang(I18N.lang === 'zh' ? 'en' : 'zh')
    $('btn-lang').textContent = I18N.lang === 'zh' ? 'EN' : '中文'
    renderServers(); renderSessions(); renderNotifStack(); renderOverviewDesktop(); updateConn(); if(typeof updateBcControlLabels === 'function')updateBcControlLabels(); if(typeof updateTurnDiffSettingLabel === 'function')updateTurnDiffSettingLabel(); if (state.current) { if(typeof refreshPlanReview === 'function')refreshPlanReview(); renderHistory(true) }; themeApply(); void refreshInsightEntry()
  })
  $('fs-up').addEventListener('click', fsUp)
  $('fs-root').addEventListener('change', (event) => {
    const index = Math.min(Number(event.target.value) || 0, Math.max(0, state.fs.roots.length - 1))
    state.fs.rootIndex = index
    state.fs.initial = null
    loadFs(state.fs.roots[index] || null, true)
  })
  $('fs-new-workspace').addEventListener('click', openWorkspaceModal)
  $('fs-refresh').addEventListener('click', () => loadFs(state.fs.path || null))
  $('btn-question-submit').addEventListener('click', submitQuestion)
  $('btn-question-cancel').addEventListener('click', () => { $('modal-question').classList.add('hidden'); toast(t('ds.ignored'), 'ok') })
}

async function saveAccessTokenDesktop() {
  const value = $('desktop-token-input').value.trim()
  if (!value) return
  const current = currentServerEntry()
  if (current && value !== state.token) {
    if (state.servers.some(s => s !== current && s.url === current.url && serverToken(s) === value))
      return toast(t('ds.serversDuplicate'), 'err')
    const connection = captureConnection(), before = JSON.stringify(state.servers)
    const ms = await pingServer(current.url, value, true, current)
    if (!connection.valid() || before !== JSON.stringify(state.servers) || current !== currentServerEntry() ||
        $('desktop-token-input').value.trim() !== value) return
    if (!Number.isFinite(ms)) return toast(t('ds.speedAllDown'),'err')
    current.token = value
    state.groupActive[current.group] = current.id
  }
  state.token = value; LS.set('token', value)
  saveServers(); $('desktop-token-input').value = ''
  $('token-desc').textContent = '● ' + value.slice(0, 12) + '…'
  showView('view-overview'); openStreams()
  await Promise.all([refreshSessions(), refreshHostDescriptionDesktop()])
}

async function start() {
  const web = window.DshWebSession
  if (web) state.token = web.handle
  if (!web) loadServers()
  if (web) {
    state.server = ''
    state.token = web.handle
    doctorSessionHandoff = false
  } else {
    doctorSessionHandoff = window.DshDoctorEntry?.restoreSessionConnection?.({state,newId:newServerId,persist:()=>{LS.set('token',state.token);saveServers()}}) === true
  }
  const pairedStart = !web && !doctorSessionHandoff && state.token && state.servers?.length &&
    desktopRouteHost(currentServerEntry())
  if (pairedStart) {
    // A saved LAN address may now belong to another computer. Keep readers
    // (including the reconnect timer) idle until a matching route is proven.
    state.token = ''
    state.server = ''
    LS.del('token')
    await selectFastestServer({ silent: true, reconnect: false, targetHost: pairedStart })
  }
  renderServers()
  showView(window.DshWorkflow?.isMounted() ? 'view-sessions' : 'view-overview')
  $('token-desc').textContent = state.token ? '● ' + state.token.slice(0, 12) + '…' : t('ds.toastAuth')
  bindUi()
  if (typeof initBcFeatures === 'function') initBcFeatures()
  window.DshImagePreview?.configure?.({ resolvePath: chatImageRequest, resolveAttachment: chatImageAttachment, capture: captureChatImage })
  if (!state.token) {
    showView('view-settings')
    if (pairedStart) showSettingsPage('servers')
    else $('desktop-token-input').focus()
  }
  renderWorkbench()
  updateConn()
  // Restore the startup connection's list before any network wait; the state
  // setter's queued restore is not enough to clear an old host's DOM on switch.
  if (state.token) restoreCachedSessionList()
  checkNotesOnStart()
  if (state.token) {
    overviewStarting=false
    openStreams()
    if (!doctorSessionHandoff && !pairedStart) void selectFastestServer({ silent: true })
    await Promise.all([refreshSessions(),refreshHostDescriptionDesktop()])
  }
  overviewStarting=false
  renderOverviewDesktop()
  if (typeof initTurnDiffSetting === 'function') initTurnDiffSetting()
}

start()
mountWorkflowDesktop()
// Mount replaces the overview link with the sessions entry.
markDesktopNavigation(state.view)

function mountWorkflowDesktop() {
  window.DshWorkflow?.mount({
    desktop:true, start:()=>{if(state.view==='view-overview')showView('view-sessions')},
    snapshot:()=>({token:!!state.token,host:currentServerEntry()?.note || state.server || location.host,
      connection:connectionSnapshot(), connectionIssue:activeConnectionIssue(), pending:state.approvals.length+state.questions.length,
      busy:!!state.byId.get(state.current)?.running,sending:sendMessage.pending?.has(state.history)}),
    settings:name=>{showView('view-settings');showSettingsPage(name)},plugins:route=>showView('view-plugins',route),
    feedback:openFeedbackModal,
    doctor:openDoctor,
    browse:()=>{closeNewSessionModal();showView('view-files')},
    register:async()=>{
      const connection=captureConnection(),path=state.fs.path;if(!path)return toast('请先选择主机目录','err')
      try{const value=await rpc('workspace.create',{path});if(!connection.valid()||!value?.workspace)return
        state.workspaces=[...state.workspaces.filter(w=>w.workspaceId!==value.workspace.workspaceId),value.workspace]
        closeWorkspaceModal();renderNewSessionWorkspace(value.workspace.workspaceId);await createSessionInWorkspace()
      }catch(error){if(connection.valid())toast(error.message,'err')}
    },
    command:runSlashCommand,send:sendMessage,refresh:refreshSessions,retry:()=>{openStreams(true);startOverviewDetection(true);void refreshSessions()},
    operations:()=>{const connection=captureConnection();return {url:apiUrl,headers:{authorization:'Bearer '+connection.token},scopeEnabled:activeGatewayCapability('receiptScope')===true,valid:connection.valid}},
    importTree: tree=>{
      if(!state.server&&globalThis.DshWebSession?.handle===state.token)state.treeOrigin=tree.host
      const current=currentServerEntry()
      if(current&&[current.pairing?.id,current.treeHost,current.connectedTreeHost].some(id=>id&&id!==tree.host))return
      if(current)current.connectedTreeHost=tree.host
      if(globalThis.DshAccountTree?.mergeRoutes(state,tree,newServerId)){
        if(globalThis.DshNetwork?.lostTreeRoute?.(state,current)){
          resetFsForServerDesktop()
          state.token=''
          state.server=''
          LS.del('token')
        }
        saveServers()
        renderServers()
      }
    },
    selectTreeHost: host=>{
      if(state.treeOrigin===host.id&&globalThis.DshWebSession)return location.reload()
      const entry=state.servers.find(s=>s.treeHost===host.id||s.connectedTreeHost===host.id||s.pairing?.id===host.id)
      if(entry)switchGroup(entry.group,host.id)
      else toast('此主机没有已验证的可用地址，请通过局域网连接或配置加密配对。','err')
    },
    relay:()=>{const connection=captureConnection();return {url:()=>apiUrl('/admin/api/relay'),headers:{authorization:'Bearer '+connection.token},valid:connection.valid,connected:!!connection.token}},
    discover:()=>{if(confirm('登记当前绑定目录下的子目录为工作区？'))void refreshWorkbench({discover:true})},
    files:()=>{const cwd=sessionCwd(state.byId.get(state.current));if(!cwd)return toast('当前会话没有工作目录','err');state.fs.loaded=true;showView('view-files');void loadFs(cwd,true)},
    admin:()=>window.open(new URL(apiUrl('/admin/'),location.href).href,'_blank','noopener,noreferrer'),
    approvalRecords: renderApprovalRecordsDesktop,
    clearApprovalRecords: resetApprovalRecords,
    clear:async kind=>{
      const en=window.I18N?.lang==='en'
      const messages={history:en?'Clear cached history? Host records will be kept.':'清除本机历史缓存？主机记录保留。',images:en?'Clear cached images? Images will download again when viewed.':'清除本机图片缓存？再次查看时会重新下载。',caches:en?'Clear history and image caches? Connections and preferences will be kept.':'清除本机历史和图片缓存？保留连接、凭证与偏好设置。',connection:en?'Remove this connection, credential and its caches?':'移除当前地址、保存的凭证及其缓存？其他连接条目保留。',all:en?'Clear all local Remote settings, skins, credentials and caches?':'清除本机全部 Remote 配置、自定义皮肤、凭证与缓存？主机数据保留。'}
      const text=messages[kind]
      if(!confirm(text))return
      clearTimeout(scheduleHistoryCacheSave._t)
      if(kind==='connection'){
        const connection=captureConnection(),scope=historyCacheScope()
        cancelHistoryLoad()
        await window.DshImageCache.clear(scope);await window.DshHistory.cacheClear(scope)
        clearSessionCache(scope)
        if(!connection.valid())return
        state.approvalStore?.remove(scope)
        const current=currentServerEntry();if(current)state.servers=state.servers.filter(s=>s.id!==current.id)
        state.groupActive[state.activeGroup]='';state.token='';state.server='';LS.del('token');LS.del('server');saveServers()
        resetRealtimeConnection();renderServers();showView('view-settings');showSettingsPage('servers');return
      }
      const results=[]
      if(kind!=='images')cancelHistoryLoad()
      if(kind!=='images')results.push(await window.DshHistory.cacheClear())
      if(kind!=='images')results.push(clearAllSessionCaches())
      if(kind!=='history')results.push(await window.DshImageCache.clear())
      if(kind==='all'){
        if (await window.DshWorkflow.clearStorage() === false) window.alert(en ? 'Could not clear the local skin library.' : '本地皮肤库未能清除。')
        location.reload()
      }
      else if(results.includes(false))toast(en?'Some caches could not be cleared. Retry shortly.':'部分缓存未能清除，请稍后重试。','err')
      else toast(en?'Cache cleared':'缓存已清除','ok')
    },
    recover:(row,receipt)=>{const value=receipt.result?.result?.value;if(row.method==='session.create'&&value?.sessionId)void openSession(value.sessionId);if(row.sessionId===state.current)void resyncCurrentSession()},
  })
}

// Operation logs stay on this device; users can copy or export them.
globalThis.DshDiagnostics?.configure({surface:"desktop",copy:copyText,
  owner:()=>({server:state.server,host:desktopRouteHost(currentServerEntry()),generation:connectionGeneration}),
  snapshot:()=>({sessionId:state.current,server:state.server,loading:!!state.history.loading,loaded:!!state.history.loaded,count:state.history.visible.length,...globalThis.DshDiagnostics.nativeSnapshot()})})
globalThis.DshFileInbox?.mount({ capture: captureConnection, url: apiUrl,
  owner: () => globalThis.DshSessionCache?.boundHost?.(state,state.server,state.token) || state.server || location.origin,
  context: () => ({ sessionId: state.current, inChat: state.view === 'view-chat' }),
  sessionTitle: id => state.byId.has(id) ? titleOf(state.byId.get(id)) : '', openFiles: () => showView('view-files'),
  headers: connection => ({ authorization: 'Bearer ' + connection.token, 'x-dsh-remote-client': 'web', ...clientIdHeaders() }), native: () => null })
globalThis.DshSessionDeck?.mount({ context: () => ({ sessionId: state.current, inChat: state.view === 'view-chat' }) })
globalThis.DshApprovalSummary?.mount({ capture: captureConnection, items: () => state.approvals,
  url: (connection, path) => connection.server + path,
  headers: connection => ({ authorization: 'Bearer ' + connection.token, ...clientIdHeaders() }) })
globalThis.DshCacheUpgrade?.mount({
  scopes:()=>state.servers.map(server=>historyCacheScope(server.url,serverToken(server))),
  safe:()=>!window.DSHTheme?.isPicking?.()&&!state.current&&!state.approvals.length&&!state.questions.length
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
  labels:()=>({original:t('ds.reasoningOriginal'),translation:t('ds.reasoningTranslation'),translate:t('ds.reasoningTranslate'),
    translating:t('ds.reasoningTranslating'),failed:t('ds.reasoningTranslationFailed'),retry:t('ds.reasoningRetry')}),
})
