import { DiagnosticStep, DiagnosticErrorLike, endpointKind } from './Diagnostics';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import type { LanDiscoveryHost } from './LanDiscoveryProtocol';
import { ipv4Bytes, validDiscoveryNonce } from './LanDiscoveryProtocol';
import type { Pairing } from './ConnectionStore';

export class LanPairingError extends Error {}

interface LanPairRequest {
  step: string;
  instanceId?: string;
  nonce?: string;
  clientPublic?: string;
  challengeId?: string;
  proof?: string;
}

interface LanPairChallenge {
  challengeId: string;
  serverPublic: string;
  serverProof: string;
}

interface LanPairSealed {
  iv: string;
  ciphertext: string;
  tag: string;
}

interface LanPairCredential {
  hostId?: string;
  token: string;
  deviceId: string;
}

function bytes(value: string): Uint8Array {
  return new util.TextEncoder().encodeInto(value);
}

function hex(data: Uint8Array): string {
  return Array.from(data).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function canonicalBase64(base64: util.Base64Helper, value: string, limit: number): Uint8Array {
  if (typeof value !== 'string' || value.length > limit || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new LanPairingError('主机返回的配对数据无效。');
  }
  const data = base64.decodeSync(value);
  if (base64.encodeToStringSync(data) !== value) throw new LanPairingError('主机返回的配对编码无效。');
  return data;
}

function matchesProof(actual: string, expected: Uint8Array): boolean {
  if (typeof actual !== 'string' || !/^[a-f0-9]{64}$/.test(actual)) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= Number.parseInt(actual.slice(2 * i, 2 * i + 2), 16) ^ expected[i];
  }
  return difference === 0;
}

function hmac(key: cryptoFramework.SymKey, prefix: string, suffix?: Uint8Array): Uint8Array {
  const mac = cryptoFramework.createMac('SHA256');
  mac.initSync(key);
  mac.updateSync({ data: bytes(prefix) });
  if (suffix) mac.updateSync({ data: suffix });
  return mac.doFinalSync().data;
}

function isDirectLanAddress(server: string): boolean {
  const candidate = /^http:\/\/(\d{1,3}(?:\.\d{1,3}){3}):([1-9]\d{0,4})$/.exec(server);
  if (!candidate || Number(candidate[2]) > 65535) return false;
  const ip = ipv4Bytes(candidate[1]);
  return ip !== undefined && ip.join('.') === candidate[1] &&
    (ip[0] === 10 || ip[0] === 127 || (ip[0] === 192 && ip[1] === 168) ||
    (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] === 169 && ip[1] === 254));
}

export class LanPairing {
  private active?: http.HttpRequest;
  private stopped: boolean = false;

  cancel(): void {
    this.stopped = true;
    const request = this.active;
    this.active = undefined;
    request?.destroy();
  }

  private async exchange<T>(server: string, body: LanPairRequest): Promise<T> {
    if (this.stopped) throw new LanPairingError('配对已取消。');
    const request = http.createHttp();
    this.active = request;
    const step = new DiagnosticStep(body.step === 'hello' ? 'pair.hello' : 'pair.finish', endpointKind(server, false));
    let received = false;
    try {
      const reply = await request.request(server + '/api/lan-pair', {
        method: http.RequestMethod.POST, header: { 'Content-Type': 'application/json', 'X-Dsh-Remote-Client': 'app' },
        extraData: JSON.stringify(body), expectDataType: http.HttpDataType.STRING,
        connectTimeout: 5000, readTimeout: 8000, maxLimit: 8192, maxRedirects: 0, usingProxy: false, usingCache: false
      });
      received = true;
      step.finish(reply.responseCode);
      if (this.stopped) throw new LanPairingError('配对已取消。');
      if (reply.responseCode === 410) throw new LanPairingError('配对已过期或关闭，请在电脑端重新开启后搜索。');
      if (reply.responseCode === 401) throw new LanPairingError('配对码与主机不匹配，请核对电脑和配对码。');
      if (reply.responseCode === 400) throw new LanPairingError('主机无法验证此次配对，请重新搜索后再试。');
      if (reply.responseCode === 429) throw new LanPairingError('配对尝试次数已达上限，请在电脑端重新开启配对。');
      if (reply.responseCode !== 200 || typeof reply.result !== 'string') {
        throw new LanPairingError('主机拒绝局域网配对。');
      }
      return JSON.parse(reply.result) as T;
    } catch (error) {
      if (!received) step.fail(error as DiagnosticErrorLike, 'network');
      throw error as Error;
    } finally {
      if (this.active === request) {
        this.active = undefined;
        request.destroy();
      }
    }
  }

