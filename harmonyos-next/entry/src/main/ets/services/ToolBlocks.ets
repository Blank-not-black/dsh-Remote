/*
 * 历史工具调用的纯数据逻辑：从 assistant/message 的 content 块里取工具调用，
 * 从 tool/result 历史事件（以及内联的 tool-result 块）里取输出，交给
 * components/ToolCallRow.ets 折叠展示。只做展示投影，不改历史事件、分页或缓存。
 *
 * 不依赖 ArkTS/UI，Node 测试可以擦掉类型后直接执行
 * （tests/harmonyos-tool-rows.test.js）。
 */

import type { PlanLogData, PlanLogEvent } from './PlanHistory';

/** 单段参数/输出的展示上限；超出部分截断，避免超长结果把列表拖慢。 */
export const TOOL_VIEW_TEXT_LIMIT = 32000;

export interface ToolCallBlock {
  /** 该消息内工具调用块的出现序号（0 起），用于折叠状态与 uitest id。 */
  index: number;
  callId: string;
  name: string;
  /** 已格式化（JSON 缩进）的参数文本。 */
  args: string;
}

export interface ToolResultView {
  /** 历史事件序号；内联结果块没有序号，记 0。 */
  seq: number;
  callId: string;
  output: string;
  failed: boolean;
}

export type ToolStatus = 'done' | 'failed' | 'unknown';

export interface ToolBlockView {
  /** 稳定行 key（块序号 + 调用身份），避免 ForEach 复用错行。 */
  key: string;
  callId: string;
  name: string;
  input: string;
  output: string;
  status: ToolStatus;
  /** 输出行数；没有输出时为 0。 */
  lines: number;
  resultSeq: number;
}

export interface ToolContent {
  calls: ToolCallBlock[];
  results: ToolResultView[];
}

interface ToolResultSource {
  callId?: string;
}

interface ToolResultMessage {
  source?: ToolResultSource;
  content?: Object[];
  toolCallId?: string;
}

interface ToolTextBlock {
  type?: string;
  text?: string;
}

interface ToolOutputMessage extends ToolTextBlock {
  content?: Object[];
}

interface ToolContentBlock {
  type?: string;
  id?: string;
  callId?: string;
  toolCallId?: string;
  name?: string;
  toolName?: string;
  arguments?: Object | string;
  args?: Object | string;
  input?: Object | string;
  text?: string;
  content?: Object[] | string;
  result?: Object | string;
  output?: Object | string;
  ok?: boolean;
  isError?: boolean;
  error?: Object;
  message?: ToolResultMessage;
}

function firstText(first?: string, second?: string, third?: string): string {
  if (typeof first === 'string' && first) return first;
  if (typeof second === 'string' && second) return second;
  return typeof third === 'string' && third ? third : '';
}

function limited(text: string): string {
  if (text.length <= TOOL_VIEW_TEXT_LIMIT) return text;
  return text.slice(0, TOOL_VIEW_TEXT_LIMIT) + '\n…（内容较长，已截断）';
}

/** 对象按两空格缩进展开；字符串若是 JSON 也展开，其余原样保留。 */
export function prettyToolText(value?: Object | string): string {
  if (value === undefined) return '';
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text || (!text.startsWith('{') && !text.startsWith('['))) return value;
    try {
      return JSON.stringify(JSON.parse(text), null, 2) ?? value;
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function toolLineCount(text: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) lines++;
  }
  return lines;
}

function safeName(value?: string): string {
  if (typeof value !== 'string') return '工具';
  const name = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return name ? name.slice(0, 120) : '工具';
}

function blockCallId(block: ToolContentBlock): string {
  return firstText(block.callId, block.id, block.toolCallId);
}

function textBlocks(blocks?: Object[]): string {
  if (!Array.isArray(blocks)) return '';
  const parts: string[] = [];
  for (const item of blocks) {
    const block = item as ToolTextBlock;
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n');
}

function outputFrom(value?: Object | string): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return prettyToolText(value);
  const message = value as ToolOutputMessage;
  const joined = textBlocks(message.content);
  if (joined || Array.isArray(message.content)) return joined;
  return prettyToolText(value);
}

/** 读取 assistant/message.content 里的 tool-call 块（按出现顺序）。 */
export function readToolCall(raw: Object, index: number): ToolCallBlock | undefined {
  const block = raw as ToolContentBlock;
  if (block?.type !== 'tool-call') return undefined;
  return { index: index, callId: blockCallId(block), name: safeName(block.name ?? block.toolName),
    args: limited(prettyToolText(block.arguments ?? block.args ?? block.input)) };
}

function hasError(value?: Object): boolean {
  return value !== undefined && value !== null;
}

