'use strict'

// Also embedded in the standalone gateway by scripts/embed-lan.mjs.
function configuredAdvertisedHosts(value = process.env.DSH_REMOTE_ADVERTISE_HOSTS) {
  const hosts = new Set()
  for (const host of String(value || '').split(/[\s,]+/)) {
    if (!host || host.length > 253 || /^(?:0\.|127\.)|(?:^|\.)localhost$/i.test(host)) continue
    if (!host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) continue
    // Reject malformed IPv4 and short/hex numeric aliases interpreted as loopback by browsers.
    try { if (new URL('http://' + host).hostname === host.toLowerCase()) hosts.add(host.toLowerCase()) } catch {}
  }
  return [...hosts]
}

function lanAdapterKind(name) {
  const key = String(name).normalize('NFKC').trim().toLowerCase()
  // A Hyper-V external switch can be the host's only physical LAN route.
  // Match known host-only switches, even with a vendor prefix or localized alias.
  if (/(?:vethernet|hyper[- ]?v|虚拟以太网|虛擬乙太網)/.test(key) &&
      /default[ -]?switch|(?:默[认認]|預設)交[换換][机機器]|\bwsl\d*\b|\b(?:docker(?:nat)?|nat|internal|private)\b|内部交换机|专用交换机/.test(key)) return 'isolated'
  if (/\bhost[ -]?only\b|仅主机|僅限主機|\bvmnet\d+\b|\bvboxnet\d+\b|(?:^|\s)docker(?:nat|\s+desktop)\b/.test(key)) return 'isolated'
  if (/^(?:docker\d+|docker_gwbridge|br-[a-f0-9]{6,}|virbr\d+(?:-nic)?|veth[a-f0-9]+|lxcbr\d+|lxdbr\d+|podman\d+|cni\d+|flannel\.\d+|kube-ipvs\d+|awdl\d+|llw\d+)$/.test(key)) return 'isolated'
  if (/flclash|clash(?:[ -]?meta)?$|mihomo|sing-box|meta tunnel/.test(key)) return 'proxy'
  if (/^(?:本地连接|區域連線|local area connection)\s*\*\s*\d+$|wi-?fi direct/.test(key)) return 'hotspot'
  if (/radmin vpn/.test(key)) return 'vpn'
  if (/tailscale|zerotier|wireguard|vpn|virtual|vethernet|hyper-v|bluetooth|蓝牙|^(?:utun|tun|tap|wg|zt|ppp)/.test(key)) return 'overlay'
  return /wi-?fi|wlan|无线|airport/.test(key) ? 'wifi' : 'other'
}

// Re-read on every request so DHCP changes and adapter renames take effect.
// Explicit advertisements may name a NAT endpoint absent from local interfaces.
function lanCandidates({ host = '0.0.0.0', advertised = [], choices = new Map(), interfaces = require('node:os').networkInterfaces } = {}) {
  const { isIPv4 } = require('node:net')
  // One checkbox per reachable listener address, even on multihomed bridges.
  const candidates = new Map(), matching = []
  const add = (ip, kind, priority) => {
    if (!candidates.has(ip) || priority < candidates.get(ip).priority) candidates.set(ip, { ip, kind, priority })
  }
  for (const ip of advertised) add(ip.toLowerCase(), 'configured', -1)
  let groups
  try { groups = Object.entries(interfaces()) } catch { groups = [] }
  for (const [name, group] of groups) {
    const adapter = lanAdapterKind(name)
    for (const nic of group || []) {
      const ip = nic?.address
      if (nic?.internal || !['IPv4', 4].includes(nic?.family) || !isIPv4(ip) ||
          /^(?:0|127)\./.test(ip) || Number(ip.split('.')[0]) >= 224 ||
          !['0.0.0.0', '::', ip].includes(host)) continue
      const kind = host === ip ? 'configured' : /^198\.1[89]\./.test(ip) ? 'proxy' :
        adapter === 'isolated' || adapter === 'proxy' ? adapter : ip.startsWith('169.254.') ? 'linkLocal' : adapter
      add(ip, kind, { configured:-1, wifi:0, other:0, overlay:1, hotspot:2, vpn:3, linkLocal:4, isolated:5, proxy:6 }[kind])
      matching.push(nic)
    }
  }
  const sorted = [...candidates.values()].sort((a,b) => a.priority - b.priority)
  const options = sorted.map(({ ip, kind, priority }) => {
    // With no normal LAN, allow a hotspot, VPN or a direct cable as a fallback.
    const recommended = priority <= 1 || priority < 5 && priority === sorted[0].priority
    return { ip, kind, recommended, enabled: choices.get(ip) ?? recommended, custom: choices.has(ip) }
  })
  const addresses = options.filter(o => o.enabled).map(o => o.ip)
  const ignored = new Set(options.filter(o => !o.enabled).map(o => o.ip))
  return { addresses, options, ignored, adapters: matching.filter(nic => !ignored.has(nic.address)) }
}

// AccountTree.normalizedRoutes caps each host record at twelve routes.
function lanTreeUrls(addresses, port, relay) {
  const urls = [...new Set(addresses)].filter(require('node:net').isIPv4).slice(0, relay ? 11 : 12)
    .map(ip => 'http://' + ip + ':' + port)
  if (relay) urls.push(relay)
  return urls
}

module.exports = { configuredAdvertisedHosts, lanAdapterKind, lanCandidates, lanTreeUrls }
