import { common } from '@kit.AbilityKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { registerCustomSkin, forgetCustomSkin } from './Appearance';
import { CustomPack, customSkinId, SKIN_BYTES, SKIN_IMAGES, SKIN_LIMIT, packSkin, parseSkin, skinBytes } from './CustomSkinFormat';
import { readDocument, writeDocument } from './PortableDocuments';

const library = new Map<string, CustomPack>();
const PREFIX = 'user-skin-';
let saving = false;

export function customPack(key: string): CustomPack | undefined {
  const value = library.get(customSkinId(key));
  return value && packSkin(value).id === key ? value : undefined;
}

export function customIcon(key: string, slot: string): string {
  if (!key.startsWith('custom:') || !SKIN_IMAGES.includes(slot)) return '';
  return customPack(key)?.images?.[slot] ?? '';
}

function location(context: common.UIAbilityContext, id: string): string {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw new Error('INVALID_ID');
  return context.filesDir + '/' + PREFIX + id + '.json';
}

function install(pack: CustomPack): void {
  const old = library.get(pack.id);
  if (old) forgetCustomSkin(packSkin(old).id);
  library.set(pack.id, pack);
  registerCustomSkin(packSkin(pack));
}

async function loadPack(context: common.UIAbilityContext, id: string): Promise<void> {
  if (library.has(id)) return;
  const pack = parseSkin(await readDocument(location(context, id), SKIN_BYTES));
  if (pack.id === id && !library.has(id)) install(pack);
}

export async function restoreSkin(context: common.UIAbilityContext, key: string): Promise<string> {
  const id = customSkinId(key);
  if (!id) return key;
  await loadPack(context, id);
  const selected = library.get(id);
  return selected ? packSkin(selected).id : key;
}

export async function installedSkins(context: common.UIAbilityContext): Promise<CustomPack[]> {
  const names = await fileIo.listFile(context.filesDir);
  for (const name of names) {
    if (library.size >= SKIN_LIMIT) break;
    const id = /^user-skin-([a-z][a-z0-9-]{0,39})\.json$/.exec(name)?.[1];
    if (!id) continue;
    try {
      await loadPack(context, id);
    } catch {
      // One incomplete file must not interfere with other skins or startup.
    }
  }
  return Array.from(library.values());
}

async function checkImages(pack: CustomPack): Promise<void> {
  if (!pack.images) return;
  for (const slot of Object.keys(pack.images)) {
    const bytes = skinBytes(slot, pack.images[slot]);
    const source = image.createImageSource(bytes);
    if (!source) throw new Error('INVALID_IMAGE');
    try {
      const info = await source.getImageInfo(0);
      const edge = slot === 'wallpaper' ? 2560 : slot === 'portrait' ? 2048 : 512;
      if (!info.size.width || !info.size.height || info.size.width > edge || info.size.height > edge) throw new Error('INVALID_IMAGE');
      const bitmap = await source.createPixelMap({ desiredSize: { width: 64, height: 64 } });
      await bitmap.release();
    } finally {
      await source.release();
    }
  }
}

// Write only a sibling staging file until decoding and validation have succeeded.
export async function saveSkin(context: common.UIAbilityContext, draft: CustomPack, expected: number): Promise<CustomPack> {
  if (saving) throw new Error('BUSY');
  saving = true;
  try {
    const json = JSON.stringify(draft);
    const clean = parseSkin(json);
    const previous = library.get(clean.id);
    if ((previous?.revision ?? 0) !== expected || (previous && clean.revision <= previous.revision)) throw new Error('STALE');
    if (!previous && library.size >= SKIN_LIMIT) throw new Error('FULL');
    await checkImages(clean);
    const dest = location(context, clean.id);
    const staging = dest + '.part';
    try {
      await writeDocument(staging, json);
      await fileIo.rename(staging, dest);
    } catch {
      try { await fileIo.unlink(staging); } catch {}
      throw new Error('WRITE_FAILED');
    }
    install(clean);
    return clean;
  } finally {
    saving = false;
  }
}

export async function removeSkin(context: common.UIAbilityContext, key: string): Promise<void> {
  const item = customPack(key);
  if (!item || saving) throw new Error('STALE');
  saving = true;
  try {
    await fileIo.unlink(location(context, item.id));
    library.delete(item.id);
    forgetCustomSkin(key);
  } finally {
    saving = false;
  }
}

export async function chooseSkinImage(context: common.UIAbilityContext, slot: string): Promise<string | undefined> {
  if (!SKIN_IMAGES.includes(slot)) throw new Error('INVALID_SLOT');
  const options = new picker.DocumentSelectOptions();
  options.maxSelectNumber = 1;
  options.fileSuffixFilters = ['图片|.png,.jpg,.jpeg,.webp'];
  const files = await new picker.DocumentViewPicker(context).select(options);
  if (!files.length) return undefined;
  const input = await fileIo.open(files[0], fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(input.fd)).size;
    if (size < 1 || size > 32 * 1024 * 1024) throw new Error('PHOTO_TOO_LARGE');
    const source = image.createImageSource(input.fd);
    if (!source) throw new Error('INVALID_IMAGE');
    try {
      const info = await source.getImageInfo(0);
      const width = info.size.width;
      const height = info.size.height;
      if (!width || !height || Math.max(width, height) > 8192 || width * height > 32000000) throw new Error('PHOTO_TOO_LARGE');
      const wall = slot === 'wallpaper';
      const edge = wall ? 2160 : slot === 'portrait' ? 1400 : 256;
      const limit = wall ? 990000 : slot === 'portrait' ? 700000 : 32000;
      for (let side = edge; side >= 48; side = Math.floor(side * 0.72)) {
        const factor = Math.min(1, side / Math.max(width, height));
        const map = await source.createPixelMap({ desiredSize: {
          width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) } });
        const packer = image.createImagePacker();
        try {
          const format = wall ? 'image/jpeg' : 'image/png';
          const output = await packer.packToData(map, { format: format, quality: 84 });
          if (output.byteLength > limit * 0.75) continue;
          const text = 'data:' + format + ';base64,' + new util.Base64Helper().encodeToStringSync(new Uint8Array(output));
          skinBytes(slot, text);
          return text;
        } finally {
          await packer.release();
          await map.release();
        }
      }
      throw new Error('PHOTO_TOO_LARGE');
    } finally {
      await source.release();
    }
  } finally {
    await fileIo.close(input.fd);
  }
}
