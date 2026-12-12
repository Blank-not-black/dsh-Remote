/**
 * 操作回执的纯逻辑（不依赖 @kit，可由 Node 测试在擦除类型后直接执行）。
 *
 * 主线契约见 `public/operations.js`：写入前生成操作编号，只 POST 一次
 * `/api/operations?id=`，之后只 GET 同一编号；GET 返回 404 且
 * `{error:'operation-not-found'}` 表示网关没有这笔回执，结果不明时绝不自动重发。
 *
 * 本轮只为「普通发送 `session.prompt`」与「新建会话 `session.create`」补本机持久化。
 * 分支、继续生成与主机自动化的回执继续由 TurnBranches / Continuation / HostSchedule
 * 的既有保存方式负责，这里不复制它们的协议，也不发明新的 DSH RPC。
 *
 * `intent` 只在本机用于把「方法 + 载荷」对上一次，便于展示与去重；它从不发送给网关。
 * 主线用 SHA-256 计算 intent，本模块为了零依赖（可在 Node 直接执行）改用两段
 * 32 位 FNV-1a 拼成 16 位十六进制指纹，语义仍是「同样的方法 + 会话 + 载荷得到同样的值」。
 */

export type OperationPhase = 'pending' | 'completed' | 'failed' | 'unknown';

export interface OperationReceipt {
  /** 网关操作编号（本机生成的 UUID，交给 `/api/operations?id=`）。 */
  id: string;
  /** 所属已保存主机的 id；记录、恢复与清理都按它分桶。 */
  hostId: string;
  /** `session.prompt` 的目标会话；`session.create` 尚未有会话时为空串。 */
  sessionId: string;
  /** 发起时使用的写方法，只记录本轮真正会落表的方法。 */
  method: string;
  /** 本机「方法 + 会话 + 载荷」指纹，仅用于呈现与去重，不发给网关。 */
  intent: string;
  phase: OperationPhase;
  createdAt: number;
  updatedAt: number;
  /** 最近一次提交/查询得到的错误摘要；没有错误时为空串。 */
  lastError: string;
}

/** 一次查询得到的结论；`receiptMissing` 表示网关明确回答没有这笔回执。 */
export interface OperationOutcome {
  phase: OperationPhase;
  receiptMissing?: boolean;
  detail?: string;
}

interface OperationWireError {
  code?: string;
  message?: string;
}

interface OperationWireResult {
  ok?: boolean;
  error?: OperationWireError;
}

interface OperationWireReply {
  result?: OperationWireResult;
}

interface OperationWire {
  id?: string;
  method?: string;
  phase?: string;
  result?: OperationWireReply;
  error?: string;
  message?: string;
}

export const OPERATION_RECEIPT_TTL: number = 24 * 60 * 60 * 1000;
export const OPERATION_RECEIPT_LIMIT: number = 100;
/** 一次恢复最多自动查询的未确认记录数；只读，不重发。 */
export const OPERATION_RESTORE_LIMIT: number = 3;
export const OPERATION_LAST_ERROR_LIMIT: number = 500;
const OPERATION_VALUE_LIMIT: number = 256 * 1024;
const OPERATION_CLOCK_SKEW: number = 60 * 1000;

// 本机落表的方法：只覆盖本轮缺持久化的两种发起动作。
const RECORDED_METHODS: string[] = ['session.prompt', 'session.create'];
// 查询入口接受主线 `public/operations.js` 已定义、且客户端确实使用过的写方法；
// 这里只做白名单校验，不复用它们的持久化实现，也不为新能力发明方法名。
const QUERY_METHODS: string[] = ['session.prompt', 'session.create', 'session.fork', 'session.continue',
  'session.selectModel', 'session.rename', 'session.cancel', 'workspace.create', 'workspace.archiveSession',
  'goal.edit', 'goal.pause', 'goal.resume', 'goal.complete', 'goal.clear',
  'session.updateQueue', 'schedule.create', 'schedule.edit', 'schedule.run'];

export const OPERATION_PHASES: OperationPhase[] = ['pending', 'completed', 'failed', 'unknown'];

export const OPERATION_UNCERTAIN_TEXT: string =
  '操作可能已生效，请先核对会话；结果不明时只查询原操作编号，不会自动重发。';
export const OPERATION_NO_RESEND_TEXT: string =
  '结果不明时不会自动重发原消息或重复执行操作；请先核对会话，再手动决定是否重新发送。';
export const OPERATION_STORAGE_TEXT: string =
  '操作编号按主机保存在本机，最多 100 条，24 小时后清理；切换主机不会串用。';
