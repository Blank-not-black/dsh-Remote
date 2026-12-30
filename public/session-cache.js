/* Shared session-list cache keys and migration. No dependencies. */
'use strict';
;(function(root) {
  const CANONICAL = 'sessionsCacheV2:'
  const HISTORY = 'historyCacheV2:'
  const LEGACY_SUFFIX = ':sessions'

  function scopeSuffix(scope) {
    const value = String(scope || '')
    return value.startsWith(HISTORY) ? value.slice(HISTORY.length) : value
  }
  function keys(scope) {
    return { canonical: CANONICAL + scopeSuffix(scope), legacy: String(scope || '') + LEGACY_SUFFIX }
  }
  function keysFromCanonical(canonical) {
    const value = String(canonical || '')
    const suffix = value.startsWith(CANONICAL) ? value.slice(CANONICAL.length) : scopeSuffix(value)
    return { canonical: CANONICAL + suffix, legacy: HISTORY + suffix + LEGACY_SUFFIX }
  }
  function parse(raw) {
    if (typeof raw !== 'string' || !raw) return null
    try {
      const value = JSON.parse(raw)
      return Array.isArray(value) ? value : null
    } catch { return null }
  }
  function readRaw(key) {
    try { return root.localStorage.getItem(key) } catch { return null }
  }
  function writeRaw(key, value) {
    try { root.localStorage.setItem(key, JSON.stringify(value)); return true } catch { return false }
  }
  function readPair(pair) {
    const current = parse(readRaw(pair.canonical))
    // A valid [] is authoritative: do not fall back to a stale legacy copy.
    if (current) return current
    const previous = parse(readRaw(pair.legacy))
    if (!previous) return null
    // Keep the legacy copy for the rollback window; only fill the canonical key.
    writeRaw(pair.canonical, previous)
    return previous
  }
  function read(scope) {
    return readPair(keys(scope))
  }
  function readKey(canonical) {
    return readPair(keysFromCanonical(canonical))
  }
  function writePair(pair, list) {
    const value = Array.isArray(list) ? list.slice(0, 80) : []
    if (!writeRaw(pair.canonical, value)) return false
    // Mirror only when a legacy copy already exists, so fresh installs do not create it.
    if (readRaw(pair.legacy) !== null) writeRaw(pair.legacy, value)
    return true
  }
  function write(scope, list) {
    return writePair(keys(scope), list)
  }
  function writeKey(canonical, list) {
    return writePair(keysFromCanonical(canonical), list)
  }
  function clear(scope) {
    const { canonical, legacy } = keys(scope)
    let ok = true
    try { root.localStorage.removeItem(canonical) } catch { ok = false }
    try { root.localStorage.removeItem(legacy) } catch { ok = false }
    return ok
  }
  function clearAll() {
    let ok = true
    try {
      const doomed = []
      for (let index = 0; index < root.localStorage.length; index++) {
        const key = root.localStorage.key(index)
        if (key && (key.startsWith(CANONICAL) || (key.startsWith(HISTORY) && key.endsWith(LEGACY_SUFFIX)))) doomed.push(key)
      }
      for (const key of doomed) root.localStorage.removeItem(key)
    } catch { ok = false }
    return ok
  }

  // Only persistent pairing and signed-tree bindings can partition offline
  // data. A display name, a group or a last-seen server claim cannot.
  function boundHost(state, url, token) {
    const entries = state.servers?.filter(s => s.url === url && s.token === token) || []
    const candidates = entries.filter(s=>s.group===state.activeGroup)
    const hosts = new Set((candidates.length ? candidates : entries).flatMap(s => [s.pairing?.id, s.treeHost]).filter(id => /^[a-f0-9]{32}$/.test(id)))
    if (hosts.size <= 1) return [...hosts][0] || ''
    // Do not treat ambiguous bindings as a shared host across addresses.
    return JSON.stringify(['conflict',url,[...hosts].sort()])
  }
  // Older books can refer to a removed route. Restore the first remaining
  // route only if the entire group still identifies one computer and grant.
  function singleGrantRoute(entries) {
    const first = entries[0], id = first?.pairing?.id || first?.treeHost
    if (!first?.token || !/^[a-f0-9]{32}$/.test(id)) return null
    return entries.every(s => s.token === first.token && (s.pairing?.id || s.treeHost) === id &&
      (!s.treeHost || s.treeHost === id)) ? first : null
  }
  // A group can contain several computers. Only a durable pairing/tree ID
  // may identify the foreground host or a pause across address changes.
  const routeHost = s => s?.pairing?.id || s?.treeHost
  function connectionFields(state) {
    const routes = state.servers || []
    const selected = routes.find(s => s.group === state.activeGroup && s.url === state.server && s.token === state.token)
    const activeHostId = routeHost(selected)
    const saved = new Set(routes.filter(s => s.token && s.url).map(routeHost).filter(Boolean))
    const disconnected = !state.server && !state.token && !!routes.length
    const pausedRouteId = disconnected && routes.some(s => s.id === state.pausedRouteId) ? state.pausedRouteId : ''
    const pausedHostIds = [...new Set(state.pausedHostIds || [])].filter(id => saved.has(id) && id !== activeHostId)
    const resumeHostId = disconnected && !pausedRouteId && saved.has(state.resumeHostId) &&
      !pausedHostIds.includes(state.resumeHostId) ? state.resumeHostId : ''
    return {activeHostId,disconnected,pausedRouteId,pausedHostIds,resumeHostId}
  }
  function restoreSelection(state,data,candidate) {
    const paused = data.disconnected && state.servers.find(s => s.id === data.pausedRouteId)
    const ids = new Set(Array.isArray(data.pausedHostIds) ? data.pausedHostIds : [])
    if (routeHost(paused)) ids.add(routeHost(paused))
    state.pausedHostIds = [...ids].filter(id => id && state.servers.some(s => routeHost(s) === id))
    state.pausedRouteId = paused?.id || ''
    state.resumeHostId = ''
    if (data.disconnected) {
      if (paused) return null
      // rc.24/25 saved the deleted route as a pause. Repair only that
      // signature, never an ordinary disconnect or an ambiguous grant.
      const removed = data.pausedRouteId && Array.isArray(data.removedLocalHosts) && data.removedLocalHosts.length
      const id = data.resumeHostId || (removed && routeHost(singleGrantRoute(state.servers)))
      if (id && !ids.has(id)) state.resumeHostId = id
      return null
    }
    if (data.activeHostId && routeHost(candidate) !== data.activeHostId) {
      if (!ids.has(data.activeHostId)) state.resumeHostId = data.activeHostId
      return null
    }
    return ids.has(routeHost(candidate)) ? null : candidate
  }
  function endpoint(value) {
    const raw = String(value || '').replace(/\/+$/, '')
    try {
      const url = new URL(raw)
      if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash)
        return url.href.replace(/\/+$/, '')
    } catch {}
    return raw
  }
  // Clean generated copies within a single pairing. A shared private IP alone
  // says nothing about identity, and edited or referenced entries are durable.
  function tidyRoutes(state) {
    const owners = new Set(state.servers.map(s => s.relayOwner).filter(Boolean))
    const best = new Map(), duplicates = new Set()
    for (const s of state.servers) {
      const p = s.pairing
      if (!s.token || !/^[a-f0-9]{32}$/.test(p?.id) || !Array.isArray(p.excluded) ||
          !['qr','auto'].includes(p.source) || s.note || s.treeManual || s.relayOwner || owners.has(s.id) ||
          s.cacheRelayPin || s.cacheRelayOrigin || s.allowPlainRelay || s.treeHost && s.treeHost !== p.id) continue
      const key = JSON.stringify([s.group, endpoint(s.url), s.token, p.id, s.treeOwner, s.treeHost,
        !!s.treeEncrypted, s.computer, s.computerAuto, [...p.excluded].sort()])
      const previous = best.get(key)
      if (!previous) { best.set(key, s); continue }
      const selected = state.groupActive[s.group]
      if (selected === s.id || selected !== previous.id && previous.pairing.source === 'auto' && p.source === 'qr') {
        duplicates.add(previous)
        best.set(key, s)
      } else duplicates.add(s)
    }
    if (duplicates.size) state.servers = state.servers.filter(s => !duplicates.has(s))
    return !!duplicates.size
  }

  // Compare the exact snapshot read by this window, including deletion.
  // Never write an out-of-date address book back over another window's edits.
  const snapshots = new WeakMap()
  function loadBook(storage) {
    const raw = storage.get('servers-v2', null)
    snapshots.set(storage, raw)
    return raw
  }
  function saveBook(storage, raw, conflict) {
    const live = storage.get('servers-v2', null)
    if (snapshots.has(storage) && live !== snapshots.get(storage) && live !== raw) {
      conflict()
      return false
    }
    if (live !== raw && storage.set('servers-v2', raw) === false) return false
    snapshots.set(storage, storage.get('servers-v2', null) === raw ? raw : live)
    return true
  }
  const preferences = new Set(['fsWorkspaceIdV1','lastNewSessionWorkspaceV1','workspaceFilterV1','dshCollapsedGoalsV1','remoteShortcutsV1'])
  function preferenceKey(name, getScope) {
    return preferences.has(name) ? 'dshHostPrefsV1:' + scopeSuffix(getScope()) + ':' + name : name
  }
  function clearPreferences(scope) {
    for (const name of preferences) {
      try { root.localStorage.removeItem(preferenceKey(name,()=>scope)) } catch {}
    }
  }
  const api = { keys, keysFromCanonical, read, readKey, write, writeKey, clear, clearAll, boundHost, singleGrantRoute, connectionFields, restoreSelection, endpoint, tidyRoutes, loadBook, saveBook, preferenceKey, clearPreferences }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.DshSessionCache = api
})(typeof window === 'undefined' ? globalThis : window)
