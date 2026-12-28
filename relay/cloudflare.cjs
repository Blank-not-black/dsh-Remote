'use strict'
// Optional, temporary Cloudflare Quick Tunnel. No shell, login or system install.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { pipeline } = require('node:stream/promises')

// https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2
const version = '2026.12.2'
const assets = {
  'win32-x64': ['windows-amd64.exe', '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
  'win32-ia32': ['windows-386.exe', '017709a6d7e6bebb1e6691a0e856002a78ba1431531a31495ce85a04c69305b1'],
  'linux-x64': ['linux-amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
  'linux-arm64': ['linux-arm64', '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
  'linux-arm': ['linux-arm', 'e175a36a85d351d0eb2078bd1f7b7b1ce65330644ab85ce30849244f4eb60010'],
}
const failed = code => Object.assign(new Error(code), { reason: code })
const limit = 100 * 1024 * 1024
async function verify(file, checksum, signal) {
  const stat = await fs.promises.lstat(file)
  if (!stat.isFile() || stat.size > limit) throw failed('INTEGRITY')
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk)
  if (hash.digest('hex') !== checksum) throw failed('INTEGRITY')
}

async function executable(dir, signal, downloading) {
  await fs.promises.mkdir(dir, { mode: 0o700, recursive: true })
  const custom = process.env.DSH_REMOTE_CLOUDFLARED
  if (custom) {
    if (!path.isAbsolute(custom)) throw failed('BINARY')
    return custom
  }
  const asset = assets[process.platform + '-' + process.arch]
  if (!asset) {
    for (const file of ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared']) {
      if (fs.existsSync(file)) return file
    }
    throw failed('BINARY')
  }
  const [name, checksum] = asset
  const file = path.join(dir, version + '-' + name)
  if (!fs.existsSync(file)) {
    downloading()
    const tmp = file + '.' + crypto.randomBytes(12).toString('hex')
    try {
      const url = 'https://github.com/cloudflare/cloudflared/releases/download/' + version + '/cloudflared-' + name
      const response = await fetch(url, { signal })
      if (!response.ok || !response.url.startsWith('https://') || Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel()
        throw failed('DOWNLOAD')
      }
      await pipeline(response.body, async function * (source) {
        let size = 0
        for await (const chunk of source) {
          size += chunk.length
          if (size > limit) throw failed('DOWNLOAD')
          yield chunk
        }
      }, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o700 }), { signal })
      await verify(tmp, checksum, signal)
      await fs.promises.rename(tmp, file)
    } finally {
      await fs.promises.unlink(tmp).catch(() => {})
    }
  }
  await verify(file, checksum, signal)
  return file
}

function fixedOrigin(value) {
  if (typeof value !== 'string' || value.length > 253 ||
      !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/?$/i.test(value)) return ''
  const url = new URL(value)
  if (/(?:^|\.)(?:localhost|local|internal|trycloudflare\.com|lan|home|arpa)$/i.test(url.hostname)) return ''
  return url.origin
}

