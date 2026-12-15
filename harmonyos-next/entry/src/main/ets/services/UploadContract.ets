// Pure upload contract shared by Gateway, chat attachments and the host file page.
//
// Keep this file free of `@kit` imports: `tests/harmonyos-file-upload-contract.test.js` loads it
// with `stripTypeScriptTypes` and imports the stripped module directly in Node.
//
// Mainline reference (read-only): `gateway.js` CHAT_FILE_LIMIT/CHAT_FILE_CHUNK and
// `capabilities.chatFileUploadMaxBytes` / `capabilities.filePageUploadMaxBytes`;
// `relay/basic-policy.cjs` BASIC_UPLOAD_BYTES and `basicUploadRequest`.

/** `relay/basic-policy.cjs` BASIC_UPLOAD_BYTES: chat attachment limit and legacy file limit. */
export const BASIC_UPLOAD_BYTES = 5_000_000;
/** `gateway.js` CHAT_FILE_LIMIT: the host rejects `size >= CHAT_FILE_LIMIT` for chat attachments. */
export const CHAT_FILE_LIMIT_BYTES = 30_000_000;
/** Largest accepted chat attachment, matching `chatFileUploadMaxBytes` on a direct/full connection. */
export const CHAT_FILE_UPLOAD_MAX_BYTES = 29_999_999;
/** `gateway.js` FS_MAX_UPLOAD default (2 GiB) when the health payload predates the capability field. */
export const FILE_PAGE_UPLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Chat attachments are uploaded in 1 MiB frames; the host accepts up to 4 MiB per frame. */
export const CHAT_UPLOAD_CHUNK_BYTES = 1024 * 1024;
/** The host file page uploads in 4 MiB frames. */
export const FILE_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export interface UploadCapacity {
  chatFileUploadMaxBytes: number;
  filePageUploadMaxBytes: number;
}

export interface UploadChunk {
  offset: number;
  length: number;
  last: boolean;
}

export interface UploadHeaders {
  'Content-Type': string;
  'Content-Length': string;
}

function validLimit(value: number | boolean | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}

/** `capabilities.chatFileUploadMaxBytes`; missing/invalid values keep the direct-connection cap. */
export function chatUploadMaxBytes(value: number | boolean | undefined = undefined): number {
  return validLimit(value, CHAT_FILE_UPLOAD_MAX_BYTES, CHAT_FILE_UPLOAD_MAX_BYTES);
}

/** `capabilities.filePageUploadMaxBytes`; missing/invalid values keep the gateway default (2 GiB). */
export function filePageUploadMaxBytes(value: number | boolean | undefined = undefined): number {
  return validLimit(value, FILE_PAGE_UPLOAD_MAX_BYTES, Number.MAX_SAFE_INTEGER);
}

function limitText(bytes: number): string {
  const gigabytes = bytes / (1024 * 1024 * 1024);
  if (gigabytes >= 1 && Number.isInteger(gigabytes)) return gigabytes + ' GB';
  const megabytes = Math.round(bytes / 10000) / 100;
  return (Number.isInteger(megabytes) ? megabytes.toString() : megabytes.toFixed(2)) + ' MB';
}

/** Empty string means the size is allowed; otherwise a user-facing reason. */
export function chatFileRejection(size: number, limit: number): string {
  if (!Number.isSafeInteger(size) || size < 0) return '无法读取所选文件的大小。';
  if (size <= limit) return '';
  if (limit === BASIC_UPLOAD_BYTES) return '基础中转的对话附件每个最多 5 MB。';
  if (limit === CHAT_FILE_UPLOAD_MAX_BYTES) return '每个聊天附件须小于 30 MB。';
  return '对话附件每个最多 ' + limitText(limit) + '。';
}

/** Empty string means the size is allowed; otherwise a user-facing reason. */
export function filePageRejection(size: number, limit: number): string {
  if (!Number.isSafeInteger(size) || size < 0) return '无法读取所选文件的大小。';
  if (size <= limit) return '';
  if (limit === 10_000_000) return '基础中转的文件页上传每个最多 10 MB。';
  if (limit === BASIC_UPLOAD_BYTES) return '基础中转的文件页上传每个最多 5 MB。';
  return '文件超过主机允许的上传大小（最多 ' + limitText(limit) + '）。';
}

/**
 * Data frames of a resumable upload. An empty file, or a file already fully received by the
 * host (`start === size`), yields no data frame: the caller only sends the zero-byte finish.
 */
export function planUploadChunks(size: number, chunkBytes: number, start: number = 0): UploadChunk[] {
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(chunkBytes) || chunkBytes <= 0 ||
    !Number.isSafeInteger(start) || start < 0 || start >= size) return [];
  const chunks: UploadChunk[] = [];
  let offset = start;
  while (offset < size) {
    const length = Math.min(chunkBytes, size - offset);
    chunks.push({ offset: offset, length: length, last: offset + length === size });
    offset += length;
  }
  return chunks;
}

