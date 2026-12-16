export const MAX_DRAFT_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_DRAFT_IMAGES = 3;
export const MAX_VIEW_IMAGE_BYTES = 3 * 1024 * 1024;
const MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export interface ImageReference {
  attachmentId: string;
  mediaType?: string;
  width?: number;
  height?: number;
  bytes?: number;
  name?: string;
}

export interface ImageBlock {
  type: string;
  mediaType?: string;
  data?: string;
  name?: string;
  filename?: string;
  attachment?: ImageReference;
}

export interface ConversationImage {
  name: string;
  mediaType?: string;
  data?: string;
  attachment?: ImageReference;
}

export interface DraftImage {
  id: string;
  name: string;
  size: number;
  mediaType: string;
  data: string;
}

export function imageFormat(bytes: Uint8Array): string {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 6 && bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70 &&
    bytes[3] === 56 && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) return 'image/gif';
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
    bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return 'image/webp';
  return '';
}

export function imageName(value?: string): string {
  if (typeof value !== 'string') return '图片';
  return value.replace(/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_').trim().slice(0, 120) || '图片';
}

export function imageBytes(data: string): number {
  if (typeof data !== 'string' || !data.length || data.length > Math.ceil(MAX_VIEW_IMAGE_BYTES / 3) * 4 ||
    data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return 0;
  return data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

export function imageReference(value?: ImageReference): ImageReference | undefined {
  if (!value || typeof value.attachmentId !== 'string' || !/^(?:sha256:)?[a-f0-9]{64}$/.test(value.attachmentId)) return undefined;
  if ((value.mediaType !== undefined && !MIME_TYPES.includes(value.mediaType)) ||
    (value.bytes !== undefined && (!Number.isSafeInteger(value.bytes) || value.bytes <= 0 || value.bytes > MAX_VIEW_IMAGE_BYTES)) ||
    (value.width !== undefined && (!Number.isSafeInteger(value.width) || value.width <= 0)) ||
    (value.height !== undefined && (!Number.isSafeInteger(value.height) || value.height <= 0))) return undefined;
  return { attachmentId: value.attachmentId, mediaType: value.mediaType, width: value.width, height: value.height,
    bytes: value.bytes, name: typeof value.name === 'string' && value.name.length <= 256 ? value.name : undefined };
}

export function conversationImage(block: ImageBlock): ConversationImage | undefined {
  if (block.type !== 'image') return undefined;
  const name = imageName(block.attachment?.name ?? block.name ?? block.filename);
  if (block.attachment !== undefined) {
    const attachment = imageReference(block.attachment);
    return attachment ? { name: name, attachment: attachment } : undefined;
  }
  const mediaType = block.mediaType ?? 'image/png';
  if (!MIME_TYPES.includes(mediaType) || typeof block.data !== 'string' || !imageBytes(block.data)) return undefined;
  return { name: name, mediaType: mediaType, data: block.data };
}
