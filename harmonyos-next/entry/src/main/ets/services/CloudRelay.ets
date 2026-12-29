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
  period?: string;
  unlimited?: boolean;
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
  id?: string;
  service?: string;
  seat?: string;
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
  active?: boolean;
  linkable?: string;
}

interface RelaySeat {
  id: string;
  host: string;
  pending: boolean;
}

interface RelayService {
  id: string;
  active: boolean;
  expiresAt: number;
  plan: string;
  pending: boolean;
  usedBytes?: number;
  seats: RelaySeat[];
}

interface RelayApplication {
  host: string;
  service?: string;
  status: string;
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
  services?: RelayService[];
  treeReady?: boolean;
  manual?: boolean;
  applications?: RelayApplication[];
  error?: string;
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
  devices?: DeviceRole[];
}

interface DeviceRole {
  id: string;
  role: string;
}

export interface ServiceGroup {
  id: string;
  number: number;
  free: number;
  total: number;
  active: boolean;
  expiry: string;
  usage: string;
  renewal: string;
}

export interface SeatAction {
  command: ServiceCommand;
  number: number;
  expiry: string;
}

export interface ServiceHost {
  id: string;
  name: string;
  capacity: number;
  status: string;
  current?: boolean;
  number?: number;
  actions?: SeatAction[];
}

