// Owner-only projection for the DSH settings section. Never serialize raw state.
// Explicit local copy/export actions are separate from polling and QR requests.
import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { Script } from 'node:vm'
import { createDesktopSponsor } from './desktop-sponsor.mjs'
import { createLanDiagnostics } from './lan-diagnostics.mjs'
import { lanAdapterKind } from './lan-addresses.cjs'

const failure = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }) }
const label = value => typeof value === 'string' ? value.slice(0, 80) : ''
const ipv4 = ip => isIPv4(ip) && !/^(?:127|0)\./.test(ip)
const rows = value => Array.isArray(value) ? value : []
const loopback = host => /^(127\.|localhost$|\[?::1\]?$)/i.test(host)
const instanceOf = state => /^(web|desktop|p-[0-9a-f]{24})$/.test(state.instance) ? state.instance : 'default'
const connectionAuth = d => ['tree', 'device', 'shared', 'quick', 'admin', 'anonymous'].includes(d.authType) ? d.authType : ''

// Both scripts are the fixed, packaged WebUI sources (UMD and browser IIFE).
// Only run them for an explicit QR request. No code comes from an HTTP input.
let scripts
function downloadHost(addresses) {
  // Prefer a real Wi-Fi/Ethernet NIC over VPNs, bridges and link-local
  // addresses. The phone's actual reachability is unknown until it connects.
  const rank = new Map()
  try {
    for (const [name, group] of Object.entries(networkInterfaces())) {
      const weight = { wifi: 0, other: 1, overlay: 4, isolated: 4, vpn: 4, hotspot: 3, proxy: 5 }[lanAdapterKind(name)]
      for (const n of group || []) if (['IPv4', 4].includes(n.family) && !n.internal)
        rank.set(n.address, Math.min(weight, rank.get(n.address) ?? weight))
    }
  } catch {}
  const score = ip => ip.startsWith('169.254.') ? 5 : rank.get(ip) ?? 3
  return addresses.slice().sort((a, b) => score(a) - score(b))[0]
}
function encodeQr(state, token, addresses, excluded, download, tracking, session) {
  scripts ??= ['setup.js', 'qrcode.min.js'].map(name =>
    new Script(readFileSync(new URL('./public/' + name, import.meta.url), 'utf8'), { filename: name }))
  const scope = { URL, URLSearchParams, window: { localStorage: { getItem(key) {
    if (key === 'dshAdminExcludedHostIPsV2') {
      const instance = instanceOf(state)
      return JSON.stringify({ [state.hostname + '|' + state.host + (instance === 'default' ? '' : '|' + instance)]: excluded })
    }
    return null
  } } } }
  for (const script of scripts) script.runInNewContext(scope)
  const setup = scope.window.DshSetup
  const bases = state.quickOrigin ? [state.quickOrigin] : setup.pairingBases(state, addresses)
  if (!bases.length) failure('NO_ADDRESS', 409)
  let payload = download ? bases[0] + '/dsh-remote.apk' : setup.pairingUrl(token, bases, state)
  if (!download && tracking && publicOrigin(state.pairingRelay?.publicUrl)) {
    const url = new URL(payload)
    url.searchParams.set('relaySetup', tracking)
    payload = url.href
  }
  if (!download && session) {
    const url = new URL(payload)
    url.searchParams.set('pairSession', session)
    payload = url.href
  }
  if (state.personalPair) {
    const { id, ticket, host, pin } = state.personalPair
    const url = new URL(payload)
    url.searchParams.delete('token')
    url.searchParams.set('hostId', host)
    url.searchParams.set('device', id)
    url.searchParams.set('ticket', ticket)
    url.searchParams.set('pin', pin)
    payload = url.href
  }
  if (state.encryptedPair) {
    const p = state.encryptedPair
    // No ordinary token or server parameters. Older clients must reject this QR.
    const fields = [bases[0], p.certificate.replace(/-----[^-]+-----|\s/g, ''), p.fingerprint, p.routeToken, p.deviceId, p.deviceSecret, p.expiresAt]
    payload = 'dshremote://pair?secure=' + encodeURIComponent(JSON.stringify(fields))
  }
  const qr = scope.qrcode(0, 'M')
  qr.addData(payload)
  try { qr.make() } catch { failure('QR_CAPACITY', 409) }
  // Matrix only. Do not send HTML, an executable SVG, or a raw pairing link.
  const size = qr.getModuleCount()
  const matrix = []
  for (let y = 0; y < size; ++y) {
    let line = ''
    for (let x = 0; x < size; ++x) line += qr.isDark(y, x) ? '1' : '0'
    matrix.push(line)
  }
  return matrix
}

function publicOrigin(value) {
  try {
    const u = new URL(value)
    if (u.protocol === 'https:' && u.href === u.origin + '/') return u.origin
  } catch {}
  return ''
}
function quickView(value) {
  if (!['off', 'starting', 'downloading', 'registered', 'reconnecting', 'failed'].includes(value?.phase)) return null
  const origin = publicOrigin(value.url)
  return { phase: value.phase, reached: value.reached === true, error: label(value.error),
    fixed: value.fixed === true, encrypted: value.encrypted === true, port: Number(value.port) || 0,
    url: value.fixed === true ? origin : /^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com$/.test(origin) ? origin : '' }
}
function relayView(r, local, tracking) {
  if (!r?.supported) return null
  const activity = local && r.canManageDevices && tracking && rows(r.pairingActivity).find(d => d.setupId === tracking)
  return {
    configured: !!r.configured, enabled: !!r.enabled, phase: label(r.phase),
    publicUrl: r.configured ? publicOrigin(r.publicUrl) : '',
    expiresAt: Number(r.expiresAt) || 0, monthly: r.quotaPeriod === 'month',
    used: Number.isSafeInteger(r.daily?.usedBytes) ? r.daily.usedBytes : null, encrypted: !!r.e2ee?.enabled,
    encryptedAllowed: r.e2ee?.allowed !== false, deviceCount: Number(r.e2ee?.deviceCount) || 0,
    canManageDevices: !!(local && r.canManageDevices), legacy: !!r.legacyAvailable,
    progress: activity ? activity.firstPublicAccessAt ? 'reached' : 'paired' : '',
    canImport: !!(local && r.activationImport && r.canPairLocally),
    pending: local && r.activationRequest?.phase === 'pending' ? {
      id: label(r.activationRequest.id), expires: Number(r.activationRequest.expiresAt) || 0,
    } : null,
  }
}

