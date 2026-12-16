export type PluginAction = 'install' | 'update' | 'update-all' | 'enable' | 'disable' | 'remove' | 'restore';

export const PLUGIN_BATCH_NAME = 'all-plugins';
export const PLUGIN_BATCH_LIMIT = 100;

export interface PluginTarget {
  name: string;
  version: string;
}

export interface PluginBatchOffer extends PluginTarget {
  fromVersion: string;
}

export interface PluginTargetResult extends PluginBatchOffer {
  phase?: string;
  message?: string;
}

export interface PluginLegacyLock {
  id: string;
  reason?: string;
}

export interface PluginLockReview {
  id: string;
  profile: string;
  revision: string;
}

export interface RuntimePlugin {
  id?: string;
  name?: string;
  enabled?: boolean;
  phase?: string;
}

export interface PluginItem {
  name: string;
  displayName?: string;
  version?: string;
  requested?: string;
  description?: string;
  bundle?: boolean;
  enabled?: boolean;
  managed?: boolean;
  selfUpdate?: boolean;
  runtime?: RuntimePlugin[];
}

export interface PluginJob {
  id: string;
  name: string;
  action?: string;
  version?: string;
  phase: string;
  profile?: string;
  message?: string;
  log?: string;
  canRestore?: boolean;
  targets?: PluginTargetResult[];
}

interface PluginCapabilities {
  preflight?: boolean;
  restore?: boolean;
  updateAll?: boolean;
}

export interface PluginState {
  ok: boolean;
  profile?: string;
  revision?: string;
  writable?: boolean;
  reason?: string;
  busy?: boolean;
  busyReason?: string;
  pendingRestart?: boolean;
  recovery?: PluginLegacyLock;
  capabilities?: PluginCapabilities;
  items: PluginItem[];
  runtime?: RuntimePlugin[];
  operations: PluginJob[];
}

export interface PluginIndex {
  url: string;
  title?: string | Record<string, string>;
  code?: string;
}

export interface PluginIndexes {
  ok: boolean;
  available?: boolean;
  code?: string;
  indexes: PluginIndex[];
}

interface PluginMarketSupport {
  compatible?: boolean;
}

export interface PluginMarketItem {
  name: string;
  version?: string;
  title?: string | Record<string, string>;
  description?: string | Record<string, string>;
  installSupported?: boolean;
  compatibility?: PluginMarketSupport;
}

export interface PluginMarketPage {
  ok: boolean;
  available?: boolean;
  code?: string;
  items: PluginMarketItem[];
  nextOffset?: number | null;
  fetchedAt?: number | null;
}

export interface PluginDetails {
  name: string;
  version: string;
  bundle?: boolean;
  protected?: boolean;
  description?: string;
  license?: string;
}

export interface PluginBlocker {
  name: string;
  version: string;
  publishedAt: string;
  eligibleAt: string;
}

export interface PluginPlan {
  key: string;
  name: string;
  action: string;
  version: string;
  expiresAt: number;
  minutes: number;
  blockers: PluginBlocker[];
  ruleChanges: string[];
  baselineWarning?: string;
  targets?: PluginBatchOffer[];
}

export interface PluginIntent {
  id: string;
  action: PluginAction;
  name: string;
  revision: string;
  version?: string;
  targets?: PluginTarget[];
  preflightKey?: string;
  confirmReleasePolicy?: boolean;
  confirmSelfUpdate?: boolean;
  restoreFrom?: string;
  confirmRestore?: boolean;
}

export interface PluginTicket {
  profile: string;
  intent: PluginIntent;
}

export function pluginName(name?: string): boolean {
  return typeof name === 'string' && name.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?![\s\S])/.test(name);
}

export function pluginVersion(version?: string): boolean {
  return typeof version === 'string' && version.length <= 100 &&
    /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?(?![\s\S])/.test(version);
}

export function pluginRevision(value?: string): boolean {
  return typeof value === 'string' && /^[a-f0-9]{64}(?![\s\S])/.test(value);
}

function jobId(value?: string): boolean {
  return typeof value === 'string' && /^[a-zA-Z0-9-]{16,80}(?![\s\S])/.test(value);
}

function strictVersion(value?: string): RegExpExecArray | null {
  if (typeof value !== 'string' || value.length > 100) return null;
  const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![\s\S])/.exec(value);
  return parts && !parts[4]?.split('.').some(part => /^0\d+$/.test(part)) ? parts : null;
}

function compareDigits(left: string, right: string): number {
  if (left.length !== right.length) return Math.sign(left.length - right.length);
  return left === right ? 0 : left < right ? -1 : 1;
}

