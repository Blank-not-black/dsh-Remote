export type ScheduleMethod = 'schedule.create' | 'schedule.edit' | 'schedule.run';

export interface ScheduleTargetSettings {
  cwd?: string;
  agentPreset?: string;
}

export interface ScheduleTarget {
  kind: string;
  sessionId?: string;
  create?: ScheduleTargetSettings;
}

export interface ScheduleTask {
  id: string;
  title: string;
  prompt?: string;
  kind?: string;
  status?: string;
  updatedAt?: string | null;
  scheduledAt?: string;
  time?: string;
  timeZone?: string;
  afterSeconds?: number;
  everySeconds?: number;
  expression?: string;
  weekdays?: number[];
  rrule?: string;
  target?: ScheduleTarget;
  executionActive?: boolean;
}

export interface ScheduleDraft {
  title: string;
  prompt: string;
  kind: string;
  time: string;
  zone: string;
  days: string;
  destination: string;
  sessionId: string;
  cwd: string;
}

export interface ScheduleChoice {
  value: string;
  label: string;
}

export const scheduleRules: ScheduleChoice[] = [
  { value: 'after', label: '延时一次' },
  { value: 'at', label: '指定时间' },
  { value: 'every', label: '固定间隔' },
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'cron', label: 'Cron' },
  { value: 'rrule', label: 'RRULE' }
];

export const scheduleTargets: ScheduleChoice[] = [
  { value: 'new_once', label: '首次新建，之后复用' },
  { value: 'session', label: '复用现有会话' },
  { value: 'new', label: '每次新建会话' }
];

interface LocalTime {
  time: string;
  time_zone: string;
  weekdays?: number[];
}

interface LocalDateTime {
  date: string;
  time: string;
  time_zone: string;
}

interface CronTime {
  expression: string;
  time_zone: string;
}

export interface ScheduleTiming {
  kind: string;
  at?: string | LocalDateTime;
  after_seconds?: number;
  every_seconds?: number;
  daily?: LocalTime;
  weekly?: LocalTime;
  cron?: CronTime;
  rrule?: string;
}

export interface SchedulePatch {
  title?: string;
  prompt?: string;
  active?: boolean;
  target?: ScheduleTarget;
  timing?: ScheduleTiming;
}

export interface ScheduleEdit {
  id: string;
  action: 'update' | 'delete';
  expectedUpdatedAt: string | null;
  patch?: SchedulePatch;
}

export interface SchedulePage {
  items: ScheduleTask[];
  total: number;
}

export interface ScheduleDelivery {
  messageId: string;
  targetSessionId?: string;
  scheduledAt?: string;
  deliveredAt?: string;
  prompt?: string;
}

export interface ScheduleHistory {
  id: string;
  records: ScheduleDelivery[];
  nextBefore?: string;
  earlierRecordsUnavailable?: boolean;
  earlierRecordsPruned?: boolean;
  code?: string;
}

export interface ScheduleReference {
  method: ScheduleMethod;
  taskId?: string;
  receiptId?: string;
  deleting?: boolean;
}

export interface ScheduleOutcome {
  phase: 'confirmed' | 'rejected' | 'running' | 'unknown';
  taskId?: string;
  code?: string;
}

export function scheduleReference(value: string): ScheduleReference | undefined {
  const row = JSON.parse(value) as ScheduleReference;
  if (!row || !['schedule.create', 'schedule.edit', 'schedule.run'].includes(row.method) ||
    (row.method !== 'schedule.create' && (typeof row.taskId !== 'string' || !row.taskId || row.taskId.length > 256)) ||
    (row.receiptId !== undefined && (typeof row.receiptId !== 'string' || !/^[a-f0-9-]{36}$/i.test(row.receiptId)))) {
    return undefined;
  }
  return { method: row.method, taskId: row.method === 'schedule.create' ? undefined : row.taskId,
    receiptId: row.receiptId, deleting: row.method === 'schedule.edit' && row.deleting === true };
}

export function scheduleDraft(zone: string, task?: ScheduleTask): ScheduleDraft {
  let time = '';
  switch (task?.kind) {
    case 'at': time = task.scheduledAt ?? ''; break;
    case 'after': time = String(task.afterSeconds ?? ''); break;
    case 'every': time = String(task.everySeconds ?? ''); break;
    case 'daily':
    case 'weekly': time = task.time ?? ''; break;
    case 'cron': time = task.expression ?? ''; break;
    case 'rrule': time = task.rrule ?? ''; break;
  }
  return { title: task?.title ?? '', prompt: task?.prompt ?? '', kind: task?.kind ?? 'after',
    time: time, zone: task?.timeZone ?? zone, days: task?.weekdays?.join(',') ?? '',
    destination: task?.target?.kind ?? 'new_once', sessionId: task?.target?.sessionId ?? '',
    cwd: task?.target?.create?.cwd ?? '' };
}

