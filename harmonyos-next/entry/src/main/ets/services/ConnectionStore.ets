import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { url } from '@kit.ArkTS';

export interface Connection {
  address: string;
  token: string;
}

export function createConnection(address: string, token: string): Connection {
  const input = address.trim();
  if (!/^https?:\/\//i.test(input) || /[\s\\?#]/.test(input)) {
    throw new Error('请输入以 http:// 或 https:// 开头的网关地址。');
  }
  const parsed = url.URL.parseURL(input);
  if (!parsed.hostname || parsed.username || parsed.password || input.indexOf('@') !== -1) {
    throw new Error('请填写网关地址，并在下方单独填写访问令牌。');
  }
  const credential = token.trim();
  if (!credential || /[^\x21-\x7e]/.test(credential)) {
    throw new Error('请输入有效的访问令牌。');
  }
  return { address: parsed.toString().replace(/\/+$/, ''), token: credential };
}

export class ConnectionStore {
  private readonly context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  async load(): Promise<Connection | undefined> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    const value = await storage.get('connection', '');
    if (typeof value !== 'string' || !value) {
      return undefined;
    }
    const saved = JSON.parse(value) as Connection;
    return createConnection(saved.address, saved.token);
  }

  async save(connection: Connection): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    await storage.put('connection', JSON.stringify(connection));
    await storage.flush();
  }

  async clear(): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    await storage.delete('connection');
    await storage.flush();
  }
}