export const OPERATION_UNSUPPORTED_TEXT: string =
  '当前网关不支持操作回执查询。本机仍会记录「结果不明」的操作，重连到支持该能力的主机后可再次查询。';

export function validOperationId(id?: string): boolean {
  return typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
}

/** 客户端已经使用的写方法（含既有分支/继续生成/自动化回执），可交给查询入口。 */
export function validOperationMethod(method?: string): boolean {
  return typeof method === 'string' && QUERY_METHODS.includes(method);
}

/** 只有这两种方法会写进本机操作回执表。 */
export function recordedOperationMethod(method?: string): boolean {
  return typeof method === 'string' && RECORDED_METHODS.includes(method);
}

export function validOperationPhase(phase?: string): boolean {
  return phase === 'pending' || phase === 'completed' || phase === 'failed' || phase === 'unknown';
}

export function validOperationHostId(hostId?: string): boolean {
  return typeof hostId === 'string' && hostId.length > 0 && hostId.length <= 128 && !/[\x00-\x1f\x7f]/.test(hostId);
}

export function validOperationSessionId(sessionId?: string): boolean {
  return typeof sessionId === 'string' && sessionId.length <= 256 && !/[\x00-\x1f\x7f]/.test(sessionId);
}

function validOperationIntent(intent?: string): boolean {
  return typeof intent === 'string' && /^[a-f0-9]{16}$/.test(intent);
}

function validTimestamp(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function hexHash(text: string, seed: number): string {
  let hash = seed;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619) >>> 0;
  }
  return ('00000000' + hash.toString(16)).slice(-8);
}

/** 稳定的本机指纹；不发送给网关，不参与回执查询。 */
export function operationIntent(method: string, sessionId: string, payloadText: string): string {
  const text = String(method) + '\u0000' + String(sessionId) + '\u0000' + String(payloadText).slice(0, 4096);
  return hexHash(text, 0x811c9dc5) + hexHash(text, 0x811c9dc5 ^ 0x9e3779b9);
}

/** 发起写入前调用：生成一条待确认记录。参数非法时返回 undefined，不落表。 */
export function beginOperationReceipt(hostId: string, sessionId: string, method: string, intent: string,
  id: string, now: number = Date.now()): OperationReceipt | undefined {
  if (!validOperationHostId(hostId) || !recordedOperationMethod(method) || !validOperationSessionId(sessionId) ||
    !validOperationId(id) || !validOperationIntent(intent) || !validTimestamp(now)) return undefined;
  return { id: id, hostId: hostId, sessionId: sessionId, method: method, intent: intent, phase: 'pending',
    createdAt: now, updatedAt: now, lastError: '' };
}

function normalizeOperationReceipt(row: OperationReceipt): OperationReceipt {
  return { id: row.id, hostId: row.hostId, sessionId: row.sessionId, method: row.method, intent: row.intent,
    phase: row.phase, createdAt: row.createdAt, updatedAt: row.updatedAt,
    lastError: typeof row.lastError === 'string' ? row.lastError : '' };
}

function validOperationReceiptShape(row: OperationReceipt, now: number): boolean {
  if (!row || typeof row !== 'object') return false;
  if (!validOperationId(row.id) || !validOperationHostId(row.hostId)) return false;
  if (!recordedOperationMethod(row.method) || !validOperationSessionId(row.sessionId)) return false;
  if (!validOperationIntent(row.intent) || !validOperationPhase(row.phase)) return false;
  if (typeof row.lastError !== 'string' || row.lastError.length > OPERATION_LAST_ERROR_LIMIT) return false;
  if (!Number.isSafeInteger(row.createdAt) || !Number.isSafeInteger(row.updatedAt)) return false;
  if (row.createdAt <= 0 || row.createdAt > now + OPERATION_CLOCK_SKEW) return false;
  if (row.updatedAt < row.createdAt || row.updatedAt > now + OPERATION_CLOCK_SKEW) return false;
  return now - row.createdAt < OPERATION_RECEIPT_TTL;
}

