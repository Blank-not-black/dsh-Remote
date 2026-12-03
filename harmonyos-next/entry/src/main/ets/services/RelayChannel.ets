import { connection, socket } from '@kit.NetworkKit';
import { cert } from '@kit.DeviceCertificateKit';
import { util } from '@kit.ArkTS';
import { RELAY_HOST_NAME, RELAY_PATH, RELAY_UPGRADE, RelayPairing, certificateFingerprint, certificateNamesHost,
  readRelayPairing } from './RelayPairing';

const TIMEOUT = 6000;
const MAX_HEADER = 8192;
const MAX_QUEUE = 4 * 1024 * 1024;
const LOOPBACK = '127.0.0.1';

class RelayBytes {
  private readonly packets: ArrayBuffer[] = [];
  private size: number = 0;
  private ended: boolean = false;
  private resolveRead?: (packet: ArrayBuffer | undefined) => void;

  add(message: ArrayBuffer): boolean {
    if (this.ended || this.size + message.byteLength > MAX_QUEUE) return false;
    // TLS callbacks can return a native byte view despite the SDK's ArrayBuffer declaration.
    // TCP sends require an ArkTS ArrayBuffer to preserve the ciphertext byte for byte.
    const bytes = new Uint8Array(message.byteLength);
    bytes.set(new Uint8Array(message));
    const packet = bytes.buffer as ArrayBuffer;
    if (this.resolveRead) {
      const resolve = this.resolveRead;
      this.resolveRead = undefined;
      resolve(packet);
      return true;
    }
    this.packets.push(packet);
    this.size += packet.byteLength;
    return true;
  }

  read(): Promise<ArrayBuffer | undefined> {
    const packet = this.packets.shift();
    if (packet) {
      this.size -= packet.byteLength;
      return Promise.resolve(packet);
    }
    if (this.ended) return Promise.resolve(undefined);
    if (this.resolveRead) return Promise.reject(new Error('中转连接已有读取操作。'));
    return new Promise<ArrayBuffer | undefined>(resolve => { this.resolveRead = resolve; });
  }

  end(): void {
    this.ended = true;
    const resolve = this.resolveRead;
    this.resolveRead = undefined;
    resolve?.(undefined);
  }
}

function loopback(port?: number): socket.NetAddress {
  return { address: LOOPBACK, family: 1, port: port ?? 0 };
}

function upgradeAccepted(header: string): boolean {
  const lines = header.split('\r\n');
  if (!/^HTTP\/1\.[01] 101(?: |$)/.test(lines.shift() ?? '')) return false;
  const values = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon <= 0 || /^\s/.test(line)) return false;
    const key = line.slice(0, colon).toLowerCase();
    if (values.has(key)) return false;
    values.set(key, line.slice(colon + 1).trim().toLowerCase());
  }
  return values.get('upgrade') === RELAY_UPGRADE &&
    values.get('connection')?.split(',').some(value => value.trim() === 'upgrade') === true;
}

export class RelayChannel {
  private readonly outerBytes = new RelayBytes();
  private readonly innerBytes = new RelayBytes();
  private readonly bridgeBytes = new RelayBytes();
  private outerTcp?: socket.TCPSocket;
  private innerTcp?: socket.TCPSocket;
  private outer?: socket.TLSSocket;
  private inner?: socket.TLSSocket;
  private listener?: socket.TCPSocketServer;
  private bridge?: socket.TCPSocketConnection;
  private closed: boolean = false;
  private verified: boolean = false;

  private constructor() {}

  static async open(pairingFile: string): Promise<RelayChannel> {
    const pair = await readRelayPairing(pairingFile);
    const channel = new RelayChannel();
    const deadline = setTimeout(() => channel.close(), TIMEOUT * 3);
    try {
      await channel.connect(pair);
      return channel;
    } catch {
      channel.close();
      throw new Error('无法建立已认证的加密中转连接。');
    } finally {
      clearTimeout(deadline);
    }
  }

  read(): Promise<ArrayBuffer | undefined> {
    return this.innerBytes.read();
  }

  async send(bytes: string | ArrayBuffer): Promise<void> {
    if (!this.verified || this.closed || !this.inner) throw new Error('加密连接未就绪。');
    await this.inner.send(bytes);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.outerBytes.end();
    this.bridgeBytes.end();
    this.innerBytes.end();
    if (this.inner) void this.inner.close().catch(() => {});
    else if (this.innerTcp) void this.innerTcp.close().catch(() => {});
    if (this.outer) void this.outer.close().catch(() => {});
    else if (this.outerTcp) void this.outerTcp.close().catch(() => {});
    if (this.bridge) void this.bridge.close().catch(() => {});
    if (this.listener) void this.listener.close().catch(() => {});
  }

