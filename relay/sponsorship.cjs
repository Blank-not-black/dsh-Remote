'use strict'
// Cloud-only application, review and support service.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { isIP } = require('node:net')
const { Registry, fault, digest, live, issueInState, occupiedSlots, reserved, holdsSlot, renewalWindow, SPONSOR_ORDER_WINDOW, RENEW_WINDOW } = require('./registry.cjs')
const { PRICE_CENTS, MONTHLY_STOCK, MAX_PERIODS, nextMonth, orderChoices, orderFor, checkStock, recordOrder } = require('./sponsor-orders.cjs')
const { operationsSnapshot } = require('./operations.cjs')
const { members, checkFree, binding } = require('./tree-access.cjs')

const DEFAULT_USERS = 79
const MAX_USERS = 85
function treeOrderToken(proof, id) {
  return crypto.createHmac('sha256', proof).update('tree-application-v1:' + id).digest('base64url')
}
const SCREENSHOT_MAX = 2 * 1024 * 1024
const MINUTE_MS = 60000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const DRAFT_MS = 90 * MINUTE_MS
const DRAFT_CONTACT_MS = 7 * DAY_MS
const MAX_EXPIRED_DRAFTS = 2000
const MAX_APPLICATIONS = 10000
const RENEW_TERM = 30 * DAY_MS
const VERIFY_MS = 30 * MINUTE_MS
const ACTIVATION_FILE_MS = 7 * DAY_MS
const MESSAGE_LIMIT = 50
const DAILY_MAIL_LIMIT = 120
const verificationHash = (id, code) => digest('dsh-sponsor-email-link-v1\0' + id + '\0' + code)

function resendMailer({ apiKey, from }) {
  if (!apiKey || !from) return undefined
  const sender = emailAddress(from)
  return async ({to, subject, text, idempotencyKey}) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify({ from: sender, to: [to], subject, text }),
      signal: AbortSignal.timeout(8000),
    })
    await response.body?.cancel()
    if (!response.ok) throw fault('MAIL_UNAVAILABLE', 503)
  }
}

function screenshot(value) {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(value || ''))
  if (!match || match[2].length > Math.ceil(SCREENSHOT_MAX / 3) * 4) throw fault('INVALID_SCREENSHOT')
  const bytes = Buffer.from(match[2], 'base64')
  const good = match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    : match[1] === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
  if (!good || bytes.length < 12 || bytes.length > SCREENSHOT_MAX || bytes.toString('base64') !== match[2]) throw fault('INVALID_SCREENSHOT')
  return { bytes, type: 'image/' + match[1] }
}
function amountCents(value) {
  const text = String(value ?? '')
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(text)) throw fault('INVALID_AMOUNT')
  const [whole, fraction = ''] = text.split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  if (cents < 100) throw fault('MINIMUM_ONE_YUAN')
  return cents
}
function emailAddress(value) {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(value)) throw fault('INVALID_EMAIL')
  return value.toLowerCase()
}

// A lost browser session can leave the payment on a different opening draft.
// Snapshot only the payment window at submission. Email never authorizes access
// to the other draft, and later edits or cleanup must not change this review.
function previousPaymentDraft(applications, row) {
  if (row.order?.kind !== 'open' || row.treeBinding) return
  let earliest
  for (const prior of applications) {
    if (prior.contactSaved !== true || prior.email !== row.email || prior.treeBinding ||
        prior.order?.kind !== 'open' || prior.submittedAt || !['draft', 'expired'].includes(prior.status)) continue
    // The reservations must overlap directly. Never follow a chain of reopens.
    if (prior.createdAt >= row.createdAt || prior.reservedUntil <= row.createdAt ||
        row.createdAt - prior.createdAt >= DRAFT_MS) continue
    if (prior.order.amountCents !== row.order.amountCents || prior.order.periods.length !== row.order.periods.length ||
        !prior.order.periods.every((period, i) => period.packs === row.order.periods[i].packs)) continue
    // Drafts from before contact timestamps were introduced only have createdAt.
    const from = prior.contactSavedAt ?? prior.createdAt
    if (from >= prior.createdAt && from < (earliest?.from ?? row.createdAt)) earliest = { id: prior.id, from }
  }
  return earliest
}

const renewalMatches = (grant, row) => grant?.plan === 'sponsor-basic' && !grant.revokedAt && row.status === 'approved' && grant.expiresAt === row.expiresAt && grant.periodStartsAt === row.approvedAt
const renewalToken = (token, id) => crypto.createHmac('sha256', token).update('dsh-sponsor-renew-v1\0' + id).digest('base64url')

// This marker is never parsed from a request. Only the restricted billing
// handler can construct it after a gateway has signed a one-use challenge.
const BOUND = Symbol('bound billing')
const boundOrderToken = (source, id) => renewalToken(source.tokenHash, id)

// An expired plan can still be renewed, but a computer may already have
// moved to another service. Recheck inside the approval transaction too.
function checkRenewalHosts(state, grant, now) {
  for (const host of members(grant)) {
    const fingerprint = host.treeFingerprint || (host.publicKey && digest(host.publicKey))
    if (fingerprint) checkFree(state, fingerprint, now, grant)
  }
}

