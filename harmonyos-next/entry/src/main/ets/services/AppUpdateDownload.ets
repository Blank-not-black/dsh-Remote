import { util } from '@kit.ArkTS';
import type { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { http } from '@kit.NetworkKit';
import { HarmonyRelease, PROJECT_RELEASES } from './AppRelease';
import { StagedFile, removeStaged } from './FileDownload';

const LIMIT_BYTES = 128 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120000;
const CONNECT_TIMEOUT_MS = 8000;
const READ_TIMEOUT_MS = 60000;
const REDIRECT_LIMIT = 4;
const REDIRECT_LIMIT_CODE = 2300047;
const TIMEOUT_CODE = 2300028;
const DOWNLOAD_PREFIX = PROJECT_RELEASES + '/download/';
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.hap$/;
// 只信任 GitHub 发布资产域；拒绝 http、凭据、端口、片段、反斜杠和其它域。
const GITHUB_ASSET = /^https:\/\/(?:release-assets\.githubusercontent\.com|objects\.githubusercontent\.com|github-releases\.githubusercontent\.com)\/[^\s\\#]+$/i;
const PROGRESS_INTERVAL_MS = 150;

export type DownloadProgress = (received: number, total: number) => void;

interface DownloadResponse {
  status: number;
  location: string;
  size: number;
  declared: number;
}

function headerValue(header: Object, name: string): string {
  const headers = header as Record<string, string | string[] | number>;
  if (!headers) return '';
  const key = Object.keys(headers).find(key => key.toLowerCase() === name);
  if (!key) return '';
  const value = headers[key];
  return Array.isArray(value) ? value[0] ?? '' : typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

// stage() 只接受由 AppRelease 推导出的项目内下载地址；即使调用方伪造 release 对象，
// 也会再次核对 tag、版本、资产名和 unsigned 规则，且只允许 https 的 GitHub 发布页。
function verifiedDownloadUrl(release: HarmonyRelease): string {
  const address = release.downloadUrl;
  if (typeof address !== 'string' || !address.startsWith(DOWNLOAD_PREFIX)) return '';
  const parts = address.slice(DOWNLOAD_PREFIX.length).split('/');
  if (parts.length !== 2 || parts[1] !== release.assetName || !ASSET_NAME.test(parts[1]) ||
    /(?:^|[-_.])unsigned(?:[-_.]|$)/i.test(parts[1])) return '';
  if (parts[0] !== 'v' + release.version && parts[0] !== 'harmonyos-v' + release.version) return '';
  return address;
}

// 应用内下载并校验 HAP。校验通过后调用方仍需经系统文件选择器保存，客户端不代签、不静默安装。
export class AppUpdateDownload {
  private active?: () => void;
  private cancelled: boolean = false;

  cancel(): void {
    this.cancelled = true;
    this.active?.();
  }

  private checkActive(): void {
    if (this.cancelled) throw new Error('已取消更新下载。');
  }

  private stream(address: string, output: fileIo.File, digest: cryptoFramework.Md, deadline: number,
    onProgress: DownloadProgress | undefined): Promise<DownloadResponse> {
    return new Promise<DownloadResponse>((resolve, reject) => {
      if (this.cancelled) {
        reject(new Error('已取消更新下载。'));
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        reject(new Error('更新下载超时，请重试。'));
        return;
      }
      const reader = http.createHttp();
      let bytes = 0;
      let declared = -1;
      let stopped = false;
      let ended = false;
      let status = 0;
      let location = '';
      let timer = -1;
      let lastReport = 0;
      const report = (force: boolean): void => {
        if (!onProgress || stopped) return;
        const now = Date.now();
        if (!force && now - lastReport < PROGRESS_INTERVAL_MS) return;
        lastReport = now;
        try {
          onProgress(bytes, declared >= 0 ? declared : -1);
        } catch {
          // 进度展示失败不影响下载与校验。
        }
      };
      const finish = (error?: string): void => {
        if (stopped) return;
        stopped = true;
        this.active = undefined;
        clearTimeout(timer);
        reader.off('headersReceive');
        reader.off('dataReceive');
        reader.off('dataEnd');
        reader.destroy();
        if (error) reject(new Error(error));
        else resolve({ status: status, location: location, size: bytes, declared: declared });
      };
      const complete = (): void => {
        if (!status || !ended) return;
        if (status === 200) {
          report(true);
          if (!bytes) {
            finish('安装包下载不完整。');
            return;
          }
          if (declared >= 0 && bytes !== declared) {
            finish('安装包下载不完整。');
            return;
          }
        }
        finish();
      };
      this.active = () => finish('已取消更新下载。');
      reader.on('headersReceive', values => {
        if (stopped) return;
        const raw = headerValue(values, 'location');
        if (raw) location = raw;
        const length = headerValue(values, 'content-length');
        if (/^\d+$/.test(length)) declared = Number(length);
        if (declared > LIMIT_BYTES) {
          finish('安装包超过 128 MiB 限制。');
          return;
        }
        if (!location) report(true);
      });
      reader.on('dataReceive', data => {
        if (stopped || location || !data.byteLength) return;
        if (data.byteLength > LIMIT_BYTES - bytes || declared > LIMIT_BYTES) {
          finish('安装包超过 128 MiB 限制。');
          return;
        }
        try {
          let offset = 0;
          while (offset < data.byteLength) {
            const count = fileIo.writeSync(output.fd, offset ? data.slice(offset) : data);
            if (!Number.isSafeInteger(count) || count <= 0 || count > data.byteLength - offset) {
              throw new Error('写入安装包失败。');
            }
            offset += count;
          }
          digest.updateSync({ data: new Uint8Array(data) });
          bytes += data.byteLength;
          report(false);
        } catch {
          finish('无法暂存安装包。');
        }
      });
      reader.on('dataEnd', () => {
        ended = true;
        complete();
      });
      timer = setTimeout(() => finish('更新下载超时，请重试。'), remaining);
      const headers: Record<string, string> = { 'Accept-Encoding': 'identity' };
      void reader.requestInStream(address, {
        method: http.RequestMethod.GET,
        header: headers,
        maxRedirects: 0,
        usingCache: false,
        connectTimeout: CONNECT_TIMEOUT_MS,
        readTimeout: Math.min(Math.max(remaining, 1000), READ_TIMEOUT_MS)
      }).then(code => {
        status = code;
        complete();
      }).catch((error: BusinessError) => {
        // 部分 SDK 版本在关闭自动跳转后会先发布 3xx 响应头，再以该错误码结束请求。
        if (error.code === REDIRECT_LIMIT_CODE && location && bytes === 0) {
          status = 302;
          finish();
        } else if (error.code === TIMEOUT_CODE) {
          finish('更新下载超时，请重试。');
        } else {
          finish('无法从项目发布页下载安装包。');
        }
      });
    });
  }

  async stage(release: HarmonyRelease, cacheDir: string, onProgress: DownloadProgress | undefined = undefined,
    timeoutMs: number = DOWNLOAD_TIMEOUT_MS): Promise<StagedFile> {
    this.cancelled = false;
    if (!release.sha256) throw new Error('发布清单未提供校验值，请从发布页手动下载。');
    if (!/^[a-fA-F0-9]{64}$/.test(release.sha256)) {
      throw new Error('发布清单提供的校验值无效，请从发布页手动下载。');
    }
    const expected = release.sha256.toLowerCase();
    let address = verifiedDownloadUrl(release);
    if (!address) throw new Error('发布清单中的安装包地址无效。');
    const limit = timeoutMs > 0 && Number.isSafeInteger(timeoutMs) ? timeoutMs : DOWNLOAD_TIMEOUT_MS;
    const deadline = Date.now() + limit;
    const path = cacheDir + '/host-file-' + util.generateRandomUUID();
    const digest = cryptoFramework.createMd('SHA256');
    const opened = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
    let file: fileIo.File | undefined = opened;
    let ready = false;
    try {
      for (let attempt = 0; attempt < REDIRECT_LIMIT; attempt++) {
        this.checkActive();
        const reply = await this.stream(address, opened, digest, deadline, onProgress);
        this.checkActive();
        if ([301, 302, 303, 307, 308].includes(reply.status)) {
          if (!GITHUB_ASSET.test(reply.location) || reply.location.startsWith('http://')) {
            throw new Error('安装包下载跳转地址不受信任。');
          }
          if (reply.size !== 0) throw new Error('安装包下载跳转响应包含异常内容。');
          address = reply.location;
          continue;
        }
        if (reply.status !== 200) throw new Error('项目发布页暂时无法提供此安装包。');
        const sha = Array.from(digest.digestSync().data, byte => byte.toString(16).padStart(2, '0')).join('');
        await fileIo.fsync(opened.fd);
        const size = (await fileIo.stat(opened.fd)).size;
        if (size !== reply.size || (reply.declared >= 0 && size !== reply.declared)) {
          throw new Error('安装包下载不完整。');
        }
        if (sha !== expected) throw new Error('安装包 SHA-256 校验失败。');
        await fileIo.close(opened);
        file = undefined;
        ready = true;
        return { path: path, size: size };
      }
      throw new Error('安装包下载跳转次数过多。');
    } finally {
      if (file) {
        try {
          await fileIo.close(file);
        } catch {
          // 文件可能已由系统关闭或删除。
        }
      }
      if (!ready) await removeStaged(path);
    }
  }
}
