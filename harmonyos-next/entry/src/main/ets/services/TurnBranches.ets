export interface BranchPoint {
  assistantSeq: number;
  atSeq: number;
}

export interface BranchMarker {
  seq: number;
  type: string;
  turn?: number;
  visibleAssistant?: boolean;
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
}

function changedTurn(turn: TurnDraft, marker: BranchMarker): boolean {
  return turn.turn !== undefined && marker.turn !== undefined && turn.turn !== marker.turn;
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

  points(): BranchPoint[] {
    const points: BranchPoint[] = [];
    let turn: TurnDraft | undefined;
    let rangeIndex = 0;
    const markers = Array.from(this.markers.values()).sort((left, right) => left.seq - right.seq);
    for (const marker of markers) {
      while (rangeIndex < this.ranges.length && marker.seq > this.ranges[rangeIndex].last) {
        rangeIndex++;
        turn = undefined;
      }
      if (marker.type === 'turn/start' || (marker.type === 'user/message' && (!turn?.started || changedTurn(turn, marker)))) {
        turn = { turn: marker.turn, started: marker.type === 'turn/start' };
      } else if (marker.type === 'assistant/message') {
        if (!turn || changedTurn(turn, marker)) turn = { turn: marker.turn, started: false };
        if (turn.turn === undefined) turn.turn = marker.turn;
        if (marker.visibleAssistant) turn.assistantSeq = marker.seq;
      } else if (marker.type === 'turn/end') {
        if (turn && !changedTurn(turn, marker) && turn.assistantSeq !== undefined && marker.seq > turn.assistantSeq) {
          points.push({ assistantSeq: turn.assistantSeq, atSeq: marker.seq });
        }
        turn = undefined;
      }
    }
    return points;
  }
}
