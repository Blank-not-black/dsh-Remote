'use strict'

const { lanCandidates } = require('../packages/plugin/lan-addresses.cjs')

// Embedded into gateway.js by scripts/embed-lan.mjs. Only Node built-ins.
function createLanPairing(options) {
  const crypto = require('node:crypto'), dgram = require('node:dgram')
  const clock = options.clock || Date.now
  const instanceId = crypto.randomBytes(16).toString('hex')
  let secret = null, expiresAt = 0, socket = null, timer = null, failures = 0, error = '', revision = 0
  const challenges = new Map(), peers = new Map()
  const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }) }
  const localPeer = address => {
    const ip = String(address || '').replace(/^::ffff:/, '')
    if (ip === '::1' || /^(fc|fd)[0-9a-f]{2}:/i.test(ip) || /^fe[89ab][0-9a-f]:/i.test(ip)) return true
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false
    const bytes = ip.split('.').map(Number)
    if (bytes.length !== 4 || bytes.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
    return bytes[0] === 10 || bytes[0] === 127 || bytes[0] === 192 && bytes[1] === 168
      || bytes[0] === 172 && bytes[1] >= 16 && bytes[1] <= 31 || bytes[0] === 169 && bytes[1] === 254
  }
  const active = () => !!secret && clock() < expiresAt && options.deviceMode()
  const status = () => ({ supported: true, enabled: active() && !!socket, expiresAt: active() ? expiresAt : 0,
    port: Number(options.discoveryPort || 8788), error })
  // An already paired client can find its own host after DHCP changes. This
  // does not enable public discovery, issue a credential or authenticate HTTP.
  let listening = null, routesEnabled = false
  const recent = new Map()
  const canListen = () => !/^(127\.|localhost$|\[?::1\]?$)/i.test(options.host)
  function sameSubnet(ip) {
    if (ip.startsWith('127.')) return options.discoveryHost === '127.0.0.1'
    const bytes = ip.split('.').map(Number)
    try {
      const { adapters } = lanCandidates({ host: options.host, advertised: options.advertised, choices: options.choices, interfaces: options.interfaces })
      return adapters.some(nic => {
        if (!localPeer(nic.address) || !nic.netmask) return false
        const mask = nic.netmask.split('.').map(Number)
        return mask.some(Boolean) && nic.address.split('.').every((octet, i) => ((Number(octet) ^ bytes[i]) & mask[i]) === 0)
      })
    } catch { return false }
  }
  function replyRoute(query, peer, candidate) {
    if (!routesEnabled || typeof query.proof !== 'string' || !/^[a-f0-9]{64}$/.test(query.proof)) return
    const id = options.hostId()
    if (!id) return
    const proof = crypto.createHmac('sha256', id).update('dsh-rediscover-v1\n' + query.nonce).digest()
    if (!crypto.timingSafeEqual(proof, Buffer.from(query.proof, 'hex'))) return
    const now = clock()
    for (const [nonce, item] of recent) {
      if (now - item.at > 60000) recent.delete(nonce)
      else if (item.ip === peer.address && now - item.at < 250) return
    }
    if (recent.has(query.nonce) || recent.size >= 512 || !sameSubnet(peer.address)) return
    recent.set(query.nonce, { ip: peer.address, at: now })
    const reply = Buffer.from(JSON.stringify({ type: 'dsh-remote-route', version: 1, nonce: query.nonce, port: options.port }))
    candidate.send(reply, peer.port, peer.address, () => {})
  }
  function close() {
    revision++
    secret = null; expiresAt = 0; challenges.clear(); peers.clear()
    clearTimeout(timer); timer = null
    if (!routesEnabled && socket) { try { socket.close() } catch {} socket = null }
  }
  function shutdown() {
    routesEnabled = false
    recent.clear()
    close()
  }
  async function listen() {
    if (socket) return
    if (listening) return listening
    // Both hosts must receive the client's subnet broadcast on the fixed
    // discovery port. Each validates its own identity and replies over UDP
    // with its own TCP port. Do not load-balance packets with reusePort.
    const candidate = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    listening = new Promise((resolve, reject) => {
      candidate.once('error', reject)
      candidate.bind(Number(options.discoveryPort || 8788), options.discoveryHost || '0.0.0.0', () => {
        candidate.removeListener('error', reject); resolve()
      })
    }).then(() => {
      if (!routesEnabled && !secret) { candidate.close(); return }
      socket = candidate
      socket.unref?.()
      socket.on('error', () => {
        if (socket !== candidate) return
        shutdown(); error = 'DISCOVERY_SOCKET_FAILED'
      })
      socket.on('message', (message, peer) => {
        if (socket !== candidate || message.length < 256 || message.length > 512 || !localPeer(peer.address) || !peer.port) return
        let query
        try { query = JSON.parse(message.toString('utf8')) } catch { return }
        if (query?.version !== 1 || typeof query.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(query.nonce)) return
        if (query.type === 'dsh-remote-rediscover') return replyRoute(query, peer, candidate)
        if (!active() || query.type !== 'dsh-remote-discover') return
        if (!peer.address.startsWith('127.') && !sameSubnet(peer.address)) return
        const now = clock(), previous = peers.get(peer.address)
        if (previous && now - previous.at < 500) return
        if (peers.size >= 128 && !peers.has(peer.address)) return
        peers.set(peer.address, { at: now, count: previous?.count || 0 })
        const reply = Buffer.from(JSON.stringify({ type: 'dsh-remote-host', version: 1, nonce: query.nonce,
          instanceId, name: String(options.name || 'DSH Remote').slice(0, 40), port: options.port }))
        if (reply.length <= message.length) candidate.send(reply, peer.port, peer.address, () => {})
      })
    }).catch(() => {
      try { candidate.close() } catch {}
      error = 'DISCOVERY_PORT_UNAVAILABLE'
      fail(503, error)
    }).finally(() => { listening = null })
    return listening
  }
  async function enableRoutes() {
    if (!canListen() || !options.hostId?.()) return false
    routesEnabled = true
    await listen()
    return !!socket
  }
  async function open() {
    close(); error = ''
    const openingRevision = revision
    if (!options.deviceMode()) fail(409, 'DEVICE_KEYS_REQUIRED')
    if (!canListen()) fail(409, 'LAN_LISTENER_REQUIRED')
    const code = crypto.randomBytes(10).toString('hex').toUpperCase()
    secret = crypto.createHash('sha256').update(code).digest(); failures = 0
    expiresAt = clock() + 10 * 60 * 1000
    try { await listen() } catch (err) {
      if (revision === openingRevision) close()
      throw err
    }
    if (revision !== openingRevision || !socket) fail(409, 'PAIRING_CLOSED')
    timer = setTimeout(close, 10 * 60 * 1000); timer.unref?.()
    return { ...status(), code: code.match(/.{4}/g).join('-') }
  }
  const proof = (role, transcript) => crypto.createHmac('sha256', secret).update(role + '\n' + transcript).digest('hex')
  function pair(address, input) {
    address = String(address || '').replace(/^::ffff:/, '')
    if (!localPeer(address)) fail(403, 'LAN_ONLY')
    if (!active()) { close(); fail(410, 'PAIRING_CLOSED') }
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'BAD_REQUEST')
    const now = clock()
    for (const [id, challenge] of challenges) if (challenge.expires <= now) challenges.delete(id)
    if (input.step === 'hello') {
      const limit = peers.get(address) || { at: 0, count: 0 }
      if (limit.count >= 12 || challenges.size >= 32 || peers.size >= 128 && !peers.has(address)) fail(429, 'PAIRING_RATE_LIMIT')
      peers.set(address, { ...limit, count: limit.count + 1 })
      if (input.instanceId !== instanceId || !/^[a-f0-9]{32}$/.test(input.nonce || '')
          || typeof input.clientPublic !== 'string' || input.clientPublic.length > 200
          || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.clientPublic)
          || Buffer.from(input.clientPublic, 'base64').toString('base64') !== input.clientPublic) fail(400, 'BAD_REQUEST')
      let clientKey, shared
      const keys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      try {
        clientKey = crypto.createPublicKey({ key: Buffer.from(input.clientPublic, 'base64'), format: 'der', type: 'spki' })
        if (clientKey.asymmetricKeyType !== 'ec' || clientKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') fail(400, 'BAD_KEY')
        shared = crypto.diffieHellman({ privateKey: keys.privateKey, publicKey: clientKey })
      } catch { fail(400, 'BAD_KEY') }
      const serverPublic = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
      const challengeId = crypto.randomBytes(16).toString('hex')
      const transcript = ['dsh-lan-v1', instanceId, challengeId, input.nonce, input.clientPublic, serverPublic].join('\n')
      challenges.set(challengeId, { address, shared, transcript, expires: now + 30000 })
      return { challengeId, serverPublic, serverProof: proof('server', transcript) }
    }
    if (input.step !== 'finish') fail(400, 'BAD_REQUEST')
    const challenge = challenges.get(input.challengeId)
    challenges.delete(input.challengeId) // A challenge can be used only once, including failed attempts.
    if (!challenge || challenge.address !== address || challenge.expires <= now) fail(410, 'CHALLENGE_EXPIRED')
    const expected = proof('client', challenge.transcript), supplied = String(input.proof || '')
    if (!/^[a-f0-9]{64}$/.test(supplied) || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      failures++; if (failures >= 10) close()
      fail(401, 'PAIRING_CODE_INVALID')
    }
    const entry = options.issueDevice()
    if (!entry) fail(503, 'DEVICE_KEY_WRITE_FAILED')
    const key = crypto.createHmac('sha256', secret).update('key\n' + challenge.transcript + '\n').update(challenge.shared).digest()
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(challenge.transcript))
    const hostId = options.hostId?.() || undefined
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ token: entry.token, deviceId: entry.id, hostId })), cipher.final()])
    const result = { iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') }
    close() // Successful pairing closes discovery and the one-time code.
    return result
  }
  return { open, close, status, pair, localPeer, enableRoutes, shutdown }
}

module.exports = { createLanPairing }
