// Read-only context/cost insights for the HarmonyOS client.
//
// Wire shapes mirror the Web implementation in public/insights.js and the host bridge in
// packages/plugin/insights.mjs: projections come from `session.list`, the change history
// from `POST /api/dsh-context/detail`, and the cost ledger from
// `GET /remote/api/insights/cost`. Nothing here writes to the host and every list is
// bounded. Missing fields degrade to explicit states instead of zero values.

import type { Gateway } from './Gateway';
import { GatewayError } from './Gateway';

export const MAX_SESSION_ID = 200;
export const MAX_CONTEXT_EVENTS = 500;
export const MAX_COST_PLANS = 20;
export const MAX_PLAN_WINDOWS = 8;
export const MAX_CUSTOM_BALANCES = 40;
export const MAX_GATEWAY_QUOTAS = 20;
export const MAX_QUOTA_ACCOUNTS = 16;
export const MAX_LEDGER_DAYS = 7;

export const CONTEXT_KEYS: string[] = ['system', 'tools', 'user', 'inject', 'skill', 'assistant', 'tool'];

export interface ContextPressureWire {
  pressureTokens?: number;
  contextWindow?: number;
}

export interface ContextCurrentWire {
  system?: number;
  tools?: number;
  user?: number;
  inject?: number;
  skill?: number;
  assistant?: number;
  tool?: number;
  total?: number;
}

export interface ContextCountsWire {
  turns?: number;
  steps?: number;
  compactions?: number;
  prunes?: number;
  injects?: number;
}

export interface ContextChangeWire {
  kind?: string;
  time?: number;
  name?: string;
  sub?: string;
  tokens?: number;
}

export interface ContextTimelineWire {
  unsupported?: boolean;
  model?: string;
  provider?: string;
  contextWindow?: number;
  current?: ContextCurrentWire;
  counts?: ContextCountsWire;
  detailRev?: number;
  events?: ContextChangeWire[];
}

export interface ContextDetailValueWire {
  rev?: number;
  head?: ContextTimelineWire;
  events?: ContextChangeWire[];
}

export interface ContextDetailWire {
  ok?: boolean;
  value?: ContextDetailValueWire | null;
}

export interface ContextProjectionValues {
  contextTimeline?: ContextTimelineWire;
  contextPressure?: ContextPressureWire;
}

export interface ContextProjection {
  values?: ContextProjectionValues;
}

export interface ContextCategory {
  key: string;
  tokens: number;
  share: number;
}

export interface ContextCounts {
  turns?: number;
  steps?: number;
  compactions?: number;
  prunes?: number;
  injects?: number;
}

export interface ContextChange {
  kind: string;
  name: string;
  time?: number;
  tokens?: number;
}

export interface ContextTimeline {
  model: string;
  provider: string;
  total: number;
  categories: ContextCategory[];
  counts?: ContextCounts;
  contextWindow?: number;
  detailRev?: number;
  events?: ContextChange[];
  partial: boolean;
  unsupported: boolean;
}

export interface ContextDetail {
  rev: number;
  timeline: ContextTimeline;
  events: ContextChange[];
}

export interface ContextInsight {
  timeline: ContextTimeline;
  occupied: number;
  window?: number;
  percent?: number;
  events: ContextChange[];
  eventsComplete: boolean;
  source: string;
}

export interface ContextRead {
  status: string;
  stale: boolean;
  insight?: ContextInsight;
  error?: string;
}

export interface CostTokenWire {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
}

export interface CostAmountWire {
  cost?: number;
  apiCost?: number;
  calls?: number;
  tokens?: CostTokenWire;
  totalTokens?: number;
}

export interface CostSessionWire {
  found?: boolean;
  own?: CostAmountWire | null;
  subagents?: CostAmountWire | null;
  subagentCount?: number;
}

export interface CostBalanceWire {
  status?: string;
  fetchedAt?: number;
  currency?: string;
  total?: number;
}

export interface CostWindowWire {
  name?: string;
  percent?: number;
  resetsAt?: string;
  unlimited?: boolean;
  localTokens?: number;
}

export interface CostPlanWire {
  name?: string;
  status?: string;
  fetchedAt?: number;
  windows?: CostWindowWire[];
}

