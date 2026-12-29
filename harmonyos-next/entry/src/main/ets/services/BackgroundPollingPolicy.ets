/*
 * Background polling policy for the HarmonyOS client.
 *
 * Deliberately free of `@kit` imports so Node tests can erase the types and
 * exercise the tier whitelist, cursor/checkpoint validation, pending dedupe,
 * foreground grace and notice decisions without a device
 * (`tests/harmonyos-background-polling.test.js`).
 *
 * Storage, WorkScheduler registration and notification publishing live in
 * `services/BackgroundPolling.ets`.
 */

/** Selectable intervals in minutes. `0` means the feature is off. */
export const BACKGROUND_INTERVALS: number[] = [0, 20, 30, 60];
/** Currently outstanding approval/question identities kept per scope. */
export const BACKGROUND_PENDING_LIMIT: number = 512;
/** Scopes (address + token fingerprints) kept in the checkpoint file. */
export const BACKGROUND_SCOPE_LIMIT: number = 48;
export const BACKGROUND_STATE_VERSION: number = 1;
/** Hard ceiling for the checkpoint file; larger files are treated as corrupt. */
export const BACKGROUND_STATE_BYTES: number = 256 * 1024;
/** A just-foregrounded app keeps the poller quiet for this long. */
export const BACKGROUND_FOREGROUND_GRACE: number = 2 * 60 * 1000;
export const BACKGROUND_NOTICE_NONE: number = 0;
export const BACKGROUND_NOTICE_ACTIVITY: number = 1;
export const BACKGROUND_NOTICE_PENDING: number = 2;
export const BACKGROUND_RESULT_NONE: number = 0;
export const BACKGROUND_RESULT_ENDED: number = 1;
export const BACKGROUND_RESULT_ERROR: number = 2;
export const BACKGROUND_RESULT_GOAL: number = 3;

const MAX_SCOPE = 128;
const MAX_IDENTITY = 128;
const MAX_EPOCH = 128;

export interface BackgroundCursor {
  sequence: number;
  epoch: string;
}

/**
 * Everything the background poller remembers for one address+token scope.
 * `pending` holds opaque digests of still-outstanding requests, so a request is
 * reminded once while it stays pending and counts as new if it disappears and
 * comes back. `primed` marks the first observation, which only establishes the
 * baseline instead of raising reminders.
 */
export interface BackgroundScopeState {
  scope: string;
  mux: BackgroundCursor;
  host: BackgroundCursor;
  pending: string[];
  lastSuccess: number;
  primed: boolean;
}

export interface BackgroundState {
  version: number;
  records: BackgroundScopeState[];
}

function validScope(scope: string): boolean {
  return typeof scope === 'string' && scope.length > 0 && scope.length <= MAX_SCOPE && !/[\x00-\x1f\x7f]/.test(scope);
}

function validIdentity(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTITY &&
    !/[\x00-\x1f\x7f\s]/.test(value);
}

/** Four tiers only; anything else (including strings, NaN and 15) is invalid. */
export function validBackgroundMinutes(value: number): boolean {
  return typeof value === 'number' && BACKGROUND_INTERVALS.includes(value);
}

/** Persisted/unknown value to a tier; invalid data means "off". */
export function readBackgroundMinutes(value: number): number {
  return validBackgroundMinutes(value) ? value : 0;
}

export function backgroundMinutesLabel(minutes: number): string {
  if (!validBackgroundMinutes(minutes) || minutes === 0) return '关闭';
  return minutes + ' 分钟';
}

function readCursor(value: BackgroundCursor): BackgroundCursor | undefined {
  if (!value) return undefined;
  return backgroundCursor(value.sequence, value.epoch);
}

/** Validates the gateway cursor pair; `epoch` may be empty before the first poll. */
export function backgroundCursor(latestSeq: number, epoch: string): BackgroundCursor | undefined {
  if (typeof latestSeq !== 'number' || !Number.isSafeInteger(latestSeq) || latestSeq < 0) return undefined;
  if (typeof epoch !== 'string' || epoch.length > MAX_EPOCH || (epoch !== '' && !/^[A-Za-z0-9_-]+$/.test(epoch))) {
    return undefined;
  }
  return { sequence: latestSeq, epoch: epoch };
}

/**
 * A poll can be appended to the saved cursor only when the gateway did not
 * reset or truncate the buffer and the epoch did not change. `since = 0` always
 * produces a baseline, so the first poll after priming is not resumable either.
 */
export function backgroundResumable(latestSeq: number, epoch: string, reset: boolean, truncated: boolean,
  previous: BackgroundCursor): boolean {
  const next = backgroundCursor(latestSeq, epoch);
  if (!next || !previous || reset === true || truncated === true) return false;
  const stored = backgroundCursor(previous.sequence, previous.epoch);
  if (!stored || stored.sequence > next.sequence) return false;
  if (stored.epoch !== '' && next.epoch !== '' && stored.epoch !== next.epoch) return false;
  return true;
}

export function emptyBackgroundScope(scope: string): BackgroundScopeState {
  return { scope: validScope(scope) ? scope : '', mux: { sequence: 0, epoch: '' },
    host: { sequence: 0, epoch: '' }, pending: [], lastSuccess: 0, primed: false };
}

