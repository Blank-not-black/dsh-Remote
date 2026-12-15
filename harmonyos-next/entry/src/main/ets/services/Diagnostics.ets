/*
 * HarmonyOS 诊断材料（脱敏）：有界记录 + 报告构造 + 可复制的文本/JSON。
 *
 * 约束：
 * - 不 import 任何 `@kit.*`（也不 import 其它服务），这样纯逻辑可以在 Node 测试里
 *   用 `stripTypeScriptTypes` 直接执行；时间通过构造参数注入。
 * - 从不保存或输出主机地址、访问令牌、Cookie、请求参数、对话正文、表单答案、
 *   完整文件路径或原始错误文案。记录只有白名单字段：阶段、白名单方法名、
 *   是否成功、耗时、错误类别、通道与事件模式。
 * - 报告里的每条记录在输出前会重新按白名单重建，外部塞进来的额外字段一律丢弃。
 * - 普通记录与关键错误使用独立配额：关键错误（phase=failed）最多 20 条，
 *   普通记录最多 120 条，普通记录无法挤掉关键错误。
 */

export type DiagnosticCategory = 'timeout' | 'authentication' | 'network' | 'protocol' | 'permission' | 'unknown';
export type DiagnosticPhase = 'start' | 'complete' | 'failed';
export type DiagnosticChannel = 'mux' | 'host';
export type DiagnosticMode = 'connecting' | 'socket' | 'stream' | 'poll' | 'retrying' | 'idle';
export type DiagnosticKey = 'lan.wifi' | 'lan.bind' | 'lan.broadcast' | 'lan.reply' |
  'pair.scan' | 'pair.parse' | 'pair.hello' | 'pair.finish' | 'pair.verify' | 'pair.relay' |
  'connect.health' | 'connect.sessions' | 'http.direct' | 'http.relay' | 'http.other' |
  'upload.stage' | 'upload.probe' | 'upload.chunk' | 'upload.finish' | 'upload.chat' |
  'download.snapshot' | 'download.range' | 'download.stream' | 'download.verify' | 'download.save' |
  'gateway.health' | 'gateway.credential' | 'events.mode' |
  'cache.scan' | 'notifications.permission' | 'notifications.push';
export type GatewayCredential = 'accepted' | 'host-read-only' | 'restricted' | 'rejected' | 'unknown';
export type PushReadinessReport = 'ready' | 'unsupported' | 'identity' | 'activation' | 'network' | 'region' |
  'unavailable' | 'timeout' | 'unchecked';

export const DIAGNOSTIC_SCHEMA_VERSION: number = 1;
export const DIAGNOSTIC_MAX_RECORDS: number = 120;
export const DIAGNOSTIC_MAX_CRITICAL: number = 20;
export const DIAGNOSTIC_MAX_BYTES: number = 48000;
export const DIAGNOSTIC_RETENTION_MS: number = 24 * 60 * 60 * 1000;

/** 报告字段的键名保持稳定，便于对照与后续版本迁移。 */
export const DIAGNOSTIC_COLLECTED: string[] = [
  'client.version', 'client.buildFingerprint', 'host.configured', 'gateway.health', 'gateway.credential',
  'events.mode', 'cache.usage', 'notifications.permission', 'notifications.pushReadiness', 'operation.records'
];

/** 本版本明确未采集的项，写进报告，避免把缺失当成正常。 */
export const DIAGNOSTIC_UNCOVERED: string[] = [
  'rpc.timeline', 'error.text', 'host.address', 'connection.token', 'conversation.content', 'file.path',
  'push.token', 'ai.session'
];

export interface DiagnosticRecord {
  at: number;
  key: DiagnosticKey;
  phase: DiagnosticPhase;
  method?: string;
  ok?: boolean;
  durationMs?: number;
  category?: DiagnosticCategory;
  channel?: DiagnosticChannel;
  mode?: DiagnosticMode;
  code?: number;
  endpoint?: EndpointKind;
}

/** 记录入口：字段都可能被调用方或测试塞入任意值，落库前按白名单重建。 */
export interface DiagnosticEntry {
  key?: string;
  phase?: string;
  method?: string;
  ok?: boolean;
  durationMs?: number;
  category?: string;
  channel?: string;
  mode?: string;
  code?: number;
  endpoint?: EndpointKind;
}

/** 只用于分类错误的结构，分类后不保留任何原文。 */
export interface DiagnosticErrorLike {
  name?: string;
  message?: string;
  code?: string | number;
  status?: number;
  rejected?: boolean;
}

export interface DiagnosticsOptions {
  now?: () => number;
  maxRecords?: number;
  maxCritical?: number;
  retentionMs?: number;
}

export interface DiagnosticsHost {
  configured: boolean;
}

export interface DiagnosticsHostInput {
  configured?: boolean;
}

export interface DiagnosticsGateway {
  ok?: boolean;
  version?: string;
  upstreamReachable?: boolean;
  credential: GatewayCredential;
}

