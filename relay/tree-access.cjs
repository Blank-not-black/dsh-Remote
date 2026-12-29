'use strict'
// Service ledger only. No names, local addresses, device lists or tree snapshots.
const crypto = require('node:crypto')
const { digest, fault, endpoints, live } = require('./registry.cjs')
const MAX_HOSTS = 3
const valid = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
function binding(proof) {
  if (!valid(proof)) throw fault('TREE_PROOF_REQUIRED', 403)
  return digest('relay-service-v1\0' + proof)
}
function seatKey(proof, id) {
  return 'dsrp_' + id + '.' + crypto.createHmac('sha256', proof).update('relay-seat-v1\0' + id).digest('base64url')
}
const fingerprint = seat => seat.treeFingerprint || (seat.publicKey && digest(seat.publicKey))
const members = root => endpoints(root).filter(s => !s.detachedAt)
const active = (root, now) => !root.revokedAt && (live(root, now) || !!root.afdianPending?.length)
function checkFree(state, fp, now, excludeRoot) {
  if (!valid(fp)) throw fault('INVALID_TARGET')
  if (state.grants.some(g => g !== excludeRoot && active(g, now) && members(g).some(s => fingerprint(s) === fp))) {
    throw fault('HOST_ALREADY_CONFIGURED', 409)
  }
}
function attach(state, root, fp, proof, now) {
  if (root.treeBinding !== binding(proof)) throw fault('TREE_MISMATCH', 403)
  if (members(root).some(s => fingerprint(s) === fp)) return
  if (members(root).length >= MAX_HOSTS) throw fault('TREE_HOST_LIMIT', 409)
  checkFree(state, fp, now)
  const id = crypto.randomBytes(8).toString('hex')
  const domain = 'r-' + id + '.' + state.baseDomain
  if (state.grants.some(g => endpoints(g).some(s => s.id === id || s.domain === domain)) ||
      domain === state.tunnelHost || domain === new URL(state.origin).hostname) throw fault('DOMAIN_ALREADY_ASSIGNED', 409)
  root.seats ||= []
  root.seats.push({ id, domain, publicKey: null, treeFingerprint: fp, codeHash: digest(seatKey(proof, id)) })
}
function treeAccess(registry, input, disconnect, closed = false, store) {
  const { proof, action, id, target } = input
  const hash = binding(proof)
  const now = registry.now()
  if (action === 'list') {
    const services = registry.read().grants.filter(g => g.treeBinding === hash && !g.revokedAt).map(root => ({
      id: root.id, treeIssued: !!root.treeIssued, plan: root.plan || 'standard', expiresAt: root.expiresAt, maxHosts: MAX_HOSTS,
      pending: !!root.afdianPending?.length, active: active(root, now),
      seats: members(root).map(s => ({ id: s.id, fingerprint: fingerprint(s), pending: !s.publicKey }))
    }))
    // Pricing remains owned by the order service. Period limits and the
    // number of computers in a subscription are independent quantities.
    return { services, maxHosts: MAX_HOSTS,
      ...(store?.serviceOrders ? { currency: 'CNY', maxInitialPeriods: require('./sponsor-orders.cjs').MAX_PERIODS } : {}) }
  }
  if (action === 'key') {
    const state = registry.read()
    const root = state.grants.find(g => g.id === id && g.treeBinding === hash && active(g, now))
    if (root?.treeIssued && !root.detachedAt && fingerprint(root) === target) {
      const source = store?.treeSource(state, id)
      if (!source) throw fault('ACTIVATION_UNAVAILABLE', 409)
      return { key: store.unseal(source.sealedCode) }
    }
    const seat = root?.seats?.find(s => !s.detachedAt && fingerprint(s) === target)
    if (!seat) throw fault('UNKNOWN_TARGET', 409)
    if (seat.publicKey == null && root.plan === 'afdian-31' && closed) throw fault('SALES_CLOSED', 409)
    return { key: seatKey(proof, seat.id) }
  }
  const removed = registry.change(state => {
    const root = state.grants.find(g => g.id === id && !g.revokedAt)
    if (!root) throw fault('UNKNOWN_TARGET', 409)
    if (action === 'link') {
      // An existing subscription can be claimed only by the already enrolled
      // computer. Replaying the same signed request cannot change its tree.
      if (!root.publicKey || root.detachedAt || typeof input.signature !== 'string' ||
          !/^[\w-]{86}$/.test(input.signature) ||
          !crypto.verify(null, Buffer.from(JSON.stringify(['dsh-relay-tree-v1', id, hash])),
            root.publicKey, Buffer.from(input.signature, 'base64url'))) throw fault('HOST_PROOF_INVALID', 403)
      if (root.treeBinding && root.treeBinding !== hash) throw fault('TREE_MISMATCH', 409)
      if (root.afdianOwner && state.grants.some(g => g.afdianOwner === root.afdianOwner && !g.revokedAt && g.treeBinding && g.treeBinding !== hash))
        throw fault('TREE_MISMATCH', 409)
      root.treeBinding = hash
      root.treeFingerprint = digest(root.publicKey)
      return
    }
    if (root.treeBinding !== hash) throw fault('TREE_MISMATCH', 403)
    if (action === 'add') {
      if (!active(root, now)) throw fault('ACTIVATION_UNAVAILABLE', 409)
      if (root.plan === 'afdian-31' && closed) throw fault('SALES_CLOSED', 409)
      attach(state, root, target, proof, now)
      return
    }
    if (action !== 'remove' || !valid(target)) throw fault('INVALID_ACTION')
    const seat = members(root).find(s => fingerprint(s) === target && s.id === input.seat)
    if (!seat) throw fault('UNKNOWN_TARGET', 409)
    // Keep the original ledger, expiry and billing key. Never re-use the old
    // tunnel/domain on reassignment, including on a remove-and-add of one host.
    if (seat === root) root.detachedAt = now || 1
    else root.seats = root.seats.filter(s => s !== seat)
    return seat.id
  })
  if (removed) disconnect(removed)
  return { ok: true }
}
module.exports = { treeAccess, binding, attach, checkFree, members, MAX_HOSTS }
