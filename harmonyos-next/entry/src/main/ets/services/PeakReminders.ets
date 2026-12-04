import { Gateway, GatewayError } from './Gateway';
import { PeakAgent, PeakJournal, PeakReceipt, PeakReminderDevice } from './PeakReminderDevice';
import { PeakEvent, PeakSchedule, PEAK_LATE_WINDOW, PEAK_SYSTEM_MIN_DELAY, peakEvents, peakNotificationId,
  peakPhaseLabel, peakTimeLabel } from './PeakSchedule';

const REFRESH_MS = 5 * 60000;
const CHECK_MS = 30000;
const SYSTEM_AHEAD = 30;

export interface PeakReminderView {
  ready: boolean;
  enabled: boolean;
  status: string;
  phase: string;
  next: string;
}

export class PeakReminders {
  private readonly device: PeakReminderDevice;
  private readonly changed: (value: PeakReminderView) => void;
  private foreground: boolean = true;
  private hostId?: string;
  private gateway?: Gateway;
  private epoch: number = 0;
  private request: number = 0;
  private since: number = 0;
  private ready: boolean = false;
  private timers: number = -1;
  private nextFetch: number = 0;
  private schedule?: PeakSchedule;
  private receipts: PeakReceipt[] = [];
  private allowed: boolean = false;
  private mode: string = '';
  private hostStatus: string = '';
  private problem: string = '';
  private pending: Promise<void> = Promise.resolve();

  constructor(device: PeakReminderDevice, changed: (value: PeakReminderView) => void) {
    this.device = device;
    this.changed = changed;
  }

  selectHost(hostId: string, gateway?: Gateway): void {
    if (hostId === this.hostId) {
      if (this.gateway === gateway) return;
      this.gateway = gateway;
      this.request++;
      if (gateway && this.ready && this.foreground) this.refresh();
      return;
    }
    this.hostId = hostId;
    this.gateway = gateway;
    const epoch = ++this.epoch;
    this.request++;
    this.ready = false;
    this.since = 0;
    this.schedule = undefined;
    this.receipts = [];
    this.hostStatus = '';
    this.mode = '';
    this.problem = '';
    this.nextFetch = 0;
    clearTimeout(this.timers);
    this.render();
    this.enqueue(epoch, async () => {
      const saved = this.device.readJournal(Date.now());
      const since = hostId ? await this.device.enabledSince(hostId) : 0;
      if (epoch !== this.epoch) return;
      this.since = since;
      if (saved && saved.hostId === hostId && since > 0) {
        this.schedule = saved.schedule;
        this.receipts = saved.receipts;
      } else {
        await this.device.clearNotices();
      }
      if (epoch !== this.epoch) return;
      this.ready = true;
      if (since > 0 && !this.gateway) this.hostStatus = '等待主机连接';
      this.render();
      if (this.foreground && this.gateway && since > 0) this.refresh();
      await this.reconcile(epoch, saved);
      this.arm();
    });
  }

  setForeground(visible: boolean): void {
    this.foreground = visible;
    clearTimeout(this.timers);
    if (visible && this.ready) this.refresh();
  }

  release(): void {
    this.setForeground(false);
    this.gateway = undefined;
    this.request++;
  }

  forget(hostId: string): Promise<void> {
    return this.device.setEnabled(hostId, 0);
  }

  rejectHost(): void {
    const epoch = this.epoch;
    this.request++;
    this.enqueue(epoch, async () => {
      this.schedule = undefined;
      this.hostStatus = '主机拒绝读取峰谷规则';
      await this.device.clearNotices();
      await this.reconcile(epoch);
      this.arm();
    });
  }

  setEnabled(enabled: boolean): void {
    const epoch = this.epoch;
    const hostId = this.hostId;
    if (!this.ready || !hostId || enabled === (this.since > 0)) return;
    this.enqueue(epoch, async () => {
      if (enabled === (this.since > 0)) return;
      const since = enabled ? Date.now() : 0;
      await this.device.setEnabled(hostId, since);
      if (epoch !== this.epoch) return;
      this.since = since;
      this.problem = '';
      this.hostStatus = '';
      this.render();
      if (!enabled) {
        this.request++;
        this.schedule = undefined;
        await this.device.clearNotices();
      } else {
        this.refresh();
      }
      await this.reconcile(epoch);
      this.arm();
    });
  }

