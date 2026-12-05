import type { ImageBlock } from './ChatImageFormat';

export interface ConversationFile {
  attachmentId: string;
  name: string;
  bytes?: number;
}

export const MAX_CHAT_FILE_BYTES = 64 * 1024 * 1024;
export const CHAT_FILE_UPLOAD_LIMIT = 30_000_000;
export const MAX_DRAFT_FILES = 3;

export interface DraftFile {
  id: string;
  uri: string;
  name: string;
  size: number;
  modified: number;
  receiptId?: string;
}

function displayFileName(label: string): string {
  const name = label.replace(/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_').trim().slice(0, 120);
  return name && name !== '.' && name !== '..' ? name : '文件';
}

export function uploadFileName(label: string): string {
  const name = displayFileName(label);
  let limited = '';
  let bytes = 0;
  for (const character of name) {
    const code = character.codePointAt(0) ?? 0;
    const width = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + width > 255) break;
    limited += character;
    bytes += width;
  }
  return limited;
}

export function conversationFile(block: ImageBlock): ConversationFile | undefined {
  const ref = block.attachment;
  if (block.type !== 'file' || typeof ref?.attachmentId !== 'string' ||
    !/^(?:sha256:)?[a-f0-9]{64}$/.test(ref.attachmentId)) return undefined;
  const label = ref.name ?? block.name ?? block.filename;
  const bytes = ref.bytes !== undefined && Number.isSafeInteger(ref.bytes) && ref.bytes >= 0 ? ref.bytes : undefined;
  return { attachmentId: ref.attachmentId.replace(/^sha256:/, ''),
    name: displayFileName(typeof label === 'string' ? label : ''), bytes: bytes };
}
