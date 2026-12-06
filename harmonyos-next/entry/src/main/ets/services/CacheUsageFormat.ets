export type CacheKind = 'images' | 'history' | 'temp';

export const IMAGE_CACHE_DIR = 'chat-images';
export const HISTORY_CACHE_DIR = 'history-cache';
export const IMAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
export const IMAGE_CACHE_MAX_ENTRIES = 200;
export const IMAGE_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface CacheCategoryUsage {
  kind: CacheKind;
  label: string;
  bytes: number;
  entries: number;
  available: boolean;
}

export interface CacheUsageSnapshot {
  categories: CacheCategoryUsage[];
  bytes: number;
  entries: number;
  problems: string[];
  scannedAt: number;
}

export interface CacheFileEntry {
  name: string;
  bytes: number;
  mtime: number;
}

export interface CacheTrimLimits {
  bytes: number;
  entries: number;
  maxAgeMs: number;
}

export interface CacheUsageTotals {
  bytes: number;
  entries: number;
}

export function cacheCategoryLabel(kind: CacheKind): string {
  if (kind === 'images') return '图片缓存';
  if (kind === 'history') return '历史缓存';
  return '临时文件';
}

export function formatCacheSize(bytes: number): string {
  const value = Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MB';
  return (value / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

export function cacheClearText(entries: number, bytes: number): string {
  const count = Number.isSafeInteger(entries) && entries > 0 ? entries : 0;
  if (!count) return '没有可清理的内容。';
  return '已清理 ' + count + ' 项，释放 ' + formatCacheSize(bytes) + '。';
}

export function tempCacheEntry(name: string): boolean {
  return typeof name === 'string' &&
    /^(?:host-(?:file|upload)|session-export)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name);
}

export function cacheImageFileName(attachmentId: string): string {
  if (typeof attachmentId !== 'string') return '';
  const match = /^(?:sha256:)?([a-f0-9]{64})$/.exec(attachmentId);
  return match ? match[1] + '.img' : '';
}

export function cacheTrimPlan(files: CacheFileEntry[], limits: CacheTrimLimits, now: number): string[] {
  const remove: string[] = [];
  const kept: CacheFileEntry[] = [];
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || !file.name) continue;
    const bytes = Number.isSafeInteger(file.bytes) && file.bytes > 0 ? file.bytes : 0;
    const mtime = Number.isSafeInteger(file.mtime) && file.mtime > 0 ? file.mtime : 0;
    const entry: CacheFileEntry = { name: file.name, bytes: bytes, mtime: mtime };
    if (limits.maxAgeMs > 0 && now - entry.mtime > limits.maxAgeMs) remove.push(entry.name);
    else kept.push(entry);
  }
  kept.sort((left: CacheFileEntry, right: CacheFileEntry) => right.mtime - left.mtime);
  let bytes = 0;
  let entries = 0;
  for (const file of kept) {
    if (entries + 1 > limits.entries || bytes + file.bytes > limits.bytes) remove.push(file.name);
    else {
      entries += 1;
      bytes += file.bytes;
    }
  }
  return remove;
}

export function cacheUsageTotals(categories: CacheCategoryUsage[]): CacheUsageTotals {
  let bytes = 0;
  let entries = 0;
  for (const row of categories) {
    bytes += row.bytes;
    entries += row.entries;
  }
  return { bytes: bytes, entries: entries };
}

/* ------------------------------------------------------------------------- */
/* Host-scoped image cache                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Hex characters in one host's directory name. The literal in
 * `imageCacheHostDirectoryName` must stay in sync; tests tie the validator to
 * `hostCacheKey` output so drift fails the suite.
 */
export const HOST_IMAGE_CACHE_KEY_CHARS: number = 24;

/** Longest host id accepted by `hostCacheKey`; longer ids degrade to no cache. */
const HOST_CACHE_KEY_MAX_ID_CHARS: number = 128;

/** One migration pass performs at most this many steps; the rest retry later. */
export const IMAGE_CACHE_MIGRATION_MAX_STEPS: number = 1000;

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

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function hex32(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0');
}

