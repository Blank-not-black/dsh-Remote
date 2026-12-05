import { fileIo, fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { DraftImage, ImageReference, MAX_DRAFT_IMAGE_BYTES, MAX_VIEW_IMAGE_BYTES, imageBytes, imageFormat,
  imageName } from './ChatImageFormat';
import { CacheFileEntry, CacheTrimLimits, IMAGE_CACHE_DIR, IMAGE_CACHE_MAX_AGE_MS, IMAGE_CACHE_MAX_BYTES,
  IMAGE_CACHE_MAX_ENTRIES, cacheImageFileName, cacheTrimPlan } from './CacheUsageFormat';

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

// Conversation images are content-addressed by their attachment ID, so a cached
// copy can be reused without asking the host again. The cache lives in the
// application cache directory that the system may reclaim at any time.
export interface ImageCacheUsage {
  bytes: number;
  entries: number;
}

function imageCacheDirectory(cacheDir: string): string {
  return cacheDir + '/' + IMAGE_CACHE_DIR;
}

async function imageCacheEntries(cacheDir: string): Promise<CacheFileEntry[]> {
  const rows: CacheFileEntry[] = [];
  const directory = imageCacheDirectory(cacheDir);
  const names = await fileIo.listFile(directory);
  for (const name of names) {
    if (!name.endsWith('.img')) continue;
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

export async function imageCacheUsage(cacheDir: string): Promise<ImageCacheUsage> {
  let rows: CacheFileEntry[] = [];
  try {
    rows = await imageCacheEntries(cacheDir);
  } catch {
    rows = [];
  }
  let bytes = 0;
  for (const row of rows) bytes += row.bytes;
  return { bytes: bytes, entries: rows.length };
}

export async function clearImageCache(cacheDir: string): Promise<ImageCacheUsage> {
  let rows: CacheFileEntry[] = [];
  try {
    rows = await imageCacheEntries(cacheDir);
  } catch {
    rows = [];
  }
  let bytes = 0;
  let entries = 0;
  for (const row of rows) {
    try {
      await fileIo.unlink(imageCacheDirectory(cacheDir) + '/' + row.name);
      bytes += row.bytes;
      entries += 1;
    } catch {
      // The system may have reclaimed the file since it was listed.
    }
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

async function removeCachedImage(cacheDir: string, name: string): Promise<void> {
  try {
    await fileIo.unlink(imageCacheDirectory(cacheDir) + '/' + name);
  } catch {
    // Removing a stale cache entry is best effort.
  }
}

export async function readCachedImage(cacheDir: string, attachment: ImageReference): Promise<Uint8Array | undefined> {
  const name = cacheImageFileName(attachment.attachmentId);
  if (!cacheDir || !name) return undefined;
  const path = imageCacheDirectory(cacheDir) + '/' + name;
  try {
    const stat = await fileIo.stat(path);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_VIEW_IMAGE_BYTES) {
      await removeCachedImage(cacheDir, name);
      return undefined;
    }
    if (attachment.bytes !== undefined && stat.size !== attachment.bytes) {
      await removeCachedImage(cacheDir, name);
      return undefined;
    }
    const bytes = await readCacheBytes(path, stat.size);
    const format = imageFormat(bytes);
    if (!format || (attachment.mediaType !== undefined && attachment.mediaType !== format)) {
      await removeCachedImage(cacheDir, name);
      return undefined;
    }
    return bytes;
  } catch {
    return undefined;
  }
}

async function pruneImageCache(cacheDir: string): Promise<void> {
  let rows: CacheFileEntry[] = [];
  try {
    rows = await imageCacheEntries(cacheDir);
  } catch {
    return;
  }
  const limits: CacheTrimLimits = { bytes: IMAGE_CACHE_MAX_BYTES, entries: IMAGE_CACHE_MAX_ENTRIES,
    maxAgeMs: IMAGE_CACHE_MAX_AGE_MS };
  for (const name of cacheTrimPlan(rows, limits, Date.now())) await removeCachedImage(cacheDir, name);
}

// Cache writes are best effort: a full disk or a reclaimed cache directory must
// never stop an image from being displayed.
export async function rememberChatImage(cacheDir: string, attachment: ImageReference, data: string): Promise<void> {
  try {
    const name = cacheImageFileName(attachment.attachmentId);
    const size = imageBytes(data);
    if (!cacheDir || !name || !size || size > MAX_VIEW_IMAGE_BYTES) return;
    if (attachment.bytes !== undefined && attachment.bytes !== size) return;
    const bytes = new util.Base64Helper().decodeSync(data);
    if (bytes.length !== size) return;
    const format = imageFormat(bytes);
    if (!format || (attachment.mediaType !== undefined && attachment.mediaType !== format)) return;
    await fileIo.mkdir(imageCacheDirectory(cacheDir), true);
    const file = await fileIo.open(imageCacheDirectory(cacheDir) + '/' + name,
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
    await pruneImageCache(cacheDir);
  } catch {
    // The cache is optional; viewing the image still succeeds.
  }
}