export interface DiagnosticsGatewayInput {
  ok?: boolean;
  version?: string;
  upstreamReachable?: boolean;
  credential?: string;
}

export interface DiagnosticsEvents {
  mux: DiagnosticMode;
  host: DiagnosticMode;
}

export interface DiagnosticsEventsInput {
  mux?: string;
  host?: string;
}

export interface DiagnosticsCache {
  bytes: number;
  entries: number;
  available: boolean;
}

export interface DiagnosticsCacheInput {
  bytes?: number;
  entries?: number;
  available?: boolean;
}

export interface DiagnosticsNotifications {
  allowed?: boolean;
  pushReadiness: PushReadinessReport;
}

export interface DiagnosticsNotificationsInput {
  allowed?: boolean;
  pushReadiness?: string;
}

export interface DiagnosticsLimits {
  maxRecords: number;
  maxCritical: number;
  maxBytes: number;
  retentionMs: number;
  dropped: number;
}

export interface DiagnosticsCoverage {
  collected: string[];
  missing: string[];
}

export interface DiagnosticsReport {
  schemaVersion: number;
  capturedAt: number;
  clientVersion: string;
  buildFingerprint: string;
  host: DiagnosticsHost;
  gateway: DiagnosticsGateway;
  events: DiagnosticsEvents;
  cache: DiagnosticsCache;
  notifications: DiagnosticsNotifications;
  records: DiagnosticRecord[];
  limits: DiagnosticsLimits;
  coverage: DiagnosticsCoverage;
}

export interface DiagnosticsInput {
  now?: number;
  clientVersion?: string;
  clientVersionCode?: number;
  buildFingerprint?: string;
  host?: DiagnosticsHostInput;
  gateway?: DiagnosticsGatewayInput;
  events?: DiagnosticsEventsInput;
  cache?: DiagnosticsCacheInput;
  notifications?: DiagnosticsNotificationsInput;
  records?: DiagnosticRecord[];
  /** 记录器已经淘汰的条数，直接计入 limits.dropped。 */
  dropped?: number;
}

export interface DiagnosticsResult {
  data: DiagnosticsReport;
  text: string;
  json: string;
}

// 与 Web 端 methods 白名单同源的最小集合：只记录方法名，不记录参数。
const METHODS: string[] = ['session.prompt', 'session.list', 'session.history', 'session.create', 'session.cancel',
  'session.rename', 'workspace.list', 'workspace.create', 'agentPresets.list', 'gateway.health', 'gateway.credential',
  'cache.scan', 'notifications.permission', 'notifications.push'];

function listed(values: string[], value: string): boolean {
  for (const item of values) {
    if (item === value) return true;
  }
  return false;
}

function asKey(value: string): DiagnosticKey | undefined {
  switch (value) {
    case 'lan.wifi': return 'lan.wifi';
    case 'lan.bind': return 'lan.bind';
    case 'lan.broadcast': return 'lan.broadcast';
    case 'lan.reply': return 'lan.reply';
    case 'pair.scan': return 'pair.scan';
    case 'pair.parse': return 'pair.parse';
    case 'pair.hello': return 'pair.hello';
    case 'pair.finish': return 'pair.finish';
    case 'pair.verify': return 'pair.verify';
    case 'pair.relay': return 'pair.relay';
    case 'connect.health': return 'connect.health';
    case 'connect.sessions': return 'connect.sessions';
    case 'http.direct': return 'http.direct';
    case 'http.other': return 'http.other';
    case 'http.relay': return 'http.relay';
    case 'upload.stage': return 'upload.stage';
    case 'upload.probe': return 'upload.probe';
    case 'upload.chunk': return 'upload.chunk';
    case 'upload.finish': return 'upload.finish';
    case 'upload.chat': return 'upload.chat';
    case 'download.snapshot': return 'download.snapshot';
    case 'download.range': return 'download.range';
    case 'download.stream': return 'download.stream';
    case 'download.verify': return 'download.verify';
    case 'download.save': return 'download.save';
    case 'gateway.health': return 'gateway.health';
    case 'gateway.credential': return 'gateway.credential';
    case 'events.mode': return 'events.mode';
    case 'cache.scan': return 'cache.scan';
    case 'notifications.permission': return 'notifications.permission';
    case 'notifications.push': return 'notifications.push';
    default: return undefined;
  }
}

function asPhase(value: string): DiagnosticPhase | undefined {
  if (value === 'start') return 'start';
  if (value === 'complete') return 'complete';
  if (value === 'failed') return 'failed';
  return undefined;
}

function asChannel(value: string): DiagnosticChannel | undefined {
  if (value === 'mux') return 'mux';
  if (value === 'host') return 'host';
  return undefined;
}