/** Chat frames: an empty attachment still needs one explicit zero-byte frame carrying the hash. */
export function planChatChunks(size: number, chunkBytes: number = CHAT_UPLOAD_CHUNK_BYTES): UploadChunk[] {
  if (size === 0) return [{ offset: 0, length: 0, last: true }];
  return planUploadChunks(size, chunkBytes);
}

/**
 * Every binary `/fs/upload` frame, including the zero-byte finish, carries these headers.
 * The direct HTTP transport derives the same `Content-Length` from the attached `extraData`
 * (even when its length is 0); `RelayHttp` writes it explicitly from the request body length.
 */
export function uploadChunkHeaders(length: number): UploadHeaders {
  const bytes = Number.isSafeInteger(length) && length >= 0 ? length : 0;
  return { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.toString() };
}

/** `?path=&name=&session=&size=` shared by probe, upload-control and the resumable upload route. */
export function uploadTargetQuery(path: string, name: string, session: string, size: number): string {
  return '?path=' + encodeURIComponent(path) + '&name=' + encodeURIComponent(name) +
    '&session=' + encodeURIComponent(session) + '&size=' + size;
}

/** File-page chunk/finish query; `sha256` adds `finish=1` exactly once. */
export function uploadChunkQuery(path: string, name: string, session: string, size: number, offset: number,
  sha256: string = ''): string {
  const finish = sha256 ? '&finish=1&sha256=' + encodeURIComponent(sha256) : '';
  return uploadTargetQuery(path, name, session, size) + '&offset=' + offset + finish;
}

export function uploadProbeQuery(path: string, name: string, session: string, size: number): string {
  return uploadTargetQuery(path, name, session, size);
}

export function uploadCancelQuery(path: string, name: string, session: string, size: number): string {
  return uploadTargetQuery(path, name, session, size) + '&action=cancel';
}

/** `gateway.js` proxyChatUpload requires exactly these five query keys. */
export function chatUploadQuery(sessionId: string, fileName: string, uploadId: string, size: number,
  offset: number): string {
  return '?chatSessionId=' + encodeURIComponent(sessionId) + '&fileName=' + encodeURIComponent(fileName) +
    '&uploadId=' + uploadId + '&size=' + size + '&offset=' + offset;
}

/** `proxyChatUpload` accepts only a 32-character lowercase hex upload id. */
export function validChatUploadId(value: string): boolean {
  return /^[a-f0-9]{32}$/.test(value);
}

const NOT_ALLOWED = '当前连接没有文件传输权限，请核对令牌或设备权限。';

/**
 * Maps a non-2xx upload response to an actionable sentence. The `error` field wins; the host's
 * `message` field is accepted as a fallback code. Unknown statuses keep their numeric code so an
 * unmapped failure is never reported as success.
 */
export function uploadErrorText(status: number, code: string = '', message: string = ''): string {
  const name = code || message;
  if (status === 401 || status === 403) {
    if (name === 'FILE_TRANSFER_NOT_ALLOWED') return '当前中转套餐不允许文件传输，请改用完整档中转或直连。';
    if (name === 'FILE_QUOTA_ROUTE_REQUIRED') return '主机要求文件传输走独立文件通道，请改用直连或完整档中转。';
    return NOT_ALLOWED;
  }
  if (status === 413) {
    if (name === 'BASIC_UPLOAD_TOO_LARGE') return '超出基础中转的文件大小限制。新版文件页每个最多 10 MB，旧版最多 5 MB。';
    if (name === 'BASIC_CHAT_UPLOAD_TOO_LARGE') return '基础中转的对话附件每个最多 5 MB。';
    if (name === 'chat-file-too-large') return '每个聊天附件须小于 30 MB。';
    if (name === 'invalid-chat-file-chunk') return '主机拒绝了不符合分片规则的附件片段，请重试。';
    if (name === 'body-too-large') return '请求体超过主机限制，请缩小单次上传内容。';
    return '上传内容超过主机限制。';
  }
  if (status === 429) {
    if (name === 'FILE_QUOTA_EXCEEDED') return '本期可用于文件传输的流量已用完。';
    if (name === 'FILE_TRANSFER_BUSY') return '主机同时进行的文件传输过多，请稍后重试。';
    if (name === 'HOST_BUSY') return '主机繁忙，请稍后重试。';
    return '文件传输请求过于频繁，请稍后重试。';
  }
  if (status === 409) {
    if (name === 'conflict') return '主机已有同名文件，未覆盖。';
    if (name === 'upload-busy') return '该文件正在上传中，请稍后重试。';
    if (name === 'offset-mismatch' || name === 'part-conflict') return '主机保留的上传分片与本地进度不一致，请重新查询后再继续。';
    return '上传状态冲突，请重新查询上传进度后再试。';
  }
  if (status === 426) return '此入口需要加密中转配对。请从主机管理页获取设备配对文件。';
  if (status === 503 && name === 'HOST_BUSY') return '主机繁忙，请稍后重试。';
  return '网关返回 HTTP ' + status + '。';
}