function clock(value: string): string {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(value)) {
    throw new Error('请输入有效的时分，例如 09:30。');
  }
  return value.length === 5 ? value + ':00' : value;
}

export function scheduleTiming(draft: ScheduleDraft): ScheduleTiming {
  const kind = draft.kind;
  const time = draft.time.trim();
  const zone = draft.zone.trim();
  if (!time) throw new Error('请填写触发时间或重复规则。');
  if (kind === 'after' || kind === 'every') {
    const seconds = Number(time);
    if (!/^\d+$/.test(time) || !Number.isSafeInteger(seconds) || seconds < (kind === 'after' ? 1 : 60)) {
      throw new Error(kind === 'after' ? '延迟秒数必须为正整数。' : '固定间隔至少 60 秒。');
    }
    return kind === 'after' ? { kind: kind, after_seconds: seconds } : { kind: kind, every_seconds: seconds };
  }
  if (kind === 'rrule') return { kind: kind, rrule: time.replace(/\r\n?/g, '\n') };
  if (kind === 'at' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(time)) {
    if (!Number.isFinite(Date.parse(time))) throw new Error('请输入有效的带偏移日期时间。');
    return { kind: kind, at: time };
  }
  if (!/^(?:UTC|[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(zone) || zone.length > 100) {
    throw new Error('请输入 IANA 时区，例如 Asia/Shanghai 或 UTC。');
  }
  switch (kind) {
    case 'at': {
      const parts = /^(\d{4}-\d\d-\d\d)[T ](.+)$/.exec(time);
      if (!parts) throw new Error('请输入年-月-日 时:分，或带偏移的日期时间。');
      return { kind: kind, at: { date: parts[1], time: clock(parts[2]), time_zone: zone } };
    }
    case 'daily':
      return { kind: kind, daily: { time: clock(time), time_zone: zone } };
    case 'weekly': {
      const days = draft.days.trim().split(/[,，\s]+/);
      if (days.some(day => !/^[1-7]$/.test(day)) || new Set(days).size !== days.length) {
        throw new Error('请输入不重复的星期编号 1–7，周一为 1。');
      }
      return { kind: kind, weekly: { time: clock(time), time_zone: zone,
        weekdays: days.map(day => Number(day)).sort((left, right) => left - right) } };
    }
    case 'cron':
      if (time.split(/\s+/).length !== 5) throw new Error('请输入五字段 Cron 表达式。');
      return { kind: kind, cron: { expression: time, time_zone: zone } };
    default:
      throw new Error('请选择主机支持的触发规则。');
  }
}

export function schedulePatch(draft: ScheduleDraft, baseline: ScheduleDraft, task?: ScheduleTask): SchedulePatch {
  const patch: SchedulePatch = {};
  const title = draft.title.trim();
  const prompt = draft.prompt.trim();
  if (!title || title.length > 120 || !prompt) throw new Error('请输入任务名称和内容，名称最多 120 字。');
  if (!task || title !== baseline.title) patch.title = title;
  if (!task || prompt !== baseline.prompt) patch.prompt = prompt;
  if (!task || draft.kind !== baseline.kind || draft.time !== baseline.time ||
    draft.zone !== baseline.zone || draft.days !== baseline.days) {
    patch.timing = scheduleTiming(draft);
  }
  const sessionTarget = draft.destination === 'session';
  const targetChanged = draft.destination !== baseline.destination ||
    (sessionTarget ? draft.sessionId !== baseline.sessionId : draft.cwd !== baseline.cwd);
  if (!task || targetChanged) {
    if (sessionTarget) {
      if (!draft.sessionId) throw new Error('请选择要复用的会话。');
      patch.target = { kind: 'session', sessionId: draft.sessionId };
    } else if (draft.destination === 'new' || draft.destination === 'new_once') {
      const settings: ScheduleTargetSettings = {};
      if (draft.cwd) settings.cwd = draft.cwd;
      if (task?.target?.create?.agentPreset) settings.agentPreset = task.target.create.agentPreset;
      patch.target = { kind: draft.destination, create: settings };
    } else {
      throw new Error('请选择投递目标。');
    }
  }
  return patch;
}

export function scheduleStatus(value?: string): string {
  switch (value) {
    case 'active': return '已启用';
    case 'paused': return '已暂停';
    case 'ended': return '已结束';
    case 'inactive': return '未启用';
    default: return value || '未知状态';
  }
}

export function deliveryStatus(value: string): string {
  switch (value) {
    case 'checking': return '正在核对执行状态…';
    case 'pending': return '仍在会话收件箱';
    case 'running': return '执行中';
    case 'completed': return '执行完成';
    case 'aborted': return '执行中止';
    case 'failed': return '执行失败或未完成';
    default: return '执行状态未证实';
  }
}