  refresh(): void {
    const epoch = this.epoch;
    const gateway = this.gateway;
    if (this.since > 0 && gateway && this.foreground) {
      const request = ++this.request;
      this.nextFetch = Date.now() + REFRESH_MS;
      this.hostStatus = '正在同步规则';
      this.render();
      void gateway.peakReminderSchedule().then(schedule => {
        if (request !== this.request) return;
        this.enqueue(epoch, async () => {
          if (request !== this.request || !this.since) return;
          this.schedule = schedule;
          this.hostStatus = schedule.available ? '' : '主机未提供峰谷规则';
          if (!schedule.enabled) await this.device.clearNotices();
          await this.reconcile(epoch);
          this.arm();
        });
      }).catch((error: Error) => {
        if (request !== this.request) return;
        this.enqueue(epoch, async () => {
          if (request !== this.request) return;
          if (error instanceof GatewayError && error.rejected) {
            this.schedule = undefined;
            this.hostStatus = error.status === 404 || error.status === 501 ?
              '主机未提供峰谷规则' : '主机拒绝读取峰谷规则';
            await this.device.clearNotices();
          } else {
            this.hostStatus = '规则暂时无法同步';
          }
          await this.reconcile(epoch);
          this.arm();
        });
      });
    } else {
      if (this.since > 0) this.hostStatus = '等待主机连接';
      this.enqueue(epoch, async () => {
        await this.reconcile(epoch);
        this.arm();
      });
    }
  }

  private enqueue(epoch: number, work: () => Promise<void>): void {
    this.pending = this.pending.then(async () => {
      if (epoch === this.epoch) await work();
    }).catch(() => {
      if (epoch === this.epoch) {
        this.problem = '暂时无法保存或更新提醒，可手动刷新。';
        this.render();
      }
    });
  }

  private async reconcile(epoch: number, previous?: PeakJournal): Promise<void> {
    if (epoch !== this.epoch) return;
    const hostId = this.hostId ?? '';
    const now = Date.now();
    const events = this.since > 0 ? peakEvents(this.schedule, now).filter(event => event.notifyAt >= this.since) : [];
    this.allowed = await this.device.permission().catch(() => false);
    if (epoch !== this.epoch) return;
    const system = await this.device.agents().catch(() => undefined);
    if (epoch !== this.epoch) return;
    const platform = system ?? this.knownAgents(previous?.receipts ?? this.receipts);
    const upcoming = events.filter(event => event.notifyAt > now);
    const future = upcoming.slice(0, SYSTEM_AHEAD);
    const desired = new Map(future.map((event: PeakEvent): [number, PeakEvent] => [peakNotificationId(hostId, event), event]));
    const recent = events.filter(event => event.notifyAt <= now);
    const live = new Map<number, PeakAgent>();
    this.receipts = this.receipts.filter(receipt => receipt.notifyAt <= now && receipt.at + PEAK_LATE_WINDOW >= now);
    let cleanupFailed = false;
    for (const agent of platform) {
      if (epoch !== this.epoch) return;
      const past = recent.find(event => peakNotificationId(hostId, event) === agent.id);
      if (this.allowed && !live.has(agent.id) && (desired.has(agent.id) || past !== undefined)) {
        live.set(agent.id, agent);
        if (past && !this.isHandled(past, now)) this.record(hostId, past, agent.reminderId);
        continue;
      }
      await this.device.cancelAgent(agent).catch(() => { cleanupFailed = true; });
    }
    if (epoch !== this.epoch) return;
    let scheduled = 0;
    if (this.allowed) {
      let canSchedule = system !== undefined;
      for (const event of future) {
        if (epoch !== this.epoch) return;
        if (this.isHandled(event, now)) continue;
        const id = peakNotificationId(hostId, event);
        let reminderId = live.get(id)?.reminderId;
        const checkedAt = Date.now();
        if (reminderId === undefined && event.notifyAt - checkedAt >= PEAK_SYSTEM_MIN_DELAY && canSchedule) {
          try {
            reminderId = await this.device.schedule(event, id, checkedAt);
          } catch {
            canSchedule = false;
          }
        }
        if (reminderId === undefined) continue;
        if (epoch !== this.epoch) {
          await this.device.cancelAgent({ id: id, reminderId: reminderId }).catch(() => {});
          return;
        }
        this.record(hostId, event, reminderId);
        scheduled++;
      }
    }
    this.mode = !this.allowed ? '系统通知未开启' :
      scheduled > 0 ? (scheduled < upcoming.length ? '部分提醒已交给系统' :
        '已交给系统定时提醒') : upcoming.length > 0 || !system ? '仅应用在前台时提醒' : '暂无待调度提醒';
    this.problem = cleanupFailed ? '系统暂时无法清除部分旧提醒。' : '';
    this.save();
    await this.deliver(epoch);
  }

