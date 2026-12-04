import { validBranchTarget, validForkReceiptId } from './TurnBranches';

export interface TurnEndReason {
  kind?: string;
  error?: FailureDetail | string;
}

interface FailureDetail {
  message?: string;
  code?: string;
  status?: number;
}

export interface TurnFailure {
  seq: number;
  message: string;
  facts: string;
}

export interface ContinuationProjection {
  seq: number;
  ending?: number;
}

export interface ContinuationReceipt {
  sessionId: string;
  ending: number;
  receiptId: string;
  accepted: boolean;
}

function sequence(value?: number): boolean {
  return Number.isSafeInteger(value) && (value ?? -1) >= 0;
}

export function continuationProjection(seq?: number, ending?: number | null): ContinuationProjection | undefined {
  if (seq === undefined || !sequence(seq) || (ending !== null && ending !== undefined &&
    (!sequence(ending) || ending > seq))) return undefined;
  return { seq: seq, ending: ending ?? undefined };
}

export function mergeContinuation(current: ContinuationProjection | undefined, next: ContinuationProjection | undefined,
  live: boolean = false): ContinuationProjection | undefined {
  if (next && (!current || next.seq > current.seq || (live && next.seq === current.seq))) return next;
  return current;
}

export function turnFailure(type: string, seq: number, reason?: TurnEndReason): TurnFailure | undefined {
  if (type !== 'turn/end' || !sequence(seq) || reason?.kind !== 'error') return undefined;
  const error = reason.error;
  const detail = typeof error === 'string' ? error : error?.message;
  const message = typeof detail === 'string' ? detail.trim().slice(0, 4000) : '';
  const code = typeof error !== 'string' && typeof error?.code === 'string' && /^[\w/.-]{1,96}$/.test(error.code) ?
    error.code : '';
  const status = typeof error === 'string' ? undefined : error?.status;
  const http = status !== undefined && sequence(status) && status >= 100 && status <= 599 ? 'HTTP ' + status : '';
  return { seq: seq, message: message || '主机未提供错误详情。', facts: [code, http].filter(value => !!value).join(' · ') };
}

export function readContinuationReceipts(text: string): ContinuationReceipt[] {
  try {
    const rows = JSON.parse(text) as ContinuationReceipt[];
    if (!Array.isArray(rows) || rows.length > 64) return [];
    const unique = new Map<string, ContinuationReceipt>();
    for (const row of rows) {
      if (!validBranchTarget(row?.sessionId, row?.ending) || !validForkReceiptId(row?.receiptId) ||
        typeof row.accepted !== 'boolean') continue;
      const prior = unique.get(row.sessionId);
      if (!prior || row.ending > prior.ending || (row.ending === prior.ending && row.accepted)) unique.set(row.sessionId, row);
    }
    return Array.from(unique.values());
  } catch {
    return [];
  }
}