export interface CostCustomBalanceWire {
  name?: string;
  status?: string;
  fetchedAt?: number;
  currency?: string;
  remaining?: number;
}

export interface CostAccountWire {
  name?: string;
  provider?: string;
  status?: string;
  windows?: CostWindowWire[];
}

export interface CostGatewayWire {
  name?: string;
  status?: string;
  fetchedAt?: number;
  accounts?: CostAccountWire[];
}

export interface CostHistoryWire extends CostAmountWire {
  date?: string;
}

export interface CostInsightsWire {
  ok?: boolean;
  schema?: number;
  available?: boolean;
  source?: string;
  code?: string;
  currency?: string;
  generatedAt?: number;
  day?: string;
  today?: CostAmountWire | null;
  history?: CostHistoryWire[];
  session?: CostSessionWire | null;
  balance?: CostBalanceWire | null;
  plans?: CostPlanWire[];
  customBalances?: CostCustomBalanceWire[];
  gatewayQuotas?: CostGatewayWire[];
}

export interface CostTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  total: number;
}

export interface CostAmount {
  cost?: number;
  apiCost?: number;
  planEquivalent?: number;
  calls?: number;
  tokens?: CostTokens;
  totalTokens?: number;
}

export interface CostSession {
  found: boolean;
  own?: CostAmount;
  subagents?: CostAmount;
  subagentCount?: number;
}

export interface CostBalance {
  status: string;
  fetchedAt?: number;
  currency?: string;
  total?: number;
}

export interface CostPlanWindow {
  name: string;
  resetsAt: string;
  unlimited: boolean;
  percent?: number;
  localTokens?: number;
}

export interface CostPlan {
  name: string;
  status: string;
  fetchedAt?: number;
  windows: CostPlanWindow[];
}

export interface CostCustomBalance {
  name: string;
  status: string;
  currency: string;
  fetchedAt?: number;
  remaining?: number;
}

export interface CostAccount {
  name: string;
  provider: string;
  status: string;
  windows: CostPlanWindow[];
}

export interface CostGateway {
  name: string;
  status: string;
  fetchedAt?: number;
  accounts: CostAccount[];
}

export interface CostHistoryRow {
  date: string;
  apiCost?: number;
  planEquivalent?: number;
  totalTokens?: number;
}

export interface CostInsights {
  currency: string;
  day: string;
  generatedAt?: number;
  today?: CostAmount;
  session?: CostSession;
  balance?: CostBalance;
  plans: CostPlan[];
  customBalances: CostCustomBalance[];
  gatewayQuotas: CostGateway[];
  history: CostHistoryRow[];
}

export interface CostRead {
  status: string;
  stale: boolean;
  data?: CostInsights;
  error?: string;
}

function readCount(value?: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER ? value : undefined;
}

function readAmountValue(value?: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ?
    value : undefined;
}

function readPercent(value?: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
}

function readTime(value?: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 &&
    value < 8640000000000000 ? value : undefined;
}

function readText(value?: string, max: number = 160): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > max || /[\x00-\x1f\x7f-\x9f]/.test(text)) return '';
  return text;
}

function readStatus(value?: string): string {
  return typeof value === 'string' &&
    ['ok', 'off', 'error', 'stale', 'loading', 'partial'].includes(value) ? value : 'unknown';
}

function readCurrency(value?: string): string {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : '';
}

function readDay(value?: string): string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
}

function readKind(value?: string): string {
  return typeof value === 'string' &&
    ['compaction', 'prune', 'inject', 'model', 'mode'].includes(value) ? value : '';
}

export function insightsSessionId(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SESSION_ID &&
    !/[\s\x00-\x1f\x7f]/.test(value);
}

export function contextCategoryLabel(key: string): string {
  if (key === 'system') return '系统提示';
  if (key === 'tools') return '工具定义';
  if (key === 'user') return '用户消息';
  if (key === 'inject') return '注入内容';
  if (key === 'skill') return '技能';
  if (key === 'assistant') return '助手消息';
  if (key === 'tool') return '工具结果';
  return key;
}

export function contextChangeLabel(kind: string): string {
  if (kind === 'compaction') return '压缩';
  if (kind === 'prune') return '裁剪';
  if (kind === 'inject') return '注入';
  if (kind === 'model') return '模型变更';
  if (kind === 'mode') return '模式变更';
  return kind;
}

