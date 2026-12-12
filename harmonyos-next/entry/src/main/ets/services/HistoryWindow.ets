/*
 * Long-conversation windowing for the chat list.
 *
 * Deliberately free of `@kit` imports: Node tests strip the types and import this
 * file directly (`tests/harmonyos-history-window.test.js`), exactly like
 * `HistoryCache.ets`. Everything here is plain logic:
 *
 * - the stable row model (message / ending / delivery),
 * - the visible window and the bounded materialized-row cache,
 * - incremental insert/update/delete change sets (+ the case where a reload is
 *   cheaper/safer than patching),
 * - the per-frame notification coalescer.
 *
 * The streaming preview (`liveAnswer` / `liveReasoning`) intentionally stays
 * outside this model: it renders as two tail items after the virtualized list, so
 * a streamed token already rebuilds only the tail and never touches the history
 * data source. ArkUI wiring (`LazyForEach` + `IDataSource`) stays in
 * `pages/Index.ets`; this module never imports ArkUI, so the rules can be tested
 * in Node.
 */

/** A history message row (one `user/message` or `assistant/message`). */
export const ROW_KIND_MESSAGE: string = 'message';
/** A turn result row (`TurnResultBar` / failure card). */
export const ROW_KIND_ENDING: string = 'ending';
/** A delivered-files row. */
export const ROW_KIND_DELIVERY: string = 'delivery';

/** Coalescing window for data-source notifications (~one 60 Hz frame). */
export const HISTORY_WINDOW_NOTIFY_MS: number = 16;
/** Rows materialized above and below the visible window. */
export const HISTORY_WINDOW_OVERSCAN: number = 8;
/** Never retain fewer rows than this (a very short list still scrolls well). */
export const HISTORY_WINDOW_MIN_ROWS: number = 24;
/** Hard ceiling for retained row objects: long history does not keep every row. */
export const HISTORY_WINDOW_MAX_ROWS: number = 240;
/** Above this many inserted rows in one frame the data source reloads instead. */
export const HISTORY_WINDOW_RELOAD_ROWS: number = 400;

/**
 * One rendered row.
 *
 * `seq` + `kind` identify the row; `stamp` is a content revision. The
 * `LazyForEach` key is identity + stamp, so only rows whose content revision
 * changed are rebuilt; untouched rows keep their component instance.
 */
export interface HistoryRowRef {
  seq: number;
  kind: string;
  stamp: string;
}

/** Input pair for a message row: its seq and current content revision. */
export interface HistoryRowSeed {
  seq: number;
  stamp: string;
}

/** Contiguous half-open index range `[start, start + count)`. */
export interface HistoryRowRange {
  start: number;
  count: number;
}

/** Incremental row update produced by `diffHistoryRows`. */
export interface HistoryRowChanges {
  inserted: HistoryRowRange[];
  removed: HistoryRowRange[];
  changed: number[];
  /** True when patching is not safe/cheap and the data source must reload. */
  reload: boolean;
}

/** Input for one history spine rebuild (never includes live tail rows). */
export interface HistorySpineInput {
  messages: HistoryRowSeed[];
  endings: number[];
  deliveries: number[];
}

export function emptyHistoryChanges(): HistoryRowChanges {
  return { inserted: [], removed: [], changed: [], reload: false };
}

export function hasHistoryChanges(changes: HistoryRowChanges): boolean {
  return changes.reload || changes.inserted.length > 0 || changes.removed.length > 0 || changes.changed.length > 0;
}

export function isHistoryRowKind(kind: string): boolean {
  return kind === ROW_KIND_MESSAGE || kind === ROW_KIND_ENDING || kind === ROW_KIND_DELIVERY;
}

/** Stable identity of one row: session + kind + seq. */
export function historyRowIdentity(sessionId: string, row: HistoryRowRef): string {
  return (sessionId || '-') + '/' + row.kind + ':' + row.seq;
}

/** Identity without the session, used for the in-page cache (reset on switch). */
export function historyRowCacheKey(row: HistoryRowRef): string {
  return row.kind + ':' + row.seq;
}

/**
 * The `LazyForEach` key: identity + content revision (`stamp`).
 *
 * ArkUI only guarantees a row refresh when the generated key changes (the old
 * `ForEach(this.chatRows)` build depended on the tool signature for exactly this
 * reason). Unchanged rows keep their key and component instance; a streamed token
 * or a late tool result changes only the affected row's key, so the framework
 * rebuilds that one row. `CHANGE` notifications carry the new key as well.
 */