function asMode(value: string): DiagnosticMode | undefined {
  switch (value) {
    case 'connecting': return 'connecting';
    case 'socket': return 'socket';
    case 'stream': return 'stream';
    case 'poll': return 'poll';
    case 'retrying': return 'retrying';
    case 'idle': return 'idle';
    default: return undefined;
  }
}

function asCategory(value: string): DiagnosticCategory | undefined {
  switch (value) {
    case 'timeout': return 'timeout';
    case 'authentication': return 'authentication';
    case 'network': return 'network';
    case 'protocol': return 'protocol';
    case 'permission': return 'permission';
    case 'unknown': return 'unknown';
    default: return undefined;
  }
}

function asCredential(value?: string): GatewayCredential {
  if (value === 'accepted') return 'accepted';
  if (value === 'host-read-only') return 'host-read-only';
  if (value === 'restricted') return 'restricted';
  if (value === 'rejected') return 'rejected';
  return 'unknown';
}

function asPushReadiness(value?: string): PushReadinessReport | undefined {
  switch (value) {
    case 'ready': return 'ready';
    case 'unsupported': return 'unsupported';
    case 'identity': return 'identity';
    case 'activation': return 'activation';
    case 'network': return 'network';
    case 'region': return 'region';
    case 'unavailable': return 'unavailable';
    case 'timeout': return 'timeout';
    case 'unchecked': return 'unchecked';
    default: return undefined;
  }
}

function safeMethod(value?: string): string | undefined {
  return typeof value === 'string' && listed(METHODS, value) ? value : undefined;
}

function safeDuration(value?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(Math.round(value), 3600000);
}

// HTTP statuses, documented system networking and scanner errors only.
function safeCode(value?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value >= 100 && value <= 599) return value;
  if ([1000500001, 1000500002, 2100001, 2100002, 2100003, 2300002, 2301009,
    2301206, 2301207, 2301208, 2301209, 2301210, 2301211, 2301212, 2301213, 2303188, 2303198,
    2300001, 2300003, 2300005, 2300006, 2300007, 2300018, 2300023, 2300028,
    2300035, 2300047, 2300052, 2300055, 2300056, 2300060, 2300077, 2300999].includes(value)) return value;
  return undefined;
}

function safeVersion(value?: string): string {
  if (typeof value !== 'string' ||
    !/^\d{1,8}\.\d{1,8}\.\d{1,8}(?:[-+][A-Za-z0-9.-]{1,48})?$/.test(value)) return 'unknown';
  return value;
}

// Only the local bundle may use the store convention 0.6.27.1 (6270).
function localVersion(value?: string, build?: number): string {
  if (typeof value !== 'string') return 'unknown';
  const store = /^0\.(\d{1,2})\.(\d{1,2})\.([1-9])$/.exec(value);
  if (store && build === Number(store[1]) * 1000 + Number(store[2]) * 10 + Number(store[3]) - 1) return value;
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-rc\.\d{1,3})?$/.test(value) ? value : 'unknown';
}

export type EndpointKind = 'link-local' | 'private' | 'relay' | 'other';

export function endpointKind(origin: string, relay: boolean): EndpointKind {
  // Classification only. Never use this to decide whether to send credentials.
  if (relay || /^https:\/\/(?:[a-z0-9-]+\.)?relay-pilot\.blankalwaysgoeson\.site(?=[:/]|$)/i.test(origin)) return 'relay';
  const match = /^https?:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?=[:/]|$)/i.exec(origin);
  if (!match || match.slice(1).some(part => Number(part) > 255)) return 'other';
  const first = Number(match[1]);
  const second = Number(match[2]);
  if (first === 169 && second === 254) return 'link-local';
  if (first === 10 || (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31)) return 'private';
  return 'other';
}

function safeFingerprint(value?: string): string {
  return typeof value === 'string' && /^[a-f0-9]{8,64}$/.test(value) ? value : 'unknown';
}

function safeBytes(value?: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return 0;
  return Math.min(value, Number.MAX_SAFE_INTEGER);
}

function safeCount(value?: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return 0;
  return Math.min(value, Number.MAX_SAFE_INTEGER);
}

export function categorizeError(error?: DiagnosticErrorLike): DiagnosticCategory {
  if (!error) return 'unknown';
  const status = typeof error.status === 'number' && Number.isSafeInteger(error.status) ? error.status : 0;
  if (status === 403 && error.rejected !== true) return 'permission';
  if (error.code === 201) return 'permission';
  if (status === 401 || status === 403 || status === 426 || error.rejected === true) return 'authentication';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 502 || status === 503) return 'network';
  if (error.code === 2300028) return 'timeout';
  if (typeof error.code === 'number' && error.code >= 2100000 && error.code < 2400000 &&
    safeCode(error.code) !== undefined) return 'network';
  const name = typeof error.name === 'string' ? error.name : '';
  const code = typeof error.code === 'string' ? error.code : '';
  const message = typeof error.message === 'string' ? error.message : '';
  const text = name + ' ' + code + ' ' + message;
  if (/timeout|abort|deadline|超时/i.test(text)) return 'timeout';
  if (/auth|token|credential|ticket|forbidden|unauthor/i.test(text)) return 'authentication';
  if (/network|fetch|socket|connect|offline|unreachable|econn/i.test(text)) return 'network';
  if (/syntax|json|invalid|protocol|schema|format|malformed|格式|无效/i.test(text)) return 'protocol';
  if (status >= 400 && status < 600) return 'protocol';
  return 'unknown';
}

