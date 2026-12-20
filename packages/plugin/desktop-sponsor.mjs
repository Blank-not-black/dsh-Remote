// The portal's applicant API, scoped to a single local owner. No proxy URLs,
// arbitrary headers, query tokens, or operator APIs are accepted from the UI.
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const endpoint = 'https://relay-pilot.blankalwaysgoeson.site/sponsor/api/'
const fail = (code, status = 400) => { throw Object.assign(new Error(code), { code, status }) }
const credential = value => /^R[A-F0-9]{16}$/.test(value?.id) && /^[A-Za-z0-9_-]{43}$/.test(value?.token)
  ? { id: value.id, token: value.token } : null
const allowed = new Set(['status', 'config', 'begin', 'restore', 'submit', 'payment', 'renew', 'activate',
  'messages', 'read', 'send', 'previous', 'backup', 'addon', 'parent'])
const limit = (n, max) => Number.isInteger(n) && n > 0 ? Math.min(n, max) : 0
function contactEmail(value) {
  const email = typeof value === 'string' ? value.trim() : ''
  if (email.length > 254 || !/^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(email)) fail('INVALID_EMAIL')
  return email
}
function catalog(value) {
  return {
    accepting: value.accepting === true, priceCents: limit(value.priceCents, 1000000),
    minimumYuan: Number(value.minimumYuan) || 0, serviceOrders: value.serviceOrders === true,
    maxPeriods: limit(value.maxInitialPeriods, 3) || 1, packSales: value.serviceOrders === true && value.packSales !== false,
  }
}
function choices(value) {
  const options = value.orderOptions
  return {
    renewable: !!value.renewable, renewalPending: options?.renewalPending === true,
    renewalPeriods: options ? limit(options.renewalPeriods, 3) : value.renewable ? 1 : 0,
    addPacks: limit(options?.addPacks, 2), addonPending: options?.addonPending === true,
  }
}
function project(value) {
  const { order } = value
  if (order && (!['open', 'renew', 'packs'].includes(order.kind) ||
    !Number.isSafeInteger(order.amountCents) || order.amountCents < 1 ||
    !Array.isArray(order.periods) || !order.periods.length || order.periods.length > 3)) fail('INVALID_RESPONSE', 502)
  return {
    id: value.id, status: value.status, unread: Number(value.unreadMessages) || 0,
    reservedUntil: Number(value.reservedUntil) || 0, expiresAt: Number(value.serviceExpiresAt || (order?.kind !== 'packs' && value.expiresAt)) || 0,
    ...choices(value), renewal: !!value.renewal, note: String(value.note || '').slice(0, 500),
    renewalDeadline: Number(value.renewalDeadline) || 0, serverTime: Number(value.serverTime) || 0,
    kind: order?.kind || (value.renewal ? 'renew' : 'open'),
    periods: order?.periods.map(p => ({ startsAt: Number(p.startsAt) || 0, expiresAt: Number(p.expiresAt) || 0, packs: limit(p.packs, 2) })) || [],
    amountCents: Number(order?.amountCents) || 0, email: String(value.email || '').slice(0, 254),
    contactSaved: value.contactSaved === true,
  }
}