export function historyRowKey(sessionId: string, row: HistoryRowRef): string {
  return historyRowIdentity(sessionId, row) + '#' + row.stamp;
}

function kindRank(kind: string): number {
  if (kind === ROW_KIND_MESSAGE) return 0;
  if (kind === ROW_KIND_ENDING) return 1;
  if (kind === ROW_KIND_DELIVERY) return 2;
  return 3;
}

/** Row order: seq ascending, then message < ending < delivery. */
export function compareHistoryRows(left: HistoryRowRef, right: HistoryRowRef): number {
  if (left.seq !== right.seq) return left.seq - right.seq;
  const rank = kindRank(left.kind) - kindRank(right.kind);
  if (rank !== 0) return rank;
  return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0;
}

/** True when two rows occupy the same identity (seq + kind). */
export function sameHistoryRow(left: HistoryRowRef, right: HistoryRowRef): boolean {
  return left.seq === right.seq && left.kind === right.kind;
}

/**
 * Build the ordered history spine.
 *
 * Duplicate seqs are tolerated: the last seed for one identity wins (a later
 * page/tool rebuild is the fresher view). Non-integer and negative seqs are
 * dropped. The streaming preview is rendered as tail items outside this spine.
 */
export function buildHistoryRows(spine: HistorySpineInput): HistoryRowRef[] {
  const byIdentity: Map<string, HistoryRowRef> = new Map<string, HistoryRowRef>();
  if (spine && Array.isArray(spine.messages)) {
    for (const message of spine.messages) {
      if (!message || !Number.isSafeInteger(message.seq) || message.seq < 0) continue;
      const row: HistoryRowRef = { seq: message.seq, kind: ROW_KIND_MESSAGE,
        stamp: typeof message.stamp === 'string' ? message.stamp : '' };
      byIdentity.set(ROW_KIND_MESSAGE + ':' + message.seq, row);
    }
  }
  if (spine && Array.isArray(spine.endings)) {
    for (const seq of spine.endings) {
      if (!Number.isSafeInteger(seq) || seq < 0) continue;
      const row: HistoryRowRef = { seq: seq, kind: ROW_KIND_ENDING, stamp: '' };
      if (!byIdentity.has(ROW_KIND_ENDING + ':' + seq)) byIdentity.set(ROW_KIND_ENDING + ':' + seq, row);
    }
  }
  if (spine && Array.isArray(spine.deliveries)) {
    for (const seq of spine.deliveries) {
      if (!Number.isSafeInteger(seq) || seq < 0) continue;
      const row: HistoryRowRef = { seq: seq, kind: ROW_KIND_DELIVERY, stamp: '' };
      if (!byIdentity.has(ROW_KIND_DELIVERY + ':' + seq)) byIdentity.set(ROW_KIND_DELIVERY + ':' + seq, row);
    }
  }
  const rows: HistoryRowRef[] = Array.from(byIdentity.values());
  rows.sort(compareHistoryRows);
  return rows;
}

/**
 * Visible window around `first` (0-based, list/data index) with `overscan`
 * padding. Always returns a valid half-open range inside `[0, total)`.
 */
export function historyWindowRange(total: number, first: number, visible: number,
  overscan: number = HISTORY_WINDOW_OVERSCAN): HistoryRowRange {
  const count = Number.isSafeInteger(total) && total > 0 ? total : 0;
  if (count === 0) return { start: 0, count: 0 };
  const span = Number.isSafeInteger(visible) && visible > 0 ? visible : 1;
  const pad = Number.isSafeInteger(overscan) && overscan > 0 ? overscan : 0;
  const anchor = Number.isSafeInteger(first) && first > 0 ? Math.min(first, count - 1) : 0;
  // 尾部也尽量保留完整的 visible 行：窗口至少覆盖 span 行（total 足够时）。
  const latestStart = count > span ? count - span : 0;
  const paddedStart = anchor - pad > 0 ? anchor - pad : 0;
  const start = paddedStart < latestStart ? paddedStart : latestStart;
  const padded = anchor + span + pad;
  const end = padded < count ? padded : count;
  return { start: start, count: end > start ? end - start : 0 };
}

