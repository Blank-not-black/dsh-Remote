/**
 * Pure helpers for the Android-compatible IPv4 LAN discovery exchange (UDP 8788).
 * No system imports: the socket service and the Node regression tests share these helpers.
 */

export const LAN_DISCOVERY_PORT: number = 8788;
export const LAN_DISCOVERY_WINDOW_MS: number = 6000;
export const LAN_DISCOVERY_RESEND_MS: number = 1500;
export const LAN_DISCOVERY_MAX_REPLY_BYTES: number = 512;
export const LAN_DISCOVERY_MAX_HOSTS: number = 32;
export const LAN_DISCOVERY_MAX_SENDS: number = 8;
const QUERY_PADDING: number = 320;
const REPLY_NAME_LIMIT: number = 40;
const DEFAULT_HOST_NAME: string = 'DSH Remote';

export type LanDiscoveryError = 'WIFI_REQUIRED' | 'NETWORK_PERMISSION_REQUIRED' | 'DISCOVERY_FAILED';
export type LanDiscoveryPhase = 'idle' | 'searching' | 'done' | 'error';

export interface LanDiscoveryHost {
  id: string;
  instanceId: string;
  name: string;
  server: string;
  lastSeenAt: number;
  latencyMs?: number;
}

export interface LanDiscoveryReply {
  nonce: string;
  instanceId: string;
  name: string;
  port: number;
}

export interface DiscoverySend {
  nonce: string;
  at: number;
}

interface DiscoveryQuery {
  type: string;
  version: number;
  nonce: string;
  padding: string;
}

interface WireReply {
  type?: string;
  version?: number;
  nonce?: string;
  instanceId?: string;
  name?: string;
  port?: number;
}

export function validIPv4Address(value: string): boolean {
  if (typeof value !== 'string') return false;
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const byte = Number(part);
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) return false;
  }
  return true;
}

export function validDiscoveryNonce(value: string): boolean {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}

export function ipv4Bytes(value: string): number[] | undefined {
  if (!validIPv4Address(value)) return undefined;
  const bytes: number[] = [];
  for (const part of value.split('.')) bytes.push(Number(part));
  return bytes;
}

/** Only replies from the same Wi-Fi IPv4 subnet as this device are candidates. */
export function sameSubnet(source: string, local: string, prefix: number): boolean {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const remote = ipv4Bytes(source);
  const own = ipv4Bytes(local);
  if (!remote || !own) return false;
  const whole = Math.floor(prefix / 8);
  for (let index = 0; index < whole; index++) {
    if (remote[index] !== own[index]) return false;
  }
  const remaining = prefix % 8;
  if (remaining === 0) return true;
  const mask = (0xff << (8 - remaining)) & 0xff;
  return (remote[whole] & mask) === (own[whole] & mask);
}

/** Derives the directed broadcast address for the local IPv4 interface. */
export function subnetBroadcast(local: string, prefix: number): string | undefined {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return undefined;
  const bytes = ipv4Bytes(local);
  if (!bytes) return undefined;
  const address: number[] = bytes.slice();
  for (let bit = prefix; bit < 32; bit++) {
    address[Math.floor(bit / 8)] |= 1 << (7 - (bit % 8));
  }
  return address.join('.');
}

function padding(): string {
  let value = '';
  for (let index = 0; index < QUERY_PADDING; index++) value += ' ';
  return value;
}

/** The bounded discovery query; the reply is only accepted when it is no longer than this request. */
export function discoveryQueryText(nonce: string): string {
  const query: DiscoveryQuery = {
    type: 'dsh-remote-discover',
    version: 1,
    nonce: nonce,
    padding: padding()
  };
  return JSON.stringify(query);
}

function cleanName(value: string): string {
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!normalized) return DEFAULT_HOST_NAME;
  return normalized.length > REPLY_NAME_LIMIT ? normalized.slice(0, REPLY_NAME_LIMIT) : normalized;
}

/**
 * Parses a reply packet. Anything unexpected is rejected instead of guessed at, and no
 * credentials are accepted from discovery traffic.
 */
export function parseDiscoveryReply(text: string): LanDiscoveryReply | undefined {
  if (typeof text !== 'string' || text.length < 2 || text.length > LAN_DISCOVERY_MAX_REPLY_BYTES) return undefined;
  try {
    const value = JSON.parse(text) as WireReply;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    if (value.type !== 'dsh-remote-host' || value.version !== 1) return undefined;
    const nonce = value.nonce;
    const instanceId = value.instanceId;
    const port = value.port;
    if (typeof nonce !== 'string' || !validDiscoveryNonce(nonce)) return undefined;
    if (typeof instanceId !== 'string' || !/^[a-f0-9]{32}$/.test(instanceId)) return undefined;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
    const name = typeof value.name === 'string' ? cleanName(value.name) : DEFAULT_HOST_NAME;
    return { nonce: nonce, instanceId: instanceId, name: name, port: port };
  } catch {
    return undefined;
  }
}

/** Builds the untrusted candidate entry shown to the user; it still needs their confirmation. */
export function discoveryHost(reply: LanDiscoveryReply, source: string, observedAt: number,
  latencyMs: number): LanDiscoveryHost | undefined {
  if (!validIPv4Address(source) || !Number.isSafeInteger(observedAt) || observedAt < 0) return undefined;
  if (!Number.isSafeInteger(latencyMs) || latencyMs < 0) latencyMs = 0;
  const server = 'http://' + source + ':' + String(reply.port);
  return {
    id: reply.instanceId + '@' + server,
    instanceId: reply.instanceId,
    name: reply.name,
    server: server,
    lastSeenAt: observedAt,
    latencyMs: latencyMs
  };
}

/** Replaces a host seen before instead of appending a duplicate; the list order is kept. */
export function rememberDiscoveryHost(hosts: LanDiscoveryHost[], host: LanDiscoveryHost): LanDiscoveryHost[] {
  const next: LanDiscoveryHost[] = [];
  let replaced = false;
  for (const row of hosts) {
    if (row.id === host.id) {
      next.push(host);
      replaced = true;
    } else {
      next.push(row);
    }
  }
  if (!replaced && next.length < LAN_DISCOVERY_MAX_HOSTS) next.push(host);
  return next;
}

export function recordDiscoverySend(sends: DiscoverySend[], nonce: string, at: number): DiscoverySend[] {
  const next = sends.slice();
  next.push({ nonce: nonce, at: at });
  while (next.length > LAN_DISCOVERY_MAX_SENDS) next.shift();
  return next;
}

/** Matches a reply nonce to the query that produced it, so the list can show a round-trip delay. */
export function recentDiscoveryLatency(sends: DiscoverySend[], nonce: string, now: number): number | undefined {
  if (!Number.isSafeInteger(now) || now < 0) return undefined;
  for (let index = sends.length - 1; index >= 0; index--) {
    const send = sends[index];
    if (send.nonce === nonce) return now >= send.at ? now - send.at : 0;
  }
  return undefined;
}

export function discoveryWindowExpired(deadline: number, now: number): boolean {
  return now >= deadline;
}

/** Hosts that stopped answering leave the list so a stale candidate cannot be selected. */
export function pruneDiscoveryHosts(hosts: LanDiscoveryHost[], now: number): LanDiscoveryHost[] {
  const next: LanDiscoveryHost[] = [];
  for (const host of hosts) {
    if (Number.isSafeInteger(host.lastSeenAt) && now - host.lastSeenAt <= LAN_DISCOVERY_WINDOW_MS) next.push(host);
  }
  return next;
}