/** 读取内联 tool-result 块（部分主机把结果也写进消息内容）。 */
export function readToolResultBlock(raw: Object): ToolResultView | undefined {
  const block = raw as ToolContentBlock;
  if (block?.type !== 'tool-result') return undefined;
  const callId = blockCallId(block);
  if (!callId) return undefined;
  const joined = textBlocks(Array.isArray(block.content) ? block.content : undefined);
  const output = joined || outputFrom(block.result ?? block.output ?? block.content ?? block.text);
  return { seq: 0, callId: callId, output: limited(output),
    failed: hasError(block.error) || block.ok === false || block.isError === true };
}

/** 把消息 content 里的工具调用与内联结果拆出来，其他块原样忽略。 */
export function parseToolContent(content?: Object[]): ToolContent {
  const calls: ToolCallBlock[] = [];
  const results: ToolResultView[] = [];
  if (!Array.isArray(content)) return { calls: calls, results: results };
  for (const item of content) {
    const call = readToolCall(item, calls.length);
    if (call) {
      calls.push(call);
      continue;
    }
    const result = readToolResultBlock(item);
    if (result) results.push(result);
  }
  return { calls: calls, results: results };
}

function resultOutput(data: PlanLogData, message?: ToolResultMessage): string {
  const fromMessage = textBlocks(message?.content);
  if (fromMessage || Array.isArray(message?.content)) return fromMessage;
  const fromData = textBlocks(Array.isArray(data.content) ? data.content : undefined);
  if (fromData || Array.isArray(data.content)) return fromData;
  return outputFrom(data.result ?? data.output ?? data.message);
}

/** 历史 tool/result 事件的输出按 callId 归档；序号更大的结果覆盖旧的。 */
export class ToolResults {
  private readonly rows: Map<string, ToolResultView> = new Map();
  private changes: number = 0;

  clear(): void {
    this.rows.clear();
    this.changes = 0;
  }

  /** 结果行数变化版本；页面据此决定是否重建已渲染的折叠行。 */
  revision(): number {
    return this.changes;
  }

  add(event: PlanLogEvent): boolean {
    if (event?.type !== 'tool/result' || !Number.isSafeInteger(event.seq)) return false;
    const data = event.data;
    if (!data) return false;
    const message = data.message as ToolResultMessage | undefined;
    const callId = firstText(data.callId, message?.source?.callId, message?.toolCallId);
    if (!callId) return false;
    const previous = this.rows.get(callId);
    if (previous && previous.seq >= event.seq) return false;
    const failed = hasError(data.error) || data.ok === false || data.isError === true;
    this.rows.set(callId, { seq: event.seq, callId: callId, output: limited(resultOutput(data, message)),
      failed: failed });
    this.changes++;
    return true;
  }

  /** 内联结果只在同一 callId 还没有事件结果时补位。 */
  addInline(result: ToolResultView): void {
    if (!result.callId || this.rows.has(result.callId)) return;
    this.rows.set(result.callId, result);
    this.changes++;
  }

  result(callId?: string): ToolResultView | undefined {
    return callId ? this.rows.get(callId) : undefined;
  }

  /** 结果签名：折叠行的 ForEach key 用它，结果晚到时只重建受影响的消息行。 */
  signature(callId?: string): string {
    const row = this.result(callId);
    return row ? String(row.seq) : '-';
  }
}

function statusOf(result?: ToolResultView): ToolStatus {
  if (!result) return 'unknown';
  return result.failed ? 'failed' : 'done';
}

/** 调用集合当前的结果签名；页面据此判断折叠行是否需要重建。 */
export function toolStamp(calls: ToolCallBlock[], results?: ToolResults): string {
  if (calls.length === 0) return '';
  return calls.map((call: ToolCallBlock): string => results?.signature(call.callId) ?? '-').join('.');
}

/** 折叠行视图：调用 + 结果合并成一行摘要，默认收起，正文留给组件展开显示。 */
export function toolViews(calls: ToolCallBlock[], results?: ToolResults): ToolBlockView[] {
  const views: ToolBlockView[] = [];
  for (const call of calls) {
    const result = results?.result(call.callId);
    const output = result?.output ?? '';
    views.push({ key: call.index + ':' + (call.callId || call.name), callId: call.callId, name: call.name,
      input: call.args, output: output, status: statusOf(result), lines: toolLineCount(output),
      resultSeq: result?.seq ?? 0 });
  }
  return views;
}

/** 折叠行右侧的状态/行数（11sp muted）。 */
export function toolStatusText(view: ToolBlockView): string {
  if (view.status === 'failed') return '失败';
  if (view.status === 'unknown') return '未返回';
  return view.lines > 0 ? view.lines + ' 行' : '完成';
}
