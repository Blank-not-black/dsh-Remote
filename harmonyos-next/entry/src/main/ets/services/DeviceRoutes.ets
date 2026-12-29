import type { HostProfile, RouteState } from './ConnectionStore';
import type { AccessReply, DeviceAccess, JoinComputer } from './DeviceAccess';
import type { Gateway } from './Gateway';
import { Computer, computerId, computerName, matchingProfiles, personalDevice, privateAddress, routeOrder } from './DeviceHub';

export interface Candidate {
  gateway: Gateway;
  address: string;
}

export function probeBatch(routes: string[], verified: boolean): string[] {
  if (!verified) return routes.slice(0, 1);
  const local = routes.filter(address => privateAddress(address));
  if (local.length) return local.slice(0, 4);
  const http = routes.filter(address => address.startsWith('http://'));
  return (http.length ? http : routes).slice(0, 4);
}

// Only verified addresses share a probe. Closing losing readers also cancels a
// slow identity challenge. Session data is fetched from the chosen reader only.
export async function fastest(batch: Candidate[], check: (candidate: Gateway) => Promise<void>): Promise<Candidate> {
  let winner: Candidate | undefined;
  let failure: Error = new Error('UNAVAILABLE');
  try {
    winner = await Promise.any(batch.map(async (row: Candidate): Promise<Candidate> => {
      try {
        await check(row.gateway);
        return row;
      } catch (err) {
        failure = err as Error;
        throw failure;
      }
    }));
    return winner;
  } catch {
    throw failure;
  } finally {
    for (const row of batch) if (row !== winner) row.gateway.close();
  }
}

function offeredRoutes(row: JoinComputer, protectedOrigins: Set<string>): string[] {
  const result: string[] = [];
  if (!Array.isArray(row.urls)) return result;
  for (const base of row.urls.slice(0, 64)) {
    if (typeof base !== 'string' || base.length > 280 || protectedOrigins.has(base) || result.includes(base)) continue;
    if (privateAddress(base)) result.push(base);
    // Never import a public URL which requires a separate pinned TLS pairing.
    if (!row.encrypted && /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(base)) {
      result.push(base);
    }
  }
  return result;
}

export interface RouteReview {
  states: RouteState[];
  reply: AccessReply;
}

// A later read from a lagging computer can be correctly signed but older than
// the last accepted grant. Persist the high-water marks with the route list.
// Zero is an explicit retirement. Absence and temporary outages never set it.
export function reviewRoutes(states: RouteState[], reply: AccessReply, view: DeviceAccess): RouteReview {
  const account = reply.account;
  const me = view.devices.find(d => d.id === view.device);
  const hosts = reply.hosts;
  const retired = reply.retiredHosts ?? [];
  if (!account || !computerId(account) || !me || reply.device !== view.device || !computerId(reply.device) ||
    !Array.isArray(hosts) || hosts.length > 256 || !Array.isArray(retired) || retired.length > 256 ||
    retired.some(id => !computerId(id))) throw new Error('INVALID_TREE');
  const prior = states.find(row => row.account === account && row.device === reply.device);
  const restrictedTo = me.role === 'limited' ? me.scope || reply.host : '';
  const seq = me.roleSeq ?? 0;
  if ((restrictedTo && restrictedTo !== reply.host) || (prior && (
    (seq > 0 && seq < prior.roleSeq) ||
    (seq <= prior.roleSeq && prior.restrictedTo && restrictedTo !== prior.restrictedTo)))) {
    throw new Error('ROLE_CHANGED');
  }
  const revisions: Record<string, number> = {};
  if (prior) {
    for (const id of Object.keys(prior.hosts)) revisions[id] = prior.hosts[id];
  }
  for (const id of retired) revisions[id] = 0;
  const current: JoinComputer[] = [];
  const seen = new Set<string>();
  for (const host of hosts) {
    if (!computerId(host?.id) || seen.has(host.id) || retired.includes(host.id)) throw new Error('INVALID_TREE');
    seen.add(host.id);
    if (restrictedTo && host.id !== restrictedTo) continue;
    const revision = host.seq ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('INVALID_TREE');
    const known = revisions[host.id];
    if (known === 0 || known > revision) continue;
    if (revision) revisions[host.id] = revision;
    current.push(host);
  }
  if (!current.some(h => h.id === reply.host)) throw new Error('HOST_CHANGED');
  const state: RouteState = { account: account, device: reply.device, roleSeq: Math.max(seq, prior?.roleSeq ?? 0),
    restrictedTo: restrictedTo, hosts: revisions };
  const next = JSON.stringify(prior) === JSON.stringify(state) ? states :
    states.filter(row => row !== prior).concat([state]);
  const approved: AccessReply = { host: reply.host, device: reply.device, account: account, devices: reply.devices,
    hosts: current, retiredHosts: Object.keys(revisions).filter(id => revisions[id] === 0) };
  return { states: next, reply: approved };
}