export function comparePluginVersions(left?: string, right?: string): number | null {
  const a = strictVersion(left);
  const b = strictVersion(right);
  if (!a || !b) return null;
  for (let index = 1; index <= 3; index++) {
    const order = compareDigits(a[index], b[index]);
    if (order !== 0) return order;
  }
  if (!a[4] || !b[4]) return a[4] ? -1 : b[4] ? 1 : 0;
  const x = a[4].split('.');
  const y = b[4].split('.');
  for (let index = 0; index < Math.min(x.length, y.length); index++) {
    if (x[index] === y[index]) continue;
    const xNumber = /^\d+$/.test(x[index]);
    const yNumber = /^\d+$/.test(y[index]);
    if (xNumber && yNumber) return compareDigits(x[index], y[index]);
    if (xNumber !== yNumber) return xNumber ? -1 : 1;
    return x[index] < y[index] ? -1 : 1;
  }
  return Math.sign(x.length - y.length);
}

export function pluginBatchSkip(item: PluginItem): string {
  if (!pluginName(item.name) || item.name.startsWith('@deepseek-ai/') ||
    !(item.managed === true && item.bundle === true || item.name === 'dsh-remote-plugin' && item.selfUpdate === true)) {
    return '由主机维护或不是插件';
  }
  if (typeof item.requested !== 'string' || !item.requested.trim() || /[:/\\]/.test(item.requested) ||
    item.requested.trim().startsWith('.')) return '由本地、链接或自定义来源提供';
  return strictVersion(item.version) ? '' : '已安装版本无法比较';
}

export function comparePluginTargets(left: PluginTarget, right: PluginTarget): number {
  return Number(left.name === 'dsh-remote-plugin') - Number(right.name === 'dsh-remote-plugin') ||
    left.name.localeCompare(right.name);
}

function validPluginTargets(rows?: PluginTarget[]): boolean {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > PLUGIN_BATCH_LIMIT) return false;
  const names = new Set<string>();
  for (const row of rows) {
    if (!row || !pluginName(row.name) || row.name.startsWith('@deepseek-ai/') || !strictVersion(row.version) ||
      names.has(row.name)) return false;
    names.add(row.name);
  }
  return true;
}

function samePluginTargets(left?: PluginTarget[], right?: PluginTarget[]): boolean {
  if (!left || !right || !validPluginTargets(left) || !validPluginTargets(right) || left.length !== right.length) return false;
  return left.every(row => right.some(target => target.name === row.name && target.version === row.version));
}

export function pluginSelfUpdate(intent: PluginIntent): boolean {
  return intent.action === 'update' && intent.name === 'dsh-remote-plugin' ||
    intent.action === 'update-all' && intent.targets?.some(target => target.name === 'dsh-remote-plugin') === true;
}

export function legacyPluginLockAllowed(state: PluginState | undefined, review: PluginLockReview): boolean {
  return state?.writable === true && state.profile === review.profile && pluginRevision(review.revision) &&
    state.revision === review.revision && jobId(review.id) && state.recovery?.id === review.id;
}

export function pluginText(value?: string, limit: number = 320): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

