import { fileIo } from '@kit.CoreFileKit';
import { CacheCategoryUsage, CacheUsageSnapshot, HISTORY_CACHE_DIR, cacheCategoryLabel, cacheUsageTotals,
  tempCacheEntry } from './CacheUsageFormat';
import type { CacheKind } from './CacheUsageFormat';
import { clearImageCache, imageCacheUsage } from './ChatImages';

export interface CacheClearResult {
  bytes: number;
  entries: number;
}

// The history cache is owned by the local-history feature. That feature either
// registers a probe here or stores its files in <filesDir>/history-cache; until
// then the category is absent and the cleanup page hides it.
export interface HistoryCacheProbe {
  usage(filesDir: string): Promise<CacheClearResult>;
  clear(filesDir: string): Promise<CacheClearResult>;
}

let historyProbe: HistoryCacheProbe | undefined = undefined;

export function registerHistoryCacheProbe(probe?: HistoryCacheProbe): void {
  historyProbe = probe;
}

function emptyResult(): CacheClearResult {
  return { bytes: 0, entries: 0 };
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await fileIo.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function directoryUsage(path: string, depth: number): Promise<CacheClearResult> {
  const result = emptyResult();
  let names: string[] = [];
  try {
    names = await fileIo.listFile(path);
  } catch {
    return result;
  }
  for (const name of names) {
    const child = path + '/' + name;
    try {
      const stat = await fileIo.stat(child);
      if (stat.isDirectory()) {
        if (depth > 0) {
          const nested = await directoryUsage(child, depth - 1);
          result.bytes += nested.bytes;
          result.entries += nested.entries;
        }
      } else if (stat.isFile()) {
        result.bytes += stat.size;
        result.entries += 1;
      }
    } catch {
      // Files removed while scanning are simply not part of this snapshot.
    }
  }
  return result;
}

async function removeFile(path: string): Promise<number> {
  try {
    const stat = await fileIo.stat(path);
    if (!stat.isFile()) return 0;
    await fileIo.unlink(path);
    return stat.size;
  } catch {
    return 0;
  }
}

async function removeTree(path: string, depth: number): Promise<CacheClearResult> {
  const result = emptyResult();
  let names: string[] = [];
  try {
    names = await fileIo.listFile(path);
  } catch {
    return result;
  }
  for (const name of names) {
    const child = path + '/' + name;
    try {
      const stat = await fileIo.stat(child);
      if (stat.isDirectory()) {
        if (depth > 0) {
          const nested = await removeTree(child, depth - 1);
          result.bytes += nested.bytes;
          result.entries += nested.entries;
        }
        await fileIo.rmdir(child);
      } else {
        const removed = await removeFile(child);
        if (removed > 0) {
          result.bytes += removed;
          result.entries += 1;
        }
      }
    } catch {
      // The system may reclaim cache files at any time.
    }
  }
  return result;
}

async function tempUsage(cacheDir: string): Promise<CacheClearResult> {
  const result = emptyResult();
  let names: string[] = [];
  try {
    names = await fileIo.listFile(cacheDir);
  } catch {
    return result;
  }
  for (const name of names) {
    if (!tempCacheEntry(name)) continue;
    try {
      const stat = await fileIo.stat(cacheDir + '/' + name);
      if (!stat.isFile()) continue;
      result.bytes += stat.size;
      result.entries += 1;
    } catch {
      // Skip files that vanished between listing and stat.
    }
  }
  return result;
}

async function historyUsage(filesDir: string, problems: string[]): Promise<CacheCategoryUsage> {
  const probe = historyProbe;
  if (probe) {
    try {
      const usage = await probe.usage(filesDir);
      return { kind: 'history', label: cacheCategoryLabel('history'), bytes: usage.bytes,
        entries: usage.entries, available: true };
    } catch {
      problems.push('无法读取历史缓存。');
    }
  }
  const path = filesDir + '/' + HISTORY_CACHE_DIR;
  const available = await directoryExists(path);
  let usage = emptyResult();
  if (available) {
    try {
      usage = await directoryUsage(path, 3);
    } catch {
      problems.push('无法读取历史缓存。');
    }
  }
  return { kind: 'history', label: cacheCategoryLabel('history'), bytes: usage.bytes,
    entries: usage.entries, available: available };
}

export async function scanCacheUsage(cacheDir: string, filesDir: string): Promise<CacheUsageSnapshot> {
  const problems: string[] = [];
  const categories: CacheCategoryUsage[] = [];

  let images = emptyResult();
  try {
    const usage = await imageCacheUsage(cacheDir);
    images = { bytes: usage.bytes, entries: usage.entries };
  } catch {
    problems.push('无法读取图片缓存。');
  }
  categories.push({ kind: 'images', label: cacheCategoryLabel('images'), bytes: images.bytes,
    entries: images.entries, available: true });

  let temp = emptyResult();
  try {
    temp = await tempUsage(cacheDir);
  } catch {
    problems.push('无法读取临时文件缓存。');
  }
  categories.push({ kind: 'temp', label: cacheCategoryLabel('temp'), bytes: temp.bytes,
    entries: temp.entries, available: true });

  const history = await historyUsage(filesDir, problems);
  if (history.available) categories.push(history);

  const totals = cacheUsageTotals(categories);
  return { categories: categories, bytes: totals.bytes, entries: totals.entries,
    problems: problems, scannedAt: Date.now() };
}

export async function clearImages(cacheDir: string): Promise<CacheClearResult> {
  const usage = await clearImageCache(cacheDir);
  return { bytes: usage.bytes, entries: usage.entries };
}

export async function clearTemp(cacheDir: string): Promise<CacheClearResult> {
  const result = emptyResult();
  let names: string[] = [];
  try {
    names = await fileIo.listFile(cacheDir);
  } catch {
    return result;
  }
  for (const name of names) {
    if (!tempCacheEntry(name)) continue;
    const removed = await removeFile(cacheDir + '/' + name);
    if (removed > 0) {
      result.bytes += removed;
      result.entries += 1;
    }
  }
  return result;
}

export async function clearHistory(filesDir: string): Promise<CacheClearResult> {
  const probe = historyProbe;
  if (probe) return await probe.clear(filesDir);
  return await removeTree(filesDir + '/' + HISTORY_CACHE_DIR, 3);
}

export async function clearAll(cacheDir: string, filesDir: string): Promise<CacheClearResult> {
  const images = await clearImages(cacheDir);
  const temp = await clearTemp(cacheDir);
  const history = await clearHistory(filesDir);
  return { bytes: images.bytes + temp.bytes + history.bytes,
    entries: images.entries + temp.entries + history.entries };
}

export type CacheClearKind = CacheKind | 'all';
