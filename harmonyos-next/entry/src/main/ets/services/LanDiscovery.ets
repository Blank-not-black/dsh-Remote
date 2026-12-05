import { connection, socket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  DiscoverySend,
  LAN_DISCOVERY_MAX_REPLY_BYTES,
  LAN_DISCOVERY_PORT,
  LAN_DISCOVERY_RESEND_MS,
  LAN_DISCOVERY_WINDOW_MS,
  LanDiscoveryError,
  LanDiscoveryHost,
  LanDiscoveryPhase,
  discoveryHost,
  discoveryQueryText,
  discoveryWindowExpired,
  parseDiscoveryReply,
  pruneDiscoveryHosts,
  recentDiscoveryLatency,
  recordDiscoverySend,
  rememberDiscoveryHost,
  sameSubnet,
  subnetBroadcast,
  validIPv4Address
} from './LanDiscoveryProtocol';

const TICK_MS = 100;
const PERMISSION_DENIED = 201;

export interface LanDiscoveryView {
  phase: LanDiscoveryPhase;
  error: LanDiscoveryError | '';
  hosts: LanDiscoveryHost[];
}

interface WifiLink {
  handle: connection.NetHandle;
  address: string;
  prefix: number;
}

interface WifiLookup {
  link?: WifiLink;
  error?: LanDiscoveryError;
}

/**
 * A six-second, user-initiated IPv4 UDP broadcast search on the current Wi-Fi network.
 * It never connects to a host and never changes system network settings; the user still
 * confirms the address and credential on the pairing page.
 */
export class LanDiscovery {
  private readonly update: (view: LanDiscoveryView) => void;
  private udp?: socket.UDPSocket;
  private timer: number = -1;
  private generation: number = 0;
  private active: boolean = false;
  private phase: LanDiscoveryPhase = 'idle';
  private error: LanDiscoveryError | '' = '';
  private hosts: LanDiscoveryHost[] = [];
  private sends: DiscoverySend[] = [];
  private deadline: number = 0;
  private nextSend: number = 0;
  private local: string = '';
  private prefix: number = 0;
  private broadcast: string = '';
  private requestBytes: number = 0;

  constructor(update: (view: LanDiscoveryView) => void) {
    this.update = update;
  }

  running(): boolean {
    return this.active;
  }

  /** Starting while a search is already running is a no-op. */
  start(): void {
    if (this.active) return;
    this.active = true;
    this.generation++;
    const current = this.generation;
    this.phase = 'searching';
    this.error = '';
    this.hosts = [];
    this.sends = [];
    this.requestBytes = 0;
    this.publish();
    void this.open(current);
  }

  /** Stopping an idle search is a no-op; closing always releases the socket and timer. */
  stop(): void {
    if (!this.active && !this.udp && this.phase === 'idle') return;
    this.generation++;
    this.active = false;
    this.shutdown();
    this.phase = 'idle';
    this.error = '';
    this.hosts = [];
    this.sends = [];
    this.requestBytes = 0;
    this.publish();
  }

  private current(generation: number): boolean {
    return this.active && this.generation === generation;
  }

  private async open(current: number): Promise<void> {
    const lookup = this.lookupWifi();
    if (!this.current(current)) return;
    if (lookup.error) {
      this.fail(current, lookup.error);
      return;
    }
    const link = lookup.link;
    if (!link) {
      this.fail(current, 'WIFI_REQUIRED');
      return;
    }
    const broadcast = subnetBroadcast(link.address, link.prefix);
    if (!broadcast) {
      this.fail(current, 'DISCOVERY_FAILED');
      return;
    }
    this.local = link.address;
    this.prefix = link.prefix;
    this.broadcast = broadcast;
    const udp = socket.constructUDPSocketInstance();
    this.udp = udp;
    udp.on('message', (info: socket.SocketMessageInfo) => this.receive(current, info));
    udp.on('error', () => this.fail(current, 'DISCOVERY_FAILED'));
    try {
      await link.handle.bindSocket(udp);
      if (!this.current(current)) {
        this.closeSocket(udp);
        return;
      }
      await udp.bind({ address: link.address, family: 1, port: 0 });
      if (!this.current(current)) {
        this.closeSocket(udp);
        return;
      }
      await udp.setExtraOptions({ broadcast: true });
    } catch (failure) {
      this.closeSocket(udp);
      const code: LanDiscoveryError =
        (failure as BusinessError).code === PERMISSION_DENIED ? 'NETWORK_PERMISSION_REQUIRED' : 'DISCOVERY_FAILED';
      this.fail(current, code);
      return;
    }
    if (!this.current(current)) {
      this.closeSocket(udp);
      return;
    }
    this.deadline = Date.now() + LAN_DISCOVERY_WINDOW_MS;
    this.nextSend = 0;
    this.publish();
    this.tick(current);
  }

