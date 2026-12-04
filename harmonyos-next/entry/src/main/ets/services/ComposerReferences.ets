interface CandidateAccess {
  allowed?: boolean;
  permitted?: boolean;
  denied?: boolean;
}

export interface WireFileReference extends CandidateAccess {
  path?: string;
  kind?: string;
}

export interface WireSessionReference extends CandidateAccess {
  sessionId?: string;
  displayTitle?: string;
  label?: string;
  cwd?: string;
  mention?: string;
}

export interface ComposerReference {
  kind: 'file' | 'directory' | 'session';
  label: string;
  detail: string;
  value: string;
}

export interface ReferenceSelection {
  start: number;
  end: number;
}

export interface ReferenceEdit extends ReferenceSelection {
  draft: string;
  query: string;
  quoted: boolean;
  manual: boolean;
}

export interface ReferenceText {
  text: string;
  caret: number;
}

export interface ReferenceCatalog {
  phase: 'loading' | 'ready' | 'unavailable';
  rows: ComposerReference[];
}

const QUERY_LIMIT = 256;
const CANDIDATE_LIMIT = 18;
const BOUNDARY = /[\s([{<'"\x60‘“]/;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

function allowed(row: CandidateAccess): boolean {
  return row.allowed !== false && row.permitted !== false && row.denied !== true;
}

function label(value?: string, limit: number = 180): string {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim().slice(0, limit) : '';
}

export function fileReferenceRows(input: WireFileReference[]): ComposerReference[] {
  const rows: ComposerReference[] = [];
  const seen = new Set<string>();
  for (const row of input.slice(0, 250)) {
    if (!row || !allowed(row) || typeof row.path !== 'string' || !row.path.trim() || row.path.length > 1024 ||
      CONTROL.test(row.path) || row.path.includes('"') || (row.kind !== 'file' && row.kind !== 'directory')) continue;
    const path = row.kind === 'directory' && !row.path.endsWith('/') ? row.path + '/' : row.path;
    if (seen.has(path)) continue;
    seen.add(path);
    rows.push({ kind: row.kind, label: label(path), detail: '', value: path });
    if (rows.length >= CANDIDATE_LIMIT) break;
  }
  return rows;
}

export function sessionReferenceRows(input: WireSessionReference[], encodeId: (id: string) => string): ComposerReference[] {
  const rows: ComposerReference[] = [];
  const seen = new Set<string>();
  for (const row of input.slice(0, 250)) {
    if (!row || !allowed(row) || typeof row.sessionId !== 'string' || !row.sessionId || row.sessionId.length > 256 ||
      CONTROL.test(row.sessionId) || typeof row.mention !== 'string' || row.mention.length > 1800 ||
      CONTROL.test(row.mention) || seen.has(row.sessionId)) continue;
    const match = /^@\[(?:\\.|[^\\\]])*\]\(dsh-session:([a-zA-Z0-9_-]+)\)$/.exec(row.mention);
    if (!match || match[1] !== encodeId(row.sessionId)) continue;
    seen.add(row.sessionId);
    rows.push({ kind: 'session', label: label(row.displayTitle) || label(row.label) || label(row.sessionId),
      detail: label(row.cwd), value: row.mention });
    if (rows.length >= CANDIDATE_LIMIT) break;
  }
  return rows;
}

function boundedSelection(draft: string, selection?: ReferenceSelection): ReferenceSelection {
  const start = Math.max(0, Math.min(draft.length, Number.isSafeInteger(selection?.start) ? selection?.start ?? 0 : draft.length));
  const end = Math.max(0, Math.min(draft.length, Number.isSafeInteger(selection?.end) ? selection?.end ?? 0 : start));
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

export function referenceAt(draft: string, selection?: ReferenceSelection): ReferenceEdit | undefined {
  const range = boundedSelection(draft, selection);
  if (range.start !== range.end || range.start === 0 || draft.trimStart().startsWith('/')) return undefined;
  const pos = range.start;
  const before = draft.slice(Math.max(0, pos - QUERY_LIMIT - 3), pos);
  const quoted = /@"([^"\r\n]*)$/.exec(before);
  const plain = /@([^\s@"\[]*)$/.exec(before);
  const match = quoted ?? plain;
  if (!match || match[1].length > QUERY_LIMIT || CONTROL.test(match[1])) return undefined;
  const start = pos - match[0].length;
  if ((start && !BOUNDARY.test(draft[start - 1])) || draft[start + 1] === '[') return undefined;
  let end = pos;
  const stop = quoted ? /["\r\n]/ : /\s/;
  while (end < draft.length && end - start <= 1026 && !stop.test(draft[end])) end++;
  if (end - start > 1026) return undefined;
  if (quoted && draft[end] === '"') end++;
  return { draft: draft, start: start, end: end, query: match[1], quoted: !!quoted, manual: false };
}

export function openReference(draft: string, selection?: ReferenceSelection): ReferenceEdit {
  const active = referenceAt(draft, selection);
  if (active) return active;
  const range = boundedSelection(draft, selection);
  return { draft: draft, start: range.start, end: range.end, query: '', quoted: false, manual: true };
}

export function sameReference(left?: ReferenceEdit, right?: ReferenceEdit): boolean {
  return !!left && !!right && left.draft === right.draft && left.start === right.start && left.end === right.end &&
    left.query === right.query && left.quoted === right.quoted && left.manual === right.manual;
}

export function editedCaret(previous: string, next: string): number {
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let oldEnd = previous.length;
  let end = next.length;
  while (oldEnd > start && end > start && previous[oldEnd - 1] === next[end - 1]) {
    oldEnd--;
    end--;
  }
  return end;
}

export function insertReference(edit: ReferenceEdit, row: ComposerReference): ReferenceText {
  const quoted = row.kind !== 'session' && (edit.quoted || /\s/.test(row.value));
  const token = row.kind === 'session' ? row.value : quoted ? '@"' + row.value + '"' : '@' + row.value;
  const head = edit.draft.slice(0, edit.start);
  const tail = edit.draft.slice(edit.end);
  const prefix = head && !BOUNDARY.test(head[head.length - 1]) ? ' ' : '';
  const separator = !tail || !/^\s/.test(tail) ? ' ' : '';
  const text = head + prefix + token + separator + tail;
  const end = head.length + prefix.length + token.length;
  const caret = row.kind === 'directory' ? end - (quoted ? 1 : 0) : end + (separator || tail[0] === ' ' ? 1 : 0);
  return { text: text, caret: caret };
}
