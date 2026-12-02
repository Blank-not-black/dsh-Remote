import type { PendingRequest } from './Interactions';

export const PENDING_NOTICE_ACTION = 'com.dshremote.app.action.OPEN_PENDING_NOTICE';
export const PENDING_NOTICE_PARAM = 'dshRemotePendingNotice';
export const PENDING_NOTICE_KEY = 'remotePendingNotice';
export const PENDING_NOTICE_LIFETIME = 60 * 60 * 1000;

export interface PendingNoticeTarget {
  hostId: string;
  sessionId: string;
  key: string;
  rpcId: string;
  expiresAt: number;
}

function validId(value: string, limit: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
}

export function parsePendingNotice(value: string, now: number = Date.now()): PendingNoticeTarget | undefined {
  if (typeof value !== 'string' || value.length > 8192) return undefined;
  try {
    const target = JSON.parse(value) as PendingNoticeTarget;
    if (!target || !validId(target.hostId, 128) || !validId(target.sessionId, 1024) || !validId(target.key, 1100) ||
      !validId(target.rpcId, 1024) || !Number.isSafeInteger(target.expiresAt) ||
      target.expiresAt <= now || target.expiresAt > now + PENDING_NOTICE_LIFETIME ||
      !(target.key.startsWith('approval:') || target.key === 'question:' + target.rpcId)) return undefined;
    return target;
  } catch {
    return undefined;
  }
}

export function pendingNoticeIdentity(request: PendingRequest): string {
  return JSON.stringify([request.sessionId, request.key, request.rpcId]);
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