  private knownAgents(receipts: PeakReceipt[]): PeakAgent[] {
    const agents: PeakAgent[] = [];
    for (const row of receipts) {
      if (row.reminderId !== undefined) agents.push({ id: row.id, reminderId: row.reminderId });
    }
    return agents;
  }

  private isHandled(event: PeakEvent, now: number): boolean {
    return this.receipts.some(receipt => receipt.at === event.at && receipt.intoPeak === event.intoPeak &&
      receipt.notifyAt <= now);
  }

  private record(hostId: string, event: PeakEvent, reminderId?: number): void {
    const id = peakNotificationId(hostId, event);
    this.receipts = this.receipts.filter(receipt => receipt.id !== id);
    this.receipts.push({ id: id, at: event.at, intoPeak: event.intoPeak, notifyAt: event.notifyAt,
      reminderId: reminderId });
  }

  private save(): void {
    const hostId = this.hostId;
    const journal: PeakJournal | undefined = hostId && this.since ?
      { hostId: hostId, schedule: this.schedule, receipts: this.receipts.slice(-128) } : undefined;
    const prior = this.device.readJournal(Date.now());
    if (JSON.stringify(prior) !== JSON.stringify(journal)) this.device.writeJournal(journal);
  }

  private async deliver(epoch: number): Promise<void> {
    if (!this.foreground || !this.allowed || !this.since || epoch !== this.epoch) {
      this.render();
      return;
    }
    const now = Date.now();
    const events = peakEvents(this.schedule, now).filter(event =>
      event.notifyAt >= this.since && event.notifyAt <= now && !this.isHandled(event, now));
    const event = events.pop();
    if (event) {
      const host = this.hostId ?? '';
      const previous = this.receipts.slice();
      // Record delivery before publishing so reopening cannot sound the same transition again.
      events.forEach(item => this.record(host, item));
      this.record(host, event);
      this.save();
      try {
        await this.device.notify(event, peakNotificationId(host, event), now);
      } catch {
        if (epoch !== this.epoch) return;
        this.receipts = previous;
        this.save();
      }
      if (epoch !== this.epoch) return;
    }
    this.render();
  }

  private arm(): void {
    clearTimeout(this.timers);
    if (!this.foreground || !this.since || !this.hostId) return;
    const epoch = this.epoch;
    const now = Date.now();
    const next = peakEvents(this.schedule, now).find(event => event.notifyAt > now && event.notifyAt >= this.since);
    const wait = next ? Math.min(CHECK_MS, next.notifyAt - now) : CHECK_MS;
    this.timers = setTimeout(() => {
      if (this.gateway && Date.now() >= this.nextFetch) {
        this.refresh();
      } else {
        this.enqueue(epoch, async () => {
          await this.deliver(epoch);
          this.arm();
        });
      }
    }, Math.max(100, wait));
  }

  private render(): void {
    const now = Date.now();
    const schedule = this.schedule;
    const next = peakEvents(schedule, now).find(event => event.notifyAt > now && event.notifyAt >= this.since);
    const phase = peakPhaseLabel(schedule, now);
    let status = '峰谷提醒已关闭';
    if (!this.ready) status = '正在读取提醒设置';
    else if (this.since) {
      if (schedule?.available && schedule.enabled === false) status = '主机已关闭峰谷提醒';
      else if (schedule?.enabled && (schedule.validUntil ?? 0) <= now) status = '规则已过期，等待主机同步';
      else if (schedule?.enabled) status = [this.hostStatus, this.mode].filter(value => !!value).join(' · ');
      else status = this.hostStatus || '等待同步主机规则';
    }
    if (this.problem) status += ' · ' + this.problem;
    this.changed({ ready: this.ready, enabled: this.since > 0, status: status, phase: phase,
      next: next ? '下一次提醒 ' + peakTimeLabel(next.notifyAt) : '' });
  }
}
