'use strict'
// Cloudflare supports a WebSocket upgrade. Only binary TLS records cross it.
const { Duplex } = require('node:stream')
const crypto = require('node:crypto')
const tls = require('node:tls')
const http = require('node:http')
const { loadIdentity, rotateIdentity } = require('./e2ee-identity.cjs')
const { DeviceStore } = require('./e2ee-devices.cjs')
const path = require('node:path')
const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const route = '/dsh/v1/encrypted'

function frame(data, opcode = 2) {
  const n = data.length
  const header = Buffer.alloc(n < 126 ? 2 : n <= 65535 ? 4 : 10)
  header[0] = 128 | opcode
  header[1] = n < 126 ? n : n <= 65535 ? 126 : 127
  if (n >= 126 && n <= 65535) header.writeUInt16BE(n, 2)
  if (n > 65535) header.writeBigUInt64BE(BigInt(n), 2)
  return Buffer.concat([header, data])
}

function websocket(socket, head) {
  let pending = head, fragmented = false
  const stream = new Duplex({
    read() { socket.resume() },
    write(bytes, _, done) { socket.write(frame(bytes), done) },
    final(done) { socket.end(frame(Buffer.alloc(0), 8), done) },
    destroy(err, done) { socket.destroy(); done(err) }
  })
  const read = chunk => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
    while (pending.length >= 2) {
      const opcode = pending[0] & 15, fin = pending[0] & 128
      let size = pending[1] & 127, off = 2
      if (pending[0] & 112 || !(pending[1] & 128) ||
          (opcode >= 8 && (!fin || size > 125))) return stream.destroy()
      if (size === 126) {
        if (pending.length < 4) return
        size = pending.readUInt16BE(2); off = 4
      } else if (size === 127) {
        if (pending.length < 10) return
        if (pending.readUInt32BE(2)) return stream.destroy()
        size = pending.readUInt32BE(6); off = 10
      }
      if (size > 65536) return stream.destroy()
      if (pending.length < off + 4 + size) return
      const payload = pending.subarray(off + 4, off + 4 + size)
      for (let i = 0; i < size; i++) payload[i] ^= pending[off + (i & 3)]
      pending = pending.subarray(off + 4 + size)
      if (opcode === 8) return stream.destroy()
      if (opcode === 9) { if (!socket.write(frame(payload, 10))) { socket.pause(); socket.once('drain', () => socket.resume()) }; continue }
      if (opcode === 10) continue
      if (opcode !== (fragmented ? 0 : 2)) return stream.destroy()
      fragmented = !fin
      if (!stream.push(payload)) socket.pause()
    }
  }
  socket.on('data', read)
  socket.on('error', () => stream.destroy())
  socket.on('close', () => stream.destroy())
  stream.on('error', () => socket.destroy())
  if (head.length) read(Buffer.alloc(0))
  return stream
}

function encryptedEntry(root, session, dispatch) {
  const directory = path.join(root, session.fixed ? digest(session.url) : 'temporary')
  const identity = session.fixed ? loadIdentity(directory) : rotateIdentity(directory)
  const devices = new DeviceStore(directory, identity)
  const active = id => {
    const d = devices.active(id)
    return d && (d.firstPublicAccessAt || Date.now() - d.createdAt < 120000)
  }
  function expireUnused() {
    for (const d of devices.routes()) if (!active(d.id)) devices.revoke(d.id)
  }
  const inner = http.createServer()
  for (const event of ['request', 'upgrade']) inner.on(event, (req, ...rest) => {
    try {
      const id = devices.authorize(req.headers['x-dsh-relay-device'])
      if (id !== req.socket.deviceId || !active(id)) return req.socket.destroy()
      devices.rememberPublicAccess(id)
      delete req.headers['x-dsh-relay-device']
      req.headers.authorization = 'Bearer ' + session.token
      dispatch(session, event, req, ...rest)
    } catch { req.socket.destroy() }
  })
  const context = tls.createSecureContext({ cert: identity.certificate, key: identity.privateKey,
    minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' })
  return {
    pair() {
      expireUnused()
      // Replace an unredeemed QR immediately, keeping paired devices intact.
      for (const d of devices.list()) if (d.active && !d.firstPublicAccessAt) devices.revoke(d.id)
      const { pairing } = devices.create({ label: 'Android', expiresAt: Date.now() + 90 * 86400000, publicUrl: session.url })
      return { url: session.url, pairing: { ...pairing, relayUrl: session.url + route } }
    },
    forget() {
      for (const d of devices.routes()) devices.revoke(d.id)
      for (const socket of session.sockets) socket.destroy()
      session.reached = false
    },
    handle(event, req, socket, head) {
      if (event === 'request') {
        socket.writeHead(404, { 'cache-control': 'no-store' })
        return socket.end()
      }
      const key = req.headers['sec-websocket-key']
      const token = /^DSHRelay ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
      const device = token && devices.routes().find(d => d.routeTokenHash === digest(token))
      if (!device || !active(device.id) || req.url !== route || req.method !== 'GET' ||
          req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
          !/^[\w+/]{22}==$/.test(key || '')) return socket.destroy()
      const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
      const stream = websocket(socket, head)
      const secure = new tls.TLSSocket(stream, { isServer: true, secureContext: context })
      const timer = setTimeout(() => socket.destroy(), 10000)
      const expiry = setInterval(() => { if (!active(device.id)) socket.destroy() }, 5000)
      socket.once('close', () => { clearTimeout(timer); clearInterval(expiry); secure.destroy() })
      secure.on('error', () => socket.destroy())
      secure.once('secure', () => {
        clearTimeout(timer)
        secure.deviceId = device.id
        inner.emit('connection', secure)
      })
    }
  }
}
module.exports = { encryptedEntry }
