'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EntryError, parsePublicEntry, safeParsePublicEntry, createEntryTrustRecord, verifyEntryTransition, reverifyEntryTrust,
  isCredentialSafeRedirect, MAX_REDIRECTS, evaluateEntryEvidence, REQUIRED_PROXY_CAPABILITIES,
} = require('../lib/public-entry.cjs');

const NOW = 1700000000000;
const LATER = NOW + 60000;
const NO_USE = { http: false, realtime: false, lan: false, public: false };

function expectEntryError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof EntryError, 'expected EntryError');
    assert.equal(error.name, 'EntryError');
    assert.equal(typeof error.status, 'number');
    assert.equal(typeof error.message, 'string');
    if (code) assert.equal(error.code, code);
    return true;
  });
}

test('exports, EntryError and frozen constants', () => {
  for (const value of [EntryError, parsePublicEntry, safeParsePublicEntry, createEntryTrustRecord, verifyEntryTransition, reverifyEntryTrust, isCredentialSafeRedirect, evaluateEntryEvidence]) {
    assert.equal(typeof value, 'function');
  }
  assert.equal(MAX_REDIRECTS, 10);
  assert.ok(Array.isArray(REQUIRED_PROXY_CAPABILITIES));
  assert.ok(Object.isFrozen(REQUIRED_PROXY_CAPABILITIES));
  for (const capability of ['http-request', 'websocket', 'upload', 'download', 'long-lived-connection', 'cross-origin']) {
    assert.ok(REQUIRED_PROXY_CAPABILITIES.includes(capability), capability);
  }
  assert.throws(() => REQUIRED_PROXY_CAPABILITIES.push('x'), TypeError);
  const error = new EntryError('demo', 'demo message', 403);
  assert.ok(error instanceof Error);
  assert.equal(error.code, 'demo');
  assert.equal(error.status, 403);
  assert.equal(error.message, 'demo message');
  assert.equal(new EntryError('demo').status, 400);
});

test('parsePublicEntry: DNS entry with defaults', () => {
  const entry = parsePublicEntry('HTTPS://Example.COM');
  assert.equal(entry.url, 'https://example.com/');
  assert.equal(entry.origin, 'https://example.com');
  assert.equal(entry.protocol, 'https:');
  assert.equal(entry.hostname, 'example.com');
  assert.equal(entry.host, 'example.com');
  assert.equal(entry.port, 443);
  assert.equal(entry.isDefaultPort, true);
  assert.equal(entry.pathPrefix, '/');
  assert.equal(entry.hostKind, 'dns');
  assert.deepEqual(entry.tlsIdentity, { type: 'dns', value: 'example.com' });
  assert.equal(entry.tlsServerName, 'example.com');
  assert.equal(entry.displayHost, 'example.com');
});

test('parsePublicEntry: DNS port and safe path prefix normalization', () => {
  const entry = parsePublicEntry('https://api.example.com:8443/v1/prefix');
  assert.equal(entry.url, 'https://api.example.com:8443/v1/prefix/');
  assert.equal(entry.origin, 'https://api.example.com:8443');
  assert.equal(entry.hostname, 'api.example.com');
  assert.equal(entry.host, 'api.example.com:8443');
  assert.equal(entry.port, 8443);
  assert.equal(entry.isDefaultPort, false);
  assert.equal(entry.pathPrefix, '/v1/prefix/');
  assert.equal(entry.hostKind, 'dns');
  assert.deepEqual(entry.tlsIdentity, { type: 'dns', value: 'api.example.com' });
  assert.equal(entry.tlsServerName, 'api.example.com');
  assert.equal(entry.displayHost, 'api.example.com');
  assert.equal(parsePublicEntry('https://api.example.com:8443/v1/prefix/').url, entry.url);
  assert.equal(parsePublicEntry('https://api.example.com:8443/').pathPrefix, '/');
  assert.equal(parsePublicEntry('https://api.example.com:8443/a-b_c.d~e/').pathPrefix, '/a-b_c.d~e/');
});

test('parsePublicEntry: explicit default port is canonicalized away', () => {
  const entry = parsePublicEntry('https://example.com:443/x');
  assert.equal(entry.url, 'https://example.com/x/');
  assert.equal(entry.origin, 'https://example.com');
  assert.equal(entry.host, 'example.com');
  assert.equal(entry.port, 443);
  assert.equal(entry.isDefaultPort, true);
  assert.equal(parsePublicEntry('https://example.com:443').url, 'https://example.com/');
});

test('parsePublicEntry: public IPv4 literals', () => {
  const entry = parsePublicEntry('https://1.1.1.1');
  assert.equal(entry.url, 'https://1.1.1.1/');
  assert.equal(entry.origin, 'https://1.1.1.1');
  assert.equal(entry.hostname, '1.1.1.1');
  assert.equal(entry.host, '1.1.1.1');
  assert.equal(entry.port, 443);
  assert.equal(entry.isDefaultPort, true);
  assert.equal(entry.pathPrefix, '/');
  assert.equal(entry.hostKind, 'ipv4');
  assert.deepEqual(entry.tlsIdentity, { type: 'ip', value: '1.1.1.1' });
  assert.equal(entry.tlsServerName, null);
  assert.equal(entry.displayHost, '1.1.1.1');
  const other = parsePublicEntry('https://8.8.8.8:4443/health');
  assert.equal(other.url, 'https://8.8.8.8:4443/health/');
  assert.equal(other.port, 4443);
  assert.equal(other.isDefaultPort, false);
  assert.equal(parsePublicEntry('https://93.184.216.34/').hostKind, 'ipv4');
});

test('parsePublicEntry: bracketed public IPv6 literals', () => {
  const entry = parsePublicEntry('https://[2606:4700:4700::1111]:8443');
  assert.equal(entry.url, 'https://[2606:4700:4700::1111]:8443/');
  assert.equal(entry.origin, 'https://[2606:4700:4700::1111]:8443');
  assert.equal(entry.hostname, '2606:4700:4700::1111');
  assert.equal(entry.host, '[2606:4700:4700::1111]:8443');
  assert.equal(entry.port, 8443);
  assert.equal(entry.isDefaultPort, false);
  assert.equal(entry.pathPrefix, '/');
  assert.equal(entry.hostKind, 'ipv6');
  assert.deepEqual(entry.tlsIdentity, { type: 'ip', value: '2606:4700:4700::1111' });
  assert.equal(entry.tlsServerName, null);
  assert.equal(entry.displayHost, '[2606:4700:4700::1111]');
  const canonical = parsePublicEntry('https://[2606:4700:4700:0:0:0:0:1111]/dns-query');
  assert.equal(canonical.hostname, '2606:4700:4700::1111');
  assert.equal(canonical.host, '[2606:4700:4700::1111]');
  assert.equal(canonical.port, 443);
  assert.equal(canonical.isDefaultPort, true);
  assert.equal(canonical.url, 'https://[2606:4700:4700::1111]/dns-query/');
});