/**
 * 非加密的构建指纹：只用于把报告对应到同一构建，不用于安全用途。
 * 输入相同则输出稳定。
 */
export function buildFingerprint(parts: string[]): string {
  let hash = 5381;
  const list: string[] = Array.isArray(parts) ? parts : [];
  for (const part of list) {
    if (typeof part !== 'string') continue;
    const text = part.slice(0, 200);
    for (let index = 0; index < text.length; index++) {
      hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
    }
    hash = ((hash * 33) ^ 31) >>> 0;
  }
  return ('00000000' + hash.toString(16)).slice(-8);
}

function recordFromEntry(entry: DiagnosticEntry, at: number): DiagnosticRecord | undefined {
  if (!entry) return undefined;
  const key = asKey(typeof entry.key === 'string' ? entry.key : '');
  if (!key) return undefined;
  const phase = entry.phase === undefined ? 'complete' : asPhase(typeof entry.phase === 'string' ? entry.phase : '');
  if (phase === undefined) return undefined;
  const record: DiagnosticRecord = { at: at, key: key, phase: phase };
  if (entry.endpoint === 'link-local' || entry.endpoint === 'private' ||
    entry.endpoint === 'relay' || entry.endpoint === 'other') record.endpoint = entry.endpoint;
  const code = safeCode(entry.code);
  if (code !== undefined) record.code = code;
  const method = safeMethod(entry.method);
  if (method !== undefined) record.method = method;
  if (typeof entry.ok === 'boolean') record.ok = entry.ok;
  const duration = safeDuration(entry.durationMs);
  if (duration !== undefined) record.durationMs = duration;
  const category = asCategory(typeof entry.category === 'string' ? entry.category : '');
  if (category !== undefined) record.category = category;
  const channel = asChannel(typeof entry.channel === 'string' ? entry.channel : '');
  if (channel !== undefined) record.channel = channel;
  const mode = asMode(typeof entry.mode === 'string' ? entry.mode : '');
  if (mode !== undefined) record.mode = mode;
  return record;
}

function sanitizedReportRecord(raw: DiagnosticRecord): DiagnosticRecord | undefined {
  if (!raw) return undefined;
  if (typeof raw.at !== 'number' || !Number.isFinite(raw.at) || raw.at <= 0) return undefined;
  // 逐字段复制到记录入口，外部对象上的额外字段不会进入报告。
  const entry: DiagnosticEntry = { key: raw.key, phase: raw.phase };
  if (raw.endpoint !== undefined) entry.endpoint = raw.endpoint;
  if (raw.code !== undefined) entry.code = raw.code;
  if (raw.method !== undefined) entry.method = raw.method;
  if (raw.ok !== undefined) entry.ok = raw.ok;
  if (raw.durationMs !== undefined) entry.durationMs = raw.durationMs;
  if (raw.category !== undefined) entry.category = raw.category;
  if (raw.channel !== undefined) entry.channel = raw.channel;
  if (raw.mode !== undefined) entry.mode = raw.mode;
  return recordFromEntry(entry, Math.floor(raw.at));
}

function isCritical(record: DiagnosticRecord): boolean {
  return record.phase === 'failed';
}

function sortByTime(records: DiagnosticRecord[]): DiagnosticRecord[] {
  records.sort((left: DiagnosticRecord, right: DiagnosticRecord) => left.at - right.at);
  return records;
}

/**
 * 进程内有界记录器。普通记录最多 120 条，关键错误（phase=failed）最多 20 条；
 * 两类配额互相独立，普通记录无法挤掉关键错误。超过 24 小时或超出配额的记录
 * 计入 dropped。
 */
export class DiagnosticsLog {
  private readonly clock: () => number;
  private readonly maxRecords: number;
  private readonly maxCritical: number;
  private readonly retentionMs: number;
  private normal: DiagnosticRecord[] = [];
  private critical: DiagnosticRecord[] = [];
  private droppedCount: number = 0;
  private changed?: (critical: boolean) => void;

  restore(rows: DiagnosticRecord[], changed: (critical: boolean) => void): void {
    const prepared = prepareRecords(rows.concat(this.rows()), this.clock());
    this.normal = prepared.records.filter(row => !isCritical(row));
    this.critical = prepared.records.filter(row => isCritical(row));
    this.droppedCount += prepared.dropped;
    this.changed = changed;
  }

