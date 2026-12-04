const MINUTE = 60000;
export const PEAK_LATE_WINDOW = 30 * MINUTE;
export const PEAK_SYSTEM_MIN_DELAY = 5000;
const DAY = 24 * 60 * MINUTE;

export interface PeakTransition {
  at: number;
  intoPeak: boolean;
}

export interface PeakEvent extends PeakTransition {
  id: string;
  notifyAt: number;
}

interface PeakPhase {
  intoPeak: boolean;
  transitions: PeakTransition[];
}

export interface PeakSchedule {
  ok: boolean;
  schema: number;
  source?: string;
  available: boolean;
  enabled?: boolean;
  generatedAt?: number;
  validUntil?: number;
  aheadMinutes?: number;
  target?: string;
  phase?: PeakPhase;
  events?: PeakEvent[];
}

export function readPeakSchedule(wire: PeakSchedule | undefined, now: number): PeakSchedule | undefined {
  if (!wire || wire.ok !== true || wire.schema !== 1 || typeof wire.available !== 'boolean') return undefined;
  if (!wire.available) return { ok: true, schema: 1, available: false };
  const generated = wire.generatedAt;
  const expires = wire.validUntil;
  if (wire.source !== 'dsh-cost-meter' || typeof wire.enabled !== 'boolean' ||
    generated === undefined || !Number.isSafeInteger(generated) || generated <= 0 || generated > now + 5 * MINUTE ||
    expires === undefined || !Number.isSafeInteger(expires) || expires <= now || expires <= generated ||
    expires > generated + 8 * DAY || !Array.isArray(wire.events) || wire.events.length > 64) return undefined;
  const schedule: PeakSchedule = { ok: true, schema: 1, source: wire.source, available: true, enabled: wire.enabled,
    generatedAt: generated, validUntil: expires, events: [] };
  if (!wire.enabled) return wire.events.length === 0 ? schedule : undefined;
  const ahead = wire.aheadMinutes;
  if (ahead === undefined || !Number.isInteger(ahead) || ahead < 1 || ahead > 30 ||
    (wire.target !== 'peak' && wire.target !== 'offpeak' && wire.target !== 'both')) return undefined;
  schedule.aheadMinutes = ahead;
  schedule.target = wire.target;
  const events: PeakEvent[] = [];
  let previous = generated - PEAK_LATE_WINDOW - 1;
  for (const event of wire.events) {
    if (!event || !Number.isSafeInteger(event.at) || event.at <= previous || event.at > expires ||
      typeof event.intoPeak !== 'boolean' || event.id !== event.at + ':' + (event.intoPeak ? 'peak' : 'offpeak') ||
      !Number.isSafeInteger(event.notifyAt) || event.notifyAt <= 0 || event.notifyAt !== event.at - ahead * MINUTE ||
      (wire.target !== 'both' && event.intoPeak !== (wire.target === 'peak'))) return undefined;
    events.push({ id: event.id, at: event.at, notifyAt: event.notifyAt, intoPeak: event.intoPeak });
    previous = event.at;
  }
  schedule.events = events;
  if (wire.phase !== undefined) {
    const phase = wire.phase;
    if (!phase || typeof phase.intoPeak !== 'boolean' || !Array.isArray(phase.transitions) ||
      phase.transitions.length > 512) return undefined;
    previous = generated;
    let intoPeak = phase.intoPeak;
    const transitions: PeakTransition[] = [];
    for (const event of phase.transitions) {
      if (!event || !Number.isSafeInteger(event.at) || event.at <= previous || event.at > expires ||
        typeof event.intoPeak !== 'boolean' || event.intoPeak === intoPeak) return undefined;
      transitions.push({ at: event.at, intoPeak: event.intoPeak });
      previous = event.at;
      intoPeak = event.intoPeak;
    }
    schedule.phase = { intoPeak: phase.intoPeak, transitions: transitions };
  }
  return schedule;
}

export function peakPhaseLabel(schedule: PeakSchedule | undefined, now: number): string {
  if (!schedule?.enabled || !schedule.phase || (schedule.generatedAt ?? Infinity) > now ||
    (schedule.validUntil ?? 0) <= now) return '';
  let peak = schedule.phase.intoPeak;
  for (const event of schedule.phase.transitions) {
    if (event.at > now) break;
    peak = event.intoPeak;
  }
  return peak ? '当前峰时' : '当前谷时';
}

export function peakEvents(schedule: PeakSchedule | undefined, now: number): PeakEvent[] {
  return schedule?.enabled && (schedule.validUntil ?? 0) > now ?
    (schedule.events ?? []).filter(event => event.at + PEAK_LATE_WINDOW >= now) : [];
}

export function peakNotificationId(hostId: string, event: PeakEvent): number {
  const key = hostId + ':' + event.id + ':' + event.notifyAt;
  let value = 2166136261;
  for (let index = 0; index < key.length; index++) value = Math.imul(value ^ key.charCodeAt(index), 16777619);
  return 0x48000000 + (value & 0x07ffffff);
}

export function ownsPeakNotification(id: number, includeLegacy: boolean = false): boolean {
  return Number.isInteger(id) && ((id >= 0x48000000 && id <= 0x4fffffff) ||
    (includeLegacy && id >= 8801 && id <= 8810));
}

export function peakTimeLabel(at: number): string {
  const date = new Date(at + 8 * 60 * MINUTE);
  return date.toISOString().slice(5, 16).replace('T', ' ') + '（北京时间）';
}
