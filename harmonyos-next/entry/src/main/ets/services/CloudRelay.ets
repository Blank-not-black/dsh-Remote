import type { Gateway } from './Gateway';
import { computerId, computerName, personalDevice, privateAddress } from './DeviceHub';
import { DeviceEnvelope, signedRequest } from './DeviceIdentity';
import { readRelayPairing } from './RelayPairing';

export const RELAY_PORTAL = 'https://relay-pilot.blankalwaysgoeson.site/sponsor/';

export interface RelayActivation {
  type: string;
  version: number;
  expiresAt: number;
  code: string;
}

export interface RelayChange {
  action: string;
  activation?: RelayActivation;
  key?: string;
}

export interface RelayPairRequest {
  fingerprint: string;
  label: string;
}

export interface RelayGrant {
  pairing: Object;
}

interface RelayDaily {
  usedBytes?: number;
  limitBytes?: number;
  remainingBytes?: number;
}

interface EncryptedService {
  enabled: boolean;
  configured: boolean;
  fingerprint: string;
}

interface ActivationStatus {
  id: string;
  phase: string;
  expiresAt: number;
}

export interface RelayStatus {
  supported: boolean;
  configured: boolean;
  enabled: boolean;
  phase: string;
  publicUrl?: string;
  expiresAt?: number;
  e2ee?: EncryptedService;
  canPairLocally?: boolean;
  canManage?: boolean;
  activationImport?: boolean;
  activationRequest?: ActivationStatus;
  ownerTree?: number;
  daily?: RelayDaily;
  quotaPeriod?: string;
  busy?: boolean;
}

export interface RelayTarget {
  id: string;
  count: number;
}

export interface ServiceCommand {
  action: string;
  targets?: RelayTarget[];
  need?: number;
  trade?: string;
}

interface DeviceName {
  id: string;
  name: string;
  cloud?: boolean;
}

interface Term {
  id: string;
  legacy: boolean;
  capacity: number;
  count: number;
  expiresAt?: number;
  pending: boolean;
}

interface Order {
  trade: string;
  units: number;
}

interface Waiting {
  paid: boolean;
  count: number;
  ids: string[];
  url: string;
}

interface ServiceLedger {
  hosts: Term[];
  waiting?: Waiting;
  orders: Order[];
  known: boolean;
  available: number;
  closed?: boolean;
}

interface LedgerReply {
  host: string;
  device: string;
  canManageServices: boolean;
  account: string;
  billing: ServiceLedger;
  hosts: DeviceName[];
}

export interface ServiceHost {
  id: string;
  name: string;
  capacity: number;
  status: string;
}

export interface ServiceView {
  hosts: ServiceHost[];
  available: number;
  known: boolean;
  closed: boolean;
  waiting: string;
  unpaid: boolean;
  orders: string[];
}

export interface RelayQuote {
  command: ServiceCommand;
  message: string;
}

export interface SavedRelay {
  origin: string;
  pin: string;
  file: string;
}

export function relayDate(at?: number): string {
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at < 8640000000000000 ?
    new Date(at).toLocaleDateString() : '待确认';
}

export function relayPhase(phase?: string): string {
  switch (phase) {
    case 'online': return '在线';
    case 'offline': return '离线';
    case 'disabled': return '已停用';
    case 'connecting': return '正在连接';
    case 'reconnecting': return '正在重连';
    case 'pending': return '等待电脑确认';
    case 'binding': return '正在绑定';
    case 'bound': return '已绑定';
    case 'rejected': return '电脑已拒绝';
    case 'expired': return '已过期';
    case 'failed': return '未能激活';
    case 'quota-exceeded': return '额度已用完';
    case 'quota-unavailable': return '暂时无法读取额度';
    default: return '等待主机更新';
  }
}

export function parseRelayActivation(raw: string, now: number): RelayActivation {
  const file = JSON.parse(raw) as RelayActivation;
  if (raw.length > 4096 || !file || Object.keys(file).length !== 4 || file.version !== 1 ||
    file.type !== 'dsh-remote-relay-activation' || !Number.isSafeInteger(file.expiresAt) ||
    file.expiresAt <= now || typeof file.code !== 'string' || !/^dsra_[a-f0-9]{16}\.[\w-]{43}$/.test(file.code)) {
    throw new Error('INVALID_ACTIVATION');
  }
  return file;
}

export function relayOrigin(value?: string): string {
  return typeof value === 'string' && /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) ? value : '';
}

export function checkoutLink(value: string, count: number): string {
  if (!Number.isInteger(count) || count < 1 || count > 3 || typeof value !== 'string' ||
    !/^https:\/\/ifdian\.net\/order\/create\?plan_id=[a-f0-9]{32}&product_type=0&remark=DSH-[a-f0-9]{32}-[a-f0-9]{16}&month=[123]$/.test(value) ||
    !value.endsWith('&month=' + count)) return '';
  return value;
}

export function relayLocal(gateway: Gateway, status?: RelayStatus): boolean {
  return !gateway.connection.relayPairing && privateAddress(gateway.connection.address) &&
    status?.canPairLocally === true && status.busy !== true;
}

export function relayPin(status?: RelayStatus): string {
  const pin = status?.e2ee?.fingerprint;
  if (!status?.enabled || !status.configured || !status.e2ee?.enabled || !status.e2ee.configured ||
    !relayOrigin(status.publicUrl) || typeof pin !== 'string' || !/^[a-f0-9]{64}$/.test(pin)) return '';
  return pin;
}

