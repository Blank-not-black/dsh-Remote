import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { cert } from '@kit.DeviceCertificateKit';
import { url, util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';

export const RELAY_HOST_NAME = 'dsh-remote-e2ee.local';
export const RELAY_UPGRADE = 'dsh-e2ee-v1';
export const RELAY_PATH = '/relay/v1/e2ee';
export const TUNNEL_PATH = '/dsh/v1/encrypted';
const DEVICE_PROTOCOL = 'dsh-remote-native-tls13-v2';
const MAX_PAIRING_BYTES = 16384;

interface PairingFile {
  protocol: string;
  relayUrl: string;
  hostname: string;
  certificate: string;
  fingerprint: string;
  routeToken: string;
  deviceId: string;
  deviceSecret: string;
  expiresAt: number;
}

export interface RelayPairing {
  origin: string;
  tunnel: boolean;
  relayHost: string;
  relayPort: number;
  certificate: string;
  fingerprint: string;
  routeToken: string;
  deviceId: string;
  deviceSecret: string;
  expiresAt: number;
}

export interface RelayPairingReview {
  pairingFile: string;
  tunnel?: boolean;
  origin: string;
  fingerprint: string;
  expiresAt: number;
}

export async function readRelayPairingFile(uri: string): Promise<RelayPairingReview> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  let text: string;
  try {
    const stat = await fileIo.stat(file.fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_PAIRING_BYTES) throw new Error('中转配对文件大小无效。');
    const bytes = new Uint8Array(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const packet = new ArrayBuffer(bytes.length - offset);
      const count = await fileIo.read(file.fd, packet, { offset: offset });
      if (count <= 0 || count > packet.byteLength) throw new Error('无法读取中转配对文件。');
      bytes.set(new Uint8Array(packet, 0, count), offset);
      offset += count;
    }
    text = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes).replace(/^\uFEFF/, '');
  } finally {
    await fileIo.close(file.fd);
  }
  const pair = await readRelayPairing(text);
  return { pairingFile: text, tunnel: pair.tunnel, origin: pair.origin, fingerprint: pair.fingerprint, expiresAt: pair.expiresAt };
}

