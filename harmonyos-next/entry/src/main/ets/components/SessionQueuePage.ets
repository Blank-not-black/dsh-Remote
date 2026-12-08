import { LengthMetrics } from '@kit.ArkUI';
import { Gateway, GatewayError } from '../services/Gateway';
import { QueueAction, QueueFeed, QueuePlacement, QueueRisk, QueueRow, QueueView, queueAttachments, queueCanSteer,
  queueEditable, queueIsOlder, queueMutation, queueRowKey, queueText, queueWriteVisible } from '../services/SessionQueue';
import { FONT, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

function placementLabel(placement: QueuePlacement): string {
  switch (placement) {
    case 'queued': return '等待下轮';
    case 'steering': return '已插队，等待注入';
    case 'context': return '待注入的主机上下文';
  }
}

// 行内 36×36 图标块用的系统符号：待发送=时钟、已插队=闪电、主机上下文=文档（与 UiRow 同一套图标块语言）。
function placementSymbol(placement: QueuePlacement): string {
  switch (placement) {
    case 'queued': return 'clock';
    case 'steering': return 'bolt';
    case 'context': return 'doc_text';
  }
}

// 分组只按主机实际返回的 placement 归类，不凭空造分组（空分组见 queueSections()）。
interface QueueSection {
  key: string;
  title: string;
  rows: QueueRow[];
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

  // 页头副标题：条数 + 主机状态（可插队 / 未运行 / 只读），状态与正文不重复。
  private queueSummary(): string {
    const items = this.view?.items ?? [];
    const total = items.length;
    const queued = items.filter(row => row.placement === 'queued').length;
    let count = '暂无待发送消息';
    if (total > 0) {
      count = total + ' 条消息';
      if (queued === total) count = total + ' 条排队';
      else if (queued === 0) count = total + ' 条待注入上下文';
    }
    if (this.archived) return count + ' · 已归档，只读';
    if (this.writable === false) return count + ' · 当前设备只读';
    if (this.loading) return count + ' · 正在读取主机队列';
    if (this.writable === undefined) return count + ' · 暂无法核对编辑权限';
    if (total === 0) return count;
    if (this.running === true || this.view?.running === true) return count + ' · 可插队';
    return count + ' · 主机未运行，暂不可插队';
  }

  // 只归并视图里真实存在的 placement；只有一列时页面画一张容器（见 groups()）。
  private queueSections(): QueueSection[] {
    const items = this.view?.items ?? [];
    const sections: QueueSection[] = [];
    const queued = items.filter(row => row.placement === 'queued');
    const steering = items.filter(row => row.placement === 'steering');
    const context = items.filter(row => row.placement === 'context');
    if (queued.length) sections.push({ key: 'queued', title: '待发送', rows: queued });
    if (steering.length) sections.push({ key: 'steering', title: '已插队', rows: steering });
    if (context.length) sections.push({ key: 'context', title: '主机上下文 · 只读', rows: context });
    return sections;
  }

  // 正文超过三行（或明显超长）才给「展开正文」，沿用既有 expanded 状态。
  private queueLong(row: QueueRow): boolean {
    const text = queueText(row);
    return text.length > 120 || text.split('\n').length > 3;
  }

  // ForEach 的 key 必须带上展开态、序号与影响行内动作/启用态的状态：key 不变时行（含其中的
  // UiChip）不会重建，序号决定首行是否画分隔线。
  private queueItemKey(row: QueueRow, index: number): string {
    const flags = (this.expanded === row.id ? 'x' : '-') + (this.canWrite() ? 'w' : 'r') +
      (this.steerReady(row) ? 's' : '-') + (this.editor || this.pendingRemoval || this.pendingSteer ? 'f' : '-') +
      (this.writable === undefined ? '?' : this.writable ? 'T' : 'F');
    return queueRowKey(row) + '#' + index + '#' + flags;
  }

  // 分组节点的 key 带上组内每一行的 key：组内行/状态变化时整组重建，避免保留旧子树。
  private sectionKey(section: QueueSection): string {
    let signature = section.key;
    section.rows.forEach((row: QueueRow, index: number) => {
      signature += '|' + this.queueItemKey(row, index);
    });
    return signature;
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

  // 行内「移除」：UiChip 的字色固定 accentText，没有 tone 参数；这里按 .mini-btn 的同一套尺寸
  // 自绘一个 error 字的次级 chip（只在本页用，不改共享 UiKit）。
  // 1px 描边必须画在外层容器：内层 Button 同时设 border + borderRadius 时，外层 clip(true)
  // 会把描边在四个圆角处裁断成「上边线 + 左右短线」的断框（真机验收发现，写法同 Index.ets 的 setupDanger）。
  @Builder
  private dangerChip(label: string, controlId: string, enabled: boolean, action: () => void) {
    Column() {
      Button(label)
        .type(ButtonType.Normal)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .backgroundColor(Color.Transparent)
        .fontSize(FONT.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).error)
        .enabled(enabled)
        .id(controlId)
        .onClick(() => action())
    }
    .height(32)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .borderRadius(9)
    .clip(true)
    .opacity(enabled ? 1 : 0.45)
  }

  // 队列行（Android 新版分组行语言）：36×36 图标块 + 12 muted 位置标签 + 15 ink 正文（最多三行）
  // + 12 muted 附件 + 行内动作；行高 ≥56、行间 1px line、按压 panel2。
  @Builder
  private queueRow(row: QueueRow, first: boolean) {
    Row({ space: SPACE.md }) {
      Column() {
        SymbolGlyph($r('sys.symbol.' + placementSymbol(row.placement)))
          .fontSize(20)
          .fontColor([palette(this.paletteId).accentText])
      }
      .width(36)
      .height(36)
      .borderRadius(10)
      .backgroundColor(palette(this.paletteId).accentSoft)
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      Column({ space: 6 }) {
        Text(placementLabel(row.placement))
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Text(queueText(row) || (queueAttachments(row).length ? '' : '主机未公开正文。'))
          .fontSize(FONT.title)
          .fontColor(palette(this.paletteId).ink)
          .maxLines(this.expanded === row.id ? 10000 : 3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .copyOption(CopyOptions.LocalDevice)
          .width('100%')
        if (this.queueLong(row)) {
          Row() {
            UiChip({ label: this.expanded === row.id ? '收起正文' : '展开正文',
              viewId: 'queue_expand_' + row.id,
              onTap: () => { this.expanded = this.expanded === row.id ? '' : row.id; } })
              .id('expand_queue_' + row.id)
          }.width('100%')
        }
        ForEach(queueAttachments(row), (name: string) => {
          Text('附件 ' + name)
            .fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        })
        if (row.placement !== 'context' && !this.archived && this.writable === true && !this.editor &&
          !this.pendingRemoval && !this.pendingSteer) {
          Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(SPACE.sm), cross: LengthMetrics.vp(6) } }) {
            if (row.placement === 'queued') {
              UiChip({ label: '插队', viewId: 'queue_steer_' + row.id, current: true,
                isEnabled: this.canWrite() && this.steerReady(row),
                onTap: () => this.beginSteer(row) })
                .id('steer_queue_' + row.id)
              if (!this.steerReady(row)) {
                Text('主机不在运行，暂不能插队。')
                  .fontSize(FONT.meta)
                  .fontColor(palette(this.paletteId).muted)
                  .width('100%')
              }
            }
            if (queueEditable(row)) {
              UiChip({ label: '编辑', viewId: 'queue_edit_' + row.id, isEnabled: this.canWrite(),
                onTap: () => this.beginEdit(row) })
                .id('edit_queue_' + row.id)
            }
            this.dangerChip('移除', 'remove_queue_' + row.id, this.canWrite(), () => {
              this.cancelForm();
              this.pendingRemoval = row;
            })
          }.width('100%')
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: SPACE.lg, right: SPACE.lg, top: SPACE.md, bottom: SPACE.md })
    .alignItems(VerticalAlign.Top)
    .border({ width: { top: first ? 0 : 1 }, color: palette(this.paletteId).line })
    .stateStyles({
      normal: {
        .backgroundColor(Color.Transparent)
      },
      pressed: {
        .backgroundColor(palette(this.paletteId).panel2)
      }
    })
    .clickEffect({ level: ClickEffectLevel.LIGHT })
    .onClick(() => {
      if (this.queueLong(row)) this.expanded = this.expanded === row.id ? '' : row.id;
    })
  }

  // 操作结果不确定时的提醒块；文案与展示条件沿用原实现，只换成 bg2 面板样式。
  @Builder
  private riskNotice() {
    Column({ space: 6 }) {
      Text(this.risk?.pending ? '正在等待主机回执…' :
        this.risk?.accepted ? '主机已接受操作，请刷新核对队列。' : '操作结果待确认，请刷新核对队列。')
        .id('queue_uncertain')
        .fontSize(FONT.body)
        .fontColor(palette(this.paletteId).error)
        .width('100%')
      if (this.risk?.operationId) {
        Text('操作编号 ' + this.risk?.operationId)
          .fontSize(FONT.caption)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      }
      if (this.checked && !this.risk?.pending) {
        UiChip({ label: '已核对，恢复操作', viewId: 'queue_release', onTap: () => this.release() })
          .id('release_queue_write')
      }
    }
    .width('100%')
    .padding(SPACE.md)
    .borderRadius(palette(this.paletteId).radius)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).errorLine })
    .alignItems(HorizontalAlign.Start)
  }

  // 列表：空态居中；多列分组用 UiGroupHead + UiGroup + 行 + 行间 1px line，
  // 只有一列时按规范只画一张容器（不额外造分组标题）。
  @Builder
  private groups() {
    if (this.view) {
      if (!this.view.items.length) {
        Column({ space: SPACE.sm }) {
          Text('队列为空，暂无待发送的消息。')
            .id('queue_empty')
            .fontSize(FONT.meta)
            .fontColor(palette(this.paletteId).muted)
            .textAlign(TextAlign.Center)
            .width('100%')
          UiChip({ label: '返回对话', viewId: 'queue_empty_back', onTap: () => this.back() })
            .id('queue_empty_back')
        }
        .width('100%')
        .padding({ top: 56, bottom: SPACE.md })
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else if (this.queueSections().length > 1) {
        ForEach(this.queueSections(), (section: QueueSection) => {
          Column() {
            UiGroupHead({ title: section.title, viewId: 'queue_group_head_' + section.key })
            UiGroup({ viewId: 'queue_group_' + section.key }) {
              ForEach(section.rows, (row: QueueRow, index: number) => {
                this.queueRow(row, index === 0)
              }, (row: QueueRow, index: number) => this.queueItemKey(row, index))
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
        }, (section: QueueSection) => this.sectionKey(section))
      } else {
        UiGroup({ viewId: 'queue_group' }) {
          ForEach(this.view.items, (row: QueueRow, index: number) => {
            this.queueRow(row, index === 0)
          }, (row: QueueRow, index: number) => this.queueItemKey(row, index))
        }
      }
    } else if (!this.feedback) {
      Text(this.loading ? '正在读取队列…' : '暂未收到主机队列。')
        .fontSize(FONT.body)
        .fontColor(palette(this.paletteId).muted)
        .width('100%')
    }
  }

  // 确认/编辑面板：底部面板样式（bg2 + 1px line + 圆角 18），主按钮满宽，取消是次级 chip。
  @Builder
  private form() {
    Column({ space: SPACE.md }) {
      if (this.pendingSteer) {
        Text('将这条排队消息插队？')
          .id('queue_steer_confirmation')
          .fontSize(FONT.title)
          .fontWeight(600)
          .fontColor(palette(this.paletteId).ink)
          .width('100%')
        Text('插队会把它移到当前轮次的下一个注入点，不会中断当前步骤。')
          .fontSize(FONT.meta)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
        Text(queueText(this.pendingSteer!) || queueAttachments(this.pendingSteer!).join('、'))
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontSize(FONT.body)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      } else if (this.editor) {
        Text('编辑待发送消息')
          .fontSize(FONT.title)
          .fontWeight(600)
          .fontColor(palette(this.paletteId).ink)
          .width('100%')
        TextArea({ text: this.draft, placeholder: '消息正文' })
          .id('queue_draft')
          .constraintSize({ minHeight: 104, maxHeight: 180 })
          .width('100%')
          .fontSize(FONT.title)
          .fontColor(palette(this.paletteId).ink)
          .placeholderColor(palette(this.paletteId).muted)
          .backgroundColor(palette(this.paletteId).surface)
          .borderRadius(12)
          .border({ width: 1, color: palette(this.paletteId).line })
          .enabled(!this.saving)
          .onChange(value => this.draft = value)
      } else {
        Text('从主机队列移除这条消息？')
          .id('queue_remove_confirmation')
          .fontSize(FONT.title)
          .fontWeight(600)
          .fontColor(palette(this.paletteId).ink)
          .width('100%')
        Text(queueText(this.pendingRemoval!) || queueAttachments(this.pendingRemoval!).join('、'))
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontSize(FONT.body)
          .fontColor(palette(this.paletteId).muted)
          .width('100%')
      }
      UiPrimaryButton({ label: this.pendingSteer ? '确认插队' : this.editor ? '保存修改' : '确认移除',
        viewId: 'queue_confirm',
        isEnabled: this.canWrite() && (this.pendingSteer ? this.steerReady(this.pendingSteer) :
          (!this.editor || (!!this.draft.trim() && this.draft !== queueText(this.editor)))),
        onTap: () => {
          const steer = this.pendingSteer;
          const editor = this.editor;
          const removal = this.pendingRemoval;
          if (steer) void this.submit(steer, 'steer');
          else if (editor) void this.submit(editor, 'edit');
          else if (removal) void this.submit(removal, 'remove');
        } })
        .id('queue_confirm_form')
        .width('100%')
      Row() {
        UiChip({ label: '取消', viewId: 'queue_cancel', isEnabled: !this.saving,
          onTap: () => this.cancelForm() })
          .id('queue_cancel_form')
      }
      .width('100%')
      .justifyContent(FlexAlign.Center)
    }
    .width('100%')
    .padding(SPACE.xl)
    .borderRadius(18)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: SPACE.md }) {
      Row({ space: 10 }) {
        UiIconButton({ label: '←', viewId: 'queue_back', isEnabled: !this.saving,
          onTap: () => this.back() }).id('close_queue')
        Column() {
          UiPageHead({ title: '队列', subtitle: this.queueSummary(), viewId: 'session_queue' }) {
            UiIconButton({ symbol: 'arrow_clockwise', viewId: 'queue_refresh',
              isEnabled: !this.loading && !this.saving, onTap: () => { void this.reload(); } })
              .id('refresh_queue')
              .accessibilityText(this.loading ? '正在刷新队列' : '刷新队列')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.archived || this.writable === false) {
        Text('队列只读').id('queue_read_only').fontSize(FONT.body).fontColor(palette(this.paletteId).muted)
      } else if (!this.loading && this.view && this.writable === undefined) {
        Text('暂时无法核对队列编辑权限。').fontSize(FONT.body).fontColor(palette(this.paletteId).muted)
      }
      if (this.saving) {
        Text('正在核对主机队列…').id('queue_saving').fontSize(FONT.body).fontColor(palette(this.paletteId).muted)
      }
      if (this.risk && !this.saving) this.riskNotice()
      if (this.feedback) {
        Text(this.feedback).id('queue_feedback').fontSize(FONT.body).fontColor(palette(this.paletteId).muted).width('100%')
      }
      Scroll() {
        Column({ space: SPACE.lg }) {
          this.groups()
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Off)
      if (this.editor || this.pendingRemoval || this.pendingSteer) this.form()
    }.width('100%').height('100%').padding(18).constraintSize({ maxWidth: 760 }).alignItems(HorizontalAlign.Start)
  }
}