export async function issueRelay(gateway: Gateway, selected: RelayStatus,
  valid: () => boolean = () => true): Promise<SavedRelay> {
  const origin = relayOrigin(selected.publicUrl);
  const pin = relayPin(selected);
  if (!valid() || !pin || !relayLocal(gateway, selected)) throw new Error('LOCAL_REQUIRED');
  const fresh = await gateway.relayStatus();
  if (!valid() || !relayLocal(gateway, fresh) || fresh.publicUrl !== origin || relayPin(fresh) !== pin) throw new Error('HOST_CHANGED');
  const result = await gateway.provisionRelay({ fingerprint: pin, label: 'HarmonyOS' });
  const file = JSON.stringify(result.pairing);
  const pair = await readRelayPairing(file);
  if (pair.origin !== origin || pair.fingerprint !== pin || pair.tunnel) throw new Error('INVALID_PAIR');
  return { origin: origin, pin: pin, file: file };
}

// Discard all account blobs, authorization tokens and unrecognised payment URLs before rendering.
export function serviceView(reply: LedgerReply, device: string): ServiceView {
  const ledger = reply.billing;
  if (reply.device !== device || !device || reply.canManageServices !== true || !Array.isArray(reply.hosts) ||
    !Number.isSafeInteger(ledger?.available) || ledger.available < 0 || !Array.isArray(ledger.hosts) ||
    !Array.isArray(ledger.orders) || reply.hosts.length > 256) throw new Error('NO_SERVICE_RIGHTS');
  const hosts: ServiceHost[] = [];
  for (const h of reply.hosts) {
    if (!computerId(h?.id) || hosts.some(item => item.id === h.id)) throw new Error('INVALID_HOST');
    const term = ledger.hosts.find(row => row.id === h.id);
    if (!term || !Number.isSafeInteger(term.capacity) || term.capacity < 0 || term.capacity > 3) throw new Error('INVALID_LEDGER');
    const offline = h.id !== reply.host && h.cloud === false;
    const label = term.legacy ? '原资格，请从原入口续期' : term.pending ? '等待电脑上线激活' :
      !ledger.known ? '待核单' : term.expiresAt ? relayDate(term.expiresAt) + ' 到期' : '未开通';
    hosts.push({ id: h.id, name: (computerName(h.name) || '电脑') + ' · ' + h.id.slice(-6),
      capacity: offline || term.legacy ? 0 : term.capacity,
      status: label + (offline ? ' · 仅本地同步' : ' · 可加 ' + term.capacity + ' 期') });
  }
  const pending = ledger.waiting;
  const wait = pending ? (pending.paid || !pending.count ? '等待分配' : '待核单') + ' · ' +
    hosts.filter(h => pending.ids.includes(h.id)).map(h => h.name).join('、') : '';
  const orders = ledger.orders.filter(o => typeof o.trade === 'string' && /^[\w-]{1,80}$/.test(o.trade) &&
    Number.isInteger(o.units)).map(o => '尾号 ' + o.trade.slice(-6) + ' · ' + o.units + ' 期');
  return { hosts: hosts, available: ledger.available, known: ledger.known === true, closed: ledger.closed === true,
    waiting: wait, unpaid: !!pending && !pending.paid && pending.count > 0, orders: orders };
}

export function relayQuote(view: ServiceView, choices: RelayTarget[]): RelayQuote {
  if (!view.known || view.closed || view.waiting || !choices.length || choices.length > 48) throw new Error('NOT_READY');
  const targets: RelayTarget[] = [];
  const names: string[] = [];
  let sum = 0;
  for (const item of choices) {
    const host = view.hosts.find(row => row.id === item.id);
    if (!host || !Number.isInteger(item.count) || item.count <= 0 || item.count > host.capacity ||
      targets.some(t => t.id === item.id)) throw new Error('INVALID_TARGET');
    targets.push({ id: item.id, count: item.count });
    names.push(host.name + ' 增加 ' + (item.count * 31) + ' 天');
    sum += item.count;
  }
  const need = Math.max(0, sum - view.available);
  if (need > 3) throw new Error('OVER_LIMIT');
  const cost = need ? '需补买 ' + need + ' 期，共 ¥' + (8.88 * need).toFixed(2) + '。确认后生成支付链接。' :
    '确认后使用已购期数。';
  return { command: { action: 'buy', need: need, targets: targets },
    message: names.join('，') + '。' + cost + '核单后自动绑定或续期，不能移机。官方中转将保存加密设备副本。' };
}

export class RelayAccount {
  private checkout: string = '';
  private account: string = '';
  get paymentUrl(): string { return this.checkout; }

  async update(gateway: Gateway, command: ServiceCommand,
    valid: () => boolean = () => true): Promise<ServiceView> {
    this.checkout = '';
    const host = gateway.connection.computerId;
    const device = personalDevice(gateway.connection.token);
    if (!valid() || !host || !device) throw new Error('NO_SERVICE_RIGHTS');
    const challenge = await gateway.deviceRequest({ action: 'challenge' });
    if (!valid()) throw new Error('CANCELLED');
    const reply = await signedRequest<LedgerReply>(challenge, host, '', '', command,
      (data: DeviceEnvelope) => {
        if (!valid()) throw new Error('CANCELLED');
        return gateway.deviceRequest(data);
      });
    if (!valid()) throw new Error('CANCELLED');
    if (!reply.account || (this.account && this.account !== reply.account)) throw new Error('ACCOUNT_CHANGED');
    const view = serviceView(reply, device);
    this.account = reply.account;
    const waiting = reply.billing.waiting;
    if (waiting && view.unpaid) this.checkout = checkoutLink(waiting.url, waiting.count);
    return view;
  }
}
