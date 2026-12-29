import type { HostProfile } from './ConnectionStore';
import type { AccessReply, DeviceAccess, JoinComputer } from './DeviceAccess';
import type { Gateway } from './Gateway';
import { computerId, computerName, personalDevice, privateAddress } from './DeviceHub';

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
  const previous = profiles.filter(row => row.importedFrom === account && row.id !== active &&
    personalDevice(row.token) === view.device);
  const next = profiles.filter(row => !previous.includes(row));
  const ids = new Set<string>();
  for (const host of reply.hosts) {
    if (!computerId(host?.id) || ids.has(host.id)) return profiles;
    ids.add(host.id);
  }
  if (!ids.has(reply.host)) return profiles;
  // A rename in the signed tree only updates the matching personal grant.
  // Preserve local aliases, manually configured addresses and unrelated tokens.
  for (let index = 0; index < next.length; index++) {
    const row = next[index];
    const host = reply.hosts.find(h => h.id === row.computerId);
    if (!host || (me.role === 'limited' && host.id !== reply.host)) continue;
    const token = host.id === reply.host ? source.token : host.token;
    const name = computerName(host.name);
    if (!name || (!row.computerName && host.autoName !== false) || name === row.computerName ||
      row.token !== token || personalDevice(row.token) !== view.device) continue;
    next[index] = { id: row.id, computerId: row.computerId, computerName: name, note: row.note, group: row.group,
      token: row.token, addresses: row.addresses, lastAddress: row.lastAddress, localName: row.localName,
      excluded: row.excluded, fixedAddress: row.fixedAddress, relayPairing: row.relayPairing,
      opened: row.opened, importedFrom: row.importedFrom };
  }
  if (me.role !== 'limited') {
    for (const host of reply.hosts) {
      if (host.id === reply.host || !host.token || personalDevice(host.token) !== view.device) continue;
      if (next.some(row => row.computerId === host.id && personalDevice(row.token) === view.device)) continue;
      const prior = previous.find(row => row.computerId === host.id && row.token === host.token);
      const addresses = offeredRoutes(host, protectedOrigins).filter(base =>
        !next.some(row => row.computerId !== host.id && row.addresses.includes(base)));
      if (!addresses.length) continue;
      const entry: HostProfile = { id: prior?.id || makeId(), computerId: host.id, computerName: computerName(host.name),
        importedFrom: account, token: host.token, addresses: addresses, opened: prior?.opened,
        lastAddress: prior?.lastAddress && addresses.includes(prior.lastAddress) ? prior.lastAddress : addresses[0],
        fixedAddress: prior?.fixedAddress && addresses.includes(prior.fixedAddress) ? prior.fixedAddress : undefined };
      next.push(entry);
    }
  }
  return JSON.stringify(next) === JSON.stringify(profiles) ? profiles : next;
}