function categoryCount(current: ContextCurrentWire, key: string): number | undefined {
  if (key === 'system') return readCount(current.system);
  if (key === 'tools') return readCount(current.tools);
  if (key === 'user') return readCount(current.user);
  if (key === 'inject') return readCount(current.inject);
  if (key === 'skill') return readCount(current.skill);
  if (key === 'assistant') return readCount(current.assistant);
  if (key === 'tool') return readCount(current.tool);
  return undefined;
}

function readContextCounts(wire?: ContextCountsWire): ContextCounts | undefined {
  if (!wire || typeof wire !== 'object') return undefined;
  const counts: ContextCounts = {};
  let known = false;
  const turns = readCount(wire.turns);
  if (turns !== undefined) { counts.turns = turns; known = true; }
  const steps = readCount(wire.steps);
  if (steps !== undefined) { counts.steps = steps; known = true; }
  const compactions = readCount(wire.compactions);
  if (compactions !== undefined) { counts.compactions = compactions; known = true; }
  const prunes = readCount(wire.prunes);
  if (prunes !== undefined) { counts.prunes = prunes; known = true; }
  const injects = readCount(wire.injects);
  if (injects !== undefined) { counts.injects = injects; known = true; }
  return known ? counts : undefined;
}

function readChanges(value?: ContextChangeWire[]): ContextChange[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const changes: ContextChange[] = [];
  for (const row of value) {
    if (changes.length >= MAX_CONTEXT_EVENTS) break;
    if (!row || typeof row !== 'object') continue;
    const kind = readKind(row.kind);
    if (!kind) continue;
    const change: ContextChange = { kind: kind, name: readText(row.name ?? row.sub, 120) };
    const time = readTime(row.time);
    if (time !== undefined) change.time = time;
    const tokens = readCount(row.tokens);
    if (tokens !== undefined) change.tokens = tokens;
    changes.push(change);
  }
  return changes;
}

export function readContextTimeline(wire?: ContextTimelineWire): ContextTimeline | undefined {
  if (!wire || typeof wire !== 'object') return undefined;
  if (wire.unsupported === true) {
    return { model: '', provider: '', total: 0, categories: [], partial: false, unsupported: true };
  }
  const current = wire.current;
  const total = readCount(current?.total);
  if (!current || typeof current !== 'object' || total === undefined) return undefined;
  const categories: ContextCategory[] = [];
  let missing = false;
  for (const key of CONTEXT_KEYS) {
    const count = categoryCount(current, key);
    if (count === undefined) { missing = true; continue; }
    categories.push({ key: key, tokens: count, share: total > 0 ? count / total * 100 : 0 });
  }
  // No usable category means there is nothing to show; do not invent zero rows.
  if (!categories.length) return undefined;
  const timeline: ContextTimeline = { model: readText(wire.model), provider: readText(wire.provider),
    total: total, categories: categories, partial: missing, unsupported: false };
  const window = readCount(wire.contextWindow);
  if (window !== undefined && window > 0) timeline.contextWindow = window;
  const counts = readContextCounts(wire.counts);
  if (counts) timeline.counts = counts;
  const rev = readCount(wire.detailRev);
  if (rev !== undefined) timeline.detailRev = rev;
  const events = readChanges(wire.events);
  if (events) timeline.events = events;
  return timeline;
}

export function readContextDetail(wire?: ContextDetailWire): ContextDetail | undefined {
  if (!wire || wire.ok !== true) return undefined;
  const value = wire.value;
  if (!value || typeof value !== 'object') return undefined;
  const rev = readCount(value.rev);
  const timeline = readContextTimeline(value.head);
  const events = readChanges(value.events);
  if (rev === undefined || !timeline || timeline.unsupported || !events) return undefined;
  return { rev: rev, timeline: timeline, events: events };
}

export function contextDetailMissing(wire?: ContextDetailWire): boolean {
  return !!wire && wire.ok === true && (wire.value === null || wire.value === undefined);
}

export function contextDetailUnsupported(wire?: ContextDetailWire): boolean {
  if (!wire || wire.ok !== true || wire.value === null || wire.value === undefined) return false;
  const head = readContextTimeline(wire.value.head);
  return head?.unsupported === true;
}

