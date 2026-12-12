// 弱网与实时连接恢复的纯逻辑：模式校验/持久化归一、按模式给出参数、SSE 帧解析、
// 游标与代际判定。刻意不引入任何 @kit 依赖，Node 测试可擦除类型后直接执行。
//
// 这里只影响客户端参数（分页、超时、退避、轮询等待），不改变网关协议：
// `/api/events.poll`、`/api/events.stream` 的请求形状与游标语义保持主线契约。

export type NetworkMode = 'auto' | 'weak' | 'normal';
export type EffectiveNetworkMode = 'weak' | 'normal';

/** AppStorage / Preferences 共用的设置键；UI 用 @StorageProp 观察同一键。 */
export const NETWORK_MODE_KEY = 'dsh_remote_network_mode';
export const NETWORK_MODE_DEFAULT: NetworkMode = 'auto';

export interface NetworkPolicy {
  configured: NetworkMode;
  mode: EffectiveNetworkMode;
  /** `session.history` 单页事件数。 */
  historyPageSize: number;
  /** `session.history` RPC 读超时（毫秒）。 */
  historyReadTimeout: number;
  /** 普通 JSON 请求的默认读超时（毫秒）。 */
  httpReadTimeout: number;
  /** 直连建连超时（毫秒）。 */
  connectTimeout: number;
  /** 直连 WebSocket 握手/实时连接凭证等待上限（毫秒）。 */
  handshakeTimeout: number;
  /** 加密中转的 WebSocket 握手等待上限（毫秒）。 */
  relayHandshakeTimeout: number;
  /** `/api/events.poll` 长轮询等待上限（毫秒）。 */
  pollWait: number;
  /** 长轮询读超时在等待时长之外额外放宽的余量（毫秒）。 */
  pollReadSlack: number;
  /** WebSocket 重连退避上限（毫秒）。 */
  socketRetryCap: number;
  /** 长轮询失败后的指数退避上限（毫秒）。 */
  pollBackoffCap: number;
  /** `/health` 探测读超时（毫秒）。 */
  probeTimeout: number;
  /** 加密中转的 `/health` 探测读超时（毫秒）。 */
  relayProbeTimeout: number;
  /** SSE 请求的读超时；服务端心跳约 15–25s，需明显大于它。 */
  streamReadTimeout: number;
  /** 弱网降级时是否允许用 SSE 作为 WS 与长轮询之间的恢复传输。 */
  eventStream: boolean;
}

// 标准档保持本轮基线数值（历史 40 条、读超时 15s、WS 握手 8s、轮询 25s）。
const NORMAL_POLICY: NetworkPolicy = {
  configured: 'normal',
  mode: 'normal',
  historyPageSize: 40,
  historyReadTimeout: 15000,
  httpReadTimeout: 15000,
  connectTimeout: 6000,
  handshakeTimeout: 8000,
  relayHandshakeTimeout: 26000,
  pollWait: 25000,
  pollReadSlack: 7000,
  socketRetryCap: 15000,
  pollBackoffCap: 15000,
  probeTimeout: 8000,
  relayProbeTimeout: 26000,
  streamReadTimeout: 30000,
  eventStream: false,
};

// 弱网档沿用历史草稿的 20 条分页、12s/35s 握手与 45s 轮询读超时，并放宽退避上限。
const WEAK_POLICY: NetworkPolicy = {
  configured: 'weak',
  mode: 'weak',
  historyPageSize: 20,
  historyReadTimeout: 45000,
  httpReadTimeout: 25000,
  connectTimeout: 10000,
  handshakeTimeout: 12000,
  relayHandshakeTimeout: 35000,
  pollWait: 20000,
  pollReadSlack: 25000,
  socketRetryCap: 30000,
  pollBackoffCap: 30000,
  probeTimeout: 15000,
  relayProbeTimeout: 40000,
  streamReadTimeout: 60000,
  eventStream: true,
};

