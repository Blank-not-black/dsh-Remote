import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { NETWORK_MODE_KEY, NetworkMode, readNetworkMode } from './NetworkPolicy';

// 弱网模式偏好独立存放，避免和连接凭据/主机列表耦合；读写失败只影响下次启动的默认档。
const NETWORK_STORE = 'remote_network';

export class NetworkPolicyStore {
  private readonly context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async load(): Promise<NetworkMode> {
    try {
      const storage = await preferences.getPreferences(this.context, NETWORK_STORE);
      const value = await storage.get(NETWORK_MODE_KEY, '');
      return readNetworkMode(typeof value === 'string' ? value : '');
    } catch {
      return 'auto';
    }
  }

  async save(mode: string): Promise<NetworkMode> {
    const next = readNetworkMode(mode);
    const storage = await preferences.getPreferences(this.context, NETWORK_STORE);
    await storage.put(NETWORK_MODE_KEY, next);
    await storage.flush();
    return next;
  }
}
