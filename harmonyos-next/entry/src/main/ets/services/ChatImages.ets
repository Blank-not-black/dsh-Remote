import { fileIo, fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { DraftImage, ImageReference, MAX_DRAFT_IMAGE_BYTES, MAX_VIEW_IMAGE_BYTES, imageBytes, imageFormat,
  imageName } from './ChatImageFormat';
import { CacheFileEntry, IMAGE_CACHE_DIR, cacheImageFileName, imageCacheDirectoryFor, imageCacheEntryName,
  imageCacheHostDirectoryName, imageCacheMigrationPlan, imageCacheTrimPlan } from './CacheUsageFormat';

const MAX_SIDE = 8192;
const MAX_PIXELS = 24 * 1024 * 1024;
const PREVIEW_SIDE = 1600;

function sourceFor(bytes: Uint8Array): image.ImageSource {
  const stable = new Uint8Array(bytes);
  const source = image.createImageSource(stable.buffer as ArrayBuffer);
  if (!source) throw new Error('无法打开图片。');
  return source;
}

function safeSize(info: image.ImageInfo): image.Size {
  const size = info.size;
  if (!size.width || !size.height || size.width > MAX_SIDE || size.height > MAX_SIDE ||
    size.width * size.height > MAX_PIXELS) throw new Error('图片像素尺寸超出限制。');
  return size;
}

export async function readDraftImage(uri: string, remaining: number): Promise<DraftImage> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  let bytes: Uint8Array;
  try {
    const stat = await fileIo.stat(file.fd);
    if (!stat.isFile() || stat.size <= 0) throw new Error('无法读取所选图片。');
    if (stat.size > Math.min(MAX_DRAFT_IMAGE_BYTES, remaining)) throw new Error('附件总大小最多 2 MiB。');
    bytes = new Uint8Array(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const buffer = new ArrayBuffer(bytes.length - offset);
      const count = await fileIo.read(file.fd, buffer, { offset: offset });
      if (count <= 0 || count > buffer.byteLength) throw new Error('所选图片在读取时发生了变化。');
      bytes.set(new Uint8Array(buffer, 0, count), offset);
      offset += count;
    }
  } finally {
    await fileIo.close(file.fd);
  }
  const mediaType = imageFormat(bytes);
  if (!mediaType) throw new Error('请选择 PNG、JPEG、GIF 或 WebP 图片。');
  const source = sourceFor(bytes);
  try {
    safeSize(await source.getImageInfo());
  } finally {
    await source.release();
  }
  return { id: util.generateRandomUUID(), name: imageName(new fileUri.FileUri(uri).name), size: bytes.length,
    mediaType: mediaType, data: new util.Base64Helper().encodeToStringSync(bytes) };
}

export async function previewChatImage(data: string, mediaType?: string, expectedBytes?: number): Promise<image.PixelMap> {
  const size = imageBytes(data);
  if (!size || (expectedBytes !== undefined && size !== expectedBytes)) throw new Error('图片大小无效。');
  const bytes = new util.Base64Helper().decodeSync(data);
  if (bytes.length !== size) throw new Error('图片大小无效。');
  return previewImageBytes(bytes, mediaType);
}

export async function previewImageBytes(bytes: Uint8Array, mediaType?: string): Promise<image.PixelMap> {
  const format = imageFormat(bytes);
  if (!format || (mediaType !== undefined && mediaType !== format)) {
    throw new Error('图片格式无效。');
  }
  const source = sourceFor(bytes);
  try {
    const dimensions = safeSize(await source.getImageInfo());
    const scale = Math.min(1, PREVIEW_SIDE / Math.max(dimensions.width, dimensions.height));
    return await source.createPixelMap({ desiredSize: { width: Math.max(1, Math.round(dimensions.width * scale)),
      height: Math.max(1, Math.round(dimensions.height * scale)) } });
  } finally {
    await source.release();
  }
}

// Conversation images are content-addressed by their attachment ID and, since
// the host-scoped layout, live under <cacheDir>/chat-images/<hostKey>. The
// cache lives in the application cache directory that the system may reclaim
// at any time, so every operation below is optional and best effort.
export interface ImageCacheUsage {
  bytes: number;
  entries: number;
}

/** Flat directory that held every host's images before host scoping. */
function imageCacheDirectory(cacheDir: string): string {
  return cacheDir + '/' + IMAGE_CACHE_DIR;
}

function imageCacheHostDirectory(cacheDir: string, hostKey: string): string {
  return imageCacheDirectoryFor(cacheDir, hostKey);
}

async function listCacheNames(path: string): Promise<string[]> {
  if (!path) return [];
  try {
    return await fileIo.listFile(path);
  } catch {
    // A missing or reclaimed directory behaves like an empty one.
    return [];
  }
}

/** Cache file rows of one directory; foreign names are never accounted. */
async function imageCacheEntries(directory: string): Promise<CacheFileEntry[]> {
  const rows: CacheFileEntry[] = [];
  if (!directory) return rows;
  const names = await listCacheNames(directory);
  for (const name of names) {
    if (!imageCacheEntryName(name)) continue;
    try {
      const stat = await fileIo.stat(directory + '/' + name);
      if (!stat.isFile() || stat.size <= 0) continue;
      rows.push({ name: name, bytes: stat.size, mtime: stat.mtime });
    } catch {
      // A file reclaimed by the system does not need accounting.
    }
  }
  return rows;
}

