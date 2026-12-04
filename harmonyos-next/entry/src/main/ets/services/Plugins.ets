export type PluginAction = 'install' | 'update' | 'enable' | 'disable' | 'remove' | 'restore';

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
}

interface PluginCapabilities {
  preflight?: boolean;
  restore?: boolean;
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
}

export interface PluginIntent {
  id: string;
  action: PluginAction;
  name: string;
  revision: string;
  version?: string;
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
    action === 'remove' || action === 'restore';
}

export function requiresPluginPlan(action: PluginAction): boolean {
  return action === 'install' || action === 'update' || action === 'remove';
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
    (job.version ?? '') === (request.version ?? '') && job.profile === ticket.profile;
}

export function validPluginPlan(plan: PluginPlan | undefined, intent: PluginIntent, now: number): boolean {
  return !!plan && pluginRevision(plan.key) && plan.action === intent.action && plan.name === intent.name &&
    plan.version === (intent.version ?? '') && Number.isFinite(plan.expiresAt) && plan.expiresAt > now &&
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
  const item = state.items.find(row => row.name === intent.name);
  if (requiresPluginPlan(intent.action) && state.capabilities?.preflight !== true) return false;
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
    if (requiresPluginPlan(body.action) && !pluginRevision(body.preflightKey)) return undefined;
    if (body.action === 'restore' && (!jobId(body.restoreFrom) || body.confirmRestore !== true)) return undefined;
    return { profile: ticket.profile, intent: { id: body.id, action: body.action, name: body.name, revision: body.revision,
      version: body.version, preflightKey: body.preflightKey, confirmReleasePolicy: body.confirmReleasePolicy === true,
      confirmSelfUpdate: body.confirmSelfUpdate === true, restoreFrom: body.restoreFrom, confirmRestore: body.confirmRestore === true } };
  } catch {
    return undefined;
  }
}
