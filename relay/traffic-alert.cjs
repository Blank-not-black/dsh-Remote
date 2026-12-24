'use strict'

const WINDOW_MS = 60_000
const COOLDOWN_MS = 15 * WINDOW_MS
const HOST_OFFLINE_ALERT_MS = 5 * WINDOW_MS
const HOST_OFFLINE_REQUEST_GAP_MS = 2 * WINDOW_MS
const HIGH_BYTES = 16 * 1024 * 1024
const EVENT_LIMIT = 100
const FAILURE_SOURCES = new Map([
  ...['INVALID_RELAY_ROUTE_TOKEN', 'RELAY_ROUTING_OVERRIDE_NOT_ALLOWED', 'FILE_TRANSFER_NOT_ALLOWED',
    'RELAY_ROUTE_NOT_ALLOWED', 'RPC_ROUTE_MISMATCH', 'BODY_TOO_LARGE', 'INVALID_JSON',
    'E2EE_TRANSPORT_REQUIRED'].map(code => [code, 'client']),
  ...['HOST_NOT_ENROLLED', 'HOST_TRANSPORT_NOT_ADVERTISED', 'UPSTREAM_HTTP_4XX', 'UPSTREAM_HTTP_403',
    'UPSTREAM_HTTP_426', 'UPSTREAM_HTTP_5XX', 'UPSTREAM_HTTP_503', 'UPSTREAM_UPGRADE_REJECTED',
    'RELAY_RESPONSE_TOO_LARGE', 'RELAY_RESPONSE_TYPE_NOT_ALLOWED'].map(code => [code, 'host']),
  ...['RELAY_BUFFER_LIMIT', 'RELAY_TENANT_CONCURRENCY_LIMIT', 'RELAY_UPGRADE_RATE_LIMIT', 'QUOTA_STORAGE_UNAVAILABLE'].map(code => [code, 'relay']),
  ...['HOST_CONTROL_DISCONNECTED', 'HOST_WORK_QUEUE_FULL', 'HOST_WORK_TIMEOUT', 'HOST_CONNECTION_LOST',
    'HOST_RESPONSE_INTERRUPTED', 'RELAY_TUNNEL_INTERRUPTED', 'IMAGE_RESPONSE_REJECTED'].map(code => [code, 'unknown'])
])
const REASONS = new Map([
  ['INVALID_RELAY_ROUTE_TOKEN', 'route-auth'],
  ...['RELAY_ROUTING_OVERRIDE_NOT_ALLOWED', 'FILE_TRANSFER_NOT_ALLOWED', 'RELAY_ROUTE_NOT_ALLOWED',
    'RPC_ROUTE_MISMATCH', 'BODY_TOO_LARGE', 'RELAY_RESPONSE_TOO_LARGE', 'RELAY_RESPONSE_TYPE_NOT_ALLOWED'].map(code => [code, 'policy'])
])

// Keep one observation per authorization, shared across its connections.
// A warning is operational evidence of sustained traffic, not a policy decision.
function observeTraffic(runtime, bytes, { report, now = () => performance.now(), highBytes = HIGH_BYTES }) {
  const time = now()
  const window = Math.floor(time / WINDOW_MS)
  const sample = runtime.trafficObservation ||= { window, bytes: 0, consecutive: 0, nextAlertAt: 0 }
  if (sample.window !== window) {
    sample.consecutive = sample.window === window - 1 && sample.bytes >= highBytes ? sample.consecutive + 1 : 0
    sample.window = window
    sample.bytes = 0
  }
  sample.bytes += bytes
  if (sample.consecutive < 2 || sample.bytes < highBytes || sample.nextAlertAt > time) return
  sample.nextAlertAt = time + COOLDOWN_MS
  report({ event: 'SPONSOR_RELAY_SUSTAINED_TRAFFIC', grantId: runtime.id,
    consecutiveWindows: sample.consecutive + 1, windowSeconds: WINDOW_MS / 1000,
    thresholdBytes: highBytes, currentWindowBytes: sample.bytes })
}

