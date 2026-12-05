import { BusinessError } from '@kit.BasicServicesKit';
import { pushService } from '@kit.PushKit';

export type PushReadiness = 'unsupported' | 'identity' | 'activation' | 'network' | 'region' | 'unavailable' | 'timeout' | 'ready';

const RETRY_DELAY = 60000;
const CHECK_TIMEOUT = 8000;

interface PushDeviceResult {
  state: PushReadiness;
  token?: string;
}

export function pushReadinessText(state: PushReadiness): string {
  switch (state) {
    case 'unsupported': return '此设备无法获取 Push Kit 推送令牌。';
    case 'identity': return 'Push Kit 未能验证应用身份，请核对应用签名和开发者中心配置。';
    case 'activation': return '此应用尚未开通 Push Kit 推送权限。';
    case 'network': return 'Push Kit 网络不可用，请检查设备网络后重试。';
    case 'region': return '当前设备地区无法为此应用获取推送令牌。';
    case 'timeout': return 'Push Kit 响应超时，请稍后重试。';
    case 'ready': return '设备已取得 Push Kit 推送令牌。后台送达还需核对发送端。';
    default: return '暂时无法读取 Push Kit 状态。';
  }
}

function pushError(code?: number): PushReadiness {
  switch (code) {
    case 1000900010: return 'identity';
    case 1000900011: return 'network';
    case 1000900012: return 'activation';
    case 1000900013: return 'region';
    case 1000900014: return 'unsupported';
    default: return 'unavailable';
  }
}

export async function readPushDevice(): Promise<PushDeviceResult> {
  if (!canIUse('SystemCapability.Push.PushService')) return { state: 'unsupported' };
  let timer = -1;
  try {
    const status = pushService.getToken().then((token): PushDeviceResult =>
      typeof token === 'string' && !!token.trim() ? { state: 'ready', token: token } : { state: 'unavailable' });
    const timeout = new Promise<PushDeviceResult>(resolve => {
      timer = setTimeout(() => resolve({ state: 'timeout' }), CHECK_TIMEOUT);
    });
    return await Promise.race([status, timeout]);
  } catch (error) {
    return { state: pushError((error as BusinessError | undefined)?.code) };
  } finally {
    clearTimeout(timer);
  }
}

export class PushReadinessCheck {
  private pending?: Promise<PushReadiness>;
  private cached?: PushReadiness;
  private checkedAt: number = 0;

  check(): Promise<PushReadiness> {
    if (this.pending) return this.pending;
    const elapsed = Date.now() - this.checkedAt;
    if (this.cached && elapsed >= 0 && elapsed < RETRY_DELAY) return Promise.resolve(this.cached);
    this.pending = readPushDevice().then(result => {
      const state = result.state;
      this.cached = state;
      this.checkedAt = Date.now();
      return state;
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }

}