test('parsePublicEntry: rejects malformed URLs, schemes, userinfo, query, fragment, controls and ports', () => {
  const cases = [
    ['http://example.com', 'unsupported-scheme'], ['ftp://example.com', 'unsupported-scheme'], ['wss://example.com', 'unsupported-scheme'],
    ['example.com', 'invalid-input'], ['https:/example.com', 'invalid-input'], ['javascript:alert(1)', 'invalid-input'], ['', 'invalid-input'], [null, 'invalid-input'], [123, 'invalid-input'],
    ['https://user:pass@example.com', 'userinfo-not-allowed'], ['https://user@example.com', 'userinfo-not-allowed'], ['https://example.com@evil.example/', 'userinfo-not-allowed'],
    ['https://example.com/?q=1', 'query-not-allowed'], ['https://example.com/#frag', 'fragment-not-allowed'], ['https://example.com/?', 'query-not-allowed'], ['https://example.com/#', 'fragment-not-allowed'],
    ['https://example.com\\@evil.example/', 'backslash-not-allowed'], ['https:\\\\evil.example/', 'backslash-not-allowed'], ['https://example.com/a\\b', 'backslash-not-allowed'],
    [' https://example.com', 'invalid-input'], ['https://example.com ', 'invalid-input'], ['https://example.com/a b', 'invalid-input'], ['https://example.com/\n', 'invalid-input'], ['https://example.com/\u0000', 'invalid-input'], ['https://example.com/\u007f', 'invalid-input'],
    ['https://example.com:0/', 'invalid-port'], ['https://example.com:65536/', 'invalid-port'], ['https://example.com:99999/', 'invalid-port'], ['https://example.com:abc/', 'invalid-port'],
    ['https://example.com:/', 'invalid-port'], ['https://example.com:-1/', 'invalid-port'], ['https://example.com:0443/', 'invalid-port'], ['https://[2606:4700:4700::1111]:/', 'invalid-port'], ['https://[2606:4700:4700::1111]:8443x/', 'invalid-port'],
    ['https://', 'invalid-host'], ['https:///path', 'invalid-host'], ['https://:443/', 'invalid-host'], ['https://example.com:443:444/', 'invalid-host'],
    ['https://[2606:4700:4700::1111/', 'invalid-host'], ['https://2606:4700:4700::1111/', 'invalid-host'], ['https://[2606:4700:4700::1111]x/', 'invalid-host'], ['https://[not-ipv6]/', 'invalid-host'], ['https://[1.1.1.1]/', 'invalid-host'], ['https://[]/', 'invalid-host'], ['https://[::1%25eth0]/', 'invalid-host'],
    ['https://example.com./', 'invalid-host'], ['https://-bad.example/', 'invalid-host'], ['https://bad-.example/', 'invalid-host'], ['https://bad..example/', 'invalid-host'], ['https://bad_host.example/', 'invalid-host'], ['https://singlelabel/', 'invalid-host'],
    ['https://localhost/', 'blocked-host'], ['https://api.localhost/', 'blocked-host'], ['https://printer.local/', 'blocked-host'], ['https://service.internal/', 'blocked-host'],
    ['https://2130706433/', 'invalid-host'], ['https://127.1/', 'invalid-host'], ['https://0x7f000001/', 'invalid-host'], ['https://0x7f.0.0.1/', 'invalid-host'], ['https://0177.0.0.1/', 'invalid-host'],
  ];
  for (const [input, code] of cases) expectEntryError(() => parsePublicEntry(input), code);
});

test('parsePublicEntry: rejects raw/encoded dot traversal, encoded separators and duplicate slashes', () => {
  const paths = [
    '/../etc', '/a/../b', '/a/./b', '/.', '/..', '/a/..', '/a/.', '/a/b/..', '/a/b/.', '/./', '/a/./../b',
    '/a/%2e%2e/b', '/a/%2E%2E/b', '/%2e/', '/a/%2e/b', '/a/.%2e/b', '/a/..%2fb', '/a%2fb', '/a%2Fb', '/a%5cb', '/a%5Cb',
    '/a%252e%252e/b', '/a%2e%2e%2fsecret', '/a%20b', '/a/%00', '/a//b', '//evil.example/path', '/a///b', '/a/..;/b', '/a/b//', '/a;b', '/a:b', '/a%5c..%5cb',
  ];
  for (const path of paths) expectEntryError(() => parsePublicEntry(`https://example.com${path}`), 'unsafe-path');
});

test('parsePublicEntry: rejects private, loopback, link-local, shared, reserved, multicast, broadcast and documentation IPv4', () => {
  const blocked = ['0.0.0.0', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.19.255.255', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255'];
  for (const ip of blocked) expectEntryError(() => parsePublicEntry(`https://${ip}/`), 'blocked-address');
  for (const ip of ['192.0.2.1', '198.51.100.7', '203.0.113.9']) expectEntryError(() => parsePublicEntry(`https://${ip}/`), 'documentation-address');
});

test('parsePublicEntry: rejects non-public IPv6 ranges and IPv4-mapped addresses', () => {
  const cases = [
    ['https://[::]/', 'blocked-address'], ['https://[::1]/', 'blocked-address'], ['https://[fc00::1]/', 'blocked-address'], ['https://[fd12:3456:789a::1]/', 'blocked-address'],
    ['https://[fe80::1]/', 'blocked-address'], ['https://[febf::1]/', 'blocked-address'], ['https://[ff02::1]/', 'blocked-address'], ['https://[ff00::1]/', 'blocked-address'],
    ['https://[::ffff:127.0.0.1]/', 'blocked-address'], ['https://[::ffff:8.8.8.8]/', 'blocked-address'], ['https://[::ffff:7f00:1]/', 'blocked-address'], ['https://[::127.0.0.1]/', 'blocked-address'], ['https://[::ffff:10.0.0.1]/', 'blocked-address'],
    ['https://[2001:db8::1]/', 'documentation-address'], ['https://[2001:db8:ffff::1]:8443/', 'documentation-address'], ['https://[3fff::1]/', 'documentation-address'],
  ];
  for (const [url, code] of cases) expectEntryError(() => parsePublicEntry(url), code);
});

test('parsePublicEntry: documentation addresses open only with the explicit test flag', () => {
  const v4 = parsePublicEntry('https://192.0.2.10/', { allowDocumentationAddresses: true });
  assert.equal(v4.hostKind, 'ipv4');
  assert.equal(v4.url, 'https://192.0.2.10/');
  assert.equal(parsePublicEntry('https://198.51.100.7/', { allowDocumentationAddresses: true }).hostKind, 'ipv4');
  assert.equal(parsePublicEntry('https://203.0.113.9/', { allowDocumentationAddresses: true }).hostKind, 'ipv4');
  const v6 = parsePublicEntry('https://[2001:db8::1]:8443/', { allowDocumentationAddresses: true });
  assert.equal(v6.hostKind, 'ipv6');
  assert.equal(v6.hostname, '2001:db8::1');
  assert.equal(v6.port, 8443);
  assert.equal(parsePublicEntry('https://[3fff::1]/', { allowDocumentationAddresses: true }).hostKind, 'ipv6');
  for (const url of ['https://10.0.0.1/', 'https://127.0.0.1/', 'https://192.168.1.1/', 'https://[fd00::1]/', 'https://[::ffff:127.0.0.1]/']) {
    expectEntryError(() => parsePublicEntry(url, { allowDocumentationAddresses: true }), 'blocked-address');
  }
  expectEntryError(() => parsePublicEntry('https://192.0.2.10/', { allowDocumentationAddresses: false }), 'documentation-address');
  expectEntryError(() => parsePublicEntry('https://192.0.2.10/', { allowDocumentationAddresses: 'yes' }), 'documentation-address');
});