function readPending(value: string[]): string[] | undefined {
  if (!Array.isArray(value) || value.length > BACKGROUND_PENDING_LIMIT) return undefined;
  const out: string[] = [];
  for (const row of value) {
    if (!validIdentity(row) || out.includes(row)) return undefined;
    out.push(row);
  }
  return out;
}

function readRecord(value: BackgroundScopeState, now: number): BackgroundScopeState | undefined {
  if (!value || !validScope(value.scope)) return undefined;
  const mux = readCursor(value.mux);
  const host = readCursor(value.host);
  const pending = readPending(value.pending);
  if (!mux || !host || !pending || typeof value.primed !== 'boolean') return undefined;
  const lastSuccess = Number.isSafeInteger(value.lastSuccess) && value.lastSuccess > 0 && value.lastSuccess <= now ?
    value.lastSuccess : 0;
  return { scope: value.scope, mux: mux, host: host, pending: pending, lastSuccess: lastSuccess,
    primed: value.primed };
}

function parseState(raw: string, now: number): BackgroundScopeState[] {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > BACKGROUND_STATE_BYTES) return [];
  try {
    const parsed = JSON.parse(raw) as BackgroundState;
    if (!parsed || parsed.version !== BACKGROUND_STATE_VERSION || !Array.isArray(parsed.records)) return [];
    const records: BackgroundScopeState[] = [];
    for (const row of parsed.records) {
      const record = readRecord(row, now);
      if (!record || records.some(item => item.scope === record.scope)) continue;
      records.push(record);
    }
    return records;
  } catch {
    return [];
  }
}

/**
 * Reads the checkpoint for one scope. Corrupt JSON, a different schema version
 * or a record stored under another scope all fall back to an empty checkpoint
 * (\u201cno record\u201d), never to another host's pending list.
 */
export function readBackgroundState(raw: string, scope: string, now: number = Date.now()): BackgroundScopeState {
  const fallback = emptyBackgroundScope(scope);
  if (!validScope(scope) || !Number.isSafeInteger(now) || now <= 0) return fallback;
  for (const record of parseState(raw, now)) {
    if (record.scope === scope) return record;
  }
  return fallback;
}

/** `0` means "no record"; fractional, negative, string or future values are dropped. */
export function backgroundLastSuccess(raw: string, scope: string, now: number = Date.now()): number {
  return readBackgroundState(raw, scope, now).lastSuccess;
}

/** Serializes one scope into the state file, keeping at most `BACKGROUND_SCOPE_LIMIT` scopes. */
export function writeBackgroundState(raw: string, scope: string, state: BackgroundScopeState,
  now: number = Date.now()): string {
  if (!validScope(scope) || !state || !Number.isSafeInteger(now) || now <= 0) return '';
  const records: BackgroundScopeState[] = [];
  for (const record of parseState(raw, now)) {
    if (record.scope !== scope) records.push(record);
  }
  const mux = readCursor(state.mux) ?? { sequence: 0, epoch: '' };
  const host = readCursor(state.host) ?? { sequence: 0, epoch: '' };
  const pending = readPending(state.pending) ?? [];
  const lastSuccess = Number.isSafeInteger(state.lastSuccess) && state.lastSuccess > 0 && state.lastSuccess <= now ?
    state.lastSuccess : 0;
  records.push({ scope: scope, mux: mux, host: host, pending: pending, lastSuccess: lastSuccess,
    primed: state.primed === true });
  while (records.length > 1 && JSON.stringify({ version: BACKGROUND_STATE_VERSION, records: records }).length >
    BACKGROUND_STATE_BYTES) {
    records.shift();
  }
  while (records.length > BACKGROUND_SCOPE_LIMIT) records.shift();
  return JSON.stringify({ version: BACKGROUND_STATE_VERSION, records: records });
}

/** Drops one scope (host removed, credentials replaced) and keeps the others. */
export function removeBackgroundScope(raw: string, scope: string, now: number = Date.now()): string {
  if (!validScope(scope) || !Number.isSafeInteger(now) || now <= 0) return '';
  const records = parseState(raw, now).filter(record => record.scope !== scope);
  return JSON.stringify({ version: BACKGROUND_STATE_VERSION, records: records });
}

/** Identities that were not outstanding in the previous observation. */
export function newBackgroundPending(previous: string[], current: string[], primed: boolean): string[] {
  if (primed !== true) return [];
  const before: string[] = [];
  if (Array.isArray(previous)) {
    for (const row of previous) {
      if (validIdentity(row) && !before.includes(row)) before.push(row);
    }
  }
  const added: string[] = [];
  if (Array.isArray(current)) {
    for (const row of current) {
      if (!validIdentity(row) || before.includes(row) || added.includes(row)) continue;
      if (added.length >= BACKGROUND_PENDING_LIMIT) break;
      added.push(row);
    }
  }
  return added;
}

/**
 * Next outstanding set. A full gateway snapshot replaces the previous set (so a
 * resolved request is forgotten); an incremental page is merged so identities
 * seen earlier are not forgotten and cannot be reminded twice.
 */
