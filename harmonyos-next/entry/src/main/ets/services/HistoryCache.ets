/*
 * Local conversation cache for the HarmonyOS client.
 *
 * This file is deliberately self-contained and free of ArkTS-only imports so the
 * cache key, schema, merge and trim rules can run in Node tests
 * (`tests/harmonyos-history-cache.test.js` erases the types and imports it).
 *
 * Scope: cache key + record schema + projection/compaction + merge + capacity.
 * Storage (files, throttling, index) lives in `HistoryCacheStore.ets`.
 */

export const HISTORY_CACHE_SCHEMA: number = 1;
/** Sessions kept across every connection on this device. */
export const HISTORY_CACHE_MAX_SESSIONS: number = 16;
/** Whole-cache budget in UTF-8 bytes. */
export const HISTORY_CACHE_MAX_TOTAL_BYTES: number = 4 * 1024 * 1024;
/** Per-session budget in UTF-8 bytes. */
export const HISTORY_CACHE_MAX_SESSION_BYTES: number = 192 * 1024;
/** Per-session event ceiling (the host page size is 40). */
export const HISTORY_CACHE_MAX_EVENTS: number = 160;
/** One event above this size is not worth caching (for example a huge tool result). */
export const HISTORY_CACHE_MAX_EVENT_BYTES: number = 48 * 1024;
/** Recent turns keep their tool/reasoning traces; older turns drop them. */
export const HISTORY_CACHE_TRACE_TURNS: number = 2;
/** Unused sessions expire after 30 days. */
export const HISTORY_CACHE_TTL_MS: number = 30 * 24 * 60 * 60 * 1000;
/** Refuse to parse an index file above this size. */
export const HISTORY_CACHE_INDEX_LIMIT: number = 256 * 1024;
export const HISTORY_CACHE_INDEX_FILE: string = 'index.json';

/** Minimal field set kept for a cached event. */
export interface HistoryCacheEventData {
  turn?: number;
  reason?: string;
  callId?: string;
  cwd?: string;
  text?: string;
  source?: Object;
  files?: Object[];
  usage?: Object;
  content?: Object[];
  message?: HistoryCacheMessage;
  name?: string;
  toolName?: string;
  arguments?: Object | string;
  args?: Object | string;
  input?: Object | string;
  error?: Object;
  ok?: boolean;
  isError?: boolean;
  result?: Object | string;
  output?: Object | string;
}

export interface HistoryCacheMessage {
  content?: Object[];
  source?: Object;
  text?: string;
}

export interface HistoryCacheEvent {
  type: string;
  seq: number;
  time?: number | string;
  data?: HistoryCacheEventData;
}

/** Shape accepted from `HistoryEntry.event` before projection. */
export interface HistoryCacheRawEvent {
  type: string;
  seq: number;
  time?: number | string;
  data?: Object;
}

export interface HistoryCacheEntry {
  scope: string;
  sessionId: string;
  hostId: string;
  file: string;
  bytes: number;
  updatedAt: number;
  usedAt: number;
  minSeq: number;
  maxSeq: number;
  hasMore: boolean;
}

export interface HistoryCacheIndex {
  schema: number;
  entries: HistoryCacheEntry[];
}

export interface HistoryCacheRecord {
  schema: number;
  scope: string;
  sessionId: string;
  hostId: string;
  updatedAt: number;
  minSeq: number;
  maxSeq: number;
  hasMore: boolean;
  events: HistoryCacheEvent[];
}

export interface HistoryCacheMerge {
  events: HistoryCacheEvent[];
  changed: boolean;
  /** The incoming page ended before the cached tail, so cached newer events survived. */
  retainedNewer: boolean;
}

export interface HistoryCacheTrim {
  events: HistoryCacheEvent[];
  minSeq: number;
  maxSeq: number;
  dropped: number;
}

export interface HistoryCachePrune {
  keep: HistoryCacheEntry[];
  drop: HistoryCacheEntry[];
}

interface RawEventMessage {
  content?: Object[];
  source?: Object;
  text?: string;
}

interface RawEventData {
  turn?: number;
  reason?: string;
  callId?: string;
  cwd?: string;
  text?: string;
  source?: Object;
  files?: Object[];
  usage?: Object;
  content?: Object[];
  message?: RawEventMessage;
  name?: string;
  toolName?: string;
  arguments?: Object | string;
  args?: Object | string;
  input?: Object | string;
  error?: Object;
  ok?: boolean;
  isError?: boolean;
  result?: Object | string;
  output?: Object | string;
}

interface BlockType {
  type?: string;
}