  constructor(options?: DiagnosticsOptions) {
    const settings: DiagnosticsOptions = options ?? {};
    const clock = settings.now;
    this.clock = clock !== undefined ? clock : (): number => Date.now();
    this.maxRecords = typeof settings.maxRecords === 'number' && Number.isSafeInteger(settings.maxRecords) &&
      settings.maxRecords > 0 ? settings.maxRecords : DIAGNOSTIC_MAX_RECORDS;
    this.maxCritical = typeof settings.maxCritical === 'number' && Number.isSafeInteger(settings.maxCritical) &&
      settings.maxCritical > 0 ? settings.maxCritical : DIAGNOSTIC_MAX_CRITICAL;
    this.retentionMs = typeof settings.retentionMs === 'number' && Number.isSafeInteger(settings.retentionMs) &&
      settings.retentionMs > 0 ? settings.retentionMs : DIAGNOSTIC_RETENTION_MS;
  }

  get dropped(): number {
    return this.droppedCount;
  }

  record(entry: DiagnosticEntry): void {
    let at = 0;
    try {
      at = Math.floor(this.clock());
    } catch (_error) {
      at = Date.now();
    }
    if (!Number.isFinite(at) || at <= 0) return;
    const row = recordFromEntry(entry, at);
    if (!row) return;
    this.expire(at);
    if (isCritical(row)) {
      this.critical.push(row);
      while (this.critical.length > this.maxCritical) {
        this.critical.shift();
        this.droppedCount += 1;
      }
    } else {
      this.normal.push(row);
      while (this.normal.length > this.maxRecords) {
        this.normal.shift();
        this.droppedCount += 1;
      }
    }
    this.changed?.(isCritical(row));
  }

  /** 报告用快照：按时间升序返回，返回的是副本，调用方改动不会影响记录器。 */
  rows(): DiagnosticRecord[] {
    let now = 0;
    try {
      now = Math.floor(this.clock());
    } catch (_error) {
      now = Date.now();
    }
    if (Number.isFinite(now) && now > 0) this.expire(now);
    const merged: DiagnosticRecord[] = [];
    for (const record of this.normal) merged.push(copyRecord(record));
    for (const record of this.critical) merged.push(copyRecord(record));
    return sortByTime(merged);
  }

  reset(): void {
    this.normal = [];
    this.critical = [];
    this.droppedCount = 0;
  }

  private expire(now: number): void {
    const keptNormal: DiagnosticRecord[] = [];
    for (const record of this.normal) {
      if (record.at > now - this.retentionMs && record.at <= now + 60000) keptNormal.push(record);
      else this.droppedCount += 1;
    }
    const keptCritical: DiagnosticRecord[] = [];
    for (const record of this.critical) {
      if (record.at > now - this.retentionMs && record.at <= now + 60000) keptCritical.push(record);
      else this.droppedCount += 1;
    }
    this.normal = keptNormal;
    this.critical = keptCritical;
  }
}

function copyRecord(record: DiagnosticRecord): DiagnosticRecord {
  const copy: DiagnosticRecord = { at: record.at, key: record.key, phase: record.phase };
  if (record.endpoint !== undefined) copy.endpoint = record.endpoint;
  if (record.code !== undefined) copy.code = record.code;
  if (record.method !== undefined) copy.method = record.method;
  if (record.ok !== undefined) copy.ok = record.ok;
  if (record.durationMs !== undefined) copy.durationMs = record.durationMs;
  if (record.category !== undefined) copy.category = record.category;
  if (record.channel !== undefined) copy.channel = record.channel;
  if (record.mode !== undefined) copy.mode = record.mode;
  return copy;
}

/** 进程内共享记录器：连接状态页打开/关闭后仍保留最近的记录。 */
export const deviceDiagnostics: DiagnosticsLog = new DiagnosticsLog();

/** 独立记录器工厂：测试或页面可用注入时钟的实例。 */
export function createDiagnosticsLog(options?: DiagnosticsOptions): DiagnosticsLog {
  return new DiagnosticsLog(options);
}

interface PreparedRecords {
  records: DiagnosticRecord[];
  dropped: number;
}

