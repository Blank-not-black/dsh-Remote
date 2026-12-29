/*
 * System WorkScheduler background checks for the HarmonyOS client.
 *
 * One persisted repeat job (`BACKGROUND_POLL_ID`) wakes `BackgroundPollingAbility`,
 * which performs a single non-blocking mux/host poll and then releases the job.
 * The system owns the schedule: this file never claims the app stays resident and
 * never sends an application-level heartbeat.
 *
 * Storage split:
 * - interval: Preferences (written by the UI, read by the extension);
 * - cursors/pending/last success: a JSON file in `filesDir`, because the
 *   extension may run in another process and Preferences is not multi-process safe;
 * - foreground grace: a tiny JSON file, written by the UI/EntryAbility and read
 *   by the extension.
 *
 * Dedupe scope is the verified computer (legacy address) + token fingerprint, so a
 * host switch or a credential change never reuses another host's cursors,
 * pending list or "last checked" time.
 */

import { common, wantAgent, Want } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { fileIo } from '@kit.CoreFileKit';
import { workScheduler } from '@kit.BackgroundTasksKit';
import { notificationManager } from '@kit.NotificationKit';
import { matchingProfiles, routeOrder } from './DeviceHub';
import { Candidate, fastest } from './DeviceRoutes';
import { connectionOrigin, ConnectionStore, HostProfile } from './ConnectionStore';
import { Gateway } from './Gateway';
import { authorizationScope, sha256Hex } from './HistoryCache';
import type { LiveFrame, PendingRequest } from './Interactions';
import { updatePending } from './Interactions';
import { PENDING_NOTICE_ACTION, PENDING_NOTICE_LIFETIME, PENDING_NOTICE_PARAM, TASK_NOTICE_ACTION,
  parsePendingNotice, parseTaskNotice, pendingNoticeCheckpoint, pendingNoticeIdentity } from './PendingNoticeTarget';
import type { PendingNoticeTarget, TaskNoticeTarget } from './PendingNoticeTarget';
import {
  BACKGROUND_NOTICE_ACTIVITY, BACKGROUND_NOTICE_PENDING, BACKGROUND_PENDING_LIMIT, BACKGROUND_RESULT_ERROR,
  BACKGROUND_RESULT_NONE, BACKGROUND_STATE_BYTES, BackgroundScopeState, backgroundCursor, backgroundForegroundUntil,
  backgroundInForegroundGrace, backgroundNoticeKind, backgroundPushCoversPending, backgroundResultKind,
  backgroundResultLabel, backgroundResultRank, backgroundResumable,
  newBackgroundPending, nextBackgroundPending, readBackgroundMinutes, readBackgroundState, validBackgroundMinutes,
  removeBackgroundScope, writeBackgroundState
} from './BackgroundPollingPolicy';

/** Deferred task id registered with the system. */
export const BACKGROUND_POLL_ID: number = 7125;
/** Notification ids owned by the background poller (foreground notices use their own). */
const PENDING_NOTICE_ID: number = 7126;
const ACTIVITY_NOTICE_ID: number = 7127;
const NOTICE_GROUP = 'dsh-remote-background';
const BUNDLE_NAME = 'com.dshremote.app';
const POLL_ABILITY = 'BackgroundPollingAbility';
const MAIN_ABILITY = 'EntryAbility';
const MINUTE = 60 * 1000;
const PREFS = 'remote_background_poll';
const STATE_FILE = 'background-polling.json';
const VISIBILITY_FILE = 'background-visibility.json';
const WORK_SCHEDULER_CAPABILITY = 'SystemCapability.ResourceSchedule.WorkScheduler';
const PAUSED_NO_HOST = '没有可用主机，后台检查已暂停。连接主机后自动恢复。';
const UNSUPPORTED = '此设备不支持系统后台调度，后台检查只能在应用前台运行。';
const REGISTER_FAILED = '系统未登记后台任务（可能受省电策略或后台限制），请打开系统设置允许后台活动。';

interface BackgroundVisibility {
  until: number;
}

export interface BackgroundPollingStatus {
  minutes: number;
  registered: boolean;
  unsupported: boolean;
  lastSuccess: number;
  feedback: string;
}

