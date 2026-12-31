import type { ComputerAlias, HostProfile, RecentVisit } from './ConnectionStore';
import type { Session } from './Gateway';

export interface PersonalCode {
  host: string;
  pin: string;
  pairId: string;
  ticket: string;
  bases: string[];
}

export function computerId(id?: string): boolean {
  return typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
}

export function computerName(name?: string): string {
  if (typeof name !== 'string') return '';
  const safe = name.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim();
  return Array.from(safe).slice(0, 48).join('');
}

// Only explicit local names are shared across authorizations. Imported notes
// still belong to the selected credential, never to the display group.
export function savedComputerAliases(profiles: HostProfile[], values?: ComputerAlias[]): ComputerAlias[] {
  const aliases: ComputerAlias[] = [];
  if (!Array.isArray(values)) return aliases;
  const allowed = new Set<string>();
  for (const profile of profiles) {
    if (profile.computerId && computerId(profile.computerId)) allowed.add(profile.computerId);
  }
  for (const value of values) {
    if (!value || !allowed.has(value.id)) continue;
    const name = computerName(value.name);
    if (!name || Array.from(name).length > 26) continue;
    aliases.push({ id: value.id, name: name });
    allowed.delete(value.id);
  }
  return aliases;
}

export function privateAddress(base: string): boolean {
  const match = /^http:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::([1-9]\d{0,4}))?$/.exec(base);
  if (!match || (match[2] && (Number(match[2]) > 65535 || match[2] === '80'))) return false;
  const ip = match[1].split('.').map(part => Number(part));
  return ip.join('.') === match[1] && ip.every(byte => byte <= 255) &&
    (ip[0] === 10 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31));
}

export function personalCode(host: string, pin: string, pairId: string, ticket: string, servers: string[]): PersonalCode {
  if (!computerId(host) || !/^[\w-]{87}$/.test(pin) || !/^[\w-]{22}$/.test(pairId) ||
    !/^[\w-]{43}$/.test(ticket) || !servers.length || servers.length > 64 ||
    servers.some(base => !privateAddress(base))) throw new Error('INVALID_QR');
  return { host: host, pin: pin, pairId: pairId, ticket: ticket, bases: Array.from(new Set(servers)) };
}

export function personalDevice(token: string): string {
  return /^dt1_[a-f0-9]{32}\.[\w-]{43}$/.test(token) ? token.slice(4, 36) : '';
}

export interface Computer {
  id: string;
  name: string;
  alias?: string;
  selected: HostProfile;
  profiles: HostProfile[];
  active: boolean;
}

export function computers(profiles: HostProfile[], activeId: string, aliases: ComputerAlias[] = []): Computer[] {
  const groups = new Map<string, Computer>();
  const used = new Set<string>();
  for (const profile of profiles) {
    const id = profile.computerId;
    if (!id || !computerId(id) || !profile.token || !profile.addresses.length) continue;
    let item = groups.get(id);
    if (!item) {
      item = { id: id, name: '', selected: profile, profiles: [], active: false };
      groups.set(id, item);
    }
    item.profiles.push(profile);
    if (!item.active && !personalDevice(item.selected.token) && personalDevice(profile.token)) item.selected = profile;
    if (profile.id === activeId) {
      item.selected = profile;
      item.active = true;
    }
  }
  // Resolve labels after choosing the grant. A stale token's note must not
  // override a personal pairing. Number in saved order, before sorting by focus.
  const items = Array.from(groups.values());
  let number = 1;
  for (const item of items) {
    const alias = aliases.find(row => row.id === item.id);
    if (alias) item.alias = alias.name;
    const label = item.alias || computerName(item.selected.note) || computerName(item.selected.computerName);
    if (label) {
      let name = label;
      let index = 2;
      while (used.has(name)) name = label + ' (' + index++ + ')';
      item.name = name;
      used.add(name);
    }
  }
  for (const item of items) {
    if (item.name) continue;
    while (used.has('电脑 ' + number)) number++;
    item.name = '电脑 ' + number++;
    used.add(item.name);
  }
  return items.sort((left, right) => Number(right.active) - Number(left.active));
}

export function grantCount(item: Computer): number {
  return new Set(item.profiles.map(profile => profile.token)).size;
}

