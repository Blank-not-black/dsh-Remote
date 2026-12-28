import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { restoreSkin } from './CustomSkinLibrary';
import { PALETTE_KEY, validPalette } from './Appearance';

// 皮肤偏好独立存放，避免和连接凭据/主机列表耦合；写入失败只影响下次启动的默认值。
const APPEARANCE_STORE = 'remote_appearance';

export class AppearanceStore {
  private readonly context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async load(): Promise<string> {
    try {
      const storage = await preferences.getPreferences(this.context, APPEARANCE_STORE);
      let value = await storage.get(PALETTE_KEY, '');
      if (typeof value === 'string' && value.startsWith('custom:')) value = await restoreSkin(this.context, value);
      return validPalette(typeof value === 'string' ? value : '');
    } catch {
      // 读取失败（存储不可用/被清理）时回退默认皮肤，不阻塞首屏。
      return 'default';
    }
  }

  async save(id: string): Promise<string> {
    const next = validPalette(id);
    const storage = await preferences.getPreferences(this.context, APPEARANCE_STORE);
    await storage.put(PALETTE_KEY, next);
    await storage.flush();
    return next;
  }
}
