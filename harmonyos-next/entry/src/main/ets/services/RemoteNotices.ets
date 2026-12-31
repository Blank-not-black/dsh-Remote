import { common, wantAgent } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import type { PendingRequest } from './Interactions';
import { PENDING_NOTICE_ACTION, PENDING_NOTICE_LIFETIME, PENDING_NOTICE_PARAM, TASK_NOTICE_ACTION, PendingNoticeTarget,
  TaskNoticeTarget, newPendingNotices, parsePendingNotice, parseTaskNotice, pendingNoticeIdentity } from './PendingNoticeTarget';
import { TASK_ERROR, TASK_GOAL_COMPLETED, TaskResult } from './TaskReminders';

const PENDING_GROUP = 'dsh-remote-pending';
const TASK_GROUP = 'dsh-remote-task-results';
const MAX_TASK_NOTICES = 128;

interface LocalNotice {
  id: number;
  group: string;
  action: string;
  payload: string;
  expiresAt: number;
  title: string;
  text: string;
  appMessageId?: string;
}

interface TaskPublication {
  notice: LocalNotice;
  operation: Promise<void>;
}

export class RemoteNotices {
  private readonly context: common.UIAbilityContext;
  private readonly initialCleanup: Promise<void>;
  private readonly active: Map<string, Promise<number | undefined>> = new Map();
  private readonly tasks: Map<number, TaskPublication> = new Map();
  private sequence: number = 0x20000000 + Math.floor(Math.random() * 0x4000000);
  private enabled: boolean = true;
  private pendingPushIdentity: string = '';

  constructor(context: common.UIAbilityContext) {
    this.context = context;
    this.initialCleanup = Promise.all([
      notificationManager.cancelGroup(PENDING_GROUP).catch(() => {}),
      notificationManager.cancelGroup(TASK_GROUP).catch(() => {})
    ]).then(() => {});
  }

  permission(): Promise<boolean> {
    return notificationManager.isNotificationEnabled();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.clear();
  }

  setPendingPushIdentity(token: string): void {
    this.pendingPushIdentity = token;
  }

  async openPermission(settings: boolean): Promise<void> {
    if (settings) {
      if (typeof deviceInfo.apiAvailable === 'function') {
        if (deviceInfo.apiAvailable('26.0.0')) {
          await notificationManager.openNotificationSettingsWithResult(this.context);
          return;
        }
      }
      await notificationManager.openNotificationSettings(this.context);
    } else if (!await this.permission()) {
      await notificationManager.requestEnableNotification(this.context);
    }
  }

  update(hostId: string, previous: PendingRequest[], current: PendingRequest[], live: PendingRequest[] = []): void {
    if (!this.enabled || (!this.active.size && !live.length)) return;
    const remaining = new Set(current.map(pendingNoticeIdentity));
    this.active.forEach((publication, identity) => {
      if (!remaining.has(identity)) this.cancel(identity, publication);
    });
    if (!hostId || !live.length) return;
    for (const request of newPendingNotices(previous, current, live)) {
      const identity = pendingNoticeIdentity(request);
      if (this.active.has(identity)) continue;
      const publication: Promise<number | undefined> = this.publishRequest(++this.sequence, hostId, request,
        () => this.active.get(identity) === publication);
      this.active.set(identity, publication);
      void publication.then(id => {
        if (id === undefined && this.active.get(identity) === publication) this.active.delete(identity);
      });
    }
  }

  clear(): void {
    this.active.forEach((publication, identity) => this.cancel(identity, publication));
    this.tasks.forEach((publication, run) => this.cancelTask(run, publication));
  }

  async testNotification(type: string): Promise<boolean> {
    if (!['approval', 'ended', 'error'].includes(type) || !this.enabled) return false;
    const approval = type === 'approval';
    const result = await this.publish({ id: ++this.sequence, group: approval ? PENDING_GROUP : TASK_GROUP,
      action: '', payload: '', expiresAt: Date.now() + 120000,
      title: 'DSH Remote · 测试' + (approval ? '审批提醒' : type === 'ended' ? '本轮结束' : '执行失败'),
      text: '这是本机测试通知，没有真实任务或待处理请求。' }, () => this.enabled);
    return result !== undefined;
  }