export function pluginLocalized(value?: string | Record<string, string>): string {
  if (typeof value === 'string') return pluginText(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  return pluginText(value['zh-CN'] || value['zh-Hans'] || value.zh || value.en || Object.values(value)[0]);
}

export function isPluginWrite(action?: string): boolean {
  return action === 'install' || action === 'update' || action === 'enable' || action === 'disable' ||
    action === 'remove' || action === 'restore' || action === 'update-all';
}

export function requiresPluginPlan(action: PluginAction): boolean {
  return action === 'install' || action === 'update' || action === 'remove' || action === 'update-all';
}

export function pluginActionLabel(action?: string): string {
  switch (action) {
    case 'install': return '安装';
    case 'update': return '更新';
    case 'update-all': return '批量更新';
    case 'enable': return '启用';
    case 'disable': return '停用';
    case 'remove': return '卸载';
    case 'restore': return '恢复备份';
    default: return '主机任务';
  }
}

export function pluginPhaseLabel(phase?: string): string {
  switch (phase) {
    case 'queued': return '排队中';
    case 'running': return '正在执行';
    case 'complete': return '已完成';
    case 'failed': return '执行失败';
    case 'interrupted': return '已中断';
    case 'active': return '运行中';
    case 'loading': return '加载中';
    default: return '未运行';
  }
}

export function matchingPluginJob(job: PluginJob | undefined, ticket: PluginTicket): boolean {
  const request = ticket.intent;
  return job?.id === request.id && job.name === request.name && job.action === request.action &&
    (job.version ?? '') === (request.version ?? '') && job.profile === ticket.profile &&
    (request.action !== 'update-all' || samePluginTargets(job.targets, request.targets));
}

export function pluginTargetResults(job: PluginJob): PluginTargetResult[] {
  return job.action === 'update-all' && job.targets && validPluginTargets(job.targets) ?
    job.targets.filter(target => !!strictVersion(target.fromVersion)) : [];
}

export function validPluginPlan(plan: PluginPlan | undefined, intent: PluginIntent, now: number): boolean {
  return !!plan && pluginRevision(plan.key) && plan.action === intent.action && plan.name === intent.name &&
    plan.version === (intent.version ?? '') && Number.isFinite(plan.expiresAt) && plan.expiresAt > now &&
    (intent.action !== 'update-all' || (samePluginTargets(plan.targets, intent.targets) &&
      plan.targets?.every(row => (comparePluginVersions(row.version, row.fromVersion) ?? 0) > 0) === true)) &&
    Number.isSafeInteger(plan.minutes) && plan.minutes >= 0 && Array.isArray(plan.blockers) && plan.blockers.length <= 1200 &&
    plan.blockers.every(row => !!row && pluginName(row.name) && pluginVersion(row.version) &&
      typeof row.publishedAt === 'string' && Number.isFinite(Date.parse(row.publishedAt)) &&
      typeof row.eligibleAt === 'string' && Number.isFinite(Date.parse(row.eligibleAt))) &&
    Array.isArray(plan.ruleChanges) && plan.ruleChanges.length <= 1200 && plan.ruleChanges.every(rule =>
      typeof rule === 'string' && !!rule.trim() && rule.length <= 512 && !/[\x00-\x1f\x7f]/.test(rule));
}

export function pluginIntentAllowed(state: PluginState | undefined, intent: PluginIntent): boolean {
  if (!state?.writable || state.busy || !pluginRevision(state.revision) || state.revision !== intent.revision ||
    !pluginName(intent.name) || !isPluginWrite(intent.action)) return false;
  if (requiresPluginPlan(intent.action) && state.capabilities?.preflight !== true) return false;
  if (intent.action === 'update-all') {
    return intent.name === PLUGIN_BATCH_NAME && !intent.version && state.capabilities?.updateAll === true &&
      validPluginTargets(intent.targets) && intent.targets?.every(target => {
        const installed = state.items.find(row => row.name === target.name);
        return !!installed && !pluginBatchSkip(installed) && (comparePluginVersions(target.version, installed.version) ?? 0) > 0;
      }) === true;
  }
  const item = state.items.find(row => row.name === intent.name);
  if (intent.action === 'restore') return state.capabilities?.restore === true &&
    state.operations.some(job => job.id === intent.restoreFrom && job.name === intent.name && job.canRestore === true &&
      (job.phase === 'failed' || job.phase === 'interrupted'));
  if (intent.name.startsWith('@deepseek-ai/')) return false;
  if (intent.name === 'dsh-remote-plugin') return intent.action === 'update' && item?.selfUpdate === true &&
    pluginVersion(intent.version) && intent.version !== item.version;
  if (intent.action === 'install') return !item && pluginVersion(intent.version);
  if (!item?.managed || !item.bundle) return false;
  if (intent.action === 'update') return pluginVersion(intent.version) && intent.version !== item.version;
  if (intent.action === 'enable') return item.enabled === false;
  if (intent.action === 'disable') return item.enabled === true;
  return intent.action === 'remove';
}

export function readPluginTicket(value: string): PluginTicket | undefined {
  try {
    const ticket = JSON.parse(value) as PluginTicket;
    const body = ticket?.intent;
    if (!body || typeof ticket.profile !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(ticket.profile) ||
      !jobId(body.id) || !isPluginWrite(body.action) || !pluginName(body.name) || !pluginRevision(body.revision)) return undefined;
    if ((body.action === 'install' || body.action === 'update') && !pluginVersion(body.version)) return undefined;
    if (body.action === 'update-all' && (body.name !== PLUGIN_BATCH_NAME || body.version || !validPluginTargets(body.targets) ||
      (pluginSelfUpdate(body) && body.confirmSelfUpdate !== true))) return undefined;
    if (requiresPluginPlan(body.action) && !pluginRevision(body.preflightKey)) return undefined;
    if (body.action === 'restore' && (!jobId(body.restoreFrom) || body.confirmRestore !== true)) return undefined;
    return { profile: ticket.profile, intent: { id: body.id, action: body.action, name: body.name, revision: body.revision,
      version: body.version, targets: body.action === 'update-all' ? body.targets?.map((row): PluginTarget =>
        ({ name: row.name, version: row.version })) : undefined,
      preflightKey: body.preflightKey, confirmReleasePolicy: body.confirmReleasePolicy === true,
      confirmSelfUpdate: body.confirmSelfUpdate === true, restoreFrom: body.restoreFrom, confirmRestore: body.confirmRestore === true } };
  } catch {
    return undefined;
  }
}