/** Upper bound for retained row objects: proportional to the window, capped. */
export function retainedRowLimit(visible: number, overscan: number = HISTORY_WINDOW_OVERSCAN,
  max: number = HISTORY_WINDOW_MAX_ROWS): number {
  const span = Number.isSafeInteger(visible) && visible > 0 ? visible : 1;
  const pad = Number.isSafeInteger(overscan) && overscan > 0 ? overscan : 0;
  const cap = Number.isSafeInteger(max) && max > 0 ? max : HISTORY_WINDOW_MAX_ROWS;
  const floor = HISTORY_WINDOW_MIN_ROWS < cap ? HISTORY_WINDOW_MIN_ROWS : cap;
  const wanted = (span + pad * 2) * 3;
  const bounded = wanted < cap ? wanted : cap;
  return bounded > floor ? bounded : floor;
}

/** Index of `seq` + `kind` in an ordered spine, or -1. */
export function findHistoryRowIndex(rows: HistoryRowRef[], seq: number, kind: string): number {
  if (!Array.isArray(rows) || rows.length === 0) return -1;
  if (!Number.isSafeInteger(seq) || seq < 0) return -1;
  let low = 0;
  let high = rows.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const value = rows[middle].seq;
    if (value < seq) low = middle + 1;
    else if (value > seq) high = middle - 1;
    else {
      let index = middle;
      while (index > 0 && rows[index - 1].seq === seq) index--;
      for (; index < rows.length && rows[index].seq === seq; index++) {
        if (rows[index].kind === kind) return index;
      }
      return -1;
    }
  }
  return -1;
}

/** Last row seq, or -1 for an empty history. */
export function historyTailSeq(rows: HistoryRowRef[]): number {
  if (!Array.isArray(rows) || rows.length === 0) return -1;
  return rows[rows.length - 1].seq;
}

/** Number of rows inserted strictly before `index` in the new spine. */
export function insertedRowsBefore(changes: HistoryRowChanges, index: number): number {
  if (!changes || !Number.isSafeInteger(index) || index <= 0) return 0;
  let inserted = 0;
  for (const range of changes.inserted) {
    if (range.start >= index) continue;
    const overlap = range.start + range.count <= index ? range.count : index - range.start;
    if (overlap > 0) inserted += overlap;
  }
  return inserted;
}

/** List index of a row after `insertedBefore` rows were added above it. */
export function rowIndexAfterInsert(previousIndex: number, insertedBefore: number): number {
  const base = Number.isSafeInteger(previousIndex) && previousIndex > 0 ? previousIndex : 0;
  const added = Number.isSafeInteger(insertedBefore) && insertedBefore > 0 ? insertedBefore : 0;
  return base + added;
}

/**
 * Convert a `List` index to a data-source index.
 * Returns -1 when the index points at the fixed header / paging prefix.
 */
export function listToDataIndex(listIndex: number, prefix: number): number {
  if (!Number.isSafeInteger(listIndex) || !Number.isSafeInteger(prefix)) return -1;
  if (listIndex < prefix) return -1;
  return listIndex - prefix;
}

/**
 * Diff two ordered spines.
 *
 * Identity is `seq + kind`; `stamp` is the content revision. Unchanged keys keep
 * their component instance, so only the changed stamps and the inserted/removed
 * ranges are reported. Mixed add+remove (or a huge batch) asks for a reload:
 * patching both sides of one index in a single batch is not reliable in ArkUI.
 */
export function diffHistoryRows(previous: HistoryRowRef[], next: HistoryRowRef[]): HistoryRowChanges {
  const changes = emptyHistoryChanges();
  if (!Array.isArray(previous) || !Array.isArray(next)) return changes;
  const previousCount = previous.length;
  const nextCount = next.length;
  const shortest = previousCount < nextCount ? previousCount : nextCount;
  let prefix = 0;
  while (prefix < shortest && sameHistoryRow(previous[prefix], next[prefix])) prefix++;
  let suffix = 0;
  while (suffix < shortest - prefix &&
    sameHistoryRow(previous[previousCount - 1 - suffix], next[nextCount - 1 - suffix])) suffix++;
  const removedCount = previousCount - prefix - suffix;
  const insertedCount = nextCount - prefix - suffix;
  if (removedCount > 0) changes.removed.push({ start: prefix, count: removedCount });
  if (insertedCount > 0) changes.inserted.push({ start: prefix, count: insertedCount });
  for (let index = 0; index < prefix; index++) {
    if (previous[index].stamp !== next[index].stamp) changes.changed.push(index);
  }
  for (let offset = 0; offset < suffix; offset++) {
    const previousRow = previous[previousCount - suffix + offset];
    const nextIndex = nextCount - suffix + offset;
    if (previousRow.stamp !== next[nextIndex].stamp) changes.changed.push(nextIndex);
  }
  changes.changed.sort((left: number, right: number): number => left - right);
  if ((removedCount > 0 && insertedCount > 0) ||
    insertedCount > HISTORY_WINDOW_RELOAD_ROWS || removedCount > HISTORY_WINDOW_RELOAD_ROWS) {
    changes.reload = true;
  }
  return changes;
}

