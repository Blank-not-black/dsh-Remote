import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { computerId, privateAddress } from './DeviceHub';

interface AddressReply {
  result: (string | number | string[])[];
  proof: string;
}

export interface AddressBook {
  addresses: string[];
  localName: string;
}

function mac(key: cryptoFramework.SymKey, message: string): Uint8Array {
  const hmac = cryptoFramework.createMac('SHA256');
  hmac.initSync(key);
  hmac.updateSync({ data: new util.TextEncoder().encodeInto(message) });
  return hmac.doFinalSync().data;
}

function hex(data: Uint8Array): string {
  return Array.from(data).map(n => n.toString(16).padStart(2, '0')).join('');
}

export async function addressProof(token: string, expected: string, excluded: string[],
  fetchProof: (authorization: string) => Promise<string>): Promise<AddressBook> {
  if (!computerId(expected) || !token) throw new Error('HOST_CHANGED');
  const nonce = hex(cryptoFramework.createRandom().generateRandomSync(16).data);
  const key = cryptoFramework.createSymKeyGenerator('HMAC').convertKeySync(
    { data: new util.TextEncoder().encodeInto(token) });
  try {
    const request = mac(key, JSON.stringify(['dsh-addresses-v1', 'request', nonce]));
    const text = await fetchProof('DSH-Addresses ' + nonce + '.' + hex(request));
    const data = JSON.parse(text) as AddressReply;
    if (!Array.isArray(data?.result) || data.result.length !== 5 || typeof data.proof !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.proof)) throw new Error('INVALID_PROOF');
    const reply = hex(mac(key, JSON.stringify(['dsh-addresses-v1', 'reply', nonce, data.result])));
    let mismatch = 0;
    for (let i = 0; i < reply.length; i++) mismatch |= reply.charCodeAt(i) ^ data.proof.charCodeAt(i);
    const port = data.result[1];
    const ips = data.result[2];
    const name = data.result[3];
    if (mismatch !== 0 || data.result[0] !== expected || typeof port !== 'number' || !Number.isInteger(port) ||
      port < 1 || port > 65535 || !Array.isArray(ips) || ips.length > 64 ||
      (typeof data.result[4] === 'string' && excluded.includes(data.result[4]))) throw new Error('HOST_CHANGED');
    const addresses: string[] = [];
    for (const ip of ips) {
      if (typeof ip !== 'string' || excluded.includes(ip) || !/^[0-9.]+$/.test(ip)) continue;
      const address = 'http://' + ip + (port === 80 ? '' : ':' + port);
      if (privateAddress(address) && !addresses.includes(address)) addresses.push(address);
    }
    const localName = typeof name === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(name) ? name : '';
    return { addresses: addresses, localName: localName };
  } finally {
    key.clearMem();
  }
}