  postTask(hostId: string, result: TaskResult): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const now = Date.now();
    const prior = this.tasks.get(result.run);
    const expiresAt = prior?.notice.expiresAt ?? now + PENDING_NOTICE_LIFETIME;
    const target: TaskNoticeTarget = { hostId: hostId, sessionId: result.sessionId, kind: 'task', expiresAt: expiresAt,
      eventSeq: result.eventSeq };
    const payload = JSON.stringify(target);
    if (!parseTaskNotice(payload, now)) return Promise.resolve();
    this.tasks.forEach((publication, run) => {
      if (publication.notice.expiresAt <= now) this.tasks.delete(run);
    });
    if (!prior && this.tasks.size >= MAX_TASK_NOTICES) {
      const oldest = this.tasks.keys().next().value as number | undefined;
      const publication = oldest === undefined ? undefined : this.tasks.get(oldest);
      if (oldest !== undefined && publication) this.cancelTask(oldest, publication);
    }
    const notice: LocalNotice = {
      id: prior?.notice.id ?? ++this.sequence, group: TASK_GROUP, action: TASK_NOTICE_ACTION, payload: payload,
      expiresAt: expiresAt,
      title: result.outcome === TASK_ERROR ? 'DSH Remote 任务执行出错' :
        result.outcome === TASK_GOAL_COMPLETED ? 'DSH Remote 目标已完成' : 'DSH Remote 任务已结束',
      text: '打开 DSH Remote 查看会话。'
    };
    const operation: Promise<void> = (prior?.operation ?? Promise.resolve()).then(async () => {
      await this.publish(notice, () => this.tasks.get(result.run)?.operation === operation);
    });
    this.tasks.set(result.run, { notice: notice, operation: operation });
    return operation;
  }

  private cancelTask(run: number, publication: TaskPublication): void {
    this.tasks.delete(run);
    void publication.operation.then(() => notificationManager.cancel(publication.notice.id)).catch(() => {});
  }

  private cancel(identity: string, publication: Promise<number | undefined>): void {
    this.active.delete(identity);
    void publication.then(id => {
      if (id !== undefined) void notificationManager.cancel(id).catch(() => {});
    });
  }

  private async publishRequest(id: number, hostId: string, request: PendingRequest,
    isCurrent: () => boolean): Promise<number | undefined> {
    const target: PendingNoticeTarget = { hostId: hostId, sessionId: request.sessionId, key: request.key,
      rpcId: request.rpcId, expiresAt: Date.now() + PENDING_NOTICE_LIFETIME };
    const encoded = JSON.stringify(target);
    if (!parsePendingNotice(encoded)) return undefined;
    const accessToken = this.pendingPushIdentity;
    let appMessageId: string | undefined;
    if (accessToken) {
      try {
        const digest = cryptoFramework.createMd('SHA256');
        const input = JSON.stringify([accessToken, pendingNoticeIdentity(request)]);
        await digest.update({ data: new util.TextEncoder().encodeInto(input) });
        appMessageId = Array.from((await digest.digest()).data).map(byte => byte.toString(16).padStart(2, '0')).join('');
      } catch (_error) {}
    }
    return await this.publish({
      id: id, group: PENDING_GROUP, action: PENDING_NOTICE_ACTION, payload: encoded, expiresAt: target.expiresAt,
      title: request.kind === 'approval' ? 'DSH Remote 有待审批请求' : 'DSH Remote 有待回答请求',
      text: '打开 DSH Remote 查看请求。', appMessageId: appMessageId
    }, isCurrent);
  }

  private async publish(notice: LocalNotice, isCurrent: () => boolean): Promise<number | undefined> {
    try {
      await this.initialCleanup;
      if (!this.enabled || !isCurrent() || !await this.permission()) return undefined;
      const info = this.context.abilityInfo;
      const parameters: Record<string, Object> = {};
      if (notice.payload) parameters[PENDING_NOTICE_PARAM] = notice.payload;
      const intent = await wantAgent.getWantAgent({
        wants: [{
          bundleName: info.bundleName, abilityName: info.name, moduleName: info.moduleName,
          action: notice.action, parameters: parameters
        }],
        actionType: wantAgent.OperationType.START_ABILITY,
        requestCode: notice.id,
        actionFlags: [wantAgent.WantAgentFlags.ONE_TIME_FLAG, wantAgent.WantAgentFlags.CONSTANT_FLAG]
      });
      if (!this.enabled || !isCurrent()) return undefined;
      await notificationManager.publish({
        id: notice.id, groupName: notice.group, notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
        appMessageId: notice.appMessageId,
        autoDeletedTime: notice.expiresAt, tapDismissed: true, wantAgent: intent, isAlertOnce: true,
        distributedOption: { isDistributed: false },
        content: {
          notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
          normal: {
            title: notice.title,
            text: notice.text
          }
        }
      });
      return notice.id;
    } catch {
      return undefined;
    }
  }
}