export function validNetworkMode(value: string | undefined | null): boolean {
  return value === 'auto' || value === 'weak' || value === 'normal';
}

/** 持久化值归一：损坏、旧版本或非字符串一律回退默认的自动档。 */
export function readNetworkMode(value: string | undefined | null): NetworkMode {
  return value === 'weak' || value === 'normal' ? value : 'auto';
}

/**
 * 有效参数：auto 在出现过一次失败后使用弱网参数，连接恢复后回落标准参数。
 * 只有 `weak`/`normal` 两档实际参数，`configured` 保留用户选择用于界面回显。
 */
export function networkPolicy(configured: NetworkMode, degraded: boolean = false): NetworkPolicy {
  const weak = configured === 'weak' || (readNetworkMode(configured) === 'auto' && degraded);
  return weak ? WEAK_POLICY : NORMAL_POLICY;
}

export function networkModeLabel(mode: string): string {
  if (mode === 'weak') return '弱网';
  if (mode === 'normal') return '标准';
  return '自动';
}

export function networkModeDescription(mode: string): string {
  if (mode === 'weak') return '更小分页、更长的读超时与握手等待，失败后退避更久';
  if (mode === 'normal') return '标准分页与超时，适合稳定的 Wi-Fi 或局域网';
  return '按连接情况自动切换：失败后放宽超时，恢复后回到标准参数';
}

function seconds(ms: number): string {
  return Math.round(ms / 1000) + 's';
}

/** 连接状态页的一行参数摘要；只描述参数，不承诺真机效果。 */
export function networkPolicyHint(policy: NetworkPolicy): string {
  return '历史每页 ' + policy.historyPageSize + ' 条 · 读超时 ' + seconds(policy.httpReadTimeout) +
    ' · WS 握手 ' + seconds(policy.handshakeTimeout) + ' · 轮询等待 ' + seconds(policy.pollWait) +
    (policy.eventStream ? ' · 降级时可用 SSE 补收' : '');
}

/**
 * WebSocket 重连退避：1.5s 起步、指数增长、`socketRetryCap` 封顶，叠加 ±20% 抖动。
 * `random` 由调用方传入，便于测试固定输出。
 */
export function socketRetryDelay(failures: number, policy: NetworkPolicy, random: number): number {
  const attempt = Math.max(1, Math.min(8, Math.floor(failures)));
  const base = Math.min(policy.socketRetryCap, 1500 * Math.pow(2, attempt - 1));
  const jitter = 0.8 + Math.max(0, Math.min(1, random)) * 0.4;
  return Math.max(1, Math.min(policy.socketRetryCap, Math.round(base * jitter)));
}

/** 长轮询错误退避：1s 起步、翻倍、`pollBackoffCap` 封顶。 */
export function pollBackoffDelay(previous: number, policy: NetworkPolicy): number {
  const next = previous > 0 ? previous * 2 : 1000;
  return Math.max(1, Math.min(policy.pollBackoffCap, next));
}

/** 长轮询等待时长：不超过档位上限，也不超过本段恢复窗口的剩余时间。 */
export function pollWaitFor(policy: NetworkPolicy, remaining: number): number {
  return Math.max(1, Math.min(policy.pollWait, remaining));
}

/**
 * 与 `/api/events.poll` 相同的断点判定：服务端声明 reset、缓冲截断、序号回退或
 * epoch 变化都按重同步处理；首次请求（fresh）也由调用方并入 reset。
 * 只收原始字段，避免把不同层的响应接口在 ArkTS 里做结构化赋值。
 */
export function streamGap(latestSeq: number, pageEpoch: string, reset: boolean, truncated: boolean,
  since: number, epoch: string): boolean {
  if (reset || truncated || latestSeq < since) return true;
  return !!epoch && !!pageEpoch && epoch !== pageEpoch;
}