test('safeParsePublicEntry: result envelope for valid and invalid inputs', () => {
  const good = safeParsePublicEntry('https://example.com:8443/app');
  assert.equal(good.ok, true);
  assert.equal(good.entry.url, 'https://example.com:8443/app/');
  assert.equal(good.error, undefined);
  const bad = safeParsePublicEntry('http://example.com');
  assert.equal(bad.ok, false);
  assert.ok(bad.error instanceof EntryError);
  assert.equal(bad.error.code, 'unsupported-scheme');
  assert.equal(bad.error.status, 400);
  assert.equal(bad.entry, undefined);
  const docs = safeParsePublicEntry('https://192.0.2.1/', { allowDocumentationAddresses: true });
  assert.equal(docs.ok, true);
  const denied = safeParsePublicEntry('https://192.0.2.1/');
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'documentation-address');
  assert.equal(safeParsePublicEntry(null).ok, false);
  assert.equal(safeParsePublicEntry('https://[::1]/').error.code, 'blocked-address');
});

test('createEntryTrustRecord: snapshots origin, host, TLS identity, path prefix and timestamps', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  assert.equal(record.type, 'public-entry-trust');
  assert.equal(record.version, 1);
  assert.equal(record.hostId, 'host-1');
  assert.equal(record.profileId, 'default');
  assert.equal(record.entryOwnerId, 'host-1');
  assert.equal(record.origin, 'https://example.com:8443');
  assert.equal(record.host, 'example.com:8443');
  assert.deepEqual(record.tlsIdentity, { type: 'dns', value: 'example.com' });
  assert.equal(record.pathPrefix, '/app/');
  assert.equal(record.url, entry.url);
  assert.equal(record.hostname, 'example.com');
  assert.equal(record.port, 8443);
  assert.equal(record.createdAt, NOW);
  assert.equal(record.verifiedAt, NOW);
  assert.equal(record.revoked, false);
  assert.equal(record.revokedAt, null);
  assert.notEqual(record.entry, entry);
  assert.notEqual(record.tlsIdentity, entry.tlsIdentity);
  entry.tlsIdentity.value = 'mutated.example';
  assert.equal(record.tlsIdentity.value, 'example.com');
  const other = createEntryTrustRecord({ hostId: 'host-2', profileId: 'work', entry: 'https://1.1.1.1/prefix', entryOwnerId: 'owner-7', now: LATER });
  assert.equal(other.profileId, 'work');
  assert.equal(other.entryOwnerId, 'owner-7');
  assert.equal(other.origin, 'https://1.1.1.1');
  assert.equal(other.pathPrefix, '/prefix/');
  assert.equal(other.createdAt, LATER);
  assert.deepEqual(other.tlsIdentity, { type: 'ip', value: '1.1.1.1' });
  const v6 = createEntryTrustRecord({ hostId: 'host-3', profileId: null, entry: parsePublicEntry('https://[2606:4700:4700::1111]:8443/'), now: new Date(NOW) });
  assert.equal(v6.profileId, 'default');
  assert.equal(v6.createdAt, NOW);
  assert.deepEqual(v6.tlsIdentity, { type: 'ip', value: '2606:4700:4700::1111' });
});

test('createEntryTrustRecord: rejects missing ids, bad entries and bad clocks', () => {
  expectEntryError(() => createEntryTrustRecord(), 'invalid-host-id');
  expectEntryError(() => createEntryTrustRecord({ hostId: '', entry: 'https://example.com' }), 'invalid-host-id');
  expectEntryError(() => createEntryTrustRecord({ hostId: 7, entry: 'https://example.com' }), 'invalid-host-id');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', profileId: '', entry: 'https://example.com' }), 'invalid-profile-id');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', profileId: 9, entry: 'https://example.com' }), 'invalid-profile-id');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', entryOwnerId: '', entry: 'https://example.com' }), 'invalid-owner-id');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h' }), 'invalid-entry');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', entry: null }), 'invalid-entry');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', entry: {} }), 'invalid-entry');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', entry: 'http://example.com' }), 'unsupported-scheme');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', entry: 'https://10.0.0.1/' }), 'blocked-address');
  expectEntryError(() => createEntryTrustRecord({ hostId: 'h', entry: { url: 'https://192.168.1.1/' } }), 'blocked-address');
  for (const now of [NaN, Infinity, -Infinity, 'yesterday', new Date(NaN)]) expectEntryError(() => createEntryTrustRecord({ hostId: 'h', entry: 'https://example.com', now }), 'invalid-now');
});

test('verifyEntryTransition: same entry is allowed without mutation', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const snapshot = JSON.stringify(record);
  assert.deepEqual(verifyEntryTransition(record, entry), { status: 'same-entry', allowed: true, reverify: false, reason: 'same-entry' });
  assert.equal(verifyEntryTransition(record, entry.url).status, 'same-entry');
  assert.equal(verifyEntryTransition(record, parsePublicEntry(entry.url)).status, 'same-entry');
  assert.equal(verifyEntryTransition(record, { ...entry, hostId: 'host-1', profileId: 'default', entryOwnerId: 'host-1' }).status, 'same-entry');
  assert.equal(verifyEntryTransition(record, entry, { observedHostId: 'host-1', certificateIdentity: 'example.com', entryOwnerId: 'host-1', now: LATER }).status, 'same-entry');
  assert.equal(verifyEntryTransition(record, entry, { certificateIdentity: { type: 'dns', value: 'example.com' } }).status, 'same-entry');
  assert.equal(JSON.stringify(record), snapshot);
  assert.equal(record.verifiedAt, NOW);
  assert.equal(verifyEntryTransition(record, { entry, hostId: 'host-2' }).status, 'host-mismatch');
  const otherRecord = createEntryTrustRecord({ hostId: 'host-2', entry, now: NOW });
  assert.equal(verifyEntryTransition(otherRecord, entry).status, 'same-entry');
  assert.equal(verifyEntryTransition(otherRecord, { ...entry, hostId: 'host-1' }).status, 'host-mismatch');
});