export function composeContext(head?: ContextTimeline, detail?: ContextDetail,
  pressure?: ContextPressureWire): ContextInsight | undefined {
  const timeline = head ?? (detail ? detail.timeline : undefined);
  if (!timeline || timeline.unsupported) return undefined;
  const compatible = detail !== undefined && (head === undefined || head.detailRev === detail.rev);
  let changes: ContextChange[] = [];
  let complete = true;
  if (head && head.detailRev !== undefined) {
    if (compatible && detail) {
      changes = detail.events;
    } else {
      complete = false;
    }
  } else if (head) {
    changes = head.events ?? [];
  } else if (detail) {
    changes = detail.events;
  }
  const occupied = readCount(pressure?.pressureTokens) ?? timeline.total;
  const window = readCount(pressure?.contextWindow) ?? timeline.contextWindow;
  const insight: ContextInsight = { timeline: timeline, occupied: occupied, events: changes,
    eventsComplete: complete,
    source: head && detail ? 'dsh-context / DSH' : head ? 'DSH 投影' : 'dsh-context' };
  if (window !== undefined && window > 0) {
    insight.window = window;
    insight.percent = occupied / window * 100;
  }
  return insight;
}

export function costWireStatus(wire?: CostInsightsWire): string {
  if (!wire || wire.ok !== true) return 'unavailable';
  if (wire.available === false) {
    if (wire.code === 'not-installed') return 'not-installed';
    if (wire.code === 'unsupported') return 'unsupported';
    return 'unavailable';
  }
  if (wire.available !== true || wire.schema !== 1 || wire.source !== 'dsh-cost-meter' ||
    wire.currency !== 'USD') return 'unsupported';
  return 'ok';
}

function readCostTokens(wire?: CostTokenWire): CostTokens | undefined {
  if (!wire || typeof wire !== 'object') return undefined;
  const input = readCount(wire.input);
  const cacheRead = readCount(wire.cacheRead);
  const cacheWrite = readCount(wire.cacheWrite);
  const output = readCount(wire.output);
  if (input === undefined || cacheRead === undefined || cacheWrite === undefined || output === undefined) {
    return undefined;
  }
  const total = input + cacheRead + cacheWrite + output;
  if (!Number.isSafeInteger(total)) return undefined;
  return { input: input, cacheRead: cacheRead, cacheWrite: cacheWrite, output: output, total: total };
}

function readCostAmount(wire?: CostAmountWire | null): CostAmount | undefined {
  if (!wire || typeof wire !== 'object') return undefined;
  const amount: CostAmount = {};
  let known = false;
  const cost = readAmountValue(wire.cost);
  if (cost !== undefined) { amount.cost = cost; known = true; }
  const apiCost = readAmountValue(wire.apiCost);
  if (apiCost !== undefined) { amount.apiCost = apiCost; known = true; }
  if (cost !== undefined && apiCost !== undefined && cost >= apiCost) amount.planEquivalent = cost - apiCost;
  const calls = readCount(wire.calls);
  if (calls !== undefined) { amount.calls = calls; known = true; }
  const tokens = readCostTokens(wire.tokens);
  if (tokens) { amount.tokens = tokens; known = true; }
  const totalTokens = readCount(wire.totalTokens) ?? tokens?.total;
  if (totalTokens !== undefined) { amount.totalTokens = totalTokens; known = true; }
  return known ? amount : undefined;
}

function readCostSession(wire?: CostSessionWire | null): CostSession | undefined {
  if (!wire || typeof wire !== 'object') return undefined;
  if (wire.found !== true) return { found: false };
  const session: CostSession = { found: true };
  const own = readCostAmount(wire.own);
  if (own) session.own = own;
  const subagents = readCostAmount(wire.subagents);
  if (subagents) session.subagents = subagents;
  const subagentCount = readCount(wire.subagentCount);
  if (subagentCount !== undefined) session.subagentCount = subagentCount;
  return session;
}