function createTrafficMonitor({ report, now = () => performance.now(), wallNow = Date.now, highBytes, highRequests = 180, highRejects = 12, highFailures = 12 } = {}) {
  const recent = [], failures = new Map(), aggregate = {}
  const hostOutages = new WeakMap()
  const minuteBytes = new Map()
  const since = wallNow()
  let lastByteAt = null
  function publish(event) {
    const entry = { ...event, at: wallNow() }
    recent.push(entry)
    if (recent.length > EVENT_LIMIT) recent.shift()
    try { report?.(entry) } catch {}
  }
  function count(runtime, type, threshold, event, code) {
    const at = now(), minute = Math.floor(at / WINDOW_MS), counters = runtime.alertCounters ||= new Map()
    const sample = counters.get(type) || { minute, count: 0, nextAlertAt: 0 }
    if (sample.minute !== minute) { sample.minute = minute; sample.count = 0 }
    counters.set(type, sample)
    if (++sample.count < threshold || sample.nextAlertAt > at) return
    sample.nextAlertAt = at + COOLDOWN_MS
    publish({ event, ...(runtime.id ? { grantId: runtime.id } : {}), windowSeconds: WINDOW_MS / 1000, count: sample.count,
      ...(code ? { code } : {}), ...(event === 'SPONSOR_RELAY_FAILURE_SURGE' ? { source: FAILURE_SOURCES.get(code) } : {}) })
  }
  function observeHostOffline(runtime, code, source) {
    if (!runtime) return
    const at = now()
    let sample = hostOutages.get(runtime)
    if (sample?.alerted) return
    if (!sample || at - sample.lastAt > HOST_OFFLINE_REQUEST_GAP_MS) {
      sample = { startedAt: at, lastAt: at, count: 0, alerted: false }
      hostOutages.set(runtime, sample)
    }
    sample.count++
    sample.lastAt = at
    if (at - sample.startedAt < HOST_OFFLINE_ALERT_MS) return
    sample.alerted = true
    publish({ event: 'SPONSOR_RELAY_HOST_OFFLINE', grantId: runtime.id, code, source,
      count: sample.count, durationSeconds: Math.floor((at - sample.startedAt) / 1000) })
  }
  function failure(code, runtime) {
    const source = FAILURE_SOURCES.get(code)
    if (!source) return
    const previous = failures.get(code)
    failures.set(code, { code, source, total: (previous?.total || 0) + 1, lastAt: wallNow() })
    if (code === 'HOST_CONTROL_DISCONNECTED') return observeHostOffline(runtime, code, source)
    // Policy denials have a per-grant alert below. Separate clients polling
    // unavailable features must not add up to a service outage.
    if (source === 'client' && REASONS.get(code) === 'policy') return
    count(aggregate, code, highFailures, 'SPONSOR_RELAY_FAILURE_SURGE', code)
  }
  return {
    list: () => recent.slice().reverse(),
    diagnostics: () => ({ since, failures: [...failures.values()].sort((left, right) => right.total - left.total) }),
    traffic() {
      const minute = Math.floor(wallNow() / WINDOW_MS)
      const start = Math.max(Math.floor(since / WINDOW_MS), minute - 59)
      const samples = []
      for (let bucket = start; bucket <= minute; bucket++) {
        const sample = minuteBytes.get(bucket)
        // Keep bytes sponsor-only for existing operations clients.
        samples.push({ at: bucket * WINDOW_MS, bytes: sample?.bytes ?? 0, dailyBytes: sample?.dailyBytes ?? 0 })
      }
      return { since, lastByteAt, samples }
    },
    bytes(runtime, bytes, basic = true) {
      if (!bytes) return
      lastByteAt = wallNow()
      const minute = Math.floor(lastByteAt / WINDOW_MS)
      let sample = minuteBytes.get(minute)
      if (!sample) {
        if (minuteBytes.size === 60) minuteBytes.delete(minuteBytes.keys().next().value)
        sample = { bytes: 0, dailyBytes: 0 }
        minuteBytes.set(minute, sample)
      }
      if (!basic) {
        sample.dailyBytes += bytes
        return
      }
      sample.bytes += bytes
      observeTraffic(runtime, bytes, { report: publish, now, highBytes })
    },
    request: runtime => count(runtime, 'requests', highRequests, 'SPONSOR_RELAY_REQUEST_SURGE'),
    hostConnected: runtime => hostOutages.delete(runtime),
    failure,
    upstreamStatus(status, upgrade = false) {
      if ([403, 426, 503].includes(status)) failure('UPSTREAM_HTTP_' + status)
      else if (status >= 500) failure('UPSTREAM_HTTP_5XX')
      else if (status >= 400) failure('UPSTREAM_HTTP_4XX')
      else if (upgrade) failure('UPSTREAM_UPGRADE_REJECTED')
    },
    reject(runtime, code, diagnosticCode = code) {
      failure(diagnosticCode, runtime)
      if (!runtime) return
      const type = code === 'INVALID_RELAY_ROUTE_TOKEN' && diagnosticCode !== code ? null : REASONS.get(code)
      if (type) count(runtime, type, highRejects, type === 'policy' ? 'SPONSOR_RELAY_POLICY_REJECTIONS' : 'SPONSOR_RELAY_ROUTE_AUTH_FAILURES', code)
      if (code === 'QUOTA_STORAGE_UNAVAILABLE' || code === 'MONTHLY_QUOTA_EXCEEDED')
        count(runtime, code, 1, 'SPONSOR_RELAY_QUOTA_ALERT', code)
    }
  }
}

module.exports = { createTrafficMonitor }
