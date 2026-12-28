import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { TUNNEL_PATH } from './RelayPairing';
import { RelayResponseReader } from './RelayResponseReader';
import { RelaySocketMessage, acceptedSocketUpgrade, maskedSocketControl, readSocketFrame } from './RelaySocketFrames';

// Only encrypted inner TLS bytes are passed through this RFC 6455 carrier.
// The relay's direct upgrade is a separate protocol and remains unchanged.
export function tunnelFrame(data: Uint8Array, mask: Uint8Array): ArrayBuffer {
  if (!data.length || data.length > 65535 || mask.length !== 4) throw new Error('INVALID_TUNNEL_PACKET');
  const offset = data.length < 126 ? 2 : 4;
  const packet = new Uint8Array(offset + 4 + data.length);
  packet[0] = 0x82;
  packet[1] = 0x80 | (offset === 2 ? data.length : 126);
  if (offset === 4) new DataView(packet.buffer).setUint16(2, data.length);
  packet.set(mask, offset);
  for (let i = 0; i < data.length; i++) packet[offset + 4 + i] = data[i] ^ mask[i % 4];
  return packet.buffer as ArrayBuffer;
}

export class RelayTunnel {
  private readonly reader: RelayResponseReader;
  private readonly send: (data: ArrayBuffer) => Promise<void>;
  private readonly random = cryptoFramework.createRandom();
  private readonly parts = new RelaySocketMessage();
  private sending: Promise<void> = Promise.resolve();

  constructor(read: () => Promise<ArrayBuffer | undefined>, send: (data: ArrayBuffer) => Promise<void>) {
    this.reader = new RelayResponseReader(read);
    this.send = send;
  }

  async start(host: string, route: string): Promise<void> {
    const base64 = new util.Base64Helper();
    const key = base64.encodeToStringSync(this.random.generateRandomSync(16).data);
    const encoder = new util.TextEncoder();
    const md = cryptoFramework.createMd('SHA1');
    await md.update({ data: encoder.encodeInto(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11') });
    const accept = base64.encodeToStringSync((await md.digest()).data);
    const header = 'GET ' + TUNNEL_PATH + ' HTTP/1.1\r\nHost: ' + host +
      '\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ' + key +
      '\r\nAuthorization: DSHRelay ' + route + '\r\n\r\n';
    await this.send(encoder.encodeInto(header).slice().buffer as ArrayBuffer);
    const reply = await this.reader.head();
    if (!acceptedSocketUpgrade(reply.status, reply.headers, accept)) throw new Error('INVALID_TUNNEL_UPGRADE');
  }

  private queue(data: ArrayBuffer): Promise<void> {
    this.sending = this.sending.then(() => this.send(data));
    return this.sending;
  }

  async write(buffer: ArrayBuffer): Promise<void> {
    for (let start = 0; start < buffer.byteLength; start += 32768) {
      const part = new Uint8Array(buffer, start, Math.min(32768, buffer.byteLength - start));
      await this.queue(tunnelFrame(part, this.random.generateRandomSync(4).data));
    }
  }

  async read(): Promise<ArrayBuffer | undefined> {
    while (true) {
      const frame = await readSocketFrame(length => this.reader.readBytes(length));
      if (frame.opcode === 8) return undefined;
      if (frame.opcode === 9) {
        await this.queue(maskedSocketControl(10, frame.payload, this.random.generateRandomSync(4).data));
        continue;
      }
      if (frame.opcode === 10) continue;
      if (frame.opcode !== 0 && frame.opcode !== 2) throw new Error('INVALID_TUNNEL_FRAME');
      const value = this.parts.add(frame);
      if (value?.length) return value.buffer as ArrayBuffer;
    }
  }
}
