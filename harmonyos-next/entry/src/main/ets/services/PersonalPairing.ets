import { http } from '@kit.NetworkKit';
import type { Pairing } from './ConnectionStore';
import { DeviceChallenge, DeviceEnvelope, signedRequest } from './DeviceIdentity';
import { PersonalCode, computerId, computerName, personalDevice } from './DeviceHub';

interface PairCommand {
  action: string;
  ticket: string;
  name: string;
  join: boolean;
  account?: string;
  response?: string;
}

interface PairReply {
  host: string;
  status: string;
  id: string;
  device: string;
  token?: string;
  computer?: string;
  request?: string;
}

interface PairRoute {
  origin: string;
  challenge: DeviceChallenge;
}

interface PairFailure {
  error?: string;
}

export function personalError(message: string): string {
  if (message === 'ACCOUNT_MISMATCH') return '这台电脑属于另一组设备，两边的授权均保留。请先在电脑上核对。';
  if (message === 'ALREADY_LINKED') return '此电脑已关联，请回到原电脑刷新设备。';
  if (message === 'EXPIRED') return '个人配对码已过期，请在电脑上重新生成。';
  if (message === 'DENIED') return '电脑拒绝了这次配对。';
  if (message === 'DEVICE_REVOKED') return '此设备的授权已撤销，请在电脑上检查设备权限。';
  if (message === 'HOST_CHANGED') return '电脑身份与二维码不符，请在目标电脑上重新扫码。';
  if (message === 'KEY_STORAGE' || message === 'SIGN_FAILED') return '无法使用系统设备密钥，请解锁后重试。';
  return '个人配对失败，请确认处于同一局域网，并重新获取配对码。';
}

export class PersonalPairing {
  private requests: Set<http.HttpRequest> = new Set();
  private stopped: boolean = false;
  private end: number = 0;
  private wake?: () => void;

  cancel(): void {
    this.stopped = true;
    for (const request of this.requests) request.destroy();
    this.requests.clear();
    this.wake?.();
  }

  private check(): void {
    if (this.stopped || Date.now() >= this.end) throw new Error('EXPIRED');
  }

  private async post(base: string, data: DeviceEnvelope): Promise<DeviceChallenge> {
    this.check();
    const request = http.createHttp();
    this.requests.add(request);
    try {
      const reply = await request.request(base + '/device-tree/pair', {
        method: http.RequestMethod.POST, header: { 'Content-Type': 'application/json' },
        extraData: JSON.stringify(data), expectDataType: http.HttpDataType.STRING,
        connectTimeout: 2800, readTimeout: 4200, maxLimit: 32768, maxRedirects: 0, usingProxy: false, usingCache: false
      });
      this.check();
      if (typeof reply.result !== 'string') throw new Error('INVALID_TREE');
      if (reply.responseCode !== 200) {
        const result = JSON.parse(reply.result) as PairFailure;
        throw new Error(result?.error && ['EXPIRED', 'DEVICE_REVOKED', 'ACCOUNT_MISMATCH', 'ALREADY_LINKED'].includes(result.error) ? result.error : 'UNAVAILABLE');
      }
      return JSON.parse(reply.result) as DeviceChallenge;
    } finally {
      if (this.requests.delete(request)) request.destroy();
    }
  }

  // Only send a public challenge to alternate adapters. Never fan out a signed request.
  private async challenge(base: string, code: PersonalCode): Promise<PairRoute> {
    const challenge = await this.post(base, { action: 'challenge', pairId: code.pairId });
    if (challenge?.host !== code.host || challenge.pub !== code.pin) throw new Error('HOST_CHANGED');
    return { origin: base, challenge: challenge };
  }

  private async find(code: PersonalCode): Promise<PairRoute> {
    let failure = 'UNAVAILABLE';
    for (let i = 0; i < code.bases.length; i += 4) {
      this.check();
      const batch = code.bases.slice(i, i + 4).map(base => this.challenge(base, code).catch((error: Error) => {
        if (error.message === 'EXPIRED' || error.message === 'HOST_CHANGED') failure = error.message;
        throw error;
      }));
      try {
        return await Promise.any(batch);
      } catch {
        this.check();
      }
    }
    throw new Error(failure);
  }

  async enroll(source: Pairing, update: (suffix: string) => void,
    approve?: (request: string) => Promise<string>, account?: string): Promise<Pairing> {
    const code = source.personal;
    if (!code) throw new Error('INVALID_QR');
    this.end = Date.now() + 120000;
    let route = await this.find(code);
    const base = route.origin;
    const input: PairCommand = { action: 'pair', ticket: code.ticket, name: 'HarmonyOS', join: !!approve };
    if (approve && account && computerId(account)) input.account = account;
    let device = '';
    while (true) {
      this.check();
      const result = await signedRequest<PairReply>(route.challenge, code.host, code.pin, code.pairId, input,
        (data: DeviceEnvelope) => this.post(base, data));
      this.check();
      if (result.status === 'denied') throw new Error('DENIED');
      if (result.id !== code.pairId || !computerId(result.device) || (device && device !== result.device)) {
        throw new Error('INVALID_TREE');
      }
      device = result.device;
      if (result.token && personalDevice(result.token) === device &&
        (result.status === 'approved' || result.status === 'received')) {
        return { computerId: code.host, computerName: computerName(result.computer), token: result.token,
          excluded: source.excluded, localName: source.localName,
          addresses: [base, ...code.bases.filter(address => address !== base)] };
      }
      if (result.status === 'joining') {
        if (!approve || input.response || !result.request) throw new Error('INVALID_TREE');
        input.response = await approve(result.request);
        this.check();
        route = await this.challenge(base, code);
        continue;
      }
      if (result.status !== 'waiting' || result.token) throw new Error('INVALID_TREE');
      update(device.slice(-6).toUpperCase());
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1350);
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
      this.wake = undefined;
      route = await this.challenge(base, code);
    }
  }
}