test('verifyEntryTransition: port or path changes are address-changed and never inherit trust', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const port = verifyEntryTransition(record, 'https://example.com:9443/app');
  assert.equal(port.status, 'address-changed');
  assert.equal(port.allowed, false);
  assert.equal(port.reverify, true);
  assert.equal(port.reason, 'address-changed');
  assert.deepEqual(port.changes.port, { from: 8443, to: 9443 });
  assert.deepEqual(port.changes.host, { from: 'example.com:8443', to: 'example.com:9443' });
  assert.deepEqual(port.changes.origin, { from: 'https://example.com:8443', to: 'https://example.com:9443' });
  assert.equal(port.changes.tlsIdentity, undefined);
  assert.equal(port.changes.pathPrefix, undefined);
  const path = verifyEntryTransition(record, 'https://example.com:8443/other');
  assert.equal(path.status, 'address-changed');
  assert.equal(path.allowed, false);
  assert.equal(path.reverify, true);
  assert.deepEqual(Object.keys(path.changes), ['pathPrefix']);
  assert.deepEqual(path.changes.pathPrefix, { from: '/app/', to: '/other/' });
  assert.equal(verifyEntryTransition(record, 'https://example.com:8443/').changes.pathPrefix.to, '/');
  assert.equal(verifyEntryTransition(record, 'https://example.com:8443/app/sub').changes.pathPrefix.to, '/app/sub/');
  const plain = createEntryTrustRecord({ hostId: 'h443', entry: 'https://example.com/', now: NOW });
  const up = verifyEntryTransition(plain, 'https://example.com:8443/');
  assert.equal(up.status, 'address-changed');
  assert.deepEqual(up.changes.port, { from: 443, to: 8443 });
  assert.equal(up.changes.tlsIdentity, undefined);
  const ipRecord = createEntryTrustRecord({ hostId: 'ip-1', entry: 'https://1.1.1.1/app', now: NOW });
  const ipPort = verifyEntryTransition(ipRecord, 'https://1.1.1.1:8443/app');
  assert.equal(ipPort.status, 'address-changed');
  assert.deepEqual(ipPort.changes.port, { from: 443, to: 8443 });
  assert.equal(ipPort.changes.tlsIdentity, undefined);
});

test('verifyEntryTransition: TLS identity changes are certificate-changed with re-verification required', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const changed = verifyEntryTransition(record, 'https://other.example.com:8443/app');
  assert.equal(changed.status, 'certificate-changed');
  assert.equal(changed.allowed, false);
  assert.equal(changed.reverify, true);
  assert.equal(changed.reason, 'certificate-changed');
  assert.deepEqual(changed.changes.tlsIdentity, { from: { type: 'dns', value: 'example.com' }, to: { type: 'dns', value: 'other.example.com' } });
  assert.deepEqual(changed.changes.origin, { from: 'https://example.com:8443', to: 'https://other.example.com:8443' });
  const ipRecord = createEntryTrustRecord({ hostId: 'ip-1', entry: 'https://1.1.1.1/app', now: NOW });
  const ipChanged = verifyEntryTransition(ipRecord, 'https://8.8.8.8/app');
  assert.equal(ipChanged.status, 'certificate-changed');
  assert.equal(ipChanged.reverify, true);
  assert.deepEqual(ipChanged.changes.tlsIdentity, { from: { type: 'ip', value: '1.1.1.1' }, to: { type: 'ip', value: '8.8.8.8' } });
  assert.deepEqual(ipChanged.changes.origin, { from: 'https://1.1.1.1', to: 'https://8.8.8.8' });
  assert.equal(ipChanged.changes.pathPrefix, undefined);
  const evidenceMismatch = verifyEntryTransition(record, entry, { certificateIdentity: 'other.example.com' });
  assert.equal(evidenceMismatch.status, 'certificate-changed');
  assert.equal(evidenceMismatch.allowed, false);
  assert.equal(evidenceMismatch.reverify, true);
  assert.deepEqual(evidenceMismatch.changes.tlsIdentity, { from: { type: 'dns', value: 'example.com' }, to: { type: 'dns', value: 'other.example.com' } });
  const typeMismatch = verifyEntryTransition(record, entry, { certificateIdentity: { type: 'ip', value: 'example.com' } });
  assert.equal(typeMismatch.status, 'certificate-changed');
  assert.deepEqual(typeMismatch.changes.tlsIdentity.to, { type: 'ip', value: 'example.com' });
  const ipEvidence = verifyEntryTransition(ipRecord, parsePublicEntry('https://1.1.1.1/app'), { certificateIdentity: '1.1.1.1' });
  assert.equal(ipEvidence.status, 'same-entry');
});

test('verifyEntryTransition: observed host or candidate hostId mismatch is rejected as host-mismatch', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const expected = { status: 'host-mismatch', allowed: false, reverify: false, reason: 'host-mismatch' };
  assert.deepEqual(verifyEntryTransition(record, entry, { observedHostId: 'host-2' }), expected);
  assert.deepEqual(verifyEntryTransition(record, { ...entry, hostId: 'host-2' }), expected);
  assert.deepEqual(verifyEntryTransition(record, { entry, hostId: 'host-2' }), expected);
  assert.deepEqual(verifyEntryTransition(record, { entry: { ...entry, hostId: 'host-2' } }), expected);
  assert.deepEqual(verifyEntryTransition(record, { entry, hostId: '' }), expected);
  assert.equal(verifyEntryTransition(record, entry, { observedHostId: 'host-1' }).status, 'same-entry');
});

test('verifyEntryTransition: owner changes are rejected as owner-changed', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const evidence = verifyEntryTransition(record, entry, { entryOwnerId: 'host-2' });
  assert.equal(evidence.status, 'owner-changed');
  assert.equal(evidence.allowed, false);
  assert.equal(evidence.reverify, false);
  assert.equal(evidence.reason, 'owner-changed');
  assert.deepEqual(evidence.changes.entryOwnerId, { from: 'host-1', to: 'host-2' });
  const candidate = verifyEntryTransition(record, { ...entry, entryOwnerId: 'owner-x' });
  assert.equal(candidate.status, 'owner-changed');
  assert.deepEqual(candidate.changes.entryOwnerId, { from: 'host-1', to: 'owner-x' });
  const owned = createEntryTrustRecord({ hostId: 'host-7', entryOwnerId: 'owner-a', entry, now: NOW });
  assert.equal(verifyEntryTransition(owned, entry, { entryOwnerId: 'owner-a' }).status, 'same-entry');
  assert.equal(verifyEntryTransition(owned, entry, { entryOwnerId: 'owner-b' }).status, 'owner-changed');
  assert.equal(verifyEntryTransition(owned, entry, { entryOwnerId: 'host-7' }).status, 'owner-changed');
});