export function nextBackgroundPending(previous: string[], current: string[], snapshot: boolean): string[] {
  const merged: string[] = [];
  const append = (row: string): void => {
    if (merged.length >= BACKGROUND_PENDING_LIMIT || !validIdentity(row) || merged.includes(row)) return;
    merged.push(row);
  };
  if (snapshot !== true && Array.isArray(previous)) previous.forEach(append);
  if (Array.isArray(current)) current.forEach(append);
  return merged;
}

/** Grace deadline written when the app changes visibility; `0` means none. */
export function backgroundForegroundUntil(now: number, foreground: boolean): number {
  if (!Number.isSafeInteger(now) || now <= 0) return 0;
  return foreground === true ? now + BACKGROUND_FOREGROUND_GRACE : 0;
}

export function backgroundInForegroundGrace(until: number, now: number): boolean {
  return Number.isSafeInteger(until) && until > 0 && Number.isSafeInteger(now) && now > 0 && now < until;
}

/** Push Kit already delivers pending requests while this registration is live. */
export function backgroundPushCoversPending(configured: boolean, expiresAt: number, now: number): boolean {
  return configured === true && Number.isSafeInteger(expiresAt) && expiresAt > 0 &&
    Number.isSafeInteger(now) && now > 0 && expiresAt > now;
}

/**
 * Which reminder (if any) one background run may raise. Pending requests win
 * over task activity, and a foreground app, a disabled message toggle or a live
 * push registration all suppress the pending reminder.
 */
export function backgroundNoticeKind(noticesEnabled: boolean, foreground: boolean, pushCovers: boolean,
  addedPending: number, activity: number): number {
  if (noticesEnabled !== true || foreground === true) return BACKGROUND_NOTICE_NONE;
  if (addedPending > 0 && pushCovers !== true) return BACKGROUND_NOTICE_PENDING;
  if (activity > 0) return BACKGROUND_NOTICE_ACTIVITY;
  return BACKGROUND_NOTICE_NONE;
}

/** Classifies one stream event (modern `session/event` or legacy host frame). */
export function backgroundResultKind(type: string, reason: string): number {
  if (typeof type !== 'string') return BACKGROUND_RESULT_NONE;
  if (type === 'agent/error' || type === 'host/agent-error') return BACKGROUND_RESULT_ERROR;
  if (type === 'goal/completed') return BACKGROUND_RESULT_GOAL;
  if (type === 'turn/end') return reason === 'error' ? BACKGROUND_RESULT_ERROR : BACKGROUND_RESULT_ENDED;
  return BACKGROUND_RESULT_NONE;
}

export function backgroundResultRank(kind: number): number {
  if (kind === BACKGROUND_RESULT_ERROR) return 3;
  if (kind === BACKGROUND_RESULT_GOAL) return 2;
  if (kind === BACKGROUND_RESULT_ENDED) return 1;
  return 0;
}

/** Generic reminder text; never includes session titles, prompts or arguments. */
export function backgroundResultLabel(kind: number): string {
  if (kind === BACKGROUND_RESULT_ERROR) return 'DSH Remote 任务执行出错';
  if (kind === BACKGROUND_RESULT_GOAL) return 'DSH Remote 目标已完成';
  if (kind === BACKGROUND_RESULT_ENDED) return 'DSH Remote 任务已结束';
  return '';
}

/** YYYY-MM-DD HH:mm label for the settings row; `0`/corrupt data has no record. */
export function backgroundCheckLabel(lastSuccess: number, now: number): string {
  if (!Number.isSafeInteger(lastSuccess) || lastSuccess <= 0 || !Number.isSafeInteger(now) || now <= 0 ||
    lastSuccess > now) {
    return '还没有记录';
  }
  const elapsed = now - lastSuccess;
  if (elapsed < 60 * 1000) return '刚刚';
  if (elapsed < 60 * 60 * 1000) return Math.floor(elapsed / (60 * 1000)) + ' 分钟前';
  if (elapsed < 24 * 60 * 60 * 1000) return Math.floor(elapsed / (60 * 60 * 1000)) + ' 小时前';
  return Math.floor(elapsed / (24 * 60 * 60 * 1000)) + ' 天前';
}

/** Human readable reason for an unusable tier/scope combination in the UI. */
export function backgroundTierHint(minutes: number, connected: boolean, noticesAllowed: boolean): string {
  if (!validBackgroundMinutes(minutes) || minutes <= 0) return '关闭时不检查；可改为每 20、30 或 60 分钟由系统择机检查。';
  if (noticesAllowed !== true) return '系统通知未允许：后台检查只更新最近记录，不会发出提醒。';
  if (connected !== true) return '当前没有连接中的主机：系统后台任务已暂停，连接后自动恢复。';
  return '实际间隔由系统按省电策略安排，可能延后、合并或跳过。';
}

/** Static caveat shown under the tiers. */
export const BACKGROUND_TIER_CAVEAT: string =
  '后台检查仅针对当前连接的电脑，切换电脑后随之切换。系统调度不保证准点，省电、低电量或应用被停止时可能延后或跳过。';
