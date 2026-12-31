import { webSocket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { EventChannel, EventSocketTarget, EventStreamSink, Gateway, GatewayError, PollPage } from './Gateway';
import { LiveFrame } from './Interactions';
import { HostEventResume, HostResumeRange, HostTaskRecovery, hostEventPosition } from './HostEventResume';
import { NetworkMode, NetworkPolicy, generationCurrent, networkPolicy, pendingCatchUpWanted, pollBackoffDelay,
  pollWaitFor, socketRetryDelay, streamAttemptAllowed, streamGap } from './NetworkPolicy';

export type EventMode = 'connecting' | 'socket' | 'stream' | 'poll' | 'retrying';

export interface EventBatch {
  frames: LiveFrame[];
  baseline?: LiveFrame[];
  reset: boolean;
  pendingSnapshot?: boolean;
  pendingOnly?: boolean;
  resync: boolean;
  live?: boolean;
  taskRecovery?: HostTaskRecovery;
}

interface WireEvent extends LiveFrame {
  type?: string;
  kind?: string;
  epoch?: string;
  latestSeq?: number;
  taskResume?: HostResumeRange;
}

const SOCKET_ATTEMPTS = 3;
const POLL_BEFORE_RETRY = 30000;
const MAX_FRAMES = 512;
const MAX_BUFFER_CHARS = 2 * 1024 * 1024;

export class EventFeed {
  private readonly origin: Gateway;
  private readonly hasReadyMarker: boolean;
  private readonly channel: EventChannel;
  private readonly receive: (batch: EventBatch) => void;
  private readonly modeChanged: (mode: EventMode) => void;
  private readonly hostResume?: HostEventResume;
  private readonly configured: NetworkMode;
  private reader?: Gateway;
  private policy: NetworkPolicy;
  private stopped: boolean = false;
  private suspended: boolean = false;
  /** 每次连接尝试、退后台挂起与恢复都会递增；迟到回调按此丢弃。 */
  private generation: number = 0;
  private mode?: EventMode;
  private endSocket?: () => void;
  private wake?: () => void;
  private resumeWaiter?: () => void;
  private since: number = 0;
  private epoch: string = '';
  private freshPoll: boolean = true;
  private failures: number = 0;
  private degraded: boolean = false;

  constructor(gateway: Gateway, channel: EventChannel, receive: (batch: EventBatch) => void,
    modeChanged: (mode: EventMode) => void, hostResume?: HostEventResume, networkMode: NetworkMode = 'auto') {
    // Foreground event requests can be cancelled independently of in-flight RPCs.
    this.origin = gateway;
    this.configured = networkMode;
    this.policy = networkPolicy(networkMode);
    this.reader = this.makeReader();
    this.hasReadyMarker = gateway.wsReplayReady;
    this.channel = channel;
    this.receive = receive;
    this.modeChanged = modeChanged;
    this.hostResume = hostResume;
  }

  /** 彻底停止：关闭读连接、终止当前流并释放等待中的退避。 */
  stop(): void {
    this.stopped = true;
    this.suspended = false;
    this.generation++;
    this.closeReader();
    this.endSocket?.();
    this.endSocket = undefined;
    const waiter = this.resumeWaiter;
    this.resumeWaiter = undefined;
    waiter?.();
    this.wake?.();
  }

  /**
   * 退后台：只停传输，保留 since/epoch 游标与已建立的基线。
   * 关闭独立读连接即可取消在途轮询/SSE/WebSocket，迟到的回调由 generation 丢弃。
   */
  suspend(): void {
    if (this.stopped || this.suspended) return;
    this.suspended = true;
    this.generation++;
    this.endSocket?.();
    this.endSocket = undefined;
    this.closeReader();
    this.wake?.();
  }

  /** 回前台：立刻结束退避重连（保留游标），并让运行循环重新尝试 WebSocket。 */
  resume(): void {
    if (this.stopped || !this.suspended) return;
    this.suspended = false;
    this.generation++;
    this.failures = 0;
    this.degraded = false;
    const waiter = this.resumeWaiter;
    this.resumeWaiter = undefined;
    waiter?.();
    this.wake?.();
  }

  async run(): Promise<void> {
    while (!this.stopped) {
      if (this.suspended) {
        await this.waitResumed();
        continue;
      }
      this.policy = networkPolicy(this.configured, this.degraded);
      this.activeReader().setPolicy(this.policy);
      if (this.failures >= SOCKET_ATTEMPTS) {
        await this.recoverUntil(Date.now() + POLL_BEFORE_RETRY);
        if (this.stopped) return;
        if (this.suspended) continue;
      } else {
        this.mark(this.failures ? 'retrying' : 'connecting');
      }

      const generation = ++this.generation;
      let openTime = 0;
      try {
        const target = await this.activeReader().eventSocket(this.channel, this.hasReadyMarker,
          this.hostResume?.position);
        if (this.stopped) return;
        if (this.suspended) continue;
        if (!generationCurrent(this.generation, generation)) continue;
        openTime = await this.listen(target, generation);
      } catch {
        // A failed ticket request counts as an unsuccessful socket attempt.
      }
      if (this.stopped) return;
      if (this.suspended) continue;
      if (!generationCurrent(this.generation, generation)) continue;

      this.degraded = openTime <= 0;
      if (openTime > 0) {
        this.since = 0;
        this.epoch = '';
        this.freshPoll = true;
      }
      this.failures = openTime >= POLL_BEFORE_RETRY ? 1 : Math.min(SOCKET_ATTEMPTS, this.failures + 1);
      if (this.failures < SOCKET_ATTEMPTS) {
        this.mark('retrying');
        this.policy = networkPolicy(this.configured, this.degraded);
        const retry = this.pause(socketRetryDelay(this.failures, this.policy, Math.random()));
        if (pendingCatchUpWanted(this.channel, this.failures, this.hasReadyMarker)) {
          await this.restorePendingDuringRetry(retry);
        }
        await retry;
      }
    }
  }

  private makeReader(): Gateway {
    const reader = new Gateway(this.origin.connection, this.policy);
    reader.adoptEventCapabilities(this.origin);
    return reader;
  }

  private activeReader(): Gateway {
    if (!this.reader) this.reader = this.makeReader();
    return this.reader;
  }

  private closeReader(): void {
    const reader = this.reader;
    this.reader = undefined;
    reader?.close();
  }

  private stale(generation: number): boolean {
    return this.stopped || this.suspended || !generationCurrent(this.generation, generation);
  }

  private waitResumed(): Promise<void> {
    if (!this.suspended) return Promise.resolve();
    return new Promise<void>(resolve => { this.resumeWaiter = resolve; });
  }

  /**
   * WebSocket 连续失败后的恢复窗口：能力与档位允许时先用 SSE 断点续传补收，
   * 流结束再用长轮询把剩余窗口走完，然后回到「30s 后重试 WebSocket」的既有节奏。
   */
  private async recoverUntil(until: number): Promise<void> {
    this.policy = networkPolicy(this.configured, this.degraded);
    const reader = this.activeReader();
    reader.setPolicy(this.policy);
    if (streamAttemptAllowed(this.policy, reader.supportsEventStream)) {
      await this.streamUntil(until);
      if (this.stopped || this.suspended) return;
    }
    await this.pollUntil(until);
  }

  /**
   * 用 SSE 恢复：`pending=1` 让 mux 首帧带上仍待处理的审批/提问；
   * 帧内的 latestSeq/epoch/reset/truncated 与长轮询共用同一游标，切回 WS/轮询不重置。
   */
  private streamUntil(until: number): Promise<void> {
    return new Promise<void>(resolve => {
      const generation = ++this.generation;
      let settled = false;
      let cancel: () => void = (): void => {};
      let timer = -1;
      const settle = (): void => {
        if (settled) return;
        settled = true;
        if (timer >= 0) clearTimeout(timer);
        timer = -1;
        cancel();
        resolve();
      };
      timer = setTimeout(settle, Math.max(1, until - Date.now()));
      const sink: EventStreamSink = {
        open: (): void => {
          if (!this.stale(generation)) this.mark('stream');
        },
        batch: (raw: string): void => {
          if (settled || this.stale(generation)) return;
          try {
            const page = JSON.parse(raw) as PollPage;
            this.applyPage(page, generation, false);
          } catch {
            // 坏帧结束本次 SSE，剩余窗口交给长轮询。
            settle();
          }
        },
        closed: (failed: boolean): void => {
          if (failed && !this.stale(generation)) this.mark('retrying');
          settle();
        }
      };
      try {
        cancel = this.activeReader().startEventStream(this.channel, this.since, this.epoch,
          this.channel === 'mux', sink);
      } catch {
        settle();
      }
    });
  }

  private async pollUntil(until: number): Promise<void> {
    const checkpoint = this.hostResume?.position;
    if (this.freshPoll && checkpoint) {
      this.since = checkpoint.seq;
      this.epoch = checkpoint.epoch;
    }
    let backoff = 0;
    while (!this.stopped && !this.suspended && Date.now() < until) {
      const generation = this.generation;
      try {
        const wait = this.freshPoll ? 0 : pollWaitFor(this.policy, until - Date.now());
        const page = await this.activeReader().poll(this.channel, this.since, this.epoch, wait);
        if (this.stale(generation)) return;
        const applied = this.applyPage(page, generation, backoff > 0);
        this.mark('poll');
        backoff = 0;
        if (wait > 0 && page.waitSupported !== true && applied === 0) {
          await this.pause(Math.max(1, Math.min(1500, until - Date.now())));
        }
      } catch {
        if (this.stale(generation)) return;
        this.mark('retrying');
        backoff = pollBackoffDelay(backoff, this.policy);
        await this.pause(Math.max(1, Math.min(backoff, until - Date.now())));
      }
    }
  }

  /**
   * 应用一个与 `/api/events.poll` 同形的增量页（长轮询与 SSE 共用）。
   * reset/truncated/epoch 变化都按重同步处理；mux 的 `pending=1` 快照只更新待处理列表。
   */
  private applyPage(page: PollPage, generation: number, pollResync: boolean): number {
    if (this.stale(generation)) return 0;
    if (!Number.isSafeInteger(page.latestSeq) || page.latestSeq < 0 || !Array.isArray(page.events)) {
      throw new GatewayError('事件响应格式有误。');
    }
    const gap = streamGap(page.latestSeq, page.epoch ?? '', page.reset === true, page.truncated === true,
      this.since, this.epoch);
    const reset = this.freshPoll || gap;
    const position = hostEventPosition(page.epoch, page.latestSeq);
    const recovery = reset ? this.hostResume?.recover(position, { since: this.since, events: page.events }, gap) :
      undefined;
    if (!reset) this.hostResume?.checkpoint(position);
    const frames = page.events.filter(record => !!record?.event?.payload).map(record => record.event);
    const snapshot: LiveFrame[] | undefined = Array.isArray(page.pending) ? page.pending : undefined;
    const pending = this.channel === 'mux' && snapshot !== undefined ?
      snapshot.filter(frame => !!frame?.payload) : [];
    this.since = page.latestSeq;
    this.epoch = page.epoch ?? '';
    this.freshPoll = false;
    if (!reset && pending.length) {
      this.receive({ frames: [], baseline: pending, reset: true, pendingSnapshot: true,
        pendingOnly: true, resync: false });
    }
    if (reset || pollResync || frames.length) {
      this.receive({ frames: frames, baseline: reset ? page.baseline : undefined, reset: reset,
        pendingSnapshot: this.channel === 'mux' && reset && Array.isArray(page.baseline),
        resync: reset || pollResync, live: !reset, taskRecovery: recovery });
    }
    return frames.length;
  }

  /**
   * mux 首轮重连空窗补查：`pending=1` 只回放仍待处理的审批/提问，避免通知点开后
   * 在 WS 重新就绪前看不到请求。旧网关忽略该参数时回退到 baseline。
   */
  private async restorePendingDuringRetry(retry: Promise<void>): Promise<void> {
    const generation = this.generation;
    try {
      const page = await Promise.race([this.activeReader().poll('mux', this.since, this.epoch, 0, true),
        retry.then((): undefined => undefined)]);
      if (!page || this.stale(generation) || !Number.isSafeInteger(page.latestSeq) || page.latestSeq < 0) return;
      const authoritative = Array.isArray(page.pending);
      const snapshot: LiveFrame[] | undefined = authoritative ? page.pending : undefined;
      const frames = snapshot !== undefined ? snapshot : (Array.isArray(page.baseline) ? page.baseline : []);
      const pending = frames.filter(frame => !!frame?.payload);
      if (!authoritative && pending.length === 0) return;
      this.receive({ frames: [], baseline: pending, reset: true, pendingSnapshot: true,
        pendingOnly: true, resync: false });
    } catch {
      // The next live attempt still owns recovery.
    }
  }

  private mark(mode: EventMode): void {
    if (!this.stopped && !this.suspended && this.mode !== mode) {
      this.mode = mode;
      this.modeChanged(mode);
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise<void>(resolve => {
      const timer = setTimeout(() => this.wake?.(), ms);
      this.wake = (): void => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
    });
  }

  private listen(target: EventSocketTarget, generation: number): Promise<number> {
    return new Promise<number>(resolve => {
      let buffered: LiveFrame[] = [];
      let bufferedChars = 0;
      let readyAt = 0;
      let ended = false;
      let flushTimer = -1;
      let openTimer = -1;
      let disconnect = (): void => {};

      const take = (): LiveFrame[] => {
        clearTimeout(flushTimer);
        flushTimer = -1;
        const result = buffered;
        buffered = [];
        bufferedChars = 0;
        return result;
      };
      const flush = (): void => {
        const frames = take();
        if (!this.stale(generation) && frames.length) {
          this.hostResume?.observe(frames);
          this.receive({ frames: frames, reset: false, resync: false, live: this.hasReadyMarker });
        }
      };
      const finish = (): void => {
        if (ended) return;
        ended = true;
        clearTimeout(openTimer);
        if (readyAt && !this.stale(generation)) flush();
        else take();
        disconnect();
        this.endSocket = undefined;
        resolve(readyAt ? Math.max(1, Date.now() - readyAt) : 0);
      };
      const begin = (frame?: WireEvent): void => {
        if (readyAt || ended || this.stale(generation)) return;
        readyAt = Date.now();
        clearTimeout(openTimer);
        this.mark('socket');
        const taskRecovery = this.hostResume?.recover(hostEventPosition(frame?.epoch, frame?.latestSeq), frame?.taskResume);
        this.receive({ frames: [], baseline: take(), reset: true, resync: true,
          pendingSnapshot: this.channel === 'mux' && frame !== undefined, taskRecovery: taskRecovery });
      };

      const receive = (raw: string): void => {
        if (ended || this.stale(generation)) return;
        try {
          if (buffered.length >= MAX_FRAMES || bufferedChars + raw.length > MAX_BUFFER_CHARS) {
            finish();
            return;
          }
          const frame = JSON.parse(raw) as WireEvent;
          if (this.hasReadyMarker && frame?.type === 'remote/events-ready' && frame.kind === this.channel) {
            begin(frame);
          } else if (typeof frame?.payload?.type === 'string') {
            buffered.push(frame);
            bufferedChars += raw.length;
            if (readyAt && flushTimer < 0) flushTimer = setTimeout(flush, 40);
          }
        } catch {
          // Non-event messages have no effect on the feed.
        }
      };
      const opened = (): void => { if (!this.hasReadyMarker) begin(); };
      this.endSocket = finish;
      const address = target.address;
      if (address === undefined) {
        const relay = this.reader;
        if (!relay) {
          finish();
          return;
        }
        const relaySocket = relay.relayEventSocket(target);
        disconnect = (): void => relaySocket.close();
        openTimer = setTimeout(finish, this.policy.relayHandshakeTimeout);
        void relaySocket.run(opened, receive).then(finish, finish);
        return;
      }

      const socket = webSocket.createWebSocket();
      const decoder = util.TextDecoder.create('utf-8');
      const close = (): void => {
        void socket.close().then(() => socket.off('open')).catch(() => {});
      };
      disconnect = (): void => {
        socket.off('message');
        socket.off('close');
        socket.off('error');
        close();
      };
      socket.on('open', (error): void => {
        if (ended) close();
        else if (error) finish();
        else opened();
      });
      socket.on('close', () => finish());
      socket.on('error', () => finish());
      socket.on('message', (error, value): void => {
        if (error || ended) return;
        try {
          receive(typeof value === 'string' ? value : decoder.decodeToString(new Uint8Array(value)));
        } catch {
          finish();
        }
      });
      openTimer = setTimeout(finish, this.policy.handshakeTimeout);
      void socket.connect(address, { header: target.headers, pingInterval: 30, pongTimeout: 30,
        proxy: this.origin.connection.computerId ? 'no-proxy' : 'system' })
        .then((started: boolean) => {
          if (ended && started) close();
          else if (!started) finish();
        }).catch(finish);
    });
  }
}