// A pending order belongs to the original account and must keep its quote.
// Do not silently create one if the user clicked "view" on an outdated screen.
function orderPayload(action, input, config, available) {
  const addon = action === 'addon'
  const pending = !!(addon ? available?.addonPending : available?.renewalPending)
  if (pending !== (input.recover === true)) fail('ORDER_CHANGED', 409)
  // An existing order is looked up before validating a new selection.
  // An empty selection cannot reserve another month if that order just expired.
  if (pending) return { packs: [] }
  if (!config.accepting) fail('CLOSED', 409)
  if (input.priceCents !== undefined && input.priceCents !== config.priceCents) fail('ORDER_CHANGED', 409)
  if (input.serviceOrders !== undefined && input.serviceOrders !== config.serviceOrders) fail('ORDER_CHANGED', 409)
  if (!config.serviceOrders) {
    if (addon || input.packs !== undefined) fail('ORDER_CHANGED', 409)
    return {}
  }
  const packs = input.packs === undefined ? [0] : input.packs
  const maxPeriods = addon ? 1 : action === 'renew' ? available.renewalPeriods : config.maxPeriods
  if (!Array.isArray(packs) || !packs.length || packs.length > maxPeriods ||
    Array.from(packs).some(n => !Number.isInteger(n) || n < (addon ? 1 : 0) || n > (addon ? available.addPacks : 2)))
    fail('INVALID_PACK_SELECTION', 400)
  if (!config.packSales && (addon || packs.some(n => n > 0))) fail('PACK_SALES_CLOSED', 409)
  return { packs }
}