function statePath(context: common.Context): string {
  return context.filesDir + '/' + STATE_FILE;
}

function visibilityPath(context: common.Context): string {
  return context.filesDir + '/' + VISIBILITY_FILE;
}

function readText(path: string, limit: number): string {
  try {
    if (!fileIo.accessSync(path)) return '';
    if (fileIo.statSync(path).size > limit) return '';
    const text = fileIo.readTextSync(path);
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}

function writeText(path: string, text: string): void {
  const temporary = path + '.pending';
  const file = fileIo.openSync(temporary, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    fileIo.writeSync(file.fd, text);
    fileIo.fsyncSync(file.fd);
  } finally {
    fileIo.closeSync(file);
  }
  fileIo.renameSync(temporary, path);
}

export function scopeFor(host: HostProfile): string {
  return authorizationScope(host.lastAddress ?? host.addresses[0] ?? '', host.token, host.computerId);
}

export function forgetBackgroundScope(context: common.Context, scope: string): void {
  if (!scope) return;
  try {
    const path = statePath(context);
    const raw = readText(path, BACKGROUND_STATE_BYTES);
    if (raw) writeText(path, removeBackgroundScope(raw, scope));
  } catch {}
}

function pendingDigests(requests: PendingRequest[]): string[] {
  const out: string[] = [];
  for (const request of requests) {
    const digest = sha256Hex(pendingNoticeIdentity(request));
    if (!digest || out.includes(digest) || out.length >= BACKGROUND_PENDING_LIMIT) continue;
    out.push(digest);
  }
  return out;
}

async function backgroundMinutes(context: common.Context): Promise<number> {
  try {
    await preferences.removePreferencesFromCache(context, PREFS).catch(() => {});
    const storage = await preferences.getPreferences(context, PREFS);
    const value = await storage.get('minutes', 0);
    return readBackgroundMinutes(value as number);
  } catch {
    return 0;
  }
}

async function saveBackgroundMinutes(context: common.Context, minutes: number): Promise<void> {
  const storage = await preferences.getPreferences(context, PREFS);
  if (minutes > 0) await storage.put('minutes', minutes);
  else await storage.delete('minutes');
  await storage.flush();
}

/**
 * Records when the app last entered/left the foreground. The extension may run
 * in a separate process, so this is a file rather than a Preferences cache.
 */
export function markBackgroundVisibility(context: common.Context, foreground: boolean): void {
  try {
    writeText(visibilityPath(context), JSON.stringify({ until: backgroundForegroundUntil(Date.now(), foreground) }));
  } catch {
  }
}

async function foregroundGrace(context: common.Context): Promise<boolean> {
  try {
    const raw = readText(visibilityPath(context), 4096);
    if (!raw) return false;
    const wire = JSON.parse(raw) as BackgroundVisibility;
    const until = wire && typeof wire.until === 'number' ? wire.until : 0;
    return backgroundInForegroundGrace(until, Date.now());
  } catch {
    return false;
  }
}

async function activeHost(context: common.Context): Promise<HostProfile | undefined> {
  try {
    const saved = await new ConnectionStore(context).load();
    return saved.profiles.find((profile: HostProfile): boolean => profile.id === saved.activeId && !!profile.token &&
      profile.addresses.length > 0);
  } catch {
    return undefined;
  }
}

async function messageNoticesEnabled(context: common.Context): Promise<boolean> {
  try {
    return await new ConnectionStore(context).loadMessageNotices();
  } catch {
    return false;
  }
}

function lastBackgroundCheck(context: common.Context, scope: string): number {
  if (!scope) return 0;
  const state = readBackgroundState(readText(statePath(context), BACKGROUND_STATE_BYTES), scope);
  return state.lastSuccess;
}

async function stopBackgroundWork(): Promise<void> {
  if (!canIUse(WORK_SCHEDULER_CAPABILITY)) return;
  try {
    const works = await workScheduler.obtainAllWorks();
    const existing = works.find((item: workScheduler.WorkInfo): boolean => item.workId === BACKGROUND_POLL_ID);
    if (existing) workScheduler.stopWork(existing, true);
  } catch {
  }
}

export async function cancelBackgroundNotices(): Promise<void> {
  await Promise.all([
    notificationManager.cancel(PENDING_NOTICE_ID).catch(() => {}),
    notificationManager.cancel(ACTIVITY_NOTICE_ID).catch(() => {})
  ]);
}

async function cancelBackgroundNotice(id: number): Promise<void> {
  await notificationManager.cancel(id).catch(() => {});
}

/**
 * Saves the selected tier and reconciles the system job. Invalid tiers are a
 * programming error, but an unregisterable job is a normal device limitation:
 * it is reported through `feedback` and never thrown to the caller.
 */
export async function configureBackgroundPolling(context: common.Context,
  minutes: number): Promise<BackgroundPollingStatus> {
  if (!validBackgroundMinutes(minutes)) throw new Error('后台检查间隔无效。');
  await saveBackgroundMinutes(context, minutes);
  return await applyBackgroundPolling(context);
}

/** Serializes reconciliations so startup/page-show/host-switch never race a register. */
let applyQueue: Promise<void> = Promise.resolve();

/**
 * Re-applies the saved tier against the current active host. Called on startup,
 * page show, host switch and after notifications are toggled.
 */
export async function applyBackgroundPolling(context: common.Context): Promise<BackgroundPollingStatus> {
  const previous = applyQueue;
  const current = previous.then((): Promise<BackgroundPollingStatus> => reconcileBackgroundPolling(context));
  applyQueue = current.then((): void => {
  }, (): void => {
  });
  return await current;
}

async function reconcileBackgroundPolling(context: common.Context): Promise<BackgroundPollingStatus> {
  const minutes = await backgroundMinutes(context);
  const unsupported = !canIUse(WORK_SCHEDULER_CAPABILITY);
  const host = await activeHost(context);
  const lastSuccess = host ? lastBackgroundCheck(context, scopeFor(host)) : 0;
  if (minutes <= 0) {
    await stopBackgroundWork();
    await cancelBackgroundNotices();
    return { minutes: 0, registered: false, unsupported: unsupported, lastSuccess: lastSuccess, feedback: '' };
  }
  if (unsupported) {
    await stopBackgroundWork();
    return { minutes: minutes, registered: false, unsupported: true, lastSuccess: lastSuccess, feedback: UNSUPPORTED };
  }
  if (!host) {
    await stopBackgroundWork();
    await cancelBackgroundNotices();
    return { minutes: minutes, registered: false, unsupported: false, lastSuccess: lastSuccess,
      feedback: PAUSED_NO_HOST };
  }
  let registered = false;
  let feedback = '';
  try {
    const cycle = minutes * MINUTE;
    const works = await workScheduler.obtainAllWorks();
    const existing = works.find((item: workScheduler.WorkInfo): boolean => item.workId === BACKGROUND_POLL_ID);
    if (existing && existing.repeatCycleTime === cycle) {
      registered = true;
    } else {
      if (existing) {
        try {
          workScheduler.stopWork(existing, true);
        } catch {
        }
      }
      workScheduler.startWork({ workId: BACKGROUND_POLL_ID, bundleName: BUNDLE_NAME, abilityName: POLL_ABILITY,
        networkType: workScheduler.NetworkType.NETWORK_TYPE_ANY, isPersisted: true, isRepeat: true,
        repeatCycleTime: cycle });
      registered = true;
    }
  } catch {
    registered = false;
    feedback = REGISTER_FAILED;
  }
  return { minutes: minutes, registered: registered, unsupported: false, lastSuccess: lastSuccess,
    feedback: feedback };
}

/**
 * Shares the currently outstanding requests with the background poller. The UI
 * calls this whenever its pending snapshot changes and when it leaves the
 * foreground, so a request the foreground already reminded is never reminded
 * again by a later background run.
 */
export function seedBackgroundPending(context: common.Context, scope: string, requests: PendingRequest[]): void {
  if (!scope || !Array.isArray(requests)) return;
  try {
    const path = statePath(context);
    const raw = readText(path, BACKGROUND_STATE_BYTES);
    const state = readBackgroundState(raw, scope);
    const current = pendingDigests(requests);
    if (state.primed && state.pending.length === current.length &&
      state.pending.every((row: string, index: number): boolean => row === current[index])) {
      return;
    }
    const next: BackgroundScopeState = { scope: scope, mux: state.mux, host: state.host, pending: current,
      lastSuccess: state.lastSuccess, primed: true };
    writeText(path, writeBackgroundState(raw, scope, next));
  } catch {
  }
}

async function pushCoversPending(reader: Gateway): Promise<boolean> {
  if (!reader.securePushTransport) return false;
  try {
    const registration = await reader.harmonyPush();
    return backgroundPushCoversPending(registration.configured, registration.expiresAt, Date.now());
  } catch {
    return false;
  }
}

async function publishNotice(id: number, action: string, parameters: Record<string, Object>, title: string,
  text: string, expiresAt: number, appMessageId?: string): Promise<void> {
  try {
    if (!await notificationManager.isNotificationEnabled()) return;
    const want: Want = { bundleName: BUNDLE_NAME, abilityName: MAIN_ABILITY, moduleName: 'entry',
      parameters: parameters };
    if (action) want.action = action;
    const intent = await wantAgent.getWantAgent({
      wants: [want],
      actionType: wantAgent.OperationType.START_ABILITY,
      requestCode: id,
      actionFlags: [wantAgent.WantAgentFlags.ONE_TIME_FLAG, wantAgent.WantAgentFlags.CONSTANT_FLAG]
    });
    await notificationManager.publish({
      id: id, groupName: NOTICE_GROUP, notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      appMessageId: appMessageId,
      autoDeletedTime: expiresAt, tapDismissed: true, wantAgent: intent, isAlertOnce: true,
      distributedOption: { isDistributed: false },
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: { title: title, text: text }
      }
    });
  } catch {
  }
}

