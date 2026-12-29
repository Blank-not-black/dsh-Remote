'use strict'

// Also embedded in the standalone gateway by scripts/embed-lan.mjs.
function configuredAdvertisedHosts(value = process.env.DSH_REMOTE_ADVERTISE_HOSTS) {
  const hosts = new Set()
  for (const host of String(value || '').split(/[\s,]+/)) {
    if (!host || host.length > 253 || /^(?:0\.|127\.)|(?:^|\.)localhost$/i.test(host)) continue
    if (!host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) continue
    // Reject malformed IPv4 and short/hex numeric aliases interpreted as loopback by browsers.
    try { if (new URL('http://' + host).hostname === host.toLowerCase()) hosts.add(host) } catch {}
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
  if (/tailscale|zerotier|wireguard|vpn|virtual|vethernet|hyper-v|bluetooth|蓝牙|^(?:utun|tun|tap|wg|zt|ppp)/.test(key)) return 'overlay'
  return /wi-?fi|wlan|无线|airport/.test(key) ? 'wifi' : 'other'
}

// Re-read on every request so DHCP changes and adapter renames take effect.
// Explicit advertisements may name a NAT endpoint absent from local interfaces.
function lanCandidates({ host = '0.0.0.0', advertised = [], interfaces = require('node:os').networkInterfaces } = {}) {
  const { isIPv4 } = require('node:net')
  const addresses = new Set(advertised), adapters = [], ignored = new Set(), priorities = new Map()
  let groups
  try { groups = Object.entries(interfaces()) } catch { groups = [] }
  for (const [name, group] of groups) {
    const kind = lanAdapterKind(name)
    for (const nic of group || []) {
      const ip = nic?.address
      if (nic?.internal || !['IPv4', 4].includes(nic?.family) || !isIPv4(ip) ||
          /^(?:0|127)\./.test(ip) || Number(ip.split('.')[0]) >= 224) continue
      if (!['0.0.0.0', '::', ip].includes(host) || (kind === 'isolated' && host !== ip && !addresses.has(ip))) {
        ignored.add(ip)
        continue
      }
      adapters.push(nic)
      const priority = ip.startsWith('169.254.') ? 2 : Number(kind === 'overlay')
      priorities.set(ip, Math.min(priorities.get(ip) ?? priority, priority))
    }
  }
  for (const [ip] of [...priorities].sort((a, b) => a[1] - b[1])) addresses.add(ip)
  // An address present on an eligible interface remains usable even if duplicated.
  for (const ip of addresses) ignored.delete(ip)
  return { addresses: [...addresses], adapters, ignored }
}

// AccountTree.normalizedRoutes caps each host record at twelve routes.
function lanTreeUrls(addresses, port, relay) {
  const urls = addresses.filter(require('node:net').isIPv4).slice(0, relay ? 11 : 12)
    .map(ip => 'http://' + ip + ':' + port)
  if (relay) urls.push(relay)
  return urls
}

module.exports = { configuredAdvertisedHosts, lanAdapterKind, lanCandidates, lanTreeUrls }