function versionView(state, pluginVersion) {
  const latest = state?.latest
  return {
    pluginVersion: label(pluginVersion), gatewayVersion: label(state?.version),
    latest: { version: label(latest?.version), checkedAt: Number(latest?.checkedAt) || 0,
      error: !!latest?.error, newer: latest?.newer === true && !!latest.version },
  }
}

function deviceKind(d) {
  if (d.kind === 'app') return 'app'
  return /Android|iPhone|iPad|HarmonyOS|Mobile/i.test(d.ua || '') ? 'mobileWeb' : 'desktopWeb'
}
function deviceName(d, key, model) {
  const custom = /^(?:新手机|我的设备|局域网配对设备|Android 手机|Android phone)$/.test(key) ? '' : key
  return label(d.note || custom || model || key)
    || (d.kind !== 'app' ? deviceKind(d) === 'mobileWeb' ? '手机浏览器' : '电脑浏览器'
      : /HarmonyOS/i.test(d.ua) ? 'HarmonyOS 设备' : /iPhone|iPad/i.test(d.ua) ? 'iOS 设备' : 'Android 设备')
}
function phoneList(state, session) {
  const keys = rows(state.deviceKeys?.entries)
  const seen = new Set()
  const clients = rows(state.devices).filter(d => {
    if (!['app', 'web', 'browser'].includes(d.kind) || !(d.requests > (d.authFailures || 0))) return false
    // Unmarked page loads, admin traffic and probes are not remote clients.
    if (d.kind === 'browser' && !(d.clientId && (d.channels?.host || d.channels?.mux))) return false
    return true
  })
  // A new gateway's id is the exact disconnect target, including its grant.
  // Only older gateways used clientId to coalesce routes of one phone.
  const rowId = d => d.authType ? d.id : d.clientId || d.id
  const models = new Map()
  const matched = session && clients.find(d => d.clientId && d.pairSession === session && d.online && d.kind !== 'browser')
  for (const d of clients) {
    if (d.kind === 'app' && d.clientId && d.model && !models.has(rowId(d))) models.set(rowId(d), label(d.model))
  }
  return clients.filter(d => {
    const id = rowId(d)
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  }).map(d => {
    let model = ''
    if (d.kind === 'app') {
      model = models.get(rowId(d)) || label(d.model)
      if (!model) {
        const legacy = /Android [^;()]{1,32};\s*([\p{L}\p{N} ._+/-]{2,64}) Build\//u.exec(String(d.ua || '').slice(0, 256))?.[1]?.trim()
        if (legacy && !/^(?:unknown|generic|sdk|K)$/i.test(legacy)) model = legacy
      }
    }
    const key = !d.authType || d.authType === 'device' ? keys.find(k => k.id && k.id === d.credentialId) : null
    const authType = connectionAuth(d)
    return { id: d.id, ip: label(d.ip), online: !!d.online, lastSeen: Number(d.lastSeen) || 0,
      firstSeen: Number(d.firstSeen) || 0, requests: Number(d.requests) || 0, failures: Number(d.authFailures) || 0,
      ...(authType && { authType }), keyId: key?.id || '', realtime: !!(d.channels?.host || d.channels?.mux),
      ...(matched && rowId(matched) === rowId(d) ? { justPaired: true } : {}),
      name: deviceName(d, key?.note, model), kind: deviceKind(d), note: label(d.note), model }
  })
}