// The compact QR uses a WebSocket carrier. The certificate, expiry and
// device credentials still go through the same checks as pairing files.
export function expandSecurePairing(link: string): string {
  if (link.length > 3000 || !/^dshremote:\/\/pair\?secure=[^&#\s]+$/i.test(link)) throw new Error('INVALID_QR');
  const value = JSON.parse(decodeURIComponent(link.slice(link.indexOf('=') + 1).replace(/\+/g, ' '))) as (string | number)[];
  if (!Array.isArray(value) || value.length !== 7 || typeof value[0] !== 'string' ||
    !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,63}$/.test(value[0]) || !dnsName(value[0].slice(8)) ||
    typeof value[1] !== 'string' || !/^[A-Za-z0-9+/=]{100,1500}$/.test(value[1]) ||
    typeof value[2] !== 'string' || typeof value[3] !== 'string' || typeof value[4] !== 'string' ||
    typeof value[5] !== 'string' || typeof value[6] !== 'number') throw new Error('INVALID_QR');
  const pair: PairingFile = { protocol: DEVICE_PROTOCOL, hostname: RELAY_HOST_NAME,
    relayUrl: value[0] + TUNNEL_PATH, certificate: '-----BEGIN CERTIFICATE-----\n' + value[1] + '\n-----END CERTIFICATE-----',
    fingerprint: value[2], routeToken: value[3], deviceId: value[4], deviceSecret: value[5], expiresAt: value[6] };
  return JSON.stringify(pair);
}

export async function reviewSecurePairing(link: string): Promise<RelayPairingReview> {
  const file = expandSecurePairing(link);
  const pair = await readRelayPairing(file);
  return { pairingFile: file, origin: pair.origin, tunnel: pair.tunnel, fingerprint: pair.fingerprint, expiresAt: pair.expiresAt };
}

function dnsName(value: string): boolean {
  return value.length <= 253 && value.includes('.') && !/^\d+(\.\d+){3}$/.test(value) &&
    value.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function certificateNamesHost(peer: cert.X509Cert, host: string): boolean {
  if (!dnsName(host)) return false;
  const target = host.toLowerCase();
  const labels = target.split('.');
  const wildcard = labels.length >= 3 ? '*.' + labels.slice(1).join('.') : '';
  for (const raw of peer.getSubjectAltNames().data) {
    const bytes = raw.length && raw[raw.length - 1] === 0 ? raw.slice(0, -1) : raw;
    if (!bytes.length || bytes.length > 253 || bytes.some(value => value < 33 || value > 126)) continue;
    const name = Array.from(bytes).map(value => String.fromCharCode(value)).join('').toLowerCase();
    if (name !== target && name !== wildcard) continue;
    const offset = bytes.length < 128 ? 2 : 3;
    const der = new Uint8Array(bytes.length + offset);
    der[0] = 0x82;
    if (offset === 3) der[1] = 0x81;
    der[offset - 1] = bytes.length;
    der.set(bytes, offset);
    if (peer.match({ subjectAlternativeNames: [{ type: cert.GeneralNameType.GENERAL_NAME_TYPE_DNS_NAME, name: der }],
      matchAllSubjectAltNames: true })) return true;
  }
  return false;
}

export async function certificateFingerprint(peer: cert.X509Cert): Promise<string> {
  const der = await peer.getEncoded();
  const md = cryptoFramework.createMd('SHA256');
  await md.update({ data: der.data });
  const hash = await md.digest();
  return Array.from(hash.data).map(value => value.toString(16).padStart(2, '0')).join('');
}

export async function readRelayPairing(text: string): Promise<RelayPairing> {
  if (typeof text !== 'string' || text.length < 1 || text.length > MAX_PAIRING_BYTES) throw new Error('中转配对文件无效。');
  const pair = JSON.parse(text) as PairingFile;
  if (!pair || pair.protocol !== DEVICE_PROTOCOL || pair.hostname !== RELAY_HOST_NAME ||
    typeof pair.relayUrl !== 'string' || !/^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/relay\/v1\/e2ee|\/dsh\/v1\/encrypted)$/.test(pair.relayUrl) ||
    typeof pair.certificate !== 'string' || pair.certificate.length > 8192 ||
    !/^-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(pair.certificate) ||
    typeof pair.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(pair.fingerprint) ||
    typeof pair.routeToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(pair.routeToken) ||
    typeof pair.deviceId !== 'string' || !/^[a-f0-9]{32}$/.test(pair.deviceId) ||
    typeof pair.deviceSecret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(pair.deviceSecret) ||
    !Number.isSafeInteger(pair.expiresAt) || pair.expiresAt <= Date.now()) throw new Error('中转配对无效或已过期。');
  const destination = url.URL.parseURL(pair.relayUrl);
  const port = Number(destination.port || '443');
  const tunnel = destination.pathname === TUNNEL_PATH;
  if ((!tunnel && destination.pathname !== RELAY_PATH) || (tunnel && port !== 443) || !dnsName(destination.hostname) || port < 1 || port > 65535) {
    throw new Error('中转地址无效。');
  }
  const peer = await cert.createX509Cert({ data: new util.TextEncoder().encodeInto(pair.certificate),
    encodingFormat: cert.EncodingFormat.FORMAT_PEM });
  if (!certificateNamesHost(peer, RELAY_HOST_NAME) || await certificateFingerprint(peer) !== pair.fingerprint) {
    throw new Error('配对证书与主机标识不符。');
  }
  const origin = 'https://' + destination.hostname + (port === 443 ? '' : ':' + port);
  return { origin: origin, tunnel: tunnel, relayHost: destination.hostname, relayPort: port, certificate: pair.certificate,
    fingerprint: pair.fingerprint, routeToken: pair.routeToken, deviceId: pair.deviceId,
    deviceSecret: pair.deviceSecret, expiresAt: pair.expiresAt };
}
