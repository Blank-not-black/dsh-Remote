export interface BranchPoint {
  assistantSeq: number;
  atSeq: number;
}

export interface BranchMarker {
  seq: number;
  type: string;
  turn?: number;
  visibleAssistant?: boolean;
  hasText?: boolean;
  usage?: TurnUsage;
  time?: number | string;
}

export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
}

export interface TurnResult {
  atSeq: number;
  assistantSeq?: number;
  copySeq?: number;
  endedAt?: number;
  usage: TurnUsage;
  partial: boolean;
  breakdownPartial: boolean;
}

export interface ForkReceiptReference {
  sourceId: string;
  atSeq: number;
  receiptId: string;
}

interface HistoryRange {
  first: number;
  last: number;
}

interface TurnDraft {
  turn?: number;
  started: boolean;
  assistantSeq?: number;
  copySeq?: number;
  messageCount: number;
  usageCount: number;
  breakdownCount: number;
  usage: TurnUsage;
}

function changedTurn(turn: TurnDraft, marker: BranchMarker): boolean {
  return turn.turn !== undefined && marker.turn !== undefined && turn.turn !== marker.turn;
}

function beginTurn(turn: number | undefined, started: boolean): TurnDraft {
  return { turn: turn, started: started, messageCount: 0, usageCount: 0, breakdownCount: 0, usage: {} };
}

function tokenCount(value?: number): number | undefined {
  return Number.isSafeInteger(value) && (value ?? -1) >= 0 ? value : undefined;
}

function appendUsage(turn: TurnDraft, usage?: TurnUsage): void {
  const input = tokenCount(usage?.inputTokens);
  const output = tokenCount(usage?.outputTokens);
  const read = tokenCount(usage?.cacheReadTokens);
  const write = tokenCount(usage?.cacheWriteTokens);
  const total = tokenCount(usage?.totalTokens) ?? (input !== undefined && output !== undefined ?
    tokenCount(input + output + (read ?? 0) + (write ?? 0)) : undefined);
  if (total === undefined) return;
  const sums = turn.usage;
  sums.totalTokens = (sums.totalTokens ?? 0) + total;
  if (input !== undefined) sums.inputTokens = (sums.inputTokens ?? 0) + input;
  if (output !== undefined) sums.outputTokens = (sums.outputTokens ?? 0) + output;
  if (read !== undefined || input !== undefined) sums.cacheReadTokens = (sums.cacheReadTokens ?? 0) + (read ?? 0);
  if (write !== undefined || input !== undefined) sums.cacheWriteTokens = (sums.cacheWriteTokens ?? 0) + (write ?? 0);
  turn.usageCount++;
  if (input !== undefined && output !== undefined) turn.breakdownCount++;
}

function endTime(value?: number | string): number | undefined {
  const time = typeof value === 'string' ?
    (/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : 0) : value ?? 0;
  return Number.isFinite(time) && time > 0 && Number.isFinite(new Date(time).getTime()) ? time : undefined;
}

export function validBranchTarget(id?: string, atSeq?: number): boolean {
  return typeof id === 'string' && id.trim() === id && !!id && id.length <= 256 &&
    !/[\x00-\x1f]/.test(id) && Number.isSafeInteger(atSeq) && (atSeq ?? -1) >= 0;
}

export function validForkReceiptId(id?: string): boolean {
  return typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
}

export function readForkReceipts(value: string): ForkReceiptReference[] {
  try {
    const rows = JSON.parse(value) as ForkReceiptReference[];
    if (!Array.isArray(rows) || rows.length > 64) return [];
    return rows.filter(row => validBranchTarget(row?.sourceId, row?.atSeq) && validForkReceiptId(row?.receiptId));
  } catch {
    return [];
  }
}

export class TurnBranches {
  private readonly markers: Map<number, BranchMarker> = new Map();
  private ranges: HistoryRange[] = [];

  clear(): void {
    this.markers.clear();
    this.ranges = [];
  }

  add(markers: BranchMarker[], first?: number, last?: number, before?: number): void {
    if (first === undefined || last === undefined || first > last) return;
    for (const marker of markers) this.markers.set(marker.seq, marker);
    // An older read starts immediately before its requested cursor. Newest reads
    // need an overlapping window before the two pages can supply the same turn.
    const end = before !== undefined && last < before ? before : last;
    const ranges: HistoryRange[] = [...this.ranges, { first: first, last: end }];
    ranges.sort((left, right) => left.first - right.first);
    const merged: HistoryRange[] = [];
    for (const range of ranges) {
      const previous = merged[merged.length - 1];
      if (previous && range.first <= previous.last) previous.last = Math.max(previous.last, range.last);
      else merged.push(range);
    }
    this.ranges = merged;
  }

  results(): TurnResult[] {
    const results: TurnResult[] = [];
    let turn: TurnDraft | undefined;
    let rangeIndex = 0;
    const markers = Array.from(this.markers.values()).sort((left, right) => left.seq - right.seq);
    for (const marker of markers) {
      while (rangeIndex < this.ranges.length && marker.seq > this.ranges[rangeIndex].last) {
        rangeIndex++;
        turn = undefined;
      }
      if (marker.type === 'turn/start' || (marker.type === 'user/message' && (!turn?.started || changedTurn(turn, marker)))) {
        turn = beginTurn(marker.turn, marker.type === 'turn/start');
      } else if (marker.type === 'assistant/message') {
        if (!turn || changedTurn(turn, marker)) turn = beginTurn(marker.turn, false);
        if (turn.turn === undefined) turn.turn = marker.turn;
        turn.messageCount++;
        if (marker.visibleAssistant) turn.assistantSeq = marker.seq;
        if (marker.hasText) turn.copySeq = marker.seq;
        appendUsage(turn, marker.usage);
      } else if (marker.type === 'turn/end') {
        if (turn && !changedTurn(turn, marker) && turn.messageCount) {
          results.push({ atSeq: marker.seq, assistantSeq: turn.assistantSeq, copySeq: turn.copySeq,
            endedAt: endTime(marker.time), usage: turn.usage, partial: !turn.started || turn.usageCount < turn.messageCount,
            breakdownPartial: !turn.started || turn.breakdownCount < turn.messageCount });
        }
        turn = undefined;
      }
    }
    return results;
  }
}
