'use strict'

// Test-only transport. There is no CLI, external resolver, plaintext mode or write path.
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const { once } = require('node:events')
const { parsePublicEntry, verifyEntryTransition, reverifyEntryTrust, evaluateEntryEvidence } = require('../../lib/public-entry.cjs')
const { selectPath } = require('../../lib/p2p-policy.cjs')
const { validatePairing, connectPinned, DEVICE_PROTOCOL } = require('../../relay/e2ee-channel.cjs')

const HOST = '127.0.0.1'
const TIMEOUT = 3000
const PROTOCOL = 'dsh-direct-lab'
const fault = code => Object.assign(new Error(code), { code })

function labPort(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw fault('invalid-lab-port')
  return port
}

// In-memory handoff stands in for an already trusted signaling channel.
// The one-shot capability is scoped to a profile + device + pinned host. No secrets travel with it.
function offerPeer({ server, profile, hostId, deviceId, expiresAt, signal }) {
  const address = server.address()
  if (address?.address !== HOST || !Number.isFinite(expiresAt) || expiresAt > Date.now() + 30000) throw fault('invalid-offer')
  let used = false
  return target => {
    if (used || signal?.aborted || expiresAt <= Date.now()) throw fault('stale-offer')
    used = true
    if (profile !== target.profile || hostId !== target.hostId || deviceId !== target.deviceId) throw fault('offer-mismatch')
    return labPort(address.port)
  }
}

async function dial(port) {
  const socket = net.connect({ host: HOST, port: labPort(port) })
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(TIMEOUT) })
    return socket
  } catch (error) {
    socket.destroy()
    throw error.name === 'AbortError' ? fault('ETIMEDOUT') : error
  }
}

function openEntry(entry, ca) {
  if (!['alpha.relay.test', 'beta.relay.test'].includes(entry.hostname)) throw fault('invalid-lab-entry')
  return new Promise((resolve, reject) => {
    // Fixed test mapping. Authenticate the configured DNS name, never the loopback IP.
    const req = https.request({
      host: HOST, port: labPort(entry.port), servername: entry.hostname, ca, minVersion: 'TLSv1.3',
      rejectUnauthorized: true, agent: false, signal: AbortSignal.timeout(TIMEOUT),
      path: entry.pathPrefix + 'tunnel', headers: { host: entry.host, connection: 'Upgrade', upgrade: PROTOCOL },
    })
    req.on('error', reject)
    req.on('response', res => { res.destroy(); reject(fault('upgrade-rejected')) })
    req.on('upgrade', (res, socket, head) => {
      if (res.statusCode !== 101 || res.headers.upgrade !== PROTOCOL || head.length || !socket.authorized) {
        socket.destroy()
        return reject(fault('upgrade-rejected'))
      }
      resolve(socket)
    })
    req.end()
  })
}

async function read(channel, pairing, token, file) {
  const agent = new http.Agent({ keepAlive: false })
  agent.createConnection = () => channel
  try {
    return await new Promise((resolve, reject) => {
      const req = http.get({
        agent, host: 'localhost', signal: AbortSignal.timeout(TIMEOUT),
        path: file ? '/fs/file?path=direct-lab.bin&download=1' : '/api/host-state-access',
        headers: { authorization: 'Bearer ' + token, 'x-dsh-relay-device': pairing.deviceId + '.' + pairing.deviceSecret },
      }, res => {
        res.on('error', reject)
        if (res.statusCode !== 200) {
          res.destroy()
          return reject(fault('read-' + res.statusCode))
        }
        let size = 0
        const chunks = []
        res.on('data', chunk => {
          size += chunk.length
          if (size > 65536) return res.destroy(fault('read-too-large'))
          chunks.push(chunk)
        })
        res.on('end', () => resolve(Buffer.concat(chunks)))
      })
      req.on('error', reject)
    })
  } finally { agent.destroy() }
}

// The endpoint deliberately closes each HTTP connection. Check both TLS layers on each new socket.
async function readPinned({ transport, pairing, token, candidate, trust, file }) {
  let channel
  try {
    channel = await connectPinned({ socket: transport, pairing, timeoutMs: TIMEOUT })
    const tls = channel.getProtocol()
    const observedHostId = channel.getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase()
    if (candidate) reverifyEntryTrust(trust, candidate, {
      observedHostId, entryOwnerId: observedHostId, certificateIdentity: candidate.entry.tlsIdentity,
    })
    return { body: await read(channel, pairing, token, file), tls, observedHostId }
  } finally {
    channel?.destroy()
    transport.destroy()
  }
}

async function readLoopback({ enabled, pairing: input, token, profile, offer, entry, trust, ca,
  policy = 'auto', allowRelay = false, relay, file = false } = {}) {
  if (enabled !== true || !process.env.NODE_TEST_CONTEXT) throw fault('lab-disabled')
  if (!['auto', 'fixed', 'no-relay'].includes(policy) || !profile?.trim() || !token ||
      Boolean(offer) === Boolean(entry)) throw fault('invalid-request')
  const pairing = validatePairing(input)
  if (pairing.protocol !== DEVICE_PROTOCOL) throw fault('device-required')
  let type = offer ? 'p2p-direct' : 'self-hosted'
  let transport, port, candidate
  if (offer) {
    port = offer({ profile, hostId: pairing.fingerprint, deviceId: pairing.deviceId })
    try { transport = await dial(port) }
    catch (error) {
      // Only a failed TCP dial can fall back. Never retry a TLS failure or an HTTP request.
      if (!['ECONNREFUSED', 'ETIMEDOUT'].includes(error.code) || policy !== 'auto' ||
          allowRelay !== true || relay?.userDesignatedRelay !== true) throw error
      type = 'self-relay'
      port = relay.port
      transport = await dial(port)
    }
  } else {
    candidate = { entry: parsePublicEntry(entry), hostId: pairing.fingerprint, profileId: profile, entryOwnerId: pairing.fingerprint }
    const transition = verifyEntryTransition(trust, candidate)
    if (!transition.allowed) throw fault(transition.status)
    transport = await openEntry(candidate.entry, ca)
  }
  const options = { pairing, token, candidate, trust }
  const probe = await readPinned({ ...options, transport })
  if (typeof JSON.parse(probe.body)?.writable !== 'boolean') throw fault('invalid-probe')
  const { tls, observedHostId } = probe
  const route = selectPath({ policy, fixedPathId: type, expectedHostId: pairing.fingerprint, targetProfile: profile,
    requireE2ee: true, allowRelay, candidates: [{ id: type, type, profile, reachable: true,
      verifiedHostId: observedHostId, deviceAuthOk: true, protection: 'e2ee', userDesignatedRelay: relay?.userDesignatedRelay }] })
  if (route.action !== 'connect') throw fault(route.reason)
  const evidence = candidate && evaluateEntryEvidence({
    dns: { ok: true }, reachable: { ok: true, scope: 'local' }, networkView: 'lan',
    tls: { ok: true, identityMatches: true }, expectedHostId: pairing.fingerprint, observedHostId,
    hostIdentity: { verified: true, hostId: observedHostId }, deviceAuth: { ok: true },
    protection: 'e2ee', requiresE2ee: true, httpRead: { ok: true }, realtime: { ok: false },
  })
  let body = probe.body
  if (file) {
    const next = candidate ? await openEntry(candidate.entry, ca) : await dial(port)
    body = (await readPinned({ ...options, transport: next, file: true })).body
  }
  return { path: route.path, tls, evidence, body }
}

module.exports = { offerPeer, readLoopback }