function prepareRecords(rows: DiagnosticRecord[], now: number): PreparedRecords {
  const valid: DiagnosticRecord[] = [];
  let dropped = 0;
  const source: DiagnosticRecord[] = Array.isArray(rows) ? rows : [];
  for (const raw of source) {
    const record = sanitizedReportRecord(raw);
    if (!record) {
      dropped += 1;
      continue;
    }
    if (record.at <= now - DIAGNOSTIC_RETENTION_MS || record.at > now + 60000) {
      dropped += 1;
      continue;
    }
    valid.push(record);
  }
  sortByTime(valid);
  const normal: DiagnosticRecord[] = [];
  const critical: DiagnosticRecord[] = [];
  for (const record of valid) {
    if (isCritical(record)) critical.push(record);
    else normal.push(record);
  }
  if (normal.length > DIAGNOSTIC_MAX_RECORDS) {
    dropped += normal.length - DIAGNOSTIC_MAX_RECORDS;
    normal.splice(0, normal.length - DIAGNOSTIC_MAX_RECORDS);
  }
  if (critical.length > DIAGNOSTIC_MAX_CRITICAL) {
    dropped += critical.length - DIAGNOSTIC_MAX_CRITICAL;
    critical.splice(0, critical.length - DIAGNOSTIC_MAX_CRITICAL);
  }
  const kept: DiagnosticRecord[] = [];
  for (const record of normal) kept.push(record);
  for (const record of critical) kept.push(record);
  sortByTime(kept);
  return { records: kept, dropped: dropped };
}

function dropOneRecord(records: DiagnosticRecord[]): boolean {
  for (let index = 0; index < records.length; index++) {
    if (!isCritical(records[index])) {
      records.splice(index, 1);
      return true;
    }
  }
  if (records.length > 0) {
    records.splice(0, 1);
    return true;
  }
  return false;
}

function readHost(input?: DiagnosticsHostInput): DiagnosticsHost {
  const configured = input !== undefined && input.configured === true;
  return { configured: configured };
}

function readGateway(input?: DiagnosticsGatewayInput): DiagnosticsGateway {
  const gateway: DiagnosticsGateway = { credential: 'unknown' };
  if (input === undefined) return gateway;
  if (typeof input.ok === 'boolean') gateway.ok = input.ok;
  const version = safeVersion(input.version);
  if (version !== 'unknown') gateway.version = version;
  if (typeof input.upstreamReachable === 'boolean') gateway.upstreamReachable = input.upstreamReachable;
  gateway.credential = asCredential(input.credential);
  return gateway;
}

function readEvents(input?: DiagnosticsEventsInput): DiagnosticsEvents {
  if (input === undefined) return { mux: 'idle', host: 'idle' };
  return { mux: asMode(typeof input.mux === 'string' ? input.mux : '') ?? 'idle',
    host: asMode(typeof input.host === 'string' ? input.host : '') ?? 'idle' };
}

function readCache(input?: DiagnosticsCacheInput): DiagnosticsCache {
  if (input === undefined) return { bytes: 0, entries: 0, available: false };
  return { bytes: safeBytes(input.bytes), entries: safeBytes(input.entries), available: input.available === true };
}

function readNotifications(input?: DiagnosticsNotificationsInput): DiagnosticsNotifications {
  const notifications: DiagnosticsNotifications = { pushReadiness: 'unchecked' };
  if (input === undefined) return notifications;
  if (typeof input.allowed === 'boolean') notifications.allowed = input.allowed;
  const push = asPushReadiness(input.pushReadiness);
  if (push !== undefined) notifications.pushReadiness = push;
  return notifications;
}

function isoTime(at: number): string {
  try {
    const date = new Date(at);
    const value = date.toISOString();
    return typeof value === 'string' && value.length >= 20 ? value : '';
  } catch (_error) {
    return '';
  }
}

function clockTime(at: number): string {
  const iso = isoTime(at);
  return iso ? iso.slice(11, 19) + 'Z' : '--:--:--Z';
}

function formatBytes(bytes: number): string {
  const value = typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / (1024 * 1024)).toFixed(1) + ' MB';
}

function modeText(mode: DiagnosticMode): string {
  if (mode === 'socket') return 'WebSocket';
  if (mode === 'stream') return 'SSE 恢复流';
  if (mode === 'poll') return '长轮询';
  if (mode === 'retrying') return '重试中';
  if (mode === 'connecting') return '连接中';
  return '未建立';
}

function credentialText(credential: GatewayCredential): string {
  if (credential === 'accepted') return '访问令牌有效';
  if (credential === 'host-read-only') return '令牌有效（主机只读）';
  if (credential === 'restricted') return '检测受限，令牌状态未确认';
  if (credential === 'rejected') return '访问令牌被拒绝';
  return '未确认';
}

function pushText(state: PushReadinessReport): string {
  switch (state) {
    case 'ready': return '已取得推送令牌';
    case 'unsupported': return '设备不支持 Push Kit';
    case 'identity': return '应用身份未通过';
    case 'activation': return '未开通推送权限';
    case 'network': return '推送网络不可用';
    case 'region': return '当前地区受限';
    case 'unavailable': return '暂不可用';
    case 'timeout': return '检测超时';
    default: return '未检测';
  }
}

function uncoveredText(key: string): string {
  switch (key) {
    case 'rpc.timeline': return '核心 RPC 的逐次调用与耗时（仅记录传输阶段）';
    case 'error.text': return '原始错误文案与堆栈';
    case 'host.address': return '主机地址与备注';
    case 'connection.token': return '访问令牌与 Cookie';
    case 'conversation.content': return '对话正文与表单答案';
    case 'file.path': return '完整文件路径';
    case 'push.token': return 'Push Kit 令牌';
    case 'ai.session': return '自动创建 AI 排查会话';
    default: return key;
  }
}

