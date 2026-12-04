export interface WireUsageBucket {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  cost?: number;
}

interface WireModelUsage {
  total?: WireUsageBucket;
}

interface WireUsageDay {
  date?: string;
  total?: WireUsageBucket;
  peak?: WireUsageBucket;
  off?: WireUsageBucket;
  byModel?: Record<string, WireModelUsage>;
}

export interface WireUsageSummary {
  ok?: boolean;
  days?: WireUsageDay[];
}

interface WireUsageHour {
  hour?: number;
  period?: string;
  total?: WireUsageBucket;
}

export interface WireUsageDetail {
  ok?: boolean;
  date?: string;
  hours?: WireUsageHour[];
}

export interface UsageBucket {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  tokens: number;
  cost?: number;
}

export interface UsageModel {
  name: string;
  total: UsageBucket;
}

export interface UsageDay {
  date: string;
  total: UsageBucket;
  peak?: UsageBucket;
  off?: UsageBucket;
  models: UsageModel[];
}

export interface UsageSummary {
  days: UsageDay[];
  total: UsageBucket;
  maxDailyTokens: number;
}

export interface UsageHour {
  hour: number;
  period: 'peak' | 'off';
  total: UsageBucket;
}

export interface UsageDetail {
  date: string;
  hours: UsageHour[];
}

function count(value?: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ?
    value : undefined;
}

export function usageDate(date?: string): boolean {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function readBucket(input?: WireUsageBucket): UsageBucket | undefined {
  const direct = count(input?.input);
  const cacheRead = count(input?.cacheRead);
  const cacheWrite = count(input?.cacheWrite);
  const output = count(input?.output);
  if (direct === undefined || cacheRead === undefined || cacheWrite === undefined || output === undefined) return undefined;
  const tokens = count(direct + cacheRead + cacheWrite + output);
  if (tokens === undefined) return undefined;
  return { input: direct, cacheRead: cacheRead, cacheWrite: cacheWrite, output: output,
    tokens: tokens, cost: count(input?.cost) };
}

function readModels(records?: Record<string, WireModelUsage>): UsageModel[] {
  if (!records || typeof records !== 'object' || Array.isArray(records)) return [];
  const result: UsageModel[] = [];
  for (const name of Object.keys(records)) {
    if (!name.trim() || name.length > 160 || /[\x00-\x1f\x7f-\x9f]/.test(name)) continue;
    const total = readBucket(records[name]?.total);
    if (total && total.tokens > 0) result.push({ name: name, total: total });
  }
  return result.sort((left, right) => right.total.tokens - left.total.tokens || left.name.localeCompare(right.name));
}

export function readUsageSummary(reply: WireUsageSummary, range: number): UsageSummary | undefined {
  if (reply?.ok !== true || !Array.isArray(reply.days) || !Number.isSafeInteger(range) ||
    range < 1 || range > 90 || reply.days.length > range) return undefined;
  const dates = new Set<string>();
  const days: UsageDay[] = [];
  const sums: WireUsageBucket = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0 };
  let max = 0;
  for (const row of reply.days) {
    const date = row?.date;
    const total = readBucket(row?.total);
    if (date === undefined || !usageDate(date) || dates.has(date) || !total) return undefined;
    dates.add(date);
    days.push({ date: date, total: total, peak: readBucket(row.peak), off: readBucket(row.off), models: readModels(row.byModel) });
    sums.input = (sums.input ?? 0) + total.input;
    sums.cacheRead = (sums.cacheRead ?? 0) + total.cacheRead;
    sums.cacheWrite = (sums.cacheWrite ?? 0) + total.cacheWrite;
    sums.output = (sums.output ?? 0) + total.output;
    sums.cost = sums.cost === undefined || total.cost === undefined ? undefined : sums.cost + total.cost;
    max = Math.max(max, total.tokens);
  }
  const total = readBucket(sums);
  return total ? { days: days.sort((left, right) => right.date.localeCompare(left.date)), total: total,
    maxDailyTokens: max } : undefined;
}

export function readUsageDetail(reply: WireUsageDetail, date: string): UsageDetail | undefined {
  if (reply?.ok !== true || reply.date !== date || !usageDate(date) || !Array.isArray(reply.hours) ||
    reply.hours.length !== 24) return undefined;
  const result: UsageHour[] = [];
  const seen = new Set<number>();
  for (const row of reply.hours) {
    const hour = row?.hour;
    const period = row?.period;
    const total = readBucket(row?.total);
    if (hour === undefined || !Number.isSafeInteger(hour) || hour < 0 || hour > 23 || seen.has(hour) ||
      (period !== 'peak' && period !== 'off') || !total) return undefined;
    seen.add(hour);
    if (total.tokens > 0) result.push({ hour: hour, period: period, total: total });
  }
  return { date: date, hours: result.sort((left, right) => left.hour - right.hour) };
}

export function tokenCount(value: number): string {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 3 });
}

export function costEstimate(bucket: UsageBucket): string {
  const cost = bucket.cost;
  if (cost === undefined || cost === 0) return bucket.tokens > 0 ? '暂无金额' : '—';
  return cost < 0.0001 ? '低于 ¥0.0001' : '¥' + cost.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}