interface SourceKind {
  kind?: string;
}

const RENDER_EVENT_TYPES: Set<string> =
  new Set<string>(['user/message', 'assistant/message', 'turn/start', 'turn/end', 'working-directory/change']);
const TRACE_EVENT_TYPES: Set<string> = new Set<string>(['tool/call', 'tool/result']);
const TRACE_BLOCK_TYPES: Set<string> = new Set<string>(['thinking', 'reasoning', 'tool-call', 'tool-result']);

/* ------------------------------------------------------------------------- */
/* UTF-8 and SHA-256                                                          */
/* ------------------------------------------------------------------------- */

const SHA256_CONSTANTS: number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function utf8CodeUnits(text: string): number[] {
  const bytes: number[] = [];
  for (let index = 0; index < text.length; index++) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const low = text.charCodeAt(index + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        index++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

/** UTF-8 byte length, used for the cache budget so CJK text counts honestly. */
export function utf8Length(text: string): number {
  if (typeof text !== 'string' || !text) return 0;
  return utf8CodeUnits(text).length;
}

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function hex32(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0');
}

/**
 * SHA-256 of the UTF-8 encoding of `text`.
 *
 * Only used to build an opaque cache namespace from server address + token, so the
 * token never reaches a file name, index or log. It is not a security boundary.
 */
export function sha256Hex(text: string): string {
  const message = utf8CodeUnits(typeof text === 'string' ? text : '');
  const bitLength = message.length * 8;
  message.push(0x80);
  while (message.length % 64 !== 56) message.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength % 0x100000000;
  message.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff,
    (low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const schedule: number[] = new Array<number>(64);

  for (let offset = 0; offset < message.length; offset += 64) {
    for (let index = 0; index < 16; index++) {
      const at = offset + index * 4;
      schedule[index] = ((message[at] << 24) | (message[at + 1] << 16) | (message[at + 2] << 8) |
        message[at + 3]) >>> 0;
    }
    for (let index = 16; index < 64; index++) {
      const previous = schedule[index - 15];
      const recent = schedule[index - 2];
      const s0 = rotateRight(previous, 7) ^ rotateRight(previous, 18) ^ (previous >>> 3);
      const s1 = rotateRight(recent, 17) ^ rotateRight(recent, 19) ^ (recent >>> 10);
      schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index++) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + sum1 + choice + SHA256_CONSTANTS[index] + schedule[index]) >>> 0;
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sum0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return hex32(h0) + hex32(h1) + hex32(h2) + hex32(h3) + hex32(h4) + hex32(h5) + hex32(h6) + hex32(h7);
}

/* ------------------------------------------------------------------------- */
/* Cache key                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Stable, token-free namespace for one connection identity.
 * A different address or token produces a different scope; the token itself is
 * never stored.
 */
export function historyCacheScope(address: string, token: string): string {
  const server = typeof address === 'string' ? address.trim() : '';
  const credential = typeof token === 'string' ? token.trim() : '';
  if (!server || !credential) return '';
  return sha256Hex(server + '\n' + credential);
}

/** A verified computer can change transports without changing its authorization. */
export function authorizationScope(address: string, token: string, computerId?: string): string {
  const owner = computerId && /^[a-f0-9]{32}$/.test(computerId) ? 'computer:' + computerId : address;
  return historyCacheScope(owner, token);
}

/** File name inside the cache directory: opaque and unique per scope + session. */
export function historyCacheFile(scope: string, sessionId: string): string {
  if (!scope || typeof sessionId !== 'string' || !sessionId) return '';
  return sha256Hex(scope + '\n' + sessionId).slice(0, 40) + '.json';
}

/* ------------------------------------------------------------------------- */
/* Projection and compaction                                                  */
/* ------------------------------------------------------------------------- */

function readSourceKind(event: HistoryCacheRawEvent): string {
  if (!event || event.data === undefined) return '';
  const data = event.data as RawEventData;
  const direct = data.source === undefined ? undefined : data.source as SourceKind;
  if (direct && typeof direct.kind === 'string') return direct.kind;
  const nested = data.message === undefined || data.message.source === undefined ? undefined :
    data.message.source as SourceKind;
  return nested && typeof nested.kind === 'string' ? nested.kind : '';
}

/**
 * First index whose trace content must be kept. Older events drop tool calls and
 * reasoning blocks, which keeps the cache small without touching the visible text.
 */
export function traceBoundary(events: HistoryCacheRawEvent[]): number {
  let turns = 0;
  let prompts = 0;
  let turnStart = -1;
  let promptStart = -1;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (!event) continue;
    if (event.type === 'turn/start') {
      turns += 1;
      if (turns === HISTORY_CACHE_TRACE_TURNS) {
        turnStart = index;
        break;
      }
    }
    if (event.type === 'user/message') {
      const kind = readSourceKind(event);
      if (!kind || kind === 'user') {
        prompts += 1;
        if (prompts === HISTORY_CACHE_TRACE_TURNS) promptStart = index;
      }
    }
  }
  if (turnStart >= 0) return turnStart;
  return promptStart >= 0 ? promptStart : 0;
}

function stripTraces(content?: Object[]): Object[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const kept: Object[] = [];
  for (const block of content) {
    if (block === null || block === undefined) continue;
    const type = (block as BlockType).type;
    if (typeof type === 'string' && TRACE_BLOCK_TYPES.has(type)) continue;
    kept.push(block);
  }
  return kept;
}

function projectMessage(message: RawEventMessage | undefined, keepTrace: boolean): HistoryCacheMessage | undefined {
  if (!message) return undefined;
  const projected: HistoryCacheMessage = {};
  if (message.content !== undefined) {
    const content = keepTrace ? message.content : stripTraces(message.content);
    if (content !== undefined) projected.content = content;
  }
  if (message.source !== undefined) projected.source = message.source;
  if (typeof message.text === 'string') projected.text = message.text;
  return projected;
}

function projectEvent(event: HistoryCacheRawEvent, keepTrace: boolean): HistoryCacheEvent | undefined {
  if (!event || typeof event.type !== 'string' || !event.type) return undefined;
  if (!Number.isSafeInteger(event.seq) || event.seq < 0) return undefined;
  const render = RENDER_EVENT_TYPES.has(event.type);
  const trace = TRACE_EVENT_TYPES.has(event.type);
  if (!render && !(trace && keepTrace)) return undefined;
  const data = event.data === undefined ? undefined : event.data as RawEventData;
  const projectedData: HistoryCacheEventData = {};
  if (data !== undefined) {
    if (data.turn !== undefined && Number.isSafeInteger(data.turn)) projectedData.turn = data.turn;
    if (typeof data.reason === 'string') projectedData.reason = data.reason;
    if (typeof data.callId === 'string') projectedData.callId = data.callId;
    if (typeof data.cwd === 'string') projectedData.cwd = data.cwd;
    if (typeof data.text === 'string') projectedData.text = data.text;
    if (data.source !== undefined) projectedData.source = data.source;
    if (Array.isArray(data.files)) projectedData.files = data.files;
    if (data.usage !== undefined) projectedData.usage = data.usage;
    if (Array.isArray(data.content)) {
      const content = keepTrace ? data.content : stripTraces(data.content);
      if (content !== undefined) projectedData.content = content;
    }
    const message = projectMessage(data.message, keepTrace);
    if (message !== undefined) projectedData.message = message;
    if (typeof data.name === 'string') projectedData.name = data.name;
    if (typeof data.toolName === 'string') projectedData.toolName = data.toolName;
    if (typeof data.arguments === 'string' || (data.arguments !== undefined && typeof data.arguments === 'object')) {
      projectedData.arguments = data.arguments;
    }
    if (typeof data.args === 'string' || (data.args !== undefined && typeof data.args === 'object')) {
      projectedData.args = data.args;
    }
    if (typeof data.input === 'string' || (data.input !== undefined && typeof data.input === 'object')) {
      projectedData.input = data.input;
    }
    if (data.error !== undefined) projectedData.error = data.error;
    if (typeof data.ok === 'boolean') projectedData.ok = data.ok;
    if (typeof data.isError === 'boolean') projectedData.isError = data.isError;
    if (typeof data.result === 'string' || (data.result !== undefined && typeof data.result === 'object')) {
      projectedData.result = data.result;
    }
    if (typeof data.output === 'string' || (data.output !== undefined && typeof data.output === 'object')) {
      projectedData.output = data.output;
    }
  }
  const projected: HistoryCacheEvent = { type: event.type, seq: event.seq };
  if (typeof event.time === 'number' || typeof event.time === 'string') projected.time = event.time;
  projected.data = projectedData;
  return projected;
}

export function eventBytes(event: HistoryCacheEvent): number {
  try {
    return utf8Length(JSON.stringify(event));
  } catch (error) {
    return HISTORY_CACHE_MAX_EVENT_BYTES + 1;
  }
}

function validCachedEvent(event: HistoryCacheEvent): boolean {
  if (!event || typeof event.type !== 'string' || !event.type || event.type.length > 160) return false;
  return Number.isSafeInteger(event.seq) && event.seq >= 0;
}

function sortAndDedupe(events: HistoryCacheEvent[]): HistoryCacheEvent[] {
  const bySeq = new Map<number, HistoryCacheEvent>();
  for (const event of events) {
    if (validCachedEvent(event)) bySeq.set(event.seq, event);
  }
  return Array.from(bySeq.values()).sort((left, right) => left.seq - right.seq);
}

/**
 * Keep only render-relevant event types and their minimal fields. Recent turns
 * keep trace blocks so the plan/reasoning panels can still be rebuilt offline.
 */
export function compactHistory(events: HistoryCacheRawEvent[]): HistoryCacheEvent[] {
  if (!Array.isArray(events) || !events.length) return [];
  const boundary = traceBoundary(events);
  const compacted: HistoryCacheEvent[] = [];
  for (let index = 0; index < events.length; index++) {
    const projected = projectEvent(events[index], index >= boundary);
    if (!projected) continue;
    if (eventBytes(projected) > HISTORY_CACHE_MAX_EVENT_BYTES) continue;
    compacted.push(projected);
  }
  return sortAndDedupe(compacted);
}

/* ------------------------------------------------------------------------- */
/* Merge                                                                      */
/* ------------------------------------------------------------------------- */

function signature(event: HistoryCacheEvent): string {
  try {
    return JSON.stringify([event.seq, event.type, event.data]);
  } catch (error) {
    return '';
  }
}

/**
 * Merge a host page into the cached tail.
 *
 * Host entries win on the same seq, but cached entries outside the incoming range
 * are retained: a stale/older host response must never shrink what the UI shows.
 */
export function mergeHistory(cached: HistoryCacheEvent[], fresh: HistoryCacheEvent[]): HistoryCacheMerge {
  const bySeq = new Map<number, HistoryCacheEvent>();
  let cachedMax = -1;
  for (const event of cached) {
    if (!validCachedEvent(event)) continue;
    bySeq.set(event.seq, event);
    if (event.seq > cachedMax) cachedMax = event.seq;
  }
  let changed = false;
  let freshMax = -1;
  let freshCount = 0;
  for (const event of fresh) {
    if (!validCachedEvent(event)) continue;
    freshCount += 1;
    if (event.seq > freshMax) freshMax = event.seq;
    const previous = bySeq.get(event.seq);
    if (previous === undefined || signature(previous) !== signature(event)) changed = true;
    bySeq.set(event.seq, event);
  }
  const events = Array.from(bySeq.values()).sort((left, right) => left.seq - right.seq);
  return { events: events, changed: changed, retainedNewer: freshCount > 0 && cachedMax > freshMax };
}

/* ------------------------------------------------------------------------- */
/* Capacity                                                                   */
/* ------------------------------------------------------------------------- */

/** Keep the newest events within the per-session budget. */
export function trimHistory(events: HistoryCacheEvent[],
  maxBytes: number = HISTORY_CACHE_MAX_SESSION_BYTES,
  maxEvents: number = HISTORY_CACHE_MAX_EVENTS): HistoryCacheTrim {
  const ordered = sortAndDedupe(events);
  const kept: HistoryCacheEvent[] = [];
  let bytes = 0;
  for (let index = ordered.length - 1; index >= 0; index--) {
    const event = ordered[index];
    const size = eventBytes(event) + 1;
    if (kept.length > 0 && (bytes + size > maxBytes || kept.length >= maxEvents)) break;
    kept.push(event);
    bytes += size;
  }
  kept.reverse();
  return {
    events: kept,
    minSeq: kept.length ? kept[0].seq : -1,
    maxSeq: kept.length ? kept[kept.length - 1].seq : -1,
    dropped: ordered.length - kept.length,
  };
}

function validByteCount(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= HISTORY_CACHE_MAX_SESSION_BYTES * 4;
}

function validTime(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function readEntry(raw: HistoryCacheEntry, now: number): HistoryCacheEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  if (typeof raw.scope !== 'string' || !/^[a-f0-9]{64}$/.test(raw.scope)) return undefined;
  if (typeof raw.sessionId !== 'string' || !raw.sessionId || raw.sessionId.length > 256) return undefined;
  if (typeof raw.hostId !== 'string' || raw.hostId.length > 128) return undefined;
  if (typeof raw.file !== 'string' || !/^[a-f0-9]{40}\.json$/.test(raw.file)) return undefined;
  if (!validByteCount(raw.bytes) || !validTime(raw.updatedAt) || !validTime(raw.usedAt)) return undefined;
  if (now - raw.usedAt > HISTORY_CACHE_TTL_MS) return undefined;
  return {
    scope: raw.scope,
    sessionId: raw.sessionId,
    hostId: raw.hostId,
    file: raw.file,
    bytes: raw.bytes,
    updatedAt: raw.updatedAt,
    usedAt: raw.usedAt,
    minSeq: Number.isSafeInteger(raw.minSeq) ? raw.minSeq : 0,
    maxSeq: Number.isSafeInteger(raw.maxSeq) ? raw.maxSeq : 0,
    hasMore: raw.hasMore === true,
  };
}

export function readHistoryCacheIndex(text: string, now: number): HistoryCacheEntry[] {
  if (typeof text !== 'string' || !text) return [];
  let parsed: HistoryCacheIndex;
  try {
    parsed = JSON.parse(text) as HistoryCacheIndex;
  } catch (error) {
    return [];
  }
  if (!parsed || parsed.schema !== HISTORY_CACHE_SCHEMA || !Array.isArray(parsed.entries)) return [];
  const entries: HistoryCacheEntry[] = [];
  const seen: Set<string> = new Set<string>();
  for (const raw of parsed.entries) {
    const entry = readEntry(raw, now);
    if (!entry) continue;
    const key = entry.scope + '\n' + entry.sessionId;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return entries;
}

/**
 * LRU + 30-day TTL pruning. The record just written (`protectedFile`) is kept even
 * when it is the oldest one, so a save cannot delete itself.
 */
export function pruneHistoryIndex(entries: HistoryCacheEntry[], protectedFile: string, now: number): HistoryCachePrune {
  const keep: HistoryCacheEntry[] = [];
  const drop: HistoryCacheEntry[] = [];
  let bytes = 0;
  let protectedEntry: HistoryCacheEntry | undefined = undefined;
  for (const entry of entries) {
    if (protectedFile && entry.file === protectedFile) {
      protectedEntry = entry;
      break;
    }
  }
  if (protectedEntry) {
    keep.push(protectedEntry);
    bytes += protectedEntry.bytes;
  }
  const rest = entries.filter(entry => protectedEntry === undefined || entry.file !== protectedEntry.file)
    .sort((left, right) => right.usedAt - left.usedAt);
  for (const entry of rest) {
    if (now - entry.usedAt > HISTORY_CACHE_TTL_MS) {
      drop.push(entry);
      continue;
    }
    if (keep.length >= HISTORY_CACHE_MAX_SESSIONS || bytes + entry.bytes > HISTORY_CACHE_MAX_TOTAL_BYTES) {
      drop.push(entry);
      continue;
    }
    keep.push(entry);
    bytes += entry.bytes;
  }
  return { keep: keep, drop: drop };
}

/* ------------------------------------------------------------------------- */
/* Record (de)serialization                                                   */
/* ------------------------------------------------------------------------- */

export function readHistoryCacheRecord(text: string, scope: string, sessionId: string): HistoryCacheRecord | undefined {
  if (typeof text !== 'string' || !text || !scope || !sessionId) return undefined;
  let parsed: HistoryCacheRecord;
  try {
    parsed = JSON.parse(text) as HistoryCacheRecord;
  } catch (error) {
    return undefined;
  }
  if (!parsed || parsed.schema !== HISTORY_CACHE_SCHEMA) return undefined;
  if (parsed.scope !== scope || parsed.sessionId !== sessionId) return undefined;
  if (!Array.isArray(parsed.events)) return undefined;
  const events: HistoryCacheEvent[] = [];
  for (const event of parsed.events) {
    if (!validCachedEvent(event)) continue;
    if (eventBytes(event) > HISTORY_CACHE_MAX_EVENT_BYTES) continue;
    events.push(event);
  }
  const ordered = sortAndDedupe(events);
  if (!ordered.length) return undefined;
  return {
    schema: HISTORY_CACHE_SCHEMA,
    scope: parsed.scope,
    sessionId: parsed.sessionId,
    hostId: typeof parsed.hostId === 'string' ? parsed.hostId.slice(0, 128) : '',
    updatedAt: validTime(parsed.updatedAt) ? parsed.updatedAt : 0,
    minSeq: ordered[0].seq,
    maxSeq: ordered[ordered.length - 1].seq,
    hasMore: parsed.hasMore === true,
    events: ordered,
  };
}

export function serializeHistoryCacheIndex(index: HistoryCacheIndex): string {
  return JSON.stringify(index);
}