function recordText(record: DiagnosticRecord): string {
  let line = clockTime(record.at) + ' ' + record.key + ' phase=' + record.phase;
  if (record.endpoint !== undefined) line += ' endpoint=' + record.endpoint;
  if (record.code !== undefined) line += ' code=' + record.code;
  if (record.method !== undefined) line += ' method=' + record.method;
  if (record.ok !== undefined) line += ' ok=' + (record.ok ? 'true' : 'false');
  if (record.category !== undefined) line += ' category=' + record.category;
  if (record.channel !== undefined) line += ' channel=' + record.channel;
  if (record.mode !== undefined) line += ' mode=' + record.mode;
  if (record.durationMs !== undefined) line += ' durationMs=' + record.durationMs;
  return '- ' + line;
}

/** 报告文本：给人或 AI 直接粘贴，全部内容来自已脱敏的报告对象。 */
export function diagnosticsReportText(report: DiagnosticsReport): string {
  const lines: string[] = [];
  lines.push('DSH Remote · 鸿蒙排查材料');
  lines.push('schemaVersion ' + report.schemaVersion + ' · 采集 ' + (isoTime(report.capturedAt) || 'unknown'));
  lines.push('客户端 ' + report.clientVersion + ' · 构建指纹 ' + report.buildFingerprint);
  const gateway = report.gateway;
  let gatewayLine = '网关 ' + (gateway.ok === true ? '可访问' : gateway.ok === false ? '不可访问' : '未检测');
  if (gateway.version !== undefined) gatewayLine += ' · 版本 ' + gateway.version;
  if (gateway.upstreamReachable !== undefined) {
    gatewayLine += ' · 上游' + (gateway.upstreamReachable ? '可达' : '不可达');
  }
  gatewayLine += ' · ' + credentialText(gateway.credential);
  lines.push(gatewayLine);
  lines.push('事件通道 mux=' + modeText(report.events.mux) + ' · host=' + modeText(report.events.host));
  lines.push('主机 ' + (report.host.configured ? '已配置（地址与备注不采集）' : '未配置'));
  lines.push('缓存 ' + (report.cache.available ?
    formatBytes(report.cache.bytes) + ' · ' + report.cache.entries + ' 项（只含统计，不含正文）' : '暂不可读'));
  const notices = report.notifications;
  let noticeLine = '通知 ' + (notices.allowed === true ? '系统已允许' :
    notices.allowed === false ? '系统未允许' : '未确认') + ' · Push ' + pushText(notices.pushReadiness);
  lines.push(noticeLine);
  const limits = report.limits;
  lines.push('容量 普通 ' + limits.maxRecords + ' 条 / 关键 ' + limits.maxCritical + ' 条 / 保留 ' +
    Math.round(limits.retentionMs / 3600000) + ' 小时 / 已丢弃 ' + limits.dropped + ' 条 / 单份上限 ' +
    limits.maxBytes + ' 字符');
  lines.push('脱敏 不含访问令牌、地址、备注、Cookie、对话正文、表单答案与完整文件路径。');
  lines.push('记录 ' + report.records.length + ' 条');
  if (report.records.length === 0) {
    lines.push('- （暂无记录）');
  } else {
    for (const record of report.records) lines.push(recordText(record));
  }
  const labels: string[] = [];
  for (const key of report.coverage.missing) labels.push(uncoveredText(key));
  if (labels.length > 0) lines.push('未覆盖 ' + labels.join('；'));
  lines.push('提示 粘贴到反馈或 AI 会话前，请人工复核并删除不应公开的信息。');
  return lines.join('\n');
}

/**
 * 构造脱敏报告。只读取下列明确字段；输入里的地址、令牌、备注、错误原文、
 * 参数等即使存在也不会进入输出。
 */