/** mux 首次重连空窗是否需要用 `pending=1` 补查仍待处理的审批/提问。 */
export function pendingCatchUpWanted(channel: string, failures: number, replayReady: boolean): boolean {
  return channel === 'mux' && replayReady && failures === 1;
}

/** 降级窗口是否尝试 SSE：需要网关公布能力，且当前档位允许。 */
export function streamAttemptAllowed(policy: NetworkPolicy, supported: boolean): boolean {
  return supported && policy.eventStream;
}

/**
 * 旧连接/旧 feed 的回调判定。每次连接尝试、退后台挂起与恢复都会递增代数，
 * 回调只在代数一致时应用，迟到帧与旧 epoch 不会污染新连接。
 */
export function generationCurrent(current: number, observed: number): boolean {
  return current === observed;
}

export interface SseFrame {
  event: string;
  data: string;
  id?: string;
}

const MAX_SSE_BUFFER = 256 * 1024;
const SSE_DEFAULT_EVENT = 'message';

/**
 * 增量 SSE 解析器（纯函数式：`push` 返回本次可解析出的完整帧）。
 * 支持 CRLF/CR/LF、跨包分片、多行 `data:`（用 \n 拼接）、注释行（`:connected`/`:hb`）、
 * `event:`/`id:`/未知字段；没有空行结束符的尾帧会留在缓冲里等下一包。
 * 不解释业务 JSON，交给调用方按 `event` 分派。
 */
export class SseDecoder {
  private buffer: string = '';
  private eventName: string = '';
  private dataLines: string[] = [];
  private lastId: string = '';

  reset(): void {
    this.buffer = '';
    this.eventName = '';
    this.dataLines = [];
    this.lastId = '';
  }

  push(chunk: string): SseFrame[] {
    const frames: SseFrame[] = [];
    if (!chunk) return frames;
    this.buffer += this.buffer ? chunk : chunk.replace(/^\uFEFF/, '');
    let start = 0;
    let index = 0;
    while (index < this.buffer.length) {
      const char = this.buffer.charAt(index);
      if (char !== '\n' && char !== '\r') {
        index++;
        continue;
      }
      // 包尾的孤立 CR 可能是被拆开的 CRLF：等下一包再判定行结束。
      if (char === '\r' && index === this.buffer.length - 1) break;
      const line = this.buffer.slice(start, index);
      if (char === '\r' && this.buffer.charAt(index + 1) === '\n') index++;
      start = index + 1;
      index = start;
      const frame = this.line(line);
      if (frame) frames.push(frame);
    }
    this.buffer = start > 0 ? this.buffer.slice(start) : this.buffer;
    // 服务端帧都是小 JSON；异常超长说明对端不是 SSE 或已经损坏，丢弃半截缓冲避免无界增长。
    if (this.buffer.length > MAX_SSE_BUFFER) this.buffer = '';
    return frames;
  }

  private line(line: string): SseFrame | undefined {
    if (line.length === 0) return this.dispatch();
    if (line.charAt(0) === ':') return undefined;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.charAt(0) === ' ') value = value.slice(1);
    if (field === 'event') {
      this.eventName = value;
    } else if (field === 'data') {
      this.dataLines.push(value);
    } else if (field === 'id') {
      if (value.indexOf('\u0000') < 0) this.lastId = value;
    }
    // `retry` 与未知字段不改变客户端行为：重连节奏由本地策略决定。
    return undefined;
  }

  private dispatch(): SseFrame | undefined {
    if (this.dataLines.length === 0) {
      this.eventName = '';
      return undefined;
    }
    const frame: SseFrame = { event: this.eventName || SSE_DEFAULT_EVENT, data: this.dataLines.join('\n') };
    if (this.lastId) frame.id = this.lastId;
    this.eventName = '';
    this.dataLines = [];
    return frame;
  }
}

/** 一次性解析整段文本里的所有完整帧；不完整的尾帧被忽略。 */
export function decodeSseText(text: string): SseFrame[] {
  const decoder = new SseDecoder();
  return decoder.push(text);
}
