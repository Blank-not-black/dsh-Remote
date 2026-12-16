const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGE_FRAMES = 1024;

export interface RelaySocketFrame {
  opcode: number;
  final: boolean;
  payload: Uint8Array;
}

function invalidFrame(): Error {
  return new Error('加密中转的实时消息格式有误。');
}

export function acceptedSocketUpgrade(status: number, headers: Record<string, string>, accept: string): boolean {
  return status === 101 && headers['upgrade']?.toLowerCase() === 'websocket' &&
    headers['connection']?.toLowerCase().split(',').some(value => value.trim() === 'upgrade') === true &&
    headers['sec-websocket-accept'] === accept &&
    headers['sec-websocket-extensions'] === undefined && headers['sec-websocket-protocol'] === undefined;
}

export async function readSocketFrame(read: (length: number) => Promise<ArrayBuffer>): Promise<RelaySocketFrame> {
  const head = new Uint8Array(await read(2));
  const final = (head[0] & 0x80) !== 0;
  const opcode = head[0] & 0x0f;
  let length = head[1] & 0x7f;
  if ((head[0] & 0x70) !== 0 || (head[1] & 0x80) !== 0 ||
    ![0, 1, 2, 8, 9, 10].includes(opcode) || (opcode >= 8 && (!final || length > 125))) {
    throw invalidFrame();
  }
  if (length === 126) {
    const extended = new Uint8Array(await read(2));
    length = extended[0] * 256 + extended[1];
    if (length < 126) throw invalidFrame();
  } else if (length === 127) {
    const extended = new DataView(await read(8));
    length = extended.getUint32(4);
    if (extended.getUint32(0) !== 0 || length < 65536 || length > MAX_MESSAGE_BYTES) throw invalidFrame();
  }
  return { opcode: opcode, final: final, payload: new Uint8Array(await read(length)) };
}

export function maskedSocketControl(opcode: number, payload: Uint8Array, mask: Uint8Array): ArrayBuffer {
  if (![8, 9, 10].includes(opcode) || payload.length > 125 || mask.length !== 4) throw invalidFrame();
  const bytes = new Uint8Array(6 + payload.length);
  bytes[0] = 0x80 | opcode;
  bytes[1] = 0x80 | payload.length;
  bytes.set(mask, 2);
  for (let i = 0; i < payload.length; i++) bytes[6 + i] = payload[i] ^ mask[i % 4];
  return bytes.buffer as ArrayBuffer;
}

export function socketCloseCodeValid(payload: Uint8Array): boolean {
  if (payload.length === 0) return true;
  if (payload.length === 1) return false;
  const code = payload[0] * 256 + payload[1];
  return (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999);
}

export class RelaySocketMessage {
  private readonly parts: Uint8Array[] = [];
  private bytes: number = 0;

  add(frame: RelaySocketFrame): Uint8Array | undefined {
    if ((frame.opcode === 0) !== (this.parts.length > 0)) throw invalidFrame();
    if (frame.final && this.parts.length === 0) return frame.payload;
    if (this.parts.length >= MAX_MESSAGE_FRAMES || frame.payload.length > MAX_MESSAGE_BYTES - this.bytes) throw invalidFrame();
    this.parts.push(frame.payload);
    this.bytes += frame.payload.length;
    if (!frame.final) return undefined;
    const output = new Uint8Array(this.bytes);
    let offset = 0;
    for (const part of this.parts) {
      output.set(part, offset);
      offset += part.length;
    }
    this.parts.length = 0;
    this.bytes = 0;
    return output;
  }
}
