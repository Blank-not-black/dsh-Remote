import { webSocket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { EventChannel, EventSocketTarget, Gateway, GatewayError } from './Gateway';
import { LiveFrame } from './Interactions';
import { HostEventResume, HostResumeRange, HostTaskRecovery, hostEventPosition } from './HostEventResume';

export type EventMode = 'connecting' | 'socket' | 'poll' | 'retrying';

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
const OPEN_TIMEOUT = 8000;
const RELAY_OPEN_TIMEOUT = 26000;
const POLL_BEFORE_RETRY = 30000;
const MAX_FRAMES = 512;
const MAX_BUFFER_CHARS = 2 * 1024 * 1024;

export class EventFeed {
  private readonly reader: Gateway;
  private readonly hasReadyMarker: boolean;
  private readonly channel: EventChannel;
  private readonly receive: (batch: EventBatch) => void;
  private readonly modeChanged: (mode: EventMode) => void;
  private readonly hostResume?: HostEventResume;
  private stopped: boolean = false;
  private mode?: EventMode;
  private endSocket?: () => void;
  private wake?: () => void;
  private since: number = 0;
  private epoch: string = '';
  private freshPoll: boolean = true;

  constructor(gateway: Gateway, channel: EventChannel, receive: (batch: EventBatch) => void,
    modeChanged: (mode: EventMode) => void, hostResume?: HostEventResume) {
    // Foreground event requests can be cancelled independently of in-flight RPCs.
    this.reader = new Gateway(gateway.connection);
    this.hasReadyMarker = gateway.wsReplayReady;
    this.channel = channel;
    this.receive = receive;
    this.modeChanged = modeChanged;
    this.hostResume = hostResume;
  }

  stop(): void {
    this.stopped = true;
    this.reader.close();
    this.endSocket?.();
    this.wake?.();
  }

  async run(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      if (failures >= SOCKET_ATTEMPTS) {
        await this.pollUntil(Date.now() + POLL_BEFORE_RETRY);
      } else {
        this.mark(failures ? 'retrying' : 'connecting');
      }
      if (this.stopped) return;

      let openTime = 0;
      try {
        const target = await this.reader.eventSocket(this.channel, this.hasReadyMarker, this.hostResume?.position);
        if (this.stopped) return;
        openTime = await this.listen(target);
      } catch {
        // A failed ticket request counts as an unsuccessful socket attempt.
      }
      if (this.stopped) return;
      if (openTime > 0) {
        this.since = 0;
        this.epoch = '';
        this.freshPoll = true;
      }
      failures = openTime >= POLL_BEFORE_RETRY ? 1 : Math.min(SOCKET_ATTEMPTS, failures + 1);
      if (failures < SOCKET_ATTEMPTS) {
        this.mark('retrying');
        const retry = this.pause(Math.round(1500 * Math.pow(2, failures - 1) * (0.8 + Math.random() * 0.4)));
        if (this.channel === 'mux' && this.hasReadyMarker && failures === 1 && openTime === 0) {
          await this.restorePendingDuringRetry(retry);
        }
        await retry;
      }
    }
  }

  private async restorePendingDuringRetry(retry: Promise<void>): Promise<void> {
    try {
      const page = await Promise.race([this.reader.poll('mux', 0, '', 0), retry.then((): undefined => undefined)]);
      if (!page || this.stopped || !Array.isArray(page.baseline) ||
        !Number.isSafeInteger(page.latestSeq) || page.latestSeq < 0) return;
      this.receive({ frames: [], baseline: page.baseline, reset: true, pendingSnapshot: true,
        pendingOnly: true, resync: false });
    } catch {
      // The next live attempt still owns recovery.
    }
  }

  private mark(mode: EventMode): void {
    if (!this.stopped && this.mode !== mode) {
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

  private async pollUntil(until: number): Promise<void> {
    const checkpoint = this.hostResume?.position;
    if (this.freshPoll && checkpoint) {
      this.since = checkpoint.seq;
      this.epoch = checkpoint.epoch;
    }
    let backoff = 0;
    while (!this.stopped && Date.now() < until) {
      try {
        const wait = this.freshPoll ? 0 : Math.max(1, Math.min(25000, until - Date.now()));
        const page = await this.reader.poll(this.channel, this.since, this.epoch, wait);
        if (this.stopped) return;
        if (!Number.isSafeInteger(page.latestSeq) || page.latestSeq < 0 || !Array.isArray(page.events)) {
          throw new GatewayError('事件响应格式有误。');
        }
        const gap = page.reset === true || page.truncated === true || page.latestSeq < this.since ||
          (!!this.epoch && !!page.epoch && this.epoch !== page.epoch);
        const reset = this.freshPoll || gap;
        const position = hostEventPosition(page.epoch, page.latestSeq);
        const recovery = reset ? this.hostResume?.recover(position, { since: this.since, events: page.events }, gap) : undefined;
        if (!reset) this.hostResume?.checkpoint(position);
        const frames = page.events.filter(record => !!record?.event?.payload).map(record => record.event);
        this.since = page.latestSeq;
        this.epoch = page.epoch ?? '';
        this.freshPoll = false;
        this.mark('poll');
        if (reset || backoff || frames.length) {
          this.receive({ frames: frames, baseline: reset ? page.baseline : undefined, reset: reset,
            pendingSnapshot: this.channel === 'mux' && reset && Array.isArray(page.baseline),
            resync: reset || backoff > 0, live: !reset, taskRecovery: recovery });
        }
        backoff = 0;
        if (wait > 0 && page.waitSupported !== true && !frames.length) {
          await this.pause(Math.max(1, Math.min(1500, until - Date.now())));
        }
      } catch {
        if (this.stopped) return;
        this.mark('retrying');
        backoff = Math.min(15000, backoff ? backoff * 2 : 1000);
        await this.pause(Math.max(1, Math.min(backoff, until - Date.now())));
      }
    }
  }

  private listen(target: EventSocketTarget): Promise<number> {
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
        if (!this.stopped && frames.length) {
          this.hostResume?.observe(frames);
          this.receive({ frames: frames, reset: false, resync: false, live: this.hasReadyMarker });
        }
      };
      const finish = (): void => {
        if (ended) return;
        ended = true;
        clearTimeout(openTimer);
        if (readyAt) flush();
        else take();
        disconnect();
        this.endSocket = undefined;
        resolve(readyAt ? Math.max(1, Date.now() - readyAt) : 0);
      };
      const begin = (frame?: WireEvent): void => {
        if (readyAt || ended || this.stopped) return;
        readyAt = Date.now();
        clearTimeout(openTimer);
        this.mark('socket');
        const taskRecovery = this.hostResume?.recover(hostEventPosition(frame?.epoch, frame?.latestSeq), frame?.taskResume);
        this.receive({ frames: [], baseline: take(), reset: true, resync: true,
          pendingSnapshot: this.channel === 'mux' && frame !== undefined, taskRecovery: taskRecovery });
      };

      const receive = (raw: string): void => {
        if (ended || this.stopped) return;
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
        const relaySocket = this.reader.relayEventSocket(target);
        disconnect = (): void => relaySocket.close();
        openTimer = setTimeout(finish, RELAY_OPEN_TIMEOUT);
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
      openTimer = setTimeout(finish, OPEN_TIMEOUT);
      void socket.connect(address, { header: target.headers, pingInterval: 30, pongTimeout: 30 })
        .then((started: boolean) => {
          if (ended && started) close();
          else if (!started) finish();
        }).catch(finish);
    });
  }
}
