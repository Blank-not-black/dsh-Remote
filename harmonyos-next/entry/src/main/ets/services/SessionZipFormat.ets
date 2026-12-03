export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
export const ZIP_TAIL_BYTES = 65535 + 22 + 76;
const LOCAL_RECORD = 0x04034b50;
const CENTRAL_RECORD = 0x02014b50;
const END_RECORD = 0x06054b50;
const ZIP64_RECORD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;

export interface ZipDirectory {
  start: number;
  entries: number;
}

export function sessionZipName(sessionId: string): string {
  const safeId = sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
  return 'dsh-session-' + (safeId || 'export') + '.zip';
}

function small64(view: DataView, offset: number): number {
  return view.getUint32(offset + 4, true) === 0 ? view.getUint32(offset, true) : -1;
}

export function zipDirectory(tail: ArrayBuffer, total: number): ZipDirectory | undefined {
  if (total < tail.byteLength || total > MAX_EXPORT_BYTES) return undefined;
  const view = new DataView(tail);
  const base = total - tail.byteLength;
  for (let end = tail.byteLength - 22; end >= 0; end--) {
    if (view.getUint32(end, true) !== END_RECORD ||
      end + 22 + view.getUint16(end + 20, true) !== tail.byteLength) continue;
    if (view.getUint32(end + 4, true) !== 0 ||
      view.getUint16(end + 8, true) !== view.getUint16(end + 10, true)) continue;
    let entries = view.getUint16(end + 10, true);
    let size = view.getUint32(end + 12, true);
    let start = view.getUint32(end + 16, true);
    let directoryEnd = base + end;
    if (end >= 20 && view.getUint32(end - 20, true) === ZIP64_LOCATOR) {
      const locator = end - 20;
      const recordOffset = small64(view, locator + 8) - base;
      if (view.getUint32(locator + 4, true) !== 0 || view.getUint32(locator + 16, true) !== 1 ||
        recordOffset < 0 || recordOffset + 56 > locator || view.getUint32(recordOffset, true) !== ZIP64_RECORD ||
        small64(view, recordOffset + 4) !== locator - recordOffset - 12 ||
        view.getUint32(recordOffset + 16, true) !== 0 || view.getUint32(recordOffset + 20, true) !== 0 ||
        small64(view, recordOffset + 24) !== small64(view, recordOffset + 32)) continue;
      entries = small64(view, recordOffset + 32);
      size = small64(view, recordOffset + 40);
      start = small64(view, recordOffset + 48);
      directoryEnd = base + recordOffset;
    } else if (size === 0xffffffff || start === 0xffffffff) {
      continue;
    }
    if (start < 0 || size < 0 || entries < 0 || start + size !== directoryEnd) continue;
    if (entries === 0 ? size === 0 && start === 0 : start >= 30 && size >= entries * 46) {
      return { start: start, entries: entries };
    }
  }
  return undefined;
}

export function hasZipRecord(data: ArrayBuffer, directory: boolean): boolean {
  if (data.byteLength < 4) return false;
  return new DataView(data).getUint32(0, true) === (directory ? CENTRAL_RECORD : LOCAL_RECORD);
}