/**
 * Bounded LRU cache for materialized row objects.
 *
 * `LazyForEach#getData` is called for the visible window plus the framework's
 * preload area; rows outside that window are released by `retain`, so a long
 * history never keeps every `ChatRow` wrapper alive. History messages themselves
 * stay a single authoritative array in the page; only row wrappers are cached.
 */
export class HistoryRowCache<T> {
  private readonly entries: Map<string, T> = new Map<string, T>();
  private limit: number = HISTORY_WINDOW_MIN_ROWS;

  constructor(limit: number = HISTORY_WINDOW_MIN_ROWS) {
    this.limit = this.clamp(limit);
  }

  get limitValue(): number {
    return this.limit;
  }

  get size(): number {
    return this.entries.size;
  }

  setLimit(limit: number): void {
    this.limit = this.clamp(limit);
    this.evict();
  }

  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    // Touch: delete + re-insert makes Map iteration order the LRU order.
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  set(key: string, value: T): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    this.evict();
  }

  release(key: string): void {
    this.entries.delete(key);
  }

  /** Keep only the given keys (used after each scroll to free old windows). */
  retain(keys: string[]): void {
    const keep: Set<string> = new Set<string>(Array.isArray(keys) ? keys : []);
    const stale: string[] = [];
    for (const key of this.entries.keys()) {
      if (!keep.has(key)) stale.push(key);
    }
    for (const key of stale) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  private clamp(limit: number): number {
    if (!Number.isSafeInteger(limit) || limit <= 0) return HISTORY_WINDOW_MIN_ROWS;
    if (limit > HISTORY_WINDOW_MAX_ROWS) return HISTORY_WINDOW_MAX_ROWS;
    return limit;
  }

  private evict(): void {
    while (this.entries.size > this.limit) {
      let oldest = '';
      for (const key of this.entries.keys()) {
        oldest = key;
        break;
      }
      if (!oldest) return;
      this.entries.delete(oldest);
    }
  }
}

/**
 * Coalesce bursts of refresh requests into one notification per frame.
 *
 * A host/mux burst (or streamed tokens) may ask for a refresh many times inside
 * one frame; the callback runs once, after `delayMs`. `flushNow` is for the first
 * paint / upward paging, where the rows must exist before the scroll restore.
 */
export class HistoryNotifyScheduler {
  private timer: number = -1;
  private pending: boolean = false;
  private notify: () => void = (): void => {};
  private readonly delayMs: number;

  constructor(notify: () => void = (): void => {}, delayMs: number = HISTORY_WINDOW_NOTIFY_MS) {
    this.notify = notify;
    this.delayMs = Number.isSafeInteger(delayMs) && delayMs >= 0 ? delayMs : HISTORY_WINDOW_NOTIFY_MS;
  }

  bind(notify: () => void): void {
    this.notify = notify;
  }

  get waiting(): boolean {
    return this.pending;
  }

  /** Ask for one notification after the coalescing window. */
  request(): void {
    this.pending = true;
    if (this.timer !== -1) return;
    this.timer = setTimeout((): void => {
      this.timer = -1;
      this.flush();
    }, this.delayMs);
  }

  /** Publish a fresh page immediately, coalescing any scheduled notification. */
  flushNow(): void {
    this.pending = true;
    if (this.timer !== -1) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.flush();
  }

  cancel(): void {
    if (this.timer !== -1) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.pending = false;
  }

  private flush(): void {
    if (this.timer !== -1) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    if (!this.pending) return;
    this.pending = false;
    this.notify();
  }
}
