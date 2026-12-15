import { DiagnosticErrorLike, DiagnosticStep } from './Diagnostics';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { Connection } from './ConnectionStore';
import { Gateway, GatewayError, UploadTarget } from './Gateway';
import { removeStaged } from './FileDownload';
import { FILE_UPLOAD_CHUNK_BYTES, filePageRejection, planUploadChunks } from './UploadContract';

interface UploadSource {
  path: string;
  size: number;
  sha256: string;
}

export type UploadPhase = 'preparing' | 'uploading' | 'finishing';
type UploadProgress = (phase: UploadPhase, offset: number, total: number) => void;
const STAGE_BYTES = 1024 * 1024;

export class FileUpload {
  readonly name: string;
  readonly directory: string;
  private readonly connection: Connection;
  private readonly uri: string;
  private readonly cacheDir: string;
  private readonly session: string = util.generateRandomUUID();
  private staged?: UploadSource;
  private target?: UploadTarget;
  private gateway?: Gateway;
  private maxBytes: number = 0;
  private runPromise?: Promise<void>;
  private stopRequest?: () => void;
  private cancelled: boolean = false;
  private interrupted: boolean = false;
  private remoteStarted: boolean = false;
  private finishStarted: boolean = false;
  private finalizing: boolean = false;
  private committed: boolean = false;

  constructor(connection: Connection, directory: string, name: string, uri: string, cacheDir: string) {
    this.connection = connection;
    this.directory = directory;
    this.name = name;
    this.uri = uri;
    this.cacheDir = cacheDir;
  }

  start(report: UploadProgress): Promise<void> {
    if (this.runPromise) return this.runPromise;
    if (this.cancelled || this.committed) return Promise.reject(new GatewayError('这项上传已经结束。'));
    this.interrupted = false;
    const gateway = new Gateway(this.connection);
    this.gateway = gateway;
    this.runPromise = this.perform(gateway, report).finally(() => {
      gateway.close();
      this.gateway = undefined;
      this.runPromise = undefined;
      this.finalizing = false;
    });
    return this.runPromise;
  }

  pause(): void {
    if (!this.runPromise || this.finalizing) return;
    this.interrupted = true;
    this.stopRequest?.();
    this.gateway?.close();
  }

  async discard(): Promise<void> {
    this.cancelled = true;
    this.stopRequest?.();
    this.gateway?.close();
    await this.runPromise?.catch(() => {});
    const source = this.staged;
    this.staged = undefined;
    if (source) await removeStaged(source.path);
    if (!this.committed && this.remoteStarted && this.target) {
      const cleaner = new Gateway(this.connection);
      try {
        await cleaner.cancelUpload(this.target);
        this.remoteStarted = false;
      } finally {
        cleaner.close();
      }
    }
  }

  private active(): void {
    if (this.cancelled) throw new GatewayError('已停止上传。');
    if (this.interrupted) throw new GatewayError('系统已停止后台上传，可继续上传。');
  }

  private async whileActive<T>(request: Promise<T>): Promise<T> {
    const stopped = new Promise<T>((_resolve, reject) => {
      this.stopRequest = () => reject(new GatewayError(this.interrupted ? '系统已停止后台上传，可继续上传。' : '已停止上传。'));
    });
    try {
      return await Promise.race([request, stopped]);
    } finally {
      this.stopRequest = undefined;
    }
  }

  private async stage(report: UploadProgress): Promise<UploadSource> {
    const path = this.cacheDir + '/host-upload-' + this.session;
    const selected = await fileIo.open(this.uri, fileIo.OpenMode.READ_ONLY);
    let output: fileIo.File | undefined;
    let complete = false;
    try {
      const before = await fileIo.stat(selected.fd);
      if (!before.isFile() || !Number.isSafeInteger(before.size) || before.size < 0) {
        throw new GatewayError('无法读取所选文件的大小。');
      }
      const rejection = filePageRejection(before.size, this.maxBytes);
      if (rejection) throw new GatewayError(rejection, true, 413);
      this.active();
      output = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
      const md = cryptoFramework.createMd('SHA256');
      let offset = 0;
      report('preparing', 0, before.size);
      while (offset < before.size) {
        this.active();
        const buffer = new ArrayBuffer(Math.min(STAGE_BYTES, before.size - offset));
        const count = await fileIo.read(selected.fd, buffer, { offset: offset });
        if (count <= 0 || count > buffer.byteLength) throw new GatewayError('所选文件在读取时发生变化。');
        const bytes = count === buffer.byteLength ? buffer : buffer.slice(0, count);
        await md.update({ data: new Uint8Array(bytes) });
        let written = 0;
        while (written < count) {
          const step = await fileIo.write(output.fd, written ? bytes.slice(written) : bytes);
          if (step <= 0 || step > count - written) throw new GatewayError('设备无法暂存上传文件。');
          written += step;
        }
        offset += count;
        report('preparing', offset, before.size);
      }
      const after = await fileIo.stat(selected.fd);
      if (after.size !== before.size || after.mtime !== before.mtime || after.ctime !== before.ctime) {
        throw new GatewayError('所选文件在读取时发生变化。');
      }
      const digest = await md.digest();
      const hash = Array.from(digest.data).map(value => value.toString(16).padStart(2, '0')).join('');
      await fileIo.close(output);
      output = undefined;
      this.active();
      complete = true;
      return { path: path, size: before.size, sha256: hash };
    } finally {
      await fileIo.close(selected).catch(() => {});
      if (output) await fileIo.close(output).catch(() => {});
      if (!complete) await removeStaged(path);
    }
  }