test('verifyEntryTransition: profile mismatch, revoked records and invalid inputs fail closed', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const work = createEntryTrustRecord({ hostId: 'host-w', profileId: 'work', entry, now: NOW });
  assert.equal(verifyEntryTransition(work, { entry, profileId: 'work' }).status, 'same-entry');
  assert.deepEqual(verifyEntryTransition(work, { entry, profileId: 'personal' }), { status: 'profile-mismatch', allowed: false, reverify: false, reason: 'profile-mismatch' });
  assert.equal(verifyEntryTransition(work, { ...entry, profileId: 'personal' }).status, 'profile-mismatch');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const revoked = { ...record, revoked: true, revokedAt: LATER };
  assert.deepEqual(verifyEntryTransition(revoked, entry, { observedHostId: 'host-1', certificateIdentity: 'example.com', entryOwnerId: 'host-1' }), { status: 'revoked', allowed: false, reverify: false, reason: 'revoked' });
  assert.equal(verifyEntryTransition({ ...record, revokedAt: LATER }, entry).status, 'revoked');
  assert.equal(verifyEntryTransition(revoked, { entry, profileId: 'personal' }).status, 'revoked');
  assert.equal(JSON.stringify(record), JSON.stringify({ ...record }));
  for (const bad of ['http://example.com', 'https://10.0.0.1/', 'https://example.com/../x', null, {}, [], 42]) {
    assert.deepEqual(verifyEntryTransition(record, bad), { status: 'invalid-input', allowed: false, reverify: false, reason: verifyEntryTransition(record, bad).reason });
  }
  assert.equal(verifyEntryTransition(record, 'https://10.0.0.1/').reason, 'blocked-address');
  assert.equal(verifyEntryTransition(null, entry).status, 'invalid-record');
  assert.equal(verifyEntryTransition({ ...record, origin: undefined }, entry).status, 'invalid-record');
  assert.equal(verifyEntryTransition({ ...record, tlsIdentity: { type: 'bogus', value: 'example.com' } }, entry).status, 'invalid-record');
  assert.equal(verifyEntryTransition(record, entry, 'evidence').status, 'invalid-evidence');
});

test('reverifyEntryTrust: returns a fresh verified record only when all evidence matches', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const before = JSON.stringify(record);
  const evidence = { observedHostId: 'host-1', certificateIdentity: 'example.com', entryOwnerId: 'host-1', now: LATER };
  const renewed = reverifyEntryTrust(record, entry, evidence);
  assert.notEqual(renewed, record);
  assert.equal(renewed.verifiedAt, LATER);
  assert.equal(renewed.createdAt, NOW);
  for (const key of ['type', 'version', 'hostId', 'profileId', 'entryOwnerId', 'origin', 'host', 'pathPrefix', 'url', 'hostname', 'port', 'isDefaultPort', 'hostKind', 'tlsServerName', 'displayHost', 'revoked', 'revokedAt']) {
    assert.deepEqual(renewed[key], record[key], key);
  }
  assert.deepEqual(renewed.tlsIdentity, record.tlsIdentity);
  assert.notEqual(renewed.tlsIdentity, record.tlsIdentity);
  assert.notEqual(renewed.entry, record.entry);
  assert.equal(renewed.entry.url, record.entry.url);
  assert.equal(JSON.stringify(record), before);
  assert.equal(record.verifiedAt, NOW);
  const again = reverifyEntryTrust(renewed, parsePublicEntry(entry.url), { observedHostId: 'host-1', certificateIdentity: { type: 'dns', value: 'example.com' }, entryOwnerId: 'host-1', now: LATER + 1000 });
  assert.notEqual(again, renewed);
  assert.equal(again.verifiedAt, LATER + 1000);
  assert.equal(renewed.verifiedAt, LATER);
  assert.equal(again.createdAt, NOW);
});

test('reverifyEntryTrust: throws EntryError on any mismatch or missing evidence without mutating the record', () => {
  const entry = parsePublicEntry('https://example.com:8443/app');
  const record = createEntryTrustRecord({ hostId: 'host-1', entry, now: NOW });
  const before = JSON.stringify(record);
  const full = { observedHostId: 'host-1', certificateIdentity: 'example.com', entryOwnerId: 'host-1' };
  function expectReverifyError(args, code) {
    assert.throws(() => reverifyEntryTrust(...args), (error) => {
      assert.ok(error instanceof EntryError);
      assert.equal(error.status, 409);
      assert.equal(error.code, code);
      if (code !== 'evidence-required') {
        assert.equal(error.result.status, code);
        assert.equal(error.result.allowed, false);
      }
      return true;
    });
  }
  expectReverifyError([record, 'https://example.com:9443/app', full], 'address-changed');
  expectReverifyError([record, 'https://example.com:8443/other', full], 'address-changed');
  expectReverifyError([record, 'https://other.example.com:8443/app', full], 'certificate-changed');
  expectReverifyError([record, 'https://8.8.8.8:8443/app', full], 'certificate-changed');
  expectReverifyError([record, entry, { ...full, observedHostId: 'host-2' }], 'host-mismatch');
  expectReverifyError([record, entry, { ...full, certificateIdentity: 'other.example.com' }], 'certificate-changed');
  expectReverifyError([record, entry, { ...full, certificateIdentity: { type: 'ip', value: 'example.com' } }], 'certificate-changed');
  expectReverifyError([record, entry, { ...full, entryOwnerId: 'host-2' }], 'owner-changed');
  expectReverifyError([record, { entry, profileId: 'personal' }, full], 'profile-mismatch');
  expectReverifyError([{ ...record, revoked: true }, entry, full], 'revoked');
  expectReverifyError([record, entry, undefined], 'evidence-required');
  expectReverifyError([record, entry, null], 'evidence-required');
  expectReverifyError([record, entry, {}], 'evidence-required');
  expectReverifyError([record, entry, { observedHostId: 'host-1' }], 'evidence-required');
  expectReverifyError([record, entry, { observedHostId: 'host-1', certificateIdentity: 'example.com' }], 'evidence-required');
  expectReverifyError([record, entry, { ...full, certificateIdentity: '' }], 'evidence-required');
  expectReverifyError([record, entry, { ...full, observedHostId: '' }], 'evidence-required');
  expectReverifyError([record, 'http://example.com', full], 'invalid-input');
  expectReverifyError([null, entry, full], 'invalid-record');
  assert.equal(JSON.stringify(record), before);
  assert.equal(record.verifiedAt, NOW);
});

function allowed(from, to, options) {
  assert.equal(isCredentialSafeRedirect(from, to, options), true, `expected credential-safe: ${from} -> ${to}`);
}
function denied(from, to, options) {
  assert.equal(isCredentialSafeRedirect(from, to, options), false, `expected unsafe: ${from} -> ${to}`);
}

test('isCredentialSafeRedirect: same-origin absolute and relative targets may carry credentials', () => {
  const from = 'https://example.com/a/b?x=1#top';
  for (const to of ['https://example.com/other', 'https://EXAMPLE.com:443/other', 'https://example.com:443/other', '//example.com/other', '/root', 'c', './c', '../c', 'sub/../c', '?q=2', '#frag', from]) allowed(from, to);
  allowed('https://example.com:443/a', 'https://example.com/b');
  allowed('https://example.com:8443/a', '/b');
  allowed('https://example.com:8443/a', 'https://example.com:8443/c');
  allowed('https://example.com/a', 'https://example.com:443/c');
});

