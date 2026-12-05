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
