import { LengthMetrics } from '@kit.ArkUI';
import { Gateway, GatewayError } from '../services/Gateway';
import { QueueAction, QueueFeed, QueuePlacement, QueueRisk, QueueRow, QueueView, queueAttachments, queueCanSteer,
  queueEditable, queueIsOlder, queueMutation, queueRowKey, queueText, queueWriteVisible } from '../services/SessionQueue';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiIconButton, UiPageHead } from './UiKit';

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
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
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
  @State private pendingSteer?: QueueRow = undefined;
  @State private editor?: QueueRow = undefined;
  @State private draft: string = '';
  @State private expanded: string = '';
  private disposed: boolean = false;
  private feedEpoch: number = -1;
  private feedView?: QueueView;
  private eventVersion: number = 0;
  private writeGeneration: number = 0;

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
    if (this.editor || this.pendingRemoval || this.pendingSteer) {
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
    this.pendingSteer = undefined;
    this.draft = '';
  }

  private beginEdit(row: QueueRow): void {
    if (!this.canWrite() || !queueEditable(row)) return;
    this.pendingRemoval = undefined;
    this.pendingSteer = undefined;
    this.editor = this.view?.items.find(item => item.id === row.id) ?? row;
    this.draft = queueText(row);
    this.feedback = '';
  }

  // A steer is confirmed before it is submitted so a single tap cannot reorder the Host queue by accident.
  private beginSteer(row: QueueRow): void {
    if (!this.canWrite() || !this.steerReady(row)) return;
    this.editor = undefined;
    this.pendingRemoval = undefined;
    this.pendingSteer = this.view?.items.find(item => item.id === row.id) ?? row;
    this.feedback = '';
  }

  private steerReady(row: QueueRow): boolean {
    return queueCanSteer(row, this.running === true || this.view?.running === true);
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
    const generation = ++this.writeGeneration;
    const current = (): boolean => generation === this.writeGeneration && this.gateway === gateway &&
      this.sessionId === sessionId && !this.disposed;
    const text = kind === 'edit' ? this.draft : '';
    this.saving = true;
    this.feedback = '';
    let operationId: string | undefined;
    let sent = false;
    let accepted = false;
    let settled = false;
    try {
      const snapshot = await this.readQueue(gateway);
      if (!snapshot || !current()) return;
      if (this.archived || this.writable !== true) {
        this.feedback = '当前设备未取得队列编辑权限。';
        return;
      }
      const mutation = queueMutation(sessionId, snapshot, original, kind, text);
      if (!mutation) {
        this.feedback = kind === 'steer' ? '当前轮次或消息状态已变化，未提交插队。请核对队列。' :
          '队列内容已变化，请核对后再操作。';
        return;
      }
      sent = true;
      this.onRisk(gateway, sessionId, { sessionId: sessionId, accepted: false, pending: true });
      await gateway.updateQueue(mutation, id => {
        operationId = id;
        if (!current()) return;
        this.onRisk(gateway, sessionId, { sessionId: sessionId, operationId: id, accepted: false, pending: true });
      });
      accepted = true;
      if (!current()) return;
      this.cancelForm();
      const latest = await this.readQueue(gateway);
      if (current() && latest && queueWriteVisible(latest, mutation)) {
        settled = true;
        this.feedback = '主机已接受操作，队列已刷新。';
        return;
      }
    } catch (error) {
      settled = !accepted && error instanceof GatewayError && error.rejected;
      if (!current()) return;
      if (!sent || (!accepted && error instanceof GatewayError && error.rejected)) {
        if (!sent || (error instanceof GatewayError && (error.status === 403 || error.code === 'host-state/access-denied'))) {
          this.writable = undefined;
        }
        this.feedback = error instanceof GatewayError ? queueRejection(error) : '暂时无法读取主机队列。';
        return;
      }
    } finally {
      if (sent && current()) {
        this.onRisk(gateway, sessionId, settled ? undefined :
          { sessionId: sessionId, operationId: operationId, accepted: accepted });
      }
      if (!this.disposed) this.saving = false;
    }
    if (current()) this.checked = false;
  }

  @Builder
  private row(row: QueueRow) {
    Column({ space: 7 }) {
      Text(placementLabel(row.placement)).fontSize(13).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).muted)
      Text(queueText(row) || (queueAttachments(row).length ? '' : '主机未公开正文。'))
        .fontSize(16).fontColor(palette(this.paletteId).ink).maxLines(this.expanded === row.id ? 10000 : 4)
        .textOverflow({ overflow: TextOverflow.Ellipsis }).copyOption(CopyOptions.LocalDevice)
      if (queueText(row).length > 120 || queueText(row).split('\n').length > 4) {
        Button(this.expanded === row.id ? '收起正文' : '展开正文').type(ButtonType.Normal).onClick(() => {
          this.expanded = this.expanded === row.id ? '' : row.id;
        })
      }
      ForEach(queueAttachments(row), (name: string) => {
        Text('附件 ' + name).fontSize(14).fontColor(palette(this.paletteId).muted)
      })
      if (row.placement !== 'context' && !this.archived && this.writable === true && !this.editor && !this.pendingRemoval &&
        !this.pendingSteer) {
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) } }) {
          if (row.placement === 'queued') {
            Button('插队').type(ButtonType.Normal).id('steer_queue_' + row.id)
              .enabled(this.canWrite() && this.steerReady(row))
              .onClick(() => this.beginSteer(row))
            if (!this.steerReady(row)) {
              Text('主机不在运行，暂不能插队。').fontSize(13).fontColor(palette(this.paletteId).muted)
            }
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
    }.width('100%').padding(12).borderRadius(12).backgroundColor(palette(this.paletteId).bubble).alignItems(HorizontalAlign.Start)
  }

  @Builder
  private form() {
    Column({ space: 9 }) {
      if (this.pendingSteer) {
        Text('将这条排队消息插队？').id('queue_steer_confirmation').fontSize(17).fontColor(palette(this.paletteId).ink)
        Text('插队会把它移到当前轮次的下一个注入点，不会中断当前步骤。').fontSize(13).fontColor(palette(this.paletteId).muted)
        Text(queueText(this.pendingSteer!) || queueAttachments(this.pendingSteer!).join('、')).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).fontSize(14).fontColor(palette(this.paletteId).muted)
      } else if (this.editor) {
        Text('编辑待发送消息').fontSize(17).fontColor(palette(this.paletteId).ink)
        TextArea({ text: this.draft, placeholder: '消息正文' }).id('queue_draft')
          .constraintSize({ minHeight: 104, maxHeight: 180 }).enabled(!this.saving).onChange(value => this.draft = value)
      } else {
        Text('从主机队列移除这条消息？').id('queue_remove_confirmation').fontSize(17).fontColor(palette(this.paletteId).ink)
        Text(queueText(this.pendingRemoval!) || queueAttachments(this.pendingRemoval!).join('、')).maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).fontSize(14).fontColor(palette(this.paletteId).muted)
      }
      Row({ space: 10 }) {
        Button('取消').id('queue_cancel_form').type(ButtonType.Normal).enabled(!this.saving).onClick(() => this.cancelForm())
        Button(this.pendingSteer ? '确认插队' : this.editor ? '保存修改' : '确认移除').id('queue_confirm_form')
          .enabled(this.canWrite() && (this.pendingSteer ? this.steerReady(this.pendingSteer) :
            (!this.editor || (!!this.draft.trim() && this.draft !== queueText(this.editor)))))
          .onClick(() => {
            const steer = this.pendingSteer;
            const editor = this.editor;
            const removal = this.pendingRemoval;
            if (steer) void this.submit(steer, 'steer');
            else if (editor) void this.submit(editor, 'edit');
            else if (removal) void this.submit(removal, 'remove');
          })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 13 }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'queue_back', isEnabled: !this.saving,
          onTap: () => this.back() }).id('close_queue')
        Column() {
          UiPageHead({ title: '主机队列', subtitle: '查看、编辑与插队待发送消息', viewId: 'session_queue' }) {
            UiChip({ label: this.loading ? '刷新中…' : '刷新', viewId: 'queue_refresh',
              isEnabled: !this.loading && !this.saving, onTap: () => { void this.reload(); } }).id('refresh_queue')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.archived || this.writable === false) {
        Text('队列只读').id('queue_read_only').fontSize(14).fontColor(palette(this.paletteId).muted)
      } else if (!this.loading && this.view && this.writable === undefined) {
        Text('暂时无法核对队列编辑权限。').fontSize(14).fontColor(palette(this.paletteId).muted)
      }
      if (this.saving) {
        Text('正在核对主机队列…').id('queue_saving').fontSize(14).fontColor(palette(this.paletteId).muted)
      }
      if (this.risk && !this.saving) {
        Text(this.risk?.pending ? '正在等待主机回执…' :
          this.risk?.accepted ? '主机已接受操作，请刷新核对队列。' : '操作结果待确认，请刷新核对队列。')
          .id('queue_uncertain').fontSize(14).fontColor(palette(this.paletteId).error)
        if (this.risk?.operationId) Text('操作编号 ' + this.risk?.operationId).fontSize(12).fontColor(palette(this.paletteId).muted)
        if (this.checked && !this.risk?.pending) {
          Button('已核对，恢复操作').id('release_queue_write').type(ButtonType.Normal).onClick(() => this.release())
        }
      }
      if (this.feedback) {
        Text(this.feedback).id('queue_feedback').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
      }
      if (this.editor || this.pendingRemoval || this.pendingSteer) this.form()
      Scroll() {
        Column({ space: 8 }) {
          if (this.view) {
            if (!this.view.items.length) {
              Text('队列为空。').id('queue_empty').fontSize(15).fontColor(palette(this.paletteId).muted)
            } else {
              ForEach(this.view.items, (row: QueueRow) => {
                this.row(row)
              }, (row: QueueRow) => queueRowKey(row))
            }
          } else if (!this.feedback) {
            Text(this.loading ? '正在读取队列…' : '暂未收到主机队列。').fontSize(15).fontColor(palette(this.paletteId).muted)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').padding(18).constraintSize({ maxWidth: 760 }).alignItems(HorizontalAlign.Start)
  }
}