export function createDesktopSponsor({ proxyGateway, request = fetch, directory = join(homedir(), '.dsh-remote') }) {
  const path = join(directory, 'desktop-sponsor.json')
  let busy = false, cached = null, linked = null
  function load() {
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8'))
      if (!credential(saved.current)) fail('STORAGE_ERROR', 500)
      return { current: credential(saved.current), root: credential(saved.root), previous: credential(saved.previous),
        draftEmail: typeof saved.draftEmail === 'string' ? saved.draftEmail.slice(0, 254) : '',
        previousRoot: credential(saved.previousRoot), parent: credential(saved.parent), previousParent: credential(saved.previousParent) }
    } catch (error) {
      if (error.code === 'ENOENT') return {}
      fail('STORAGE_ERROR', 500)
    }
  }
  function save(state) {
    const tmp = path + '.' + randomUUID()
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFileSync(tmp, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
      renameSync(tmp, path)
      cached = null
    } catch {
      try { unlinkSync(tmp) } catch {}
      fail('STORAGE_ERROR', 500)
    }
  }
  async function api(auth, suffix, body) {
    const target = endpoint + (auth ? 'applications/' + auth.id : '') + suffix
    const response = await request(target, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: AbortSignal.timeout(12000),
      headers: { ...(auth ? { authorization: 'Bearer ' + auth.token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    }).catch(() => fail('SERVICE_OFFLINE', 502))
    if (response.ok && suffix === '/qr') {
      if (!response.headers.get('content-type')?.startsWith('image/png')) fail('INVALID_RESPONSE', 502)
      const data = Buffer.from(await response.arrayBuffer())
      if (data.length > 2048 * 1024 || !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) fail('INVALID_RESPONSE', 502)
      return { image: 'data:image/png;base64,' + data.toString('base64') }
    }
    const value = await response.json().catch(() => fail('INVALID_RESPONSE', 502))
    if (!response.ok) fail(value.error || 'SERVICE_ERROR', response.status)
    return value
  }
  async function status(state) {
    const { current, previous, root } = state
    if (!current) return { application: null }
    const result = await api(current, '')
    if (result.id !== current.id) fail('INVALID_RESPONSE', 502)
    const application = project(result)
    application.previous = previous?.id
    application.parent = state.parent?.id
    if (state.bound) {
      application.bound = state.bound
      application.email = ''
      return { application }
    }
    if (state.draftEmail && application.status === 'draft' && !application.contactSaved) application.email = state.draftEmail
    if (root && root.id !== current.id) {
      application.inbox = root.id
      const original = await api(root, '').catch(() => null)
      application.inboxUnread = Number(original?.unreadMessages) || 0
    }
    cached = application
    return { application }
  }
  async function run(action, input) {
    if (action === 'host') {
      const response = await proxyGateway('/admin/api/relay', 'POST', JSON.stringify({ action: 'host-billing' }))
      const auth = response?.json
      if (response?.status !== 200 || !/^R[A-F0-9]{16}$/.test(auth?.id) || !/^hr1\.[A-Za-z0-9_-]{43}$/.test(auth?.token))
        fail(['HOST_APPLICATION_UNAVAILABLE', 'HOST_PROOF_INVALID', 'TRY_LATER'].includes(auth?.error) ? auth.error : 'HOST_BILLING_UNAVAILABLE', 409)
      // The renderer only receives an opaque local reference. Never replace an
      // existing applicant login, even if it belongs to a different host.
      const next = { current: { id: auth.id, token: auth.token }, bound: randomUUID(), until: Date.now() + 30 * 60000 }
      const result = await status(next)
      linked = next
      return result
    }
    if (!allowed.has(action)) fail('INVALID_ACTION')
    if (input.bound && (!linked || linked.bound !== input.bound || linked.until <= Date.now())) fail('HOST_SESSION_EXPIRED', 409)
    if (input.bound && !['status', 'config', 'renew', 'addon', 'parent', 'payment', 'submit'].includes(action))
      fail('INVALID_ACTION')
    const state = input.bound ? linked : load()
    const { current, root, previous } = state
    if (action === 'status') return status(state)
    if (action === 'config') return catalog(await api(null, 'config'))
    // Reject a stale form in another DSH tab before modifying the saved account.
    if ((input.id || '') !== (current?.id || '')) fail('APPLICATION_CHANGED', 409)
    if (action === 'restore') {
      const match = /^(R[A-F0-9]{16})\.([A-Za-z0-9_-]{43})$/.exec(String(input.code || '').trim())
      if (!match) fail('INVALID_CODE')
      const restored = { id: match[1], token: match[2] }
      const value = await api(restored, '')
      if (value.id !== restored.id) fail('INVALID_CODE')
      if (current?.id !== restored.id) save({ current: restored, root: restored, previous: current, previousRoot: root, previousParent: state.parent })
      return status(load())
    }
    if (['begin', 'renew', 'addon'].includes(action)) {
      const related = action !== 'begin'
      if (related && !current) fail('NEED_APPLICATION')
      let available
      if (current) {
        const saved = await api(current, '')
        if (saved.id !== current.id) fail('APPLICATION_CHANGED', 409)
        available = choices(saved)
        if (!related && (!['expired', 'rejected', 'revoked'].includes(saved.status) || saved.renewable))
          fail('APPLICATION_CHANGED', 409)
        if (action === 'renew' && !available.renewable && !available.renewalPending) fail('RENEWAL_UNAVAILABLE', 409)
        if (action === 'addon' && !available.addPacks && !available.addonPending) fail('PACK_WINDOW_CLOSED', 409)
      }
      const config = catalog(await api(null, 'config'))
      const payload = orderPayload(action, input, config, available)
      const route = action === 'addon' ? '/add-packs' : related ? '/renew' : 'applications'
      const result = await api(related ? current : null, route, payload)
      if (state.bound) {
        if (state.parent || !/^R[A-F0-9]{16}$/.test(result?.id) || result.id === current.id || result.token !== current.token)
          fail('INVALID_RESPONSE', 502)
        linked = { ...state, parent: current, current: { id: result.id, token: current.token } }
        return status(linked)
      }
      const created = credential(result)
      if (!created || created.id === current?.id) fail('INVALID_RESPONSE', 502)
      save({ current: created, previous: current, previousRoot: root, previousParent: state.parent,
        parent: related ? current : null, root: related ? root || current : created })
      return status(load())
    }
    if (!current) fail('NEED_APPLICATION', 409)
    if (action === 'previous' || action === 'parent') {
      const target = action === 'parent' ? state.parent : previous
      if (!target) fail('NEED_APPLICATION')
      if (state.bound) {
        linked = { ...state, current: target, parent: null }
        return status(linked)
      }
      save({ current: target, previous: current, previousRoot: root, previousParent: state.parent,
        parent: target.id === previous?.id ? state.previousParent : null,
        root: action === 'parent' ? root || target : state.previousRoot || (root?.id === current.id ? target : root) })
      return status(load())
    }
    // Optional user-initiated recovery backup, never part of a status response.
    if (action === 'backup') return { code: current.id + '.' + current.token }
    if (action === 'payment') {
      const start = Date.now()
      const detail = await api(current, '')
      const order = project(detail)
      if (order.id !== current.id || order.status !== 'draft' ||
        input.amountCents !== undefined && input.amountCents !== order.amountCents) fail('ORDER_CHANGED', 409)
      const end = Math.min(order.reservedUntil, order.renewalDeadline || Infinity)
      const validFor = end - (order.serverTime || start)
      if (validFor <= 0) fail('APPLICATION_EXPIRED', 409)
      const email = contactEmail(input.email)
      const config = await api(null, 'config')
      if (config.contactBeforePayment === true) {
        const result = await api(current, '/contact', { email })
        if (result.id !== current.id || result.status !== 'draft' || result.contactSaved !== true) fail('CONTACT_REQUIRED', 409)
      } else {
        // Pre-RC7 servers cannot store a contact on a draft. Keep an owner
        // draft with its credential. Host-only sessions never write contacts
        // into a different user's saved application.
        if (config.enabled !== true || typeof config.open !== 'boolean' || 'contactBeforePayment' in config ||
            'contactSaved' in detail) fail('CONTACT_REQUIRED', 409)
        if (!state.bound) save({ ...state, draftEmail: email })
      }
      const qr = await api(current, '/qr')
      const remaining = validFor - Math.max(0, Date.now() - start)
      if (remaining <= 0) fail('APPLICATION_EXPIRED', 409)
      return { ...qr, remaining, contactSaved: config.contactBeforePayment === true }
    }
    if (action === 'submit') {
      const email = contactEmail(input.email)
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(input.screenshot || '')) fail('INVALID_SCREENSHOT')
      const value = await api(current, '')
      if (value.id !== current.id || value.status !== 'draft') fail('APPLICATION_CHANGED', 409)
      if (value.order) project(value)
      const amount = value.order ? (value.order.amountCents / 100).toFixed(2) : String(input.amount || '')
      await api(current, '', { email, amount, screenshot: input.screenshot, notifyEmail: !!input.notifyEmail })
      if (state.draftEmail) {
        delete state.draftEmail
        save(state)
      }
      return status(state)
    }
    const thread = input.original && root ? root : current
    if (action === 'activate') {
      const activation = input.deliveryId
        ? await api(thread, '/activation-inbox', { deliveryId: input.deliveryId })
        : await api(current, '/activation', {})
      const result = await proxyGateway('/admin/api/relay', 'POST', JSON.stringify({ action: 'activate-file', activation }))
      if (result?.status !== 200) fail('ACTIVATION_FAILED', 409)
      return {}
    }
    const body = action === 'send' ? { text: input.text, requestId: input.requestId }
      : action === 'read' ? { seenThrough: input.seenThrough } : undefined
    const value = await api(thread, '/messages', body)
    const messages = value.messages.map(({ number, at, sender, text, activation }) =>
      ({ number, at, sender, text, deliveryId: activation?.id }))
    if (cached?.id === current.id) cached[thread.id === current.id ? 'unread' : 'inboxUnread'] = Number(value.unread) || 0
    return { messages, unread: Number(value.unread) || 0 }
  }
  async function sponsor(action, input) {
    if (busy) fail('SERVICE_BUSY', 409)
    busy = true
    try { return await run(action, input) } finally { busy = false }
  }
  sponsor.summary = () => {
    let current
    try { current = load().current } catch { return { storageError: true } }
    if (!current) return null
    const { status, unread, inboxUnread, expiresAt } = cached?.id === current.id ? cached : {}
    return { id: current.id, status, unread, inboxUnread, expiresAt }
  }
  return sponsor
}
