// The selection dialog uses the host catalog only. No client-supplied permission
// name may be interpreted as a command, even after restoring app state.
export interface PermissionOption {
  value: string;
  name: string;
  description: string;
}

export interface PermissionCatalog {
  options?: PermissionOption[];
}

function clean(value: string | undefined, limit: number): string {
  return typeof value === 'string' ? value.replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, limit) : '';
}

export function permissionOptions(reply?: PermissionCatalog): PermissionOption[] {
  const seen = new Set<string>();
  const rows: PermissionOption[] = [];
  if (!reply || !Array.isArray(reply.options)) return rows;
  for (const item of reply.options) {
    const id = typeof item?.value === 'string' ? item.value.trim() : '';
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id) || id === 'custom' || seen.has(id)) continue;
    seen.add(id);
    rows.push({ value: id, name: id === 'auto' ? '自动审查' : clean(item.name, 80) || id,
      description: id === 'auto' ? '由主机自动审查操作，可能在沙箱外执行。' : clean(item.description, 400) });
    if (rows.length >= 20) break;
  }
  return rows;
}

export interface SavedPrompt {
  title: string;
  body: string;
}

export interface ChatOptions {
  enterSends: boolean;
  showTools: boolean;
  prompts: SavedPrompt[];
}

export function chatOptions(source?: string): ChatOptions {
  const options: ChatOptions = { enterSends: false, showTools: true, prompts: [] };
  if (!source || source.length > 300000) return options;
  try {
    const value = JSON.parse(source) as ChatOptions;
    options.enterSends = value?.enterSends === true;
    options.showTools = value?.showTools !== false;
    if (Array.isArray(value?.prompts)) {
      for (const prompt of value.prompts.slice(0, 20)) {
        const title = clean(prompt?.title, 20);
        if (title && typeof prompt.body === 'string' && prompt.body.trim() && prompt.body.length <= 2000) {
          options.prompts.push({ title: title, body: prompt.body });
        }
      }
    }
  } catch {}
  return options;
}

export interface ReviewRow {
  id: string;
  wireId?: string;
  auditId?: string;
  callId?: string;
  sessionId: string;
  tool: string;
  source: string;
  outcome: string;
  at: number;
}

export interface ReviewInput {
  id?: string;
  callId?: string;
  approvalId?: string;
  toolName?: string;
  reason?: string;
  outcome?: string;
}

