import { DiagnosticErrorLike, DiagnosticStep, diagnosticTask } from './Diagnostics';
import { common } from '@kit.AbilityKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { Connection } from './ConnectionStore';
import { Gateway, GatewayError } from './Gateway';
import { ConversationFile } from './ChatFileFormat';
import type { InboxTransfer } from './FileInbox';

export interface StagedFile {
  path: string;
  size: number;
}

const CHUNK_BYTES = 1024 * 1024;

export async function removeStaged(path: string): Promise<void> {
  if (!path) return;
  try {
    await fileIo.unlink(path);
  } catch {
    // The cache may already have been cleared by the system.
  }
}

export async function clearHostTransferCache(cacheDir: string): Promise<void> {
  try {
    for (const name of await fileIo.listFile(cacheDir)) {
      if (/^host-(file|upload)-[0-9a-f-]{36}$/.test(name)) await removeStaged(cacheDir + '/' + name);
    }
  } catch {
    // A fresh install or system-cleaned cache may not contain a local transfer.
  }
}

export class FileDownload {
  private readonly reader: Gateway;
  private cancelled: boolean = false;
  private cancelRead?: () => void;

  constructor(connection: Connection) {
    this.reader = new Gateway(connection);
  }

  cancel(): void {
    this.cancelled = true;
    this.cancelRead?.();
    this.reader.close();
  }

  private checkActive(): void {
    if (this.cancelled) throw new GatewayError('已取消下载。');
  }

  private async read<T>(request: Promise<T>): Promise<T> {
    const stopped = new Promise<T>((_resolve, reject) => {
      this.cancelRead = () => reject(new GatewayError('已取消下载。'));
    });
    try {
      return await Promise.race([request, stopped]);
    } finally {
      this.cancelRead = undefined;
    }
  }

  async stage(remotePath: string, cacheDir: string, progress: (saved: number, total: number) => void): Promise<StagedFile> {
    const local = cacheDir + '/host-file-' + util.generateRandomUUID();
    let file: fileIo.File | undefined;
    let completed = false;
    let step = new DiagnosticStep('download.snapshot');
    try {
      this.checkActive();
      const snapshot = await this.read(this.reader.fileSnapshot(remotePath));
      this.checkActive();
      step.finish();
      step = new DiagnosticStep('download.range');
      file = await fileIo.open(local, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
      let written = 0;
      progress(written, snapshot.size);
      while (written < snapshot.size) {
        this.checkActive();
        const end = Math.min(snapshot.size, written + CHUNK_BYTES) - 1;
        const chunk = await this.read(this.reader.fileRange(remotePath, snapshot, written, end));
        this.checkActive();
        let offset = 0;
        while (offset < chunk.byteLength) {
          const count = await fileIo.write(file.fd, offset ? chunk.slice(offset) : chunk);
          if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.byteLength - offset) {
            throw new GatewayError('设备未能完整写入文件。');
          }
          offset += count;
        }
        written += offset;
        progress(written, snapshot.size);
      }
      step.finish();
      step = new DiagnosticStep('download.verify');
      await fileIo.fsync(file.fd);
      if ((await fileIo.stat(file.fd)).size !== snapshot.size) throw new GatewayError('下载文件大小与主机记录不一致。');
      this.checkActive();
      await fileIo.close(file);
      file = undefined;
      this.checkActive();
      completed = true;
      step.finish();
      return { path: local, size: snapshot.size };
    } catch (error) {
      step.fail(error as DiagnosticErrorLike);
      throw error as Error;
    } finally {
      this.reader.close();
      if (file) {
        try {
          await fileIo.close(file);
        } catch {
        }
      }
      if (!completed) await removeStaged(local);
    }
  }

  stageAttachment(sessionId: string, attachment: ConversationFile, cacheDir: string): Promise<StagedFile> {
    return this.stageVerified(cacheDir, attachment.attachmentId, '附件',
      write => this.reader.downloadSessionFile(sessionId, attachment, write));
  }

  stageInboxFile(transfer: InboxTransfer, cacheDir: string): Promise<StagedFile> {
    return this.stageVerified(cacheDir, transfer.sha256, '收件箱文件',
      write => this.reader.downloadInboxFile(transfer, write));
  }

  private async stageVerified(cacheDir: string, expectedHash: string, label: string,
    download: (write: (packet: ArrayBuffer) => void) => Promise<number>): Promise<StagedFile> {
    let step = new DiagnosticStep('download.stream');
    const path = cacheDir + '/host-file-' + util.generateRandomUUID();
    let file: fileIo.File | undefined;
    let completed = false;
    try {
      this.checkActive();
      const opened = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
      file = opened;
      this.checkActive();
      const digest = cryptoFramework.createMd('SHA256');
      const size = await download(packet => {
        this.checkActive();
        const data = new Uint8Array(new Uint8Array(packet));
        const buffer = data.buffer as ArrayBuffer;
        let written = 0;
        while (written < buffer.byteLength) {
          const count = fileIo.writeSync(opened.fd, written ? buffer.slice(written) : buffer);
          if (!Number.isSafeInteger(count) || count <= 0 || count > buffer.byteLength - written) {
            throw new GatewayError('设备未能完整写入' + label + '。');
          }
          written += count;
        }
        if (data.byteLength) digest.updateSync({ data: data });
      });
      step.finish();
      step = new DiagnosticStep('download.verify');
      const checksum = Array.from(digest.digestSync().data, byte => byte.toString(16).padStart(2, '0')).join('');
      await fileIo.fsync(opened.fd);
      if ((await fileIo.stat(opened.fd)).size !== size || checksum !== expectedHash) {
        throw new GatewayError(label + '校验失败，请重新下载。');
      }
      await fileIo.close(opened);
      file = undefined;
      this.checkActive();
      completed = true;
      step.finish();
      return { path: path, size: size };
    } catch (error) {
      step.fail(error as DiagnosticErrorLike);
      throw error as Error;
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

export async function saveToDevice(context: common.UIAbilityContext, staged: StagedFile, name: string,
  isCurrent: () => boolean): Promise<boolean> {
  const options = new picker.DocumentSaveOptions();
  const suggestedName = name.replace(/[\\/\x00-\x1f]/g, '_').trim();
  options.newFileNames = [suggestedName && suggestedName !== '..' && suggestedName !== '.' ? suggestedName : 'download'];
  const documentPicker = new picker.DocumentViewPicker(context);
  const uris = await documentPicker.save(options);
  if (!isCurrent() || !uris.length || !uris[0]) return false;
  return diagnosticTask('download.save', () => persistFile(uris[0], staged));
}

async function persistFile(destination: string, staged: StagedFile): Promise<boolean> {
  const local = await fileIo.open(destination, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
  try {
    await fileIo.copyFile(staged.path, local.fd);
    await fileIo.fsync(local.fd);
    if ((await fileIo.stat(local.fd)).size !== staged.size) throw new GatewayError('保存后的文件大小不一致。');
  } finally {
    await fileIo.close(local);
  }
  return true;
}
