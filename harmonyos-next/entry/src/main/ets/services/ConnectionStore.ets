import { ChatOptions, ReviewRow, chatOptions, readReviewRows } from './ChatReview';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { url, util } from '@kit.ArkTS';
import type { SessionSort } from './SessionCatalog';
import type { SendPreference } from './Gateway';
import { ContinuationReceipt, readContinuationReceipts } from './Continuation';
import { PluginTicket, readPluginTicket } from './Plugins';
import { ForkReceiptReference, readForkReceipts } from './TurnBranches';
import { ScheduleReference, scheduleReference } from './HostSchedule';
import { validHandoffClientId } from './Handoff';
import { PendingNoticeCheckpoint, readPendingNoticeCheckpoint } from './PendingNoticeTarget';
import { OperationReceipt, readOperationReceipts, trimOperationReceipts } from './OperationReceipts';
import { PersonalCode, computerId, personalCode } from './DeviceHub';
import { readLegacyHosts } from './LegacyHosts';

export interface Connection {
  computerId?: string;
  excluded?: string[];
  address: string;
  token: string;
  relayPairing?: string;
}

export interface Pairing {
  computerId?: string;
  computerName?: string;
  personal?: PersonalCode;
  excluded?: string[];
  localName?: string;
  addresses: string[];
  token: string;
  relayPairing?: string;
}

export interface HostProfile extends Pairing {
  id: string;
  lastAddress?: string;
  note?: string;
  group?: string;
  fixedAddress?: string;
  importedFrom?: string;
  opened?: RecentVisit[];
}

export interface RecentVisit {
  id: string;
  at: number;
}

export interface RouteState {
  account: string;
  device: string;
  roleSeq: number;
  restrictedTo: string;
  hosts: Record<string, number>;
}

export interface ComputerAlias {
  id: string;
  name: string;
}

export interface SavedHosts {
  computerAliases?: ComputerAlias[];
  routeStates?: RouteState[];
  profiles: HostProfile[];
  activeId: string;
  relayOrigins?: string[];
}

export const PAIRING_LINK_KEY = 'remotePairingLink';

export function connectionOrigin(address: string): string {
  return url.URL.parseURL(address).origin;
}

