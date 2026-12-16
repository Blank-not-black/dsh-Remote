import { fileIo } from '@kit.CoreFileKit';
import { CacheCategoryUsage, CacheUsageSnapshot, cacheCategoryLabel, cacheUsageTotals,
  tempCacheEntry } from './CacheUsageFormat';
import type { CacheKind, CacheUsageTotals } from './CacheUsageFormat';
import { clearImageCache, imageCacheUsage } from './ChatImages';
import type { HistoryCacheStore } from './HistoryCacheStore';

export type CacheClearResult = CacheUsageTotals;

function emptyResult(): CacheClearResult {
  return { bytes: 0, entries: 0 };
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

export async function scanCacheUsage(cacheDir: string, historyCache?: HistoryCacheStore): Promise<CacheUsageSnapshot> {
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

  if (historyCache) {
    let history = emptyResult();
    try {
      history = historyCache.usage();
    } catch {
      problems.push('无法读取历史缓存。');
    }
    categories.push({ kind: 'history', label: cacheCategoryLabel('history'), bytes: history.bytes,
      entries: history.entries, available: true });
  }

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

export function clearHistory(historyCache?: HistoryCacheStore): CacheClearResult {
  return historyCache?.clear() ?? emptyResult();
}

export async function clearAll(cacheDir: string, historyCache?: HistoryCacheStore): Promise<CacheClearResult> {
  let history = emptyResult();
  let historyFailed = false;
  try {
    history = clearHistory(historyCache);
  } catch {
    historyFailed = true;
  }
  const images = await clearImages(cacheDir);
  const temp = await clearTemp(cacheDir);
  if (historyFailed) throw new Error('无法清理历史缓存。');
  return { bytes: images.bytes + temp.bytes + history.bytes,
    entries: images.entries + temp.entries + history.entries };
}

export type CacheClearKind = CacheKind | 'all';