  private lookupWifi(): WifiLookup {
    try {
      const nets = connection.getAllNetsSync();
      for (const net of nets) {
        let wifi = false;
        try {
          wifi = connection.getNetCapabilitiesSync(net).bearerTypes
            .includes(connection.NetBearType.BEARER_WIFI);
        } catch {
          continue;
        }
        if (!wifi) continue;
        let links: connection.LinkAddress[] = [];
        try {
          links = connection.getConnectionPropertiesSync(net).linkAddresses;
        } catch {
          continue;
        }
        for (const link of links) {
          if (link.address.family === 2 || !validIPv4Address(link.address.address)) continue;
          if (!Number.isInteger(link.prefixLength) || link.prefixLength < 1 || link.prefixLength > 32) continue;
          return { link: { handle: net, address: link.address.address, prefix: link.prefixLength } };
        }
      }
      return {};
    } catch (failure) {
      const code = (failure as BusinessError).code;
      return { error: code === PERMISSION_DENIED ? 'NETWORK_PERMISSION_REQUIRED' : 'DISCOVERY_FAILED' };
    }
  }

  private tick(current: number): void {
    if (!this.current(current)) return;
    const now = Date.now();
    if (discoveryWindowExpired(this.deadline, now)) {
      this.finish(current, 'done');
      return;
    }
    if (now >= this.nextSend) this.sendQuery(current);
    const pruned = pruneDiscoveryHosts(this.hosts, now);
    if (pruned.length !== this.hosts.length) {
      this.hosts = pruned;
      this.publish();
    }
    this.timer = setTimeout(() => this.tick(current), TICK_MS);
  }

  private sendQuery(current: number): void {
    const udp = this.udp;
    if (!udp) return;
    const nonce = util.generateRandomUUID().replace(/-/g, '').toLowerCase();
    const text = discoveryQueryText(nonce);
    this.requestBytes = text.length;
    const now = Date.now();
    this.sends = recordDiscoverySend(this.sends, nonce, now);
    this.nextSend = now + LAN_DISCOVERY_RESEND_MS;
    const target: socket.NetAddress = { address: this.broadcast, family: 1, port: LAN_DISCOVERY_PORT };
    void udp.send({ data: text, address: target }).catch(() => this.fail(current, 'DISCOVERY_FAILED'));
  }

  private receive(current: number, info: socket.SocketMessageInfo): void {
    if (!this.current(current)) return;
    const remote = info.remoteInfo;
    if (remote.family !== 'IPv4') return;
    if (!sameSubnet(remote.address, this.local, this.prefix)) return;
    const bytes = info.message.byteLength;
    if (bytes < 2 || bytes > LAN_DISCOVERY_MAX_REPLY_BYTES || bytes > this.requestBytes) return;
    let text = '';
    try {
      text = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(info.message));
    } catch {
      return;
    }
    const reply = parseDiscoveryReply(text);
    if (!reply) return;
    const now = Date.now();
    const latency = recentDiscoveryLatency(this.sends, reply.nonce, now);
    if (latency === undefined) return;
    const host = discoveryHost(reply, remote.address, now, latency);
    if (!host) return;
    this.hosts = rememberDiscoveryHost(this.hosts, host);
    this.publish();
  }

  private finish(current: number, phase: LanDiscoveryPhase): void {
    if (!this.current(current)) return;
    this.active = false;
    this.shutdown();
    this.phase = phase;
    this.publish();
  }

  private fail(current: number, code: LanDiscoveryError): void {
    if (!this.current(current)) return;
    this.active = false;
    this.shutdown();
    this.phase = 'error';
    this.error = code;
    this.publish();
  }

  private publish(): void {
    const view: LanDiscoveryView = { phase: this.phase, error: this.error, hosts: this.hosts.slice() };
    this.update(view);
  }

  private shutdown(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    const udp = this.udp;
    this.udp = undefined;
    if (udp) this.closeSocket(udp);
  }

  private closeSocket(udp: socket.UDPSocket): void {
    try {
      udp.off('message');
      udp.off('error');
    } catch {
      // A socket that never opened may already be gone.
    }
    void udp.close().catch(() => {});
  }
}
