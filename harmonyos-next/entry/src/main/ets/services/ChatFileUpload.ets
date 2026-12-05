import { fileIo, fileUri } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { CHAT_FILE_UPLOAD_LIMIT, DraftFile, uploadFileName } from './ChatFileFormat';
import { Gateway, GatewayError } from './Gateway';

const CHUNK_BYTES = 1024 * 1024;

export async function readDraftFile(uri: string): Promise<DraftFile> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const stat = await fileIo.stat(file.fd);
    if (!stat.isFile() || stat.size < 0 || !Number.isSafeInteger(stat.size)) throw new GatewayError('无法读取所选文件。', true);
    if (stat.size >= CHAT_FILE_UPLOAD_LIMIT) throw new GatewayError('每个聊天附件须小于 30 MB。', true);
    return { id: util.generateRandomUUID(), uri: uri, name: uploadFileName(new fileUri.FileUri(uri).name),
      size: stat.size, modified: stat.mtime };
  } finally {
    await fileIo.close(file.fd);
  }
}

async function checkFile(fd: number, draft: DraftFile): Promise<void> {
  const stat = await fileIo.stat(fd);
  if (stat.size !== draft.size || stat.mtime !== draft.modified) throw new GatewayError('所选文件已改变，请重新添加。', true);
}

export async function uploadDraftFile(gateway: Gateway, sessionId: string, draft: DraftFile,
  current: () => boolean): Promise<string> {
  const file = await fileIo.open(draft.uri, fileIo.OpenMode.READ_ONLY);
  try {
    await checkFile(file.fd, draft);
    const uploadId = util.generateRandomUUID().replace(/-/g, '');
    const digest = cryptoFramework.createMd('SHA256');
    let offset = 0;
    do {
      if (!current()) throw new GatewayError('会话已切换。', true);
      const chunk = new Uint8Array(Math.min(CHUNK_BYTES, draft.size - offset));
      let filled = 0;
      while (filled < chunk.byteLength) {
        const part = new ArrayBuffer(chunk.byteLength - filled);
        const count = await fileIo.read(file.fd, part, { offset: offset + filled });
        if (count <= 0 || count > part.byteLength) throw new GatewayError('附件读取不完整。', true);
        chunk.set(new Uint8Array(part, 0, count), filled);
        filled += count;
      }
      if (filled) await digest.update({ data: chunk });
      const last = offset + filled === draft.size;
      let hash = '';
      if (last) {
        await checkFile(file.fd, draft);
        hash = Array.from((await digest.digest()).data).map(byte => byte.toString(16).padStart(2, '0')).join('');
      }
      if (!current()) throw new GatewayError('会话已切换。', true);
      const receipt = await gateway.uploadChatFileChunk(sessionId, draft, uploadId, offset, chunk.buffer as ArrayBuffer, hash);
      if (last) return receipt;
      offset += filled;
    } while (offset < draft.size);
    throw new GatewayError('主机未发回附件回执。', true);
  } finally {
    await fileIo.close(file.fd);
  }
}
