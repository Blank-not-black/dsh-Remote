type EndpointStatus = 'online' | 'offline' | 'unknown';
type UpstreamStatus = 'ready' | 'degraded' | 'unreachable' | 'probing' | 'unknown';
export type GatewayReachability = 'online' | 'offline' | 'unexpected' | 'relay-required';
export type CredentialStatus = 'accepted' | 'host-read-only' | 'restricted' | 'rejected' | 'unknown';
export type ClientEventStatus = 'connecting' | 'socket' | 'stream' | 'poll' | 'retrying' | 'idle';

interface CollectorHealth {
  connected?: boolean;
}

interface CollectorHealths {
  mux?: CollectorHealth;
  host?: CollectorHealth;
}

export interface WireGatewayHealth {
  ok?: boolean;
  service?: string;
  version?: string;
  pid?: number;
  upstream?: string;
  upstreamOk?: boolean;
  upstreamReachable?: boolean;
  upstreamStatus?: number;
  upstreamCheckedAt?: number;
  upstreamChecking?: boolean;
  events?: CollectorHealths;
}

export interface GatewayStatus {
  gateway: GatewayReachability;
  upstream: UpstreamStatus;
  mux: EndpointStatus;
  host: EndpointStatus;
  version?: string;
  upstreamHttp?: number;
}

export function verifiedGateway(health?: WireGatewayHealth): boolean {
  if (health?.ok !== true) return false;
  return health.service === 'dsh-remote' || (health.service === undefined &&
    typeof health.version === 'string' && !!health.version && Number.isSafeInteger(health.pid) &&
    typeof health.upstream === 'string' && !!health.upstream);
}

function endpoint(connected?: boolean): EndpointStatus {
  return connected === true ? 'online' : connected === false ? 'offline' : 'unknown';
}

export function failedGateway(gateway: GatewayReachability): GatewayStatus {
  return { gateway: gateway, upstream: 'unknown', mux: 'unknown', host: 'unknown' };
}

export function readGatewayStatus(health?: WireGatewayHealth): GatewayStatus {
  if (!health || !verifiedGateway(health)) return failedGateway('unexpected');
  const http = health.upstreamStatus;
  const upstreamHttp = http !== undefined && Number.isSafeInteger(http) && http >= 100 && http <= 599 ? http : undefined;
  const probing = health.upstreamCheckedAt === 0 && health.upstreamChecking === true;
  let upstream: UpstreamStatus = 'unknown';
  if (health.upstreamCheckedAt === 0) upstream = probing ? 'probing' : 'unknown';
  else if (health.upstreamOk === true) upstream = 'ready';
  else if (health.upstreamReachable === true || upstreamHttp !== undefined) upstream = 'degraded';
  else if (health.upstreamReachable === false) upstream = 'unreachable';
  else if (health.upstreamOk === false && health.upstreamChecking) upstream = 'probing';
  const version = typeof health.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]{1,48})?$/.test(health.version) ?
    health.version : undefined;
  return { gateway: 'online', upstream: upstream, version: version, upstreamHttp: probing ? undefined : upstreamHttp,
    mux: endpoint(health.events?.mux?.connected), host: endpoint(health.events?.host?.connected) };
}

export function gatewayLabel(status: GatewayReachability): string {
  switch (status) {
    case 'online': return '网关可访问';
    case 'relay-required': return '此地址要求加密中转';
    case 'unexpected': return '未识别到 DSH Remote 网关';
    case 'offline': return '网关暂不可访问';
  }
}

export function upstreamLabel(status: GatewayStatus): string {
  switch (status.upstream) {
    case 'ready': return 'DSH 探测正常';
    case 'degraded': return status.upstreamHttp ? 'DSH 已响应，HTTP ' + status.upstreamHttp : 'DSH 已响应，探测异常';
    case 'unreachable': return '网关暂时无法访问 DSH';
    case 'probing': return '网关正在探测 DSH';
    case 'unknown': return '暂无 DSH 探测结果';
  }
}

export function credentialLabel(status: CredentialStatus): string {
  switch (status) {
    case 'accepted': return '访问令牌有效';
    case 'host-read-only': return '令牌有效，主机状态权限为只读';
    case 'restricted': return '权限检测受限，令牌状态未确认，可尝试连接';
    case 'rejected': return '网关拒绝了访问令牌';
    case 'unknown': return '暂未确认令牌状态';
  }
}

export function eventStatusLabel(status: ClientEventStatus): string {
  switch (status) {
    case 'socket': return 'WebSocket';
    case 'stream': return 'SSE 恢复流';
    case 'poll': return '长轮询';
    case 'retrying': return '重试中';
    case 'connecting': return '连接中';
    case 'idle': return '未建立';
  }
}

export function collectorLabel(status: EndpointStatus): string {
  return status === 'online' ? '已连接' : status === 'offline' ? '未连接' : '未知';
}

export function connectionSummary(status: GatewayStatus, credential: CredentialStatus, mux: ClientEventStatus,
  host: ClientEventStatus, relay: boolean): string {
  return ['DSH Remote · 连接状态', relay ? '加密中转' : '直连', gatewayLabel(status.gateway),
    status.version ? '网关版本 ' + status.version : '', credentialLabel(credential), upstreamLabel(status),
    '应用 mux ' + eventStatusLabel(mux) + ' · host ' + eventStatusLabel(host),
    '网关 mux ' + collectorLabel(status.mux) + ' · host ' + collectorLabel(status.host)].filter(value => !!value).join('\n');
}