export function buildDiagnosticsReport(input?: DiagnosticsInput): DiagnosticsResult {
  const settings: DiagnosticsInput = input ?? {};
  const now = typeof settings.now === 'number' && Number.isFinite(settings.now) && settings.now > 0 ?
    Math.floor(settings.now) : Date.now();
  const prepared = prepareRecords(settings.records ?? [], now);
  const limits: DiagnosticsLimits = {
    maxRecords: DIAGNOSTIC_MAX_RECORDS,
    maxCritical: DIAGNOSTIC_MAX_CRITICAL,
    maxBytes: DIAGNOSTIC_MAX_BYTES,
    retentionMs: DIAGNOSTIC_RETENTION_MS,
    dropped: prepared.dropped + safeCount(settings.dropped)
  };
  const collected: string[] = [];
  for (const key of DIAGNOSTIC_COLLECTED) collected.push(key);
  const missing: string[] = [];
  for (const key of DIAGNOSTIC_UNCOVERED) missing.push(key);
  const data: DiagnosticsReport = {
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    capturedAt: now,
    clientVersion: localVersion(settings.clientVersion, settings.clientVersionCode),
    buildFingerprint: safeFingerprint(settings.buildFingerprint),
    host: readHost(settings.host),
    gateway: readGateway(settings.gateway),
    events: readEvents(settings.events),
    cache: readCache(settings.cache),
    notifications: readNotifications(settings.notifications),
    records: prepared.records,
    limits: limits,
    coverage: { collected: collected, missing: missing }
  };
  let json = '';
  try {
    json = JSON.stringify(data, null, 2);
  } catch (_error) {
    json = '';
  }
  while (json.length > DIAGNOSTIC_MAX_BYTES && dropOneRecord(data.records)) {
    data.limits.dropped += 1;
    try {
      json = JSON.stringify(data, null, 2);
    } catch (_error) {
      json = '';
      break;
    }
  }
  const text = diagnosticsReportText(data);
  return { data: data, text: text, json: json };
}

/** Capture timing and numeric codes at the boundary, before transport errors are mapped to UI messages. */
export class DiagnosticStep {
  private readonly key: DiagnosticKey;
  private readonly started: number = Date.now();
  private readonly endpoint?: EndpointKind;

  constructor(key: DiagnosticKey, endpoint?: EndpointKind) {
    this.endpoint = endpoint;
    this.key = key;
  }

  finish(status?: number): void {
    if (status !== undefined && (status < 200 || status >= 300)) {
      this.fail({ status: status });
      return;
    }
    deviceDiagnostics.record({ key: this.key, endpoint: this.endpoint, phase: 'complete', ok: true, code: status,
      durationMs: Date.now() - this.started });
  }

  fail(error?: DiagnosticErrorLike, fallback: DiagnosticCategory = 'unknown'): void {
    const code = typeof error?.code === 'number' ? error.code : undefined;
    if (this.key === 'pair.scan' && code === 1000500002) {
      deviceDiagnostics.record({ key: this.key, phase: 'complete', ok: false, code: code,
        durationMs: Date.now() - this.started });
      return;
    }
    const category = categorizeError(error);
    deviceDiagnostics.record({ key: this.key, endpoint: this.endpoint, phase: 'failed', ok: false,
      category: category === 'unknown' ? fallback : category, code: safeCode(error?.status) ?? code,
      durationMs: Date.now() - this.started });
  }
}

export async function diagnosticTask<T>(key: DiagnosticKey, action: () => Promise<T>): Promise<T> {
  const step = new DiagnosticStep(key);
  try {
    const result = await action();
    step.finish();
    return result;
  } catch (error) {
    step.fail(error as DiagnosticErrorLike);
    throw error as Error;
  }
}

export interface DiagnosticEnvironment {
  appVersion: string;
  versionCode: number;
  apiLevel: number;
  systemVersion: string;
  model: string;
}

export interface DiagnosticSubmission {
  type: string;
  appVersion: string;
  message: string;
}

interface DiagnosticMessage {
  schema: string;
  device: DiagnosticEnvironment;
  records: DiagnosticRecord[];
  omitted: number;
}

/** Collector v2 persists ordinary message verbatim and receipts its UTF-8 SHA-256.
 * Its clientDiagnostics schema is Web-specific and discards HarmonyOS events. */
export function diagnosticSubmission(environment: DiagnosticEnvironment, rows: DiagnosticRecord[],
  now: number = Date.now()): DiagnosticSubmission {
  const clean = prepareRecords(rows, now);
  const device: DiagnosticEnvironment = {
    appVersion: localVersion(environment.appVersion, environment.versionCode),
    versionCode: Number.isInteger(environment.versionCode) && environment.versionCode > 0 &&
      environment.versionCode <= 2147483647 ? environment.versionCode : 0,
    apiLevel: Number.isInteger(environment.apiLevel) && environment.apiLevel > 0 &&
      environment.apiLevel < 1000 ? environment.apiLevel : 0,
    systemVersion: typeof environment.systemVersion === 'string' &&
      /^\d{1,3}(?:\.\d{1,4}){1,2}$/.test(environment.systemVersion) ? environment.systemVersion : 'unknown',
    model: typeof environment.model === 'string' && /^[A-Z0-9]{2,8}-[A-Z]{1,5}\d{1,3}[A-Z]?$/.test(environment.model) ?
      environment.model : 'unknown'
  };
  const report: DiagnosticMessage = { schema: 'dsh.harmony.diagnostics.v1', device: device,
    records: clean.records, omitted: clean.dropped };
  let message = JSON.stringify(report);
  while (message.length > 20000 && dropOneRecord(report.records)) {
    report.omitted++;
    message = JSON.stringify(report);
  }
  return { type: 'bug', appVersion: device.appVersion, message: message };
}