/** Generic reminder: request counts and a tap target, never the request body. */
async function publishPendingNotice(host: HostProfile, requests: PendingRequest[], added: string[],
  secure: boolean): Promise<void> {
  const expiresAt = Date.now() + PENDING_NOTICE_LIFETIME;
  const parameters: Record<string, Object> = {};
  let action = '';
  let appMessageId: string | undefined = undefined;
  for (const request of requests) {
    const identity = pendingNoticeIdentity(request);
    if (!added.includes(sha256Hex(identity))) continue;
    const target: PendingNoticeTarget = { hostId: host.id, sessionId: request.sessionId, key: request.key,
      rpcId: request.rpcId, expiresAt: expiresAt };
    const encoded = JSON.stringify(target);
    if (parsePendingNotice(encoded, Date.now())) {
      parameters[PENDING_NOTICE_PARAM] = encoded;
      action = PENDING_NOTICE_ACTION;
      if (secure) appMessageId = sha256Hex(JSON.stringify([host.token, identity]));
    }
    break;
  }
  const text = added.length > 1 ? '有 ' + added.length + ' 条新请求，打开 DSH Remote 查看。' : '打开 DSH Remote 查看请求。';
  await publishNotice(PENDING_NOTICE_ID, action, parameters, 'DSH Remote 有待处理请求', text, expiresAt, appMessageId);
}

