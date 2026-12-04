import { common, wantAgent } from '@kit.AbilityKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';

export type FileTransferKind = 'upload' | 'download' | 'export';
export type FileTransferSupport = 'idle' | 'requesting' | 'background' | 'foreground';

let nextTransferRequestCode = 0x17000000;

export function transferSupportLabel(state: FileTransferSupport): string {
  switch (state) {
    case 'requesting': return '正在申请后台传输';
    case 'background': return '系统已允许后台传输';
    case 'foreground': return '请保持应用在前台完成传输';
    default: return '';
  }
}

function transferTitle(kind: FileTransferKind): string {
  switch (kind) {
    case 'upload': return '上传文件';
    case 'download': return '下载文件';
    case 'export': return '下载会话归档';
  }
}

export class BackgroundFileTransfer {
  private readonly context: common.UIAbilityContext;
  private readonly kind: FileTransferKind;
  private readonly onSupport: (state: FileTransferSupport) => void;
  private readonly onStopped: () => void;
  private started: boolean = false;
  private closed: boolean = false;
  private id?: number;
  private listen: boolean = false;
  private usesProgress: boolean = false;
  private progress?: number = 0;
  private bytes: number = 0;
  private published?: number = -1;
  private publishedBytes: number = -1;
  private publishedAt: number = 0;
  private readonly earlyCancels: Map<number, backgroundTaskManager.ContinuousTaskCancelReason> = new Map();

  constructor(context: common.UIAbilityContext, kind: FileTransferKind, onSupport: (state: FileTransferSupport) => void,
    onStopped: () => void) {
    this.context = context;
    this.kind = kind;
    this.onSupport = onSupport;
    this.onStopped = onStopped;
  }

  start(): void {
    if (this.started || this.closed) return;
    this.started = true;
    this.onSupport('requesting');
    void this.request();
  }

  report(transferred: number, total?: number): void {
    if (this.closed || !Number.isFinite(transferred) || transferred < 0) return;
    this.bytes = Math.floor(transferred / 1024);
    this.progress = total !== undefined && Number.isFinite(total) && total > 0 ?
      Math.min(99, Math.floor((transferred / total) * 100)) : undefined;
    this.publish(false);
  }

  finish(complete: boolean = false): void {
    if (this.closed) return;
    if (complete) {
      this.progress = 100;
      this.publish(true);
    }
    this.closed = true;
    this.unsubscribe();
    const id = this.id;
    this.id = undefined;
    if (id !== undefined) void this.stopNative(id);
    this.onSupport('idle');
  }

  private progressInfo(): backgroundTaskManager.ProgressInfo {
    const label = transferTitle(this.kind);
    return { title: 'DSH Remote', fileName: this.progress === undefined ? label + ' · ' + this.bytes + ' KiB' : label,
      progressValue: this.progress, isMute: true };
  }

  private async request(): Promise<void> {
    try {
      const ability = this.context.abilityInfo;
      const agent = await wantAgent.getWantAgent({
        wants: [{ bundleName: ability.bundleName, moduleName: ability.moduleName, abilityName: ability.name }],
        actionType: wantAgent.OperationType.START_ABILITY,
        requestCode: ++nextTransferRequestCode,
        actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      });
      if (this.closed) return;
      backgroundTaskManager.on('continuousTaskCancel', this.cancelled);
      this.listen = true;
      const task = new backgroundTaskManager.ContinuousTaskRequest();
      task.backgroundTaskModes = [backgroundTaskManager.BackgroundTaskMode.MODE_DATA_TRANSFER];
      task.wantAgent = agent;
      const canReportProgress = typeof backgroundTaskManager.startContinuousTask === 'function' &&
        typeof backgroundTaskManager.updateDataTransferProgress === 'function';
      let id: number | undefined;
      if (canReportProgress) {
        task.backgroundTaskSubmodes = [backgroundTaskManager.BackgroundTaskSubmode.SUBMODE_LIVE_VIEW_NOTIFICATION];
        task.progressInfo = this.progressInfo();
        id = await backgroundTaskManager.startContinuousTask(this.context, task);
      } else {
        task.backgroundTaskSubmodes = [backgroundTaskManager.BackgroundTaskSubmode.SUBMODE_NORMAL_NOTIFICATION];
        const result = await backgroundTaskManager.startBackgroundRunning(this.context, task);
        id = result.continuousTaskId;
      }
      if (id === undefined || !Number.isSafeInteger(id) || id < 0) throw new Error('系统未返回后台任务编号。');
      if (this.closed) {
        await this.stopNative(id);
        return;
      }
      const reason = this.earlyCancels.get(id);
      this.earlyCancels.clear();
      if (reason !== undefined) {
        this.handleCancel(reason);
        return;
      }
      this.id = id;
      this.usesProgress = canReportProgress;
      this.publish(true);
      this.onSupport('background');
    } catch {
      this.unsubscribe();
      if (!this.closed) this.onSupport('foreground');
    }
  }

  private publish(force: boolean): void {
    if (this.id === undefined || !this.usesProgress ||
      (this.published === this.progress && (this.progress !== undefined || this.publishedBytes === this.bytes))) return;
    const now = Date.now();
    if (!force && now - this.publishedAt < 1200) return;
    try {
      backgroundTaskManager.updateDataTransferProgress(this.context, {
        continuousTaskId: this.id, progressInfo: this.progressInfo()
      });
      this.published = this.progress;
      this.publishedBytes = this.bytes;
      this.publishedAt = now;
    } catch {
      // The running task can still end normally if this ROM declines a progress update.
    }
  }

  private readonly cancelled = (event: backgroundTaskManager.ContinuousTaskCancelInfo): void => {
    if (this.closed) return;
    if (this.id === undefined) {
      if (this.earlyCancels.size < 10) this.earlyCancels.set(event.id, event.reason);
      return;
    }
    if (event.id === this.id) this.handleCancel(event.reason);
  };

  private handleCancel(reason: backgroundTaskManager.ContinuousTaskCancelReason): void {
    this.id = undefined;
    this.unsubscribe();
    this.onSupport('foreground');
    if (reason === backgroundTaskManager.ContinuousTaskCancelReason.USER_CANCEL ||
      reason === backgroundTaskManager.ContinuousTaskCancelReason.USER_CANCEL_REMOVE_NOTIFICATION) {
      this.onStopped();
    }
  }

  private unsubscribe(): void {
    if (this.listen) {
      this.listen = false;
      try {
        backgroundTaskManager.off('continuousTaskCancel', this.cancelled);
      } catch {
      }
    }
    this.earlyCancels.clear();
  }

  private async stopNative(id: number): Promise<void> {
    try {
      await backgroundTaskManager.stopBackgroundRunning(this.context, id);
    } catch {
      // The OS can leave a transfer's cancel callback queued after already removing its task.
    }
  }
}
