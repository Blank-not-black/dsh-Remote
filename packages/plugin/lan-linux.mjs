import { readFile } from 'node:fs/promises'

// Use only system binaries and argument arrays. No shell, root script, sudo
// password handling, global reload, enabling a firewall or changing a zone.
const firewalld = '/usr/bin/firewall-cmd'
const ufw = '/usr/sbin/ufw'
const admin = (run, file, args) => run('/usr/bin/pkexec', ['--disable-internal-agent', file, ...args], 60000)
const denied = code => code === 126 ? 'cancelled' : code === 127 || code === 'ENOENT' ? 'noAgent' :
  code === 'timeout' ? 'unverified' : 'failed'

function includesPort(list, port) {
  return list.split(/\s+/).some(token => {
    const m = /^(\d+)(?:-(\d+))?\/tcp$/.exec(token)
    return m && port >= +m[1] && port <= +(m[2] || m[1])
  })
}

function firewalldStatus(out, { name, cidr, port, ip }) {
  const zones = out.split(/\n(?=[\w-])/).filter(block =>
    /^[ \t]*interfaces:[ \t]*(.*)$/m.exec(block)?.[1].split(/\s+/).includes(name))
  const profile = zones.length === 1 && /^([a-zA-Z0-9][\w-]{0,63})(?:\s|$)/.exec(zones[0])?.[1]
  if (!profile) return { status: 'unknown' }
  const text = zones[0]
  const ports = /^[ \t]*ports:[ \t]*(.*)$/m.exec(text)?.[1]
  if (ports === undefined) return { profile, status: 'unknown' }
  let allow = includesPort(ports, port) || /^[ \t]*target: ACCEPT$/m.test(text)
  for (const line of text.split('\n').map(s => s.trim()).filter(s => s.startsWith('rule '))) {
    if (line.includes('family="ipv6"')) continue
    const destPort = /\bport port="([^"]+)" protocol="tcp"/.exec(line)
    if (destPort && !includesPort(destPort[1] + '/tcp', port)) continue
    if (/\b(drop|reject)\b/.test(line) && (destPort || !/\b(port|service|protocol|icmp-type)\b/.test(line)))
      return { profile, status: 'conflict' }
    if (!destPort || !line.endsWith(' accept') || /\b(invert|NOT|limit|ipset|mac)\b/.test(line)) continue
    if (line.includes('source ') && !line.includes('source address="' + cidr + '"')) continue
    if (line.includes('destination ') && !line.includes('destination address="' + ip + '"')) continue
    allow = true
  }
  return { profile, status: allow ? 'allowed' : 'missing' }
}

function ufwStatus(out, { name, port, ip, cidr }) {
  if (/^Status: inactive/m.test(out)) return { status: 'off' }
  if (!/^Status: active/m.test(out) || !/^Default: (allow|deny|reject) \(incoming\)/m.test(out)) return { status: 'unknown' }
  let allow = /^Default: allow \(incoming\)/m.test(out)
  for (const line of out.split('\n')) {
    const rule = /^(.*?)\s+(ALLOW|DENY|REJECT) IN\s+(\S+)/.exec(line)
    if (!rule || line.includes('(v6)')) continue
    const [dest, nic] = rule[1].trim().split(' on ')
    if (nic && nic !== name) continue
    const service = dest.replace(ip + ' ', '')
    if (!['Anywhere', ip, String(port), port + '/tcp'].includes(service)) continue
    if (rule[2] !== 'ALLOW') return { status: 'conflict' }
    if (rule[3] === 'Anywhere' || rule[3] === cidr) allow = true
  }
  return { status: allow ? 'allowed' : 'missing' }
}

// Query a single active zone without starting a service or displaying an
// authentication dialog. Some systems permit zone discovery but require
// polkit authorization even to read the runtime rule list.
async function activeZone(run, method, value) {
  const result = await run('/usr/bin/busctl', ['--system', '--auto-start=no', '--allow-interactive-authorization=no',
    '--json=short', 'call', 'org.fedoraproject.FirewallD1', '/org/fedoraproject/FirewallD1',
    'org.fedoraproject.FirewallD1.zone', method, 's', value])
  if (!result.code) {
    try { return JSON.parse(result.out).data[0] } catch {}
  }
}