function confirmed(input) {
  if (input.confirm !== true) failure('CONFIRM_REQUIRED')
}
function manualHost(value) {
  if (typeof value !== 'string' || value.length > 253 || !/^[a-z0-9.-]+$/i.test(value)) return false
  if (isIPv4(value)) return ipv4(value)
  if (value.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) return false
  // Reject numeric aliases (e.g. 127.1), URL syntax, and loopback names.
  try { return !/(^|\.)localhost$/i.test(value) && new URL('http://' + value).hostname === value.toLowerCase() }
  catch { return false }
}
function keyView(k) {
  return { id: k.id, note: label(k.note), readOnly: !!k.hostStateReadOnly, ...(k.expiresAt ? { expiresAt: k.expiresAt } : {}), lastUsed: Number(k.lastUsedAt) || 0 }
}
async function keyAction(input, state, proxyGateway) {
  const { action } = input
  const dedicated = !!state.deviceKeys?.enabled
  if (dedicated !== input.dedicated) failure('MODE_CHANGED', 409)
  const key = rows(state.deviceKeys?.entries).find(k => k.id && k.id === input.id)
  if (dedicated && key?.expiresAt && key.expiresAt <= Date.now() && ['copyAccess','rotateKey'].includes(action)) failure('KEY_EXPIRED', 409)
  if (action === 'copyAccess') {
    confirmed(input)
    const credential = dedicated ? key?.token : state.token
    if (!credential || (!dedicated && input.id)) failure('KEY_REQUIRED', 409)
    return { credential }
  }
  let path, body
  if (action === 'keyMode') {
    confirmed(input)
    if (typeof input.enabled !== 'boolean' || input.enabled === dedicated) failure('MODE_CHANGED', 409)
    path = 'device-keys/mode'
    body = { enabled: input.enabled }
  } else if (action === 'rotateShared') {
    confirmed(input)
    if (dedicated || state.tokenFromEnv) failure('MODE_CHANGED', 409)
    path = 'token/rotate'
    body = {}
  } else {
    if (!dedicated) failure('MODE_CHANGED', 409)
    if (!key && action !== 'createKey') failure('KEY_REQUIRED', 409)
    if (action === 'createKey' || action === 'keyNote') {
      if (typeof input.name !== 'string') failure('INVALID_NAME')
      const note = input.name.trim().slice(0, 40)
      if (action === 'createKey' && input.days !== undefined && (!Number.isInteger(input.days) || input.days < 1 || input.days > 365)) failure('INVALID_ACTION')
      path = action === 'createKey' ? 'device-keys/create' : 'device-keys/note'
      body = action === 'createKey' ? { note: note || '新手机', hostStateReadOnly: input.readOnly === true, ...(input.days ? { days: input.days } : {}) } : { id: key.id, note }
    } else if (action === 'keyAccess') {
      confirmed(input)
      if (typeof input.readOnly !== 'boolean') failure('INVALID_ACTION')
      path = 'device-keys/host-state-access'
      body = { id: key.id, readOnly: input.readOnly }
    } else {
      confirmed(input)
      path = action === 'rotateKey' ? 'device-keys/rotate' : 'device-keys/revoke'
      body = { id: key.id }
    }
  }
  const result = await proxyGateway('/admin/api/' + path, 'POST', JSON.stringify(body))
  if (![200, 201].includes(result?.status) || !result.json?.ok) failure('KEY_UPDATE_FAILED', 409)
  return action === 'createKey' ? { key: keyView(result.json.entry) } : {}
}

