import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { Connection } from './ConnectionStore';
import { Gateway, GatewayError } from './Gateway';
import { StagedFile, removeStaged } from './FileDownload';
import { MAX_EXPORT_BYTES, ZIP_TAIL_BYTES, hasZipRecord, zipDirectory } from './SessionZipFormat';

const CACHE_PREFIX = 'session-export-';

export async function clearSessionZipCache(cacheDir: string): Promise<void> {
  try {
    const files = await fileIo.listFile(cacheDir);
    for (const name of files) {
      if (/^session-export-[0-9a-f-]{36}$/.test(name)) await removeStaged(cacheDir + '/' + name);
    }
  } catch {
    // The OS may clear the app cache before startup.
  }
}

async function readExact(fd: number, offset: number, length: number): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  let copied = 0;
  while (copied < length) {
    const block = new ArrayBuffer(length - copied);
    const count = await fileIo.read(fd, block, { offset: offset + copied });
    if (count <= 0 || count > block.byteLength) throw new GatewayError('会话 ZIP 读取不完整。');
    bytes.set(new Uint8Array(block, 0, count), copied);
    copied += count;
  }
  return bytes.buffer as ArrayBuffer;
}

export class SessionExport {
  private readonly reader: Gateway;
  private cancelled: boolean = false;

  constructor(connection: Connection) {
    this.reader = new Gateway(connection);
  }

  cancel(): void {
    this.cancelled = true;
    this.reader.close();
  }

  private checkActive(): void {
    if (this.cancelled) throw new GatewayError('已取消会话 ZIP 下载。');
  }

  async stage(sessionId: string, cacheDir: string, progress: (received: number, total?: number) => void): Promise<StagedFile> {
    const path = cacheDir + '/' + CACHE_PREFIX + util.generateRandomUUID();
    let file: fileIo.File | undefined;
    let completed = false;
    try {
      this.checkActive();
      const opened = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
      file = opened;
      this.checkActive();
      let size = 0;
      let total: number | undefined;
      let reportedAt = Date.now();
      await this.reader.downloadSessionZip(sessionId, count => {
        this.checkActive();
        total = count;
        progress(size, total);
      }, packet => {
        this.checkActive();
        if (packet.byteLength > MAX_EXPORT_BYTES - size || (total !== undefined && packet.byteLength > total - size)) {
          throw new GatewayError('会话 ZIP 超出允许大小。');
        }
        // The native HTTP event source has no pause API. Write each delivered chunk
        // before returning to it, keeping the staged download bounded in memory.
        const data = new Uint8Array(packet);
        const buffer = new Uint8Array(data).buffer as ArrayBuffer;
        let written = 0;
        while (written < buffer.byteLength) {
          const count = fileIo.writeSync(opened.fd, written ? buffer.slice(written) : buffer);
          if (!Number.isSafeInteger(count) || count <= 0 || count > buffer.byteLength - written) {
            throw new GatewayError('设备未能完整写入会话 ZIP。');
          }
          written += count;
        }
        size += written;
        if (Date.now() - reportedAt >= 150) {
          reportedAt = Date.now();
          progress(size, total);
        }
      });
      this.checkActive();
      await fileIo.fsync(opened.fd);
      if ((await fileIo.stat(opened.fd)).size !== size || (total !== undefined && total !== size)) {
        throw new GatewayError('会话 ZIP 下载不完整。');
      }
      const tailSize = Math.min(size, ZIP_TAIL_BYTES);
      const directory = zipDirectory(await readExact(opened.fd, size - tailSize, tailSize), size);
      if (!directory || (directory.entries > 0 &&
        (!hasZipRecord(await readExact(opened.fd, 0, 4), false) ||
          !hasZipRecord(await readExact(opened.fd, directory.start, 4), true)))) {
        throw new GatewayError('会话 ZIP 不完整或格式无效。');
      }
      await fileIo.close(opened);
      file = undefined;
      this.checkActive();
      completed = true;
      return { path: path, size: size };
    } finally {
      this.reader.close();
      if (file) {
        try {
          await fileIo.close(file);
        } catch {
        }
      }
      if (!completed) await removeStaged(path);
    }
  }
}
