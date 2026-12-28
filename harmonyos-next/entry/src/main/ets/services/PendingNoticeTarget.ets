import type { PendingRequest } from './Interactions';

export const PENDING_NOTICE_ACTION = 'com.dshremote.app.action.OPEN_PENDING_NOTICE';
export const TASK_NOTICE_ACTION = 'com.dshremote.app.action.OPEN_TASK_NOTICE';
export const PENDING_NOTICE_PARAM = 'dshRemotePendingNotice';
export const PENDING_NOTICE_KEY = 'remotePendingNotice';
export const TASK_NOTICE_KEY = 'remoteTaskNotice';
export const PENDING_NOTICE_LIFETIME = 60 * 60 * 1000;
const PENDING_CHECKPOINT_LIMIT = 128;
const PENDING_CHECKPOINT_BYTES = 128 * 1024;

export interface PendingNoticeCheckpoint {
  version: number;
  hostId: string;
  observedAt: number;
  identities: string[];
}

export interface NoticeTarget {
  hostId: string;
  sessionId: string;
  expiresAt: number;
}

export interface PendingNoticeTarget extends NoticeTarget {
  key: string;
  rpcId: string;
}

export interface TaskNoticeTarget extends NoticeTarget {
  kind: string;
  eventSeq?: number;
}

function validId(value: string, limit: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
}

function readNotice(value: string, now: number): NoticeTarget | undefined {
  if (typeof value !== 'string' || value.length > 8192) return undefined;
  try {
    const target = JSON.parse(value) as NoticeTarget;
    if (!target || !validId(target.hostId, 128) || !validId(target.sessionId, 1024) || !Number.isSafeInteger(target.expiresAt) ||
      target.expiresAt <= now || target.expiresAt > now + PENDING_NOTICE_LIFETIME) return undefined;
    return target;
  } catch {
    return undefined;
  }
}

export function parsePendingNotice(value: string, now: number = Date.now()): PendingNoticeTarget | undefined {
  const target = readNotice(value, now) as PendingNoticeTarget | undefined;
  if (!target || !validId(target.key, 1100) || !validId(target.rpcId, 1024) ||
    !(target.key.startsWith('approval:') || target.key === 'question:' + target.rpcId)) return undefined;
  return target;
}

export function parseTaskNotice(value: string, now: number = Date.now()): TaskNoticeTarget | undefined {
  const target = readNotice(value, now) as TaskNoticeTarget | undefined;
  if (target?.eventSeq !== undefined && (!Number.isSafeInteger(target.eventSeq) || target.eventSeq <= 0)) return undefined;
  return target?.kind === 'task' ? target : undefined;
}

export function pendingNoticeIdentity(request: PendingRequest): string {
  return JSON.stringify([request.sessionId, request.key, request.rpcId]);
}

export function pendingNoticeCheckpoint(hostId: string, requests: PendingRequest[],
  now: number = Date.now()): PendingNoticeCheckpoint | undefined {
  if (!validId(hostId, 128) || requests.length > PENDING_CHECKPOINT_LIMIT) return undefined;
  const identities = new Set<string>();
  for (const request of requests) {
    if (!validId(request.sessionId, 1024) || !validId(request.key, 1100) || !validId(request.rpcId, 1024)) return undefined;
    identities.add(pendingNoticeIdentity(request));
  }
  const result: PendingNoticeCheckpoint = { version: 1, hostId: hostId, observedAt: now,
    identities: Array.from(identities).sort() };
  return JSON.stringify(result).length <= PENDING_CHECKPOINT_BYTES ? result : undefined;
}

export function readPendingNoticeCheckpoint(raw: string, hostId: string,
  now: number = Date.now()): PendingNoticeCheckpoint | undefined {
  if (!raw || raw.length > PENDING_CHECKPOINT_BYTES || !validId(hostId, 128)) return undefined;
  try {
    const row = JSON.parse(raw) as PendingNoticeCheckpoint;
    if (row?.version !== 1 || row.hostId !== hostId || !Number.isSafeInteger(row.observedAt) ||
      row.observedAt > now || row.observedAt <= now - PENDING_NOTICE_LIFETIME ||
      !Array.isArray(row.identities) || row.identities.length > PENDING_CHECKPOINT_LIMIT) return undefined;
    const identities = new Set<string>();
    for (const identity of row.identities) {
      if (typeof identity !== 'string' || identities.has(identity)) return undefined;
      const ids = JSON.parse(identity) as string[];
      if (!Array.isArray(ids) || ids.length !== 3 || !validId(ids[0], 1024) || !validId(ids[1], 1100) ||
        !validId(ids[2], 1024) || JSON.stringify(ids) !== identity) return undefined;
      identities.add(identity);
    }
    return row;
  } catch {
    return undefined;
  }
}

export function recoverPendingNotices(checkpoint: PendingNoticeCheckpoint | undefined, hostId: string,
  current: PendingRequest[], now: number = Date.now()): PendingRequest[] {
  if (!checkpoint || checkpoint.hostId !== hostId || checkpoint.observedAt > now ||
    checkpoint.observedAt <= now - PENDING_NOTICE_LIFETIME) return [];
  const previous = new Set<string>(checkpoint.identities);
  return current.filter(request => !previous.has(pendingNoticeIdentity(request)));
}

export function requestForPendingNotice(target: PendingNoticeTarget, activeHost: string,
  requests: PendingRequest[]): PendingRequest | undefined {
  if (target.hostId !== activeHost) return undefined;
  return requests.find(item => item.sessionId === target.sessionId && item.key === target.key && item.rpcId === target.rpcId);
}

export function newPendingNotices(previous: PendingRequest[], current: PendingRequest[], live: PendingRequest[]): PendingRequest[] {
  const candidates = new Set(live.map(pendingNoticeIdentity));
  const seen = new Set(previous.map(pendingNoticeIdentity));
  return current.filter(item => {
    const identity = pendingNoticeIdentity(item);
    return candidates.has(identity) && !seen.has(identity);
  });
}
