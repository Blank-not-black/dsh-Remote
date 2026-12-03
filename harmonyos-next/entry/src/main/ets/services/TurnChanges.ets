export interface TurnChange {
  turn: number;
  seq: number;
}

interface WireChangeFile {
  path?: string;
  display?: string;
  added?: number;
  deleted?: number;
  binary?: boolean;
  oversized?: boolean;
}

export interface WireChangeSummary {
  turn?: number;
  files?: WireChangeFile[];
  total?: number;
  added?: number;
  deleted?: number;
}

export interface ChangeFile {
  index: number;
  path: string;
  label: string;
  added: number;
  deleted: number;
  binary: boolean;
  oversized: boolean;
}

export interface ChangeSummary {
  total: number;
  added: number;
  deleted: number;
  files: ChangeFile[];
}

interface WireHunk {
  oldStart: number;
  newStart: number;
  oldLines: number;
  newLines: number;
  lines: string[];
}

export interface WireChangeDiff {
  kind?: string;
  path?: string;
  before?: boolean;
  after?: boolean;
  coarse?: boolean;
  hunks?: WireHunk[];
}

type ChangeLineKind = 'hunk' | 'context' | 'add' | 'remove';

export interface ChangeLine {
  kind: ChangeLineKind;
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface ChangeDiff {
  kind: 'modified' | 'added' | 'deleted' | 'binary' | 'oversized';
  rows: ChangeLine[];
  coarse: boolean;
  limited: boolean;
}

const MAX_FILES = 500;
const MAX_ROWS = 2000;
const MAX_LINE_LENGTH = 4096;

function count(value?: number): boolean {
  return Number.isSafeInteger(value) && (value ?? -1) >= 0;
}

export function turnChange(type: string, seq: number, turn?: number): TurnChange | undefined {
  if (type !== 'workspace/changes' || !count(seq) || !Number.isSafeInteger(turn) || (turn ?? 0) < 1) return undefined;
  return { turn: turn ?? 0, seq: seq };
}

export function mergeTurnChanges(previous: TurnChange[], incoming: TurnChange[]): TurnChange[] {
  const byTurn = new Map<number, TurnChange>();
  previous.forEach(change => byTurn.set(change.turn, change));
  for (const change of incoming) {
    const old = byTurn.get(change.turn);
    if (!old || change.seq > old.seq) byTurn.set(change.turn, change);
  }
  return Array.from(byTurn.values()).sort((left, right) => right.turn - left.turn);
}

export function changesRoute(sessionId: string, seq: number, index?: number): string | undefined {
  if (!sessionId || sessionId.trim() !== sessionId || sessionId.length > 256 ||
    /[\x00-\x1f]/.test(sessionId) || !count(seq) || (index !== undefined && !count(index))) return undefined;
  const query = '?sessionId=' + encodeURIComponent(sessionId) + '&seq=' + seq;
  return index === undefined ? '/api/changes.summary' + query : '/api/changes.diff' + query + '&index=' + index;
}

export function readChangeSummary(wire: WireChangeSummary | undefined, turn: number): ChangeSummary | undefined {
  if (wire?.turn !== turn || !Array.isArray(wire.files) || !count(wire.total) ||
    (wire.total ?? 0) < wire.files.length || !count(wire.added) || !count(wire.deleted)) return undefined;
  const files: ChangeFile[] = [];
  for (let index = 0; index < wire.files.length && files.length < MAX_FILES; index++) {
    const row = wire.files[index];
    const path = row?.path;
    if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\x00')) continue;
    const display = typeof row.display === 'string' && row.display.trim() ? row.display : path;
    files.push({ index: index, path: path, label: display.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 4096),
      added: count(row.added) ? row.added ?? 0 : 0, deleted: count(row.deleted) ? row.deleted ?? 0 : 0,
      binary: row.binary === true, oversized: row.oversized === true });
  }
  return { total: wire.total ?? 0, added: wire.added ?? 0, deleted: wire.deleted ?? 0, files: files };
}

export function readChangeDiff(wire: WireChangeDiff | undefined, expectedPath: string): ChangeDiff | undefined {
  if (!wire || wire.path !== expectedPath) return undefined;
  if (wire.kind === 'binary' || wire.kind === 'oversized') {
    return { kind: wire.kind, rows: [], coarse: false, limited: false };
  }
  if (wire.kind !== 'text' || typeof wire.before !== 'boolean' || typeof wire.after !== 'boolean' ||
    (!wire.before && !wire.after) || !Array.isArray(wire.hunks)) return undefined;
  const rows: ChangeLine[] = [];
  let limited = false;
  for (const hunk of wire.hunks) {
    if (!hunk || !count(hunk.oldStart) || !count(hunk.newStart) ||
      !count(hunk.oldLines) || !count(hunk.newLines) || !Array.isArray(hunk.lines)) return undefined;
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    if (rows.length < MAX_ROWS) {
      rows.push({ kind: 'hunk', text: '@@ -' + oldNo + ',' + hunk.oldLines + ' +' + newNo + ',' + hunk.newLines + ' @@' });
    } else {
      limited = true;
    }
    for (const line of hunk.lines) {
      if (typeof line !== 'string') return undefined;
      const sign = line.charAt(0);
      if (sign !== ' ' && sign !== '+' && sign !== '-') return undefined;
      const oldLine = sign === '+' ? undefined : oldNo++;
      const newLine = sign === '-' ? undefined : newNo++;
      if (rows.length >= MAX_ROWS) {
        limited = true;
        continue;
      }
      const clipped = line.length > MAX_LINE_LENGTH;
      limited = limited || clipped;
      rows.push({ kind: sign === '+' ? 'add' : sign === '-' ? 'remove' : 'context',
        text: clipped ? line.slice(0, MAX_LINE_LENGTH) + '…' : line, oldNo: oldLine, newNo: newLine });
    }
    if (oldNo - hunk.oldStart !== hunk.oldLines || newNo - hunk.newStart !== hunk.newLines) return undefined;
  }
  return { kind: wire.before ? wire.after ? 'modified' : 'deleted' : 'added',
    rows: rows, coarse: wire.coarse === true, limited: limited };
}

export function changeFileStatus(value: string): string {
  switch (value) {
    case 'added': return '新增文件';
    case 'deleted': return '删除文件';
    case 'modified': return '修改文件';
    case 'binary': return '二进制文件';
    case 'oversized': return '文件过大';
    default: return '有改动';
  }
}