async function publishActivityNotice(host: HostProfile, result: number, sessionId: string, eventSeq?: number): Promise<void> {
  const expiresAt = Date.now() + PENDING_NOTICE_LIFETIME;
  const parameters: Record<string, Object> = {};
  let action = '';
  if (sessionId) {
    const target: TaskNoticeTarget = { hostId: host.id, sessionId: sessionId, kind: 'task', expiresAt: expiresAt, eventSeq: eventSeq };
    const encoded = JSON.stringify(target);
    if (parseTaskNotice(encoded, Date.now())) {
      parameters[PENDING_NOTICE_PARAM] = encoded;
      action = TASK_NOTICE_ACTION;
    }
  }
  await publishNotice(ACTIVITY_NOTICE_ID, action, parameters, backgroundResultLabel(result),
    '打开 DSH Remote 查看会话。', expiresAt);
}

/** One scheduled check. Never loops, never blocks longer than the system allows. */
export class BackgroundPollRun {
  private reader?: Gateway;
  private readonly candidates: Set<Gateway> = new Set();
  private cancelled: boolean = false;

  cancel(): void {
    this.cancelled = true;
    for (const pending of this.candidates) pending.close();
    this.candidates.clear();
    const reader = this.reader;
    this.reader = undefined;
    if (reader) reader.close();
  }