  async pair(host: LanDiscoveryHost, code: string): Promise<Pairing> {
    const normalized = code.toUpperCase().replace(/[-\s]/g, '');
    if (!/^[0-9A-F]{20}$/.test(normalized)) throw new LanPairingError('请输入电脑上显示的 20 位局域网配对码。');
    const server = host.server;
    const instanceId = host.instanceId;
    if (!isDirectLanAddress(server) || !validDiscoveryNonce(instanceId)) {
      throw new LanPairingError('局域网配对地址无效，请重新搜索。');
    }
    const generator = cryptoFramework.createAsyKeyGenerator('ECC256');
    const keyPair = await generator.generateKeyPair();
    try {
      const base64 = new util.Base64Helper();
      const clientPublic = base64.encodeToStringSync(keyPair.pubKey.getEncoded().data);
      const nonce = hex(cryptoFramework.createRandom().generateRandomSync(16).data);
      const challenge = await this.exchange<LanPairChallenge>(server,
        { step: 'hello', instanceId: instanceId, nonce: nonce, clientPublic: clientPublic });
      if (!challenge || !validDiscoveryNonce(challenge.challengeId)) {
        throw new LanPairingError('主机返回的配对挑战无效。');
      }
      const serverDer = canonicalBase64(base64, challenge.serverPublic, 200);
      const transcript = ['dsh-lan-v1', instanceId, challenge.challengeId, nonce, clientPublic, challenge.serverPublic].join('\n');
      const digest = cryptoFramework.createMd('SHA256');
      digest.updateSync({ data: bytes(normalized) });
      const codeHash = digest.digestSync().data;
      const key = cryptoFramework.createSymKeyGenerator('HMAC').convertKeySync({ data: codeHash });
      codeHash.fill(0);
      try {
        if (!matchesProof(challenge.serverProof, hmac(key, 'server\n' + transcript))) {
          throw new LanPairingError('配对码与主机不匹配，请核对电脑和配对码。');
        }
        const serverKey = await generator.convertKey({ data: serverDer }, null);
        const shared = (await cryptoFramework.createKeyAgreement('ECC256').generateSecret(keyPair.priKey, serverKey.pubKey)).data;
        const aesKey = hmac(key, 'key\n' + transcript + '\n', shared);
        shared.fill(0);
        try {
          const sealed = await this.exchange<LanPairSealed>(server, { step: 'finish', challengeId: challenge.challengeId,
            proof: hex(hmac(key, 'client\n' + transcript)) });
          const credential = this.decryptCredential(sealed, base64, transcript, aesKey);
          if (!credential.hostId) return { addresses: [server], token: credential.token };
          return { addresses: [server], token: credential.token, computerId: credential.hostId, computerName: host.name };
        } finally {
          aesKey.fill(0);
        }
      } finally {
        key.clearMem();
      }
    } finally {
      keyPair.priKey.clearMem();
    }
  }

  private decryptCredential(sealed: LanPairSealed, base64: util.Base64Helper, transcript: string,
    aesKey: Uint8Array): LanPairCredential {
    if (!sealed) throw new LanPairingError('主机未返回配对凭据。');
    const iv = canonicalBase64(base64, sealed.iv, 16);
    const tag = canonicalBase64(base64, sealed.tag, 24);
    const ciphertext = canonicalBase64(base64, sealed.ciphertext, 2048);
    if (iv.length !== 12 || tag.length !== 16) throw new LanPairingError('配对凭据的加密参数无效。');
    const aes = cryptoFramework.createSymKeyGenerator('AES256').convertKeySync({ data: aesKey });
    try {
      const spec: cryptoFramework.GcmParamsSpec = { iv: { data: iv }, authTag: { data: tag },
        aad: { data: bytes(transcript) }, algName: 'GcmParamsSpec' };
      const cipher = cryptoFramework.createCipher('AES256|GCM');
      cipher.initSync(cryptoFramework.CryptoMode.DECRYPT_MODE, aes, spec);
      const plain = cipher.doFinalSync({ data: ciphertext }).data;
      try {
        const credential = JSON.parse(util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(plain)) as LanPairCredential;
        if (!credential || typeof credential.token !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(credential.token) ||
          (credential.hostId !== undefined && !validDiscoveryNonce(credential.hostId)) ||
          typeof credential.deviceId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(credential.deviceId)) {
          throw new LanPairingError('主机签发的配对凭据无效。');
        }
        return credential;
      } finally {
        plain.fill(0);
      }
    } finally {
      aes.clearMem();
    }
  }
}