/**
 * SHA-256 of the UTF-8 encoding of `text`.
 *
 * Only used to derive opaque cache directory names, so no address, token or
 * note ever reaches a file name. Not a security boundary. Implemented locally
 * (same approach as `services/HistoryCache.ets`) so this module imports
 * nothing and Node tests can execute it after type stripping.
 */
export function cacheSha256Hex(text: string): string {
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

/**
 * Filesystem-safe, stable and opaque directory name for one saved host.
 * The host id is hashed behind a fixed domain label, so a directory name
 * never contains an address, token or note. Empty, over-long or
 * control-character ids return '' and callers simply skip caching.
 */
export function hostCacheKey(hostId: string): string {
  if (typeof hostId !== 'string') return '';
  const value = hostId.trim();
  if (!value || value.length > HOST_CACHE_KEY_MAX_ID_CHARS || /[\x00-\x1f\x7f]/.test(value)) return '';
  return cacheSha256Hex('dsh-remote/chat-images/host\n' + value).slice(0, HOST_IMAGE_CACHE_KEY_CHARS);
}

/** Recognizes directory names produced by `hostCacheKey`. */
export function imageCacheHostDirectoryName(name: string): boolean {
  return typeof name === 'string' && /^[a-f0-9]{24}$/.test(name);
}

/** Recognizes file names written by the image cache: `<64 hex>.img`. */
export function imageCacheEntryName(name: string): boolean {
  if (typeof name !== 'string' || !name.endsWith('.img')) return false;
  return cacheImageFileName(name.slice(0, name.length - 4)) === name;
}

/** `<cacheDir>/chat-images/<hostKey>`; invalid input yields '' and never a path. */
export function imageCacheDirectoryFor(cacheDir: string, hostKey: string): string {
  if (typeof cacheDir !== 'string' || !cacheDir || !imageCacheHostDirectoryName(hostKey)) return '';
  return cacheDir + '/' + IMAGE_CACHE_DIR + '/' + hostKey;
}

export type ImageCacheMigrationAction = 'move' | 'drop';

export interface ImageCacheMigrationStep {
  name: string;
  target: string;
  action: ImageCacheMigrationAction;
}

export interface ImageCacheMigrationPlan {
  steps: ImageCacheMigrationStep[];
  /** Valid legacy files deferred by the step cap; retried on a later pass. */
  pending: number;
  /** Flat names that are not cache files; they are left untouched. */
  ignored: number;
}

/**
 * Plan for moving `<cacheDir>/chat-images/*.img` leftovers of the old flat
 * layout into one host directory. `move` renames the file (atomic per file);
 * `drop` unlinks the legacy copy because the host directory already holds the
 * same content-addressed name. Pure data: the caller performs the IO and may
 * rerun the plan after failures or partial passes.
 */
export function imageCacheMigrationPlan(cacheDir: string, hostKey: string, legacyNames: string[],
  hostNames: string[]): ImageCacheMigrationPlan {
  const plan: ImageCacheMigrationPlan = { steps: [], pending: 0, ignored: 0 };
  const directory = imageCacheDirectoryFor(cacheDir, hostKey);
  if (!directory) return plan;
  const present: Set<string> = new Set<string>();
  for (const name of hostNames) {
    if (typeof name === 'string') present.add(name);
  }
  const seen: Set<string> = new Set<string>();
  for (const name of legacyNames) {
    if (typeof name !== 'string' || seen.has(name)) continue;
    seen.add(name);
    if (!imageCacheEntryName(name)) {
      plan.ignored += 1;
      continue;
    }
    if (plan.steps.length >= IMAGE_CACHE_MIGRATION_MAX_STEPS) {
      plan.pending += 1;
      continue;
    }
    plan.steps.push({ name: name, target: directory + '/' + name,
      action: present.has(name) ? 'drop' : 'move' });
  }
  return plan;
}

/** Trim plan for one host directory under the global image cache limits. */
export function imageCacheTrimPlan(files: CacheFileEntry[], now: number): string[] {
  const limits: CacheTrimLimits = { bytes: IMAGE_CACHE_MAX_BYTES, entries: IMAGE_CACHE_MAX_ENTRIES,
    maxAgeMs: IMAGE_CACHE_MAX_AGE_MS };
  return cacheTrimPlan(files, limits, now);
}
