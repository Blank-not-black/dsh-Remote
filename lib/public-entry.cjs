'use strict';
// Experimental pure public-entry trust policy. No real network, DNS, HTTP or TLS probing is performed:
// callers must supply every network/certificate/host/device fact as evidence. CommonJS, deterministic, only `node:net`.
const net = require('node:net');
const MAX_REDIRECTS = 10;
const REQUIRED_PROXY_CAPABILITIES = Object.freeze([
  'http-request', 'websocket', 'upload', 'download', 'long-lived-connection', 'cross-origin', 'streaming', 'server-sent-events',
]);
const DEFAULT_PROFILE = 'default';
const TLS_TYPES = Object.freeze(['dns', 'ip']); const PROTECTIONS = Object.freeze(['plain-https', 'e2ee', 'none', 'unknown']);
class EntryError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'EntryError'; this.code = code; this.status = status; }
}
function fail(code, message, status = 400) { throw new EntryError(code, message, status); }
// IPv4 ranges: [base, prefixBits, kind]. Documentation ranges are only usable with the explicit test flag.
const V4_RANGES = [
  ['0.0.0.0', 8, 'reserved'], ['10.0.0.0', 8, 'private'], ['100.64.0.0', 10, 'shared'], ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local'], ['172.16.0.0', 12, 'private'], ['192.0.0.0', 24, 'reserved'], ['192.0.2.0', 24, 'documentation'],
  ['192.88.99.0', 24, 'reserved'], ['192.168.0.0', 16, 'private'], ['198.18.0.0', 15, 'reserved'], ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'], ['224.0.0.0', 4, 'multicast'], ['240.0.0.0', 4, 'reserved'],
];
function ipv4ToInt(ip) { return ip.split('.').reduce((acc, part) => ((acc * 256) + Number(part)) >>> 0, 0); }
function checkV4(ip, allowDocs) {
  const value = ipv4ToInt(ip);
  for (const [base, bits, kind] of V4_RANGES) {
    const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
    if (((value & mask) >>> 0) === ((ipv4ToInt(base) & mask) >>> 0)) {
      if (kind === 'documentation' && allowDocs) return;
      fail(kind === 'documentation' ? 'documentation-address' : 'blocked-address', `IPv4 address ${ip} is not a public unicast address (${kind})`);
    }
  }
}
function ipv6Bytes(addr) {
  const parts = addr.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':').map((h) => parseInt(h, 16)) : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':').map((h) => parseInt(h, 16)) : [];
  const fill = 8 - head.length - tail.length;
  if ((parts.length === 1 && fill !== 0) || fill < 0) return null;
  const groups = [...head, ...new Array(fill).fill(0), ...tail];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  const bytes = [];
  for (const g of groups) bytes.push((g >> 8) & 0xff, g & 0xff);
  return bytes;
}
function checkV6(bytes, allowDocs) {
  const zero = (from, to) => bytes.slice(from, to).every((b) => b === 0);
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) fail('blocked-address', 'IPv4-mapped IPv6 addresses are not allowed');
  if (zero(0, 8) && bytes[8] === 0xff && bytes[9] === 0xff) fail('blocked-address', 'IPv4-translated IPv6 addresses are not allowed');
  if (zero(0, 12)) fail('blocked-address', 'unspecified, loopback and IPv4-compatible IPv6 addresses are not allowed');
  const doc = (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8)
    || (bytes[0] === 0x3f && bytes[1] === 0xff && (bytes[2] & 0xf0) === 0);
  if (doc) { if (allowDocs) return; fail('documentation-address', 'IPv6 documentation address is not a public unicast address'); }
  if ((bytes[0] & 0xfe) === 0xfc) fail('blocked-address', 'IPv6 unique-local addresses are not allowed');
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) fail('blocked-address', 'IPv6 link-local addresses are not allowed');
  if (bytes[0] === 0xff) fail('blocked-address', 'IPv6 multicast addresses are not allowed');
}
function normalizeHost(raw, allowDocs) {
  const host = raw.toLowerCase();
  if (net.isIPv4(host)) { checkV4(host, allowDocs); return { hostKind: 'ipv4', hostname: host, tlsIdentity: { type: 'ip', value: host } }; }
  if (/^[0-9.]+$/.test(host)) fail('invalid-host', 'host looks like a non-canonical IPv4 address');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) fail('blocked-host', 'local host names are not allowed');
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((label) => /^(0x[0-9a-f]+|[0-9]+)$/i.test(label))) fail('invalid-host', 'host must be a DNS name or canonical IP literal');
  if (host.length > 253 || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) fail('invalid-host', 'invalid DNS host name');
  return { hostKind: 'dns', hostname: host, tlsIdentity: { type: 'dns', value: host } };
}
function normalizePath(rawPath) {
  if (rawPath.includes('//')) fail('unsafe-path', 'duplicate slashes are not allowed');
  if (rawPath.includes('%')) fail('unsafe-path', 'percent-encoded characters are not allowed in the path');
  if (rawPath === '/') return '/';
  const body = rawPath.endsWith('/') ? rawPath.slice(1, -1) : rawPath.slice(1);
  const segments = body.split('/');
  if (body === '' || segments.some((segment) => segment === '')) fail('unsafe-path', 'empty path segments are not allowed');
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !/^[A-Za-z0-9._~-]+$/.test(segment)) fail('unsafe-path', 'dot segments or unsafe path characters are not allowed');
  }
  return `/${segments.join('/')}/`;
}
function parsePort(text) {
  if (text === undefined) return 443;
  if (!/^[1-9][0-9]{0,4}$/.test(text)) fail('invalid-port', 'port must be a canonical integer between 1 and 65535');
  const port = Number(text);
  if (port > 65535) fail('invalid-port', 'port must be between 1 and 65535');
  return port;
}
function parsePublicEntry(input, options = {}) {
  if (typeof input !== 'string' || input.length === 0) fail('invalid-input', 'entry must be a non-empty string');
  if (/[\s\u0000-\u001f\u007f]/.test(input)) fail('invalid-input', 'whitespace and control characters are not allowed');
  if (input.includes('\\')) fail('backslash-not-allowed', 'backslashes are not allowed');
  if (input.includes('?')) fail('query-not-allowed', 'query strings are not allowed');
  if (input.includes('#')) fail('fragment-not-allowed', 'fragments are not allowed');
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(input);
  if (!scheme) fail('invalid-input', 'an absolute https URL is required');
  if (scheme[1].toLowerCase() !== 'https') fail('unsupported-scheme', 'only https URLs are allowed');
  const rest = input.slice(scheme[0].length);
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const rawPath = slash === -1 ? '/' : rest.slice(slash);
  if (authority === '') fail('invalid-host', 'host is required');
  if (authority.includes('@')) fail('userinfo-not-allowed', 'userinfo is not allowed');
  if (authority.includes('%')) fail('invalid-host', 'percent-encoding is not allowed in the host');
  let hostnameRaw; let portText; let bracketed = false;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end === -1) fail('invalid-host', 'unterminated IPv6 literal');
    hostnameRaw = authority.slice(1, end); const after = authority.slice(end + 1);
    if (after !== '' && !after.startsWith(':')) fail('invalid-host', 'unexpected characters after IPv6 literal');
    portText = after === '' ? undefined : after.slice(1); if (!net.isIPv6(hostnameRaw)) fail('invalid-host', 'invalid IPv6 literal');
    bracketed = true;
  } else {
    const parts = authority.split(':');
    if (parts.length > 2) fail('invalid-host', 'IPv6 literals must be enclosed in brackets');
    hostnameRaw = parts[0]; portText = parts.length === 2 ? parts[1] : undefined;
    if (hostnameRaw === '') fail('invalid-host', 'host is required');
  }
  if (portText === '') fail('invalid-port', 'port must not be empty');
  const port = parsePort(portText);
  const allowDocs = options && options.allowDocumentationAddresses === true;
  let hostKind; let hostname; let tlsIdentity;
  if (bracketed) {
    hostname = new URL(`https://[${hostnameRaw}]/`).hostname.slice(1, -1); const bytes = ipv6Bytes(hostname);
    if (!bytes) fail('invalid-host', 'invalid IPv6 literal');
    checkV6(bytes, allowDocs); hostKind = 'ipv6'; tlsIdentity = { type: 'ip', value: hostname };
  } else {
    ({ hostKind, hostname, tlsIdentity } = normalizeHost(hostnameRaw, allowDocs));
  }
  const pathPrefix = normalizePath(rawPath);
  const host = hostKind === 'ipv6' ? `[${hostname}]${port === 443 ? '' : `:${port}`}` : `${hostname}${port === 443 ? '' : `:${port}`}`;
  const origin = `https://${host}`;
  const displayHost = hostKind === 'ipv6' ? `[${hostname}]` : hostname;
  return {
    url: origin + pathPrefix, origin, protocol: 'https:', hostname, host, port, isDefaultPort: port === 443, pathPrefix, hostKind,
    tlsIdentity, tlsServerName: hostKind === 'dns' ? hostname : null, displayHost,
  };
}
function safeParsePublicEntry(input, options) {
  try { return { ok: true, entry: parsePublicEntry(input, options) }; } catch (error) {
    return { ok: false, error: error instanceof EntryError ? error : new EntryError('unknown', 'entry parsing failed') };
  }
}
function normalizeNow(now) {
  if (now === undefined || now === null) return Date.now();
  if (now instanceof Date && Number.isFinite(now.getTime())) return now.getTime();
  return typeof now === 'number' && Number.isFinite(now) ? now : fail('invalid-now', 'now must be a finite timestamp or Date');
}
function canonicalEntry(entry) {
  if (typeof entry === 'string') return parsePublicEntry(entry);
  if (entry && typeof entry === 'object' && typeof entry.url === 'string') return parsePublicEntry(entry.url);
  return fail('invalid-entry', 'entry must be a public entry or https URL');
}
function validId(value) { return typeof value === 'string' && value.length > 0; }
function createEntryTrustRecord({ hostId, profileId = DEFAULT_PROFILE, entry, now, entryOwnerId } = {}) {
  if (!validId(hostId)) fail('invalid-host-id', 'hostId must be a non-empty string');
  if (profileId === undefined || profileId === null) profileId = DEFAULT_PROFILE;
  if (!validId(profileId)) fail('invalid-profile-id', 'profileId must be a non-empty string');
  if (entryOwnerId === undefined || entryOwnerId === null) entryOwnerId = hostId;
  if (!validId(entryOwnerId)) fail('invalid-owner-id', 'entryOwnerId must be a non-empty string');
  const canonical = canonicalEntry(entry);
  const timestamp = normalizeNow(now);
  return {
    type: 'public-entry-trust', version: 1, hostId, profileId, entryOwnerId,
    origin: canonical.origin, host: canonical.host, tlsIdentity: { ...canonical.tlsIdentity }, pathPrefix: canonical.pathPrefix,
    entry: { ...canonical, tlsIdentity: { ...canonical.tlsIdentity } }, url: canonical.url, hostname: canonical.hostname, port: canonical.port,
    isDefaultPort: canonical.isDefaultPort, hostKind: canonical.hostKind, tlsServerName: canonical.tlsServerName, displayHost: canonical.displayHost,
    createdAt: timestamp, verifiedAt: timestamp, revoked: false, revokedAt: null,
  };
}
function cloneRecord(record) {
  const copy = { ...record, tlsIdentity: { ...record.tlsIdentity } };
  if (record.entry && typeof record.entry === 'object') copy.entry = { ...record.entry, tlsIdentity: { ...record.entry.tlsIdentity } };
  return copy;
}
function normalizeCandidate(candidate) {
  if (typeof candidate === 'string') return { entry: parsePublicEntry(candidate) };
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const source = candidate.entry !== undefined ? candidate.entry : candidate;
  const url = typeof source === 'string' ? source : (source && typeof source === 'object' && typeof source.url === 'string' ? source.url : null);
  if (url === null) return null;
  const entry = parsePublicEntry(url);
  const pick = (key) => (candidate[key] !== undefined ? candidate[key] : (source && typeof source === 'object' ? source[key] : undefined));
  return { entry, hostId: pick('hostId'), profileId: pick('profileId'), entryOwnerId: pick('entryOwnerId') };
}
function verifyEntryTransition(record, candidate, evidence = {}) {
  const reject = (status, extra = {}) => ({ status, allowed: false, reverify: false, reason: status, ...extra });
  const valid = record && typeof record === 'object' && validId(record.hostId) && typeof record.origin === 'string' && typeof record.pathPrefix === 'string'
    && record.tlsIdentity && typeof record.tlsIdentity.value === 'string' && TLS_TYPES.includes(record.tlsIdentity.type);
  if (!valid) return reject('invalid-record');
  if (record.revoked === true || record.revokedAt != null) return reject('revoked');
  if (evidence !== undefined && evidence !== null && (typeof evidence !== 'object' || Array.isArray(evidence))) return reject('invalid-evidence');
  const ev = evidence || {};
  let info;
  try { info = normalizeCandidate(candidate); } catch (error) { return { status: 'invalid-input', allowed: false, reverify: false, reason: error instanceof EntryError ? error.code : 'invalid-input' }; }
  if (!info) return reject('invalid-input');
  const cand = info.entry;
  if (info.profileId !== undefined && info.profileId !== null && info.profileId !== record.profileId) return reject('profile-mismatch');
  if (info.hostId !== undefined && info.hostId !== null && info.hostId !== record.hostId) return reject('host-mismatch');
  if (ev.observedHostId !== undefined && ev.observedHostId !== null && ev.observedHostId !== record.hostId) return reject('host-mismatch');
  const owner = record.entryOwnerId ?? record.hostId;
  if (info.entryOwnerId !== undefined && info.entryOwnerId !== null && info.entryOwnerId !== owner) {
    return { status: 'owner-changed', allowed: false, reverify: false, reason: 'owner-changed', changes: { entryOwnerId: { from: owner, to: info.entryOwnerId } } };
  }
  if (ev.entryOwnerId !== undefined && ev.entryOwnerId !== null && ev.entryOwnerId !== owner) {
    return { status: 'owner-changed', allowed: false, reverify: false, reason: 'owner-changed', changes: { entryOwnerId: { from: owner, to: ev.entryOwnerId } } };
  }
  if (ev.certificateIdentity !== undefined && ev.certificateIdentity !== null) {
    const isObject = typeof ev.certificateIdentity === 'object';
    const value = isObject ? ev.certificateIdentity.value : ev.certificateIdentity;
    const type = isObject && ev.certificateIdentity.type != null ? ev.certificateIdentity.type : record.tlsIdentity.type;
    if (type !== record.tlsIdentity.type || value !== record.tlsIdentity.value) {
      return { status: 'certificate-changed', allowed: false, reverify: true, reason: 'certificate-changed', changes: { tlsIdentity: { from: { ...record.tlsIdentity }, to: { type, value } } } };
    }
  }
  const changes = {};
  const tlsChanged = record.tlsIdentity.type !== cand.tlsIdentity.type || record.tlsIdentity.value !== cand.tlsIdentity.value;
  if (tlsChanged) changes.tlsIdentity = { from: { ...record.tlsIdentity }, to: { ...cand.tlsIdentity } };
  if (record.origin !== cand.origin) changes.origin = { from: record.origin, to: cand.origin };
  if (record.host !== cand.host) changes.host = { from: record.host, to: cand.host };
  if (record.port !== cand.port) changes.port = { from: record.port ?? null, to: cand.port };
  if (record.pathPrefix !== cand.pathPrefix) changes.pathPrefix = { from: record.pathPrefix, to: cand.pathPrefix };
  if (tlsChanged) return { status: 'certificate-changed', allowed: false, reverify: true, reason: 'certificate-changed', changes };
  if (Object.keys(changes).length > 0) return { status: 'address-changed', allowed: false, reverify: true, reason: 'address-changed', changes };
  return { status: 'same-entry', allowed: true, reverify: false, reason: 'same-entry' };
}
function reverifyEntryTrust(record, candidate, evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new EntryError('evidence-required', 'reverification requires host, certificate and owner evidence', 409);
  const missing = [];
  if (!validId(evidence.observedHostId)) missing.push('observedHostId');
  if (!validId(evidence.entryOwnerId)) missing.push('entryOwnerId');
  const cert = evidence.certificateIdentity;
  if (!(validId(cert) || (cert && typeof cert === 'object' && validId(cert.value)))) missing.push('certificateIdentity');
  if (missing.length > 0) throw new EntryError('evidence-required', `missing matching evidence: ${missing.join(', ')}`, 409);
  const result = verifyEntryTransition(record, candidate, evidence);
  if (result.status !== 'same-entry' || result.allowed !== true) throw Object.assign(new EntryError(result.status, `trust reverification failed: ${result.reason}`, 409), { result });
  const next = cloneRecord(record);
  next.verifiedAt = normalizeNow(evidence.now);
  next.revoked = false;
  next.revokedAt = null;
  return next;
}
function hasUserInfo(value) { return /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*@/i.test(value); }
function isCredentialSafeRedirect(from, to, { allowedOrigins } = {}) {
  const bad = /[\s\u0000-\u001f\u007f\\]/;
  if (typeof from !== 'string' || from.length === 0 || typeof to !== 'string' || to.length === 0) return false;
  if (bad.test(from) || bad.test(to) || hasUserInfo(from) || hasUserInfo(to)) return false;
  let fromUrl; let target;
  try { fromUrl = new URL(from); } catch { return false; }
  if (fromUrl.protocol !== 'https:' || fromUrl.username !== '' || fromUrl.password !== '') return false;
  try { target = new URL(to, fromUrl.href); } catch { return false; }
  if (target.protocol !== 'https:' || target.username !== '' || target.password !== '') return false;
  if (target.origin !== fromUrl.origin) return false;
  if (allowedOrigins !== undefined && allowedOrigins !== null) {
    if (!Array.isArray(allowedOrigins)) return false;
    const allowed = new Set();
    for (const value of allowedOrigins) {
      if (typeof value !== 'string' || value.length === 0 || bad.test(value) || hasUserInfo(value)) return false;
      let parsed;
      try { parsed = new URL(value); } catch { return false; }
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '') return false;
      allowed.add(parsed.origin);
    }
    if (!allowed.has(fromUrl.origin) || !allowed.has(target.origin)) return false;
  }
  return true;
}
const NEXT_STEP = Object.freeze({
  'dns-failed': '检查 DNS 解析', 'dns-changed': '核对 DNS 地址变化并重新验证入口', 'certificate-error': '检查证书链与主机名匹配',
  'certificate-expired': '更新服务器证书后重试', 'host-mismatch': '核对主机身份标识，勿沿用旧信任', 'host-unverified': '完成主机身份验证',
  'device-denied': '检查设备授权', 'e2ee-required': '启用端到端加密或确认是否必须 E2EE', 'realtime-unavailable': '检查 WebSocket 实时通道',
  'http-read-unavailable': '检查 HTTPS 读取通道', unreachable: '检查网络连通性', unknown: '补充分层证据后重试', 'local-only': '在外网/蜂窝网络验证公网可达性',
});
function evaluateEntryEvidence(evidence) {
  const ev = evidence && typeof evidence === 'object' && !Array.isArray(evidence) ? evidence : {};
  const isObj = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const reasons = []; const add = (code) => { if (!reasons.includes(code)) reasons.push(code); };
  const dns = isObj(ev.dns) ? ev.dns : null; let dnsGood = false;
  if (!dns || typeof dns.ok !== 'boolean') add('unknown');
  else if (dns.ok !== true) add('dns-failed');
  else if (dns.addressChanged === true || (dns.addressChanged != null && dns.addressChanged !== false)) add('dns-changed');
  else dnsGood = true;
  const reach = isObj(ev.reachable) ? ev.reachable : null; let reachKnown = false;
  const scope = reach && (reach.scope === 'local' || reach.scope === 'public') ? reach.scope : 'unknown';
  if (!reach || typeof reach.ok !== 'boolean') add('unknown');
  else if (reach.ok !== true) { add('unknown'); add('unreachable'); }
  else if (scope === 'unknown') add('unknown');
  else reachKnown = true;
  const networkView = ev.networkView === 'lan' || ev.networkView === 'cellular' ? ev.networkView : 'unknown';
  const tls = isObj(ev.tls) ? ev.tls : null; let tlsGood = false;
  const tlsSignal = tls && (typeof tls.ok === 'boolean' || typeof tls.identityMatches === 'boolean' || typeof tls.expired === 'boolean' || !!tls.error);
  const tlsExpired = tls && (tls.expired === true || (tls.expired != null && tls.expired !== false));
  if (!tls || !tlsSignal) add('unknown');
  else if (tlsExpired) add('certificate-expired');
  else if (tls.ok === true && tls.identityMatches === true && !tls.error) tlsGood = true;
  else add('certificate-error');
  const hi = isObj(ev.hostIdentity) ? ev.hostIdentity : null; let hostGood = false;
  const idOk = (value) => typeof value === 'string' && value.length > 0;
  const expected = idOk(ev.expectedHostId) ? ev.expectedHostId : null;
  const observed = idOk(ev.observedHostId) ? ev.observedHostId : null;
  const claimed = hi && idOk(hi.hostId) ? hi.hostId : null;
  const hostEvidenceBroken = (ev.expectedHostId != null && !expected) || (ev.observedHostId != null && !observed) || (hi && hi.hostId != null && !claimed);
  const conflict = (expected && observed && expected !== observed) || (expected && claimed && expected !== claimed) || (observed && claimed && observed !== claimed);
  if (conflict) add('host-mismatch');
  else if (hostEvidenceBroken) add('unknown');
  else if (!hi) add('unknown');
  else if (hi.verified !== true) add('host-unverified');
  else if (expected && !(observed === expected || claimed === expected)) add('host-unverified');
  else hostGood = true;
  const verifiedHost = hostGood ? (claimed || observed || expected || null) : null;
  const device = isObj(ev.deviceAuth) ? ev.deviceAuth : null; let deviceGood = false;
  if (!device || typeof device.ok !== 'boolean') add('unknown');
  else if (device.ok !== true) add('device-denied');
  else deviceGood = true;
  const requiresE2ee = Boolean(ev.requiresE2ee);
  const protection = PROTECTIONS.includes(ev.protection) ? ev.protection : 'unknown'; let protectionGood = false;
  if (requiresE2ee && protection !== 'e2ee') add('e2ee-required');
  else if (protection === 'e2ee' || protection === 'plain-https') protectionGood = true;
  else add('unknown');
  const httpRead = isObj(ev.httpRead) ? ev.httpRead : null; const httpOk = !!(httpRead && httpRead.ok === true);
  if (!httpOk) add('http-read-unavailable');
  const realtime = isObj(ev.realtime) ? ev.realtime : null; const realtimeOk = !!(realtime && realtime.ok === true);
  if (!realtimeOk) add('realtime-unavailable');
  const externalReachable = reachKnown && scope === 'public';
  const localReachable = reachKnown && scope === 'local';
  const securityOk = dnsGood && tlsGood && hostGood && deviceGood && protectionGood;
  const externalVerified = securityOk && externalReachable && httpOk;
  const usable = {
    http: securityOk && reachKnown && httpOk,
    realtime: securityOk && reachKnown && httpOk && realtimeOk,
    lan: securityOk && localReachable,
    public: externalVerified,
  };
  const encryptedClaim = protection === 'e2ee' ? (tlsGood ? 'e2ee' : 'none') : (protection === 'plain-https' && tlsGood ? 'tls' : 'none');
  const hard = ['dns-failed', 'dns-changed', 'certificate-expired', 'certificate-error', 'host-mismatch', 'host-unverified', 'device-denied', 'e2ee-required'];
  let state = hard.find((code) => reasons.includes(code));
  if (!state) {
    if (securityOk && externalReachable && httpOk && realtimeOk) state = 'ready';
    else if (externalVerified && !realtimeOk) state = 'external-http-only';
    else if (localReachable || (networkView === 'lan' && !externalReachable)) { state = 'local-only'; add('local-only'); }
    else { state = 'unknown'; add('unknown'); }
  }
  return {
    state, usable: { http: usable.http, realtime: usable.realtime, lan: usable.lan, public: usable.public }, reasons, nextSteps: reasons.map((code) => NEXT_STEP[code]).filter(Boolean),
    verifiedHost, externalVerified, encryptedClaim,
  };
}
module.exports = {
  EntryError, parsePublicEntry, safeParsePublicEntry, createEntryTrustRecord, verifyEntryTransition, reverifyEntryTrust,
  isCredentialSafeRedirect, MAX_REDIRECTS, evaluateEntryEvidence, REQUIRED_PROXY_CAPABILITIES,
};