// Presentation grouping never authorizes another credential. Cross-host reads
// and reconnects must stay with the selected profile, even on the same computer.
export function routeOrder(profile: HostProfile, preferred: string = '', ignorePin: boolean = false): string[] {
  const list = Array.from(new Set(profile.addresses));
  if (profile.relayPairing) return list;
  if (profile.computerId) {
    if (!ignorePin && profile.fixedAddress && list.includes(profile.fixedAddress)) return [profile.fixedAddress];
    const localName = profile.localName;
    const first = list.find(address => privateAddress(address));
    if (first && localName && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(localName)) {
      const port = /(:[0-9]+)$/.exec(first);
      const fallback = 'http://' + localName + (port ? port[1] : '');
      if (!list.includes(fallback)) list.push(fallback);
    }
    const rank = (address: string): number =>
      (privateAddress(address) ? 0 : address.startsWith('http://') ? 2 : 4) + (address === preferred ? 0 : 1);
    return list.sort((a, b) => rank(a) - rank(b));
  }
  return list.includes(preferred) ? [preferred, ...list.filter(address => address !== preferred)] : list;
}

export function sameGrant(left: HostProfile, right: HostProfile): boolean {
  return !!left.token && left.token === right.token && computerId(left.computerId) && left.computerId === right.computerId;
}

export function matchingProfiles(host: HostProfile, profiles: HostProfile[]): HostProfile[] {
  if (!host.computerId || host.fixedAddress || !profiles.some(item => item.id === host.id && sameGrant(item, host))) return [host];
  const others = profiles.filter(row => row.id !== host.id && !row.fixedAddress && sameGrant(row, host));
  const byMethod = [host, ...others];
  return byMethod.filter(item => !item.relayPairing).concat(byMethod.filter(item => !!item.relayPairing));
}

export function computerRoutes(item: Computer, language: string = 'zh'): string {
  const profile = item.selected;
  const english = language === 'en';
  if (profile.fixedAddress && profile.addresses.includes(profile.fixedAddress)) return english ? 'Pinned route' : '固定线路';
  const direct = new Set<string>();
  const other = new Set<string>();
  let encrypted = false;
  for (const route of matchingProfiles(profile, item.profiles)) {
    if (route.relayPairing) encrypted = true;
    else {
      for (const address of route.addresses) {
        if (privateAddress(address)) direct.add(address);
        else other.add(address);
      }
    }
  }
  const labels: string[] = [];
  if (direct.size) labels.push((english ? 'LAN ' : '局域网 ') + direct.size);
  if (encrypted) labels.push(english ? 'Encrypted relay' : '加密中转');
  if (other.size) labels.push((english ? 'Other routes ' : '其他线路 ') + other.size);
  return labels.join(' · ');
}

export interface DevicePreview {
  profileId: string;
  title: string;
  id: string;
  status: string;
  time: number;
  priority: number;
}

export function sessionPreviews(profileId: string, sessions: Session[], archived: string[],
  pinned: string[], pending: string[], opened: RecentVisit[] = []): DevicePreview[] {
  const rows: DevicePreview[] = [];
  const skipped = new Set(archived);
  for (const session of sessions) {
    const id = session?.sessionId;
    if (!id || session.origin === 'subagent' || session.parentSessionId || skipped.has(id)) continue;
    skipped.add(id);
    const priority = pending.includes(id) ? 0 : session.running ? 1 : pinned.includes(id) ? 2 : 3;
    const visit = opened.find(entry => entry.id === id);
    const title = session.projections?.values?.title || session.title || session.name;
    rows.push({ profileId: profileId, id: id, title: computerName(title) || '未命名会话',
      status: ['待处理', '运行中', '置顶', visit ? '最近打开' : '最近更新'][priority], priority: priority,
      time: visit ? visit.at : Number(session.updatedAt || session.createdAt) || 0 });
  }
  const ordered = rows.sort((a, b) => a.priority - b.priority || b.time - a.time);
  const important = ordered.filter(row => row.priority !== 3);
  return important.concat(ordered.filter(row => row.priority === 3 && row.status === '最近打开').slice(0, 10),
    ordered.filter(row => row.priority === 3 && row.status === '最近更新').slice(0, Math.max(0, 8 - important.length)));
}