  private async changed(context: common.Context, host: HostProfile, minutes: number): Promise<boolean> {
    if (this.cancelled || await foregroundGrace(context)) return true;
    if (await backgroundMinutes(context) !== minutes) return true;
    const current = await activeHost(context);
    if (!current || current.id !== host.id || current.token !== host.token || current.computerId !== host.computerId) return true;
    return (current.lastAddress ?? current.addresses[0] ?? '') !== (host.lastAddress ?? host.addresses[0] ?? '');
  }

  // Do not schedule any extra wakeups. A scheduled read may use another
  // verified adapter of the same credential, retaining the original checkpoint.
  private async openReader(context: common.Context, host: HostProfile, address: string): Promise<Gateway | undefined> {
    if (!host.computerId) return new Gateway({ address: address, token: host.token, relayPairing: host.relayPairing });
    const saved = await new ConnectionStore(context).load();
    if (this.cancelled || saved.activeId !== host.id ||
      !saved.profiles.some(row => row.id === host.id && row.token === host.token && row.computerId === host.computerId)) return undefined;
    const profiles = matchingProfiles(host, saved.profiles);
    const protectedOrigins = new Set<string>(saved.relayOrigins ?? []);
    for (const profile of saved.profiles) {
      if (profile.relayPairing) profile.addresses.forEach(base => protectedOrigins.add(connectionOrigin(base)));
    }
    for (const offer of profiles.slice(0, 2)) {
      if (this.cancelled) return undefined;
      const routes = routeOrder(offer, offer.lastAddress).filter(base =>
        !!offer.relayPairing || !protectedOrigins.has(connectionOrigin(base))).slice(0, 2);
      if (!routes.length) continue;
      const batch = routes.map((base: string): Candidate => {
        const reader = new Gateway({ address: base, token: host.token, relayPairing: offer.relayPairing,
          computerId: host.computerId, excluded: offer.excluded });
        this.candidates.add(reader);
        return { address: base, gateway: reader };
      });
      try {
        const winner = await fastest(batch, (reader: Gateway) => reader.check());
        return winner.gateway;
      } catch {
        // Try the next transport, never an alternate credential.
      } finally {
        for (const row of batch) this.candidates.delete(row.gateway);
      }
    }
    return undefined;
  }

