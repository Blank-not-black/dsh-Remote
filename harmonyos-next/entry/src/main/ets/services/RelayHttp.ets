import { util } from '@kit.ArkTS';
import { RelayChannel } from './RelayChannel';
import { RELAY_HOST_NAME, TUNNEL_PATH } from './RelayPairing';
import { RelayHttpHead, RelayHttpResponse, RelayResponseReader } from './RelayResponseReader';

export interface RelayHttpRequest {
  method: string;
  route: string;
  headers: Object;
  body?: string | ArrayBuffer;
  timeout: number;
  maxBytes?: number;
}

const DEFAULT_LIMIT = 5 * 1024 * 1024;
const MAX_REQUESTS = 16;
const OUTBOUND_HEADERS = ['Authorization', 'Content-Type', 'X-Dsh-Remote-Client', 'Range', 'If-Range', 'X-Dsh-Remote-Inbox-Key'];

export class RelayHttp {
  private readonly origin: string;
  private readonly pairing: string;
  private readonly channels = new Set<RelayChannel>();
  readonly quickTunnel: boolean;
  private pending: number = 0;
  private closed: boolean = false;

  constructor(origin: string, pairing: string) {
    this.origin = origin;
    this.pairing = pairing;
    // Quick tunnels expose polling but intentionally do not proxy the push endpoint.
    // RelayChannel.open still verifies the entire file and pins the server before each request.
    try {
      this.quickTunnel = (JSON.parse(pairing) as Record<string, string>).relayUrl.endsWith(TUNNEL_PATH);
    } catch {
      this.quickTunnel = false;
    }
  }

  close(): void {
    this.closed = true;
    this.channels.forEach(channel => channel.close());
    this.channels.clear();
  }

  async request(input: RelayHttpRequest): Promise<RelayHttpResponse> {
    return this.withResponse<RelayHttpResponse>(input,
      reader => reader.response(input.method === 'HEAD', input.maxBytes ?? DEFAULT_LIMIT));
  }

  async stream(input: RelayHttpRequest, onHead: (head: RelayHttpHead) => void,
    write: (bytes: ArrayBuffer) => void): Promise<void> {
    return this.withResponse<void>(input, async reader => {
      const head = await reader.finalHead();
      onHead(head);
      await reader.streamBody(head, input.maxBytes ?? DEFAULT_LIMIT, write);
    });
  }

  private async withResponse<T>(input: RelayHttpRequest, use: (reader: RelayResponseReader) => Promise<T>): Promise<T> {
    const pushChange = !this.quickTunnel && input.route === '/api/harmony-push' &&
      (input.method === 'PUT' || (input.method === 'DELETE' && input.body === undefined));
    if ((!/^(GET|HEAD|POST)$/.test(input.method) && !pushChange) || !/^\/(?!\/)[\x21-\x7e]*$/.test(input.route) ||
      /[\\#]/.test(input.route)) throw new Error('加密中转的请求地址无效。');

    const body = typeof input.body === 'string' ?
      new util.TextEncoder().encodeInto(input.body).buffer as ArrayBuffer : input.body;
    const headers = input.headers as Record<string, string>;
    let fields = '';
    for (const name of OUTBOUND_HEADERS) {
      const value = headers[name];
      if (value === undefined) continue;
      if (/[^\x20-\x7e]/.test(value)) throw new Error('加密中转的请求头无效。');
      fields += name + ': ' + value + '\r\n';
    }
    if (input.method === 'POST' || input.method === 'PUT') fields += 'Content-Length: ' + (body?.byteLength ?? 0) + '\r\n';

    return this.withChannel<T>(async transport => {
      const deadline = setTimeout(() => transport.close(), input.timeout);
      try {
        await transport.send(input.method + ' ' + input.route + ' HTTP/1.1\r\nHost: ' + RELAY_HOST_NAME +
          '\r\nConnection: close\r\nAccept-Encoding: identity\r\nX-DSH-Relay-Device: ' + transport.deviceCredential +
          '\r\n' + fields + '\r\n');
        if (body?.byteLength) await transport.send(body);
        const reader = new RelayResponseReader(() => transport.read());
        return await use(reader);
      } finally {
        clearTimeout(deadline);
      }
    });
  }

  async withChannel<T>(use: (channel: RelayChannel) => Promise<T>, attach?: (channel: RelayChannel) => void): Promise<T> {
    if (this.closed || this.pending >= MAX_REQUESTS) throw new Error('加密中转连接暂不可用。');
    let channel: RelayChannel | undefined;
    this.pending++;
    try {
      const transport = await RelayChannel.open(this.pairing, opened => {
        if (this.closed || opened.origin !== this.origin) throw new Error('加密中转的主机与配对记录不符。');
        channel = opened;
        this.channels.add(opened);
        attach?.(opened);
      });
      if (this.closed) throw new Error('加密中转连接已关闭。');
      const response = await use(transport);
      if (this.closed) throw new Error('加密中转连接已关闭。');
      return response;
    } finally {
      if (channel) {
        this.channels.delete(channel);
        channel.close();
      }
      this.pending--;
    }
  }
}
