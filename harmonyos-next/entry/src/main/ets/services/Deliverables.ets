import type { HostFileLink } from './HostFiles';

export interface WireDeliveryFile {
  path?: string;
  description?: string;
}

export interface DeliveredFile {
  index: number;
  path: string;
  name: string;
  description: string;
}

export interface DeliveryNotice {
  seq: number;
  turn: number;
  callId: string;
  files: DeliveredFile[];
}

export interface DeliveryDirectory {
  seq: number;
  path: string;
}

type PathKind = 'windows' | 'posix' | 'home' | 'relative' | 'invalid';

function pathKind(path: string): PathKind {
  if (!path || path.length > 4096 || path.trim() !== path || /[\x00-\x1f\x7f]/.test(path)) return 'invalid';
  if (/^[A-Za-z]:[\\/]/.test(path)) return 'windows';
  if (/^(?:\\\\|\/\/)/.test(path)) {
    const parts = path.slice(2).split(/[\\/]+/);
    return parts.length >= 2 && /^[^.?:]+(?:\.[^.?:]+)*$/.test(parts[0]) && !!parts[1] &&
      parts[1] !== '.' && parts[1] !== '..' ? 'windows' : 'invalid';
  }
  if (path.startsWith('/')) return 'posix';
  if (/^~[\\/]/.test(path)) return 'home';
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|~|\\)/.test(path)) return 'invalid';
  return 'relative';
}

function fileName(path: string, windows: boolean): string {
  const index = windows ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) : path.lastIndexOf('/');
  const name = path.slice(index + 1);
  return name === '.' || name === '..' ? '' : name;
}

export function deliveryNotice(type: string, seq: number, turn: number | undefined, callId: string | undefined,
  input?: WireDeliveryFile[]): DeliveryNotice | undefined {
  if (type !== 'deliverables/presented' || !Number.isSafeInteger(seq) || seq < 0 ||
    !Number.isSafeInteger(turn) || (turn ?? -1) < 0 || typeof callId !== 'string' || !callId || callId.length > 200 ||
    /[\x00-\x1f\x7f]/.test(callId) || !Array.isArray(input)) return undefined;
  const files: DeliveredFile[] = [];
  for (let index = 0; index < input.length && index < 128; index++) {
    const file = input[index];
    const path = file?.path;
    if (typeof path !== 'string') continue;
    const kind = pathKind(path);
    if (kind === 'invalid') continue;
    const name = fileName(path, kind !== 'posix');
    if (!name) continue;
    files.push({ index: index, path: path, name: name,
      description: typeof file.description === 'string' ? file.description.slice(0, 400).trim() : '' });
  }
  return files.length ? { seq: seq, turn: turn ?? 0, callId: callId, files: files } : undefined;
}

export function distinctDeliveries(notices: DeliveryNotice[]): DeliveryNotice[] {
  const seen = new Set<string>();
  const distinct: DeliveryNotice[] = [];
  for (const notice of notices.slice().sort((left, right) => left.seq - right.seq)) {
    const files: DeliveredFile[] = [];
    for (const file of notice.files) {
      const key = notice.callId + '\n' + file.path;
      if (seen.has(key)) continue;
      seen.add(key);
      files.push(file);
    }
    if (files.length) distinct.push({ seq: notice.seq, turn: notice.turn, callId: notice.callId, files: files });
  }
  return distinct;
}

export function deliveryDirectory(seq: number, fallback: string, history: DeliveryDirectory[]): string {
  let known: DeliveryDirectory | undefined;
  let changedAfter = false;
  for (const change of history) {
    if (change.seq > seq) changedAfter = true;
    else if (!known || known.seq < change.seq) known = change;
  }
  return known?.path ?? (changedAfter ? '' : fallback);
}

export function deliveryTarget(path: string, cwd: string): HostFileLink | undefined {
  const kind = pathKind(path);
  const rootKind = pathKind(cwd);
  if (kind === 'invalid' || (kind === 'relative' && rootKind !== 'windows' && rootKind !== 'posix')) return undefined;
  const windows = kind === 'windows' || (kind !== 'posix' && rootKind === 'windows');
  const separator = windows ? '\\' : '/';
  if (windows && (kind === 'windows' && /^[A-Za-z]:[\\/]/.test(path) ? path.slice(2) : path).includes(':')) return undefined;
  const joined = kind === 'relative' ?
    (windows ? cwd.replace(/[\\/]+$/, '') : cwd.replace(/\/+$/, '')) + separator + path : path;
  if (joined.length > 4096) return undefined;
  const name = fileName(joined, windows);
  return name ? { name: name, path: joined } : undefined;
}