function newestFirst(left: OperationReceipt, right: OperationReceipt): number {
  if (right.createdAt !== left.createdAt) return right.createdAt - left.createdAt;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function readOperationValue(raw: string): OperationReceipt[] {
  if (typeof raw !== 'string' || !raw || raw.length > OPERATION_VALUE_LIMIT) return [];
  try {
    const rows = JSON.parse(raw) as OperationReceipt[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/**
 * 读取某个主机桶里的回执。任何一条字段非法都只丢弃该条；
 * 整份数据超过 100 条视为损坏（写入端始终先裁剪），返回空表。
 */
export function readOperationReceipts(raw: string, hostId: string, now: number = Date.now()): OperationReceipt[] {
  if (!validOperationHostId(hostId) || !validTimestamp(now)) return [];
  const rows = readOperationValue(raw);
  if (rows.length > OPERATION_RECEIPT_LIMIT) return [];
  const unique = new Map<string, OperationReceipt>();
  for (const row of rows) {
    if (!validOperationReceiptShape(row, now) || row.hostId !== hostId) continue;
    const prior = unique.get(row.id);
    if (!prior || row.updatedAt > prior.updatedAt) unique.set(row.id, normalizeOperationReceipt(row));
  }
  return Array.from(unique.values()).sort(newestFirst);
}

/** 写入前的裁剪：先按 24h 与字段校验过滤，再去重、按创建时间取最新 100 条。 */
export function trimOperationReceipts(rows: OperationReceipt[], now: number = Date.now()): OperationReceipt[] {
  if (!validTimestamp(now)) return [];
  const list: OperationReceipt[] = Array.isArray(rows) ? rows : [];
  const unique = new Map<string, OperationReceipt>();
  for (const row of list) {
    if (!validOperationReceiptShape(row, now)) continue;
    const prior = unique.get(row.id);
    if (!prior || row.updatedAt > prior.updatedAt) unique.set(row.id, normalizeOperationReceipt(row));
  }
  return Array.from(unique.values()).sort(newestFirst).slice(0, OPERATION_RECEIPT_LIMIT);
}

/** 恢复合并：同编号保留更新时间较新的一条；结果仍按创建时间倒序并裁剪。 */
export function mergeOperationReceipts(current: OperationReceipt[], restored: OperationReceipt[],
  now: number = Date.now()): OperationReceipt[] {
  const merged: OperationReceipt[] = [];
  for (const row of Array.isArray(current) ? current : []) merged.push(row);
  for (const row of Array.isArray(restored) ? restored : []) merged.push(row);
  return trimOperationReceipts(merged, now);
}

/** 把一次查询结论写回记录；不会新增记录，也不会因为失败去重发。 */
export function applyOperationOutcome(rows: OperationReceipt[], id: string, outcome: OperationOutcome,
  now: number = Date.now()): OperationReceipt[] {
  const list: OperationReceipt[] = Array.isArray(rows) ? rows : [];
  if (!validOperationId(id) || !outcome || !validOperationPhase(outcome.phase) || !validTimestamp(now)) return list;
  const detail = typeof outcome.detail === 'string' ? outcome.detail.slice(0, OPERATION_LAST_ERROR_LIMIT) : '';
  // 主机这次明确回答「仍在处理」时清掉上一次的网络错误摘要，避免把旧错误当成当前状态。
  const clearStale = outcome.phase === 'completed' || (outcome.phase === 'pending' && detail === '');
  return list.map((row: OperationReceipt): OperationReceipt => {
    if (row.id !== id) return row;
    return { id: row.id, hostId: row.hostId, sessionId: row.sessionId, method: row.method, intent: row.intent,
      phase: outcome.phase, createdAt: row.createdAt, updatedAt: Math.max(now, row.createdAt),
      lastError: clearStale ? '' : (detail || row.lastError) };
  });
}

/** 用户核对后结束跟踪（只允许对「结果不明」使用；不会重发）。 */
export function forgetOperationReceipt(rows: OperationReceipt[], id: string): OperationReceipt[] {
  const list: OperationReceipt[] = Array.isArray(rows) ? rows : [];
  return list.filter((row: OperationReceipt): boolean => row.id !== id);
}

/** 待确认（处理中 / 结果不明）才需要再查询；已完成、失败不再查询。 */
export function operationQueryable(row?: OperationReceipt): boolean {
  return !!row && (row.phase === 'pending' || row.phase === 'unknown');
}

/** 应用启动/重连/回到前台时最多自动查询的未确认记录；只读，不重发。 */
export function restorableOperationReceipts(rows: OperationReceipt[],
  limit: number = OPERATION_RESTORE_LIMIT): OperationReceipt[] {
  const list: OperationReceipt[] = Array.isArray(rows) ? rows : [];
  const cap = Number.isSafeInteger(limit) && limit > 0 ? limit : OPERATION_RESTORE_LIMIT;
  return list.filter((row: OperationReceipt): boolean =>
    operationQueryable(row) && validOperationId(row.id) && validOperationMethod(row.method))
    .sort(newestFirst).slice(0, cap);
}

export function sessionOperationReceipts(rows: OperationReceipt[], sessionId: string): OperationReceipt[] {
  const list: OperationReceipt[] = Array.isArray(rows) ? rows : [];
  if (!validOperationSessionId(sessionId) || !sessionId) return [];
  return list.filter((row: OperationReceipt): boolean => row.sessionId === sessionId);
}

export function operationPhaseLabel(phase: string): string {
  if (phase === 'pending') return '处理中';
  if (phase === 'completed') return '已完成';
  if (phase === 'failed') return '失败/已拒绝';
  return '结果不明';
}

export function operationMethodLabel(method: string): string {
  if (method === 'session.prompt') return '发送消息';
  if (method === 'session.create') return '新建会话';
  if (method === 'session.fork') return '创建分支';
  if (method === 'session.continue') return '继续生成';
  if (method === 'session.rename') return '重命名会话';
  if (method === 'session.cancel') return '停止本轮';
  if (method === 'session.selectModel') return '选择模型';
  if (method === 'session.updateQueue') return '编辑队列';
  if (method === 'workspace.create') return '登记工作区';
  if (method === 'workspace.archiveSession') return '归档会话';
  if (method.startsWith('goal.')) return '会话目标';
  if (method === 'schedule.create' || method === 'schedule.edit' || method === 'schedule.run') return '主机自动化';
  return method;
}

export function operationAgeLabel(createdAt: number, now: number = Date.now()): string {
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || createdAt > now) return '时间未知';
  const elapsed = now - createdAt;
  if (elapsed < 60 * 1000) return '刚刚';
  if (elapsed < 60 * 60 * 1000) return Math.floor(elapsed / 60000) + ' 分钟前';
  if (elapsed < 24 * 60 * 60 * 1000) return Math.floor(elapsed / 3600000) + ' 小时前';
  return Math.floor(elapsed / 86400000) + ' 天前';
}

function operationWireValue(payload: string): OperationWire | undefined {
  if (typeof payload !== 'string' || !payload || payload.length > OPERATION_VALUE_LIMIT) return undefined;
  try {
    const value = JSON.parse(payload) as OperationWire;
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

function failureDetail(wire: OperationWire | undefined): string {
  if (!wire) return '';
  if (typeof wire.error === 'string') return wire.error.slice(0, OPERATION_LAST_ERROR_LIMIT);
  if (typeof wire.message === 'string') return wire.message.slice(0, OPERATION_LAST_ERROR_LIMIT);
  return '';
}

/**
 * 把 `/api/operations?id=` 的 HTTP 状态与响应体映射成记录状态。
 * 404 + `operation-not-found` 是主线定义的「网关没有回执」，必须映射为结果不明，
 * 而不是失败（失败意味着可以重试，这里禁止自动重发）。
 */
export function operationOutcome(id: string, method: string, status: number, payload: string): OperationOutcome {
  const wire = operationWireValue(payload);
  if (status === 404) {
    if (!wire || wire.error !== 'operation-not-found') {
      return { phase: 'unknown', detail: '网关没有找到这笔操作的回执。' };
    }
    return { phase: 'unknown', receiptMissing: true,
      detail: '网关找不到这笔操作的回执（operation-not-found）。请先核对会话。' };
  }
  if (status >= 500) {
    return { phase: 'unknown', detail: '网关返回 HTTP ' + status + '，暂时无法确认这笔操作的结果。' };
  }
  if (status >= 400) {
    const detail = failureDetail(wire);
    return { phase: 'failed', detail: detail ? '主机拒绝了这次操作：' + detail : '主机返回 HTTP ' + status + '，操作未生效。' };
  }
  if (status < 200 || !wire) return { phase: 'unknown', detail: '网关返回了无法读取的操作回执。' };
  if (wire.id !== id || wire.method !== method) {
    return { phase: 'unknown', detail: '网关返回的回执与操作编号或方法不匹配。' };
  }
  if (wire.phase === 'complete') {
    const result = wire.result?.result;
    if (result?.ok === true) return { phase: 'completed' };
    const detail = result?.error?.message;
    return { phase: 'failed', detail: typeof detail === 'string' ?
      detail.slice(0, OPERATION_LAST_ERROR_LIMIT) : '主机未接受这次操作。' };
  }
  if (wire.phase === 'rejected') {
    const detail = wire.result?.result?.error?.message;
    return { phase: 'failed', detail: typeof detail === 'string' ?
      detail.slice(0, OPERATION_LAST_ERROR_LIMIT) : '主机明确拒绝了这次操作。' };
  }
  if (wire.phase === 'running') return { phase: 'pending' };
  if (wire.phase === 'unknown') return { phase: 'unknown', detail: '主机报告这笔操作的结果不明。' };
  return { phase: 'unknown', detail: '网关返回了未知的回执状态。' };
}