// Only recognize simple, matching, saved IPv4 accepts. A disk hint can
// never authorize a write or establish what is currently in effect.
async function savedAccept(profile, { cidr, port, ip }) {
  try {
    const xml = await readFile('/etc/firewalld/zones/' + profile + '.xml', 'utf8')
    const body = xml.replace(/<!--[\s\S]*?-->/g, '')
    return (body.match(/<rule\b[^>]*>[\s\S]*?<\/rule>/g) || []).some(rule =>
      rule.includes('family="ipv4"') && rule.includes('<source address="' + cidr + '"/>') &&
      (!rule.includes('<destination') || rule.includes('<destination address="' + ip + '"/>')) &&
      rule.includes('<port port="' + port + '" protocol="tcp"/>') && rule.includes('<accept/>'))
  } catch { return false }
}

async function query(target, run, authorize) {
  if (!/^[a-zA-Z0-9][\w.:-]{0,14}$/.test(target.name)) return { status: 'unknown' }
  const profile = await activeZone(run, 'getZoneOfInterface', target.name)
  if (typeof profile === 'string' && /^[A-Za-z0-9][\w-]{0,63}$/.test(profile)) {
    const engine = 'firewalld'
    const settings = await activeZone(run, 'getZoneSettings2', profile)
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
      const ports = settings.ports?.data ?? []
      const rules = settings.rules_str?.data ?? settings.rules?.data ?? []
      if (!Object.keys(settings).length || !Array.isArray(ports) || !ports.every(Array.isArray) || !Array.isArray(rules))
        return { engine, profile, status: 'unknown' }
      const text = profile + '\n  interfaces: ' + target.name + '\n  target: ' + settings.target?.data +
        '\n  ports: ' + ports.map(pair => pair.join('/')).join(' ') + '\n  ' + rules.join('\n  ')
      return { engine, ...firewalldStatus(text, target) }
    }
    if (!authorize) return { engine, profile, status: 'permission', saved: await savedAccept(profile, target) }
    const result = await admin(run, firewalld, ['--zone=' + profile, '--list-all'])
    if (result.code) return { engine, profile, status: denied(result.code) }
    return { engine, ...firewalldStatus(result.out, target) }
  }
  const state = await run(firewalld, ['--state'])
  const useUfw = state.code === 'ENOENT' || state.code === 252
  const engine = useUfw ? 'UFW' : 'firewalld'
  const tool = useUfw ? ufw : firewalld
  const args = useUfw ? ['status', 'verbose'] : ['--list-all-zones']
  let result = await run(tool, args)
  if (result.code === 'ENOENT') return { status: 'unsupported' }
  if (result.code) {
    if (!authorize) return { engine, status: 'permission' }
    result = await admin(run, tool, args)
    if (result.code) return { engine, status: denied(result.code) }
  }
  return { engine, ...(useUfw ? ufwStatus : firewalldStatus)(result.out, target) }
}

export async function linuxFirewall(target, run, saved) {
  const before = await query(target, run, !!saved)
  if (!saved || saved.operation === 'lanInspect') return before
  if (['noAgent', 'cancelled', 'failed', 'unverified'].includes(before.status)) return before
  if (before.status !== 'missing' || before.engine !== saved.result.engine || before.profile !== saved.result.profile)
    return { status: 'changed' }
  const { name, ip, cidr, port } = target
  if (before.engine === 'UFW') {
    const result = await admin(run, ufw, ['allow', 'in', 'on', name, 'proto', 'tcp', 'from', cidr, 'to', ip,
      'port', String(port), 'comment', 'DSH Remote'])
    if (result.code) return { ...before, status: denied(result.code) }
    const after = await query(target, run, true)
    return after.engine === before.engine && after.status === 'allowed' ?
      { ...after, applied: true } : { ...before, status: 'unverified' }
  }
  const zone = '--zone=' + before.profile
  const rule = 'rule family="ipv4" source address="' + cidr + '" destination address="' + ip +
    '" port port="' + port + '" protocol="tcp" accept'
  // Keep existing rules and other runtime-only changes intact. Verify the
  // runtime rule before requesting persistence. Don't undo a preexisting rule.
  for (const permanent of [false, true]) {
    const args = permanent ? [zone, '--permanent'] : [zone]
    const added = await admin(run, firewalld, [...args, '--add-rich-rule=' + rule])
    if (added.code) return { ...before, status: permanent ? 'runtimeOnly' : denied(added.code) }
    const check = [...args, '--query-rich-rule=' + rule]
    let verified = await run(firewalld, check)
    if (verified.code && verified.code !== 1) verified = await admin(run, firewalld, check)
    if (verified.code || verified.out !== 'yes') return { ...before, status: 'unverified' }
  }
  return { ...before, status: 'allowed', applied: true }
}