test('isCredentialSafeRedirect: cross-origin, port/scheme changes, downgrade and userinfo are denied', () => {
  const from = 'https://example.com/a/b';
  for (const to of [
    'https://evil.example/x', '//evil.example/x', 'https://sub.example.com/x', 'https://example.com:8443/x', 'http://example.com/x', 'http://example.com:80/x',
    'wss://example.com/x', 'ftp://example.com/x', 'https://example.com.evil.example/x', 'https://example.com@evil.example/x', 'https://user:pass@example.com/x',
    'https://example.com:443@evil.example/', 'https:\\\\evil.example/x', 'https://example.com\\@evil.example/', 'javascript:alert(1)', 'data:text/plain,hi', 'mailto:user@example.com',
  ]) denied(from, to);
  denied('https://example.com:8443/a', 'https://example.com/a');
  denied('https://example.com:8443/a', 'http://example.com:8443/a');
  denied('https://example.com/a', 'http://example.com:443/a');
});

test('isCredentialSafeRedirect: malformed or non-HTTPS inputs are denied', () => {
  const cases = [
    [null, '/x'], [123, '/x'], ['https://example.com/a', null], ['https://example.com/a', 42], ['not a url', '/x'], ['/relative', '/x'], [new URL('https://example.com/a'), '/x'],
    ['https://example.com/a b', '/x'], ['https://example.com/a', 'https://example.com/a b'], ['https://example.com/a\u0000', '/x'], ['https://example.com/a', '/x\n'],
    ['http://example.com/a', '/x'], ['http://example.com/a', 'https://example.com/x'], ['https://user:pass@example.com/a', '/x'], ['https://example.com/a\\b', '/x'],
    ['https://example.com/a', '\\\\evil.example'], ['https://example.com/a', ''], ['', '/x'], ['https://example.com:99999/a', '/x'], ['https://example.com/a', 'https://exa mple.com/x'], ['https://example.com/a', 'https://example.com:abc/x'],
    ['https://@example.com/a', '/x'], ['https://:@example.com/a', '/x'], ['https://example.com/a', '//@example.com/x'], ['https://example.com/a', 'https://@example.com/x'],
  ];
  for (const [from, to] of cases) denied(from, to);
});

test('isCredentialSafeRedirect: allowedOrigins only tightens the same-origin rule', () => {
  allowed('https://example.com/a/b', '/c', { allowedOrigins: ['https://example.com'] });
  allowed('https://example.com/a', 'https://EXAMPLE.com:443/d', { allowedOrigins: ['https://EXAMPLE.COM:443'] });
  allowed('https://example.com/a', '/c', { allowedOrigins: ['https://example.com/path'] });
  denied('https://example.com/a', '/c', { allowedOrigins: ['https://other.example'] });
  denied('https://example.com/a', '/c', { allowedOrigins: [] });
  denied('https://example.com/a', '/c', { allowedOrigins: 'https://example.com' });
  denied('https://example.com/a', '/c', { allowedOrigins: ['https://example.com', 'not a url'] });
  denied('https://example.com/a', '/c', { allowedOrigins: ['https://evil.example', 'javascript:alert(1)'] });
  denied('https://example.com/a', 'https://evil.example/c', { allowedOrigins: ['https://example.com', 'https://evil.example'] });
  denied('https://example.com/a', 'http://example.com/c', { allowedOrigins: ['http://example.com'] });
  denied('https://example.com/a', '/c', { allowedOrigins: ['https://user:pass@example.com'] });
  denied('https://example.com/a', '/c', { allowedOrigins: ['https://@example.com'] });
});

function goodEvidence(overrides = {}) {
  return {
    networkView: 'cellular',
    dns: { ok: true, addressChanged: false },
    reachable: { ok: true, scope: 'public' },
    tls: { ok: true, identityMatches: true, expired: false },
    hostIdentity: { verified: true, hostId: 'host-1' },
    deviceAuth: { ok: true },
    httpRead: { ok: true },
    realtime: { ok: true },
    protection: 'plain-https',
    requiresE2ee: false,
    expectedHostId: 'host-1',
    observedHostId: 'host-1',
    ...overrides,
  };
}
function assertNotUsable(result) {
  assert.deepEqual(result.usable, NO_USE);
  assert.equal(result.externalVerified, false);
}

test('evaluateEntryEvidence: fully verified external path is ready', () => {
  const result = evaluateEntryEvidence(goodEvidence());
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.usable, { http: true, realtime: true, lan: false, public: true });
  assert.deepEqual(Object.keys(result.usable).sort(), ['http', 'lan', 'public', 'realtime']);
  assert.deepEqual(result.reasons, []);
  assert.deepEqual(result.nextSteps, []);
  assert.equal(result.verifiedHost, 'host-1');
  assert.equal(result.externalVerified, true);
  assert.equal(result.encryptedClaim, 'tls');
  assert.notEqual(result.encryptedClaim, 'e2ee');
  const verifiedWithoutId = evaluateEntryEvidence(goodEvidence({ expectedHostId: undefined, observedHostId: undefined, hostIdentity: { verified: true } }));
  assert.equal(verifiedWithoutId.state, 'ready');
  assert.equal(verifiedWithoutId.verifiedHost, null);
  assert.equal(verifiedWithoutId.externalVerified, true);
});

test('evaluateEntryEvidence: E2EE evidence is ready and claims e2ee only when protection is e2ee', () => {
  const required = evaluateEntryEvidence(goodEvidence({ protection: 'e2ee', requiresE2ee: true }));
  assert.equal(required.state, 'ready');
  assert.deepEqual(required.usable, { http: true, realtime: true, lan: false, public: true });
  assert.equal(required.encryptedClaim, 'e2ee');
  assert.equal(required.externalVerified, true);
  assert.equal(required.verifiedHost, 'host-1');
  assert.deepEqual(required.reasons, []);
  const voluntary = evaluateEntryEvidence(goodEvidence({ protection: 'e2ee' }));
  assert.equal(voluntary.state, 'ready');
  assert.equal(voluntary.encryptedClaim, 'e2ee');
});

test('evaluateEntryEvidence: LAN-only success is local-only and never replaces external proof', () => {
  const wifi = evaluateEntryEvidence(goodEvidence({ networkView: 'lan', reachable: { ok: true, scope: 'local' } }));
  assert.equal(wifi.state, 'local-only');
  assert.deepEqual(wifi.usable, { http: true, realtime: true, lan: true, public: false });
  assert.equal(wifi.externalVerified, false);
  assert.equal(wifi.encryptedClaim, 'tls');
  assert.equal(wifi.verifiedHost, 'host-1');
  assert.ok(wifi.reasons.includes('local-only'));
  assert.ok(wifi.nextSteps.length > 0);
  for (const step of wifi.nextSteps) { assert.equal(typeof step, 'string'); assert.ok(step.length > 0); }
  const localScopeCellular = evaluateEntryEvidence(goodEvidence({ networkView: 'cellular', reachable: { ok: true, scope: 'local' } }));
  assert.equal(localScopeCellular.state, 'local-only');
  assert.equal(localScopeCellular.externalVerified, false);
  assert.deepEqual(localScopeCellular.usable, { http: true, realtime: true, lan: true, public: false });
  const lanUnknownScope = evaluateEntryEvidence(goodEvidence({ networkView: 'lan', reachable: { ok: true, scope: 'unknown' } }));
  assert.equal(lanUnknownScope.state, 'local-only');
  assertNotUsable(lanUnknownScope);
  assert.ok(lanUnknownScope.reasons.includes('local-only'));
  assert.ok(lanUnknownScope.reasons.includes('unknown'));
  const wifiWithoutRealtime = evaluateEntryEvidence(goodEvidence({ networkView: 'lan', reachable: { ok: true, scope: 'local' }, realtime: { ok: false } }));
  assert.equal(wifiWithoutRealtime.state, 'local-only');
  assert.deepEqual(wifiWithoutRealtime.usable, { http: true, realtime: false, lan: true, public: false });
  assert.ok(wifiWithoutRealtime.reasons.includes('realtime-unavailable'));
  assert.equal(evaluateEntryEvidence(goodEvidence({ networkView: 'lan', reachable: { ok: true, scope: 'public' } })).state, 'ready');
  const cellularUnknown = evaluateEntryEvidence(goodEvidence({ networkView: 'cellular', reachable: { ok: true, scope: 'unknown' } }));
  assert.equal(cellularUnknown.state, 'unknown');
  assertNotUsable(cellularUnknown);
  assert.ok(cellularUnknown.reasons.includes('unknown'));
  assert.ok(cellularUnknown.nextSteps.length > 0);
});