function readCostBalance(wire?: CostBalanceWire | null): CostBalance | undefined {
  if (!wire || typeof wire !== 'object') return undefined;
  const status = readStatus(wire.status);
  const balance: CostBalance = { status: status };
  const fetchedAt = readTime(wire.fetchedAt);
  if (fetchedAt !== undefined) balance.fetchedAt = fetchedAt;
  const currency = readCurrency(wire.currency);
  if (currency) balance.currency = currency;
  // A failed provider query keeps its amount hidden instead of showing stale numbers as current.
  const total = status === 'ok' ? readAmountValue(wire.total) : undefined;
  if (total !== undefined) balance.total = total;
  return balance;
}

function readWindows(value?: CostWindowWire[]): CostPlanWindow[] {
  if (!Array.isArray(value)) return [];
  const windows: CostPlanWindow[] = [];
  for (const row of value) {
    if (windows.length >= MAX_PLAN_WINDOWS) break;
    if (!row || typeof row !== 'object') continue;
    const name = readText(row.name, 80);
    if (!name) continue;
    const window: CostPlanWindow = { name: name, resetsAt: readText(row.resetsAt, 120),
      unlimited: row.unlimited === true };
    const percent = readPercent(row.percent);
    if (percent !== undefined) window.percent = percent;
    const localTokens = readCount(row.localTokens);
    if (localTokens !== undefined) window.localTokens = localTokens;
    windows.push(window);
  }
  return windows;
}

function readPlans(value?: CostPlanWire[]): CostPlan[] {
  if (!Array.isArray(value)) return [];
  const plans: CostPlan[] = [];
  for (const row of value) {
    if (plans.length >= MAX_COST_PLANS) break;
    if (!row || typeof row !== 'object') continue;
    const name = readText(row.name, 120);
    if (!name) continue;
    const plan: CostPlan = { name: name, status: readStatus(row.status), windows: readWindows(row.windows) };
    const fetchedAt = readTime(row.fetchedAt);
    if (fetchedAt !== undefined) plan.fetchedAt = fetchedAt;
    plans.push(plan);
  }
  return plans;
}

function readCustomBalances(value?: CostCustomBalanceWire[]): CostCustomBalance[] {
  if (!Array.isArray(value)) return [];
  const balances: CostCustomBalance[] = [];
  for (const row of value) {
    if (balances.length >= MAX_CUSTOM_BALANCES) break;
    if (!row || typeof row !== 'object') continue;
    const name = readText(row.name, 120);
    if (!name) continue;
    const status = readStatus(row.status);
    const balance: CostCustomBalance = { name: name, status: status, currency: readCurrency(row.currency) };
    const fetchedAt = readTime(row.fetchedAt);
    if (fetchedAt !== undefined) balance.fetchedAt = fetchedAt;
    const remaining = status === 'ok' ? readAmountValue(row.remaining) : undefined;
    if (remaining !== undefined) balance.remaining = remaining;
    balances.push(balance);
  }
  return balances;
}

function readAccounts(value?: CostAccountWire[]): CostAccount[] {
  if (!Array.isArray(value)) return [];
  const accounts: CostAccount[] = [];
  for (const row of value) {
    if (accounts.length >= MAX_QUOTA_ACCOUNTS) break;
    if (!row || typeof row !== 'object') continue;
    const name = readText(row.name, 120);
    if (!name) continue;
    accounts.push({ name: name, provider: readText(row.provider, 80), status: readStatus(row.status),
      windows: readWindows(row.windows) });
  }
  return accounts;
}

function readGateways(value?: CostGatewayWire[]): CostGateway[] {
  if (!Array.isArray(value)) return [];
  const gateways: CostGateway[] = [];
  for (const row of value) {
    if (gateways.length >= MAX_GATEWAY_QUOTAS) break;
    if (!row || typeof row !== 'object') continue;
    const name = readText(row.name, 120);
    if (!name) continue;
    const gateway: CostGateway = { name: name, status: readStatus(row.status), accounts: readAccounts(row.accounts) };
    const fetchedAt = readTime(row.fetchedAt);
    if (fetchedAt !== undefined) gateway.fetchedAt = fetchedAt;
    gateways.push(gateway);
  }
  return gateways;
}

