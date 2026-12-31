import { huks } from '@kit.UniversalKeystoreKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';

// The controller private key stays in HUKS. Only the public SPKI and signatures
// cross the boundary. Use one identity for all paired computers on this device.
const ALIAS = 'dsh.remote.controller.v1';
const SIGN: huks.HuksParam[] = [
  { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: huks.HuksKeyAlg.HUKS_ALG_ECC },
  { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: huks.HuksKeySize.HUKS_ECC_KEY_SIZE_256 },
  { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_SIGN },
  { tag: huks.HuksTag.HUKS_TAG_DIGEST, value: huks.HuksKeyDigest.HUKS_DIGEST_SHA256 }
];

export function utf8(text: string): Uint8Array {
  return new util.TextEncoder().encodeInto(text);
}

export function base64url(data: Uint8Array): string {
  return new util.Base64Helper().encodeToStringSync(data).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decode64(value: string): Uint8Array {
  if (typeof value !== 'string' || value.length > 524288 || !/^[\w-]+$/.test(value)) throw new Error('INVALID_TREE');
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const data = new util.Base64Helper().decodeSync(padded);
  if (base64url(data) !== value) throw new Error('INVALID_TREE');
  return data;
}

function concat(first: Uint8Array, second: Uint8Array): Uint8Array {
  const result = new Uint8Array(first.length + second.length);
  result.set(first);
  result.set(second, first.length);
  return result;
}

// HUKS ECDSA produces a DER sequence. The gateway uses IEEE P1363.
export function signatureBytes(der: Uint8Array): Uint8Array {
  if (der[0] !== 48 || der[1] !== der.length - 2) throw new Error('SIGN_FAILED');
  const out = new Uint8Array(64);
  let offset = 2;
  for (let i = 0; i < 2; i++) {
    if (der[offset++] !== 2) throw new Error('SIGN_FAILED');
    const length = der[offset++];
    const end = offset + length;
    if (!length || end > der.length || length > 33 || der[offset] >= 128) throw new Error('SIGN_FAILED');
    if (der[offset] === 0) offset++;
    if (end - offset > 32 || end <= offset) throw new Error('SIGN_FAILED');
    out.set(der.subarray(offset, end), (i + 1) * 32 - (end - offset));
    offset = end;
  }
  if (offset !== der.length) throw new Error('SIGN_FAILED');
  return out;
}

let creating: Promise<void> | undefined;
async function provision(): Promise<void> {
  if (!await huks.hasKeyItem(ALIAS, { properties: [] })) {
    await huks.generateKeyItem(ALIAS, { properties: SIGN });
  }
}

async function publicKey(create: boolean): Promise<string> {
  if (create) {
    if (!creating) creating = provision();
    try {
      await creating;
    } finally {
      creating = undefined;
    }
  }
  const result = await huks.exportKeyItem(ALIAS, { properties: [] });
  if (!result.outData || result.outData.length !== 91 || result.outData[26] !== 4) throw new Error('KEY_STORAGE');
  return base64url(result.outData);
}

async function sign(message: Uint8Array): Promise<string> {
  const session = await huks.initSession(ALIAS, { properties: SIGN });
  try {
    const result = await huks.finishSession(session.handle, { properties: SIGN, inData: message });
    if (!result.outData) throw new Error('SIGN_FAILED');
    return base64url(signatureBytes(result.outData));
  } catch (error) {
    await huks.abortSession(session.handle, { properties: [] }).catch(() => {});
    throw error as Error;
  }
}

export interface DeviceEnvelope {
  action: string;
  pairId?: string;
  pub?: string;
  session?: string;
  nonce?: string;
  body?: string;
  signature?: string;
}

export interface DeviceChallenge {
  host: string;
  pub: string;
  nonce: string;
  body?: string;
}

function sessionKey(pair: cryptoFramework.KeyPair, challenge: DeviceChallenge): cryptoFramework.SymKey {
  const point = decode64(challenge.pub);
  if (point.length !== 65 || point[0] !== 4) throw new Error('INVALID_TREE');
  const spki = pair.pubKey.getEncoded().data;
  if (spki.length !== 91) throw new Error('INVALID_TREE');
  const peer = cryptoFramework.createAsyKeyGenerator('ECC256').convertKeySync(
    { data: concat(spki.slice(0, 26), point) }, null);
  const shared = cryptoFramework.createKeyAgreement('ECC256').generateSecretSync(pair.priKey, peer.pubKey).data;
  try {
    const spec: cryptoFramework.HKDFSpec = { algName: 'HKDF', key: shared, salt: utf8(challenge.nonce),
      info: utf8('tree-session-v1'), keySize: 32 };
    const aes = cryptoFramework.createKdf('HKDF|SHA256').generateSecretSync(spec);
    try {
      return cryptoFramework.createSymKeyGenerator('AES256').convertKeySync(aes);
    } finally {
      aes.data.fill(0);
    }
  } finally {
    shared.fill(0);
  }
}

function seal(key: cryptoFramework.SymKey, value: Object, nonce: string): string {
  const iv = cryptoFramework.createRandom().generateRandomSync(12);
  const spec: cryptoFramework.GcmParamsSpec = { algName: 'GcmParamsSpec', iv: iv,
    authTag: { data: new Uint8Array(16) }, aad: { data: utf8('request:' + nonce) } };
  const cipher = cryptoFramework.createCipher('AES256|GCM');
  cipher.initSync(cryptoFramework.CryptoMode.ENCRYPT_MODE, key, spec);
  const plain = utf8(JSON.stringify(value));
  try {
    const data = cipher.doFinalSync({ data: plain }).data;
    return base64url(concat(iv.data, concat(data.slice(-16), data.slice(0, -16))));
  } finally {
    plain.fill(0);
  }
}

interface HostReply {
  host: string;
}

export async function signedRequest<T extends HostReply>(challenge: DeviceChallenge, expectedHost: string,
  pin: string, pairId: string, input: Object, post: (data: DeviceEnvelope) => Promise<DeviceChallenge>): Promise<T> {
  if (challenge?.host !== expectedHost || !/^[a-f0-9]{32}$/.test(expectedHost) ||
    typeof challenge.pub !== 'string' || !/^[\w-]{87}$/.test(challenge.pub) ||
    typeof challenge.nonce !== 'string' || !/^[\w-]{32}$/.test(challenge.nonce) ||
    (pairId && (!pin || challenge.pub !== pin))) throw new Error('HOST_CHANGED');
  const pair = await cryptoFramework.createAsyKeyGenerator('ECC256').generateKeyPair();
  try {
    const session = base64url(pair.pubKey.getEncoded().data.slice(26));
    const aes = sessionKey(pair, challenge);
    try {
      const pub = await publicKey(!!pairId);
      const nonce = challenge.nonce;
      const body = seal(aes, input, nonce);
      const signature = await sign(utf8(JSON.stringify(['tree-v1', expectedHost, nonce, session, body])));
      const reply = await post({ action: 'signed', pairId: pairId || undefined, pub: pub, session: session,
        nonce: nonce, body: body, signature: signature });
      const raw = decode64(reply?.body ?? '');
      if (raw.length <= 28) throw new Error('INVALID_TREE');
      const spec: cryptoFramework.GcmParamsSpec = { algName: 'GcmParamsSpec', iv: { data: raw.slice(0, 12) },
        authTag: { data: raw.slice(12, 28) }, aad: { data: utf8('reply:' + nonce) } };
      const cipher = cryptoFramework.createCipher('AES256|GCM');
      cipher.initSync(cryptoFramework.CryptoMode.DECRYPT_MODE, aes, spec);
      const plain = cipher.doFinalSync({ data: raw.slice(28) }).data;
      try {
        const result = JSON.parse(util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(plain)) as T;
        if (result?.host !== expectedHost) throw new Error('HOST_CHANGED');
        return result;
      } finally {
        plain.fill(0);
      }
    } finally {
      aes.clearMem();
    }
  } finally {
    pair.priKey.clearMem();
  }
}