/** Host directory names currently present under the image cache root. */
async function imageCacheHostDirectories(cacheDir: string): Promise<string[]> {
  if (!cacheDir) return [];
  const names = await listCacheNames(imageCacheDirectory(cacheDir));
  const directories: string[] = [];
  for (const name of names) {
    if (!imageCacheHostDirectoryName(name)) continue;
    try {
      const stat = await fileIo.stat(imageCacheDirectory(cacheDir) + '/' + name);
      if (stat.isDirectory()) directories.push(name);
    } catch {
      // Vanished between listing and stat.
    }
  }
  return directories;
}

/** Every directory that may hold image cache files: the flat root and hosts. */
async function imageCacheScopes(cacheDir: string): Promise<string[]> {
  const scopes: string[] = [];
  if (!cacheDir) return scopes;
  scopes.push(imageCacheDirectory(cacheDir));
  for (const hostKey of await imageCacheHostDirectories(cacheDir)) {
    scopes.push(imageCacheHostDirectory(cacheDir, hostKey));
  }
  return scopes;
}

/** Total image cache usage across every host directory and flat leftovers. */
export async function imageCacheUsage(cacheDir: string): Promise<ImageCacheUsage> {
  const rows: CacheFileEntry[] = [];
  try {
    for (const directory of await imageCacheScopes(cacheDir)) {
      const nested = await imageCacheEntries(directory);
      for (const row of nested) rows.push(row);
    }
  } catch {
    // An unreadable scope simply does not count.
  }
  let bytes = 0;
  for (const row of rows) bytes += row.bytes;
  return { bytes: bytes, entries: rows.length };
}

/** Reclaim every image cache file (all hosts and flat leftovers). */
export async function clearImageCache(cacheDir: string): Promise<ImageCacheUsage> {
  let bytes = 0;
  let entries = 0;
  try {
    for (const directory of await imageCacheScopes(cacheDir)) {
      for (const row of await imageCacheEntries(directory)) {
        try {
          await fileIo.unlink(directory + '/' + row.name);
          bytes += row.bytes;
          entries += 1;
        } catch {
          // The system may have reclaimed the file since it was listed.
        }
      }
    }
    for (const hostKey of await imageCacheHostDirectories(cacheDir)) {
      try {
        await fileIo.rmdir(imageCacheHostDirectory(cacheDir, hostKey));
      } catch {
        // Foreign files may keep the directory around; its images are gone.
      }
    }
  } catch {
    // Best effort; the cleanup page reports what was reclaimed.
  }
  return { bytes: bytes, entries: entries };
}

async function readCacheBytes(path: string, size: number): Promise<Uint8Array> {
  const file = await fileIo.open(path, fileIo.OpenMode.READ_ONLY);
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (offset < bytes.length) {
      const buffer = new ArrayBuffer(bytes.length - offset);
      const count = await fileIo.read(file.fd, buffer, { offset: offset });
      if (count <= 0 || count > buffer.byteLength) throw new Error('图片缓存不完整。');
      bytes.set(new Uint8Array(buffer, 0, count), offset);
      offset += count;
    }
    return bytes;
  } finally {
    await fileIo.close(file.fd);
  }
}

async function removeCachedImage(directory: string, name: string): Promise<void> {
  try {
    await fileIo.unlink(directory + '/' + name);
  } catch {
    // Removing a stale cache entry is best effort.
  }
}

/**
 * Read the cached copy of one attachment from the given host's directory.
 * A vanished or unreadable entry returns `undefined`, so the caller falls
 * back to fetching the image from the host.
 */
export async function readHostCachedImage(cacheDir: string, hostKey: string,
  attachment: ImageReference): Promise<Uint8Array | undefined> {
  scheduleLegacyImageMigration(cacheDir, hostKey);
  const name = cacheImageFileName(attachment.attachmentId);
  const directory = imageCacheHostDirectory(cacheDir, hostKey);
  if (!directory || !name) return undefined;
  const path = directory + '/' + name;
  try {
    const stat = await fileIo.stat(path);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_VIEW_IMAGE_BYTES) {
      await removeCachedImage(directory, name);
      return undefined;
    }
    if (attachment.bytes !== undefined && stat.size !== attachment.bytes) {
      await removeCachedImage(directory, name);
      return undefined;
    }
    const bytes = await readCacheBytes(path, stat.size);
    const format = imageFormat(bytes);
    if (!format || (attachment.mediaType !== undefined && attachment.mediaType !== format)) {
      await removeCachedImage(directory, name);
      return undefined;
    }
    return bytes;
  } catch {
    // A file disappearing mid-read (trim, clear or system reclaim) is a miss.
    return undefined;
  }
}

async function pruneHostImageCache(cacheDir: string, hostKey: string): Promise<void> {
  const directory = imageCacheHostDirectory(cacheDir, hostKey);
  if (!directory) return;
  const rows = await imageCacheEntries(directory);
  for (const name of imageCacheTrimPlan(rows, Date.now())) await removeCachedImage(directory, name);
}