test('evaluateEntryEvidence: external HTTPS without realtime is external-http-only', () => {
  const result = evaluateEntryEvidence(goodEvidence({ realtime: { ok: false } }));
  assert.equal(result.state, 'external-http-only');
  assert.deepEqual(result.usable, { http: true, realtime: false, lan: false, public: true });
  assert.equal(result.externalVerified, true);
  assert.equal(result.verifiedHost, 'host-1');
  assert.equal(result.encryptedClaim, 'tls');
  assert.deepEqual(result.reasons, ['realtime-unavailable']);
  assert.ok(result.nextSteps.length > 0);
  const missing = goodEvidence();
  delete missing.realtime;
  const absent = evaluateEntryEvidence(missing);
  assert.equal(absent.state, 'external-http-only');
  assert.equal(absent.usable.realtime, false);
  assert.equal(absent.usable.http, true);
  assert.equal(absent.usable.public, true);
  assert.equal(absent.externalVerified, true);
  const e2ee = evaluateEntryEvidence(goodEvidence({ protection: 'e2ee', requiresE2ee: true, realtime: { ok: false } }));
  assert.equal(e2ee.state, 'external-http-only');
  assert.equal(e2ee.encryptedClaim, 'e2ee');
  assert.deepEqual(e2ee.usable, { http: true, realtime: false, lan: false, public: true });
});

test('evaluateEntryEvidence: DNS failures are reported and block every layer', () => {
  const failed = evaluateEntryEvidence(goodEvidence({ dns: { ok: false } }));
  assert.equal(failed.state, 'dns-failed');
  assertNotUsable(failed);
  assert.ok(failed.reasons.includes('dns-failed'));
  assert.equal(failed.verifiedHost, 'host-1');
  assert.ok(failed.nextSteps.length > 0);
  const changed = evaluateEntryEvidence(goodEvidence({ dns: { ok: true, addressChanged: true } }));
  assert.equal(changed.state, 'dns-changed');
  assertNotUsable(changed);
  assert.ok(changed.reasons.includes('dns-changed'));
  assert.ok(changed.nextSteps.length > 0);
});

test('evaluateEntryEvidence: certificate errors, expiry and identity mismatch fail closed without encryption claims', () => {
  const invalid = evaluateEntryEvidence(goodEvidence({ tls: { ok: false, identityMatches: false, error: 'self-signed' } }));
  assert.equal(invalid.state, 'certificate-error');
  assertNotUsable(invalid);
  assert.equal(invalid.encryptedClaim, 'none');
  assert.ok(invalid.reasons.includes('certificate-error'));
  assert.ok(invalid.nextSteps.length > 0);
  const expired = evaluateEntryEvidence(goodEvidence({ tls: { ok: true, identityMatches: true, expired: true } }));
  assert.equal(expired.state, 'certificate-expired');
  assertNotUsable(expired);
  assert.equal(expired.encryptedClaim, 'none');
  assert.ok(expired.reasons.includes('certificate-expired'));
  assert.ok(expired.nextSteps.length > 0);
  const mismatch = evaluateEntryEvidence(goodEvidence({ tls: { ok: true, identityMatches: false } }));
  assert.equal(mismatch.state, 'certificate-error');
  assertNotUsable(mismatch);
  assert.equal(mismatch.encryptedClaim, 'none');
  const errorOnly = evaluateEntryEvidence(goodEvidence({ tls: { ok: true, identityMatches: true, error: 'handshake failure' } }));
  assert.equal(errorOnly.state, 'certificate-error');
  assertNotUsable(errorOnly);
  assert.equal(errorOnly.encryptedClaim, 'none');
});

test('evaluateEntryEvidence: host identity mismatch and unverified host are distinct failures', () => {
  const mismatch = evaluateEntryEvidence(goodEvidence({ observedHostId: 'host-2' }));
  assert.equal(mismatch.state, 'host-mismatch');
  assertNotUsable(mismatch);
  assert.equal(mismatch.verifiedHost, null);
  assert.ok(mismatch.reasons.includes('host-mismatch'));
  assert.ok(mismatch.nextSteps.length > 0);
  const claimedMismatch = evaluateEntryEvidence(goodEvidence({ hostIdentity: { verified: true, hostId: 'host-2' } }));
  assert.equal(claimedMismatch.state, 'host-mismatch');
  assert.equal(claimedMismatch.verifiedHost, null);
  assertNotUsable(claimedMismatch);
  const observedClaimMismatch = evaluateEntryEvidence(goodEvidence({ expectedHostId: undefined, observedHostId: 'host-2', hostIdentity: { verified: true, hostId: 'host-1' } }));
  assert.equal(observedClaimMismatch.state, 'host-mismatch');
  assert.equal(observedClaimMismatch.verifiedHost, null);
  const unverified = evaluateEntryEvidence(goodEvidence({ hostIdentity: { verified: false, hostId: 'host-1' } }));
  assert.equal(unverified.state, 'host-unverified');
  assertNotUsable(unverified);
  assert.equal(unverified.verifiedHost, null);
  assert.ok(unverified.reasons.includes('host-unverified'));
  assert.ok(unverified.nextSteps.length > 0);
  const unconfirmed = evaluateEntryEvidence(goodEvidence({ hostIdentity: { verified: true }, expectedHostId: 'host-1', observedHostId: undefined }));
  assert.equal(unconfirmed.state, 'host-unverified');
  assertNotUsable(unconfirmed);
  assert.equal(unconfirmed.verifiedHost, null);
  const stringVerified = evaluateEntryEvidence(goodEvidence({ hostIdentity: { verified: 'true', hostId: 'host-1' } }));
  assert.equal(stringVerified.state, 'host-unverified');
  assertNotUsable(stringVerified);
});

