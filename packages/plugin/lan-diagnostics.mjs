// Local settings only. Never turn a browser-supplied host/port into a probe
// or a firewall command. Only an unexpired snapshot can be confirmed.
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { get } from 'node:http'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { windowsFirewall } from './lan-windows.mjs'
import { linuxFirewall } from './lan-linux.mjs'
import { lanAdapterKind } from './lan-addresses.cjs'

const fail = (code, status = 409) => { throw Object.assign(new Error(code), { code, status }) }
const virtual = /virtual|vmware|vmnet|vbox|hyper-v|vethernet|docker|tailscale|zerotier|vpn|^(tun|tap|wg|br-|virbr|veth|podman|cni|zt|utun|ppp)/i

function adapters(state, interfaces, exclude) {
  const found = new Map()
  for (const [name, group] of Object.entries(interfaces)) {
    if (virtual.test(name) || ['isolated', 'overlay'].includes(lanAdapterKind(name))) continue
    for (const entry of group || []) {
      const ip = entry.address
      if (entry.internal || !isIPv4(ip) || !state.lanIPs.includes(ip) || exclude.includes(ip) ||
          !['0.0.0.0', '::', ip].includes(state.host)) continue
      if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) continue
      const prefix = Number(entry.cidr?.split('/')[1])
      // Don't open an entire 10/8, point-to-point network or unknown netmask.
      if (!Number.isInteger(prefix) || prefix < 16 || prefix > 30) continue
      const network = ip.split('.').map((part, i) => {
        const hostBits = Math.min(8, Math.max(0, 8 * (i + 1) - prefix))
        return Number(part) & (255 << hostBits)
      }).join('.')
      // Ambiguous addresses cannot safely identify one physical interface.
      found.set(ip, found.has(ip) ? null : { name, ip, cidr: network + '/' + prefix, port: state.port, pid: state.pid })
    }
  }
  return [...found.values()].filter(Boolean).slice(0, 8)
}

// Anonymous, no redirects or proxy. A local response only proves the listener
// answers on this NIC, not that a phone can cross the inbound firewall.
function probe({ ip, port }) {
  return new Promise(resolve => {
    const req = get({ hostname: ip, port, path: '/health?probe=live', agent: false, signal: AbortSignal.timeout(2500) }, res => {
      let body = ''
      res.on('error', () => resolve(false))
      res.on('data', chunk => {
        body += chunk
        if (body.length > 65536) { resolve(false); req.destroy() }
      })
      res.on('end', () => {
        try {
          const data = JSON.parse(body)
          resolve(res.statusCode === 200 && data.ok === true && data.service === 'dsh-remote')
        } catch { resolve(false) }
      })
    })
    req.on('error', () => resolve(false))
  })
}

function execute(file, args, timeout = 12000) {
  return new Promise(resolve => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }, (e, out) =>
      resolve({ code: e ? (e.killed ? 'timeout' : e.code ?? 'failed') : 0, out: out.trim() }))
  })
}

export function createLanDiagnostics({ platform = process.platform, interfaces = networkInterfaces,
  run = execute, reachable = probe, now = Date.now } = {}) {
  const tickets = new Map()
  function offer(target, result, operation) {
    const ticket = randomUUID()
    if (tickets.size >= 64) tickets.delete(tickets.keys().next().value)
    tickets.set(ticket, { target, result, operation, until: now() + 120000 })
    return ticket
  }
  return async function diagnose(input, config, readState) {
    const read = input.action === 'lanCheck'
    const saved = !read && tickets.get(input.ticket)
    if (!read) {
      tickets.delete(input.ticket)
      if (!saved || saved.until <= now() || saved.operation !== input.action) fail('LAN_CHANGED')
    }
    if (!config || config.external) return { reason: 'external', adapters: [] }
    const state = await readState()
    if (!state?.ok || !Number.isInteger(state.port) || state.port < 1 || state.port > 65535 ||
        config.port !== state.port || !Number.isInteger(state.pid) || state.pid <= 1 || !Array.isArray(state.lanIPs))
      fail('GATEWAY_UNAVAILABLE', 503)
    const port = state.port
    if (!['win32', 'linux'].includes(platform)) return { port, reason: 'unsupported', adapters: [] }
    const targets = adapters(state, interfaces(), Array.isArray(input.excluded) ? input.excluded : [])
    if (saved && !targets.some(t => Object.keys(t).every(k => t[k] === saved.target[k]))) fail('LAN_CHANGED')
    if (!targets.length) return { port, adapters: [], reason: 'noLan' }
    const firewall = platform === 'win32' ? windowsFirewall : linuxFirewall
    const rows = await Promise.all(targets.map(async target => {
      const { ip, name, cidr } = target
      const row = { ip, name, cidr }
      const selected = saved && saved.target.ip === ip
      if (!await reachable(target)) {
        if (selected) fail('LAN_CHANGED')
        return { ...row, status: 'listener' }
      }
      const context = selected ? saved : null
      const result = await firewall(target, run, context)
      if (result.status === 'changed') fail('LAN_CHANGED')
      const operation = result.status === 'permission' ? 'lanInspect' :
        result.status === 'missing' ? 'lanAllow' : null
      return { ...row, ...result, ...(operation ? { ticket: offer(target, result, operation) } : {}) }
    }))
    return { port, adapters: rows }
  }
}