// Cache writes are best effort: a full disk or a reclaimed cache directory must
// never stop an image from being displayed. New files only ever land in the
// calling host's directory; the flat root receives nothing.
export async function rememberHostChatImage(cacheDir: string, hostKey: string, attachment: ImageReference,
  data: string): Promise<void> {
  try {
    const name = cacheImageFileName(attachment.attachmentId);
    const size = imageBytes(data);
    const directory = imageCacheHostDirectory(cacheDir, hostKey);
    if (!directory || !name || !size || size > MAX_VIEW_IMAGE_BYTES) return;
    if (attachment.bytes !== undefined && attachment.bytes !== size) return;
    const bytes = new util.Base64Helper().decodeSync(data);
    if (bytes.length !== size) return;
    const format = imageFormat(bytes);
    if (!format || (attachment.mediaType !== undefined && attachment.mediaType !== format)) return;
    scheduleLegacyImageMigration(cacheDir, hostKey);
    await fileIo.mkdir(directory, true);
    const hostPath = directory + '/' + name;
    const file = await fileIo.open(hostPath,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
    try {
      const buffer = bytes.buffer as ArrayBuffer;
      let offset = 0;
      while (offset < buffer.byteLength) {
        const count = await fileIo.write(file.fd, offset ? buffer.slice(offset) : buffer);
        if (!Number.isSafeInteger(count) || count <= 0 || count > buffer.byteLength - offset) {
          throw new Error('无法写入图片缓存。');
        }
        offset += count;
      }
      await fileIo.fsync(file.fd);
    } finally {
      await fileIo.close(file.fd);
    }
    await pruneHostImageCache(cacheDir, hostKey);
  } catch {
    // The cache is optional; viewing the image still succeeds.
  }
}

/**
 * Best-effort removal of one host's image cache directory. Never rejects: a
 * missing directory or a file already reclaimed by the system is fine, and
 * other hosts' directories are never touched.
 */
export async function clearHostImageCache(cacheDir: string, hostKey: string): Promise<void> {
  const directory = imageCacheHostDirectory(cacheDir, hostKey);
  if (!directory) return;
  const rows = await imageCacheEntries(directory);
  for (const row of rows) {
    try {
      await fileIo.unlink(directory + '/' + row.name);
    } catch {
      // Already gone or reclaimed by the system.
    }
  }
  try {
    await fileIo.rmdir(directory);
  } catch {
    // Foreign files may keep the directory; the images are gone either way.
  }
}

/* ------------------------------------------------------------------------- */
/* One-time migration from the old flat cache layout                         */
/* ------------------------------------------------------------------------- */

const migratedImageCacheKeys: Set<string> = new Set<string>();
let imageCacheMigration: Promise<void> = Promise.resolve();

/**
 * Move old flat-cache files into the given host's directory (a rename per
 * file, atomic) on the first host-scoped access. Serialized and re-entrant:
 * a failed or capped pass leaves the sources in place and the next access
 * retries, while a fully drained flat directory is remembered so later
 * accesses stop rescanning it.
 */
function scheduleLegacyImageMigration(cacheDir: string, hostKey: string): void {
  if (!cacheDir || !hostKey) return;
  const key = cacheDir + '\n' + hostKey;
  if (migratedImageCacheKeys.has(key)) return;
  imageCacheMigration = imageCacheMigration.then(async () => {
    if (migratedImageCacheKeys.has(key)) return;
    const remaining = await migrateLegacyImageCache(cacheDir, hostKey);
    if (!remaining) migratedImageCacheKeys.add(key);
  }).catch(() => {
    // Any IO failure simply retries on the next host-scoped access.
  });
}

/**
 * Returns whether movable legacy files may remain for a later retry. Never
 * throws: junk in the flat root is ignored, and single-file failures keep
 * their source in place for the next pass.
 */
async function migrateLegacyImageCache(cacheDir: string, hostKey: string): Promise<boolean> {
  const directory = imageCacheHostDirectory(cacheDir, hostKey);
  if (!directory) return false;
  const legacy = await imageCacheEntries(imageCacheDirectory(cacheDir));
  if (!legacy.length) return false;
  const legacyNames: string[] = [];
  for (const row of legacy) legacyNames.push(row.name);
  const hostNames: string[] = [];
  for (const row of await imageCacheEntries(directory)) hostNames.push(row.name);
  const plan = imageCacheMigrationPlan(cacheDir, hostKey, legacyNames, hostNames);
  let remaining = plan.pending > 0;
  if (!plan.steps.length) return remaining;
  await fileIo.mkdir(directory, true);
  for (const step of plan.steps) {
    const source = imageCacheDirectory(cacheDir) + '/' + step.name;
    if (step.action === 'move') {
      try {
        await fileIo.rename(source, step.target);
      } catch {
        // The source stays in place for the next pass, whatever the reason.
        remaining = true;
      }
    } else {
      try {
        await fileIo.unlink(source);
      } catch {
        remaining = true;
      }
    }
  }
  return remaining;
}
