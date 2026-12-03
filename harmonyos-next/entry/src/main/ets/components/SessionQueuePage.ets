import { LengthMetrics } from '@kit.ArkUI';
import { Gateway, GatewayError } from '../services/Gateway';
import { QueueAction, QueueFeed, QueuePlacement, QueueRisk, QueueRow, QueueView, queueAttachments, queueEditable,
  queueIsOlder, queueMutation, queueRowKey, queueText, queueWriteVisible } from '../services/SessionQueue';

function placementLabel(placement: QueuePlacement): string {
  switch (placement) {
    case 'queued': return '等待下轮';
    case 'steering': return '已插队，等待注入';
    case 'context': return '待注入的主机上下文';
  }
}

function queueRejection(error: GatewayError): string {
  switch (error.code) {
    case 'session/queue-item-not-found': return '这条消息已离开队列。';
    case 'session/queue-conflict': return '队列内容已变化，请重新打开编辑。';
    case 'session/queue-edit-attachments': return '主机编辑接口无法保留附件。';
    case 'session/steer-unavailable': return '当前轮次已无法插队。';
    case 'host-state/access-denied': return '当前设备的队列权限为只读。';
    default: return error.message;
  }
}

@Component
export struct SessionQueuePage {
  gateway?: Gateway;
  @Prop sessionId: string = '';
  @Prop archived: boolean = false;
  @Prop running: boolean = false;
  @Prop risk?: QueueRisk = undefined;
  @Prop @Watch('receiveFeed') feed: QueueFeed = { epoch: 0, sessions: [] };
  @Prop @Watch('back') backSignal: number = 0;
  onExit: () => void = () => {};
  onRisk: (gateway: Gateway, sessionId: string, value?: QueueRisk) => void = () => {};
  @State private view?: QueueView = undefined;
  @State private writable?: boolean = undefined;
  @State private loading: boolean = false;
  @State private saving: boolean = false;
  @State private checked: boolean = false;
  @State private feedback: string = '';
  @State private pendingRemoval?: QueueRow = undefined;
  @State private editor?: QueueRow = undefined;
  @State private draft: string = '';
  @State private expanded: string = '';
  private disposed: boolean = false;
  private feedEpoch: number = -1;
  private feedView?: QueueView;
  private eventVersion: number = 0;

