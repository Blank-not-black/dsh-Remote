'use strict'
const { fault } = require('./registry.cjs')

// One bounded JSON line for each state transition, then unmodified TCP bytes.
// Pausing and unshifting the tail preserves coalesced handshake + HTTP packets.
function line(socket, timeout = 10000, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0), length = 0
    const timer = setTimeout(() => finish(fault('HANDSHAKE_TIMEOUT', 408)), timeout)
    const clean = () => { clearTimeout(timer); socket.off('data', data); socket.off('error', error); socket.off('close', closed) }
    const finish = (err, result) => { clean(); err ? reject(err) : resolve(result) }
    const error = () => finish(fault('CHANNEL_ERROR', 503))
    const closed = () => finish(fault('CHANNEL_CLOSED', 503))
    const data = chunk => {
      const end = chunk.indexOf(10)
      const count = end < 0 ? chunk.length : end
      if (length + count > maxBytes) return finish(fault('HANDSHAKE_TOO_LARGE', 413))
      if (length + count > buffered.length) {
        const next = Buffer.allocUnsafe(Math.min(maxBytes, Math.max(buffered.length * 2, length + count, 256)))
        buffered.copy(next, 0, 0, length)
        buffered = next
      }
      chunk.copy(buffered, length, 0, count)
      length += count
      if (end < 0) return
      socket.pause()
      const tail = chunk.subarray(end + 1)
      if (tail.length) socket.unshift(tail)
      try { finish(null, JSON.parse(buffered.subarray(0, length).toString('utf8'))) } catch { finish(fault('INVALID_HANDSHAKE')) }
    }
    socket.on('data', data); socket.once('error', error); socket.once('close', closed)
    socket.resume()
  })
}
function send(socket, value) { if (!socket.destroyed) socket.write(JSON.stringify(value) + '\n') }
function link(left, right) {
  left.on('error', () => right.destroy()); right.on('error', () => left.destroy())
  // pipe() ends the destination after EOF. Let its queued writes drain before closing.
  left.once('close', () => { if (!left.readableEnded) right.destroy() })
  right.once('close', () => { if (!right.readableEnded) left.destroy() })
  left.pipe(right); right.pipe(left)
  left.resume(); right.resume()
}
module.exports = { line, send, link }