function readHistory(value?: CostHistoryWire[]): CostHistoryRow[] {
  if (!Array.isArray(value)) return [];
  const rows: CostHistoryRow[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object') continue;
    const date = readDay(row.date);
    if (!date) continue;
    const amount = readCostAmount(row);
    const entry: CostHistoryRow = { date: date };
    if (amount) {
      if (amount.apiCost !== undefined) entry.apiCost = amount.apiCost;
      if (amount.planEquivalent !== undefined) entry.planEquivalent = amount.planEquivalent;
      if (amount.totalTokens !== undefined) entry.totalTokens = amount.totalTokens;
    }
    rows.push(entry);
  }
  rows.sort((left, right) => left.date.localeCompare(right.date));
  return rows.slice(Math.max(0, rows.length - MAX_LEDGER_DAYS));
}

export function readCostInsights(wire?: CostInsightsWire): CostInsights | undefined {
  if (costWireStatus(wire) !== 'ok' || !wire) return undefined;
  const insights: CostInsights = { currency: 'USD', day: readDay(wire.day), plans: readPlans(wire.plans),
    customBalances: readCustomBalances(wire.customBalances), gatewayQuotas: readGateways(wire.gatewayQuotas),
    history: readHistory(wire.history) };
  const generatedAt = readTime(wire.generatedAt);
  if (generatedAt !== undefined) insights.generatedAt = generatedAt;
  const today = readCostAmount(wire.today);
  if (today) insights.today = today;
  const session = readCostSession(wire.session);
  if (session) insights.session = session;
  const balance = readCostBalance(wire.balance);
  if (balance) insights.balance = balance;
  return insights;
}

export function insightsTokens(value?: number): string {
  const count = readCount(value);
  return count === undefined ? '—' : count.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}

export function insightsMoney(value?: number, currency: string = 'USD', digits: number = 4): string {
  const amount = readAmountValue(value);
  if (amount === undefined || !/^[A-Z]{3}$/.test(currency)) return '—';
  return currency + ' ' + amount.toFixed(digits);
}

export function insightsPercent(value?: number): string {
  const percent = readPercent(value);
  return percent === undefined ? '—' : percent.toFixed(1) + '%';
}

export function insightsShare(tokens: number, total: number): number {
  if (!Number.isFinite(tokens) || !Number.isFinite(total) || tokens <= 0 || total <= 0) return 0;
  const share = tokens / total * 100;
  return share > 100 ? 100 : share;
}

export function progressPercent(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return value > 100 ? 100 : value;
}

export function insightsTime(value?: number): string {
  const time = readTime(value);
  return time === undefined ? '—' : new Date(time).toLocaleString('zh-CN');
}

function failureStatus(error: Error): string {
  if (error instanceof GatewayError) {
    if (error.status === 401 || error.status === 403) return 'denied';
    if (error.status === 404) return 'missing';
  }
  return 'unavailable';
}

function failureMessage(error: Error, fallback: string): string {
  if (error instanceof GatewayError) return error.message;
  return fallback;
}

/**
 * Read-only insights reader. A single instance owns one Gateway so closing the page aborts
 * its requests without touching the main conversation connection. Successful reads are kept
 * in memory; a later failure returns the previous snapshot marked `stale` instead of
 * clearing the page.
 */
export class Insights {
  private readonly gateway: Gateway;
  private lastContext?: ContextInsight;
  private lastCost?: CostInsights;
  private contextBusy: boolean = false;
  private costBusy: boolean = false;
  private disposed: boolean = false;

  constructor(gateway: Gateway) {
    this.gateway = gateway;
  }

  close(): void {
    this.disposed = true;
  }

  get cachedContext(): ContextInsight | undefined {
    return this.lastContext;
  }

  get cachedCost(): CostInsights | undefined {
    return this.lastCost;
  }

  private contextFallback(status: string, head: ContextTimeline | undefined,
    pressure: ContextPressureWire | undefined, error: string): ContextRead {
    if (this.lastContext) {
      return { status: status, stale: true, insight: this.lastContext, error: error };
    }
    const insight = composeContext(head, undefined, pressure);
    if (insight) {
      this.lastContext = insight;
      return { status: status, stale: false, insight: insight, error: error };
    }
    return { status: status, stale: false, error: error };
  }