// Ownership is scoped to the actual account and controller, not a common IP,
// display name or grouping. Never rewrite a manually paired credential.
export function importRoutes(profiles: HostProfile[], active: string, reply: AccessReply, view: DeviceAccess,
  protectedOrigins: Set<string>, makeId: () => string): HostProfile[] {
  const account = reply.account;
  const source = profiles.find(row => row.id === active);
  if (!account || !computerId(account) || !source || reply.host !== source.computerId || reply.device !== view.device ||
    !computerId(view.device) || personalDevice(source.token) !== view.device || !Array.isArray(reply.hosts) ||
    reply.hosts.length > 256) return profiles;
  const me = view.devices.find(d => d.id === view.device);
  if (!me || (me.role !== 'personal' && me.role !== 'manager' && me.role !== 'limited')) return profiles;
  const retired = reply.retiredHosts ?? [];
  if (!Array.isArray(retired) || retired.length > 256 || retired.some(id => !computerId(id))) return profiles;
  const ids = new Set<string>();
  for (const host of reply.hosts) {
    if (!computerId(host?.id) || ids.has(host.id)) return profiles;
    ids.add(host.id);
  }
  if (!ids.has(reply.host) || retired.some(id => ids.has(id))) return profiles;
  const previous = profiles.filter(row => row.importedFrom === account && row.id !== active &&
    !row.relayPairing && personalDevice(row.token) === view.device);
  // Missing hosts and missing URLs can be transient. Only an explicit retirement,
  // scope reduction or replacement grant invalidates this account's automatic rows.
  const next = profiles.filter(row => {
    if (!previous.includes(row) || !row.computerId) return true;
    if (retired.includes(row.computerId) || (me.role === 'limited' && row.computerId !== reply.host)) return false;
    const target = reply.hosts?.find(h => h.id === row.computerId);
    const token = row.computerId === reply.host ? source.token : target?.token;
    return !token || personalDevice(token) !== view.device || row.token === token;
  });
  // A rename in the signed tree only updates the matching personal grant.
  // Preserve local aliases, manually configured addresses and unrelated tokens.
  for (let index = 0; index < next.length; index++) {
    const row = next[index];
    const host = reply.hosts.find(h => h.id === row.computerId);
    if (!host || (me.role === 'limited' && host.id !== reply.host)) continue;
    const token = host.id === reply.host ? source.token : host.token;
    const name = computerName(host.name);
    // A signed system name is useful when a manual pairing had no name.
    // Unmarked legacy snapshots still leave unnamed manual entries alone.
    if (!name || (!row.computerName && typeof host.autoName !== 'boolean') || name === row.computerName ||
      row.token !== token || personalDevice(row.token) !== view.device) continue;
    next[index] = { id: row.id, computerId: row.computerId, computerName: name, note: row.note, group: row.group,
      token: row.token, addresses: row.addresses, lastAddress: row.lastAddress, localName: row.localName,
      excluded: row.excluded, fixedAddress: row.fixedAddress, relayPairing: row.relayPairing,
      opened: row.opened, importedFrom: row.importedFrom };
  }
  for (const host of reply.hosts) {
    if (me.role === 'limited' && host.id !== reply.host) continue;
    const token = host.id === reply.host ? source.token : host.token;
    if (!token || personalDevice(token) !== view.device) continue;
    // Relay pairing and LAN discovery are independent. A manual direct entry
    // remains user-owned. Never copy its endpoints to another credential.
    const index = next.findIndex(row => row.computerId === host.id && row.token === token && !row.relayPairing);
    const prior = index >= 0 ? next[index] : undefined;
    if (prior && (prior.importedFrom !== account || prior.id === active)) continue;
    let addresses = offeredRoutes(host, protectedOrigins).filter(base =>
      !prior?.excluded?.includes(base.split('/')[2].split(':')[0]) &&
      !next.some(row => row.computerId !== host.id && row.addresses.includes(base)));
    if (!addresses.length && host.encrypted && prior) {
      // No pin was installed for a tree-discovered HTTPS address. Once the
      // host requires an encrypted relay, it must not be reused as direct TLS.
      addresses = prior.addresses.filter(base => privateAddress(base) && !protectedOrigins.has(base) &&
        !prior.excluded?.includes(base.split('/')[2].split(':')[0]));
      if (!addresses.length) next.splice(index, 1);
    }
    if (!addresses.length) continue;
    const entry: HostProfile = { id: prior?.id || makeId(), computerId: host.id,
      computerName: computerName(host.name) || prior?.computerName, note: prior?.note, group: prior?.group,
      token: token, addresses: addresses,
      lastAddress: prior?.lastAddress && addresses.includes(prior.lastAddress) ? prior.lastAddress : addresses[0],
      localName: prior?.localName, excluded: prior?.excluded,
      fixedAddress: prior?.fixedAddress && addresses.includes(prior.fixedAddress) ? prior.fixedAddress : undefined,
      opened: prior?.opened, importedFrom: account };
    if (prior) next[index] = entry;
    else next.push(entry);
    // Keep the signed grant ahead of a retained but superseded manual relay.
    // Different controllers retain their own independent order and credentials.
    const old = next.findIndex(row => row.computerId === host.id && row.token !== token &&
      personalDevice(row.token) === view.device);
    const position = next.indexOf(entry);
    if (old >= 0 && old < position) {
      next.splice(position, 1);
      next.splice(old, 0, entry);
    }
  }
  return JSON.stringify(next) === JSON.stringify(profiles) ? profiles : next;
}