export function reviewSource(reason?: string): string {
  if (typeof reason !== 'string') return '工具请求';
  if (/^Auto review (?:denied|rejected) tool "/.test(reason)) return '自动审查';
  if (/^escalate sandbox to [a-z-]+:/.test(reason)) return '权限提升';
  return '工具请求';
}

export function reviewOutcome(value: string): string {
  if (value === 'allowed-once') return '已允许一次';
  if (value === 'rejected') return '已拒绝';
  if (value === 'cancelled') return '已取消';
  if (value === 'unavailable') return '不可用';
  if (value === 'pending') return '等待决定';
  return '结果未知';
}

// Build the persisted record from an allowlist. The request reason, parameters,
// generated explanation and chat content remain outside Preferences.
export function readReviewRows(raw: string): ReviewRow[] {
  if (!raw || raw.length > 200000) return [];
  try {
    const values = JSON.parse(raw) as ReviewRow[];
    if (!Array.isArray(values)) return [];
    const rows: ReviewRow[] = [];
    for (const row of values.slice(0, 40)) {
      if (!validKey(row?.id) || !validKey(row.sessionId) || !Number.isSafeInteger(row.at) || row.at < 1) continue;
      rows.push({ id: row.id, sessionId: row.sessionId, tool: clean(row.tool, 80) || '工具审批',
        callId: validKey(row.callId) ? row.callId : undefined, wireId: validKey(row.wireId) ? row.wireId : undefined,
        auditId: validKey(row.auditId) ? row.auditId : undefined,
        source: ['自动审查', '权限提升', '工具请求'].includes(row.source) ? row.source : '工具请求',
        outcome: outcomeOf(row.outcome), at: row.at });
    }
    return rows;
  } catch {
    return [];
  }
}

function validKey(key?: string): boolean {
  return typeof key === 'string' && !!key && key.length <= 256 && !/[\x00-\x1f\x7f]/.test(key);
}

function outcomeOf(value?: string): string {
  return value && ['allowed-once', 'rejected', 'cancelled', 'unavailable', 'pending'].includes(value) ? value : 'unknown';
}

export function addReview(rows: ReviewRow[], sessionId: string, type: string, input?: ReviewInput,
  at: number = Date.now()): ReviewRow[] {
  const id = input?.approvalId || input?.id;
  if (!input || !id || !validKey(id) || !Number.isSafeInteger(at) || at <= 0) return rows;
  const asking = type === 'approval/asked' || type === 'approval/requested';
  if (!asking && type !== 'approval/decided' && type !== 'approval/resolved') return rows;
  const live = type === 'approval/requested' || type === 'approval/resolved';
  const matches = rows.filter(row => (row.id === id || (live ? row.wireId : row.auditId) === id) &&
    (!sessionId || row.sessionId === sessionId));
  if (!sessionId && (asking || matches.length !== 1)) return rows;
  let old: ReviewRow | undefined = matches[0];
  const sid = sessionId || old?.sessionId || '';
  if (!validKey(sid)) return rows;
  const tool = clean(input.toolName, 80) || old?.tool || '工具审批';
  const callId = validKey(input.callId) ? input.callId : old?.callId;
  // Wire IDs and audit IDs differ. Link only an unambiguous opposite-source
  // event belonging to the very same session, call and tool.
  if (!old && asking && callId && input.toolName) {
    const peers = rows.filter(row => row.sessionId === sid && row.callId === callId && row.tool === tool &&
      (live ? !!row.auditId && !row.wireId : !!row.wireId && !row.auditId));
    if (peers.length === 1) old = peers[0];
  }
  const wireId = live ? id : old?.wireId;
  const auditId = live ? old?.auditId : id;
  const source = asking ? reviewSource(input.reason) : old?.source || '工具请求';
  const outcome = asking ? old?.outcome || 'pending' : outcomeOf(input.outcome);
  if (old && old.tool === tool && old.source === source && old.outcome === outcome &&
    old.wireId === wireId && old.auditId === auditId && old.callId === callId) return rows;
  if (old && !asking && old.outcome !== 'pending' && old.outcome !== 'unknown' &&
    (old.at > at || outcome === 'unknown')) return rows;
  const next: ReviewRow = { id: old?.id ?? id, wireId: wireId, auditId: auditId, callId: callId,
    sessionId: sid, tool: tool, source: source, outcome: outcome,
    at: old && asking ? old.at : at };
  return [next, ...rows.filter(row => row !== old)].sort((a, b) => b.at - a.at).slice(0, 40);
}

interface ReviewText {
  text?: string;
}

interface ReviewResult {
  content?: ReviewText[];
  text?: string;
}

interface ReviewCall {
  message?: ReviewResult;
  result?: ReviewResult | string;
  output?: ReviewResult | string;
  content?: ReviewText[];
}

export function collectReview(rows: ReviewRow[], sessionId: string, type: string, data?: Object,
  time?: number | string, seq?: number): ReviewRow[] {
  if (!data || !['tool/result', 'approval/asked', 'approval/decided'].includes(type)) return rows;
  const stamp = typeof time === 'string' ? Date.parse(time) : time;
  const at = typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0 &&
    stamp < Date.now() + 60000 ? stamp : Date.now();
  if (type !== 'tool/result') return addReview(rows, sessionId, type, data as ReviewInput, at);
  const call = data as ReviewCall;
  const value = call.message ?? call.result ?? call.output;
  const content = typeof value === 'string' ? undefined : value?.content ?? call.content;
  const description = typeof value === 'string' ? value : value?.text ??
    (Array.isArray(content) ? content.slice(0, 8).map(item => typeof item?.text === 'string' ? item.text.slice(0, 300) : '').join('\n') : '');
  const match = /^Auto review rejected tool "([^"]+)"; its body was not executed(?::|$)/.exec(description);
  if (!match || !Number.isSafeInteger(seq)) return rows;
  const id = 'auto:' + seq;
  const item: ReviewInput = { id: id, reason: description, toolName: match[1], outcome: 'rejected' };
  const updated = addReview(rows, sessionId, 'approval/asked', item, at);
  return addReview(updated, sessionId, 'approval/decided', item, at);
}

export function canSummarize(reason?: string): boolean {
  return typeof reason === 'string' && /^Auto review denied tool "[^"]+"(?::|$)/.test(reason);
}

export interface ReviewSummaryQuery {
  sessionId: string;
  approvalId: string;
  callId?: string;
  consent: boolean;
}

export interface ReviewSummaryReply {
  ok: boolean;
  summary: string;
}