  private async perform(gateway: Gateway, report: UploadProgress): Promise<void> {
    let step = new DiagnosticStep('upload.stage');
    try {
      await this.runStages(gateway, report, (next: DiagnosticStep) => {
        step.finish();
        step = next;
      });
      step.finish();
    } catch (error) {
      step.fail(error as DiagnosticErrorLike);
      throw error as Error;
    }
  }

  private async runStages(gateway: Gateway, report: UploadProgress, advance: (step: DiagnosticStep) => void): Promise<void> {
    // Read the host's current upload allowance before copying anything into the cache.
    this.maxBytes = (await this.whileActive(gateway.uploadCapacity())).filePageUploadMaxBytes;
    this.active();
    const source = this.staged ?? await this.stage(report);
    this.staged = source;
    this.active();
    const oversized = filePageRejection(source.size, this.maxBytes);
    if (oversized) throw new GatewayError(oversized, true, 413);
    const target: UploadTarget = { path: this.directory, name: this.name, size: source.size, session: this.session };
    this.target = target;
    advance(new DiagnosticStep('upload.probe'));
    const probe = await this.whileActive(gateway.uploadProbe(target));
    this.active();
    if (probe?.targetExists === true) {
      throw new GatewayError(this.finishStarted ? '主机已有同名文件，请核对上次提交的结果。' : '主机已有同名文件。');
    }
    if (probe?.ok !== true || !Number.isSafeInteger(probe.partialSize) || probe.partialSize < 0 ||
      probe.partialSize > target.size || (probe.partExists !== true && probe.partialSize !== 0)) {
      throw new GatewayError('主机返回了无效的上传进度。');
    }
    advance(new DiagnosticStep('upload.chunk'));
    let offset = probe.partialSize;
    report('uploading', offset, target.size);
    const local = await fileIo.open(source.path, fileIo.OpenMode.READ_ONLY);
    try {
      // Empty files and already-received files produce no data frame; only the finish is sent.
      for (const planned of planUploadChunks(target.size, FILE_UPLOAD_CHUNK_BYTES, offset)) {
        this.active();
        const data = new ArrayBuffer(planned.length);
        const read = await fileIo.read(local.fd, data, { offset: planned.offset });
        if (read !== data.byteLength) throw new GatewayError('设备暂存文件不完整。');
        this.active();
        this.remoteStarted = true;
        const receipt = await this.whileActive(gateway.uploadChunk(target, planned.offset, data));
        const next = planned.offset + planned.length;
        if (receipt?.ok !== true || receipt.partial !== true || receipt.session !== target.session ||
          receipt.offset !== next || receipt.size !== next) throw new GatewayError('主机未确认本次上传分段。');
        offset = next;
        report('uploading', offset, target.size);
      }
      this.active();
      advance(new DiagnosticStep('upload.finish'));
      this.finalizing = true;
      report('finishing', offset, target.size);
      this.remoteStarted = true;
      this.finishStarted = true;
      const receipt = await this.whileActive(gateway.uploadChunk(target, offset, new ArrayBuffer(0), source.sha256));
      if (receipt?.ok !== true || receipt.session !== target.session || receipt.size !== target.size ||
        receipt.sha256 !== source.sha256) throw new GatewayError('主机未确认文件完整性，请核对上传结果。');
      this.committed = true;
    } finally {
      await fileIo.close(local).catch(() => {});
      if (this.committed) {
        await removeStaged(source.path);
        this.staged = undefined;
      }
    }
  }
}
