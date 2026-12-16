/*
 * 逐条助手消息的紧凑 meta 文案：单条时间与单条用量。
 * 只按历史事件里真实存在的字段生成；缺失时返回空串，由组件整段省略，绝不补造。
 * 不依赖 ArkTS/UI，Node 测试可以擦掉类型后直接执行。
 */

import type { TurnUsage } from './TurnBranches';

function validTime(value?: number | string): number {
  const time = typeof value === 'string' ?
    (/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : 0) : value ?? 0;
  return Number.isFinite(time) && time > 0 && Number.isFinite(new Date(time).getTime()) ? time : 0;
}

/** 单条消息时间：本地 HH:mm；主机没给时间或不可解析时返回空串。 */
export function messageClock(value?: number | string): string {
  const time = validTime(value);
  if (!time) return '';
  const date = new Date(time);
  const pad = (part: number): string => part < 10 ? '0' + part : String(part);
  return pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function tokenCount(value?: number): number | undefined {
  return Number.isSafeInteger(value) && (value ?? -1) >= 0 ? value : undefined;
}

/** 1 位小数的紧凑用量：3.7M / 12.3k / 842。 */
function compactTokens(value: number): string {
  if (value >= 1000000) return (value / 1000000).toFixed(1) + 'M';
  if (value >= 1000) return (value / 1000).toFixed(1) + 'k';
  return String(value);
}

/**
 * 单条消息用量：优先用主机上报的 totalTokens，否则由输入/输出/缓存计数相加。
 * 逐条数值是主机对单次调用的近似快照（含上下文缓存），因此统一加 ~ 前缀。
 */
export function messageUsageLabel(usage?: TurnUsage): string {
  if (!usage) return '';
  const input = tokenCount(usage.inputTokens);
  const output = tokenCount(usage.outputTokens);
  const read = tokenCount(usage.cacheReadTokens);
  const write = tokenCount(usage.cacheWriteTokens);
  const reported = tokenCount(usage.totalTokens);
  const total = reported ?? (input !== undefined && output !== undefined ?
    input + output + (read ?? 0) + (write ?? 0) : undefined);
  if (total === undefined) return '';
  return '~' + compactTokens(total) + ' tok';
}