test('evaluateEntryEvidence: valid DNS and TLS never imply host identity or device authorization', () => {
  const noHost = goodEvidence();
  delete noHost.hostIdentity;
  const absent = evaluateEntryEvidence(noHost);
  assert.equal(absent.state, 'unknown');
  assertNotUsable(absent);
  assert.equal(absent.verifiedHost, null);
  assert.ok(absent.reasons.includes('unknown'));
  const deniedDevice = evaluateEntryEvidence(goodEvidence({ deviceAuth: { ok: false } }));
  assert.equal(deniedDevice.state, 'device-denied');
  assertNotUsable(deniedDevice);
  assert.equal(deniedDevice.verifiedHost, 'host-1');
  assert.ok(deniedDevice.reasons.includes('device-denied'));
  assert.ok(deniedDevice.nextSteps.length > 0);
  const stringDevice = evaluateEntryEvidence(goodEvidence({ deviceAuth: { ok: 'yes' } }));
  assert.equal(stringDevice.state, 'unknown');
  assertNotUsable(stringDevice);
});

test('evaluateEntryEvidence: E2EE requirement cannot be downgraded to plain HTTPS', () => {
  const plain = evaluateEntryEvidence(goodEvidence({ protection: 'plain-https', requiresE2ee: true }));
  assert.equal(plain.state, 'e2ee-required');
  assertNotUsable(plain);
  assert.equal(plain.usable.http, false);
  assert.equal(plain.externalVerified, false);
  assert.equal(plain.encryptedClaim, 'tls');
  assert.notEqual(plain.encryptedClaim, 'e2ee');
  assert.ok(plain.reasons.includes('e2ee-required'));
  assert.ok(plain.nextSteps.length > 0);
  const none = evaluateEntryEvidence(goodEvidence({ protection: 'none', requiresE2ee: true }));
  assert.equal(none.state, 'e2ee-required');
  assertNotUsable(none);
  assert.equal(none.encryptedClaim, 'none');
  const unknown = evaluateEntryEvidence(goodEvidence({ protection: 'unknown', requiresE2ee: true }));
  assert.equal(unknown.state, 'e2ee-required');
  assertNotUsable(unknown);
  assert.equal(unknown.encryptedClaim, 'none');
  const missing = goodEvidence({ requiresE2ee: true });
  delete missing.protection;
  const absent = evaluateEntryEvidence(missing);
  assert.equal(absent.state, 'e2ee-required');
  assertNotUsable(absent);
  assert.equal(absent.encryptedClaim, 'none');
  const brokenTls = evaluateEntryEvidence(goodEvidence({ protection: 'e2ee', requiresE2ee: true, tls: { ok: false, identityMatches: false, error: 'bad cert' } }));
  assert.equal(brokenTls.state, 'certificate-error');
  assertNotUsable(brokenTls);
  assert.equal(brokenTls.encryptedClaim, 'none');
  const brokenHost = evaluateEntryEvidence(goodEvidence({ protection: 'e2ee', requiresE2ee: true, hostIdentity: { verified: false } }));
  assert.equal(brokenHost.state, 'host-unverified');
  assertNotUsable(brokenHost);
  assert.equal(brokenHost.encryptedClaim, 'e2ee');
});

test('evaluateEntryEvidence: protection none or unknown is not usable even with valid TLS', () => {
  for (const protection of ['none', 'unknown', 'bogus', undefined]) {
    const result = evaluateEntryEvidence(goodEvidence({ protection }));
    assert.equal(result.state, 'unknown', String(protection));
    assertNotUsable(result);
    assert.equal(result.encryptedClaim, 'none');
    assert.ok(result.reasons.includes('unknown'));
    assert.ok(result.nextSteps.length > 0);
  }
  const truthyTls = evaluateEntryEvidence(goodEvidence({ tls: { ok: 'yes', identityMatches: true } }));
  assert.equal(truthyTls.state, 'certificate-error');
  assertNotUsable(truthyTls);
  const malformedDns = evaluateEntryEvidence(goodEvidence({ dns: { ok: true, addressChanged: 'yes' } }));
  assert.equal(malformedDns.state, 'dns-changed');
  assertNotUsable(malformedDns);
  const malformedExpiry = evaluateEntryEvidence(goodEvidence({ tls: { ok: true, identityMatches: true, expired: 'true' } }));
  assert.equal(malformedExpiry.state, 'certificate-expired');
  assertNotUsable(malformedExpiry);
  assert.equal(malformedExpiry.encryptedClaim, 'none');
});

test('evaluateEntryEvidence: missing or malformed evidence fails closed as unknown', () => {
  for (const value of [undefined, null, {}, [], 'evidence', 42]) {
    const result = evaluateEntryEvidence(value);
    assert.equal(result.state, 'unknown');
    assertNotUsable(result);
    assert.equal(result.verifiedHost, null);
    assert.equal(result.encryptedClaim, 'none');
    assert.ok(result.reasons.includes('unknown'));
    assert.ok(result.nextSteps.length > 0);
    for (const step of result.nextSteps) { assert.equal(typeof step, 'string'); assert.ok(step.length > 0); }
  }
  const missingSections = [
    ['dns', (e) => { delete e.dns; }], ['reachable', (e) => { delete e.reachable; }], ['tls', (e) => { delete e.tls; }], ['hostIdentity', (e) => { delete e.hostIdentity; }],
    ['deviceAuth', (e) => { delete e.deviceAuth; }], ['httpRead', (e) => { delete e.httpRead; }], ['protection', (e) => { delete e.protection; }],
  ];
  for (const [name, mutate] of missingSections) {
    const evidence = goodEvidence();
    mutate(evidence);
    const result = evaluateEntryEvidence(evidence);
    assert.notEqual(result.state, 'ready', name);
    assertNotUsable(result);
    assert.ok(result.reasons.includes('unknown'), name);
    assert.ok(result.nextSteps.length > 0, name);
  }
  const badReach = evaluateEntryEvidence(goodEvidence({ reachable: { ok: true, scope: 'lan' } }));
  assert.equal(badReach.state, 'unknown');
  assertNotUsable(badReach);
  const unreachable = evaluateEntryEvidence(goodEvidence({ reachable: { ok: false, scope: 'public' } }));
  assert.equal(unreachable.state, 'unknown');
  assertNotUsable(unreachable);
  assert.ok(unreachable.reasons.includes('unknown'));
  assert.ok(unreachable.reasons.includes('unreachable'));
  const badHttp = evaluateEntryEvidence(goodEvidence({ httpRead: { ok: false } }));
  assert.equal(badHttp.state, 'unknown');
  assertNotUsable(badHttp);
  assert.ok(badHttp.reasons.includes('http-read-unavailable'));
  assert.ok(badHttp.nextSteps.length > 0);
  const stringHttp = evaluateEntryEvidence(goodEvidence({ httpRead: { ok: 'yes' } }));
  assert.equal(stringHttp.state, 'unknown');
  assertNotUsable(stringHttp);
  const truthyValues = evaluateEntryEvidence(goodEvidence({ networkView: 'satellite', dns: { ok: 'true' } }));
  assert.notEqual(truthyValues.state, 'ready');
  assertNotUsable(truthyValues);
});
