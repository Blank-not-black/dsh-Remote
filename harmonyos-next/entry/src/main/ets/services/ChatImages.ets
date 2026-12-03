import { fileIo, fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { DraftImage, MAX_DRAFT_IMAGE_BYTES, imageBytes, imageFormat, imageName } from './ChatImageFormat';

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
