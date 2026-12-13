export interface HostFileLink {
  name: string;
  path: string;
}

export interface HostFileSelection extends HostFileLink {
  size?: number;
}

export interface HostFileEntry extends HostFileSelection {
  type: 'dir' | 'file';
  size: number;
  mtimeMs?: number;
}

export interface HostDirectory {
  path: string;
  entries: HostFileEntry[];
  roots: string[];
  platform?: string;
  separator?: string;
}

export interface HostPreview {
  name: string;
  path: string;
  extension: string;
  size: number;
  content: string;
}

export interface FileSnapshot {
  size: number;
  etag: string;
}

export interface HostFileScope {
  path: string;
  parents: string[];
}

// 选文件时固定上传目标：目录和面包屑都取选择那一刻的值，之后不再跟随页面导航。
export function uploadScope(directory: string, parents: string[]): HostFileScope {
  return { path: directory, parents: parents.slice() };
}

// 选择器打开或上传目标仍在时锁住目录导航，避免「上传到此目录」与当前显示的路径不一致。
export function uploadLocksNavigation(picking: boolean, pending: boolean): boolean {
  return picking || pending;
}

// 上传完成回到目标目录时用目标自己的面包屑，而不是页面当前所在目录的 parents。
export function uploadRefreshScope(scope: HostFileScope): HostFileScope {
  return { path: scope.path, parents: scope.parents.slice() };
}

interface PathParts {
  normalized: string;
  anchor: string;
  separator: string;
}

function pathParts(value: string, windows: boolean): PathParts {
  if (!windows) {
    const absolute = value.startsWith('/');
    const normalized = value.replace(/\/+/g, '/').replace(/\/$/, '');
    return { normalized: normalized || (absolute ? '/' : ''), anchor: absolute ? '/' : '', separator: '/' };
  }
  const source = value.replace(/\//g, '\\');
  if (source.startsWith('\\\\')) {
    const parts = source.split('\\').filter(part => !!part);
    return { normalized: '\\\\' + parts.join('\\'), anchor: parts.length >= 2 ?
      '\\\\' + parts[0] + '\\' + parts[1] : '', separator: '\\' };
  }
  const drive = source.match(/^[A-Za-z]:\\/);
  const normalized = source.replace(/\\+/g, '\\');
  const anchor = drive?.[0] ?? '';
  return { normalized: normalized.length > anchor.length ? normalized.replace(/\\$/, '') : normalized,
    anchor: anchor, separator: '\\' };
}

export function boundedParent(directory: HostDirectory): string | undefined {
  const windows = directory.separator === '\\' || directory.platform === 'win32' ||
    (!directory.separator && !directory.platform && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(directory.path));
  const path = pathParts(directory.path, windows);
  const key = (value: string): string => windows ? value.toLowerCase() : value;
  if (!path.anchor || key(path.normalized) === key(path.anchor) ||
    path.normalized.split(path.separator).some(part => part === '.' || part === '..')) return undefined;
  const end = path.normalized.lastIndexOf(path.separator);
  const parent = end < path.anchor.length ? path.anchor : path.normalized.slice(0, end);
  for (const root of directory.roots) {
    const boundary = pathParts(root, windows);
    if (!boundary.anchor) continue;
    const name = key(boundary.normalized);
    const prefix = name.endsWith(path.separator) ? name : name + path.separator;
    if (key(path.normalized).startsWith(prefix) && (key(parent) === name || key(parent).startsWith(prefix))) {
      return parent;
    }
  }
  return undefined;
}

export function rangeMatches(snapshot: FileSnapshot, start: number, end: number, contentRange: string, etag: string,
  bytes: number): boolean {
  return start >= 0 && end >= start && end < snapshot.size && bytes === end - start + 1 &&
    etag === snapshot.etag && contentRange === 'bytes ' + start + '-' + end + '/' + snapshot.size;
}

export function fileSizeText(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MiB';
  return (bytes / 1073741824).toFixed(2) + ' GiB';
}
