export const MAX_INBOX_BYTES = 50 * 1024 * 1024;

export type InboxPhase = 'pending' | 'accepted' | 'downloading' | 'downloaded' | 'complete' |
  'failed' | 'rejected' | 'expired';

export interface InboxTransfer {
  id: string;
  fileName: string;
  size: number;
  sha256: string;
  title: string;
  message: string;
  phase: InboxPhase;
  ticket?: string;
}

export interface InboxList {
  transfers: InboxTransfer[];
}

export interface InboxAction {
  action: 'register-device' | 'register' | 'accept' | 'reject' | 'receipt';
  id?: string;
  name?: string;
  legacyKey?: string;
  phase?: 'complete' | 'failed';
}

export function validInboxId(value: string): boolean {
  return typeof value === 'string' && value.length >= 16 && value.length <= 80 && !/[^A-Za-z0-9-]/.test(value);
}

export function validInboxKey(value: string): boolean {
  return typeof value === 'string' && value.length === 64 && !/[^a-f0-9]/.test(value);
}

export function validInboxTransfer(row?: InboxTransfer): boolean {
  return !!row && typeof row === 'object' && validInboxId(row.id) &&
    typeof row.fileName === 'string' && row.fileName.length <= 180 && !/[\/\x00-\x1f]/.test(row.fileName) &&
    Number.isSafeInteger(row.size) && row.size >= 0 && row.size <= MAX_INBOX_BYTES && validInboxKey(row.sha256) &&
    typeof row.title === 'string' && row.title.length <= 120 && typeof row.message === 'string' &&
    row.message.length <= 600 &&
    ['pending', 'accepted', 'downloading', 'downloaded', 'complete', 'failed', 'rejected', 'expired'].includes(row.phase);
}

export function inboxCanReceive(row: InboxTransfer): boolean {
  return ['pending', 'accepted', 'downloading', 'failed'].includes(row.phase);
}

export function validInboxTicket(file: InboxTransfer): boolean {
  return validInboxTransfer(file) && file.phase === 'accepted' && typeof file.ticket === 'string' &&
    file.ticket.length === 48 && !/[^a-f0-9]/.test(file.ticket);
}

export function matchesInboxAcceptance(listed: InboxTransfer, accepted: InboxTransfer): boolean {
  return validInboxTicket(accepted) && accepted.id === listed.id && accepted.fileName === listed.fileName &&
    accepted.size === listed.size && accepted.sha256 === listed.sha256;
}

export function matchesInboxDownload(size: number, contentType: string, contentEncoding: string, contentLength: string): boolean {
  const type = contentType.split(';', 1)[0].trim().toLowerCase();
  const encoding = contentEncoding.trim().toLowerCase();
  return type === 'application/octet-stream' && (!encoding || encoding === 'identity') &&
    !!contentLength && !/\D/.test(contentLength) && Number(contentLength) === size;
}

export function matchesInboxReceipt(row: InboxTransfer, id: string, phase: InboxPhase): boolean {
  return validInboxTransfer(row) && row.id === id && row.phase === phase;
}

export function inboxPhase(phase: InboxPhase): string {
  switch (phase) {
    case 'pending': return '待接收';
    case 'accepted':
    case 'downloading':
    case 'failed': return '可重试';
    case 'downloaded': return '已下载';
    case 'complete': return '已保存';
    case 'rejected': return '已拒绝';
    default: return '已过期';
  }
}

export function inboxGatewayMessage(status: number, code?: string): string {
  if (status === 401) return '主机拒绝访问，请核对当前连接的令牌。';
  if (status === 403) {
    if (code === 'receiver-not-registered') return '当前收件设备尚未在主机登记。';
    return '当前设备无权访问收件箱或下载此文件。请核对设备权限和中转权限。';
  }
  if (status === 404) return code === 'transfer-not-found' ? '主机上的投递已移除。' : '当前网关未提供文件收件箱。';
  if (status === 410) return '这份文件的投递已过期。';
  if (status === 409) {
    if (code === 'too-many-receivers') return '主机的收件设备已达上限。';
    return '主机上的投递状态已变化，请刷新收件箱。';
  }
  return '';
}
