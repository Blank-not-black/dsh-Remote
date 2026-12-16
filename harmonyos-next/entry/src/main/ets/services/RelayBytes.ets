const MAX_QUEUE = 4 * 1024 * 1024;
const SOCKET_EVENT_DRAIN_MS = 50;

export class RelayBytes {
  private readonly packets: ArrayBuffer[] = [];
  private size: number = 0;
  private ended: boolean = false;
  private endTimer: number = -1;
  private resolveRead?: (packet: ArrayBuffer | undefined) => void;

  add(message: ArrayBuffer): boolean {
    if (this.ended || this.size + message.byteLength > MAX_QUEUE) return false;
    if (!message.byteLength) return true;
    if (this.endTimer !== -1) this.endAfterSocketEvents();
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

  endAfterSocketEvents(): void {
    if (this.ended) return;
    // On HarmonyOS a native close event can reach ArkTS before its final message event.
    clearTimeout(this.endTimer);
    this.endTimer = setTimeout(() => this.end(), SOCKET_EVENT_DRAIN_MS);
  }

  end(): void {
    clearTimeout(this.endTimer);
    this.endTimer = -1;
    this.ended = true;
    const resolve = this.resolveRead;
    this.resolveRead = undefined;
    resolve?.(undefined);
  }
}
