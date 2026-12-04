import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { reminderAgentManager } from '@kit.BackgroundTasksKit';
import { fileIo } from '@kit.CoreFileKit';
import { notificationManager } from '@kit.NotificationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { PeakEvent, PeakSchedule, PEAK_LATE_WINDOW, ownsPeakNotification, peakTimeLabel, readPeakSchedule } from './PeakSchedule';

const NOTICE_GROUP = 'dsh-remote-peak-reminders';

export interface PeakReceipt {
  id: number;
  at: number;
  intoPeak: boolean;
  notifyAt: number;
  reminderId?: number;
}

export interface PeakJournal {
  hostId: string;
  schedule?: PeakSchedule;
  receipts: PeakReceipt[];
}

export interface PeakAgent {
  id: number;
  reminderId: number;
}

export class PeakReminderDevice {
  private readonly context: common.UIAbilityContext;
  private readonly journalPath: string;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
    this.journalPath = context.filesDir + '/peak-reminders.json';
  }

  async enabledSince(hostId: string): Promise<number> {
    const store = await preferences.getPreferences(this.context, 'remote_peak_reminders');
    const value = await store.get(hostId, 0);
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
  }

  async setEnabled(hostId: string, since: number): Promise<void> {
    const store = await preferences.getPreferences(this.context, 'remote_peak_reminders');
    if (since > 0) await store.put(hostId, since);
    else await store.delete(hostId);
    await store.flush();
  }

  readJournal(now: number): PeakJournal | undefined {
    try {
      if (fileIo.statSync(this.journalPath).size > 128 * 1024) return undefined;
      const wire = JSON.parse(fileIo.readTextSync(this.journalPath)) as PeakJournal;
      if (!wire || typeof wire.hostId !== 'string' || !wire.hostId || wire.hostId.length > 100 ||
        !Array.isArray(wire.receipts) || wire.receipts.length > 128) return undefined;
      return {
        hostId: wire.hostId, schedule: readPeakSchedule(wire.schedule, now),
        receipts: wire.receipts.filter(row => !!row && ownsPeakNotification(row.id) && Number.isSafeInteger(row.at) &&
          typeof row.intoPeak === 'boolean' && Number.isSafeInteger(row.notifyAt) && row.notifyAt <= row.at &&
          (row.reminderId === undefined || (Number.isInteger(row.reminderId) && row.reminderId >= 0)))
      };
    } catch {
      return undefined;
    }
  }

  writeJournal(value?: PeakJournal): void {
    if (!value) {
      if (fileIo.accessSync(this.journalPath)) fileIo.unlinkSync(this.journalPath);
      return;
    }
    const pending = this.journalPath + '.pending';
    const file = fileIo.openSync(pending, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      fileIo.writeSync(file.fd, JSON.stringify(value));
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(pending, this.journalPath);
  }

  permission(): Promise<boolean> {
    return notificationManager.isNotificationEnabled();
  }

  async agents(): Promise<PeakAgent[]> {
    const reminders = await reminderAgentManager.getAllValidReminders();
    const owned: PeakAgent[] = [];
    for (const row of reminders) {
      const id = row.reminderReq.notificationId;
      if (id !== undefined && ownsPeakNotification(id, true)) owned.push({ id: id, reminderId: row.reminderId });
    }
    return owned;
  }

  async cancelAgent(agent: PeakAgent): Promise<void> {
    try {
      await reminderAgentManager.cancelReminder(agent.reminderId);
    } catch (error) {
      if ((error as BusinessError).code !== 1700003) throw new Error('系统未能取消峰谷代理提醒。');
    }
  }

  async clearNotices(): Promise<void> {
    await Promise.all([
      notificationManager.cancelGroup(NOTICE_GROUP).catch(() => {}),
      ...[8801, 8802, 8803, 8804, 8810].map(id => notificationManager.cancel(id).catch(() => {}))
    ]);
  }

  schedule(event: PeakEvent, id: number, now: number): Promise<number> {
    const ability = this.context.abilityInfo;
    const reminder: reminderAgentManager.ReminderRequestTimer = {
      reminderType: reminderAgentManager.ReminderType.REMINDER_TYPE_TIMER,
      triggerTimeInSeconds: Math.ceil((event.notifyAt - now) / 1000),
      title: 'DSH Remote · 即将进入' + (event.intoPeak ? '峰时' : '谷时'),
      content: peakTimeLabel(event.at),
      notificationId: id, slotType: notificationManager.SlotType.SERVICE_INFORMATION,
      wantAgent: { pkgName: ability.bundleName, abilityName: ability.name },
      ringDuration: 0
    };
    return reminderAgentManager.publishReminder(reminder);
  }

  async notify(event: PeakEvent, id: number, now: number): Promise<void> {
    await notificationManager.publish({
      id: id, groupName: NOTICE_GROUP, notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      autoDeletedTime: event.at + PEAK_LATE_WINDOW, tapDismissed: true, isAlertOnce: true,
      distributedOption: { isDistributed: false },
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title: 'DSH Remote · ' + (now < event.at ? '即将进入' : '已进入') + (event.intoPeak ? '峰时' : '谷时'),
          text: peakTimeLabel(event.at)
        }
      }
    });
  }
}
