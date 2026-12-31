import { util } from '@kit.ArkTS';
import { Skin, contrastRatio, luminance } from './Appearance';

export const SKIN_BYTES = 2 * 1024 * 1024;
export const SKIN_LIMIT = 12;
export const SKIN_IMAGES: string[] = ['wallpaper', 'portrait', 'avatar', 'chat', 'files', 'devices', 'more',
  'commands', 'attachment', 'send', 'back', 'host', 'relay', 'pages', 'plugins', 'schedule', 'receipts',
  'general', 'model', 'notify', 'about'];
// Use stable control identifiers. Labels and user-supplied names never select an image.
export function skinControlSlot(control: string): string {
  const slots: Record<string, string> = {
    'open_device_hub': 'devices', 'open_cloud_relay': 'relay', 'open_host_tools': 'pages', 'tool_extensions': 'pages',
    'open_plugins': 'plugins', 'open_operation_receipts': 'receipts', 'open_appearance': 'general',
    'open_notification_settings': 'notify', 'side_notifications': 'notify', 'open_app_about': 'about',
    'more_open_connection_status': 'host', 'open_connection_status': 'host', 'open_host_schedule': 'schedule',
    'side_schedule': 'schedule', 'open_model_providers': 'model', 'pick_chat_file': 'attachment',
    'open_send_preferences': 'send', 'open_host_files': 'files', 'side_rail_plugins': 'plugins',
    'side_rail_files': 'files', 'side_rail_settings': 'general', 'side_rail_version': 'about',
    'side_rail_groups': 'host', 'side_rail_operations': 'receipts', 'setup_about': 'about', 'more_host': 'host'
  };
  return Object.keys(slots).includes(control) ? slots[control] : '';
}

export const SKIN_COLORS: string[] = ['background', 'panel', 'text', 'muted', 'accent', 'onAccent'];

export interface WallLayout {
  fit?: string;
  opacity?: number;
  x?: number;
  y?: number;
  tileSize?: number;
}

export interface CustomPack {
  schema: string;
  version: number;
  id: string;
  name: string;
  revision: number;
  mode: string;
  colors: Record<string, string>;
  radius?: number;
  pattern?: string;
  images?: Record<string, string>;
  wallpaper?: WallLayout;
}

function requireField(ok: boolean): void {
  if (!ok) throw new Error('INVALID_SKIN');
}

function only(value: Object, names: string[]): void {
  requireField(!!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => names.includes(key)));
}

function dimension(value: number, maximum: number): void {
  requireField(Number.isInteger(value) && value > 0 && value <= maximum);
}

function jpegDimensions(bytes: DataView): void {
  requireField(bytes.getUint16(0) === 0xffd8 && bytes.getUint16(bytes.byteLength - 2) === 0xffd9);
  let found = false;
  let offset = 2;
  while (offset + 4 < bytes.byteLength) {
    requireField(bytes.getUint8(offset++) === 255);
    while (bytes.getUint8(offset) === 255) offset++;
    const marker = bytes.getUint8(offset++);
    const size = bytes.getUint16(offset);
    requireField(size >= 2 && offset + size <= bytes.byteLength - 2);
    if (marker === 0xda) {
      requireField(found && size >= 8 && offset + size < bytes.byteLength - 2);
      return;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      requireField(!found && [0xc0, 0xc2].includes(marker) && size >= 11);
      dimension(bytes.getUint16(offset + 3), 2560);
      dimension(bytes.getUint16(offset + 5), 2560);
      found = true;
    }
    offset += size;
  }
  throw new Error('INVALID_JPEG');
}

function pngDimensions(bytes: DataView, side: number): void {
  requireField(bytes.getUint32(0) === 0x89504e47 && bytes.getUint32(4) === 0x0d0a1a0a &&
    bytes.getUint32(8) === 13 && bytes.getUint32(12) === 0x49484452);
  dimension(bytes.getUint32(16), side);
  dimension(bytes.getUint32(20), side);
  let data = false;
  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const length = bytes.getUint32(offset);
    const type = bytes.getUint32(offset + 4);
    // Reject animated PNGs before asking the platform decoder to load any frame.
    requireField(![0x6163544c, 0x6663544c, 0x66644154].includes(type));
    offset += 12 + length;
    if (type === 0x49444154 && length) data = true;
    if (type === 0x49454e44) {
      requireField(data && !length && offset === bytes.byteLength);
      return;
    }
  }
  throw new Error('INVALID_PNG');
}