class Sponsorship {
  constructor({ file, adminToken, serviceOrders = true, packSales = false, maxUsers = serviceOrders ? 100 : DEFAULT_USERS, now = Date.now, contactEmail = '', accepting = true, mailEnabled = false, onSubmitted }) {
    if (typeof adminToken !== 'string' || adminToken.length < 32) throw fault('SPONSOR_ADMIN_TOKEN_REQUIRED')
    if (!Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > (serviceOrders ? 100 : MAX_USERS)) throw fault('INVALID_SPONSOR_CAPACITY')
    this.registry = new Registry(file, now); this.now = now
    this.serviceOrders = serviceOrders
    this.packSales = packSales
    this.mailEnabled = mailEnabled
    this.onSubmitted = onSubmitted
    this.emergencyPaused = !accepting
    this.contactEmail = typeof contactEmail === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(contactEmail) ? contactEmail : ''
    this.key = crypto.createHash('sha256').update('dsh-sponsor-delivery-v1\0' + adminToken).digest()
    this.proofDir = path.join(path.dirname(path.resolve(file)), 'sponsor-proofs')
    fs.mkdirSync(this.proofDir, { recursive: true, mode: 0o700 })
    this.registry.change(state => {
      state.sponsorship ||= { version: 1, maxUsers, applications: [] }
      if (state.sponsorship.version !== 1 || !Array.isArray(state.sponsorship.applications)) throw fault('INVALID_SPONSOR_STATE', 503)
      if (!serviceOrders && state.sponsorship.serviceOrders) throw fault('SPONSOR_ORDER_MODE_REQUIRED', 503)
      if (serviceOrders) state.sponsorship.serviceOrders = true
      state.sponsorship.maxUsers = maxUsers
      state.maxUsers = maxUsers
    })
  }
  change(fn) {
    return this.registry.change(state => {
      const service = state.sponsorship
      const now = this.now()
      for (const a of service.applications) {
        if (a.status === 'draft' && a.reservedUntil <= now) a.status = 'expired'
      }
      return fn(state, service)
    })
  }
  capacity(state = this.registry.read()) {
    const used = occupiedSlots(state, this.now())
    return { maxUsers: state.sponsorship.maxUsers, remaining: Math.max(0, state.sponsorship.maxUsers - used) }
  }
  settings() { return { accepting: this.registry.read().sponsorship.accepting !== false } }
  closedReason(service) {
    if (this.emergencyPaused) return 'emergency'
    return service.accepting === false ? 'paused' : ''
  }
  config() {
    const state = this.registry.read(), reason = this.closedReason(state.sponsorship)
    return { ...this.capacity(state), accepting: !reason, open: !reason, reason,
      mailEnabled: this.mailEnabled, contactBeforePayment: true, serverTime: this.now(),
      ...(this.serviceOrders ? { serviceOrders: true, priceCents: PRICE_CENTS, maxInitialPeriods: MAX_PERIODS, packSales: this.packSales,
        ...(this.packSales ? { packStockPerMonth: MONTHLY_STOCK } : {}) } : {}) }
  }
  configure(input) {
    if (typeof input.accepting !== 'boolean') throw fault('INVALID_SPONSOR_SETTINGS')
    return this.change((state, service) => { service.accepting = input.accepting; return { accepting: service.accepting } })
  }
  treeSource(state, service) {
    return state.sponsorship.applications.findLast(a => a.grantId === service && this.orderGrant(state, a))
  }
  treeDraft({ proof, id, target, months }) {
    const hash = binding(proof)
    if (!this.serviceOrders || !Number.isInteger(months) || months < 1 || months > MAX_PERIODS || typeof id !== 'string') throw fault('INVALID_TARGET')
    const state = this.registry.read()
    let previous
    if (id) {
      if (!state.grants.some(g => g.id === id && g.treeBinding === hash && !g.revokedAt)) throw fault('UNKNOWN_TARGET', 409)
      previous = this.treeSource(state, id)
      if (!previous) throw fault('RENEWAL_UNAVAILABLE', 409)
    } else checkFree(state, target, this.now())
    return this.draft(previous?.id, null, { packs: Array(months).fill(0), tree: { hash, proof, target: id ? null : target } })
  }
  draft(previousId, previousToken, { kind = previousId ? 'renew' : 'open', packs, tree } = {}) {
    return this.change((state, service) => {
      const now = this.now()
      const reason = this.closedReason(service)
      if (reason && (!this.serviceOrders || !previousId) && !tree?.target) throw Object.assign(fault('CLOSED', 409), { reason })
      let previous, grant, order, deadline
      const draftResult = (row, token) => ({ id: row.id, token, reservedUntil: row.reservedUntil, ...(row.order ? { order: row.order } : {}) })
      const resume = row => {
        const token = treeOrderToken(tree.proof, row.id)
        if (digest(token) !== row.tokenHash) throw fault('PRIVATE_ORDER_PENDING', 409)
        if (row.order.periods.length !== packs.length) throw fault('SPONSOR_ORDER_PENDING', 409)
        return draftResult(row, token)
      }
      if (tree?.target) {
        checkFree(state, tree.target, now)
        const existing = service.applications.find(row => row.treeBinding === tree.hash && row.treeFingerprint === tree.target && reserved(row, now))
        if (existing) return resume(existing)
        if (reason) throw Object.assign(fault('CLOSED', 409), { reason })
      }
      if (previousId) {
        previous = this.find(state, previousId)
        grant = state.grants.find(item => item.id === previous.grantId)
        if (!tree) this.authorize(previous, previousToken, state)
        else if (!tree.hash || tree.hash !== binding(tree.proof) || grant?.treeBinding !== tree.hash) throw fault('TREE_MISMATCH', 403)
        if (this.serviceOrders) {
          if (!this.orderGrant(state, previous)) throw fault('RENEWAL_UNAVAILABLE', 409)
          const existing = service.applications.find(row => reserved(row, now) &&
            (row.orderGrantId === grant.id && row.order.kind === kind || kind === 'renew' && row.renewalGrantId === grant.id))
          if (existing) {
            if (tree) return resume(existing)
            if (existing.treeBinding) throw fault('PRIVATE_ORDER_PENDING', 409)
            if (previousToken?.[BOUND]) {
              if (!existing.boundOrder) throw fault('PRIVATE_ORDER_PENDING', 409)
              return { id: existing.id }
            }
            if ((existing.sourceApplicationId || existing.renewalOf) !== previousId) throw fault('SPONSOR_ORDER_PENDING', 409)
            return draftResult(existing, existing.boundOrder ? boundOrderToken(previous, existing.id) : renewalToken(previousToken, existing.id))
          }
          if (reason) throw Object.assign(fault('CLOSED', 409), { reason })
          if (kind === 'renew' && !holdsSlot(grant, now, renewalWindow(state, grant))) throw fault('RENEWAL_UNAVAILABLE', 409)
        } else {
          if (!renewalMatches(grant, previous)) throw fault('RENEWAL_UNAVAILABLE', 409)
          const existing = service.applications.find(row => row.renewalOf === previousId && reserved(row, now))
          if (existing) return draftResult(existing, renewalToken(previousToken, existing.id))
          if (now < grant.expiresAt || now > grant.expiresAt + RENEW_WINDOW) throw fault('RENEWAL_UNAVAILABLE', 409)
          if (service.applications.some(row => row.renewalGrantId === grant.id && reserved(row, now))) throw fault('RENEWAL_UNAVAILABLE', 409)
        }
        if (kind === 'renew') checkRenewalHosts(state, grant, now)
      } else if (!this.capacity(state).remaining) throw fault('PILOT_FULL', 409)
      if (this.serviceOrders) {
        if (previous ? !['renew', 'packs'].includes(kind) : kind !== 'open') throw fault('INVALID_ORDER_KIND')
        if (!this.packSales && (kind === 'packs' || Array.isArray(packs) && packs.some(count => count > 0))) {
          throw fault('PACK_SALES_CLOSED', 409)
        }
        order = orderFor(kind, packs ?? [0], grant, now)
        checkStock(service.applications, order, now)
        if (kind === 'renew') deadline = grant.expiresAt + renewalWindow(state, grant)
        if (kind === 'packs') deadline = order.periods[0].startsAt + SPONSOR_ORDER_WINDOW
      }
      // Keep a bounded contact stub after the usual one-day cleanup. No email,
      // payment details, order or slot is needed to authenticate a conversation.
      const retained = [], contacts = []
      for (const a of service.applications) {
        if (a.status !== 'expired' || a.createdAt > now - DAY_MS || a.messages?.length || a.submittedAt || a.approvedAt) {
          retained.push(a)
        } else if (a.createdAt > now - DRAFT_CONTACT_MS) {
          const { id, tokenHash, createdAt, reservedUntil } = a
          contacts.push({ id, tokenHash, createdAt, reservedUntil, status: 'expired' })
        }
      }
      if (retained.length >= MAX_APPLICATIONS) throw fault('APPLICATION_STORAGE_FULL', 503)
      const limit = Math.min(MAX_EXPIRED_DRAFTS, MAX_APPLICATIONS - 1 - retained.length)
      service.applications = contacts.slice(Math.max(0, contacts.length - limit)).concat(retained)
      const id = 'R' + crypto.randomBytes(8).toString('hex').toUpperCase()
      const boundOrder = !!previousToken?.[BOUND]
      const token = tree ? treeOrderToken(tree.proof, id) : boundOrder ? boundOrderToken(previous, id)
        : previous ? renewalToken(previousToken, id) : crypto.randomBytes(32).toString('base64url')
      const row = {
        id, tokenHash: digest(token), status: 'draft', createdAt: now, reservedUntil: Math.min(now + DRAFT_MS, deadline ?? Infinity),
        ...(tree ? { treeBinding: tree.hash, ...(tree.target ? { treeFingerprint: tree.target } : {}), email: '', emailVerifiedAt: 0 }
          : boundOrder ? { boundOrder: true, email: '', emailVerifiedAt: 0 }
          : { email: previous?.email || '', emailVerifiedAt: previous?.emailVerifiedAt || 0 }),
        verifyCodeHash: '', verifyExpiresAt: 0, verifyLastSentAt: 0,
        ...(previous && kind === 'renew' ? { renewalOf: previous.id, renewalDeadline: deadline ?? grant.expiresAt + RENEW_WINDOW } : {}),
        ...(previous && !order ? { renewalGrantId: grant.id } : {}),
        ...(order ? { order, ...(previous ? { sourceApplicationId: previous.id, orderGrantId: grant.id } : {}) } : {})
      }
      service.applications.push(row)
      return boundOrder ? { id } : draftResult(row, token)
    })
  }
  find(state, id) {
    if (!/^R[A-F0-9]{16}$/.test(String(id))) throw fault('NOT_FOUND', 404)
    const row = state.sponsorship.applications.find(a => a.id === id)
    if (!row) throw fault('NOT_FOUND', 404)
    return row
  }
  authorize(row, token, state) {
    if (state && token?.[BOUND]) {
      const session = token[BOUND]
      const grant = state.grants.find(g => g.id === session.grantId)
      const host = grant && members(grant).find(h => h.id === session.hostId)
      if (!host || grant.revokedAt || host.publicKey !== session.key || host.codeHash !== session.hostCodeHash || grant.codeHash !== session.codeHash ||
          session.until <= this.now() || grant.plan !== 'sponsor-basic') throw fault('HOST_SESSION_EXPIRED', 403)
      const source = row.id === session.id && row.status === 'approved' && this.orderGrant(state, row)?.id === grant.id
      const child = row.boundOrder && row.orderGrantId === grant.id && this.sourceGrant(state, row)?.id === grant.id
      if (!source && !child) throw fault('APPLICATION_UNAUTHORIZED', 403)
      return
    }
    if (!token || !crypto.timingSafeEqual(Buffer.from(row.tokenHash, 'hex'), Buffer.from(digest(token), 'hex'))) throw fault('APPLICATION_UNAUTHORIZED', 403)
  }
  status(id, token, { payment = false } = {}) {
    const state = this.registry.read(), row = this.find(state, id); this.authorize(row, token, state)
    const serverTime = this.now()
    if (payment && row.status === 'draft' && row.renewalOf) {
      const target = row.order ? this.sourceGrant(state, row) : this.renewalGrant(state, row)
      if (target) checkRenewalHosts(state, target, serverTime)
    }
    const grant = state.grants.find(item => item.id === row.grantId)
    const recovery = state.sponsorship.applications.some(item => item.renewalOf === id && reserved(item, serverTime))
    const accepting = !this.closedReason(state.sponsorship)
    const eligibleGrant = this.serviceOrders ? this.orderGrant(state, row) : renewalMatches(grant, row) ? grant : null
    let orderOptions
    if (this.serviceOrders && eligibleGrant) {
      const choices = orderChoices(grant, serverTime)
      orderOptions = {
        renewalPeriods: accepting && holdsSlot(grant, serverTime, renewalWindow(state, grant)) ? choices.renewalPeriods : 0,
        addPacks: accepting && this.packSales ? choices.addPacks : 0,
        renewalPending: recovery,
        addonPending: state.sponsorship.applications.some(item => item.sourceApplicationId === id && item.order.kind === 'packs' && reserved(item, serverTime))
      }
    }
    if (token?.[BOUND] && orderOptions) {
      const pending = kind => state.sponsorship.applications.some(item =>
        item.orderGrantId === grant.id && item.order?.kind === kind && reserved(item, serverTime))
      orderOptions.renewalPending = pending('renew')
      orderOptions.addonPending = pending('packs')
    }
    const renewable = this.serviceOrders
      ? !!(orderOptions?.renewalPeriods || orderOptions?.renewalPending)
      : accepting && eligibleGrant && serverTime >= grant.expiresAt && (serverTime <= grant.expiresAt + RENEW_WINDOW || recovery)
    return {
      id: row.id, status: this.phase(state, row), reservedUntil: row.reservedUntil, submittedAt: row.submittedAt,
      approvedAt: row.approvedAt, expiresAt: row.expiresAt, deliveredAt: row.deliveredAt, note: row.note || '',
      ...(row.treeBinding ? { treeOrder: true } : {}),
      ...(eligibleGrant ? { serviceExpiresAt: eligibleGrant.expiresAt } : {}),
      ...(grant?.detachedAt && row.order?.kind !== 'packs' ? { activationAvailable: false } : {}),
      ...(row.status === 'draft' ? { contactSaved: row.contactSaved === true } : {}),
      email: row.email || '', emailVerified: !!row.emailVerifiedAt, verifyExpiresAt: row.verifyExpiresAt || 0,
      verifySent: row.verifySent === true, unreadMessages: this.unread(row, 'applicant'),
      lastOperatorMessageAt: row.messages?.findLast(message => message.sender === 'operator')?.at || 0,
      cooldownUntil: row.verifyLastSentAt ? row.verifyLastSentAt + MINUTE_MS : 0, serverTime,
      renewable: !!renewable, renewalDeadline: row.renewalDeadline || (renewable ? grant.expiresAt + renewalWindow(state, grant) : null), renewal: !!row.renewalOf,
      ...(row.order ? { order: row.order } : {}), ...(orderOptions ? { orderOptions } : {})
    }
  }
  saveContact(id, token, input) {
    return this.change(state => {
      const row = this.find(state, id)
      this.authorize(row, token, state)
      if (this.phase(state, row) !== 'draft') throw fault('APPLICATION_NOT_EDITABLE', 409)
      const email = emailAddress(input.email)
      if (this.emailTaken(state, row, email)) throw fault('EMAIL_ALREADY_ACTIVE', 409)
      if (!row.contactSaved || email !== row.email) row.contactSavedAt = this.now()
      if (email !== row.email) {
        Object.assign(row, { email, emailVerifiedAt: 0, verifyCodeHash: '', verifyExpiresAt: 0, verifySent: false })
      }
      // An inherited address is not confirmation of the contact for a new order.
      row.contactSaved = true
      return { id, status: row.status, contactSaved: true }
    })
  }
  reserveMail(service, row, email, ip) {
    const now = this.now()
    const sends = (service.verificationSends || []).filter(send => send.at > now - DAY_MS)
    const emailHash = digest(email), ipHash = digest(ip)
    if (sends.length >= DAILY_MAIL_LIMIT || sends.filter(send => send.id === row.id).length >= 5 ||
        sends.filter(send => send.emailHash === emailHash).length >= 10 ||
        sends.filter(send => send.ipHash === ipHash && send.at > now - HOUR_MS).length >= 20) throw fault('TRY_LATER', 429)
    sends.push({ id: row.id, emailHash, ipHash, at: now })
    service.verificationSends = sends
  }
  requestVerification(id, token, input, ip) {
    if (!this.mailEnabled) throw fault('MAIL_UNAVAILABLE', 503)
    return this.change((state, service) => {
      const row = this.find(state, id), now = this.now()
      this.authorize(row, token)
      if (row.status !== 'draft') throw fault('APPLICATION_NOT_EDITABLE', 409)
      const email = emailAddress(input.email)
      if (row.verifyLastSentAt && now - row.verifyLastSentAt < MINUTE_MS) throw fault('EMAIL_VERIFICATION_COOLDOWN', 429)
      this.reserveMail(service, row, email, ip)
      const code = crypto.randomBytes(32).toString('base64url')
      if (row.email !== email) {
        row.emailVerifiedAt = 0
        row.contactSaved = false
      }
      Object.assign(row, {
        email, verifyCodeHash: verificationHash(id, code), verifyExpiresAt: now + VERIFY_MS,
        verifyLastSentAt: now, verifySent: false,
      })
      return { email, code, expiresAt: row.verifyExpiresAt }
    })
  }
  verificationSent(id, expiresAt) {
    this.change(state => {
      const row = this.find(state, id)
      if (row.verifyExpiresAt === expiresAt) row.verifySent = true
    })
  }
  verify(id, code) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) throw fault('INVALID_CODE', 403)
    return this.change(state => {
      const row = this.find(state, id), now = this.now()
      if (!row.verifyCodeHash || row.verifyExpiresAt <= now) throw fault('CODE_EXPIRED', 410)
      if (!crypto.timingSafeEqual(Buffer.from(row.verifyCodeHash, 'hex'), Buffer.from(verificationHash(id, code), 'hex')))
        throw fault('INVALID_CODE', 403)
      Object.assign(row, { emailVerifiedAt: now, verifyCodeHash: '', verifyExpiresAt: 0 })
      return { verified: true }
    })
  }
  unread(row, reader) {
    return (row.messages || []).filter(message => message.sender !== reader && message.number > (row.messageReads?.[reader] || 0)).length
  }
  messages(id, token, sender, input) {
    const apply = state => {
      const row = this.find(state, id)
      if (sender === 'applicant') this.authorize(row, token)
      const messages = row.messages || []
      if (input !== undefined) {
        if (input.seenThrough !== undefined) {
          if (!Number.isSafeInteger(input.seenThrough) || input.seenThrough < 0 || input.seenThrough > messages.length)
            throw fault('INVALID_MESSAGE')
          row.messageReads ||= {}
          row.messageReads[sender] = Math.max(row.messageReads[sender] || 0, input.seenThrough)
        } else {
          const text = typeof input.text === 'string' ? input.text.trim() : ''
          if (!text || text.length > 1500 || !/^[A-Za-z0-9_-]{16,64}$/.test(input.requestId || ''))
            throw fault('INVALID_MESSAGE')
          const previous = messages.find(message => message.sender === sender && message.requestId === input.requestId)
          if (previous && previous.text !== text) throw fault('INVALID_MESSAGE')
          if (!previous) {
            if (messages.length >= MESSAGE_LIMIT) throw fault('MESSAGE_LIMIT', 409)
            const last = messages.findLast(message => message.sender === sender)
            if (last && this.now() - last.at < 3000) throw fault('TRY_LATER', 429)
            messages.push({ number: messages.length + 1, at: this.now(), sender, text, requestId: input.requestId })
            row.messages = messages
          }
        }
      }
      const lastReply = messages.findLast(message => message.sender === 'operator' && !message.activationId)
      const activation = liveInboxActivation(state.grants.find(grant => grant.id === row.grantId), this.now())
      return { messages: messages.map(({number, at, sender, text, activationId}) => ({
        number, at, sender, text,
        ...(activationId ? { activation: activationId === activation?.id
          ? { id: activationId, expiresAt: activation.expiresAt } : { expired: true } } : {})
      })),
        unread: this.unread(row, sender),
        canNotify: sender === 'operator' && this.mailEnabled && !!row.emailVerifiedAt && row.notifyEmail === true &&
          !!lastReply && row.lastNotifiedMessage !== lastReply.number }
    }
    return input === undefined ? apply(this.registry.read()) : this.change(apply)
  }
  reserveReplyNotice(id, ip) {
    if (!this.mailEnabled) throw fault('MAIL_UNAVAILABLE', 503)
    return this.change((state, service) => {
      const row = this.find(state, id)
      if (!row.emailVerifiedAt || row.notifyEmail !== true) throw fault('MAIL_UNAVAILABLE', 409)
      const last = row.messages?.findLast(message => message.sender === 'operator' && !message.activationId)
      if (!last || row.lastNotifiedMessage === last.number) throw fault('MAIL_UNAVAILABLE', 409)
      this.reserveMail(service, row, row.email, ip)
      return { email: row.email, number: last.number }
    })
  }
  replyNoticeSent(id, number) {
    this.change(state => {
      const row = this.find(state, id)
      row.lastNotifiedMessage = Math.max(row.lastNotifiedMessage || 0, number)
    })
  }
  phase(state, row) {
    if (row.status === 'approved') {
      const grant = state.grants.find(g => g.id === row.grantId)
      if (!grant || grant.revokedAt) return 'revoked'
      if (row.expiresAt <= this.now()) return 'expired'
    }
    if (row.status !== 'draft') return row.status
    if (row.reservedUntil <= this.now()) return 'expired'
    if (row.sourceApplicationId && !this.sourceGrant(state, row)) return 'expired'
    if (!row.order && row.renewalOf && !this.renewalGrant(state, row)) return 'expired'
    return row.status
  }
  renewalGrant(state, row) {
    const previous = this.find(state, row.renewalOf)
    const grant = state.grants.find(item => item.id === row.renewalGrantId)
    return previous.grantId === grant?.id && renewalMatches(grant, previous) ? grant : null
  }
  orderGrant(state, application) {
    if (application.status !== 'approved' || application.order?.kind === 'packs') return null
    const grant = state.grants.find(item => item.id === application.grantId)
    if (grant?.plan !== 'sponsor-basic' || grant.revokedAt) return null
    const matches = grant.sponsorPeriods
      ? application.sealedCode && digest(this.unseal(application.sealedCode)) === grant.codeHash
      : renewalMatches(grant, application)
    return matches ? grant : null
  }
  sourceGrant(state, row) {
    const grant = this.orderGrant(state, this.find(state, row.sourceApplicationId))
    return grant?.id === row.orderGrantId ? grant : null
  }
  emailTaken(state, row, email) {
    const target = row.orderGrantId || row.renewalGrantId
    const treeOf = a => a.treeBinding || state.grants.find(g => g.id === (a.orderGrantId || a.grantId))?.treeBinding
    const tree = treeOf(row)
    return state.sponsorship.applications.some(item => item.id !== row.id && item.email === email && (!tree || tree !== treeOf(item)) &&
      (item.status === 'submitted' && (!row.order || !target || item.orderGrantId !== target) || item.status === 'approved' && item.grantId !== target &&
        state.grants.some(grant => grant.id === item.grantId && holdsSlot(grant, this.now(), renewalWindow(state, grant)))))
  }
  submit(id, token, input) {
    let created = false
    const result = this.change((state, service) => {
      const row = this.find(state, id); this.authorize(row, token, state)
      if (token?.[BOUND] && (!row.boundOrder || !input.email)) throw fault('INVALID_EMAIL')
      if (row.status !== 'draft' && row.status !== 'submitted') throw fault('APPLICATION_NOT_EDITABLE', 409)
      const email = emailAddress(input.email || row.email), cents = amountCents(input.amount), proof = screenshot(input.screenshot)
      if (row.status === 'submitted') {
        if (row.email === email && row.amountCents === cents && row.proofHash === digest(proof.bytes)) return this.status(id, token)
        throw fault('APPLICATION_NOT_EDITABLE', 409)
      }
      if (row.reservedUntil <= this.now()) throw fault('APPLICATION_EXPIRED', 409)
      if (row.order && cents !== row.order.amountCents) throw fault('ORDER_AMOUNT_MISMATCH', 409)
      if (row.sourceApplicationId && !this.sourceGrant(state, row) || !row.order && row.renewalOf && !this.renewalGrant(state, row)) throw fault('RENEWAL_UNAVAILABLE', 409)
      if (this.emailTaken(state, row, email)) throw fault('EMAIL_ALREADY_ACTIVE', 409)
      if (email !== row.email) {
        Object.assign(row, { email, emailVerifiedAt: 0, verifyCodeHash: '', verifyExpiresAt: 0, verifySent: false })
      }
      row.notifyEmail = input.notifyEmail === true
      const target = path.join(this.proofDir, id)
      // A failed registry write may leave a proof; the same draft can safely retry it.
      const temp = target + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
      try {
        const fd = fs.openSync(temp, 'wx', 0o600)
        try { fs.writeFileSync(fd, proof.bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
        fs.renameSync(temp, target)
      } finally { try { fs.unlinkSync(temp) } catch {} }
      Object.assign(row, { status: 'submitted', submittedAt: this.now(), email, amountCents: cents, proofType: proof.type, proofHash: digest(proof.bytes) })
      const paymentDraft = previousPaymentDraft(service.applications, row)
      if (paymentDraft) row.paymentDraft = paymentDraft
      created = true
      return { id, status: row.status, submittedAt: row.submittedAt }
    })
    if (created) {
      try { this.onSubmitted?.() } catch {}
    }
    return result
  }
  seal(code) {
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    const data = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
  }
  unseal(value) {
    try {
      const bytes = Buffer.from(value, 'base64'), cipher = crypto.createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
    } catch { throw fault('DELIVERY_KEY_UNAVAILABLE', 503) }
  }
  approve(id, { verified, receipt, paidAt, verifiedAmountCents }) {
    if (verified !== true || typeof receipt !== 'string' || !/^[A-Za-z0-9_-]{8,120}$/.test(receipt)) throw fault('VERIFIED_RECEIPT_REQUIRED')
    const receiptHash = digest('wechat\0' + receipt)
    return this.change((state, service) => {
      const row = this.find(state, id)
      if (row.status === 'approved' && row.receiptHash === receiptHash) return { id, status: this.phase(state, row), grantId: row.grantId, expiresAt: row.expiresAt }
      if (row.status !== 'submitted') throw fault('APPLICATION_NOT_REVIEWABLE', 409)
      if (service.applications.some(a => a.id !== id && a.receiptHash === receiptHash)) throw fault('RECEIPT_ALREADY_USED', 409)
      const startsAt = this.now()
      if (row.order) return this.approveOrder(state, service, row, { startsAt, receiptHash, paidAt, verifiedAmountCents })
      if (state.grants.filter(g => live(g, startsAt)).length >= service.maxUsers) throw fault('PILOT_FULL', 409)
      let grant = row.renewalOf ? this.renewalGrant(state, row) : null
      let expiresAt = nextMonth(startsAt)
      if (row.renewalOf) {
        if (!grant) throw fault('RENEWAL_UNAVAILABLE', 409)
        if (!Number.isSafeInteger(paidAt) || paidAt < Math.floor(row.createdAt / 1000) * 1000 || paidAt > row.submittedAt ||
            paidAt < grant.expiresAt || paidAt > row.renewalDeadline) throw fault('RENEWAL_PAYMENT_OUTSIDE_WINDOW', 409)
        expiresAt = grant.expiresAt + RENEW_TERM
        if (startsAt >= expiresAt) throw fault('RENEWAL_TERM_ENDED', 409)
      }
      if (this.emailTaken(state, row, row.email)) throw fault('EMAIL_ALREADY_ACTIVE', 409)
      let code
      if (grant) {
        checkRenewalHosts(state, grant, startsAt)
        code = `dsrp_${grant.id}.${crypto.randomBytes(32).toString('base64url')}`
        Object.assign(grant, { codeHash: digest(code), expiresAt })
      } else ({ code, grant } = issueInState(state, { label: id, expiresAt, plan: 'sponsor-basic' }))
      Object.assign(grant, { plan: 'sponsor-basic', periodStartsAt: startsAt })
      Object.assign(row, { status: 'approved', approvedAt: startsAt, expiresAt, grantId: grant.id, receiptHash, sealedCode: this.seal(code), ...(row.renewalOf ? { paidAt } : {}) })
      return { id, status: row.status, grantId: grant.id, expiresAt }
    })
  }
  approveOrder(state, service, row, { startsAt, receiptHash, paidAt, verifiedAmountCents }) {
    const { id, order } = row
    if (verifiedAmountCents !== order.amountCents) throw fault('ORDER_AMOUNT_MISMATCH', 409)
    const paymentFrom = row.paymentDraft?.from ?? row.createdAt
    if (!Number.isSafeInteger(paidAt) || paidAt < Math.floor(paymentFrom / 1000) * 1000 || paidAt > row.submittedAt) {
      throw fault('ORDER_PAYMENT_OUTSIDE_WINDOW', 409)
    }
    if (this.emailTaken(state, row, row.email)) throw fault('EMAIL_ALREADY_ACTIVE', 409)
    let grant = row.sourceApplicationId ? this.sourceGrant(state, row) : null
    if (row.sourceApplicationId && !grant) throw fault('RENEWAL_UNAVAILABLE', 409)
    if (order.kind === 'packs' && startsAt >= order.periods[0].expiresAt) throw fault('PACK_PERIOD_ENDED', 409)
    const revised = order.kind === 'packs' ? order : orderFor(order.kind, order.periods.map(period => period.packs), grant, startsAt)
    checkStock(service.applications, revised, startsAt, id)
    const expiresAt = revised.periods.at(-1).expiresAt
    let sealedCode
    if (!grant) {
      if (occupiedSlots(state, startsAt) > service.maxUsers) throw fault('PILOT_FULL', 409)
      const issued = issueInState(state, { label: id, expiresAt, plan: 'sponsor-basic', now: startsAt })
      grant = issued.grant
      if (row.treeBinding) {
        checkFree(state, row.treeFingerprint, startsAt, grant)
        grant.treeBinding = row.treeBinding
        grant.treeFingerprint = row.treeFingerprint
        grant.treeIssued = true
      }
      sealedCode = this.seal(issued.code)
    } else if (order.kind === 'renew') {
      checkRenewalHosts(state, grant, startsAt)
      sealedCode = this.find(state, row.sourceApplicationId).sealedCode
    }
    recordOrder(grant, revised, id)
    Object.assign(row, { order: revised, status: 'approved', approvedAt: startsAt, expiresAt, grantId: grant.id, receiptHash, paidAt,
      ...(sealedCode ? { sealedCode } : {}) })
    return { id, status: row.status, grantId: grant.id, expiresAt }
  }
  reject(id, note) {
    if (typeof note !== 'string' || !note.trim() || note.length > 300) throw fault('REVIEW_NOTE_REQUIRED')
    return this.change(state => {
      const row = this.find(state, id)
      if (row.status === 'rejected' && row.note === note.trim()) return { id, status: row.status }
      if (row.status !== 'submitted') throw fault('APPLICATION_NOT_REVIEWABLE', 409)
      Object.assign(row, { status: 'rejected', reviewedAt: this.now(), note: note.trim() })
      return { id, status: row.status }
    })
  }
  list() {
    const state = this.registry.read()
    const quietDraft = row => row.unsubmitted && !row.unreadMessages ? 1 : 0
    return state.sponsorship.applications.map(a => {
      if (a.status === 'draft' || a.status === 'expired' && !a.submittedAt && !a.approvedAt) {
        const status = this.phase(state, a)
        return { id: a.id, unsubmitted: true, status, createdAt: a.createdAt,
          ...(status === 'draft' && a.contactSaved ? { email: a.email, emailVerified: !!a.emailVerifiedAt } : {}),
          reservedUntil: a.reservedUntil, unreadMessages: this.unread(a, 'operator') }
      }
      const grant = state.grants.find(g => g.id === a.grantId)
      const hosts = grant ? members(grant).filter(h => h.publicKey) : []
      const domain = hosts[0]?.domain || (grant && !grant.detachedAt && grant.domain)
      const { id, email, amountCents, createdAt, reservedUntil, submittedAt, approvedAt, expiresAt, deliveredAt, reviewedAt, note, grantId } = a
      return { id, email, amountCents, createdAt, reservedUntil, submittedAt, approvedAt, expiresAt, deliveredAt, reviewedAt, note, grantId,
        ...(a.paymentDraft ? { paymentDraft: a.paymentDraft } : {}),
        ...(a.treeBinding ? { treeOrder: true } : {}), renewalOf: a.renewalOf, renewalDeadline: a.renewalDeadline, paidAt: a.paidAt, ...(a.order ? { order: a.order } : {}),
        emailVerified: !!a.emailVerifiedAt, unreadMessages: this.unread(a, 'operator'), status: this.phase(state, a),
        bound: hosts.length > 0, boundHosts: hosts.length, publicUrl: domain ? `https://${domain}` : '' }
    }).reverse().sort((a, b) => quietDraft(a) - quietDraft(b))
  }
  revoke(id, note) {
    if (typeof note !== 'string' || !note.trim() || note.length > 300) throw fault('REVIEW_NOTE_REQUIRED')
    return this.change(state => {
      const row = this.find(state, id), grant = state.grants.find(g => g.id === row.grantId)
      // An old application must never revoke a later renewal of the same grant.
      const latest = grant?.sponsorPeriods?.at(-1)
      const ownsGrant = latest ? latest.orderId === row.id : grant?.periodStartsAt === row.approvedAt && grant?.expiresAt === row.expiresAt
      if (row.status !== 'approved' || !grant || !ownsGrant) throw fault('DELIVERY_INACTIVE', 409)
      grant.revokedAt ||= this.now()
      row.note = note.trim()
      return { id, status: 'revoked', revokedAt: grant.revokedAt }
    })
  }
  proof(id) {
    const row = this.find(this.registry.read(), id)
    if (!row.proofType) throw fault('NOT_FOUND', 404)
    return { bytes: fs.readFileSync(path.join(this.proofDir, row.id)), type: row.proofType }
  }
  activeDelivery(state, row, { noticeOnly = false } = {}) {
    const grant = state.grants.find(g => g.id === row.grantId)
    const now = this.now()
    if (row.status !== 'approved' || !row.sealedCode || !live(grant, now) || row.expiresAt <= now ||
        (!grant.sponsorPeriods && (grant.periodStartsAt !== row.approvedAt || grant.expiresAt !== row.expiresAt))) throw fault('DELIVERY_INACTIVE', 409)
    if (grant.detachedAt) {
      if (noticeOnly) return null
      throw fault('DELIVERY_INACTIVE', 409)
    }
    const code = this.unseal(row.sealedCode)
    if (grant.codeHash !== digest(code)) throw fault('DELIVERY_INACTIVE', 409)
    return code
  }
  claim(id, token) {
    const state = this.registry.read(), row = this.find(state, id)
    this.authorize(row, token)
    return { code: this.activeDelivery(state, row), expiresAt: row.expiresAt }
  }
  activationFile(id, token, role = 'applicant') {
    return this.change(state => {
      const row = this.find(state, id)
      if (role !== 'operator') this.authorize(row, token)
      this.activeDelivery(state, row)
      const grant = state.grants.find(item => item.id === row.grantId)
      const code = `dsra_${grant.id}.${crypto.randomBytes(32).toString('base64url')}`
      const expiresAt = Math.min(this.now() + ACTIVATION_FILE_MS, row.expiresAt)
      grant.activation = { hash: digest(code), expiresAt, codeHash: grant.codeHash }
      return activationPayload(code, expiresAt)
    })
  }
  sendActivation(id) {
    return this.change(state => {
      const row = this.find(state, id)
      this.activeDelivery(state, row)
      const grant = state.grants.find(item => item.id === row.grantId)
      const current = liveInboxActivation(grant, this.now())
      if (current?.applicationId === id) return { id: current.id, expiresAt: current.expiresAt }
      if (current && current.approvedAt > row.approvedAt) throw fault('DELIVERY_INACTIVE', 409)
      const inbox = this.find(state, grant.label)
      if (inbox.grantId !== grant.id) throw fault('DELIVERY_INACTIVE', 409)
      const recipients = inbox === row ? [inbox] : [inbox, row]
      if (recipients.some(item => (item.messages?.length || 0) >= MESSAGE_LIMIT)) throw fault('MESSAGE_LIMIT', 409)
      const sentAt = this.now(), expiresAt = Math.min(sentAt + ACTIVATION_FILE_MS, row.expiresAt)
      const deliveryId = crypto.randomBytes(16).toString('hex')
      const code = `dsra_${grant.id}.${crypto.randomBytes(32).toString('base64url')}`
      grant.inboxActivation = { id: deliveryId, applicationId: row.id, inboxId: inbox.id, approvedAt: row.approvedAt,
        hash: digest(code), sealedCode: this.seal(code), codeHash: grant.codeHash, expiresAt }
      for (const recipient of recipients) {
        recipient.messages ||= []
        recipient.messages.push({ number: recipient.messages.length + 1, at: sentAt, sender: 'operator',
          text: '你的中转资格已审核。请在 DSH Remote App 中打开此消息并配置主机。', activationId: deliveryId })
      }
      return { id: deliveryId, expiresAt }
    })
  }
  receiveActivation(id, token, deliveryId) {
    const state = this.registry.read(), row = this.find(state, id)
    this.authorize(row, token)
    const activation = liveInboxActivation(state.grants.find(item => item.id === row.grantId), this.now())
    if (!activation || activation.id !== deliveryId || ![activation.inboxId, activation.applicationId].includes(id)) throw fault('DELIVERY_INACTIVE', 409)
    this.activeDelivery(state, this.find(state, activation.applicationId))
    const code = this.unseal(activation.sealedCode)
    if (digest(code) !== activation.hash) throw fault('DELIVERY_KEY_UNAVAILABLE', 503)
    return activationPayload(code, activation.expiresAt)
  }
  delivery(id) {
    const state = this.registry.read(), row = this.find(state, id)
    if (row.order?.kind === 'packs') {
      if (this.phase(state, row) !== 'approved') throw fault('DELIVERY_INACTIVE', 409)
      return { email: row.email, subject: 'DSH Remote 流量包订单已审核',
        text: '你的流量包订单已通过人工审核。请在原申请页查看归属服务期和订单明细。' }
    }
    if (!this.activeDelivery(state, row, { noticeOnly: true })) {
      return { email: row.email, subject: 'DSH Remote 基础中转申请已更新', activationAvailable: false,
        text: '本次申请已通过。原主机已移出中转，请在「我的设备」中管理这份资格和其他主机。' }
    }
    if (row.treeBinding) return { email: row.email, subject: 'DSH Remote 中转资格已更新', activationAvailable: false,
      text: '申请 ' + id + ' 已通过人工审核。请在「云中转」刷新权益，核对已开启的主机与到期日。关闭云同步的电脑需在该机刷新。' }
    return { email: row.email, subject: 'DSH Remote 云中转申请已更新', activationAvailable: true,
      text: row.renewalOf ? (row.order ? '你的中转续费已通过人工审核。请打开续费申请页核对有效期，同一份资格下的主机将一起延期。' : '你的基础中转续费已通过人工审核。请打开续费申请页领取新密钥，在原网关重新激活。') : '你的基础中转申请已通过人工审核。请打开原申请页，用保存的私密查询凭证领取密钥。也可以在同一申请里留言联系我们。' }
  }
  delivered(id) {
    return this.change(state => {
      const row = this.find(state, id)
      if (row.status !== 'approved') throw fault('APPLICATION_NOT_APPROVED', 409)
      if (row.order?.kind === 'packs') {
        if (this.phase(state, row) !== 'approved') throw fault('DELIVERY_INACTIVE', 409)
      } else this.activeDelivery(state, row, { noticeOnly: true })
      row.deliveredAt ||= this.now()
      return { id, deliveredAt: row.deliveredAt }
    })
  }
}

function activationPayload(code, expiresAt) {
  return { type: 'dsh-remote-relay-activation', version: 1, code, expiresAt }
}

function liveInboxActivation(grant, now) {
  const activation = grant?.inboxActivation
  return activation && !grant.detachedAt && live(grant, now) && activation.expiresAt > now && activation.codeHash === grant.codeHash ? activation : null
}

async function monitorFeedback(file, query, now) {
  const view = query.get('view') || 'polls', page = Number(query.get('page') || 1)
  if (!['polls', 'comments', 'feedback'].includes(view) || !Number.isSafeInteger(page) || page < 1) throw fault('INVALID_QUERY')
  if (!file) throw fault('FEEDBACK_DISABLED', 503)
  const handle = await fs.promises.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw fault('FEEDBACK_UNAVAILABLE', 503)
    const data = JSON.parse(await handle.readFile('utf8'))
    if (data.schema !== 1 || !Number.isSafeInteger(data.at) || Math.abs(now - data.at) > 120000) throw fault('FEEDBACK_UNAVAILABLE', 503)
    const polls = data.polls.map(({ announcementId, pollId, title, status, submissions, questions, comments }) =>
      ({ announcementId, pollId, title, status, submissions, questions, commentCount: comments.length }))
    const result = { at: data.at, polls, feedbackCount: data.feedback.length }
    if (view === 'polls') return result
    const rows = view === 'feedback' ? data.feedback : !query.has('poll') ? (data.polls[0]?.comments || []) : data.polls.find(p =>
      p.announcementId === query.get('announcement') && p.pollId === query.get('poll'))?.comments
    if (!rows) throw fault('POLL_NOT_FOUND', 404)
    const size = 10, pages = Math.max(1, Math.ceil(rows.length / size)), current = Math.min(page, pages)
    const entries = rows.slice((current - 1) * size, current * size).map(({ at, type, question, text }) =>
      view === 'feedback' ? { at, type, text } : { at, question, text })
    return { ...result, entries, page: current, pages }
  } finally {
    await handle.close()
  }
}