class QuickTunnel {
  constructor({ dispatch, revoke, launch = spawn, prepare = executable, directory = path.join(os.homedir(), '.dsh-remote', 'cloudflare') }) {
    this.directory = directory
    this.dispatch = dispatch
    this.revoke = revoke
    this.launch = launch
    this.prepare = prepare
    this.error = ''
  }
  status() {
    const s = this.current
    if (!s) return { phase: this.error ? 'failed' : 'off', error: this.error }
    const ready = s.url && s.registered
    return { phase: ready ? 'registered' : s.phase, url: ready ? s.url : '', reached: !!s.reached,
      ...(s.fixed ? { fixed: true, port: s.port } : {}), ...(s.encrypted ? { encrypted: true } : {}) }
  }
  pairing() {
    if (this.status().phase !== 'registered') return null
    if (this.current.entry) return this.current.entry.pair()
    return { url: this.current.url, token: this.current.token }
  }
  stop(error = '') {
    const s = this.current
    this.current = null
    this.error = error
    if (!s) return
    s.abort.abort()
    clearTimeout(s.timer)
    s.listener?.close()
    for (const socket of s.sockets) socket.destroy()
    if (s.child?.pid && s.child.exitCode === null && !s.child.signalCode) s.child.kill('SIGKILL')
    this.revoke(s.id)
  }
  start({ fixed = false, url, port = 18787, encrypted = false } = {}) {
    if (this.current) return this.status()
    const origin = fixed && fixedOrigin(url)
    if (fixed && (!origin || !Number.isInteger(port) || port < 1024 || port > 65535)) throw failed('ADDRESS')
    if ((fixed || encrypted) && process.env.DSH_REMOTE_RELAY_E2EE === '0') throw failed('POLICY')
    this.error = ''
    const s = this.current = { phase: 'starting', fixed, encrypted: fixed || encrypted, url: origin || '', port: fixed ? port : 0, sockets: new Set(), abort: new AbortController(),
      token: crypto.randomBytes(32).toString('base64url'), id: crypto.randomBytes(16).toString('hex') }
    s.timer = setTimeout(() => this.stop('TIMEOUT'), 180000)
    this.run(s).catch(error => {
      if (this.current === s) this.stop(error.reason || (s.phase === 'downloading' ? 'DOWNLOAD' : 'BINARY'))
    })
    return this.status()
  }
  async run(s) {
    const dir = this.directory
    if (s.encrypted) {
      try { s.entry = require('./tunnel-ws.cjs').encryptedEntry(path.join(dir, 'devices'), s, this.dispatch) }
      catch { throw failed('IDENTITY') }
    }
    const bin = s.fixed ? null : await this.prepare(dir, s.abort.signal, () => { s.phase = 'downloading' })
    if (this.current !== s) return
    s.phase = 'starting'
    // Only the mobile entry point listens here. Never forward to the LAN management port.
    const listener = s.listener = http.createServer()
    listener.maxConnections = 64
    listener.on('connection', socket => {
      s.sockets.add(socket)
      socket.once('close', () => s.sockets.delete(socket))
    })
    for (const event of ['request', 'upgrade']) listener.on(event, (req, ...rest) => {
      if (this.current !== s || !s.registered || !s.url) return req.socket.destroy()
      if (s.entry) return s.entry.handle(event, req, ...rest)
      this.dispatch(s, event, req, ...rest)
    })
    listener.on('error', () => { if (this.current === s) this.stop('LISTENER') })
    listener.listen({ port: s.port, host: '127.0.0.1', signal: s.abort.signal })
    await once(listener, 'listening', { signal: s.abort.signal })
    if (this.current !== s) return
    if (s.fixed) {
      s.registered = true
      clearTimeout(s.timer)
      return
    }
    const origin = 'http://127.0.0.1:' + listener.address().port
    const env = { HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir }
    for (const key of ['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG']) if (process.env[key]) env[key] = process.env[key]
    const child = s.child = this.launch(bin, ['tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:0',
      '--grace-period', '1s', '--protocol', 'http2', '--url', origin],
      { cwd: dir, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    child.once('error', () => { if (this.current === s) this.stop('BINARY') })
    child.once('exit', () => { if (this.current === s) this.stop('DISCONNECTED') })
    clearTimeout(s.timer)
    s.timer = setTimeout(() => this.stop('TIMEOUT'), 60000)
    for (const stream of [child.stdout, child.stderr]) {
      let partial = ''
      stream.setEncoding('utf8')
      stream.on('data', chunk => {
        if (this.current !== s) return
        const lines = (partial + chunk).split(/[\r\n]/)
        partial = lines.pop().slice(-2048)
        for (const line of lines) {
          const match = line.match(/\|\s+(https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com)\s+\|/i)
          if (match && !s.url) s.url = match[1]
          if (line.includes('Registered tunnel connection')) s.registered = true
          if (/Unregistered tunnel connection|Retrying connection|Connection terminated|Serve tunnel error/i.test(line)) {
            s.registered = false
            s.phase = 'reconnecting'
          }
          if (s.registered && s.url) clearTimeout(s.timer)
        }
      })
    }
  }
}
module.exports = { QuickTunnel, executable }