  aboutToAppear(): void {
    this.disposed = false;
    this.receiveFeed();
    void this.reload(false);
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  private back(): void {
    if (this.saving) return;
    if (this.editor || this.pendingRemoval) {
      this.cancelForm();
      return;
    }
    this.onExit();
  }

  private receiveFeed(): void {
    const initial = this.feedEpoch === -1;
    const reset = this.feedEpoch !== this.feed.epoch;
    const queue = this.feed.sessions.find(item => item.sessionId === this.sessionId)?.queue;
    if (!reset && queue === this.feedView) return;
    this.feedEpoch = this.feed.epoch;
    this.feedView = queue;
    if (reset) {
      this.view = undefined;
      this.writable = undefined;
      this.checked = false;
    }
    if (queue && !queueIsOlder(queue, this.view?.seq)) {
      this.view = { items: queue.items, seq: queue.seq ?? this.view?.seq, running: this.view?.running };
      this.eventVersion++;
    } else if (reset) {
      this.eventVersion++;
    }
    if (reset && !initial) void this.reload(false);
  }

  private canWrite(): boolean {
    return !this.archived && this.writable === true && !this.loading && !this.saving && !this.risk;
  }

  private async readQueue(gateway: Gateway): Promise<QueueView | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const epoch = this.feedEpoch;
      const version = this.eventVersion;
      const result = await Promise.all([gateway.queueState(this.sessionId),
        this.archived ? Promise.resolve(false) : gateway.hostStateWritable()]);
      const queue = result[0];
      const writable = result[1];
      if (this.disposed) return undefined;
      if (epoch !== this.feedEpoch || queueIsOlder(queue, this.view?.seq) ||
        (version !== this.eventVersion && (queue.seq === undefined || this.feedView?.seq === undefined))) continue;
      this.view = { items: queue.items, seq: queue.seq ?? this.view?.seq, running: queue.running };
      this.writable = writable;
      return queue;
    }
    throw new GatewayError('队列正在变化，请刷新后重试。');
  }

  private async reload(manual: boolean = true): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || this.loading || this.saving) return;
    this.loading = true;
    this.feedback = '';
    try {
      const queue = await this.readQueue(gateway);
      if (queue && manual && this.risk && !this.risk.pending) this.checked = true;
    } catch (error) {
      if (this.disposed) return;
      this.writable = undefined;
      this.checked = false;
      this.feedback = error instanceof GatewayError && error.code !== 'session/queue-state-unsupported' &&
        error.status !== 404 ? queueRejection(error) : '主机未提供可核对的队列快照。';
    } finally {
      if (!this.disposed) this.loading = false;
    }
  }

  private cancelForm(): void {
    this.editor = undefined;
    this.pendingRemoval = undefined;
    this.draft = '';
  }

  private beginEdit(row: QueueRow): void {
    if (!this.canWrite() || !queueEditable(row)) return;
    this.pendingRemoval = undefined;
    this.editor = this.view?.items.find(item => item.id === row.id) ?? row;
    this.draft = queueText(row);
    this.feedback = '';
  }

  private release(): void {
    const gateway = this.gateway;
    if (!gateway || !this.risk || this.risk.pending || !this.checked || this.loading) return;
    this.onRisk(gateway, this.sessionId);
    this.checked = false;
    this.feedback = '';
  }

  private async submit(original: QueueRow, kind: QueueAction): Promise<void> {
    const gateway = this.gateway;
    if (!gateway || !this.canWrite()) return;
    const sessionId = this.sessionId;
    const text = kind === 'edit' ? this.draft : '';
    this.saving = true;
    this.feedback = '';
    let operationId: string | undefined;
    let sent = false;
    let accepted = false;
    let settled = false;
    try {
      const current = await this.readQueue(gateway);
      if (!current || this.disposed) return;
      if (this.archived || this.writable !== true) {
        this.feedback = '当前设备未取得队列编辑权限。';
        return;
      }
      const mutation = queueMutation(sessionId, current, original, kind, text);
      if (!mutation) {
        this.feedback = kind === 'steer' ? '当前轮次或消息状态已变化，请核对队列。' : '队列内容已变化，请核对后再操作。';
        return;
      }
      sent = true;
      this.onRisk(gateway, sessionId, { sessionId: sessionId, accepted: false, pending: true });
      await gateway.updateQueue(mutation, id => {
        operationId = id;
        this.onRisk(gateway, sessionId, { sessionId: sessionId, operationId: id, accepted: false, pending: true });
      });
      accepted = true;
      if (this.disposed) return;
      this.cancelForm();
      const latest = await this.readQueue(gateway);
      if (latest && queueWriteVisible(latest, mutation)) {
        settled = true;
        this.feedback = '主机已接受操作，队列已刷新。';
        return;
      }
    } catch (error) {
      settled = !accepted && error instanceof GatewayError && error.rejected;
      if (this.disposed) return;
      if (!sent || (!accepted && error instanceof GatewayError && error.rejected)) {
        if (!sent || (error instanceof GatewayError && (error.status === 403 || error.code === 'host-state/access-denied'))) {
          this.writable = undefined;
        }
        this.feedback = error instanceof GatewayError ? queueRejection(error) : '暂时无法读取主机队列。';
        return;
      }
    } finally {
      if (sent) {
        this.onRisk(gateway, sessionId, settled ? undefined :
          { sessionId: sessionId, operationId: operationId, accepted: accepted });
      }
      if (!this.disposed) this.saving = false;
    }
    if (!this.disposed) this.checked = false;
  }

  @Builder
  private row(row: QueueRow) {
    Column({ space: 7 }) {
      Text(placementLabel(row.placement)).fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.muted'))
      Text(queueText(row) || (queueAttachments(row).length ? '' : '主机未公开正文。'))
        .fontSize(16).fontColor($r('app.color.ink')).maxLines(this.expanded === row.id ? 10000 : 4)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).copyOption(CopyOptions.LocalDevice)
      if (queueText(row).length > 120 || queueText(row).split('\n').length > 4) {
        Button(this.expanded === row.id ? '收起正文' : '展开正文').type(ButtonType.Normal).onClick(() => {
          this.expanded = this.expanded === row.id ? '' : row.id;
        })
      }
      ForEach(queueAttachments(row), (name: string) => {
        Text('附件 ' + name).fontSize(14).fontColor($r('app.color.muted'))
      })
      if (row.placement !== 'context' && !this.archived && this.writable === true && !this.editor && !this.pendingRemoval) {
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) } }) {
          if (row.placement === 'queued' && (this.view?.running === true || this.running)) {
            Button('插队').type(ButtonType.Normal).id('steer_queue_' + row.id).enabled(this.canWrite())
              .onClick(() => { void this.submit(row, 'steer'); })
          }
          if (queueEditable(row)) {
            Button('编辑').type(ButtonType.Normal).id('edit_queue_' + row.id).enabled(this.canWrite())
              .onClick(() => this.beginEdit(row))
          }
          Button('移除').type(ButtonType.Normal).id('remove_queue_' + row.id).enabled(this.canWrite()).onClick(() => {
            this.cancelForm();
            this.pendingRemoval = row;
          })
        }.width('100%')
      }
    }.width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.bubble')).alignItems(HorizontalAlign.Start)
  }

  @Builder
  private form() {
    Column({ space: 9 }) {
      if (this.editor) {
        Text('编辑待发送消息').fontSize(17).fontColor($r('app.color.ink'))
        TextArea({ text: this.draft, placeholder: '消息正文' }).id('queue_draft')
          .constraintSize({ minHeight: 104, maxHeight: 180 }).enabled(!this.saving).onChange(value => this.draft = value)
      } else {
        Text('从主机队列移除这条消息？').id('queue_remove_confirmation').fontSize(17).fontColor($r('app.color.ink'))
        Text(queueText(this.pendingRemoval!) || queueAttachments(this.pendingRemoval!).join('、')).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).fontSize(14).fontColor($r('app.color.muted'))
      }
      Row({ space: 10 }) {
        Button('取消').id('queue_cancel_form').type(ButtonType.Normal).enabled(!this.saving).onClick(() => this.cancelForm())
        Button(this.editor ? '保存修改' : '确认移除').id('queue_confirm_form')
          .enabled(this.canWrite() && (!this.editor || (!!this.draft.trim() && this.draft !== queueText(this.editor))))
          .onClick(() => {
            const editor = this.editor;
            const removal = this.pendingRemoval;
            if (editor) void this.submit(editor, 'edit');
            else if (removal) void this.submit(removal, 'remove');
          })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 13 }) {
      Row({ space: 8 }) {
        Button('返回').id('close_queue').type(ButtonType.Normal).enabled(!this.saving).onClick(() => this.back())
        Text('主机队列').fontSize(23).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink')).layoutWeight(1)
        Button(this.loading ? '刷新中…' : '刷新').id('refresh_queue').type(ButtonType.Normal)
          .enabled(!this.loading && !this.saving).onClick(() => { void this.reload(); })
      }.width('100%')
      if (this.archived || this.writable === false) {
        Text('队列只读').id('queue_read_only').fontSize(14).fontColor($r('app.color.muted'))
      } else if (!this.loading && this.view && this.writable === undefined) {
        Text('暂时无法核对队列编辑权限。').fontSize(14).fontColor($r('app.color.muted'))
      }
      if (this.saving) {
        Text('正在核对主机队列…').id('queue_saving').fontSize(14).fontColor($r('app.color.muted'))
      }
      if (this.risk && !this.saving) {
        Text(this.risk?.pending ? '正在等待主机回执…' :
          this.risk?.accepted ? '主机已接受操作，请刷新核对队列。' : '操作结果待确认，请刷新核对队列。')
          .id('queue_uncertain').fontSize(14).fontColor($r('app.color.danger'))
        if (this.risk?.operationId) Text('操作编号 ' + this.risk?.operationId).fontSize(12).fontColor($r('app.color.muted'))
        if (this.checked && !this.risk?.pending) {
          Button('已核对，恢复操作').id('release_queue_write').type(ButtonType.Normal).onClick(() => this.release())
        }
      }
      if (this.feedback) {
        Text(this.feedback).id('queue_feedback').fontSize(14).fontColor($r('app.color.muted')).width('100%')
      }
      if (this.editor || this.pendingRemoval) this.form()
      Scroll() {
        Column({ space: 8 }) {
          if (this.view) {
            if (!this.view.items.length) {
              Text('队列为空。').id('queue_empty').fontSize(15).fontColor($r('app.color.muted'))
            } else {
              ForEach(this.view.items, (row: QueueRow) => {
                this.row(row)
              }, (row: QueueRow) => queueRowKey(row))
            }
          } else if (!this.feedback) {
            Text(this.loading ? '正在读取队列…' : '暂未收到主机队列。').fontSize(15).fontColor($r('app.color.muted'))
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').padding(18).constraintSize({ maxWidth: 760 }).alignItems(HorizontalAlign.Start)
  }
}