export function normalizeConnectionAddress(address: string): string {
  const input = address.trim();
  if (!/^https?:\/\//i.test(input) || /[\s\\?#]/.test(input)) {
    throw new Error('请输入以 http:// 或 https:// 开头的网关地址。');
  }
  const parsed = url.URL.parseURL(input);
  if (!parsed.hostname || parsed.username || parsed.password || input.indexOf('@') !== -1) {
    throw new Error('请填写网关地址，并在下方单独填写访问令牌。');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function createConnection(address: string, token: string): Connection {
  const normalized = normalizeConnectionAddress(address);
  const credential = token.trim();
  if (!credential || /[^\x21-\x7e]/.test(credential)) {
    throw new Error('请输入有效的访问令牌。');
  }
  return { address: normalized, token: credential };
}

export function parsePairingLink(input: string): Pairing {
  const link = input.trim();
  if (link.length > 16384 || !/^dshremote:\/\/pair\?/i.test(link) || /[\s#]/.test(link)) {
    throw new Error('配对链接格式有误。');
  }
  const params = url.URL.parseURL(link).params;
  const tokens = params.getAll('token');
  const servers = params.getAll('server');
  const ids = params.getAll('hostId');
  if (ids.length > 1 || (ids.length === 1 && !computerId(ids[0])) || params.getAll('secure').length) {
    throw new Error('配对链接中的主机标识无效。');
  }
  const devices = params.getAll('device');
  const pins = params.getAll('pin');
  const tickets = params.getAll('ticket');
  const excluded = params.getAll('exclude').filter(ip => /^[0-9.]{7,15}$/.test(ip)).slice(0, 64);
  const localName = params.getAll('localName')[0] ?? '';
  const local = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(localName) ? localName : '';
  if (devices.length || pins.length || tickets.length) {
    if (link.length > 4096 || tokens.length || devices.length !== 1 || pins.length !== 1 || tickets.length !== 1) {
      throw new Error('个人配对码无效。');
    }
    const code = personalCode(ids[0], pins[0], devices[0], tickets[0], servers);
    return { addresses: code.bases, token: '', personal: code, computerId: code.host, excluded: excluded, localName: local };
  }
  if (tokens.length !== 1 || !servers.length || servers.length > 64) {
    throw new Error('配对链接缺少有效的访问令牌或主机地址。');
  }
  const addresses: string[] = [];
  for (const server of servers) {
    const address = createConnection(server, tokens[0]).address;
    if (!addresses.includes(address)) addresses.push(address);
  }
  return { addresses: addresses, token: tokens[0].trim(), computerId: ids[0], excluded: excluded, localName: local };
}

export function newHost(pairing: Pairing): HostProfile {
  return { id: util.generateRandomUUID(), addresses: pairing.addresses, token: pairing.token,
    relayPairing: pairing.relayPairing, computerId: pairing.computerId, computerName: pairing.computerName,
    excluded: pairing.excluded, localName: pairing.localName };
}

export class ConnectionStore {
  // Only Preferences (a Context capability) is used here, so the UI ability and
  // the WorkScheduler extension can share one host-reading implementation.
  private readonly context: common.Context;

  constructor(context: common.Context) {
    this.context = context;
  }

  async load(): Promise<SavedHosts> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    const value = await storage.get('hosts', '');
    if (typeof value === 'string' && value) {
      const saved = JSON.parse(value) as SavedHosts;
      if (!Array.isArray(saved?.profiles) || typeof saved.activeId !== 'string') {
        throw new Error('已保存的主机格式有误。');
      }
      return saved;
    }
    const legacy = await storage.get('connection', '');
    if (typeof legacy === 'string' && legacy) {
      const saved = JSON.parse(legacy) as Connection;
      const connection = createConnection(saved.address, saved.token);
      const host = newHost({ addresses: [connection.address], token: connection.token, relayPairing: saved.relayPairing });
      const state: SavedHosts = { profiles: [host], activeId: host.id };
      await this.save(state);
      return state;
    }
    return await this.loadLegacyHosts();
  }

  private async loadLegacyHosts(): Promise<SavedHosts> {
    const legacy = await preferences.getPreferences(this.context, 'dsh_remote');
    const hosts = await legacy.get('servers_v2', '');
    if (typeof hosts !== 'string' || !hosts) return { profiles: [], activeId: '' };
    const selected = await legacy.get('active_server_id', '');
    const state = readLegacyHosts(hosts, typeof selected === 'string' ? selected : '', normalizeConnectionAddress);
    const active = state.profiles.find(row => row.id === state.activeId && !!row.token);
    if (active && await legacy.get('peak_remind', '') === '1') {
      const peak = await preferences.getPreferences(this.context, 'remote_peak_reminders');
      if (await peak.get(active.id, 0) === 0) {
        await peak.put(active.id, Date.now());
        await peak.flush();
      }
    }
    await this.save(state);
    return state;
  }

  async save(state: SavedHosts): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    await storage.put('hosts', JSON.stringify(state));
    await storage.delete('connection');
    await storage.flush();
  }

  async loadSessionSort(): Promise<SessionSort> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    return (await storage.get('session_sort', 'time')) === 'workspace' ? 'workspace' : 'time';
  }

  async saveSessionSort(sort: SessionSort): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    await storage.put('session_sort', sort);
    await storage.flush();
  }

  async loadChatOptions(hostId: string): Promise<ChatOptions> {
    const storage = await preferences.getPreferences(this.context, 'remote_chat_preferences');
    const raw = await storage.get(hostId, '');
    return chatOptions(typeof raw === 'string' ? raw : '');
  }

  async saveChatOptions(hostId: string, options?: ChatOptions): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_chat_preferences');
    if (options) await storage.put(hostId, JSON.stringify(options));
    else await storage.delete(hostId);
    await storage.flush();
  }

  async loadReviews(hostId: string): Promise<ReviewRow[]> {
    const storage = await preferences.getPreferences(this.context, 'remote_approval_records');
    const raw = await storage.get(hostId, '');
    return typeof raw === 'string' ? readReviewRows(raw) : [];
  }

  async saveReviews(hostId: string, rows: ReviewRow[]): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_approval_records');
    if (rows.length) await storage.put(hostId, JSON.stringify(rows.slice(0, 40)));
    else await storage.delete(hostId);
    await storage.flush();
  }

  async loadSendPreference(): Promise<SendPreference> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    const value = await storage.get('send_preference', '');
    if (value === 'queue' || value === 'steer' || value === 'off') return value;
    const legacy = await preferences.getPreferences(this.context, 'dsh_remote');
    if (await legacy.get('steer_sending_enabled', '') !== '1') return 'off';
    return await legacy.get('busy_send_mode', '') === 'steer' ? 'steer' : 'queue';
  }

  async saveSendPreference(value: SendPreference): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    await storage.put('send_preference', value);
    await storage.flush();
  }

  async loadMessageNotices(): Promise<boolean> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    const value = await storage.get('message_notices', '');
    if (typeof value === 'boolean') return value;
    const legacy = await preferences.getPreferences(this.context, 'dsh_remote');
    return await legacy.get('notify_enabled', '') !== '0';
  }

  async saveMessageNotices(enabled: boolean): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_connection');
    await storage.put('message_notices', enabled);
    await storage.flush();
  }

  async loadPendingNoticeCheckpoint(hostId: string): Promise<PendingNoticeCheckpoint | undefined> {
    const store = await preferences.getPreferences(this.context, 'remote_pending_resume');
    const raw = await store.get(hostId, '');
    return typeof raw === 'string' ? readPendingNoticeCheckpoint(raw, hostId) : undefined;
  }

  async savePendingNoticeCheckpoint(hostId: string, value?: PendingNoticeCheckpoint): Promise<void> {
    const store = await preferences.getPreferences(this.context, 'remote_pending_resume');
    if (value) await store.put(hostId, JSON.stringify(value));
    else await store.delete(hostId);
    await store.flush();
  }

  async handoffClientId(): Promise<string> {
    const storage = await preferences.getPreferences(this.context, 'remote_handoff');
    const saved = await storage.get('device', '');
    if (typeof saved === 'string' && validHandoffClientId(saved)) return saved;
    let id = util.generateRandomUUID();
    try {
      const legacy = await preferences.getPreferences(this.context, 'dsh_remote');
      const client = await legacy.get('client_id', '');
      if (typeof client === 'string' && validHandoffClientId(client)) id = client;
    } catch {
      // A device without legacy preferences starts with its own ID.
    }
    await storage.put('device', id);
    await storage.flush();
    return id;
  }

  async loadHandoffDismissal(hostId: string): Promise<string> {
    const storage = await preferences.getPreferences(this.context, 'remote_handoff');
    const value = await storage.get('ignored_' + hostId, '');
    return typeof value === 'string' && value.length <= 512 ? value : '';
  }

  async saveHandoffDismissal(hostId: string, key?: string): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_handoff');
    if (key) await storage.put('ignored_' + hostId, key);
    else await storage.delete('ignored_' + hostId);
    await storage.flush();
  }

  async loadScheduleReference(hostId: string): Promise<ScheduleReference | undefined> {
    const storage = await preferences.getPreferences(this.context, 'remote_schedule_receipts');
    const value = await storage.get(hostId, '');
    if (typeof value === 'string' && value) {
      const reference = scheduleReference(value);
      if (!reference) throw new Error('无法读取已保存的自动化回执。');
      return reference;
    }
    return undefined;
  }

  async saveScheduleReference(hostId: string, reference?: ScheduleReference): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_schedule_receipts');
    if (reference) await storage.put(hostId, JSON.stringify(reference));
    else await storage.delete(hostId);
    await storage.flush();
  }

  async loadForkReceipts(hostId: string): Promise<ForkReceiptReference[]> {
    const storage = await preferences.getPreferences(this.context, 'remote_fork_receipts');
    const value = await storage.get(hostId, '');
    return typeof value === 'string' && value ? readForkReceipts(value) : [];
  }

  async saveForkReceipts(hostId: string, rows: ForkReceiptReference[]): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_fork_receipts');
    if (rows.length) await storage.put(hostId, JSON.stringify(rows.slice(-64)));
    else await storage.delete(hostId);
    await storage.flush();
  }

  async loadContinuationReceipts(hostId: string): Promise<ContinuationReceipt[]> {
    const storage = await preferences.getPreferences(this.context, 'remote_continuation_receipts');
    const value = await storage.get(hostId, '');
    return typeof value === 'string' && value ? readContinuationReceipts(value) : [];
  }

  async saveContinuationReceipts(hostId: string, rows: ContinuationReceipt[]): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_continuation_receipts');
    if (rows.length) await storage.put(hostId, JSON.stringify(rows.slice(-64)));
    else await storage.delete(hostId);
    await storage.flush();
  }

  // 操作回执按主机分桶：发送/新建会话发起时先落一条待确认记录，重启或重连后
  // 只按同一编号查询；切换主机不会读到另一台主机的记录。
  async loadOperationReceipts(hostId: string): Promise<OperationReceipt[]> {
    const storage = await preferences.getPreferences(this.context, 'remote_operation_receipts');
    const value = await storage.get(hostId, '');
    return typeof value === 'string' && value ? readOperationReceipts(value, hostId) : [];
  }

  async saveOperationReceipts(hostId: string, rows: OperationReceipt[]): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_operation_receipts');
    const trimmed = trimOperationReceipts(rows);
    if (trimmed.length) await storage.put(hostId, JSON.stringify(trimmed));
    else await storage.delete(hostId);
    await storage.flush();
  }

  async loadPluginTicket(hostId: string): Promise<PluginTicket | undefined> {
    const storage = await preferences.getPreferences(this.context, 'remote_plugin_ticket');
    const value = await storage.get(hostId, '');
    if (typeof value !== 'string' || !value) return undefined;
    const ticket = readPluginTicket(value);
    if (!ticket) throw new Error('无法读取已保存的插件任务。');
    return ticket;
  }

  async savePluginTicket(hostId: string, ticket?: PluginTicket): Promise<void> {
    const storage = await preferences.getPreferences(this.context, 'remote_plugin_ticket');
    if (ticket) await storage.put(hostId, JSON.stringify(ticket));
    else await storage.delete(hostId);
    await storage.flush();
  }
}