  async readContext(sessionId: string, projection?: ContextProjection): Promise<ContextRead> {
    if (this.disposed) {
      return { status: 'unavailable', stale: this.lastContext !== undefined, insight: this.lastContext,
        error: '页面已关闭。' };
    }
    if (!insightsSessionId(sessionId)) {
      return { status: 'invalid', stale: false, error: '会话标识无效。' };
    }
    if (this.contextBusy) {
      return { status: 'busy', stale: this.lastContext !== undefined, insight: this.lastContext };
    }
    const head = readContextTimeline(projection?.values?.contextTimeline);
    const pressure = projection?.values?.contextPressure;
    if (head?.unsupported) {
      return { status: 'unsupported', stale: this.lastContext !== undefined, insight: this.lastContext };
    }
    // A complete inline projection needs no follow-up request; a lean one (detailRev) does.
    if (head && head.detailRev === undefined) {
      const inline = composeContext(head, undefined, pressure);
      if (!inline) {
        return this.contextFallback('unavailable', head, pressure, '主机返回的上下文数据不完整。');
      }
      this.lastContext = inline;
      return { status: 'ok', stale: false, insight: inline };
    }
    this.contextBusy = true;
    try {
      const wire = await this.gateway.insightsContext(sessionId);
      if (this.disposed) {
        return { status: 'unavailable', stale: this.lastContext !== undefined, insight: this.lastContext,
          error: '页面已关闭。' };
      }
      if (contextDetailMissing(wire)) {
        return this.contextFallback('missing', head, pressure, '');
      }
      if (contextDetailUnsupported(wire)) {
        return this.contextFallback('unsupported', head, pressure, '');
      }
      const detail = readContextDetail(wire);
      if (!detail) {
        return this.contextFallback('unavailable', head, pressure, '主机返回了无法识别的上下文明细。');
      }
      if (head && head.detailRev !== undefined && head.detailRev !== detail.rev) {
        const insight = composeContext(head, undefined, pressure);
        if (insight) this.lastContext = insight;
        return { status: 'changed', stale: false, insight: insight ?? this.lastContext,
          error: '上下文已更新，请刷新读取变化记录。' };
      }
      const insight = composeContext(head, detail, pressure);
      if (!insight) {
        return this.contextFallback('unavailable', head, pressure, '主机返回的上下文数据不完整。');
      }
      this.lastContext = insight;
      return { status: 'ok', stale: false, insight: insight };
    } catch (error) {
      const failure = error as Error;
      return this.contextFallback(failureStatus(failure), head, pressure,
        failureMessage(failure, '暂时无法读取上下文。'));
    } finally {
      this.contextBusy = false;
    }
  }

  async readCost(sessionId: string = ''): Promise<CostRead> {
    if (this.disposed) {
      return { status: 'unavailable', stale: this.lastCost !== undefined, data: this.lastCost, error: '页面已关闭。' };
    }
    if (sessionId !== '' && !insightsSessionId(sessionId)) {
      return { status: 'invalid', stale: false, error: '会话标识无效。' };
    }
    if (this.costBusy) {
      return { status: 'busy', stale: this.lastCost !== undefined, data: this.lastCost };
    }
    this.costBusy = true;
    try {
      const wire = await this.gateway.insightsCost(sessionId);
      if (this.disposed) {
        return { status: 'unavailable', stale: this.lastCost !== undefined, data: this.lastCost, error: '页面已关闭。' };
      }
      const state = costWireStatus(wire);
      if (state !== 'ok') {
        return { status: state, stale: this.lastCost !== undefined, data: this.lastCost };
      }
      const data = readCostInsights(wire);
      if (!data) {
        return { status: 'unsupported', stale: this.lastCost !== undefined, data: this.lastCost,
          error: '主机返回了无法识别的费用数据。' };
      }
      this.lastCost = data;
      return { status: 'ok', stale: false, data: data };
    } catch (error) {
      const failure = error as Error;
      // A 404 means an older gateway has no cost route at all, not a transient failure.
      const status = failureStatus(failure) === 'missing' ? 'not-installed' : failureStatus(failure);
      return { status: status, stale: this.lastCost !== undefined, data: this.lastCost,
        error: failureMessage(failure, '暂时无法读取费用数据。') };
    } finally {
      this.costBusy = false;
    }
  }
}