  private async connect(pair: RelayPairing): Promise<void> {
    if (pair.expiresAt <= Date.now()) throw new Error('中转设备已过期。');
    const addresses = await connection.getAddressesByName(pair.relayHost);
    if (this.closed) throw new Error('中转连接已关闭。');
    const address = addresses.find(item => item.family === 1) ?? addresses[0];
    if (!address) throw new Error('无法解析中转地址。');
    const outerTcp = socket.constructTCPSocketInstance();
    this.outerTcp = outerTcp;
    await outerTcp.bind({ address: address.family === 2 ? '::' : '0.0.0.0', family: address.family, port: 0 });
    if (this.closed) throw new Error('中转连接已关闭。');
    await outerTcp.connect({ address: { address: address.address, family: address.family, port: pair.relayPort }, timeout: TIMEOUT });
    if (this.closed) throw new Error('中转连接已关闭。');
    const outer = socket.constructTLSSocketInstance(outerTcp);
    this.outer = outer;
    this.watch(outer, this.outerBytes);
    await outer.connect({ address: { address: pair.relayHost, port: pair.relayPort, family: address.family },
      secureOptions: { protocols: [socket.Protocol.TLSv12, socket.Protocol.TLSv13] },
      ALPNProtocols: ['http/1.1'], timeout: TIMEOUT });
    const outerPeer = await cert.createX509Cert(await outer.getRemoteCertificate());
    if (!certificateNamesHost(outerPeer, pair.relayHost) || this.closed) throw new Error('中转证书域名不符。');
    const authority = pair.relayHost + (pair.relayPort === 443 ? '' : ':' + pair.relayPort);
    await outer.send('GET ' + RELAY_PATH + ' HTTP/1.1\r\nHost: ' + authority +
      '\r\nConnection: Upgrade\r\nUpgrade: ' + RELAY_UPGRADE +
      '\r\nAuthorization: DSHRelay ' + pair.routeToken + '\r\n\r\n');
    await this.requireUpgrade();
    await this.connectInner(pair, outer);
  }

  private watch(tls: socket.TLSSocket, bytes: RelayBytes): void {
    tls.on('message', data => { if (!bytes.add(data.message)) this.close(); });
    tls.on('close', () => bytes.end());
    tls.on('error', () => this.close());
  }

  private async requireUpgrade(): Promise<void> {
    const decoder = util.TextDecoder.create('utf-8');
    let size = 0;
    let header = '';
    for (;;) {
      const packet = await this.outerBytes.read();
      if (!packet || (size += packet.byteLength) > MAX_HEADER) break;
      header += decoder.decodeToString(new Uint8Array(packet));
      const end = header.indexOf('\r\n\r\n');
      if (end >= 0) {
        if (end + 4 === header.length && upgradeAccepted(header.slice(0, end))) return;
        break;
      }
    }
    throw new Error('中转升级请求未被接受。');
  }

  private async connectInner(pair: RelayPairing, outer: socket.TLSSocket): Promise<void> {
    if (this.closed) throw new Error('中转连接已关闭。');
    const listener = socket.constructTCPSocketServerInstance();
    const tcp = socket.constructTCPSocketInstance();
    this.listener = listener;
    this.innerTcp = tcp;
    await listener.listen(loopback());
    if (this.closed) throw new Error('中转连接已关闭。');
    const local = await listener.getLocalAddress();
    await tcp.bind(loopback());
    if (this.closed) throw new Error('中转连接已关闭。');
    const client = await tcp.getLocalAddress();
    if (!local.port || !client.port || local.address !== LOOPBACK || client.address !== LOOPBACK) {
      throw new Error('无法建立回环 TLS 通道。');
    }
    // Accept only the endpoint whose loopback port is already bound by this client.
    const accepted = this.acceptPeer(listener, client.port);
    void accepted.catch(() => {});
    await tcp.connect({ address: loopback(local.port), timeout: TIMEOUT });
    const bridge = await accepted;
    this.bridge = bridge;
    if (this.closed) {
      void bridge.close().catch(() => {});
      throw new Error('中转连接已关闭。');
    }
    listener.off('connect');
    await listener.close();
    this.listener = undefined;
    bridge.on('message', data => { if (!this.bridgeBytes.add(data.message)) this.close(); });
    bridge.on('close', () => this.bridgeBytes.end());
    bridge.on('error', () => this.close());
    void this.pipeToOuter(outer);
    void this.pipeToInner(bridge);
    const inner = socket.constructTLSSocketInstance(tcp);
    this.inner = inner;
    this.watch(inner, this.innerBytes);
    await inner.connect({ address: { address: RELAY_HOST_NAME, port: local.port, family: 1 },
      secureOptions: { ca: pair.certificate, protocols: [socket.Protocol.TLSv13] },
      ALPNProtocols: ['http/1.1'], timeout: TIMEOUT });
    const peer = await cert.createX509Cert(await inner.getRemoteCertificate());
    if (await inner.getProtocol() !== 'TLSv1.3' || !certificateNamesHost(peer, RELAY_HOST_NAME) ||
      await certificateFingerprint(peer) !== pair.fingerprint || pair.expiresAt <= Date.now() || this.closed) {
      throw new Error('中转主机证书与配对记录不符。');
    }
    this.verified = true;
  }

  private acceptPeer(listener: socket.TCPSocketServer, expectedPort: number): Promise<socket.TCPSocketConnection> {
    return new Promise<socket.TCPSocketConnection>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        done = true;
        reject(new Error('回环连接建立超时。'));
      }, TIMEOUT);
      listener.on('connect', peer => {
        void peer.getRemoteAddress().then(address => {
          if (done || this.closed || address.port !== expectedPort || address.address !== LOOPBACK) {
            void peer.close().catch(() => {});
            return;
          }
          done = true;
          clearTimeout(timer);
          resolve(peer);
        }).catch(() => { void peer.close().catch(() => {}); });
      });
    });
  }

  private async pipeToOuter(outer: socket.TLSSocket): Promise<void> {
    try {
      for (let chunk = await this.bridgeBytes.read(); chunk && !this.closed; chunk = await this.bridgeBytes.read()) {
        await outer.send(chunk);
      }
    } catch {
      this.close();
    }
  }

  private async pipeToInner(bridge: socket.TCPSocketConnection): Promise<void> {
    try {
      for (let chunk = await this.outerBytes.read(); chunk && !this.closed; chunk = await this.outerBytes.read()) {
        await bridge.send({ data: chunk });
      }
      await bridge.close();
    } catch {
      this.close();
    }
  }
}
