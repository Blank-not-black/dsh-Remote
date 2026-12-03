import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { RelayChannel } from './RelayChannel';
import { RelayHttp } from './RelayHttp';
import { RELAY_HOST_NAME } from './RelayPairing';
import { RelayResponseReader } from './RelayResponseReader';
import { RelaySocketMessage, acceptedSocketUpgrade, maskedSocketControl, readSocketFrame,
  socketCloseCodeValid } from './RelaySocketFrames';

const PING_INTERVAL = 30000;
const PONG_TIMEOUT = 30000;
const WEB_SOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class RelayWebSocket {
  private readonly relay: RelayHttp;
  private readonly route: string;
  private readonly headers: Object;
  private readonly random = cryptoFramework.createRandom();
  private readonly base64 = new util.Base64Helper();
  private channel?: RelayChannel;
  private closed: boolean = false;
  private outgoing: Promise<void> = Promise.resolve();
  private pingTimer: number = -1;
  private pongTimer: number = -1;
  private expectedPong?: Uint8Array;

  constructor(relay: RelayHttp, route: string, headers: Object) {
    this.relay = relay;
    this.route = route;
    this.headers = headers;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.channel?.close();
  }

  async run(open: () => void, message: (text: string) => void): Promise<void> {
    if (this.closed || !/^\/api\/events\.(mux|host)\?[\x21-\x7e]+$/.test(this.route) || /[\\#]/.test(this.route)) {
      throw new Error('加密中转的实时连接地址无效。');
    }
    const headers = this.headers as Record<string, string>;
    const authorization = headers['Authorization'];
    if (authorization && /[^\x20-\x7e]/.test(authorization)) throw new Error('实时连接凭据无效。');
    const key = this.base64.encodeToStringSync(this.random.generateRandomSync(16).data);
    // RFC 6455 uses SHA-1 for the upgrade challenge. TLS authenticates the peer.
    const md = cryptoFramework.createMd('SHA1');
    await md.update({ data: new util.TextEncoder().encodeInto(key + WEB_SOCKET_GUID) });
    const accept = this.base64.encodeToStringSync((await md.digest()).data);
    try {
      await this.relay.withChannel<void>(async channel => {
        if (this.closed) return;
        await channel.send('GET ' + this.route + ' HTTP/1.1\r\nHost: ' + RELAY_HOST_NAME +
          '\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ' + key +
          '\r\nX-Dsh-Remote-Client: app\r\nX-DSH-Relay-Device: ' + channel.deviceCredential +
          (authorization ? '\r\nAuthorization: ' + authorization : '') + '\r\n\r\n');
        const reader = new RelayResponseReader(() => channel.read());
        const response = await reader.head();
        if (!acceptedSocketUpgrade(response.status, response.headers, accept)) {
          throw new Error('加密中转的实时连接升级未通过校验。');
        }
        if (this.closed) return;
        open();
        if (this.closed) return;
        this.schedulePing();
        await this.receive(reader, message);
      }, channel => {
        if (this.closed) throw new Error('实时连接已关闭。');
        this.channel = channel;
      });
    } finally {
      this.close();
    }
  }

  private async receive(reader: RelayResponseReader, message: (text: string) => void): Promise<void> {
    const decoding = util.TextDecoder.create('utf-8', { fatal: true, ignoreBOM: true });
    const fragments = new RelaySocketMessage();
    while (!this.closed) {
      const frame = await readSocketFrame(length => reader.readBytes(length));
      if (this.closed) return;
      switch (frame.opcode) {
        case 8:
          if (!socketCloseCodeValid(frame.payload)) throw new Error('实时连接返回了无效的关闭帧。');
          if (frame.payload.length > 2) decoding.decodeToString(frame.payload.subarray(2));
          await this.control(8, frame.payload);
          return;
        case 9:
          await this.control(10, frame.payload);
          break;
        case 10:
          this.pong(frame.payload);
          break;
        default: {
          const data = fragments.add(frame);
          if (data) message(decoding.decodeToString(data));
          break;
        }
      }
    }
  }

  private control(opcode: number, payload: Uint8Array): Promise<void> {
    const data = maskedSocketControl(opcode, payload, this.random.generateRandomSync(4).data);
    const pending = this.outgoing.then(async () => {
      if (!this.closed) await this.channel?.send(data);
    });
    this.outgoing = pending.catch(() => {});
    return pending;
  }

  private schedulePing(): void {
    this.pingTimer = setTimeout(() => {
      void this.ping().catch(() => this.close());
    }, PING_INTERVAL);
  }

  private async ping(): Promise<void> {
    if (this.closed) return;
    this.expectedPong = this.random.generateRandomSync(8).data;
    this.pongTimer = setTimeout(() => this.close(), PONG_TIMEOUT);
    await this.control(9, this.expectedPong);
  }

  private pong(payload: Uint8Array): void {
    const expected = this.expectedPong;
    if (!expected || payload.length !== expected.length || !expected.every((byte, index) => payload[index] === byte)) return;
    this.expectedPong = undefined;
    clearTimeout(this.pongTimer);
    this.schedulePing();
  }
}