function createSponsorPortal({ file, adminToken, maxUsers, serviceOrders, packSales = false, qrFile = path.join(__dirname, '../public/donate.png'), now, accepting = true, trustProxy = false, contactEmail = '', readUsage, readAlerts, readDiagnostics, readHost, readQuota, readTraffic, operationsToken, feedbackFile = process.env.DSH_RELAY_MONITOR_FEEDBACK, onSubmitted, alertChannel = null, sendMail, publicOrigin, afdian }) {
  serviceOrders ??= !afdian
  if (contactEmail) contactEmail = emailAddress(contactEmail)
  const origin = typeof sendMail === 'function' && publicOrigin ? new URL(publicOrigin) : null
  const mailEnabled = origin?.protocol === 'https:' && !origin.username && !origin.password
  const store = new Sponsorship({ file, adminToken, maxUsers, serviceOrders, packSales, now, contactEmail, accepting, mailEnabled, onSubmitted })
  async function mail(value) {
    try { await sendMail(value) } catch { throw fault('MAIL_UNAVAILABLE', 503) }
  }
  const expected = Buffer.from(digest(adminToken), 'hex'), rates = new Map()
  const operationsKey = /^[A-Za-z0-9_-]{43}$/.test(operationsToken || '') && operationsToken !== adminToken
    ? Buffer.from(digest(operationsToken), 'hex') : null
  let readers = 0
  const assets = new Map([['/sponsor/', ['index.html', 'text/html; charset=utf-8']], ['/sponsor/admin', ['admin.html', 'text/html; charset=utf-8']], ['/sponsor/portal.js', ['portal.js', 'text/javascript; charset=utf-8']], ['/sponsor/style.css', ['style.css', 'text/css; charset=utf-8']]])
  if (operationsKey) {
    assets.set('/sponsor/monitor', ['monitor.html', 'text/html; charset=utf-8'])
    assets.set('/sponsor/monitor.js', ['monitor.js', 'text/javascript; charset=utf-8'])
  }
  function send(res, status, value, type = 'application/json; charset=utf-8') {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" })
    res.end(Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value))
  }
  async function json(req, max = 3 * 1024 * 1024) {
    if (readers >= 4) throw fault('TRY_LATER', 429)
    readers++
    try {
      const chunks = []; let length = 0
      for await (const chunk of req) {
        length += chunk.length
        if (length > max) throw fault('BODY_TOO_LARGE', 413)
        chunks.push(chunk)
      }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error()
        return value
      } catch { throw fault('INVALID_JSON') }
    } finally { readers-- }
  }
  function clientIp(req) {
    const forwarded = trustProxy && req.headers['x-forwarded-for']?.split(',', 1)[0].trim()
    return isIP(forwarded || '') ? forwarded : req.socket.remoteAddress
  }
  function limit(ip) {
    const at = store.now()
    for (const [key, rate] of rates) if (rate.until < at) rates.delete(key)
    if (!rates.has(ip)) { if (rates.size >= 1024) throw fault('TRY_LATER', 429); rates.set(ip, { until: at + 60000, count: 0 }) }
    if (++rates.get(ip).count > 20) throw fault('TRY_LATER', 429)
  }
  // Session material stays in memory. Recheck current binding, plan and order
  // ownership on each use, including after asynchronous body reads.
  const challenges = new Map(), sessions = new Map()
  function expire(map) {
    for (const [key, entry] of map) if (entry.until <= store.now()) map.delete(key)
    if (map.size >= 2048) throw fault('TRY_LATER', 429)
  }
  function openBound(input) {
    const { grantId: hostId, nonce, signature } = input
    const challenge = challenges.get(nonce)
    challenges.delete(nonce)
    if (!challenge || challenge.until <= store.now() || challenge.grantId !== hostId ||
        typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) throw fault('HOST_PROOF_INVALID', 403)
    const state = store.registry.read()
    // The signature identifies an individual computer. Orders and usage
    // belong to its parent service even if the original computer has left.
    const grant = state.grants.find(g => members(g).some(h => h.id === hostId))
    const host = grant && members(grant).find(h => h.id === hostId)
    const proof = Buffer.from(JSON.stringify(['dsh-host-billing-v1', hostId, nonce]))
    if (!host?.publicKey || grant.revokedAt ||
        !crypto.verify(null, proof, host.publicKey, Buffer.from(signature, 'base64url'))) throw fault('HOST_PROOF_INVALID', 403)
    if (!serviceOrders || grant.plan !== 'sponsor-basic') throw fault('HOST_APPLICATION_UNAVAILABLE', 409)
    const grantId = grant.id
    // Use an approved service application, never a pack, email, label or domain.
    const source = state.sponsorship.applications.findLast(row => row.grantId === grantId &&
      row.status === 'approved' && row.order?.kind !== 'packs' && store.orderGrant(state, row)?.id === grantId)
    if (!source) throw fault('HOST_APPLICATION_UNAVAILABLE', 409)
    expire(sessions)
    const token = 'hr1.' + crypto.randomBytes(32).toString('base64url')
    sessions.set(digest(token), { id: source.id, grantId, hostId, key: host.publicKey, hostCodeHash: host.codeHash, codeHash: grant.codeHash,
      until: store.now() + 30 * MINUTE_MS })
    return { id: source.id, token }
  }
  function paymentQr(res, value) {
    if (value.status !== 'draft' || value.serverTime >= value.reservedUntil) throw fault('APPLICATION_NOT_EDITABLE', 409)
    if (value.renewal && value.serverTime > value.renewalDeadline) throw fault('RENEWAL_PAYMENT_OUTSIDE_WINDOW', 409)
    if (!value.contactSaved || !value.email) throw fault('CONTACT_REQUIRED', 409)
    send(res, 200, fs.readFileSync(qrFile), 'image/png')
  }
  async function billing(req, res, bearer, id, action) {
    const session = sessions.get(digest(bearer))
    if (!session || session.until <= store.now()) throw fault('HOST_SESSION_EXPIRED', 403)
    const authority = { [BOUND]: session }
    if (req.method === 'POST' && (action === 'renew' || action === 'add-packs') && id === session.id) {
      limit(clientIp(req))
      const input = await json(req, 128)
      const next = store.draft(id, authority, { kind: action === 'renew' ? 'renew' : 'packs', packs: input.packs })
      return send(res, 201, { id: next.id, token: bearer })
    }
    if (action && action !== 'qr' && action !== 'contact') throw fault('APPLICATION_UNAUTHORIZED', 403)
    const value = store.status(id, authority, { payment: action === 'qr' })
    if (req.method === 'GET' && !action) {
      const { status, serverTime, serviceExpiresAt, renewable, renewal, renewalDeadline, orderOptions, reservedUntil, expiresAt } = value
      // Explicit projection: no contact details, applicant messages, claims or
      // activation material, including on retries and already-submitted orders.
      return send(res, 200, { id, status, serverTime, serviceExpiresAt, renewable, renewal, renewalDeadline, orderOptions,
        reservedUntil, expiresAt, ...(id !== session.id && value.order ? { order: value.order, contactSaved: value.contactSaved } : {}) })
    }
    if (id === session.id || !value.order) throw fault('APPLICATION_UNAUTHORIZED', 403)
    if (req.method === 'GET' && action === 'qr') return paymentQr(res, value)
    if (req.method === 'POST' && action === 'contact') {
      limit(clientIp(req))
      return send(res, 200, store.saveContact(id, authority, await json(req, 2048)))
    }
    if (!action && req.method === 'POST') {
      limit(clientIp(req))
      const input = await json(req)
      const result = store.submit(id, authority, input)
      return send(res, 200, { id, status: result.status })
    }
    throw fault('METHOD_NOT_ALLOWED', 405)
  }
  // The browser only receives a one-use handoff. No wallet, tree proof,
  // host key or reusable applicant credential is placed in a link.
  const tickets = new Map()
  function checkout(input) {
    expire(tickets)
    const { id, token } = store.treeDraft(input)
    const ticket = crypto.randomBytes(32).toString('base64url')
    tickets.set(ticket, { id, token, until: store.now() + 2 * MINUTE_MS })
    return { id, ticket }
  }
  function describe(result, proof) {
    if (!serviceOrders || afdian) return
    const hash = binding(proof), state = store.registry.read(), now = store.now()
    result.manual = true
    result.priceCents = PRICE_CENTS
    result.closed = !!store.closedReason(state.sponsorship)
    result.orders = state.sponsorship.applications.filter(a => a.treeBinding === hash && reserved(a, now))
      .map(a => ({ id: a.id, service: a.orderGrantId || '', target: a.treeFingerprint, status: a.status, months: a.order.periods.length }))
    for (const item of result.services) {
      const grant = state.grants.find(g => g.id === item.id && g.treeBinding === hash)
      if (!grant) continue
      item.renewable = holdsSlot(grant, now, renewalWindow(state, grant)) && store.treeSource(state, item.id)
        ? orderChoices(grant, now).renewalPeriods : 0
      item.usedBytes = item.active ? readUsage?.(item.id)?.usedBytes ?? null : null
    }
  }
  return { store, checkout, describe, async handle(req, res) {
    const url = new URL(req.url, 'http://sponsor.invalid'), route = url.pathname
    if (!route.startsWith('/sponsor')) return false
    try {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '')
      if (req.method === 'POST' && route === '/sponsor/api/tree-order') {
        limit(clientIp(req))
        const { ticket } = await json(req, 160)
        const order = tickets.get(ticket)
        tickets.delete(ticket)
        if (!order || order.until <= store.now()) throw fault('APPLICATION_EXPIRED', 409)
        send(res, 200, { id: order.id, token: order.token })
        return true
      }
      if (route === '/sponsor' && req.method === 'GET') { res.writeHead(308, { location: '/sponsor/', 'cache-control': 'no-store' }); res.end(); return true }
      if (req.method === 'POST' && (route === '/sponsor/api/host/challenge' || route === '/sponsor/api/host/access')) {
        limit(clientIp(req))
        const input = await json(req, 512)
        if (typeof input.grantId !== 'string' || !/^[a-f0-9]{16}$/.test(input.grantId)) throw fault('HOST_PROOF_INVALID', 403)
        if (route.endsWith('/challenge')) {
          expire(challenges)
          const nonce = crypto.randomBytes(32).toString('base64url')
          challenges.set(nonce, { grantId: input.grantId, until: store.now() + MINUTE_MS })
          send(res, 200, { nonce })
        } else send(res, 200, openBound(input))
        return true
      }
      if (operationsKey && (route === '/sponsor/api/operations' || route === '/sponsor/api/operations/feedback')) {
        if (req.method !== 'GET') throw fault('METHOD_NOT_ALLOWED', 405)
        if (req.headers.authorization !== 'Bearer ' + token || !crypto.timingSafeEqual(operationsKey, Buffer.from(digest(token), 'hex'))) throw fault('UNAUTHORIZED', 401)
        if (route.endsWith('/feedback')) {
          send(res, 200, await monitorFeedback(feedbackFile, url.searchParams, store.now()))
          return true
        }
        const state = store.registry.read()
        const snapshot = operationsSnapshot(state, store.now(), { readHost, readQuota, readTraffic, readAlerts, alertChannel })
        if (feedbackFile) snapshot.feedbackEnabled = true
        send(res, 200, snapshot)
        return true
      }
      if (route.startsWith('/sponsor/api/admin')) {
        if (!crypto.timingSafeEqual(expected, Buffer.from(digest(token), 'hex'))) throw fault('UNAUTHORIZED', 401)
        if (route === '/sponsor/api/admin/config') {
          if (req.method === 'POST') store.configure(await json(req, 128))
          else if (req.method !== 'GET') throw fault('METHOD_NOT_ALLOWED', 405)
          send(res, 200, { ...store.settings(), emergencyPaused: !accepting, mailEnabled: !!store.mailEnabled, ...(serviceOrders ? { serviceOrders } : {}) }); return true
        }
        if (req.method === 'GET' && route === '/sponsor/api/admin/applications') {
          const applications = store.list().map(row => {
            if (row.status !== 'approved' || typeof readUsage !== 'function') return row
            try {
              const raw = readUsage(row.grantId), usage = { period: 'month', online: raw.online === true }
              for (const name of ['usedBytes', 'resetsAt']) usage[name] = Number.isSafeInteger(raw[name]) && raw[name] >= 0 ? raw[name] : null
              return { ...row, usage }
            } catch { return { ...row, usage: { unavailable: true } } }
          })
          send(res, 200, { applications, capacity: store.capacity(), alerts: readAlerts?.() || [], diagnostics: readDiagnostics?.() }); return true
        }
        const match = /^\/sponsor\/api\/admin\/applications\/(R[A-F0-9]{16})\/(approve|reject|revoke|proof|delivery|delivered|activation|activation-inbox|messages|notify)$/.exec(route)
        if (!match) throw fault('NOT_FOUND', 404)
        const [, id, action] = match
        if (action === 'messages') {
          if (req.method !== 'GET' && req.method !== 'POST') throw fault('METHOD_NOT_ALLOWED', 405)
          send(res, 200, store.messages(id, '', 'operator', req.method === 'POST' ? await json(req, 8192) : undefined)); return true
        }
        if (action === 'notify' && req.method === 'POST') {
          await json(req, 128)
          const notice = store.reserveReplyNotice(id, clientIp(req))
          await mail({ to: notice.email, subject: 'DSH Remote 申请有新回复',
            text: '你的申请有新回复。请在原申请页查看：' + new URL('/sponsor/', origin).href,
            idempotencyKey: 'sponsor-reply-' + id + '-' + notice.number })
          store.replyNoticeSent(id, notice.number)
          send(res, 202, { sent: true }); return true
        }
        if (action === 'proof' && req.method === 'GET') { const proof = store.proof(id); send(res, 200, proof.bytes, proof.type); return true }
        if (action === 'delivery' && req.method === 'GET') { send(res, 200, store.delivery(id)); return true }
        if (action === 'activation' && req.method === 'POST') {
          limit(clientIp(req))
          await json(req, 128)
          send(res, 201, store.activationFile(id, '', 'operator')); return true
        }
        if (action === 'activation-inbox' && req.method === 'POST') {
          limit(clientIp(req))
          await json(req, 128)
          send(res, 202, store.sendActivation(id)); return true
        }
        if (req.method !== 'POST') throw fault('METHOD_NOT_ALLOWED', 405)
        const input = await json(req, 4096)
        send(res, 200, action === 'approve' ? store.approve(id, input) : action === 'reject' ? store.reject(id, input.note) : action === 'revoke' ? store.revoke(id, input.note) : action === 'delivered' ? store.delivered(id) : (() => { throw fault('METHOD_NOT_ALLOWED', 405) })())
      } else if (req.method === 'GET' && assets.has(route)) {
        const [name, type] = assets.get(route); send(res, 200, fs.readFileSync(path.join(__dirname, 'sponsor', name)), type)
      } else if (req.method === 'GET' && route === '/sponsor/api/config') {
        res.setHeader('access-control-allow-origin', '*') // Public capability only; no CORS for personal data/admin APIs.
        send(res, 200, { enabled: true, ...store.config(), minimumYuan: serviceOrders ? PRICE_CENTS / 100 : 1, contactEmail, activationFiles: true,
          ...(afdian ? {afdian:afdian.closed?'closed':'open'} : {}) })
      } else if (req.method === 'POST' && route === '/sponsor/api/applications') {
        const { reason } = store.config()
        if (reason) throw Object.assign(fault('CLOSED', 409), { reason })
        limit(clientIp(req))
        const input = await json(req, 128)
        send(res, 201, store.draft(undefined, undefined, { packs: input.packs }))
      } else {
        const match = /^\/sponsor\/api\/applications\/(R[A-F0-9]{16})(?:\/(contact|email|verify|qr|messages|claim|activation|activation-inbox|renew|add-packs))?$/.exec(route)
        if (!match) throw fault('NOT_FOUND', 404)
        const [, id, action] = match
        if (token.startsWith('hr1.')) {
          await billing(req, res, token, id, action)
          return true
        }
        if (req.method === 'POST' && (action === 'renew' || action === 'add-packs' && serviceOrders)) {
          limit(clientIp(req))
          const input = await json(req, 128)
          send(res, 201, store.draft(id, token, { kind: action === 'add-packs' ? 'packs' : 'renew', packs: input.packs }))
        } else if (req.method === 'POST' && action === 'verify') {
          limit(clientIp(req))
          send(res, 200, store.verify(id, (await json(req, 256)).code))
        } else if (action === 'messages' && ['GET', 'POST'].includes(req.method)) {
          store.status(id, token)
          if (req.method === 'POST') limit(clientIp(req))
          send(res, 200, store.messages(id, token, 'applicant', req.method === 'POST' ? await json(req, 8192) : undefined))
        } else if (req.method === 'GET' && action === 'claim') {
          limit(clientIp(req))
          send(res, 200, store.claim(id, token))
        } else if (req.method === 'POST' && action === 'activation') {
          limit(clientIp(req))
          await json(req, 128)
          send(res, 201, store.activationFile(id, token))
        } else if (req.method === 'POST' && action === 'activation-inbox') {
          limit(clientIp(req))
          const input = await json(req, 128)
          if (!/^[a-f0-9]{32}$/.test(input.deliveryId || '')) throw fault('INVALID_MESSAGE')
          send(res, 200, store.receiveActivation(id, token, input.deliveryId))
        } else if (req.method === 'GET' && !action) send(res, 200, store.status(id, token))
        else if (req.method === 'GET' && action === 'qr') {
          paymentQr(res, store.status(id, token, { payment: true }))
        } else if (req.method === 'POST' && action === 'contact') {
          limit(clientIp(req))
          send(res, 200, store.saveContact(id, token, await json(req, 2048)))
        } else if (req.method === 'POST' && (action === 'email' || !action)) {
          store.status(id, token)
          limit(clientIp(req))
          if (action === 'email') {
            const link = store.requestVerification(id, token, await json(req, 2048), clientIp(req))
            const target = new URL('/sponsor/', origin)
            target.hash = 'confirm=' + id + '.' + link.code
            await mail({ to: link.email, subject: 'DSH Remote 申请邮箱测试',
              text: '这是一封收信测试。你可以打开下方页面并确认收信：\n' + target.href,
              idempotencyKey: 'sponsor-verify-' + id + '-' + link.expiresAt })
            store.verificationSent(id, link.expiresAt)
            send(res, 202, { sent: true })
          } else send(res, 200, store.submit(id, token, await json(req)))
        } else throw fault('METHOD_NOT_ALLOWED', 405)
      }
    } catch (error) {
      const known = error.status && error.code
      send(res, known ? error.status : 503, {
        error: known ? error.code : 'SPONSOR_STORAGE_UNAVAILABLE', reason: error.reason
      })
    }
    return true
  } }
}
module.exports = { Sponsorship, createSponsorPortal, resendMailer, nextMonth, screenshot, amountCents, MAX_USERS }