export function skinBytes(slot: string, image: string): ArrayBuffer {
  requireField(typeof image === 'string' && SKIN_IMAGES.includes(slot));
  const jpeg = slot === 'wallpaper' && image.startsWith('data:image/jpeg;base64,');
  requireField(jpeg || image.startsWith('data:image/png;base64,'));
  const b64 = image.slice(image.indexOf(',') + 1);
  requireField(/^[A-Za-z0-9+/]+={0,2}$/.test(b64) && b64.length % 4 === 0);
  const codec = new util.Base64Helper();
  const binary = codec.decodeSync(b64);
  requireField(codec.encodeToStringSync(binary) === b64);
  const buffer = binary.slice().buffer as ArrayBuffer;
  if (jpeg) jpegDimensions(new DataView(buffer));
  else pngDimensions(new DataView(buffer), slot === 'wallpaper' ? 2560 : slot === 'portrait' ? 2048 : 512);
  return buffer;
}

export function parseSkin(text: string): CustomPack {
  requireField(typeof text === 'string' && text.length <= SKIN_BYTES && new util.TextEncoder().encodeInto(text).length <= SKIN_BYTES);
  const pack = JSON.parse(text.replace(/^\uFEFF/, '')) as CustomPack;
  only(pack, ['schema', 'version', 'id', 'name', 'revision', 'mode', 'colors', 'radius', 'pattern', 'images', 'wallpaper']);
  requireField(pack.schema === 'dsh-skin' && pack.version === 1 && typeof pack.id === 'string' &&
    /^[a-z][a-z0-9-]{0,39}$/.test(pack.id) && typeof pack.name === 'string' &&
    pack.name.length <= 40 && !!pack.name.trim() && !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069<>]/.test(pack.name) &&
    Number.isSafeInteger(pack.revision) && pack.revision > 0 && ['light', 'dark'].includes(pack.mode));
  const c = pack.colors;
  only(c, SKIN_COLORS);
  for (const key of SKIN_COLORS) requireField(typeof c[key] === 'string' && /^#[0-9a-fA-F]{6}$/.test(c[key]));
  for (const bg of ['background', 'panel']) {
    requireField(pack.mode === 'light' ? luminance(c[bg]) >= 0.75 : luminance(c[bg]) <= 0.06);
    for (const fg of ['text', 'muted', 'accent']) requireField(contrastRatio(c[fg], c[bg]) >= 4.5);
  }
  requireField(contrastRatio(c.accent, c.onAccent) >= 4.5);
  if (pack.radius !== undefined) requireField(Number.isInteger(pack.radius) && pack.radius >= 0 && pack.radius <= 24);
  if (pack.pattern !== undefined) requireField(['none', 'grid', 'dots'].includes(pack.pattern));
  if (pack.images !== undefined) {
    only(pack.images, SKIN_IMAGES);
    for (const slot of Object.keys(pack.images)) skinBytes(slot, pack.images[slot]);
  }
  if (pack.wallpaper !== undefined) {
    const wall = pack.wallpaper;
    only(wall, ['fit', 'opacity', 'x', 'y', 'tileSize']);
    if (wall.fit !== undefined) requireField(['cover', 'contain', 'tile'].includes(wall.fit));
    for (const value of [wall.opacity, wall.x, wall.y]) {
      if (value !== undefined) requireField(Number.isInteger(value) && value >= 0 && value <= 100);
    }
    if (wall.tileSize !== undefined) requireField(Number.isInteger(wall.tileSize) && wall.tileSize >= 32 && wall.tileSize <= 512);
  }
  return pack;
}

export function packSkin(pack: CustomPack): Skin {
  const c = pack.colors;
  return { id: 'custom:' + pack.id + '@' + pack.revision, label: pack.name, dark: pack.mode === 'dark',
    canvas: c.background, surface: c.panel, ink: c.text, muted: c.muted, accent: c.accent,
    onAccent: c.onAccent, accentText: c.accent, customRadius: pack.radius };
}

export function customSkinId(value: string): string {
  return typeof value === 'string' ? /^custom:([a-z][a-z0-9-]{0,39})@[1-9][0-9]{0,15}$/.exec(value)?.[1] ?? '' : '';
}