export interface ServiceView {
  groups?: ServiceGroup[];
  hint?: string;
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

export function relayBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return '—';
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  if (bytes >= 1e3) return (bytes / 1e3).toFixed(1) + ' KB';
  return bytes + ' B';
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

function serviceId(value: string): boolean {
  return typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
}

function assignment(group: ServiceGroup, command: ServiceCommand): SeatAction {
  return { command: command, number: group.number, expiry: group.expiry };
}

function sharedView(reply: LedgerReply, hosts: ServiceHost[]): ServiceView {
  const ledger = reply.billing;
  if (!Array.isArray(ledger.services) || ledger.services.length > 256 ||
    (ledger.applications !== undefined && !Array.isArray(ledger.applications))) throw new Error('INVALID_LEDGER');
  const applications = ledger.applications ?? [];
  const controllers = reply.devices?.filter(d => d.id === reply.device) ?? [];
  const manager = controllers.length === 1 && controllers[0].role === 'manager';
  const ready = ledger.treeReady === true && !ledger.error;
  const groups: ServiceGroup[] = [];
  const seats = new Set<string>();
  const active = new Set<string>();
  const occupied = new Set<string>();
  for (const service of ledger.services) {
    if (!serviceId(service?.id) || groups.some(group => group.id === service.id) ||
      !Array.isArray(service.seats) || service.seats.length > 3 || typeof service.active !== 'boolean') {
      throw new Error('INVALID_LEDGER');
    }
    const renewal = applications.find(a => a.service === service.id);
    const group: ServiceGroup = { id: service.id, number: groups.length + 1,
      total: service.seats.length, active: service.active,
      free: service.active && !(ledger.closed && service.plan === 'afdian-31') ? 3 - service.seats.length : 0,
      expiry: service.pending ? '' : relayDate(service.expiresAt), usage: relayBytes(service.usedBytes),
      renewal: renewal ? (renewal.status === 'submitted' ? '续费审核中' : '续费待提交') : '' };
    groups.push(group);
    for (const seat of service.seats) {
      if (!serviceId(seat?.id) || seats.has(seat.id) || (seat.host !== '' && !computerId(seat.host))) {
        throw new Error('INVALID_LEDGER');
      }
      seats.add(seat.id);
      const host = hosts.find(h => h.id === seat.host);
      if (seat.host && !host) throw new Error('INVALID_LEDGER');
      if (host && service.active) {
        if (active.has(host.id)) throw new Error('INVALID_LEDGER');
        active.add(host.id);
      }
      // A PC may have a historical seat as well as a live one. Keep each
      // release bound to its own service and seat, even after the PC leaves.
      const target: ServiceHost = host && !occupied.has(host.id) ? host :
        { id: 'seat_' + seat.id, name: host?.name ?? '', current: host?.current, capacity: 0, status: '' };
      if (target !== host) hosts.push(target);
      if (host) occupied.add(host.id);
      target.number = group.number;
      target.status = !group.active ? '已到期，保留绑定' : seat.pending ? '待电脑刷新激活' : '已分配';
      target.actions = manager && ready ? [assignment(group, { action: 'removeRelayHost',
        service: group.id, seat: seat.id })] : [];
    }
  }
  const free = groups.filter(g => g.free > 0);
  for (const host of hosts) {
    host.capacity = 0;
    if (host.number) continue;
    const term = ledger.hosts.find(h => h.id === host.id);
    if (!term) throw new Error('INVALID_LEDGER');
    const application = applications.find(a => !a.service && a.host === host.id);
    host.actions = [];
    if (application) host.status = application.status === 'submitted' ? '申请审核中' : '申请待提交';
    else if (!ready) host.status = '待刷新权益';
    else if (term.linkable && host.current && serviceId(term.linkable)) {
      host.status = '已有资格，待绑定设备树';
      if (manager) host.actions.push({ command: { action: 'linkRelay', id: host.id, service: term.linkable },
        number: 0, expiry: relayDate(term.expiresAt) });
    } else if (term.legacy || term.linkable) host.status = '已有独立资格';
    else if (term.active) host.status = '已绑定，待同步';
    else if (!free.length) host.status = groups.some(g => g.active) ? '暂无空位' : '暂无可用资格';
    else {
      host.status = '可使用已有名额';
      if (manager) host.actions = free.map(group => assignment(group,
        { action: 'addRelayHost', id: host.id, service: group.id }));
    }
  }
  const hint = !ready ? '权益未同步，请刷新后再操作。' : !manager ? '请用管理设备调整中转名额。' :
    ledger.closed ? '已暂停新办理，原有服务继续有效。' :
      !groups.length ? '先在已有中转的电脑上核对资格，避免重复办理。' : '同一资格最多分配给三台电脑，共用到期日。';
  return { groups: groups, hosts: hosts, hint: hint, available: 0, known: ready, closed: ledger.closed === true,
    waiting: '', unpaid: false, orders: [] };
}

// Discard all account blobs, authorization tokens and unrecognised payment URLs before rendering.
export function serviceView(reply: LedgerReply, device: string, names?: Map<string, string>): ServiceView {
  const ledger = reply.billing;
  if (reply.device !== device || !device || reply.canManageServices !== true || !Array.isArray(reply.hosts) ||
    !Number.isSafeInteger(ledger?.available) || ledger.available < 0 || !Array.isArray(ledger.hosts) ||
    !Array.isArray(ledger.orders) || reply.hosts.length > 256) throw new Error('NO_SERVICE_RIGHTS');
  const hosts: ServiceHost[] = [];
  const shared = ledger.services !== undefined || ledger.treeReady !== undefined || ledger.manual === true;
  for (const h of reply.hosts) {
    if (!computerId(h?.id) || hosts.some(item => item.id === h.id)) throw new Error('INVALID_HOST');
    const term = ledger.hosts.find(row => row.id === h.id);
    if (!term || !Number.isSafeInteger(term.capacity) || term.capacity < 0 || term.capacity > 3) throw new Error('INVALID_LEDGER');
    const name = (computerName(names?.get(h.id)) || computerName(h.name) || '电脑') + ' · ' + h.id.slice(-6);
    if (shared) {
      hosts.push({ id: h.id, name: name, current: h.id === reply.host, capacity: 0, status: '' });
      continue;
    }
    const offline = h.id !== reply.host && h.cloud === false;
    const label = term.legacy ? '原资格，请从原入口续期' : term.pending ? '等待电脑上线激活' :
      !ledger.known ? '待核单' : term.expiresAt ? relayDate(term.expiresAt) + ' 到期' : '未开通';
    hosts.push({ id: h.id, name: name,
      capacity: offline || term.legacy ? 0 : term.capacity,
      status: label + (offline ? ' · 仅本地同步' : ' · 可加 ' + term.capacity + ' 期') });
  }
  if (!hosts.some(h => h.id === reply.host)) throw new Error('INVALID_HOST');
  if (shared) return sharedView(reply, hosts);
  const pending = ledger.waiting;
  const wait = pending ? (pending.paid || !pending.count ? '等待分配' : '待核单') + ' · ' +
    hosts.filter(h => pending.ids.includes(h.id)).map(h => h.name).join('、') : '';
  const orders = ledger.orders.filter(o => typeof o.trade === 'string' && /^[\w-]{1,80}$/.test(o.trade) &&
    Number.isInteger(o.units)).map(o => '尾号 ' + o.trade.slice(-6) + ' · ' + o.units + ' 期');
  return { hosts: hosts, available: ledger.available, known: ledger.known === true, closed: ledger.closed === true,
    waiting: wait, unpaid: !!pending && !pending.paid && pending.count > 0, orders: orders };
}

export function relayQuote(view: ServiceView, choices: RelayTarget[]): RelayQuote {
  if (view.groups || !view.known || view.closed || view.waiting || !choices.length || choices.length > 48) throw new Error('NOT_READY');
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
  private current?: ServiceView;
  private host: string = '';
  private device: string = '';
  get paymentUrl(): string { return this.checkout; }

  private review(view: ServiceView | undefined, command: ServiceCommand): string {
    if (!view?.groups) throw new Error('STALE_SERVICE');
    for (const host of view.hosts) {
      for (const option of host.actions ?? []) {
        const allowed = option.command;
        if (command.action === allowed.action && command.service === allowed.service &&
          command.id === allowed.id && command.seat === allowed.seat) {
          return JSON.stringify([host.id, host.name, host.status, option.number, option.expiry]);
        }
      }
    }
    throw new Error('STALE_SERVICE');
  }

  private async request(gateway: Gateway, command: ServiceCommand, valid: () => boolean): Promise<LedgerReply> {
    const host = gateway.connection.computerId;
    const device = personalDevice(gateway.connection.token);
    if (!valid() || !host || !device || (this.host && host !== this.host) || (this.device && device !== this.device)) {
      throw new Error('NO_SERVICE_RIGHTS');
    }
    const challenge = await gateway.deviceRequest({ action: 'challenge' });
    if (!valid()) throw new Error('CANCELLED');
    const reply = await signedRequest<LedgerReply>(challenge, host, '', '', command,
      (data: DeviceEnvelope) => {
        if (!valid()) throw new Error('CANCELLED');
        return gateway.deviceRequest(data);
      });
    if (!valid()) throw new Error('CANCELLED');
    if (host !== reply.host || reply.device !== device || !reply.account || (this.account && this.account !== reply.account)) {
      throw new Error('ACCOUNT_CHANGED');
    }
    return reply;
  }

  async update(gateway: Gateway, command: ServiceCommand,
    valid: () => boolean = () => true, names?: Map<string, string>): Promise<ServiceView> {
    this.checkout = '';
    const previous = this.current;
    this.current = undefined;
    const device = personalDevice(gateway.connection.token);
    if (command.action === 'linkRelay' || command.action === 'addRelayHost' || command.action === 'removeRelayHost') {
      // Recheck the signed account and exact selection before a single write.
      // Never substitute a free slot or replay a command after a lost reply.
      const expected = this.review(previous, command);
      const check = await this.request(gateway, { action: 'sync' }, valid);
      const fresh = serviceView(check, device, names);
      if (this.review(fresh, command) !== expected) throw new Error('STALE_SERVICE');
    } else if (command.action !== 'refresh' && (!previous || previous.groups ||
      !['buy', 'cancel', 'check'].includes(command.action))) throw new Error('STALE_SERVICE');
    const reply = await this.request(gateway, command, valid);
    const view = serviceView(reply, device, names);
    this.host = reply.host;
    this.device = reply.device;
    this.account = reply.account;
    this.current = view;
    const waiting = reply.billing.waiting;
    if (waiting && view.unpaid) this.checkout = checkoutLink(waiting.url, waiting.count);
    return view;
  }
}