async function relayAdministration(input, proxyGateway) {
  const { action } = input
  const devices = ['relayDevices', 'createEncrypted', 'revokeEncrypted', 'enableEncrypted', 'rotateIdentity'].includes(action)
  if (action !== 'relayDevices') confirmed(input)
  let body
  if (action === 'importLegacy') body = { action: 'import' }
  if (action === 'importFile') {
    const file = input.file
    if (file?.type !== 'dsh-remote-relay-activation' || file.version !== 1 || !Number.isSafeInteger(file.expiresAt)
      || !/^dsra_[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/.test(file.code)) failure('INVALID_FILE')
    if (file.expiresAt <= Date.now()) failure('FILE_EXPIRED', 409)
    body = { action: 'activate-file', activation: { type: file.type, version: 1, code: file.code, expiresAt: file.expiresAt } }
  }
  if (action === 'approveFile' || action === 'rejectFile') {
    if (!/^[a-f0-9]{32}$/.test(input.id)) failure('INVALID_ACTION')
    body = { action: action === 'approveFile' ? 'approve-activation' : 'reject-activation', requestId: input.id }
  }
  if (action === 'createEncrypted') {
    if (!Number.isInteger(input.days) || input.days < 1 || input.days > 30 || !label(input.name).trim()) failure('INVALID_ACTION')
    body = { action: 'create-device', label: label(input.name).trim(), days: input.days }
  }
  if (action === 'revokeEncrypted') {
    if (!/^[a-f0-9]{32}$/.test(input.id)) failure('INVALID_ACTION')
    body = { action: 'revoke-device', id: input.id }
  }
  if (action === 'enableEncrypted') body = { action: 'enable-encryption' }
  if (action === 'rotateIdentity') body = { action: 'rotate-identity', confirm: 'REPAIR_ALL_DEVICES' }
  const result = await proxyGateway(devices ? '/admin/api/relay/e2ee' : '/admin/api/relay',
    body ? 'POST' : 'GET', body ? JSON.stringify(body) : '')
  if (result?.status !== 200 || !result.json?.supported) failure('RELAY_FAILED', 502)
  if (!devices) return {}
  const view = { devices: rows(result.json.devices).map(d => ({
    id: d.id, name: label(d.label), active: !!d.active, expires: Number(d.expiresAt) || 0,
    revoked: !!d.revokedAt, used: !!d.firstPublicAccessAt,
  })) }
  // Only return the one-time download in the response to an explicit create.
  if (action === 'createEncrypted') {
    const p = result.json.pairing
    if (!p?.deviceSecret || !p.routeToken || !/^[a-f0-9]{32}$/.test(p.deviceId)) failure('RELAY_FAILED', 502)
    view.pairing = { protocol: p.protocol, hostname: p.hostname, certificate: p.certificate, fingerprint: p.fingerprint,
      relayUrl: p.relayUrl, routeToken: p.routeToken, deviceId: p.deviceId, deviceSecret: p.deviceSecret,
      expiresAt: p.expiresAt, publicKeyHash: p.publicKeyHash, label: p.label }
  }
  return view
}

const treeRoles = ['manager', 'personal', 'limited']
const treeTag = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
const positive = n => Number.isSafeInteger(n) && n > 0
function treeDevice({ id, name, role, scope, roleVersion, roleSeq, roleConflict, roleSuspended }) {
  const row = { id, name, role, scope }
  if (roleVersion !== undefined) {
    if (!treeTag(roleVersion)) failure('INVALID_TREE')
    row.roleVersion = roleVersion
  }
  if (positive(roleSeq)) row.roleSeq = roleSeq
  if (roleSuspended === true) row.roleSuspended = true
  if (roleConflict !== undefined) {
    if (!Array.isArray(roleConflict)) failure('INVALID_TREE')
    row.roleConflict = roleConflict.map(item => {
      if (!treeRoles.includes(item?.role) || item.role === 'limited' && !treeTag(item.scope)) failure('INVALID_TREE')
      return { role: item.role, ...(item.role === 'limited' ? { scope: item.scope } : {}) }
    })
  }
  return row
}
// Keep missing fields compatible with the previous gateway. Explicitly invalid
// limits must not fall back to the legacy offer on the confirmation screen.
function treeQuote({ currency, priceCents, maxHosts, maxInitialPeriods }) {
  return {
    currency: currency === 'CNY' ? currency : '',
    priceCents: positive(priceCents) ? priceCents : 0,
    maxHosts: positive(maxHosts) ? maxHosts : 0,
    maxInitialPeriods: positive(maxInitialPeriods) ? maxInitialPeriods : 0,
  }
}

// The desktop acts as the local owner. Signed controller traffic and encrypted
// replication stay on the gateway. A normal refresh never returns a credential.
async function ownerTree(input, proxyGateway) {
  const fields = new Map([
    ['sync', []], ['create', ['name', 'wallet', 'cloud']], ['prepare', ['name']],
    ['approve', ['request']], ['accept', ['response']],
    ['exportKit', []], ['restoreKit', ['archive','key']], ['prepareMove', []],
    ['reviewMove', ['response']], ['finishMove', ['response']],
    ['pairStatus', ['id']], ['decidePair', ['id', 'device', 'role', 'defaultRole']], ['setRole', ['id', 'role']], ['invite', []], ['backup', []],
    ['decideRelayUpgrade', ['id','decision']],
    ['rename', ['name', 'target', 'id', 'account']], ['cloud', ['enabled']], ['revoke', ['id']],
    ['checkout', ['id', 'service', 'months']],
    ['linkRelay', ['id', 'service']], ['addRelayHost', ['id', 'service']], ['removeRelayHost', ['service', 'seat']],
    ['refresh', []], ['buy', ['targets', 'need']], ['cancel', []], ['check', ['trade']],
  ])
  const action = input.operation
  if (!fields.has(action)) failure('INVALID_ACTION')
  if (!['sync', 'refresh', 'pairStatus'].includes(action)) confirmed(input)
  const payload = { action }
  for (const key of fields.get(action)) {
    const value = input[key]
    if (value === undefined && (action === 'create' || key === 'defaultRole' || (action === 'rename' && key !== 'name'))) continue
    if (key === 'targets') {
      if (!Array.isArray(value) || !value.length || value.length > 48) failure('INVALID_TARGET')
      payload.targets = value.map(item => {
        if (typeof item?.id !== 'string' || !Number.isInteger(item.count) || item.count < 1 || item.count > 3) failure('INVALID_TARGET')
        if (item.service !== undefined && (typeof item.service !== 'string' || (item.service && !/^[a-f0-9]{16}$/.test(item.service)))) failure('INVALID_TARGET')
        return { id: item.id, count: item.count, ...(item.service !== undefined ? { service: item.service } : {}) }
      })
    } else {
      if (key === 'months' ? !positive(value) : key === 'need' ? !Number.isInteger(value) || value < 0 || value > 3 :
          ['cloud', 'enabled'].includes(key) ? typeof value !== 'boolean' : typeof value !== 'string') failure('INVALID_ACTION')
      payload[key] = value
    }
  }
  if (action === 'setRole') {
    if (!treeRoles.includes(payload.role)) failure('INVALID_ROLE')
    for (const key of ['account', 'host', 'expectedRoleVersion']) {
      if (input[key] === undefined) continue
      if (!treeTag(input[key])) failure('INVALID_ACTION')
      payload[key] = input[key]
    }
    if (input.resolveConflict !== undefined) {
      if (input.resolveConflict !== true || !payload.expectedRoleVersion) failure('INVALID_ACTION')
      payload.resolveConflict = true
    }
  }
  if (action === 'checkout') {
    if (input.quote !== undefined) {
      const quote = treeQuote(input.quote || {})
      if (!quote.currency || !quote.maxHosts || !quote.priceCents || !quote.maxInitialPeriods ||
          !Number.isSafeInteger(quote.priceCents * quote.maxInitialPeriods)) failure('INVALID_ACTION')
      payload.quote = quote
    }
    if (payload.months > (payload.quote?.maxInitialPeriods ?? 3)) failure('INVALID_ACTION')
  }
  const body = JSON.stringify(payload)
  if (Buffer.byteLength(body) > 350000) failure('INVALID_ACTION')
  const result = await proxyGateway('/admin/api/tree', 'POST', body)
  if (result?.status === 404 || result?.status === 405) failure('TREE_UNSUPPORTED', 409)
  const v = result?.json
  if (result?.status !== 200 || !v) {
    const code = v?.code || v?.error
    failure(/^[A-Z_]{2,48}$/.test(code || '') ? code : 'GATEWAY_UNAVAILABLE', result?.status || 503)
  }
  const roster = v.roster && Number.isInteger(v.roster.computers) && Number.isInteger(v.roster.controllers)
    ? { computers: v.roster.computers, controllers: v.roster.controllers,
      soleComputer: v.roster.computers === 1, soleController: v.roster.controllers === 1 } : undefined
  if (action === 'pairStatus' || action === 'decidePair') {
    const { id, device, status, name, known, role, join } = v
    if (id !== input.id || !['ready','waiting','denied','joining','approved','received'].includes(status)) failure('INVALID_TREE')
    return { pair: { id, device, status, name: label(name), known, role, join, upgrade: v.upgrade === true, roster } }
  }
  if (action === 'checkout') {
    if (!/^R[A-F0-9]{16}$/.test(v.order?.id) || !/^[\w-]{43}$/.test(v.order?.ticket)) failure('INVALID_TREE')
    return { order: { id: v.order.id, ticket: v.order.ticket } }
  }
  if (action === 'exportKit') {
    if (!/^dtb1\.[\w-]+$/.test(v.archive) || !/^dtk1\.[\w-]{43}$/.test(v.key)) failure('INVALID_TREE')
    return { archive: v.archive, key: v.key }
  }
  if (action === 'reviewMove') {
    if (!/^[a-f0-9]{32}$/.test(v.target) || !Array.isArray(v.hosts)) failure('INVALID_TREE')
    return { target: v.target, hosts: v.hosts.map(name => label(name)) }
  }
  const output = new Map([['prepareMove', 'request'], ['invite', 'code'], ['backup', 'wallet'], ['prepare', 'request'], ['approve', 'response']]).get(action)
  if (output) {
    if (typeof v[output] !== 'string' || !v[output] || (action === 'invite' && !/^\d{12}$/.test(v.code))) failure('INVALID_TREE')
    return { result: v[output] }
  }
  if (v.configured === false) return { tree: { configured: false, roster } }
  if (!v.configured || !v.billing || !Array.isArray(v.hosts) || !Array.isArray(v.devices)) failure('INVALID_TREE')
  const { known, closed, available, error, orders, waiting, hosts } = v.billing
  const offer = treeQuote({ currency: 'CNY', priceCents: 500, maxHosts: 3, maxInitialPeriods: 3, ...v.billing })
  const url = waiting?.url
  if (url && !/^https:\/\/ifdian\.net\/order\/create\?/.test(url)) failure('INVALID_TREE')
  return { tree: {
    configured: true, account: v.account, host: v.host, cloud: v.cloud, roster,
    name: v.name, canRename: v.canRename === true,
    ...(v.upgrade&&typeof v.upgrade.id==='string'&&typeof v.upgrade.device==='string'&&typeof v.upgrade.target==='string'?
      {upgrade:{id:v.upgrade.id,device:v.upgrade.device,target:v.upgrade.target,until:v.upgrade.until,
        phone:label(v.upgrade.phone),computer:label(v.upgrade.computer)}}:{}),
    devices: v.devices.map(treeDevice),
    hosts: v.hosts.map(({ id, name, urls, cloud, autoName }) => ({ id, name, urls, cloud, autoName })),
    billing: {
      known, closed, available, error, maxHosts: offer.maxHosts,
      ...(v.billing.manual ? { manual: true, ...offer, applications: rows(v.billing.applications).map(({id,service,host,months,status}) => ({id,service,host,months,status})) } : {}),
      treeReady: v.billing.treeReady === true,
      services: rows(v.billing.services).map(({id, active, pending, expiresAt, plan, seats, renewable, usedBytes, maxHosts}) => ({
        ...(v.billing.manual ? {renewable,usedBytes} : {}),
        maxHosts: maxHosts === undefined ? offer.maxHosts : positive(maxHosts) ? maxHosts : 0,
        id, active, pending, expiresAt, plan, seats: rows(seats).map(({id, host, pending}) => ({id, host, pending})),
      })),
      waiting: waiting && { count: waiting.count, paid: waiting.paid, ids: waiting.ids, url },
      orders: rows(orders).map(({ trade, units }) => ({ trade, units })),
      hosts: rows(hosts).map(({ id, legacy, count, capacity, expiresAt, pending, active, service, linkable }) =>
        ({ id, legacy, count, capacity, expiresAt, pending, ...(service ? {service, active} : {}), ...(linkable ? {linkable} : {}) })),
    },
  } }
}

export function createPhoneSettings({ proxyGateway, startGateway, stopGateway, gatewayRunning, portConfig, configureGatewayPort,
  pluginVersion, sponsor = createDesktopSponsor({ proxyGateway }), diagnoseLan = createLanDiagnostics() }) {
  let creating = false
  let changing = false
  return async (input, { local = false } = {}) => {
    const { action } = input || {}
    if (typeof action !== 'string') failure('INVALID_ACTION')
    if (['lanCheck', 'lanInspect', 'lanAllow'].includes(action)) {
      if (!local) failure('FORBIDDEN', 403)
      if (action !== 'lanCheck') confirmed(input)
      if (changing) failure('GATEWAY_BUSY', 409)
      changing = true
      try {
        return await diagnoseLan(input, portConfig?.(), async () => {
          const result = await proxyGateway('/admin/api/state', 'GET', '')
          return result?.status === 200 ? result.json : null
        })
      } finally { changing = false }
    }
    if (action === 'lanChoices') {
      if (!local) failure('FORBIDDEN', 403)
      const { instance, host, changes } = input
      const result = await proxyGateway('/admin/api/lan-choices', 'POST', JSON.stringify({ instance, host, changes }))
      if (result?.status !== 200 || !result.json?.ok) failure('SAVE_ADDRESS_FAILED', 409)
      return { lanOptions: result.json.lanOptions }
    }
    if (action === 'ownerTree') {
      if (!local) failure('FORBIDDEN', 403)
      return ownerTree(input, proxyGateway)
    }
    if (['quickStart', 'quickStop', 'quickPair', 'quickForget'].includes(action)) {
      if (!local) failure('FORBIDDEN', 403)
      if (action === 'quickStart') {
        confirmed(input)
        if (!(await gatewayRunning?.())?.running && !(await startGateway())?.ok) failure('START_FAILED', 503)
      }
      if (action === 'quickForget') confirmed(input)
      const command = { quickForget: 'forget', quickStart: 'start', quickStop: 'stop', quickPair: 'pair' }[action]
      const result = await proxyGateway('/admin/api/cloudflare', 'POST', JSON.stringify({
        action: command === 'start' && (input.fixed || input.encrypted) ? 'start-secure' : command,
        confirm: command === 'start' || command === 'forget',
        ...(command === 'start' ? { fixed: input.fixed === true, url: input.fixed ? input.url : undefined,
          port: input.fixed ? input.port : undefined, encrypted: input.encrypted === true } : {})
      }))
      if (result?.status !== 200) failure(['ADDRESS','POLICY','DEVICE_LIMIT','REVOKE_FAILED'].includes(result?.json?.error) ? result.json.error : 'QUICK_UNAVAILABLE', 409)
      if (command !== 'pair') return { cloudflare: quickView(result.json) }
      const { url, token, pairing } = result.json
      if (pairing && publicOrigin(url) === url && pairing.relayUrl === url + '/dsh/v1/encrypted') {
        return { url, matrix: encodeQr({ quickOrigin: url, encryptedPair: pairing }, '', [], []) }
      }
      if (input.encrypted || !/^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com$/.test(url) || !/^[\w-]{43}$/.test(token)) failure('QUICK_UNAVAILABLE', 409)
      return { url, matrix: encodeQr({ quickOrigin: url }, token, [], []) }
    }
    if ((action === 'sponsor/host' || input.bound) && !local) failure('FORBIDDEN', 403)
    if (action.startsWith('sponsor/')) return sponsor(action.slice(8), input)
    if (['importLegacy', 'importFile', 'approveFile', 'rejectFile', 'relayDevices', 'enableEncrypted',
      'createEncrypted', 'revokeEncrypted', 'rotateIdentity'].includes(action)) {
      if (!local) failure('FORBIDDEN', 403)
      return relayAdministration(input, proxyGateway)
    }
    if (action === 'sessionCreations') {
      if (!local) failure('FORBIDDEN', 403)
      const result = await proxyGateway('/admin/api/session-creations', 'GET', '')
      if (result?.status !== 200 || !result.json?.ok) failure('GATEWAY_UNAVAILABLE', 503)
      return { sessions: rows(result.json.sessions).slice(-128)
        .filter(row => typeof row?.sessionId === 'string' && typeof row.workspaceId === 'string')
        .map(({ sessionId, workspaceId }) => ({ sessionId, workspaceId })) }
    }
    if (action === 'usage') {
      const result = await proxyGateway('/admin/api/usage', 'GET', '')
      if (result?.status !== 200 || !result.json?.ok) failure('STATS_FAILED', 503)
      return { days: rows(result.json.days).slice(-7).map(({ date, total }) => ({
        date: label(date), input: Number(total?.input) || 0, output: Number(total?.output) || 0,
        read: Number(total?.cacheRead) || 0, written: Number(total?.cacheWrite) || 0, cost: Number(total?.cost) || 0,
      })) }
    }
    if (action === 'lan' || action === 'setLan') {
      const write = action === 'setLan'
      if (write && typeof input.enabled !== 'boolean') failure('INVALID_ACTION')
      const result = await proxyGateway('/admin/api/lan', write ? 'POST' : 'GET', write ? JSON.stringify({ enabled: input.enabled }) : '')
      if (result?.status !== 200 || !result.json?.ok) failure('LAN_FAILED', 409)
      const { enabled, expiresAt, code } = result.json
      return { enabled: !!enabled, expiresAt: Number(expiresAt) || 0,
        ...(write && input.enabled && enabled ? { passcode: label(code) } : {}) }
    }
    if (['start', 'stop', 'restart', 'setPort'].includes(action)) {
      if (action !== 'start' && input.confirm !== true) failure('CONFIRM_REQUIRED')
      if (changing) failure('GATEWAY_BUSY', 409)
      changing = true
      try {
        if (action === 'setPort') {
          const config = portConfig?.()
          if (!local || !config || config.locked) failure('PORT_LOCKED', 403)
          if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) failure('INVALID_PORT')
          if (config.port !== input.previous) failure('PORT_CHANGED', 409)
          const { status, body } = await configureGatewayPort(input.port)
          if (status !== 200 || !body.ok) failure('PORT_FAILED', 409)
          return { port: body.effectivePort, running: !!body.running }
        }
        if (action !== 'start' && !(await stopGateway())?.ok) failure('STOP_FAILED', 503)
        if (action !== 'stop' && !(await startGateway())?.ok) failure('START_FAILED', 503)
      } finally { changing = false }
      return {}
    }
    if (action === 'versions' || action === 'checkUpdates') {
      const result = await proxyGateway('/admin/api/updates', action === 'versions' ? 'GET' : 'POST', '')
      if (result?.status !== 200 || !result.json?.ok) failure('CHECK_FAILED', 503)
      return versionView(result.json, pluginVersion)
    }
    if (action === 'startup' || action === 'setStartup') {
      const write = action === 'setStartup'
      if (write && typeof input.enabled !== 'boolean') failure('INVALID_ACTION')
      const result = await proxyGateway('/admin/api/autostart', write ? 'POST' : 'GET', write ? JSON.stringify({ enabled: input.enabled }) : '')
      if (result?.status !== 200 || !result.json?.ok) failure('STARTUP_FAILED', 503)
      const { enabled, supported, code } = result.json
      return { enabled: !!enabled, supported: !!supported, problem: !!code, ...(code === 'STARTUP_FILES_MISSING' ? { repair: true } : {}) }
    }
    if (action === 'feedback') {
      const message = typeof input.message === 'string' ? input.message.trim() : ''
      const contact = typeof input.contact === 'string' ? input.contact.trim() : ''
      if (!message || message.length > 20000 || contact.length > 200) failure('INVALID_FEEDBACK')
      const result = await proxyGateway('/admin/api/feedback', 'POST', JSON.stringify({
        type: ['bug', 'suggestion'].includes(input.type) ? input.type : 'other', message, contact,
        appVersion: label(pluginVersion), includeDiagnostics: false, includeCrashLogs: false,
      }))
      if (result?.status === 429) failure('TRY_LATER', 429)
      if (result?.status === 504 || result?.json?.uncertain) failure('FEEDBACK_UNCERTAIN', 502)
      if (result?.status !== 200 || !result.json?.ok) failure('FEEDBACK_FAILED', 502)
      return {}
    }
    if (action === 'relayKey' || action === 'setRelay') {
      const enroll = action === 'relayKey'
      const key = typeof input.key === 'string' ? input.key.trim() : ''
      if (enroll && !/^dsrp_[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/.test(key)) failure('INVALID_KEY')
      if (!enroll && typeof input.enabled !== 'boolean') failure('INVALID_ACTION')
      const result = await proxyGateway('/admin/api/relay', 'POST', JSON.stringify(
        enroll ? { action: 'enroll', key } : { action: input.enabled ? 'enable' : 'disable' }))
      if (result?.status !== 200 || !result.json?.configured) failure('RELAY_FAILED', 502)
      return {}
    }
    const keyRequest = ['copyAccess', 'keyMode', 'rotateShared', 'createKey', 'keyNote', 'keyAccess', 'rotateKey', 'revokeKey'].includes(action)
    if (keyRequest && !local) failure('FORBIDDEN', 403)
    const records = ['accessLog', 'noteAccess', 'kickAccess'].includes(action)
    if (records && !local) failure('FORBIDDEN', 403)
    if (!keyRequest && !records && !['summary', 'pair', 'download', 'rename', 'disconnect'].includes(action)) failure('INVALID_ACTION')
    const config = portConfig?.()
    const settings = { local, configuredPort: config?.port, portLocked: !local || !config || config.locked }
    const [response, relay] = await Promise.all([
      proxyGateway('/admin/api/state', 'GET', ''),
      action === 'summary' ? proxyGateway('/admin/api/relay', 'GET', '') : null,
    ])
    const state = response?.json
    if (response?.status !== 200 || !state?.ok) {
      if (action !== 'summary') failure('GATEWAY_UNAVAILABLE', 503)
      const health = await gatewayRunning?.()
      return { ...settings, running: false, reachable: !!health?.running, authError: [401, 403].includes(response?.status),
        ...versionView(health, pluginVersion), application: sponsor.summary() }
    }
    if (keyRequest) return keyAction(input, state, proxyGateway)
    if (records) {
      const entries = rows(state.devices).filter(d => typeof d.id === 'string' && d.id)
      if (action === 'accessLog') return { entries: entries.map(d => ({
        id: d.id, ip: label(d.ip), note: label(d.note), kind: label(d.kind), authType: connectionAuth(d), online: !!d.online,
        lastSeen: Number(d.lastSeen) || 0, requests: Number(d.requests) || 0,
        failures: Number(d.authFailures) || 0, ua: typeof d.ua === 'string' ? d.ua.slice(0, 400) : '',
        mux: !!d.channels?.mux, host: !!d.channels?.host,
      })) }
      const item = entries.find(d => d.id === input.id)
      if (!item) failure('DEVICE_NOT_FOUND', 409)
      const kick = action === 'kickAccess'
      if (kick) {
        confirmed(input)
        if (!item.online || item.kind === 'admin') failure('FORBIDDEN', 403)
      } else if (typeof input.name !== 'string') failure('INVALID_NAME')
      const result = await proxyGateway(kick ? '/admin/api/kick' : '/admin/api/note', 'POST',
        JSON.stringify(kick ? { ip: item.id } : { id: item.id, ip: item.ip, name: input.name.trim().slice(0, 40) }))
      if (result?.status !== 200) failure('DEVICE_UPDATE_FAILED', 502)
      return {}
    }
    const session = typeof input.session === 'string' && /^[a-f0-9]{32}$/.test(input.session) ? input.session : ''
    const devices = phoneList(state, session)
    if (action === 'rename' || action === 'disconnect') {
      const device = devices.find(d => d.id === input.id)
      if (!device) failure('DEVICE_NOT_FOUND', 409)
      const rename = action === 'rename'
      if (rename && typeof input.name !== 'string') failure('INVALID_NAME')
      const result = await proxyGateway('/admin/api/' + (rename ? 'note' : 'kick'), 'POST',
        JSON.stringify(rename ? { ip: device.ip, id: device.id, name: input.name.trim().slice(0, 40) } : { ip: device.id }))
      if (result?.status !== 200) failure('DEVICE_UPDATE_FAILED', 502)
      return {}
    }
    const options = local && Array.isArray(state.lanOptions) ? state.lanOptions.filter(o => manualHost(o?.ip)).map(o => ({
      ip: o.ip.toLowerCase(), kind: label(o.kind), recommended: !!o.recommended, enabled: !!o.enabled, custom: !!o.custom,
    })) : null
    const ips = [...new Set(rows(state.lanIPs).filter(manualHost).map(ip => ip.toLowerCase()))].sort((a,b) => Number(a.startsWith('169.254.')) - Number(b.startsWith('169.254.')))
    const dedicated = !!state.deviceKeys?.enabled
    const tracking = local && typeof input.tracking === 'string' && /^[a-f0-9]{32}$/.test(input.tracking) ? input.tracking : ''
    if (action === 'summary') {
      return {
        ...settings, ...versionView(state, pluginVersion), uptime: Number(state.uptimeSec) || 0,
        sharedLocked: !!state.tokenFromEnv, keysSupported: !!state.deviceKeys?.supported,
        runtime: { requests: Number(state.totalRequests) || 0, failures: Number(state.authFailures) || 0,
          platform: label(state.platform), mux: !!state.events?.mux?.connected, host: !!state.events?.host?.connected },
        running: true, instance: instanceOf(state), hostname: label(state.hostname), host: label(state.host), port: Number(state.port),
        quickPair: state.capabilities?.pairingSession === 1,
        personalPair: local && state.capabilities?.personalPair === 1,
        ...(local ? { cloudflare: quickView(state.cloudflare) } : {}),
        localOnly: loopback(state.host), ips: options ? options.map(o => o.ip) : ips, ...(options ? { lanOptions: options } : {}), devices, dedicated, upstream: state.upstream?.reachable,
        keys: dedicated ? rows(state.deviceKeys.entries).map(keyView) : [],
        ...(local && !dedicated ? { inactiveKeys: rows(state.deviceKeys?.entries).map(keyView) } : {}),
        relay: relayView(relay?.json, local, tracking), application: sponsor.summary(),
      }
    }
    if (loopback(state.host)) failure('LOCAL_ONLY', 409)
    // Local gateway policy is dynamic. Do not freeze its defaults into a phone-side denylist.
    const off = new Set(options?.filter(o => !o.enabled && (o.custom || !rows(input.manual).includes(o.ip))).map(o => o.ip))
    const excluded = [...new Set(rows(input.excluded).filter(ip => ipv4(ip) && !off.has(ip)))]
    if (excluded.length > 128) failure('QR_CAPACITY', 409)
    const manual = rows(input.manual)
    if (manual.length > 32 || !manual.every(manualHost)) failure('INVALID_HOST')
    const addresses = [...new Set([...ips, ...manual.map(ip => ip.toLowerCase())])].filter(ip => !off.has(ip) && !rows(input.excluded).includes(ip))
      .sort((a, b) => Number(a.startsWith('169.254.')) - Number(b.startsWith('169.254.')))
    if (!addresses.length) failure('NO_ADDRESS', 409)
    if (action === 'download') {
      const ip = input.ip === undefined ? downloadHost(addresses) : input.ip
      if (!addresses.includes(ip)) failure('NO_ADDRESS', 409)
      return { matrix: encodeQr(state, '', [ip], [], true), ips: addresses, downloadHost: ip }
    }
    if (dedicated !== input.dedicated) failure('MODE_CHANGED', 409)
    if (input.personal === true) {
      if (!local || state.capabilities?.personalPair !== 1) failure('FORBIDDEN', 403)
      const lan = addresses.filter(ip => ipv4(ip) && /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip))
      if (!lan.length) failure('NO_ADDRESS', 409)
      const result = await proxyGateway('/admin/api/tree', 'POST', JSON.stringify({ action: 'beginPair' }))
      const pair = result?.json
      if (result?.status !== 200 || !/^[\w-]{22}$/.test(pair?.id) || !/^[\w-]{43}$/.test(pair.ticket) ||
          !/^[a-f0-9]{32}$/.test(pair.host) || !/^[\w-]{87}$/.test(pair.pin)) failure('TREE_UNSUPPORTED', 409)
      return { matrix: encodeQr({ ...state, personalPair: pair }, '', lan, excluded, false, tracking, session),
        ips: addresses, pairId: pair.id, relayUrl: publicOrigin(state.pairingRelay?.publicUrl) }
    }
    let token = state.token, keyId = '', remaining = 0
    if (dedicated) {
      let key = rows(state.deviceKeys.entries).find(k => k.id === input.keyId)
      if (input.reserve === true && !key) {
        if (!session || state.capabilities?.pairingSession !== 1 || input.create) failure('MODE_CHANGED', 409)
        const result = await proxyGateway('/admin/api/device-keys/reserve', 'POST', JSON.stringify({ session, id: input.keyId }))
        if (result?.status !== 200 || !result.json?.entry?.id || !result.json.entry.token) failure('CREATE_FAILED', 409)
        key = result.json.entry
        remaining = Math.min(120000, Number(key.remaining))
        if (!(remaining > 0)) failure('CREATE_FAILED', 409)
      } else if (input.create === true) {
        if (creating) failure('DEVICE_BUSY', 409)
        creating = true
        try {
          const result = await proxyGateway('/admin/api/device-keys/create', 'POST',
            JSON.stringify({ note: label(input.name).trim() || '新手机' }))
          if (result?.status !== 201) failure('CREATE_FAILED', 409)
          key = result.json.entry
        } finally { creating = false }
      }
      if (!key) failure('KEY_REQUIRED', 409)
      if (key.expiresAt && key.expiresAt <= Date.now()) failure('KEY_EXPIRED', 409)
      token = key.token
      keyId = key.id
    }
    if (!token) failure('GATEWAY_UNAVAILABLE', 503)
    return { matrix: encodeQr(state, token, addresses, excluded, false, tracking, session), ips: addresses, keyId,
      ...(remaining ? { reserved: true, remaining } : {}),
      relayUrl: publicOrigin(state.pairingRelay?.publicUrl) }
  }
}
