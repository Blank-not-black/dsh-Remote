import { common, wantAgent } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import type { PendingRequest } from './Interactions';
import { PENDING_NOTICE_ACTION, PENDING_NOTICE_LIFETIME, PENDING_NOTICE_PARAM, PendingNoticeTarget, newPendingNotices,
  parsePendingNotice, pendingNoticeIdentity } from './PendingNoticeTarget';

const NOTICE_GROUP = 'dsh-remote-pending';

export class PendingNotices {
  private readonly context: common.UIAbilityContext;
  private readonly initialCleanup: Promise<void>;
  private readonly active: Map<string, Promise<number | undefined>> = new Map();
  private sequence: number = 0x20000000 + Math.floor(Math.random() * 0x4000000);

  constructor(context: common.UIAbilityContext) {
    this.context = context;
    this.initialCleanup = notificationManager.cancelGroup(NOTICE_GROUP).catch(() => {});
  }

  permission(): Promise<boolean> {
    return notificationManager.isNotificationEnabled();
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
    if (!this.active.size && !live.length) return;
    const remaining = new Set(current.map(pendingNoticeIdentity));
    this.active.forEach((publication, identity) => {
      if (!remaining.has(identity)) this.cancel(identity, publication);
    });
    if (!hostId || !live.length) return;
    for (const request of newPendingNotices(previous, current, live)) {
      const identity = pendingNoticeIdentity(request);
      if (this.active.has(identity)) continue;
      const publication: Promise<number | undefined> = this.publish(++this.sequence, hostId, request,
        () => this.active.get(identity) === publication);
      this.active.set(identity, publication);
      void publication.then(id => {
        if (id === undefined && this.active.get(identity) === publication) this.active.delete(identity);
      });
    }
  }

  clear(): void {
    this.active.forEach((publication, identity) => this.cancel(identity, publication));
  }

  private cancel(identity: string, publication: Promise<number | undefined>): void {
    this.active.delete(identity);
    void publication.then(id => {
      if (id !== undefined) void notificationManager.cancel(id).catch(() => {});
    });
  }

  private async publish(id: number, hostId: string, request: PendingRequest,
    isCurrent: () => boolean): Promise<number | undefined> {
    const target: PendingNoticeTarget = { hostId: hostId, sessionId: request.sessionId, key: request.key,
      rpcId: request.rpcId, expiresAt: Date.now() + PENDING_NOTICE_LIFETIME };
    const encoded = JSON.stringify(target);
    if (!parsePendingNotice(encoded)) return undefined;
    try {
      await this.initialCleanup;
      if (!isCurrent() || !await this.permission()) return undefined;
      const info = this.context.abilityInfo;
      const parameters: Record<string, Object> = {};
      parameters[PENDING_NOTICE_PARAM] = encoded;
      const intent = await wantAgent.getWantAgent({
        wants: [{
          bundleName: info.bundleName, abilityName: info.name, moduleName: info.moduleName,
          action: PENDING_NOTICE_ACTION, parameters: parameters
        }],
        actionType: wantAgent.OperationType.START_ABILITY,
        requestCode: id,
        actionFlags: [wantAgent.WantAgentFlags.ONE_TIME_FLAG, wantAgent.WantAgentFlags.CONSTANT_FLAG]
      });
      if (!isCurrent()) return undefined;
      await notificationManager.publish({
        id: id, groupName: NOTICE_GROUP, notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
        autoDeletedTime: target.expiresAt, tapDismissed: true, wantAgent: intent,
        distributedOption: { isDistributed: false },
        content: {
          notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
          normal: {
            title: request.kind === 'approval' ? 'DSH Remote 有待审批请求' : 'DSH Remote 有待回答请求',
            text: '打开 DSH Remote 查看请求。'
          }
        }
      });
      return id;
    } catch {
      return undefined;
    }
  }
}
