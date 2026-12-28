import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo, picker } from '@kit.CoreFileKit';

export async function chooseDocument(context: common.UIAbilityContext, maxBytes: number): Promise<string | undefined> {
  const options = new picker.DocumentSelectOptions();
  options.maxSelectNumber = 1;
  const files = await new picker.DocumentViewPicker(context).select(options);
  if (!files.length) return undefined;
  return readDocument(files[0], maxBytes);
}

export async function readDocument(uri: string, maxBytes: number): Promise<string> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const stat = await fileIo.stat(file.fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw new Error('DOCUMENT_SIZE');
    const bytes = new Uint8Array(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const packet = new ArrayBuffer(Math.min(65536, bytes.length - offset));
      const count = await fileIo.read(file.fd, packet, { offset: offset });
      if (count <= 0 || count > packet.byteLength) throw new Error('DOCUMENT_READ');
      bytes.set(new Uint8Array(packet, 0, count), offset);
      offset += count;
    }
    return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes).replace(/^\uFEFF/, '');
  } finally {
    await fileIo.close(file.fd);
  }
}

export async function writeDocument(uri: string, text: string): Promise<void> {
  const data = new util.TextEncoder().encodeInto(text).slice().buffer as ArrayBuffer;
  const file = await fileIo.open(uri, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    for (let offset = 0; offset < data.byteLength;) {
      const count = await fileIo.write(file.fd, offset === 0 ? data : data.slice(offset));
      if (count <= 0 || count > data.byteLength - offset) throw new Error('DOCUMENT_WRITE');
      offset += count;
    }
    await fileIo.fsync(file.fd);
  } finally {
    await fileIo.close(file.fd);
  }
}

export async function exportDocument(context: common.UIAbilityContext, filename: string, text: string): Promise<boolean> {
  const options = new picker.DocumentSaveOptions();
  options.newFileNames = [filename];
  const files = await new picker.DocumentViewPicker(context).save(options);
  if (!files.length) return false;
  await writeDocument(files[0], text);
  return true;
}
