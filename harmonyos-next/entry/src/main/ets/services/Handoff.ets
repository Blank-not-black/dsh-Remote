export interface HandoffPointer {
  sessionId: string;
  title: string;
  device: string;
  clientId: string;
  at: number;
}

export interface HandoffSession {
  sessionId: string;
  origin?: string;
  formatStatus?: string;
  readOnly?: boolean;
  blank?: boolean;
  running?: boolean;
}

const HANDOFF_TTL = 7 * 24 * 60 * 60 * 1000;
const HANDOFF_CLOCK_SKEW = 10 * 60 * 1000;

function validSessionId(id?: string): boolean {
  return typeof id === 'string' && !!id && id.length <= 128 && id === id.trim() && !/[\x00-\x1f\x7f]/.test(id);
}

export function validHandoffClientId(id?: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(id);
}

function label(value: string | undefined, max: number): string {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max) : '';
}

export function handoffKey(pointer: HandoffPointer): string {
  return pointer.clientId + ':' + pointer.at + ':' + pointer.sessionId;
}

export function freshHandoff(at: number, now: number): boolean {
  return Number.isSafeInteger(at) && at > 0 && at <= now + HANDOFF_CLOCK_SKEW && now - at <= HANDOFF_TTL;
}

export function readHandoff(pointer: HandoffPointer | null | undefined, clientId: string, now: number): HandoffPointer | undefined {
  if (!pointer || !validHandoffClientId(clientId) || pointer.clientId === clientId || !validHandoffClientId(pointer.clientId) ||
    !validSessionId(pointer.sessionId) || !freshHandoff(pointer.at, now)) return undefined;
  return { sessionId: pointer.sessionId, title: label(pointer.title, 200), device: label(pointer.device, 80),
    clientId: pointer.clientId, at: pointer.at };
}

export function handoffEligible(session: HandoffSession, archived: boolean, hasActivity: boolean = false): boolean {
  return validSessionId(session.sessionId) && session.origin !== 'subagent' && session.readOnly !== true &&
    session.formatStatus !== 'migration-required' && !archived &&
    (session.blank !== true || hasActivity || session.running === true);
}

export function handoffPublication(session: HandoffSession, archived: boolean, hasActivity: boolean,
  title: string, device: string, clientId: string, now: number): HandoffPointer | undefined {
  if (!handoffEligible(session, archived, hasActivity) || !validHandoffClientId(clientId) ||
    (!hasActivity && session.blank !== false && session.running !== true)) return undefined;
  return { sessionId: session.sessionId, title: label(title, 200), device: label(device, 80), clientId: clientId, at: now };
}