export interface ExchangePeer {
  id: string;
  token: string;
  addresses: string[];
  excluded?: string[];
}

interface ExchangeFailure {
  count: number;
  until: number;
}

// Only encrypted tree snapshots use this scheduler. It never dispatches an
// administration command or falls back to an unverified public endpoint.
export class ExchangeRotation {
  private after: string = '';
  private failures: Map<string, ExchangeFailure> = new Map();

  constructor(after: string = '') {
    this.after = after;
  }

  cursor(): string {
    return this.after;
  }

  reserve(items: Computer[], reply: AccessReply, protectedOrigins: string[], now: number): ExchangePeer[] {
    const peers: ExchangePeer[] = [];
    const hosts = reply.hosts;
    if (!Array.isArray(hosts) || hosts.length > 256 || !computerId(reply.device)) return peers;
    const sorted = items.slice().sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
    const start = Math.max(0, sorted.findIndex(item => item.id > this.after));
    for (let i = 0; i < sorted.length && peers.length < 4; i++) {
      const item = sorted[(start + i) % sorted.length];
      const target = hosts.find(host => host.id === item.id);
      const failure = this.failures.get(item.id);
      if (!target || !target.token || item.active || item.id === reply.host ||
        personalDevice(target.token) !== reply.device || (failure && failure.until > now)) continue;
      const grant = item.profiles.find(row => row.computerId === item.id && row.token === target.token);
      if (!grant) continue;
      const routes = matchingProfiles(grant, item.profiles).filter(row => !row.relayPairing);
      const excluded = new Set<string>();
      const addresses = new Set<string>();
      for (const row of routes) for (const ip of row.excluded ?? []) excluded.add(ip);
      for (const row of routes) {
        for (const base of routeOrder(row, row.lastAddress)) {
          if (privateAddress(base) && !protectedOrigins.includes(base) &&
            !excluded.has(base.split('/')[2].split(':')[0])) addresses.add(base);
        }
      }
      if (!addresses.size) continue;
      const list = Array.from(addresses);
      const offset = ((failure?.count ?? 0) * 2) % list.length;
      peers.push({ id: item.id, token: grant.token, excluded: Array.from(excluded),
        addresses: list.slice(offset).concat(list.slice(0, offset)).slice(0, 2) });
      this.after = item.id;
    }
    return peers;
  }

  finish(id: string, ok: boolean, now: number): void {
    if (ok) this.failures.delete(id);
    else {
      const count = (this.failures.get(id)?.count ?? 0) + 1;
      this.failures.set(id, { count: count, until: now + 12000 * Math.pow(2, Math.min(count, 4)) });
    }
  }
}
