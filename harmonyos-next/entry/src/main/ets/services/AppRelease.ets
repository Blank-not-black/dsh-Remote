export const PROJECT_RELEASES = 'https://github.com/Blank-not-black/dsh-Remote/releases';

export interface InstalledApp {
  bundleName: string;
  version: string;
  versionCode: number;
  apiLevel: number;
}

interface WireHarmonyRelease {
  bundleName?: string;
  version?: string;
  versionCode?: number;
  minApi?: number;
  hapUrl?: string;
  sha256?: string;
  notes?: string;
}

export interface ReleaseCatalog {
  harmonyos?: WireHarmonyRelease;
}

export interface HarmonyRelease {
  bundleName: string;
  version: string;
  versionCode: number;
  minApi: number;
  releaseUrl: string;
  assetName: string;
  sha256: string;
  notes: string;
}

export type ReleaseState = 'unlisted' | 'invalid' | 'wrong-bundle' | 'current' | 'incompatible' | 'preview' | 'available';

export interface ReleaseStatus {
  state: ReleaseState;
  release?: HarmonyRelease;
}

const VERSION = /^\d{1,8}\.\d{1,8}\.\d{1,8}(?:-rc\.[1-9]\d{0,7})?$/;
const BUNDLE_NAME = /^[a-zA-Z][a-zA-Z0-9_.]{1,127}$/;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.hap$/;

function readRelease(wire: WireHarmonyRelease): HarmonyRelease | undefined {
  const version = wire.version;
  const bundleName = wire.bundleName;
  const versionCode = wire.versionCode;
  const minApi = wire.minApi;
  const hapUrl = wire.hapUrl;
  if (typeof version !== 'string' || !VERSION.test(version) || typeof bundleName !== 'string' || !BUNDLE_NAME.test(bundleName) ||
    typeof versionCode !== 'number' || !Number.isSafeInteger(versionCode) || versionCode <= 0 ||
    typeof minApi !== 'number' || !Number.isSafeInteger(minApi) || minApi <= 0 || minApi > 1000 ||
    typeof hapUrl !== 'string' || !hapUrl.startsWith(PROJECT_RELEASES + '/download/')) return undefined;
  const parts = hapUrl.slice((PROJECT_RELEASES + '/download/').length).split('/');
  const tag = parts[0];
  const asset = parts[1];
  if (parts.length !== 2 || (tag !== 'v' + version && tag !== 'harmonyos-v' + version) ||
    !ASSET_NAME.test(asset) || /(?:^|[-_.])unsigned(?:[-_.]|$)/i.test(asset)) return undefined;
  const sha256 = wire.sha256 ?? '';
  if (typeof sha256 !== 'string' || (sha256 && !/^[a-fA-F0-9]{64}$/.test(sha256))) return undefined;
  return { bundleName: bundleName, version: version, versionCode: versionCode, minApi: minApi,
    releaseUrl: PROJECT_RELEASES + '/tag/' + tag, assetName: asset,
    sha256: sha256.toLowerCase(), notes: typeof wire.notes === 'string' ? wire.notes.trim().slice(0, 8000) : '' };
}

export function harmonyReleaseStatus(catalog: ReleaseCatalog, app: InstalledApp): ReleaseStatus {
  if (catalog.harmonyos === undefined) return { state: 'unlisted' };
  if (!catalog.harmonyos || typeof catalog.harmonyos !== 'object') return { state: 'invalid' };
  const release = readRelease(catalog.harmonyos);
  if (!release) return { state: 'invalid' };
  if (release.bundleName !== app.bundleName) return { state: 'wrong-bundle' };
  if (!Number.isSafeInteger(app.versionCode) || app.versionCode <= 0 || !Number.isSafeInteger(app.apiLevel) || app.apiLevel <= 0) {
    return { state: 'invalid' };
  }
  if (release.versionCode <= app.versionCode) return { state: 'current', release: release };
  if (release.minApi > app.apiLevel) return { state: 'incompatible', release: release };
  if (release.version.includes('-rc.') && !app.version.includes('-rc.')) return { state: 'preview', release: release };
  return { state: 'available', release: release };
}

export function releaseStatusText(result: ReleaseStatus): string {
  if (result.state === 'available') return '发现鸿蒙更新 ' + (result.release?.version ?? '');
  if (result.state === 'current') return '当前安装版本已达到发布清单中的最新鸿蒙版本。';
  if (result.state === 'incompatible') return '鸿蒙更新需要系统 API ' + (result.release?.minApi ?? '') + ' 或更高。';
  if (result.state === 'preview') return '发布清单有候选版。当前使用正式版。';
  if (result.state === 'wrong-bundle') return '发布清单中的安装包与当前应用包名不匹配。';
  if (result.state === 'invalid') return '无法验证鸿蒙发布信息。';
  return '当前网关的发布清单暂无鸿蒙安装包。';
}