  async poll(context: common.Context): Promise<void> {
    const minutes = await backgroundMinutes(context);
    if (this.cancelled || minutes <= 0) return;
    if (await foregroundGrace(context)) return;
    const host = await activeHost(context);
    if (this.cancelled) return;
    if (!host) {
      await stopBackgroundWork();
      await cancelBackgroundNotices();
      return;
    }
    const address = host.lastAddress ?? host.addresses[0] ?? '';
    const scope = scopeFor(host);
    if (!scope) return;
    const reader = await this.openReader(context, host, address);
    if (!reader) return;
    if (this.cancelled) { reader.close(); return; }
    this.reader = reader;
    try {
      const path = statePath(context);
      const state = readBackgroundState(readText(path, BACKGROUND_STATE_BYTES), scope);
      const pages = await Promise.all([
        reader.poll('mux', state.mux.sequence, state.mux.epoch, 0, true),
        reader.poll('host', state.host.sequence, state.host.epoch, 0, false)
      ]);
      if (this.cancelled) return;
      const muxPage = pages[0];
      const hostPage = pages[1];
      if (!muxPage || !hostPage) return;
      const muxCursor = backgroundCursor(muxPage.latestSeq, muxPage.epoch ?? '');
      const hostCursor = backgroundCursor(hostPage.latestSeq, hostPage.epoch ?? '');
      if (!muxCursor || !hostCursor) return;
      const muxResumable = backgroundResumable(muxPage.latestSeq, muxPage.epoch ?? '', muxPage.reset === true,
        muxPage.truncated === true, state.mux);
      const hostResumable = backgroundResumable(hostPage.latestSeq, hostPage.epoch ?? '', hostPage.reset === true,
        hostPage.truncated === true, state.host);
      // `pending=1` is a full snapshot of still-pending requests; an older
      // gateway ignores the flag, so a first poll or a reset baseline is the
      // full snapshot instead. Incremental pages only merge into the snapshot.
      const pendingSnapshot = Array.isArray(muxPage.pending) ? (muxPage.pending ?? []) : undefined;
      const baselineReplay = (muxPage.reset === true || state.mux.sequence === 0) && Array.isArray(muxPage.baseline) ?
        (muxPage.baseline ?? []) : undefined;
      const snapshot = pendingSnapshot !== undefined || baselineReplay !== undefined;
      const frames: LiveFrame[] = pendingSnapshot !== undefined ? pendingSnapshot : (baselineReplay ?? []);
      const requests = updatePending([], frames);
      const identities = pendingDigests(requests);
      const added = newBackgroundPending(state.pending, identities, state.primed);
      const next = nextBackgroundPending(state.pending, identities, snapshot);
      let result = BACKGROUND_RESULT_NONE;
      let resultSession = '';
      let resultEventSeq: number | undefined = undefined;
      const consider = (frame: LiveFrame): void => {
        const payload = frame?.payload;
        if (!payload) return;
        let kind = BACKGROUND_RESULT_NONE;
        if (payload.type === 'host/agent-error') kind = BACKGROUND_RESULT_ERROR;
        else if (payload.type === 'session/event' && payload.event) {
          const reason = payload.event.data?.reason?.kind;
          kind = backgroundResultKind(payload.event.type, typeof reason === 'string' ? reason : '');
        }
        if (backgroundResultRank(kind) <= backgroundResultRank(result)) return;
        result = kind;
        resultSession = typeof payload.sessionId === 'string' ? payload.sessionId : '';
        const seq = payload.event?.seq;
        resultEventSeq = payload.type === 'session/event' && typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0 ? seq : undefined;
      };
      if (muxResumable && Array.isArray(muxPage.events)) {
        for (const row of muxPage.events) {
          const seq = row.seq;
          if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= state.mux.sequence) continue;
          consider(row.event);
        }
      }
      if (hostResumable && Array.isArray(hostPage.events)) {
        for (const row of hostPage.events) {
          const seq = row.seq;
          if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= state.host.sequence) continue;
          consider(row.event);
        }
      }
      const notices = await messageNoticesEnabled(context);
      const foreground = await foregroundGrace(context);
      const pushCovers = snapshot ? await pushCoversPending(reader) : false;
      const activity = result === BACKGROUND_RESULT_NONE ? 0 : 1;
      const kind = backgroundNoticeKind(notices, foreground, pushCovers, added.length, activity);
      if (this.cancelled || await this.changed(context, host, minutes)) return;
      if (kind === BACKGROUND_NOTICE_PENDING) {
        await publishPendingNotice(host, requests, added, reader.securePushTransport);
      } else if (kind === BACKGROUND_NOTICE_ACTIVITY) {
        await publishActivityNotice(host, result, resultSession, resultEventSeq);
      }
      if (snapshot && (identities.length === 0 || pushCovers)) await cancelBackgroundNotice(PENDING_NOTICE_ID);
      if (this.cancelled) return;
      const nextState: BackgroundScopeState = { scope: scope, mux: muxCursor, host: hostCursor, pending: next,
        lastSuccess: Date.now(), primed: true };
      try {
        writeText(path, writeBackgroundState(readText(path, BACKGROUND_STATE_BYTES), scope, nextState));
      } catch {
      }
      // Foreground cold-start catch-up reads this store; keeping it current stops
      // the foreground from reminding a request this run already reminded.
      try {
        const checkpoint = pendingNoticeCheckpoint(host.id, requests);
        if (checkpoint) await new ConnectionStore(context).savePendingNoticeCheckpoint(host.id, checkpoint);
      } catch {
      }
    } finally {
      reader.close();
      if (this.reader === reader) this.reader = undefined;
    }
  }
}
